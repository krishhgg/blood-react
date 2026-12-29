// A real queue between RootBridge and the Wire V1 reference model, in both
// directions and as bytes. Tests choose when each side gets to work.
import assert from 'node:assert/strict';
import {
  C, RootSim, ThreadSim, decodeFrame, encodeControlFrame, encodeEventFrame,
} from '../../../scripts/wire-v1-codec.mjs';
import { isInput, moveCaret, readEdit, typeInto } from './record-sim.mjs';

const lastU64 = 2n ** 64n - 1n;
const sizeOf = width_milli => ({ width_milli, height_milli: 600_000, dpi_scale_milli: 2000 });
const closeReasons = [C.CLOSE_REASON_USER, C.CLOSE_REASON_PROGRAMMATIC, C.CLOSE_REASON_SYSTEM_SHUTDOWN];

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

/**
 * `pump` says when the queues move without being asked: never ('queued'), all of both while
 * a measurement waits ('measuring'), inside every call, as in a browser ('direct'), or inside
 * every call but only for what was sent before it ('late').
 */
export class BridgeLane {
  bridge = null; // Set by whoever makes the bridge.
  queue = []; // From JavaScript, not yet handled by the host.
  inbox = []; // From the host, not yet read by JavaScript.
  edits = []; // Read by JavaScript, which has not run their handlers yet.
  log = []; // What JavaScript sent, by name.
  presents = []; // Every presentation request, decoded.
  refusals = []; // Those that Blood did not authorize.
  measurements = [];
  damage = 0; // How many of the next commits arrive unreadable.
  lose = 0; // How many of the next commits cannot be sent.
  goodChunks = 0; // How many chunks of such a commit still arrive.
  width = 800_000; // Of the window, which Blood may not have heard of yet.
  endedEpoch = 0n; // The last epoch that JavaScript knows has failed.
  ended = false; // JavaScript closed the root, or knows that the host did.
  misuses = []; // Calls that JavaScript should have known better than to make.
  hostClosed = false; // The host closed the root for its own reasons.
  /** Throws when a frame sent now would not be ready. The driver of React knows. */
  checkReady = () => {};
  /** Throws when Blood just measured a tree that was not ready for it. */
  checkMeasured = () => {};
  /** Throws when a frame that Blood just authorized shows an old layout. */
  checkFrame = () => {};

  constructor({ root_id = 1, root_incarnation = 1n, pump = 'queued' } = {}) {
    this.sim = new RootSim(root_id, root_incarnation, 1n, 1n, sizeOf(800_000));
    this.thread = new ThreadSim(); // Holds sizes and fonts until Blood can take them.
    this.thread.mount(this.sim);
    this.pump = pump;
  }

  // ---- What the bridge calls.

  enter(structural_epoch = Infinity) {
    if (this.ended) this.misuses.push('called for a root that was closed');
    else if (structural_epoch <= this.endedEpoch) this.misuses.push('called for an epoch that had failed');
    if (this.pump === 'late') this.catchUp();
  }

  bindCommit(binding) {
    this.enter(binding.structural_epoch);
    this.failing = this.lose > 0 ? 'lose' : this.damage > 0 ? 'damage' : null;
    if (this.failing) this[this.failing]--;
    this.chunks = 0;
    this.push('bind', { binding });
    this.open = binding;
  }

  sendChunk(frame) {
    assert.ok(frame instanceof Uint8Array);
    this.enter(this.open.structural_epoch);
    const failing = this.chunks++ >= this.goodChunks ? this.failing : null;
    if (failing === 'lose') throw new Error('no room for the commit');
    const damaged = failing === 'damage';
    this.push('chunk', { binding: this.open, frame: damaged ? new Uint8Array(3) : frame.slice(), damaged });
  }

  abortCommit(binding) {
    this.enter(binding.structural_epoch);
    this.endedEpoch = binding.structural_epoch;
    this.push('abort', { binding });
  }

