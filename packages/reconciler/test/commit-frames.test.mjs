import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { C, decodeCommitOps, decodeFrame } from '../../../scripts/wire-v1-codec.mjs';
import { encodeCommitFrames } from '../dist/packages/reconciler/src/commit-frames.js';

const base = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n };
const id = (index, gen = 1) => ({ index, gen });
const create = (node_id, node_kind, initial_flags = 0) =>
  ({ kind: 'CreateNode', node_id, node_kind, initial_flags });
const insert = (parent, child, before_sibling = null) =>
  ({ kind: 'InsertBefore', parent, child, before_sibling });
const hidden = (node_id, hidden) => ({ kind: 'SetHidden', node_id, hidden });
const mask = (node_id, capture_mask, bubble_mask, passive_mask, prevent_default_mask) =>
  ({ kind: 'SetEventMask', node_id, capture_mask, bubble_mask, passive_mask, prevent_default_mask });
const ack = (node_id, event_seq, event_bit, prevented) =>
  ({ kind: 'EventAck', node_id, event_seq, event_bit, prevented });
const setText = (node_id, text, text_flags = 0, ack_edit_rev = 0n) =>
  ({ kind: 'SetText', node_id, text_flags, ack_edit_rev, text });
const setProps = (entries, mode_flags = C.PROPS_MODE_PATCH, node_id = id(1)) =>
  ({ kind: 'SetProps', node_id, mode_flags, entries });
const decodedProps = (entries, mode_flags = C.PROPS_MODE_PATCH, node_id = id(1)) =>
  ({ opcode: C.OP_SET_PROPS, node_id, mode_flags, entries });
const setStyle = (overrides, style_flags = 0, style_table_version = 0, style_table_id = 0) =>
  ({ kind: 'SetStyle', node_id: id(1), style_flags, style_table_version, style_table_id, overrides });
const decodedStyle = ({ kind, overrides, ...fields }, expected = []) =>
  ({ opcode: C.OP_SET_STYLE, ...fields, overrides: expected });
const a11y = {
  kind: 'SetA11y', node_id: id(1), a11y_flags: 0, role: 0, present_mask: 0, clear_mask: 0, state_flags: 0,
};
const decodedA11y = ({ kind, ...fields }) => ({ opcode: C.OP_SET_A11Y, ...fields });
const a11yStrings = [
  ['label', C.A11Y_FIELD_LABEL, ''], ['value', C.A11Y_FIELD_VALUE, '\ufeffx'],
  ['description', C.A11Y_FIELD_DESCRIPTION, 'a\0😺'],
];
const a11yRelations = [
  ['labelled_by', C.A11Y_FIELD_LABELLED_BY, id(2, 3)],
  ['described_by', C.A11Y_FIELD_DESCRIBED_BY, id(2, 4)],
  ['controls', C.A11Y_FIELD_CONTROLS, id(0xffffffff, 1)],
  ['active_descendant', C.A11Y_FIELD_ACTIVE_DESCENDANT, id(3, 0xffffffff)],
];
const a11yFields = [...a11yStrings, ...a11yRelations];
const allA11y = {
  ...a11y, present_mask: 0x1ff, ...Object.fromEntries(a11yFields.map(([key, , value]) => [key, value])),
};
const decodedText = ({ node_id, text_flags, ack_edit_rev, text }) =>
  ({ opcode: C.OP_SET_TEXT, node_id, text_flags, ack_edit_rev: String(ack_edit_rev), text });
const textPrefix = 25; // §5.8 includes the u32 UTF-8 byte length.
const edit = {
  kind: 'SetEditState', node_id: id(4), ack_edit_rev: 9007199254745678n,
  sel_start_utf8: 1, sel_end_utf8: 26, sel_start_utf16: 1, sel_end_utf16: 12,
  ime_behavior: C.IME_BEHAVIOR_COMMIT_COMPOSITION, edit_flags: C.EDIT_FLAG_HAS_SELECTION,
};
const decodedEdit = ({ kind, ack_edit_rev, ...fields }) =>
  ({ opcode: C.OP_SET_EDIT_STATE, ack_edit_rev: String(ack_edit_rev), ...fields });
const move = { kind: 'MoveBefore', parent: id(1), child: id(2), before_sibling: id(3) };
const remove = { kind: 'RemoveChild', parent: id(1), child: id(3) };
const del = { kind: 'DeleteSubtree', node_id: id(5) };
const cases = [
  ['commit_empty', base, []],
  ['commit_create_insert', { ...base, root_incarnation: 9007199254740995n }, [
    create(id(1), C.NODE_KIND_VIEW, C.NODE_FLAG_FOCUSABLE), insert(null, id(1)),
  ]],
  ['commit_insert_move_order', { ...base, commit_seq: 2n }, [
    create(id(1), C.NODE_KIND_VIEW), create(id(2), C.NODE_KIND_TEXT),
    create(id(3), C.NODE_KIND_TEXT_SPAN), insert(null, id(1)),
    insert(id(1), id(2)), insert(id(1), id(3), id(2)), move, remove,
  ]],
  ['commit_props_all_modes', { ...base, commit_seq: 3n }, [
    setProps([
      { key: 'title', kind: 'String', value: 'Blood React 🚀' },
      { key: 'rowCount', kind: 'Int64', value: -9007199254740999n },
      { key: 'ratio', kind: 'Float64', value: 1.5 },
      { key: 'enabled', kind: 'Bool', value: true },
      { key: 'placeholder', kind: 'Null' },
    ], C.PROPS_MODE_REPLACE_ALL),
    setProps([{ key: 'placeholder', kind: 'Remove' }, { key: 'enabled', kind: 'Bool', value: false }]),
  ]],
  ['commit_utf8_leading_bom_ufeff', { ...base, commit_seq: 3n }, [
    setText(id(2), '\ufeffA'),
    setProps([{ key: '\ufeff', kind: 'String', value: '\ufeffhello' }]),
  ]],
  ['commit_style_table_and_overrides', { ...base, commit_seq: 4n }, [
    setStyle([
      { prop_id: C.STYLE_PROP_WIDTH, kind: 'MilliPx', value: 320500 },
      { prop_id: C.STYLE_PROP_HEIGHT, kind: 'PercentMilli', value: 100000 },
      { prop_id: C.STYLE_PROP_DISPLAY, kind: 'Enum', value: 2 },
      { prop_id: C.STYLE_PROP_BACKGROUND_COLOR, kind: 'ColorRGBA8', value: [24, 30, 44, 255] },
      { prop_id: C.STYLE_PROP_OPACITY, kind: 'Float64', value: 0.75 },
      { prop_id: C.STYLE_PROP_Z_INDEX, kind: 'Int32', value: 10 },
      { prop_id: C.STYLE_PROP_FONT_FAMILY, kind: 'String', value: 'Noto Sans' },
      { prop_id: C.STYLE_PROP_MIN_WIDTH, kind: 'Unset' },
    ], C.STYLE_FLAG_APPLY_TABLE | C.STYLE_FLAG_CLEAR_OVERRIDES, 3, 42),
  ]],
  ['commit_text_and_edit_state', { ...base, commit_seq: 5n }, [
    setText(id(2), 'Cafe\u0301 日本語 مرحبا'),
    setText(id(4), 'A👨‍👩‍👧‍👦B', C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, 9007199254745678n), edit,
  ]],
  ['commit_suspense_hidden', { ...base, commit_seq: 6n }, [hidden(id(1), true), hidden(id(2), false)]],
  ['commit_event_mask_and_ack', { ...base, commit_seq: 7n }, [
    mask(id(4), C.EVENT_MASK_POINTER_DOWN, C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_TEXT_INPUT,
      C.EVENT_MASK_SCROLL | C.EVENT_MASK_WHEEL, C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_CONTEXT_MENU),
    ack(id(4), 9007199254741234n, C.EVENT_MASK_KEY_DOWN, true),
  ]],
  ['commit_a11y_relations_and_clear', { ...base, commit_seq: 8n }, [
    {
      ...a11y, node_id: id(4, 2), role: C.A11Y_ROLE_COMBOBOX,
      present_mask: C.A11Y_FIELD_ROLE | C.A11Y_FIELD_STATE_FLAGS | C.A11Y_FIELD_LABEL | C.A11Y_FIELD_VALUE |
        C.A11Y_FIELD_DESCRIPTION | C.A11Y_FIELD_LABELLED_BY | C.A11Y_FIELD_DESCRIBED_BY |
        C.A11Y_FIELD_CONTROLS | C.A11Y_FIELD_ACTIVE_DESCENDANT,
      state_flags: C.A11Y_STATE_EXPANDED | C.A11Y_STATE_REQUIRED | C.A11Y_STATE_FOCUSED,
      label: 'Command Palette', value: 'Open File', description: 'Type to filter workspace commands',
      labelled_by: id(2), described_by: id(3), controls: id(5), active_descendant: id(6, 3),
    },
    { ...a11y, node_id: id(7), a11y_flags: C.A11Y_OP_CLEAR_ALL },
  ]],
  ['commit_delete_subtree', { ...base, commit_seq: 9n }, [del]],
];

