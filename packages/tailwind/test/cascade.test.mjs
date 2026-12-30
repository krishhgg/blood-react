/** What several classes on one element give together. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { conditionText, finalValues, findConflicts, loadTranslator } from '../dist/packages/tailwind/src/index.js';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';

const plain = await loadTranslator();

test('the order of the rules', () => {
  const padding = (list, ...holds) => {
    const translated = plain.translate(list.split(' '));
    return finalValues(translated.values(), new Set(holds)).get(STYLE_PROPERTIES['padding-left'].id)?.value;
  };
  assert.equal(padding('px-2 p-1'), 8000);
  assert.equal(padding('p-1 px-2 md:p-3', 'md'), 12000);
  assert.equal(padding('p-1 md:p-3'), 4000);
  assert.equal(padding('hover:p-1 md:p-3 dark:p-4', 'md', 'dark', 'hover'), 4000);
  assert.equal(padding('hover:p-1 focus:hover:p-2 focus:p-3', 'hover', 'focus'), 8000);
  assert.equal(padding('group-hover:p-1 hover:p-2', 'hover', 'group-hover'), 8000);
  assert.equal(padding('lg:p-1 sm:p-2', 'sm', 'lg'), 4000);
  // Here a `]` is part of a value and of the name of a group.
  const strange = ['group-data-[size="x]/card"]:p-4', 'group-data-[size=x]/[card\\]]:p-8'];
  const texts = [...plain.translate(strange).values()].map(({ rules }) => conditionText(rules[0].conditions[0]));
  assert.deepEqual(texts, ['group-data-[size="x]/card"]', 'group-data-[size=x]/card]']);
  assert.deepEqual(texts.map(text => padding(strange.join(' '), text)), [16000, 32000]);
  const orders = [...plain.translate(['container', 'p-1', 'w-1']).values()].flatMap(({ rules }) => rules.map(rule => rule.order));
  assert.deepEqual(orders.toSorted((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('classes that change each other are found', async () => {
  const conflicts = list => findConflicts(plain.translate(list.split(' ')).values()).map(({ className, otherClass }) => `${className} < ${otherClass}`);
  const cases = {
    'text-sm leading-6': [],
    'md:text-lg md:leading-6 text-sm': [],
    'leading-6 md:text-lg': ['md:text-lg < leading-6'],
    'leading-6 md:text-lg/7': [],
    '[--tw-leading:3] text-sm': ['text-sm < [--tw-leading:3]'],
    'hover:[--tw-leading:3] text-sm': ['text-sm < hover:[--tw-leading:3]'],
    'border-2 border-none': [],
    'border-none md:border-2': ['md:border-2 < border-none'],
    'border-2 border-none hover:border-solid': ['hover:border-solid < border-none'],
    '[border-style:none] md:border-2': [],
    'border-dashed md:border-2': [],
    '[border-width:4px] md:border-none': [],
    'border-4 [border-style:var(--tw-leading,solid)]': [],
    'border-4 md:[border-style:var(--tw-leading,solid)] leading-6': ['md:[border-style:var(--tw-leading,solid)] < leading-6'],
    '[border-style:var(--tw-leading,none)] [--tw-leading:none]': [],
    '[border-style:var(--tw-leading,none)] [--tw-leading:solid]': ['[border-style:var(--tw-leading,none)] < [--tw-leading:solid]'],
    // A value that is no CSS.
    'border-2 [--tw-border-style:"solid]': ['border-2 < [--tw-border-style:"solid]'],
    'border-2 [--tw-border-style:solid\\]': ['border-2 < [--tw-border-style:solid\\]'],
  };
  for (const [list, expected] of Object.entries(cases)) assert.deepEqual(conflicts(list), expected, list);
  const [conflict] = findConflicts(plain.translate(['leading-6', 'md:text-lg']).values());
  assert.deepEqual(conflict.properties, [STYLE_PROPERTIES['line-height'].id]);
  // This one hides its own border at the top, and those of other classes at all sides.
  const own = await loadTranslator('@utility veil { @apply border-t-4; --tw-border-style: hidden; } @utility unveil { @apply border-t-4; --tw-border-style: solid; }');
  const ofOwn = list => findConflicts(own.translate(list.split(' ')).values()).map(({ className, otherClass }) => `${className} < ${otherClass}`);
  assert.deepEqual(ofOwn('veil border'), ['border < veil']);
  assert.deepEqual(ofOwn('veil hover:border-b'), ['hover:border-b < veil']);
  for (const list of ['hover:veil border-t', 'unveil border', 'veil hover:unveil']) assert.deepEqual(ofOwn(list), [], list);
});
