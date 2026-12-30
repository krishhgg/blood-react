/**
 * Turns Tailwind class names into values of the style contract, at build time.
 * `docs/architecture/style-contract.md` explains the terms.
 */

import { translateNodes, type TranslatedClass } from './rules.js';
import { loadDesign } from './tailwind.js';
import { Unsupported } from './values.js';

export { conditionText, type ConditionName, type StyleCondition } from './conditions.js';
export type { StyleEntry, StyleGap, StyleRule, TranslatedClass } from './rules.js';
export type { StyleValue } from './values.js';

/** One of Tailwind's `ThemeOptions`. */
const REFERENCE = 2;

export interface Translator {
  /** Translates each name once. The places of the rules only compare within one call. */
  translate(names: Iterable<string>): Map<string, TranslatedClass>;
}

/** `theme` is CSS for Tailwind, such as `@theme { --color-brand: #123456 }`. */
export async function loadTranslator(theme?: string): Promise<Translator> {
  const design = await loadDesign(theme);
  // Not `resolveThemeValue`, which takes the end of `--color-brand/1` for an opacity.
  const variables = new Map(design.theme.entries());
  const themeVariable = (name: string) => {
    const variable = variables.get(name);
    // Tailwind doesn't write the variables of `@theme reference`. Another stylesheet has to.
    if (variable && variable.options & REFERENCE) throw new Unsupported(`V1 has no CSS variables, and the theme only refers to ${name}`);
    return variable?.value;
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
