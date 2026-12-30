// The reference model of one root, which also writes down each transition for `pkg/tree_check`: the
// command that makes the same transition in Blood, and the line that Blood must answer.
import assert from 'node:assert/strict';
import {
  C,
  RootSim,
  WireDecodeError,
  WireWriter,
  decodeFrame,
  encodeControlFrame,
  encodeEventFrame,
  fnv1a64Hex,
} from './wire-v1-codec.mjs';
import { count } from './tree-check.mjs';

const [SCHEDULER, SCHEDULER_SEARCH] = [8, 9]; // What `pkg/tree_check` has to do.
const LAST = C.U64_MAX_SENTINEL;

export const hex = (bytes) => Buffer.from(bytes).toString('hex');

export const command = (write) => {
  const w = new WireWriter();
  write(w);
  return w.finish();
};

export const describePending = (sim) => Array.from(sim.pending_event_acks, ([seq, { node_id, event_bit }]) =>
  `${seq}:${node_id.index}:${node_id.gen}:${event_bit}`).join(',');

const lastHash = new WeakMap(); // Most steps leave most trees alone, and hashing one is slow.

function treeHash(sim) {
  const bytes = Buffer.from(sim.canonicalTreeBytes()).toString('latin1');
  const last = lastHash.get(sim);
  if (last?.bytes === bytes) return last.hash;
  const hash = BigInt(sim.canonicalTreeHashHex());
  lastHash.set(sim, { bytes, hash });
  return hash;
}

export const describeTree = (sim) =>
  `${treeHash(sim)} ${sim.allocatorSnapshot()} pending=${describePending(sim)}`;

export const describeAcks = (acks) =>
  acks.map((a) => `${a.event_seq}:${a.node_id.index}:${a.node_id.gen}:${a.event_bit}:${a.prevented}`).join(',');

// Some searches leave out what the root doesn't look at.
const NO_SIZE = { width_milli: 0, height_milli: 0, dpi_scale_milli: 1000 };
export const eventFrame = (ev) => encodeEventFrame({ timestamp_us: 0n, key: '', code: '', ...ev });

export const describeSize = ({ width_milli, height_milli, dpi_scale_milli }) => `${width_milli}x${height_milli}@${dpi_scale_milli}`;

function phaseOf(sim) {
  assert.ok(!sim.alive || !sim.requires_resync || !sim.rebuilding, 'a root fails and rebuilds at once');
  if (!sim.alive) return 'closed';
  return sim.requires_resync ? 'failed' : sim.rebuilding ? 'rebuilding' : 'running';
}

function describeStaged({ bound_seq, commit_seq, next_index, chunk_count, op_count, parts }) {
  return `${bound_seq}:${commit_seq}:${next_index}/${chunk_count}:${op_count}:${BigInt(fnv1a64Hex(Buffer.concat(parts)))}`;
}

export function describeRoot(sim) {
  const phase = phaseOf(sim);
  if (phase === 'closed') assert.equal(sim.nodes.size + sim.root_children.length, 0);
  assert.equal(sim.acked_delete_seq, sim.latest_applied_commit, 'applying a commit acknowledges its deletes');
  const presented = [sim.latest_presented_structural_epoch, sim.latest_presented_resize_epoch, sim.latest_presented_commit].join('/');
  const measures = Array.from(sim.active_measures, ([id, m]) => {
    assert.equal(m.waiting_for_commit, m.commit_seq > sim.latest_applied_commit);
    return `${id}:${m.structural_epoch}:${m.resize_epoch}:${m.commit_seq}:${m.node_id.index}:${m.node_id.gen}`;
  }).join(',');
  const staged = sim.staged_chunks ? describeStaged(sim.staged_chunks) : '';
  const blocked = sim.blocked_tree_event ? hex(eventFrame(sim.blocked_tree_event)) : '';
  return `${phase} ${sim.structural_epoch} ${sim.resize_epoch} ${describeSize(sim.viewport)} ` +
    `commit=${sim.latest_applied_commit}/${sim.last_bound_commit} presented=${presented} event=${sim.last_tree_event_seq} ` +
    `measured=${sim.measured} settle=${sim.settle_required} measures=${measures} staged=${staged} blocked=${blocked} ` +
    `tree=${describeTree(sim)}`;
}

