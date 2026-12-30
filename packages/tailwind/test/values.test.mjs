/** CSS values against wire values, where class names cannot reach. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { accepts, loadContract } from '../../../scripts/style-contract.mjs';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';
import { Unsupported, splitAtSpaces, translateValue } from '../dist/packages/tailwind/src/values.js';

const contract = loadContract();

test('every value is accepted by the contract', () => {
  const cases = [
    ['width', '1rem', 'milli_px', 16000],
    ['width', 'AUTO', 'enum', 1],
    ['width', 'calc(1/6*100%)', 'percent_milli', 16666],
    ['z-index', 'calc(infinity)', 'int32', 2147483647],
    ['z-index', 'calc(7 / 2)', 'int32', 4],
    ['font-weight', '400.0', 'int32', 400],
    ['font-weight', 'calc(100 + 0.5 + 0.5)', 'int32', 101],
    ['font-weight', 'calc(2000.5)', 'int32', 1000],
    ['width', '99.999999999999%', 'percent_milli', 99999],
    ['width', '1.00049999999999px', 'milli_px', 1000],
    ['width', '1.0005px', 'milli_px', 1001],
    ['width', '0.5005px', 'milli_px', 501],
    ['margin-top', '-0.5005px', 'milli_px', -501],
    // More digits than a number holds.
    ['width', '99.999999999999999%', 'percent_milli', 99999],
    ['width', '1.00049999999999999px', 'milli_px', 1000],
    ['width', '0.00049999999999999999px', 'milli_px', 0],
    ['width', '0.062531249999999rem', 'milli_px', 1000],
    ['width', '0.01042187499999999in', 'milli_px', 1000],
    ['width', '1in', 'milli_px', 96000],
    ['width', '1pc', 'milli_px', 16000],
    ['width', '3pt', 'milli_px', 4000],
    ['width', '2.54cm', 'milli_px', 96000],
    ['width', '25.4MM', 'milli_px', 96000],
    ['width', '101.6q', 'milli_px', 96000],
    ['width', '1e-999999999999px', 'milli_px', 0],
    ['width', '0e999999999999px', 'milli_px', 0],
    ['width', '1e999999999999px', 'milli_px', 2147483647],
    ['width', '12.5e1px', 'milli_px', 125000],
    ['width', '.05e-1px', 'milli_px', 5],
    ['width', '1e999px', 'milli_px', 2147483647],
    ['width', '1e-999px', 'milli_px', 0],
    ['width', '1e999rem', 'milli_px', 2147483647],
    ['flex-grow', '1e999', 'float64', Number.MAX_VALUE],
    ['line-height', '1e999', 'float64', Number.MAX_VALUE],
    ['opacity', '1e999%', 'float64', 1],
    ['width', '0.00049999999999999994px', 'milli_px', 0],
    ['width', '5e-4px', 'milli_px', 1],
    ['width', 'calc(0.1px + 0.2px + 0.0002px)', 'milli_px', 300],
    ['width', 'calc(1.0004999999999px)', 'milli_px', 1000],
    ['letter-spacing', '0.29em', 'percent_milli', 29000],
    ['border-top-width', 'thin', 'milli_px', 1000],
    ['border-top-width', 'medium', 'milli_px', 3000],
    ['border-top-width', 'thick', 'milli_px', 5000],
    ['opacity', '-0.0001', 'float64', 0],
    ['width', '-0px', 'milli_px', 0],
    ['width', 'calc(0px - 0.0001px)', 'milli_px', 0],
    ['margin-top', '-0.0001px', 'milli_px', 0],
    ['flex-grow', 'calc(infinity)', 'float64', Number.MAX_VALUE],
    ['opacity', '250%', 'float64', 1],
    ['line-height', 'calc(1.5 / 1)', 'float64', 1.5],
    ['line-height', '1.2em', 'percent_milli', 120000],
    ['align-items', 'safe  center', 'enum', 8],
    ['color', 'currentColor', 'enum', 1],
    ['color', 'oklch(0.5 none none)', 'color_rgba8', [99, 99, 99, 255]],
    ['width', 'mod(round(1001cm, 1px), 3px)', 'milli_px', 0], ['width', 'round(1.5PC, 1in)', 'milli_px', 0],
    ['color', 'rgb(calc(255 * sign(mod(round(1001cm, 1px), 3px))) 0 0)', 'color_rgba8', [0, 0, 0, 255]],
    ['opacity', 'calc(1 / -0)', 'float64', 0], ['width', 'min(10px, 1px / -0)', 'milli_px', 0], ['width', 'min(10px, 1px / sign(-0rem))', 'milli_px', 0],
    ['color', 'rgb(calc(1 / -0) calc(1 / 0) 0)', 'color_rgba8', [0, 255, 0, 255]],
    ['color', 'rgb(1e9 10 calc(20 / sign(1rem)))', 'color_rgba8', [255, 10, 20, 255]], ['color', 'color(srgb 0.5 calc(1 / 0) none)', 'color_rgba8', [128, 255, 0, 255]],
    ['font-family', '-apple-system,\n  "Segoe UI"', 'string', '-apple-system, "Segoe UI"'],
    ['font-family', String.raw`"a\"b"`, 'string', `'a"b'`],
    ['grid-template-rows', 'repeat(2,minmax(0,1fr))', 'int32', 2],
    ['grid-template-rows', 'repeat(/**/2 /*,*/ , minmax(0/**/, 1fr)/**/)', 'int32', 2], ['width', 'calc(1px /**/+/**/ 2px)', 'milli_px', 3000],
  ];
  for (const [css, text, kind, value] of cases) {
    assert.deepEqual(translateValue(css, text), { kind, value }, `${css}: ${text}`);
    assert.ok(accepts(contract, contract.properties.find(property => property.css === css), kind, value), `${css}: ${text}`);
  }
});

