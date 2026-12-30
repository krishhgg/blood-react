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

/** One of Tailwind's `ThemeOptions`. */
const REFERENCE = 2;

/**
 * The variables of the theme as Tailwind writes them, with functions such as `--spacing(3)` replaced.
 * It doesn't write those of `@theme reference`, so these have no value. Another stylesheet has to write them.
 */
export function themeVariables(design: TailwindDesign): Map<string, string | undefined> {
  const entries = [...design.theme.entries()];
  // Tailwind replaces the functions in utilities. No class can have this name, because of the space.
  const name = 'theme variables';
  design.utilities.static(name, () => entries.flatMap(([property, { value, options }]) =>
    options & REFERENCE ? [] : [{ kind: 'declaration', property, value, important: false }]));
  const nodes = design.candidatesToAst([design.theme.prefix ? `${design.theme.prefix}:${name}` : name]).flat();
  const written = nodes.flatMap(node => node.kind === 'rule' ? node.nodes : []);
  return new Map([
    ...entries.map(([property]) => [property, undefined] as const),
    ...written.flatMap(node => node.kind === 'declaration' ? [[node.property, node.value] as const] : []),
  ]);
}

const variables = (names: string): ReadonlySet<string> => new Set(names.trim().split(/\s+/).map(name => `--tw-${name}`));

/** The variables of Tailwind's own classes that have no value on an element unless a class of that element sets them. */
export const EMPTY_VARIABLES = variables(`
  backdrop-blur backdrop-brightness backdrop-contrast backdrop-grayscale backdrop-hue-rotate backdrop-invert backdrop-opacity backdrop-saturate
  backdrop-sepia blur brightness contain-layout contain-paint contain-size contain-style contrast drop-shadow drop-shadow-color drop-shadow-size
  duration ease font-weight gradient-position gradient-stops gradient-via-stops grayscale hue-rotate inset-ring-color inset-shadow-color invert leading
  numeric-figure numeric-fraction numeric-spacing opacity ordinal pan-x pan-y pinch-zoom ring-color ring-inset rotate-x rotate-y rotate-z saturate sepia
  shadow-color skew-x skew-y slashed-zero text-shadow-color tracking`);

/** The other variables of Tailwind's own classes. Most have an initial value, but only when some class on the page registers them. */
export const OTHER_VARIABLES = variables(`
  border-spacing-x border-spacing-y border-style content divide-x-reverse divide-y-reverse drop-shadow-alpha gradient-from gradient-from-position
  gradient-to gradient-to-position gradient-via gradient-via-position inset-ring-shadow inset-shadow inset-shadow-alpha mask-bottom
  mask-bottom-from-color mask-bottom-from-position mask-bottom-to-color mask-bottom-to-position mask-conic mask-conic-from-color
  mask-conic-from-position mask-conic-position mask-conic-stops mask-conic-to-color mask-conic-to-position mask-left mask-left-from-color
  mask-left-from-position mask-left-to-color mask-left-to-position mask-linear mask-linear-from-color mask-linear-from-position mask-linear-position
  mask-linear-stops mask-linear-to-color mask-linear-to-position mask-radial mask-radial-from-color mask-radial-from-position mask-radial-position
  mask-radial-shape mask-radial-size mask-radial-stops mask-radial-to-color mask-radial-to-position mask-right mask-right-from-color
  mask-right-from-position mask-right-to-color mask-right-to-position mask-top mask-top-from-color mask-top-from-position mask-top-to-color
  mask-top-to-position outline-style ring-offset-color ring-offset-shadow ring-offset-width ring-shadow scale-x scale-y scale-z scroll-snap-strictness
  scrollbar-thumb scrollbar-track shadow shadow-alpha space-x-reverse space-y-reverse text-shadow-alpha translate-x translate-y translate-z`);
