#!/usr/bin/env node
/**
 * Compares the scheduler of one root in `pkg/core` with `RootSim`, the reference model.
 *
 * Random transitions run through both, valid and invalid ones. After every step the outcome, every
 * frame that a host would send and the whole state of the root must be equal. A full run also checks
 * that every outcome of the model occurred.
 *
 *   node scripts/compare-scheduler.mjs [--seeds N] [--first SEED] [--steps N] [--asan | --wasm]
 *   node scripts/compare-scheduler.mjs --measure
 *
 * --measure times a commit that changes one node of trees of two sizes, and the largest commit that
 * the spec allows. It takes the peak memory from GNU time.
 * Without --asan the program is a release build, and with --wasm a WebAssembly module. It needs `blood` on PATH.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  C,
  REPO_ROOT,
  encodeCommitChunkRawForTesting,
  encodeControlFrame,
  encodeEventFrame,
  encodeOpsPayload,
} from './wire-v1-codec.mjs';
import { MirroredRoot, Recorder } from './mirrored-root.mjs';
import { NULL_ID, PRESET, randomCommit, randomFrom } from './random-commits.mjs';
import { compareRandom, compareSeeds } from './random-comparison.mjs';
import { runMeasurement, spawnWithInput, withProgram } from './tree-check.mjs';

const LAST = C.U64_MAX_SENTINEL;
const FULL = C.MAX_PENDING_EVENT_ACKS;
const VECTORS = path.join(REPO_ROOT, 'wire', 'v1', 'vectors');

const MALFORMED = JSON.parse(fs.readFileSync(path.join(VECTORS, 'manifest.json'), 'utf8')).malformed
  .map(({ relPath }) => new Uint8Array(fs.readFileSync(path.join(VECTORS, relPath))))
  .map((bytes) => ({ bytes, kind: bytes[6] | (bytes[7] << 8) }));
const MALFORMED_COMMITS = MALFORMED.filter(({ kind }) => kind !== C.FRAME_KIND_CONTROL && kind !== C.FRAME_KIND_EVENT);
const MALFORMED_REQUESTS = MALFORMED.filter(({ kind }) => kind !== C.FRAME_KIND_COMMIT);

// Every counter in a request starts at 1.
const COUNTERS = ['root_incarnation', 'structural_epoch', 'commit_seq', 'resize_epoch', 'event_seq'];
const within = (value) => (value > LAST ? LAST : value < 1n ? 1n : value);

const size = (random) => ({ width_milli: random.below(2000000), height_milli: random.below(2000000), dpi_scale_milli: 1000 + random.below(3) * 500 });

/** Damages one byte, or cuts the frame short, or lengthens it. */
function damage(random, frame) {
  const roll = random.below(10);
  if (roll === 0) return frame.slice(0, random.below(frame.length));
  if (roll === 1) return Uint8Array.of(...frame, 0);
  const bytes = Uint8Array.from(frame);
  bytes[random.below(random.chance(0.5) ? Math.min(60, bytes.length) : bytes.length)] ^= 1 << random.below(8);
  return bytes;
}

/** One root, with the commit that is being delivered to it. */
class Player {
  constructor(seed) {
    this.random = randomFrom(seed);
    this.shape = ['mixed', 'deep', 'wide'][seed % 3];
    this.nearLast = seed % 4 === 0;
    this.floods = seed % 3 === 0;
    this.incarnation = 5n;
    this.requests = 0n;
    this.mount();
  }

  mount() {
    const { random } = this;
    const near = () => (this.nearLast && random.chance(0.6) ? LAST - BigInt(random.below(6)) : 1n);
    this.incarnation += 1n;
    this.sim = new MirroredRoot(1 + random.below(3), this.incarnation, near(), near(), size(random));
    this.sim.last_tree_event_seq = near() - 1n;
    const applied = near();
    if (applied > 1n) this.sim.latest_applied_commit = this.sim.last_bound_commit = this.sim.acked_delete_seq = applied - 1n;
    for (const { index, gen, state } of PRESET) this.sim.preAdvanceSlot(index, gen, state);
    this.sending = null;
    this.late = []; // Frames and labels of the past, which may still arrive.
  }

