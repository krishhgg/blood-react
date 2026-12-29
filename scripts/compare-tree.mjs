#!/usr/bin/env node
/**
 * Compares the retained tree of `pkg/core` with `RootSim`, the reference model.
 *
 * Random sequences of commits, events, local edits and rebuilds run through both. After every step
 * the outcome, canonical hash, allocator snapshot and pending acknowledgments must be equal, and a
 * rejected commit must leave everything as it was.
 *
 *   node scripts/compare-tree.mjs [--seeds N] [--first SEED] [--commits N] [--asan | --wasm]
 *   node scripts/compare-tree.mjs --measure
 *
 * --measure times commits that change one node of trees of three sizes, and takes a very deep tree
 * through a rejected commit and a deletion.
 * Without --asan the program is a release build, and with --wasm a WebAssembly module. It needs `blood` on PATH.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  C,
  RootSim,
  WireDecodeError,
  WireWriter,
  decodeCommitOps,
} from './wire-v1-codec.mjs';
import { describeAcks, describePending, describeTree } from './mirrored-root.mjs';
import { EVENT_BITS, NULL_ID, PRESET, TEXTS, randomCommit, randomFrom } from './random-commits.mjs';
import { buildProgram, count, reportFailure, runMeasurement, runProgram } from './tree-check.mjs';

// Every error the apply step can return.
const APPLY_ERRORS = [C.ERR_NODE_ALREADY_EXISTS, C.ERR_NODE_NOT_FOUND, C.ERR_GENERATION_MISMATCH, C.ERR_SLOT_RETIRED,
  C.ERR_REUSE_BEFORE_ACK, C.ERR_ALREADY_ATTACHED, C.ERR_CYCLE_DETECTED, C.ERR_INVALID_SIBLING, C.ERR_NOT_CHILD_OF_PARENT,
  C.ERR_NODE_KIND_MISMATCH, C.ERR_UNMATCHED_EVENT_ACK];

const REBIND = C.STYLE_FLAG_CLEAR_OVERRIDES | C.STYLE_FLAG_APPLY_TABLE;

// --- The model -------------------------------------------------------------------------------

// What the bridge sends for a new class or new props: everything the node had goes, and new values come.
const REPLACES_STYLE = 'styles replaced';
const REPLACES_PROPS = 'props replaced';
const ROLLED_BACK = ', then rolled back';
const HAS_MANY_PROPS = 'many props changed';
const MANY_PROPS = 32; // With more, Blood searches an index.
const REPLACEMENTS = [HAS_MANY_PROPS, HAS_MANY_PROPS + ROLLED_BACK, REPLACES_STYLE, REPLACES_STYLE + ROLLED_BACK, REPLACES_PROPS, REPLACES_PROPS + ROLLED_BACK];

// What a commit that applied has to hold at least once.
const isNan = (kind) => ({ val_kind, value }) => val_kind === kind && typeof value === 'bigint';
const createsKind = (kind) => ({ opcode, node_kind }) => opcode === C.OP_CREATE_NODE && node_kind === kind;
const bindsTable = (test) => ({ style_flags, style_table_version, style_table_id }) =>
  (style_flags & C.STYLE_FLAG_APPLY_TABLE) !== 0 && test(style_table_version, style_table_id);
const setsSignedStyle = (test) => ({ overrides }) => overrides?.some(({ val_kind, value }) =>
  [C.STYLE_VAL_MILLI_PX, C.STYLE_VAL_PERCENT_MILLI, C.STYLE_VAL_INT32].includes(val_kind) && test(value));
const VALUES = new Map([
  ['another NaN in a prop', ({ entries }) => entries?.some(isNan(C.PROP_VAL_SET_FLOAT64))],
  ['another NaN in a style', ({ overrides }) => overrides?.some(isNan(C.STYLE_VAL_FLOAT64))],
  ['SVG node', createsKind(C.NODE_KIND_SVG)],
  ['canvas node', createsKind(C.NODE_KIND_CANVAS)],
  ['portal node', createsKind(C.NODE_KIND_PORTAL)],
  ['last style property', ({ overrides }) => overrides?.some(({ prop_id, val_kind }) =>
    prop_id === C.STYLE_PROP_MAX_V1 && val_kind !== C.STYLE_VAL_UNSET)],
  ['table ID 0', bindsTable((version, id) => version !== 0 && id === 0)],
  ['table version 0', bindsTable((version, id) => version === 0 && id !== 0)],
  ['positive style integer', setsSignedStyle((value) => value > 0)],
  ['negative style integer', setsSignedStyle((value) => value < 0)],
]);

const NO_ACK_FOR_NULL = 'no answer due from the null node';
const NO_ACK_FOR_DEAD = 'no answer due from a dead node';
const NO_EDIT_OF_DEAD = 'edit of a dead node refused';
const NO_EDIT_OF_KIND = 'edit of another kind refused';
const REFUSALS = [NO_ACK_FOR_NULL, NO_ACK_FOR_DEAD, NO_EDIT_OF_DEAD, NO_EDIT_OF_KIND];
const isNull = ({ index }) => index === NULL_ID.index;

/**
 * Finds the operations that replace all overrides or props of a node that had some, or that change
 * a node with many props. Looks only at the first such change to a node in a commit, because only
 * then is it known what the node had.
 */
