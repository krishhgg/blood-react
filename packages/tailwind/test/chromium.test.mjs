/** The translation against the recorded answers of Chromium. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildCases } from './cases.mjs';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';
import { RECORD, compareCases, questionHash, tailwindCss } from './chromium.mjs';
import { differences } from './compare.mjs';

test('the translation agrees with the recorded answers of Chromium', async () => {
  const { question, plain, cases: recorded } = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  const cases = await buildCases();
  assert.deepEqual(recorded.map(({ answer, ...item }) => item), cases, 'the record answers other cases; run test/chromium.mjs');
  assert.equal(question, questionHash(await tailwindCss(cases), cases), 'the record answers other CSS; run test/chromium.mjs');
  const { problems, counts } = await compareCases(cases, { plain, answers: recorded.map(({ answer }) => answer) });
  assert.deepEqual(problems, []);
  // A conflict excuses a difference, so there must be few of them, and some must be real.
  assert.ok(counts.conflicting < cases.length / 20 && counts['conflicting and different'] > 0, JSON.stringify(counts));
});

test('the comparison sees the smallest wrong values', () => {
  const { plain } = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  const cases = [
    ['z-index', '100000', 'int32', 100000, [100001, 99999]],
    ['max-lines', '3', 'int32', 3, [2, 4]],
    ['grid-template-columns', 'repeat(3, minmax(0px, 1fr))', 'int32', 3, [2, 4]],
    ['font-family', '"Open Sans", serif', 'string', '"Open Sans", serif', ['"Open Sans", "serif"', 'Open Sans', 'serif, "Open Sans"', '"Open Sans, serif"']],
    ['font-family', '"serif"', 'string', '"serif"', ['serif', "'Serif'"]],
    ['font-family', '"A, B"', 'string', '"A, B"', ['A, B']],
    ['font-family', 'Arial', 'string', '"Arial"', ['arial']],
    ['width', '12.5px', 'milli_px', 12500, [12499, 12501]],
    ['width', '100000px', 'milli_px', 100000000, [100001000]],
    ['width', '12.5%', 'percent_milli', 12500, [12498, 12502]],
    ['opacity', '0.37', 'float64', 0.37, [0.37001, 0.36999]],
    ['background-color', 'color(srgb 0.2 0.4 0.6)', 'color_rgba8', [51, 102, 153, 255], [[52, 102, 153, 255], [51, 102, 153, 254]]],
    ['display', 'flex', 'enum', 2, [1, 3]],
  ];
  for (const [name, answer, kind, right, wrong] of cases) {
    const { id } = STYLE_PROPERTIES[name];
    const css = { 'max-lines': '-webkit-line-clamp' }[name] ?? name;
    const found = value => differences(new Map([[id, { kind, value }]]), { [css]: answer }, plain).map(({ property }) => property);
    assert.deepEqual(found(right), [], `${name}: ${right}`);
    for (const value of wrong) assert.ok(found(value).includes(id), `${name}: ${value} passes for ${answer}`);
  }
});
