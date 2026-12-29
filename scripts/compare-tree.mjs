#!/usr/bin/env node
/**
 * Compares the retained tree of `pkg/core` with `RootSim`, the reference model.
 *
 * Random sequences of commits, events, local edits and rebuilds run through both. After every step
 * the outcome, canonical hash, allocator snapshot and pending acknowledgments must be equal, and a
 * rejected commit must leave everything as it was.
 *
 *   node scripts/compare-tree.mjs [--seeds N] [--first SEED] [--commits N] [--asan]
 *   node scripts/compare-tree.mjs --measure
 *
 * --measure times commits that change one node of trees of three sizes, and takes a very deep tree
 * through a rejected commit and a deletion.
 * Without --asan the program is a release build. It needs `blood` on PATH.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  C,
  REPO_ROOT,
  RootSim,
  WireDecodeError,
  WireWriter,
  decodeCommitOps,
  encodeOpsPayload,
} from './wire-v1-codec.mjs';

const NULL_ID = { index: 0, gen: 0 };
const PRESET = [
  { index: 900, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_REUSABLE },
  { index: 901, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_REUSABLE },
  { index: 902, gen: C.MAX_NODE_GEN, state: C.SLOT_STATE_RETIRED },
  { index: 903, gen: C.MAX_NODE_GEN, state: C.SLOT_STATE_REUSABLE },
  // Retired before its last generation, which only a preset can be: the state alone must refuse it.
  { index: 904, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_RETIRED },
];
const KINDS = [C.NODE_KIND_VIEW, C.NODE_KIND_VIEW, C.NODE_KIND_TEXT, C.NODE_KIND_TEXT_SPAN, C.NODE_KIND_IMAGE,
  C.NODE_KIND_INPUT, C.NODE_KIND_INPUT, C.NODE_KIND_TEXT_AREA, C.NODE_KIND_SCROLL_VIEW, C.NODE_KIND_FRAGMENT_ROOT];
const TEXTS = ['', 'a', '\ufeffstarts with a mark', 'exactly twenty-three b.', 'more than twenty-three bytes of text',
  'é漢字🙂', '\u0000', 'x'.repeat(300)];
const KEYS = ['a', 'ab', 'b', 'Z', 'é', '漢', '🙂', '\uffee', 'a key that is longer than twenty-three bytes', 'title', 'id'];
const FLOATS = [0, -0, 1.5, -1e300, 5e-324, Infinity, -Infinity, NaN];
const INTS = [0n, -1n, 9007199254740993n, -(1n << 63n), (1n << 63n) - 1n];
const EVENT_BITS = [C.EVENT_MASK_POINTER_DOWN, C.EVENT_MASK_KEY_DOWN, C.EVENT_MASK_SCROLL];

// Every error the apply step can return.
const APPLY_ERRORS = [C.ERR_NODE_ALREADY_EXISTS, C.ERR_NODE_NOT_FOUND, C.ERR_GENERATION_MISMATCH, C.ERR_SLOT_RETIRED,
  C.ERR_REUSE_BEFORE_ACK, C.ERR_ALREADY_ATTACHED, C.ERR_CYCLE_DETECTED, C.ERR_INVALID_SIBLING, C.ERR_NOT_CHILD_OF_PARENT,
  C.ERR_NODE_KIND_MISMATCH, C.ERR_UNMATCHED_EVENT_ACK];

// Small, fast and the same everywhere (mulberry32).
function randomFrom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, chance: (p) => next() < p, pick: (items) => items[below(items.length)] };
}

/** What the commit being written has done to the tree so far, so that its operations can be valid. */
class Draft {
  constructor(sim) {
    this.sim = sim;
    this.nodes = new Map(); // index -> { id, kind, parent, children }, where a detached node has parent null.
    this.top = { id: NULL_ID, children: [] };
    this.gone = [];
    this.used = new Set();
    for (const n of sim.nodes.values()) this.nodes.set(n.id.index, { id: n.id, kind: n.kind, parent: null, children: [] });
    const adopt = (parent, children) => {
      for (const { index } of children) {
        const child = this.nodes.get(index);
        child.parent = parent;
        parent.children.push(child);
      }
    };
    adopt(this.top, sim.root_children);
    for (const n of sim.nodes.values()) adopt(this.nodes.get(n.id.index), n.children);
  }

