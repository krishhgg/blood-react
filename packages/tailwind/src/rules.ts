/** Turns the CSS that Tailwind makes for one class into rules of the style contract. */

import { STYLE_PROPERTIES } from '../../../style/v1/constants.js';
import { readConditions, type StyleCondition } from './conditions.js';
import { borderSides, checkProperty, hidesBorder, translateDeclaration } from './declarations.js';
import type { PlacedNodes } from './order.js';
import type { CssNode } from './tailwind.js';
import { Unsupported, identOf, keywordOf, lowerCase, readImportant, type StyleProperty, type StyleValue } from './values.js';
import { resolveVariables, type Variables } from './variables.js';

export type StyleEntry = StyleValue & {
  /** The `STYLE_PROP_*` number. */
  readonly property: number;
};

export interface StyleRule {
  readonly conditions: readonly StyleCondition[];
  readonly entries: readonly StyleEntry[];
  /** The place among all rules of one translation. Of two rules with equally many states, the later wins. */
  readonly order: number;
  /** What other classes on the element can change about this rule. V1 cannot carry it. */
  readonly links: RuleLinks;
}

type BorderState = 'hidden' | 'shown' | 'shown unless a variable hides it';

export interface RuleLinks {
  /** The `--tw-*` variables that the rule sets. */
  readonly sets: readonly string[];
  /** The `--tw-*` variables that the rule reads, with the properties whose values depend on them. */
  readonly reads: ReadonlyMap<string, readonly number[]>;
  /** What the rule says about the border styles of each side, by the number of the border width. */
  readonly borders: ReadonlyMap<number, BorderState>;
  /** Whether it sets `--tw-border-style` so that borders which read it can be hidden. */
  readonly canHideBorders: boolean;
}

/** Something that V1 cannot carry. */
export interface StyleGap {
  readonly className: string;
  readonly css: string;
  readonly reason: string;
}

export interface TranslatedClass {
  readonly name: string;
  /** False when Tailwind makes no CSS for the name. */
  readonly isKnown: boolean;
  readonly rules: readonly StyleRule[];
  readonly gaps: readonly StyleGap[];
}

interface Block { readonly place: number; readonly selector: string; readonly at: readonly string[]; readonly declarations: Declaration[] }
interface Declaration {
  /** The name without escapes, and in lower case unless it is a variable. */
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
  /** The declaration as Tailwind writes it. */
  readonly css: string;
}

/** Rules at one place have the same `order`, and stand in their own order. */
export function translateNodes(
  className: string, placed: readonly PlacedNodes[], theme: Variables['theme'],
): { rules: (UnplacedRule & { order: number })[]; gaps: StyleGap[] } {
  const registered = registeredVariables(placed.flatMap(({ nodes }) => nodes));
  const blocks: Block[] = [];
  for (const { nodes, place } of placed) collectBlocks(nodes, { place, selector: '', at: [] }, blocks);
  const rules: (UnplacedRule & { order: number })[] = [];
  const gaps: StyleGap[] = [];
  for (const block of blocks) {
    const others = blocks.filter(other => other !== block).flatMap(({ declarations }) => declarations);
    const translated = translateBlock(className, block, others, { theme, registered });
    gaps.push(...translated.gaps);
    if (translated.rule) rules.push({ ...translated.rule, order: block.place });
  }
  return { rules, gaps };
}

/** The variables of `@property`, with their initial values. Tailwind registers its own ones, so that no child inherits them. */
function registeredVariables(nodes: readonly CssNode[]): Map<string, string | undefined> {
  const registered = new Map<string, string | undefined>();
  for (const node of nodes) {
    if (node.kind !== 'at-rule' || node.name !== '@property') continue;
    const descriptors = new Map(node.nodes.flatMap(child => child.kind === 'declaration' ? [[child.property, child.value] as const] : []));
    if (descriptors.get('inherits') === 'false') registered.set(identOf(node.params), descriptors.get('initial-value'));
  }
  return registered;
}

function collectBlocks(nodes: readonly CssNode[], around: Omit<Block, 'declarations'>, blocks: Block[]): void {
  const { selector, at } = around;
  let block: Block | undefined;
  for (const node of nodes) {
    if (node.kind === 'declaration') {
      if (node.value === undefined) continue;
      if (!block) blocks.push(block = { ...around, declarations: [] });
      const name = identOf(node.property);
      block.declarations.push({
        property: name.startsWith('--') ? name : lowerCase(name), ...node.important ? { value: node.value, important: true } : readImportant(node.value),
        css: `${node.property}: ${node.value}${node.important ? ' !important' : ''}`,
      });
      continue;
    }
    block = undefined;
    if (node.kind === 'rule') {
      collectBlocks(node.nodes, { ...around, selector: selector === '' ? node.selector : `${selector} { ${node.selector}` }, blocks);
    } else if (node.kind === 'at-rule' && node.name !== '@property') {
      collectBlocks(node.nodes, { ...around, at: [...at, `${node.name} ${node.params}`] }, blocks);
    } else if (node.kind === 'context' || node.kind === 'at-root') {
      collectBlocks(node.nodes, around, blocks);
    }
  }
}

type UnplacedRule = Omit<StyleRule, 'order'>;
type Context = Pick<Variables, 'theme' | 'registered'>;
const NO_IMPORTANT = 'V1 has no !important';

type Report = (declaration: Declaration, reason: string) => void;

