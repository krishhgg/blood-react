// Tries every short sequence of the bridge's inputs. Each state it reaches is also
// drained, on a copy, and has to end well.
import assert from 'node:assert/strict';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BridgeApp, answers } from './bridge-app.mjs';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { isInput } from './record-sim.mjs';

const thrown = new Error('a handler threw');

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
  type: [app => app.views.some(({ node }) => node.input), app => app.lane.type('a')],
  select: [app => app.views.some(({ node }) => node.input), app => app.lane.select(0)],
  clear: [app => app.open && app.views[0]?.value, app => { app.set(app.views[0], ''); app.end(); }],
  ...Object.fromEntries(Object.entries(answers).map(([name, answer]) =>
    [name, [app => !app.open && app.lane.edits.length > 0, app => app.edit(answer)]])),
  throw: [app => !app.open && app.lane.edits.length > 0, app => app.edit(() => { throw thrown; })],
  resize: [app => app.resizes > 0, app => { app.resizes--; app.lane.resize(); }],
  font: [app => app.fonts > 0, app => { app.fonts--; app.lane.changeFont(); }],
  layout: [app => app.lane.hasNewLayout, app => app.lane.deliverLayout()],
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
  'an input on screen': app => { app.commit(() => app.add(C.NODE_KIND_INPUT, '')); app.drain(); },
  'typing on its way when a commit is lost': app => {
    starts['an input on screen'](app);
    app.lane.type('a');
    app.lane.lose = 1;
    app.commit(() => app.add());
    app.runTasks();
  },
  'an input without a value': app => { app.commit(() => app.add(C.NODE_KIND_INPUT)); app.drain(); },
  'a window that resizes': app => {
    starts['a frame on screen'](app);
    Object.assign(app, { resizes: 3, fonts: 1 });
  },
  'a window that resizes and measures nothing': app => {
    app.commit(() => app.add());
    app.drain();
    Object.assign(app, { resizes: 3, fonts: 1 });
  },
  'typing in a window that resizes': app => {
    starts['an input on screen'](app);
    starts['a frame on screen'](app);
    Object.assign(app, { resizes: 1, fonts: 1 });
  },
};

/** Everything that can change what happens next. */
function describe(app) {
  const { bridge, record, lane, tasks, open, update, valueChanged, views, removed, closes } = app;
  const { sim } = lane;
  return JSON.stringify([
    app.resizes, app.fonts, app.width, app.drawnWidth, lane.width,
    open, update, valueChanged, tasks.length, closes, lane.damage, lane.lose, lane.ended, lane.endedEpoch,
    [bridge.resize_epoch, bridge.measureDue, bridge.newSize, bridge.structural_epoch, bridge.commit_seq, bridge.request_id, bridge.closed, bridge.epochFailed, bridge.rebuildDue,
      bridge.committing, bridge.changesDue, bridge.presentDue, bridge.scheduled, bridge.rejection, bridge.undelivered],
    [record.structural_epoch, record.commit_seq, record.slots, record.removed.length, record.acknowledgments.length,
      record.restructured.size, record.updated.size],
    removed.map(({ node }) => record.nodeId(node)).filter(Boolean), views.map(({ node, size, text, value, ranIn, unregister }) => [value, text, node.input, node.sealed?.input_text, record.nodeId(node), node.sealed?.fields.props.get('size'), size, ranIn, !unregister]),
    lane.queue.map(({ name, binding, damaged, frame }) => [name, binding, damaged, frame?.length]), lane.inbox.map(String), lane.edits,
    [...sim.nodes.values()].filter(isInput).map(node => [node.text, node.edit_rev, node.sel_start_utf16, node.sel_end_utf16]),
    [sim.measured, sim.settle_required, sim.resize_epoch, sim.viewport, sim.latest_presented_resize_epoch, lane.thread.waiting_font,
      lane.thread.unread_font, [...lane.thread.roots.values()].map(({ sim: _, ...root }) => root)],
    [sim.canonicalTreeHashHex(), sim.allocatorSnapshot(), sim.alive, sim.requires_resync, sim.rebuilding, sim.last_bound_commit,
      sim.last_tree_event_seq, sim.pending_event_acks.size, lane.lastFrame],
  ], (_key, value) => (typeof value === 'bigint' ? `${value}n` : value));
}

function step(app, name) {
  const { closed } = app.bridge;
  const sent = app.lane.log.length;
  try {
    inputs[name][1](app);
  } catch (error) {
    if (error !== thrown) throw error;
  }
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
