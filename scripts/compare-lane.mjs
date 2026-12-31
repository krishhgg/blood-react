#!/usr/bin/env node
/**
 * Compares the lane in `pkg/core` with `LaneSim`, the reference model of several roots on one
 * JavaScript thread, with their sizes and fonts.
 *
 * Random calls of JavaScript and of the host run through both, with one or two transfer slots, and
 * with a host on its own thread or on JavaScript's (`direct`). After every call the result, the message
 * that JavaScript reads and the whole state of the lane and its roots must be equal. A full run also
 * checks that every outcome occurred.
 *
 *   node scripts/compare-lane.mjs [--seeds N] [--first SEED] [--steps N] [--asan | --wasm]
 *   node scripts/compare-lane.mjs --measure [--wasm]
 *
 * --measure times one round of a small commit with 1 and with 32 roots. The module has no clock, so with
 * --wasm JavaScript times each call, and an empty call shows how much of that is the call itself.
 * Without --asan the program is a release build, and with --wasm a WebAssembly module. It needs `blood` on PATH.
 */

import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { C, RootSim, encodeCommitChunkRawForTesting, encodeOpsPayload } from './wire-v1-codec.mjs';
import { MirroredLane } from './mirrored-lane.mjs';
import { MirroredRoot, Recorder } from './mirrored-root.mjs';
import { compareRandom, compareSeeds } from './random-comparison.mjs';
import { NULL_ID, PRESET, randomCommit, randomFrom } from './random-commits.mjs';
import { runMeasurement, withProgram } from './tree-check.mjs';
import { WasmProgram } from './wasm-program.mjs';

const LAST = C.U64_MAX_SENTINEL;
const FULL = C.MAX_PENDING_EVENT_ACKS;

const size = (random) => ({ width_milli: random.below(2000000), height_milli: random.below(2000000), dpi_scale_milli: 1000 + random.below(3) * 500 });

/** JavaScript's side of one mount. `tree` is the root as it will be once the lane has handled everything. */
class Mount {
  constructor(sim, key, tree) {
    Object.assign(this, { sim, key, tree, resize_epoch: sim.resize_epoch, rejected: false, rest: [] });
  }

  label() {
    const { root_id, root_incarnation, structural_epoch } = this.tree;
    return { root_id, root_incarnation, structural_epoch };
  }
}

class Player {
  constructor(seed) {
    const random = this.random = randomFrom(seed);
    this.shape = ['mixed', 'deep', 'wide'][seed % 3];
    this.nearLast = seed % 5 === 0;
    this.floods = seed % 8 === 0;
    this.incarnations = [4n, 4n, 4n];
    this.requests = 0n;
    this.mounts = [];
    this.hostCloses = seed;
    this.lane = new MirroredLane({
      slots: 1 + random.below(2),
      events: random.pick([1, 3, 40]),
      direct: seed % 3 === 1,
      ...(random.chance(0.4) ? { buffer_bytes: 80 + random.below(400) } : {}),
      font_epoch: this.nearLast ? LAST - BigInt(random.below(4)) : 1n,
    });
    this.mount();
  }

  // --- JavaScript ---

  mount() {
    const { random, lane } = this;
    if (lane.roots.size >= 5) return;
    const near = () => (this.nearLast && random.chance(0.5) ? LAST - BigInt(random.pick([0, 0, 1, 2, 3, 4])) : 1n);
    const slot = random.below(this.incarnations.length);
    const args = [1 + slot, this.incarnations[slot] += 1n, near(), near(), size(random)];
    // With this many events left, the last one can be an event that waits for an acknowledgment.
    const events = this.floods && random.chance(0.6) ? LAST - BigInt(FULL + 1 + random.below(3)) : near() - 1n;
    const applied = near() - 1n;
    const [sim, tree] = [0, 1].map(() => {
      const root = new RootSim(...args);
      Object.assign(root, { last_tree_event_seq: events, latest_applied_commit: applied, last_bound_commit: applied, acked_delete_seq: applied });
      for (const { index, gen, state } of PRESET) root.preAdvanceSlot(index, gen, state);
      return root;
    });
    this.mounts = [...this.mounts.slice(-7), new Mount(sim, lane.mount(sim), tree)];
  }

