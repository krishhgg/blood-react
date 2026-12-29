// Tries every short sequence of the bridge's inputs. Each state it reaches is also
// drained, on a copy, and has to end well.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BridgeApp, answers } from './bridge-app.mjs';
import { BridgeLane, BridgeThread } from './bridge-lane.mjs';
import { C, RootSim } from '../../../scripts/wire-v1-codec.mjs';

const thrown = new Error('a handler threw');

/** Whether each input can happen now, and what it does. These are for one root. */
const rootInputs = {
  begin: [app => !app.inCommit, app => app.begin()],
  add: [app => app.open, app => { app.add(); app.end(); }],
  remove: [app => app.open && app.views.length > 0, app => { app.remove(app.views[0]); app.end(); }],
  mount: [app => !app.inCommit, app => app.mount()],
  update: [app => !app.update, app => { app.update = true; }],
  react: [app => !app.inCommit && app.update, app => app.flushUpdate()],
  press: [app => app.views.length > 0, app => app.press()],
  answer: [app => app.lane.keys.length > 0, app => app.answerKey()],
  measure: [app => app.views.length > 0, app => app.bridge.measure(app.views[0].node)],
  damage: [app => app.lane.damage < 2, app => { app.lane.damage++; }],
  lose: [app => app.lane.lose < 1, app => { app.lane.lose++; }],
  message: [app => app.lane.hasMessage, app => app.lane.deliver()],
  shut: [app => app.lane.sim.alive, app => app.lane.closeHost()],
  type: [app => app.views.some(({ node }) => node.input), app => app.lane.type('a')],
  select: [app => app.views.some(({ node }) => node.input), app => app.lane.select(0)],
  clear: [app => app.open && app.views[0]?.value, app => { app.set(app.views[0], ''); app.end(); }],
  ...Object.fromEntries(Object.entries(answers).map(([name, answer]) =>
    [name, [app => !app.inCommit && app.lane.edits.length > 0, app => app.edit(answer)]])),
  throw: [app => !app.inCommit && app.lane.edits.length > 0, app => app.edit(() => { throw thrown; })],
  resize: [app => app.resizes > 0, app => { app.resizes--; app.lane.resize(); }],
  close: [app => !app.bridge.closed, app => app.bridge.close()],
  // The host does these while JavaScript waits for a slot or a measurement.
  late_resize: [app => app.resizes > 0 && canInterrupt(app), app => { app.resizes--; interrupt(app, 'resize'); }],
  late_close: [app => !app.bridge.closed && canInterrupt(app), app => interrupt(app, 'closeHost')],
};
const canInterrupt = ({ thread }) => thread.pump !== 'direct' && thread.interruptions.length === 0;
const interrupt = ({ thread, lane }, call) => { thread.interruptions.push({ lane, call }); };

/** These are for the whole thread. */
const threadInputs = {
  // React does not pause inside a commit. A bridge also copes with that on its own root, but not on another.
  task: [({ tasks, apps }) => tasks.length > 0 && (apps.length === 1 || !apps[0].inCommit), thread => thread.apps[0].runTask()],
  host: [thread => thread.host.lane.length > 0, thread => thread.host.step()],
  font: [thread => thread.fonts > 0, thread => { thread.fonts--; thread.changeFont(); }],
};

/** Every input as [name, whether it can happen, what it does]. */
const inputsOf = thread => [
  ...Object.entries(threadInputs).map(([name, [can, run]]) => [name, () => can(thread), () => run(thread)]),
  ...thread.apps.flatMap(app => Object.entries(rootInputs).map(([name, [can, run]]) =>
    [thread.apps.length > 1 ? `${name} ${app.lane.key}` : name, () => can(app), () => run(app)])),
];
const possible = thread => inputsOf(thread).filter(([, can]) => can()).map(([name]) => name);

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
    app.resizes = 3;
    app.thread.fonts = 1;
  },
  'two roots and one slot': app => {
    const { thread } = app;
    const other = new BridgeApp({ thread, root_id: 2 });
    for (const each of [app, other]) each.mount();
    app.drain();
    app.resizes = 1;
    thread.fonts = 1;
  },
  'two rebuilds, one of many chunks': app => {
    const { thread } = app;
    const other = new BridgeApp({ thread, root_id: 2 });
    app.commit(() => app.addText('x'.repeat(C.MAX_CHUNK_FRAME_BYTES)));
    other.commit(() => other.add());
    app.drain();
    for (const each of [app, other]) {
      each.lane.damage = 1;
      each.commit(() => each.add());
    }
    app.lane.runHost();
    // The owner of the other root shows something new when that closes.
    other.onClose = () => new BridgeApp({ thread, root_id: 3 }).mount();
  },
  'a root that is mounted again': app => {
    const { thread } = app;
    starts['a frame on screen'](app);
    app.commit(() => app.add());
    app.bridge.close();
    new BridgeApp({ thread, root_incarnation: 2n }).mount();
  },
  'a window that resizes and measures nothing': app => {
    app.commit(() => app.add());
    app.drain();
    app.resizes = 3;
    app.thread.fonts = 1;
  },
  'typing in a window that resizes': app => {
    starts['an input on screen'](app);
    starts['a frame on screen'](app);
    app.resizes = app.thread.fonts = 1;
  },
};
const small = { slots: 1, events: 1 };
const rooms = { 'two roots and one slot': small, 'two rebuilds, one of many chunks': small, 'a root that is mounted again': small };

