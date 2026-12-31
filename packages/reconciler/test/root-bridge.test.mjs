import assert from 'node:assert/strict';
import test from 'node:test';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { RootBridge } from '../dist/packages/reconciler/src/root-bridge.js';
import { BridgeApp, answers } from './bridge-app.mjs';
import { readModel } from './bridge-lane.mjs';
import { ageSlots } from './record-sim.mjs';

const pumps = ['queued', 'measuring', 'direct', 'late'];

/** An app with one plain view on screen, and an empty log. */
function start(options) {
  const app = new BridgeApp(options);
  app.commit(() => app.add());
  finish(app);
  app.lane.log.length = 0;
  return app;
}
function finish(app) {
  app.drain();
  app.checkDrained();
}
/** Changes that take more than one commit. */
function addMany(app) {
  const { root } = app.record;
  // Each view takes three operations.
  for (let i = 0; i < C.MAX_OPS_PER_COMMIT / 3; i++) {
    app.record.insertBefore(root, app.record.createNode(C.NODE_KIND_VIEW, app.views[0].node.fields));
  }
}
/** One node whose text takes several chunks. */
function addLong(app) {
  app.addText('x'.repeat(2 * C.MAX_CHUNK_PAYLOAD_BYTES));
}
/** Takes one good epoch to the point where the host has just reported its end. */
function reject(app) {
  app.lane.damage = 1;
  app.commit(() => app.add());
  app.runTasks();
  app.lane.runHost();
  app.lane.deliverAll();
  app.lane.log.length = 0;
}
const count = (list, value) => list.filter(item => item === value).length;
const last = list => list[list.length - 1];

test('a commit is bound, sent and presented, in that order', () => {
  const app = new BridgeApp();
  app.commit(() => app.add());
  assert.deepEqual(app.lane.log, ['bind', 'chunk']);
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  assert.equal(app.lane.lastFrame, '1/1');
});

test('a commit of several chunks has one binding', () => {
  const app = start();
  app.commit(() => addLong(app));
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'chunk', 'chunk', 'present']);
});

test('a rejection rebuilds the tree without another React commit', () => {
  const app = start();
  app.lane.damage = 1;
  app.commit(() => app.add());
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present', 'resync', 'bind', 'chunk', 'present']);
  assert.equal(app.lane.lastFrame, '2/1');
  assert.equal(app.lane.sim.root_children.length, 2);
});

test('commits after a rejection stay local until the rebuild', () => {
  const app = start();
  reject(app);
  app.commit(() => app.add());
  app.commit(() => app.remove(app.views[0]));
  assert.deepEqual(app.lane.log, []);
  finish(app);
  assert.deepEqual(app.lane.log, ['resync', 'bind', 'chunk', 'present']);
});

test('a rejection inside a commit waits for the end of that commit only', () => {
  const app = start();
  app.lane.damage = 1;
  app.commit(() => app.add());
  app.begin();
  app.lane.runHost();
  app.lane.deliverAll();
  app.runTasks();
  app.add();
  assert.ok(!app.lane.log.includes('resync'));
  app.end();
  finish(app);
  assert.equal(app.lane.sim.root_children.length, 3);
});

test('repeated, late and old rejections do nothing', () => {
  const app = start();
  reject(app);
  const rejection = epoch => ({
    root_id: 1, root_incarnation: 1n, kind: 'rejected', structural_epoch: epoch, commit_seq: 2n, error_code: C.ERR_TRUNCATED,
  });
  app.bridge.receive(rejection(1n));
  assert.equal(app.tasks.length, 1);
  finish(app);
  // The first one also says why.
  app.lane.lose = 1;
  app.commit(() => app.add());
  app.lane.runHost();
  app.lane.deliverAll();
  app.bridge.receive({ ...rejection(2n), commit_seq: 9n });
  assert.equal(app.bridge.rejection.cause.message, 'no room for the commit');
  finish(app);
  app.bridge.receive(rejection(1n));
  app.bridge.receive({ ...rejection(3n), root_incarnation: 2n });
  app.bridge.receive({ ...rejection(3n), root_id: 2 });
  assert.equal(app.tasks.length, 0);
  app.commit(() => app.add());
  finish(app);
  assert.deepEqual(app.lane.log.filter(name => name === 'resync'), ['resync', 'resync']);
});

test('a commit that cannot be sent is aborted at once, and later ones stay local', () => {
  for (const pump of pumps) {
    const app = start({ pump });
    app.lane.lose = 1;
    app.begin();
    app.add();
    app.bridge.endCommit();
    app.open = false;
    assert.deepEqual(app.lane.log, ['bind', 'abort']);
    app.commit(() => app.add());
    assert.deepEqual(app.lane.log, ['bind', 'abort']);
    finish(app);
    assert.deepEqual(app.lane.log, ['bind', 'abort', 'resync', 'bind', 'chunk', 'present']);
  }
});

test('a commit that breaks off after its first chunk is aborted', () => {
  const app = start();
  Object.assign(app.lane, { lose: 1, goodChunks: 1 });
  app.commit(() => addLong(app));
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'abort', 'resync', 'bind', 'chunk', 'chunk', 'chunk', 'present']);
});