  all() {
    return [...this.nodes.values()];
  }

  freshId(random) {
    const free = [...this.sim.slots.values()].filter((slot) => slot.state === C.SLOT_STATE_REUSABLE &&
      slot.gen !== C.MAX_NODE_GEN && slot.state !== C.SLOT_STATE_RETIRED && !this.nodes.has(slot.index) && !this.gone.some(({ index }) => index === slot.index));
    if (free.length > 0 && random.chance(0.6)) {
      const { index, gen } = random.pick(free);
      return { index, gen: gen + 1 };
    }
    let index = 1 + random.below(120);
    while (this.sim.slots.has(index) || this.used.has(index)) index += 1;
    return { index, gen: 1 };
  }

  create(id, kind) {
    this.used.add(id.index);
    this.nodes.set(id.index, { id, kind, parent: null, children: [] });
  }

  detach(node) {
    if (!node.parent) return;
    node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  }

  attach(parent, node, before) {
    this.detach(node);
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, node);
    node.parent = parent;
  }

  delete(node) {
    this.detach(node);
    const below = [node];
    while (below.length > 0) {
      const n = below.pop();
      below.push(...n.children);
      this.nodes.delete(n.id.index);
      this.gone.push(n.id);
    }
  }

  isUnder(node, ancestor) {
    for (let at = node; at; at = at.parent) if (at === ancestor) return true;
    return false;
  }
}

const changeProps = (random) => Array.from({ length: random.below(5) }, () => {
  const key = random.pick(KEYS);
  const val_kind = 1 + random.below(6);
  const value = { [C.PROP_VAL_SET_STRING]: random.pick(TEXTS), [C.PROP_VAL_SET_INT64]: random.pick(INTS),
    [C.PROP_VAL_SET_FLOAT64]: random.pick(FLOATS), [C.PROP_VAL_SET_BOOL]: random.chance(0.5) }[val_kind];
  return { key, val_kind, value };
});

const changeStyle = (random) => Array.from({ length: random.below(5) }, () => {
  const val_kind = random.below(8);
  const value = { [C.STYLE_VAL_COLOR_RGBA8]: [1, 2, 3, random.below(256)], [C.STYLE_VAL_FLOAT64]: random.pick(FLOATS),
    [C.STYLE_VAL_STRING]: random.pick(TEXTS), [C.STYLE_VAL_ENUM]: 0xffffffff }[val_kind] ?? -random.below(1000);
  return { prop_id: 1 + random.below(12), val_kind, value };
});

function changeA11y(random, node_id, anyId) {
  const role = random.below(C.A11Y_ROLE_MAX_V1 + 1);
  if (random.chance(0.2)) {
    return { opcode: C.OP_SET_A11Y, node_id, a11y_flags: C.A11Y_OP_CLEAR_ALL, role: 0, present_mask: 0, clear_mask: 0, state_flags: 0 };
  }
  const present_mask = random.below(0x200);
  const clear_mask = random.below(0x200) & ~present_mask;
  return { opcode: C.OP_SET_A11Y, node_id, a11y_flags: 0, role, present_mask, clear_mask, state_flags: random.below(0x10000),
    label: random.pick(TEXTS), value: random.pick(TEXTS), description: random.pick(TEXTS),
    labelled_by: anyId(), described_by: anyId(), controls: anyId(), active_descendant: anyId() };
}

const count = (seen, what) => seen.set(what, (seen.get(what) ?? 0) + 1);

const REBIND = C.STYLE_FLAG_CLEAR_OVERRIDES | C.STYLE_FLAG_APPLY_TABLE;

