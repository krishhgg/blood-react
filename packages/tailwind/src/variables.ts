/** Replaces `var()` in a value. */

import { isCommentNode, isFunctionNode, isSimpleBlockNode, isTokenNode, type ComponentValue, type FunctionNode } from '@csstools/css-parser-algorithms';
import { isTokenComma, isTokenDelim, isTokenIdent, isTokenSemicolon, tokenize } from '@csstools/css-tokenizer';
import { Unsupported, isSpace, isWideKeyword, parseList } from './values.js';

export interface Variables {
  /** The value of a theme variable, by its name in the CSS. */
  readonly theme: (name: string) => string | undefined;
  /** The variables that this rule sets. */
  readonly own: ReadonlyMap<string, string>;
  /** The variables that other rules of the same class set. */
  readonly elsewhere: ReadonlySet<string>;
  /** The variables that `@property` keeps from children, with their initial values. */
  readonly registered: ReadonlyMap<string, string | undefined>;
}

export interface Resolved {
  readonly text: string;
  /** The `--tw-*` variables that the value reads. Another class on the element may set them. */
  readonly reads: readonly string[];
}

interface Scope {
  /** What the rule sets. The theme stands on the root element, so its values don't see that. */
  readonly own: ReadonlyMap<string, string>;
  /** The variables around this place, to find one that refers to itself. */
  readonly open: readonly string[];
}

const NONE: ReadonlyMap<string, string> = new Map();

/** The only variable that Tailwind sets in classes that work, and does not register there. */
export const BORDER_STYLE = '--tw-border-style';

export function resolveVariables(text: string, variables: Variables): Resolved {
  const reads: string[] = [];

  function resolveText(value: string, scope: Scope): string {
    const nodes = parseList(value);
    checkSyntax(nodes);
    return resolveNodes(nodes, scope);
  }

  function resolveNodes(nodes: readonly ComponentValue[], scope: Scope): string {
    return nodes.map(node => {
      if (isSimpleBlockNode(node)) return `${node.startToken[1]}${resolveNodes(node.value, scope)}${node.endToken[1]}`;
      if (!isFunctionNode(node)) return node.toString();
      if (isVar(node)) return resolveVar(node.value, scope);
      return `${node.name[1]}${resolveNodes(node.value, scope)})`;
    }).reduce(joinTokens, '');
  }

  function resolveVar(argument: readonly ComponentValue[], { own, open }: Scope): string {
    const { name, fallback } = readVar(argument);
    if (open.includes(name)) throw new Unsupported(`${name} refers to itself`);
    if (own !== NONE && variables.elsewhere.has(name)) throw new Unsupported(`another rule of the class sets ${name}`);
    const isTailwinds = name.startsWith('--tw-');
    // With `prefix(tw)` the variables of the theme start with --tw- too.
    const theme = own.has(name) || variables.registered.has(name) ? undefined : variables.theme(name);
    if (theme !== undefined) return resolveText(theme, { own: NONE, open: [...open, name] });
    // `border-dashed` sets it without registering it, as only `border` does.
    if (name === BORDER_STYLE && !own.has(name) && !variables.registered.has(name)) {
      throw new Unsupported(`V1 has no CSS variables, and a parent can set ${name}`);
    }
    if (isTailwinds && own !== NONE) reads.push(name);
    const value = ownValue(name, own.get(name)?.trim());
    if (value !== undefined) return resolveText(value, { own, open: [...open, name] });
    if (!isTailwinds && !own.has(name)) throw new Unsupported(`V1 has no CSS variables, and ${name} is not in the theme`);
    if (fallback === undefined) throw new Unsupported(`${name} has no value`);
    return resolveNodes(fallback, { own, open });
  }

  /** `initial` leaves only the value of `@property`. The other keywords ask for the variable of the parent. */
  function ownValue(name: string, value: string | undefined): string | undefined {
    if (value === undefined || value.toLowerCase() === 'initial') return variables.registered.get(name);
    if (isWideKeyword(value)) throw new Unsupported(`V1 has no CSS variables, and ${name} is ${value}`);
    return value;
  }

  return { text: resolveText(text, { own: variables.own, open: [] }), reads };
}

const isVar = (node: FunctionNode) => node.getName().toLowerCase() === 'var';

/** Splits what stands in `var()`. */
function readVar(argument: readonly ComponentValue[]): { name: string; fallback?: readonly ComponentValue[] } {
  const comma = argument.findIndex(node => isTokenNode(node) && isTokenComma(node.value));
  const beforeComma = argument.slice(0, comma < 0 ? undefined : comma);
  const [first, ...others] = beforeComma.filter(node => !isSpace(node));
  const token = first && isTokenNode(first) ? first.value : undefined;
  // Without escapes, as the theme has it: --spacing-1.5 and not --spacing-1\\.5.
  const name = token && isTokenIdent(token) ? token[4].value : '';
  if (others.length > 0 || !/^--./.test(name)) throw new Unsupported(`var(${argument.join('')}) needs one name`);
  if (beforeComma.some(isCommentNode)) throw notFound(name);
  if (comma < 0) return { name };
  const fallback = argument.slice(comma + 1);
  if (fallback.some(node => isTokenNode(node) && (isTokenSemicolon(node.value) || (isTokenDelim(node.value) && node.value[4].value === '!')))) {
    throw new Unsupported(`the fallback of ${name} is not valid`);
  }
  return { name, fallback };
}

/** Tailwind only writes the variables of the theme that it finds in the CSS, and it doesn't find `VAR(--x)` or `var(--x/**\/)`. */
const notFound = (name: string) => new Unsupported(`Tailwind only finds ${name} when it is written as var(${name})`);

/** A mistake in a fallback makes the whole value wrong, also when the fallback is not used. */
function checkSyntax(nodes: readonly ComponentValue[]): void {
  for (const node of nodes) {
    if (!isFunctionNode(node) && !isSimpleBlockNode(node)) continue;
    if (isFunctionNode(node) && isVar(node)) {
      const { name } = readVar(node.value);
      if (node.name[1] !== 'var(') throw notFound(name);
    }
    checkSyntax(node.value);
  }
}

/** Joins two pieces of CSS. A comment keeps `12` and `px` from becoming one token, as they stay two in a browser. */
function joinTokens(before: string, after: string): string {
  if (before === '' || after === '') return before + after;
  const count = (css: string) => tokenize({ css }).length;
  // Each count has one token for the end.
  return count(before + after) === count(before) + count(after) - 1 ? before + after : `${before}/**/${after}`;
}
