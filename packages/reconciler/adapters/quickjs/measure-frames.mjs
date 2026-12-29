// Measures what a frame costs from React to the display list, and what the host's work on a frame costs
// JavaScript (pkg/js_check/src/measure_frames.blood).
import * as packages from 'react-of-this-bundle';
import * as wire from '../../../../wire/v1/constants.js';
import { openBridgeRoot } from './bridge-root.mjs';
import { describe, host } from './measure-list.mjs';

const { nodes, frames, calls, storm } = globalThis.measureOptions;
const { bloodLane } = globalThis;

let accepted = () => {};
const fieldsOf = ({ tone }) => ({ props: new Map([['tone', { kind: 'Float64', value: tone }]]) });
const bridgeRoot = openBridgeRoot(packages, { fieldsOf, onAccepted: () => accepted() });
const { React, record, flushSync, renderSync } = bridgeRoot;
const h = React.createElement;

/** Runs `change`, and returns how long JavaScript worked, once the host has applied the commit. */
function commit(change) {
  return new Promise(resolve => {
    const began = performance.now();
    accepted = () => { if (record.commit_seq === expected) resolve(worked); };
    change();
    const expected = record.commit_seq;
    const worked = performance.now() - began;
  });
}

const setters = [];
const useTone = i => {
  const [tone, set] = React.useState(0);
  setters[i] = set;
  return tone;
};
// Every other change needs two lines instead of one, so each frame moves all that is below.
const Text = ({ i }) => `text ${i} ${useTone(i) % 2 ? 'long '.repeat(24) : ''}`;
const Row = ({ i }) => h('view', { tone: useTone(i) }, [1, 2, 3, 4].map(j => h(Text, { key: j, i: i + j })));

/** Mounts the rows, and returns what changes the node `i`. */
async function mountRows() {
  await commit(() => renderSync(Array.from({ length: nodes / 5 }, (_, i) => h(Row, { key: i, i: 5 * i }))));
  let tone = 0;
  return i => flushSync(() => setters[i](++tone));
}

async function measureChanges() {
  await mountRows();
  let tone = 0;
  for (const changed of [1, 100, 1000]) {
    for (const way of ['lent', 'copied']) {
      await host(`frames ${way}`);
      const work = [];
      for (let frame = 0; frame < (changed === 1000 ? frames / 5 : frames); frame++) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        tone++;
        work.push(await commit(() => flushSync(() => { for (let i = 0; i < changed; i++) setters[i](tone); })));
      }
      console.log(`${nodes} nodes, ${changed} changed, the tree is ${way}`);
      console.log(`  React and the bridge: ${describe(work)}`);
      await host('report');
    }
  }
}

/** The host draws 120 times per second and everything from nothing, as for a new size of the window. */
async function measureWaits() {
  const { bridge } = bridgeRoot;
  await commit(() => {
    bridge.beginCommit();
    for (let i = 0; i < nodes / 5; i++) {
      const row = record.createNode(wire.NODE_KIND_VIEW, fieldsOf({ tone: 0 }));
      for (let j = 0; j < 4; j++) record.insertBefore(row, record.createNode(wire.NODE_KIND_TEXT, { text: `text ${5 * i + j}` }));
      record.insertBefore(record.root, row);
    }
    bridge.endCommit();
  });
  for (const way of ['locked', 'copied', 'lent']) {
    await host(`loop ${way}`);
    const waits = [];
    for (let i = 0; i < calls; i++) {
      const until = performance.now() + 2 * Math.random();
      while (performance.now() < until) { /* JavaScript is busy, and calls at any moment of a frame. */ }
      const began = performance.now();
      bloodLane.abortCommit(2, 1n, 1n, 1n); // There is no such root, so this only takes the lock.
      waits.push(performance.now() - began);
      if (i % 50 === 0) await new Promise(resolve => { setTimeout(resolve, 0); });
    }
    console.log(`${nodes} nodes, all drawn from nothing 120 times per second, the tree is ${way}`);
    console.log(`  a call of JavaScript: ${describe(waits)}`);
    await host('report');
  }
}

/** JavaScript asks for 1,000 frames per second, each with one changed node. */
async function countFrames() {
  const setTone = await mountRows();
  for (const longer of [0, 1000, 3000]) {
    await host(`storm lent ${longer}`);
    const began = performance.now();
    let asked = 0;
    for (; performance.now() - began < storm * 1000; asked++) {
      do await new Promise(resolve => { setTimeout(resolve, 0); }); while (performance.now() - began < asked);
      setTone(0);
    }
    const seconds = (performance.now() - began) / 1000;
    await commit(() => setTone(0));
    console.log(`${nodes} nodes, each frame takes the host ${longer / 1000} ms longer: JavaScript asked for ${asked + 1} in ${seconds.toFixed(2)} s`);
    await host('report');
  }
}

(storm ? countFrames() : calls ? measureWaits() : measureChanges()).then(() => console.log('done'), error => { throw error; });
