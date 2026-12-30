#!/usr/bin/env node
/**
 * Checks `pkg/core` as a WebAssembly module, as a browser would run it.
 *
 * It replays all golden scheduler and lane traces, and then tests what differs from native: lengths
 * near 2^32, addresses above 2 GiB, memory that grows between two calls, the memory that a refused
 * commit takes, traps, memory that runs out, and a tree that is deeper than the stack. It also prints the size of the module.
 *
 *   node scripts/check-wasm.mjs
 *
 * The random comparisons and the searches run on the module with their own option `--wasm`.
 * It needs `blood`, Clang and `wasm-ld` on PATH.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { C, REPO_ROOT, encodeCommitChunk, encodeOpsPayload } from './wire-v1-codec.mjs';
import { MirroredRoot, Recorder, command } from './mirrored-root.mjs';
import { goldenSteps } from './scheduler-fixture.mjs';
import { runProgram, withProgram } from './tree-check.mjs';
import { traceSize } from './trace-player.mjs';
import { WasmProgram } from './wasm-program.mjs';

const WIRE = path.join(REPO_ROOT, 'wire', 'v1');
const readJson = (...names) => JSON.parse(fs.readFileSync(path.join(WIRE, ...names), 'utf8'));
const GIB = 2 ** 30;
const [DEEP_TREE, SAVE, COPIES, ROUNDS] = [13, 14, 4, 100];

const golden = goldenSteps(readJson('traces', 'scheduler_traces.json'), readJson('traces', 'lane_traces.json'));
const inputOf = (steps) => Buffer.concat(steps.map(({ bytes }) => bytes));

function compare(name, steps, lines) {
  for (const [i, { line }] of steps.entries()) assert.equal(lines[i], line, `${name}, step ${i}`);
  assert.equal(lines.length, steps.length, name);
}

function replayGolden(module) {
  for (const { id, steps } of golden) compare(id, steps, ['root', ...module.lines(inputOf(steps))]);
}

function record(play) {
  const { steps } = MirroredRoot.recorder = new Recorder();
  play();
  return steps;
}

const newRoot = () => new MirroredRoot(1, 1n, 1n, 1n, traceSize(1000000));

/** A length that wraps around in 32 bits must not pass for a short one. */
function checkLengths(program) {
  const vectors = readJson('vectors', 'manifest.json').valid.map(({ relPath }) => new Uint8Array(fs.readFileSync(path.join(WIRE, 'vectors', relPath))))
    .map((bytes) => ({ bytes, kind: new DataView(bytes.buffer, bytes.byteOffset).getUint16(6, true) }));
  let frames = 0;
  const steps = record(() => {
    for (const { bytes, kind } of vectors) {
      if (kind === C.FRAME_KIND_TEXT_MEASURE || bytes.length > 4096) continue;
      for (let at = 8; at + 4 <= bytes.length; at += 1) {
        // The second one is 0 after the header of a commit is added, and the last is negative as an i32.
        for (const length of [2 ** 32 - 1, 2 ** 32 - C.COMMIT_HEADER_BYTES, 2 ** 31]) {
          const damaged = Uint8Array.from(bytes);
          new DataView(damaged.buffer).setUint32(at, length, true);
          const root = newRoot();
          if (kind === C.FRAME_KIND_COMMIT) {
            root.bindCommit({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n });
            root.applyCommitFrameBytes(damaged);
          } else root.receive(damaged, kind);
          frames += 1;
        }
      }
    }
  });
  const run = runProgram(program, steps);
  compare('lengths near 2^32', steps, run.lines);
  assert.equal(run.status, 0, run.stderr);
  return frames;
}

/** Takes memory without touching it, until all new addresses are above 2 GiB. */
function checkHighAddresses(program) {
  const module = new WasmProgram(program);
  // One block can't have half of all addresses. Smaller ones then fill the gaps that are left below.
  for (const size of [GIB / 16, GIB / 1024, 1024]) {
    while (module.take(size).at < 2 * GIB);
  }
  const { length } = module.view({ at: 0, size: undefined });
  replayGolden(module);
  assert.ok(module.view(module.take(1 << 16)).byteOffset > 2 * GIB);
  return length;
}

