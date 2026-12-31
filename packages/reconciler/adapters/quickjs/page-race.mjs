// The app of a random run in a page (pkg/page_check/src/races). It changes as its seed says: nodes, styles, texts,
// fields and scrollers come, go, move and change, components measure, suspend and throw, and timers and animation
// frames run. The host gives the input. When both sides rest, the host calls `check`.
//
// What the host has to know is in the props of the nodes. A field with `plain` keeps what the user types: the app
// never changes its text, but see `tellRestored`. Of the keys, the app prevents only "q", and only in a node that asks for it.
import { countTimers, pause } from './count-timers.mjs';
import * as packages from 'react-of-this-bundle';
import contract from '../../../../style/v1/contract.json';
import * as wire from '../../../../wire/v1/constants.js';
import { NativeThread } from '../../dist/packages/reconciler/src/native-transport.js';
import { RootBridge } from '../../dist/packages/reconciler/src/root-bridge.js';
import { openRecordRenderer } from '../record-renderer.mjs';
import { sameTree } from './canonical.mjs';
import { must, placeOf, seeded, unreliable } from './race-tools.mjs';

const seed = globalThis.raceSeed;
const { React, attach, change, settle, flushSync, errors } = openRecordRenderer(packages);
const h = React.createElement;
// Two lists of numbers, so that what the app does by itself depends less on when events come.
const { random, oneIn, pick } = seeded(seed * 2 + 1);
const reaction = seeded(seed * 2 + 0x10001);
const onPurpose = 'on purpose';

let calm = true; // The app changes nothing by itself.
let activity = 0; // Grows with everything that happens.
const done = []; // The last of it, to explain a failure.
function note(what) { activity++; done.push(what); if (done.length > 8) done.shift(); }
let pending = 0; // Timers and frames that the app waits for.
let isClosed = false;

// ---- The root.

const transport = new NativeThread(globalThis.bloodLane).openRoot({ root_id: 1, root_incarnation: 1n }, {
  receive(message) { note(`message ${message.kind ?? message.type ?? ''}`); bridge.receive(message); },
  onEvent(event) { note(`event ${event.kind} ${event.phase ?? ''}`); hear(event); onEvent(event); },
});
const losesCommits = seed % 8 === 3;
const bridge = new RootBridge({
  root_id: 1, root_incarnation: 1n, flushSync, schedule: queueMicrotask,
  transport: losesCommits ? unreliable(transport, { isCalm: () => calm, oneIn, random, errors }) : transport,
  onResize({ width_milli }) { state.width = width_milli; render(); },
  onClose() {
    isClosed = calm = true;
    must(bridge.measuring.size === 0, 'a closed root still measures');
    console.log('closed');
  },
});
const root = attach({
  record: bridge.record,
  begin() { note('commit'); bridge.beginCommit(); },
  commit() { bridge.endCommit(); },
});

// ---- Styles.

const properties = new Map(contract.properties.map(property => [property.css, property]));
/** `{ width: 40, height: '50%', display: 'flex' }` as the record takes it. */
const css = styles => Object.fromEntries(Object.entries(styles).map(([name, value]) => {
  const { id, accepts } = properties.get(name);
  if (Array.isArray(value)) return [id, { kind: 'ColorRGBA8', value }];
  if (accepts.enum?.[value] !== undefined) return [id, { kind: 'Enum', value: accepts.enum[value] }];
  if (typeof value === 'string') return [id, { kind: 'PercentMilli', value: parseInt(value, 10) * 1000 }];
  const kind = accepts.milli_px ? 'MilliPx' : accepts.int32 ? 'Int32' : 'Float64';
  return [id, { kind, value: kind === 'MilliPx' ? value * 1000 : value }];
}));