// --- The frames that a host sends ---

const mountOf = (sim) => ({ root_id: sim.root_id, root_incarnation: sim.root_incarnation });
const epochOf = (sim) => ({ ...mountOf(sim), structural_epoch: sim.structural_epoch });

export const measureReply = (request, { measure_status: status, rect }) =>
  encodeControlFrame({ ...request, ctrl_kind: C.CTRL_MEASURE_REPLY, ctrl_flags: 0, status, ...rect });

const closeFrame = (sim) => encodeEventFrame({ ...mountOf(sim), event_kind: C.EV_CLOSE, event_seq: LAST, timestamp_us: 0n,
  close_reason: C.CLOSE_REASON_SYSTEM_SHUTDOWN });

const REQUESTS = [C.CTRL_MEASURE_REQ, C.CTRL_PRESENT_AUTH];

/** What a request or an event says, or the error. */
function decode(bytes, kind) {
  try {
    const decoded = decodeFrame(bytes, kind);
    // The model leaves open what happens to a control frame that only the host sends.
    const isReply = kind === C.FRAME_KIND_CONTROL && !REQUESTS.includes(decoded.ctrl_kind);
    return isReply ? { code: C.ERR_UNKNOWN_OPCODE } : { decoded };
  } catch (err) {
    if (!(err instanceof WireDecodeError)) throw err;
    return { code: err.code };
  }
}

// --- Recording ---

const MEASURE_NAMES = { [C.MEASURE_STATUS_OK]: 'ok', [C.MEASURE_STATUS_INVALID_NODE]: 'invalid node' };

function caseOf(outcome, { error_code, root_closed, measure_status }) {
  const [word, detail] = outcome.split(' ');
  if (word === 'rejected') return `${root_closed ? 'closed' : 'rejected'} ${C.ERROR_NAMES[error_code]}`;
  if (word === 'refused' || word === 'unreadable') return `${word} ${C.ERROR_NAMES[detail]}`;
  if (word === 'delivered') return `delivered ${detail}`;
  return MEASURE_NAMES[measure_status] ? `${word} ${MEASURE_NAMES[measure_status]}` : word;
}

/** Collects the steps of the roots that name it. At most one root of each ID is open at a time. */
export class Recorder {
  constructor() {
    this.steps = [];
    this.nested = false; // A transition that belongs to a larger one is not a command of its own.
    this.opened = new Set();
    this.saved = 0;
    this.unframed = 0;
    this.seen = new Map(); // How often each transition had each outcome.
    this.add('start', (w) => w.u8(SCHEDULER), 'root');
  }

  add(name, write, line) {
    this.steps.push({ name, bytes: command(write), line });
  }

  /** Opens a root in Blood in the state it has, which may not have any nodes yet. */
  open(sim) {
    assert.ok(sim.nodes.size === 0 && !sim.measured && phaseOf(sim) === 'running' && sim.latest_presented_commit === 0n);
    this.opened.add(sim.root_id);
    const { slots, high_water_index } = sim;
    Object.assign(sim, { slots: new Map(), high_water_index: 0 });
    this.add(`open ${sim.root_id}`, (w) => {
      w.u8(1);
      writeStart(w, sim);
    }, `open ${describeRoot(sim)}`);
    for (const { index, gen, state, delete_commit_seq } of slots.values()) {
      sim.preAdvanceSlot(index, gen, state, delete_commit_seq);
      this.record(sim, `preset ${index}`, 2, (w) => { w.nodeId({ index, gen }); w.u8(state); }, 'preset');
    }
    assert.equal(sim.high_water_index, high_water_index);
  }

  record(sim, name, code, write, outcome, frames = []) {
    this.add(name, (w) => { w.u8(code); w.u32(sim.root_id); write(w); },
      `${outcome} frames=${frames.map(hex).join(',')} ${describeRoot(sim)}`);
  }