  label() {
    const { root_id, root_incarnation, structural_epoch } = this.sim;
    return { root_id, root_incarnation, structural_epoch };
  }

  /** Changes one or two of the names in a request, so that the order of the checks shows as well. */
  mislabel(request, more = []) {
    const { random } = this;
    const near = (value) => random.pick([value - 1n, value + 1n]);
    const wrongs = [
      (r) => { r.root_id += 1; },
      (r) => { r.root_incarnation = near(r.root_incarnation); },
      (r) => { r.structural_epoch = near(r.structural_epoch); },
      ...more,
    ];
    const wrong = { ...request };
    for (let n = 1 + random.below(2); n > 0; n--) random.pick(wrongs)(wrong);
    wrong.structural_epoch = within(wrong.structural_epoch);
    return wrong;
  }

  maybeWrong(request, chance, more) {
    return this.random.chance(chance) ? this.mislabel(request, more) : request;
  }

  // --- Commits ---

  bind() {
    const { sim, random } = this;
    const commit_seq = sim.last_bound_commit + 1n;
    const other = () => random.pick([0n, sim.latest_applied_commit, sim.last_bound_commit, commit_seq + 1n, LAST + 1n]);
    const binding = this.maybeWrong({ ...this.label(), commit_seq }, 0.15, [(b) => { b.commit_seq = other(); }, (b) => { b.commit_seq = other(); }]);
    // No sequence can be larger than the one after the last.
    if (binding.commit_seq > LAST + 1n) binding.commit_seq = LAST + 1n;
    sim.bindCommit(binding);
  }

  /** The frames of the next commit that the root waits for. */
  prepare() {
    const { sim, random } = this;
    const { payload, op_count } = this.commitFor();
    const chunk_count = random.chance(0.5) || payload.length < 2 ? 1 : 2 + random.below(Math.min(5, payload.length - 1));
    const cuts = [...new Set(Array.from({ length: chunk_count - 1 }, () => 1 + random.below(payload.length - 1)))].sort((a, b) => a - b);
    const parts = [0, ...cuts].map((from, i) => payload.slice(from, cuts[i] ?? payload.length));
    const binding = { ...this.label(), commit_seq: sim.latest_applied_commit + 1n };
    const frames = parts.map((part, chunk_index) => ({ ...binding, chunk_index, chunk_count: parts.length, op_count, payload: part }));
    this.sending = { binding, frames, next: 0 };
  }

  commitFor() {
    const { sim, random } = this;
    const pending = [...sim.pending_event_acks];
    const blocked = sim.blocked_tree_event;
    if (blocked && random.chance(0.3)) {
      return { payload: encodeOpsPayload([{ opcode: C.OP_DELETE_SUBTREE, node_id: blocked.target_node }]), op_count: 1 };
    }
    if (this.floods && pending.length > 100 && random.chance(0.3)) {
      const ops = pending.slice(0, 1 + random.below(4)).map(([event_seq, ack]) => ({ opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: true }));
      return { payload: encodeOpsPayload(ops), op_count: ops.length };
    }
    if (random.chance(0.01)) {
      const node_id = { index: 1, gen: 1 };
      const entries = [{ key: '', val_kind: C.PROP_VAL_SET_NULL }];
      return { payload: encodeOpsPayload([{ opcode: C.OP_SET_PROPS, node_id, mode_flags: 0, entries }]), op_count: 1 };
    }
    return randomCommit(random, sim, this.shape);
  }

