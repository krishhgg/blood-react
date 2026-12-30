/**
 * Turns Tailwind class names into values of the style contract, at build time.
 * `docs/architecture/style-contract.md` explains the terms.
 */

import { translateNodes, type TranslatedClass } from './rules.js';
import { loadDesign, themeVariables } from './tailwind.js';
import { Unsupported } from './values.js';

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
    if (variables.has(name) && variables.get(name) === undefined) throw new Unsupported(`V1 has no CSS variables, and the theme only refers to ${name}`);
    return variables.get(name);
  };

  function translate(names: Iterable<string>): Map<string, TranslatedClass> {
    const unique = [...new Set(names)];
    const nodes = new Map(design.candidatesToAst(unique).map((ast, i) => [unique[i]!, ast]));
    const inOrder = design.getClassOrder(unique)
      .flatMap(([name, place]) => typeof place === 'bigint' ? [{ name, place }] : [])
      .sort((a, b) => Number(a.place - b.place));
    const known = new Map<string, TranslatedClass>();
    let order = 0;
    for (const { name } of inOrder) {
      const { rules, gaps } = translateNodes(name, nodes.get(name)!, themeVariable, order);
      order += rules.length;
      known.set(name, { name, isKnown: true, rules, gaps });
    }
    return new Map(unique.map(name => [name, known.get(name) ?? { name, isKnown: false, rules: [], gaps: [] }]));
  }

  return { translate };
}
