/** Finds every class list that an app can give to `className`, by reading its source. */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

export interface SourcePlace {
  readonly file: string;
  /** Counted from 1. */
  readonly line: number;
  readonly column: number;
}

/** Something that stops the build. */
export interface Problem extends SourcePlace { readonly text: string }

export interface ClassList extends SourcePlace { readonly className: string }

/** What an expression can be: a string, or something that gives no class. `null` is also undefined, for `??`. */
type Value = string | false | null;
type Scope = { readonly checker: ts.TypeChecker; readonly open: Set<ts.Node> };

/** `cond && 'a'` doubles the number of lists, so a long call can have very many. */
const MOST_VALUES = 4096;

class Unknown extends Error {
  constructor(readonly node: ts.Node, text: string) { super(text); }
}

/** The source files that `entry` imports, itself included, without those of packages. */
function programOf(entry: string): { program: ts.Program; files: readonly ts.SourceFile[] } {
  const program = ts.createProgram([entry], {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, allowJs: true, noLib: true, types: [], maxNodeModuleJsDepth: 0,
  });
  const files = program.getSourceFiles().filter(file => !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file) && !isOurs(file.fileName));
  return { program, files };
}

const packages = join(import.meta.dirname, '../../../../..');
/** The elements themselves only pass class lists on. */
const isOurs = (file: string): boolean => ['core', 'reconciler'].some(name => !relative(join(packages, name), file).startsWith('..'));

export interface Found {
  readonly lists: readonly ClassList[];
  readonly problems: readonly Problem[];
  /** The CSS files that the app imports. */
  readonly styles: readonly string[];
}