  deliver() {
    const { sim, random } = this;
    const next = sim.latest_applied_commit + 1n;
    if (next > sim.last_bound_commit && random.chance(0.95)) return this.bind();
    if (!this.sending || this.sending.binding.commit_seq !== next || this.sending.binding.structural_epoch !== sim.structural_epoch) {
      if (next > LAST) return this.bind();
      this.prepare();
    }
    const { binding, frames, next: at } = this.sending;
    const send = (frame, as = binding) => {
      const bytes = encodeCommitChunkRawForTesting(frame);
      this.late.push([as, bytes]);
      return sim.applyCommitFrameBytes(random.chance(0.01) ? damage(random, bytes) : bytes, as);
    };
    if (random.chance(0.95)) {
      this.sending.next = (at + 1) % frames.length;
      return void send(frames[at]);
    }
    const other = random.pick(frames);
    random.pick([
      () => send(other),
      () => send(frames[at], this.mislabel(binding, [(b) => { b.commit_seq = random.pick([0n, next - 1n, next + 1n, sim.last_bound_commit + 1n, LAST + 1n]); }])),
      () => send(this.mislabel(frames[at], [
        (f) => { f.commit_seq = f.commit_seq > 0n ? f.commit_seq - 1n : 0n; },
        (f) => { f.commit_seq = f.commit_seq < LAST ? f.commit_seq + 1n : LAST; },
        (f) => { f.op_count += 1; },
        (f) => { f.chunk_count += 1; },
        (f) => { f.chunk_count += 1; f.chunk_index += 1; },
      ])),
      () => send({ ...frames[at], chunk_index: 0, chunk_count: 1 }),
      // The frame and what it was sent as agree, but skip a commit.
      () => { if (next < LAST) send({ ...frames[at], commit_seq: next + 1n }, { ...binding, commit_seq: next + 1n }); },
      () => send({ ...frames[at], commit_seq: next - 1n }),
      () => send({ ...frames[at], commit_seq: within(next + 1n) }),
      () => sim.applyCommitFrameBytes(random.pick(MALFORMED_COMMITS).bytes, binding),
      () => sim.applyCommitFrameBytes(random.pick(MALFORMED).bytes, binding),
    ])();
  }

  abort() {
    const { sim } = this;
    const binding = { ...this.label(), commit_seq: sim.latest_applied_commit + 1n };
    sim.abortCommit(this.maybeWrong(binding, 0.5, [
      (b) => { b.commit_seq = sim.latest_applied_commit; },
      (b) => { b.commit_seq = sim.last_bound_commit + 1n; },
    ]));
  }

  /** A frame or an abort from an earlier commit, epoch or mount. */
  arriveLate() {
    const [binding, bytes] = this.random.pick(this.late) ?? [];
    if (!binding) return;
    if (this.random.chance(0.3)) this.sim.abortCommit(binding);
    else this.sim.applyCommitFrameBytes(bytes, binding);
  }

  // --- Requests and sizes ---

  anyNode() {
    const { sim, random } = this;
    const live = [...sim.nodes.values()].map(({ id }) => id);
    const slot = random.pick([...sim.slots.values()]);
    return random.pick([...live.slice(0, 8), { index: slot?.index ?? 7, gen: slot?.gen ?? 1 }, { index: slot?.index ?? 7, gen: 9 }, { index: 3000, gen: 1 }]);
  }

  send(kind, request, laidOutLater = false) {
    const { random } = this;
    const frame = { ...request };
    for (const field of COUNTERS) {
      if (field in frame) frame[field] = within(frame[field]);
    }
    const bytes = kind === C.FRAME_KIND_CONTROL ? encodeControlFrame(frame) : encodeEventFrame(frame);
    this.sim.receive(random.chance(0.02) ? damage(random, bytes) : bytes, kind, laidOutLater);
  }

  measure() {
    const { sim, random } = this;
    const { latest_applied_commit: applied, last_bound_commit: bound, resize_epoch } = sim;
    const again = [...sim.active_measures.keys()];
    const isRepeat = again.length > 0 && random.chance(0.08);
    if (!isRepeat) this.requests += 1n;
    const commit_seq = within(random.pick([applied, applied, applied + 1n, applied + 1n, bound, bound + 1n, applied - 1n]));
    const request = { ctrl_kind: C.CTRL_MEASURE_REQ, ...this.label(), resize_epoch, commit_seq,
      request_id: isRepeat ? random.pick(again) : this.requests, node_id: this.anyNode() };
    this.send(C.FRAME_KIND_CONTROL, this.maybeWrong(request, 0.15, [
      (r) => { r.resize_epoch -= 1n; },
      (r) => { r.resize_epoch += 1n; },
    ]), random.chance(0.5));
  }

  finish() {
    const open = [...this.sim.active_measures.keys()];
    this.sim.dequeueMeasure(open.length > 0 && this.random.chance(0.8) ? this.random.pick(open) : BigInt(this.random.below(Number(this.requests) + 2)));
  }