  /** Mostly a root that is open for JavaScript, and sometimes one that has closed. */
  target() {
    const open = this.mounts.filter(({ key }) => this.lane.isOpen(key));
    return open.length === 0 || this.random.chance(0.04) ? this.random.pick(this.mounts) : this.random.pick(open);
  }

  /** Changes the epoch in a request. The key and the label always name the same mount. */
  maybeOld(label, chance = 0.04) {
    const old = label.structural_epoch - 1n;
    return old > 0n && this.random.chance(chance) ? { ...label, structural_epoch: old } : label;
  }

  commitFor(js) {
    const { random, floods } = this;
    const { sim, tree } = js;
    // An answer is due only for what the root still waits for.
    const isIdle = !this.lane.lane.some(({ key, kind }) => key === js.key && kind === 'chunk');
    tree.pending_event_acks = new Map(isIdle ? sim.pending_event_acks : []);
    if (floods && tree.nodes.size === 0) {
      return encodeAll(listener({ index: tree.high_water_index + 1, gen: 1 }));
    }
    if (sim.blocked_tree_event && random.chance(0.2)) return encodeAll([{ opcode: C.OP_DELETE_SUBTREE, node_id: sim.blocked_tree_event.target_node }]);
    const acks = [...tree.pending_event_acks].slice(0, 1 + random.below(3));
    if (acks.length > 0 && (sim.blocked_tree_event || random.chance(0.3))) {
      return encodeAll(acks.map(([event_seq, ack]) => ({ opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: true })));
    }
    const typed = this.lane.roots.get(js.key)?.events.find(({ event_kind, target_node }) => event_kind === C.EV_INPUT && tree.liveNode(target_node));
    if (typed && random.chance(0.4)) return encodeAll(answer(typed, random.pick(['', 'a', 'é漢'])));
    if (random.chance(0.1)) return encodeAll([]);
    return randomCommit(random, tree, this.shape);
  }

  commit(js = this.target()) {
    const { random } = this;
    const { tree } = js;
    const commit_seq = tree.latest_applied_commit + 1n;
    if (commit_seq > LAST) {
      this.lane.abort(js.key, { ...js.label(), commit_seq });
      return;
    }
    this.send(js, commit_seq, this.commitFor(js));
  }

  send(js, commit_seq, { payload, op_count }) {
    const { random } = this;
    const { tree } = js;
    const chunk_count = payload.length < 2 || random.chance(0.6) ? 1 : 2 + random.below(Math.min(3, payload.length - 1));
    const binding = { ...js.label(), commit_seq };
    const cut = (part) => Math.floor((payload.length * part) / chunk_count);
    const frames = Array.from({ length: chunk_count }, (_, chunk_index) => encodeCommitChunkRawForTesting({ ...binding, chunk_index, chunk_count, op_count,
      payload: payload.slice(cut(chunk_index), cut(chunk_index + 1)) }));
    if (random.chance(0.04)) frames[0][random.below(frames[0].length)] ^= 1 << random.below(8);
    if (random.chance(0.002)) frames[0] = new Uint8Array(Buffer.concat([frames[0], Buffer.alloc(C.MAX_CHUNK_FRAME_BYTES + random.below(3) - 1)]));
    if (random.chance(0.01)) frames[0] = shortFrame(random, frames[0]);
    tree.bindCommit(binding);
    for (const frame of frames) tree.applyCommitFrameBytes(frame, binding);
    js.rest = frames.map((frame) => ({ binding, frame }));
    this.sendRest(js);
  }

  /** The chunks of a commit follow each other, unless there is no slot. */
  sendRest(js) {
    while (js.rest.length > 0) {
      const [{ binding, frame }] = js.rest;
      if (this.lane.sendChunk(js.key, this.maybeOld(binding, 0.01), frame).status === 'wait') return;
      js.rest.shift();
      if (this.random.chance(0.05)) return; // Something else comes in between.
    }
  }

  abort(js = this.target()) {
    js.rest = [];
    const { tree } = js;
    const commit_seq = tree.latest_applied_commit + (this.random.chance(0.8) ? 1n : 0n);
    tree.bindCommit({ ...js.label(), commit_seq });
    tree.abortCommit({ ...js.label(), commit_seq });
    this.lane.abort(js.key, this.maybeOld({ ...js.label(), commit_seq }));
  }

