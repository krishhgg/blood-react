// Measures which part of React and the bridge the time of a commit goes to. bundle.mjs puts timers into
// the bridge for this, so `measure.mjs` gives the better number for a whole commit.
import * as packages from 'react-of-this-bundle';
import { openBridgeRoot } from './bridge-root.mjs';
import { describe, fieldsOf, host, openList } from './measure-list.mjs';
import { take, timed } from './timers.mjs';

const { samples, changed, inItems } = globalThis.measureOptions;

const { bloodLane } = globalThis;
bloodLane.sendChunk = timed('send', bloodLane.sendChunk);

let accepted = () => {};
const bridgeRoot = openBridgeRoot(packages, { fieldsOf: timed('fields', fieldsOf), onAccepted: () => accepted() });
const { record, flushSync } = bridgeRoot;
for (const name of ['update', 'seal']) record[name] = timed('record', record[name].bind(record));

async function run() {
  const update = openList(bridgeRoot, { changed, inItems });
  await host('begin');
  const parts = { all: [], react: [], fields: [], record: [], check: [], encode: [], send: [], wait: [] };
  for (let round = 0; round < samples; round++) {
    await new Promise(resolve => { setTimeout(resolve, 0); });
    take();
    await new Promise(resolve => {
      const began = performance.now();
      accepted = () => {
        if (record.commit_seq !== expected) return;
        parts.wait.push(performance.now() - ended);
        resolve();
      };
      flushSync(() => update(round + 1));
      const expected = record.commit_seq;
      const ended = performance.now();
      const { fields, record: inRecord, check, encode, send } = take();
      const all = ended - began;
      parts.all.push(all);
      parts.react.push(all - fields - inRecord - encode - send);
      parts.fields.push(fields);
      parts.record.push(inRecord - check);
      parts.check.push(check);
      parts.encode.push(encode);
      parts.send.push(send);
    });
  }
  const names = {
    all: 'all of JavaScript', react: 'React', fields: 'making the fields from the props', record: 'TreeRecord without checkNode',
    check: 'checkNode', encode: 'encoding', send: 'handing the chunks to Blood', wait: 'from then until JavaScript knows of the acceptance',
  };
  console.log(`1000 nodes, ${changed} changed, state in ${inItems ? 'each item' : 'the list'}`);
  for (const [part, name] of Object.entries(names)) console.log(`  ${name}: ${describe(parts[part])}`);
  await host('report');
  const clock = [];
  for (let i = 0; i < 1000; i++) {
    const began = performance.now();
    for (let j = 0; j < 100; j++) performance.now();
    clock.push((performance.now() - began) / 100);
  }
  console.log(`  reading the clock once: ${describe(clock, 3)}`);
}

run().then(() => console.log('done'), error => { throw error; });
