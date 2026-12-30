import assert from 'node:assert/strict';
import test from 'node:test';
import { finalValues, loadTranslator } from '@blood-react/tailwind';
import { STYLE_PROPERTIES } from '../../../style/v1/constants.ts';
import { ClassStyles, conditionBits } from '../dist/packages/core/src/class-styles.js';
import { compileClasses } from '../dist/packages/cli/src/compile-classes.js';

const place = { file: 'app.tsx', line: 3, column: 9 };
const compile = (lists, theme) => compileClasses(lists.map(className => ({ ...place, className })), theme);

test('unknown classes and classes that change each other stop the build', async () => {
  const { problems } = await compile(['p-4 paddding-4', 'leading-6 md:text-lg', 'border-none md:border-2', 'group p-1', 'leading-6 group-hover:text-lg']);
  assert.deepEqual(problems.map(({ text }) => text.slice(0, 60)), [
    'Tailwind has no class `paddding-4`',
    '`md:text-lg` cannot stand beside `leading-6`, because it rea',
    '`md:border-2` cannot stand beside `border-none`, because the',
  ]);
  assert.deepEqual({ ...problems[0], text: '' }, { ...place, text: '' });
});

test('what V1 cannot carry is named once, and the rest of the class still works', async () => {
  const { problems, gaps, table } = await compile(['shadow-md p-1', 'shadow-md', 'group-hover:p-2 data-[x]:m-1', 'text-lg/6 tabular-nums']);
  assert.deepEqual(problems, []);
  assert.deepEqual(gaps.map(({ text }) => text), [
    '`shadow-md` does not all work: V1 has no box-shadow',
    '`data-[x]:m-1` does not all work: the variant data-[x] is not built yet',
    '`group-hover:p-2` does not all work: the variant group-hover is not built yet',
    '`tabular-nums` does not all work: V1 has no font-variant-numeric',
  ]);
  assert.deepEqual(table.lists['data-[x]:m-1 group-hover:p-2'], []);
  assert.equal(table.lists['p-1 shadow-md'][0][1].length, 4);
});

test('the theme of the app counts', async () => {
  const { table } = await compile(['bg-brand'], '@theme { --color-brand: #123456 }');
  assert.deepEqual(table.lists['bg-brand'], [[0, [[STYLE_PROPERTIES['background-color'].id, { kind: 'ColorRGBA8', value: [0x12, 0x34, 0x56, 255] }]]]]);
});

test('random lists give what the translator gives, for each set of conditions', async () => {
  let seed = 7;
  const random = limit => (seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0, (seed >>> 8) % limit);
  const pick = list => list[random(list.length)];
  const variants = ['', '', '', 'hover:', 'active:', 'focus:', 'focus-visible:', 'disabled:', 'dark:', 'sm:', 'md:', 'lg:', '2xl:', 'dark:hover:', 'md:hover:', 'focus:active:'];
  const utilities = ['p-1', 'p-2', 'px-3', 'pt-4', 'm-1', 'mx-2', 'bg-red-500', 'bg-white', 'text-sm', 'text-black', 'flex', 'block', 'hidden', 'w-1/2', 'h-4', 'rounded', 'opacity-50', 'border', 'border-2'];
  const lists = Array.from({ length: 400 }, () => Array.from({ length: 1 + random(8) }, () => pick(variants) + pick(utilities)).join(' '));
  const { table, problems } = await compile(lists);
  assert.deepEqual(problems, []);
  const styles = new ClassStyles(table);
  const classes = (await loadTranslator()).translate(lists.flatMap(list => list.split(' ')));
  let hits = 0;
  for (const list of lists) {
    for (let i = 0; i < 20; i++) {
      const held = Object.keys(conditionBits).filter(() => random(2) === 0);
      const expected = finalValues([...new Set(list.split(' '))].map(name => classes.get(name)), new Set(held));
      const found = styles.find('plain', list).when(held.reduce((bits, name) => bits | conditionBits[name], 0));
      assert.deepEqual([...found].map(([id, { value }]) => [id, value]).sort(byId), [...expected.values()].map(({ property, value }) => [property, value]).sort(byId), `${list} with ${held}`);
      hits += found.size;
    }
  }
  assert.ok(hits > 8000);
});
const byId = (a, b) => a[0] - b[0];

test('a button puts its content in the middle until it has a display of its own', async () => {
  const styles = new ClassStyles((await compile(['flex', 'md:grid'])).table);
  const id = STYLE_PROPERTIES['flex-direction'].id;
  assert.ok(styles.find('button', '').when(0).has(id));
  assert.ok(!styles.find('button', 'flex').when(0).has(id));
  assert.deepEqual([0, conditionBits.md].map(bits => styles.find('button', 'md:grid').when(bits).has(id)), [true, false]);
  assert.throws(() => styles.find('plain', 'flex p-1'), /did not see the class list "flex p-1"/);
  assert.throws(() => styles.find('plain', 'constructor'), /did not see/);
});