  resize() {
    const { sim, random } = this;
    const event = { ...this.label(), event_seq: random.chance(0.01) ? LAST : 1n + BigInt(random.below(1000)), timestamp_us: 7n,
      old_resize_epoch: sim.resize_epoch, ...size(random) };
    const { structural_epoch: _, ...wrong } = this.maybeWrong(event, 0.15, [
      (e) => { e.old_resize_epoch -= 1n; },
      (e) => { e.old_resize_epoch += 1n; },
    ]);
    wrong.old_resize_epoch = within(wrong.old_resize_epoch);
    const next = { ...wrong, new_resize_epoch: wrong.old_resize_epoch + 1n };
    if (random.chance(0.5) || next.new_resize_epoch > LAST) return void sim.resize(next);
    this.send(C.FRAME_KIND_EVENT, { ...next, event_kind: C.EV_RESIZE });
  }

  present() {
    const { sim, random } = this;
    const request = { ctrl_kind: C.CTRL_PRESENT_AUTH, ctrl_flags: random.chance(0.7) ? C.PRESENT_FLAG_NO_CORRECTION_NEEDED : 0, ...this.label(),
      resize_epoch: sim.resize_epoch, commit_seq: sim.latest_applied_commit };
    const wrong = this.maybeWrong(request, 0.25, [
      (r) => { r.commit_seq -= 1n; },
      (r) => { r.commit_seq += 1n; },
      (r) => { r.resize_epoch -= 1n; },
      (r) => { r.resize_epoch += 1n; },
    ]);
    this.send(C.FRAME_KIND_CONTROL, wrong);
  }

  // --- Recovery and closing ---

  resync() {
    this.sim.resync(this.maybeWrong(this.label(), 0.3));
  }

  close() {
    const { root_id, root_incarnation } = this.maybeWrong(this.label(), 0.5);
    this.send(C.FRAME_KIND_EVENT, { event_kind: C.EV_CLOSE, root_id, root_incarnation, event_seq: 3n, timestamp_us: 4n, close_reason: C.CLOSE_REASON_USER });
  }

  // --- Events ---

  input(target_node) {
    const { random } = this;
    const one = (count) => 1 + random.below(count);
    const text = random.pick(['', 'a', 'é漢🙂']);
    const point = { x_milli: random.below(9) - 4, y_milli: 5 };
    // Only text always has a node.
    const node = target_node === NULL_ID ? this.anyNode() : target_node;
    return { target_node, ...random.pick([
      () => ({ event_kind: C.EV_POINTER, phase: one(6), button: random.below(6), pointer_type: one(3), pointer_id: one(9), mods: random.below(0x80), ...point }),
      () => ({ event_kind: C.EV_KEY, phase: one(2), key_flags: random.below(4), mods: 1, key_code: one(99), key: text, code: 'KeyA' }),
      () => ({ event_kind: C.EV_INPUT, target_node: node, edit_rev: BigInt(one(9)), sel_start_utf8: 1, sel_end_utf8: 2, sel_start_utf16: 3, sel_end_utf16: 4, input_kind: one(2), text }),
      () => ({ event_kind: C.EV_IME, target_node: node, ime_phase: text ? one(2) : one(3), cursor_start_utf8: 1, cursor_end_utf8: 2, cursor_start_utf16: 3, cursor_end_utf16: 4, text }),
      () => ({ event_kind: C.EV_SCROLL, scroll_x_milli: -(1n << 40n), scroll_y_milli: 5n, delta_x_milli: -1, delta_y_milli: 2, scroll_phase: random.below(5), viewport_w_milli: 3, viewport_h_milli: 4 }),
      () => ({ event_kind: C.EV_FOCUS, focus_kind: one(4), related_node: random.chance(0.5) ? NULL_ID : this.anyNode() }),
    ])() };
  }

  event() {
    const { sim, random } = this;
    const blocked = sim.blocked_tree_event;
    if (blocked && random.chance(0.6)) {
      this.send(C.FRAME_KIND_EVENT, random.chance(0.9) ? blocked : { ...blocked, timestamp_us: 99n });
      return;
    }
    const target = random.pick([() => this.anyNode(), () => this.anyNode(), () => NULL_ID])();
    const event = { ...this.label(), timestamp_us: BigInt(random.below(1000)), ...this.input(target),
      event_seq: within(sim.last_tree_event_seq + 1n + BigInt(random.below(2))) };
    this.send(C.FRAME_KIND_EVENT, this.maybeWrong(event, 0.12, [(e) => { e.event_seq = sim.last_tree_event_seq; }]));
  }

