// The reference model of the lane, which also writes down each call for `pkg/tree_check/src/lane.blood`:
// the command that makes the same call in Blood, and the line that Blood must answer.
import {
  C,
  LaneSim,
  encodeControlFrame,
  fnv1a64,
} from './wire-v1-codec.mjs';
import { count } from './tree-check.mjs';
import {
  MirroredRoot,
  describeAcks,
  describeRoot,
  describeSize,
  eventFrame,
  hex,
  writeBinding,
  writeEpoch,
  writeStart,
} from './mirrored-root.mjs';
import { describeThread, fontWord, messageFrame, sizeWord, writeFont, writeTimedSize } from './mirrored-thread.mjs';

const [NEW_LANE, MOUNT, SEND_CHUNK, ABORT, RESYNC, SEND_REQUEST, CLOSE, READ, TAKE_REPLY, STEP, RESIZE, FONT, DISPATCH, RETRY, CLOSE_ROOT] =
  Array.from({ length: 15 }, (_, i) => 32 + i);
const RECORD_EDIT = 48; // 47 is DESCRIBE.
const LAST = C.U64_MAX_SENTINEL;
const LARGEST_PART_COMMIT = C.MAX_COMMIT_PAYLOAD_BYTES + C.COMMIT_HEADER_BYTES;

// --- The state in words ---

const frameHashes = new WeakMap();

/** A slot keeps one byte more than a valid frame can have. */
function hashFrame(frame) {
  if (!frameHashes.has(frame)) frameHashes.set(frame, fnv1a64(frame.subarray(0, C.MAX_CHUNK_FRAME_BYTES + 1)));
  return frameHashes.get(frame);
}

const describeEpoch = ({ root_id, root_incarnation, structural_epoch }) => `${root_id}/${root_incarnation}/${structural_epoch}`;
const describeBinding = (binding) => `${describeEpoch(binding)}:${BigInt(binding.commit_seq) > LAST ? 'none' : binding.commit_seq}`;

const ENTRIES = {
  chunk: ({ binding, frame }) => `${describeBinding(binding)}:${frame.length}:${hashFrame(frame)}`,
  abort: ({ binding }) => describeBinding(binding),
  resync: ({ target }) => describeEpoch(target),
  present: ({ auth }) => `${describeEpoch(auth)}:${auth.resize_epoch}:${auth.commit_seq}:${(auth.ctrl_flags & C.PRESENT_FLAG_NO_CORRECTION_NEEDED) !== 0}`,
  measure: ({ request: r, started }) =>
    `${describeEpoch(r)}:${r.resize_epoch}:${r.commit_seq}:${r.request_id}:${r.node_id.index}:${r.node_id.gen}:${Boolean(started)}`,
  close: ({ key }) => key,
};

const REPLIES = {
  [C.MEASURE_STATUS_OK]: ({ rect }) => `ok:${Object.values(rect).join(':')}`,
  [C.MEASURE_STATUS_CLOSED]: () => 'closed',
  [C.MEASURE_STATUS_INVALID_NODE]: () => 'invalid',
};

function describeLane(lane) {
  const entries = lane.lane.map((entry) => `${entry.kind}:${ENTRIES[entry.kind](entry)}`).join(',');
  const reply = lane.measure_reply ? REPLIES[lane.measure_reply.measure_status](lane.measure_reply) : '';
  const roots = [...lane.roots.values()].map(({ sim, done, acceptance, rejection, close }) => {
    const frames = [acceptance, rejection, close].map((message) => (message ? hex(messageFrame(message)) : ''));
    return `done=${done}:${frames.join(':')} ${describeRoot(sim)}`;
  });
  return `slots=${lane.free_slots} lane=${entries} events=${unreadEvents(lane)} reply=${reply} ${describeThread(lane.thread)} ${roots.join(' ')}`;
}

