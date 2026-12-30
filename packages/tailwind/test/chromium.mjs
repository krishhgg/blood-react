#!/usr/bin/env node
/**
 * Compares the translation with Chromium: Tailwind's own CSS on real elements against the wire values.
 * The answers are kept in `chromium.json`, and `chromium.test.mjs` compares them again without a browser.
 *
 * Usage, after `pnpm build`:
 *   node test/chromium.mjs CHROMIUM          # ask again and write the answers
 *   node test/chromium.mjs CHROMIUM --check  # also ask about more lists and every class that gives a value, write nothing
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { compile } from 'tailwindcss';
import { tailwindInput } from '../dist/packages/tailwind/src/tailwind.js';
import { askChromium, versionOf } from './browser.mjs';
import { THEME, buildCases, translateCases } from './cases.mjs';
import { COLORS, PROPERTIES, differences } from './compare.mjs';

export const RECORD = new URL('./chromium.json', import.meta.url);

/** The CSS that an app would load, with Preflight. */
async function tailwindCss(cases) {
  const preflight = fs.readFileSync(createRequire(import.meta.url).resolve('tailwindcss/preflight.css'), 'utf8');
  const compiler = await compile(`${await tailwindInput(THEME)}\n@layer base {\n${preflight}\n}`);
  return compiler.build(cases.flatMap(({ classes }) => classes));
}

/** `-webkit-line-clamp` needs a `display` that the contract drops. */
const LINE_CLAMP_DISPLAY = /^display: /;

/** Compares each case. Where two classes conflict, a difference is allowed and counted. */
export async function compareCases(cases, { plain, answers }) {
  const problems = [];
  const counts = { cases: cases.length, values: 0, conflicting: 0, 'conflicting and different': 0 };
  const translated = await translateCases(cases);
  translated.forEach(({ values, conflicts }, i) => {
    const { classes, width, dark, states } = cases[i];
    let found = differences(values, answers[i], plain);
    if (classes.some(name => name.includes('line-clamp-'))) found = found.filter(text => !LINE_CLAMP_DISPLAY.test(text));
    counts.values += values.size;
    if (conflicts.length > 0) {
      counts.conflicting++;
      if (found.length > 0) counts['conflicting and different']++;
    } else {
      const where = `${classes.join(' ')} (${[`${width}px`, ...dark ? ['dark'] : [], ...states].join(', ')})`;
      problems.push(...found.map(text => `${where}: ${text}`));
    }
  });
  return { problems, counts };
}

/** One line for each case, so that a change is easy to read. */
function format({ browser, plain, cases, answers }) {
  const lines = cases.map((item, i) => `    ${JSON.stringify({ ...item, answer: answers[i] })}`);
  return `{\n  "browser": ${JSON.stringify(browser)},\n  "plain": ${JSON.stringify(plain)},\n  "cases": [\n${lines.join(',\n')}\n  ]\n}\n`;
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
  const result = await askChromium(executable, await tailwindCss(cases), cases, PROPERTIES, COLORS);
  if (!isCheck) fs.writeFileSync(RECORD, format({ browser, cases, ...result }));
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
