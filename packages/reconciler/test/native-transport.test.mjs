// The native transport on a stand-in for the host's functions. pkg/js_check runs it on the real
// ones, except for `receive`: there the scenarios decide when JavaScript reads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { C, decodeFrame, encodeControlFrame, encodeEventFrame } from '../../../scripts/wire-v1-codec.mjs';
import { decodeHostFrame, decodeMeasurement } from '../dist/packages/reconciler/src/host-frames.js';
import { NativeThread } from '../dist/packages/reconciler/src/native-transport.js';
import { RootBridge } from '../dist/packages/reconciler/src/root-bridge.js';

const last = 2n ** 64n - 1n;
const root = { root_id: 0xffffffff, root_incarnation: 2n ** 63n + 1n };
const target = { index: 7, gen: 0xffffffff };
const text = 'a\0é\u07ff\u0800\ufeff\uffff\u{10000}\u{10ffff}';

const accepted = { ctrl_kind: C.CTRL_COMMIT_ACCEPTED, ...root, structural_epoch: last, commit_seq: 5n, acked_delete_seq: last - 1n, released_node_count: 1, released_image_count: 2 };
const rejected = { ctrl_kind: C.CTRL_COMMIT_REJECTED, ...root, structural_epoch: last, commit_seq: last, error_code: 45, failed_op_index: 3 };
const label = { ...root, event_seq: last, timestamp_us: last - 2n };
const event = (event_kind, fields) => encodeEventFrame({ event_kind, ...label, ...fields });
const onTree = { target_node: target, structural_epoch: 2n ** 53n + 1n };
const resized = event(C.EV_RESIZE, { old_resize_epoch: last - 1n, new_resize_epoch: last, width_milli: 1, height_milli: 2, dpi_scale_milli: 3 });
const closed = event(C.EV_CLOSE, { close_reason: C.CLOSE_REASON_USER });
const key = event(C.EV_KEY, { ...onTree, phase: 1, key_flags: 1, mods: 3, key_code: 65, key: text, code: 'KeyA' });

/** The reference decoder's result without what the bridge has no use for. */
function expected(bytes) {
  const { frame_kind, event_kind, event_flags, ctrl_kind, ctrl_flags, ...fields } = decodeFrame(bytes);
  return fields;
}
const plain = value => Object.fromEntries(Object.entries(value).map(([name, field]) => [name, typeof field === 'bigint' ? field.toString() : field]));

test('every event on the tree keeps all its fields', () => {
  const selection = prefix => Object.fromEntries(['start_utf8', 'end_utf8', 'start_utf16', 'end_utf16'].map((name, i) => [`${prefix}_${name}`, i + 1]));
  const events = {
    pointer: event(C.EV_POINTER, { ...onTree, phase: 2, button: 1, pointer_type: 3, pointer_id: 9, mods: 5, x_milli: -4, y_milli: 2 ** 31 - 1 }),
    key,
    input: event(C.EV_INPUT, { ...onTree, edit_rev: last, ...selection('sel'), input_kind: 2, text }),
    ime: event(C.EV_IME, { ...onTree, ime_phase: 1, ...selection('cursor'), text }),
    scroll: event(C.EV_SCROLL, {
      ...onTree, scroll_x_milli: -(2n ** 63n), scroll_y_milli: 2n ** 63n - 1n, delta_x_milli: -1, delta_y_milli: 2, scroll_phase: 1, viewport_w_milli: 3, viewport_h_milli: 4,
    }),
    focus: event(C.EV_FOCUS, { ...onTree, related_node: { index: 0, gen: 0 }, focus_kind: 2 }),
  };
  for (const [kind, bytes] of Object.entries(events)) {
    const { kind: found, ...fields } = decodeHostFrame(bytes);
    assert.equal(found, kind);
    assert.deepEqual(plain(fields), expected(bytes));
  }
});

test('the committed event frames decode', () => {
  const read = name => new Uint8Array(readFileSync(new URL(`../../../wire/v1/vectors/valid/${name}.bin`, import.meta.url)));
  for (const name of ['focus', 'ime_preedit', 'input_optimistic', 'key', 'pointer_middle_click', 'pointer_right_click', 'scroll_2d_i64']) {
    const { kind, ...fields } = decodeHostFrame(read(`event_${name}`));
    assert.deepEqual(plain(fields), expected(read(`event_${name}`)), name);
  }
  for (const name of ['event_close', 'event_resize', 'ctrl_commit_accepted', 'ctrl_commit_rejected', 'ctrl_font_epoch']) {
    const { kind, size = {}, ...fields } = decodeHostFrame(read(name));
    const model = expected(read(name));
    if (kind === 'resized') model.resize_epoch = model.new_resize_epoch;
    for (const [field, value] of Object.entries(plain({ ...fields, ...size }))) assert.deepEqual(value, model[field], `${name} ${field}`);
  }
  for (const [name, status] of [['ok', C.MEASURE_STATUS_OK], ['closed', C.MEASURE_STATUS_CLOSED]]) {
    const model = expected(read(`ctrl_measure_reply_${name}`));
    const rect = decodeMeasurement(read(`ctrl_measure_reply_${name}`));
    assert.equal(rect.status, status);
    for (const [field, value] of Object.entries(rect)) assert.equal(value, model[field]);
  }
});

