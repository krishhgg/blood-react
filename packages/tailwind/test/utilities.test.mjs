import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PAGE, utilitiesPage } from '../scripts/gen-utilities.mjs';

test('the page of utilities is up to date', async () => {
  assert.equal(fs.readFileSync(PAGE, 'utf8'), await utilitiesPage(), 'run node scripts/gen-utilities.mjs');
});
