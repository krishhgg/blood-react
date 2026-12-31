import assert from 'node:assert/strict';
import test from 'node:test';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { encodeCommitFrames } from '../dist/packages/reconciler/src/commit-frames.js';
import {
  a11yOps, checkNode, encodeNode, fieldOps, fitsWire, maxBytes, noFields, resolveA11y,
} from '../dist/packages/reconciler/src/node-fields.js';

const numbers = [
  -Infinity, -(2 ** 31) - 1, -(2 ** 31), -1, -0, 0, 0.5, 1, 37, 38, 60, 61, 255, 256, 65535, 65536, 2 ** 31 - 1, 2 ** 31,
  2 ** 32 - 1, 2 ** 32, 2 ** 53, Infinity, NaN,
];
const bigints = [-(2n ** 63n) - 1n, -(2n ** 63n), -1n, 0n, 2n ** 63n - 1n, 2n ** 63n];
const strings = ['', 'a', 'é字😺', '\ud83d', '\ude3a', '\ude3a\ud83d', 'a\ud83db', '\ud83d\ud83d\ude3a', '\0', '1'];
const others = [undefined, null, true, false, [], {}, [1, 2, 3, 4], () => {}, Symbol('s')];
const anything = [...numbers, ...bigints, ...strings, ...others];
const colors = [
  [0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0.5, 0], [0, 0, NaN, 0],
  ...[0, 1, 2, 3].flatMap(i => [-1, 256].map(channel => [0, 0, 0, 0].with(i, channel))),
  [0, 0, 0, '0'], [0, , 0, 0], Object.assign([0, 0, 0, 0], { extra: 1 }), new Uint8Array(4), { length: 4, 0: 0, 1: 0, 2: 0, 3: 0 },
];
const propKinds = ['String', 'Float64', 'Bool', 'Int64', 'Null', 'Remove', 'Enum', 'string', undefined, null, 1];
const styleKinds = ['MilliPx', 'PercentMilli', 'Int32', 'Enum', 'ColorRGBA8', 'Float64', 'String', 'Unset', 'Bool', undefined, null, 1];
const masks = ['capture_mask', 'bubble_mask', 'passive_mask', 'prevent_default_mask'];
const relations = ['labelled_by', 'described_by', 'controls', 'active_descendant'];

const answer = check => {
  try {
    check();
    return 'accepted';
  } catch (error) {
    return `${error.constructor.name}: ${error.message}`;
  }
};

function compare(fields, kind = C.NODE_KIND_VIEW) {
  const encoder = answer(() => encodeNode(kind, false, fields));
  assert.equal(answer(() => checkNode(kind, false, fields)), encoder);
  return encoder;
}

const item = (kind, value) => ({ kind, ...value !== undefined && { value } });
const withProp = (prop, key = 'a') => ({ props: new Map([[key, prop]]) });
const withStyle = (style, id = 1) => ({ style: new Map([[id, style]]) });

test('every value in every field is refused exactly as the encoder refuses it', () => {
  const answers = new Map();
  const note = said => answers.set(said, (answers.get(said) ?? 0) + 1);
  for (const value of [...anything, ...colors]) {
    for (const kind of propKinds) note(compare(withProp(item(kind, value))));
    for (const kind of styleKinds) note(compare(withStyle(item(kind, value))));
    note(compare(withProp(value)));
    note(compare(withStyle(value)));
    note(compare(withProp(item('Null'), value)));
    note(compare(withStyle(item('Int32', 1), value)));
    for (const field of ['version', 'id']) note(compare({ style_table: { version: 1, id: 1, [field]: value } }));
    for (const field of masks) note(compare({ events: { [field]: value } }));
    for (const field of ['role', 'state_flags', 'label', 'value', 'description', ...relations]) note(compare({ a11y: { [field]: value } }));
    for (const field of ['name', 'props', 'style', 'style_table', 'events', 'a11y']) note(compare({ [field]: value }));
    note(compare({ text: value }, C.NODE_KIND_TEXT));
    for (const field of ['value', 'default_value']) note(compare({ [field]: value }, C.NODE_KIND_INPUT));
    note(compare({}, value));
  }
  assert.ok(answers.get('accepted') > 100 && answers.size > 15, [...answers].join('\n'));
});