test('nothing more of a commit is sent once its epoch is known to have failed', () => {
  // The host answers the first chunk during that call or the next one.
  for (const [pump, chunks] of [['direct', 1], ['late', 2]]) {
    const app = start({ pump });
    app.lane.damage = 1;
    app.commit(() => addLong(app));
    assert.deepEqual(app.lane.log, ['bind', ...Array(chunks).fill('chunk')]);
    finish(app);
    assert.equal(app.lane.lastFrame, '2/1');
  }
  // The second chunk cannot be sent, and the host has already rejected the commit for the first.
  const app = start({ pump: 'late' });
  app.lane.damage = 1;
  const { sendChunk } = app.lane;
  let sent = 0;
  app.lane.sendChunk = frame => {
    sendChunk.call(app.lane, frame);
    if (++sent === 2) throw new Error('no room');
  };
  app.commit(() => addLong(app));
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'chunk']);
  finish(app);
  assert.equal(app.lane.lastFrame, '2/1');
});

test('nothing is sent once the host closes the root during a commit', () => {
  const calls = ['bindCommit', 'sendChunk'];
  for (const [i, call] of calls.entries()) {
    for (const fails of [false, true]) {
      const app = start({ pump: 'direct' });
      const original = app.lane[call];
      app.lane[call] = argument => {
        original.call(app.lane, argument);
        app.lane.closeHost();
        app.lane.deliverAll();
        // The wait for space ends when the root closes.
        if (fails && call === 'sendChunk') throw new Error('the root closed');
      };
      app.commit(() => addLong(app));
      finish(app);
      assert.deepEqual(app.lane.log, ['bind', 'chunk'].slice(0, i + 1));
      assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_USER, rejection: null }]);
    }
  }
});

test('an owner that fails to handle a close does not look like a failed commit', () => {
  const app = start({ pump: 'direct' });
  const { sendChunk } = app.lane;
  app.lane.sendChunk = frame => { app.lane.closeHost(); sendChunk.call(app.lane, frame); };
  app.onClose = () => { throw new Error('the owner failed'); };
  app.commit(() => addLong(app));
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk']);
  assert.deepEqual(app.errors.map(error => error.message), ['the owner failed']);
});

test('a root with no commit sequence left closes', () => {
  for (const pump of pumps) {
    const app = start({ pump });
    const max = 2n ** 64n - 1n;
    app.bridge.commit_seq = app.record.commit_seq = max - 1n;
    Object.assign(app.lane.sim, { last_bound_commit: max - 1n, latest_applied_commit: max - 1n });
    app.commit(() => app.add());
    finish(app);
    assert.equal(app.lane.lastFrame, `1/${max}`);
    app.lane.log.length = 0;
    app.begin();
    app.add();
    app.end(() => {
      // Layout effects still run, and get an answer.
      assert.equal(app.bridge.measure(app.views[2].node).status, C.MEASURE_STATUS_CLOSED);
    });
    app.commit(() => app.add());
    finish(app);
    assert.deepEqual(app.lane.log.filter(name => name !== 'measure'), ['bind', 'abort']);
    assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_SYSTEM_SHUTDOWN, rejection: null }]);
    assert.deepEqual(app.errors, []);
  }
});

test('when one commit of a list fails, the rest stay local', () => {
  const whole = start();
  whole.commit(() => addMany(whole));
  assert.equal(count(whole.lane.log, 'bind'), 2);
  const chunks = whole.lane.log.indexOf('bind', 1) - 1;
  // Only the last chunk of the first commit fails.
  for (const [way, last] of [['damage', 'chunk'], ['lose', 'abort']]) {
    const app = start({ pump: 'direct' });
    Object.assign(app.lane, { [way]: 1, goodChunks: chunks - 1 });
    app.commit(() => addMany(app));
    assert.deepEqual(app.lane.log, ['bind', ...Array(chunks - 1).fill('chunk'), last]);
    finish(app);
    assert.equal(app.lane.lastFrame, '2/2');
  }
});

test('a failed rebuild closes the root and reports it once', () => {
  for (const pump of pumps) {
    for (const way of ['damage', 'lose']) {
      const app = start({ pump });
      const component = app.mount();
      finish(app);
      const { ranIn } = component;
      app.lane[way] = 2;
      app.commit(() => app.add());
      finish(app);
      assert.equal(app.lane.sim.alive, false);
      assert.deepEqual(app.closes.map(({ rejection }) => rejection.error_code), [C.ERR_TRUNCATED]);
      // The bridge already knows of a failure on this side, so nothing measures.
      if (way === 'lose') assert.equal(component.ranIn, ranIn);
      // It also comes with its error.
      assert.equal(app.closes[0].rejection.cause?.message, way === 'lose' ? 'no room for the commit' : undefined);
      app.lane.log.length = 0;
      app.commit(() => app.add());
      app.drain();
      assert.deepEqual(app.lane.log, []);
    }
  }
});

test('a commit that was not sent is not blamed for a later rejection', () => {
  const app = new BridgeApp();
  app.lane.lose = 1;
  app.commit(() => app.add());
  // The rebuild's first commit has the same sequence. It is sent, but arrives damaged.
  app.lane.damage = 1;
  finish(app);
  assert.deepEqual(app.closes.map(({ rejection }) => rejection), [{ error_code: C.ERR_TRUNCATED }]);
});