function findReplacements(sim, ops) {
  const changed = new Set();
  return ops.flatMap(({ opcode, node_id, style_flags, mode_flags, overrides, entries }, i) => {
    if (opcode !== C.OP_SET_STYLE && opcode !== C.OP_SET_PROPS) return [];
    const isStyle = opcode === C.OP_SET_STYLE;
    const node = sim.nodes.get(node_id.index);
    const key = `${opcode} ${node_id.index}`;
    if (changed.has(key) || node?.id.gen !== node_id.gen) return [];
    changed.add(key);
    const replaces = isStyle
      ? style_flags === REBIND && node.style_overrides.size > 0 && overrides.some(({ val_kind }) => val_kind !== C.STYLE_VAL_UNSET)
      : mode_flags === C.PROPS_MODE_REPLACE_ALL && node.props.size > 0 && entries.some(({ val_kind }) => val_kind !== C.PROP_VAL_REMOVE);
    const found = replaces ? [{ i, name: isStyle ? REPLACES_STYLE : REPLACES_PROPS }] : [];
    if (!isStyle && !replaces && node.props.size > MANY_PROPS && entries.length > 0) found.push({ i, name: HAS_MANY_PROPS });
    return found;
  });
}

/** Applies a commit to the model's tree. Binding and recovery belong to the scheduler, so they stay out of it. */
function applyToModel(sim, seq, { payload, op_count }, seen) {
  const before = [Buffer.from(sim.canonicalTreeBytes()), sim.allocatorSnapshot(), describePending(sim)];
  const wasSettling = [sim.measured, sim.settle_required];
  sim.measured = true;
  sim.settle_required = false;
  let res;
  let replacements = [];
  try {
    const ops = decodeCommitOps(payload, op_count);
    replacements = findReplacements(sim, ops);
    res = sim.applyDecodedOps(seq, seq, ops);
  } catch (err) {
    if (!(err instanceof WireDecodeError)) throw err;
    res = { status: 'rejected', error_code: err.code, failed_op_index: err.failedOpIndex };
  }
  const shows = sim.settle_required;
  [sim.measured, sim.settle_required] = wasSettling;
  const isRejected = res.status === 'rejected';
  for (const { i, name } of replacements) {
    if (!isRejected || i < res.failed_op_index) count(seen, isRejected ? name + ROLLED_BACK : name);
  }
  if (isRejected) {
    sim.requires_resync = false;
    assert.deepEqual([Buffer.from(sim.canonicalTreeBytes()), sim.allocatorSnapshot(), describePending(sim)], before,
      'the model changed on a rejected commit');
    return { code: res.error_code, line: `rejected ${res.error_code} ${res.failed_op_index}` };
  }
  const acks = describeAcks(res.event_acks);
  return { code: 0, line: `applied ${res.released_node_count} ${res.released_image_count} ${shows} acks=${acks}` };
}

function rebuildModel(sim) {
  sim.requires_resync = true;
  assert.equal(sim.resync(sim).status, 'resynced');
  sim.rebuilding = false; // Otherwise the next rejection would close the root.
}

// --- One sequence ----------------------------------------------------------------------------

const command = (write) => {
  const w = new WireWriter();
  write(w);
  return w.finish();
};