const color = () => [random(256), random(256), random(256), pick([255, 255, 128, 0])];
const length = () => pick([0, 5, 20, 40, 80, 160, 7.5, '50%', '100%']);
const choices = {
  display: () => pick(['block', 'block', 'flex', 'flex', 'grid', 'inline-block', 'inline-flex', 'none']),
  'flex-direction': () => pick(['row', 'column', 'row-reverse', 'column-reverse']),
  'flex-wrap': () => pick(['nowrap', 'wrap']),
  'justify-content': () => pick(['flex-start', 'center', 'space-between', 'flex-end']),
  'align-items': () => pick(['stretch', 'center', 'baseline', 'flex-end']),
  'flex-grow': () => random(3), 'flex-shrink': () => random(2),
  'row-gap': () => random(12), 'column-gap': () => random(12),
  'grid-template-columns': () => 1 + random(4),
  width: length, height: length, 'min-width': length, 'max-width': length, 'min-height': length, 'max-height': length,
  'margin-top': () => random(20) - 5, 'margin-left': () => pick(['auto', 5, 10]),
  'padding-top': () => random(12), 'padding-left': () => random(12), 'padding-right': () => random(12),
  'border-top-width': () => random(4), 'border-left-width': () => random(4), 'border-radius': () => random(12),
  'background-color': color, color, opacity: () => pick([1, 0.5, 0]), 'border-color': color,
  'overflow-x': () => pick(['visible', 'hidden', 'clip', 'auto']), 'overflow-y': () => pick(['visible', 'hidden', 'auto', 'scroll']),
  position: () => pick(['static', 'relative', 'relative', 'absolute', 'fixed', 'sticky']),
  top: () => random(40), left: () => random(40), 'z-index': () => pick(['auto', -1, 0, 1, 2]),
  'font-size': () => pick([8, 12, 16, 24]), 'line-height': () => pick(['normal', 1, 1.5]), 'letter-spacing': () => pick(['normal', 1]),
  'text-align': () => pick(['left', 'center', 'right']), 'white-space': () => pick(['normal', 'nowrap', 'pre', 'pre-wrap']),
  'text-overflow': () => pick(['clip', 'ellipsis']), 'max-lines': () => 1 + random(3),
  visibility: () => pick(['visible', 'visible', 'hidden']), cursor: () => pick(['auto', 'pointer', 'text']),
  'pointer-events': () => pick(['auto', 'auto', 'none']),
};
const names = Object.keys(choices);
const spanNames = ['color', 'font-size', 'letter-spacing'];
const someStyles = (count, from = names) => Object.fromEntries(Array.from({ length: count }, () => { const name = pick(from); return [name, choices[name]()]; }));

// ---- What the app shows: a tree of plain data, that `App` turns into elements.

const events = {
  all: wire.EVENT_MASK_POINTER_DOWN | wire.EVENT_MASK_POINTER_UP | wire.EVENT_MASK_POINTER_MOVE | wire.EVENT_MASK_POINTER_CANCEL
    | wire.EVENT_MASK_POINTER_ENTER_LEAVE | wire.EVENT_MASK_SCROLL | wire.EVENT_MASK_FOCUS | wire.EVENT_MASK_BLUR
    | wire.EVENT_MASK_KEY_DOWN | wire.EVENT_MASK_KEY_UP,
  hover: wire.EVENT_MASK_POINTER_ENTER_LEAVE,
  keys: wire.EVENT_MASK_KEY_DOWN,
};
const words = ['one', 'two three', 'a longer text of some words', '', 'line\nline', 'x'.repeat(40)];