/** Writes operations that are valid when they come after those already in the draft. */
function validOp(random, draft, shape) {
  const all = draft.all();
  const roll = random.below(100);
  if (all.length === 0 || (roll < 22 && all.length < 70)) {
    const id = draft.freshId(random);
    const node_kind = random.pick(KINDS);
    draft.create(id, node_kind);
    return { opcode: C.OP_CREATE_NODE, node_id: id, node_kind, initial_flags: random.below(4) };
  }
  const anyId = () => (random.chance(0.3) ? NULL_ID : random.pick(all).id);
  // A deep tree keeps growing below its newest nodes, and a wide one beside them.
  const parentFor = (node) => {
    const allowed = [draft.top, ...all].filter((parent) => !draft.isUnder(parent, node));
    if (shape === 'deep') return allowed[allowed.length - 1 - random.below(Math.min(2, allowed.length))];
    return shape === 'wide' && random.chance(0.8) ? draft.top : random.pick(allowed);
  };
  if (roll < 60) {
    const loose = all.filter((node) => !node.parent);
    const child = loose.length > 0 && random.chance(0.7) ? random.pick(loose) : random.pick(all);
    if (child.parent && random.chance(0.15)) {
      const parent = child.parent.id;
      draft.detach(child);
      return { opcode: C.OP_REMOVE_CHILD, parent, child: child.id };
    }
    const opcode = child.parent || random.chance(0.3) ? C.OP_MOVE_BEFORE : C.OP_INSERT_BEFORE;
    const parent = parentFor(child);
    const siblings = parent.children.filter((node) => node !== child);
    const before = siblings.length > 0 && random.chance(0.6) ? random.pick(siblings) : null;
    draft.attach(parent, child, before);
    return { opcode, parent: parent.id, child: child.id, before_sibling: before?.id ?? NULL_ID };
  }
  const node = random.pick(all);
  const node_id = node.id;
  if (roll < 66 || all.length >= 70) {
    draft.delete(node);
    return { opcode: C.OP_DELETE_SUBTREE, node_id };
  }
  if (roll < 74) return { opcode: C.OP_SET_PROPS, node_id, mode_flags: random.below(4) === 0 ? 1 : 0, entries: changeProps(random) };
  if (roll < 80) {
    const style_flags = random.below(4);
    const table = style_flags & C.STYLE_FLAG_APPLY_TABLE ? 1 + random.below(9) : 0;
    return { opcode: C.OP_SET_STYLE, node_id, style_flags, style_table_version: table, style_table_id: table, overrides: changeStyle(random) };
  }
  if (roll < 84) return changeA11y(random, node_id, anyId);
  if (roll < 87) return { opcode: C.OP_SET_HIDDEN, node_id, hidden: random.chance(0.5) };
  if (roll < 90) {
    const mask = () => random.below(0x10000);
    return { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: mask(), bubble_mask: mask(), passive_mask: mask(), prevent_default_mask: mask() };
  }
  const acks = [...draft.sim.pending_event_acks].filter(([seq, ack]) => !draft.used.has(seq) &&
    draft.nodes.get(ack.node_id.index)?.id.gen === ack.node_id.gen);
  if (acks.length > 0 && roll < 94) {
    const [event_seq, ack] = random.pick(acks);
    draft.used.add(event_seq);
    return { opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: random.chance(0.5) };
  }
  const editable = all.filter(({ kind }) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA);
  const ack_edit_rev = random.below(6);
  if (editable.length > 0 && roll < 97) {
    return { opcode: C.OP_SET_EDIT_STATE, node_id: random.pick(editable).id, ack_edit_rev, sel_start_utf8: random.below(9),
      sel_end_utf8: random.below(9), sel_start_utf16: random.below(9), sel_end_utf16: random.below(9),
      ime_behavior: random.below(3), edit_flags: random.below(4) };
  }
  const texts = [...editable, ...all.filter(({ kind }) => kind === C.NODE_KIND_TEXT || kind === C.NODE_KIND_TEXT_SPAN)];
  if (texts.length === 0) return { opcode: C.OP_SET_HIDDEN, node_id, hidden: true };
  const text_flags = random.below(2);
  return { opcode: C.OP_SET_TEXT, node_id: random.pick(texts).id, text_flags, ack_edit_rev: text_flags ? ack_edit_rev : 0, text: random.pick(TEXTS) };
}

