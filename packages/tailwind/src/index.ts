/**
 * Turns Tailwind class names into values of the style contract, at build time.
 * `docs/architecture/style-contract.md` explains the terms.
 */

import { placeRules, type Splits } from './order.js';
import { translateNodes, type TranslatedClass } from './rules.js';
import { loadDesign, themeVariables } from './tailwind.js';
import { Unsupported, readImportant } from './values.js';

export { finalValues, findConflicts, rulesInOrder, type StyleConflict } from './cascade.js';
export { conditionText, type ConditionName, type StyleCondition } from './conditions.js';
export type { StyleEntry, StyleGap, StyleRule, TranslatedClass } from './rules.js';
export type { StyleValue } from './values.js';

export interface Translator {
  /** Translates each name once. The places of the rules only compare within one call. */
  translate(names: Iterable<string>): Map<string, TranslatedClass>;
}

/** `theme` is CSS for Tailwind, such as `@theme { --color-brand: #123456 }`. */
export async function loadTranslator(theme?: string): Promise<Translator> {
  const design = await loadDesign(theme);
  const variables = themeVariables(design);
  const themeVariable = (name: string) => {
    const value = variables.get(name);
    if (variables.has(name) && value === undefined) throw new Unsupported(`V1 has no CSS variables, and the theme only refers to ${name}`);
    return value && readImportant(value).value;
  };

  const splits: Splits = new Map();

  function translate(names: Iterable<string>): Map<string, TranslatedClass> {
    const unique = [...new Set(names)];
    const known = new Map([...placeRules(design, unique, splits)].map(([name, placed]) => [name, translateNodes(name, placed, themeVariable)]));
    [...known.values()].flatMap(({ rules }) => rules).sort((a, b) => a.order - b.order).forEach((rule, i) => { rule.order = i; });
    return new Map(unique.map(name => [name, { name, isKnown: known.has(name), ...known.get(name) ?? { rules: [], gaps: [] } }]));
  }

  return { translate };
}