/** Blood keeps the events of all roots in one list. Only their order within a root matters. */
const unreadEvents = (lane) => [...lane.roots.values()].map(({ events }) => events.map((event) => hex(eventFrame(event))).join(',')).join(';');

// --- The results in words ---

const eventWord = ({ status, error_code, ack_required }) => {
  if (status === 'delivered') return `delivered ${ack_required}`;
  return error_code === C.ERR_COUNTER_EXHAUSTED ? 'exhausted' : status === 'ignored' ? status : `refused ${error_code}`;
};

function commitWord(res, sim, binding) {
  if (res.status === 'staged') return `staged ${res.chunk_index}/${res.chunk_count}`;
  if (res.status === 'accepted') return `accepted acks=${describeAcks(res.event_acks)}`;
  if (res.ctrl_kind) return `rejected ${res.error_code} ${res.root_closed}`;
  return `refused ${res.error_code ?? sim.bindingError(binding)}`;
}

const STEPS = {
  chunk: (res, sim, { binding }) => commitWord(res, sim, binding),
  abort: (res, sim, { binding }) => commitWord(res, sim, binding),
  resync: (res) => (res.error_code === C.ERR_COUNTER_EXHAUSTED ? 'exhausted' : res.status),
  present: (res) => (res.status === 'authorized' ? `authorized ${describeSize(res.size)}` : `refused ${res.error_code}`),
  measure: (res) => (res.status === 'pending' ? 'measure' : 'answered'),
  close: () => 'close',
};

// --- What to count ---

/** A result without its numbers. `compare-scheduler.mjs` counts why a commit is rejected. */
function caseOf(word) {
  const [first, detail, closes] = word.split(' ');
  if (first === 'refused') return `refused ${C.ERROR_NAMES[detail]}`;
  if (first === 'rejected') return closes === 'true' ? 'rejected, closes the root' : first;
  return first === 'delivered' ? word : first;
}

const look = ({ lane, roots, thread }) => ({
  entries: [...lane],
  font_epoch: thread.font_epoch,
  staged: Math.max(0, ...Array.from(roots.values(), ({ sim }) => sim.staged_chunks?.total_bytes ?? 0)),
  roots: new Map(Array.from(roots, ([key, { sim, acceptance, events }]) =>
    [key, { sim, acceptance, events: events.length, alive: sim.alive, part: sim.staged_chunks?.bound_seq, held: Boolean(thread.roots.get(key)?.held_size) }])),
});

/** What a call did besides its result. */
function* effects(before, lane, kind, word) {
  const [entry] = before.entries;
  if (['abort', 'present'].includes(kind) && word === 'queued' && !lane.direct && lane.lane.length === before.entries.length) yield `${kind} takes the place of an older one`;
  if (before.entries.some((each) => each.kind === 'measure') && kind !== 'step' && !lane.lane.some((each) => each.kind === 'measure')) yield `${kind} ends a measure`;
  const newFont = lane.thread.font_epoch !== before.font_epoch;
  if (newFont && kind !== 'font') yield 'a font that waited changes';
  if (kind === 'mount' && [...before.roots.values()].some(({ sim }) => sim.root_id === [...lane.roots.values()].at(-1).sim.root_id)) yield 'a root is mounted again before its last mount is free';
  if (kind === 'step' && entry?.kind === 'chunk') {
    const { sim, part } = before.roots.get(entry.key);
    if (part === entry.binding.commit_seq && sim.requires_resync && !lane.hasRoomFor({ staged_chunks: { total_bytes: before.staged } }, entry.frame)) yield 'the next part does not fit';
  }
  for (const [key, was] of before.roots) {
    const root = lane.roots.get(key);
    if (!root) {
      yield 'a closed root is freed';
      continue;
    }
    if (was.alive && !root.sim.alive && !['host_close', 'close'].includes(kind) && entry?.kind !== 'close') yield 'a root closes on its own';
    if (was.acceptance && root.acceptance && was.acceptance !== root.acceptance) yield 'acceptances merge';
    if (kind === 'step' && entry?.kind === 'chunk' && root.sim.alive && root.events.length < was.events) yield 'a commit drops an old caret';
    if (was.held && root.sim.alive && !lane.thread.roots.get(key).held_size) yield newFont ? 'a font takes a held size' : 'a held size is admitted';
    if (was.part && kind === 'step' && entry) {
      if (entry.key !== key) yield 'an entry for another root ends a commit in parts';
      else if (entry.kind !== 'chunk') yield 'another entry for the root ends a commit in parts';
      else if (entry.binding.commit_seq !== was.part) yield 'another commit of the root ends a commit in parts';
    }
  }
}