/** An operation that names IDs of every sort in any place, so several checks can fail at once. */
function wildOp(random, draft) {
  const slots = [...draft.sim.slots.values()];
  const ids = [
    () => NULL_ID,
    ...Array.from({ length: 4 }, () => () => random.pick(draft.all())?.id ?? NULL_ID),
    () => random.pick(draft.gone) ?? NULL_ID,
    () => { const s = random.pick(slots); return s ? { index: s.index, gen: s.gen } : NULL_ID; },
    () => { const s = random.pick(slots); return s ? { index: s.index, gen: s.gen === C.MAX_NODE_GEN ? 1 : s.gen + 1 } : NULL_ID; },
    () => ({ index: 2000 + random.below(3), gen: 1 + random.below(2) }),
  ];
  const any = () => random.pick(ids)();
  const some = () => {
    const id = any();
    return id.index === 0 ? { index: 2000, gen: 1 } : id;
  };
  const node_id = some();
  return random.pick([
    () => ({ opcode: C.OP_CREATE_NODE, node_id, node_kind: random.pick(KINDS), initial_flags: 0 }),
    () => ({ opcode: C.OP_CREATE_NODE, node_id: random.pick(PRESET.map(({ index }) => ({ index, gen: C.MAX_NODE_GEN }))), node_kind: 1, initial_flags: 0 }),
    () => ({ opcode: C.OP_CREATE_NODE, node_id: random.pick(draft.gone) ?? node_id, node_kind: 1, initial_flags: 0 }),
    () => ({ opcode: C.OP_INSERT_BEFORE, parent: any(), child: some(), before_sibling: any() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: NULL_ID, child: some(), before_sibling: some() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: any(), child: some(), before_sibling: any() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: any(), child: some(), before_sibling: NULL_ID }),
    () => ({ opcode: C.OP_REMOVE_CHILD, parent: any(), child: some() }),
    () => ({ opcode: C.OP_DELETE_SUBTREE, node_id }),
    () => ({ opcode: C.OP_SET_HIDDEN, node_id, hidden: true }),
    () => ({ opcode: C.OP_SET_TEXT, node_id, text_flags: 0, ack_edit_rev: 0, text: 'wild' }),
    () => ({ opcode: C.OP_SET_EDIT_STATE, node_id, ack_edit_rev: 9, sel_start_utf8: 0, sel_end_utf8: 0, sel_start_utf16: 0, sel_end_utf16: 0, ime_behavior: 0, edit_flags: 0 }),
    () => ({ opcode: C.OP_SET_PROPS, node_id, mode_flags: 1, entries: [] }),
    () => ({ opcode: C.OP_SET_STYLE, node_id, style_flags: 2, style_table_version: 0, style_table_id: 0, overrides: [] }),
    () => ({ opcode: C.OP_SET_A11Y, node_id, a11y_flags: 0, role: 1, present_mask: 1, clear_mask: 0, state_flags: 0 }),
    () => ({ opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 1, bubble_mask: 0, passive_mask: 0, prevent_default_mask: 0 }),
    () => {
      const [event_seq, ack] = random.pick([...draft.sim.pending_event_acks]) ?? [1n, { node_id: NULL_ID, event_bit: 1 }];
      const wrong = random.pick([{ event_seq: event_seq + 1000n }, { event_bit: ack.event_bit << 1 }, { node_id: any() }, {}]);
      return { opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: true, ...wrong };
    },
  ])();
}