  resync(js = this.target()) {
    const target = this.maybeOld(js.label());
    this.lane.resync(js.key, target);
    if (!js.rejected || target.structural_epoch !== js.tree.structural_epoch) return;
    js.rejected = false;
    js.rest = [];
    // The root may have failed for a reason that JavaScript could not see.
    js.tree.requires_resync = js.tree.alive;
    js.tree.resync(target);
    js.tree.rebuilding = false; // This copy goes on where the real root closes.
  }

  present(js = this.target()) {
    const { random } = this;
    const commit_seq = js.tree.latest_applied_commit + (random.chance(0.05) ? 1n : 0n);
    if (commit_seq === 0n || commit_seq > LAST) return;
    const resize_epoch = js.resize_epoch > 1n && random.chance(0.05) ? js.resize_epoch - 1n : js.resize_epoch;
    this.lane.present(js.key, { ...this.maybeOld(js.label()), resize_epoch, commit_seq,
      ctrl_flags: random.chance(0.8) ? C.PRESENT_FLAG_NO_CORRECTION_NEEDED : 0 });
  }

  measure(js = this.target()) {
    const { random } = this;
    const commit_seq = js.tree.latest_applied_commit;
    if (commit_seq === 0n) return;
    const node_id = random.pick([...[...js.tree.nodes.values()].slice(0, 4).map(({ id }) => id), { index: 3000, gen: 1 }]);
    this.lane.measure(js.key, { ...this.maybeOld(js.label()), resize_epoch: js.resize_epoch, commit_seq, request_id: this.requests += 1n, node_id });
    // With no counter left, a font or an event closes the root before the host comes to the measure.
    if (!this.lane.isOpen(js.key) || random.chance(0.3)) return;
    if (js.sim.resize_epoch === LAST) this.font();
    else if (this.lane.thread.nextEventSeq(this.lane.thread.roots.get(js.key)) === LAST) this.event(js);
  }

  close(js = this.target()) {
    this.lane.close(js.key);
  }

  read(js = this.target()) {
    const message = this.lane.read(js.key);
    if (!message) return;
    if (message.ctrl_kind === C.CTRL_COMMIT_REJECTED) js.rejected = true;
    if (message.event_kind === C.EV_RESIZE) js.resize_epoch = message.new_resize_epoch;
  }

  // --- The host ---

  time() {
    return BigInt(this.random.below(1000));
  }

  step() {
    this.lane.step();
  }

  size(js = this.target()) {
    this.lane.resize(js.key, { ...size(this.random), timestamp_us: this.time() });
  }

  font() {
    this.lane.changeFont({ dpi_scale_milli: 1000 + this.random.below(9) * 250, timestamp_us: this.time() });
  }

  event(js = this.target()) {
    const { random } = this;
    const live = [...js.sim.nodes.values()].slice(0, 5).map(({ id }) => id);
    const related_node = random.pick([NULL_ID, ...live]);
    const target_node = random.pick([...live, ...live, NULL_ID, { index: 3000, gen: 1 }]);
    const { structural_epoch } = this.maybeOld({ structural_epoch: js.sim.structural_epoch });
    this.lane.dispatch(js.key, { structural_epoch, timestamp_us: this.time(), target_node, ...random.pick([
      { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, key_flags: 0, mods: 1, key_code: 2, key: 'é漢', code: 'KeyA' },
      { event_kind: C.EV_FOCUS, focus_kind: C.FOCUS_GAINED, related_node },
      { event_kind: C.EV_POINTER, phase: C.POINTER_PHASE_DOWN, button: 0, pointer_type: 1, pointer_id: 1, mods: 0, x_milli: 1, y_milli: 2 },
    ]) });
  }