const MEASURE_NAMES = { [C.MEASURE_STATUS_OK]: 'ok', [C.MEASURE_STATUS_CLOSED]: 'closed', [C.MEASURE_STATUS_INVALID_NODE]: 'invalid' };
const CONTROLS = { [C.CTRL_FONT_EPOCH]: 'font', [C.CTRL_COMMIT_ACCEPTED]: 'acceptance', [C.CTRL_COMMIT_REJECTED]: 'rejection' };
const EVENTS = { [C.EV_CLOSE]: 'close', [C.EV_RESIZE]: 'size' };
const messageName = (message) => (message ? CONTROLS[message.ctrl_kind] ?? EVENTS[message.event_kind] ?? 'tree event' : 'nothing');

const queuedWord = ({ status }) => status;
const writeMount = (w, key) => {
  const [root_id, root_incarnation] = key.split('/');
  w.u32(Number(root_id));
  w.u64(BigInt(root_incarnation));
};
const writeBytes = (w, bytes) => {
  w.u32(bytes.length);
  w.bytes(bytes);
};

/** Its roots are plain `RootSim`s, because the lane makes all their transitions. */
export class MirroredLane extends LaneSim {
  static steps = []; // The entries that a call in a browser handles before it returns.

  constructor(room) {
    super(room);
    const { slots, events, buffer_bytes = LARGEST_PART_COMMIT, direct = false } = room;
    MirroredRoot.recorder.add('lane', (w) => {
      w.u8(NEW_LANE);
      w.u8(direct ? 1 : 0);
      for (const value of [slots, events, buffer_bytes]) w.u32(value);
      w.u64(this.thread.font_epoch);
    }, 'lane');
  }

  mirror(name, code, run, write, outcome) {
    const { recorder } = MirroredRoot;
    const before = look(this);
    MirroredLane.steps = [];
    const res = recorder.within(run);
    const [word, frames = []] = [outcome(res)].flat();
    const line = `${[word, ...MirroredLane.steps].join(' ')} frames=${frames.map(hex).join(',')} ${describeLane(this)}`;
    recorder.add(name, (w) => { w.u8(code); write(w); }, line);
    const [kind] = name.split(' ');
    if (kind !== 'step' && kind !== 'read') count(recorder.seen, `${kind}: ${caseOf(word)}`);
    if (kind === 'read') count(recorder.seen, `read: ${messageName(res)}`);
    for (const effect of effects(before, this, kind, word)) count(recorder.seen, `lane: ${effect}`);
    return res;
  }

  mount(sim) {
    return this.mirror(`mount ${sim.root_id}`, MOUNT, () => super.mount(sim), (w) => {
      writeStart(w, sim);
      w.u32(sim.slots.size);
      for (const { index, gen, state } of sim.slots.values()) {
        w.nodeId({ index, gen });
        w.u8(state);
      }
    }, () => 'mounted');
  }

  sendChunk(key, binding, frame) {
    return this.mirror(`chunk ${key}`, SEND_CHUNK, () => super.sendChunk(key, binding, frame), (w) => {
      writeBinding(w, binding);
      writeBytes(w, frame);
    }, queuedWord);
  }