test('a failure after the first new frame starts another recovery', () => {
  const app = start();
  for (const epoch of ['2/1', '3/1', '4/1']) {
    reject(app);
    finish(app);
    assert.equal(app.lane.lastFrame, epoch);
  }
  assert.deepEqual(app.closes, []);
});

test('an empty tree still commits and presents', () => {
  const app = start();
  app.commit(() => app.remove());
  finish(app);
  app.lane.damage = 1;
  app.commit();
  finish(app);
  assert.equal(app.lane.lastFrame, '2/1');
  assert.deepEqual(app.lane.sim.root_children, []);
});

test('a rebuild over the operation limit goes out whole before anything measures', () => {
  const app = start();
  app.mount();
  app.commit(() => addMany(app));
  finish(app);
  app.lane.damage = 1;
  app.commit();
  app.runTasks();
  app.lane.runHost();
  app.lane.deliverAll();
  app.lane.log.length = 0;
  finish(app);
  const sent = app.lane.log.filter(name => name !== 'chunk');
  assert.deepEqual(sent, ['resync', 'bind', 'bind', 'measure', 'bind', 'present']);
});

test('components measure once when they mount', () => {
  const app = new BridgeApp();
  app.mount();
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'measure', 'bind', 'chunk', 'present']);
});

test('components measure again after a rebuild, and only then is a frame asked for', () => {
  const app = start();
  const views = [app.mount(), app.mount()];
  finish(app);
  reject(app);
  assert.equal(app.tasks.length, 1);
  app.runTask();
  // One turn did it all. Both updates share one commit.
  assert.deepEqual(app.lane.log, ['resync', 'bind', 'chunk', 'measure', 'measure', 'bind', 'chunk', 'present']);
  assert.deepEqual(views.map(view => view.size), ['2/1', '2/1']);
  finish(app);
});

test('a component that throws while measuring does not stop the others or the frame', () => {
  const app = start();
  app.mount();
  let fail = false;
  app.bridge.registerMeasuring(() => { if (fail) throw new Error('measuring failed'); });
  const after = app.mount();
  finish(app);
  fail = true;
  reject(app);
  finish(app);
  assert.equal(after.size, '2/1');
  assert.deepEqual(app.errors.map(error => error.message), ['measuring failed']);
  // One that throws at once is React's to handle, and is not kept.
  assert.throws(() => app.bridge.registerMeasuring(() => { throw new Error('at once'); }), /at once/);
  reject(app);
  finish(app);
  assert.equal(app.errors.length, 2);
});

test('an error out of flushSync does not stop the frame, or let it out early', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  reject(app);
  // React 18 throws here when another root fails to render, and leaves this one for later.
  let failures = 2;
  const { flushSync } = app;
  app.flushSync = work => {
    if (failures === 0) return flushSync.call(app, work);
    work();
    throw new Error(`other root ${failures--} failed`);
  };
  finish(app);
  assert.equal(view.size, '2/1');
  assert.deepEqual(app.errors.map(error => error.message), ['other root 2 failed', 'other root 1 failed']);
  assert.equal(count(app.lane.log, 'present'), 1);
});

test('a component unmounted by another one while measuring is skipped', () => {
  const app = start();
  let runs = 0;
  let unregister;
  let unmount = false;
  app.bridge.registerMeasuring(() => { if (unmount) unregister(); });
  unregister = app.bridge.registerMeasuring(() => { runs++; });
  unmount = true;
  reject(app);
  finish(app);
  assert.equal(runs, 1);
});

test('a component that closes the root while measuring is not kept', () => {
  const app = start();
  const unregister = app.bridge.registerMeasuring(() => app.bridge.close());
  assert.equal(app.bridge.measuring.size, 0);
  unregister();
  finish(app);
});

// ---- New sizes and fonts.

/** A size change that JavaScript has read, with an empty log before the bridge acts on it. */
function resize(app) {
  app.lane.resize();
  app.lane.deliverAll();
  app.lane.log.length = 0;
}

test('the application draws for a new size, then components measure, then a frame is asked for', () => {
  const app = start();
  const views = [app.mount(), app.mount()];
  finish(app);
  resize(app);
  assert.equal(app.tasks.length, 1);
  app.runTask();
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'measure', 'measure', 'bind', 'chunk', 'present']);
  assert.deepEqual(views.map(view => view.size), ['1/2', '1/2']);
  finish(app);
});

test('a new size that changes nothing still gets a frame', () => {
  for (const measures of [false, true]) {
    const app = start();
    // The application does not draw for it, and what is measured stays the same.
    app.bridge.options.onResize = ({ width_milli }) => { app.width = app.drawnWidth = width_milli; };
    const [{ node }] = app.views;
    if (measures) app.bridge.registerMeasuring(() => { app.bridge.measure(node); });
    finish(app);
    resize(app);
    finish(app);
    assert.deepEqual(app.lane.log, measures ? ['measure', 'present'] : ['present']);
    assert.equal(last(app.lane.presents).resize_epoch, '2');
  }
});

