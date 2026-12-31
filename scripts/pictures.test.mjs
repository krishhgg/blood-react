// What `scripts/compare-app.mjs` and `scripts/compare-window.mjs` know about the place of a node.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addSurroundings } from '../pkg/app_check/web/pictures.mjs';

test('only what is inside of a box that scrolls has it as its window, and a text has the line of its parent', () => {
  const [page, list, entry, after] = [[0, 0, 800, 600], [0, 0, 200, 50], [0, 60, 200, 20], [0, 900, 200, 20]];
  const nodes = [
    { parent: null, kind: 'div', rect: page },
    { parent: 0, kind: 'div', rect: list, scrolls: true },
    { parent: 1, kind: 'p', rect: entry },
    { parent: 2, text: 'inside', rect: entry },
    { parent: 0, kind: 'div', rect: after },
    { parent: 4, kind: 'span', rect: entry },
    { parent: 4, text: 'after', rect: after },
  ];
  assert.deepEqual(addSurroundings(nodes).map(({ window, line }) => [window, line]), [
    [null, undefined], [null, undefined], [list, undefined], [list, entry], [null, undefined], [null, undefined], [null, after],
  ]);
});
