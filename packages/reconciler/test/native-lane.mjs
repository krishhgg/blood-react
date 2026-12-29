// The reference model and the native lane, one step at a time. Every call goes to the model first.
// Then JavaScript makes it through NativeTransport, or the host's thread makes it, and the result and
// the whole state of the lane must be the same. `pkg/js_check` is the host.
import assert from 'node:assert/strict';
import { MirroredLane } from '../../../scripts/mirrored-lane.mjs';
import { MirroredRoot, Recorder, command, hex } from '../../../scripts/mirrored-root.mjs';
import { messageFrame } from '../../../scripts/mirrored-thread.mjs';
import { C, encodeControlFrame } from '../../../scripts/wire-v1-codec.mjs';
import { NativeThread } from '../dist/packages/reconciler/src/native-transport.js';
import { hostOn } from './bridge-lane.mjs';

const DESCRIBE = Uint8Array.of(47); // The host only says what state the lane is in.
const [MOUNT, STEP] = [33, 41]; // The first command of the host's thread, and the first after JavaScript's.

/** Keeps the last step, and a hash of all of them. */
export class LiveRecorder extends Recorder {
  add(name, write, line) {
    this.last = { name, bytes: command(write), line };
    this.count = (this.count ?? 0) + 1;
    let hash = this.hash ?? 0x811c9dc5;
    for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 16777619);
    for (const byte of this.last.bytes) hash = Math.imul(hash ^ byte, 16777619);
    this.hash = hash >>> 0;
  }
}

/** The state of the lane, which is the last part of a line. */
const stateOf = line => line.slice(line.indexOf('slots='));

/**
 * `native` has `lane`, the `bloodLane` of the runtime, and the functions of `pkg/js_check/c/channel.c`.
 * Without it, only the model runs, and makes the same steps.
 */
export const nativeHost = native => class NativeHost extends hostOn(MirroredLane) {
  transports = new Map(); // key -> the bridge's production transport
  waiting = null; // While JavaScript waits: the commands for the host, and their lines.
  mustRetry = false;
  inbox = new Uint8Array(C.MAX_CHUNK_FRAME_BYTES);

  constructor(room) {
    super(room);
    if (!native) return;
    const { lane } = native;
    // The scenarios decide when JavaScript reads, not the event loop.
    this.thread_of_lane = new NativeThread({ __proto__: lane, onMessages: () => lane.onMessages(() => {}) });
  }

  // ---- The host's calls.

  runHost(bytes, line) {
    if (this.waiting) this.waiting.push({ bytes, line });
    else if (native) this.compare(native.hostRun(bytes), line);
  }

  mirror(name, code, ...rest) {
    const result = super.mirror(name, code, ...rest);
    const { bytes, line } = MirroredRoot.recorder.last;
    if (code !== MOUNT && code < STEP) return result; // `fromJavaScript` does the rest.
    this.runHost(bytes, line);
    this.offerAgain();
    return result;
  }

  mount(sim) {
    const key = super.mount(sim);
    if (native) this.transports.set(key, this.thread_of_lane.openRoot(sim, { receive() {}, onEvent() {} }));
    return key;
  }

  /** The model offers events again inside a call. For Blood that is a call of its own, right after. */
  retryBlocked() { this.mustRetry = true; }

  offerAgain() {
    if (this.retrying || !this.mustRetry) return;
    this.retrying = true;
    for (const [key, { sim }] of this.roots) if (sim.blocked_tree_event) this.retry(key);
    this.retrying = this.mustRetry = false;
  }

  // ---- JavaScript's calls.

  fromJavaScript(key, call) {
    const { line } = MirroredRoot.recorder.last;
    const { waiting } = this;
    this.waiting = null;
    let answer;
    if (native) {
      if (waiting) native.hostLater(Uint8Array.from(waiting.flatMap(({ bytes }) => [...bytes])));
      answer = call(this.transports.get(key));
      if (waiting) this.compare(native.hostResult(), waiting.map(each => each.line).join('\n'));
      this.compare(stateOf(native.hostRun(DESCRIBE)), stateOf(line));
    }
    this.offerAgain();
    return answer;
  }

  /** The host has to do something first. It finds the lane as this line says. */
  wait() {
    this.waiting ??= [];
    this.runHost(DESCRIBE, `state frames= ${stateOf(MirroredRoot.recorder.last.line)}`);
  }

  sendChunk(key, binding, frame) {
    const result = super.sendChunk(key, binding, frame);
    if (result.status === 'wait') this.wait();
    else {
      this.fromJavaScript(key, transport => {
        transport.bindCommit(binding);
        transport.sendChunk(frame);
      });
    }
    return result;
  }

  abort(key, binding) {
    const result = super.abort(key, binding);
    this.fromJavaScript(key, transport => transport.abortCommit(binding));
    return result;
  }

  resync(key, target) {
    const result = super.resync(key, target);
    this.fromJavaScript(key, transport => transport.resync(target));
    return result;
  }

  present(key, auth) {
    const result = super.present(key, auth);
    this.fromJavaScript(key, transport => transport.present(encodeControlFrame(auth)));
    return result;
  }

  close(key) {
    const [root_id, root_incarnation] = key.split('/');
    const result = super.close(key);
    this.fromJavaScript(key, transport => transport.close({ root_id: Number(root_id), root_incarnation: BigInt(root_incarnation) }));
    return result;
  }

  /** The native call only returns with the answer, so `takeMeasureReply` makes it. */
  measure(key, request) {
    const result = super.measure(key, request);
    this.measuring = { key, request };
    if (result.status === 'queued') this.wait();
    return result;
  }

  takeMeasureReply() {
    const { key, request } = this.measuring;
    const reply = super.takeMeasureReply();
    const answer = this.fromJavaScript(key, transport => transport.measure(encodeControlFrame(request)));
    const none = { x_milli: 0, y_milli: 0, width_milli: 0, height_milli: 0 };
    if (native) assert.deepEqual(answer, { status: reply.measure_status, ...none, ...reply.rect });
    return reply;
  }

  read(key) {
    const message = super.read(key);
    this.fromJavaScript(key, () => this.compare(this.readFrame(), hex(messageFrame(message))));
    return message;
  }

  readNothing() {
    if (native) this.compare(this.readFrame(), '');
  }

  readFrame() {
    return hex(this.inbox.subarray(0, native.lane.read(this.inbox)));
  }

  compare(blood, model) {
    if (blood === model) return;
    assert.ok(false, `Blood disagrees after "${MirroredRoot.recorder.last.name}"\n  model: ${model}\n  Blood: ${blood}`);
  }
};