test('each limit is where the encoder has it', () => {
  const { MAX_STRING_BYTES, MAX_PROPS_PER_OP, MAX_STYLE_OVERRIDES_PER_OP, MAX_COMMIT_PAYLOAD_BYTES } = C;
  const sides = (make, limit, kind) => assert.deepEqual(
    [compare(make(limit), kind), compare(make(limit + 1), kind)].map(said => said === 'accepted'), [true, false],
  );
  const long = 'a'.repeat(MAX_STRING_BYTES);
  for (const [letter, bytes] of [['a', 1], ['é', 2], ['字', 3], ['😺', 4]]) {
    sides(size => ({ text: letter.repeat(Math.floor(size / bytes)) + 'a'.repeat(size % bytes) }), MAX_STRING_BYTES, C.NODE_KIND_TEXT);
  }
  const string = size => 'a'.repeat(size);
  sides(size => ({ value: string(size), default_value: long }), MAX_STRING_BYTES, C.NODE_KIND_INPUT);
  sides(size => withProp(item('String', string(size))), MAX_STRING_BYTES);
  sides(size => withProp(item('Null'), string(size)), MAX_STRING_BYTES);
  sides(size => withStyle(item('String', string(size))), MAX_STRING_BYTES);
  sides(size => ({ a11y: { label: string(size) } }), MAX_STRING_BYTES);

  sides(size => ({ props: new Map(Array.from({ length: size }, (_, i) => [`${i}`, item('Null')])) }), MAX_PROPS_PER_OP);
  // There are fewer style properties than one operation could hold.
  sides(size => ({ style: new Map(Array.from({ length: size }, (_, i) => [i + 1, item('Int32', i)])) }), C.STYLE_PROP_MAX_V1);
  compare({ style: new Map(Array.from({ length: MAX_STYLE_OVERRIDES_PER_OP + 1 }, (_, i) => [i + 1, item('Int32', i)])) });

  // Creating the node takes 13 bytes, beginning its properties 13, and each property 10 besides its text.
  const rest = MAX_COMMIT_PAYLOAD_BYTES - 13 - 13 - 4 * 10 - 3 * MAX_STRING_BYTES;
  sides(size => ({ props: new Map([long, long, long, string(size)].map((value, i) => [`${i}`, item('String', value)])) }), rest);
});

test('random fields get the answer of the encoder, and no operation takes more bytes than is set aside', () => {
  let state = 1;
  const random = limit => { // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
  const pick = list => list[random(list.length)];
  const good = {
    prop: [item('String', 'é'), item('Float64', NaN), item('Bool', true), item('Int64', -1n), item('Null')],
    style: [item('MilliPx', -5), item('Enum', 3), item('ColorRGBA8', [1, 2, 3, 4]), item('Float64', 1.5), item('String', '😺')],
  };
  const sometimes = (fine, wild) => random(10) ? fine() : wild();
  const prop = () => sometimes(() => pick(good.prop), () => item(pick(propKinds), pick(anything)));
  const style = () => sometimes(() => pick(good.style), () => item(pick(styleKinds), pick([...anything, ...colors])));
  const some = make => Array.from({ length: random(4) }, make);
  const seen = { accepted: 0, refused: 0 };
  for (let i = 0; i < 20_000; i++) {
    const kind = pick([C.NODE_KIND_VIEW, C.NODE_KIND_TEXT, C.NODE_KIND_INPUT]);
    const fields = {
      ...random(2) && { props: new Map(some(() => [pick(['a', 'b', 'c', '字']), prop()])) },
      ...random(2) && { style: new Map(some(() => [1 + random(C.STYLE_PROP_MAX_V1), style()])) },
      ...!random(4) && { style_table: { version: sometimes(() => random(9), () => pick(anything)), id: random(9) } },
      ...!random(3) && { events: { [pick(masks)]: sometimes(() => random(0x10000), () => pick(anything)) } },
      ...!random(3) && { a11y: { role: sometimes(() => random(38), () => pick(anything)), label: pick(['', 'é']), [pick(relations)]: 'n' } },
      ...kind === C.NODE_KIND_TEXT && random(2) && { text: sometimes(() => 'text', () => pick(anything)) },
      ...kind === C.NODE_KIND_INPUT && random(2) && { value: sometimes(() => 'text', () => pick(anything)) },
    };
    const accepted = compare(fields, kind) === 'accepted';
    seen[accepted ? 'accepted' : 'refused']++;
    if (!accepted) continue;
    const node_id = { index: 1, gen: 1 };
    const more = { ...fields, a11y: { value: '字', ...fields.a11y } };
    for (const op of [...fieldOps(node_id, noFields, more), ...a11yOps(node_id, null, resolveA11y(more, () => node_id))]) {
      const [frame] = encodeCommitFrames({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, ops: [op] });
      assert.ok(frame.length - C.COMMIT_HEADER_BYTES <= maxBytes(op), op.kind);
    }
  }
  assert.ok(seen.accepted > 5000 && seen.refused > 2000, JSON.stringify(seen));
});

test('ordinary nodes never need the encoder', () => {
  const fields = {
    props: new Map([['a', item('String', 'é😺')], ['b', item('Float64', NaN)], ['c', item('Bool', false)],
      ['d', item('Int64', -(2n ** 63n))], ['e', item('Null')]]),
    style: new Map([item('MilliPx', -1), item('PercentMilli', 5), item('Int32', 0), item('Enum', 1), item('ColorRGBA8', [0, 1, 2, 255]),
      item('Float64', 0.5), item('String', 'x')].map((style, i) => [i + 1, style])),
    style_table: { version: 1, id: 2 }, events: { capture_mask: 1 }, name: 'n',
    a11y: { role: C.A11Y_ROLE_MAX_V1, state_flags: 1, label: 'l', value: 'v', description: 'd', controls: 'n' },
  };
  assert.equal(fitsWire(C.NODE_KIND_VIEW, fields), true);
  assert.equal(fitsWire(C.NODE_KIND_TEXT, { text: 'a'.repeat(1_000_000) }), true);
  assert.equal(fitsWire(C.NODE_KIND_INPUT, { value: 'a', default_value: 'b' }), true);
});
