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
  ['commit_suspense_hidden', { ...base, commit_seq: 6n }, [hidden(id(1), true), hidden(id(2), false)]],
  ['commit_event_mask_and_ack', { ...base, commit_seq: 7n }, [
    mask(id(4), C.EVENT_MASK_POINTER_DOWN, C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_TEXT_INPUT,
      C.EVENT_MASK_SCROLL | C.EVENT_MASK_WHEEL, C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_CONTEXT_MENU),
    ack(id(4), 9007199254741234n, C.EVENT_MASK_KEY_DOWN, true),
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
