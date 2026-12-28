import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

const script = new URL('./bridge-states.mjs', import.meta.url);

const lengths = {
  'a new root': 6,
  'a frame on screen': 5,
  'a rejection on its way': 5,
  'an input on screen': 5,
  'an input without a value': 4,
  'typing on its way when a commit is lost': 4,
};

// Every short sequence of inputs. The queues are drained after each prefix of it.
test('short sequences of inputs', { concurrency: 4 }, async t => {
  await Promise.all(['queued', 'measuring', 'direct', 'late'].map(pump => t.test(pump, async t => {
    for (const [start, length] of Object.entries(lengths)) {
      const [{ states, steps }] = await once(new Worker(script, { workerData: [pump, start, length] }), 'message');
      t.diagnostic(`${start}: ${states} states and ${steps} steps up to ${length} inputs`);
      assert.ok(states > 1000, 'most inputs did nothing');
    }
  })));
});