const vectors = new URL('../../../wire/v1/vectors/', import.meta.url);
const { valid } = JSON.parse(readFileSync(new URL('manifest.json', vectors), 'utf8'));
for (const [name, identity, ops] of cases) {
  test(`${name} matches committed bytes and reference decoding`, () => {
    const { relPath, expected } = valid.find(v => v.name === name);
    const golden = new Uint8Array(readFileSync(new URL(relPath, vectors)));
    const frames = encodeCommitFrames({ ...identity, ops });
    assert.deepEqual(frames, [golden]);
    assert.deepEqual(decodeFrame(frames[0]), expected);
    const [second] = encodeCommitFrames({ ...identity, ops });
    assert.notEqual(frames[0].buffer, second.buffer);
    frames[0].fill(0);
    assert.deepEqual(second, golden);
    assert.deepEqual(encodeCommitFrames({ ...identity, ops }), [golden]);
  });
}

const invalidU32 = [0, -1, 2 ** 32, 1.5, NaN, Infinity, '1', 1n, undefined];

test('commit identities require nonzero u32 and exact nonzero u64 bigints', () => {
  const empty = { ...base, ops: [] };
  for (const root_id of invalidU32) {
    assert.throws(() => encodeCommitFrames({ ...empty, root_id }), RangeError);
  }
  for (const field of ['root_incarnation', 'structural_epoch', 'commit_seq']) {
    for (const value of [1n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
      const [frame] = encodeCommitFrames({ ...empty, [field]: value });
      assert.equal(decodeFrame(frame).header[field], String(value));
    }
    for (const value of [0n, -1n, 2n ** 64n, 1, 2 ** 53, '1', undefined]) {
      assert.throws(() => encodeCommitFrames({ ...empty, [field]: value }), RangeError);
    }
  }
  for (const tx_group_id of [1n, -1n, 2n ** 64n, 0, '0', null]) {
    assert.throws(() => encodeCommitFrames({ ...empty, tx_group_id }), RangeError);
  }
  const [omitted] = encodeCommitFrames(empty);
  assert.deepEqual(encodeCommitFrames({ ...empty, flags: 0 }), [omitted]);
  for (const flags of [1, 16, 65536, -1, 0.5, '0', null]) {
    assert.throws(() => encodeCommitFrames({ ...empty, flags }), RangeError);
  }
});

test('only parent and before_sibling accept canonical null IDs', () => {
  const nil = id(0, 0);
  const max = id(0xffffffff, 0xffffffff);
  const [frame] = encodeCommitFrames({ ...base, ops: [
    insert(nil, max, null), { ...move, parent: null, before_sibling: nil }, { ...remove, parent: null },
  ] });
  assert.deepEqual(decodeFrame(frame).ops, [
    { opcode: C.OP_INSERT_BEFORE, parent: nil, child: max, before_sibling: nil },
    { opcode: C.OP_MOVE_BEFORE, parent: nil, child: id(2), before_sibling: nil },
    { opcode: C.OP_REMOVE_CHILD, parent: nil, child: id(3) },
  ]);

  for (const op of [create(id(1), C.NODE_KIND_VIEW), insert(null, id(1)), move, remove, del, hidden(id(1), true)]) {
    for (const key of ['node_id', 'child', 'parent', 'before_sibling']) {
      if (!(key in op)) continue;
      const invalid = [undefined, ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])];
      if (key === 'node_id' || key === 'child') invalid.push(null, nil);
      for (const bad of invalid) {
        assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...op, [key]: bad }] }), RangeError);
      }
    }
  }
});

test('checks node kinds, flags and booleans before conversion', () => {
  const both = C.NODE_FLAG_HIDDEN | C.NODE_FLAG_FOCUSABLE;
  const op = create(id(1), C.NODE_KIND_FRAGMENT_ROOT, both);
  const [frame] = encodeCommitFrames({ ...base, ops: [op] });
  assert.deepEqual(decodeFrame(frame).ops, [
    { opcode: C.OP_CREATE_NODE, node_id: id(1), node_kind: C.NODE_KIND_FRAGMENT_ROOT, initial_flags: both },
  ]);
  const invalid = [-1, 1.5, 256, 257, 2 ** 32 + 1, NaN, Infinity, '1', 1n, true, null, undefined];
  for (const node_kind of [0, C.NODE_KIND_FRAGMENT_ROOT + 1, ...invalid]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...op, node_kind }] }), RangeError);
  }
  for (const initial_flags of [4, 128, 255, ...invalid]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...op, initial_flags }] }), RangeError);
  }
  for (const value of [0, 1, 2, 256, 'false', null, undefined]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [hidden(id(1), value)] }), RangeError);
  }
});

test('exactly one full chunk stays single and a late failure returns no prefix', () => {
  // 2618 × 25 + 2 × 13 = 65476 payload bytes.
  const ops = [...Array(2618).fill(move), hidden(id(1), true), hidden(id(1), false)];
  const frames = encodeCommitFrames({ ...base, ops });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].length, C.MAX_CHUNK_FRAME_BYTES);
  assert.equal(decodeFrame(frames[0]).ops.length, ops.length);
  const saved = frames[0].slice();
  for (const bad of [{ kind: 'SetText' }, { opcode: C.OP_SET_STYLE }, hidden(id(1), 2), undefined]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [...ops, bad] }), RangeError);
    assert.deepEqual(frames[0], saved);
  }
});

test('one byte past capacity preserves the final reserved byte in its own chunk', () => {
  const ops = [...Array(2617).fill(move), ...Array(4).fill(hidden(id(1), true))];
  const frames = encodeCommitFrames({ ...base, ops });
  assert.equal(frames.length, 2);
  const [first, last] = frames.map(frame => decodeFrame(frame).chunk_payload);
  assert.equal(first.length, C.MAX_CHUNK_PAYLOAD_BYTES);
  assert.deepEqual(last, Uint8Array.of(0));
  const decoded = decodeCommitOps(new Uint8Array([...first, ...last]), ops.length);
  assert.deepEqual(decoded.at(-1), { opcode: C.OP_SET_HIDDEN, node_id: id(1), hidden: true });
});

test('at the op cap all chunks repeat metadata and reassemble across a split NodeId', () => {
  const ops = Array.from({ length: C.MAX_OPS_PER_COMMIT }, (_, i) =>
    hidden(id(i + 1, 0x89abcdef), i % 2 === 0));
  const commit = {
    root_id: 0xffffffff, root_incarnation: 2n ** 53n + 1n, structural_epoch: 2n ** 63n + 3n,
    commit_seq: 2n ** 64n - 1n, tx_group_id: 0n, ops,
  };
  const frames = encodeCommitFrames(commit);
  const total = ops.length * 13;
  const limit = C.MAX_CHUNK_PAYLOAD_BYTES;
  assert.equal(limit % 13, 8); // Opcode and seven bytes of the next NodeId.
  assert.equal(frames.length, Math.ceil(total / limit));
  assert.equal(new Set(frames.map(f => f.buffer)).size, frames.length);
  const payload = new Uint8Array(total);
  for (const [i, frame] of frames.entries()) {
    const { header, chunk_payload } = decodeFrame(frame);
    const length = Math.min(limit, total - i * limit);
    assert.equal(frame.buffer.byteLength, C.COMMIT_HEADER_BYTES + length);
    assert.deepEqual(header, {
      frame_kind: C.FRAME_KIND_COMMIT, root_id: commit.root_id,
      root_incarnation: String(commit.root_incarnation), structural_epoch: String(commit.structural_epoch),
      commit_seq: String(commit.commit_seq), tx_group_id: '0', chunk_index: i, chunk_count: frames.length,
      op_count: ops.length, payload_len: length,
    });
    payload.set(chunk_payload, i * limit);
  }
  assert.deepEqual(decodeCommitOps(payload, ops.length), ops.map(({ node_id, hidden }) =>
    ({ opcode: C.OP_SET_HIDDEN, node_id, hidden })));
});

test('rejects non-arrays, holes and excess counts before reading operations', () => {
  assert.throws(() => encodeCommitFrames({ ...base, ops: { length: 0 } }), TypeError);
  assert.throws(() => encodeCommitFrames({ ...base, ops: Array(1) }), RangeError);
  const ops = Array(C.MAX_OPS_PER_COMMIT + 1);
  Object.defineProperty(ops, 0, { get() { assert.fail('read oversized input'); } });
  assert.throws(() => encodeCommitFrames({ ...base, ops }), RangeError);
});

test('only EventAck accepts a root target among event operations', () => {
  const nil = id(0, 0);
  const max = id(0xffffffff, 0xffffffff);
  const [frame] = encodeCommitFrames({ ...base, ops: [
    mask(max, 0, 0, 0, 0), ack(null, 1n, 0, false), ack(nil, 2n, 0, true), ack(max, 3n, 0, false),
  ] });
  assert.deepEqual(decodeFrame(frame).ops.map(op => op.node_id), [max, nil, nil, max]);

  for (const bad of [null, nil]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [mask(bad, 0, 0, 0, 0)] }), RangeError);
  }
  for (const bad of [undefined, ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])]) {
    for (const op of [mask(bad, 0, 0, 0, 0), ack(bad, 1n, 0, false)]) {
      assert.throws(() => encodeCommitFrames({ ...base, ops: [op] }), RangeError);
    }
  }
});