  /** The user types. The host stores it only if the event was delivered. Often the node takes no edits, and nothing may happen. */
  type(js = this.target()) {
    const { random, lane } = this;
    const nodes = [...js.sim.nodes.values()].slice(0, 5);
    const inputs = nodes.filter(({ kind }) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA);
    const node = nodes.length > 0 ? random.pick([...nodes, ...inputs, ...inputs]) : { id: { index: 3000, gen: 1 }, edit_rev: 0n };
    const text = random.pick(['a', 'é漢', '']);
    const [end_utf8, end_utf16] = [Buffer.byteLength(text), text.length];
    const edit = { edit_rev: node.edit_rev + 1n, text, sel_start_utf8: 0, sel_end_utf8: end_utf8, sel_start_utf16: 0, sel_end_utf16: end_utf16 };
    const { status } = lane.dispatch(js.key, { event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC,
      structural_epoch: js.sim.structural_epoch, timestamp_us: this.time(), target_node: node.id, ...edit });
    if (status === 'delivered') lane.recordLocalEdit(js.key, node.id, edit);
    // A host must not do this, but then nothing happens.
    else if (!lane.isOpen(js.key) || nodes.length === 0) lane.recordLocalEdit(js.key, node.id, edit);
  }

  /** Fills the table of acknowledgments, so that an event has to wait. */
  flood() {
    const { lane } = this;
    const js = this.mounts.at(-1);
    const { sim, key } = js;
    const node = [...sim.nodes.values()].find(({ prevent_default_mask }) => prevent_default_mask & C.EVENT_MASK_KEY_DOWN);
    const { size: acks } = sim.pending_event_acks;
    // It is worth its steps from the start, or if little is missing.
    if (!node || (acks < FULL - 10 && (acks > 0 || sim.last_tree_event_seq > LAST - BigInt(FULL)))) return;
    for (let i = 0; i <= FULL && lane.isOpen(key) && !sim.blocked_tree_event; i++) {
      const { status } = lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch: sim.structural_epoch,
        timestamp_us: 0n, target_node: node.id });
      if (status !== 'delivered' && !sim.blocked_tree_event) return;
      while (lane.free_events === 0) this.read(this.random.pick(this.mounts.filter(({ key: each }) => lane.roots.has(each))));
    }
  }

  /** Changes what the waiting event finds when it is offered again. Chance alone hardly ever does. */
  unblock(js) {
    const { lane, random } = this;
    const { sim, tree } = js;
    const run = () => {
      while (lane.lane.length > 0 || js.rest.length > 0) {
        if (lane.lane.length > 0) this.step();
        else this.sendRest(js);
      }
    };
    const commit = (ops) => {
      if (tree.latest_applied_commit === sim.latest_applied_commit && sim.latest_applied_commit < LAST) this.send(js, sim.latest_applied_commit + 1n, encodeAll(ops));
      run();
    };
    run();
    if (!lane.isOpen(js.key) || sim.requires_resync || !sim.blocked_tree_event) return;
    const { target_node } = sim.blocked_tree_event;
    const [oldest] = sim.pending_event_acks;
    const goal = random.pick(['room', 'deaf', 'gone', 'replaced']);
    if (goal === 'room' && oldest) commit([{ opcode: C.OP_EVENT_ACK, ...oldest[1], event_seq: oldest[0], prevented: true }]);
    if (goal === 'deaf') commit(listenTo(target_node, 0));
    if (goal === 'gone' || goal === 'replaced') commit([{ opcode: C.OP_DELETE_SUBTREE, node_id: target_node }]);
    if (goal === 'replaced' && target_node.gen < C.MAX_NODE_GEN) commit(listener({ ...target_node, gen: target_node.gen + 1 }));
    this.retry(js);
  }

  retry(js = this.target()) {
    this.lane.retry(js.key);
  }

  closeRoot(js = this.target()) {
    this.hostCloses += 1;
    const reasons = [C.CLOSE_REASON_USER, C.CLOSE_REASON_PROGRAMMATIC, C.CLOSE_REASON_SYSTEM_SHUTDOWN];
    this.lane.closeRoot(js.key, reasons[this.hostCloses % 3]);
  }

  // --- One turn ---

  turn() {
    const { lane, random } = this;
    if (lane.measure_reply) return void lane.takeMeasureReply();
    // JavaScript does nothing while it waits for a measure.
    const waits = lane.lane.some(({ kind }) => kind === 'measure');
    if (!waits) {
      const unsent = this.mounts.find(({ rest }) => rest.length > 0);
      if (unsent && random.chance(0.8)) {
        if (lane.free_slots === 0 && random.chance(0.9)) return this.step();
        return this.sendRest(unsent);
      }
      const failed = this.mounts.find(({ key, rejected }) => rejected && lane.isOpen(key));
      if (failed && random.chance(0.3)) return this.resync(failed);
      if (lane.roots.size === 0) return this.mount();
      const last = this.mounts.find(({ key, sim, tree }) => sim.resize_epoch === LAST && tree.latest_applied_commit > 0n && lane.isOpen(key));
      if (last && random.chance(0.1)) return this.measure(last);
    }
    const blocked = this.mounts.find(({ sim, key }) => sim.blocked_tree_event && lane.isOpen(key));
    if (blocked && random.chance(0.2)) {
      if (waits || random.chance(0.3)) return this.retry(blocked);
      return random.chance(0.6) ? this.unblock(blocked) : this.commit(blocked);
    }
    if (this.floods && !waits && random.chance(0.1)) {
      this.flood();
      const { sim } = this.mounts.at(-1);
      // The table is still almost full, so the next event soon waits as well.
      while (sim.blocked_tree_event && random.chance(0.9)) {
        this.unblock(this.mounts.at(-1));
        this.flood();
      }
      return;
    }
    const actions = waits ? HOST : ACTIONS;
    let roll = random.below(actions.reduce((sum, [weight]) => sum + weight, 0));
    const [, action] = actions.find(([weight]) => (roll -= weight) < 0);
    return this[action]();
  }
}

