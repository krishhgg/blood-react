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

/**
 * The variables that Tailwind's own classes set and read. A theme can have variables with the same names,
 * as all of its names start with `--tw-` when Tailwind has the prefix `tw`.
 */
export const TAILWINDS_VARIABLES: ReadonlySet<string> = new Set(`
  backdrop-blur backdrop-brightness backdrop-contrast backdrop-grayscale backdrop-hue-rotate backdrop-invert backdrop-opacity backdrop-saturate
  backdrop-sepia blur border-spacing-x border-spacing-y border-style brightness contain-layout contain-paint contain-size contain-style content contrast
  divide-x-reverse divide-y-reverse drop-shadow drop-shadow-alpha drop-shadow-color drop-shadow-size duration ease font-weight gradient-from
  gradient-from-position gradient-position gradient-stops gradient-to gradient-to-position gradient-via gradient-via-position gradient-via-stops
  grayscale hue-rotate inset-ring-color inset-ring-shadow inset-shadow inset-shadow-alpha inset-shadow-color invert leading mask-bottom
  mask-bottom-from-color mask-bottom-from-position mask-bottom-to-color mask-bottom-to-position mask-conic mask-conic-from-color
  mask-conic-from-position mask-conic-position mask-conic-stops mask-conic-to-color mask-conic-to-position mask-left mask-left-from-color
  mask-left-from-position mask-left-to-color mask-left-to-position mask-linear mask-linear-from-color mask-linear-from-position mask-linear-position
  mask-linear-stops mask-linear-to-color mask-linear-to-position mask-radial mask-radial-from-color mask-radial-from-position mask-radial-position
  mask-radial-shape mask-radial-size mask-radial-stops mask-radial-to-color mask-radial-to-position mask-right mask-right-from-color
  mask-right-from-position mask-right-to-color mask-right-to-position mask-top mask-top-from-color mask-top-from-position mask-top-to-color
  mask-top-to-position numeric-figure numeric-fraction numeric-spacing opacity ordinal outline-style pan-x pan-y pinch-zoom ring-color ring-inset
  ring-offset-color ring-offset-shadow ring-offset-width ring-shadow rotate-x rotate-y rotate-z saturate scale-x scale-y scale-z scroll-snap-strictness
  scrollbar-thumb scrollbar-track sepia shadow shadow-alpha shadow-color skew-x skew-y slashed-zero space-x-reverse space-y-reverse text-shadow-alpha
  text-shadow-color tracking translate-x translate-y translate-z`.trim().split(/\s+/).map(name => `--tw-${name}`));
