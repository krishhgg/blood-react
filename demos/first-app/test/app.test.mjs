// The app as the build makes it, with what a user does in its window. `test:native` runs this in QuickJS too.
import assert from 'node:assert/strict';
import test from 'node:test';
import { C } from '../../../packages/core/test/window.mjs';
import { openFile } from '../../../packages/cli/test/open-app.mjs';
import { typeOver } from '../../../packages/reconciler/test/record-sim.mjs';

const start = () => openFile('demos/first-app/src/main.tsx');
const shown = (window, label) => window.textOf(window.labelled(label));
const typed = window => window.labelled('New entry').text;
const background = (window, node) => window.styleOf(window.live(node))['background-color'];

test('every class of the app works in full', async () => {
  assert.deepEqual((await start()).gaps, []);
});

test('count up and down', async () => {
  const window = await start();
  assert.equal(shown(window, 'Count'), '0');
  for (let i = 0; i < 3; i++) await window.click(window.labelled('More'));
  assert.equal(shown(window, 'Count'), '3');
  for (let i = 0; i < 4; i++) await window.click(window.labelled('Less'));
  assert.equal(shown(window, 'Count'), '-1');
});

test('buttons react to the pointer, a press and the keyboard', async () => {
  const window = await start();
  const more = window.labelled('More');
  const looks = [background(window, more)];
  await window.point(more);
  looks.push(background(window, more));
  await window.press();
  looks.push(background(window, more));
  assert.equal(new Set(looks.map(String)).size, 3);
  await window.release();
  assert.deepEqual(background(window, more), looks[1]);
  await window.point(null);
  assert.deepEqual(background(window, more), looks[0]);
  await window.keyDown('Enter');
  assert.equal(shown(window, 'Count'), '2');
});

test('type, add with the button and with Enter, and remove', async () => {
  const window = await start();
  window.find('Nothing here yet.');
  const input = window.labelled('New entry');
  await window.click(window.find('Add'));
  window.find('Nothing here yet.');
  await window.click(input);
  await window.type('  milk ');
  await window.click(window.find('Add'));
  assert.equal(typed(window), '');
  assert.equal(shown(window, 'Entries'), 'milkRemove');
  await window.click(input);
  await window.type('tea');
  await window.keyDown('Enter');
  await window.type('milk');
  await window.keyDown('Enter');
  assert.equal(shown(window, 'Entries'), 'milkRemoveteaRemovemilkRemove');
  await window.click(window.labelled('Remove tea'));
  assert.equal(shown(window, 'Entries'), 'milkRemovemilkRemove');
  await window.click(window.labelled('Remove milk'));
  await window.click(window.labelled('Remove milk'));
  window.find('Nothing here yet.');
});

test('an edit of many characters, and Enter in an input method', async () => {
  const window = await start();
  await window.click(window.labelled('New entry'));
  // A paste, or a word that an input method gives.
  window.edit(input => typeOver(input, '日本語 café'));
  await window.settle();
  assert.equal(typed(window), '日本語 café');
  await window.keyDown('Enter', { key_flags: C.KEY_FLAG_IS_COMPOSING });
  window.find('Nothing here yet.');
  await window.keyDown('Enter');
  assert.equal(shown(window, 'Entries'), '日本語 caféRemove');
});

test('a hundred entries', async () => {
  const window = await start();
  await window.click(window.labelled('New entry'));
  for (let i = 1; i <= 100; i++) {
    window.edit(input => typeOver(input, `entry ${i}`));
    await window.keyDown('Enter');
  }
  assert.equal(shown(window, 'Entries'), Array.from({ length: 100 }, (_, i) => `entry ${i + 1}Remove`).join(''));
  await window.click(window.labelled('Remove entry 50'));
  assert.ok(!shown(window, 'Entries').includes('entry 50R'));
});