test('a font change measures again at the same size', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  const { width } = app;
  app.lane.changeFont();
  finish(app);
  assert.equal(view.size, '1/2');
  assert.equal(app.width, width);
});

test('while a size settles, only the last one after it counts', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  resize(app);
  for (let i = 0; i < 5; i++) app.lane.resize();
  app.lane.presents.length = 0;
  finish(app);
  assert.equal(view.size, '1/3');
  assert.deepEqual(app.lane.presents.map(({ resize_epoch }) => resize_epoch), ['2', '3']);
});

test('a size that comes before the first commit waits for it', () => {
  const app = new BridgeApp();
  resize(app);
  app.bridge.options.onResize = ({ width_milli }) => { app.width = app.drawnWidth = width_milli; };
  app.runTasks();
  assert.deepEqual([app.lane.log, app.errors], [[], []]);
  app.commit(() => app.add());
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  assert.equal(app.lane.presents[0].resize_epoch, '2');
});

test('a size inside a commit waits for the end of that commit', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  app.begin();
  resize(app);
  app.runTasks();
  assert.deepEqual(app.lane.log, []);
  app.end();
  finish(app);
  assert.equal(view.size, '1/2');
});

test('a size and a rejection share one round of measuring', () => {
  for (const sizeFirst of [true, false]) {
    const app = start();
    const view = app.mount();
    finish(app);
    if (sizeFirst) app.lane.resize();
    reject(app);
    if (!sizeFirst) resize(app);
    app.runTasks();
    // The rebuild goes out as it was. The application draws for the new size after it.
    assert.deepEqual(app.lane.log, ['resync', 'bind', 'chunk', 'bind', 'chunk', 'measure', 'bind', 'chunk', 'present']);
    assert.equal(view.size, '2/2');
    finish(app);
  }
});

test('a size that comes while components measure makes them all measure again', () => {
  const app = start({ pump: 'measuring' });
  const views = [app.mount(), app.mount()];
  finish(app);
  reject(app);
  app.lane.resize(); // Blood takes it at once, but JavaScript reads it while it measures.
  app.lane.presents.length = 0;
  finish(app);
  assert.deepEqual(views.map(view => view.size), ['2/2', '2/2']);
  assert.deepEqual(app.lane.presents.map(({ resize_epoch }) => resize_epoch), ['2']);
  // The second one waits for the application, instead of being refused.
  assert.equal(app.lane.measurements.length, 5);
  // It also waits if the bridge hears that the epoch has failed.
  resize(app);
  app.lane.damage = 1;
  app.commit(() => app.add());
  app.runTask();
  assert.equal(app.lane.measurements.length, 6);
  finish(app);
  assert.deepEqual(views.map(view => view.size), ['3/3', '3/3']);
});

test('a component that mounts between a size and the application measures after both', () => {
  const app = start();
  finish(app);
  resize(app);
  const view = app.mount();
  assert.equal(view.size, 'none');
  assert.deepEqual(app.lane.measurements.map(({ status }) => status), [C.MEASURE_STATUS_CLOSED]);
  finish(app);
  assert.equal(view.size, '1/2');
  assert.deepEqual(app.lane.presents.map(({ resize_epoch }) => resize_epoch), ['1', '2']);
  // One that mounts for a size can measure at once.
  const { onResize } = app.bridge.options;
  app.bridge.options.onResize = size => { onResize(size); app.mount(); };
  resize(app);
  app.lane.measurements.length = 0;
  app.runTask();
  assert.equal(app.lane.measurements[0].status, C.MEASURE_STATUS_OK);
  finish(app);
});

test('no component measures when the commit for a new size is lost', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  resize(app);
  app.lane.lose = 1;
  app.runTask();
  assert.deepEqual(app.lane.log, ['bind', 'abort']);
  finish(app);
  assert.equal(view.size, '2/2');
});

test('components measure again after typed text goes back', () => {
  for (const layoutChanges of [false, true]) {
    const app = start();
    app.commit(() => app.add(C.NODE_KIND_INPUT, 'a'));
    finish(app);
    app.lane.type('b');
    const view = app.mount();
    assert.equal(view.text, 'ba');
    app.lane.deliverAll();
    app.edit(answers.refuse);
    if (layoutChanges) resize(app);
    app.lane.log.length = 0;
    app.runTask();
    assert.equal(view.text, 'a');
    // The text goes back before they measure.
    assert.equal(app.lane.log.indexOf('measure') > app.lane.log.indexOf('chunk'), true);
    finish(app);
  }
});

test('an error in onResize does not stop the components or the frame', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  const { onResize } = app.bridge.options;
  app.bridge.options.onResize = size => { onResize(size); throw new Error('onResize failed'); };
  resize(app);
  finish(app);
  assert.equal(view.size, '1/2');
  assert.deepEqual(app.errors.map(error => error.message), ['onResize failed']);
});

