/** Reads the selectors and media queries that Tailwind writes as conditions of the style contract. */

import { STYLE_CONDITIONS } from '../../../style/v1/constants.js';
import { identOf } from './values.js';

export type ConditionName = (typeof STYLE_CONDITIONS)[number]['name'];

export interface StyleCondition {
  readonly name: ConditionName;
  /** For `data-*` and `aria-*`: the name after the dash. */
  readonly attribute?: string;
  /** For `data-*` and `aria-*`: the value to have. Without it the attribute only has to be there. */
  readonly value?: string;
  /** For `group-*`: the name in `group/name`. */
  readonly group?: string;
}

const KINDS = new Map(STYLE_CONDITIONS.map(condition => [condition.name as string, condition.kind]));
const BREAKPOINTS = new Map(STYLE_CONDITIONS.flatMap(condition =>
  'min_width_px' in condition ? [[condition.min_width_px as number, condition.name] as const] : []));

export const isState = (condition: StyleCondition): boolean => KINDS.get(condition.name) === 'state';

/**
 * The condition as a Tailwind variant, such as `group-data-[size=big]/card`. A value with a `]` is in quotes, so that
 * different conditions never have the same text. No value has a `"` itself.
 */
export function conditionText({ name, attribute, value, group }: StyleCondition): string {
  const test = attribute === undefined ? '' : value === undefined ? `[${attribute}]`
    : value.includes(']') ? `[${attribute}="${value}"]` : `[${attribute}=${value}]`;
  return name.replace('*', '') + test + (group === undefined ? '' : `/${group}`);
}

const CLASS = String.raw`\.(?:\\[0-9a-fA-F]{1,6}[ \t\r\n\f]?|\\.|[\w-]|[^\0-\x7f])+`;
const LEADING_CLASS = new RegExp(`^${CLASS}`);
const GROUP = new RegExp(String.raw`^:where\((${CLASS})\)`);
const STATE = /^:(hover|focus-visible|focus|active|disabled|checked)(?![\w(-])/;
const ATTRIBUTE = /^\[(data|aria)-([a-z0-9_-]+)(?:="([^"\\]*)")?\]/;

const className = (selector: string) => identOf(selector.slice(1));

/** The conditions of a rule for the class `name`, or undefined when the contract has no name for one. */
export function readConditions(selector: string, media: readonly string[], name: string): StyleCondition[] | undefined {
  const states = readSelector(selector, name);
  const widths = media.filter(query => query !== '(hover: hover)').map(readMedia);
  if (states === undefined || widths.includes(undefined)) return undefined;
  // `hover` of the contract needs a pointer that can hover, which this media query asks.
  const usesHover = states.some(state => state.name === 'hover' || state.name === 'group-hover');
  if (usesHover !== media.includes('(hover: hover)')) return undefined;
  return [...widths as StyleCondition[], ...states];
}

function readMedia(query: string): StyleCondition | undefined {
  if (query === '(prefers-color-scheme: dark)') return { name: 'dark' };
  const [, amount, unit] = /^\(width >= (\d*\.?\d+)(rem|px)\)$/.exec(query) ?? [];
  const name = BREAKPOINTS.get(Number(amount) * (unit === 'rem' ? 16 : 1));
  return name && { name };
}

/** Reads `.name:hover` and `:is(:where(.group):hover .name)`, also inside each other. */
function readSelector(selector: string, name: string): StyleCondition[] | undefined {
  if (!selector.startsWith(':is(')) {
    const [own] = LEADING_CLASS.exec(selector) ?? [];
    return own !== undefined && className(own) === name ? readStates(selector.slice(own.length)) : undefined;
  }
  const end = closingParenthesis(selector, 3);
  const inside = selector.slice(4, end);
  if (inside.startsWith('.')) {
    // Tailwind puts a class around which it sees a space in `:is()`, such as `.\32 xl\:p-1` for `2xl:p-1`.
    const inner = readSelector(inside, name);
    const own = readStates(selector.slice(end + 1));
    return inner && own && [...inner, ...own];
  }
  const [marker, groupClass] = GROUP.exec(inside) ?? [];
  if (marker === undefined || groupClass === undefined) return undefined;
  const [, group] = /^group(?:\/(.+))?$/s.exec(className(groupClass)) ?? [undefined, null];
  const space = descendantSpace(inside, marker.length);
  const groupStates = readStates(inside.slice(marker.length, space));
  const inner = readSelector(inside.slice(space + 1), name);
  const own = readStates(selector.slice(end + 1));
  // Conditions hold on their own, so two states of one group could be met by two ancestors.
  if (group === null || groupStates?.length !== 1 || !inner || !own) return undefined;
  const ofGroup = groupStates.map(state =>
    ({ ...state, name: `group-${state.name}` as ConditionName, ...group !== undefined && { group } }));
  return [...ofGroup, ...inner, ...own];
}

function readStates(text: string): StyleCondition[] | undefined {
  const states: StyleCondition[] = [];
  while (text !== '') {
    const [stateText, state] = STATE.exec(text) ?? [];
    const [attributeText, kind, attribute, value] = ATTRIBUTE.exec(text) ?? [];
    if (stateText !== undefined) {
      states.push({ name: state as ConditionName });
      text = text.slice(stateText.length);
    } else if (attributeText !== undefined) {
      states.push({ name: `${kind}-*` as ConditionName, attribute, ...value !== undefined && { value } });
      text = text.slice(attributeText.length);
    } else {
      return undefined;
    }
  }
  return states;
}

/** Calls `visit` for each character outside of strings and escapes, until it returns true. */
function find(text: string, start: number, visit: (char: string) => boolean): number {
  let isQuoted = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (char === '\\') i++;
    else if (char === '"') isQuoted = !isQuoted;
    else if (!isQuoted && visit(char)) return i;
  }
  return text.length;
}

function closingParenthesis(text: string, open: number): number {
  let depth = 0;
  return find(text, open, char => {
    if (char === '(') depth++;
    if (char === ')') depth--;
    return depth === 0;
  });
}

const descendantSpace = (text: string, start: number) => find(text, start, char => char === ' ');