test('all five mask fields allow empty and combined low bits without ACK matching', () => {
  const node_id = id(1);
  for (const bits of [0, 1, 3, C.EVENT_MASK_A11Y_ACTION, 0xffff]) {
    const [frame] = encodeCommitFrames({ ...base, ops: [
      mask(node_id, bits, bits, bits, bits), ack(node_id, 1n, bits, false),
    ] });
    assert.deepEqual(decodeFrame(frame).ops, [
      { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: bits, bubble_mask: bits,
        passive_mask: bits, prevent_default_mask: bits },
      { opcode: C.OP_EVENT_ACK, node_id, event_seq: '1', event_bit: bits, prevented: false },
    ]);
  }
});

test('each mask rejects reserved bits and values that would truncate or coerce', () => {
  const fields = ['capture_mask', 'bubble_mask', 'passive_mask', 'prevent_default_mask', 'event_bit'];
  for (const field of fields) {
    const op = field === 'event_bit' ? ack(null, 1n, 0, true) : mask(id(1), 0, 0, 0, 0);
    for (const value of [0x10000, 0x80000000, 0xffffffff, 2 ** 32, 2 ** 32 + 1, -(2 ** 32),
      -1, 0.5, NaN, Infinity, '1', 1n, true, null, undefined]) {
      assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...op, [field]: value }] }), RangeError);
    }
  }
});

test('EventAck requires an exact positive u64 bigint and a boolean with zero padding', () => {
  for (const seq of [1n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
    for (const prevented of [false, true]) {
      const [frame] = encodeCommitFrames({ ...base, ops: [ack(null, seq, 1, prevented)] });
      assert.deepEqual(decodeFrame(frame).ops, [
        { opcode: C.OP_EVENT_ACK, node_id: id(0, 0), event_seq: String(seq), event_bit: 1, prevented },
      ]);
      assert.deepEqual(frame.slice(-4), Uint8Array.of(prevented ? 1 : 0, 0, 0, 0));
    }
  }
  for (const seq of [0n, -1n, 2n ** 64n, 2n ** 64n + 1n, 1, 2 ** 53, '1', true, null, undefined]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [ack(null, seq, 1, true)] }), RangeError);
  }
  for (const value of [0, 1, 2, 256, 'false', 1n, null, undefined]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [ack(null, 1n, 1, value)] }), RangeError);
  }
});

test('mixed commits retain event operations in order with all six structural operations', () => {
  const node_id = id(2);
  const [frame] = encodeCommitFrames({ ...base, ops: [
    create(node_id, C.NODE_KIND_VIEW), mask(node_id, 1, 2, 4, 8), insert(id(1), node_id),
    hidden(node_id, false), ack(node_id, 7n, 8, true), move, mask(node_id, 0, 0, 0, 0), remove, del,
  ] });
  assert.deepEqual(decodeFrame(frame).ops, [
    { opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
    { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 1, bubble_mask: 2, passive_mask: 4, prevent_default_mask: 8 },
    { opcode: C.OP_INSERT_BEFORE, parent: id(1), child: node_id, before_sibling: id(0, 0) },
    { opcode: C.OP_SET_HIDDEN, node_id, hidden: false },
    { opcode: C.OP_EVENT_ACK, node_id, event_seq: '7', event_bit: 8, prevented: true },
    { opcode: C.OP_MOVE_BEFORE, parent: id(1), child: node_id, before_sibling: id(3) },
    { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 0, bubble_mask: 0, passive_mask: 0, prevent_default_mask: 0 },
    { opcode: C.OP_REMOVE_CHILD, parent: id(1), child: id(3) },
    { opcode: C.OP_DELETE_SUBTREE, node_id: id(5) },
  ]);
});

test('a split event_seq reassembles exactly and late event errors leave prior buffers intact', () => {
  // 2618 × 25 + 13 + 9 leaves four bytes of event_seq in the first chunk.
  const seq = 0xfedcba9876543211n;
  const ops = [...Array(2618).fill(mask(id(1), 0, 1, 2, 3)), hidden(id(1), false),
    ack(id(1), seq, 3, true), del];
  const frames = encodeCommitFrames({ ...base, ops });
  assert.equal(frames.length, 2);
  assert.notEqual(frames[0].buffer, frames[1].buffer);
  const [first, last] = frames.map(frame => decodeFrame(frame).chunk_payload);
  assert.equal(first.length, C.MAX_CHUNK_PAYLOAD_BYTES);
  assert.deepEqual(first.slice(-4), Uint8Array.of(0x11, 0x32, 0x54, 0x76));
  assert.deepEqual(last.slice(0, 4), Uint8Array.of(0x98, 0xba, 0xdc, 0xfe));
  const decoded = decodeCommitOps(new Uint8Array([...first, ...last]), ops.length);
  assert.deepEqual(decoded.slice(-2), [
    { opcode: C.OP_EVENT_ACK, node_id: id(1), event_seq: String(seq), event_bit: 3, prevented: true },
    { opcode: C.OP_DELETE_SUBTREE, node_id: id(5) },
  ]);

  const saved = frames.map(frame => frame.slice());
  for (const bad of [mask(id(1), 0, 0, 0, 0x10000), ack(null, seq, 1, 1), null]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [...ops, bad] }), RangeError);
    assert.deepEqual(frames, saved);
  }
});

test('SetEditState matches the final 37 bytes of commit_text_and_edit_state', () => {
  const { relPath, expected } = valid.find(v => v.name === 'commit_text_and_edit_state');
  const record = new Uint8Array(readFileSync(new URL(relPath, vectors))).slice(-37);
  const [frame] = encodeCommitFrames({ ...base, ops: [edit] });
  assert.deepEqual(frame.subarray(C.COMMIT_HEADER_BYTES), record);
  assert.deepEqual(decodeFrame(frame).ops, [expected.ops.at(-1)]);
});

test('SetEditState preserves unsigned revisions, independent offsets, IME modes and flag combinations', () => {
  const max = 0xffffffff;
  const both = C.EDIT_FLAG_HAS_SELECTION | C.EDIT_FLAG_FORCE_OVERWRITE;
  for (const ack_edit_rev of [0n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
    for (const ime_behavior of [C.IME_BEHAVIOR_PRESERVE, C.IME_BEHAVIOR_COMMIT_COMPOSITION,
      C.IME_BEHAVIOR_CANCEL_COMPOSITION]) {
      for (const edit_flags of [0, C.EDIT_FLAG_HAS_SELECTION, C.EDIT_FLAG_FORCE_OVERWRITE, both]) {
        const op = { ...edit, node_id: id(max, max), ack_edit_rev, ime_behavior, edit_flags };
        const ops = [
          { ...op, sel_start_utf8: max, sel_end_utf8: 0, sel_start_utf16: max, sel_end_utf16: 0 },
          { ...op, sel_start_utf8: 0, sel_end_utf8: max, sel_start_utf16: 0, sel_end_utf16: max },
          // The wire layer has no text against which to reconcile the two offset pairs.
          { ...op, sel_start_utf8: 0, sel_end_utf8: 1, sel_start_utf16: max, sel_end_utf16: 2 },
          { ...op, sel_start_utf8: 26, sel_end_utf8: 3, sel_start_utf16: 12, sel_end_utf16: 2 },
        ];
        const [frame] = encodeCommitFrames({ ...base, ops });
        assert.deepEqual(decodeFrame(frame).ops, ops.map(decodedEdit));
        assert.deepEqual(frame.slice(-4), Uint8Array.of(ime_behavior, edit_flags, 0, 0));
      }
    }
  }
});

test('SetEditState rejects null or malformed IDs and invalid fields before conversion', () => {
  function reject(field, values) {
    for (const value of values) {
      assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...edit, [field]: value }] }), RangeError);
    }
  }
  reject('node_id', [null, undefined, id(0, 0), ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])]);
  reject('ack_edit_rev', [-1n, 2n ** 64n, 2n ** 64n + 1n, 0, 1, 2 ** 53, '1', true, null, undefined]);
  const invalid = [-1, -(2 ** 32), 2 ** 32, 2 ** 32 + 1, 1.5, NaN, Infinity, '1', 1n, true, null, undefined];
  for (const field of ['sel_start_utf8', 'sel_end_utf8', 'sel_start_utf16', 'sel_end_utf16']) {
    reject(field, invalid);
  }
  reject('ime_behavior', [3, 255, 256, 257, ...invalid]);
  reject('edit_flags', [4, 128, 255, 256, 257, ...invalid]);
});