test('a closed root hears of no size', () => {
  for (const [when, sent] of [['before it is read', []], ['before the bridge acts', []], ['in onResize', ['close']]]) {
    const app = start();
    const view = app.mount();
    finish(app);
    let calls = 0;
    let flushes = 0;
    const { flushSync } = app.bridge.options;
    app.bridge.options.flushSync = work => { flushes++; flushSync(work); };
    app.bridge.options.onResize = () => { calls++; app.bridge.close(); };
    app.lane.resize();
    if (when === 'before it is read') app.bridge.close();
    app.lane.deliverAll();
    if (when === 'before the bridge acts') app.bridge.close();
    app.lane.log.length = 0;
    app.runTasks();
    assert.deepEqual(app.lane.log, sent);
    assert.deepEqual([calls, flushes], [sent.length, sent.length]);
    assert.equal(view.ranIn, '1/1');
  }
});

test('accepted deletes free their slots, but not in a later epoch', () => {
  const app = start();
  app.commit(() => app.remove());
  app.runTasks();
  app.lane.runHost();
  const accepted = app.lane.read();
  app.bridge.receive(accepted);
  app.lane.deliverAll();
  app.commit(() => app.add());
  assert.deepEqual(app.record.nodeId(last(app.views).node), { index: 1, gen: 2 });
  reject(app);
  finish(app);
  // The same numbers now name a slot that is in use, and another whose delete is still on its way.
  app.commit(() => app.remove());
  app.bridge.receive(accepted);
  assert.equal(app.record.slots.waiting.length, 1);
  finish(app);
});

test('events that change nothing are acknowledged without a React commit', () => {
  for (const pump of pumps) {
    const app = start({ pump });
    for (let i = 0; i < C.MAX_PENDING_EVENT_ACKS; i++) assert.ok(app.key());
    assert.ok(!app.key(), 'Blood should hold back the next event');
    if (pump === 'queued') assert.equal(app.tasks.length, 1, 'one turn answers them all');
    finish(app);
    // The first turn makes room for the event that was held back, and the second answers it.
    const turn = ['bind', 'chunk', 'present'];
    assert.deepEqual(app.lane.log, [...turn, ...turn]);
    assert.equal(app.lane.sim.event_ack_count, C.MAX_PENDING_EVENT_ACKS + 1);
  }
});

test('acknowledgments go out with a React commit that comes first', () => {
  const app = start();
  app.key();
  app.commit(() => app.add());
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
});

test('no frame is asked for while React has a synchronous update waiting', () => {
  const app = start();
  app.key();
  app.update = true;
  app.runTasks();
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  finish(app);
  assert.equal(app.lane.presents.length, 2);
});

test('acknowledgments of a failed epoch are dropped', () => {
  const app = start();
  app.lane.damage = 1;
  app.commit(() => app.add());
  app.key();
  app.lane.runHost();
  app.lane.deliverAll();
  finish(app);
  assert.equal(app.lane.sim.event_ack_count, 0);
  assert.equal(app.lane.lastFrame, '2/1');
});

// ---- Typing into a controlled input.

/** An app with an empty controlled input on screen, and an empty log. */
function startInput(options) {
  const app = new BridgeApp(options);
  app.commit(() => app.add(C.NODE_KIND_INPUT, ''));
  finish(app);
  app.lane.log.length = 0;
  return app;
}
/** The user types, and JavaScript hears of it. */
function type(app, typed) {
  assert.ok(app.lane.type(typed));
  app.lane.deliverAll();
}
const shown = app => readModel(app.lane.sim)[0][2];

test('text that a handler accepts needs only the React commit', () => {
  const app = startInput();
  type(app, 'a');
  app.edit();
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  assert.equal(shown(app), 'a');
});

test('text that a handler refuses goes back without a React commit', () => {
  const app = startInput();
  type(app, 'a');
  app.edit(answers.refuse);
  assert.deepEqual(app.lane.log, []);
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  assert.equal(shown(app), '');
});

test('text that a handler changes goes back once, with the React commit', () => {
  const app = startInput();
  type(app, 'a');
  app.edit(answers.change);
  finish(app);
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  assert.equal(shown(app), 'A');
});

test('a handler that throws leaves the text as React has it', () => {
  const app = startInput();
  type(app, 'a');
  assert.throws(() => app.edit(() => { throw new Error('handler'); }), /handler/);
  finish(app);
  assert.equal(shown(app), '');
});

test('a handler can remove its own input, also while commits stay local', () => {
  for (const failed of [false, true]) {
    const app = startInput();
    if (failed) {
      app.lane.lose = 1;
      app.commit(() => app.add());
    }
    type(app, 'a');
    app.edit((_text, value) => {
      app.commit(() => app.remove(app.views[0]));
      return value;
    });
    finish(app);
    assert.equal(app.epoch, failed ? 2n : 1n);
    assert.equal(readModel(app.lane.sim).length, failed ? 1 : 0);
  }
});

test('no handler runs when only the caret moves', () => {
  const app = startInput();
  type(app, 'hello');
  app.edit();
  finish(app);
  app.commit(() => app.set(app.views[0], '')); // As when a form is sent.
  assert.ok(app.lane.select(2)); // The host still shows the old text.
  finish(app);
  assert.equal(app.views[0].value, '');
  assert.equal(shown(app), '');

  // It is remembered all the same, for a rebuild.
  type(app, 'abc');
  app.edit();
  finish(app);
  app.lane.select(1);
  app.lane.deliverAll();
  app.edit(() => assert.fail('a handler ran'));
  app.lane.damage = 1;
  app.commit(() => app.add());
  finish(app);
  assert.equal(app.epoch, 2n);
  const [input] = app.lane.sim.nodes.values();
  assert.deepEqual([input.text, input.sel_start_utf16], ['abc', 1]);
});

