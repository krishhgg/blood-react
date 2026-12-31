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
    ['font-family', '"serif"', 'string', '"serif"', ['serif', "'serifs'"]],
    ['font-family', '"A, B"', 'string', '"A, B"', ['A, B']],
    ['font-family', 'flow-end', 'string', 'flow-end', ['flex-end']],
    ['font-family', 'serif, math', 'string', 'SERIF, Math', ['"SERIF", Math']],
    ['font-family', '"A\\"B", "C\\\\"', 'string', `'A"B', "C\\\\"`, [`"A'B", "C\\\\"`]],
    ['font-family', '\u00a0Arial', 'string', '"\u00a0Arial"', ['Arial', '\u00a0 Arial']],
    ['font-family', 'Arial', 'string', '"Arial"', ['Arial, serif', 'Aria']],
    ['width', '12.5px', 'milli_px', 12500, [12499, 12501]],
    ['width', '0.0625px', 'milli_px', 63, [62, 64]],
    ['left', '-0.0625px', 'milli_px', -63, [-62, -64]],
    ['left', '-0.0004px', 'milli_px', 0, [-1, 1]],
    ['width', '100000px', 'milli_px', 100000000, [99999999, 100000001]],
    ['width', '10000px', 'milli_px', 10000000, [9999999, 10000001]],
    ['height', '20000%', 'percent_milli', 20000000, [19999999, 20000001]],
    ['width', '50%', 'percent_milli', 50000, [49999, 50001]],
    ['left', '-33.333332%', 'percent_milli', -33333, [-33332, -33334]],
    ['font-size', '20.00016px', 'percent_milli', 125001, [125000, 125002]],
    // 0.123459em and 33.3339% of 16px.
    ['letter-spacing', '1.975344px', 'percent_milli', 12345, [12344, 12346]],
    ['letter-spacing', '10%', 'percent_milli', 10000, [9999, 10001]],
    ['line-height', '5.333424px', 'percent_milli', 33333, [33332, 33334]],
    ['flex-grow', '11000003', 'float64', 11000003, [11000002, 11000004]],
    ['flex-grow', '0.33333334', 'float64', 1 / 3, [0.3333333, 0.3333334]],
    ['line-height', '1.25', 'float64', 1.25, [1.250001, 20]],
    ['min-width', 'auto', 'enum', STYLE_PROPERTIES['min-width'].accepts.enum.auto, [STYLE_PROPERTIES['min-width'].accepts.enum['max-content'] ?? 1000]],
    ['opacity', '0.37', 'float64', 0.37, [0.37001, 0.36999]],
    ['background-color', 'color(srgb 0.2 0.4 0.6)', 'color_rgba8', [51, 102, 153, 255], [[52, 102, 153, 255], [51, 102, 153, 254]]],
    ['background-color', 'color(srgb 0.3 0.7 0.5)', 'color_rgba8', [77, 179, 128, 255], [[76, 179, 128, 255], [77, 178, 128, 255], [77, 179, 127, 255]]],
    ['background-color', 'color(srgb 0.30004 0 0)', 'color_rgba8', [77, 0, 0, 255], [[76, 0, 0, 255]]],
    ['background-color', 'color(srgb 0 0.860784 0)', 'color_rgba8', [0, 220, 0, 255], [[0, 218, 0, 255], [0, 221, 0, 255]]],
    ['background-color', 'lab: color(srgb 0.613674 0 0)', 'color_rgba8', [157, 0, 0, 255], [[155, 0, 0, 255], [158, 0, 0, 255]]],
    ['background-color', 'color(srgb 0.2 0.4 0.6 / 0.3)', 'color_rgba8', [51, 102, 153, 77], [[51, 102, 153, 76], [51, 102, 153, 78]]],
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