  abort(key, binding) {
    return this.mirror(`abort ${key}`, ABORT, () => super.abort(key, binding), (w) => writeBinding(w, binding), queuedWord);
  }

  resync(key, target) {
    return this.mirror(`resync ${key}`, RESYNC, () => super.resync(key, target), (w) => writeEpoch(w, target), queuedWord);
  }

  present(key, auth) {
    return this.mirror(`present ${key}`, SEND_REQUEST, () => super.present(key, auth),
      (w) => writeBytes(w, encodeControlFrame({ ctrl_flags: 0, ...auth, ctrl_kind: C.CTRL_PRESENT_AUTH })), queuedWord);
  }

  measure(key, request) {
    return this.mirror(`measure ${key}`, SEND_REQUEST, () => super.measure(key, request),
      (w) => writeBytes(w, encodeControlFrame({ ...request, ctrl_flags: 0, ctrl_kind: C.CTRL_MEASURE_REQ })), queuedWord);
  }

  close(key) {
    return this.mirror(`close ${key}`, CLOSE, () => super.close(key), (w) => writeMount(w, key), queuedWord);
  }

  read(key) {
    return this.mirror(`read ${key}`, READ, () => super.read(key), (w) => writeMount(w, key),
      (message) => ['read', message ? [messageFrame(message)] : []]);
  }

  takeMeasureReply() {
    const { recorder } = MirroredRoot;
    count(recorder.seen, `reply: ${MEASURE_NAMES[this.measure_reply.measure_status]}`);
    return this.mirror('take', TAKE_REPLY, () => super.takeMeasureReply(), () => {}, () => 'taken');
  }

  step() {
    const [entry] = this.lane;
    const sim = entry && this.roots.get(entry.key).sim;
    const word = (res) => {
      const found = entry ? STEPS[entry.kind](res, sim, entry) : 'idle';
      count(MirroredRoot.recorder.seen, `step ${entry?.kind ?? 'nothing'}: ${caseOf(found)}`);
      return found;
    };
    if (!MirroredRoot.recorder.nested) return this.mirror('step', STEP, () => super.step(), () => {}, word);
    const res = super.step();
    MirroredLane.steps.push(word(res));
    return res;
  }

  resize(key, size) {
    return this.mirror(`size ${key}`, RESIZE, () => super.resize(key, size), (w) => {
      writeMount(w, key);
      writeTimedSize(w, size);
    }, sizeWord);
  }

  changeFont(font) {
    return this.mirror('font', FONT, () => super.changeFont(font), (w) => writeFont(w, font), fontWord);
  }

  dispatch(key, event) {
    const [root_id, root_incarnation] = key.split('/');
    return this.mirror(`event ${key}`, DISPATCH, () => super.dispatch(key, event),
      (w) => writeBytes(w, eventFrame({ ...event, root_id: Number(root_id), root_incarnation: BigInt(root_incarnation), event_seq: 1n })), eventWord);
  }

  retry(key) {
    return this.mirror(`retry ${key}`, RETRY, () => super.retry(key), (w) => writeMount(w, key), eventWord);
  }

  recordLocalEdit(key, node_id, edit) {
    return this.mirror(`edit ${key}`, RECORD_EDIT, () => super.recordLocalEdit(key, node_id, edit), (w) => {
      writeMount(w, key);
      w.nodeId(node_id);
      w.u64(edit.edit_rev);
      for (const field of ['sel_start_utf8', 'sel_end_utf8', 'sel_start_utf16', 'sel_end_utf16']) w.u32(edit[field]);
      writeBytes(w, new TextEncoder().encode(edit.text));
    }, ({ status }) => status);
  }

  closeRoot(key, close_reason) {
    return this.mirror(`host_close ${key}`, CLOSE_ROOT, () => super.closeRoot(key, close_reason), (w) => {
      writeMount(w, key);
      w.u8(close_reason);
    }, ({ status }) => status);
  }
}
