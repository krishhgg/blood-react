/** Counts what the random pages of layout have, so that nobody takes them for more than they are. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { LEFT_OUT, boxesOf, longhands, randomPage } from './layout-pages.mjs';
import { REPO_ROOT, loadContract } from './style-contract.mjs';

const pages = Array.from({ length: 2000 }, (_, i) => randomPage(i + 1));

/** Values of the style contract that no random page has, without the initial ones, which are never written. */
const NEVER_MADE = {
  'align-self': ['normal'],
  'align-content': ['baseline'],
  'height': ['min-content', 'max-content', 'fit-content'],
  'min-height': ['min-content', 'max-content', 'fit-content'],
  'max-height': ['min-content', 'max-content', 'fit-content'],
  'overflow-x': ['clip', 'scroll', 'auto'],
  'overflow-y': ['clip', 'scroll', 'auto'],
  'position': ['sticky'],
  'text-align': ['end'],
  'white-space': ['pre', 'pre-line', 'break-spaces'],
};

test('the values that random pages never have are the ones listed here', () => {
  const made = new Map();
  for (const { box: [style] } of pages.flatMap((page) => boxesOf(page))) {
    for (const declaration of longhands(style).split(';').filter(Boolean)) {
      const [name, value] = declaration.split(':');
      for (const css of name === 'overflow' ? ['overflow-x', 'overflow-y'] : [name]) made.set(css, (made.get(css) ?? new Set()).add(value));
    }
  }
  const missing = {};
  for (const { css, accepts, initial } of loadContract().properties) {
    if (!made.has(css)) continue;
    const never = Object.keys(accepts.enum ?? {}).filter((value) => value !== initial.enum && !made.get(css).has(value));
    if (never.length > 0) missing[css] = never;
  }
  assert.deepEqual(missing, NEVER_MADE);
});

/** Each box with its parent, in the form that `LEFT_OUT` takes. */
function* withParents(boxes, parent = { style: [] }) {
  for (const box of boxes) {
    const own = {
      style: longhands(box[0]).split(';'),
      isImage: box[1]?.image !== undefined,
      isInGrid: parent.isInGrid || /display:(inline-)?grid/.test(parent.style.join(';')),
      isInScroller: parent.isInScroller || /overflow/.test(parent.style.join(';')),
    };
    yield [own, parent];
    if (Array.isArray(box[1])) yield* withParents(box.slice(1), own);
  }
}

test('random pages have nothing that is left out, and the design page lists it', () => {
  const design = fs.readFileSync(path.join(REPO_ROOT, 'docs/architecture/layout-engine.md'), 'utf8').toLowerCase();
  for (const [what, isLeftOut] of Object.entries(LEFT_OUT)) {
    const found = pages.filter((page) => [...withParents(page)].some(([box, parent]) => box.style.some((one) => isLeftOut(one, box, parent))));
    assert.equal(found.length, 0, what);
    assert.ok(design.includes(what), `the design page does not list: ${what}`);
  }
  const wraps = pages.flatMap((page) => boxesOf(page)).filter(({ box: [style] }) => /direction:column/.test(style) && /wrap:wrap/.test(style));
  assert.equal(wraps.length, 0);
});
