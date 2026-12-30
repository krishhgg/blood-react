/** The translation against the recorded answers of Chromium. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildCases } from './cases.mjs';
import { RECORD, compareCases } from './chromium.mjs';

test('the translation agrees with the recorded answers of Chromium', async () => {
  const { plain, cases: recorded } = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  const cases = await buildCases();
  assert.deepEqual(recorded.map(({ answer, ...item }) => item), cases, 'the record answers other cases; run test/chromium.mjs');
  const { problems, counts } = await compareCases(cases, { plain, answers: recorded.map(({ answer }) => answer) });
  assert.deepEqual(problems, []);
  // A conflict excuses a difference, so there must be few of them, and some must be real.
  assert.ok(counts.conflicting < cases.length / 20 && counts['conflicting and different'] > 0, JSON.stringify(counts));
});