/** Commits the largest text in parts, and then keeps copies of the root, which need more memory each time. */
function checkGrowth(program) {
  const node_id = { index: 1, gen: 1 };
  const payload = encodeOpsPayload([
    { opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_TEXT, initial_flags: 0 },
    { opcode: C.OP_SET_TEXT, node_id, text: 'é'.repeat(C.MAX_STRING_BYTES / 2), text_flags: 0, ack_edit_rev: 0n },
  ]);
  const chunk_count = Math.ceil(payload.length / C.MAX_CHUNK_PAYLOAD_BYTES);
  assert.ok(chunk_count > 1, 'the text fits in one part');
  const steps = record(() => {
    const root = newRoot();
    const binding = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n };
    root.bindCommit(binding);
    for (let i = 0; i < chunk_count; i++) {
      root.applyCommitFrameBytes(encodeCommitChunk({ ...binding, chunk_index: i, chunk_count, op_count: 2,
        payload: payload.slice(i * C.MAX_CHUNK_PAYLOAD_BYTES, (i + 1) * C.MAX_CHUNK_PAYLOAD_BYTES) }), binding);
    }
    assert.equal(root.latest_applied_commit, 1n);
  });
  for (let i = 0; i < COPIES; i++) steps.push({ bytes: Buffer.of(SAVE), line: 'saved' });
  const module = new WasmProgram(program);
  const lines = ['root'];
  let grown = 0;
  let view; // The first line comes after the input and the buffer took their room, which doesn't count.
  for (const line of module.lines(inputOf(steps))) {
    lines.push(line);
    if (view?.length === 0) grown += 1;
    view = module.view({ at: 0, size: 1 });
  }
  compare('a commit of the largest text', steps, lines);
  assert.ok(grown > 0, 'the memory never grew between two lines');
  return { chunks: chunk_count, grown };
}

/** The commit that could change the most entries, of a node that isn't there. Undoing nothing must not take much memory. */
function checkRefusedCommit(program) {
  const [headBytes, overrideBytes, most] = [21, 4, C.MAX_STYLE_OVERRIDES_PER_OP];
  const opOf = (count) => encodeOpsPayload([{ opcode: C.OP_SET_STYLE, node_id: { index: 1, gen: 1 }, style_flags: 0,
    overrides: Array(count).fill({ prop_id: 1, val_kind: C.STYLE_VAL_UNSET }) }]);
  const op = opOf(most);
  assert.equal(op.length, headBytes + most * overrideBytes);
  const full = Math.floor(C.MAX_COMMIT_PAYLOAD_BYTES / op.length);
  // A smaller operation takes what is left of the payload.
  const rest = Math.floor((C.MAX_COMMIT_PAYLOAD_BYTES - full * op.length - headBytes) / overrideBytes);
  assert.ok(rest > 0 && full < C.MAX_OPS_PER_COMMIT, 'the last operation has no room');
  const payload = Buffer.concat([...Array(full).fill(op), opOf(rest)]);
  assert.ok(payload.length <= C.MAX_COMMIT_PAYLOAD_BYTES && payload.length + overrideBytes > C.MAX_COMMIT_PAYLOAD_BYTES);
  const commit = (count, bytes) => command((w) => { w.u8(6); w.u64(1n); w.u32(count); w.u32(bytes.length); w.bytes(bytes); });
  const root = command((w) => { w.u8(1); w.u32(1); w.u64(1n); w.u64(1n); });
  const module = new WasmProgram(program);
  const sizes = [];
  // The first commit fails too, once the module holds all commands.
  for (const line of module.lines(Buffer.concat([root, commit(1, op), commit(full + 1, payload)]))) {
    assert.match(line, new RegExp(`^rejected ${C.ERR_NODE_NOT_FOUND} 0 `));
    sizes.push(module.view({ at: 0, size: undefined }).length);
  }
  assert.equal(sizes.length, 2);
  const grown = sizes[1] - sizes[0];
  assert.ok(grown <= 16 * 2 ** 20, `a refused commit took ${grown} bytes`);
  return { overrides: full * most + rest, grown };
}