  resync(target) {
    this.enter();
    this.push('resync', { target });
  }

  close(root, close_reason) {
    assert.ok(closeReasons.includes(close_reason));
    this.ended = true;
    this.push('close', { root });
  }

  present(frame) {
    const auth = decodeFrame(frame, C.FRAME_KIND_CONTROL);
    assert.equal(auth.ctrl_kind, C.CTRL_PRESENT_AUTH);
    assert.equal(auth.ctrl_flags, C.PRESENT_FLAG_NO_CORRECTION_NEEDED);
    this.checkReady(auth);
    this.enter(BigInt(auth.structural_epoch));
    this.presents.push(auth);
    this.push('present', { auth });
  }

  measure(frame) {
    this.enter();
    this.log.push('measure');
    const request = decodeFrame(frame, C.FRAME_KIND_CONTROL);
    assert.equal(request.ctrl_kind, C.CTRL_MEASURE_REQ);
    this.runHost();
    const result = this.sim.requestMeasure(request);
    this.thread.afterEntry(this.sim.root_id);
    assert.equal(result.status, 'replied', 'a measurement would wait forever');
    if (result.measure_status === C.MEASURE_STATUS_OK && !this.sim.requires_resync) this.checkMeasured();
    if (this.pump !== 'queued') this.deliverAll();
    const reply = decodeFrame(encodeControlFrame({
      ...request, ctrl_kind: C.CTRL_MEASURE_REPLY, status: result.measure_status, ...result.rect,
    }), C.FRAME_KIND_CONTROL);
    assert.equal(reply.request_id, request.request_id);
    this.measurements.push(reply);
    return reply;
  }

  // ---- What tests call.

  push(name, entry) {
    this.log.push(name);
    this.queue.push({ name, ...entry });
    if (this.pump === 'direct') this.catchUp();
  }

  catchUp() {
    this.runHost();
    this.deliverAll();
  }

  runHost() {
    while (this.queue.length > 0) this.hostStep();
  }

  deliverAll() {
    while (this.inbox.length > 0) this.deliver();
    while (this.hasNewLayout) this.deliverLayout();
  }

  /** A font or size waits to be read. It has a place of its own, so other messages can overtake it. */
  get hasNewLayout() {
    return Boolean(this.thread.unread_font || this.thread.roots.get(this.sim.root_id)?.unread_resize);
  }

  deliverLayout() {
    const { message } = this.thread.read(this.sim.root_id);
    if (message.event_kind === C.EV_RESIZE) this.bridge.receive(readMessage(encodeEventFrame({ ...message, timestamp_us: 0n })));
  }

  /** The window changes. Each size is new, so a lost one shows. */
  resize() { this.thread.resize(this.sim.root_id, sizeOf(this.width += 1000)); }

  changeFont() { this.thread.changeFont({ dpi_scale_milli: 2000 }); }

  deliver() {
    const bytes = this.inbox.shift();
    if (bytes.isInput) return void this.edits.push(readEdit(bytes));
    const message = readMessage(bytes);
    if (message.kind === 'rejected') this.endedEpoch = message.structural_epoch;
    if (message.kind === 'closed') this.ended = true;
    this.bridge.receive(message);
  }

  hostStep() {
    this.handle(this.queue.shift());
    this.thread.afterEntry(this.sim.root_id);
  }

