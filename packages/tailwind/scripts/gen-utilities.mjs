#!/usr/bin/env node
/**
 * Writes the table of Tailwind utilities that work, from the translation of every class that Tailwind lists.
 *
 * Usage, after `pnpm build`:
 *   node scripts/gen-utilities.mjs          # write docs/compatibility/tailwind-utilities.md
 *   node scripts/gen-utilities.mjs --check  # fail when it is not up to date
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';
import { loadTranslator } from '../dist/packages/tailwind/src/index.js';
import { loadDesign } from '../dist/packages/tailwind/src/tailwind.js';

export const PAGE = new URL('../../../docs/compatibility/tailwind-utilities.md', import.meta.url);

const { version } = createRequire(import.meta.url)('tailwindcss/package.json');
const CSS_NAMES = new Map(Object.entries(STYLE_PROPERTIES).map(([css, { id }]) => [id, css]));
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const unique = values => [...new Set(values)];
const code = names => names.map(name => `\`${name}\``).join(', ');

/** `works`, `in part` or `no`, and why. For what works, the properties that it sets. */
export function describe({ name, isKnown, rules, gaps }) {
  if (!isKnown) throw new Error(`Tailwind lists ${name}, and the translation does not know it`);
  const properties = unique(rules.flatMap(rule => rule.entries).map(entry => CSS_NAMES.get(entry.property)));
  if (gaps.length === 0) return { status: 'works', why: properties.length > 0 ? code(properties) : 'nothing to set: V1 always does this' };
  // A variable for other classes is worth telling only when there is nothing else.
  const own = gaps.filter(({ css }) => !css.startsWith('--'));
  const reasons = (own.length > 0 ? own : gaps).map(({ css, reason }) => reason
    .replace(/^V1 has no condition for .*/s, 'V1 has no condition for the selector or the media query')
    .replace(/^V1 has no unit .*/, 'V1 has no such unit')
    .replace(/^V1 has no form for .*/s, `V1 has no form for this \`${css.split(':')[0]}\``));
  return { status: properties.length > 0 ? 'in part' : 'no', why: unique(reasons).sort(compareText).join('; ') };
}

/** A variable for other classes is worth telling only when there is nothing else. */
function withoutVariables(reasons) {
  const own = reasons.filter(reason => !reason.startsWith('it only sets a variable'));
  return own.length > 0 ? own : reasons;
}

/** The CSS properties that Tailwind sets for a class, without variables. */
function propertiesOf(design, name) {
  const properties = new Set();
  const nodes = design.candidatesToAst([name]).flat();
  for (const node of nodes) {
    if (node.kind === 'declaration' && !node.property.startsWith('--')) properties.add(node.property);
    if (node.nodes && node.name !== '@property') nodes.push(...node.nodes);
  }
  return [...properties].sort(compareText).join();
}

/**
 * Classes by utility: `m-*` for `m-4` and `-m-4`, and the name itself for a class that stands alone. Tailwind makes some
 * classes without looking at a value, such as `m-px` and `block`. They count with a utility that sets the same properties:
 * `m-px` with `m-*`, but not `block`, which sets `display`, with `block-*`.
 */
function byUtility(design, names) {
  const [utilities, alone] = [new Map(), []];
  const add = (key, name) => utilities.set(key, [...utilities.get(key) ?? [], name]);
  for (const name of names) {
    const { kind, root } = design.parseCandidate(name)[0];
    if (kind === 'functional') add(`${root.replace(/^-/, '')}-*`, name);
    else alone.push(name);
  }
  const properties = new Map([...utilities].map(([key, members]) => [key, new Set(members.map(name => propertiesOf(design, name)))]));
  for (const name of alone) {
    const parts = name.replace(/^-/, '').split('-');
    const keys = parts.map((_, i) => `${parts.slice(0, parts.length - i).join('-')}-*`);
    const key = keys.find(key => utilities.has(key));
    add(properties.get(key)?.has(propertiesOf(design, name)) ? key : name, name);
  }
  // The others of the utility need not be like the only one that is listed: `col-auto` works, and `col-1` does not.
  return new Map([...utilities].map(([key, members]) => [members.length === 1 ? members[0] : key, members]));
}