test('mixed frames keep edits in order with structural and event operations', () => {
  const { node_id } = edit;
  const reset = { ...edit, ack_edit_rev: 0n, edit_flags: 0 };
  const [frame] = encodeCommitFrames({ ...base, ops: [
    create(node_id, C.NODE_KIND_INPUT), edit, mask(node_id, 1, 2, 4, 8),
    ack(node_id, 7n, 8, true), reset, hidden(node_id, true),
  ] });
  assert.deepEqual(decodeFrame(frame).ops, [
    { opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_INPUT, initial_flags: 0 },
    decodedEdit(edit),
    { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 1, bubble_mask: 2, passive_mask: 4, prevent_default_mask: 8 },
    { opcode: C.OP_EVENT_ACK, node_id, event_seq: '7', event_bit: 8, prevented: true },
    decodedEdit(reset),
    { opcode: C.OP_SET_HIDDEN, node_id, hidden: true },
  ]);
});

test('maximum-width edit batch reassembles split offsets and revisions in independent buffers', () => {
  const ops = Array.from({ length: C.MAX_OPS_PER_COMMIT }, (_, i) => ({
    ...edit, node_id: id(i + 1), ack_edit_rev: 0xfedcba9876543210n, sel_end_utf8: 0x87654321,
  }));
  const frames = encodeCommitFrames({ ...base, ops });
  const limit = C.MAX_CHUNK_PAYLOAD_BYTES;
  const payload = new Uint8Array(37 * ops.length);
  assert.equal(frames.length, Math.ceil(payload.length / limit));
  assert.equal(new Set(frames.map(f => f.buffer)).size, frames.length);
  for (const [i, frame] of frames.entries()) {
    const { header, chunk_payload } = decodeFrame(frame);
    assert.equal(header.chunk_index, i);
    assert.equal(header.chunk_count, frames.length);
    assert.equal(header.op_count, ops.length);
    assert.equal(chunk_payload.length, Math.min(limit, payload.length - i * limit));
    payload.set(chunk_payload, i * limit);
  }
  // The first boundary bisects sel_end_utf8, the seventh bisects ack_edit_rev.
  assert.deepEqual(payload.slice(limit - 2, limit + 2), Uint8Array.of(0x21, 0x43, 0x65, 0x87));
  assert.deepEqual(payload.slice(7 * limit - 4, 7 * limit + 4),
    Uint8Array.of(0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc, 0xfe));
  assert.deepEqual(decodeCommitOps(payload, ops.length), ops.map(decodedEdit));
});

test('late edit failures leave earlier calls and their buffers intact', () => {
  const ops = Array(Math.ceil(C.MAX_CHUNK_PAYLOAD_BYTES / 37)).fill(edit);
  const frames = encodeCommitFrames({ ...base, ops });
  const second = encodeCommitFrames({ ...base, ops });
  const saved = frames.map(frame => frame.slice());
  for (const bad of [{ ...edit, ack_edit_rev: -1n }, { ...edit, sel_end_utf16: 2 ** 32 },
    { ...edit, ime_behavior: 3 }, { ...edit, edit_flags: 4 }]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [...ops, bad] }), RangeError);
    assert.deepEqual(frames, saved);
  }
  for (const frame of frames) frame.fill(0);
  assert.deepEqual(second, saved);
});

function reassemble(frames, count, total) {
  const limit = C.MAX_CHUNK_PAYLOAD_BYTES;
  assert.equal(frames.length, Math.ceil(total / limit));
  assert.equal(new Set(frames.map(f => f.buffer)).size, frames.length);
  const payload = new Uint8Array(total);
  for (const [i, frame] of frames.entries()) {
    const { header, chunk_payload } = decodeFrame(frame);
    assert.equal(header.chunk_index, i);
    assert.equal(header.chunk_count, frames.length);
    assert.equal(header.op_count, count);
    assert.equal(header.payload_len, Math.min(limit, total - i * limit));
    assert.equal(frame.buffer.byteLength, C.COMMIT_HEADER_BYTES + header.payload_len);
    payload.set(chunk_payload, i * limit);
  }
  return decodeCommitOps(payload, count);
}

test('SetText matches both commit_multichunk_part0 and commit_multichunk_part1', () => {
  const text = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(Math.ceil(69500 / 26)).slice(0, 69500);
  const op = setText(id(10), text);
  const ops = [create(id(10), C.NODE_KIND_TEXT), op];
  const frames = encodeCommitFrames({ ...base, commit_seq: 10n, ops });
  const golden = ['commit_multichunk_part0', 'commit_multichunk_part1'].map(name => {
    const { relPath } = valid.find(v => v.name === name);
    return new Uint8Array(readFileSync(new URL(relPath, vectors)));
  });
  assert.deepEqual(frames, golden);
  assert.deepEqual(reassemble(frames, 2, 13 + textPrefix + text.length), [
    { opcode: C.OP_CREATE_NODE, node_id: id(10), node_kind: C.NODE_KIND_TEXT, initial_flags: 0 },
    decodedText(op),
  ]);
});

test('SetText matches the first record of commit_utf8_leading_bom_ufeff', () => {
  const { relPath, expected } = valid.find(v => v.name === 'commit_utf8_leading_bom_ufeff');
  const golden = new Uint8Array(readFileSync(new URL(relPath, vectors)));
  const [frame] = encodeCommitFrames({ ...base, ops: [setText(id(2), '\ufeffA')] });
  const start = C.COMMIT_HEADER_BYTES;
  assert.deepEqual(frame.subarray(start), golden.subarray(start, start + textPrefix + 4));
  assert.deepEqual(decodeFrame(frame).ops, [expected.ops[0]]);
});

test('SetText preserves NUL, scalar boundaries, combining marks and exact unsigned revisions', () => {
  const text = '\0\x7f\x80\u07ff\u0800\ud7ff\ue000\uffff\u{10000}\u{10ffff}e\u0301é';
  for (const revision of [0n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
    const op = setText(id(0xffffffff, 0xffffffff), text, C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, revision);
    const [frame] = encodeCommitFrames({ ...base, ops: [op] });
    assert.deepEqual(decodeFrame(frame).ops, [decodedText(op)]);
    assert.deepEqual(frame.subarray(C.COMMIT_HEADER_BYTES + textPrefix), Uint8Array.of(
      0, 0x7f, 0xc2, 0x80, 0xdf, 0xbf, 0xe0, 0xa0, 0x80, 0xed, 0x9f, 0xbf, 0xee, 0x80, 0x80,
      0xef, 0xbf, 0xbf, 0xf0, 0x90, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf, 0x65, 0xcc, 0x81, 0xc3, 0xa9,
    ));
  }
});

test('SetText preserves empty writes in order among structural, event and edit operations', () => {
  const empty = setText(id(4), '');
  const update = setText(id(4), 'a\0b');
  const [frame] = encodeCommitFrames({ ...base, ops: [
    create(id(4), C.NODE_KIND_INPUT), empty, update, ack(null, 1n, 1, false), empty, edit, empty,
  ] });
  assert.deepEqual(decodeFrame(frame).ops, [
    { opcode: C.OP_CREATE_NODE, node_id: id(4), node_kind: C.NODE_KIND_INPUT, initial_flags: 0 },
    decodedText(empty), decodedText(update),
    { opcode: C.OP_EVENT_ACK, node_id: id(0, 0), event_seq: '1', event_bit: 1, prevented: false },
    decodedText(empty), decodedEdit(edit), decodedText(empty),
  ]);
});

test('SetText rejects missing fields, malformed targets, coercion and invalid acknowledgments', () => {
  const op = setText(id(1), 'x', C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV);
  function reject(bad) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [bad] }), RangeError);
  }
  for (const field of Object.keys(op)) {
    const bad = { ...op };
    delete bad[field];
    reject(bad);
  }
  for (const node_id of [null, undefined, id(0, 0), {}, ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])]) {
    reject({ ...op, node_id });
  }
  for (const text of [null, undefined, 0, 1n, true, ['x'], new String('x'), { toString: () => 'x' }]) {
    reject({ ...op, text });
  }
  for (const text_flags of [2, 3, 128, 255, 256, 257, 2 ** 32, 2 ** 32 + 1,
    -1, -256, 0.5, NaN, Infinity, '1', 1n, true, false, null, undefined]) {
    reject({ ...op, text_flags });
  }
  for (const ack_edit_rev of [-1n, 2n ** 64n, 2n ** 64n + 1n, 0, 1, 2 ** 53, '1', true, null, undefined]) {
    reject({ ...op, ack_edit_rev });
  }
  reject({ ...op, text_flags: 0, ack_edit_rev: 1n });
});

function once(target) {
  const seen = new Set();
  return new Proxy(target, {
    get(obj, key) {
      assert.ok(!seen.has(key), 'repeated read of ' + String(key));
      seen.add(key);
      return obj[key];
    },
  });
}

test('SetText reads caller-owned fields and array entries once', () => {
  const op = setText(id(1), 'a😺', C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, 12n);
  const wrapped = once({ ...op, node_id: once(op.node_id) });
  const [frame] = encodeCommitFrames(once({ ...base, ops: once([wrapped]) }));
  assert.deepEqual(decodeFrame(frame).ops, [decodedText(op)]);
});