test('no handler runs for an input that is gone, also while commits stay local', () => {
  for (const removeParent of [false, true]) {
    const app = new BridgeApp();
    const { record } = app;
    let parent;
    app.commit(() => {
      parent = app.add();
      const input = { node: record.createNode(C.NODE_KIND_INPUT, { value: '' }), value: '' };
      record.insertBefore(parent.node, input.node);
      app.inner = input.node;
    });
    finish(app);
    app.lane.lose = 1;
    type(app, 'a');
    app.commit(() => app.add());
    app.commit(() => (removeParent ? app.remove(parent) : record.removeChild(parent.node, app.inner)));
    const [edit] = app.lane.edits.splice(0);
    app.bridge.handleEdit(app.inner, edit, () => assert.fail('a handler ran'));
    finish(app);
    assert.equal(app.epoch, 2n);
  }
});

test('refused text does not come back in the rebuilt tree', () => {
  const app = startInput();
  type(app, 'a');
  app.lane.damage = 1;
  app.edit(answers.refuse);
  app.runTasks(); // The commit that takes the text back is lost.
  assert.deepEqual(app.lane.log, ['bind', 'chunk', 'present']);
  finish(app);
  assert.equal(app.epoch, 2n);
  assert.equal(shown(app), '');
});

test('typing that JavaScript hears of before a rejection is in the rebuilt tree', () => {
  const app = startInput();
  app.lane.damage = 1;
  app.commit(() => app.add());
  type(app, 'a');
  app.lane.runHost();
  assert.equal(app.lane.type('b'), false); // Blood takes no events until the rebuild is on screen.
  app.edit();
  finish(app);
  assert.equal(app.epoch, 2n);
  assert.equal(shown(app), 'a');
});

test('no handler runs for an edit that is too late', () => {
  const never = () => assert.fail('a handler ran');
  const old = startInput();
  old.lane.damage = 1;
  old.commit(() => old.add());
  type(old, 'a');
  old.lane.runHost();
  old.lane.deliverAll();
  old.runTasks(); // The rebuild.
  old.edit(never);
  finish(old);
  assert.equal(shown(old), '');

  const closed = startInput();
  type(closed, 'a');
  closed.bridge.close();
  closed.edit(never);
  finish(closed);
});

test('measuring always returns a result', () => {
  const app = start();
  const [shown] = app.views;
  assert.equal(app.bridge.measure(shown.node).status, C.MEASURE_STATUS_OK);
  assert.equal(app.bridge.measure(shown.node).width_milli, 120000);
  assert.deepEqual(app.lane.measurements.map(({ request_id }) => request_id), ['1', '2']);

  app.lane.log.length = 0;
  const unsent = app.record.createNode(C.NODE_KIND_VIEW, {});
  assert.deepEqual(app.bridge.measure(unsent),
    { status: C.MEASURE_STATUS_INVALID_NODE, x_milli: 0, y_milli: 0, width_milli: 0, height_milli: 0 });
  assert.equal(app.bridge.measure(app.record.root).status, C.MEASURE_STATUS_INVALID_NODE);
  assert.deepEqual(app.lane.log, []);

  // The commit it needs fails while it waits.
  app.lane.damage = 1;
  app.begin();
  const late = app.add();
  app.end(() => {
    assert.equal(app.bridge.measure(late.node).status, C.MEASURE_STATUS_CLOSED);
  });
  // The epoch is known to have failed, and then this node is not in it.
  app.lane.deliverAll();
  assert.equal(app.bridge.measure(shown.node).status, C.MEASURE_STATUS_CLOSED);
  app.commit(() => app.add());
  assert.equal(app.bridge.measure(last(app.views).node).status, C.MEASURE_STATUS_INVALID_NODE);
  finish(app);

  // Request IDs go on across epochs.
  const used = app.lane.measurements.length;
  assert.equal(app.bridge.measure(shown.node).status, C.MEASURE_STATUS_OK);
  assert.equal(app.lane.measurements[used].request_id, String(used + 1));

  // The host has closed the root, but has not said so yet.
  app.lane.closeHost();
  assert.equal(app.bridge.measure(shown.node).status, C.MEASURE_STATUS_CLOSED);
});

test('closing ends everything, for the owner and for the host', () => {
  for (const [close, reason] of [
    [app => app.bridge.close(), C.CLOSE_REASON_PROGRAMMATIC],
    [app => { app.lane.closeHost(); app.lane.deliverAll(); }, C.CLOSE_REASON_USER],
  ]) {
    for (const before of [() => {}, app => app.begin(), app => { app.add(); app.key(); }, app => reject(app)]) {
      const app = start();
      const component = app.mount();
      finish(app);
      before(app);
      const { ranIn } = component;
      close(app);
      app.lane.log.length = 0;
      if (app.open) app.end();
      app.runTasks();
      assert.equal(app.mount().ranIn, undefined);
      app.bridge.acknowledgeEvent(component.node, { structural_epoch: 1n, node_id: component.node.record.nodeId(component.node), event_seq: 9n, event_bit: 1, prevented: false });
      assert.equal(app.bridge.measure(component.node).status, C.MEASURE_STATUS_CLOSED);
      app.bridge.close();
      app.lane.closeHost();
      app.drain();
      assert.deepEqual(app.lane.log, []);
      assert.equal(component.ranIn, ranIn);
      assert.deepEqual(app.closes.map(({ close_reason }) => close_reason), [reason]);
    }
  }
});

