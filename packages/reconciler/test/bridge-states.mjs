// Tries every short sequence of the bridge's inputs. Each state it reaches is also
// drained, on a copy, and has to end well.
import assert from 'node:assert/strict';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BridgeApp } from './bridge-app.mjs';
import { C } from '../../../scripts/wire-v1-codec.mjs';

/** Whether each input can happen now, and what it does. */
const inputs = {
  begin: [app => !app.open, app => app.begin()],
  add: [app => app.open, app => { app.add(); app.end(); }],
  remove: [app => app.open && app.views.length > 0, app => { app.remove(app.views[0]); app.end(); }],
  mount: [app => !app.open, app => app.mount()],
  update: [app => !app.update, app => { app.update = true; }],
  react: [app => !app.open && app.update, app => app.flushUpdate()],
  key: [app => app.views.length > 0, app => app.key()],
  measure: [app => app.views.length > 0, app => app.bridge.measure(app.views[0].node)],
  damage: [app => app.lane.damage < 2, app => { app.lane.damage++; }],
  lose: [app => app.lane.lose < 1, app => { app.lane.lose++; }],
  task: [app => app.tasks.length > 0, app => app.runTask()],
  host: [app => app.lane.queue.length > 0, app => app.lane.hostStep()],
  message: [app => app.lane.inbox.length > 0, app => app.lane.deliver()],
  shut: [app => app.lane.sim.alive, app => app.lane.closeHost()],
  close: [app => app.closes.length === 0, app => app.bridge.close()],
};
const possible = app => Object.keys(inputs).filter(name => inputs[name][0](app));

/** Where sequences start from. */
const starts = {
  'a new root': () => {},
  'a frame on screen': app => { app.mount(); app.drain(); },
  'a rejection on its way': app => {
    starts['a frame on screen'](app);
    app.lane.damage = 1;
    app.commit(() => app.add());
    app.lane.runHost();
  },
};

/** Everything that can change what happens next. */
function describe({ bridge, record, lane, tasks, open, update, views, closes }) {
  const { sim } = lane;
  return JSON.stringify([
    open, update, tasks.length, closes, lane.damage, lane.lose, lane.ended, lane.endedEpoch,
    [bridge.structural_epoch, bridge.commit_seq, bridge.request_id, bridge.closed, bridge.epochFailed, bridge.rebuildDue,
      bridge.committing, bridge.acknowledgmentsDue, bridge.presentDue, bridge.scheduled, bridge.rejection, bridge.undelivered],
    [record.structural_epoch, record.commit_seq, record.slots, record.removed.length, record.acknowledgments.length,
      record.restructured.size, record.updated.size],
    views.map(({ node, size, ranIn, unregister }) => [record.nodeId(node), node.sealed?.fields.props.get('size'), size, ranIn, !unregister]),
    lane.queue.map(({ name, binding, damaged, frame }) => [name, binding, damaged, frame?.length]), lane.inbox.map(String),
    [sim.canonicalTreeHashHex(), sim.allocatorSnapshot(), sim.alive, sim.requires_resync, sim.rebuilding, sim.last_bound_commit,
      sim.last_tree_event_seq, sim.pending_event_acks.size, lane.lastFrame],
  ], (_key, value) => (typeof value === 'bigint' ? `${value}n` : value));
}

function step(app, name) {
  const { closed } = app.bridge;
  const sent = app.lane.log.length;
  inputs[name][1](app);
  if (closed) assert.equal(app.lane.log.length, sent, 'a closed root sent something');
  assert.deepEqual(app.errors, []);
}

function countBridgeStates(pump, start, maxInputs) {
  // The bridge holds closures, so a state is copied by reaching it again.
  function reach(path) {
    const app = new BridgeApp({ pump });
    starts[start](app);
    for (const name of path) step(app, name);
    return app;
  }
  const first = reach([]);
  const seen = new Set([describe(first)]);
  let steps = 0;
  let frontier = [{ path: [], next: possible(first) }];
  for (let depth = 0; depth < maxInputs; depth++) {
    const reached = [];
    for (const { path: before, next } of frontier) {
      for (const name of next) {
        const path = [...before, name];
        try {
          const app = reach(path);
          steps++;
          const state = describe(app);
          if (seen.has(state)) continue;
          seen.add(state);
          reached.push({ path, next: possible(app) });
          app.drain();
          app.checkDrained();
          assert.deepEqual(app.errors, []);
          const { sim, log, hostClosed } = app.lane;
          if (!sim.alive && !hostClosed && !log.includes('close')) assert.equal(app.closes[0].rejection.error_code, C.ERR_TRUNCATED);
        } catch (error) {
          error.message = `${start}, ${pump}, after inputs [${path.join(', ')}]: ${error.message}`;
          throw error;
        }
      }
    }
    frontier = reached;
  }
  return { states: seen.size, steps };
}

if (!isMainThread) parentPort.postMessage(countBridgeStates(...workerData));