test('SetText splits inside a scalar and rejects late unpaired surrogates atomically', () => {
  const limit = C.MAX_CHUNK_PAYLOAD_BYTES;
  const op = setText(id(1), 'x'.repeat(limit - textPrefix - 2) + '😺');
  const ops = [op, edit];
  const frames = encodeCommitFrames({ ...base, ops });
  assert.deepEqual(frames[0].slice(-2), Uint8Array.of(0xf0, 0x9f));
  assert.deepEqual(frames[1].slice(C.COMMIT_HEADER_BYTES, C.COMMIT_HEADER_BYTES + 2), Uint8Array.of(0x98, 0xba));
  assert.deepEqual(reassemble(frames, ops.length, limit + 2 + 37), [decodedText(op), decodedEdit(edit)]);
  const saved = frames.map(f => f.slice());
  for (const bad of ['\ud800', '\udfff', '\ud800x', 'x\udc00', '\ud800\ud800', '\udc00\ud800', '😺\udbff']) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [...ops, setText(id(2), bad)] }), RangeError);
    assert.deepEqual(frames, saved);
  }
  const second = encodeCommitFrames({ ...base, ops });
  for (const frame of frames) frame.fill(0);
  assert.deepEqual(second, saved);
});

test('SetText enforces the exact string limit in UTF-8 bytes', () => {
  const text = 'x'.repeat(C.MAX_STRING_BYTES - 4) + '😺';
  const op = setText(id(1), text);
  const frames = encodeCommitFrames({ ...base, ops: [op] });
  assert.deepEqual(reassemble(frames, 1, textPrefix + C.MAX_STRING_BYTES), [decodedText(op)]);
  for (const over of [text + 'y', 'x'.repeat(C.MAX_STRING_BYTES + 1)]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [setText(id(1), over)] }), RangeError);
  }
});

test('SetText counts fixed records and strings through the exact commit limit and one byte over', () => {
  const full = setText(id(1), 'a'.repeat(C.MAX_STRING_BYTES));
  const remainder = C.MAX_COMMIT_PAYLOAD_BYTES - 4 * textPrefix - 3 * C.MAX_STRING_BYTES - 9;
  const last = setText(id(2), 'b'.repeat(remainder));
  const ops = [full, full, full, last, del];
  const frames = encodeCommitFrames({ ...base, ops });
  assert.equal(frames.length, C.MAX_CHUNKS_PER_COMMIT);
  assert.deepEqual(reassemble(frames, ops.length, C.MAX_COMMIT_PAYLOAD_BYTES), [
    ...ops.slice(0, 4).map(decodedText), { opcode: C.OP_DELETE_SUBTREE, node_id: id(5) },
  ]);
  // The extra byte can overflow in the text itself or in the following fixed record.
  for (const suffix of [[setText(id(2), last.text + 'b'.repeat(10))], [setText(id(2), last.text + 'b'), del]]) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [full, full, full, ...suffix] }), RangeError);
  }
});

test('SetProps preserves duplicate keys, empty strings, null, removal and empty batches in mixed commits', () => {
  const key = '\ufeffe\u0301\0😺';
  const text = setText(id(1), 'before');
  const target = id(0xffffffff, 0xffffffff);
  const props = setProps([
    { key, kind: 'String', value: '' }, { key, kind: 'Null' }, { key, kind: 'Remove' },
    { key, kind: 'String', value: key },
  ], C.PROPS_MODE_PATCH, target);
  const ops = [
    setProps([]), text, props, edit, setProps([], C.PROPS_MODE_REPLACE_ALL), ack(null, 1n, 0, false), del,
  ];
  const [frame] = encodeCommitFrames({ ...base, ops });
  assert.deepEqual(decodeFrame(frame).ops, [
    decodedProps([]), decodedText(text),
    decodedProps([
      { key, val_kind: C.PROP_VAL_SET_STRING, value: '' }, { key, val_kind: C.PROP_VAL_SET_NULL },
      { key, val_kind: C.PROP_VAL_REMOVE }, { key, val_kind: C.PROP_VAL_SET_STRING, value: key },
    ], C.PROPS_MODE_PATCH, target),
    decodedEdit(edit), decodedProps([], C.PROPS_MODE_REPLACE_ALL),
    { opcode: C.OP_EVENT_ACK, node_id: id(0, 0), event_seq: '1', event_bit: 0, prevented: false },
    { opcode: C.OP_DELETE_SUBTREE, node_id: id(5) },
  ]);
});

test('SetProps preserves signed i64 endpoints and IEEE-754 values including negative zero', () => {
  const ints = [-(2n ** 63n), -1n, 0n, 2n ** 53n + 1n, 2n ** 63n - 1n];
  const floats = [-0, 0, -1.25, Number.MIN_VALUE, Number.MAX_VALUE, Infinity, -Infinity, NaN];
  const op = setProps([
    ...ints.map(value => ({ key: 'i', kind: 'Int64', value })),
    ...floats.map(value => ({ key: 'f', kind: 'Float64', value })),
  ]);
  const [frame] = encodeCommitFrames({ ...base, ops: [op] });
  assert.deepEqual(decodeFrame(frame).ops, [decodedProps([
    ...ints.map(value => ({ key: 'i', val_kind: C.PROP_VAL_SET_INT64, value: String(value) })),
    ...floats.map(value => ({ key: 'f', val_kind: C.PROP_VAL_SET_FLOAT64, value })),
  ])]);
});

test('SetProps rejects malformed targets, modes, entries, keys and mismatched values', () => {
  function reject(op) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [op] }), RangeError);
  }
  for (const node_id of [null, undefined, {}, id(0, 0), ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])]) {
    reject({ ...setProps([]), node_id });
  }
  for (const mode_flags of [2, 255, 256, 257, -1, 0.5, NaN, Infinity, true, '1', 1n, null, undefined]) {
    reject({ ...setProps([]), mode_flags });
  }
  for (const entries of [null, undefined, {}, { length: 0 }, 'x', Array(1), [null], [{}]]) {
    reject(setProps(entries));
  }
  for (const key of ['', null, undefined, true, 1, new String('x'), '\ud800', 'x\udfff', '\ud800x']) {
    reject(setProps([{ key, kind: 'Null' }]));
  }
  for (const [kind, invalid] of [
    ['String', [null, undefined, 0, true, new String('x'), '\udfff', '\ud800x', '😺\ud800']],
    ['Int64', [-(2n ** 63n) - 1n, 2n ** 63n, 2n ** 64n, 1, '1', false, null, undefined]],
    ['Float64', [1n, '1', true, new Number(1), null, undefined]],
    ['Bool', [0, 1, 'true', new Boolean(false), null, undefined]],
    ['Null', [null, 0]], ['Remove', [null, false]], ['Unknown', [undefined]], [1, ['x']],
  ]) {
    for (const value of invalid) reject(setProps([{ key: 'k', kind, value }]));
  }
});

test('SetProps reads arrays, targets and entry fields once including deferred strings', () => {
  const key = '😺'.repeat(16); // 64 UTF-8 bytes inline.
  const value = key + 'x'; // 65 bytes deferred.
  const entries = once([
    once({ key, kind: 'String', value }), once({ key: value, kind: 'String', value: key }),
    once({ key, kind: 'Int64', value: -7n }),
  ]);
  const op = once(setProps(entries, C.PROPS_MODE_PATCH, once(id(1))));
  const [frame] = encodeCommitFrames(once({ ...base, ops: once([op]) }));
  assert.deepEqual(decodeFrame(frame).ops, [decodedProps([
    { key, val_kind: C.PROP_VAL_SET_STRING, value }, { key: value, val_kind: C.PROP_VAL_SET_STRING, value: key },
    { key, val_kind: C.PROP_VAL_SET_INT64, value: '-7' },
  ])]);
});

test('SetProps accepts 1024 entries and rejects invalid counts before touching any entry', () => {
  const entries = Array.from({ length: C.MAX_PROPS_PER_OP }, (_, i) => ({ key: String(i), kind: 'Remove' }));
  const [frame] = encodeCommitFrames({ ...base, ops: [setProps(entries), edit] });
  assert.deepEqual(decodeFrame(frame).ops, [
    decodedProps(entries.map(({ key }) => ({ key, val_kind: C.PROP_VAL_REMOVE }))), decodedEdit(edit),
  ]);
  for (const length of [C.MAX_PROPS_PER_OP + 1, -1, 1.5, NaN, Infinity, '1', 2 ** 32 + 1]) {
    const invalid = new Proxy([], {
      get(target, key) {
        assert.equal(key, 'length');
        return length;
      },
    });
    assert.throws(() => encodeCommitFrames({ ...base, ops: [setProps(invalid)] }), RangeError);
  }
});

