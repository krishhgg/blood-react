// A stand-in for React on one root of a thread: commits, layout effects that measure, and
// synchronous updates. Each step is a separate call, so tests can put anything between two.
import assert from 'node:assert/strict';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { RootBridge } from '../dist/packages/reconciler/src/root-bridge.js';
import { BridgeLane, readModel, readRecord } from './bridge-lane.mjs';
import { sameId } from './record-sim.mjs';

const listens = { prevent_default_mask: C.EVENT_MASK_KEY_DOWN };
const fields = ({ size, value }) => ({
  events: listens,
  value,
  props: new Map([['size', { kind: 'String', value: String(size) }]]),
});

/** What the handler of a controlled input can make of the text it gets. */
export const answers = { accept: text => text, refuse: (_text, value) => value, change: text => text.toUpperCase() };

export class BridgeApp {
  closes = [];
  errors = [];
  open = false; // Inside a commit.
  update = false; // A synchronous state update waits for React.
  valueChanged = false; // Components measure again in the next commit, because an input has a new value.
  views = []; // The root's children, oldest first.
  removed = []; // Its former children. An event can still be on its way to one.
  heard = ''; // The epoch and revision of the last text a handler got.
  onClose = () => {};

  constructor(options) {
    this.lane = new BridgeLane(options);
    this.thread = this.lane.thread;
    this.thread.apps.push(this);
    this.lane.checkReady = auth => this.checkReady(auth);
    this.lane.checkFrame = () => this.checkFrame();
    this.lane.checkMeasured = () => this.checkMeasured();
    this.width = this.drawnWidth = this.lane.width;
    this.bridge = new RootBridge({
      root_id: this.lane.sim.root_id,
      root_incarnation: this.lane.sim.root_incarnation,
      transport: this.lane,
      flushSync: work => this.flushSync(work),
      schedule: run => { this.tasks.push({ key: this.lane.key, run }); },
      onClose: reason => {
        this.closes.push(reason);
        this.onClose();
      },
      onResize: ({ width_milli }) => {
        if (width_milli === this.width) return;
        this.width = width_milli;
        this.update = true;
      },
    });
    this.lane.bridge = this.bridge;
    this.record = this.bridge.record;
  }

  get tasks() { return this.thread.tasks; }
  get epoch() { return this.bridge.structural_epoch; }
  /** What a measured size belongs to. */
  get layout() { return `${this.epoch}/${this.bridge.resize_epoch}`; }

  // ---- React.

  /** Whether React has a commit open, on any root. */
  get inCommit() { return this.thread.apps.some(app => app.open); }

  begin() {
    assert.ok(!this.inCommit);
    this.open = true;
    this.bridge.beginCommit();
  }

  /** Ends the commit, runs layout effects, and then the updates they made. */
  end(layoutEffect = () => {}) {
    if (this.update) this.applyUpdate();
    this.bridge.endCommit();
    this.open = false;
    if (this.valueChanged) {
      this.valueChanged = false;
      for (const { run, unregister } of this.views) if (unregister) run();
    }
    layoutEffect();
    this.flushUpdate();
  }

  applyUpdate() {
    this.update = false;
    this.drawnWidth = this.width;
    for (const view of this.views) this.record.update(view.node, fields(view));
  }

  flushUpdate() {
    while (this.update) {
      this.begin();
      this.end();
    }
  }

  /** Finishes the updates of every root, as React does. */
  flushSync(work) {
    assert.ok(!this.inCommit, 'React ignores flushSync during a commit');
    try { work(); } finally { this.flushUpdates(); }
  }

  flushUpdates() {
    while (this.thread.apps.some(app => app.update)) for (const app of this.thread.apps) app.flushUpdate();
  }

  // ---- What an application does inside a commit.

  add(kind = C.NODE_KIND_VIEW, value, size = 'plain') {
    const view = { size, value };
    view.node = this.record.createNode(kind, fields(view));
    this.record.insertBefore(this.record.root, view.node);
    this.views.push(view);
    return view;
  }

  addText(text) {
    this.record.insertBefore(this.record.root, this.record.createNode(C.NODE_KIND_TEXT, { text }));
  }

  remove(view = this.views.at(-1)) {
    this.removed.push(...this.views.splice(this.views.indexOf(view), 1));
    view.unregister?.();
    this.record.removeChild(this.record.root, view.node);
  }

  /** Gives an input a value of React's own. */
  set(view, value) {
    view.value = value;
    this.valueChanged = true;
    this.record.update(view.node, fields(view));
  }

  /**
   * A component that measures itself, and draws again when it learns its size in this epoch.
   * Its size also depends on the text of the first input.
   */
  mount() {
    this.begin();
    const view = this.add(C.NODE_KIND_VIEW, undefined, 'none');
    this.end(() => {
      view.run = () => {
        const { layout } = this;
        view.ranIn = layout;
        const { status } = this.bridge.measure(view.node);
        if (status !== C.MEASURE_STATUS_OK) return;
        view.text = this.lane.inputText;
        if (view.size === layout) return;
        view.size = layout;
        this.update = true;
      };
      view.unregister = this.bridge.registerMeasuring(view.run);
    });
    return view;
  }

  commit(change = () => {}) {
    this.begin();
    change();
    this.end();
  }

  /** The view that an event is for. React may have removed it since. */
  viewOf(target) {
    return [...this.views, ...this.removed].find(({ node }) => {
      const id = this.record.nodeId(node);
      return id && sameId(id, target);
    });
  }

