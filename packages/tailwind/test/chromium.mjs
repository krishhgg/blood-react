#!/usr/bin/env node
/**
 * Compares the translation with Chromium: Tailwind's own CSS on real elements against the wire values.
 * The answers are kept in `chromium.json`, and `chromium.test.mjs` compares them again without a browser.
 *
 * Usage, after `pnpm build`:
 *   node test/chromium.mjs CHROMIUM          # ask again and write the answers
 *   node test/chromium.mjs CHROMIUM --check  # also ask about more lists and every class that gives a value, write nothing
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { compile } from 'tailwindcss';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';
import { tailwindInput } from '../dist/packages/tailwind/src/tailwind.js';
import { askChromium, versionOf } from './browser.mjs';
import { THEME, buildCases, translateCases } from './cases.mjs';
import { COLORS, PROPERTIES, differences } from './compare.mjs';

export const RECORD = new URL('./chromium.json', import.meta.url);

/** The CSS that an app would load, with Preflight. */
export async function tailwindCss(cases) {
  const preflight = fs.readFileSync(createRequire(import.meta.url).resolve('tailwindcss/preflight.css'), 'utf8');
  const compiler = await compile(`${await tailwindInput(THEME)}\n@layer base {\n${preflight}\n}`);
  return compiler.build(cases.flatMap(({ classes }) => classes));
}

/** Changes with everything that an answer depends on: the version of Tailwind, the theme, the cases and the properties. */
export const questionHash = (css, cases) => createHash('sha256').update(JSON.stringify([css, cases, PROPERTIES, COLORS])).digest('hex');

/**
 * Compares each case. A property that a conflict names may differ, which is counted.
 * `-webkit-line-clamp` needs a `display` that the contract drops, so that is not compared.
 */
export async function compareCases(cases, { plain, answers }) {
  const problems = [];
  const counts = { cases: cases.length, values: 0, conflicting: 0, 'conflicting and different': 0 };
  const translated = await translateCases(cases);
  translated.forEach(({ values, conflicts }, i) => {
    const { classes, width, dark, states } = cases[i];
    const isClamped = classes.some(name => name.includes('line-clamp-'));
    const found = differences(values, answers[i], plain).filter(({ property }) => !(isClamped && property === STYLE_PROPERTIES.display.id));
    const allowed = new Set(conflicts.flatMap(({ properties }) => properties));
    const where = `${classes.join(' ')} (${[`${width}px`, ...dark ? ['dark'] : [], ...states].join(', ')})`;
    problems.push(...found.filter(({ property }) => !allowed.has(property)).map(({ text }) => `${where}: ${text}`));
    counts.values += values.size;
    if (conflicts.length > 0) counts.conflicting++;
    if (found.some(({ property }) => allowed.has(property))) counts['conflicting and different']++;
  });
  return { problems, counts };
}

/** One line for each case, so that a change is easy to read. */
function format({ browser, question, plain, cases, answers }) {
  const lines = cases.map((item, i) => `    ${JSON.stringify({ ...item, answer: answers[i] })}`);
  return `{\n  "browser": ${JSON.stringify(browser)},\n  "question": ${JSON.stringify(question)},\n  "plain": ${JSON.stringify(plain)},\n  "cases": [\n${lines.join(',\n')}\n  ]\n}\n`;
}

async function main() {
  const [executable, ...rest] = process.argv.slice(2);
  if (executable === undefined || executable.startsWith('--') || rest.some(arg => arg !== '--check')) {
    console.error('Usage: node test/chromium.mjs CHROMIUM [--check]');
    process.exit(2);
  }
  const isCheck = rest.includes('--check');
  const cases = await buildCases({ thorough: isCheck });
  const browser = versionOf(executable);
  const css = await tailwindCss(cases);
  const result = await askChromium(executable, css, cases, PROPERTIES, COLORS);
  if (!isCheck) fs.writeFileSync(RECORD, format({ browser, question: questionHash(css, cases), cases, ...result }));
  const { problems, counts } = await compareCases(cases, result);
  for (const problem of problems.slice(0, 40)) console.error(`  - ${problem}`);
  console.log(`${browser}: ${JSON.stringify(counts)}`);
  if (problems.length > 0) {
    console.error(`FAIL: ${problems.length} differences`);
    process.exitCode = 1;
  } else {
    console.log('ok: the translation agrees with Chromium');
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