test('SetProps splits a key, string value and signed integer across successive frames', () => {
  const limit = C.MAX_CHUNK_PAYLOAD_BYTES;
  // The key starts at 13 + 4, the value at limit + 2 + 1 + 4. Split both emoji in half.
  const key = 'k'.repeat(limit - 17 - 2) + '😺';
  const value = 'v'.repeat(limit - 7 - 2) + '😺';
  const second = 'i'.repeat(limit - 2 - 4 - 1 - 4);
  const integer = -0x0123456789abcdefn;
  const op = setProps([{ key, kind: 'String', value }, { key: second, kind: 'Int64', value: integer }]);
  const frames = encodeCommitFrames({ ...base, ops: [op, edit] });
  for (const i of [0, 1]) {
    assert.deepEqual(frames[i].slice(-2), Uint8Array.of(0xf0, 0x9f));
    assert.deepEqual(frames[i + 1].slice(C.COMMIT_HEADER_BYTES, C.COMMIT_HEADER_BYTES + 2),
      Uint8Array.of(0x98, 0xba));
  }
  assert.deepEqual(frames[2].slice(-4), Uint8Array.of(0x11, 0x32, 0x54, 0x76));
  assert.deepEqual(frames[3].slice(C.COMMIT_HEADER_BYTES, C.COMMIT_HEADER_BYTES + 4),
    Uint8Array.of(0x98, 0xba, 0xdc, 0xfe));
  assert.deepEqual(reassemble(frames, 2, 3 * limit + 4 + 37), [
    decodedProps([
      { key, val_kind: C.PROP_VAL_SET_STRING, value },
      { key: second, val_kind: C.PROP_VAL_SET_INT64, value: String(integer) },
    ]), decodedEdit(edit),
  ]);
});

test('SetProps enforces UTF-8 key, value and total byte limits including fixed fields', () => {
  const full = 'x'.repeat(C.MAX_STRING_BYTES - 4) + '😺';
  const first = { key: full, kind: 'String', value: full };
  // Each string entry adds two lengths and one tag. A final one-byte key and Null cost six bytes.
  const rest = C.MAX_COMMIT_PAYLOAD_BYTES - 13 - 2 * 9 - 3 * C.MAX_STRING_BYTES - 6;
  const last = { key: full, kind: 'String', value: 'z'.repeat(rest) };
  const tail = { key: 'x', kind: 'Null' };
  const encode = entries => encodeCommitFrames({ ...base, ops: [setProps(entries)] });
  const frames = encode([first, last, tail]);
  assert.equal(frames.length, C.MAX_CHUNKS_PER_COMMIT);
  assert.deepEqual(reassemble(frames, 1, C.MAX_COMMIT_PAYLOAD_BYTES), [decodedProps([
    { key: full, val_kind: C.PROP_VAL_SET_STRING, value: full },
    { key: full, val_kind: C.PROP_VAL_SET_STRING, value: last.value },
    { key: 'x', val_kind: C.PROP_VAL_SET_NULL },
  ])]);
  assert.throws(() => encode([{ key: full + 'x', kind: 'Null' }]), RangeError);
  assert.throws(() => encode([{ key: 'x', kind: 'String', value: full + 'x' }]), RangeError);
  assert.throws(() => encode([first, { ...last, value: last.value + '1234567' }]), RangeError);
  assert.throws(() => encode([first, last, { ...tail, kind: 'Bool', value: true }]), RangeError);
  const overflow = [first, { ...last, value: last.value + 'x' }, tail];
  Object.defineProperty(overflow, 2, { get() { assert.fail('read entry beyond payload capacity'); } });
  assert.throws(() => encode(overflow), RangeError);
  const ops = [setProps([first, last, tail]), del];
  Object.defineProperty(ops, 1, { get() { assert.fail('read operation beyond payload capacity'); } });
  assert.throws(() => encodeCommitFrames({ ...base, ops }), RangeError);
});

test('late SetProps failure preserves prior frames and permits a corrected retry', () => {
  const first = { key: 'a', kind: 'String', value: 'x'.repeat(C.MAX_CHUNK_PAYLOAD_BYTES) };
  const last = { key: 'b', kind: 'Bool', value: true };
  const entries = [first, last];
  const commit = { ...base, ops: [edit, setProps(entries)] };
  const frames = encodeCommitFrames(commit);
  const saved = frames.map(frame => frame.slice());
  for (const bad of [{ ...last, value: 1 }, { ...last, key: '\ud800' }, { ...first, value: 'x\udfff' }]) {
    entries[1] = bad;
    assert.throws(() => encodeCommitFrames(commit), RangeError);
    assert.deepEqual(frames, saved);
  }
  entries[1] = last;
  const retry = encodeCommitFrames(commit);
  for (const frame of frames) frame.fill(0);
  assert.deepEqual(retry, saved);
});

test('SetStyle preserves table clears, empty batches and repeated IDs in mixed commits', () => {
  const target = id(0xffffffff, 0xffffffff);
  const bind = { ...setStyle([], C.STYLE_FLAG_APPLY_TABLE, 0xffffffff, 0xffffffff), node_id: target };
  const clear = setStyle([], C.STYLE_FLAG_APPLY_TABLE, 1, 0);
  const reset = setStyle([], C.STYLE_FLAG_CLEAR_OVERRIDES);
  const value = '\ufeffe\u0301\0😺';
  const patch = setStyle([
    { prop_id: 60, kind: 'String', value: '' }, { prop_id: 1, kind: 'Unset' },
    { prop_id: 60, kind: 'Unset' }, { prop_id: 60, kind: 'String', value },
  ]);
  const text = setText(id(1), 'after');
  const ops = [bind, setProps([]), patch, text, reset, edit, clear, ack(null, 1n, 0, false), setStyle([]), del];
  const [frame] = encodeCommitFrames({ ...base, ops });
  assert.deepEqual(decodeFrame(frame).ops, [
    decodedStyle(bind), decodedProps([]), decodedStyle(patch, [
      { prop_id: 60, val_kind: C.STYLE_VAL_STRING, value: '' }, { prop_id: 1, val_kind: C.STYLE_VAL_UNSET },
      { prop_id: 60, val_kind: C.STYLE_VAL_UNSET }, { prop_id: 60, val_kind: C.STYLE_VAL_STRING, value },
    ]), decodedText(text), decodedStyle(reset), decodedEdit(edit), decodedStyle(clear),
    { opcode: C.OP_EVENT_ACK, node_id: id(0, 0), event_seq: '1', event_bit: 0, prevented: false },
    decodedStyle(setStyle([])), { opcode: C.OP_DELETE_SUBTREE, node_id: id(5) },
  ]);
});

test('SetStyle preserves signed and unsigned endpoints and IEEE-754 values including negative zero', () => {
  const signed = [-0x80000000, -1, 0, 0x7fffffff];
  const overrides = [];
  const expected = [];
  for (const [kind, val_kind, values] of [
    ['MilliPx', C.STYLE_VAL_MILLI_PX, signed], ['PercentMilli', C.STYLE_VAL_PERCENT_MILLI, signed],
    ['Int32', C.STYLE_VAL_INT32, signed], ['Enum', C.STYLE_VAL_ENUM, [0, 0x80000000, 0xffffffff]],
    ['Float64', C.STYLE_VAL_FLOAT64, [-0, 0, -1.25, Number.MIN_VALUE, Number.MAX_VALUE, Infinity, -Infinity, NaN]],
  ]) {
    for (const value of values) {
      overrides.push({ prop_id: 1, kind, value });
      expected.push({ prop_id: 1, val_kind, value });
    }
  }
  const op = setStyle(overrides, C.STYLE_FLAG_APPLY_TABLE);
  const [frame] = encodeCommitFrames({ ...base, ops: [op] });
  assert.deepEqual(decodeFrame(frame).ops, [decodedStyle(op, expected)]);
});

test('SetStyle requires a target, legal flags and explicit conditional u32 table fields', () => {
  function reject(fields) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...setStyle([]), ...fields }] }), RangeError);
  }
  for (const node_id of [null, undefined, {}, id(0, 0), ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }])]) {
    reject({ node_id });
  }
  for (const style_flags of [4, 8, 16, 32, 64, 128, 255, 256, 257, ...invalidU32.slice(1), null, true]) {
    reject({ style_flags });
  }
  for (const field of ['style_table_id', 'style_table_version']) {
    for (const style_flags of [0, C.STYLE_FLAG_CLEAR_OVERRIDES]) {
      reject({ style_flags, [field]: 1 });
      reject({ style_flags, [field]: undefined });
    }
    for (const value of [...invalidU32.slice(1), null, false, new Number(0)]) {
      reject({ style_flags: C.STYLE_FLAG_APPLY_TABLE, [field]: value });
    }
  }
});