  /** Runs a transition of the thread or the lane. The ones it makes on roots belong to it. */
  within(run) {
    this.nested = true;
    try {
      return run();
    } finally {
      this.nested = false;
    }
  }

  /** Copies all roots in Blood. Returns the number that `load` takes. */
  save() {
    this.add('save', (w) => w.u8(14), 'saved');
    return this.saved++;
  }

  load(number) {
    this.add('load', (w) => { w.u8(15); w.u32(number); }, 'loaded');
  }
}

/** The state of a root without nodes. */
export function writeStart(w, sim) {
  writeEpoch(w, epochOf(sim));
  writeSize(w, sim.viewport);
  for (const value of [sim.resize_epoch, sim.latest_applied_commit, sim.last_bound_commit, sim.last_tree_event_seq]) w.u64(value);
}

export function writeEpoch(w, { root_id, root_incarnation, structural_epoch }) {
  w.u32(root_id);
  w.u64(BigInt(root_incarnation));
  w.u64(BigInt(structural_epoch));
}

export function writeBinding(w, binding) {
  const seq = BigInt(binding.commit_seq);
  writeEpoch(w, binding);
  w.u64(seq > LAST ? 0n : seq);
  w.u8(seq > LAST ? 1 : 0); // Only the sequence after the last value can be this large.
}

export function writeSize(w, { width_milli, height_milli, dpi_scale_milli }) {
  w.i32(width_milli);
  w.i32(height_milli);
  w.u32(dpi_scale_milli);
}

function writeFrame(w, bytes, laidOutLater = false) {
  w.u8(laidOutLater ? 1 : 0);
  w.u32(bytes.length);
  w.bytes(bytes);
}

// Two sums of 32 bits. The lines are ASCII.
function writeHash(w, line) {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < line.length; i++) {
    a = Math.imul(a ^ line.charCodeAt(i), 16777619);
    b = (Math.imul(b, 33) + line.charCodeAt(i)) | 0;
  }
  w.u32(b >>> 0);
  w.u32(a >>> 0);
}

/**
 * Records a search over many states, which is too long to keep. It keeps the commands only, each after
 * the hash of its line. To explain a difference, the search runs again and stops at step `stopAt`.
 */
export class SearchRecorder extends Recorder {
  constructor(stopAt = -1) {
    super();
    this.stopAt = stopAt;
    this.total = 0;
    this.steps = null;
    this.chunks = [Uint8Array.of(SCHEDULER_SEARCH)];
    this.waiting = null; // The copy to go back to, once something happens.
  }

  add(name, write, line) {
    if (this.steps) return; // The step that starts the other mode.
    if (this.waiting !== null) {
      const number = this.waiting;
      this.waiting = null;
      super.load(number);
    }
    if (this.total === this.stopAt) throw new Error(`Blood disagrees at "${name}", where the model says: ${line}`);
    this.total += 1;
    this.chunks.push(command((w) => { writeHash(w, line); write(w); }));
  }

  /** A root on its own that has made no transition yet is not open in Blood. */
  saveStart(model) {
    if (model instanceof RootSim) this.open(model);
    return this.save();
  }

  load(number) {
    this.waiting = number;
  }
}

/** A root model whose transitions go to `MirroredRoot.recorder`. */
export class MirroredRoot extends RootSim {
  static recorder = null;

  constructor(root_id, root_incarnation, structural_epoch = 1n, resize_epoch = 1n, size = NO_SIZE) {
    super(root_id, root_incarnation, structural_epoch, resize_epoch, size);
    MirroredRoot.recorder.opened.delete(this.root_id); // A new mount takes the place of the last one.
  }