function randomCommit(random, sim, shape) {
  const draft = new Draft(sim);
  const ops = Array.from({ length: random.below(12) }, () => validOp(random, draft, shape));
  if (random.chance(0.35)) {
    const wild = Array.from({ length: 1 + random.below(2) }, () => wildOp(random, draft));
    ops.splice(random.chance(0.7) ? ops.length : random.below(ops.length + 1), 0, ...wild);
  }
  const payload = encodeOpsPayload(ops);
  if (payload.length > 0 && random.chance(0.04)) payload[random.below(payload.length)] ^= 1 << random.below(8);
  return { ops, op_count: ops.length + (random.chance(0.02) ? 1 : 0), payload };
}

// --- The model -------------------------------------------------------------------------------

const describePending = (sim) => Array.from(sim.pending_event_acks, ([seq, { node_id, event_bit }]) =>
  `${seq}:${node_id.index}:${node_id.gen}:${event_bit}`).join(',');

const describeState = (sim) =>
  `${BigInt(sim.canonicalTreeHashHex())} ${sim.allocatorSnapshot()} pending=${describePending(sim)}`;

// What the bridge sends for a new class or new props: everything the node had goes, and new values come.
const REPLACES_STYLE = 'styles replaced';
const REPLACES_PROPS = 'props replaced';
const ROLLED_BACK = ', then rolled back';
const REPLACEMENTS = [REPLACES_STYLE, REPLACES_STYLE + ROLLED_BACK, REPLACES_PROPS, REPLACES_PROPS + ROLLED_BACK];