test('an owner that closes tells the host once, after everything already sent', () => {
  for (const pump of pumps) {
    const app = start({ pump });
    app.commit(() => app.add());
    app.bridge.close(C.CLOSE_REASON_USER);
    app.bridge.close();
    finish(app);
    assert.deepEqual(app.lane.log, ['bind', 'chunk', 'close']);
    assert.equal(app.lane.sim.latest_applied_commit, 2n);
    assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_USER, rejection: null }]);
  }
});

test('the host and the owner can close at the same time', () => {
  const app = start();
  app.lane.closeHost();
  app.bridge.close();
  finish(app);
  assert.deepEqual(app.closes.map(({ close_reason }) => close_reason), [C.CLOSE_REASON_PROGRAMMATIC]);

  // The host answers inside the call.
  const direct = start({ pump: 'direct' });
  const { close } = direct.lane;
  direct.lane.close = (...args) => { direct.lane.closeHost(); direct.lane.deliverAll(); close.apply(direct.lane, args); };
  direct.bridge.close();
  finish(direct);
  assert.deepEqual(direct.closes.map(({ close_reason }) => close_reason), [C.CLOSE_REASON_USER]);
});

test('a close after a good commit does not blame an earlier rejection', () => {
  const app = start();
  reject(app);
  finish(app);
  app.lane.closeHost();
  finish(app);
  assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_USER, rejection: null }]);
});

test('the reason for a close is settled when the root closes', () => {
  const app = start();
  app.mount();
  finish(app);
  app.lane.damage = 2;
  app.commit(() => app.add());
  app.runTasks();
  app.lane.runHost();
  app.lane.deliverAll();
  app.runTasks();
  app.lane.runHost();
  app.lane.deliverAll();
  assert.equal(app.bridge.closed, true);
  assert.equal(app.bridge.measuring.size, 0);
  assert.deepEqual(app.closes, []);
  const { root_id, root_incarnation, structural_epoch } = app.bridge.identity();
  app.bridge.receive({ kind: 'accepted', root_id, root_incarnation, structural_epoch, commit_seq: 1n, acked_delete_seq: 0n });
  assert.equal(app.bridge.rejection.error_code, C.ERR_TRUNCATED);
  finish(app);
  assert.equal(app.closes[0].rejection.error_code, C.ERR_TRUNCATED);
});

test('a root with no structural epoch left closes', () => {
  const app = start();
  const max = 2n ** 64n - 1n;
  for (const owner of [app.bridge, app.record, app.lane.sim]) owner.structural_epoch = max;
  app.record.root.sealed.structural_epoch = max;
  // The size comes with the rejection, too late to draw for.
  let sizes = 0;
  app.bridge.options.onResize = () => { sizes++; };
  app.lane.resize();
  reject(app);
  finish(app);
  assert.equal(app.bridge.newSize.resize_epoch, 2n);
  assert.deepEqual([app.closes.length, sizes], [1, 0]);
  assert.deepEqual(app.lane.log, ['resync']);
  assert.deepEqual(app.errors, []);
});

test('a retired slot stays retired in the rebuilt tree', () => {
  const app = new BridgeApp();
  ageSlots(app.record, app.lane.sim, 1, C.MAX_NODE_GEN - 1);
  app.commit(() => app.add());
  assert.equal(app.record.nodeId(app.views[0].node).gen, C.MAX_NODE_GEN);
  app.commit(() => app.remove());
  finish(app);
  app.commit(() => app.add());
  reject(app);
  finish(app);
  assert.deepEqual(app.lane.sim.root_children, [{ index: 2, gen: 1 }, { index: 3, gen: 1 }]);
});

// ---- Several roots on one lane with little room.

const longText = 'x'.repeat(5 * C.MAX_CHUNK_FRAME_BYTES);
/** A commit of six chunks. */
const commitLong = app => app.commit(() => app.addText(longText));

test('a commit goes through one slot, chunk by chunk', () => {
  for (const pump of pumps) {
    const app = start({ pump, slots: 1 });
    commitLong(app);
    finish(app);
    assert.deepEqual(app.lane.log, ['bind', ...Array(6).fill('chunk'), 'present']);
    assert.equal(app.thread.waits, ['direct', 'late'].includes(pump) ? 0 : 5);
    assert.equal(readModel(app.lane.sim)[1][2], longText);
  }
});