/** Runs one seed through the model. Returns the commands, the lines they must give, and a description of each. */
function sequence(seed, commits, seen) {
  const random = randomFrom(seed);
  const shape = ['mixed', 'deep', 'wide'][seed % 3];
  const sim = new RootSim(1 + (seed % 5), 7n, 1n, 1n);
  const steps = [];
  const add = (name, write, line) => steps.push({ name, bytes: command(write), line });
  add('new root', (w) => { w.u8(1); w.u32(sim.root_id); w.u64(7n); w.u64(1n); }, 'root');
  for (const { index, gen, state } of PRESET) {
    sim.preAdvanceSlot(index, gen, state);
    add(`preset ${index}`, (w) => { w.u8(2); w.nodeId({ index, gen }); w.u8(state); }, `preset ${describeTree(sim)}`);
  }
  let eventSeq = 0n;
  // The null node, a node that was never there, or a slot whose node is gone or has another generation.
  const deadId = () => {
    const { index, gen } = random.pick([...sim.slots.values()]);
    const other = { index, gen: !sim.nodes.has(index) ? gen : gen === 1 ? 2 : gen - 1 };
    return random.pick([NULL_ID, { index: 2000, gen: 1 }, other]);
  };
  const outside = {
    // Mostly events for nodes that can take one.
    pending() {
      const node_id = random.chance(0.05) ? deadId() : random.pick([...sim.nodes.values()])?.id;
      if (!node_id) return;
      eventSeq += 1n + BigInt(random.below(3));
      const event_bit = random.pick(EVENT_BITS);
      const isFull = sim.pending_event_acks.size >= C.MAX_PENDING_EVENT_ACKS;
      const isRecorded = sim.recordPendingAck(eventSeq, node_id, event_bit);
      if (!isRecorded && !isFull) count(seen, isNull(node_id) ? NO_ACK_FOR_NULL : NO_ACK_FOR_DEAD);
      add(`pending ${eventSeq}`, (w) => { w.u8(3); w.u64(eventSeq); w.nodeId(node_id); w.u32(event_bit); },
        `pending ${isRecorded} ${describeTree(sim)}`);
    },
    edit() {
      const nodes = [...sim.nodes.values()];
      const editable = nodes.filter(({ kind }) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA);
      const target = random.pick(random.chance(0.8) ? editable : nodes);
      const node_id = random.chance(0.1) ? deadId() : target?.id;
      if (!node_id) return;
      const at = random.below(5);
      const selection = { sel_start_utf8: at, sel_end_utf8: at + 1, sel_start_utf16: at + 2, sel_end_utf16: at + 3 };
      const edit = { edit_rev: (target?.edit_rev ?? 0n) + 1n, text: random.pick(TEXTS), ...selection };
      const isRecorded = sim.recordLocalEdit(node_id, edit);
      if (!isRecorded) count(seen, node_id === target?.id ? NO_EDIT_OF_KIND : NO_EDIT_OF_DEAD);
      add(`edit ${node_id.index}`, (w) => {
        w.u8(4);
        w.nodeId(node_id);
        w.u64(edit.edit_rev);
        for (const offset of Object.values(selection)) w.u32(offset);
        w.utf8Str(edit.text);
      }, `edit ${isRecorded} ${describeTree(sim)}`);
    },
    resync() {
      rebuildModel(sim);
      add('resync', (w) => w.u8(5), `resync ${describeTree(sim)}`);
    },
  };
  for (let i = 0; i < commits; i++) {
    const seq = sim.latest_applied_commit + 1n;
    const commit = randomCommit(random, sim, shape);
    const { code, line } = applyToModel(sim, seq, commit, seen);
    count(seen, code);
    if (code === 0) for (const [name, occurs] of VALUES) if (commit.ops.some(occurs)) count(seen, name);
    add(`commit ${seq}`, (w) => {
      w.u8(6);
      w.u64(seq);
      w.u32(commit.op_count);
      w.u32(commit.payload.length);
      w.bytes(commit.payload);
    }, `${line} ${describeTree(sim)}`);
    steps.at(-1).ops = commit.ops;
    for (let n = random.below(3); n > 0; n--) outside.pending();
    if (random.chance(0.2)) outside.edit();
    if (random.chance(code === 0 ? 0.004 : 0.05)) outside.resync();
  }
  return steps;
}

// --- Comparing -------------------------------------------------------------------------------

const MEASURE = 7;

function main() {
  const { values } = parseArgs({ options: {
    seeds: { type: 'string', default: '60' },
    first: { type: 'string', default: '1' },
    commits: { type: 'string', default: '250' },
    asan: { type: 'boolean', default: false },
    wasm: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
  } });
  if (values.measure && values.wasm) throw new Error('only compare-lane.mjs measures on Wasm');
  const [seeds, first, commits] = [values.seeds, values.first, values.commits].map(Number);
  const started = performance.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-check-'));
  const seen = new Map();
  try {
    const program = buildProgram(dir, values);
    if (values.measure) {
      runMeasurement(program, Buffer.of(MEASURE));
      return;
    }
    for (let seed = first; seed < first + seeds; seed++) {
      const steps = sequence(seed, commits, seen);
      const run = runProgram(program, steps);
      const wrong = steps.findIndex(({ line }, i) => line !== run.lines[i]);
      if (wrong >= 0 || run.status !== 0 || run.lines.length !== steps.length) {
        reportFailure('compare-tree.mjs', `--commits ${commits}${values.wasm ? ' --wasm' : ''}`, seed, steps, wrong < 0 ? steps.length : wrong, run);
        process.exitCode = 1;
        return;
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const names = new Map([...APPLY_ERRORS.map((code) => [code, C.ERROR_NAMES[code]]), ...[...REPLACEMENTS, ...VALUES.keys(), ...REFUSALS].map((name) => [name, name])]);
  const missing = [...names.keys()].filter((what) => !seen.has(what)).map((what) => names.get(what));
  if (seeds * commits >= 10000) assert.deepEqual(missing, [], 'some cases never happened');
  const total = seeds * commits;
  const applied = seen.get(0) ?? 0;
  const refused = APPLY_ERRORS.reduce((sum, code) => sum + (seen.get(code) ?? 0), 0);
  const counts = Array.from(names, ([what, name]) => `${name} ${seen.get(what) ?? 0}`).join('; ');
  console.log(`ok: ${total} commits from ${seeds} seeds${values.wasm ? ' on Wasm' : ''} match the model in ${((performance.now() - started) / 1000).toFixed(1)} s ` +
    `(${applied} applied; ${total - applied - refused} undecodable; ${counts})`);
}

main();
