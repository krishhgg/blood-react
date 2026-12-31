import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTranslator } from '../dist/packages/tailwind/src/index.js';
import { PAGE, describe, utilitiesPage } from '../scripts/gen-utilities.mjs';

const page = await utilitiesPage();
const { translate } = await loadTranslator();

/** The names in the first column of a section, and the rest of their row. */
function rowsOf(title) {
  const section = page.split(`\n## ${title}\n`)[1].split('\n## ')[0];
  return new Map(section.split('\n').filter(line => line.startsWith('| `')).flatMap(line => {
    const [names, ...rest] = line.slice(2, -2).split(' | ');
    return [...names.matchAll(/`([^`]+)`/g)].map(([, name]) => [name, rest.join(' | ')]);
  }));
}

test('the page of utilities is up to date', () => {
  assert.equal(fs.readFileSync(PAGE, 'utf8'), page, 'run node scripts/gen-utilities.mjs');
});

test('a utility works as a whole only if its plain numbers do too, also those that Tailwind does not list', () => {
  const working = rowsOf('Work');
  assert(working.has('col-auto') && working.has('row-auto'));
  const families = [...working.keys()].filter(name => name.endsWith('-*'));
  assert(families.length > 30);
  for (const translated of translate(families.flatMap(name => ['1', '7'].map(value => name.replace('*', value)))).values()) {
    assert.deepEqual(translated.gaps, [], translated.name);
  }
});

test('a class stands with a utility only if it sets the same properties', () => {
  const [working, some] = [rowsOf('Work'), rowsOf('Work for some values')];
  assert.equal(working.get('content-center'), '`align-content`');
  for (const name of ['block', 'flex', 'inline-block', 'inline-flex', 'inline-grid']) assert.equal(working.get(name), '`display`', name);
  assert(!working.has('content-*') && !some.has('content-*') && rowsOf('Do not work').has('content-none'));
  assert.match(some.get('block-*'), /`height`/);
  assert(!some.get('inline-*').includes('table'));
  // Of the same utility, and the same property.
  assert(some.get('w-*').includes('`w-screen`') && !working.has('w-auto'));
});

test('the page names classes that exist, and does not promise that they are drawn', () => {
  const [intro] = page.split('\n## ');
  assert(!intro.includes('-p-4'));
  const examples = ['m-4', '-m-4', 'flex-grow', 'max-w-screen-md', 'overflow-ellipsis', 'p-[3px]', 'p-[50vh]', 'col-1'];
  for (const name of examples) assert(intro.includes(`\`${name}\``) && translate([name]).get(name).isKnown, name);
  for (const name of ['p-[50vh]', 'col-1']) assert(translate([name]).get(name).gaps.length > 0, name);
  assert.match(intro, /Nothing in this repository lays them out or draws them yet/);
  assert(intro.includes(`Tailwind ${createRequire(import.meta.url)('tailwindcss/package.json').version} `));
});

test('a class that Tailwind lists but does not know is a mistake, and so is an unknown option', () => {
  assert.throws(() => describe({ name: 'w-4', isKnown: false, rules: [], gaps: [] }), /w-4/);
  const before = fs.readFileSync(PAGE, 'utf8');
  const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/gen-utilities.mjs', import.meta.url)), '--chek'], { encoding: 'utf8' });
  const after = fs.readFileSync(PAGE, 'utf8');
  if (after !== before) fs.writeFileSync(PAGE, before);
  assert(status !== 0 && stderr.includes('--chek') && after === before);
});
