/** Replaces `var()` in a value. */

import { isFunctionNode, isSimpleBlockNode, isTokenNode, type ComponentValue, type FunctionNode } from '@csstools/css-parser-algorithms';
import { isTokenComma, isTokenDelim, isTokenIdent, isTokenSemicolon, tokenize } from '@csstools/css-tokenizer';
import { EMPTY_VARIABLES, OTHER_VARIABLES } from './tailwind.js';
import { Unsupported, identOf, isSpace, isWideKeyword, keywordOf, lowerCase, parseList, withoutEscapes } from './values.js';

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
  /** The variables that Tailwind finds in the same value. */
  readonly found: ReadonlySet<string>;
  /** The variables around this place, to find one that refers to itself. */
  readonly open: readonly string[];
}

const NONE: ReadonlyMap<string, string> = new Map();

class NoValue extends Unsupported {}

export function resolveVariables(text: string, variables: Variables): Resolved {
  const reads: string[] = [];

  function resolveText(value: string, scope: Omit<Scope, 'found'>): string {
    const nodes = parseList(value);
    checkSyntax(nodes);
    return resolveNodes(nodes, { ...scope, found: findVariables(value) });
  }

  function resolveNodes(nodes: readonly ComponentValue[], scope: Scope): string {
    return nodes.map(node => {
      if (isSimpleBlockNode(node)) return `${node.startToken[1]}${resolveNodes(node.value, scope)}${node.endToken[1]}`;
      if (!isFunctionNode(node)) return node.toString();
      if (isVar(node)) return resolveVar(node.value, scope);
      return `${node.name[1]}${resolveNodes(node.value, scope)})`;
    }).reduce(joinTokens, '');
  }

  function resolveVar(argument: readonly ComponentValue[], scope: Scope): string {
    const { name, fallback } = readVar(argument);
    if (scope.open.includes(name)) throw new Unsupported(`${name} refers to itself`);
    const text = textOf(name, scope);
    if (text !== undefined) return text;
    if (fallback === undefined) throw new NoValue(`${name} has no value`);
    return resolveNodes(fallback, scope);
  }

  /** The value of a variable. It has none when a variable in it has none. */
  function textOf(name: string, scope: Scope): string | undefined {
    const source = sourceOf(name, scope);
    try {
      return source && resolveText(source.value, source);
    } catch (error) {
      if (error instanceof NoValue) return undefined;
      throw error;
    }
  }

  function sourceOf(name: string, { own, open, found }: Scope): Omit<Scope, 'found'> & { value: string } | undefined {
    if (own !== NONE && variables.elsewhere.has(name)) throw new Unsupported(`another rule of the class sets ${name}`);
    if (EMPTY_VARIABLES.has(name) || OTHER_VARIABLES.has(name)) {
      // The initial value of any other one depends on the page. A theme can have all these names too,
      // as with the prefix `tw` its names start with --tw-.
      const isEmpty = EMPTY_VARIABLES.has(name) && (own.has(name) || variables.theme(name) === undefined);
      const isKept = own !== NONE && (variables.registered.has(name) || isEmpty);
      if (!isKept) throw new Unsupported(`V1 has no CSS variables, and other classes of the page can change ${name}`);
      reads.push(name);
    } else if (!own.has(name)) {
      const value = variables.theme(name);
      if (value === undefined) throw new Unsupported(`V1 has no CSS variables, and ${name} is not in the theme`);
      // Tailwind only writes the variables of the theme that it finds in the CSS.
      if (!found.has(name)) throw new Unsupported(`Tailwind does not see that the class uses ${name}`);
      // The root element has nothing to inherit, so there `unset` leaves the variable without a value.
      if (isWideKeyword(keywordOf(withoutEscapes(value)))) return undefined;
      // On the root element a variable is another one, even if the name is the same.
      return { value, own: NONE, open: own === NONE ? [...open, name] : [name] };
    }
    const value = ownValue(name, own.get(name));
    return value === undefined ? undefined : { value, own, open: [...open, name] };
  }

  /** `initial` leaves only the value of `@property`. The other keywords ask for the variable of the parent. */
  function ownValue(name: string, value: string | undefined): string | undefined {
    const keyword = value && keywordOf(withoutEscapes(value));
    if (keyword === undefined || keyword === 'initial') return variables.registered.get(name);
    if (isWideKeyword(keyword)) throw new Unsupported(`V1 has no CSS variables, and ${name} is ${value}`);
    return value;
  }

  return { text: withoutEscapes(resolveText(text, { own: variables.own, open: [] })), reads };
}

const isVar = (node: FunctionNode) => lowerCase(node.getName()) === 'var';

/** Splits what stands in `var()`. */
function readVar(argument: readonly ComponentValue[]): { name: string; fallback?: readonly ComponentValue[] } {
  const comma = argument.findIndex(node => isTokenNode(node) && isTokenComma(node.value));
  const beforeComma = argument.slice(0, comma < 0 ? undefined : comma);
  const [first, ...others] = beforeComma.filter(node => !isSpace(node));
  const token = first && isTokenNode(first) ? first.value : undefined;
  // Without escapes, as the theme has it: --spacing-1.5 and not --spacing-1\\.5.
  const name = token && isTokenIdent(token) ? token[4].value : '';
  if (others.length > 0 || !/^--./.test(name)) throw new Unsupported(`var(${argument.join('')}) needs one name`);
  if (comma < 0) return { name };
  const fallback = argument.slice(comma + 1);
  if (fallback.some(node => isTokenNode(node) && (isTokenSemicolon(node.value) || (isTokenDelim(node.value) && node.value[4].value === '!')))) {
    throw new Unsupported(`the fallback of ${name} is not valid`);
  }
  return { name, fallback };
}

/** Finds what Tailwind finds: `var(--x)`, but neither `VAR(--x)` nor the one in `2*var(--x)`. */
function findVariables(value: string): Set<string> {
  const found = new Set<string>();
  /** For each open bracket, whether it is inside `var()`. */
  const open: boolean[] = [];
  let word = '';
  // Escapes and strings belong to the word around them.
  for (const [part] of value.matchAll(/\\[^]|"(?:\\[^]|[^\\"])*"|'(?:\\[^]|[^\\'])*'|[^]/g)) {
    if (!/^[ \t\n:,=<>/()]$/.test(part)) {
      word += part;
      continue;
    }
    if (part === '(') open.push(open.at(-1) === true || word === 'var');
    else if (open.at(-1) && word.startsWith('--')) found.add(identOf(word));
    if (part === ')') open.pop();
    word = '';
  }
  return found;
}

/** A mistake in a fallback makes the whole value wrong, also when the fallback is not used. */
function checkSyntax(nodes: readonly ComponentValue[]): void {
  for (const node of nodes) {
    if (!isFunctionNode(node) && !isSimpleBlockNode(node)) continue;
    if (isFunctionNode(node) && isVar(node)) readVar(node.value);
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
