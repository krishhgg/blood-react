// One random run of React on JavaScript's own thread, while the host's thread does what it likes
// (pkg/js_check/src/race.blood). Nothing here looks at the reference model. The host answers what this
// script logs by running another script. In the end both sides must be at rest with the same tree, and the
// host's last frame must show what React rendered.
import './globals.mjs'; // For the test code. The bridge itself needs none of it.
import * as packages from 'react-of-this-bundle';
import * as wire from '../../../../wire/v1/constants.js';
import { NativeThread } from '../../dist/packages/reconciler/src/native-transport.js';
import { RootBridge } from '../../dist/packages/reconciler/src/root-bridge.js';
import { openRecordRenderer } from '../record-renderer.mjs';
import { sameTree } from './canonical.mjs';
import { decodeUtf8 } from './shims.mjs';
import { sameFrame } from './frame.mjs';

const { React, attach, change, settle, flushSync, errors } = openRecordRenderer(packages);
const h = React.createElement;
const thread = new NativeThread(globalThis.bloodLane);
const roots = new Map(); // root_id -> the root that is mounted now
let unanswered = 0; // Key events whose handler runs later.
let activity = 0; // Grows with everything that happens, so the host can see that nothing does any more.

let state = globalThis.raceSeed * 2 + 1; // The host's numbers start from the seed itself.
/** A whole number below `limit`. */
function random(limit) {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ state >>> 15, state | 1);
  mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
  return ((mixed ^ mixed >>> 14) >>> 0) % limit;
}
const oneIn = chance => random(chance) === 0;

const must = (holds, what) => { if (!holds) throw new Error(what); };

const damage = [wire.ERR_TRUNCATED, wire.ERR_BAD_MAGIC];
const noMemory = new Error('no memory for a chunk');
/** Loses or damages a commit now and then. The host never hears of the first kind but by the abort. */
function unreliable(transport) {
  let fails = null;
  return {
    __proto__: transport,
    bindCommit(binding) {
      fails = calm ? null : [() => null, () => { throw noMemory; }, () => new Uint8Array(random(60))][oneIn(12) ? 1 + random(2) : 0];
      transport.bindCommit(binding);
    },
    sendChunk(frame) {
      activity++;
      try {
        transport.sendChunk(fails && oneIn(2) ? fails(frame) ?? frame : frame);
      } catch (error) {
        if (error !== noMemory) errors.push({ error }); // The bridge takes every error for a lost commit.
        throw error;
      }
    },
  };
}
let calm = false;

function openRoot(root_id, root_incarnation) {
  const app = { root_id, root_incarnation, state: { items: [], value: 'start', width: 800_000 } };
  const listener = {
    receive(message) {
      activity++;
      // These are what a damaged chunk leads to. Another one is a bug that a rebuild would hide.
      must(message.kind !== 'rejected' || damage.includes(message.error_code), `Blood rejected a commit with ${message.error_code}`);
      bridge.receive(message);
    },
    onEvent(event) { activity++; onEvent(app, event); },
  };
  const bridge = app.bridge = new RootBridge({
    root_id, root_incarnation, flushSync,
    transport: unreliable(thread.openRoot({ root_id, root_incarnation }, listener)),
    schedule: queueMicrotask,
    onResize({ width_milli }) { app.change({ width: width_milli }); },
    onClose() {
      activity++;
      roots.delete(root_id);
      // Its React tree stays, and may go on drawing. Another takes its place.
      if (!calm) console.log(`mount ${root_id} ${root_incarnation + 1n}`);
    },
  });
  app.root = attach({
    record: bridge.record,
    begin: () => { activity++; bridge.beginCommit(); },
    commit: () => bridge.endCommit(),
  });
  app.change = update => {
    app.state = { ...app.state, ...update };
    app.root.render(h(App, { app, ...app.state }));
  };
  roots.set(root_id, app);
  app.change({});
}

/** What the real view sends. The stand-ins only send keys. */
const userEvents = wire.EVENT_MASK_POINTER_DOWN | wire.EVENT_MASK_POINTER_UP | wire.EVENT_MASK_POINTER_MOVE |
  wire.EVENT_MASK_POINTER_ENTER_LEAVE | wire.EVENT_MASK_FOCUS | wire.EVENT_MASK_BLUR;

