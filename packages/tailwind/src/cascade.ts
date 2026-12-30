/** What the rules of several classes on one element give together. */

import { conditionText, isState, type StyleCondition } from './conditions.js';
import { hidesBorder, showsBorder } from './declarations.js';
import { Unsupported, keywordOf } from './values.js';
import type { StyleEntry, StyleRule, TranslatedClass } from './rules.js';

/**
 * Two classes that change each other in CSS. The value depends on both, which a rule of one class
 * cannot say, so `finalValues` is wrong for `className` when the conditions of both hold.
 */
export interface StyleConflict {
  readonly className: string;
  readonly otherClass: string;
  readonly reason: string;
  /** The numbers of the properties whose values can be wrong. */
  readonly properties: readonly number[];
}

const stateCount = (rule: StyleRule) => rule.conditions.filter(isState).length;

/** Above 0 when `a` wins over `b`, as section 3 of the contract says. */
const compareRules = (a: StyleRule, b: StyleRule) => stateCount(a) - stateCount(b) || a.order - b.order;

/** The values by property number when the conditions in `holds` are true, written as by `conditionText`. */
export function finalValues(classes: Iterable<TranslatedClass>, holds: ReadonlySet<string>): Map<number, StyleEntry> {
  const applies = (condition: StyleCondition) => holds.has(conditionText(condition));
  const rules = rulesInOrder(classes).filter(rule => rule.conditions.every(applies));
  return new Map(rules.flatMap(rule => rule.entries.map(entry => [entry.property, entry] as const)));
}

/** The rules of the classes on one element. Of those whose conditions hold, a later one wins. */
export const rulesInOrder = (classes: Iterable<TranslatedClass>): StyleRule[] =>
  [...classes].flatMap(({ rules }) => rules).sort(compareRules);

/** Finds the classes of one element that `finalValues` cannot combine, whatever the conditions are. */
export function findConflicts(classes: Iterable<TranslatedClass>): StyleConflict[] {
  const all = [...classes].flatMap(({ name, rules }) => rules.map(rule => ({ name, rule })));
  return all.flatMap(({ name, rule }) => all.flatMap(({ name: otherClass, rule: other }) => {
    if (rule === other) return [];
    const conflicts = [...variableConflicts(rule, other), ...borderConflicts(rule, other)];
    return conflicts.map(conflict => ({ className: name, otherClass, ...conflict }));
  }));
}

type RuleConflict = Pick<StyleConflict, 'reason' | 'properties'>;

/** Whether `rule` gets the variable from `other`, which sets it. */
const isFromOther = (variable: string, rule: StyleRule, other: StyleRule) =>
  other.links.sets.has(variable) && !(compareRules(rule, other) > 0 && rule.links.sets.has(variable));

/** `md:text-lg` keeps the line height of `leading-6`, because it reads `--tw-leading` first. */
function variableConflicts(rule: StyleRule, other: StyleRule): RuleConflict[] {
  const wins = compareRules(rule, other) > 0;
  return [...rule.links.reads].filter(([variable]) => isFromOther(variable, rule, other)).flatMap(([variable, ids]) => {
    const properties = ids.filter(id => wins || !other.entries.some(({ property }) => property === id));
    return properties.length === 0 ? [] : [{ reason: `it reads ${variable}, which the other class sets`, properties }];
  });
}

/** Of the value of a variable as it was written, which can be no CSS at all. */
function keywordOrNothing(text: string): string {
  try {
    return keywordOf(text);
  } catch (error) {
    if (error instanceof Unsupported) return '';
    throw error;
  }
}

/** V1 hides a border by its width, so a stronger rule cannot show it again or keep it hidden. */
function borderConflicts(rule: StyleRule, other: StyleRule): RuleConflict[] {
  const wins = compareRules(rule, other) > 0;
  const byVariable = [...rule.links.borders].filter(([side, { isHidden, reads }]) => (wins || !other.links.borders.has(side)) &&
    reads.some(variable => {
      const style = keywordOrNothing(other.links.sets.get(variable) ?? '');
      return isFromOther(variable, rule, other) && !(isHidden ? hidesBorder(style) : showsBorder(style));
    }));
  const byStyle = [...other.links.borders].filter(([side, { isHidden }]) => {
    const hasWidth = rule.entries.some(({ property }) => property === side);
    return wins && isHidden && rule.links.borders.has(side) !== hasWidth;
  });
  const properties = [...new Set([...byVariable, ...byStyle].map(([side]) => side))];
  return properties.length === 0 ? [] : [{ reason: 'the other class changes whether a border is hidden, and V1 has no border style', properties }];
}
