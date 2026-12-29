// The queue between RootBridge and the Wire V1 reference model, in both directions and as
// bytes. Roots of one thread share it. Tests choose when each side gets to work.
import assert from 'node:assert/strict';
import {
  C, LaneSim, RootSim, decodeFrame, encodeControlFrame, encodeEventFrame,
} from '../../../scripts/wire-v1-codec.mjs';
import { applyEdit, isInput, moveCaret, readEdit, typeOver } from './record-sim.mjs';

const sizeOf = width_milli => ({ width_milli, height_milli: 600_000, dpi_scale_milli: 2000 });
const closeReasons = [C.CLOSE_REASON_USER, C.CLOSE_REASON_PROGRAMMATIC, C.CLOSE_REASON_SYSTEM_SHUTDOWN];
const noRoom = new Error('no room for the commit');
const name = ({ structural_epoch, commit_seq }) => `${structural_epoch}/${commit_seq}`;

/** The host's bytes as the bridge takes them. */
function readMessage(bytes) {
  const kind = new DataView(bytes.buffer, bytes.byteOffset).getUint16(C.ENV_OFF_FLAGS, true);
  const frame = decodeFrame(bytes, kind);
  const root = { root_id: frame.root_id, root_incarnation: BigInt(frame.root_incarnation) };
  if (frame.event_kind === C.EV_CLOSE) return { ...root, kind: 'closed', close_reason: frame.close_reason };
  if (frame.event_kind === C.EV_RESIZE) {
    const { new_resize_epoch, width_milli, height_milli, dpi_scale_milli } = frame;
    return { ...root, kind: 'resized', resize_epoch: BigInt(new_resize_epoch), size: { width_milli, height_milli, dpi_scale_milli } };
  }
  const structural_epoch = BigInt(frame.structural_epoch);
  return frame.ctrl_kind === C.CTRL_COMMIT_ACCEPTED
    ? { ...root, kind: 'accepted', structural_epoch, acked_delete_seq: BigInt(frame.acked_delete_seq) }
    : { ...root, kind: 'rejected', structural_epoch, commit_seq: BigInt(frame.commit_seq), error_code: frame.error_code };
}

/** The model of the host. A failure that no test asked for is a mistake of the bridge. */
class Host extends LaneSim {
  lanes = new Map(); // key -> BridgeLane
  retrying = false;

  handle(entry) {
    const lane = this.lanes.get(entry.key);
    const { sim } = lane;
    const { alive } = sim;
    const result = super.handle(entry);
    const { status, error_code, error_name } = result;
    if (entry.kind === 'resync') assert.ok(status !== 'ignored' || !alive, 'a resync that was not needed');
    // A failed commit is checked in `report`. The ones after it fail on their own.
    if (entry.kind === 'chunk' && status === 'rejected' && !result.ctrl_kind) {
      assert.ok([C.ERR_RESYNC_REQUIRED, C.ERR_ROOT_CLOSED].includes(error_code), error_name);
    }
    if (entry.kind === 'present') {
      if (!error_code) lane.checkFrame();
      else {
        // The bridge can only be late in learning of a new size, or that the epoch or the root has ended.
        const late = error_code === C.ERR_STALE_PRESENT_AUTH && BigInt(entry.auth.resize_epoch) < sim.resize_epoch;
        assert.ok(late || [C.ERR_RESYNC_REQUIRED, C.ERR_ROOT_CLOSED].includes(error_code), C.ERROR_NAMES[error_code]);
        lane.refusals.push(entry.auth);
      }
    }
    return result;
  }

  report(root, result) {
    if (result.ctrl_kind === C.CTRL_COMMIT_REJECTED) {
      const lane = [...this.lanes.values()].find(({ sim }) => sim === root.sim);
      assert.ok(lane.spoiled.has(name({ ...root.sim, ...result })), `the host rejected a good commit: ${result.error_name}`);
    }
    return super.report(root, result);
  }

  deliver(key, event) {
    const result = super.deliver(key, event);
    if (result.ack_required) this.lanes.get(key).unanswered.add(event.event_seq);
    return result;
  }

  /** An event that waits for an acknowledgment is offered again whenever something has moved. */
  settle() {
    super.settle();
    if (this.retrying) return;
    this.retrying = true;
    for (const [key, { sim }] of this.roots) if (sim.blocked_tree_event) this.retry(key);
    this.retrying = false;
  }
}