function App({ app, items, value, width }) {
  return [
    h('input', {
      key: 'input', value, width, focusable: true, events: { bubble_mask: userEvents, prevent_default_mask: wire.EVENT_MASK_KEY_DOWN },
      onChange: text => { if (!oneIn(4)) app.change({ value: oneIn(3) ? text.toUpperCase() : text }); },
    }),
    h('view', { key: 'width' }, `width ${width}`),
    ...items.map(({ id, kind, label }) => (kind === 'sized' ? h(Sized, { key: id, app, label }) : h('view', { key: id, label }, `text of ${label}`))),
    isDeep && h(Deep, { key: 'deep', levels: 150 }),
  ];
}

/** React and the bridge both walk down a tree by recursion somewhere. It makes a run slow. */
const isDeep = globalThis.raceSeed % 8 === 0;
function Deep({ levels }) {
  return h('view', { label: levels }, levels > 0 && h(Deep, { levels: levels - 1 }));
}

/** In the runs with the real view (`run_race` in race.blood) the user scrolls, so a node can be above the window. */
const canScroll = globalThis.raceSeed % 6 >= 4;

/** Shows the epochs it was last measured in. */
function Sized({ app, label }) {
  const { bridge } = app;
  const ref = React.useRef(null);
  const [size, setSize] = React.useState('none');
  React.useLayoutEffect(() => bridge.registerMeasuring(() => {
    // Without an ID the node is new in an epoch that has failed. It is measured again after the rebuild.
    const isKnown = bridge.record.nodeId(ref.current) !== null;
    const { status, y_milli, width_milli } = bridge.measure(ref.current);
    must(status !== wire.MEASURE_STATUS_INVALID_NODE || !isKnown, 'Blood does not know a node that has an ID');
    if (status !== wire.MEASURE_STATUS_OK) return;
    must(width_milli === app.state.width, `a measure had the width ${width_milli} and the app ${app.state.width}`);
    must(y_milli > 0 || canScroll, 'a measure had the place of the input');
    setSize(`${bridge.structural_epoch}/${bridge.resize_epoch}`);
  }), []);
  return h('view', { ref, size, label });
}

function onEvent(app, event) {
  const node = app.bridge.record.root.first; // The host only aims at the input, which is always there.
  if (event.kind === 'input') {
    app.bridge.handleEdit(node, event, () => change(node, event.text));
    return;
  }
  if (event.kind === 'pointer' || event.kind === 'focus') return;
  must(event.kind === 'key', `the host sent ${event.kind}`);
  const { structural_epoch, target_node: node_id, event_seq } = event;
  unanswered++;
  const answer = () => {
    activity++;
    unanswered--;
    app.bridge.acknowledgeEvent(node, { structural_epoch, node_id, event_seq, event_bit: wire.EVENT_MASK_KEY_DOWN, prevented: oneIn(2) });
  };
  if (oneIn(3)) setTimeout(answer, random(3)); else answer();
}

let lastItem = 0;
const newItem = () => ({ id: ++lastItem, kind: oneIn(2) ? 'sized' : 'plain', label: `item ${lastItem}` });

/** What an application might do next. */
function act() {
  const mounted = [...roots.values()];
  if (mounted.length === 0) return;
  const app = mounted[random(mounted.length)];
  const { items } = app.state;
  const update = [
    () => app.change({ items: [...items, newItem()] }),
    () => app.change({ items: items.filter(() => !oneIn(3)) }),
    () => app.change({ items: [...items].reverse() }),
    () => app.change({ items: items.map(item => (oneIn(2) ? { ...item, label: `${item.label}'` } : item)) }),
    () => app.change({ value: `value ${++lastItem}` }),
    // Too much for one chunk.
    () => app.change({ items: oneIn(4) ? [...items, { ...newItem(), label: 'long '.repeat(30_000) }] : items }),
    () => { if (oneIn(4)) app.bridge.close(); },
  ][random(7)];
  if (oneIn(2)) flushSync(update); else update();
}

