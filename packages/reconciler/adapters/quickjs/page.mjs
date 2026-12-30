// The app of `pkg/page_check`: a button that counts clicks, animation frames that a key starts, and a width that
// it measures.
import * as packages from 'react-of-this-bundle';
import * as wire from '../../../../wire/v1/constants.js';
import { openBridgeRoot } from './bridge-root.mjs';

let onClick, onKey;
const { React, bridge, renderSync, flushSync } = openBridgeRoot(packages, {
  fieldsOf: ({ style, events }) => ({ style: new Map(style), events }),
  onEvent(event) {
    if (event.kind === 'pointer' && event.phase === wire.POINTER_PHASE_UP) flushSync(onClick);
    if (event.kind === 'key') onKey(event.key);
  },
  onClose: () => console.log('closed'),
});
const h = React.createElement;
const px = value => ({ kind: 'MilliPx', value: value * 1000 });
const button = {
  focusable: true,
  events: { bubble_mask: wire.EVENT_MASK_POINTER_UP | wire.EVENT_MASK_KEY_DOWN },
  style: [[wire.STYLE_PROP_WIDTH, px(80)], [wire.STYLE_PROP_HEIGHT, px(20)]],
};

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
  return h('view', { ref }, h('view', button), h('view', null, `clicks:${clicks},frames:${frames},width:${width}`));
}

renderSync(h(App));