/**
 * One JavaScript thread and its host.
 *
 * `pump` says when the queues move without being asked: never ('queued'), all of both while
 * JavaScript waits for the host ('measuring'), inside every call, as in a browser ('direct'),
 * or inside every call but only for what was sent before it ('late').
 */
export class BridgeThread {
  tasks = []; // Microtasks, as { key, run }.
  apps = []; // For `BridgeApp`.
  interruptions = []; // Methods of a lane that the host calls first, one for each step that JavaScript waits for.
  waits = 0; // How often a chunk had to wait for a slot.
  pending = 0; // Microtasks of the tests with React, which can't look into the real queue.
  failed = []; // Checks that failed where the bridge, React or a test could take the error for one of its own.

  constructor({ pump = 'queued', slots = 8, events = 8, buffer_bytes } = {}) {
    Object.assign(this, { pump, slots, events });
    this.host = new Host({ slots, events, buffer_bytes, direct: pump === 'direct' });
  }

  get lanes() { return [...this.host.lanes.values()]; }

  /** JavaScript stands still until the host has handled one more thing. */
  wait() {
    const next = this.interruptions.shift();
    next?.lane[next.call]();
    assert.ok(this.host.lane.length > 0 || this.host.measure_reply, 'JavaScript would wait forever');
    this.host.step();
  }

  runHost() {
    while (this.host.lane.length > 0) this.host.step();
  }

  deliverAll() {
    // One root's message can bring another root a new one, as with a font.
    while (this.lanes.some(lane => lane.hasMessage)) {
      for (const lane of this.lanes) while (lane.hasMessage) lane.deliver();
    }
  }

  checkFailed() {
    if (this.failed.length > 0) throw this.failed[0];
  }

  /** What has to hold once everything has come to rest. */
  checkDrained() {
    this.checkFailed();
    const { free_slots, free_events, roots, thread } = this.host;
    assert.equal(free_slots, this.slots, 'a transfer slot was lost');
    assert.equal(free_events, this.events, 'room for an event was lost');
    assert.equal(thread.waiting_font, null, 'a font never changed');
    for (const { key, sim, misuses } of this.lanes) {
      assert.deepEqual(misuses, []);
      assert.equal(roots.has(key), sim.alive, 'a closed root still holds its space');
    }
  }

  /** A new font for every root of the thread. */
  changeFont() { this.host.changeFont({ dpi_scale_milli: 2000 }); }
}

/** One root's way to the host. */
export class BridgeLane {
  bridge = null; // Set by whoever makes the bridge.
  edits = []; // Read by JavaScript, which has not run their handlers yet.
  keys = []; // The same for key events that wait for an answer.
  unanswered = new Set(); // The sequences of those, until JavaScript reads them.
  log = []; // What JavaScript sent, by name.
  presents = []; // Every presentation request, decoded.
  refusals = []; // Those that Blood did not authorize.
  measurements = [];
  damage = 0; // How many of the next commits arrive unreadable.
  lose = 0; // How many of the next commits cannot be sent.
  goodChunks = 0; // How many chunks of such a commit still arrive.
  spoiled = new Set(); // The commits that may fail.
  closedByHost = false;
  closedByOwner = false;
  width = 800_000; // Of the window, which Blood may not have heard of yet.
  endedEpoch = 0n; // The last epoch that JavaScript knows has failed.
  ended = false; // JavaScript closed the root, or knows that the host did.
  misuses = []; // Calls that JavaScript should have known better than to make.
  /** Throws when a frame sent now would not be ready. The driver of React knows. */
  checkReady = () => {};
  /** Throws when Blood just measured a tree that was not ready for it. */
  checkMeasured = () => {};
  /** Throws when a frame that Blood just authorized shows an old layout. */
  checkFrame = () => {};

  constructor({ thread, root_id = 1, root_incarnation = 1n, ...options } = {}) {
    this.thread = thread ?? new BridgeThread(options);
    this.host = this.thread.host;
    this.sim = new RootSim(root_id, root_incarnation, 1n, 1n, sizeOf(this.width));
    this.key = this.host.mount(this.sim);
    this.host.lanes.set(this.key, this);
    // The bridge takes every error of `sendChunk` for a lost commit, and React catches those of effects.
    for (const call of ['bindCommit', 'sendChunk', 'abortCommit', 'resync', 'measure', 'present', 'close']) {
      const run = this[call].bind(this);
      this[call] = (...args) => {
        try {
          return run(...args);
        } catch (error) {
          if (error !== noRoom) this.thread.failed.push(error);
          throw error;
        }
      };
    }
  }