const pauses = [
  () => null,
  () => new Promise(resolve => { setTimeout(resolve, random(3)); }),
  () => new Promise(resolve => { const { port1, port2 } = new MessageChannel(); port1.onmessage = resolve; port2.postMessage(null); }),
  () => { const end = performance.now() + random(300) / 1000; while (performance.now() < end) { /* JavaScript is busy. */ } },
];

async function run() {
  for (let i = 0; i < 60; i++) {
    act();
    await pauses[random(pauses.length)]();
  }
  calm = true;
  console.log('quiet');
}

/** The host asks until two answers are the same and it had nothing to do in between. */
async function rest() {
  await settle();
  const busy = unanswered > 0 || [...roots.values()].some(({ bridge }) => bridge.scheduled);
  console.log(`rest ${busy ? 'busy' : activity}`);
}

/** Whether the record has what the application last asked for. The host knows how wide the window is. */
function checkContent({ bridge, state: { items, value, width } }, host_width) {
  const children = [];
  for (let child = bridge.record.root.first; child; child = child.next) children.push(child);
  const prop = (node, name) => node.fields.props.get(name)?.value;
  const [input, , ...rest] = children; // The second has the width as a text, which the frames are checked for.
  must(width === host_width && prop(input, 'width') === width, `the window is ${host_width} wide, and the application has ${width}`);
  must(input.input.text === value, `the input has the text ${input.input.text}, and the application ${value}`);
  const found = JSON.stringify(rest.slice(0, items.length).map(node => prop(node, 'label')));
  must(found === JSON.stringify(items.map(({ label }) => label)), 'the application has other items');
  must(rest.length === items.length + (isDeep ? 1 : 0), 'the tree has more than the items');
}

function check(root_id, root_incarnation, hex, host_width) {
  const app = roots.get(root_id);
  must(app && app.root_incarnation === root_incarnation, `root ${root_id}/${root_incarnation} is only open in Blood`);
  const { bridge } = app;
  const difference = sameTree(hex, bridge);
  must(!difference, `root ${root_id}/${root_incarnation} differs: ${difference}`);
  checkContent(app, host_width);
  roots.delete(root_id);
}

/** The host has drawn this last. It comes before `check`, which ends the root. */
function checkFrame(root_id, width, height, frame) {
  const difference = sameFrame(frame, roots.get(root_id).bridge, width, height);
  must(!difference, `root ${root_id} shows something else: ${difference}`);
}

/** The same for the real view, which has the letters of each text in the order of the tree, without spaces. */
function checkLetters(root_id, drawn) {
  const { record } = roots.get(root_id).bridge;
  const expected = [];
  const visit = node => {
    if (node.hidden) return;
    const text = (node.input?.text ?? node.fields.text ?? '').replaceAll(' ', '');
    const { index, gen } = record.nodeId(node);
    if (text) expected.push([`${index}:${gen}`, text]);
    for (let child = node.first; child; child = child.next) visit(child);
  };
  for (let child = record.root.first; child; child = child.next) visit(child);
  const found = drawn.map(([id, hex]) => [id, decodeUtf8(Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16)))]);
  // Each text has a line of 20 px or more, and the window is 600 px high. Only the last text may be cut off.
  must(found.length === expected.length || found.length >= 30 || found.at(-1)[1].length > 1000, `root ${root_id} shows ${found.length} texts of ${expected.length}`);
  found.forEach(([id, text], i) => {
    const [expectedId, all] = expected[i] ?? [];
    const isSame = i === found.length - 1 ? all?.startsWith(text) : all === text;
    must(id === expectedId && isSame, `root ${root_id} shows ${id} ${text.slice(0, 80)} and React rendered ${expectedId} ${all?.slice(0, 80)}`);
  });
}

function finish() {
  // React also takes the errors of effects.
  if (errors.length > 0) throw errors[0].error;
  must(roots.size === 0, `${roots.size} roots are only open in JavaScript`);
  console.log('done');
}

Object.assign(globalThis, { openRoot, run, rest, check, checkFrame, checkLetters, finish });