const listenTo = (node_id, prevent_default_mask = C.EVENT_MASK_KEY_DOWN) => [{ opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 0,
  bubble_mask: C.EVENT_MASK_KEY_DOWN, passive_mask: 0, prevent_default_mask }];
const listener = (node_id) => [{ opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }, ...listenTo(node_id)];
/** Too short for a header, but its first bytes can have an error that counts before that (spec §2.4). */
const shortFrame = (random, frame) => {
  const short = frame.slice(0, random.below(C.COMMIT_HEADER_BYTES));
  if (short.length > 0 && random.chance(0.7)) short[random.below(Math.min(8, short.length))] ^= 1 << random.below(8);
  return short;
};
const answer = ({ target_node: node_id, edit_rev: ack_edit_rev }, text) => [
  { opcode: C.OP_SET_TEXT, node_id, text_flags: C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, ack_edit_rev, text },
  { opcode: C.OP_SET_EDIT_STATE, node_id, ack_edit_rev, edit_flags: C.EDIT_FLAG_HAS_SELECTION },
];
const encodeAll = (ops) => ({ payload: encodeOpsPayload(ops), op_count: ops.length });

const HOST = [[400, 'step'], [60, 'size'], [20, 'font'], [100, 'event'], [40, 'type'], [10, 'retry'], [6, 'closeRoot']];
const ACTIONS = [...HOST, [180, 'commit'], [8, 'abort'], [10, 'resync'], [140, 'present'], [80, 'measure'], [6, 'close'], [300, 'read'], [15, 'mount']];

// --- What must have happened ---

const refused = (...codes) => codes.map((code) => `refused ${C.ERROR_NAMES[code]}`);
const queued = ['queued', 'closed'];
const STALE = refused(C.ERR_ROOT_CLOSED, C.ERR_RESYNC_REQUIRED, C.ERR_STALE_STRUCTURAL_EPOCH);