  get pump() { return this.thread.pump; }

  // ---- What the bridge calls.

  enter(structural_epoch = Infinity) {
    if (this.ended) this.misuses.push('called for a root that was closed');
    else if (structural_epoch <= this.endedEpoch) this.misuses.push('called for an epoch that had failed');
    if (this.pump !== 'late') return;
    this.runHost();
    this.deliverAll();
  }

  bindCommit(binding) {
    this.enter(binding.structural_epoch);
    this.failing = this.lose > 0 ? 'lose' : this.damage > 0 ? 'damage' : null;
    if (this.failing) {
      this[this.failing]--;
      this.spoiled.add(name(binding));
    }
    this.log.push('bind');
    this.binding = binding;
    this.chunks = 0;
  }

  sendChunk(frame) {
    assert.ok(frame instanceof Uint8Array);
    this.enter(this.binding.structural_epoch);
    const failing = this.chunks++ >= this.goodChunks ? this.failing : null;
    if (failing === 'lose') throw noRoom;
    const { host, thread, key, binding } = this;
    const sent = failing === 'damage' ? new Uint8Array(3) : frame.slice();
    let waited = false;
    while (host.sendChunk(key, binding, sent).status === 'wait') {
      waited = true;
      thread.wait();
    }
    if (waited) thread.waits++;
    this.sent('chunk', waited);
  }

  abortCommit(binding) {
    this.enter(binding.structural_epoch);
    this.endedEpoch = binding.structural_epoch;
    this.spoiled.add(name(binding));
    this.host.abort(this.key, binding);
    this.sent('abort');
  }

  resync(target) {
    this.enter();
    this.host.resync(this.key, target);
    this.sent('resync');
  }

  close({ root_id, root_incarnation }, close_reason) {
    assert.deepEqual([root_id, root_incarnation], [this.sim.root_id, this.sim.root_incarnation]);
    assert.ok(closeReasons.includes(close_reason));
    this.ended = this.closedByOwner = true;
    this.host.close(this.key);
    this.sent('close');
  }

  present(frame) {
    const auth = decodeFrame(frame, C.FRAME_KIND_CONTROL);
    assert.equal(auth.ctrl_kind, C.CTRL_PRESENT_AUTH);
    assert.equal(auth.ctrl_flags, C.PRESENT_FLAG_NO_CORRECTION_NEEDED);
    this.checkReady(auth);
    this.enter(BigInt(auth.structural_epoch));
    this.presents.push(auth);
    this.host.present(this.key, auth);
    this.sent('present');
  }

  measure(frame) {
    this.enter();
    this.log.push('measure');
    const request = decodeFrame(frame, C.FRAME_KIND_CONTROL);
    assert.equal(request.ctrl_kind, C.CTRL_MEASURE_REQ);
    const { host, thread } = this;
    host.measure(this.key, request);
    while (!host.measure_reply) thread.wait();
    const { measure_status, rect } = host.measure_reply;
    host.measure_reply = null;
    if (measure_status === C.MEASURE_STATUS_OK && !this.sim.requires_resync) this.checkMeasured();
    if (this.pump !== 'queued') thread.deliverAll();
    const reply = decodeFrame(encodeControlFrame({
      ...request, ctrl_kind: C.CTRL_MEASURE_REPLY, status: measure_status, ...rect,
    }), C.FRAME_KIND_CONTROL);
    assert.equal(reply.request_id, request.request_id);
    this.measurements.push(reply);
    return reply;
  }

  sent(kind, waited = false) {
    this.log.push(kind);
    if (this.pump === 'direct' || waited && this.pump !== 'queued') this.thread.deliverAll();
  }

  // ---- What tests call.

  /** From JavaScript, not yet handled by the host. */
  get queue() { return this.host.lane.filter(({ key }) => key === this.key); }