export function findClassLists(entry: string): Found {
  const { program, files } = programOf(entry);
  const checker = program.getTypeChecker();
  const lists: ClassList[] = [];
  const problems: Problem[] = [];
  const styles = new Set<string>();
  for (const file of files) {
    for (const { messageText, start = 0 } of program.getSyntacticDiagnostics(file)) {
      problems.push({ ...placeOf(file, start), text: ts.flattenDiagnosticMessageText(messageText, '\n') });
    }
    const visit = (node: ts.Node): void => {
      const value = classNameOf(node);
      if (value && !isPassedOn(value, checker)) {
        try {
          const found = valuesOf(value, { checker, open: new Set() });
          for (const className of found) if (className) lists.push({ ...placeOf(file, value.getStart(file)), className });
        } catch (error) {
          if (!(error instanceof Unknown)) throw error;
          problems.push({ ...placeOf(error.node.getSourceFile(), error.node.getStart()), text: error.message });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const { fileName: text, pos } of ts.preProcessFile(file.text).importedFiles) {
      if (!text.endsWith('.css')) continue;
      try {
        const path = text.startsWith('.') ? resolve(dirname(file.fileName), text) : createRequire(file.fileName).resolve(text);
        if (!existsSync(path)) throw new Error('missing');
        styles.add(path);
      } catch {
        problems.push({ ...placeOf(file, pos), text: `cannot find the CSS file "${text}"` });
      }
    }
  }
  return { lists, problems, styles: [...styles] };
}

function placeOf(file: ts.SourceFile, position: number): SourcePlace {
  const { line, character } = file.getLineAndCharacterOfPosition(position);
  return { file: file.fileName, line: line + 1, column: character + 1 };
}

/** The value of `className="..."`, `className={...}`, and `{ className: ... }` in an object. */
function classNameOf(node: ts.Node): ts.Expression | undefined {
  if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'className') {
    const { initializer } = node;
    return initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
  }
  if (ts.isPropertyAssignment(node) && isName(node.name, 'className')) return node.initializer;
  return ts.isShorthandPropertyAssignment(node) && node.name.text === 'className' ? node.name : undefined;
}

const isName = (name: ts.PropertyName, text: string): boolean => (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === text;

/**
 * The `className` of an object that a function gets, as in `className={props.className}` or with `({ className })`.
 * Every list is found where such an object is made, or where the component is used.
 */
function isPassedOn(value: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isPropertyAccessExpression(value)) {
    if (value.name.text !== 'className' || !ts.isIdentifier(value.expression)) return false;
    const object = declarationOf(value.expression, checker);
    return object !== undefined && ts.isParameter(object);
  }
  if (!ts.isIdentifier(value)) return false;
  const declared = declarationOf(value, checker);
  return declared !== undefined && ts.isBindingElement(declared) && !declared.initializer && !declared.dotDotDotToken &&
    ts.isObjectBindingPattern(declared.parent) && isName(declared.propertyName ?? declared.name as ts.Identifier, 'className') &&
    ts.isParameter(declared.parent.parent);
}

function declarationOf(name: ts.Identifier, checker: ts.TypeChecker): ts.Declaration | undefined {
  let symbol = ts.isShorthandPropertyAssignment(name.parent) ? checker.getShorthandAssignmentValueSymbol(name.parent) : checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.valueDeclaration;
}

/** All that the expression can be. Throws `Unknown` where only running the app would tell. */
function valuesOf(node: ts.Expression, scope: Scope): Set<Value> {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    return valuesOf(node.expression, scope);
  }
  if (ts.isStringLiteralLike(node)) {
    const [entity] = ts.isJsxAttribute(node.parent) && /&(?:#\d+|#x[\da-f]+|[a-z]\w*);/i.exec(node.text) || [];
    if (entity) throw new Unknown(node, `\`${entity}\` in a class list is not built yet. Write the character itself`);
    return new Set([node.text]);
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword) return new Set([false]);
  if (isNullish(node)) return new Set([null]);
  if (ts.isConditionalExpression(node)) return union(node, valuesOf(node.whenTrue, scope), valuesOf(node.whenFalse, scope));
  if (ts.isTemplateExpression(node)) {
    let texts = new Set([node.head.text]);
    for (const { expression, literal } of node.templateSpans) texts = combine(node, texts, textsOf(expression, scope), literal.text);
    return texts;
  }
  if (ts.isBinaryExpression(node)) return binaryValues(node, scope);
  if (ts.isCallExpression(node)) return callValues(node, scope);
  if (ts.isIdentifier(node)) return valuesOf(constant(node, scope), inside(node, scope));
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return memberValues(node, scope);
  throw new Unknown(node, unknownText(node));
}

function unknownText(node: ts.Node): string {
  return `the build cannot know the classes of \`${shortText(node)}\`. ` +
    'Write them as text, choose between texts with `?:` or an object of constants, or put them together with `clsx`';
}

const shortText = (node: ts.Node): string => {
  const text = node.getText().replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
};

const isNullish = (node: ts.Expression): boolean => node.kind === ts.SyntaxKind.NullKeyword ||
  ts.isIdentifier(node) && node.text === 'undefined';

function limited<T>(node: ts.Node, values: Set<T>): Set<T> {
  if (values.size > MOST_VALUES) throw new Unknown(node, `more than ${MOST_VALUES} class lists can come out of this. Set some of the classes on another element`);
  return values;
}

const union = (node: ts.Node, ...sets: readonly Set<Value>[]): Set<Value> => limited(node, new Set(sets.flatMap(set => [...set])));

/** Every text of `left` with every one of `right`, and `end` after them. */
function combine(node: ts.Node, left: Set<string>, right: Set<string>, end = ''): Set<string> {
  if (left.size * right.size > MOST_VALUES ** 2) limited(node, new Set(Array(MOST_VALUES + 1).keys()));
  return limited(node, new Set([...left].flatMap(a => [...right].map(b => a + b + end))));
}

/** The same without values that are false: a template or `+` would write them out as `false`. */
function textsOf(node: ts.Expression, scope: Scope): Set<string> {
  const values = valuesOf(node, scope);
  if (values.has(false) || values.has(null)) {
    throw new Unknown(node, `\`${shortText(node)}\` can be false, and then a class named "false" or "undefined" would come out. Use \`? :\` with '' or \`clsx\``);
  }
  return values as Set<string>;
}

function binaryValues(node: ts.BinaryExpression, scope: Scope): Set<Value> {
  const { left, right, operatorToken: { kind } } = node;
  if (kind === ts.SyntaxKind.PlusToken) return combine(node, textsOf(left, scope), textsOf(right, scope));
  // The left side can be false or nothing at all, and only the second goes on after `??`.
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return union(node, new Set([false, null]), valuesOf(right, scope));
  if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) {
    const first = valuesOf(left, scope);
    first.delete(null);
    if (kind === ts.SyntaxKind.BarBarToken) for (const value of [false, ''] as const) first.delete(value);
    // The right side counts also if the left one looks complete, because an object can lack the key.
    return union(node, first, valuesOf(right, scope));
  }
  throw new Unknown(node, unknownText(node));
}