test('a root that closes ends the wait for a slot or a measurement', () => {
  for (const pump of ['queued', 'measuring']) {
    for (const wait of [commitLong, app => assert.equal(app.bridge.measure(app.views[0].node).status, C.MEASURE_STATUS_CLOSED)]) {
      const app = start({ pump, slots: 1 });
      const other = new BridgeApp({ thread: app.thread, root_id: 2 });
      other.commit(() => other.add());
      app.thread.interruptions.push({ lane: app.lane, call: 'closeHost' });
      wait(app);
      assert.equal(app.thread.interruptions.length, 0);
      finish(app);
      other.checkDrained();
      assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_USER, rejection: null }]);
      assert.equal(other.lane.lastFrame, '1/1');
    }
  }
});

test('a new size ends a measurement that waits, and components measure again', () => {
  const app = start();
  const view = app.mount();
  finish(app);
  app.commit(() => app.add());
  app.thread.interruptions.push({ lane: app.lane, call: 'resize' });
  app.bridge.measure(view.node);
  assert.equal(last(app.lane.measurements).status, C.MEASURE_STATUS_CLOSED);
  finish(app);
  assert.equal(view.size, '1/2');
});

test('a root that fails for good does not hold up another', () => {
  for (const pump of pumps) {
    const app = start({ pump, slots: 1 });
    const other = new BridgeApp({ thread: app.thread, root_id: 2 });
    const view = other.mount();
    app.lane.damage = 2;
    app.commit(() => app.add());
    commitLong(other);
    finish(app);
    other.checkDrained();
    assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_SYSTEM_SHUTDOWN, rejection: { error_code: C.ERR_TRUNCATED } }]);
    assert.equal(view.size, '1/1');
    assert.equal(other.epoch, 1n);
  }
});

test('a root can be mounted again while the host still works on its last mount', () => {
  for (const pump of pumps) {
    const app = start({ pump, slots: 1 });
    commitLong(app);
    app.bridge.close();
    const again = new BridgeApp({ thread: app.thread, root_incarnation: 2n });
    const view = again.mount();
    finish(again);
    app.checkDrained();
    assert.equal(view.size, '1/1');
    assert.equal(app.lane.sim.latest_applied_commit, 2n);
    assert.deepEqual(app.closes.map(({ close_reason }) => close_reason), [C.CLOSE_REASON_PROGRAMMATIC]);
    assert.deepEqual(again.closes, []);
  }
});

/** What the owner of root 2 does with root 3 when root 2 closes. */
const reactions = {
  'closes it': third => third.bridge.close(),
  'draws it': third => third.commit(() => third.add()),
  'mounts it again': third => {
    third.bridge.close();
    new BridgeApp({ thread: third.thread, root_id: 3, root_incarnation: 2n }).mount();
  },
};
for (const [name, react] of Object.entries(reactions)) {
  test(`an owner that hears of a close uses another root while a third sends a commit, and ${name}`, () => {
    for (const pump of pumps) {
      for (const rebuilds of [false, true]) {
        const app = start({ pump, slots: 1 });
        const [other, third] = [2, 3].map(root_id => new BridgeApp({ thread: app.thread, root_id }));
        for (const each of [other, third]) each.commit(() => each.add());
        if (rebuilds) commitLong(app);
        finish(app);
        other.onClose = () => react(third);
        if (rebuilds) {
          app.lane.damage = 1;
          app.commit(() => app.add());
          app.lane.runHost();
          app.lane.deliverAll();
        }
        other.lane.closeHost();
        if (rebuilds) app.runTasks();
        else commitLong(app);
        assert.ok(app.lane.log.filter(entry => entry === 'chunk').length >= 6);
        finish(app);
        for (const each of app.thread.apps) each.checkDrained();
        assert.equal(app.epoch, rebuilds ? 2n : 1n);
        assert.deepEqual(app.closes, []);
        assert.equal(other.closes.length, 1);
      }
    }
  });
}

test('a new font reaches every root of the thread', () => {
  for (const pump of pumps) {
    const app = start({ pump });
    const other = new BridgeApp({ thread: app.thread, root_id: 2 });
    const views = [app.mount(), other.mount()];
    finish(app);
    app.lane.changeFont();
    finish(app);
    other.checkDrained();
    assert.deepEqual(views.map(view => view.size), ['1/2', '1/2']);
  }
});

test('a tree that does not fit the host closes the root', () => {
  const app = start({ buffer_bytes: C.MAX_CHUNK_FRAME_BYTES });
  app.lane.spoiled.add('1/2').add('2/1');
  commitLong(app);
  finish(app);
  assert.deepEqual(app.closes, [{ close_reason: C.CLOSE_REASON_SYSTEM_SHUTDOWN, rejection: { error_code: C.ERR_TRUNCATED } }]);
});

test('typing that JavaScript could not be told about has no effect', () => {
  const app = startInput({ events: 1 });
  assert.ok(app.lane.type('a'));
  assert.equal(app.lane.type('b'), false);
  assert.equal(shown(app), 'a');
  finish(app);
  assert.ok(app.lane.type('c'));
  finish(app);
  assert.equal(shown(app), 'ac');
});

test('a bridge checks the root it is given', () => {
  assert.throws(() => new RootBridge({ root_id: 0, root_incarnation: 1n }), RangeError);
  assert.throws(() => new RootBridge({ root_id: 1, root_incarnation: 0n }), RangeError);
});