test('SetStyle rejects malformed overrides, prop IDs, value kinds and RGBA channels without coercion', () => {
  function reject(overrides) {
    assert.throws(() => encodeCommitFrames({ ...base, ops: [setStyle(overrides)] }), RangeError);
  }
  for (const overrides of [null, undefined, {}, { length: 0 }, 'x', Array(1), [null], [{}]]) reject(overrides);
  for (const prop_id of [61, 65537, ...invalidU32, null, true]) reject([{ prop_id, kind: 'Unset' }]);
  const invalid = [1.5, NaN, Infinity, '1', 1n, null, undefined, false, new Number(1)];
  const badSigned = [-0x80000001, 0x80000000, ...invalid];
  for (const [kind, values] of [
    ['MilliPx', badSigned], ['PercentMilli', badSigned], ['Int32', badSigned],
    ['Enum', [-1, 2 ** 32, ...invalid]], ['Float64', [null, undefined, '1', 1n, true, new Number(1)]],
    ['String', [undefined, false, null, 1, new String('x'), '\ud800', '\udfff', '\ud800x', '😺\ud800']],
    ['Unset', [null, 0, false, '']], ['Unknown', [0]], [1, [0]], [undefined, [undefined]],
    ['ColorRGBA8', [null, undefined, 'rgba', new Uint8Array(4), { length: 4 }, Array(4), [1, 2, 3], [1, 2, 3, 4, 5]]],
  ]) {
    for (const value of values) reject([{ prop_id: 1, kind, value }]);
  }
  for (let i = 0; i < 4; i++) {
    for (const bad of [-1, 256, ...invalid]) {
      const value = [0, 1, 2, 255];
      value[i] = bad;
      reject([{ prop_id: 1, kind: 'ColorRGBA8', value }]);
    }
  }
});

test('SetStyle reads caller fields, overrides and RGBA channels once through deferred output', () => {
  const value = '\ufeff' + '😺'.repeat(16);
  const overrides = once([
    once({ prop_id: 1, kind: 'String', value }),
    once({ prop_id: 2, kind: 'ColorRGBA8', value: once([0, 255, 1, 128]) }),
    once({ prop_id: 1, kind: 'Unset' }),
  ]);
  const op = once({ ...setStyle(overrides, C.STYLE_FLAG_APPLY_TABLE, 2, 3), node_id: once(id(1)) });
  const [frame] = encodeCommitFrames(once({ ...base, ops: once([op]) }));
  assert.deepEqual(decodeFrame(frame).ops, [decodedStyle(setStyle([], C.STYLE_FLAG_APPLY_TABLE, 2, 3), [
    { prop_id: 1, val_kind: C.STYLE_VAL_STRING, value },
    { prop_id: 2, val_kind: C.STYLE_VAL_COLOR_RGBA8, value: [0, 255, 1, 128] },
    { prop_id: 1, val_kind: C.STYLE_VAL_UNSET },
  ])]);
});

test('SetStyle accepts 512 overrides and rejects invalid counts before reading any entry', () => {
  const overrides = Array.from({ length: C.MAX_STYLE_OVERRIDES_PER_OP }, (_, i) =>
    ({ prop_id: i % C.STYLE_PROP_MAX_V1 + 1, kind: 'Int32', value: -i - 1 }));
  const op = setStyle(overrides);
  const [frame] = encodeCommitFrames({ ...base, ops: [op, edit] });
  assert.deepEqual(decodeFrame(frame).ops, [
    decodedStyle(op, overrides.map(({ prop_id, value }) => ({ prop_id, val_kind: C.STYLE_VAL_INT32, value }))),
    decodedEdit(edit),
  ]);
  for (const length of [513, -1, 1.5, NaN, Infinity, '1', 2 ** 32 + 1]) {
    const invalid = new Proxy([], {
      get(target, key) {
        assert.equal(key, 'length');
        return length;
      },
    });
    assert.throws(() => encodeCommitFrames({ ...base, ops: [setStyle(invalid)] }), RangeError);
  }
});

test('SetStyle reassembles split counts, table fields, override metadata, numbers, channels and UTF-8', () => {
  const value = 'x'.repeat(64) + '😺';
  const op = setStyle([
    { prop_id: 60, kind: 'Int32', value: -1234567 },
    { prop_id: 2, kind: 'ColorRGBA8', value: [255, 0, 12, 128] },
    { prop_id: 3, kind: 'Float64', value: -Math.PI },
    { prop_id: 4, kind: 'String', value },
  ], C.STYLE_FLAG_APPLY_TABLE, 0x12345678, 0x9abcdef0);
  const expected = decodedStyle(op, [
    { prop_id: 60, val_kind: C.STYLE_VAL_INT32, value: -1234567 },
    { prop_id: 2, val_kind: C.STYLE_VAL_COLOR_RGBA8, value: [255, 0, 12, 128] },
    { prop_id: 3, val_kind: C.STYLE_VAL_FLOAT64, value: -Math.PI },
    { prop_id: 4, val_kind: C.STYLE_VAL_STRING, value },
  ]);
  // The 21-byte header is followed by 8, 8, 12 and 8 + 68 bytes.
  const size = 21 + 8 + 8 + 12 + 8 + 68;
  for (const split of [12, 15, 19, 22, 24, 27, 35, 45, 55, size - 2]) {
    const prefix = C.MAX_CHUNK_PAYLOAD_BYTES - split;
    const text = setText(id(1), 'p'.repeat(prefix - textPrefix));
    const frames = encodeCommitFrames({ ...base, ops: [text, op, del] });
    assert.deepEqual(reassemble(frames, 3, prefix + size + 9), [
      decodedText(text), expected, { opcode: C.OP_DELETE_SUBTREE, node_id: del.node_id },
    ]);
  }
});

test('SetStyle enforces exact UTF-8 and commit byte limits including all metadata', () => {
  const string = value => ({ prop_id: 1, kind: 'String', value });
  const full = 'x'.repeat(C.MAX_STRING_BYTES - 4) + '😺';
  const first = Array(3).fill(string(full));
  const unset = { prop_id: 1, kind: 'Unset' };
  // Header, four override headers with u32 string lengths, and one Unset.
  const rest = C.MAX_COMMIT_PAYLOAD_BYTES - 21 - 4 * 8 - 3 * C.MAX_STRING_BYTES - 4;
  const last = 'z'.repeat(rest);
  const encode = (...tail) => encodeCommitFrames({ ...base, ops: [setStyle([...first, ...tail])] });
  const frames = encode(string(last), unset);
  assert.equal(frames.length, C.MAX_CHUNKS_PER_COMMIT);
  assert.deepEqual(reassemble(frames, 1, C.MAX_COMMIT_PAYLOAD_BYTES), [decodedStyle(setStyle([]), [
    ...[full, full, full, last].map(value => ({ prop_id: 1, val_kind: C.STYLE_VAL_STRING, value })),
    { prop_id: 1, val_kind: C.STYLE_VAL_UNSET },
  ])]);
  assert.throws(() => encodeCommitFrames({ ...base, ops: [setStyle([string(full + 'x')])] }), RangeError);
  assert.throws(() => encode(string(last + '12345')), RangeError);
  assert.throws(() => encode(string(last.slice(3)), { prop_id: 1, kind: 'Enum', value: 0 }), RangeError);
  const overflow = [...first, string(last + 'x'), unset];
  Object.defineProperty(overflow, 4, { get() { assert.fail('read override beyond payload capacity'); } });
  assert.throws(() => encodeCommitFrames({ ...base, ops: [setStyle(overflow)] }), RangeError);
  const prefix = setStyle([...first, string(last.slice(16))]); // Only 20 bytes left for the next header.
  assert.throws(() => encodeCommitFrames({ ...base, ops: [prefix, setStyle([])] }), RangeError);
});

test('late SetStyle failure leaves prior frames intact and corrected inputs can be retried', () => {
  const first = { prop_id: 2, kind: 'String', value: 'x'.repeat(C.MAX_CHUNK_PAYLOAD_BYTES) };
  const last = { prop_id: 2, kind: 'ColorRGBA8', value: [0, 128, 254, 255] };
  const overrides = [first, last];
  const commit = { ...base, ops: [setProps([]), setStyle(overrides)] };
  const frames = encodeCommitFrames(commit);
  const saved = frames.map(frame => frame.slice());
  for (const bad of [{ ...last, value: [0, 128, 254, 256] }, { ...last, prop_id: 61 }, { ...first, value: 'x\udfff' }]) {
    overrides[1] = bad;
    assert.throws(() => encodeCommitFrames(commit), RangeError);
    assert.deepEqual(frames, saved);
  }
  overrides[1] = last;
  const retry = encodeCommitFrames(commit);
  for (const frame of frames) frame.fill(0);
  assert.deepEqual(retry, saved);
});

test('SetA11y preserves every field mask and fixed role and state even when their bits are absent', () => {
  const ops = Array.from({ length: 512 }, (_, present_mask) => {
    const op = {
      ...a11y, present_mask, clear_mask: 0x1ff ^ present_mask,
      role: present_mask % (C.A11Y_ROLE_MAX_V1 + 1), state_flags: present_mask < 16 ? 1 << present_mask : 0xffff,
    };
    for (const [field, bit, value] of a11yFields) {
      if (present_mask & bit) op[field] = value;
    }
    return op;
  });
  const [frame] = encodeCommitFrames({ ...base, ops });
  assert.deepEqual(decodeFrame(frame).ops, ops.map(decodedA11y));
});