let last = 0;
/** `types` are the ones to choose from. */
function newItem(types = ['box', 'box', 'text', 'text', 'field', 'field', 'field', 'scroller', 'scroller', 'sized', 'boundary', 'lazy']) {
  const type = pick(types);
  const item = { id: ++last, type, styles: someStyles(random(4)), children: [] };
  item.mask = pick([0, 0, events.hover, events.all]);
  if (type === 'text') return { ...item, text: pick(words), span: pick(words), spanStyles: someStyles(random(2), spanNames) };
  if (type === 'field') {
    const way = pick(['own', 'own', 'accepts', 'accepts', 'upper', 'moody', 'slow']);
    return {
      ...item, way, isArea: oneIn(3), text: pick(words).replace('\n', ' '), prevents: oneIn(3), placeholder: oneIn(2) ? 'type here' : undefined,
      readOnly: oneIn(10) || undefined, disabled: oneIn(12) || undefined, styles: { ...item.styles, ...(oneIn(2) ? { width: 80 + random(100) } : {}) },
    };
  }
  item.focusable = oneIn(3);
  if (type === 'scroller') item.styles = { ...item.styles, height: 40 + random(80), 'overflow-y': pick(['auto', 'scroll']), ...(oneIn(3) ? { 'overflow-x': 'auto' } : {}) };
  if (type === 'sized') item.version = 0;
  if (type === 'boundary') item.throws = false;
  if (type === 'lazy') item.version = 0;
  if (type !== 'sized') for (let i = random(type === 'scroller' ? 6 : 3); i > 0; i--) item.children.push(newItem(['box', 'text', 'text', 'field']));
  return item;
}

const state = { top: { id: 0, type: 'box', styles: {}, mask: 0, children: [] }, width: 0 };
/** Every item with its parent, in the order of the tree. */
function everyItem() {
  const all = [];
  const visit = (item, parent) => { all.push({ item, parent }); for (const child of item.children) visit(child, item); };
  visit(state.top, null);
  return all;
}
const itemOf = id => everyItem().find(({ item }) => item.id === id)?.item;

function render() {
  if (!isClosed) root.render(h(App, { top: JSON.parse(JSON.stringify(state.top)), width: state.width }));
}

function App({ top }) { return h(Item, { item: top }); }

const eventsOf = ({ mask, prevents }) => ({ bubble_mask: mask | (prevents ? events.keys : 0), prevent_default_mask: prevents ? events.keys : 0 });
const show = children => children.map(item => h(Item, { key: item.id, item }));

function Item({ item }) {
  const { type, styles, children, focusable } = item;
  tellHidden(styles.display === 'none' || styles.visibility === 'hidden');
  const common = { style: css(styles), events: eventsOf(item) };
  switch (type) {
    case 'text': return h('view', common, item.text, h('span', { style: css(item.spanStyles) }, item.span));
    case 'field': return h(Field, { item, common });
    case 'sized': return h(Sized, { common });
    case 'boundary': return h(Boundary, { common, key: item.throws }, h(Thrower, { throws: item.throws }), ...show(children));
    case 'lazy': return h(React.Suspense, { fallback: h(Waits, { common }) }, h(Lazy, { item }), h('view', common, ...show(children)));
    case 'scroller': return h(item.id % 2 ? 'scroll' : 'view', { ...common, focusable }, ...show(children));
    default: return h('view', { ...common, focusable }, ...show(children));
  }
}

/** Before the commit leaves, so that the host knows it first. */
const tellHidden = isHidden => React.useInsertionEffect(() => { if (isHidden) console.log('hidden'); }, [isHidden]);

function Waits({ common }) {
  tellHidden(true); // React hides what is in the Suspense.
  return h('view', common, 'waits');
}

function Field({ item: { id, way, isArea, text, placeholder, readOnly, disabled }, common }) {
  const isPlain = way === 'own' || way === 'accepts';
  const props = { ...common, focusable: true, plain: isPlain || undefined, item: id, placeholder, readOnly, disabled };
  const set = next => { const item = itemOf(id); if (item) { item.text = next; render(); } };
  props.onChange = typed => {
    switch (way) {
      case 'accepts': set(typed); break;
      case 'upper': set(typed.toUpperCase()); break;
      case 'slow': later(() => set(typed)); break;
      case 'moody': {
        const mood = reaction.random(6);
        if (mood === 0) throw onPurpose;
        if (mood > 1) set(typed);
      }
    }
  };
  Object.assign(props, way === 'own' ? { defaultValue: text } : { value: text });
  for (const name in props) if (props[name] === undefined) delete props[name];
  return h(isArea ? 'area' : 'input', props);
}