  /** Fills the table of acknowledgments, so that an event has to wait. */
  flood() {
    const { sim } = this;
    const { size: acks } = sim.pending_event_acks;
    // It is worth its steps from the start, or if little is missing.
    const isPartlyFull = acks > 0 && acks < FULL - 10;
    const target = [...sim.nodes.values()].find((node) => node.prevent_default_mask & C.EVENT_MASK_KEY_DOWN);
    if (!target || isPartlyFull || sim.last_tree_event_seq > LAST - 1000n) return;
    for (let i = 0; i <= FULL && sim.alive && !sim.blocked_tree_event; i++) {
      const event = { ...this.label(), event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, target_node: target.id, timestamp_us: 0n,
        event_seq: sim.last_tree_event_seq + 1n, key: 'a', code: 'KeyA' };
      sim.receive(encodeEventFrame(event), C.FRAME_KIND_EVENT);
    }
  }

  /** Lets go of an answered event or of the waiting event's node, and offers the event again. */
  unblock() {
    const { sim, random } = this;
    const { blocked_tree_event: blocked, latest_applied_commit: applied } = sim;
    const [oldest] = sim.pending_event_acks;
    if (sim.requires_resync || !oldest || applied === LAST) return this.event();
    const [event_seq, ack] = oldest;
    const op = random.chance(0.5) ? { opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: true } : { opcode: C.OP_DELETE_SUBTREE, node_id: blocked.target_node };
    const binding = { ...this.label(), commit_seq: applied + 1n };
    sim.bindCommit(binding);
    sim.applyCommitFrameBytes(encodeCommitChunkRawForTesting({ ...binding, chunk_index: 0, chunk_count: 1, op_count: 1, payload: encodeOpsPayload([op]) }), binding);
    if (sim.alive) this.send(C.FRAME_KIND_EVENT, blocked);
  }

  broken() {
    if (this.random.chance(0.1)) {
      // No golden frame has this error.
      const bytes = encodeEventFrame({ ...this.label(), event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, target_node: { index: 1, gen: 1 }, timestamp_us: 0n,
        event_seq: 1n, key: 'a', code: 'KeyA' });
      bytes[bytes.lastIndexOf('K'.charCodeAt(0))] = 0xff;
      this.sim.receive(bytes, C.FRAME_KIND_EVENT);
      return;
    }
    const { bytes, kind } = this.random.pick(MALFORMED_REQUESTS);
    this.sim.receive(bytes, kind === C.FRAME_KIND_EVENT ? kind : C.FRAME_KIND_CONTROL);
  }

  wrongDirection() {
    this.send(C.FRAME_KIND_CONTROL, { ctrl_kind: C.CTRL_COMMIT_REJECTED, ...this.label(), commit_seq: 1n, error_code: 1, failed_op_index: 0 });
  }

  step() {
    const { sim, random } = this;
    if (!sim.alive && random.chance(0.3)) return this.mount();
    if (sim.requires_resync && random.chance(0.3)) return this.resync();
    if (this.floods && random.chance(0.02)) {
      this.flood();
      // The table is still almost full, so the next event soon waits as well.
      while (sim.blocked_tree_event && random.chance(0.9)) {
        this.unblock();
        this.flood();
      }
      return;
    }
    if (sim.blocked_tree_event && random.chance(0.1)) return this.unblock();
    if (sim.blocked_tree_event && random.chance(0.4)) return random.chance(0.5) ? this.event() : this.deliver();
    if (sim.rebuilding && sim.latest_applied_commit > 0n && random.chance(0.4)) return this.present();
    let roll = random.below(ACTIONS_TOTAL);
    const [, action] = ACTIONS.find(([weight]) => (roll -= weight) < 0);
    return this[action]();
  }
}

