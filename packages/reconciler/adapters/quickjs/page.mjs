// The app of `pkg/page_check`: a button that counts clicks and keeps the focus when somebody presses Tab,
// animation frames that a key starts, a width that it measures, and text fields that change what the user types.
import * as packages from 'react-of-this-bundle';
import * as wire from '../../../../wire/v1/constants.js';
import { openBridgeRoot } from './bridge-root.mjs';

let onClick, onKey, onEnter, onEscape;
const onType = [];
const { React, bridge, record, renderSync, flushSync } = openBridgeRoot(packages, {
  fieldsOf: ({ style, events, value }) => ({ style: new Map(style), events, ...(value !== undefined && { value }) }),
  onEvent(event) {
    if (event.kind === 'pointer' && event.phase === wire.POINTER_PHASE_UP) flushSync(onClick);
    if (event.kind === 'input') {
      const node = record.findNode(event.structural_epoch, event.target_node);
      bridge.handleEdit(node, event, () => { beSlow(); onType[fields.findIndex(({ ref }) => ref.current === node)](event.text); });
    }
    if (event.kind === 'key') {
      const { structural_epoch, target_node: node_id, event_seq } = event;
      const node = record.findNode(structural_epoch, node_id);
      if (event.key === 'Enter') flushSync(onEnter);
      if (event.key === 'Escape') flushSync(onEscape);
      if (node.fields.events?.prevent_default_mask) bridge.acknowledgeEvent(node, { structural_epoch, node_id, event_seq, event_bit: wire.EVENT_MASK_KEY_DOWN, prevented: event.key === 'Tab' });
      if (event.key === 'f' && node === buttonRef.current) onKey();
    }
  },
  onClose: () => console.log('closed'),
});
const h = React.createElement;
const buttonRef = React.createRef();
const px = value => ({ kind: 'MilliPx', value: value * 1000 });
const button = {
  ref: buttonRef,
  focusable: true,
  events: { bubble_mask: wire.EVENT_MASK_POINTER_UP | wire.EVENT_MASK_KEY_DOWN, prevent_default_mask: wire.EVENT_MASK_KEY_DOWN },
  style: [[wire.STYLE_PROP_WIDTH, px(80)], [wire.STYLE_PROP_HEIGHT, px(20)]],
};

/** What each field makes of a text. */
const fields = [text => text.toUpperCase(), text => text.replace(/\D/g, ''), text => text.slice(0, 5), text => text]
  .map(accept => ({ accept, ref: React.createRef() }));
const preventsKeys = { bubble_mask: wire.EVENT_MASK_KEY_DOWN, prevent_default_mask: wire.EVENT_MASK_KEY_DOWN };
const hearsKeys = { bubble_mask: wire.EVENT_MASK_KEY_DOWN };
const field = { focusable: true, style: [[wire.STYLE_PROP_WIDTH, px(180)]] };

/** Longer than a user needs for a key, if a machine types. */
function beSlow() {
  const end = performance.now() + 10;
  while (performance.now() < end) { /* JavaScript is busy. */ }
}

/** The last field is sent by Enter, and then empty. Escape empties the one before. Each `onChange` is logged. */
function Fields() {
  const [texts, setTexts] = React.useState(['', '', '', '']);
  const [sent, setSent] = React.useState('');
  const change = (i, text) => setTexts(all => all.map((each, k) => (k === i ? text : each)));
  fields.forEach(({ accept }, i) => { onType[i] = text => { console.log(`change ${i} ${text}`); change(i, accept(text)); }; });
  onEnter = () => { setSent(texts[3]); change(3, ''); };
  onEscape = () => change(2, '');
  return [...fields.map(({ ref }, i) => h('input', { ...field, key: i, ref, value: texts[i], events: [{}, {}, hearsKeys, preventsKeys][i] })), h('view', { key: 'sent' }, `sent:${sent},`)];
}

function App() {
  const [clicks, setClicks] = React.useState(0);
  const [frames, setFrames] = React.useState(0);
  const [width, setWidth] = React.useState(0);
  const ref = React.useRef(null);
  React.useLayoutEffect(() => bridge.registerMeasuring(() => {
    const measured = bridge.measure(ref.current);
    if (measured.status === wire.MEASURE_STATUS_OK) setWidth(measured.width_milli / 1000);
  }), []);
  onClick = () => setClicks(count => count + 1);
  onKey = () => {
    let left = 3;
    const next = () => { setFrames(count => count + 1); if (--left > 0) requestAnimationFrame(next); };
    requestAnimationFrame(next);
  };
  return h('view', { ref }, h('view', button), h(Fields), h('view', { focusable: true }, `clicks:${clicks},frames:${frames},width:${width}`));
}

renderSync(h(App));