/** Its height comes from its width, so each new width needs a second commit before the frame. */
function Sized({ common }) {
  const ref = React.useRef(null);
  const [{ size, width }, setMeasured] = React.useState({ size: 'none', width: 0 });
  React.useLayoutEffect(() => bridge.registerMeasuring(() => {
    const isKnown = bridge.record.nodeId(ref.current) !== null;
    const measured = bridge.measure(ref.current);
    must(measured.status !== wire.MEASURE_STATUS_INVALID_NODE || !isKnown, 'Blood does not know a node that has an ID');
    if (measured.status !== wire.MEASURE_STATUS_OK) return;
    setMeasured({ size: `${bridge.structural_epoch}/${bridge.resize_epoch}`, width: measured.width_milli });
  }), []);
  return h('view', { ...common, ref, size }, h('view', { style: css({ height: Math.min(100, Math.round(width / 4000)) }) }));
}

class Boundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { common, children } = this.props;
    return h('view', common, this.state.failed ? 'failed' : children);
  }
}
function Thrower({ throws }) {
  if (throws) throw onPurpose;
  return null;
}

const loaded = new Map(); // The promise of an item and version, or true.
function Lazy({ item: { id, version } }) {
  const key = `${id}/${version}`;
  if (!loaded.has(key)) loaded.set(key, new Promise(resolve => { later(() => { loaded.set(key, true); resolve(); }); }));
  const found = loaded.get(key);
  if (found !== true) throw found;
  return `lazy ${version}`;
}

// ---- What happens in it.

/** Timers and frames run to their end, but nobody starts a new one while the app is calm. */
function later(work) {
  pending++;
  setTimeout(() => { pending--; note('timer'); work(); }, random(3));
}

function animate(id, left) {
  pending++;
  requestAnimationFrame(() => {
    pending--;
    note('frame');
    const item = itemOf(id);
    if (!item) return;
    item.styles = { ...item.styles, 'margin-left': 2 * left };
    render();
    if (left > 0) animate(id, left - 1);
  });
}

const fieldNodes = () => bridge.record.nodes.filter(node => node?.input && !node.fields.props?.has('plain') && node.fields.value === undefined);

const actions = [
  function add() {
    const { item } = pick(everyItem().filter(({ item: { type } }) => type !== 'text' && type !== 'field' && type !== 'sized'));
    if (everyItem().length < 40) item.children.splice(random(item.children.length + 1), 0, newItem());
  },
  function remove() {
    const { item, parent } = pick(everyItem());
    if (parent && oneIn(2)) parent.children.splice(parent.children.indexOf(item), 1);
  },
  function shuffle() {
    const { children } = pick(everyItem()).item;
    for (let i = children.length - 1; i > 0; i--) { const j = random(i + 1); [children[i], children[j]] = [children[j], children[i]]; }
  },
  function restyle() {
    const { item } = pick(everyItem());
    const styles = { ...item.styles, ...someStyles(1 + random(3)) };
    if (oneIn(2)) for (const name of Object.keys(styles)) if (oneIn(3)) delete styles[name];
    item.styles = styles;
  },
  function stopScrolling() { // Or begin again.
    const scrollers = everyItem().filter(({ item }) => item.type === 'scroller');
    if (scrollers.length > 0) { const { item } = pick(scrollers); item.styles = { ...item.styles, 'overflow-x': 'visible', 'overflow-y': item.styles['overflow-y'] === 'visible' ? 'auto' : 'visible' }; }
  },
  function relabel() {
    const texts = everyItem().filter(({ item }) => item.type === 'text');
    if (texts.length > 0) Object.assign(pick(texts).item, { text: pick(words), span: pick(words) });
  },
  function setValue() {
    const fields = everyItem().filter(({ item: { type, way } }) => type === 'field' && way !== 'own' && way !== 'accepts');
    if (fields.length > 0) pick(fields).item.text = `value ${random(100)}`;
  },
  function setLook() {
    const { item } = pick(everyItem());
    if (item.type === 'field') item.placeholder = pick([undefined, 'other', 'type here']);
    if (item.type === 'field' && item.way === 'upper') item.readOnly = oneIn(3) || undefined;
    item.mask = pick([0, events.hover, events.all]);
  },
  function toOther() { // React makes new nodes under the other parent.
    const all = everyItem();
    const { item, parent } = pick(all);
    const { item: to } = pick(all);
    if (!parent || to.type === 'text' || to.type === 'field' || to.type === 'sized') return;
    for (let above = to; above; above = all.find(each => each.item === above).parent) if (above === item) return;
    parent.children.splice(parent.children.indexOf(item), 1);
    to.children.push(item);
  },
  function fail() {
    for (const { item } of everyItem()) if (item.type === 'boundary' && oneIn(2)) item.throws = !item.throws;
  },
  function reload() {
    for (const { item } of everyItem()) if (item.type === 'lazy') item.version++;
  },
  function startTimer() { later(act); },
  function startAnimation() { animate(pick(everyItem()).item.id, 1 + random(4)); },
  function throwLater() { later(() => { throw onPurpose; }); },
  function withoutReact() {
    const fields = fieldNodes();
    if (fields.length > 0) bridge.setText(pick(fields), `set ${random(100)}`);
  },
];