const ACTIONS = [[8, 'bind'], [34, 'deliver'], [1, 'abort'], [2, 'arriveLate'], [14, 'measure'], [7, 'finish'], [5, 'resize'],
  [14, 'present'], [2, 'resync'], [0.5, 'close'], [16, 'event'], [1, 'broken'], [0.3, 'wrongDirection'], [1, 'replaceSize']];
const ACTIONS_TOTAL = ACTIONS.reduce((sum, [weight]) => sum + weight, 0);

Player.prototype.replaceSize = function replaceSize() {
  this.sim.replaceUnreadSize(size(this.random));
};

// --- What must have happened ---

const named = (codes) => codes.map((code) => C.ERROR_NAMES[code]);
const MOUNT_ERRORS = named([C.ERR_ROOT_CLOSED, C.ERR_ROOT_MISMATCH, C.ERR_STALE_INCARNATION]);
const EPOCH_ERRORS = named([C.ERR_RESYNC_REQUIRED, C.ERR_STALE_STRUCTURAL_EPOCH]);
const BINDING_ERRORS = [...MOUNT_ERRORS, ...EPOCH_ERRORS, ...named([C.ERR_DUPLICATE_COMMIT_SEQ, C.ERR_COMMIT_SEQ_GAP])];
const NODE_ERRORS = named([C.ERR_NODE_NOT_FOUND, C.ERR_GENERATION_MISMATCH]);
const FRAME_ERRORS = named([C.ERR_TRUNCATED, C.ERR_BAD_MAGIC, C.ERR_UNSUPPORTED_VERSION, C.ERR_RESERVED_BITS_NON_ZERO, C.ERR_UNKNOWN_FRAME_KIND,
  C.ERR_TRAILING_BYTES, C.ERR_PAYLOAD_LENGTH_MISMATCH, C.ERR_INVALID_HEADER_FIELD, C.ERR_UNKNOWN_OPCODE, C.ERR_BAD_NODE_ID, C.ERR_INVALID_UTF8,
  C.ERR_INVALID_ENUM_VALUE]);
const COMMIT_ERRORS = [...FRAME_ERRORS, ...NODE_ERRORS, ...named([C.ERR_LIMIT_EXCEEDED, C.ERR_UNSUPPORTED_TX_GROUP, C.ERR_INVALID_CHUNK_HEADER,
  C.ERR_CONFLICTING_FLAGS, C.ERR_INVALID_PROP_KEY, C.ERR_CHUNK_HEADER_MISMATCH, C.ERR_CHUNK_OUT_OF_ORDER, C.ERR_DUPLICATE_CHUNK, C.ERR_DUPLICATE_COMMIT_SEQ,
  C.ERR_COMMIT_SEQ_GAP, C.ERR_STALE_INCARNATION, C.ERR_STALE_STRUCTURAL_EPOCH, C.ERR_ROOT_MISMATCH, C.ERR_UNMATCHED_EVENT_ACK, C.ERR_NODE_ALREADY_EXISTS,
  C.ERR_SLOT_RETIRED, C.ERR_REUSE_BEFORE_ACK, C.ERR_ALREADY_ATTACHED, C.ERR_CYCLE_DETECTED, C.ERR_INVALID_SIBLING, C.ERR_NOT_CHILD_OF_PARENT,
  C.ERR_NODE_KIND_MISMATCH])];
const refused = (names) => names.map((name) => `refused ${name}`);

const EXPECTED = {
  bind: ['bound', 'exhausted', 'closes measures', ...refused(BINDING_ERRORS)],
  deliver: ['staged', 'accepted', 'answers measures', 'closes measures', ...refused(BINDING_ERRORS), ...COMMIT_ERRORS.map((name) => `rejected ${name}`), 'closed ERR_TRUNCATED'],
  abort: ['closes measures', 'rejected ERR_TRUNCATED', 'closed ERR_TRUNCATED', ...refused(BINDING_ERRORS)],
  measure: ['waiting', 'ready', 'ready ok', 'ready invalid node', 'closed', 'refused ERR_INVALID_HEADER_FIELD'],
  finish: ['answered ok', 'answered invalid node', 'waiting', 'ignored'],
  resize: ['resized', 'exhausted', 'closes measures', ...refused([...MOUNT_ERRORS, 'ERR_INVALID_HEADER_FIELD'])],
  replace: ['replaced'],
  present: ['authorized', ...refused([...MOUNT_ERRORS, ...EPOCH_ERRORS, 'ERR_COMMIT_NOT_APPLIED', 'ERR_STALE_PRESENT_AUTH', 'ERR_PRESENT_SUPPRESSED'])],
  resync: ['resynced', 'ignored', 'exhausted'],
  close: ['closed', 'closes measures', ...refused(MOUNT_ERRORS)],
  event: ['delivered true', 'delivered false', 'exhausted', 'closes measures', 'blocked one delivered', 'blocked one rejected',
    ...refused([...MOUNT_ERRORS, ...EPOCH_ERRORS, ...NODE_ERRORS, 'ERR_STALE_EVENT', 'ERR_LIMIT_EXCEEDED'])],
  broken: [...FRAME_ERRORS, 'ERR_LIMIT_EXCEEDED'].map((name) => `unreadable ${name}`),
};

