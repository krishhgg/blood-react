// A stand-in for React on one root: commits, layout effects that measure, and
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
  tasks = []; // Microtasks.
  closes = [];
  errors = [];
  open = false; // Inside a commit.
  update = false; // A synchronous state update waits for React.
  views = []; // The root's children, oldest first.
  removed = []; // Its former children. An event can still be on its way to one.
  heard = ''; // The epoch and revision of the last text a handler got.
  onClose = () => {};

  constructor(options) {
    this.lane = new BridgeLane(options);
    this.lane.checkReady = auth => this.checkReady(auth);
    this.bridge = new RootBridge({
      root_id: this.lane.sim.root_id,
      root_incarnation: this.lane.sim.root_incarnation,
      transport: this.lane,
      flushSync: work => this.flushSync(work),
      schedule: work => { this.tasks.push(work); },
      onClose: reason => {
        this.closes.push(reason);
        this.onClose();
      },
    });
    this.lane.bridge = this.bridge;
    this.record = this.bridge.record;
  }

  get epoch() { return this.bridge.structural_epoch; }

  // ---- React.

  begin() {
    assert.ok(!this.open);
    this.open = true;
    this.bridge.beginCommit();
  }

  /** Ends the commit, runs layout effects, and then the updates they made. */
  end(layoutEffect = () => {}) {
    if (this.update) this.applyUpdate();
    this.bridge.endCommit();
    this.open = false;
    layoutEffect();
    this.flushUpdate();
  }

  applyUpdate() {
    this.update = false;
    for (const view of this.views) this.record.update(view.node, fields(view));
  }

  flushUpdate() {
    while (this.update) {
      this.begin();
      this.end();
    }
  }

  flushSync(work) {
    assert.ok(!this.open, 'React ignores flushSync during a commit');
    work();
    this.flushUpdate();
  }

  // ---- What an application does inside a commit.

  add(kind = C.NODE_KIND_VIEW, value) {
    const view = { size: 'none', value };
    view.node = this.record.createNode(kind, fields(view));
    this.record.insertBefore(this.record.root, view.node);
    this.views.push(view);
    return view;
  }

  remove(view = this.views.at(-1)) {
    this.removed.push(...this.views.splice(this.views.indexOf(view), 1));
    view.unregister?.();
    this.record.removeChild(this.record.root, view.node);
  }

  /** Gives an input a value of React's own. */
  set(view, value) {
    view.value = value;
    this.record.update(view.node, fields(view));
  }

  /** A component that measures itself, and draws again when it learns its size in this epoch. */
  mount() {
    this.begin();
    const view = this.add();
    this.end(() => {
      view.unregister = this.bridge.registerMeasuring(() => {
        view.ranIn = this.epoch;
        const { status } = this.bridge.measure(view.node);
        if (status !== C.MEASURE_STATUS_OK || view.size === this.epoch) return;
        view.size = this.epoch;
        this.update = true;
      });
    });
    return view;
  }

  commit(change = () => {}) {
    this.begin();
    change();
    this.end();
  }

  /** A key event whose handler sets no state. */
  key(view = this.views[0]) {
    const id = view && this.record.nodeId(view.node);
    const ack = id && this.lane.keyEvent(id);
    if (ack) this.bridge.acknowledgeEvent(view.node, ack);
    return Boolean(ack);
  }

  /**
   * Hands over the oldest input event. The handler draws again only if the value is new to
   * it, and never does for an input without one.
   */
  edit(answer = answers.accept) {
    const edit = this.lane.edits.shift();
    const view = [...this.views, ...this.removed].find(({ node }) => {
      const id = this.record.nodeId(node);
      return id && sameId(id, edit.target_node);
    });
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
      this.update = true;
    });
  }

  runTask() {
    try {
      this.tasks.shift()();
    } catch (error) {
      this.errors.push(error);
    }
  }

  runTasks() {
    while (this.tasks.length > 0) this.runTask();
  }

  // ---- What has to hold.

  checkReady({ structural_epoch, commit_seq }) {
    assert.ok(!this.open, 'asked to present inside a commit');
    assert.ok(!this.update, 'asked to present before React was done');
    assert.equal(BigInt(structural_epoch), this.epoch);
    assert.equal(BigInt(commit_seq), this.record.commit_seq, 'asked to present an old commit');
    for (const { unregister, ranIn } of this.views) {
      if (unregister) assert.equal(ranIn, this.epoch, 'asked to present before a component measured again');
    }
  }

  /** Lets both sides finish everything. */
  drain() {
    for (let rounds = 0; this.open || this.update || this.tasks.length + this.lane.queue.length + this.lane.inbox.length + this.lane.edits.length > 0; rounds++) {
      assert.ok(rounds < 20, 'the bridge never comes to rest');
      if (this.open) this.end();
      this.flushUpdate();
      this.runTasks();
      this.lane.runHost();
      this.lane.deliverAll();
      while (this.lane.edits.length > 0) this.edit();
    }
  }

  checkDrained() {
    const { bridge, lane: { sim, lastFrame, misuses }, record, closes } = this;
    assert.deepEqual(misuses, []);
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
    assert.equal(sim.pending_event_acks.size, 0, 'an event was never acknowledged');
    assert.equal(record.slots.waiting.length, 0, 'a deleted slot was never freed');
    for (const { node, unregister, size, value } of this.views) {
      if (unregister) assert.equal(size, this.epoch, 'a component kept a size from an old epoch');
      if (value !== undefined) assert.equal(node.input.text, value, 'an input shows text that React did not give it');
    }
  }
}