// What only tests of a single sequence look at. The last frame is also in the fields of the model.
const history = new Map([
  [BridgeThread, ['waits']],
  [BridgeLane, ['log', 'presents', 'refusals', 'measurements', 'binding', 'failing', 'chunks']],
  [RootSim, ['presented_frames', 'event_ack_count']],
]);

const digest = data => createHash('sha1').update(data).digest('base64');

/**
 * The whole state: every object that can be reached from the thread, and which of them are the same.
 * Of a function it only says that there is one, so what a task will do has to show in its object or its root.
 */
function describe(thread) {
  const numbers = new Map();
  const write = value => {
    if (typeof value === 'string') return value.length < 100 ? JSON.stringify(value) : digest(value);
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'function') return 'f';
    if (typeof value !== 'object' || value === null) return String(value);
    if (numbers.has(value)) return `#${numbers.get(value)}`;
    numbers.set(value, numbers.size);
    if (value instanceof Uint8Array) return digest(value);
    if (Array.isArray(value) || value instanceof Set) return `[${Array.from(value, write).join()}]`;
    if (value instanceof Map) return `{${Array.from(value, ([key, each]) => `${write(key)}:${write(each)}`).join()}}`;
    const left = history.get(value.constructor) ?? [];
    return `{${Object.keys(value).filter(key => !left.includes(key)).map(key => `${key}:${write(value[key])}`).join()}}`;
  };
  return digest(write(thread));
}

function step(thread, name) {
  const { apps } = thread;
  const closed = apps.filter(app => app.bridge.closed);
  const sent = closed.map(({ lane }) => lane.log.length);
  const [, , run] = inputsOf(thread).find(([each]) => each === name);
  try {
    run();
  } catch (error) {
    if (error !== thrown) throw error;
  }
  assert.deepEqual(closed.map(({ lane }) => lane.log.length), sent, 'a closed root sent something');
  thread.checkFailed();
  checkErrors(apps);
}

const checkErrors = apps => { for (const { errors } of apps) assert.deepEqual(errors, []); };

/** What has to hold once everything has come to rest. */
function checkEnd(thread) {
  thread.apps[0].drain();
  checkErrors(thread.apps);
  for (const app of thread.apps) {
    app.checkDrained();
    const { sim, closedByOwner, closedByHost } = app.lane;
    if (!sim.alive && !closedByOwner && !closedByHost) assert.equal(app.closes[0].rejection.error_code, C.ERR_TRUNCATED);
  }
}

function countBridgeStates(pump, start, maxInputs) {
  // The bridge holds closures, so a state is copied by reaching it again.
  function reach(path) {
    const app = new BridgeApp({ pump, ...rooms[start] });
    const { thread } = app;
    starts[start](app);
    thread.waits = 0;
    for (const name of path) step(thread, name);
    return thread;
  }
  const first = reach([]);
  const seen = new Set([describe(first)]);
  let steps = 0;
  let waits = 0;
  let frontier = [{ path: [], next: possible(first) }];
  for (let depth = 0; depth < maxInputs; depth++) {
    const reached = [];
    for (const { path: before, next } of frontier) {
      for (const name of next) {
        const path = [...before, name];
        try {
          const thread = reach(path);
          steps++;
          const state = describe(thread);
          if (seen.has(state)) continue;
          seen.add(state);
          reached.push({ path, next: possible(thread) });
          checkEnd(thread);
          waits += thread.waits;
        } catch (error) {
          error.message = `${start}, ${pump}, after inputs [${path.join(', ')}]: ${error.message}`;
          throw error;
        }
      }
    }
    frontier = reached;
  }
  return { states: seen.size, steps, waits };
}

if (!isMainThread) parentPort.postMessage(countBridgeStates(...workerData));
