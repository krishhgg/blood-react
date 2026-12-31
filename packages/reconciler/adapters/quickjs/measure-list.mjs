// What both measuring scripts share.
import * as wire from '../../../../wire/v1/constants.js';

/** Milliseconds in, microseconds out. */
export function describe(times, digits = 1) {
  const sorted = Float64Array.from(times).sort();
  const at = share => (sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] * 1000).toFixed(digits);
  return `n=${sorted.length} min=${at(0)} p50=${at(0.5)} p95=${at(0.95)} p99=${at(0.99)} max=${at(1)} us`;
}

/** Tells the host to `report` its own times and begin again, to `skip` commits, or to `count` them. */
export const host = what => { console.log(`host ${what}`); return new Promise(resolve => { setTimeout(resolve, 2); }); };

/** What a small list item might have. */
export function fieldsOf({ label, tone }) {
  return {
    props: new Map([['label', { kind: 'String', value: label }], ['tone', { kind: 'Float64', value: tone }]]),
    style: new Map([[wire.STYLE_PROP_WIDTH, { kind: 'MilliPx', value: 120_000 }], [wire.STYLE_PROP_HEIGHT, { kind: 'MilliPx', value: 20_000 }]]),
  };
}

/**
 * Renders 1,000 items, and returns what gives the first `changed` of them another tone. The state is in
 * each item, or else in the list, which then makes the elements of all items again.
 */
export function openList({ React, renderSync }, { changed, inItems }) {
  const h = React.createElement;
  const setters = [];
  const Item = React.memo(({ label, tone, i }) => {
    const [own, set] = React.useState(0);
    setters[i] = set;
    return h('view', { label, tone: inItems ? own : tone });
  });
  let setAll;
  function List() {
    const [tone, set] = React.useState(0);
    setAll = set;
    return Array.from({ length: 1000 }, (_, i) => h(Item, { key: i, i, label: `item ${i}`, tone: i < changed ? tone : 0 }));
  }
  renderSync(h(List));
  return tone => { if (inItems) for (let i = 0; i < changed; i++) setters[i](tone); else setAll(tone); };
}