/**
 * Finds the operations that replace all overrides or props of a node that had some. Looks only at
 * the first such change to a node in a commit, because only then is it known what the node had.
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
    return replaces ? [{ i, name: isStyle ? REPLACES_STYLE : REPLACES_PROPS }] : [];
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
  const acks = res.event_acks.map((a) => `${a.event_seq}:${a.node_id.index}:${a.node_id.gen}:${a.event_bit}:${a.prevented}`).join(',');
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
    add(`preset ${index}`, (w) => { w.u8(2); w.nodeId({ index, gen }); w.u8(state); }, `preset ${describeState(sim)}`);
  }
  let eventSeq = 0n;
  const outside = {
    // Mostly events for nodes that can take one. The model limits the table before it records an event.
    pending() {
      const target = random.pick([...sim.nodes.values()]);
      if (!target) return;
      eventSeq += 1n + BigInt(random.below(3));
      const event_bit = random.pick(EVENT_BITS);
      const node_id = { ...target.id };
      const room = sim.pending_event_acks.size < C.MAX_PENDING_EVENT_ACKS;
      if (room) sim.pending_event_acks.set(eventSeq, { node_id, event_bit });
      add(`pending ${eventSeq}`, (w) => { w.u8(3); w.u64(eventSeq); w.nodeId(node_id); w.u32(event_bit); },
        `pending ${room} ${describeState(sim)}`);
    },
    edit() {
      const target = random.pick([...sim.nodes.values()].filter(({ kind }) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA));
      if (!target) return;
      target.edit_rev += 1n;
      target.text = random.pick(TEXTS);
      target.sel_start_utf8 = target.sel_end_utf8 = target.sel_start_utf16 = target.sel_end_utf16 = random.below(5);
      const selection = target.sel_start_utf8;
      add(`edit ${target.id.index}`, (w) => {
        w.u8(4);
        w.nodeId(target.id);
        w.u64(target.edit_rev);
        for (let i = 0; i < 4; i++) w.u32(selection);
        w.utf8Str(target.text);
      }, `edit true ${describeState(sim)}`);
    },
    resync() {
      rebuildModel(sim);
      add('resync', (w) => w.u8(5), `resync ${describeState(sim)}`);
    },
  };
  for (let i = 0; i < commits; i++) {
    const seq = sim.latest_applied_commit + 1n;
    const commit = randomCommit(random, sim, shape);
    const { code, line } = applyToModel(sim, seq, commit, seen);
    count(seen, code);
    add(`commit ${seq}`, (w) => {
      w.u8(6);
      w.u64(seq);
      w.u32(commit.op_count);
      w.u32(commit.payload.length);
      w.bytes(commit.payload);
    }, `${line} ${describeState(sim)}`);
    steps.at(-1).ops = commit.ops;
    for (let n = random.below(3); n > 0; n--) outside.pending();
    if (random.chance(0.2)) outside.edit();
    if (random.chance(code === 0 ? 0.004 : 0.05)) outside.resync();
  }
  return steps;
}

// --- Comparing -------------------------------------------------------------------------------

const MEASURE = 7;

function buildProgram(dir, asan) {
  const out = path.join(dir, 'tree-check');
  const args = ['build', 'breact.tree_check.main', '-o', out, ...(asan ? ['--dev', '--asan'] : ['--release'])];
  const built = spawnSync('blood', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`blood ${args.join(' ')} failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

function runProgram(program, steps) {
  const run = spawnSync(program, { input: Buffer.concat(steps.map(({ bytes }) => bytes)), encoding: 'utf8', maxBuffer: 1 << 30 });
  if (run.error) throw run.error;
  // The first line of a crash has no end, and the first root gives no line.
  return { lines: ['root', ...run.stdout.split('\n').slice(0, -1)], status: run.status ?? run.signal, stderr: run.stderr };
}

// Every step before the first wrong one agreed, so the steps up to it are the shortest failing prefix.
function reportFailure(seed, steps, wrong, run) {
  const json = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  console.error(`FAIL: seed ${seed}, step ${wrong} of ${steps.length} (${steps[wrong]?.name ?? 'after the last'})`);
  console.error(`  model: ${steps[wrong]?.line}\n  Blood: ${run.lines[wrong] ?? `nothing, exit ${run.status}\n${run.stderr}`}`);
  console.error('The shortest failing prefix:');
  for (const { name, ops } of steps.slice(0, wrong + 1)) console.error(`  ${name}${ops ? ` ${json(ops)}` : ''}`);
  console.error(`Repeat it with: node scripts/compare-tree.mjs --first ${seed} --seeds 1`);
}

function main() {
  const { values } = parseArgs({ options: {
    seeds: { type: 'string', default: '60' },
    first: { type: 'string', default: '1' },
    commits: { type: 'string', default: '250' },
    asan: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
  } });
  const [seeds, first, commits] = [values.seeds, values.first, values.commits].map(Number);
  const started = performance.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-check-'));
  const seen = new Map();
  try {
    const program = buildProgram(dir, values.asan);
    if (values.measure) {
      execFileSync(program, { input: Buffer.of(MEASURE), stdio: ['pipe', 'inherit', 'inherit'] });
      return;
    }
    for (let seed = first; seed < first + seeds; seed++) {
      const steps = sequence(seed, commits, seen);
      const run = runProgram(program, steps);
      const wrong = steps.findIndex(({ line }, i) => line !== run.lines[i]);
      if (wrong >= 0 || run.status !== 0 || run.lines.length !== steps.length) {
        reportFailure(seed, steps, wrong < 0 ? steps.length : wrong, run);
        process.exitCode = 1;
        return;
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const names = new Map([...APPLY_ERRORS.map((code) => [code, C.ERROR_NAMES[code]]), ...REPLACEMENTS.map((name) => [name, name])]);
  const missing = [...names.keys()].filter((what) => !seen.has(what)).map((what) => names.get(what));
  if (seeds * commits >= 10000) assert.deepEqual(missing, [], 'some cases never happened');
  const total = seeds * commits;
  const applied = seen.get(0) ?? 0;
  const refused = APPLY_ERRORS.reduce((sum, code) => sum + (seen.get(code) ?? 0), 0);
  const counts = Array.from(names, ([what, name]) => `${name} ${seen.get(what) ?? 0}`).join('; ');
  console.log(`ok: ${total} commits from ${seeds} seeds match the model in ${((performance.now() - started) / 1000).toFixed(1)} s ` +
    `(${applied} applied; ${total - applied - refused} undecodable; ${counts})`);
}

main();