test('SetA11y keeps sparse patches, canonical null relations and clears in mixed operation order', () => {
  const patch = {
    ...a11y, role: C.A11Y_ROLE_TEXT, state_flags: C.A11Y_STATE_MIXED,
    present_mask: C.A11Y_FIELD_VALUE | C.A11Y_FIELD_DESCRIBED_BY | C.A11Y_FIELD_ACTIVE_DESCENDANT,
    clear_mask: C.A11Y_FIELD_LABEL | C.A11Y_FIELD_CONTROLS,
    value: '', described_by: null, active_descendant: id(0, 0),
  };
  const clear = { ...a11y, a11y_flags: C.A11Y_OP_CLEAR_ALL };
  const text = setText(id(1), 'before');
  const [frame] = encodeCommitFrames({ ...base, ops: [text, patch, edit, a11y, clear, del] });
  assert.deepEqual(decodeFrame(frame).ops, [
    decodedText(text), decodedA11y({ ...patch, described_by: id(0, 0) }), decodedEdit(edit),
    decodedA11y(a11y), decodedA11y(clear), { opcode: C.OP_DELETE_SUBTREE, node_id: del.node_id },
  ]);
  for (const [field, present_mask] of a11yRelations) {
    const encode = value => encodeCommitFrames({ ...base, ops: [{ ...a11y, present_mask, [field]: value }] });
    assert.deepEqual(encode(null), encode(id(0, 0)));
  }
});

test('SetA11y rejects invalid header fields, overlapping masks and conflicts with CLEAR_ALL', () => {
  const reject = fields =>
    assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...a11y, ...fields }] }), RangeError);
  const invalid = {
    a11y_flags: [2, 0x80, 0x100], role: [C.A11Y_ROLE_MAX_V1 + 1, 0x100],
    present_mask: [0x200, 0x8000, 0x10000], clear_mask: [0x200, 0x8000, 0x10000],
    state_flags: [0x10000, 0x80000000, 0xffffffff],
  };
  for (const [field, bad] of Object.entries(invalid)) {
    for (const value of [...bad, -1, 0.5, NaN, Infinity, 2 ** 32, true, '0', 0n, null, undefined, {}]) {
      reject({ [field]: value });
    }
  }
  for (const bit of [C.A11Y_FIELD_ROLE, C.A11Y_FIELD_STATE_FLAGS, ...a11yFields.map(([, bit]) => bit)]) {
    reject({ ...allA11y, clear_mask: bit });
  }
  for (const field of ['role', 'present_mask', 'clear_mask', 'state_flags']) {
    reject({ a11y_flags: C.A11Y_OP_CLEAR_ALL, [field]: 1 });
  }
});

test('SetA11y requires exactly the selected payloads and strict strings', () => {
  const reject = op => assert.throws(() => encodeCommitFrames({ ...base, ops: [op] }), RangeError);
  for (const [field, bit, value] of a11yFields) {
    reject({ ...a11y, present_mask: bit });
    reject({ ...allA11y, [field]: undefined });
    reject({ ...a11y, [field]: value });
    reject({ ...a11y, clear_mask: bit, [field]: value });
    reject({ ...a11y, a11y_flags: C.A11Y_OP_CLEAR_ALL, [field]: value });
  }
  for (const [field] of a11yRelations) reject({ ...a11y, [field]: null });
  for (const [field, present_mask] of a11yStrings) {
    for (const value of [null, false, 1, {}, new Uint8Array(), '\ud800', '\udfff', 'ok\ud800x']) {
      reject({ ...a11y, present_mask, [field]: value });
    }
  }
});

test('SetA11y rejects null targets and partial or malformed IDs in every position', () => {
  const invalid = [
    undefined, false, {}, { index: 1 }, { gen: 1 }, ...invalidU32.flatMap(n => [id(n), { index: 1, gen: n }]),
  ];
  for (const field of ['node_id', ...a11yRelations.map(([name]) => name)]) {
    const bad = field === 'node_id' ? [...invalid, null, id(0, 0)] : invalid;
    for (const value of bad) {
      assert.throws(() => encodeCommitFrames({ ...base, ops: [{ ...allA11y, [field]: value }] }), RangeError);
    }
  }
});

test('SetA11y reads fields and generations once and grows staging for relations after strings', () => {
  const op = { ...allA11y, label: 'λ'.repeat(100) };
  const wrapped = { ...op, node_id: once(op.node_id) };
  for (const [field] of a11yRelations) wrapped[field] = once(op[field]);
  const [frame] = encodeCommitFrames(once({ ...base, ops: once([once(wrapped)]) }));
  assert.deepEqual(decodeFrame(frame).ops, [decodedA11y(op)]);
  const nulls = { ...op, labelled_by: null, described_by: null, controls: null, active_descendant: null };
  const [empty] = encodeCommitFrames({ ...base, ops: [nulls] });
  assert.equal(empty.length, frame.length);
  assert.deepEqual(empty.slice(-32), new Uint8Array(32));
});

test('SetA11y reassembles split headers, string lengths, UTF-8 scalars and relation generations', () => {
  // The 21-byte header precedes three length-prefixed strings (0, 4, 6 bytes) and four IDs.
  const size = 21 + 3 * 4 + 4 + 6 + 4 * 8;
  for (const split of [3, 7, 12, 14, 16, 19, 23, 27, 30, 35, 41, 45, 49, 57, 65, 73]) {
    const prefix = C.MAX_CHUNK_PAYLOAD_BYTES - split;
    const text = setText(id(1), 'p'.repeat(prefix - textPrefix));
    const frames = encodeCommitFrames({ ...base, ops: [text, allA11y, del] });
    assert.deepEqual(reassemble(frames, 3, prefix + size + 9), [
      decodedText(text), decodedA11y(allA11y), { opcode: C.OP_DELETE_SUBTREE, node_id: del.node_id },
    ]);
  }
});

test('SetA11y counts UTF-8 bytes, headers and all four relations through the exact payload limit', () => {
  const full = 'x'.repeat(C.MAX_STRING_BYTES - 4) + '😺';
  const first = {
    ...a11y, present_mask: C.A11Y_FIELD_LABEL | C.A11Y_FIELD_VALUE | C.A11Y_FIELD_DESCRIPTION,
    label: full, value: full, description: full,
  };
  const relations = C.A11Y_FIELD_LABELLED_BY | C.A11Y_FIELD_DESCRIBED_BY |
    C.A11Y_FIELD_CONTROLS | C.A11Y_FIELD_ACTIVE_DESCENDANT;
  const rest = C.MAX_COMMIT_PAYLOAD_BYTES - 2 * 21 - 4 * 4 - 3 * C.MAX_STRING_BYTES - 4 * 8;
  const last = {
    ...a11y, present_mask: C.A11Y_FIELD_LABEL | relations, label: 'z'.repeat(rest),
    labelled_by: id(1, 2), described_by: id(2, 3), controls: id(3, 4), active_descendant: id(4, 5),
  };
  const encode = (...tail) => encodeCommitFrames({ ...base, ops: [first, ...tail] });
  const frames = encode(last);
  assert.equal(frames.length, C.MAX_CHUNKS_PER_COMMIT);
  assert.deepEqual(reassemble(frames, 2, C.MAX_COMMIT_PAYLOAD_BYTES), [decodedA11y(first), decodedA11y(last)]);
  for (const [field, present_mask] of a11yStrings) {
    const op = { ...a11y, present_mask, [field]: full + 'x' };
    assert.throws(() => encodeCommitFrames({ ...base, ops: [op] }), RangeError);
  }
  const over = { ...last, label: last.label + 'x' };
  assert.throws(() => encode(over), RangeError);
  assert.throws(() => encode({ ...over, active_descendant: null }), RangeError);
  Object.defineProperty(over, 'active_descendant', { get() { assert.fail('read ID past payload capacity'); } });
  assert.throws(() => encode(over), RangeError);
  // Leave only 20 bytes for a final fixed header.
  const prefix = { ...a11y, present_mask: C.A11Y_FIELD_LABEL, label: last.label + 'x'.repeat(12) };
  assert.throws(() => encode(prefix, a11y), RangeError);
});

test('late SetA11y failure preserves prior buffers and permits a corrected retry', () => {
  const last = { ...allA11y, label: 'x'.repeat(C.MAX_CHUNK_PAYLOAD_BYTES) };
  const ops = [setProps([]), last];
  const commit = { ...base, ops };
  const frames = encodeCommitFrames(commit);
  const saved = frames.map(frame => frame.slice());
  for (const fields of [{ description: 'ok\ud800' }, { active_descendant: id(1, 0) }, { controls: undefined }]) {
    ops[1] = { ...last, ...fields };
    assert.throws(() => encodeCommitFrames(commit), RangeError);
    assert.deepEqual(frames, saved);
  }
  ops[1] = last;
  const retry = encodeCommitFrames(commit);
  for (const frame of frames) frame.fill(0);
  assert.deepEqual(retry, saved);
});
