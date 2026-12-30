// A window for tests: an app's file runs unchanged on the reference model of the host. The pointer, the focus
// and the keys do what the native host does with them. In QuickJS, `Host` also repeats each step on the lane in Blood.
import assert from 'node:assert/strict';
import { STYLE_PROPERTIES } from '../../../style/v1/constants.ts';
import { C, LaneSim, encodeControlFrame } from '../../../scripts/wire-v1-codec.mjs';
import { messageFrame } from '../../../scripts/mirrored-thread.mjs';
import { BridgeLane, BridgeThread, hostOn } from '../../reconciler/test/bridge-lane.mjs';
import { readTree, sameId, typeOver } from '../../reconciler/test/record-sim.mjs';

const names = new Map(Object.entries(STYLE_PROPERTIES).map(([name, { id }]) => [id, name]));
const nobody = { index: 0, gen: 0 };
const pressBits = C.EVENT_MASK_POINTER_DOWN | C.EVENT_MASK_POINTER_UP | C.EVENT_MASK_POINTER_CANCEL;

export class TestWindow {
  under = []; // The nodes under the pointer, from the deepest up.
  isDown = false;
  isHurried = false; // In `atOnce`.
  button = C.POINTER_BUTTON_LEFT; // The one that `press` and `click` use.
  focusedId = null;
  #message = null; // Read from the model, but not by JavaScript.
  #receive = () => {};

  constructor(Host = hostOn(LaneSim)) {
    const thread = new BridgeThread({ slots: 8, events: 64 }, Host);
    this.lane = new BridgeLane({ thread });
  }

  get sim() { return this.lane.sim; }
  get focused() { return this.live(this.focusedId); }

  /** What the app finds as `globalThis.bloodLane`. */
  get bloodLane() {
    const { lane } = this;
    let bound = '';
    const binding = (root_id, root_incarnation, structural_epoch, commit_seq) => ({ root_id, root_incarnation, structural_epoch, commit_seq });
    return {
      listen() {},
      onMessages: receive => { this.#receive = receive; },
      sendChunk(...args) {
        const name = args.slice(0, 4).join('/');
        if (name !== bound) lane.bindCommit(binding(...args));
        bound = name;
        lane.sendChunk(args[4]);
      },
      abortCommit: (...args) => { lane.abortCommit(binding(...args)); },
      resync: (root_id, root_incarnation, structural_epoch) => { lane.resync({ root_id, root_incarnation, structural_epoch }); },
      present: frame => { lane.present(frame); },
      measure(request, reply) {
        const answer = lane.measure(request);
        // The model gives every node the same size. Only the outermost element is measured, which is as wide as the window.
        if (answer.status === C.MEASURE_STATUS_OK) answer.width_milli = lane.sim.viewport.width_milli;
        const frame = encodeControlFrame(answer);
        reply.set(frame);
        return frame.length;
      },
      close: (root_id, root_incarnation) => { lane.close({ root_id, root_incarnation }, C.CLOSE_REASON_PROGRAMMATIC); },
      read: inbox => {
        if (!this.#message && lane.hasMessage) this.#message = messageFrame(lane.host.read(lane.key));
        const { length } = this.#message ?? [];
        if (!length) return 0;
        if (length > inbox.length) return length;
        inbox.set(this.#message);
        this.#message = null;
        return length;
      },
    };
  }

  /** Everything that the user does in `run` happens before the app hears of any of it. */
  async atOnce(run) {
    this.isHurried = true;
    try {
      await run();
    } finally {
      this.isHurried = false;
    }
    await this.settle();
  }

  /** Lets the host and the app finish everything. */
  async settle() {
    if (this.isHurried) return;
    for (let quiet = 0; quiet < 4;) {
      const { length } = this.lane.log;
      const isBusy = this.lane.queue.length > 0 || this.lane.hasMessage;
      this.lane.runHost();
      // Between two messages that wait there is only time for microtasks, as the thread's timers may come after both.
      do {
        this.#receive();
        for (let i = 0; i < 10; i++) await null;
      } while (this.lane.hasMessage);
      await new Promise(resolve => setTimeout(resolve));
      quiet = isBusy || this.lane.log.length !== length ? 0 : quiet + 1;
    }
    this.lane.thread.checkFailed();
    assert.equal(this.sim.alive, true, 'the root is closed');
    assert.equal(this.sim.pending_event_acks.size, 0, 'a key was never answered');
  }

  // ---- What is in the window.

  /** From this node up to the root. */
  pathOf(node) {
    const path = [];
    for (let at = this.live(node); at; at = this.sim.nodes.get(at.parent_id.index)) path.push(at);
    return path;
  }

  /** The node as the last commit left it, because a commit replaces the objects. Undefined if it is gone. */
  live(node) {
    const now = node && this.sim.nodes.get(node.id.index);
    return now && sameId(now.id, node.id) ? now : undefined;
  }

  get tree() { return readTree(this.sim); }
  get nodes() { return [...this.sim.nodes.values()]; }

  /** The text in a node, as one string. */
  textOf(node) { return node.text + node.children.map(({ index }) => this.textOf(this.sim.nodes.get(index))).join(''); }

  /** The deepest box with just this text. */
  find(text) {
    const found = this.nodes.filter(node => node.kind !== C.NODE_KIND_TEXT && this.textOf(node) === text)
      .sort((a, b) => this.pathOf(b).length - this.pathOf(a).length);
    assert.ok(found.length > 0, `nothing shows "${text}"`);
    return found[0];
  }
  /** The element that a screen reader calls so. */
  labelled(label) {
    const found = this.nodes.find(({ a11y }) => a11y?.label === label);
    assert.ok(found, `nothing is called "${label}"`);
    return found;
  }

  /** The style by CSS names. Lengths are in px. */
  styleOf(node) {
    return Object.fromEntries([...node.style_overrides].map(([id, { val_kind, value }]) => [
      names.get(Number(id)), ArrayBuffer.isView(value) ? [...value] : val_kind === C.STYLE_VAL_MILLI_PX ? value / 1000 : value,
    ]));
  }

  // ---- What the user does.

  #send(event) {
    const { status } = this.lane.host.dispatch(this.lane.key, { structural_epoch: this.sim.structural_epoch, ...event });
    assert.equal(status, 'delivered');
  }

  /** Sends an event if a node on the path wants it. */
  #ask(path, bit, event) {
    if (path.some(({ bubble_mask }) => bubble_mask & bit)) this.#send({ target_node: path[0]?.id ?? nobody, ...event });
  }

  #pointer(phase, target_node, button = C.POINTER_BUTTON_NONE) {
    return {
      event_kind: C.EV_POINTER, phase, target_node, button, pointer_type: 1, pointer_id: 1, x_milli: 1000, y_milli: 2000,
      mods: this.isDown ? C.MOD_BUTTON_LEFT : 0,
    };
  }