const EXPECTED = {
  mount: ['mounted'],
  chunk: [...queued, 'wait'],
  abort: queued,
  resync: queued,
  present: queued,
  measure: queued,
  close: queued,
  read: ['nothing', 'font', 'acceptance', 'rejection', 'close', 'size', 'tree event'],
  reply: ['ok', 'closed', 'invalid'],
  take: ['taken'],
  'step chunk': ['staged', 'accepted', 'rejected', 'rejected, closes the root', ...STALE, ...refused(C.ERR_COMMIT_SEQ_GAP, C.ERR_DUPLICATE_COMMIT_SEQ)],
  'step abort': ['rejected', 'rejected, closes the root', ...STALE, ...refused(C.ERR_COMMIT_SEQ_GAP, C.ERR_DUPLICATE_COMMIT_SEQ)],
  'step resync': ['resynced', 'ignored', 'exhausted'],
  'step present': ['authorized', ...STALE, ...refused(C.ERR_COMMIT_NOT_APPLIED, C.ERR_STALE_PRESENT_AUTH, C.ERR_PRESENT_SUPPRESSED)],
  'step measure': ['measure', 'answered'],
  'step close': ['close'],
  'step nothing': ['idle'],
  size: ['resized', 'replaced', 'held', 'ignored', 'exhausted'],
  font: ['changed', 'held', 'exhausted'],
  event: ['delivered true', 'delivered false', 'exhausted', ...STALE, ...refused(C.ERR_LIMIT_EXCEEDED, C.ERR_NODE_NOT_FOUND)],
  retry: ['delivered true', 'delivered false', 'ignored', 'exhausted',
    ...refused(C.ERR_LIMIT_EXCEEDED, C.ERR_NODE_NOT_FOUND, C.ERR_GENERATION_MISMATCH, C.ERR_RESYNC_REQUIRED)],
  edit: ['recorded', 'ignored'],
  host_close: ['closed', 'ignored'],
  lane: [
    'abort takes the place of an older one',
    'present takes the place of an older one',
    'size ends a measure',
    'host_close ends a measure',
    'event ends a measure',
    'font ends a measure',
    'a font that waited changes',
    'a font takes a held size',
    'a held size is admitted',
    'acceptances merge',
    'the next part does not fit',
    'an entry for another root ends a commit in parts',
    'another entry for the root ends a commit in parts',
    'another commit of the root ends a commit in parts',
    'a root is mounted again before its last mount is free',
    'a root closes on its own',
    'a closed root is freed',
    'a commit drops an old caret',
  ],
};

function checkCoverage(seen) {
  const expected = Object.entries(EXPECTED).flatMap(([name, outcomes]) => outcomes.map((outcome) => `${name}: ${outcome}`));
  assert.deepEqual(expected.filter((name) => !seen.has(name)), [], 'some outcomes never happened');
  assert.deepEqual([...seen.keys()].filter((name) => !expected.includes(name)).sort(), [], 'the list of outcomes is not complete');
  return expected.length;
}

// --- Running ---

const MEASURE_ROUND = 12;

const ROUND_STEPS = ['send the commit', 'handle it', 'read the reply', 'present'];
const [NO_STEP, SAMPLES] = [ROUND_STEPS.length, 10000];

function measureOnWasm(program) {
  console.log('roots\tstep\tsamples\tmin\tmedian\tp99\tmax');
  for (const roots of [1, 32]) {
    const module = new WasmProgram(program);
    const rounds = module.call('rounds_open', roots);
    const times = new Map([...ROUND_STEPS, 'whole round', 'an empty call'].map((name) => [name, []]));
    const timed = (name, step) => {
      const start = process.hrtime.bigint();
      const isRight = module.call('rounds_step', rounds, step);
      const elapsed = Number(process.hrtime.bigint() - start);
      assert.equal(isRight, 1);
      times.get(name).push(elapsed);
      return elapsed;
    };
    for (let i = 0; i < SAMPLES; i++) {
      module.call('rounds_prepare', rounds);
      times.get('whole round').push(ROUND_STEPS.reduce((sum, name, step) => sum + timed(name, step), 0));
      timed('an empty call', NO_STEP);
    }
    for (const [name, all] of times) {
      all.sort((a, b) => a - b);
      const last = all.length - 1;
      console.log([roots, name, all.length, all[0], all[last >> 1], all[Math.floor(last * 0.99)], all[last]].join('\t'));
    }
  }
}

function play(seed, length) {
  const recorder = MirroredRoot.recorder = new Recorder();
  const player = new Player(seed);
  // Filling the table once takes hundreds of steps.
  const end = player.floods ? 4 * length : length;
  while (recorder.steps.length < end) player.turn();
  return recorder;
}

async function main() {
  const { values } = parseArgs({ options: {
    seeds: { type: 'string', default: '1000' },
    first: { type: 'string', default: '1' },
    steps: { type: 'string', default: '500' },
    asan: { type: 'boolean', default: false },
    wasm: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
  } });
  const [seeds, first, length] = [values.seeds, values.first, values.steps].map(Number);
  await withProgram(values, async (program) => {
    if (values.measure && values.wasm) return measureOnWasm(program);
    if (values.measure) return runMeasurement(program, Buffer.of(MEASURE_ROUND));
    await compareRandom({ url: import.meta.url, program, seeds, first, length, groups: Object.keys(EXPECTED), checkCoverage });
  });
}

if (isMainThread) await main();
else parentPort.postMessage(compareSeeds(workerData, play));