test('values without a form give a reason', () => {
  const cases = [
    ['width', ''], ['width', '1px 2px'], ['width', 'calc(0)'], ['width', '-1px'], ['width', 'fit-content(3px)'], ['width', 'constructor'],
    ['width', '-0.0001px'], ['width', '-0.0001%'], ['flex-grow', '-0.1'], ['width', 'calc(1px+-2px)'], ['z-index', 'sign(1fr)'], ['z-index', 'sign(1px-2)'], ['left', 'round(-1+1rem, 1px)'], ['left', 'calc(1rem 1rem)'],
    // The escape makes % a unit, which it is not without.
    ['width', String.raw`50\25`], ['width', String.raw`calc(50\25 * 1)`], ['color', String.raw`rgb(50\25 0 0)`],
    // With a font size of 0 these are not what they are with any other.
    ['width', 'calc(sign(1em) * 100px)'], ['z-index', 'sign(-1EM)'], ['line-height', 'sign(1em)'], ['color', 'rgb(calc(sign(1em) * 255) 0 0)'],
    ['color', 'rgb(calc(sign(1fr) * 255) 0 0)'], ['color', 'rgb(calc(1+-2) 0 0)'], ['color', 'rgb(calc(1e999 * 0 + 9) 0 0)'],
    ['width', 'max(1e999px * 0, 1px)'], ['width', 'mod(1e308in, 3px)'], ['width', 'mod(1e999px, 3px)'], ['z-index', 'round(log(8, 2))'], ['width', 'calc(10px * Sin(30deg))'], ['opacity', 'cos(0)'], ['color', 'rgb(tan(1) 0 0)'], ['width', 'calc(1deg)'], ['width', '1deg'],
    ['font-weight', '400.5'], ['font-weight', 'calc(400.5)'], ['z-index', '1.5'], ['z-index', '1.0'], ['z-index', '1e0'], ['font-weight', '1001'], ['font-weight', 'bolder'], ['color', 'canvas'], ['color', 'light-dark(red, blue)'],
    ['font-family', 'sans-serif foo'], ['font-family', 'a, -webkit-body foo'], ['font-family', 'a,,b'], ['font-family', String.raw`"a\"b'"`], ['grid-template-rows', 'repeat(10001, minmax(0, 1fr))'],
  ];
  // JavaScript makes the Kelvin sign a k and takes the no-break space off. In CSS both are part of a name.
  cases.push(['display', 'bloc\u212a'], ['color', 'blac\u212a'], ['color', 'o\u212alab(1 0 0)'], ['color', 'color-mix(in o\u212alab, red, blue)'],
    ['width', 'calc(1px/**/+ 2px)'], ['grid-template-rows', 'repeat(2, minmax(0, 1/**/fr))'], ['display', 'block\u00a0'], ['color', 'red\u00a0'], ['width', '5px\u00a0'], ['width', '\ufeffauto']);
  for (const [css, text] of cases) assert.throws(() => translateValue(css, text), Unsupported, `${css}: ${text}`);
});

test('names of font sizes', () => {
  const sizes = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };
  for (const [name, px] of Object.entries(sizes)) assert.deepEqual(translateValue('font-size', name), { kind: 'milli_px', value: px * 1000 });
  for (const name of ['larger', 'smaller']) assert.throws(() => translateValue('font-size', name), Unsupported);
});

test('names that JavaScript objects have are no keywords', () => {
  for (const css of Object.keys(STYLE_PROPERTIES)) {
    for (const text of ['constructor', '__proto__', 'toString']) {
      if (css === 'font-family') assert.deepEqual(translateValue(css, text), { kind: 'string', value: text });
      else assert.throws(() => translateValue(css, text), Unsupported, `${css}: ${text}`);
    }
  }
});

test('values are split outside of functions', () => {
  assert.deepEqual(splitAtSpaces(' 1px  calc(1px + 2px)/**/3px '), ['1px', 'calc(1px + 2px)', '3px']);
});