/** One row for each reason, with the utilities that share it. */
function rows(items) {
  const grouped = Map.groupBy(items, item => item.why);
  return [...grouped].map(([why, same]) => [same.map(item => item.name).sort(compareText), why])
    .sort((a, b) => compareText(a[0][0], b[0][0])).map(([names, why]) => `| ${code(names)} | ${why} |`);
}

export async function utilitiesPage() {
  const [design, translator] = [await loadDesign(), await loadTranslator()];
  const names = design.getClassList().map(([name]) => name);
  const translated = translator.translate(names);
  const colors = new Set(names.filter(name => name.startsWith('accent-') && name !== 'accent-auto').map(name => name.slice('accent-'.length)));
  const items = { works: [], 'in part': [], no: [] };
  const counts = { works: 0, 'in part': 0, no: 0 };
  const mixed = [];
  for (const [name, members] of byUtility(design, names)) {
    const described = members.map(member => ({ name: member, ...describe(translated.get(member)) }));
    for (const { status } of described) counts[status]++;
    const byStatus = Map.groupBy(described, item => item.status);
    if (byStatus.size === 1) {
      const [{ status }] = described;
      items[status].push({ name, why: withoutVariables(unique(described.map(item => item.why))).join(' or ') });
    } else {
      const working = byStatus.get('works');
      if (byStatus.has('in part') || !working) throw new Error(`The page has no table for ${name}`);
      const properties = unique(working.map(item => item.why)).join(' or ');
      for (const [why, failing] of Map.groupBy(described.filter(item => item.status !== 'works'), item => item.why)) {
        mixed.push(`| \`${name}\` | ${working.length} of ${members.length} | ${properties} | ${code(shorten(failing.map(item => item.name), colors))} | ${why} |`);
      }
    }
  }
  return `# Tailwind utilities

<!-- Generated by packages/tailwind/scripts/gen-utilities.mjs. Do not edit. -->

What \`packages/tailwind\` can turn into the [style contract](../architecture/style-contract.md), for each of the ${names.length} classes that Tailwind ${version} lists with its own theme: ${counts.works} work, ${counts['in part']} work in part and ${counts.no} do not.

**"Work" means that a class becomes the right values at build time.** Nothing in this repository lays them out or draws them yet.

\`m-*\` stands for the listed classes of that utility, such as \`m-4\` and \`-m-4\`, and \`COLOR\` for any color. Tailwind also accepts classes that it does not list, such as \`flex-grow\`, \`max-w-screen-md\`, \`overflow-ellipsis\` and \`p-[3px]\`. They are not counted here, and can fail where the listed ones work: \`p-[50vh]\` and \`col-1\` do.

"V1" is Wire V1. [Section 10 of the contract](../architecture/style-contract.md#10-what-v1-cannot-carry) says how each gap can be closed. "Not planned" is what it lists as not planned.

## Work

| Utilities | Properties |
| --- | --- |
${rows(items.works).join('\n')}

## Work for some values

| Utility | Classes that work | Properties | These do not | Why |
| --- | --- | --- | --- | --- |
${mixed.sort(compareText).join('\n')}

## Work in part

The rest of the class becomes values.

| Utilities | What is missing |
| --- | --- |
${rows(items['in part']).join('\n')}

## Do not work

| Utilities | Why |
| --- | --- |
${rows(items.no).join('\n')}
`;
}

/** All colors are given once, as in `border-t-COLOR`. */
function shorten(names, colors) {
  return unique(names.map(name => {
    const color = [...colors].find(suffix => name.endsWith(`-${suffix}`));
    return color === undefined ? name : `${name.slice(0, -color.length)}COLOR`;
  }));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // An unknown option is an error.
  const { values: { check } } = parseArgs({ options: { check: { type: 'boolean' } } });
  const page = await utilitiesPage();
  if (!check) fs.writeFileSync(PAGE, page);
  else if (fs.readFileSync(PAGE, 'utf8') !== page) {
    console.error('FAIL: docs/compatibility/tailwind-utilities.md is not up to date; run node scripts/gen-utilities.mjs');
    process.exitCode = 1;
  }
}
