/** CSS values against wire values, where class names cannot reach. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { accepts, loadContract } from '../../../scripts/style-contract.mjs';
import { Unsupported, splitAtSpaces, translateValue } from '../dist/packages/tailwind/src/values.js';

const contract = loadContract();

test('every value is accepted by the contract', () => {
  const cases = [
    ['width', '1rem', 'milli_px', 16000],
    ['width', 'AUTO', 'enum', 1],
    ['width', 'calc(1/6*100%)', 'percent_milli', 16666],
    ['z-index', 'calc(infinity)', 'int32', 2147483647],
    ['z-index', 'calc(7 / 2)', 'int32', 4],
    ['flex-grow', 'calc(infinity)', 'float64', Number.MAX_VALUE],
    ['opacity', '250%', 'float64', 1],
    ['line-height', 'calc(1.5 / 1)', 'float64', 1.5],
    ['line-height', '1.2em', 'percent_milli', 120000],
    ['align-items', 'safe  center', 'enum', 8],
    ['color', 'currentColor', 'enum', 1],
    ['color', 'oklch(0.5 none none)', 'color_rgba8', [99, 99, 99, 255]],
    ['font-family', '-apple-system,\n  "Segoe UI"', 'string', '-apple-system, "Segoe UI"'],
    ['font-family', String.raw`"a\"b"`, 'string', `'a"b'`],
    ['grid-template-rows', 'repeat(2,minmax(0,1fr))', 'int32', 2],
  ];
  for (const [css, text, kind, value] of cases) {
    assert.deepEqual(translateValue(css, text), { kind, value }, `${css}: ${text}`);
    assert.ok(accepts(contract, contract.properties.find(property => property.css === css), kind, value), `${css}: ${text}`);
  }
});

test('values without a form give a reason', () => {
  const cases = [
    ['width', ''], ['width', '1px 2px'], ['width', 'calc(0)'], ['width', '-1px'], ['width', 'fit-content(3px)'], ['width', 'constructor'],
    ['z-index', '1.5'], ['font-weight', '1001'], ['font-weight', 'bolder'], ['color', 'canvas'], ['color', 'light-dark(red, blue)'],
    ['font-family', 'sans-serif foo'], ['font-family', 'a,,b'], ['font-family', String.raw`"a\"b'"`], ['grid-template-rows', 'repeat(10001, minmax(0, 1fr))'],
  ];
  for (const [css, text] of cases) assert.throws(() => translateValue(css, text), Unsupported, `${css}: ${text}`);
});

test('values are split outside of functions', () => {
  assert.deepEqual(splitAtSpaces(' 1px  calc(1px + 2px)/**/3px '), ['1px', 'calc(1px + 2px)', '3px']);
});