function act() {
  if (isClosed) return;
  pick([...actions, ...actions.slice(0, 5)])();
  if (oneIn(3)) flushSync(render);
  else if (oneIn(4)) React.startTransition(render);
  else render();
}

/** What the host compares with what the user did, see heard.blood. */
let arrived = [];
let latest = 0n;
function hear({ kind, phase, focus_kind, timestamp_us, target_node: { index, gen } }) {
  must(timestamp_us >= latest, `a ${kind} event of ${timestamp_us} came after one of ${latest}`);
  latest = timestamp_us;
  const gained = focus_kind === wire.FOCUS_GAINED || focus_kind === wire.FOCUS_WINDOW_GAINED;
  const bit = kind === 'scroll' ? wire.EVENT_MASK_SCROLL
    : kind === 'focus' ? (gained ? wire.EVENT_MASK_FOCUS : wire.EVENT_MASK_BLUR)
    : kind !== 'pointer' ? 0
    : phase === wire.POINTER_PHASE_DOWN ? wire.EVENT_MASK_POINTER_DOWN
    : phase === wire.POINTER_PHASE_UP ? wire.EVENT_MASK_POINTER_UP : 0;
  if (bit) arrived.push([timestamp_us, bit, index, gen].join(':'));
}

function onEvent(event) {
  const node = bridge.record.findNode(event.structural_epoch, event.target_node);
  if (event.kind === 'input') {
    if (!node) return;
    bridge.handleEdit(node, event, () => { heard.set(node, event.text); change(node, event.text); });
    if (node.fields.props?.has('plain') && heard.get(node) === event.text) tellRestored(node, event);
    return;
  }
  try {
    if (!calm && reaction.oneIn(8)) act();
    if (reaction.oneIn(40)) throw onPurpose;
  } finally {
    let prevents = node;
    while (prevents && !prevents.fields.events?.prevent_default_mask) prevents = prevents.parent;
    if (event.kind === 'key' && event.phase === wire.KEY_PHASE_DOWN && prevents) {
      const { structural_epoch, target_node: node_id, event_seq, key } = event;
      const answer = () => bridge.acknowledgeEvent(node, { structural_epoch, node_id, event_seq, event_bit: events.keys, prevented: key === 'q' });
      if (reaction.oneIn(3)) later(answer); else answer();
    }
  }
}
/**
 * React puts back the last value that it committed. That is an old one while a Suspense around the field waits, or if
 * the app has removed the field and a transition still shows it. Then the host must not expect what the user typed.
 */
function tellRestored(node, { text, structural_epoch, target_node: { index, gen } }) {
  if (node.fields.value === undefined || node.fields.value === text) return;
  const place = placeOf(node, bridge.record.root);
  if (place === 'removed') return;
  must(place === 'hidden' || !itemOf(node.fields.props.get('item').value), `React put '${node.fields.value}' over '${text}'`);
  console.log(`restored ${index}:${gen}:${structural_epoch}`);
}
const heard = new WeakMap(); // The last text that the app heard of each field.