  /** Whether the host has something for JavaScript to read. */
  get hasMessage() {
    const { host, key } = this;
    const root = host.roots.get(key);
    return Boolean(root && !root.done && (host.thread.unread_font || root.acceptance || root.rejection || root.close
      || root.events.length > 0 || host.thread.roots.get(key)?.unread_resize));
  }

  /** Reads one message. Returns it if it is for the bridge, and otherwise keeps it. */
  read() {
    const message = this.host.read(this.key);
    if (message.ctrl_kind === C.CTRL_FONT_EPOCH) return null; // The sizes that follow say all there is to do.
    const bytes = message.event_kind ? encodeEventFrame({ timestamp_us: 0n, ...message }) : encodeControlFrame(message);
    if (message.event_kind === C.EV_INPUT) this.edits.push(readEdit(bytes));
    else if (message.event_kind === C.EV_KEY) {
      const { event_seq, structural_epoch, target_node } = message;
      if (!this.unanswered.delete(event_seq)) return null;
      this.keys.push({ target_node, ack: { structural_epoch, node_id: target_node, event_seq, event_bit: C.EVENT_MASK_KEY_DOWN, prevented: false } });
    } else return readMessage(bytes);
    return null;
  }

  deliver() {
    const message = this.read();
    if (message?.kind === 'rejected') this.endedEpoch = message.structural_epoch;
    if (message?.kind === 'closed') this.ended = true;
    if (message) this.bridge.receive(message);
  }

  hostStep() { this.host.step(); }
  runHost() { this.thread.runHost(); }
  deliverAll() { this.thread.deliverAll(); }

  /** The window changes. Each size is new, so a lost one shows. */
  resize() { this.host.resize(this.key, sizeOf(this.width += 1000)); }

  changeFont() { this.thread.changeFont(); }

  /** The host closes the root for its own reasons. */
  closeHost(close_reason = C.CLOSE_REASON_USER) {
    if (this.host.closeRoot(this.key, close_reason).status === 'closed') this.closedByHost = true;
  }

  /** A key goes down at `target_node`. Returns whether JavaScript will hear of it now. */
  press(target_node) {
    const { structural_epoch } = this.sim;
    return this.host.dispatch(this.key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch, target_node }).status === 'delivered';
  }

  /** The same, and JavaScript reads it at once. Returns what the handler has to acknowledge. */
  keyEvent(target_node) {
    if (!this.press(target_node)) return null;
    this.deliverAll();
    return this.keys.pop()?.ack ?? null;
  }

  /** The user types into the first input. Returns false if the edit cannot happen now. */
  type(typed) {
    return this.edit(input => typeOver(input, typed));
  }

  /** The user moves the caret in the first input. */
  select(offset) {
    return this.edit(input => moveCaret(input, offset));
  }

  edit(edited) {
    const { sim } = this;
    const input = [...sim.nodes.values()].find(isInput);
    if (!input) return false;
    const edit = edited(input);
    const { status } = this.host.dispatch(this.key, {
      event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC, structural_epoch: sim.structural_epoch, target_node: { ...input.id }, ...edit,
    });
    if (status === 'delivered') applyEdit(sim, input, edit);
    return status === 'delivered';
  }

  /** The text on screen in the first input. */
  get inputText() { return [...this.sim.nodes.values()].find(isInput)?.text; }

  /** The newest commit that Blood let the host draw. */
  get lastFrame() {
    const frame = this.sim.presented_frames.at(-1);
    return frame && name(frame);
  }
}

/** The tree a record describes, in the form `readTree` gives for the model. Only fields these tests use. */
export function readRecord({ root }) {
  const childrenOf = node => {
    const children = [];
    for (let child = node.first; child; child = child.next) children.push(child);
    return children;
  };
  const read = node => [node.kind, node.hidden, node.input?.text ?? node.fields.text ?? '',
    Object.fromEntries([...node.fields.props ?? []].map(([key, { value }]) => [key, value])),
    childrenOf(node).map(read)];
  return childrenOf(root).map(read);
}

/** The model's tree in the same form. */
export function readModel(sim) {
  const read = ({ index }) => {
    const node = sim.nodes.get(index);
    return [node.kind, (node.flags & C.NODE_FLAG_HIDDEN) !== 0, node.text,
      Object.fromEntries([...node.props].map(([key, { value }]) => [key, value])),
      node.children.map(read)];
  };
  return sim.root_children.map(read);
}
