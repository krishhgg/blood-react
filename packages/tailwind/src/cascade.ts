/** What the rules of several classes on one element give together. */

import { conditionText, isState, type StyleCondition } from './conditions.js';
import type { StyleEntry, StyleRule, TranslatedClass } from './rules.js';

/**
 * Two classes that change each other in CSS. The value depends on both, which a rule of one class
 * cannot say, so `finalValues` is wrong for `className` when the conditions of both hold.
 */
export interface StyleConflict {
  readonly className: string;
  readonly otherClass: string;
  readonly reason: string;
}

const BORDER_STYLE = '--tw-border-style';

const stateCount = (rule: StyleRule) => rule.conditions.filter(isState).length;

/** Above 0 when `a` wins over `b`, as section 3 of the contract says. */
const compareRules = (a: StyleRule, b: StyleRule) => stateCount(a) - stateCount(b) || a.order - b.order;

/** The values by property number when the conditions in `holds` are true, written as by `conditionText`. */
export function finalValues(classes: Iterable<TranslatedClass>, holds: ReadonlySet<string>): Map<number, StyleEntry> {
  const applies = (condition: StyleCondition) => holds.has(conditionText(condition));
  const rules = [...classes].flatMap(({ rules }) => rules).filter(rule => rule.conditions.every(applies));
  return new Map(rules.sort(compareRules).flatMap(rule => rule.entries.map(entry => [entry.property, entry] as const)));
}

/** Finds the classes of one element that `finalValues` cannot combine, whatever the conditions are. */
export function findConflicts(classes: Iterable<TranslatedClass>): StyleConflict[] {
  const all = [...classes].flatMap(({ name, rules }) => rules.map(rule => ({ name, rule })));
  return all.flatMap(({ name, rule }) => all.flatMap(({ name: otherClass, rule: other }) => {
    if (rule === other) return [];
    const reasons = [...variableConflicts(rule, other), ...borderConflicts(rule, other)];
    return reasons.map(reason => ({ className: name, otherClass, reason }));
  }));
}

/** `md:text-lg` keeps the line height of `leading-6`, because it reads `--tw-leading` first. */
function variableConflicts(reader: StyleRule, setter: StyleRule): string[] {
  const readerWins = compareRules(reader, setter) > 0;
  return setter.links.sets.filter(variable => {
    const properties = reader.links.reads.get(variable) ?? [];
    if (properties.length === 0) return false;
    if (readerWins) return !reader.links.sets.includes(variable);
    return !properties.every(id => setter.entries.some(entry => entry.property === id));
  }).map(variable => `it reads ${variable}, which the other class sets`);
}

/** V1 hides a border by its width, so a stronger rule cannot show it again or keep it hidden. */
function borderConflicts(rule: StyleRule, hiding: StyleRule): string[] {
  const wins = compareRules(rule, hiding) > 0;
  const reason = 'the other class hides a border, and V1 has no border style';
  // A rule that wins reads its own variable, if it sets one.
  const readsOther = !(wins && rule.links.sets.includes(BORDER_STYLE));
  const isHiddenByVariable = hiding.links.canHideBorders && readsOther &&
    [...rule.links.borders].some(([side, style]) => style === 'shown unless a variable hides it' && (wins || hiding.links.borders.get(side) !== 'hidden'));
  if (isHiddenByVariable) return [reason];
  if (!wins) return [];
  const isWrong = [...hiding.links.borders].some(([side, style]) => {
    const own = rule.links.borders.get(side);
    const hasWidth = rule.entries.some(entry => entry.property === side);
    if (style !== 'hidden' || own === 'hidden' || (own === undefined && !hasWidth)) return false;
    const staysShown = own === 'shown' || (own !== undefined && !(readsOther && hiding.links.sets.includes(BORDER_STYLE)));
    return !(hasWidth && staysShown);
  });
  return isWrong ? [reason] : [];
}