// Codes that no transition of one root returns, and who does.
const ELSEWHERE = {
  ERR_OK: 'no error',
  ERR_UNKNOWN_ROOT: 'the host, which finds the root',
  ERR_COUNTER_EXHAUSTED: 'the outcome `exhausted`',
  ERR_STALE_MEASURE_BATCH: 'text measuring',
  ERR_HANDLE_INVALID: 'the JavaScript runtime',
  ERR_HANDLE_GEN_MISMATCH: 'the JavaScript runtime',
  ERR_HANDLE_OWNER_MISMATCH: 'the JavaScript runtime',
};

function checkCoverage(seen) {
  const expected = Object.entries(EXPECTED).flatMap(([name, outcomes]) => outcomes.map((outcome) => `${name}: ${outcome}`));
  assert.deepEqual(expected.filter((name) => !seen.has(name)), [], 'some outcomes never happened');
  const unlisted = [...seen.keys()].filter((name) => !expected.includes(name) && !name.startsWith('preset') && !name.startsWith('deliver: closed'));
  assert.deepEqual(unlisted, [], 'the list of outcomes is not complete');
  const returned = new Set(expected.map((name) => name.split(' ').at(-1)));
  const never = Object.values(C.ERROR_NAMES).filter((name) => !returned.has(name));
  assert.deepEqual(never.sort(), Object.keys(ELSEWHERE).sort());
  return expected.length;
}

// --- Running ---

const [MEASURE_SCHEDULER, MEASURE_LARGEST, LARGEST_SAMPLES] = [10, 11, 20];

function measure(program) {
  runMeasurement(program, Buffer.of(MEASURE_SCHEDULER));
  runMeasurement(program, Buffer.of(MEASURE_LARGEST, LARGEST_SAMPLES));
  const peak = (samples) => {
    const run = spawnWithInput('/usr/bin/time', ['-f', '%M', program], Buffer.of(MEASURE_LARGEST, samples));
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(`the memory measurement ended with ${run.status ?? run.signal}\n${run.stderr}`);
    if (!/^\d+\n$/.test(run.stderr)) throw new Error(`the memory measurement wrote this instead of a number:\n${run.stderr}`);
    return Number(run.stderr);
  };
  console.log(`peak memory: ${peak(0)} KiB with the tree alone, ${peak(1)} KiB with one of the largest commits`);
}

async function main() {
  const { values } = parseArgs({ options: {
    seeds: { type: 'string', default: '1000' },
    first: { type: 'string', default: '1' },
    steps: { type: 'string', default: '1000' },
    asan: { type: 'boolean', default: false },
    wasm: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
  } });
  if (values.measure && values.wasm) throw new Error('only compare-lane.mjs measures on Wasm');
  const [seeds, first, length] = [values.seeds, values.first, values.steps].map(Number);
  await withProgram(values, async (program) => {
    if (values.measure) return measure(program);
    await compareRandom({ url: import.meta.url, program, seeds, first, length, groups: Object.keys(EXPECTED), checkCoverage });
  });
}

function play(seed, length) {
  const recorder = MirroredRoot.recorder = new Recorder();
  const player = new Player(seed);
  while (recorder.steps.length < length) player.step();
  return recorder;
}

if (isMainThread) await main();
else parentPort.postMessage(compareSeeds(workerData, play));
