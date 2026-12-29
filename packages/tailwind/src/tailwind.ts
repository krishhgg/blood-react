/** Loads Tailwind, which reads the theme and the class names. */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { __unstable__loadDesignSystem } from 'tailwindcss';

export type TailwindDesign = Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;
export type CssNode = ReturnType<TailwindDesign['candidatesToAst']>[number][number];

/** The CSS that an app gives to Tailwind, without Preflight. `theme` is more CSS, such as `@theme { ... }`. */
export async function tailwindInput(theme = ''): Promise<string> {
  const defaults = await readFile(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8');
  return `@layer theme, base, utilities;\n@layer theme {\n${defaults}\n}\n@layer utilities {\n@tailwind utilities;\n}\n${theme}`;
}

export const loadDesign = async (theme?: string): Promise<TailwindDesign> =>
  __unstable__loadDesignSystem(await tailwindInput(theme));