const pauses = [
  () => null,
  () => new Promise(resolve => { setTimeout(resolve, random(3)); }),
  () => new Promise(resolve => { const { port1, port2 } = new MessageChannel(); port1.onmessage = resolve; port2.postMessage(null); }),
  () => { const end = performance.now() + random(1500) / 1000; while (performance.now() < end) { /* JavaScript is busy. */ } },
];

// ---- What the host calls.

async function go(steps) {
  calm = false;
  for (let i = 0; i < steps && !isClosed; i++) {
    act();
    await pick(pauses)();
  }
  calm = true;
  console.log('quiet');
}

/** The host asks until two answers are the same and it had nothing to do in between. */
async function rest() {
  const isBusy = () => pending > 0 || countTimers() > 0;
  while (isBusy() && !isClosed) await pause(1);
  await settle();
  if (arrived.length > 0) console.log(`arrived ${arrived}`);
  arrived = [];
  console.log(`rest ${isBusy() || bridge.scheduled ? 'busy' : activity}`);
}

/** A node and those around it with their styles, to explain a failure. */
function around(node) {
  const all = [];
  for (let at = node; at; at = at.parent) {
    const styles = [...at.fields.style ?? []].map(([id, { value }]) => `${contract.properties.find(property => property.id === id).css}: ${value}`);
    all.push(`${bridge.record.nodeId(at)?.index} { ${styles.join('; ')} }`);
  }
  return all.join(' in ');
}

/** In milli px, as in the font of the test. */
function fontSize(node) {
  for (let at = node; at; at = at.parent) { const size = at.fields.style?.get(properties.get('font-size').id)?.value; if (size !== undefined) return size; }
  return 16_000;
}
const isAroundText = node => node.kind === wire.NODE_KIND_VIEW && [wire.NODE_KIND_TEXT, wire.NODE_KIND_TEXT_SPAN].includes(node.first?.kind);

/** `places` has the ID and the rectangle in the window of each box that the scene shows. */
function check(hex, places, rested) {
  must(activity === rested, `after both sides came to rest: ${done.slice(rested - activity)}`);
  const difference = sameTree(hex, bridge);
  must(!difference, `the tree differs: ${difference}`);
  for (const node of bridge.record.nodes) {
    if (node?.fields.props?.has('plain') && heard.has(node)) must(heard.get(node) === node.input.text, `the app heard '${heard.get(node)}' and the field has '${node.input.text}'`);
  }
  const sticky = new Set();
  for (const [index, gen, ...place] of places) {
    const width = place[2];
    const node = bridge.record.findNode(bridge.structural_epoch, { index, gen });
    must(node, `the scene shows ${index}:${gen}, which React does not have`);
    if (isAroundText(node) && width === fontSize(node) / 2) continue; // An ellipsis, which belongs to the box around the text.
    if (node.kind === wire.NODE_KIND_TEXT || node.kind === wire.NODE_KIND_TEXT_SPAN) continue; // The scene has a box for the whole paragraph.
    for (let at = node; at; at = at.parent) if (at.fields.style?.get(properties.get('position').id)?.value === 5) sticky.add(node);
    if (sticky.has(node)) continue; // A measure does not know how far it is moved.
    const { status, x_milli, y_milli, width_milli, height_milli } = bridge.measure(node);
    if (status === wire.MEASURE_STATUS_CLOSED) return; // The user closes the window.
    const measured = [x_milli, y_milli, width_milli, height_milli];
    must(status === wire.MEASURE_STATUS_OK && measured.join() === place.join(), `${index}:${gen} is measured at ${measured} and shown at ${place}, in ${around(node)}`);
  }
  // React 19 can wrap one if it renders again at once.
  const error = errors.find(({ error }) => error !== onPurpose && error?.cause !== onPurpose);
  if (error) throw error.error;
  console.log('checked');
}

function closeRoot() { bridge.close(); }

Object.assign(globalThis, { go, rest, check, closeRoot });
for (let i = 0; i < 4 + random(6); i++) state.top.children.push(newItem());
state.top.styles = { height: '100%' };
render();