  /** The host handles one thing. A failure that no test asked for is a mistake of the bridge. */
  handle({ name, binding, frame, damaged, target, auth, root }) {
    const { sim } = this;
    if (name === 'bind') this.report(sim.bindCommit(binding), false);
    if (name === 'chunk') this.report(sim.applyCommitFrameBytes(frame, binding), damaged);
    if (name === 'abort') this.report(sim.abortCommit(binding), true);
    if (name === 'resync') {
      const { alive } = sim;
      const { status } = sim.resync(target);
      assert.ok(status !== 'ignored' || !alive, 'a resync that was not needed');
      if (status === 'closed') this.sendClose(C.CLOSE_REASON_SYSTEM_SHUTDOWN);
    }
    if (name === 'close') sim.close(root); // Already closed is fine: both sides can close at once.
    if (name === 'present') {
      const { error_code } = sim.authorizePresent(auth);
      if (!error_code) return this.checkFrame();
      // The bridge can only be late in learning of a new size, or that the epoch or the root has ended.
      const late = error_code === C.ERR_STALE_PRESENT_AUTH && BigInt(auth.resize_epoch) < sim.resize_epoch;
      assert.ok(late || [C.ERR_RESYNC_REQUIRED, C.ERR_ROOT_CLOSED].includes(error_code), C.ERROR_NAMES[error_code]);
      this.refusals.push(auth);
    }
  }

  report(result, expected) {
    const { sim } = this;
    const root = { root_id: sim.root_id, root_incarnation: sim.root_incarnation, structural_epoch: sim.structural_epoch };
    if (result.status === 'closed') this.sendClose(C.CLOSE_REASON_SYSTEM_SHUTDOWN); // No sequence is left.
    if (result.ctrl_kind === undefined) {
      const local = [C.ERR_RESYNC_REQUIRED, C.ERR_ROOT_CLOSED];
      if (result.status === 'rejected') assert.ok(local.includes(result.error_code), result.error_name);
      return;
    }
    if (result.status === 'rejected') assert.ok(expected, `the host rejected a good commit: ${result.error_name}`);
    this.inbox.push(encodeControlFrame({ ...root, ...result }));
    if (result.root_closed) this.sendClose(C.CLOSE_REASON_SYSTEM_SHUTDOWN);
  }

  /** The host closes the root for its own reasons. */
  closeHost(close_reason = C.CLOSE_REASON_USER) {
    const { root_id, root_incarnation } = this.sim;
    if (this.sim.close({ root_id, root_incarnation }).status !== 'closed') return;
    this.hostClosed = true;
    this.sendClose(close_reason);
    this.thread.afterEntry(root_id);
  }

  sendClose(close_reason) {
    const { root_id, root_incarnation } = this.sim;
    this.inbox.push(encodeEventFrame({
      event_kind: C.EV_CLOSE, root_id, root_incarnation, event_seq: lastU64, timestamp_us: 0n, close_reason,
    }));
  }

  /** A key event at `node`, if Blood lets it through. Returns what the handler has to acknowledge. */
  keyEvent(node_id) {
    const { sim } = this;
    const event_seq = sim.last_tree_event_seq + 1n;
    const { status, ack_required } = sim.dispatchTreeEvent({
      event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, root_id: sim.root_id, root_incarnation: sim.root_incarnation,
      structural_epoch: sim.structural_epoch, event_seq, target_node: node_id,
    });
    if (status !== 'delivered' || !ack_required) return null;
    return { structural_epoch: sim.structural_epoch, node_id, event_seq, event_bit: C.EVENT_MASK_KEY_DOWN, prevented: false };
  }

  /** The user types into the first input. Returns false if Blood takes no events now. */
  type(typed) {
    return this.inputEvent(input => typeInto(this.sim, input, typed));
  }

  /** The user moves the caret in the first input. */
  select(offset) {
    return this.inputEvent(input => moveCaret(this.sim, input, offset));
  }

  inputEvent(act) {
    const { sim } = this;
    const input = [...sim.nodes.values()].find(isInput);
    if (!input || !sim.alive || sim.requires_resync || sim.rebuilding) return false;
    this.inbox.push(Object.assign(act(input), { isInput: true }));
    return true;
  }

  /** The text on screen in the first input. */
  get inputText() { return [...this.sim.nodes.values()].find(isInput)?.text; }

  /** The newest commit that Blood let the host draw. */
  get lastFrame() {
    const { structural_epoch, commit_seq } = this.sim.presented_frames.at(-1) ?? {};
    return structural_epoch && `${structural_epoch}/${commit_seq}`;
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
