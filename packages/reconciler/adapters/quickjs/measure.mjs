// Measures the bridge and React on JavaScript's own thread, against a host that only handles the lane
// (pkg/js_check/src/measure.blood). It uses none of the stand-ins for Node, so it also shows that
// neither needs them.
import * as packages from 'react-of-this-bundle';
import * as wire from '../../../../wire/v1/constants.js';
import { checkNode } from '../../dist/packages/reconciler/src/node-fields.js';
import { openBridgeRoot } from './bridge-root.mjs';
import { describe, fieldsOf, host, openList } from './measure-list.mjs';

const { seconds, samples, changed, inItems } = globalThis.measureOptions;
const frameMs = 1000 / 120;

let accepted = () => {};
const bridgeRoot = openBridgeRoot(packages, { fieldsOf, onAccepted: () => accepted() });
const { bridge, record, flushSync } = bridgeRoot;

const createView = i => record.createNode(wire.NODE_KIND_VIEW, fieldsOf({ label: `item ${i}`, tone: i }));

/** Commits `change` without React, and waits until the host has applied all of it. */
function commit(change) {
  return new Promise(resolve => {
    accepted = () => { if (record.commit_seq === expected) resolve(performance.now()); };
    bridge.beginCommit();
    change();
    bridge.endCommit();
    const expected = record.commit_seq;
  });
}

async function measureBridge() {
  const nodes = Array.from({ length: 1000 }, (_, i) => createView(i));
  await commit(() => { for (const node of nodes) record.insertBefore(record.root, node); });
  const task = () => new Promise(resolve => { setTimeout(resolve, 0); });

  await host('begin');
  const trips = [], sends = [];
  for (let i = 0; i < samples + 500; i++) {
    await task();
    const began = performance.now();
    const end = await commit(() => record.update(nodes[i % 1000], fieldsOf({ label: 'changed', tone: i })));
    if (i >= 500) trips.push(end - began);
  }
  console.log(`a commit with one changed node, until its acceptance: ${describe(trips)}`);
  await host('report');

  const measures = [];
  for (let i = 0; i < samples + 500; i++) {
    const began = performance.now();
    const { status } = bridge.measure(nodes[i % 1000]);
    const end = performance.now();
    if (status !== wire.MEASURE_STATUS_OK) throw new Error(`a measure had the status ${status}`);
    if (i >= 500) measures.push(end - began);
    if (i % 100 === 0) await task();
  }
  console.log(`a synchronous measure: ${describe(measures)}`);

  for (const size of [1000, 10_000]) {
    const whole = [];
    for (let round = 0; round < 20; round++) {
      const views = Array.from({ length: size }, (_, i) => createView(i));
      const parent = createView(0);
      for (const view of views) record.insertBefore(parent, view);
      const began = performance.now();
      whole.push(await commit(() => record.insertBefore(record.root, parent)) - began);
      await host('skip');
      await commit(() => record.removeChild(record.root, parent));
      await host('count');
    }
    console.log(`a commit with ${size} new nodes, until its acceptance: ${describe(whole)}`);
    await host('report');
  }

  const long = record.createNode(wire.NODE_KIND_TEXT, { text: '' });
  await commit(() => record.insertBefore(record.root, long));
  for (let round = 0; round < 20; round++) await commit(() => record.update(long, { text: String(round % 10).repeat(1_000_000) }));
  console.log('commits with a text of 1,000,000 bytes');
  await host('report');

  for (const size of [1000, 10_000]) {
    for (const [what, fields] of [['a view with 2 properties and 2 styles', fieldsOf({ label: 'item 1', tone: 1 })], ['a text', { text: 'text of item 1' }]]) {
      const kind = fields.text ? wire.NODE_KIND_TEXT : wire.NODE_KIND_VIEW;
      const times = [];
      for (let round = 0; round < 30; round++) {
        const began = performance.now();
        for (let i = 0; i < size; i++) checkNode(kind, false, fields);
        times.push(performance.now() - began);
      }
      console.log(`checkNode for ${size} nodes, each ${what}: ${describe(times)}`);
    }
  }
}

/** One commit of React for each frame of a display at 120 Hz. */
async function measureFrames(changed, inItems) {
  const update = openList(bridgeRoot, { changed, inItems });
  await host('begin');

  const latencies = [], work = [];
  const frames = Math.round(seconds * 120);
  const started = performance.now() + 50;
  let late = 0;
  for (let frame = 0; frame < frames; frame++) {
    const due = started + frame * frameMs;
    const pause = due - performance.now();
    if (pause > 0) await new Promise(resolve => { setTimeout(resolve, pause); });
    else late++; // The one before was still running.
    const began = performance.now();
    await new Promise(resolve => {
      accepted = () => { if (record.commit_seq === expected) resolve(); };
      flushSync(() => update(frame + 1));
      const expected = record.commit_seq;
      work.push(performance.now() - began);
    });
    latencies.push(performance.now() - due);
  }
  const missed = latencies.filter(latency => latency > frameMs).length;
  console.log(`1000 nodes, ${changed} changed, state in ${inItems ? 'each item' : 'the list'}, 120 commits per second for ${seconds} s: ${missed} of ${frames} missed 8.33 ms, ${late} began late`);
  console.log(`  from when the frame was due until its acceptance: ${describe(latencies)}`);
  console.log(`  React and the bridge: ${describe(work)}`);
  await host('report');
}

(changed === 0 ? measureBridge() : measureFrames(changed, inItems)).then(
  () => console.log('done'),
  error => { throw error; },
);