  /** Null moves it out of the window. */
  async point(node) {
    const path = node ? this.pathOf(node) : [];
    const wants = ({ bubble_mask }) => bubble_mask & C.EVENT_MASK_POINTER_ENTER_LEAVE;
    const under = this.under.map(each => this.live(each)).filter(Boolean);
    for (const each of under) if (!path.includes(each) && wants(each)) this.#send(this.#pointer(C.POINTER_PHASE_LEAVE, each.id));
    for (const each of [...path].reverse()) if (!under.includes(each) && wants(each)) this.#send(this.#pointer(C.POINTER_PHASE_ENTER, each.id));
    this.under = path;
    await this.settle();
  }

  async press() {
    this.isDown = true;
    this.under = this.pathOf(this.under[0]);
    this.#ask(this.under, pressBits, this.#pointer(C.POINTER_PHASE_DOWN, this.under[0].id, this.button));
    this.focus(this.under.find(node => node.flags & C.NODE_FLAG_FOCUSABLE && !node.props.get('disabled')?.value) ?? null);
    await this.settle();
  }

  async release() {
    this.isDown = false;
    const end = this.#pointer(C.POINTER_PHASE_UP, nobody, this.button);
    if (this.under.length > 0) this.#ask(this.pathOf(this.under[0]), pressBits, { ...end, target_node: this.live(this.under[0]).id });
    else this.#send(end); // Outside of the window. The app hears of it all the same.
    await this.settle();
  }

  async click(node) {
    await this.point(node);
    await this.press();
    await this.release();
  }

  focus(node) {
    const focused = this.focused;
    if (node?.id.index === focused?.id.index) return;
    this.focusedId = node;
    const event = { event_kind: C.EV_FOCUS };
    if (focused) {
      this.#ask(this.pathOf(focused), C.EVENT_MASK_BLUR, { ...event, related_node: node?.id ?? nobody, focus_kind: C.FOCUS_LOST });
    }
    if (node) this.#ask(this.pathOf(node), C.EVENT_MASK_FOCUS, { ...event, related_node: nobody, focus_kind: C.FOCUS_GAINED });
  }

  /** Tab moves the focus to the next node that can have it. */
  async tab() {
    await this.keyDown('Tab');
    const order = [];
    const visit = ({ index }) => {
      const node = this.sim.nodes.get(index);
      if (node.flags & C.NODE_FLAG_FOCUSABLE && !node.props.get('disabled')?.value) order.push(node);
      node.children.forEach(visit);
    };
    this.sim.root_children.forEach(visit);
    this.focus(order[(order.indexOf(this.focused) + 1) % order.length] ?? null);
    await this.settle();
  }

  /** Returns whether the app prevented what the key does. */
  async keyDown(key, { mods = 0, key_flags = 0 } = {}) {
    if (!this.focused) return false;
    const acks = [];
    const { host } = this.lane;
    const step = host.step.bind(host);
    host.step = () => {
      const result = step();
      acks.push(...result?.event_acks ?? []);
      return result;
    };
    this.#ask(this.pathOf(this.focused), C.EVENT_MASK_KEY_DOWN, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, key, code: key, mods, key_flags });
    await this.settle();
    delete host.step;
    return acks.some(({ prevented }) => prevented);
  }

  async keyUp(key) {
    if (this.focused) this.#ask(this.pathOf(this.focused), C.EVENT_MASK_KEY_UP, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_UP, key, code: key });
    await this.settle();
  }

  /** Types into the focused field, one character after another. */
  async type(text) {
    for (const char of text) {
      if (!await this.keyDown(char)) this.edit(input => typeOver(input, char));
      await this.keyUp(char);
    }
  }

  /** Changes the text of the focused field, as `edited` says. */
  edit(edited) {
    const input = this.focused;
    assert.ok(input?.kind === C.NODE_KIND_INPUT || input?.kind === C.NODE_KIND_TEXT_AREA, 'no field has the focus');
    const edit = edited(input);
    this.#send({ event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC, target_node: input.id, ...edit });
    assert.equal(this.lane.host.recordLocalEdit(this.lane.key, input.id, edit).status, 'recorded');
  }

  async resize(width) {
    this.lane.host.resize(this.lane.key, { width_milli: width * 1000, height_milli: 600_000, dpi_scale_milli: 2000 });
    await this.settle();
  }
}
export { C };
