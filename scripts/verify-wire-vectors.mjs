#!/usr/bin/env node
/**
 * Verifies:
 * 1. `wire/v1/schema.json` constant parity across BOTH `wire/v1/constants.ts` AND
 *    `pkg/wire/src/constants.blood` plus error_precedence table integrity.
 * 2. Every committed `.bin` golden vector (valid + malformed) against `manifest.json`,
 *    disk reproducibility, round-trip bijectivity, >64 KiB multi-chunk reassembly,
 *    leading U+FEFF BOM preservation, and exact sequential error precedence.
 * 3. Rejecting unsafe JS `Number` inputs for 64-bit fields and oversized single-chunk calls.
 * 4. Stateful `TextMeasureSession` replay fencing (duplicate request_id, mismatched
 *    per-item font_epoch, replayed consumed request_id, counter exhaustion).
 * 5. All golden stateful scheduler traces in `wire/v1/traces/scheduler_traces.json`
 *    replayed through actual binary wire frames.
 * 6. Measure completion over every short sequence of commits, failures, aborts, resizes and resyncs.
 * 7. Resync and rebuild over every short sequence of inputs, compared with a separate record of the rules.
 * 8. Resizing and fonts over every short order of outside inputs, with a model of the bridge that
 *    follows its rules, and again with one that breaks each of them.
 * 9. A bound on how long a font waits when two roots are never settled together.
 * 10. Exact parity of `pkg/wire/src/vectors_fixture.blood` with disk `.bin` vectors.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  C,
  LaneSim,
  REPO_ROOT,
  RootSim,
  ThreadSim,
  TextMeasureSession,
  WireDecodeError,
  coerceI64,
  coerceU64,
  decodeCommitOps,
  decodeFrame,
  encodeCommitBatch,
  encodeCommitBatches,
  encodeCommitChunk,
  encodeControlFrame,
  encodeEventFrame,
  encodeOpsPayload,
  encodeTextMeasureFrame,
  fnv1a64Hex,
  loadSchema,
} from './wire-v1-codec.mjs';
import { buildAllArtifacts } from './gen-wire-vectors.mjs';

const VECTORS_DIR = path.join(REPO_ROOT, 'wire', 'v1', 'vectors');
const MANIFEST_PATH = path.join(VECTORS_DIR, 'manifest.json');
const TRACES_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'traces', 'scheduler_traces.json');
const LANE_TRACES_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'traces', 'lane_traces.json');
const TS_CONSTANTS_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'constants.ts');
const BLOOD_CONSTANTS_PATH = path.join(REPO_ROOT, 'pkg', 'wire', 'src', 'constants.blood');
const BLOOD_FIXTURE_PATH = path.join(REPO_ROOT, 'pkg', 'wire', 'src', 'vectors_fixture.blood');

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function verifySchemaAndGeneratedConstants() {
  const schema = loadSchema();
  const tsSrc = fs.readFileSync(TS_CONSTANTS_PATH, 'utf8');
  const bloodSrc = fs.readFileSync(BLOOD_CONSTANTS_PATH, 'utf8');
  let checked = 0;

  for (const entries of Object.values(schema.groups)) {
    for (const entry of entries) {
      const expected = BigInt(entry.value);

      // Verify TypeScript export
      const tsType = entry.type === 'u64' ? 'bigint' : 'number';
      const tsRe = new RegExp(`export const ${entry.name}: ${tsType} = ([^;]+);`);
      const tm = tsSrc.match(tsRe);
      assert.ok(tm, `Missing TS export for ${entry.name} in wire/v1/constants.ts`);
      const tsLit = tm[1].trim();
      const tsVal = tsLit.endsWith('n') ? BigInt(tsLit.slice(0, -1)) : BigInt(tsLit);
      assert.equal(tsVal, expected, `TS constant mismatch for ${entry.name}: ${tsVal} != ${expected}`);

      // Verify Blood constant export
      const bloodRe = new RegExp(`pub const ${entry.name}: ${entry.type} = ([^\\r\\n]+)`);
      const bm = bloodSrc.match(bloodRe);
      assert.ok(bm, `Missing Blood const for ${entry.name} in pkg/wire/src/constants.blood`);
      const bloodLit = bm[1].trim();
      assert.ok(bloodLit.endsWith(entry.type), `Blood const ${entry.name} missing suffix ${entry.type}`);
      const bloodVal = BigInt(bloodLit.slice(0, -entry.type.length));
      assert.equal(bloodVal, expected, `Blood constant mismatch for ${entry.name}: ${bloodVal} != ${expected}`);

      checked += 1;
    }
  }

  // Verify ASCII magic fields match little-endian u32 constants directly from schema.json
  // (catches drift in magic_ascii or canonical_tree_magic_ascii without needing codegen).
  function ascii4ToLeU32(s, fieldName) {
    assert.equal(typeof s, 'string', `${fieldName} must be a string`);
    assert.equal(s.length, 4, `${fieldName} must be exactly 4 ASCII bytes`);
    for (let i = 0; i < 4; i++) {
      assert.ok(s.charCodeAt(i) <= 0x7f, `${fieldName}[${i}] must be ASCII`);
    }
    return (
      (s.charCodeAt(0) |
        (s.charCodeAt(1) << 8) |
        (s.charCodeAt(2) << 16) |
        (s.charCodeAt(3) << 24)) >>>
      0
    );
  }
  assert.equal(schema.magic_ascii, 'BRW1', 'schema.magic_ascii must be "BRW1"');
  assert.equal(
    ascii4ToLeU32(schema.magic_ascii, 'schema.magic_ascii'),
    C.WIRE_MAGIC_U32,
    'schema.magic_ascii does not match WIRE_MAGIC_U32'
  );
  assert.equal(
    String.fromCharCode(C.WIRE_MAGIC_B0, C.WIRE_MAGIC_B1, C.WIRE_MAGIC_B2, C.WIRE_MAGIC_B3),
    schema.magic_ascii,
    'WIRE_MAGIC_B0..B3 do not match schema.magic_ascii'
  );
  assert.equal(schema.canonical_tree_magic_ascii, 'BRCT', 'schema.canonical_tree_magic_ascii must be "BRCT"');
  assert.equal(
    ascii4ToLeU32(schema.canonical_tree_magic_ascii, 'schema.canonical_tree_magic_ascii'),
    C.CANONICAL_TREE_MAGIC_U32,
    'schema.canonical_tree_magic_ascii does not match CANONICAL_TREE_MAGIC_U32'
  );

  // Verify control_kinds schema metadata: exact payload_bytes AND structural_epoch fencing docs
  // (catches removal of structural_epoch or payload size drift even if constants are regenerated).
  const controlEntries = new Map(schema.groups.control_kinds.map((e) => [e.name, e]));
  const expectedControlMeta = [
    { name: 'CTRL_COMMIT_ACCEPTED', payload_bytes: 44, requireStructuralEpochDoc: false },
    { name: 'CTRL_COMMIT_REJECTED', payload_bytes: 36, requireStructuralEpochDoc: false },
    { name: 'CTRL_MEASURE_REQ', payload_bytes: 52, requireStructuralEpochDoc: true },
    { name: 'CTRL_MEASURE_REPLY', payload_bytes: 72, requireStructuralEpochDoc: true },
    { name: 'CTRL_PRESENT_AUTH', payload_bytes: 36, requireStructuralEpochDoc: true },
    { name: 'CTRL_FONT_EPOCH', payload_bytes: 16, requireStructuralEpochDoc: false },
  ];
  assert.equal(controlEntries.size, expectedControlMeta.length, 'control_kinds count drifted');
  for (const meta of expectedControlMeta) {
    const entry = controlEntries.get(meta.name);
    assert.ok(entry, `Missing ${meta.name} in schema.groups.control_kinds`);
    assert.equal(
      entry.payload_bytes,
      meta.payload_bytes,
      `${meta.name} payload_bytes drifted: expected ${meta.payload_bytes}, got ${entry.payload_bytes}`
    );
    if (meta.requireStructuralEpochDoc) {
      assert.ok(
        typeof entry.doc === 'string' && entry.doc.includes('structural_epoch'),
        `${meta.name} schema doc must explicitly document structural_epoch`
      );
      assert.ok(
        bloodSrc.includes(`/// ${entry.doc}\npub const ${meta.name}:`),
        `pkg/wire/src/constants.blood doc for ${meta.name} drifted from schema.json`
      );
      assert.ok(
        tsSrc.includes(`/** ${entry.doc} */\nexport const ${meta.name}:`),
        `wire/v1/constants.ts doc for ${meta.name} drifted from schema.json`
      );
    }
  }

  // Verify EVERY field (order, check, error, failed_op_index) of all 22 error_precedence entries
  // (1:1 parity with docs/architecture/wire-v1-spec.md §2.4).
  const expectedPrecedence = [
    { order: 1, check: 'frame_len < 4', error: 'ERR_TRUNCATED', failed_op_index: 'NO_OP_INDEX' },
    { order: 2, check: 'magic != WIRE_MAGIC_U32 ("BRW1")', error: 'ERR_BAD_MAGIC', failed_op_index: 'NO_OP_INDEX' },
    { order: 3, check: 'frame_len < 6', error: 'ERR_TRUNCATED', failed_op_index: 'NO_OP_INDEX' },
    { order: 4, check: 'version != WIRE_VERSION (1)', error: 'ERR_UNSUPPORTED_VERSION', failed_op_index: 'NO_OP_INDEX' },
    { order: 5, check: 'frame_len < 8', error: 'ERR_TRUNCATED', failed_op_index: 'NO_OP_INDEX' },
    { order: 6, check: '(flags & FRAME_FLAGS_RESERVED_MASK) != 0', error: 'ERR_RESERVED_BITS_NON_ZERO', failed_op_index: 'NO_OP_INDEX' },
    { order: 7, check: '(flags & FRAME_KIND_MASK) > 3 or unexpected frame kind for channel', error: 'ERR_UNKNOWN_FRAME_KIND', failed_op_index: 'NO_OP_INDEX' },
    { order: 8, check: 'frame_len < header_bytes (60 for COMMIT, 16 for EVENT/CONTROL/TEXT_MEASURE)', error: 'ERR_TRUNCATED', failed_op_index: 'NO_OP_INDEX' },
    { order: 9, check: 'COMMIT: tx_group_id != 0', error: 'ERR_UNSUPPORTED_TX_GROUP', failed_op_index: 'NO_OP_INDEX' },
    { order: 10, check: 'COMMIT: root_id==0 || root_incarnation==0 || structural_epoch==0 || commit_seq==0', error: 'ERR_INVALID_HEADER_FIELD', failed_op_index: 'NO_OP_INDEX' },
    { order: 11, check: 'COMMIT: chunk_count==0 || chunk_count>MAX_CHUNKS_PER_COMMIT || chunk_index>=chunk_count', error: 'ERR_INVALID_CHUNK_HEADER', failed_op_index: 'NO_OP_INDEX' },
    { order: 12, check: 'COMMIT: op_count>MAX_OPS_PER_COMMIT || payload_len>MAX_CHUNK_PAYLOAD_BYTES', error: 'ERR_LIMIT_EXCEEDED', failed_op_index: 'NO_OP_INDEX' },
    { order: 13, check: 'COMMIT: chunk_count > 1 && payload_len == 0', error: 'ERR_INVALID_CHUNK_HEADER', failed_op_index: 'NO_OP_INDEX' },
    { order: 14, check: 'EVENT/CONTROL/TEXT_MEASURE: reserved (u16 at offset 10) != 0', error: 'ERR_RESERVED_BITS_NON_ZERO', failed_op_index: 'NO_OP_INDEX' },
    { order: 15, check: 'EVENT/CONTROL/TEXT_MEASURE: kind (u8 at offset 8) unrecognized for this frame class', error: 'ERR_UNKNOWN_OPCODE', failed_op_index: 'NO_OP_INDEX' },
    { order: 16, check: 'EVENT/CONTROL/TEXT_MEASURE: sub_flags (u8 at offset 9) has reserved bits set (non-zero, or (sub_flags & PRESENT_FLAG_RESERVED_MASK) != 0 for CTRL_PRESENT_AUTH)', error: 'ERR_RESERVED_BITS_NON_ZERO', failed_op_index: 'NO_OP_INDEX' },
    { order: 17, check: 'EVENT/CONTROL/TEXT_MEASURE: payload_len > MAX_FRAME_PAYLOAD_BYTES', error: 'ERR_LIMIT_EXCEEDED', failed_op_index: 'NO_OP_INDEX' },
    { order: 18, check: 'frame_len < header_bytes + payload_len', error: 'ERR_PAYLOAD_LENGTH_MISMATCH', failed_op_index: 'NO_OP_INDEX' },
    { order: 19, check: 'frame_len > header_bytes + payload_len', error: 'ERR_TRAILING_BYTES', failed_op_index: 'NO_OP_INDEX' },
    { order: 20, check: 'Body decode sequentially in wire order (ops 0..op_count-1): Truncated / UnknownOpcode / BadNodeId / InvalidEnumValue / ReservedBitsNonZero / ConflictingFlags / InvalidPropKey / InvalidHeaderField / LimitExceeded / InvalidUtf8', error: 'FIRST_WIRE_ORDER_BODY_ERROR', failed_op_index: 'op_index_or_NO_OP_INDEX' },
    { order: 21, check: 'cursor < header_bytes + payload_len after full body decode', error: 'ERR_TRAILING_BYTES', failed_op_index: 'NO_OP_INDEX' },
    { order: 22, check: 'Stateful chunk staging, commit_seq monotonicity, retained-tree & allocator semantics, scheduler transitions', error: 'SEMANTIC_OR_SCHEDULER_ERROR', failed_op_index: 'op_index_or_NO_OP_INDEX' },
  ];
  assert.deepEqual(schema.error_precedence, expectedPrecedence, 'schema.json error_precedence table drifted');
  for (const step of schema.error_precedence) {
    if (step.error.startsWith('ERR_')) {
      assert.ok(C[step.error] !== undefined, `error_precedence references unknown error ${step.error}`);
    }
  }

  // Verify header offset invariants match actual fixed layouts.
  assert.equal(C.COMMIT_OFF_MAGIC, 0);
  assert.equal(C.COMMIT_OFF_VERSION, 4);
  assert.equal(C.COMMIT_OFF_FLAGS, 6);
  assert.equal(C.COMMIT_OFF_ROOT_ID, 8);
  assert.equal(C.COMMIT_OFF_ROOT_INCARNATION, 12);
  assert.equal(C.COMMIT_OFF_STRUCTURAL_EPOCH, 20);
  assert.equal(C.COMMIT_OFF_COMMIT_SEQ, 28);
  assert.equal(C.COMMIT_OFF_TX_GROUP_ID, 36);
  assert.equal(C.COMMIT_OFF_CHUNK_INDEX, 44);
  assert.equal(C.COMMIT_OFF_CHUNK_COUNT, 48);
  assert.equal(C.COMMIT_OFF_OP_COUNT, 52);
  assert.equal(C.COMMIT_OFF_PAYLOAD_LEN, 56);
  assert.equal(C.COMMIT_HEADER_BYTES, 60);
  assert.equal(C.ENV_OFF_MAGIC, 0);
  assert.equal(C.ENV_OFF_VERSION, 4);
  assert.equal(C.ENV_OFF_FLAGS, 6);
  assert.equal(C.ENV_OFF_KIND, 8);
  assert.equal(C.ENV_OFF_SUB_FLAGS, 9);
  assert.equal(C.ENV_OFF_RESERVED, 10);
  assert.equal(C.ENV_OFF_PAYLOAD_LEN, 12);
  assert.equal(C.ENVELOPE_HEADER_BYTES, 16);
  assert.equal(C.TREE_EVENT_TRAILER_BYTES, 8);
  assert.equal(C.MAX_PENDING_EVENT_ACKS, 256);
  assert.equal(C.MAX_COMMIT_PAYLOAD_BYTES, C.MAX_CHUNKS_PER_COMMIT * C.MAX_CHUNK_PAYLOAD_BYTES);

  return checked;
}

function verifyReassembledLimits() {
  // Each nine-byte group is a delete with a non-null index/generation pair.
  const count = C.MAX_OPS_PER_COMMIT;
  const deletes = new Uint8Array((count + 1) * 9).fill(C.OP_DELETE_SUBTREE);
  const exceeded = { code: C.ERR_LIMIT_EXCEEDED, failedOpIndex: C.NO_OP_INDEX };
  assert.equal(decodeCommitOps(deletes.subarray(0, count * 9), count).length, count);
  assert.throws(() => decodeCommitOps(deletes, count + 1), exceeded);
  const empty = new Uint8Array();
  assert.throws(() => decodeCommitOps(empty, count + 1), exceeded);
  assert.deepEqual(decodeCommitOps(empty, 0), []);
  assert.throws(() => decodeCommitOps(deletes, 0), { code: C.ERR_TRAILING_BYTES, failedOpIndex: C.NO_OP_INDEX });
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined, null, '1', 1n]) {
    assert.throws(() => decodeCommitOps(empty, invalid), { code: C.ERR_INVALID_HEADER_FIELD, failedOpIndex: C.NO_OP_INDEX });
  }

  const payload = new Uint8Array(C.MAX_COMMIT_PAYLOAD_BYTES + 1);
  assert.throws(() => decodeCommitOps(payload.subarray(0, -1), 1), { code: C.ERR_UNKNOWN_OPCODE, failedOpIndex: 0 });
  assert.throws(() => decodeCommitOps(payload, 1), exceeded);
  assert.throws(() => decodeCommitOps(payload, 0), exceeded);

  // Each SET_TEXT has a 25-byte prefix and spans 64 full chunks.
  const header = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 2n };
  const text = 'x'.repeat(C.MAX_COMMIT_PAYLOAD_BYTES / 4 - 25);
  const ops = Array.from({ length: 4 }, (_, i) => ({
    opcode: C.OP_SET_TEXT, node_id: { index: i + 1, gen: 1 }, text,
  }));
  const frames = encodeCommitBatches(header, ops);
  assert.equal(frames.length, C.MAX_CHUNKS_PER_COMMIT);
  let offset = 0;
  for (const [i, frame] of frames.entries()) {
    const part = decodeFrame(frame, C.FRAME_KIND_COMMIT);
    assert.equal(part.header.chunk_index, i);
    assert.equal(part.header.chunk_count, frames.length);
    assert.equal(part.header.op_count, ops.length);
    payload.set(part.chunk_payload, offset);
    offset += part.chunk_payload.length;
  }
  assert.equal(offset, C.MAX_COMMIT_PAYLOAD_BYTES);
  const decoded = decodeCommitOps(payload.subarray(0, offset), ops.length);
  assert.equal(decoded.length, ops.length);
  for (const [i, op] of decoded.entries()) {
    assert.deepEqual(op.node_id, ops[i].node_id);
    assert.equal(op.text, text);
  }
  assert.throws(() => decodeCommitOps(payload, ops.length), exceeded);

  const root = new RootSim(1, 1n, 1n, 1n);
  const nodes = ops.map(({ node_id }) => ({ opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_TEXT }));
  assert.equal(root.applyCommitFrameBytes(encodeCommitBatch({ ...header, commit_seq: 1n }, nodes)).status, 'accepted');
  const results = frames.map((frame) => root.applyCommitFrameBytes(frame).status);
  assert.deepEqual([new Set(results.slice(0, -1)), results.at(-1)], [new Set(['staged']), 'accepted'], 'a root takes the largest commit');
  console.log(`ok: standalone commit limits verified (${count} ops, ${offset} bytes across ${frames.length} chunks, +1 rejection before body errors)`);
}

function verifyCodecSafetyGuards() {
  // P2 #7: Reject unsafe JS Numbers (> MAX_SAFE_INTEGER, non-integer, negative for u64).
  assert.throws(() => coerceU64(Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.throws(() => coerceU64(-1), RangeError);
  assert.throws(() => coerceU64(1.5), RangeError);
  assert.throws(() => coerceU64(Number.NaN), RangeError);
  assert.throws(() => coerceI64(Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.throws(() => coerceI64(Number.MIN_SAFE_INTEGER - 1), RangeError);
  assert.throws(() => coerceI64(1.25), RangeError);
  assert.equal(coerceU64({ lo: 3, hi: 2 }), (2n << 32n) | 3n);
  assert.equal(coerceU64(9007199254740995n), 9007199254740995n);

  const header = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n };
  const node_id = { index: 1, gen: 1 };
  for (const encode of [encodeCommitBatch, encodeCommitBatches]) {
    for (const op of [
      { opcode: C.OP_SET_STYLE, style_table_version: 1, overrides: [] },
      { opcode: C.OP_SET_STYLE, style_table_id: 7, style_flags: C.STYLE_FLAG_CLEAR_OVERRIDES, overrides: [] },
      { opcode: C.OP_SET_TEXT, ack_edit_rev: 42n, text: 'x' },
    ]) {
      assert.throws(() => encode(header, [{ ...op, node_id }]), RangeError);
    }
  }

  const clearAll = { opcode: C.OP_SET_A11Y, node_id, a11y_flags: C.A11Y_OP_CLEAR_ALL };
  for (const encode of [encodeCommitBatch, encodeCommitBatches]) {
    for (const field of ['role', 'present_mask', 'clear_mask', 'state_flags']) {
      assert.throws(() => encode(header, [{ ...clearAll, [field]: 1 }]), RangeError, field);
    }
    const patch = { opcode: C.OP_SET_A11Y, node_id, present_mask: C.A11Y_FIELD_ROLE };
    assert.throws(() => encode(header, [{ ...patch, clear_mask: C.A11Y_FIELD_ROLE }]), RangeError);
    const valid = encode(header, [clearAll, { ...patch, clear_mask: C.A11Y_FIELD_VALUE }]);
    assert.equal(decodeFrame(Array.isArray(valid) ? valid[0] : valid).ops.length, 2);
  }

  // P2 #5: Public encodeCommitBatch and encodeCommitBatches MUST reject non-zero tx_group_id (§4.2).
  assert.throws(
    () => encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, tx_group_id: 9n }, []),
    RangeError
  );
  assert.throws(
    () => encodeCommitBatches({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, tx_group_id: 9n }, []),
    RangeError
  );
  assert.throws(
    () =>
      encodeCommitChunk({
        root_id: 1,
        root_incarnation: 1n,
        structural_epoch: 1n,
        commit_seq: 1n,
        tx_group_id: 1n,
        op_count: 0,
        payload: new Uint8Array(0),
      }),
    RangeError
  );

  // P2 #8: Oversized single-chunk encodeCommitBatch MUST reject; encodeCommitBatches segments cleanly.
  const hugeOp = [
    {
      opcode: C.OP_SET_TEXT,
      node_id: { index: 1, gen: 1 },
      text_flags: 0,
      ack_edit_rev: 0n,
      text: 'x'.repeat(C.MAX_CHUNK_PAYLOAD_BYTES + 100),
    },
  ];
  assert.throws(
    () => encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, hugeOp),
    RangeError
  );
  const chunks = encodeCommitBatches({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, hugeOp);
  assert.equal(chunks.length, 2);
  for (const ch of chunks) {
    assert.ok(ch.length <= C.MAX_CHUNK_FRAME_BYTES);
    decodeFrame(ch, C.FRAME_KIND_COMMIT);
  }
}

function verifyStagingAndDeepTreeRegressions() {
  // 1. P1 #1: Changed root_incarnation OR structural_epoch on chunk 1 MUST fail
  // ERR_CHUNK_HEADER_MISMATCH, discard staging, latch requires_resync=true, and refuse the original continuation without a second rejection!
  for (const mismatchKind of ['root_incarnation', 'structural_epoch']) {
    const sim = new RootSim(1, 1n, 1n, 1n);
    const fullOps = [
      { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
      { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
    ];
    const payload = encodeOpsPayload(fullOps);
    const part0 = payload.subarray(0, 13);
    const part1 = payload.subarray(13);

    const f0 = encodeCommitChunk({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 0,
      chunk_count: 2,
      op_count: 2,
      payload: part0,
    });
    assert.equal(sim.applyCommitFrameBytes(f0).status, 'staged');
    assert.ok(sim.staged_chunks !== null);

    const badF1 = encodeCommitChunk({
      root_id: 1,
      root_incarnation: mismatchKind === 'root_incarnation' ? 99n : 1n,
      structural_epoch: mismatchKind === 'structural_epoch' ? 2n : 1n,
      commit_seq: 1n,
      chunk_index: 1,
      chunk_count: 2,
      op_count: 2,
      payload: part1,
    });
    const rej = sim.applyCommitFrameBytes(badF1);
    assert.equal(rej.status, 'rejected', `${mismatchKind} mismatch must reject`);
    assert.equal(rej.error_code, C.ERR_CHUNK_HEADER_MISMATCH, `${mismatchKind} mismatch must return ERR_CHUNK_HEADER_MISMATCH`);
    assert.equal(rej.requires_resync, 1);
    assert.equal(sim.staged_chunks, null, `${mismatchKind} mismatch must discard staging`);
    assert.equal(sim.requires_resync, true, `${mismatchKind} mismatch must latch requires_resync`);

    assert.equal(rej.commit_seq, '1');

    // The attempt is settled, so its original chunk 1 now fails locally and sends no control.
    const origF1 = encodeCommitChunk({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 1,
      chunk_count: 2,
      op_count: 2,
      payload: part1,
    });
    const contRes = sim.applyCommitFrameBytes(origF1,
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n });
    assert.equal(contRes.status, 'rejected');
    assert.equal(contRes.error_code, C.ERR_RESYNC_REQUIRED);
    assert.equal(contRes.ctrl_kind, undefined);
    assert.equal(sim.nodes.size, 0);
  }

  // 2. P1 #2: Reusing ONE 64 KiB caller buffer across two CREATE chunks + mutating chunk 0's buffer
  // immediately after staging MUST NOT alias or corrupt staged bytes!
  {
    const sim = new RootSim(1, 1n, 1n, 1n);
    const ops = [
      { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
      { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_TEXT, initial_flags: 0 },
    ];
    const fullPayload = encodeOpsPayload(ops);
    const f0 = encodeCommitChunk({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 0,
      chunk_count: 2,
      op_count: 2,
      payload: fullPayload.subarray(0, 13),
    });
    const f1 = encodeCommitChunk({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 1,
      chunk_count: 2,
      op_count: 2,
      payload: fullPayload.subarray(13),
    });

    const reusedPoolBuf = new Uint8Array(C.POOL_BUFFER_DEFAULT_BYTES);
    reusedPoolBuf.set(f0, 0);
    assert.equal(sim.applyCommitFrameBytes(reusedPoolBuf.subarray(0, f0.length)).status, 'staged');

    // Mutate chunk 0's node_id byte in place (1 -> 9) and overwrite entire pool buffer with chunk 1!
    reusedPoolBuf[C.COMMIT_HEADER_BYTES + 1] = 9;
    reusedPoolBuf.fill(0x55);
    reusedPoolBuf.set(f1, 0);

    const acc = sim.applyCommitFrameBytes(reusedPoolBuf.subarray(0, f1.length));
    assert.equal(acc.status, 'accepted');
    assert.deepEqual(Array.from(sim.nodes.keys()).sort((a, b) => a - b), [1, 2]);
    assert.equal(sim.nodes.get(1).kind, C.NODE_KIND_VIEW);
    assert.equal(sim.nodes.get(2).kind, C.NODE_KIND_TEXT);
  }

  // 3. P2 #3: 12,000-node deep chain (23,999 ops across multiple 64 KiB chunks) commits,
  // computes canonical hash iteratively, and deletes entire subtree without stack overflow!
  {
    const DEPTH = 12000;
    const sim = new RootSim(1, 1n, 1n, 1n);
    const ops = [];
    for (let i = 1; i <= DEPTH; i++) {
      ops.push({
        opcode: C.OP_CREATE_NODE,
        node_id: { index: i, gen: 1 },
        node_kind: C.NODE_KIND_VIEW,
        initial_flags: 0,
      });
    }
    ops.push({
      opcode: C.OP_INSERT_BEFORE,
      parent: { index: 0, gen: 0 },
      child: { index: 1, gen: 1 },
      before_sibling: { index: 0, gen: 0 },
    });
    for (let i = 2; i <= DEPTH; i++) {
      ops.push({
        opcode: C.OP_INSERT_BEFORE,
        parent: { index: i - 1, gen: 1 },
        child: { index: i, gen: 1 },
        before_sibling: { index: 0, gen: 0 },
      });
    }
    const frames = encodeCommitBatches(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n },
      ops
    );
    assert.ok(frames.length >= 6, `Expected >= 6 chunks for 12,000-node chain, got ${frames.length}`);
    let lastRes = null;
    for (const frame of frames) {
      lastRes = sim.applyCommitFrameBytes(frame);
    }
    assert.equal(lastRes.status, 'accepted');
    assert.equal(sim.nodes.size, DEPTH);

    // Must hash cleanly with zero stack overflow
    const hashBeforeDelete = sim.canonicalTreeHashHex();
    assert.ok(/^0x[0-9a-f]{16}$/.test(hashBeforeDelete));

    // Must delete entire 12,000-node chain iteratively with zero stack overflow
    const delFrame = encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 2n },
      [{ opcode: C.OP_DELETE_SUBTREE, node_id: { index: 1, gen: 1 } }]
    );
    const delRes = sim.applyCommitFrameBytes(delFrame);
    assert.equal(delRes.status, 'accepted');
    assert.equal(delRes.released_node_count, DEPTH);
    assert.equal(sim.nodes.size, 0);
    assert.equal(sim.root_children.length, 0);
  }
}

function verifySparseAllocatorSnapshot() {
  const sim = new RootSim(1, 1n, 1n, 1n);
  const frame = encodeCommitBatch(
    { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n },
    [10, 2, 1_000_000].map(index => ({
      opcode: C.OP_CREATE_NODE, node_id: { index, gen: 1 }, node_kind: C.NODE_KIND_VIEW,
    }))
  );
  assert.equal(sim.applyCommitFrameBytes(frame).status, 'accepted');
  // Count lookups rather than setting a machine-dependent timing threshold.
  const get = sim.slots.get.bind(sim.slots);
  let lookups = 0;
  sim.slots.get = index => {
    lookups++;
    return get(index);
  };
  assert.equal(sim.allocatorSnapshot(), 'hw=1000000|2:1:1:0,10:1:1:0,1000000:1:1:0');
  assert.ok(lookups <= sim.slots.size, `Sparse snapshot performed ${lookups} lookups`);
}

function verifyTextMeasureReplayFencing() {
  const session = new TextMeasureSession(1n, 0n, 0n);
  const batch = session.emitBatch(['alpha', 'beta']);
  assert.equal(batch.status, 'ok');
  const [r1, r2] = batch.items.map((x) => BigInt(x.request_id));

  // 1. Duplicate request_id within one response batch -> ERR_STALE_MEASURE_BATCH, 0 cache mutation!
  const dupResp = encodeTextMeasureFrame({
    measure_kind: C.TEXT_MEASURE_BATCH_RESP,
    batch_id: BigInt(batch.batch_id),
    font_epoch: 1n,
    items: [
      { request_id: r1, font_epoch: 1n, advance_milli: 10000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 10000 },
      { request_id: r1, font_epoch: 1n, advance_milli: 12000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 12000 },
    ],
  });
  assert.equal(session.supplyResponse(dupResp).error_code, C.ERR_STALE_MEASURE_BATCH);
  assert.equal(session.cache.size, 0);

  // 2. Mismatched per-item font_epoch -> ERR_STALE_MEASURE_BATCH, 0 cache mutation!
  const badEpochResp = encodeTextMeasureFrame({
    measure_kind: C.TEXT_MEASURE_BATCH_RESP,
    batch_id: BigInt(batch.batch_id),
    font_epoch: 1n,
    items: [
      { request_id: r1, font_epoch: 1n, advance_milli: 10000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 10000 },
      { request_id: r2, font_epoch: 2n, advance_milli: 12000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 12000 },
    ],
  });
  assert.equal(session.supplyResponse(badEpochResp).error_code, C.ERR_STALE_MEASURE_BATCH);
  assert.equal(session.cache.size, 0);

  // 3. Valid response accepted & consumes r1, r2
  const okResp = encodeTextMeasureFrame({
    measure_kind: C.TEXT_MEASURE_BATCH_RESP,
    batch_id: BigInt(batch.batch_id),
    font_epoch: 1n,
    items: [
      { request_id: r1, font_epoch: 1n, advance_milli: 10000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 10000 },
      { request_id: r2, font_epoch: 1n, advance_milli: 12000, ascent_milli: 8000, descent_milli: 2000, bbox_left_milli: 0, bbox_right_milli: 12000 },
    ],
  });
  assert.deepEqual(session.supplyResponse(okResp), { status: 'accepted', accepted_count: 2 });
  assert.equal(session.cache.size, 2);

  // 4. Completion retires the batch even for a replay with no request IDs.
  assert.equal(session.supplyResponse(okResp).error_code, C.ERR_STALE_MEASURE_BATCH);
  const reply = (id, items) => encodeTextMeasureFrame({
    measure_kind: C.TEXT_MEASURE_BATCH_RESP, batch_id: id, font_epoch: 1n, items,
  });
  const completedCache = structuredClone(session.cache);
  assert.equal(session.supplyResponse(reply(batch.batch_id, [])).error_code, C.ERR_STALE_MEASURE_BATCH);
  assert.deepEqual(session.cache, completedCache);

  // A partial reply keeps the remaining requests active.
  const next = session.emitBatch(['gamma', 'delta']);
  const metrics = decodeFrame(okResp).items[0];
  for (const { request_id } of next.items) {
    const part = reply(next.batch_id, [{ ...metrics, request_id }]);
    assert.deepEqual(session.supplyResponse(part), { status: 'accepted', accepted_count: 1 });
    assert.equal(session.supplyResponse(part).error_code, C.ERR_STALE_MEASURE_BATCH);
  }
  assert.equal(session.supplyResponse(reply(next.batch_id, [])).error_code, C.ERR_STALE_MEASURE_BATCH);
  assert.equal(session.cache.size, 4);

  const empty = reply(session.emitBatch([]).batch_id, []);
  assert.deepEqual(session.supplyResponse(empty), { status: 'accepted', accepted_count: 0 });
  assert.equal(session.supplyResponse(empty).error_code, C.ERR_STALE_MEASURE_BATCH);

  // 5. Counter exhaustion fails explicitly with ERR_COUNTER_EXHAUSTED (no wraparound)
  const exhausted = new TextMeasureSession(C.U64_MAX_SENTINEL, C.U64_MAX_SENTINEL, 0n);
  assert.equal(exhausted.bumpFontEpoch().error_code, C.ERR_COUNTER_EXHAUSTED);
  assert.equal(exhausted.emitBatch(['x']).error_code, C.ERR_COUNTER_EXHAUSTED);
}

function reEncodeDecoded(decoded) {
  if (decoded.frame_kind === C.FRAME_KIND_COMMIT) {
    if (decoded.header.chunk_count === 1) {
      return encodeCommitBatch(decoded.header, decoded.ops);
    }
    return null;
  }
  if (decoded.frame_kind === C.FRAME_KIND_EVENT) {
    return encodeEventFrame(decoded);
  }
  if (decoded.frame_kind === C.FRAME_KIND_CONTROL) {
    return encodeControlFrame(decoded);
  }
  if (decoded.frame_kind === C.FRAME_KIND_TEXT_MEASURE) {
    return encodeTextMeasureFrame(decoded);
  }
  throw new Error(`Unexpected frame_kind ${decoded.frame_kind}`);
}

// Probe one reserved bit per V1 field, independent of generated masks.
const reservedBits = {
  initial_flags: 4, mode_flags: 2, style_flags: 4, text_flags: 2, edit_flags: 4,
  capture_mask: 0x10000, bubble_mask: 0x10000, passive_mask: 0x10000,
  prevent_default_mask: 0x10000, event_bit: 0x10000, state_flags: 0x10000,
  a11y_flags: 2, present_mask: 0x200, clear_mask: 0x200,
  event_flags: 1, mods: 0x80, key_flags: 4, ctrl_flags: 1,
  measure_flags: 1, req_batch_flags: 2, req_flags: 0x20,
};

function verifyEncoderFlags(decoded, name) {
  const candidate = structuredClone(decoded);
  for (const record of [candidate, ...(candidate.ops ?? []), ...(candidate.items ?? [])]) {
    for (const field of Object.keys(record)) {
      if (!Object.hasOwn(reservedBits, field)) continue;
      const original = record[field];
      const present = field === 'ctrl_flags' && record.ctrl_kind === C.CTRL_PRESENT_AUTH;
      if (present) {
        record[field] = C.PRESENT_FLAG_NO_CORRECTION_NEEDED;
        assert.equal(decodeFrame(reEncodeDecoded(candidate)).ctrl_flags, record[field]);
      }
      for (const flags of [present ? 2 : reservedBits[field], 2 ** 32, -1, 0.5]) {
        record[field] = flags;
        assert.throws(() => reEncodeDecoded(candidate), RangeError, `${name} accepted ${field}=${flags}`);
      }
      record[field] = original;
    }
  }
}

function verifyEncoderConstraints() {
  const sample = (name) => decodeFrame(fs.readFileSync(path.join(VECTORS_DIR, 'valid', name + '.bin')));
  const reject = (msg, patch) => assert.throws(() => reEncodeDecoded({ ...msg, ...patch }), RangeError);
  const roundTrip = (msg) => assert.deepEqual(decodeFrame(reEncodeDecoded(msg)), msg);

  const ime = { ...sample('event_ime_preedit'), ime_phase: C.IME_PHASE_CANCEL };
  reject(ime, {});
  reject(ime, { text: '\uFEFF' });
  roundTrip({ ...ime, text: '' });

  const rejected = sample('ctrl_commit_rejected');
  for (const requires_resync of [0, 2, 257]) reject(rejected, { requires_resync });
  reject(rejected, { error_code: 0 });
  roundTrip(rejected);

  const closed = sample('ctrl_measure_reply_closed');
  for (const status of [C.MEASURE_STATUS_CLOSED, C.MEASURE_STATUS_CANCELLED, C.MEASURE_STATUS_INVALID_NODE]) {
    const msg = { ...closed, status };
    for (const field of ['x_milli', 'y_milli', 'width_milli', 'height_milli']) {
      reject(msg, { [field]: 1 });
    }
    roundTrip(msg);
  }
  reject(closed, { width_milli: 2 ** 32 });
  roundTrip({ ...closed, status: C.MEASURE_STATUS_OK, x_milli: -1, width_milli: 1 });

  const resize = sample('event_resize');
  reject(resize, { new_resize_epoch: resize.old_resize_epoch });
  reject(sample('text_measure_batch_req_multiscript'), { round_index: 0 });
  const { header } = sample('commit_empty');
  assert.throws(() => encodeCommitBatch({ ...header, chunk_count: 2 }, [{ opcode: C.OP_SET_HIDDEN,
    node_id: { index: 1, gen: 1 }, hidden: true }]), RangeError);
  assert.throws(() => encodeCommitChunk({ ...header, op_count: 1, payload: new Uint8Array() }), RangeError);
  reject(rejected, { error_code: 65537 });
  reject(resize, { root_id: 2 ** 32 + 1 });
  const badNode = { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: 0 };
  for (const encode of [encodeCommitBatch, encodeCommitBatches]) {
    assert.throws(() => encode({ ...header, root_id: 0 }, []), RangeError);
    assert.throws(() => encode(header, [badNode]), RangeError);
  }
  const longText = { opcode: C.OP_SET_TEXT, node_id: badNode.node_id, text: 'x'.repeat(C.MAX_CHUNK_PAYLOAD_BYTES) };
  assert.throws(() => encodeCommitBatches(header, [longText, badNode]), RangeError);
}

function verifyBinaryVectors() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.wire_version, C.WIRE_VERSION);
  assert.equal(manifest.magic, 'BRW1');
  assert.equal(manifest.valid.length, manifest.valid_count);
  assert.equal(manifest.malformed.length, manifest.malformed_count);

  const expectedDiskFiles = new Set();

  const schema = loadSchema();
  const controlPayloadByKind = new Map(
    schema.groups.control_kinds.map((e) => [e.value, e.payload_bytes])
  );

  for (const entry of manifest.valid) {
    expectedDiskFiles.add(entry.relPath);
    const fullPath = path.join(VECTORS_DIR, entry.relPath);
    assert.ok(fs.existsSync(fullPath), `Missing valid vector file: ${entry.relPath}`);
    const bytes = new Uint8Array(fs.readFileSync(fullPath));
    assert.equal(bytes.length, entry.byte_len, `Byte length mismatch for ${entry.name}`);
    assert.equal(sha256Hex(bytes), entry.sha256, `SHA-256 mismatch for ${entry.name}`);
    assert.equal(fnv1a64Hex(bytes), entry.fnv1a64, `FNV-1a-64 mismatch for ${entry.name}`);

    const decoded = decodeFrame(bytes);
    assert.equal(decoded.frame_kind, entry.frame_kind, `frame_kind mismatch for ${entry.name}`);
    verifyEncoderFlags(decoded, entry.name);
    if (decoded.frame_kind === C.FRAME_KIND_EVENT && decoded.event_kind <= C.EV_FOCUS) {
      const epoch = Buffer.from(bytes).readBigUInt64LE(bytes.length - C.TREE_EVENT_TRAILER_BYTES);
      assert.equal(epoch.toString(), decoded.structural_epoch);
      assert.throws(() => encodeEventFrame({ ...decoded, structural_epoch: 0n }), RangeError);
      const legacy = bytes.slice(0, -C.TREE_EVENT_TRAILER_BYTES);
      new DataView(legacy.buffer).setUint32(C.ENV_OFF_PAYLOAD_LEN, legacy.length - C.ENVELOPE_HEADER_BYTES, true);
      assert.throws(() => decodeFrame(legacy), (e) => e.code === C.ERR_TRUNCATED);
    }
    if (decoded.frame_kind === C.FRAME_KIND_CONTROL) {
      const expectedPayloadBytes = controlPayloadByKind.get(decoded.ctrl_kind);
      assert.equal(
        bytes.length - C.ENVELOPE_HEADER_BYTES,
        expectedPayloadBytes,
        `Control vector ${entry.name} payload byte length != schema payload_bytes (${expectedPayloadBytes})`
      );
    }

    if (decoded.frame_kind === C.FRAME_KIND_COMMIT && decoded.header.chunk_count > 1) {
      assert.deepEqual(
        { frame_kind: decoded.frame_kind, header: decoded.header, chunk_payload_len: decoded.chunk_payload.length },
        entry.expected,
        `Decoded multi-chunk header mismatch for ${entry.name}`
      );
    } else {
      assert.deepEqual(decoded, entry.expected, `Decoded payload mismatch for ${entry.name}`);
      const reencoded = reEncodeDecoded(decoded);
      assert.ok(reencoded !== null);
      assert.deepEqual(
        Buffer.from(reencoded),
        Buffer.from(bytes),
        `Round-trip re-encode mismatch for ${entry.name}`
      );
    }
  }

  for (const grp of manifest.multichunk_groups) {
    assert.ok(grp.parts.length >= 2, `Multichunk group ${grp.group} must have >= 2 parts`);
    const parts = grp.parts.map((rel) => {
      const raw = new Uint8Array(fs.readFileSync(path.join(VECTORS_DIR, rel)));
      return decodeFrame(raw, C.FRAME_KIND_COMMIT);
    });
    const first = parts[0].header;
    let totalLen = 0;
    for (let i = 0; i < parts.length; i++) {
      const h = parts[i].header;
      assert.equal(h.chunk_index, i);
      assert.equal(h.chunk_count, parts.length);
      assert.equal(h.root_id, first.root_id);
      assert.equal(h.root_incarnation, first.root_incarnation);
      assert.equal(h.structural_epoch, first.structural_epoch);
      assert.equal(h.commit_seq, first.commit_seq);
      assert.equal(h.op_count, first.op_count);
      totalLen += parts[i].chunk_payload.length;
    }
    assert.ok(totalLen > C.MAX_CHUNK_PAYLOAD_BYTES, 'Multichunk reassembled payload must exceed single-chunk 64 KiB cap');
    assert.equal(totalLen, grp.total_reassembled_payload_bytes);
    const reassembled = new Uint8Array(totalLen);
    let off = 0;
    for (const p of parts) {
      reassembled.set(p.chunk_payload, off);
      off += p.chunk_payload.length;
    }
    assert.equal(fnv1a64Hex(reassembled), grp.reassembled_payload_fnv1a64);
    const ops = decodeCommitOps(reassembled, first.op_count);
    assert.equal(ops.length, grp.expected_op_count);
    assert.equal(ops[1].opcode, C.OP_SET_TEXT);
    assert.equal(ops[1].text.length, grp.expected_text_len);
  }

  for (const entry of manifest.malformed) {
    expectedDiskFiles.add(entry.relPath);
    const fullPath = path.join(VECTORS_DIR, entry.relPath);
    assert.ok(fs.existsSync(fullPath), `Missing malformed vector file: ${entry.relPath}`);
    const bytes = new Uint8Array(fs.readFileSync(fullPath));
    assert.equal(bytes.length, entry.byte_len, `Byte length mismatch for ${entry.name}`);
    assert.equal(sha256Hex(bytes), entry.sha256, `SHA-256 mismatch for ${entry.name}`);
    assert.equal(fnv1a64Hex(bytes), entry.fnv1a64, `FNV-1a-64 mismatch for ${entry.name}`);

    let caught = null;
    try {
      decodeFrame(bytes);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof WireDecodeError, `Expected WireDecodeError for malformed vector ${entry.name}`);
    assert.equal(
      caught.code,
      entry.expected_error_code,
      `ErrorCode mismatch for ${entry.name}: got ${caught.errorName} (${caught.code}), expected ${entry.expected_error_name} (${entry.expected_error_code})`
    );
    assert.equal(caught.errorName, entry.expected_error_name);
    assert.equal(
      caught.failedOpIndex,
      entry.expected_failed_op_index,
      `failed_op_index mismatch for ${entry.name}: got ${caught.failedOpIndex}, expected ${entry.expected_failed_op_index}`
    );
  }

  // Explicitly verify reserved sub_flags precedence (step 16) vs payload_len limit (step 17)
  // on both the committed golden malformed vector AND its clean sub_flags=0x00 counterpart.
  {
    const reservedSubFlagsPath = path.join(
      VECTORS_DIR,
      'malformed',
      'precedence_control_sub_flags_over_payload_limit.bin'
    );
    const reservedSubFlagsBytes = new Uint8Array(fs.readFileSync(reservedSubFlagsPath));
    assert.equal(
      Buffer.from(reservedSubFlagsBytes).toString('hex'),
      '42525731010002000502000001000001',
      'Golden vector precedence_control_sub_flags_over_payload_limit.bin bytes drifted'
    );
    assert.throws(
      () => decodeFrame(reservedSubFlagsBytes),
      (err) =>
        err instanceof WireDecodeError &&
        err.code === C.ERR_RESERVED_BITS_NON_ZERO &&
        err.failedOpIndex === C.NO_OP_INDEX
    );

    const cleanSubFlagsBytes = new Uint8Array(
      Buffer.from('42525731010002000500000001000001', 'hex')
    );
    assert.throws(
      () => decodeFrame(cleanSubFlagsBytes),
      (err) =>
        err instanceof WireDecodeError &&
        err.code === C.ERR_LIMIT_EXCEEDED &&
        err.failedOpIndex === C.NO_OP_INDEX
    );
  }

  for (const sub of ['valid', 'malformed']) {
    const dir = path.join(VECTORS_DIR, sub);
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.bin')) continue;
      const rel = `${sub}/${file}`;
      assert.ok(expectedDiskFiles.has(rel), `Unlisted vector file on disk: ${rel}`);
    }
  }

  return { validCount: manifest.valid.length, malformedCount: manifest.malformed.length };
}

function verifyEventAdmission() {
  const node = { index: 1, gen: 1 };
  const bit = C.EVENT_MASK_KEY_DOWN;
  const header = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n };
  const apply = (sim, commit_seq, ops) => sim.applyCommitFrameBytes(
    encodeCommitBatch({ ...header, structural_epoch: sim.structural_epoch, commit_seq }, ops));
  // Reject a duplicate, resync epoch 1 and present an empty epoch 2.
  const recover = (sim) => {
    assert.equal(apply(sim, 1, []).error_code, C.ERR_DUPLICATE_COMMIT_SEQ);
    assert.equal(sim.resync(header).status, 'resynced');
    assert.equal(apply(sim, 1, []).status, 'accepted');
    assert.equal(sim.authorizePresent({ ...header, structural_epoch: 2n, resize_epoch: 1n, commit_seq: 1n }).status, 'authorized');
  };
  const key = (seq, overrides = {}) => decodeFrame(encodeEventFrame({
    ...header, event_kind: C.EV_KEY, target_node: node, event_seq: seq, timestamp_us: 1n,
    phase: C.KEY_PHASE_DOWN, key_code: 13, key: 'Enter', code: 'Enter', ...overrides,
  }));
  const ack = { opcode: C.OP_EVENT_ACK, node_id: node, event_seq: 1n, event_bit: bit, prevented: true };
  const remove = { opcode: C.OP_DELETE_SUBTREE, node_id: node };
  function setup() {
    const sim = new RootSim(1, 1n);
    assert.equal(apply(sim, 1, [
      { opcode: C.OP_CREATE_NODE, node_id: node, node_kind: C.NODE_KIND_INPUT },
      { opcode: C.OP_SET_EVENT_MASK, node_id: node, prevent_default_mask: bit },
    ]).status, 'accepted');
    assert.equal(sim.dispatchTreeEvent(key(1)).ack_required, true);
    return sim;
  }

  for (const ops of [[ack, ack], [{ ...ack, event_bit: C.EVENT_MASK_KEY_UP }],
    [{ ...ack, node_id: { index: 0, gen: 0 } }], [{ ...ack, event_seq: 2n }]]) {
    const sim = setup();
    const result = apply(sim, 2, ops);
    assert.equal(result.error_code, C.ERR_UNMATCHED_EVENT_ACK);
    assert.equal(result.event_acks, undefined);
    assert.ok(sim.pending_event_acks.has(1n));
    assert.equal(sim.event_ack_count, 0);
  }
  const sim = setup();
  assert.equal(sim.dispatchTreeEvent(key(1)).error_code, C.ERR_STALE_EVENT);
  assert.equal(sim.dispatchTreeEvent(key(2, { root_id: 2 })).error_code, C.ERR_ROOT_MISMATCH);
  assert.equal(sim.dispatchTreeEvent(key(2, { root_incarnation: 2n })).error_code, C.ERR_STALE_INCARNATION);
  const nil = { index: 0, gen: 0 };
  assert.equal(sim.dispatchTreeEvent(key(2, { target_node: nil, structural_epoch: 2n })).error_code, C.ERR_STALE_STRUCTURAL_EPOCH);
  assert.equal(sim.dispatchTreeEvent(key(2, { event_kind: C.EV_FOCUS, focus_kind: C.FOCUS_GAINED,
    related_node: { index: 1, gen: 2 } })).error_code, C.ERR_GENERATION_MISMATCH);
  assert.equal(sim.last_tree_event_seq, 1n);
  assert.equal(sim.dispatchTreeEvent(key(2, { target_node: nil })).ack_required, false);
  assert.equal(apply(sim, 2, [ack]).event_acks[0].prevented, true);
  assert.equal(sim.pending_event_acks.size, 0);
  assert.equal(apply(sim, 3, [ack]).error_code, C.ERR_UNMATCHED_EVENT_ACK);
  assert.equal(sim.event_ack_count, 1);

  for (const ops of [[remove], [ack, remove]]) {
    const root = setup();
    assert.deepEqual(apply(root, 2, ops).event_acks, []);
    assert.equal(root.pending_event_acks.size, 0);
  }
  const blocked = key(C.MAX_PENDING_EVENT_ACKS + 1);
  const later = key(C.MAX_PENDING_EVENT_ACKS + 2, { phase: C.KEY_PHASE_UP });
  function filled() {
    const root = setup();
    for (let seq = 2; seq <= C.MAX_PENDING_EVENT_ACKS; seq++) {
      assert.equal(root.dispatchTreeEvent(key(seq)).ack_required, true);
    }
    return root;
  }
  function saturated() {
    const root = filled();
    assert.equal(root.dispatchTreeEvent(blocked).error_code, C.ERR_LIMIT_EXCEEDED);
    assert.equal(root.pending_event_acks.size, C.MAX_PENDING_EVENT_ACKS);
    return root;
  }
  const crowd = filled();
  assert.equal(crowd.dispatchTreeEvent(key(C.MAX_PENDING_EVENT_ACKS + 1, { target_node: { index: 1, gen: 2 } })).error_code,
    C.ERR_GENERATION_MISMATCH);
  assert.equal(crowd.blocked_tree_event, null, 'an event on a stale node does not wait for space');
  const full = saturated();
  assert.equal(full.dispatchTreeEvent(later).error_code, C.ERR_LIMIT_EXCEEDED);
  // Only an event that could otherwise wait its turn is told to wait, and its nodes are not looked at yet.
  assert.equal(full.dispatchTreeEvent(key(1)).error_code, C.ERR_STALE_EVENT);
  assert.equal(full.dispatchTreeEvent({ ...later, structural_epoch: '2' }).error_code, C.ERR_STALE_STRUCTURAL_EPOCH);
  assert.equal(full.dispatchTreeEvent({ ...later, target_node: { index: 9, gen: 1 } }).error_code, C.ERR_LIMIT_EXCEEDED);
  assert.equal(full.last_tree_event_seq, BigInt(C.MAX_PENDING_EVENT_ACKS));
  assert.equal(apply(full, 2, [ack]).status, 'accepted');
  assert.equal(full.dispatchTreeEvent(later).error_code, C.ERR_LIMIT_EXCEEDED);
  const altered = key(C.MAX_PENDING_EVENT_ACKS + 1, { key: 'Escape', code: 'Escape' });
  assert.equal(full.dispatchTreeEvent(altered).error_code, C.ERR_LIMIT_EXCEEDED);
  assert.equal(full.dispatchTreeEvent(key(C.MAX_PENDING_EVENT_ACKS + 1)).ack_required, true);
  assert.equal(full.dispatchTreeEvent(later).ack_required, false);
  assert.equal(full.close(header).status, 'closed');
  assert.equal(full.pending_event_acks.size, 0);
  assert.equal(full.dispatchTreeEvent(blocked).error_code, C.ERR_ROOT_CLOSED);

  const resizing = setup();
  const resizeAt = (event_seq) => decodeFrame(encodeEventFrame({
    root_id: 1, root_incarnation: 1n, event_seq, timestamp_us: 3n,
    event_kind: C.EV_RESIZE, old_resize_epoch: 1n, new_resize_epoch: 2n,
    width_milli: 1000, height_milli: 1000, dpi_scale_milli: 1000,
  }));
  const resize = resizeAt(2n);
  const busy = saturated();
  assert.equal(busy.resize(resize).status, 'resized');
  assert.equal(busy.dispatchTreeEvent(later).error_code, C.ERR_LIMIT_EXCEEDED);
  assert.equal(busy.close(header).status, 'closed');
  assert.equal(busy.blocked_tree_event, null, 'a closed root keeps no waiting event');
  const reset = saturated();
  recover(reset);
  assert.equal(reset.dispatchTreeEvent(key(C.MAX_PENDING_EVENT_ACKS + 2,
    { structural_epoch: 2n, target_node: nil })).status, 'delivered');
  const deleted = saturated();
  assert.equal(apply(deleted, 2, [remove]).status, 'accepted');
  assert.equal(deleted.dispatchTreeEvent(blocked).error_code, C.ERR_NODE_NOT_FOUND);
  assert.equal(deleted.dispatchTreeEvent({ ...later, target_node: nil }).status, 'delivered');
  assert.equal(resizing.resize(resize).status, 'resized');
  assert.equal(resizing.pending_event_acks.size, 1);
  assert.equal(apply(resizing, 2, [ack]).event_acks.length, 1);
  const recovering = setup();
  assert.equal(apply(recovering, 1, []).error_code, C.ERR_DUPLICATE_COMMIT_SEQ);
  assert.equal(recovering.dispatchTreeEvent(key(3)).error_code, C.ERR_RESYNC_REQUIRED);
  assert.equal(recovering.resize(resize).status, 'resized');
  assert.equal(recovering.close(header).status, 'closed');
  assert.equal(recovering.pending_event_acks.size, 0);

  const last = setup();
  assert.equal(last.dispatchTreeEvent(key(C.U64_MAX_SENTINEL - 1n)).status, 'delivered');
  assert.equal(last.dispatchTreeEvent(key(2)).error_code, C.ERR_STALE_EVENT);
  recover(last);
  assert.equal(last.last_tree_event_seq, C.U64_MAX_SENTINEL - 1n);
  assert.equal(last.dispatchTreeEvent(key(2, { structural_epoch: 2n, target_node: nil })).error_code, C.ERR_STALE_EVENT);
  // The last sequence is kept for the close. An event that would be refused anyway does not close the root.
  assert.equal(last.dispatchTreeEvent(key(C.U64_MAX_SENTINEL, { structural_epoch: 2n })).error_code, C.ERR_NODE_NOT_FOUND);
  assert.equal(last.alive, true);
  assert.equal(last.resize(resizeAt(C.U64_MAX_SENTINEL)).error_code, C.ERR_COUNTER_EXHAUSTED);
  assert.equal(last.alive, false);
  for (const start of [saturated, filled]) {
    const crowd = () => {
      const root = start();
      assert.equal(root.dispatchTreeEvent(key(C.U64_MAX_SENTINEL)).error_code, C.ERR_LIMIT_EXCEEDED);
      assert.equal(root.alive, true);
      assert.ok(root.blocked_tree_event, 'the refused event waits for space');
      return root;
    };
    const crowded = crowd();
    const { event_seq } = crowded.blocked_tree_event;
    assert.equal(apply(crowded, 2, [remove]).status, 'accepted');
    assert.equal(crowded.dispatchTreeEvent(key(event_seq)).error_code, C.ERR_NODE_NOT_FOUND);
    assert.equal(crowded.alive, true, 'a retry whose target is gone does not close the root');
    const lastIsTaken = BigInt(event_seq) === C.U64_MAX_SENTINEL;
    assert.equal(resizeWhileBlocked(crowd()).size.status, lastIsTaken ? 'closed' : 'resized');
  }

  // An event that waits for space keeps its sequence, so a size admitted meanwhile takes the next one.
  function resizeWhileBlocked(sim) {
    const thread = new ThreadSim();
    thread.mount(sim);
    return { thread, size: thread.resize(1, traceSize(2)) };
  }
  const waiting = saturated();
  const { thread } = resizeWhileBlocked(waiting);
  assert.equal(thread.read(1).message.event_seq, BigInt(later.event_seq));
  assert.equal(apply(waiting, 2, [ack]).status, 'accepted');
  assert.equal(waiting.dispatchTreeEvent(blocked).status, 'delivered');
  assert.equal(thread.resize(1, traceSize(3)).status, 'resized');
  assert.equal(thread.read(1).message.event_seq, BigInt(later.event_seq) + 1n);
}

// Each way to run out of a counter also answers the measures still open. Resync has none left to answer.
function verifyExhaustionClosesMeasures() {
  const LAST = C.U64_MAX_SENTINEL;
  const root = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n };
  const exhaust = {
    commit: (sim) => sim.bindCommit({ ...root, commit_seq: LAST + 1n }),
    resize: (sim) => sim.resize({ ...root, event_seq: 1n, old_resize_epoch: LAST, new_resize_epoch: LAST + 1n }),
    'event sequence on a resize': (sim) => sim.resize({ ...root, event_seq: LAST, old_resize_epoch: LAST - 1n, new_resize_epoch: LAST }),
    'event sequence on a tree event': (sim) => sim.dispatchTreeEvent({ ...root, event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN,
      event_seq: LAST, target_node: { index: 0, gen: 0 } }),
  };
  for (const [name, run] of Object.entries(exhaust)) {
    const resize_epoch = name === 'resize' ? LAST : LAST - 1n;
    const sim = new RootSim(1, 1n, 1n, resize_epoch);
    sim.latest_applied_commit = LAST - 1n;
    sim.last_bound_commit = LAST;
    const measure = { ...root, resize_epoch, node_id: { index: 1, gen: 1 } };
    assert.equal(sim.requestMeasure({ ...measure, request_id: 1n, commit_seq: LAST - 1n, defer_until_resize: true }).status, 'pending');
    assert.equal(sim.requestMeasure({ ...measure, request_id: 2n, commit_seq: LAST }).waiting_for_commit, true);
    const res = run(sim);
    assert.equal(res.error_code, C.ERR_COUNTER_EXHAUSTED, name);
    assert.deepEqual(res.cancelled_requests, ['1', '2'], `${name}: open measures must be answered when the root closes`);
    assert.equal(sim.active_measures.size, 0, name);
    assert.equal(sim.alive, false, name);
  }
}

const traceSize = (width_milli) => ({ width_milli, height_milli: 800000, dpi_scale_milli: 2000 });

// What JavaScript decodes when it reads a message from the host.
function overTheWire(message) {
  return decodeFrame(message.event_kind ? encodeEventFrame({ ...message, timestamp_us: 1n }) : encodeControlFrame(message));
}

function verifySchedulerTraces() {
  const doc = JSON.parse(fs.readFileSync(TRACES_PATH, 'utf8'));
  assert.equal(doc.schema_version, 1);
  assert.equal(doc.wire_version, C.WIRE_VERSION);
  assert.ok(doc.traces.length >= 12, `Expected >= 12 golden stateful scheduler traces, got ${doc.traces.length}`);

  let eventSeqCounter = 1n;

  for (const trace of doc.traces) {
    const thread = new ThreadSim(trace.font_epoch);
    const lastResizeSeq = new Map(); // By root, of the last one that JavaScript read.
    for (const root_id of trace.roots ?? [trace.root_id]) {
      thread.mount(new RootSim(root_id, BigInt(trace.root_incarnation), BigInt(trace.structural_epoch),
        BigInt(trace.resize_epoch), traceSize(1000000)));
    }
    const sims = new Map(Array.from(thread.roots, ([root_id, { sim }]) => [root_id, sim]));
    let sim = sims.get(trace.root_id);
    if (trace.pre_advance_slots) {
      for (const slot of trace.pre_advance_slots) {
        sim.preAdvanceSlot(slot.index, slot.gen, slot.state, 0n);
      }
    }

    const snapshots = new Map();
    let queued, dequeued;

    for (let idx = 0; idx < trace.steps.length; idx++) {
      const step = trace.steps[idx];
      const ctx = `${trace.id} step ${idx} (${step.action})`;
      const root = step.root ?? trace.root_id;
      sim = sims.get(root);
      let res;

      if (step.action === 'apply_commit') {
        const frameBytes = encodeCommitBatch(
          {
            root_id: step.root_id ?? sim.root_id,
            root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
            structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
            commit_seq: BigInt(step.commit_seq),
          },
          step.ops
        );
        res = sim.applyCommitFrameBytes(frameBytes, step.binding);
      } else if (step.action === 'bind_commit') {
        res = sim.bindCommit(step.binding);
      } else if (step.action === 'deliver_bytes') {
        res = sim.applyCommitFrameBytes(new Uint8Array(Buffer.from(step.frame_hex, 'hex')), step.binding);
      } else if (step.action === 'transport_abort') {
        res = sim.abortCommit(step.binding);
      } else if (step.action === 'dequeue_measure') {
        res = sim.dequeueMeasure(step.request_id);
      } else if (step.action === 'stage_chunk') {
        // Encode and decode as a genuine BRW1 binary commit chunk frame!
        const payload = new Uint8Array(Buffer.from(step.payload_hex, 'hex'));
        const frameBytes = encodeCommitChunk({
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
          commit_seq: BigInt(step.commit_seq),
          chunk_index: step.chunk_index,
          chunk_count: step.chunk_count,
          op_count: step.op_count,
          payload,
        });
        res = sim.applyCommitFrameBytes(frameBytes, step.binding);
      } else if (step.action === 'capture') {
        queued = encodeEventFrame(step.event);
        dequeued = decodeFrame(queued, C.FRAME_KIND_EVENT);
        res = { status: 'captured' };
      } else if (step.action === 'dispatch_queued') {
        res = sim.dispatchTreeEvent(decodeFrame(queued, C.FRAME_KIND_EVENT));
      } else if (step.action === 'dispatch_dequeued') {
        res = sim.dispatchTreeEvent(dequeued);
      } else if (step.action === 'dispatch') {
        res = sim.dispatchTreeEvent(decodeFrame(encodeEventFrame(step.event), C.FRAME_KIND_EVENT));
      } else if (step.action === 'measure_req') {
        const frameBytes = encodeControlFrame({
          ctrl_kind: C.CTRL_MEASURE_REQ,
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
          resize_epoch: BigInt(step.resize_epoch),
          commit_seq: BigInt(step.commit_seq),
          request_id: BigInt(step.request_id),
          node_id: step.node_id,
        });
        const decoded = decodeFrame(frameBytes, C.FRAME_KIND_CONTROL);
        res = sim.requestMeasure({ ...decoded, defer_until_resize: Boolean(step.defer_until_resize) });
      } else if (step.action === 'resize') {
        const frameBytes = encodeEventFrame({
          event_kind: C.EV_RESIZE,
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          event_seq: eventSeqCounter++,
          timestamp_us: 1000n * eventSeqCounter,
          old_resize_epoch: BigInt(step.old_resize_epoch),
          new_resize_epoch: BigInt(step.new_resize_epoch),
          width_milli: 1280000,
          height_milli: 800000,
          dpi_scale_milli: 2000,
        });
        const decoded = decodeFrame(frameBytes, C.FRAME_KIND_EVENT);
        res = sim.resize(decoded);
      } else if (step.action === 'present_auth') {
        const frameBytes = encodeControlFrame({
          ctrl_kind: C.CTRL_PRESENT_AUTH,
          ctrl_flags: step.ctrl_flags ?? 0,
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
          resize_epoch: BigInt(step.resize_epoch),
          commit_seq: BigInt(step.commit_seq),
        });
        const decoded = decodeFrame(frameBytes, C.FRAME_KIND_CONTROL);
        res = sim.authorizePresent(decoded);
      } else if (step.action === 'resync') {
        res = sim.resync(step.target);
      } else if (step.action === 'close') {
        const frameBytes = encodeEventFrame({
          event_kind: C.EV_CLOSE,
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          event_seq: eventSeqCounter++,
          timestamp_us: 1000n * eventSeqCounter,
          close_reason: C.CLOSE_REASON_USER,
        });
        res = sim.close(decodeFrame(frameBytes, C.FRAME_KIND_EVENT));
      } else if (step.action === 'remount') {
        sim = new RootSim(root, BigInt(step.root_incarnation), 1n, 1n, traceSize(1000000));
        sims.set(root, sim);
        thread.mount(sim);
        assert.equal(thread.roots.get(root).font_ready, thread.waiting_font !== null, `${ctx}: a font waits for a root that could take it at once`);
        lastResizeSeq.delete(root); // A new mount counts from one again.
        res = { status: 'remounted' };
      } else if (step.action === 'size') {
        res = thread.resize(root, traceSize(step.width_milli));
      } else if (step.action === 'font') {
        res = thread.changeFont({ dpi_scale_milli: step.dpi_scale_milli });
      } else if (step.action === 'read') {
        res = thread.read(root);
      } else {
        throw new Error(`Unknown trace action ${step.action} in ${ctx}`);
      }

      const exp = step.expect;
      const next = ['size', 'font', 'read'].includes(step.action) ? res.admitted : thread.afterEntry(root);
      assert.ok([...thread.roots.values()].every((open) => open.sim.alive), `${ctx}: a closed root can still hold back a font`);
      if (exp.then !== undefined) assert.equal(next?.status ?? null, exp.then, `${ctx}: admitted before the next entry`);
      if (exp.message !== undefined) {
        const message = overTheWire(res.message);
        if (message.event_kind === C.EV_RESIZE) {
          const seq = BigInt(message.event_seq);
          assert.ok(seq > (lastResizeSeq.get(root) ?? 0n), `${ctx}: event_seq must increase`);
          lastResizeSeq.set(root, seq);
        }
        for (const [field, value] of Object.entries(exp.message)) assert.equal(message[field], value, `${ctx}: ${field}`);
      }
      if (exp.font_epoch !== undefined) assert.equal(String(thread.font_epoch), exp.font_epoch, `${ctx}: font_epoch`);
      if (exp.resize_epochs !== undefined) {
        assert.deepEqual(Array.from(sims.values(), (s) => String(s.resize_epoch)), exp.resize_epochs, `${ctx}: resize_epochs`);
      }
      if (exp.measured !== undefined) assert.equal(sim.measured, exp.measured, `${ctx}: measured`);
      if (exp.settle_required !== undefined) assert.equal(sim.settle_required, exp.settle_required, `${ctx}: settle_required`);
      assert.equal(res.status, exp.status, `${ctx}: status mismatch (got ${describe(res)})`);
      if (exp.error_code !== undefined) assert.equal(res.error_code, exp.error_code, `${ctx}: error_code`);
      if (exp.error_name !== undefined) assert.equal(res.error_name, exp.error_name, `${ctx}: error_name`);
      if (exp.failed_op_index !== undefined) assert.equal(res.failed_op_index, exp.failed_op_index, `${ctx}: failed_op_index`);
      if (exp.requires_resync !== undefined) assert.equal(res.requires_resync, exp.requires_resync, `${ctx}: requires_resync`);
      if (exp.rejected_commit_seq !== undefined) {
        const rejectedSeq = res.ctrl_kind === C.CTRL_COMMIT_REJECTED ? res.commit_seq : null;
        assert.equal(rejectedSeq, exp.rejected_commit_seq, `${ctx}: sequence named by CTRL_COMMIT_REJECTED`);
      }
      if (exp.chunk !== undefined) assert.deepEqual([res.chunk_index, res.chunk_count], exp.chunk, `${ctx}: chunk index and count`);
      if (exp.root_closed !== undefined) {
        assert.equal(res.root_closed, exp.root_closed, `${ctx}: root_closed`);
        assert.equal(sim.alive, !exp.root_closed, `${ctx}: alive`);
      }
      if (exp.pending_measures !== undefined) {
        assert.deepEqual(Array.from(sim.active_measures.keys(), String), exp.pending_measures, `${ctx}: pending_measures`);
      }
      if (exp.no_control_reply) {
        assert.equal(res.ctrl_kind, undefined, `${ctx}: unexpected control reply`);
        assert.equal(sim.requires_resync, false, `${ctx}: live root needs resync`);
      }
      if (exp.released_node_count !== undefined) assert.equal(res.released_node_count, exp.released_node_count, `${ctx}: released_node_count`);
      if (exp.measure_status !== undefined) assert.equal(res.measure_status, exp.measure_status, `${ctx}: measure_status`);
      if (exp.waiting_for_commit !== undefined) assert.equal(Boolean(res.waiting_for_commit), exp.waiting_for_commit, `${ctx}: waiting_for_commit`);
      if (exp.cancelled_requests !== undefined) assert.deepEqual(res.cancelled_requests, exp.cancelled_requests, `${ctx}: cancelled_requests`);
      if (exp.preserved_retired_slots !== undefined) assert.deepEqual(res.preserved_retired_slots, exp.preserved_retired_slots, `${ctx}: preserved_retired_slots`);
      if (exp.structural_epoch !== undefined) assert.equal(res.structural_epoch, exp.structural_epoch, `${ctx}: structural_epoch`);
      if (exp.presented_frames !== undefined) assert.deepEqual(sim.presented_frames, exp.presented_frames, `${ctx}: presented_frames`);
      if (exp.resolved_measures !== undefined) {
        const simplified = (res.resolved_measures ?? []).map(({ request_id, measure_status }) => ({ request_id, measure_status }));
        assert.deepEqual(simplified, exp.resolved_measures, `${ctx}: resolved_measures`);
      }
      if (exp.live_node_indices !== undefined) {
        const live = Array.from(sim.nodes.keys()).sort((a, b) => a - b);
        assert.deepEqual(live, exp.live_node_indices, `${ctx}: live_node_indices`);
      }
      if (exp.node_children !== undefined) {
        const node = sim.nodes.get(exp.node_children.node_index);
        assert.ok(node, `${ctx}: node ${exp.node_children.node_index} missing`);
        assert.deepEqual(
          node.children.map((c) => c.index),
          exp.node_children.child_indices,
          `${ctx}: child order mismatch`
        );
      }
      if (exp.ack_required !== undefined) assert.equal(res.ack_required, exp.ack_required, ctx);
      if (exp.pending_acks !== undefined) assert.equal(sim.pending_event_acks.size, exp.pending_acks, ctx);
      if (exp.event_ack_count !== undefined) {
        assert.equal(sim.event_ack_count, exp.event_ack_count, `${ctx}: event_ack_count`);
      }
      if (exp.expected_tree_hash !== undefined) {
        assert.equal(sim.canonicalTreeHashHex(), exp.expected_tree_hash, `${ctx}: canonical tree hash mismatch`);
      }
      if (exp.slot_1_state !== undefined) {
        assert.equal(sim.slots.get(1)?.state, exp.slot_1_state, `${ctx}: slot_1_state`);
      }
      if (exp.staged_chunks_cleared) {
        assert.equal(sim.staged_chunks, null, `${ctx}: staged_chunks should be null`);
      }
      if (exp.snapshot_label) {
        snapshots.set(exp.snapshot_label, {
          treeHash: sim.canonicalTreeHashHex(),
          allocSnap: sim.allocatorSnapshot(),
        });
      }
      if (exp.tree_hash_equals) {
        const prev = snapshots.get(exp.tree_hash_equals);
        assert.ok(prev, `Unknown snapshot label ${exp.tree_hash_equals}`);
        assert.equal(sim.canonicalTreeHashHex(), prev.treeHash, `${ctx}: canonical tree hash mutated on rollback!`);
      }
      if (exp.allocator_snapshot_equals) {
        const prev = snapshots.get(exp.allocator_snapshot_equals);
        assert.ok(prev, `Unknown snapshot label ${exp.allocator_snapshot_equals}`);
        assert.equal(sim.allocatorSnapshot(), prev.allocSnap, `${ctx}: allocator snapshot mutated on rollback!`);
      }
    }
  }
  return doc.traces.length;
}

function verifyLaneTraces() {
  const doc = JSON.parse(fs.readFileSync(LANE_TRACES_PATH, 'utf8'));
  assert.deepEqual([doc.schema_version, doc.wire_version], [1, C.WIRE_VERSION]);
  for (const trace of doc.traces) {
    const lane = new LaneSim(trace);
    const actions = {
      mount: (key, _, label) => ({ status: 'mounted', key: lane.mount(new RootSim(label.root_id, label.root_incarnation, 1n, 1n, traceSize(1000000))) }),
      send_chunk: (key, { ops, chunk, commit_seq, frame_hex }, label) => {
        const binding = { ...label, commit_seq: BigInt(commit_seq) };
        if (frame_hex) return lane.sendChunk(key, binding, new Uint8Array(Buffer.from(frame_hex, 'hex')));
        const payload = encodeOpsPayload(ops);
        const [chunk_index, chunk_count] = chunk;
        const cut = (part) => Math.floor((payload.length * part) / chunk_count);
        return lane.sendChunk(key, binding, encodeCommitChunk({ ...binding, chunk_index, chunk_count, op_count: ops.length,
          payload: payload.slice(cut(chunk_index), cut(chunk_index + 1)) }));
      },
      abort: (key, { commit_seq }, label) => lane.abort(key, { ...label, commit_seq: BigInt(commit_seq) }),
      resync: (key, _, label) => lane.resync(key, label),
      present: (key, { resize_epoch, commit_seq, ctrl_flags }, label) =>
        lane.present(key, overTheWire({ ctrl_kind: C.CTRL_PRESENT_AUTH, ctrl_flags, ...label, resize_epoch, commit_seq })),
      measure: (key, { resize_epoch, commit_seq, request_id, node_id }, label) =>
        lane.measure(key, overTheWire({ ctrl_kind: C.CTRL_MEASURE_REQ, ...label, resize_epoch, commit_seq, request_id, node_id })),
      close: (key) => lane.close(key),
      read: (key) => ({ message: lane.read(key) }),
      step: () => lane.step(),
      size: (key, { width_milli }) => lane.resize(key, traceSize(width_milli)),
      font: (_, { dpi_scale_milli }) => lane.changeFont({ dpi_scale_milli }),
      dispatch: (key, { target_node }, { structural_epoch }) =>
        lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch, target_node }),
      close_root: (key, { close_reason }) => lane.closeRoot(key, close_reason),
    };
    const results = {
      lane: () => lane.lane.map(({ kind, key }) => `${kind} ${key}`),
      roots: () => [...lane.roots.keys()],
      free_slots: () => lane.free_slots,
      free_events: () => lane.free_events,
      last_tree_event_seq: ({ key }) => String(lane.roots.get(key).sim.last_tree_event_seq),
      presented: () => Object.fromEntries(Array.from(lane.roots, ([key, { sim }]) =>
        [key, sim.presented_frames.map((frame) => Object.values(frame).join('/'))]).filter(([, frames]) => frames.length > 0)),
    };
    trace.steps.forEach((step, index) => {
      const ctx = `${trace.id} step ${index} (${step.action})`;
      const [root_id, mounted] = (step.key ?? '').split('/');
      const label = { root_id: Number(root_id), root_incarnation: BigInt(mounted ?? 0), structural_epoch: BigInt(step.structural_epoch ?? 1) };
      const before = describe(lane);
      const res = actions[step.action](step.key, step, label);
      if (res.status === 'wait') assert.equal(describe(lane), before, `${ctx}: a call that waits changed something`);
      const { message, notice, measure_status, ...expected } = step.expect ?? {};
      for (const [name, value] of Object.entries(expected)) assert.deepEqual(results[name]?.(step) ?? res[name], value, `${ctx}: ${name}`);
      if (message === null) assert.equal(res.message, null, `${ctx}: nothing to read`);
      else if (message) {
        const { root_id: to, root_incarnation } = res.message;
        assert.deepEqual([to, String(root_incarnation)], [label.root_id, mounted], ctx);
      }
      if (message || notice) {
        const sent = overTheWire(res.message);
        for (const [field, value] of Object.entries(message ?? notice)) assert.equal(typeof value === 'string' ? String(sent[field]) : sent[field], value, `${ctx}: ${field}`);
      }
      assert.equal(lane.measure_reply?.measure_status, measure_status, `${ctx}: reply to the measure`);
      lane.measure_reply = null;
    });
  }
  return doc.traces.length;
}

// Equal states must give equal text. Raw v8.serialize bytes also depend on how V8 stores a value.
const describe = (value) => JSON.stringify(value, (_, v) => {
  if (typeof v === 'bigint') return `${v}n`;
  if (v instanceof Map) return ['Map', ...v];
  if (v instanceof Set) return ['Set', ...v];
  return ArrayBuffer.isView(v) ? ['Bytes', ...v] : v;
});

const reviveRoot = (state) => Object.assign(Object.create(RootSim.prototype), state);

// Try every sequence of at most `maxInputs` inputs and count the distinct states of [model, log].
function countStates(start, inputs, step, maxInputs, revive = reviveRoot) {
  const save = ([sim, log]) => v8.serialize([{ ...sim }, log]);
  let frontier = [{ saved: save(start), path: [] }];
  const seen = new Set([describe(start)]);
  const seenRaw = new Set();
  for (let depth = 0; depth < maxInputs && frontier.length > 0; depth++) {
    const reached = [];
    for (const { saved, path: before } of frontier) {
      let unused = null; // `step` returns false, and changes nothing, when an input is not possible.
      for (const name of inputs) {
        const [state, log] = unused ?? v8.deserialize(saved);
        const sim = revive(state);
        unused = [sim, log];
        const path = [...before, name];
        try {
          if (!step(name, sim, log)) continue;
          unused = null;
        } catch (err) {
          err.message = `after inputs [${path.join(', ')}]: ${err.message}`;
          throw err;
        }
        const after = save([sim, log]);
        const raw = after.toString('latin1');
        if (seenRaw.has(raw)) continue; // Cheap test for most repeats.
        seenRaw.add(raw);
        const key = describe([sim, log]);
        if (seen.has(key)) continue;
        seen.add(key);
        reached.push({ saved: after, path });
      }
    }
    frontier = reached;
  }
  return seen.size;
}

// Visit every state reachable in a few inputs. No measure may outlive its commit, and none may be answered twice.
function verifyMeasureCompletion() {
  const MAX_REQUESTS = 3;
  const frames = new Map();
  const frame = (kind, binding) => {
    const key = `${kind}:${binding.structural_epoch}:${binding.commit_seq}`;
    if (!frames.has(key)) {
      const payload = kind === 'whole' ? new Uint8Array(0)
        : new Uint8Array(Buffer.from(kind === 'first' ? '010200000001000000' : '01000000', 'hex'));
      const bytes = encodeCommitChunk({ ...binding, chunk_index: kind === 'last' ? 1 : 0,
        chunk_count: kind === 'whole' ? 1 : 2, op_count: kind === 'whole' ? 0 : 1, payload });
      frames.set(key, bytes);
    }
    return frames.get(key);
  };
  const at = (sim, commit_seq, structural_epoch = sim.structural_epoch) =>
    ({ root_id: 1, root_incarnation: 1n, structural_epoch, commit_seq });
  const next = (sim) => at(sim, sim.latest_applied_commit + 1n);
  const deliver = (kind) => (sim) => [next(sim), (b) => sim.applyCommitFrameBytes(frame(kind, b), b)];
  // Settled or stale attempts: skip when the sequence would be zero.
  const old = (pick, send) => (sim, log) => {
    const b = pick(sim, log);
    return b.commit_seq > 0n && b.structural_epoch > 0n ? [b, (binding) => send(sim, binding)] : null;
  };
  const settled = (sim, log) => at(sim, log.rejected ?? log.accepted);
  const lastEpoch = (sim) => at(sim, 1n, sim.structural_epoch - 1n);
  const attempts = {
    whole: deliver('whole'),
    first_chunk: deliver('first'),
    last_chunk: deliver('last'),
    unreadable: (sim) => [next(sim), (b) => sim.applyCommitFrameBytes(new Uint8Array(3), b)],
    abort: (sim) => [next(sim), (b) => sim.abortCommit(b)],
    settled_frame: old(settled, (sim, b) => sim.applyCommitFrameBytes(frame('whole', b), b)),
    settled_abort: old(settled, (sim, b) => sim.abortCommit(b)),
    old_epoch_frame: old(lastEpoch, (sim, b) => sim.applyCommitFrameBytes(frame('whole', b), b)),
    old_epoch_abort: old(lastEpoch, (sim, b) => sim.abortCommit(b)),
  };
  const measured = (log) => (log.created ? C.MEASURE_STATUS_OK : C.MEASURE_STATUS_INVALID_NODE);
  const measure = (ahead, defer_until_resize = false) => (sim, log) => {
    if (log.issued === MAX_REQUESTS) return null;
    const commit_seq = sim.latest_applied_commit + ahead;
    if (commit_seq === 0n) return null;
    const request_id = BigInt(++log.issued);
    const res = sim.requestMeasure({ root_id: 1, root_incarnation: 1n, structural_epoch: sim.structural_epoch,
      resize_epoch: sim.resize_epoch, commit_seq, request_id, node_id: { index: 2, gen: 1 }, defer_until_resize });
    const waiting = commit_seq > log.accepted;
    if (log.rejected !== null || commit_seq > log.bound) assert.equal(res.measure_status, C.MEASURE_STATUS_CLOSED);
    else if (waiting || defer_until_resize) {
      assert.deepEqual([res.status, res.request_id], ['pending', request_id.toString()]);
      log.open.set(request_id.toString(), { commit_seq, waiting });
    } else assert.equal(res.measure_status, measured(log));
    return res;
  };
  // Only the sequence after the last bound one can be bound, and only once.
  const bind = (ahead) => (sim, log) => {
    const commit_seq = log.bound + ahead;
    if (commit_seq === 0n) return null;
    const res = sim.bindCommit(at(sim, commit_seq));
    const allowed = ahead === 1n && log.rejected === null;
    assert.equal(res.status, allowed ? 'bound' : 'rejected', `binding ${commit_seq} after ${log.bound}`);
    if (allowed) log.bound = commit_seq;
    return res;
  };
  // Finishes a request, whether or not it is still open or its commit has applied.
  const finish = (pick) => (sim, log) => {
    const id = pick(log);
    if (!id) return null;
    const res = sim.dequeueMeasure(id);
    const expected = !log.open.has(id) ? 'ignored' : log.open.get(id).waiting ? 'pending' : 'replied';
    assert.equal(res.status, expected, 'only a request whose commit has applied can finish');
    if (expected === 'replied') {
      assert.equal(res.measure_status, measured(log));
      log.open.delete(id);
    }
    return res;
  };
  const others = {
    bind: bind(1n),
    bind_again: bind(0n),
    bind_past_next: bind(2n),
    measure_applied: measure(0n),
    measure_in_layout: measure(0n, true),
    measure_next: measure(1n),
    measure_after_next: measure(2n),
    finish_newest: finish((log) => log.issued > 0 && String(log.issued)),
    finish_oldest: finish((log) => [...log.open.keys()][0]),
    resize: (sim) => sim.resize({ root_id: 1, root_incarnation: 1n, event_seq: 1n,
      old_resize_epoch: sim.resize_epoch, new_resize_epoch: sim.resize_epoch + 1n }),
    resync: (sim, log) => {
      const res = sim.resync(at(sim, 0n));
      assert.equal(res.status === 'resynced', log.rejected !== null && !log.closed, 'only a failed live root resyncs');
      if (res.status !== 'resynced') return res;
      Object.assign(log, { accepted: 0n, bound: 0n, rejected: null, staged: false, created: false });
      return res;
    },
  };

  // What the next attempt must come to. The only operation creates the node that measures ask for.
  const outcome = (name, { staged, created }) => {
    if (name === 'whole') return staged ? 'rejected' : 'accepted';
    if (name === 'first_chunk') return staged ? 'rejected' : 'staged';
    return name === 'last_chunk' && staged && !created ? 'accepted' : 'rejected';
  };

  function step(name, sim, log) {
    let res;
    if (attempts[name]) {
      const sent = attempts[name](sim, log);
      if (!sent) return false;
      const [binding, send] = sent;
      const current = binding.structural_epoch === sim.structural_epoch;
      const live = current && !log.closed && log.rejected === null && binding.commit_seq > log.accepted &&
        binding.commit_seq <= log.bound;
      const before = live ? null : describe(sim);
      res = send(binding);
      if (!live) {
        assert.equal(res.ctrl_kind, undefined, 'an attempt without authority sent a control');
        assert.equal(describe(sim), before, 'an attempt without authority changed state');
      } else {
        assert.equal(res.status, outcome(name, log), 'the outcome of the attempt');
        log.staged = res.status === 'staged';
        if (!log.staged) {
          const accepted = res.status === 'accepted';
          assert.equal(res.ctrl_kind, accepted ? C.CTRL_COMMIT_ACCEPTED : C.CTRL_COMMIT_REJECTED);
          assert.equal(res.commit_seq, String(binding.commit_seq), 'the control must name the bound sequence');
          if (accepted) assert.equal(res.acked_delete_seq, res.commit_seq);
          if (name === 'last_chunk' && accepted) log.created = true;
          log[res.status] = binding.commit_seq;
          // Nothing is presented here, so a second epoch's first rejection is always a failed rebuild.
          log.closed = !accepted && binding.structural_epoch > 1n;
          assert.equal(sim.alive, !log.closed);
        }
      }
    } else {
      res = others[name](sim, log);
      if (!res) return false;
    }
    for (const { request_id, measure_status } of res.resolved_measures ?? []) {
      const { commit_seq, waiting } = log.open.get(request_id) ?? {};
      assert.ok(waiting && commit_seq === log.accepted, `commit ${log.accepted} answered request ${request_id}`);
      assert.equal(measure_status, measured(log));
      log.open.delete(request_id);
    }
    for (const id of res.cancelled_requests ?? []) assert.ok(log.open.delete(id), `request ${id} was answered twice`);
    // The log is kept from outputs alone, so a request lost inside the model also shows up here.
    assert.deepEqual(Array.from(sim.active_measures.keys(), String).sort(), [...log.open.keys()].sort());
    assert.equal(sim.last_bound_commit, log.bound, 'the last bound sequence');
    assert.equal(sim.staged_chunks !== null, log.staged, 'chunks are staged only until their attempt settles');
    if (log.rejected !== null) assert.equal(log.open.size, 0, 'a measure stayed open after a rejection');
    for (const [id, { commit_seq, waiting }] of log.open) {
      assert.ok(commit_seq <= log.bound, `request ${id} waits for a commit nobody submitted`);
      assert.ok(!waiting || commit_seq > log.accepted, `request ${id} still waits after its commit settled`);
    }
    return true;
  }

  const start = [new RootSim(1, 1n), { issued: 0, open: new Map(), bound: 0n, accepted: 0n, rejected: null, closed: false, staged: false, created: false }];
  return countStates(start, [...Object.keys(attempts), ...Object.keys(others)], step, 7);
}

// Compare the model with a separate record of the rebuild rules after every input.
// `want.phase` is 'running', 'failed' (needs a resync), 'rebuilding' (no new frame yet) or 'closed'.
function verifyRecovery() {
  const MAX_INPUTS = 7;
  const LAST = 2n ** 64n - 1n;
  const root = { root_id: 1, root_incarnation: 1n };
  const child = { index: 2, gen: 1 };
  const last = { index: 1, gen: 0xffffffff };
  const bodies = {
    empty: [],
    build: [
      { opcode: C.OP_CREATE_NODE, node_id: child, node_kind: C.NODE_KIND_VIEW },
      { opcode: C.OP_SET_EVENT_MASK, node_id: child, prevent_default_mask: C.EVENT_MASK_KEY_DOWN },
    ],
    // Uses up the last generation of slot 1.
    retire: [
      { opcode: C.OP_CREATE_NODE, node_id: last, node_kind: C.NODE_KIND_VIEW },
      { opcode: C.OP_DELETE_SUBTREE, node_id: last },
    ],
  };
  const frames = new Map();
  const frame = (name, structural_epoch, commit_seq) => {
    const key = `${name}:${structural_epoch}:${commit_seq}`;
    if (!frames.has(key)) {
      const header = { ...root, structural_epoch, commit_seq };
      frames.set(key, name === 'unreadable' ? new Uint8Array(3)
        : name === 'chunk' ? encodeCommitChunk({ ...header, chunk_index: 0, chunk_count: 2, op_count: 1, payload: new Uint8Array(1) })
        : encodeCommitBatch(header, bodies[name]));
    }
    return frames.get(key);
  };

  // The error this commit must report, or 0.
  function commitError(name, want) {
    if (name === 'abort' || name === 'unreadable') return C.ERR_TRUNCATED;
    if (want.staged) return name === 'chunk' ? C.ERR_DUPLICATE_CHUNK : C.ERR_CHUNK_HEADER_MISMATCH;
    if (name === 'build' && want.child) return C.ERR_NODE_ALREADY_EXISTS;
    if (name === 'retire' && want.slot1 === 'retired') return C.ERR_SLOT_RETIRED;
    if (name === 'retire' && want.slot1 === 'unused') return C.ERR_GENERATION_MISMATCH;
    return 0;
  }
  const isClosed = (want) => want.phase === 'closed';
  function closeWant(want) {
    Object.assign(want, { phase: 'closed', staged: false, child: false, acks: 0, slot1: 'unused' });
  }
  function expectExhausted(res, want) {
    assert.equal(res.status, 'closed', 'a counter past its last value must close the root');
    assert.equal(res.error_code, C.ERR_COUNTER_EXHAUSTED);
    closeWant(want);
  }

  const commit = (name) => (sim, want) => {
    const commit_seq = want.applied + 1n;
    const binding = { ...root, structural_epoch: want.epoch, commit_seq };
    const active = want.phase === 'running' || want.phase === 'rebuilding';
    if (active && want.bound < commit_seq) {
      const bound = sim.bindCommit(binding);
      if (want.applied === LAST) return expectExhausted(bound, want);
      assert.equal(bound.status, 'bound');
      want.bound = commit_seq;
    }
    if (commit_seq > LAST) return;
    const res = name === 'abort' ? sim.abortCommit(binding)
      : sim.applyCommitFrameBytes(frame(name, want.epoch, commit_seq), binding);
    if (!active) {
      assert.equal(res.ctrl_kind, undefined, 'a commit without authority sent a control');
      return;
    }
    const code = commitError(name, want);
    if (code !== 0) {
      assert.equal(res.ctrl_kind, C.CTRL_COMMIT_REJECTED);
      assert.equal(res.error_code, code, 'a rejection must report its own error');
      assert.equal(res.commit_seq, String(commit_seq));
      assert.equal(res.root_closed, want.phase === 'rebuilding', 'only a rejection during a rebuild closes the root');
      want.staged = false;
      if (want.phase === 'rebuilding') closeWant(want);
      else want.phase = 'failed';
    } else if (name === 'chunk') {
      assert.equal(res.status, 'staged');
      want.staged = true;
    } else {
      assert.equal(res.status, 'accepted');
      want.applied = commit_seq;
      if (name === 'build') want.child = true;
      if (name === 'retire') want.slot1 = 'retired';
    }
  };
  const label = (want) => ({ ...root, structural_epoch: want.epoch });
  // A decoded frame holds its 64-bit numbers as text.
  const decoded = (frame) => Object.fromEntries(Object.entries(frame).map(([key, v]) => [key, typeof v === 'bigint' ? String(v) : v]));
  const event = (want, extra) => decoded({ ...label(want), event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN,
    event_seq: want.event + 1n, target_node: want.child ? child : { index: 0, gen: 0 }, ...extra });
  const eventBarrier = (want) => isClosed(want) ? C.ERR_ROOT_CLOSED
    : want.phase === 'running' ? 0 : C.ERR_RESYNC_REQUIRED;

  const inputs = {
    empty: commit('empty'),
    build: commit('build'),
    retire: commit('retire'),
    chunk: commit('chunk'),
    unreadable: commit('unreadable'),
    abort: commit('abort'),
    present: (sim, want) => {
      const res = sim.authorizePresent({ ...label(want), resize_epoch: want.resize, commit_seq: want.applied });
      const frameId = `${want.epoch}/${want.resize}/${want.applied}`;
      if (isClosed(want)) assert.equal(res.error_code, C.ERR_ROOT_CLOSED);
      else if (want.phase === 'failed') assert.equal(res.error_code, C.ERR_RESYNC_REQUIRED);
      else if (want.applied === 0n || want.frame === frameId) assert.equal(res.error_code, C.ERR_STALE_PRESENT_AUTH);
      else {
        assert.equal(res.status, 'authorized', 'any applied commit, even an empty one, can be presented');
        want.frame = frameId;
        want.phase = 'running';
      }
    },
    event: (sim, want) => {
      const res = sim.dispatchTreeEvent(event(want));
      const refusal = eventBarrier(want);
      if (refusal !== 0) assert.equal(res.error_code, refusal, 'tree events wait for the first new frame');
      else if (want.event === LAST - 1n) expectExhausted(res, want); // The last one is for the close.
      else {
        assert.equal(res.status, 'delivered');
        want.event += 1n;
        if (want.child) want.acks += 1;
      }
    },
    resize: (sim, want) => {
      const res = sim.resize({ ...root, event_seq: String(want.event + 1n), old_resize_epoch: want.resize, new_resize_epoch: want.resize + 1n });
      if (isClosed(want)) assert.equal(res.error_code, C.ERR_ROOT_CLOSED);
      else if (want.resize === LAST || want.event === LAST - 1n) expectExhausted(res, want);
      else {
        assert.equal(res.status, 'resized', 'a resize works during recovery');
        want.resize += 1n;
      }
    },
    resync: (sim, want) => {
      const res = sim.resync(label(want));
      if (want.phase !== 'failed') assert.equal(res.status, 'ignored', 'a resync that is not needed does nothing');
      else if (want.epoch === LAST) expectExhausted(res, want);
      else {
        assert.equal(res.status, 'resynced');
        Object.assign(want, { phase: 'rebuilding', epoch: want.epoch + 1n, applied: 0n, bound: 0n, child: false, acks: 0,
          slot1: want.slot1 === 'retired' ? 'retired' : 'unused' });
      }
    },
    close: (sim, want) => {
      const res = sim.close(root);
      if (isClosed(want)) assert.equal(res.error_code, C.ERR_ROOT_CLOSED);
      else {
        assert.equal(res.status, 'closed', 'a close works during recovery');
        closeWant(want);
      }
    },
  };

  const observe = (sim) => ({
    alive: sim.alive,
    needs_resync: sim.alive && sim.requires_resync,
    epoch: sim.structural_epoch, resize: sim.resize_epoch, event: sim.last_tree_event_seq,
    applied: sim.latest_applied_commit, bound: sim.last_bound_commit, acked: sim.acked_delete_seq,
    staged: sim.staged_chunks !== null,
    nodes: [...sim.nodes.keys()], acks: sim.pending_event_acks.size,
    highest_slot: sim.high_water_index,
    retired: [...sim.slots.values()].filter((slot) => slot.state === C.SLOT_STATE_RETIRED).map((slot) => slot.index),
    frame: sim.presented_frames.map((f) => `${f.structural_epoch}/${f.resize_epoch}/${f.commit_seq}`).at(-1) ?? null,
  });
  const predict = (want) => ({
    alive: !isClosed(want),
    needs_resync: want.phase === 'failed',
    epoch: want.epoch, resize: want.resize, event: want.event,
    applied: want.applied, bound: want.bound, acked: want.applied,
    staged: want.staged,
    nodes: want.child ? [2] : [], acks: want.acks,
    highest_slot: want.child ? 2 : want.slot1 === 'unused' ? 0 : 1,
    retired: want.slot1 === 'retired' ? [1] : [],
    frame: want.frame,
  });

  // Requests with a wrong or old label change nothing, whatever state the root is in.
  // Where the next commit, size or event would be past its last value, a refused one still leaves the root open.
  const probed = new Set();
  function probe(sim, want) {
    const before = describe(sim);
    const state = before + describe(want);
    if (probed.has(state)) return;
    probed.add(state);
    // `wrongs` is in the order the root checks them. With two mistakes, the first one decides.
    const refused = (send, wrongs, rule) => wrongs.forEach(([wrong, code], i) => {
      for (const [later] of wrongs.slice(i)) {
        const res = send({ ...later, ...wrong });
        assert.deepEqual([res.status, res.error_code], ['rejected', isClosed(want) ? C.ERR_ROOT_CLOSED : code], rule);
      }
    });
    const failed = want.phase === 'failed';
    const all = (code, wrongs) => wrongs.map((wrong) => [wrong, code]);
    const unlessFailed = (wrongs) => failed ? all(C.ERR_RESYNC_REQUIRED, [{}, ...wrongs.map(([wrong]) => wrong)]) : wrongs;
    const beforeLast = (value, wrongs) => value < LAST ? wrongs : [];
    const wrongMount = [[{ root_id: 2 }, C.ERR_ROOT_MISMATCH], [{ root_incarnation: 2n }, C.ERR_STALE_INCARNATION]];
    const wrongEpoch = all(C.ERR_STALE_STRUCTURAL_EPOCH,
      [{ structural_epoch: want.epoch - 1n }, ...beforeLast(want.epoch, [{ structural_epoch: want.epoch + 1n }])]);

    for (const [wrong] of [...wrongMount, ...wrongEpoch]) {
      assert.equal(sim.resync({ ...label(want), ...wrong }).status, 'ignored', 'a resync must name the current root, mount and epoch');
    }
    refused((wrong) => sim.close({ ...root, ...wrong }), wrongMount, 'a close must name the current root and mount');

    refused((wrong) => sim.authorizePresent({ ...label(want), resize_epoch: want.resize, commit_seq: want.applied, ...wrong }),
      [...wrongMount, ...unlessFailed([...wrongEpoch,
        ...all(C.ERR_COMMIT_NOT_APPLIED, beforeLast(want.applied, [{ commit_seq: want.applied + 1n }])),
        ...all(C.ERR_STALE_PRESENT_AUTH, [...beforeLast(want.resize, [{ resize_epoch: want.resize + 1n }]),
          ...(want.applied > 0n ? [{ commit_seq: want.applied - 1n }] : [])])])],
      'a presentation must name the current mount, epochs and commit');

    const nextCommit = want.bound + 1n;
    refused((wrong) => sim.bindCommit({ ...label(want), commit_seq: nextCommit, ...wrong }),
      [...wrongMount, ...wrongEpoch, ...unlessFailed([[{ commit_seq: want.applied }, C.ERR_DUPLICATE_COMMIT_SEQ],
        ...all(C.ERR_COMMIT_SEQ_GAP, nextCommit <= LAST ? [{ commit_seq: nextCommit + 1n }, { commit_seq: LAST + 1n }] : [])])],
      'a commit must be the next one of the current epoch');

    const size = want.resize;
    refused((wrong) => sim.resize({ ...root, event_seq: String(LAST), old_resize_epoch: size, new_resize_epoch: size + 1n, ...wrong }),
      [...wrongMount, ...all(C.ERR_INVALID_HEADER_FIELD, [[size, size], [size - 1n, size], [size - 1n, size + 1n],
        ...beforeLast(size, [[size, size + 2n], [size, LAST + 1n], [LAST, LAST + 1n]])]
        .map(([old_resize_epoch, new_resize_epoch]) => ({ old_resize_epoch, new_resize_epoch })))],
      'a resize must continue from the current size of the current root');

    const barrier = eventBarrier(want);
    const missing = { index: 3, gen: 1 };
    const stale = want.child ? [{ ...child, gen: 2 }] : [];
    const related = (related_node) => ({ event_kind: C.EV_FOCUS, focus_kind: C.FOCUS_GAINED, related_node });
    const wrongEvents = [...wrongEpoch, [{ event_seq: want.event }, C.ERR_STALE_EVENT],
      [{ target_node: missing }, C.ERR_NODE_NOT_FOUND], ...all(C.ERR_GENERATION_MISMATCH, stale.map((target_node) => ({ target_node }))),
      [related(missing), C.ERR_NODE_NOT_FOUND], ...all(C.ERR_GENERATION_MISMATCH, stale.map(related))];
    for (const event_seq of [want.event + 1n, LAST]) {
      refused((wrong) => sim.dispatchTreeEvent(event(want, { event_seq, ...wrong })),
        [...wrongMount, ...wrongEvents.map(([wrong, code]) => [wrong, barrier || code])],
        'a tree event must name the current mount and epoch, a new sequence and live nodes');
    }
    assert.equal(describe(sim), before, 'a request with an old or wrong label changed state');
  }

  function step(name, sim, want) {
    const before = describe(sim);
    const wasClosed = isClosed(want);
    const wasFailed = want.phase === 'failed';
    inputs[name](sim, want);
    assert.deepEqual(observe(sim), predict(want));
    if (wasClosed || (wasFailed && !['resync', 'resize', 'close'].includes(name)) || (name === 'resync' && !wasFailed)) {
      assert.equal(describe(sim), before, 'an input without effect changed state');
    }
    probe(sim, want);
    return true;
  }

  const begin = (epoch, resize, applied, eventSeq) => {
    const sim = new RootSim(1, 1n, epoch, resize);
    sim.preAdvanceSlot(1, 0xfffffffe);
    sim.latest_applied_commit = sim.last_bound_commit = sim.acked_delete_seq = applied;
    sim.last_tree_event_seq = eventSeq;
    return [sim, { phase: 'running', epoch, resize, applied, bound: applied, event: eventSeq,
      staged: false, child: false, acks: 0, slot1: 'last_generation_left', frame: null }];
  };
  // Start once from a new root and once with one value left in every counter.
  return [begin(1n, 1n, 0n, 0n), begin(LAST - 1n, LAST - 1n, LAST - 1n, LAST - 2n)]
    .map((start) => countStates(start, Object.keys(inputs), step, MAX_INPUTS));
}

// Ways for the bridge to break one of its own resizing rules, and what each must cause.
const OLD_LAYOUT = /measured at an old size or font/;
const NOT_PRESENTED = /newest state was never presented/;
const BRIDGE_MISTAKES = {
  presents_before_measuring: OLD_LAYOUT,
  skips_measuring_after_show: OLD_LAYOUT,
  skips_measuring_after_rebuild: OLD_LAYOUT,
  skips_measuring_at_an_unchanged_size: OLD_LAYOUT,
  skips_present_after_commit: NOT_PRESENTED,
  skips_present_after_resize: NOT_PRESENTED,
  skips_present_after_measuring: NOT_PRESENTED,
  omits_flag_after_correction: NOT_PRESENTED,
  omits_flag_without_components: NOT_PRESENTED,
  keeps_unmounted_component: NOT_PRESENTED,
};

// One JavaScript thread with a bridge that follows scheduler-boundary.md, the ordered lane and the host.
// Each root has a node that can be hidden and, inside it, at most one component that measures.
// The host may take a size, a font or a lane entry at any point, including while JavaScript waits
// for a measure. `log.left` limits the inputs from outside. Everything they cause then runs to the end.
function resizingModel(rootIds, mistake) {
  const box = { index: 1, gen: 1 };
  const frames = new Map();
  const frame = (header, ops) => {
    const key = describe([header, ops]);
    if (!frames.has(key)) frames.set(key, encodeCommitBatch(header, ops));
    return frames.get(key);
  };
  const same = (a, b) => describe(a) === describe(b);

  // --- Bridge ---
  const label = (id, js) => ({ root_id: id, root_incarnation: 1n, structural_epoch: js.epoch });
  const epochs = (js) => `${js.epoch}/${js.resize}`;
  const registered = (js) => js.component !== null && !js.hidden || js.forgotten;
  const canTakeLayout = (root) => !root.unread && (root.failed || !root.settle);
  const settled = (js) => !registered(js) || js.ran === epochs(js);
  const insert = (parent, child) => ({ opcode: C.OP_INSERT_BEFORE, parent, child, before_sibling: { index: 0, gen: 0 } });
  const create = (node_id, initial_flags = 0) =>
    ({ opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_VIEW, initial_flags });

  function commit(log, id, js, ops, fails = false) {
    js.seq += 1n;
    const { version, hidden, component, layout } = js;
    log.lane.push({ kind: 'commit', id, epoch: js.epoch, seq: js.seq, ops, fails,
      content: { version, hidden, component: component !== null, layout } });
  }
  function askToPresent(log, id, js, corrected = false) {
    if (!settled(js)) return;
    const omitted = (mistake === 'omits_flag_after_correction' && corrected) ||
      (mistake === 'omits_flag_without_components' && !registered(js));
    const [, second] = log.lane.filter((entry) => entry.kind === 'present' && entry.id === id);
    log.lane = log.lane.filter((entry) => entry !== second); // As in §9.7.
    log.lane.push({ kind: 'present', id, epoch: js.epoch, resize: js.resize, seq: js.seq,
      flags: omitted ? 0 : C.PRESENT_FLAG_NO_CORRECTION_NEEDED });
  }
  function measure(log, id, js, node_id, oneOff) {
    log.lane.push({ kind: 'measure', id, epoch: js.epoch, resize: js.resize, seq: js.seq, node_id });
    log.waiting = { id, oneOff }; // JavaScript stops here until the reply.
  }
  function settle(log, id, js) {
    if (settled(js)) askToPresent(log, id, js);
    else measure(log, id, js, js.component ?? js.forgotten, false);
  }
  function resume(log, layout) {
    const { id, oneOff } = log.waiting;
    const js = log.roots[id];
    log.waiting = null;
    if (oneOff || !layout) return; // A closed measure runs again after the resize event or the rebuild.
    js.ran = epochs(js);
    const corrected = !same(layout, js.layout);
    if (corrected) {
      js.layout = layout;
      commit(log, id, js, []);
    } else if (mistake === 'skips_present_after_measuring') return;
    askToPresent(log, id, js, corrected);
  }
  function rebuild(log, id, js, fails) {
    log.lane.push({ kind: 'resync', id, epoch: js.epoch });
    Object.assign(js, { epoch: js.epoch + 1n, seq: 0n, ran: null, gen: 1 });
    const ops = [create(box, js.hidden ? C.NODE_FLAG_HIDDEN : 0), insert({ index: 0, gen: 0 }, box)];
    if (js.component) {
      js.component = { index: 2, gen: 1 };
      ops.push(create(js.component), insert(box, js.component));
    } else js.gen = 0;
    commit(log, id, js, ops, fails);
    if (mistake === 'skips_measuring_after_rebuild') js.ran = epochs(js);
    settle(log, id, js);
  }
  function readMessage(thread, log, id) {
    const js = log.roots[id];
    const font_epoch = thread.font_epoch; // This read may let a waiting font in.
    const { message } = thread.read(id);
    if (message.ctrl_kind === C.CTRL_FONT_EPOCH) {
      assert.equal(message.font_epoch, log.js_font + 1n, 'a font epoch was skipped');
      log.js_font = message.font_epoch;
      return;
    }
    assert.equal(message.old_resize_epoch, js.resize, 'a resize epoch was skipped');
    js.resize = message.new_resize_epoch;
    js.unread = false;
    js.may_repeat = Math.min(js.may_repeat + 1, 2); // Each request that waits may repeat a frame.
    const unchanged = js.width === message.width_milli;
    js.width = message.width_milli;
    assert.equal(log.js_font, font_epoch, 'a resize event was read before its font notice');
    if (mistake === 'presents_before_measuring') {
      js.ran = epochs(js);
      askToPresent(log, id, js);
      js.ran = null;
    }
    if (mistake === 'skips_measuring_at_an_unchanged_size' && unchanged) js.ran = epochs(js);
    if (mistake === 'skips_present_after_resize' && !registered(js)) return;
    settle(log, id, js);
  }

  // --- Inputs from outside. Those in `react` need an idle JavaScript thread. ---
  const react = {
    update: (log, id, js) => {
      js.version += 1;
      commit(log, id, js, []);
      if (mistake !== 'skips_present_after_commit') askToPresent(log, id, js);
    },
    toggle_hidden: (log, id, js) => {
      js.hidden = !js.hidden;
      js.ran = null;
      commit(log, id, js, [{ opcode: C.OP_SET_HIDDEN, node_id: box, hidden: js.hidden }]);
      if (mistake === 'skips_measuring_after_show') js.ran = epochs(js);
      settle(log, id, js);
    },
    toggle_component: (log, id, js) => {
      const node = js.component;
      if (node && mistake === 'keeps_unmounted_component') js.forgotten = node;
      js.component = node ? null : { index: 2, gen: js.gen += 1 };
      js.ran = js.layout = null;
      commit(log, id, js, node ? [{ opcode: C.OP_DELETE_SUBTREE, node_id: node }] : [create(js.component), insert(box, js.component)]);
      settle(log, id, js);
    },
    measure_once: (log, id, js) => measure(log, id, js, box, true),
    failing_update: (log, id, js) => {
      js.version += 1;
      commit(log, id, js, [], true);
      askToPresent(log, id, js);
    },
  };
  const outside = {
    size: (thread, log, id) => {
      const root = log.roots[id];
      root.newest_width += 1;
      const expected = root.unread ? 'replaced' : log.font_waits || !canTakeLayout(root) ? 'held' : 'resized';
      assert.equal(thread.resize(id, traceSize(root.newest_width)).status, expected);
    },
    font: (thread, log) => {
      log.font_waits = true;
      thread.changeFont({ dpi_scale_milli: ++log.newest_font });
    },
    close: (thread, log, id) => {
      thread.roots.get(id).sim.close({ root_id: id, root_incarnation: 1n });
      log.roots[id].message = 'closed';
      thread.afterEntry(id);
    },
  };

  // --- Host: handles the first lane entry. A measure takes two steps, so other inputs can come between. ---
  const handle = {
    commit: (sim, root, entry) => {
      const header = { ...label(entry.id, entry), commit_seq: entry.seq };
      const active = sim.alive && !sim.requires_resync && entry.epoch === sim.structural_epoch;
      sim.bindCommit(header);
      const res = entry.fails ? sim.abortCommit(header) : sim.applyCommitFrameBytes(frame(header, entry.ops), header);
      if (res.status === 'accepted') {
        const { hidden } = entry.content;
        if (root.applied?.hidden && !hidden && root.measured && root.applied_epoch === entry.epoch) root.settle = true;
        Object.assign(root, { applied: entry.content, applied_epoch: entry.epoch });
      } else if (active) {
        assert.equal(entry.fails, true, `a valid commit was rejected with ${res.error_name}`);
        root.message = res.root_closed ? 'closed' : 'rejected';
        root.failed = true;
      }
      return res;
    },
    resync: (sim, root, entry) => {
      const res = sim.resync(label(entry.id, entry));
      if (res.status === 'resynced') Object.assign(root, { failed: false, settle: root.measured });
      return res;
    },
    measure: (sim, root, entry) => {
      if (sim.alive) {
        root.measured = true;
        const current = entry.epoch === sim.structural_epoch;
        if (current && entry.resize < sim.resize_epoch && root.presented !== `${entry.epoch}/${sim.resize_epoch}`) root.settle = true;
      }
      return sim.requestMeasure({ ...label(entry.id, entry), resize_epoch: entry.resize, commit_seq: entry.seq,
        request_id: 1n, node_id: entry.node_id, defer_until_resize: true });
    },
    present: (sim, root, entry, thread, log) => {
      const res = sim.authorizePresent({ ...label(entry.id, entry), resize_epoch: entry.resize, commit_seq: entry.seq, ctrl_flags: entry.flags });
      const oldSize = sim.alive && entry.resize !== sim.resize_epoch;
      if (res.status !== 'authorized') {
        const wanted = !root.measured && !root.failed && entry.epoch === sim.structural_epoch && entry.seq === sim.latest_applied_commit &&
          root.presented !== epochs(entry);
        assert.ok(!wanted, 'a root that never measured was refused a frame');
        return res;
      }
      assert.ok(!oldSize || !root.measured, 'a measured root presented an old request');
      const drawn = { width: sim.viewport.width_milli, font: thread.font_epoch };
      const { applied } = root;
      if (applied.component && !applied.hidden) assert.ok(same(applied.layout, drawn), 'a frame was measured at an old size or font');
      const drawing = `${epochs({ ...entry, resize: drawn.width })}/${entry.seq}/${drawn.font}`;
      if (drawing === root.drawing) {
        assert.ok(root.may_repeat > 0, 'more than one frame was repeated for a resize event');
        root.may_repeat -= 1;
      }
      Object.assign(root, { drawing, settle: false, presented: epochs(entry), frame: { ...applied, ...drawn, font: log.font } });
      return res;
    },
  };
  function runHost(thread, log) {
    const entry = log.lane[0];
    const root = log.roots[entry.id];
    const sim = thread.roots.get(entry.id)?.sim;
    if (!sim) {
      log.lane.shift(); // The root closed, so nothing in the lane can reach it.
      if (entry.kind === 'measure') resume(log, null);
      return;
    }
    let res;
    if (entry.started) {
      const layout = { width: sim.viewport.width_milli, font: thread.font_epoch };
      res = sim.dequeueMeasure(1n);
      log.lane.shift();
      resume(log, res.measure_status === C.MEASURE_STATUS_OK ? layout : null);
    } else {
      res = handle[entry.kind](sim, root, entry, thread, log);
      if (res.status === 'pending') {
        entry.started = true;
        return;
      }
      log.lane.shift();
      if (entry.kind === 'measure') resume(log, null);
    }
    thread.afterEntry(entry.id);
  }

  // --- Checks after every step ---
  function checkAdmissions(thread, log, before) {
    const fontChanged = thread.font_epoch !== before.font_epoch;
    const open = Array.from(thread.roots.keys(), (id) => log.roots[id]);
    if (log.font_waits) for (const root of open) root.font_ready ||= canTakeLayout(root);
    if (fontChanged) {
      log.font_waits = false;
      assert.ok(open.every((root) => root.font_ready), 'a font changed before every root could take it');
      assert.equal(thread.font_epoch, before.font_epoch + 1n);
      assert.equal(before.measuring && !before.finished(), false, 'a font changed in the middle of a measure');
      log.font = thread.unread_font.dpi_scale_milli; // Each font in this check has its own scale.
    }
    for (const [id, { sim }] of thread.roots) {
      const root = log.roots[id];
      const steps = sim.resize_epoch - before.resize.get(id);
      if (fontChanged) assert.equal(steps >= 1n, true, 'a font changed without a new resize epoch');
      assert.ok(steps <= 1n, 'one step gave a root two resize epochs');
      if (steps === 0n) continue;
      assert.ok(!log.font_waits, 'a root got a new size while a font was waiting');
      if (!fontChanged) assert.ok(canTakeLayout(root), 'a root got a new size before it could take it');
      Object.assign(root, { settle: root.measured, unread: true, font_ready: false });
    }
  }
  function checkWaiting(thread, log) {
    let blocked = thread.unread_font !== null;
    assert.equal(thread.waiting_font !== null, log.font_waits);
    for (const [id, { sim, unread_resize, held_size }] of thread.roots) {
      const root = log.roots[id];
      assert.deepEqual([sim.measured, sim.settle_required], [root.measured, root.settle], 'the resize flags are wrong');
      assert.equal(unread_resize !== null, root.unread);
      assert.ok(!root.font_ready || !root.unread, 'a root that was ready for the font has an unread resize event');
      if (held_size) assert.ok(log.font_waits || !canTakeLayout(root), 'a size is held for no reason');
      if (!root.font_ready || sim.active_measures.size > 0) blocked = true;
      if (!root.settle || root.failed || sim.latest_applied_commit === 0n) continue;
      const unflagged = sim.authorizePresent({ ...label(id, { epoch: sim.structural_epoch }), resize_epoch: sim.resize_epoch,
        commit_seq: sim.latest_applied_commit });
      assert.equal(unflagged.error_code, C.ERR_PRESENT_SUPPRESSED, 'an unsettled frame was presented');
    }
    if (thread.waiting_font) assert.ok(blocked, 'a font is waiting for nothing');
  }
  function checkEnd(thread, log) {
    for (const [id, { held_size }] of thread.roots) {
      const { version, hidden, component, layout, newest_width, frame: seen } = log.roots[id];
      const newest = { version, hidden, component: component !== null, layout, width: newest_width, font: log.newest_font };
      assert.ok(same(seen, newest) && !held_size && !thread.waiting_font,
        `the newest state was never presented: ${describe(seen)} instead of ${describe(newest)}`);
    }
  }

  // --- One step. Returns false if the input is not possible now. ---
  function step(name, thread, log) {
    const [input, idText] = name.split(' ');
    const id = Number(idText);
    const js = log.roots[id];
    const idle = log.waiting === null;
    const canRead = idle && (thread.unread_font || thread.roots.get(id)?.unread_resize);
    const measuring = log.lane[0]?.started ? log.lane[0].id : null;
    const before = {
      font_epoch: thread.font_epoch,
      resize: new Map(Array.from(thread.roots, ([root_id, { sim }]) => [root_id, sim.resize_epoch])),
      measuring: measuring !== null,
      finished: () => input === 'host' || (input === 'close' && measuring === id),
    };
    if (input === 'host') {
      if (log.lane.length === 0) return false;
      runHost(thread, log);
    } else if (input === 'read') {
      if (!canRead || js.dead) return false;
      readMessage(thread, log, id);
    } else if (input === 'recover' || input === 'recovery_fails') {
      if (!idle || js.message === null) return false;
      if (input === 'recovery_fails') {
        if (js.message !== 'rejected' || log.left === 0) return false;
        log.left -= 1;
      }
      if (js.message === 'closed') js.dead = true;
      else rebuild(log, id, js, input === 'recovery_fails');
      js.message = null;
    } else {
      const possible = react[input] ? idle && !js.dead : input === 'font' || thread.roots.has(id);
      if (log.left === 0 || !possible) return false;
      log.left -= 1;
      if (react[input]) react[input](log, id, js);
      else outside[input](thread, log, id);
    }
    // A resize or a close answers the measure in progress.
    const first = log.lane[0];
    if (first?.started && !thread.roots.get(first.id)?.sim.active_measures.size) {
      log.lane.shift();
      resume(log, null);
    }
    checkAdmissions(thread, log, before);
    checkWaiting(thread, log);
    const roots = Object.values(log.roots);
    const unread = thread.unread_font || [...thread.roots.values()].some((root) => root.unread_resize) || roots.some((root) => root.message);
    if (log.lane.length === 0 && !unread) checkEnd(thread, log);
    return true;
  }

  // Every root shows an empty box. `inputs` then run one at a time, each to its end.
  function start(inputs, left) {
    const thread = new ThreadSim();
    const log = { left: 0, lane: [], waiting: null, font_waits: false, js_font: 1n, font: 1, newest_font: 1, roots: {} };
    const drain = () => {
      while (['host', ...rootIds.flatMap((id) => [`read ${id}`, `recover ${id}`])].some((name) => step(name, thread, log)));
    };
    for (const id of rootIds) {
      thread.mount(new RootSim(id, 1n, 1n, 1n, traceSize(1)));
      const js = { epoch: 1n, resize: 1n, seq: 0n, gen: 0, width: 1, version: 0, hidden: false, component: null,
        layout: null, ran: null, forgotten: null, message: null, dead: false };
      log.roots[id] = { ...js, newest_width: 1, measured: false, settle: false, failed: false, unread: false, font_ready: false, presented: null, drawing: null, may_repeat: 0,
        applied: null, applied_epoch: 0n, frame: null };
    }
    for (const id of rootIds) {
      commit(log, id, log.roots[id], [create(box), insert({ index: 0, gen: 0 }, box)]);
      askToPresent(log, id, log.roots[id]);
    }
    drain();
    for (const input of inputs) {
      log.left = 1;
      assert.ok(step(input, thread, log));
      drain();
    }
    log.left = left;
    return [thread, log];
  }
  return { step, start };
}

function reviveThread(state) {
  for (const root of state.roots.values()) Object.setPrototypeOf(root.sim, RootSim.prototype);
  return Object.setPrototypeOf(state, ThreadSim.prototype);
}

// JavaScript stays so far ahead of the host that two tabbed roots are never settled together.
// A font must still change after a few frames.
function verifyFontWaitIsBounded() {
  const MAX_FRAMES_BEFORE_CHANGE = 1;
  const lane = new LaneSim({ slots: 6, events: 0 });
  const roots = new Map();
  const at = ({ id, seq }) => ({ root_id: id, root_incarnation: 1n, structural_epoch: 1n, commit_seq: seq });
  function push(root, ops) {
    root.seq += 1n;
    assert.equal(lane.sendChunk(root.key, at(root), encodeCommitBatch(at(root), ops)).status, 'queued');
    lane.present(root.key, { ...at(root), resize_epoch: root.resize, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED });
  }
  function host() {
    const { kind, key } = lane.lane[0];
    const root = roots.get(key);
    const { status } = lane.step();
    if (kind === 'chunk') assert.equal(status, 'accepted');
    else root[status === 'authorized' ? 'frames' : 'refused'] += 1;
  }
  const show = (index, hidden) => ({ opcode: C.OP_SET_HIDDEN, node_id: { index, gen: 1 }, hidden });
  const switchTab = (key) => {
    const root = roots.get(key);
    root.tab = 3 - root.tab;
    push(root, [show(3 - root.tab, true), show(root.tab, false)]);
  };
  for (const id of [1, 2]) {
    const sim = new RootSim(id, 1n, 1n, 1n, traceSize(1));
    const key = lane.mount(sim);
    const root = { id, key, seq: 0n, tab: 1, resize: 1n, frames: 0, refused: 0 };
    roots.set(key, root);
    push(root, [1, 2].map((index) => ({ opcode: C.OP_CREATE_NODE, node_id: { index, gen: 1 }, node_kind: C.NODE_KIND_VIEW,
      initial_flags: index === 2 ? C.NODE_FLAG_HIDDEN : 0 })));
    while (lane.lane.length > 0) host();
    sim.requestMeasure({ ...at(root), resize_epoch: 1n, request_id: 1n, node_id: { index: 1, gen: 1 } });
  }
  // 1 or 2: that root switches tabs. h: the host handles one entry. The second line can repeat for ever.
  const run = (name) => (name === 'h' ? host() : switchTab(`${name}/1`));
  const [START, CYCLE] = ['2h2112h21', 'hhhhh12h21'];
  for (const name of START + CYCLE) run(name);
  let turns = 0;
  const next = () => {
    run(CYCLE[turns++ % CYCLE.length]);
    const { thread } = lane;
    assert.ok(!thread.waiting_font || ![...thread.roots.values()].every((root) => thread.canTakeLayout(root)), 'both roots settled together');
  };
  const frames = () => Math.max(...Array.from(roots.values(), (root) => root.frames));
  for (let change = 1n; change <= 100n; change += 1n) {
    next();
    for (const root of roots.values()) root.frames = root.refused = 0;
    assert.equal(lane.changeFont({ dpi_scale_milli: 1000 }).status, 'held', 'the font has to wait');
    while (lane.thread.waiting_font) {
      next();
      assert.ok(frames() <= MAX_FRAMES_BEFORE_CHANGE, 'a font waited for too many frames');
    }
    assert.equal(lane.thread.font_epoch, change + 1n);
    // JavaScript reads the notice, its commits and both events. Its queued requests still name the old epoch.
    for (const root of roots.values()) {
      while (lane.read(root.key));
      root.resize += 1n;
    }
    for (let i = 0; i < 2 * CYCLE.length; i++) next();
    for (const { refused } of roots.values()) assert.ok(refused <= 2, 'a font change cost a root more than two requests');
  }
}

// Searches that try every order of a few inputs from outside, with every interleaving of JavaScript, the lane and the host.
function verifyResizing() {
  const on = (id, names) => names.map((name) => `${name} ${id}`);
  const all = ['size', 'update', 'toggle_component', 'failing_update', 'recovery_fails', 'toggle_hidden', 'measure_once'];
  const explore = (rootIds, inputs, setup, left, mistake) => {
    const { step, start } = resizingModel(rootIds, mistake);
    const internal = rootIds.flatMap((id) => on(id, ['read', 'recover']));
    return countStates(start(setup, left), ['host', ...internal, ...inputs], step, Infinity, reviveThread);
  };
  const oneRoot = (setup, left, mistake) => explore([1], on(1, all), on(1, setup), left, mistake);
  // The second root starts without ever having measured. It can do so after mounting a component.
  const twoRoots = (left, mistake) => explore([1, 2], ['font', ...on(1, [...all, 'close']), ...on(2, [...all.slice(0, 5), 'close'])],
    ['toggle_component 1'], left, mistake);
  const mounted = ['toggle_component'];
  const hidden = ['toggle_component', 'toggle_hidden'];

  return {
    one: () => oneRoot(mounted, 4) + oneRoot(hidden, 3) + oneRoot([], 3),
    two: () => twoRoots(3),
    mistakes: () => {
      for (const [mistake, symptom] of Object.entries(BRIDGE_MISTAKES)) {
        assert.throws(() => {
          oneRoot(mounted, 2, mistake);
          oneRoot(hidden, 2, mistake);
          twoRoots(1, mistake);
        }, symptom, `a bridge that ${mistake} went unnoticed`);
      }
      return Object.keys(BRIDGE_MISTAKES).length;
    },
  };
}

// The lane with its limited room, and a JavaScript side that uses it as the bridge does. `log` holds what JavaScript
// knows and what the host was asked for. JavaScript makes its calls one at a time, so the host can work between any two.
// Every commit replaces the root's only node, so a node slot that is freed too early or never makes a later commit fail.
function capacityModel({ ids, slots, events, buffer_bytes, direct = false }) {
  const nil = { index: 0, gen: 0 };
  const parts = new Map();
  const keyOf = (js) => `${js.id}/${js.mount}`;
  const labelOf = (js) => ({ root_id: js.id, root_incarnation: js.mount, structural_epoch: js.epoch });
  const call = (log, js, name, ...args) => log.todo.push({ name, args: [keyOf(js), ...args] });

  function encoded(binding, ops, chunk_count) {
    const name = describe([binding, ops, chunk_count]);
    if (!parts.has(name)) {
      const payload = encodeOpsPayload(ops);
      const size = Math.ceil(payload.length / chunk_count);
      parts.set(name, Array.from({ length: chunk_count }, (_, chunk_index) => encodeCommitChunk({ ...binding, chunk_index, chunk_count,
        op_count: ops.length, payload: payload.slice(chunk_index * size, (chunk_index + 1) * size) })));
    }
    return parts.get(name);
  }

  // --- JavaScript's work ---
  const present = (log, js) => call(log, js, 'present',
    { ...labelOf(js), resize_epoch: js.resize, commit_seq: js.seq, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED });
  function commit(log, js, how) {
    const old = js.node;
    js.node = js.free.shift() ?? { index: js.high += 1, gen: 1 };
    if (js.ended) return; // The rebuild will send what is newest then.
    js.seq += 1n;
    const binding = { ...labelOf(js), commit_seq: js.seq };
    const ops = [{ opcode: C.OP_CREATE_NODE, node_id: js.node, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
      { opcode: C.OP_INSERT_BEFORE, parent: nil, child: js.node, before_sibling: nil }];
    if (old) {
      ops.push({ opcode: C.OP_DELETE_SUBTREE, node_id: old });
      js.deleted.push({ seq: js.seq, node: old });
    }
    const [first, second] = how === 'whole' ? encoded(binding, ops, 1) : encoded(binding, ops, 2);
    const fits = !second || first.length - C.COMMIT_HEADER_BYTES + second.length <= buffer_bytes;
    const error_code = how === 'damaged' ? C.ERR_BAD_MAGIC : how === 'cut_short' || !fits ? C.ERR_TRUNCATED : null;
    if (error_code) js.fails ??= { commit_seq: String(js.seq), error_code };
    call(log, js, 'sendChunk', binding, how === 'damaged' ? new Uint8Array(first.length) : first);
    if (how === 'cut_short') {
      call(log, js, 'abort', binding);
      js.ended = true;
      return;
    }
    if (how === 'in_parts') call(log, js, 'sendChunk', binding, second);
    present(log, js);
  }
  function rebuild(log, js, how) {
    call(log, js, 'resync', labelOf(js));
    Object.assign(js, { epoch: js.epoch + 1n, seq: 0n, accepted: 0n, node: null, high: 0, free: [], deleted: [], fails: null, ended: false, rejected: false });
    commit(log, js, how);
  }
  function receive(lane, log, js) {
    const { structural_epoch } = lane.roots.get(keyOf(js)).sim;
    const { unread_font } = lane.thread;
    const message = lane.read(keyOf(js));
    assert.equal(message.ctrl_kind === C.CTRL_FONT_EPOCH, unread_font !== null, 'a new font must be known before its sizes');
    if (unread_font) {
      assert.equal(message.font_epoch, log.font_epoch += 1n, 'a font notice was lost');
      return;
    }
    if (message.root_id !== undefined) assert.deepEqual([message.root_id, message.root_incarnation], [js.id, js.mount]);
    if (message.ctrl_kind) assert.equal(message.structural_epoch, js.epoch, 'a commit result from another epoch');
    if (message.ctrl_kind === C.CTRL_COMMIT_ACCEPTED) {
      js.accepted = BigInt(message.commit_seq);
      const released = js.deleted.filter(({ seq }) => seq <= js.accepted);
      js.deleted = js.deleted.slice(released.length);
      assert.equal(message.released_node_count, released.length, 'a release was lost or counted twice');
      js.free.push(...released.map(({ node: { index, gen } }) => ({ index, gen: gen + 1 })));
    } else if (message.ctrl_kind === C.CTRL_COMMIT_REJECTED) {
      const { commit_seq, error_code } = message;
      assert.deepEqual({ commit_seq, error_code }, js.fails, 'the wrong commit failed');
      assert.equal(js.accepted + 1n, BigInt(commit_seq), 'JavaScript has not heard of every applied commit');
      Object.assign(js, { fails: null, ended: true, rejected: true, last_rejection: js.epoch });
    } else if (message.event_kind === C.EV_CLOSE) {
      const byHost = log.closed_by_host.includes(keyOf(js));
      assert.equal(message.close_reason, byHost ? C.CLOSE_REASON_USER : C.CLOSE_REASON_SYSTEM_SHUTDOWN);
      assert.ok(byHost || js.last_rejection === structural_epoch, 'a root closed without the rejection that closed it');
      js.dead = true;
    } else {
      assert.ok(message.event_seq > js.event, 'an event is out of order');
      js.event = message.event_seq;
      if (message.event_kind === C.EV_KEY) log.unread[keyOf(js)] -= 1;
      else {
        assert.equal(message.old_resize_epoch, js.resize, 'a resize was lost');
        Object.assign(js, { resize: message.new_resize_epoch, width: message.width_milli });
        if (!js.ended) present(log, js);
      }
    }
  }
  function mount(lane, log, id, mounted) {
    lane.mount(new RootSim(id, mounted, 1n, 1n, traceSize(1)));
    const js = { id, mount: mounted, epoch: 1n, seq: 0n, accepted: 0n, resize: 1n, width: 1, event: 0n, node: null, high: 0, free: [], deleted: [],
      fails: null, // The first commit of this epoch that must fail.
      ended: false, // No commit of this epoch can succeed any more.
      rejected: false, // The rebuild comes next.
      last_rejection: 0n,
      dead: false };
    log.roots[id] = js;
    log.unread[keyOf(js)] = 0;
    log.newest_width[keyOf(js)] = 1;
    commit(log, js, 'whole');
  }

  // --- Inputs from outside. Those in `react` need an idle JavaScript thread. ---
  const react = {
    update: (log, js) => commit(log, js, 'whole'),
    large_update: (log, js) => commit(log, js, 'in_parts'),
    damaged_update: (log, js) => commit(log, js, 'damaged'),
    cut_short_update: (log, js) => commit(log, js, 'cut_short'),
    measure: (log, js) => call(log, js, 'measure',
      { ...labelOf(js), resize_epoch: js.resize, commit_seq: js.seq, request_id: 1n, node_id: js.node }),
    unmount: (log, js) => {
      call(log, js, 'close');
      js.dead = true;
    },
  };
  const outside = {
    font: (lane) => lane.changeFont({ dpi_scale_milli: 3000 }),
    size: (lane, log, key) => lane.resize(key, traceSize(log.newest_width[key] += 1)),
    host_close: (lane, log, key) => {
      log.closed_by_host.push(key);
      lane.closeRoot(key, C.CLOSE_REASON_USER);
    },
    event: (lane, log, key) => {
      const { structural_epoch, requires_resync, rebuilding } = lane.roots.get(key).sim;
      const expected = lane.free_events === 0 ? C.ERR_LIMIT_EXCEEDED : requires_resync || rebuilding ? C.ERR_RESYNC_REQUIRED : undefined;
      const before = describe(lane);
      const { error_code } = lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch, target_node: nil });
      assert.equal(error_code, expected);
      if (error_code) assert.equal(describe(lane), before, 'a refused event changed something');
      else log.unread[key] += 1;
    },
  };

  // --- Checks after every step ---
  function takeReply(lane, log, fontBefore) {
    if (!lane.measure_reply) return;
    const root = lane.roots.get(log.waiting);
    const js = Object.values(log.roots).find((each) => keyOf(each) === log.waiting);
    // The end of a measure can let a font change that waited for it.
    const epoch = root && root.sim.resize_epoch - (lane.thread.font_epoch - fontBefore);
    const canAnswer = root?.sim.alive && !root.sim.requires_resync && epoch === js.resize;
    assert.equal(lane.measure_reply.measure_status, canAnswer ? C.MEASURE_STATUS_OK : C.MEASURE_STATUS_CLOSED);
    lane.measure_reply = log.waiting = null;
  }
  function checkRoom(lane, log) {
    const count = (kind, key) => lane.lane.filter((entry) => entry.kind === kind && (key ?? entry.key) === entry.key).length;
    assert.equal(lane.free_slots + count('chunk'), slots, 'a transfer slot was lost');
    assert.ok(count('measure') <= 1);
    assert.equal(count('measure') === 1, log.waiting !== null, 'JavaScript waits for a reply that will not come');
    let unread = 0;
    let commitsInParts = 0;
    for (const [key, root] of lane.roots) {
      assert.ok(count('present', key) <= 2, 'a root has more than two presentation requests');
      for (const kind of ['abort', 'resync', 'close']) assert.ok(count(kind, key) <= 1, `a root has more than one ${kind}`);
      if (root.sim.staged_chunks) commitsInParts += 1;
      unread += root.events.length;
      if (root.sim.alive && !root.done) assert.equal(root.events.length, log.unread[key], 'an event was lost');
      assert.equal(lane.thread.roots.has(key), root.sim.alive, 'a closed root can still hold back a font');
    }
    assert.equal(lane.free_events + unread, events, 'room for an event was lost');
    assert.ok(commitsInParts <= 1, 'two commits are partly received');
    if (direct) assert.equal(lane.lane.length, 0, 'a browser left work for later');
  }
  const hasMessage = (lane, key) => {
    const root = lane.roots.get(key);
    return root && !root.done &&
      Boolean(lane.thread.unread_font || root.acceptance || root.rejection || root.close || root.events.length || lane.thread.roots.get(key)?.unread_resize);
  };
  // With nothing left to do, every open root shows its newest commit at its newest size and all room is free.
  function checkEnd(lane, log) {
    const open = Object.values(log.roots).filter((js) => !js.dead);
    assert.deepEqual([...lane.roots.keys()].sort(), open.map(keyOf).sort(), 'a closed root still holds its records');
    assert.deepEqual([lane.free_slots, lane.free_events], [slots, events]);
    // Without an open root nobody reads the notice, and the next font waits for that.
    if (open.length > 0) assert.deepEqual([lane.thread.waiting_font, log.font_epoch], [null, lane.thread.font_epoch], 'a font never arrived');
    for (const js of open) {
      const { sim } = lane.roots.get(keyOf(js));
      assert.deepEqual([sim.latest_presented_structural_epoch, sim.latest_presented_resize_epoch, sim.latest_presented_commit],
        [js.epoch, js.resize, js.seq], 'the newest commit was never presented');
      assert.deepEqual(sim.root_children, [js.node]);
      const width = log.newest_width[keyOf(js)];
      assert.deepEqual([sim.viewport.width_milli, js.width], [width, width], 'a size was lost');
      assert.deepEqual([js.accepted, js.deleted, js.fails], [js.seq, [], null], 'a result was lost');
    }
  }

  // JavaScript has closed the root, but some of its code may not know that yet.
  function callTooLate(lane, js) {
    const before = describe(lane);
    const binding = { ...labelOf(js), commit_seq: js.seq };
    assert.equal(lane.read(keyOf(js)), null, 'JavaScript heard from a root it has closed');
    for (const [name, ...args] of [['sendChunk', binding, new Uint8Array(1)], ['abort', binding], ['resync', labelOf(js)],
      ['present', { ...binding, resize_epoch: js.resize, ctrl_flags: 0 }], ['close']]) {
      assert.equal(lane[name](keyOf(js), ...args).status, 'closed');
    }
    assert.equal(describe(lane), before, 'a call for a closed root changed something');
  }

  // --- One step. Returns false if the input is not possible now. ---
  function step(name, lane, log) {
    const [input, idText] = name.split(' ');
    const js = log.roots[idText];
    const fontBefore = lane.thread.font_epoch;
    const idle = log.todo.length === 0 && log.waiting === null;
    if (input === 'host') {
      const { length, 0: first } = lane.lane;
      if (length === 0) return false;
      const before = first.started;
      lane.step();
      // A measure may stay for a second step. Closing a root also ends a measure further back.
      assert.ok(lane.lane.length < length || (!before && first.started), 'the host is stuck');
    } else if (input === 'call') {
      const [next] = log.todo;
      if (!next || log.waiting) return false;
      if (next.name === 'measure') [log.waiting] = next.args;
      if (lane[next.name](...next.args).status === 'wait') {
        assert.ok(!direct && lane.lane.length > 0, 'JavaScript waits for nothing');
        return false; // Nothing changed. JavaScript makes the same call again.
      }
      if (next.name === 'close') callTooLate(lane, Object.values(log.roots).find((each) => keyOf(each) === next.args[0]));
      log.todo.shift();
    } else if (input === 'read') {
      if (!idle || js.dead || js.rejected || !hasMessage(lane, keyOf(js))) return false;
      receive(lane, log, js);
    } else if (input === 'rebuild') {
      if (!idle || !js.rejected) return false;
      rebuild(log, js, 'whole');
    } else {
      const possible = { damaged_rebuild: js?.rejected, mount: js?.dead }[input] ?? (outside[input] || !js.dead && !js.rejected);
      if (log.left === 0 || !possible || (outside[input] ? input !== 'font' && !lane.isOpen(keyOf(js)) : !idle)) return false;
      log.left -= 1;
      if (outside[input]) outside[input](lane, log, js && keyOf(js));
      else if (input === 'mount') mount(lane, log, js.id, js.mount + 1n);
      else if (input === 'damaged_rebuild') rebuild(log, js, 'damaged');
      else react[input](log, js);
    }
    takeReply(lane, log, fontBefore);
    checkRoom(lane, log);
    const roots = Object.values(log.roots);
    if (lane.lane.length === 0 && log.todo.length === 0 && !roots.some((each) => each.rejected || hasMessage(lane, keyOf(each)))) checkEnd(lane, log);
    return true;
  }

  function start(left) {
    const lane = new LaneSim({ slots, events, buffer_bytes, direct });
    const log = { left: 0, todo: [], waiting: null, font_epoch: 1n, closed_by_host: [], roots: {}, unread: {}, newest_width: {} };
    for (const id of ids) mount(lane, log, id, 1n);
    while (['host', 'call', ...ids.map((id) => `read ${id}`)].some((name) => step(name, lane, log)));
    log.left = left;
    return [lane, log];
  }
  return { step, start };
}

function reviveLane(state) {
  reviveThread(state.thread);
  for (const root of state.roots.values()) Object.setPrototypeOf(root.sim, RootSim.prototype);
  return Object.setPrototypeOf(state, LaneSim.prototype);
}

// What the golden traces and the search are too small to reach.
function verifyLaneLimits() {
  const nil = { index: 0, gen: 0 };
  const view = (index) => ({ opcode: C.OP_CREATE_NODE, node_id: { index, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 });
  const label = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n };
  const open = (room, resize_epoch = 1n) => {
    const lane = new LaneSim({ slots: 4, events: 1, ...room });
    const sim = new RootSim(1, 1n, 1n, resize_epoch, traceSize(1));
    return { lane, sim, key: lane.mount(sim) };
  };
  const send = (lane, key, seq, ops) => {
    const at = { ...label, commit_seq: BigInt(seq) };
    return lane.sendChunk(key, at, encodeCommitBatch(at, ops)).status;
  };
  const closedReply = { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
  const run = (lane) => {
    while (lane.lane.length > 0) lane.step();
  };

  // JavaScript never lets the lane run empty. Frames must still appear, at most one commit per slot apart.
  for (const slots of [1, 2, 3, 8]) {
    const { lane, sim, key } = open({ slots });
    let seq = 0n;
    for (let turn = 0; turn < 200; turn++) {
      while (send(lane, key, seq + 1n, []) === 'queued') {
        seq += 1n;
        lane.present(key, { ...label, resize_epoch: 1n, commit_seq: seq, ctrl_flags: 0 });
      }
      lane.step();
    }
    const shown = sim.presented_frames.map(({ commit_seq }) => Number(commit_seq));
    assert.ok(Number(sim.latest_applied_commit) - (shown.at(-1) ?? 0) <= slots + 1, 'JavaScript kept every frame from being drawn');
    shown.reduce((last, now) => {
      assert.ok(now - last <= slots + 1, 'too many commits between two frames');
      return now;
    }, 0);
  }

  // The buffer needs room for the bytes it holds and the next whole frame.
  const payload = encodeOpsPayload([view(1)]);
  for (const [missing, results] of [[0, ['staged', 'accepted']], [1, ['staged', 'rejected']], [payload.length, ['rejected', 'ignored']]]) {
    const at = { ...label, commit_seq: 1n };
    const { lane, key } = open({ buffer_bytes: C.COMMIT_HEADER_BYTES + payload.length - missing });
    const parts = [payload.slice(0, 4), payload.slice(4)];
    parts.forEach((part, chunk_index) => lane.sendChunk(key, at, encodeCommitChunk({ ...at, chunk_index, chunk_count: 2, op_count: 1, payload: part })));
    assert.deepEqual([lane.step(), lane.step()].map(({ status }) => status), results);
    if (missing) assert.equal(lane.read(key).error_code, C.ERR_TRUNCATED);
  }

  // Release counts stop at their maximum.
  for (const [before, after] of [[0xfffffffd, 0xffffffff], [0xffffffff, 0xffffffff], [5, 7]]) {
    const { lane, key } = open();
    assert.equal(send(lane, key, 1, [view(1), { ...view(2), node_kind: C.NODE_KIND_IMAGE }, { ...view(3), node_kind: C.NODE_KIND_IMAGE }]), 'queued');
    run(lane);
    Object.assign(lane.roots.get(key).acceptance, { released_node_count: before, released_image_count: before });
    send(lane, key, 2, [2, 3].map((index) => ({ opcode: C.OP_DELETE_SUBTREE, node_id: { index, gen: 1 } })));
    run(lane);
    const { commit_seq, released_node_count, released_image_count } = overTheWire(lane.read(key));
    assert.deepEqual([commit_seq, released_node_count, released_image_count], ['2', after, after]);
  }

  // An event that waits for an acknowledgment also needs room when it is tried again.
  {
    const { lane, sim, key } = open();
    send(lane, key, 1, [view(1), { opcode: C.OP_SET_EVENT_MASK, node_id: { index: 1, gen: 1 }, capture_mask: 0,
      bubble_mask: C.EVENT_MASK_KEY_DOWN, passive_mask: 0, prevent_default_mask: C.EVENT_MASK_KEY_DOWN }]);
    run(lane);
    assert.equal(lane.read(key).ctrl_kind, C.CTRL_COMMIT_ACCEPTED);
    const press = (target_node) => lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch: 1n, target_node });
    const node = { index: 1, gen: 1 };
    const LAST = C.MAX_PENDING_EVENT_ACKS;
    for (let seq = 1; seq <= LAST; seq++) {
      assert.equal(press(node).status, 'delivered');
      assert.equal(lane.read(key).event_seq, BigInt(seq));
    }
    assert.deepEqual(lane.retry(key), { status: 'ignored' });
    assert.equal(press(node).error_code, C.ERR_LIMIT_EXCEEDED);
    assert.equal(lane.free_events, 1, 'an event that waits uses no room');
    assert.equal(lane.retry(key).error_code, C.ERR_LIMIT_EXCEEDED);
    assert.equal(sim.blocked_tree_event.event_seq, BigInt(LAST + 1));
    // The acknowledgment arrives, but another root has taken the only room.
    const other = lane.mount(new RootSim(2, 1n, 1n, 1n, traceSize(1)));
    send(lane, key, 2, [{ opcode: C.OP_EVENT_ACK, node_id: node, event_seq: 1n, event_bit: C.EVENT_MASK_KEY_DOWN, prevented: false }]);
    run(lane);
    assert.equal(lane.dispatch(other, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch: 1n, target_node: nil }).status, 'delivered');
    const before = describe(lane);
    assert.equal(lane.retry(key).error_code, C.ERR_LIMIT_EXCEEDED);
    assert.equal(describe(lane), before, 'a refused retry changed something');
    assert.equal(lane.read(other).event_kind, C.EV_KEY);
    assert.equal(lane.retry(key).status, 'delivered');
    assert.equal(lane.read(key).ctrl_kind, C.CTRL_COMMIT_ACCEPTED);
    assert.equal(lane.read(key).event_seq, BigInt(LAST + 1));
    // Once JavaScript has closed the root, the host does nothing for it but what the lane still holds.
    assert.equal(press(node).error_code, C.ERR_LIMIT_EXCEEDED);
    assert.equal(lane.close(key).status, 'queued');
    lane.resize(key, traceSize(2));
    assert.equal(lane.read(key), null, 'JavaScript heard from a root it has closed');
    send(lane, other, 1, []);
    assert.deepEqual(lane.retry(key), { status: 'ignored' });
    assert.deepEqual(press(nil), { status: 'rejected', error_code: C.ERR_ROOT_CLOSED });
    assert.deepEqual(lane.closeRoot(key, C.CLOSE_REASON_USER), { status: 'ignored' });
    assert.equal(sim.alive, true, 'the host closed a root before its place in the lane');
    run(lane);
    assert.deepEqual([lane.close(key).status, lane.closeRoot(key, C.CLOSE_REASON_USER).status, lane.retry(key).status], ['closed', 'ignored', 'ignored']);
  }

  // A root that runs out of a counter closes, and JavaScript hears it whatever the host was doing.
  const lastWord = (lane, key) => {
    const { event_kind, close_reason, event_seq } = lane.read(key);
    assert.deepEqual([event_kind, close_reason, event_seq], [C.EV_CLOSE, C.CLOSE_REASON_SYSTEM_SHUTDOWN, C.U64_MAX_SENTINEL]);
    assert.equal(lane.read(key), null);
    assert.equal(lane.roots.has(key), false);
  };
  {
    const { lane, sim, key } = open();
    sim.last_tree_event_seq = C.U64_MAX_SENTINEL - 1n;
    assert.equal(lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch: 1n, target_node: nil }).status, 'closed');
    lastWord(lane, key);
  }
  {
    const { lane, key } = open({}, C.U64_MAX_SENTINEL);
    assert.equal(lane.resize(key, traceSize(2)).status, 'closed');
    lastWord(lane, key);
  }
  {
    const { lane, sim, key } = open();
    sim.blocked_tree_event = { event_seq: C.U64_MAX_SENTINEL }; // It waits with the last sequence, and a size needs one too.
    assert.equal(lane.resize(key, traceSize(2)).status, 'closed');
    lastWord(lane, key);
  }
  {
    const { lane, sim, key } = open();
    send(lane, key, 1, [view(1), { opcode: C.OP_SET_EVENT_MASK, node_id: { index: 1, gen: 1 }, capture_mask: 0,
      bubble_mask: C.EVENT_MASK_KEY_DOWN, passive_mask: 0, prevent_default_mask: C.EVENT_MASK_KEY_DOWN }]);
    run(lane);
    lane.read(key);
    sim.last_tree_event_seq = C.U64_MAX_SENTINEL - 1n;
    for (let seq = 1n; seq <= C.MAX_PENDING_EVENT_ACKS; seq++) sim.pending_event_acks.set(seq, {});
    const press = { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch: 1n, target_node: { index: 1, gen: 1 } };
    assert.equal(lane.dispatch(key, press).error_code, C.ERR_LIMIT_EXCEEDED);
    sim.pending_event_acks.delete(1n);
    assert.equal(lane.retry(key).status, 'closed');
    lastWord(lane, key);
  }
  {
    const { lane, sim, key } = open();
    sim.last_bound_commit = sim.latest_applied_commit = C.U64_MAX_SENTINEL;
    lane.abort(key, { ...label, commit_seq: C.U64_MAX_SENTINEL + 1n });
    lane.step();
    lastWord(lane, key);
  }

  // The same root is mounted again while its last mount waits for the lane. A font reaches both mounts, and one closes for it.
  {
    const { lane, key } = open({}, C.U64_MAX_SENTINEL);
    const other = lane.mount(new RootSim(3, 1n, 1n, 1n, traceSize(1)));
    const first = { ...label, root_id: 3, commit_seq: 1n };
    lane.sendChunk(other, first, encodeCommitBatch(first, []));
    lane.close(key);
    const again = lane.mount(new RootSim(1, 2n, 1n, 1n, traceSize(1)));
    const last = lane.mount(new RootSim(2, 1n, 1n, C.U64_MAX_SENTINEL, traceSize(1)));
    lane.measure(last, { ...label, root_id: 2, resize_epoch: C.U64_MAX_SENTINEL, commit_seq: 1n, request_id: 1n, node_id: nil });
    assert.equal(lane.step().ctrl_kind, C.CTRL_COMMIT_ACCEPTED);
    assert.equal(lane.changeFont({ dpi_scale_milli: 3000 }).status, 'font_changed');
    assert.deepEqual(lane.measure_reply, closedReply);
    assert.deepEqual([other, other, other, again].map((each) => lane.read(each)).map(({ ctrl_kind, event_kind }) => ctrl_kind ?? event_kind),
      [C.CTRL_FONT_EPOCH, C.CTRL_COMMIT_ACCEPTED, C.EV_RESIZE, C.EV_RESIZE]);
    lastWord(lane, last);
    run(lane);
    assert.deepEqual([...lane.roots.keys()], [other, again]);
  }

  // A resize ends a measure that has started. A commit that still needs the rest of its parts does not hold up the measure.
  {
    const { lane, key } = open();
    const at = { ...label, commit_seq: 1n };
    lane.sendChunk(key, at, encodeCommitChunk({ ...at, chunk_index: 0, chunk_count: 2, op_count: 1, payload: new Uint8Array(4) }));
    lane.measure(key, { ...label, resize_epoch: 1n, commit_seq: 1n, request_id: 1n, node_id: nil });
    run(lane);
    assert.deepEqual(lane.measure_reply, closedReply);
    lane.close(key);
    lane.measure_reply = null;
    assert.deepEqual([lane.measure(key, {}), lane.measure_reply], [{ status: 'closed' }, closedReply]);
  }
  {
    const { lane, key } = open();
    send(lane, key, 1, [view(1)]);
    lane.measure(key, { ...label, resize_epoch: 1n, commit_seq: 1n, request_id: 1n, node_id: { index: 1, gen: 1 } });
    lane.step();
    assert.deepEqual([lane.step().status, lane.lane.length, lane.measure_reply], ['pending', 1, null]);
    lane.resize(key, traceSize(2));
    assert.deepEqual([lane.lane.length, lane.measure_reply], [0, closedReply]);
    assert.deepEqual(lane.step(), { status: 'idle' });
  }
}

// Every order of a few inputs, with every interleaving of JavaScript's calls and the host's steps.
function verifyCapacity() {
  const explore = (ids, room, left) => {
    const { step, start } = capacityModel({ ids, events: 1, buffer_bytes: 1000, ...room });
    const each = (names) => ids.flatMap((id) => names.map((name) => `${name} ${id}`));
    const inputs = ['host', 'call', 'font', ...each(['read', 'rebuild', 'update', 'large_update', 'damaged_update', 'cut_short_update', 'measure',
      'unmount', 'mount', 'damaged_rebuild', 'size', 'host_close', 'event'])];
    return countStates(start(left), inputs, step, Infinity, reviveLane);
  };
  const noRoomForTwoParts = { slots: 2, buffer_bytes: 90 };
  return {
    capacity_one: () => explore([1], { slots: 1 }, 4) + explore([1], noRoomForTwoParts, 3),
    capacity_two: () => explore([1, 2], { slots: 1 }, 2) + explore([1, 2], { slots: 2 }, 2),
    capacity_browser: () => explore([1], { slots: 1, direct: true }, 4) + explore([1, 2], { slots: 1, direct: true }, 2),
  };
}

// The slow searches share nothing, so each has its own thread.
const SEARCHES = { measure: verifyMeasureCompletion, recovery: verifyRecovery, ...verifyResizing(), ...verifyCapacity() };

function search(name) {
  return new Promise((resolve, reject) => {
    new Worker(new URL(import.meta.url), { workerData: name })
      .on('message', resolve)
      .on('error', reject)
      .on('exit', () => reject(new Error(`the ${name} search ended without a result`)));
  });
}

function verifyGeneratedFixtureDrift() {
  const { validSpecs, malformedSpecs, manifestJson, tracesJson, laneTracesJson, bloodFixtureSource } = buildAllArtifacts();
  for (const v of validSpecs) {
    const disk = fs.readFileSync(path.join(VECTORS_DIR, v.relPath));
    assert.equal(Buffer.compare(disk, Buffer.from(v.bytes)), 0, `Disk .bin drifted for ${v.relPath}`);
  }
  for (const m of malformedSpecs) {
    const disk = fs.readFileSync(path.join(VECTORS_DIR, m.relPath));
    assert.equal(Buffer.compare(disk, Buffer.from(m.bytes)), 0, `Disk .bin drifted for ${m.relPath}`);
  }

  const actualManifest = fs.readFileSync(MANIFEST_PATH, 'utf8');
  assert.equal(actualManifest, manifestJson, 'wire/v1/vectors/manifest.json drifted from generator');

  const actualTraces = fs.readFileSync(TRACES_PATH, 'utf8');
  assert.equal(actualTraces, tracesJson, 'wire/v1/traces/scheduler_traces.json drifted from generator');

  const actualLaneTraces = fs.readFileSync(LANE_TRACES_PATH, 'utf8');
  assert.equal(actualLaneTraces, laneTracesJson, 'wire/v1/traces/lane_traces.json drifted from generator');

  const actualBlood = fs.readFileSync(BLOOD_FIXTURE_PATH, 'utf8');
  assert.equal(actualBlood, bloodFixtureSource, 'pkg/wire/src/vectors_fixture.blood drifted from committed .bin vectors');
}

async function main() {
  const constCount = verifySchemaAndGeneratedConstants();
  verifyReassembledLimits();
  verifyCodecSafetyGuards();
  verifyEncoderConstraints();
  verifyEventAdmission();
  verifyExhaustionClosesMeasures();
  verifyStagingAndDeepTreeRegressions();
  verifySparseAllocatorSnapshot();
  verifyTextMeasureReplayFencing();
  const { validCount, malformedCount } = verifyBinaryVectors();
  const traceCount = verifySchedulerTraces();
  const laneTraceCount = verifyLaneTraces();
  verifyLaneLimits();
  verifyFontWaitIsBounded();
  verifyGeneratedFixtureDrift();
  const [measureStates, [freshStates, limitStates], oneRoot, twoRoots, mistakes, capacityOne, capacityTwo, capacityBrowser] =
    await Promise.all(Object.keys(SEARCHES).map(search));
  console.log(
    `ok: verified ${constCount} Blood+TS schema constants + 22-step precedence table, magic/control schema invariants, codec safety, staging/reused-buffer/12k-deep-chain regressions, text replay fencing, ${validCount} valid vectors (with U+FEFF + round-trip + >64KiB multi-chunk reassembly), ${malformedCount} malformed vectors, ${traceCount} binary-replayed stateful scheduler traces, ${measureStates} measure completion states, ${freshStates} + ${limitStates} recovery states (new root + counters near their limit), ${oneRoot} + ${twoRoots} resizing states (one root + two roots with fonts), ${mistakes} bridge mistakes noticed, ${laneTraceCount} lane traces, ${capacityOne} + ${capacityTwo} + ${capacityBrowser} capacity states (one root + two roots + browser), and Blood fixture parity`
  );
}

if (isMainThread) await main();
else parentPort.postMessage(SEARCHES[workerData]());