  /** A key goes down at the first view. Returns whether JavaScript will hear of it now. */
  press() {
    const id = this.record.nodeId(this.views[0].node);
    return Boolean(id) && this.lane.press(id);
  }

  /** Runs the handler of the oldest key event. It sets no state. */
  answerKey() {
    const { target_node, ack } = this.lane.keys.shift();
    const view = this.viewOf(target_node);
    if (view) this.bridge.acknowledgeEvent(view.node, ack);
  }

  /** The same at once, if the event gets through. */
  key() {
    if (!this.press()) return false;
    this.lane.deliverAll();
    while (this.lane.keys.length > 0) this.answerKey();
    return true;
  }

  /**
   * Hands over the oldest input event. The handler draws again only if the value is new to
   * it, and never does for an input without one.
   */
  edit(answer = answers.accept) {
    const edit = this.lane.edits.shift();
    const view = this.viewOf(edit.target_node);
    if (!view) return;
    this.bridge.handleEdit(view.node, edit, () => {
      assert.ok(this.views.includes(view), 'a handler ran for an input that was removed');
      const revision = `${edit.structural_epoch}/${edit.edit_rev}`;
      assert.notEqual(revision, this.heard, 'a handler heard of text twice');
      assert.ok(edit.edit_rev > 0n, 'a handler heard of text that nobody typed');
      this.heard = revision;
      const value = answer(edit.text, view.value);
      if (view.value === undefined || value === view.value) return;
      view.value = value;
      this.update = this.valueChanged = true;
    });
  }

  runTask() {
    try {
      this.tasks.shift().run();
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error; // A check failed.
      this.errors.push(error);
    }
  }

  runTasks() {
    while (this.tasks.length > 0) this.runTask();
  }

  // ---- What has to hold.

  checkReady({ structural_epoch, resize_epoch, commit_seq }) {
    assert.ok(!this.inCommit, 'asked to present inside a commit');
    assert.ok(!this.thread.apps.some(app => app.update), 'asked to present before React was done');
    assert.equal(`${structural_epoch}/${resize_epoch}`, this.layout);
    assert.equal(BigInt(commit_seq), this.record.commit_seq, 'asked to present an old commit');
    for (const { unregister, ranIn } of this.views) {
      if (unregister) assert.equal(ranIn, this.layout, 'asked to present before a component measured again');
    }
  }

  checkMeasured() {
    assert.equal(this.drawnWidth, this.lane.sim.viewport.width_milli, 'measured before the application drew for the new size');
  }

  checkFrame() {
    const { sim } = this.lane;
    for (const { props } of sim.nodes.values()) {
      const size = props?.get('size')?.value ?? 'plain';
      if (size !== 'plain') assert.equal(size, `${sim.structural_epoch}/${sim.resize_epoch}`, 'a frame shows an old layout');
    }
  }

  /** Whether this root has anything left to do. */
  get busy() {
    const { hasMessage, edits, keys } = this.lane;
    return this.open || this.update || hasMessage || edits.length + keys.length > 0;
  }

  /** Lets both sides finish everything, on every root of the thread. */
  drain() {
    const { thread, tasks } = this;
    const { apps, host } = thread;
    for (let rounds = 0; tasks.length + host.lane.length > 0 || apps.some(app => app.busy); rounds++) {
      assert.ok(rounds < 20, 'the bridge never comes to rest');
      for (const app of apps) if (app.open) app.end();
      this.flushUpdates();
      this.runTasks();
      thread.runHost();
      thread.deliverAll();
      for (const app of apps) {
        while (app.lane.edits.length > 0) app.edit();
        while (app.lane.keys.length > 0) app.answerKey();
      }
    }
  }

  checkDrained() {
    const { bridge, lane, record, closes } = this;
    const { sim, lastFrame } = lane;
    this.thread.checkDrained();
    assert.ok(closes.length <= 1, 'the owner heard twice that the root closed');
    assert.equal(sim.active_measures.size, 0);
    if (!sim.alive) assert.equal(closes.length, 1, 'the owner never heard that the root closed');
    if (closes.length > 0) {
      assert.ok(!sim.alive, 'the host never heard that the root closed');
      return;
    }
    assert.ok(!sim.requires_resync, 'the root was never rebuilt');
    assert.deepEqual(readModel(sim), readRecord(record));
    if (record.commit_seq > 0n) {
      assert.equal(lastFrame, `${bridge.structural_epoch}/${record.commit_seq}`, 'the newest commit is not on screen');
    }
    assert.equal(this.width, lane.width, 'the application never heard of the last size');
    assert.equal(sim.viewport.width_milli, lane.width, 'Blood never heard of the last size');
    assert.equal(sim.settle_required, false, 'a new size was never drawn');
    assert.equal(sim.pending_event_acks.size, 0, 'an event was never acknowledged');
    assert.equal(record.slots.waiting.length, 0, 'a deleted slot was never freed');
    const controlled = this.views.find(({ node }) => node.input)?.value !== undefined;
    for (const { node, unregister, size, text, value } of this.views) {
      if (unregister) assert.equal(size, this.layout, 'a component kept an old size');
      if (unregister && controlled) assert.equal(text, lane.inputText, 'a component measured text that is gone');
      if (value !== undefined) assert.equal(node.input.text, value, 'an input shows text that React did not give it');
    }
  }
}
