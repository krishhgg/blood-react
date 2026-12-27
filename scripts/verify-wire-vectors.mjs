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
 * 5. All 10 golden stateful scheduler traces in `wire/v1/traces/scheduler_traces.json`
 *    replayed through actual binary wire frames.
 * 6. Exact parity of `pkg/wire/src/vectors_fixture.blood` with disk `.bin` vectors.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  C,
  REPO_ROOT,
  RootSim,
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
  encodeTextMeasureFrame,
  fnv1a64Hex,
  loadSchema,
} from './wire-v1-codec.mjs';
import { buildAllArtifacts } from './gen-wire-vectors.mjs';

const VECTORS_DIR = path.join(REPO_ROOT, 'wire', 'v1', 'vectors');
const MANIFEST_PATH = path.join(VECTORS_DIR, 'manifest.json');
const TRACES_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'traces', 'scheduler_traces.json');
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

  // Verify schema.json error_precedence table is strictly ordered 1..18 and references valid constants.
  assert.ok(Array.isArray(schema.error_precedence) && schema.error_precedence.length === 18);
  const expectedOrder = [
    'ERR_TRUNCATED',
    'ERR_BAD_MAGIC',
    'ERR_TRUNCATED',
    'ERR_UNSUPPORTED_VERSION',
    'ERR_TRUNCATED',
    'ERR_RESERVED_BITS_NON_ZERO',
    'ERR_UNKNOWN_FRAME_KIND',
    'ERR_TRUNCATED',
    'ERR_UNSUPPORTED_TX_GROUP',
    'ERR_INVALID_HEADER_FIELD',
    'ERR_INVALID_CHUNK_HEADER',
    'ERR_LIMIT_EXCEEDED',
    'ERR_INVALID_CHUNK_HEADER',
    'ERR_PAYLOAD_LENGTH_MISMATCH',
    'ERR_TRAILING_BYTES',
    'FIRST_WIRE_ORDER_BODY_ERROR',
    'ERR_TRAILING_BYTES',
    'SEMANTIC_OR_SCHEDULER_ERROR',
  ];
  for (let i = 0; i < schema.error_precedence.length; i++) {
    const step = schema.error_precedence[i];
    assert.equal(step.order, i + 1, `error_precedence order gap at index ${i}`);
    assert.equal(step.error, expectedOrder[i], `error_precedence step ${i + 1} drifted`);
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
  assert.equal(C.MAX_COMMIT_PAYLOAD_BYTES, C.MAX_CHUNKS_PER_COMMIT * C.MAX_CHUNK_PAYLOAD_BYTES);

  return checked;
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

  // 4. Replaying same response fails because request_ids were consumed!
  assert.equal(session.supplyResponse(okResp).error_code, C.ERR_STALE_MEASURE_BATCH);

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

function verifyBinaryVectors() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.wire_version, C.WIRE_VERSION);
  assert.equal(manifest.magic, 'BRW1');
  assert.equal(manifest.valid.length, manifest.valid_count);
  assert.equal(manifest.malformed.length, manifest.malformed_count);

  const expectedDiskFiles = new Set();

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

function verifySchedulerTraces() {
  const doc = JSON.parse(fs.readFileSync(TRACES_PATH, 'utf8'));
  assert.equal(doc.schema_version, 1);
  assert.equal(doc.wire_version, C.WIRE_VERSION);
  assert.ok(doc.traces.length >= 10, `Expected >= 10 golden stateful scheduler traces, got ${doc.traces.length}`);

  let eventSeqCounter = 1n;

  for (const trace of doc.traces) {
    let sim = new RootSim(
      trace.root_id,
      BigInt(trace.root_incarnation),
      BigInt(trace.structural_epoch),
      BigInt(trace.resize_epoch)
    );
    if (trace.pre_advance_slots) {
      for (const slot of trace.pre_advance_slots) {
        sim.preAdvanceSlot(slot.index, slot.gen, slot.state, 0n);
      }
    }

    const snapshots = new Map();

    for (let idx = 0; idx < trace.steps.length; idx++) {
      const step = trace.steps[idx];
      const ctx = `${trace.id} step ${idx} (${step.action})`;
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
        res = sim.applyCommitFrameBytes(frameBytes);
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
        res = sim.applyCommitFrameBytes(frameBytes);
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
        res = sim.resync();
      } else if (step.action === 'close') {
        const frameBytes = encodeEventFrame({
          event_kind: C.EV_CLOSE,
          root_id: sim.root_id,
          root_incarnation: sim.root_incarnation,
          event_seq: eventSeqCounter++,
          timestamp_us: 1000n * eventSeqCounter,
          close_reason: C.CLOSE_REASON_USER,
        });
        decodeFrame(frameBytes, C.FRAME_KIND_EVENT);
        res = sim.close();
      } else if (step.action === 'remount') {
        sim = new RootSim(trace.root_id, BigInt(step.root_incarnation), 1n, 1n);
        res = { status: 'remounted' };
      } else {
        throw new Error(`Unknown trace action ${step.action} in ${ctx}`);
      }

      const exp = step.expect;
      assert.equal(res.status, exp.status, `${ctx}: status mismatch (got ${JSON.stringify(res)})`);
      if (exp.error_code !== undefined) assert.equal(res.error_code, exp.error_code, `${ctx}: error_code`);
      if (exp.error_name !== undefined) assert.equal(res.error_name, exp.error_name, `${ctx}: error_name`);
      if (exp.failed_op_index !== undefined) assert.equal(res.failed_op_index, exp.failed_op_index, `${ctx}: failed_op_index`);
      if (exp.requires_resync !== undefined) assert.equal(res.requires_resync, exp.requires_resync, `${ctx}: requires_resync`);
      if (exp.released_node_count !== undefined) assert.equal(res.released_node_count, exp.released_node_count, `${ctx}: released_node_count`);
      if (exp.measure_status !== undefined) assert.equal(res.measure_status, exp.measure_status, `${ctx}: measure_status`);
      if (exp.waiting_for_commit !== undefined) assert.equal(Boolean(res.waiting_for_commit), exp.waiting_for_commit, `${ctx}: waiting_for_commit`);
      if (exp.measure_recovery_stage !== undefined) assert.equal(res.measure_recovery_stage, exp.measure_recovery_stage, `${ctx}: measure_recovery_stage`);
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
      if (exp.event_ack_count !== undefined) {
        assert.equal(sim.event_acks.length, exp.event_ack_count, `${ctx}: event_ack_count`);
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

function verifyGeneratedFixtureDrift() {
  const { validSpecs, malformedSpecs, manifestJson, tracesJson, bloodFixtureSource } = buildAllArtifacts();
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

  const actualBlood = fs.readFileSync(BLOOD_FIXTURE_PATH, 'utf8');
  assert.equal(actualBlood, bloodFixtureSource, 'pkg/wire/src/vectors_fixture.blood drifted from committed .bin vectors');
}

function main() {
  const constCount = verifySchemaAndGeneratedConstants();
  verifyCodecSafetyGuards();
  verifyTextMeasureReplayFencing();
  const { validCount, malformedCount } = verifyBinaryVectors();
  const traceCount = verifySchedulerTraces();
  verifyGeneratedFixtureDrift();
  console.log(
    `ok: verified ${constCount} Blood+TS schema constants, codec safety & text replay fencing, ${validCount} valid vectors (with U+FEFF + round-trip + >64KiB multi-chunk reassembly), ${malformedCount} malformed vectors, ${traceCount} binary-replayed stateful scheduler traces, and Blood fixture parity`
  );
}

main();
