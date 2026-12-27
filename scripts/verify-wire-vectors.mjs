#!/usr/bin/env node
/**
 * Verifies all Wire V1 golden vectors, malformed adversarial vectors, multi-chunk
 * >64 KiB reassembly, TypeScript/JSON constant parity, stateful scheduler traces,
 * and Blood test fixture parity (`pkg/wire/src/vectors_fixture.blood`).
 *
 * Exits non-zero on any mismatch, missing file, untracked vector, or drift.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  C,
  REPO_ROOT,
  RootSim,
  WireDecodeError,
  decodeCommitOps,
  decodeFrame,
  encodeCommitBatch,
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
const BLOOD_FIXTURE_PATH = path.join(REPO_ROOT, 'pkg', 'wire', 'src', 'vectors_fixture.blood');

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function verifyTsConstantsMatchSchema() {
  const schema = loadSchema();
  const tsSrc = fs.readFileSync(TS_CONSTANTS_PATH, 'utf8');
  let checked = 0;
  for (const entries of Object.values(schema.groups)) {
    for (const entry of entries) {
      const tsType = entry.type === 'u64' ? 'bigint' : 'number';
      const re = new RegExp(`export const ${entry.name}: ${tsType} = ([^;]+);`);
      const m = tsSrc.match(re);
      assert.ok(m, `Missing TS export for ${entry.name} in wire/v1/constants.ts`);
      const rawLit = m[1].trim();
      const actual = rawLit.endsWith('n') ? BigInt(rawLit.slice(0, -1)) : BigInt(rawLit);
      const expected = BigInt(entry.value);
      assert.equal(actual, expected, `TS constant mismatch for ${entry.name}: ${actual} != ${expected}`);
      checked += 1;
    }
  }
  return checked;
}

function reEncodeDecoded(decoded) {
  if (decoded.frame_kind === C.FRAME_KIND_COMMIT) {
    if (decoded.header.chunk_count === 1) {
      return encodeCommitBatch(decoded.header, decoded.ops);
    }
    return null; // multi-chunk raw chunks verified via group reassembly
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

  // 1. Verify every valid .bin vector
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

  // 2. Verify multi-chunk reassembly groups (>64 KiB atomic commit)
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

  // 3. Verify every malformed .bin vector fails with exact ErrorCode & failed_op_index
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

  // 4. Ensure no unlisted .bin files exist on disk under wire/v1/vectors/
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
  assert.ok(doc.traces.length >= 6, 'Expected at least 6 golden stateful scheduler traces');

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
        const bytes = encodeCommitBatch(
          {
            root_id: sim.root_id,
            root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
            structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
            commit_seq: BigInt(step.commit_seq),
          },
          step.ops
        );
        const decoded = decodeFrame(bytes, C.FRAME_KIND_COMMIT);
        res = sim.applyCommitChunk(decoded.header, decoded.ops);
      } else if (step.action === 'stage_chunk') {
        const payload = new Uint8Array(Buffer.from(step.payload_hex, 'hex'));
        res = sim.applyCommitChunk(
          {
            root_id: sim.root_id,
            root_incarnation: (step.root_incarnation ?? sim.root_incarnation).toString(),
            structural_epoch: (step.structural_epoch ?? sim.structural_epoch).toString(),
            commit_seq: step.commit_seq,
            chunk_index: step.chunk_index,
            chunk_count: step.chunk_count,
            op_count: step.op_count,
          },
          payload
        );
      } else if (step.action === 'measure_req') {
        res = sim.requestMeasure({
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          resize_epoch: BigInt(step.resize_epoch),
          commit_seq: BigInt(step.commit_seq),
          request_id: BigInt(step.request_id),
          node_id: step.node_id,
          defer_until_resize: Boolean(step.defer_until_resize),
        });
      } else if (step.action === 'resize') {
        res = sim.resize({
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          old_resize_epoch: BigInt(step.old_resize_epoch),
          new_resize_epoch: BigInt(step.new_resize_epoch),
        });
      } else if (step.action === 'present_auth') {
        res = sim.authorizePresent({
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          resize_epoch: BigInt(step.resize_epoch),
          commit_seq: BigInt(step.commit_seq),
          ctrl_flags: step.ctrl_flags ?? 0,
        });
      } else if (step.action === 'resync') {
        res = sim.resync();
      } else if (step.action === 'close') {
        res = sim.close();
      } else if (step.action === 'remount') {
        sim = new RootSim(trace.root_id, BigInt(step.root_incarnation), 1n, 1n);
        res = { status: 'remounted' };
      } else {
        throw new Error(`Unknown trace action ${step.action} in ${ctx}`);
      }

      const exp = step.expect;
      assert.equal(res.status, exp.status, `${ctx}: status mismatch`);
      if (exp.error_code !== undefined) assert.equal(res.error_code, exp.error_code, `${ctx}: error_code`);
      if (exp.error_name !== undefined) assert.equal(res.error_name, exp.error_name, `${ctx}: error_name`);
      if (exp.failed_op_index !== undefined) assert.equal(res.failed_op_index, exp.failed_op_index, `${ctx}: failed_op_index`);
      if (exp.requires_resync !== undefined) assert.equal(res.requires_resync, exp.requires_resync, `${ctx}: requires_resync`);
      if (exp.released_node_count !== undefined) assert.equal(res.released_node_count, exp.released_node_count, `${ctx}: released_node_count`);
      if (exp.measure_status !== undefined) assert.equal(res.measure_status, exp.measure_status, `${ctx}: measure_status`);
      if (exp.measure_recovery_stage !== undefined) assert.equal(res.measure_recovery_stage, exp.measure_recovery_stage, `${ctx}: measure_recovery_stage`);
      if (exp.cancelled_requests !== undefined) assert.deepEqual(res.cancelled_requests, exp.cancelled_requests, `${ctx}: cancelled_requests`);
      if (exp.structural_epoch !== undefined) assert.equal(res.structural_epoch, exp.structural_epoch, `${ctx}: structural_epoch`);
      if (exp.presented_frames !== undefined) assert.deepEqual(sim.presented_frames, exp.presented_frames, `${ctx}: presented_frames`);
      if (exp.live_node_indices !== undefined) {
        const live = Array.from(sim.nodes.keys()).sort((a, b) => a - b);
        assert.deepEqual(live, exp.live_node_indices, `${ctx}: live_node_indices`);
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
  const tsCount = verifyTsConstantsMatchSchema();
  const { validCount, malformedCount } = verifyBinaryVectors();
  const traceCount = verifySchedulerTraces();
  verifyGeneratedFixtureDrift();
  console.log(
    `ok: verified ${tsCount} TS constants, ${validCount} valid vectors (with round-trip + >64KiB multi-chunk reassembly), ${malformedCount} malformed vectors, ${traceCount} stateful scheduler traces, and Blood fixture parity`
  );
}

main();