/** `clsx(...)`, from this project or the package of that name, and `[...].filter(Boolean).join(' ')`. */
function callValues(node: ts.CallExpression, scope: Scope): Set<Value> {
  if (ts.isIdentifier(node.expression) && isClsx(node.expression, scope)) return namesOf(node, node.arguments, scope);
  const joined = node.expression;
  if (ts.isPropertyAccessExpression(joined) && joined.name.text === 'join' && node.arguments.length === 1) {
    const [separator] = node.arguments;
    const filtered = joined.expression;
    if (separator && ts.isStringLiteralLike(separator) && separator.text === ' ' && ts.isCallExpression(filtered) &&
        ts.isPropertyAccessExpression(filtered.expression) && filtered.expression.name.text === 'filter' &&
        filtered.arguments.length === 1 && filtered.arguments[0]!.getText() === 'Boolean' && ts.isArrayLiteralExpression(filtered.expression.expression)) {
      return namesOf(node, filtered.expression.expression.elements, scope, namesIn);
    }
  }
  throw new Unknown(node, unknownText(node));
}

function isClsx(name: ts.Identifier, { checker }: Scope): boolean {
  const imported = checker.getSymbolAtLocation(name)?.declarations?.[0];
  if (!imported) return false;
  const module = ts.findAncestor(imported, ts.isImportDeclaration)?.moduleSpecifier;
  if (!module || !ts.isStringLiteral(module)) return false;
  const original = ts.isImportSpecifier(imported) ? (imported.propertyName ?? imported.name).text : 'default';
  return module.text === '@blood-react/core' && original === 'clsx' || module.text === 'clsx' && (original === 'clsx' || original === 'default');
}

/** All the parts together, with a space between the names. `clsx` also takes arrays and objects as parts. */
function namesOf(node: ts.Node, parts: readonly ts.Expression[], scope: Scope, partOf = clsxPart): Set<string> {
  let lists = new Set(['']);
  for (const part of parts) {
    const names = partOf(part, scope);
    lists = combine(node, lists, new Set([...names].map(name => name === '' ? '' : ` ${name}`)));
  }
  return new Set([...lists].map(list => list.trim()));
}

function clsxPart(part: ts.Expression, scope: Scope): Set<string> {
  if (ts.isArrayLiteralExpression(part)) return namesOf(part, part.elements, scope);
  if (ts.isObjectLiteralExpression(part)) {
    let lists = new Set(['']);
    for (const property of part.properties) {
      const { name } = property;
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property) || !name || ts.isComputedPropertyName(name) || ts.isPrivateIdentifier(name)) {
        throw new Unknown(property, unknownText(property));
      }
      lists = combine(part, lists, new Set(['', ` ${name.text}`]));
    }
    return new Set([...lists].map(list => list.trim()));
  }
  return namesIn(part, scope);
}

const namesIn = (part: ts.Expression, scope: Scope): Set<string> => new Set([...valuesOf(part, scope)].map(value => value || ''));

/** The value of a `const`, from this file or the one it is imported from. */
function constant(name: ts.Identifier, { checker }: Scope): ts.Expression {
  const declared = declarationOf(name, checker);
  if (declared && ts.isVariableDeclaration(declared) && declared.initializer && ts.isIdentifier(declared.name) &&
      ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) return declared.initializer;
  throw new Unknown(name, unknownText(name));
}

/** The scope for the value of a constant. A constant that names itself has none. */
function inside(name: ts.Node, { checker, open }: Scope): Scope {
  if (open.has(name)) throw new Unknown(name, unknownText(name));
  return { checker, open: new Set([...open, name]) };
}

/**
 * `styles.big` and `styles[size]` of a constant object. The second can be each of its values. If the app
 * changes the object, a list can come out that nobody saw here, and then the app throws when it is used.
 */
function memberValues(node: ts.PropertyAccessExpression | ts.ElementAccessExpression, scope: Scope): Set<Value> {
  if (!ts.isIdentifier(node.expression)) throw new Unknown(node, unknownText(node));
  let object = constant(node.expression, scope);
  while (ts.isAsExpression(object) || ts.isSatisfiesExpression(object) || ts.isParenthesizedExpression(object)) object = object.expression;
  if (!ts.isObjectLiteralExpression(object)) throw new Unknown(node, unknownText(node));
  const wanted = ts.isPropertyAccessExpression(node) ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
  const values = new Map<string, ts.Expression>();
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name) || ts.isPrivateIdentifier(property.name)) {
      throw new Unknown(node, unknownText(node));
    }
    values.set(property.name.text, property.initializer);
  }
  if (wanted === undefined) return union(node, ...[...values.values()].map(value => valuesOf(value, inside(node, scope))));
  const value = values.get(wanted);
  return value ? valuesOf(value, inside(node, scope)) : new Set([null]);
}