  // Runs one transition of the model. `outcome` gives the word for it and the frames it sends.
  mirror(name, code, run, write, outcome) {
    const { recorder } = MirroredRoot;
    if (recorder.nested) return run();
    if (!recorder.opened.has(this.root_id)) recorder.open(this);
    const open = new Map(this.active_measures);
    const blocked = this.blocked_tree_event;
    const res = run();
    const closed = (res.cancelled_requests ?? []).map((id) =>
      measureReply({ ...epochOf(this), ...open.get(BigInt(id)), request_id: BigInt(id) }, { measure_status: C.MEASURE_STATUS_CLOSED }));
    const [word, frames = []] = res.error_code === C.ERR_COUNTER_EXHAUSTED && res.status === 'closed'
      ? ['exhausted', [...closed, closeFrame(this)]]
      : outcome(res, closed, open);
    recorder.record(this, name, code, write, word, frames);
    const [kind] = name.split(' ');
    count(recorder.seen, `${kind}: ${caseOf(word, res)}`);
    if (kind === 'event' && this.alive && blocked && !this.blocked_tree_event) count(recorder.seen, `event: blocked one ${res.status}`);
    if (closed.length > 0) count(recorder.seen, `${kind}: closes measures`);
    if (res.resolved_measures?.length > 0) count(recorder.seen, `${kind}: answers measures`);
    return res;
  }

  // The same for a request that arrives in a frame. Searches also ask for what no frame can say.
  // That must not change the root, and Blood never sees it.
  mirrorFrame(name, code, run, encode, laidOutLater, outcome) {
    if (MirroredRoot.recorder.nested) return run();
    let bytes;
    try {
      bytes = encode();
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
    }
    if (bytes) return this.mirror(name, code, run, (w) => writeFrame(w, bytes, laidOutLater), outcome);
    return this.withoutFrame(run);
  }

  withoutFrame(run) {
    const before = describeRoot(this);
    const res = run();
    assert.equal(res.status, 'rejected', 'the root took a request that no frame can carry');
    assert.equal(describeRoot(this), before, 'a request that no frame can carry changed the root');
    MirroredRoot.recorder.unframed += 1;
    return res;
  }

  bindCommit(binding) {
    return this.mirror(`bind ${binding.commit_seq}`, 3, () => super.bindCommit(binding), (w) => writeBinding(w, binding),
      (res) => [res.status === 'bound' ? 'bound' : `refused ${res.error_code}`]);
  }

  applyCommitFrameBytes(bytes, binding = this.nextAttempt()) {
    return this.mirror(`deliver ${binding.commit_seq}`, 4, () => super.applyCommitFrameBytes(bytes, binding), (w) => {
      writeBinding(w, binding);
      w.u32(bytes.length);
      w.bytes(bytes);
    }, (res, closed, open) => this.settled(res, closed, open));
  }

  abortCommit(binding) {
    const refusal = this.bindingError(binding);
    return this.mirror(`abort ${binding.commit_seq}`, 5, () => super.abortCommit(binding), (w) => writeBinding(w, binding),
      (res, closed, open) => (res.status === 'ignored' ? [`refused ${refusal}`] : this.settled(res, closed, open)));
  }

  settled(res, closed, open) {
    if (res.status === 'staged') return [`staged ${res.chunk_index}/${res.chunk_count}`];
    if (res.ctrl_kind === undefined) return [`refused ${res.error_code}`];
    const reply = encodeControlFrame({ ...res, ctrl_flags: 0, ...epochOf(this) });
    if (res.status === 'rejected') return ['rejected', [reply, ...closed, ...(res.root_closed ? [closeFrame(this)] : [])]];
    const answers = res.resolved_measures.map(({ request_id, ...answer }) =>
      measureReply({ ...epochOf(this), ...open.get(BigInt(request_id)), request_id: BigInt(request_id) }, answer));
    return [`accepted acks=${describeAcks(res.event_acks)}`, [reply, ...answers]];
  }

  requestMeasure(request) {
    const { defer_until_resize = false, ...req } = request;
    return this.mirrorFrame(`measure ${req.request_id}`, 6, () => super.requestMeasure(request),
      () => encodeControlFrame({ ...req, ctrl_kind: C.CTRL_MEASURE_REQ }), defer_until_resize, (res) => {
        if (res.status === 'rejected') return [`refused ${res.error_code}`];
        if (res.status === 'pending') return [res.waiting_for_commit ? 'waiting' : 'ready'];
        return [res.measure_status === C.MEASURE_STATUS_CLOSED ? 'closed' : 'ready', [measureReply(req, res)]];
      });
  }