function translateBlock(
  className: string, block: Block, others: readonly Declaration[], context: Context,
): { rule?: UnplacedRule; gaps: StyleGap[] } {
  const { declarations } = block;
  const gaps: StyleGap[] = [];
  const report: Report = ({ css }, reason) => void gaps.push({ className, css, reason });

  const conditions = blockConditions(block, className);
  if (conditions === undefined) {
    const where = [...block.at, block.selector].join(' ');
    for (const declaration of declarations) report(declaration, `V1 has no condition for ${where}`);
    return { gaps };
  }
  const rule = translateDeclarations(className, conditions, declarations, others, context, report);
  const isEmpty = rule.entries.length + rule.links.borders.size + rule.links.sets.length === 0;
  return isEmpty ? { gaps } : { rule, gaps };
}

function translateDeclarations(
  className: string, conditions: readonly StyleCondition[], declarations: readonly Declaration[],
  others: readonly Declaration[], context: Context, report: Report,
): UnplacedRule {
  const own = declarations.filter(({ property }) => property.startsWith('--tw-'));
  const variables = { ...context, own: ownVariables(declarations), elsewhere: new Set(others.map(({ property }) => property)) };
  const isLineClamp = hasLineClamp(declarations, variables);
  const entries = new Map<number, StyleEntry>();
  const reads = new Map<string, number[]>();
  const borders = new Map<number, BorderState>();

  for (const declaration of declarations) {
    const { property, value, important } = declaration;
    if (property.startsWith('--')) {
      if (important) report(declaration, NO_IMPORTANT);
      else if (own.length === declarations.length) report(declaration, 'it only sets a variable for other classes to read');
      else if (!context.registered.has(property) && !isBorderStyle(declaration, className)) report(declaration, 'V1 has no CSS variables');
      continue;
    }
    if (important) {
      report(declaration, NO_IMPORTANT);
      continue;
    }
    if (isLineClamp && (property === 'display' || property === '-webkit-box-orient')) continue;
    try {
      checkProperty(property);
      if (sharesBorder(declaration, declarations, others)) throw new Unsupported('another rule of the class sets this border too');
      const resolved = resolveVariables(value, variables);
      const translated = translateDeclaration(property, resolved.text);
      const sides = borderSides(property).map(idOf);
      for (const side of sides) {
        borders.set(side, hidesBorder(resolved.text) ? 'hidden' : resolved.reads.length > 0 ? 'shown unless a variable hides it' : 'shown');
      }
      if (sides.length > 0) continue;
      const ids = translated.map(([css]) => idOf(css));
      translated.forEach(([, style], i) => entries.set(ids[i]!, { property: ids[i]!, ...style }));
      for (const name of resolved.reads) reads.set(name, [...reads.get(name) ?? [], ...ids]);
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      report(declaration, error.message);
    }
  }
  // A hidden border has no width, wherever the rule sets one.
  for (const [property, state] of borders) if (state === 'hidden') entries.set(property, { property, kind: 'milli_px', value: 0 });
  return { conditions, entries: [...entries.values()], links: { sets: own.map(({ property }) => property), reads, borders, canHideBorders: canHideBorders(variables.own.get('--tw-border-style')) } };
}

const canHideBorders = (style: string | undefined): boolean => style !== undefined && !/^(?:solid|dashed|dotted|double)$/.test(keywordOf(style));

/** Whether this is the variable of a class such as `border-solid`. Children don't inherit it, but the class that says so is `border`. */
function isBorderStyle({ property, value }: Declaration, className: string): boolean {
  return property === '--tw-border-style' && /^(?:solid|dashed|dotted|double|hidden|none)$/.test(value) && className.split(':').at(-1) === `border-${value}`;
}

/** Whether this is a border that is hidden or not solid somewhere in the class, and that `others` set too. */
function sharesBorder({ property }: Declaration, own: readonly Declaration[], others: readonly Declaration[]): boolean {
  const bordersOf = (name: string) => borderSides(name.replace(/width$/, 'style'));
  const sides = bordersOf(property);
  const isHere = (side: StyleProperty) => sides.some(name => name === side);
  return others.some(other => bordersOf(other.property).some(isHere)) &&
    [...own, ...others].some(other => borderSides(other.property).some(isHere) && keywordOf(other.value) !== 'solid');
}

function ownVariables(declarations: readonly Declaration[]): Map<string, string> {
  const own = declarations.filter(({ property }) => property.startsWith('--'));
  // The important ones win, whatever the order is.
  return new Map([...own.filter(({ important }) => !important), ...own.filter(({ important }) => important)]
    .map(({ property, value }) => [property, value]));
}

/** Whether the rule has the box that a clamp needs in CSS, as in `line-clamp-*`. `max-lines` needs none. */
function hasLineClamp(declarations: readonly Declaration[], variables: Variables): boolean {
  const values = new Map(declarations.filter(({ important }) => !important).map(({ property, value }) => [property, value]));
  const clamp = values.get('-webkit-line-clamp');
  if (clamp === undefined) return false;
  const [display, orient] = clamp === 'unset' ? ['block', 'horizontal'] : ['-webkit-box', 'vertical'];
  if (values.get('display') !== display || values.get('-webkit-box-orient') !== orient) return false;
  // Without a number of lines the box is one that V1 does not have.
  return clamp === 'unset' || isNumberOfLines(clamp, variables);
}

function isNumberOfLines(value: string, variables: Variables): boolean {
  try {
    return translateDeclaration('-webkit-line-clamp', resolveVariables(value, variables).text).some(([, style]) => style.kind === 'int32');
  } catch (error) {
    if (error instanceof Unsupported) return false;
    throw error;
  }
}

const idOf = (css: StyleProperty): number => STYLE_PROPERTIES[css].id;

function blockConditions({ selector, at }: Block, className: string): StyleCondition[] | undefined {
  if (!at.every(rule => rule.startsWith('@media '))) return undefined;
  return readConditions(selector, at.map(rule => rule.slice('@media '.length)), className);
}