/** The rounds that `compare-lane.mjs --measure --wasm` measures. */
function checkRounds(program) {
  for (const roots of [1, 32]) {
    const module = new WasmProgram(program);
    const rounds = module.call('rounds_open', roots);
    for (let i = 0; i < ROUNDS; i++) {
      module.call('rounds_prepare', rounds);
      for (const step of [0, 1, 2, 3]) assert.equal(module.call('rounds_step', rounds, step), 1, `round ${i}, step ${step}`);
      assert.equal(module.call('rounds_step', rounds, 4), 1); // Does nothing.
    }
    module.call('rounds_prepare', rounds);
    assert.equal(module.call('rounds_step', rounds, 1), 0, 'a step without a commit went as expected');
  }
}

function checkTraps(program) {
  const isRefusedAfterwards = (module) => {
    for (const name of ['check_next', 'blood_alloc', 'rounds_open']) assert.throws(() => module.call(name, 0), /can't be used after a trap/);
    assert.throws(() => module.view({ at: 0, size: 1 }), /can't be used after a trap/);
  };
  const [{ steps }] = golden;
  const broken = Buffer.concat([inputOf(steps), Buffer.of(31, 1, 0, 0, 0)]); // No command has the number 31.
  const run = runProgram(program, [{ bytes: broken }]);
  compare('the lines before a trap', steps, run.lines);
  assert.deepEqual([run.status, run.stderr], ['a trap', 'unreachable (assertion failed)']);

  const module = new WasmProgram(program);
  assert.throws(() => [...module.lines(broken)], (error) => error.cause instanceof WebAssembly.RuntimeError);
  isRefusedAfterwards(module);

  assert.throws(() => [...new WasmProgram(program).lines(Buffer.of(99))], /assertion failed/); // Nor is it a mode.

  const full = new WasmProgram(program);
  for (let size = GIB; size >= 1024; size /= 2) {
    while (full.call('blood_alloc', size, 16) !== 0);
  }
  assert.throws(() => full.call('rounds_open', 1), /out of memory/);
  isRefusedAfterwards(full);
  replayGolden(new WasmProgram(program)); // Nothing is shared with the instances that ended.
}

await withProgram({ wasm: true }, async (program) => {
  replayGolden(new WasmProgram(program));
  console.log(`ok: ${golden.length} golden traces match the model, all on one instance without imports`);
  console.log(`ok: ${checkLengths(program)} frames with a field near 2^31 or 2^32 get the same answers`);
  console.log(`ok: the golden traces match at addresses above 2 GiB, in a memory of ${checkHighAddresses(program)} bytes`);
  const { chunks, grown } = checkGrowth(program);
  console.log(`ok: a commit of the largest text in ${chunks} parts matches, and the memory grew ${grown} times between two lines`);
  const refused = checkRefusedCommit(program);
  console.log(`ok: a refused commit of ${refused.overrides} overrides made the memory grow by ${refused.grown} bytes`);
  checkRounds(program);
  console.log(`ok: ${ROUNDS} rounds with 1 and with 32 roots went as expected`);
  checkTraps(program);
  console.log('ok: a trap and the end of the memory reach JavaScript, and neither instance is used again');
  const depth = [...new WasmProgram(program).lines(Buffer.of(DEEP_TREE))];
  assert.deepEqual(depth, ['100000 levels: hashed, rolled back and deleted']);
  console.log(`ok: ${depth}`);
  const module = fs.readFileSync(program);
  console.log(`size: ${module.length} bytes, ${zlib.gzipSync(module, { level: 9 }).length} with gzip, ${zlib.brotliCompressSync(module).length} with brotli`);
});