  dequeueMeasure(request_id) {
    return this.mirror(`finish ${request_id}`, 7, () => super.dequeueMeasure(request_id), (w) => w.u64(BigInt(request_id)),
      (res, _, open) => (res.status === 'replied'
        ? ['answered', [measureReply({ ...epochOf(this), ...open.get(BigInt(request_id)), request_id }, res)]]
        : [res.status === 'pending' ? 'waiting' : 'ignored']));
  }

  // The event in Blood has no new epoch, because it is always the next one.
  resize(ev, bytes = null) {
    const event = { timestamp_us: 0n, ...NO_SIZE, ...ev, event_kind: C.EV_RESIZE };
    const run = () => super.resize(event);
    if (BigInt(ev.new_resize_epoch) !== BigInt(ev.old_resize_epoch) + 1n) return this.withoutFrame(run);
    return this.mirror(`resize ${ev.old_resize_epoch}`, bytes ? 13 : 8, run, (w) => {
      if (bytes) return writeFrame(w, bytes);
      w.u32(event.root_id);
      for (const field of ['root_incarnation', 'event_seq', 'timestamp_us', 'old_resize_epoch']) w.u64(BigInt(event[field]));
      writeSize(w, event);
    }, (res, closed) => (res.status === 'resized' ? ['resized', [encodeEventFrame(event), ...closed]] : [`refused ${res.error_code}`]));
  }

  replaceUnreadSize(size) {
    this.mirror('replace size', 9, () => super.replaceUnreadSize(size) ?? {}, (w) => writeSize(w, size), () => ['replaced']);
  }

  authorizePresent(auth) {
    return this.mirrorFrame(`present ${auth.commit_seq}`, 10, () => super.authorizePresent(auth),
      () => encodeControlFrame({ ...auth, ctrl_kind: C.CTRL_PRESENT_AUTH }), false,
      (res) => [res.status === 'authorized' ? `authorized ${describeSize(res.size)}` : `refused ${res.error_code}`]);
  }

  resync(target) {
    return this.mirror('resync', 11, () => super.resync(target), (w) => writeEpoch(w, target), (res) => [res.status]);
  }

  close(ev) {
    return this.mirrorFrame('close', 12, () => super.close(ev),
      () => encodeEventFrame({ event_seq: 1n, timestamp_us: 0n, close_reason: C.CLOSE_REASON_USER, ...ev, event_kind: C.EV_CLOSE }),
      false, (res, closed) => (res.status === 'closed' ? ['closed', closed] : [`refused ${res.error_code}`]));
  }

  dispatchTreeEvent(ev) {
    return this.mirrorFrame(`event ${ev.event_seq}`, 13, () => super.dispatchTreeEvent(ev), () => eventFrame(ev), false,
      (res) => [res.status === 'delivered' ? `delivered ${res.ack_required}` : `refused ${res.error_code}`]);
  }

  /** A control or event frame as it arrives. Broken bytes never reach the root. */
  receive(bytes, kind, laidOutLater = false) {
    const { decoded, code } = decode(bytes, kind);
    if (code !== undefined) {
      const which = kind === C.FRAME_KIND_CONTROL ? 6 : 13;
      return this.mirror('broken frame', which, () => ({ status: 'unreadable', error_code: code }),
        (w) => writeFrame(w, bytes, laidOutLater), () => [`unreadable ${code}`]);
    }
    if (decoded.ctrl_kind === C.CTRL_MEASURE_REQ) return this.requestMeasure({ ...decoded, defer_until_resize: laidOutLater });
    if (decoded.ctrl_kind === C.CTRL_PRESENT_AUTH) return this.authorizePresent(decoded);
    if (decoded.event_kind === C.EV_RESIZE) return this.resize(decoded, bytes);
    return decoded.event_kind === C.EV_CLOSE ? this.close(decoded) : this.dispatchTreeEvent(decoded);
  }
}