test('a frame that no host sends is an error', () => {
  const unknown = key.slice();
  unknown[C.ENV_OFF_KIND] = 9;
  assert.throws(() => decodeHostFrame(unknown), /unknown event frame 9/);
  const request = encodeControlFrame({ ctrl_kind: C.CTRL_PRESENT_AUTH, ...root, structural_epoch: 1n, resize_epoch: 1n, commit_seq: 1n });
  assert.throws(() => decodeHostFrame(request), /unknown control frame 5/);
  assert.throws(() => decodeMeasurement(key), /unknown event frame 2/);
});

/** The host's functions. `queue` has the messages that JavaScript has not read. */
class FakeLane {
  queue = [];
  calls = [];
  unread = false; // The last message that `read` gave.

  constructor() {
    for (const name of ['listen', 'sendChunk', 'abortCommit', 'resync', 'present', 'close']) {
      this[name] = (...args) => { this.calls.push([name, ...args]); };
    }
  }

  onMessages(receive) { this.receive = receive; }

  read(inbox) {
    this.unread = false;
    const [message] = this.queue;
    if (!message) return 0;
    if (message.length <= inbox.length) {
      inbox.set(message);
      this.queue.shift();
      this.unread = true;
    }
    return message.length;
  }

  measure(request, reply) {
    this.calls.push(['measure', request]);
    const frame = encodeControlFrame({ ...decodeFrame(request), ctrl_kind: C.CTRL_MEASURE_REPLY, status: 0, x_milli: -1, y_milli: 2, width_milli: 3, height_milli: 4 });
    reply.set(frame);
    return frame.length;
  }

  /** One round of the event loop. Returns the error, if one came out. */
  runTask() {
    try { this.receive(); } catch (error) { return error; }
  }
}

function open(onFont) {
  const lane = new FakeLane();
  const heard = [];
  const listener = { receive: ({ kind }) => { heard.push(kind); }, onEvent: ({ kind }) => { heard.push(kind); } };
  const thread = new NativeThread(lane, onFont ?? (({ font_epoch }) => { heard.push(`font ${font_epoch}`); }));
  const transport = thread.openRoot(root, listener);
  return { lane, heard, listener, thread, transport };
}

test('every call names its root, and the sequence after the last one is 0', () => {
  const { lane, transport } = open();
  const binding = { ...root, structural_epoch: last, commit_seq: last };
  const frame = new Uint8Array(3);
  transport.bindCommit(binding);
  transport.sendChunk(frame);
  transport.abortCommit({ ...binding, commit_seq: last + 1n });
  transport.abortCommit(binding);
  transport.resync(binding);
  transport.present(frame);
  transport.close(root, C.CLOSE_REASON_USER);
  const { root_id, root_incarnation } = root;
  assert.deepEqual(lane.calls, [
    ['listen', root_id, root_incarnation],
    ['sendChunk', root_id, root_incarnation, last, last, frame],
    ['abortCommit', root_id, root_incarnation, last, 0n],
    ['abortCommit', root_id, root_incarnation, last, last],
    ['resync', root_id, root_incarnation, last],
    ['present', frame],
    ['close', root_id, root_incarnation],
  ]);
});

test('a measurement returns the rectangle of the reply', () => {
  const { transport } = open();
  const request = encodeControlFrame({ ctrl_kind: C.CTRL_MEASURE_REQ, ...root, structural_epoch: 1n, resize_epoch: 1n, commit_seq: 1n, request_id: 1n, node_id: { index: 1, gen: 1 } });
  assert.deepEqual(transport.measure(request), { status: 0, x_milli: -1, y_milli: 2, width_milli: 3, height_milli: 4 });
});

test('messages are read in order, and each event ends its task', () => {
  const { lane, heard } = open();
  const font = encodeControlFrame({ ctrl_kind: C.CTRL_FONT_EPOCH, font_epoch: last, dpi_scale_milli: 2000 });
  lane.queue.push(font, encodeControlFrame(accepted), key, resized, key, encodeControlFrame(rejected), closed);
  lane.receive();
  assert.deepEqual(heard.splice(0), [`font ${last}`, 'accepted', 'key']);
  lane.receive();
  assert.deepEqual(heard.splice(0), ['resized', 'key']);
  lane.receive();
  assert.deepEqual(heard, ['rejected', 'closed']);
});

