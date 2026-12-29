import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

const script = new URL('./bridge-states.mjs', import.meta.url);
const starts = {
  'a new root': 6,
  'a frame on screen': 5,
  'a rejection on its way': 5,
  'an input on screen': 5,
  'an input without a value': 5,
  'typing on its way when a commit is lost': 4,
  'a window that resizes': 5,
  'a window that resizes and measures nothing': 5,
  'typing in a window that resizes': 4,
  'two roots and one slot': 4,
  'two rebuilds, one of many chunks': 3,
  'a root that is mounted again': 4,
};

// Every short sequence of inputs. The queues are drained after each prefix of it.
test('short sequences of inputs', { concurrency: 4 }, async t => {
  await Promise.all(['queued', 'measuring', 'direct', 'late'].flatMap(pump => Object.entries(starts).map(([start, length]) =>
    t.test(`${start}, ${pump}`, async t => {
      if (pump === 'late' && length > 3) length--; // To save time.
      const [{ states, steps, waits }] = await once(new Worker(script, { workerData: [pump, start, length] }), 'message');
      t.diagnostic(`${states} states and ${steps} steps up to ${length} inputs, ${waits} waits for a slot`);
      assert.ok(states > 1000, 'most inputs did nothing');
    }))));
});
