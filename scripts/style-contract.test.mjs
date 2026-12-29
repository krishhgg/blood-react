/**
 * Checks the style value contract: the values it accepts, every style in the committed wire
 * vectors and traces, the recorded answers of Chromium, and that broken data is noticed.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compare } from './style-chromium.mjs';
import { REPO_ROOT, accepts, checkContract, loadContract, loadSchema, readJson, wireKinds } from './style-contract.mjs';
import { C, decodeFrame } from './wire-v1-codec.mjs';

const contract = loadContract();
const schema = loadSchema();
const record = readJson('style/v1/chromium.json');
const property = (css, from = contract) => from.properties.find(entry => entry.css === css);
const kindNames = Object.fromEntries(Object.entries(wireKinds(schema)).map(([name, number]) => [number, name]));

test('the contract is sound and Chromium agrees with it', () => {
  assert.deepEqual(checkContract(contract, schema), []);
  assert.deepEqual(compare(contract, record), []);
});

test('values are accepted or ignored', () => {
  const cases = [
    ['width', 'milli_px', 0, true],
    ['width', 'milli_px', -1, false],
    ['width', 'milli_px', 2 ** 31 - 1, true],
    ['width', 'milli_px', 2 ** 31, false],
    ['width', 'milli_px', 1.5, false],
    ['width', 'enum', 1, true],
    ['width', 'enum', 0, false],
    ['width', 'enum', 5, false],
    ['width', 'float64', 1, false],
    ['margin-top', 'milli_px', -(2 ** 31), true],
    ['margin-top', 'percent_milli', -100000, true],
    ['padding-top', 'percent_milli', -1, false],
    ['padding-top', 'enum', 1, false],
    ['flex-grow', 'float64', -0, true],
    ['flex-grow', 'float64', -0.5, false],
    ['flex-grow', 'float64', Number.MAX_VALUE, true],
    ['flex-grow', 'float64', NaN, false],
    ['flex-grow', 'float64', Infinity, false],
    ['flex-grow', 'int32', 1, false],
    ['opacity', 'float64', 1.5, true],
    ['opacity', 'float64', -3, true],
    ['opacity', 'float64', NaN, false],
    ['opacity', 'float64', -Infinity, false],
    ['z-index', 'int32', -5, true],
    ['font-weight', 'int32', 1000, true],
    ['font-weight', 'int32', 1001, false],
    ['max-lines', 'int32', 0, false],
    ['grid-template-columns', 'int32', 10001, false],
    ['color', 'color_rgba8', [1, 2, 3, 4], true],
    ['color', 'color_rgba8', [1, 2, 3], false],
    ['color', 'string', 'red', false],
    ['font-family', 'string', '"Noto Sans", sans-serif', true],
    ['font-family', 'string', '"Example, inherit, Sans", Arial', true],
    ['font-family', 'string', 'inherit', false],
    ['font-family', 'string', 'Arial , inherit ', false],
    ['font-family', 'string', 'Arial, serif foo', false],
    ['font-family', 'string', 'Arial, foo serif, "serif foo", serif', true],
    ['font-family', 'string', '"Noto Sans', false],
    ['font-family', 'string', '', false],
    ['font-family', 'string', '"", Arial', true],
    ['font-family', 'string', '--brand, Arial', true],
    ['font-family', 'string', '-', false],
    ['font-family', 'string', '"a\nb"', false],
    ['font-family', 'string', '"a\rb"', false],
    ['font-family', 'string', "'a\fb'", false],
    ['transform', 'string', 'rotate(10deg)', false],
    ['width', 'unset', undefined, false],
  ];
  for (const [css, kind, value, expected] of cases) {
    assert.equal(accepts(contract, property(css), kind, value), expected, `${css} ${kind} ${value}`);
  }
  for (const entry of contract.properties) {
    for (const number of Object.values(contract.wide_keywords)) assert(accepts(contract, entry, 'enum', number), entry.css);
  }
});

test('every style in the committed vectors and traces is accepted', () => {
  const overrides = [];
  const collect = node => {
    if (Array.isArray(node?.overrides)) overrides.push(...node.overrides);
    if (node !== null && typeof node === 'object') Object.values(node).forEach(collect);
  };
  for (const { relPath } of readJson('wire/v1/vectors/manifest.json').valid) {
    const frame = decodeFrame(new Uint8Array(fs.readFileSync(path.join(REPO_ROOT, 'wire/v1/vectors', relPath))));
    if (frame.frame_kind === C.FRAME_KIND_COMMIT) collect(frame.ops);
  }
  const inVectors = overrides.length;
  collect(readJson('wire/v1/traces/scheduler_traces.json'));
  assert(inVectors >= 8 && overrides.length > inVectors, 'styles were found in both');
  for (const { prop_id, val_kind, value } of overrides) {
    const entry = contract.properties.find(({ id }) => id === prop_id);
    assert(val_kind === C.STYLE_VAL_UNSET || accepts(contract, entry, kindNames[val_kind], value), entry.css);
  }
  const display = overrides.find(entry => entry.prop_id === C.STYLE_PROP_DISPLAY);
  assert.equal(display.value, property('display').accepts.enum.flex);
});

test('a wide keyword number is an ordinary number in other kinds', () => {
  const changed = structuredClone(contract);
  property('border-top-width', changed).initial = { milli_px: contract.wide_keywords.inherit };
  assert.deepEqual(checkContract(changed, schema), []);
});

const breaks = {
  'a property is missing': c => c.properties.splice(5, 1),
  'a property is listed twice': c => c.properties.push(property('width', c)),
  'two properties are out of order': c => c.properties.splice(1, 2, c.properties[2], c.properties[1]),
  'a property has the number of another': c => { property('width', c).id = 14; },
  'a property is not in the wire schema': c => { property('width', c).css = 'order'; },
  'two keywords have the same number': c => { property('display', c).accepts.enum.grid = 2; },
  'a keyword number is skipped': c => { property('overflow-x', c).accepts.enum.auto = 6; },
  'the keywords of every property are missing': c => { c.wide_keywords = {}; },
  'a keyword of every property has a negative number': c => { c.wide_keywords.initial = -5; },
  'a keyword of every property does not fit the wire': c => { c.wide_keywords.initial = 2 ** 32; },
  'a keyword of every property has the number of another': c => { c.wide_keywords.initial = 7; },
  'an initial value is a keyword of every property': c => { property('width', c).initial = { enum: 'inherit' }; },
  'a keyword takes the place of inherit': c => { property('color', c).accepts.enum = { inherit: 1 }; },
  'a keyword is unknown to CSS': c => { property('position', c).accepts.enum.nonsense = 6; },
  'a value kind is unknown': c => { property('width', c).accepts.pixels = {}; },
  'a rule has a misspelled field': c => { property('width', c).accepts.milli_px = { minimum: 0 }; },
  'an initial keyword does not exist': c => { property('display', c).initial = { enum: 'inline' }; },
  'an initial value is out of range': c => { property('font-weight', c).initial = { int32: 0 }; },
  'an initial value has a kind that is not accepted': c => { property('flex-grow', c).initial = { int32: 0 }; },
  'an initial value is wrong': c => { property('flex-shrink', c).initial = { float64: 0 }; },
  'an automatic minimum starts as 0': c => { property('min-width', c).initial = { milli_px: 0 }; },
  'color starts as currentcolor': c => { property('color', c).initial = { enum: 'currentcolor' }; },
  'a border starts black': c => { property('border-color', c).initial = { color_rgba8: [0, 0, 0, 255] }; },
  'a property should not inherit': c => { property('opacity', c).inherits = true; },
  'a property should inherit': c => { property('visibility', c).inherits = false; },
  'negative values should be ignored': c => { delete property('width', c).accepts.milli_px.min; },
  'a small negative value should be ignored': c => { property('height', c).accepts.milli_px.min = -500; },
  'negative values should be accepted': c => { property('margin-top', c).accepts.milli_px.min = 0; },
  'a negative range ends too early': c => { property('margin-top', c).accepts.milli_px.min = -1000; },
  'a range is upside down': c => { Object.assign(property('font-weight', c).accepts.int32, { min: 1000, max: 1 }); },
  'a range holds a single number': c => { property('font-weight', c).accepts.int32.min = 1000; },
  'a range has only an upper end': c => { delete property('font-weight', c).accepts.int32.min; },
  'clamp is not a boolean': c => { property('opacity', c).accepts.float64.clamp = 'true'; },
  'an initial value would be clamped': c => { property('opacity', c).initial = { float64: 2 }; },
  'a list of omitted keywords is empty': c => { property('width', c).omitted = []; },
  'a list of omitted keywords is a word': c => { property('width', c).omitted = 'abc'; },
  'an omitted keyword is listed twice': c => { property('width', c).omitted = ['stretch', 'stretch']; },
  'an omitted keyword is accepted': c => { property('display', c).omitted = ['flex']; },
  'a keyword of every property is omitted': c => { property('width', c).omitted = ['inherit']; },
  'an enum has no keywords': c => { property('padding-top', c).accepts.enum = {}; },
  'a property takes two kinds of number': c => { property('z-index', c).accepts.float64 = { min: 0 }; },
  'a bound does not fit the wire': c => { property('width', c).accepts.milli_px.min = -(2 ** 40); },
  'a clamped range ends in the wrong place': c => { property('opacity', c).accepts.float64.max = 2; },
  'a percentage refers to the wrong size': c => { property('margin-top', c).accepts.percent_milli = { of: 'containing_block_height', unknown: 'auto' }; },
  'a percentage of a flex basis refers to a width': c => { property('flex-basis', c).accepts.percent_milli = { min: 0, of: 'containing_block_width' }; },
  'a percentage of an unknown size has no rule': c => { delete property('height', c).accepts.percent_milli.unknown; },
  'a percentage of an unknown size has the wrong rule': c => { property('height', c).accepts.percent_milli.unknown = '0px'; },
  'an inset of an unknown size counts as 0': c => { property('top', c).accepts.percent_milli.unknown = '0px'; },
  'a minimum of an unknown size is automatic': c => { property('min-height', c).accepts.percent_milli.unknown = 'auto'; },
  'a flex basis of an unknown size is automatic': c => { property('flex-basis', c).accepts.percent_milli.unknown = 'auto'; },
  'a gap is one of the 60': c => c.gaps.push({ css: ['z-index'], add: '' }),
  'a gap names no property': c => { c.gaps[0].css = []; },
  'a gap is also unsupported': c => c.unsupported.push('order'),
  'an alias stands for a gap': c => { c.aliases.flex.push('order'); },
  'an alias stands for nothing': c => { c.aliases.flex = []; },
  'a condition has an unknown kind': c => { c.conditions[0].kind = 'stat'; },
  'a condition is listed twice': c => c.conditions.push(c.conditions[0]),
  'a breakpoint has no width': c => { c.conditions.find(({ name }) => name === 'sm').min_width_px = 0; },
  'the width of a breakpoint is misspelled': c => { c.conditions.find(({ name }) => name === 'sm').min_width = 640; },
  'a difference names no property': c => { c.differences[0].css = []; },
  'a difference has no reason': c => { c.differences[0].why = ''; },
  'a difference is listed twice with another answer': c => c.differences.push({ ...c.differences[0], chromium: 'flex' }),
  'the record lacks a property': (c, { properties }) => { delete properties.width; },
  'the record lacks a value': (c, { properties }) => { delete properties.width.values.auto; },
  'the record lacks what a percentage gives': (c, { properties }) => { delete properties.width.ten_percent; },
  'the record has no size for a percentage': (c, { properties }) => { properties.width.ten_percent.row = null; },
  'the record lacks an inherited percentage': (c, { properties }) => { properties.width.inherited = {}; },
  'the record lacks a percentage of an unknown size': (c, { properties }) => { properties.top.unknown = {}; },
  'a difference from Chromium is not listed': c => c.differences.shift(),
  'a listed difference does not exist': c => c.differences.push({ css: ['width'], values: ['initial'], chromium: '0px', why: 'x' }),
};

for (const [name, damage] of Object.entries(breaks)) {
  test(`noticed: ${name}`, () => {
    const broken = structuredClone(contract);
    const answers = structuredClone(record);
    damage(broken, answers.answers);
    let problems = checkContract(broken, schema);
    if (problems.length === 0) problems = compare(broken, answers);
    // An outdated record alone would not show that the mistake itself is seen.
    assert.notDeepEqual(problems.filter(problem => !/^the record answers|: not asked$/.test(problem)), []);
  });
}