test('a task reads a limited number of messages', () => {
  const { lane, heard } = open();
  for (let i = 0; i < 100; i++) lane.queue.push(resized);
  const perTask = [];
  while (lane.queue.length > 0) {
    lane.receive();
    perTask.push(heard.splice(0).length);
  }
  assert.deepEqual(perTask, [32, 32, 32, 4]);
});

test('a message that could not be received comes again, and an event does not', () => {
  const { lane, heard, listener } = open();
  lane.queue.push(encodeControlFrame(rejected), key, resized);
  const { receive, onEvent } = listener;
  listener.receive = () => { throw new Error('no memory'); };
  for (let i = 0; i < 2; i++) assert.equal(lane.runTask().message, 'no memory');
  assert.ok(lane.unread, 'the host thinks that the message was received');
  assert.equal(lane.queue.length, 2);
  listener.receive = receive;
  listener.onEvent = () => { throw new Error('a handler failed'); };
  assert.equal(lane.runTask().message, 'a handler failed');
  listener.onEvent = onEvent;
  lane.receive();
  assert.deepEqual(heard, ['rejected', 'resized']);
});

test('a message that is longer than the buffer gets a longer one', () => {
  const { lane, listener } = open();
  const long = 'ü'.repeat(5000);
  let found;
  listener.onEvent = event => { found = event.text; };
  lane.queue.push(event(C.EV_INPUT, { ...onTree, edit_rev: 1n, sel_start_utf8: 0, sel_end_utf8: 0, sel_start_utf16: 0, sel_end_utf16: 0, input_kind: 1, text: long }), resized);
  lane.receive();
  assert.equal(found, long);
});

test('a root that is closed hears nothing more, also if it is mounted again', () => {
  const { lane, thread, heard } = open();
  const again = { ...root, root_incarnation: 5n };
  const later = [];
  const transport = thread.openRoot(again, { receive: ({ kind }) => { later.push(kind); }, onEvent() {} });
  const forAgain = encodeControlFrame({ ...accepted, root_incarnation: 5n });
  lane.queue.push(closed, resized, forAgain);
  lane.receive();
  assert.deepEqual([heard.splice(0), later.splice(0)], [['closed'], ['accepted']]);
  transport.close(again, C.CLOSE_REASON_USER);
  lane.queue.push(forAgain);
  lane.receive();
  assert.deepEqual([heard, later], [[], []]);
});

function bridgeWithoutMemory() {
  const { lane, listener, transport } = open();
  const tasks = [];
  const reasons = [];
  const host = { memory: false };
  const bridge = new RootBridge({
    ...root, transport, flushSync: work => { work(); }, onResize() {}, onClose: reason => { reasons.push(reason.close_reason); },
    schedule: work => {
      if (!host.memory) throw new Error('no memory');
      tasks.push(work);
    },
  });
  listener.receive = message => { bridge.receive(message); };
  return { lane, bridge, tasks, reasons, host };
}

test('a rejection is not lost when there is no memory to schedule the rebuild', () => {
  const { lane, tasks, host } = bridgeWithoutMemory();
  lane.queue.push(encodeControlFrame({ ...rejected, structural_epoch: 1n }));
  assert.equal(lane.runTask().message, 'no memory');
  host.memory = true;
  lane.receive();
  assert.equal(tasks.length, 1);
  tasks.shift()();
  assert.ok(lane.calls.some(([name]) => name === 'resync'));
});

test('the owner hears of the close when there was no memory to schedule that', () => {
  const { lane, tasks, reasons, host } = bridgeWithoutMemory();
  lane.queue.push(closed);
  assert.equal(lane.runTask().message, 'no memory');
  host.memory = true;
  lane.receive();
  assert.equal(tasks.length, 1);
  tasks.shift()();
  assert.deepEqual(reasons, [C.CLOSE_REASON_USER]);
});

test('an owner can close again when there was no memory for it', () => {
  const { bridge, tasks, reasons, host } = bridgeWithoutMemory();
  assert.throws(() => bridge.close(C.CLOSE_REASON_USER), /no memory/);
  host.memory = true;
  bridge.close(C.CLOSE_REASON_USER);
  bridge.close(C.CLOSE_REASON_USER);
  assert.equal(tasks.length, 1);
  tasks.shift()();
  assert.deepEqual(reasons, [C.CLOSE_REASON_USER]);
});
