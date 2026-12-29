// Drives RootBridge from real React roots, with a queue in front of the Wire V1
// reference model. Build the package and install both adapters first. Run the file
// once in a development and once in a production NODE_ENV process.
import assert from 'node:assert/strict';
import test from 'node:test';

import { C } from '../../../scripts/wire-v1-codec.mjs';
import { RootBridge } from '../dist/packages/reconciler/src/root-bridge.js';
import { BridgeLane } from '../test/bridge-lane.mjs';
import { readTree } from '../test/record-sim.mjs';
import { openRecordRenderer } from './record-renderer.mjs';

const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';
const count = (list, value) => list.filter(item => item === value).length;

/** Drives one root. Roots with the same `thread` share its lane. */
function setup(renderer, { root_id = 1, root_incarnation = 1n, ...options }) {
  const { React, attach, change, settle, flushSync, expected } = renderer;
  const h = React.createElement;
  const lane = new BridgeLane({ root_id, root_incarnation, ...options });
  const app = { lane, closes: [], thrown: [], commits: 0, open: false, inCommit() {}, onResize() {}, onClose() {} };
  const sized = new Set(); // The components that are registered now.

  const bridge = app.bridge = lane.bridge = new RootBridge({
    root_id, root_incarnation, transport: lane, flushSync,
    schedule(work) {
      const { thread } = lane;
      thread.pending++;
      queueMicrotask(() => {
        thread.pending--;
        try {
          work();
        } catch (error) {
          (error instanceof assert.AssertionError ? thread.failed : app.thrown).push(error);
        }
      });
    },
    onResize: size => { app.onResize(size); },
    onClose: reason => {
      app.closes.push(reason);
      app.onClose();
    },
  });
  const epoch = () => bridge.structural_epoch;
  const layout = () => `${epoch()}/${bridge.resize_epoch}`; // What a measured size belongs to.

  lane.checkReady = ({ structural_epoch, resize_epoch, commit_seq }) => {
    assert.equal(app.open, false);
    assert.equal(`${structural_epoch}/${resize_epoch}`, layout());
    assert.equal(commit_seq, String(bridge.record.commit_seq));
    for (const { ranIn, asked, drawn } of sized) {
      assert.equal(ranIn, layout(), 'asked to present before a component measured again');
      assert.equal(drawn, asked, 'asked to present before React drew the new size');
    }
  };

  lane.checkMeasured = () => {
    const { sim } = lane;
    for (const { props } of sim.nodes.values()) {
      if (props?.has('width')) assert.equal(props.get('width').value, sim.viewport.width_milli, 'measured a tree for an old width');
    }
  };

  lane.checkFrame = () => {
    const { sim } = lane;
    for (const { flags, props } of sim.nodes.values()) {
      if (flags & C.NODE_FLAG_HIDDEN) continue;
      if (props?.has('size')) assert.equal(props.get('size').value, `${sim.structural_epoch}/${sim.resize_epoch}`, 'a frame shows an old layout');
      if (props?.has('width')) assert.equal(props.get('width').value, sim.viewport.width_milli, 'a frame shows an old width');
    }
  };

  const root = attach({
    record: bridge.record,
    begin() {
      app.open = true;
      app.commits++;
      bridge.beginCommit();
      app.inCommit();
    },
    commit() {
      bridge.endCommit();
      app.open = false;
    },
  });

  /** A view that shows the structural and resize epoch it was last measured in. */
  function Sized({ id, children }) {
    const ref = React.useRef(null);
    const me = React.useRef({}).current;
    const [size, setSize] = React.useState('none');
    React.useLayoutEffect(() => { me.drawn = size; });
    React.useLayoutEffect(() => {
      Object.assign(me, { asked: size });
      sized.add(me);
      const unregister = bridge.registerMeasuring(() => {
        me.ranIn = layout();
        if (bridge.measure(ref.current).status !== C.MEASURE_STATUS_OK) return;
        me.asked = layout();
        setSize(me.asked);
      });
      return () => { sized.delete(me); unregister(); };
    }, []);
    return h('view', { ref, id, size }, children);
  }
  const drawnSized = (id, size, ...children) => h('view', { key: id, id, size: typeof size === 'string' ? size : `${size}/1` }, ...children);

  const deliver = () => {
    lane.runHost();
    lane.deliverAll();
    // A key event that had to wait. Its handler sets no state.
    for (const { ack } of lane.keys.splice(0)) bridge.acknowledgeEvent(bridge.record.root.first, ack);
  };
  /** The user types into the input that is the root's first child, and its handler runs. */
  function type(typed) {
    deliver();
    assert.ok(lane.type(typed));
    hear();
  }
  /** The bridge gets what the host said of that input. */
  function hear() {
    lane.deliverAll();
    const node = bridge.record.root.first;
    for (const edit of lane.edits.splice(0)) bridge.handleEdit(node, edit, () => change(node, edit.text));
  }
  async function finish() {
    do {
      await settle();
      deliver();
      await null;
    } while (lane.thread.pending > 0 || lane.thread.lanes.some(each => each.queue.length > 0 || each.hasMessage));
    await settle();
  }
  /** What has to hold once everything is quiet. `element` uses host elements only. */
  async function check(element, containers) {
    await finish();
    assert.deepEqual(app.closes, []);
    assert.deepEqual(readTree(lane.sim, { hidden: false }), expected(element, containers));
    assert.equal(lane.lastFrame, `${epoch()}/${bridge.record.commit_seq}`);
  }
  /** Makes the commit of `change` fail, without telling JavaScript yet. */
  function spoil(change) {
    lane.damage = 1;
    change();
    assert.equal(lane.damage, 0, 'React had nothing to commit');
  }
  return Object.assign(app, { root, h, Sized, drawnSized, sized, deliver, type, hear, finish, check, spoil, epoch, record: bridge.record });
}

/** Mounts another root of the same React, and returns what makes it fail to render. */
function fragileRoot({ React, h, createRoot, flushSync }, name) {
  let setBroken;
  function Fragile() {
    const [broken, set] = React.useState(false);
    setBroken = set;
    if (broken) throw new Error(`${name} failed`);
    return h('view');
  }
  flushSync(() => createRoot().render(h(Fragile)));
  return () => setBroken(true);
}

for (const directory of ['react18', 'react19']) {
  function scenario(name, run, pumps = ['queued', 'measuring', 'direct', 'late'], room = {}) {
    for (const pump of pumps) {
      test(`${directory} ${mode}: ${name} (${pump})`, async t => {
        t.mock.method(console, 'error', () => {});
        const renderer = openRecordRenderer(directory);
        assert.equal(`react${renderer.major}`, directory);
        const app = setup(renderer, { pump, ...room });
        const others = [];
        /** Another root on the same thread. */
        const open = root => {
          const other = setup(renderer, { thread: app.lane.thread, ...root });
          others.push(other);
          return other;
        };
        await run({ ...renderer, ...app, app, pump, open });
        if (!app.failsOnPurpose) assert.deepEqual([...renderer.errors, ...[app, ...others].flatMap(({ thrown }) => thrown)], []);
        app.lane.thread.checkDrained();
        // React also takes the errors of effects.
        for (const { error } of renderer.errors) if (error instanceof assert.AssertionError) throw error;
      });
    }
  }

  // ---- When the rejection arrives.

  scenario('a rejection during a commit', async ({ app, h, root, lane, deliver, check, spoil, Sized, drawnSized, epoch }) => {
    root.renderSync(h(Sized, { id: 'a' }));
    await check(drawnSized('a', 1));
    spoil(() => root.renderSync([h(Sized, { key: 1, id: 'a' }), 'lost']));
    app.inCommit = () => { app.inCommit = () => {}; deliver(); };
    root.renderSync([h(Sized, { key: 1, id: 'a' }), 'second']);
    await check([drawnSized('a', 2), 'second']);
    assert.equal(epoch(), 2n);
    assert.equal(count(lane.log, 'resync'), 1);
  });

  scenario('a rejection in a layout effect', async ({ React, h, root, lane, deliver, check, spoil, bridge, epoch }) => {
    const seen = [];
    function Effect({ tone }) {
      const ref = React.useRef(null);
      const [note, setNote] = React.useState('none');
      React.useLayoutEffect(() => {
        seen.push(bridge.measure(ref.current).status);
        deliver();
        seen.push(bridge.measure(ref.current).status);
        assert.equal(count(lane.log, 'resync'), 0);
        setNote(tone);
      }, [tone]);
      return h('view', { ref, note });
    }
    spoil(() => root.renderSync(h(Effect, { tone: 'x' })));
    assert.deepEqual(seen, [C.MEASURE_STATUS_CLOSED, C.MEASURE_STATUS_CLOSED]);
    // The update that the effect made is in the rebuilt tree.
    await check(h('view', { note: 'x' }));
    assert.equal(epoch(), 2n);
  });

  scenario('a rejection after a commit with only passive effects', async ({ React, major, app, h, root, lane, settle, deliver, check, spoil, epoch }) => {
    let setCount;
    let ran;
    const view = h('view', null, 'counter'); // The same element each time, so no host update.
    function Counter() {
      const [value, set] = React.useState(0);
      setCount = set;
      React.useEffect(() => { ran = value; }, [value]);
      return view;
    }
    root.renderSync([h(Counter, { key: 1 }), 'old']);
    await check([view, 'old']);
    spoil(() => root.renderSync([h(Counter, { key: 1 }), 'new']));
    const commits = app.commits;
    setCount(1);
    await settle();
    assert.equal(ran, 1);
    // React 19 does not call prepareForCommit or resetAfterCommit for such a commit.
    assert.equal(app.commits - commits, major === 18 ? 1 : 0);
    const before = app.commits;
    deliver();
    await null;
    assert.equal(count(lane.log, 'resync'), 1);
    assert.equal(app.commits, before);
    await check([view, 'new']);
    assert.equal(epoch(), 2n);
  });

  scenario('a rejection with an update waiting', async ({ React, app, h, root, lane, deliver, check, spoil }) => {
    root.renderSync(h('view', { tone: 'old' }));
    await check(h('view', { tone: 'old' }));
    for (const update of [work => work(), work => React.startTransition(work)]) {
      spoil(() => root.renderSync(h('view', { tone: 'spoiled' })));
      const resyncs = count(lane.log, 'resync');
      update(() => root.render(h('view', { tone: 'new' }, 'child')));
      const { commits } = app;
      deliver();
      await null;
      await null;
      // The rebuild did not wait for that update, and did not hurry it.
      assert.equal(count(lane.log, 'resync'), resyncs + 1);
      assert.equal(app.commits, commits);
      assert.equal(lane.queue.at(-1)?.kind, lane.pump === 'direct' ? undefined : 'present');
      await check(h('view', { tone: 'new' }, 'child'));
    }
  }, ['queued', 'measuring']);

  scenario('a rejection of the first mount', async ({ h, root, check, spoil, Sized, drawnSized, epoch }) => {
    spoil(() => root.renderSync(h(Sized, { id: 'a' }, 'text')));
    await check(drawnSized('a', 2, 'text'));
    assert.equal(epoch(), 2n);
  });

  scenario('a rejection of an empty tree', async ({ h, root, lane, check, spoil, epoch }) => {
    root.renderSync(h('view'));
    await check(h('view'));
    spoil(() => root.renderSync(null));
    await check(null);
    assert.equal(epoch(), 2n);
    assert.equal(lane.lastFrame, '2/1');
  });

  scenario('a commit that cannot be sent', async ({ h, root, lane, check, Sized, drawnSized, epoch }) => {
    root.renderSync(h(Sized, { id: 'a' }));
    await check(drawnSized('a', 1));
    lane.lose = 1;
    root.renderSync([h(Sized, { key: 1, id: 'a' }), 'more']);
    root.renderSync([h(Sized, { key: 1, id: 'a' }), 'and more']);
    await check([drawnSized('a', 2), 'and more']);
    assert.equal(epoch(), 2n);
    assert.equal(count(lane.log, 'abort'), 1);
  });

  scenario('rejections in two epochs in a row', async ({ h, root, check, spoil, Sized, drawnSized, epoch }) => {
    root.renderSync(h(Sized, { id: 'a' }));
    for (const next of [2n, 3n, 4n]) {
      spoil(() => root.renderSync([h(Sized, { key: 1, id: 'a' }), `text ${next}`]));
      await check([drawnSized('a', next), `text ${next}`]);
      assert.equal(epoch(), next);
    }
  });

  for (const step of ['tree', 'corrective commit']) {
    scenario(`a rebuild whose ${step} is rejected closes the root`, async context => {
      const { app, h, root, lane, spoil, deliver, finish, check, Sized, drawnSized, closes, bridge, record } = context;
      root.renderSync(h(Sized, { id: 'a' }));
      await check(drawnSized('a', 1));
      spoil(() => root.renderSync([h(Sized, { key: 1, id: 'a' }), 'lost']));
      if (step === 'tree') lane.damage = 2;
      else {
        // The rebuild itself arrives. The commit with the new size does not.
        app.inCommit = () => { app.inCommit = () => {}; lane.damage = 1; };
      }
      await finish();
      assert.equal(lane.sim.alive, false);
      assert.deepEqual(closes, [{ close_reason: C.CLOSE_REASON_SYSTEM_SHUTDOWN, rejection: { error_code: C.ERR_TRUNCATED } }]);
      // React goes on, and nothing of it reaches the host.
      const sent = lane.log.length;
      root.renderSync([h(Sized, { key: 1, id: 'a' }), 'later']);
      root.renderSync(null);
      deliver();
      await finish();
      assert.equal(lane.log.length, sent);
      assert.equal(bridge.measure(record.root).status, C.MEASURE_STATUS_CLOSED);
      assert.equal(closes.length, 1);
    });
  }

  // ---- What the rebuild has to bring back.

  scenario('Suspense hidden content and a portal', async context => {
    const { React, h, createPortal, root, lane, record, check, spoil, Sized, drawnSized, sized } = context;
    const container = record.createPortalContainer();
    const never = new Promise(() => {});
    const Wait = ({ ready }) => { if (!ready) throw never; return null; };
    const view = (ready, text) => [
      h(React.Suspense, { key: 1, fallback: 'loading' }, h(Sized, { id: 'kept' }, 'inside'), h(Wait, { ready })),
      h('view', { key: 2 }, text, createPortal(h(Sized, { id: 'overlay' }), container)),
    ];
    const shown = (kept, overlay, text) => [
      kept ? drawnSized('kept', kept, 'inside') : 'loading',
      h('view', { key: 2 }, text, createPortal(drawnSized('overlay', overlay), container)),
    ];
    root.renderSync(view(true, 'one'));
    await check(shown(1, 1, 'one'), [container]);
    assert.equal(sized.size, 2);

    spoil(() => root.renderSync(view(false, 'two')));
    // Both versions clean up the layout effects of what they hide, so it is not measured.
    assert.equal(sized.size, 1);
    await check(shown(null, 2, 'two'), [container]);
    const hidden = lane.sim.nodes.get(lane.sim.root_children[0].index);
    assert.ok(hidden.flags & C.NODE_FLAG_HIDDEN);
    assert.equal(hidden.props.get('size').value, '1/1');

    // Showing it again runs them again, before the frame that shows it.
    root.renderSync(view(true, 'three'));
    assert.equal(sized.size, 2);
    await check(shown(2, 2, 'three'), [container]);

    // The same when the commit that shows it is the one that fails.
    root.renderSync(view(false, 'four'));
    spoil(() => root.renderSync(view(true, 'five')));
    await check(shown(3, 3, 'five'), [container]);
  });

  scenario('a render that throws while components measure again', async ({ React, app, major, h, root, check, spoil, finish, bridge, errors }) => {
    app.failsOnPurpose = true;
    function Fragile() {
      const [broken, setBroken] = React.useState(false);
      React.useLayoutEffect(() => bridge.registerMeasuring(() => { if (bridge.structural_epoch > 1n) setBroken(true); }), []);
      if (broken) throw new Error('render failed');
      return h('view');
    }
    root.renderSync(h(Fragile));
    await check(h('view'));
    spoil(() => root.renderSync([h(Fragile, { key: 1 }), 'text']));
    await finish();
    // Without a boundary React unmounts the root. The empty tree still appears.
    await check(null);
    // React 18 throws out of flushSync. React 19 tells the root.
    assert.deepEqual(app.thrown.map(error => error.message), major === 18 ? ['render failed'] : []);
    assert.deepEqual(errors.filter(({ kind }) => kind === 'onUncaughtError').length, major === 18 ? 0 : 1);
  });

  scenario('an error boundary while components measure again', async ({ React, app, h, root, check, spoil, bridge, errors }) => {
    app.failsOnPurpose = true;
    class Boundary extends React.Component {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? 'failed' : this.props.children; }
    }
    function Fragile() {
      const [broken, setBroken] = React.useState(false);
      React.useLayoutEffect(() => bridge.registerMeasuring(() => { if (bridge.structural_epoch > 1n) setBroken(true); }), []);
      if (broken) throw new Error('render failed');
      return h('view');
    }
    root.renderSync(h(Boundary, null, h(Fragile)));
    await check(h('view'));
    spoil(() => root.renderSync([h(Boundary, { key: 1 }, h(Fragile)), 'text']));
    await check(['failed', 'text']);
    assert.deepEqual(app.thrown, []);
    assert.deepEqual(errors.filter(({ kind }) => kind === 'onUncaughtError'), []);
  });

  scenario('another root that fails while this one measures again', async context => {
    const { app, major, h, root, discreteUpdates, deliver, check, spoil, Sized, drawnSized, errors } = context;
    app.failsOnPurpose = true;
    const fails = ['b', 'c'].map(name => fragileRoot(context, name));
    root.renderSync(h(Sized, { id: 'a' }));
    await check(drawnSized('a', 1));
    spoil(() => root.renderSync([h(Sized, { key: 1, id: 'a' }), 'text']));
    deliver();
    // React has this work first. React 18 stops at each error and leaves the rest for later.
    for (const fail of fails) discreteUpdates(fail);
    // The driver checks that no frame is asked for before this root has drawn its new size.
    await check([drawnSized('a', 2), 'text']);
    const thrown = major === 18 ? app.thrown : errors.map(({ error }) => error);
    assert.deepEqual(thrown.map(error => error.message), ['b failed', 'c failed']);
    if (major === 19) assert.deepEqual(app.thrown, []);
  });

  // ---- New sizes and fonts.

  /** Draws the width of the window, which it hears of from the bridge. */
  function openWindow({ React, h, app }) {
    return function Window({ children }) {
      const [width, setWidth] = React.useState(800_000);
      React.useLayoutEffect(() => { app.onResize = size => setWidth(size.width_milli); }, []);
      return h('view', { width }, children);
    };
  }

  scenario('new sizes, one by one and in a drag', async context => {
    const { h, root, lane, deliver, check, finish, Sized, drawnSized } = context;
    const Window = openWindow(context);
    root.renderSync(h(Window, null, h(Sized, { id: 'a' }), h(Sized, { id: 'b' })));
    const shown = layout => h('view', { width: lane.width }, drawnSized('a', layout), drawnSized('b', layout));
    await check(shown('1/1'));
    lane.resize();
    await check(shown('1/2'));
    lane.changeFont();
    await check(shown('1/3'));
    // The user keeps dragging while each size settles.
    const frames = lane.presents.length;
    for (let i = 0; i < 20; i++) {
      lane.resize();
      deliver();
      await null;
    }
    await finish();
    assert.ok(lane.presents.length > frames + 5, 'no frames during the drag');
    await check(shown(`1/${lane.sim.resize_epoch}`));
  });

  scenario('a new size during a commit and in a layout effect', async context => {
    const { React, app, h, root, lane, deliver, check, Sized, drawnSized } = context;
    const Window = openWindow(context);
    const resize = () => { lane.resize(); deliver(); };
    function Effect({ tone }) {
      React.useLayoutEffect(() => { if (tone === 'effect') resize(); }, [tone]);
      return h('view', { tone });
    }
    const view = tone => h(Window, null, h(Sized, { id: 'a' }), h(Effect, { tone }));
    const shown = (layout, tone) => h('view', { width: lane.width }, drawnSized('a', layout), h('view', { tone }));
    root.renderSync(view('old'));
    await check(shown('1/1', 'old'));
    app.inCommit = () => { app.inCommit = () => {}; resize(); };
    root.renderSync(view('new'));
    await check(shown('1/2', 'new'));
    root.renderSync(view('effect'));
    await check(shown('1/3', 'effect'));
  });

  scenario('a new size before, during and after a rebuild', async context => {
    const { app, h, root, lane, deliver, check, finish, spoil, Sized, drawnSized } = context;
    const Window = openWindow(context);
    const view = tone => h(Window, null, h(Sized, { key: 1, id: 'a' }), h('view', { key: 2, tone }));
    const shown = (layout, tone) => h('view', { width: lane.width }, drawnSized('a', layout), h('view', { tone }));
    root.renderSync(view('start'));
    await check(shown('1/1', 'start'));

    spoil(() => root.renderSync(view('before')));
    lane.resize();
    await check(shown('2/2', 'before'));

    spoil(() => root.renderSync(view('during')));
    // The first commit after the rebuild is the one that the components cause.
    app.inCommit = () => { app.inCommit = () => {}; lane.resize(); };
    await finish();
    await check(shown('3/3', 'during'));

    spoil(() => root.renderSync(view('after')));
    deliver();
    await null;
    lane.resize();
    await check(shown('4/4', 'after'));
  });

  scenario('a new size while Suspense hides a component', async context => {
    const { React, h, root, lane, check, Sized, drawnSized } = context;
    const Window = openWindow(context);
    const never = new Promise(() => {});
    const Wait = ({ ready }) => { if (!ready) throw never; return null; };
    const view = ready => h(Window, null, h(React.Suspense, { fallback: 'loading' }, h(Sized, { id: 'a' }), h(Wait, { ready })));
    const shown = content => h('view', { width: lane.width }, content);
    root.renderSync(view(true));
    await check(shown(drawnSized('a', '1/1')));
    root.renderSync(view(false));
    await check(shown('loading'));
    const measured = lane.measurements.length;
    lane.resize();
    await check(shown('loading'));
    assert.equal(lane.measurements.length, measured, 'measured a hidden component');
    // It measures in the commit that shows it, so no frame has its old size.
    root.renderSync(view(true));
    await check(shown(drawnSized('a', '1/2')));
  });

  scenario('a component that mounts while a new size is on its way', async context => {
    const { app, h, root, lane, deliver, check, Sized, drawnSized } = context;
    const Window = openWindow(context);
    const view = more => h(Window, null, more && h(Sized, { id: 'a' }));
    root.renderSync(view(false));
    await check(h('view', { width: lane.width }));
    // JavaScript hears of it in the commit that mounts the component. That is before the application does.
    lane.resize();
    app.inCommit = () => { app.inCommit = () => {}; deliver(); };
    root.renderSync(view(true));
    await check(h('view', { width: lane.width }, drawnSized('a', '1/2')));
  });

  scenario('another size while the application mounts a component for the last one', async context => {
    const { React, app, h, root, lane, check, Sized, drawnSized } = context;
    function Window() {
      const [width, setWidth] = React.useState(800_000);
      React.useLayoutEffect(() => { app.onResize = size => setWidth(size.width_milli); }, []);
      return h('view', { width }, width > 800_000 && [h(Sized, { key: 'a', id: 'a' }), h(Sized, { key: 'b', id: 'b' })]);
    }
    root.renderSync(h(Window));
    await check(h('view', { width: lane.width }));
    lane.resize();
    lane.deliverAll();
    lane.resize();
    await check(h('view', { width: lane.width }, drawnSized('a', '1/3'), drawnSized('b', '1/3')));
  });

  scenario('a new size that nothing depends on', async ({ app, h, root, lane, check }) => {
    root.renderSync(h('view'));
    await check(h('view'));
    const { commits } = app;
    lane.log.length = 0;
    lane.resize();
    await check(h('view'));
    assert.deepEqual(lane.log, ['present']);
    assert.equal(app.commits, commits);
  });

  // ---- Several roots, and one transfer slot for all of them.

  const roomy = 'x'.repeat(200_000); // Takes four chunks.
  const few = (name, run) => scenario(name, run, undefined, { slots: 1, events: 1 });

  few('two roots, of which one fails', async ({ h, app, open }) => {
    const other = open({ root_id: 2 });
    const draw = ({ root, Sized }, text) => root.renderSync([h(Sized, { key: 1, id: 'a' }), h('view', { key: 2 }, text)]);
    const shown = ({ check, drawnSized }, layout, text) => check([drawnSized('a', layout), h('view', { key: 2 }, text)]);
    draw(app, 'one');
    draw(other, roomy);
    await shown(app, '1/1', 'one');
    await shown(other, '1/1', roomy);
    for (const [failed, fine, layout] of [[app, other, '2/1'], [other, app, '2/1']]) {
      const epoch = fine.epoch();
      failed.spoil(() => draw(failed, roomy));
      draw(fine, 'two');
      draw(failed, 'three');
      await shown(failed, layout, 'three');
      await shown(fine, `${epoch}/1`, 'two');
    }
  });

  few('a component that draws another root when it measures', async context => {
    const { React, h, app, root, check, spoil, open, lane } = context;
    const other = open({ root_id: 2 });
    let setLabel;
    function Label() {
      const [label, set] = React.useState('none');
      setLabel = set;
      return h('view', { label });
    }
    function Tooltip() {
      const ref = React.useRef(null);
      React.useLayoutEffect(() => app.bridge.registerMeasuring(() => {
        const { status } = app.bridge.measure(ref.current);
        if (status === C.MEASURE_STATUS_OK) setLabel(`${app.bridge.structural_epoch}/${app.bridge.resize_epoch}`);
      }), []);
      return h('view', { ref });
    }
    const view = text => [h(Tooltip, { key: 1 }), h('view', { key: 2 }, text)];
    const shown = async (label, text) => {
      await check([h('view', { key: 1 }), h('view', { key: 2 }, text)]);
      await other.check(h('view', { label }));
    };
    other.root.renderSync(h(Label));
    root.renderSync(view('one'));
    await shown('1/1', 'one');
    lane.resize();
    await shown('1/2', 'one');
    spoil(() => root.renderSync(view(roomy)));
    await shown('2/2', roomy);
    assert.equal(other.epoch(), 1n);
  });

  few('a new font on two roots', async ({ h, root, lane, spoil, check, open, Sized, drawnSized }) => {
    const other = open({ root_id: 2 });
    root.renderSync(h(Sized, { id: 'a' }));
    other.root.renderSync(h(other.Sized, { id: 'b' }));
    lane.changeFont();
    await check(drawnSized('a', '1/2'));
    await other.check(drawnSized('b', '1/2'));
    spoil(() => root.renderSync(h(Sized, { id: 'c' })));
    lane.changeFont();
    await check(drawnSized('c', '2/3'));
    await other.check(drawnSized('b', '1/3'));
  });

  few('a root that is mounted again', async ({ h, root, lane, bridge, closes, check, open, Sized, drawnSized }) => {
    root.renderSync(h(Sized, { id: 'old' }, roomy));
    await check(drawnSized('old', 1, roomy));
    root.renderSync(h(Sized, { id: 'old' }, 'last'));
    root.renderSync(null);
    bridge.close();
    const again = open({ root_incarnation: 2n });
    again.root.renderSync(h(again.Sized, { id: 'new' }, roomy));
    await again.check(drawnSized('new', 1, roomy));
    assert.equal(lane.sim.alive, false);
    assert.deepEqual(lane.sim.root_children, []);
    assert.equal(closes.length, 1);
  });

  few('a root that the host closes while a commit waits for a slot', async ({ h, root, lane, closes, finish, open, pump }) => {
    const other = open({ root_id: 2 });
    other.root.renderSync(h('view', null, 'before'));
    lane.thread.interruptions.push({ lane, call: 'closeHost' });
    root.renderSync(h('view', null, roomy));
    const unused = lane.thread.interruptions.pop();
    assert.equal(!unused, ['queued', 'measuring'].includes(pump)); // The other modes never wait.
    if (unused) lane.closeHost();
    other.root.renderSync(h('view', null, roomy));
    await finish();
    await other.check(h('view', null, roomy));
    assert.deepEqual(closes, [{ close_reason: C.CLOSE_REASON_USER, rejection: null }]);
  });

  for (const rebuilds of [false, true]) {
    few(`an owner that draws and closes other roots when one closes during a ${rebuilds ? 'rebuild' : 'commit'}`, async context => {
      const { h, app, root, lane, deliver, check, spoil, open, epoch } = context;
      const [other, third, fourth] = [2, 3, 4].map(root_id => open({ root_id }));
      for (const each of [other, third, fourth]) each.root.renderSync(h('view'));
      root.renderSync(h('view', null, roomy));
      await check(h('view', null, roomy));
      other.onClose = () => {
        third.root.renderSync(h('view', null, 'closed'));
        fourth.bridge.close();
      };
      if (rebuilds) {
        spoil(() => root.renderSync([h('view', { key: 1 }, roomy), 'text']));
        deliver();
      }
      other.lane.closeHost();
      if (!rebuilds) root.renderSync([h('view', { key: 1 }, roomy), 'text']);
      await check([h('view', { key: 1 }, roomy), 'text']);
      await third.check(h('view', null, 'closed'));
      assert.equal(epoch(), rebuilds ? 2n : 1n);
      assert.deepEqual([app, other, third, fourth].map(({ closes }) => closes.length), [0, 1, 0, 1]);
    });
  }

  // ---- Events.

  scenario('a handler that sets no state', async ({ app, h, root, lane, record, bridge, check }) => {
    const view = h('view', { events: { prevent_default_mask: C.EVENT_MASK_KEY_DOWN } });
    root.renderSync(view);
    await check(view);
    const { commits } = app;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < C.MAX_PENDING_EVENT_ACKS; i++) {
        bridge.acknowledgeEvent(record.root.first, lane.keyEvent(record.nodeId(record.root.first)));
      }
      assert.equal(lane.keyEvent(record.nodeId(record.root.first)), null);
      await check(view);
    }
    assert.equal(app.commits, commits);
    // The event that Blood held back in each round arrives once there is room.
    assert.equal(lane.sim.event_ack_count, 3 * (C.MAX_PENDING_EVENT_ACKS + 1));
  });

  scenario('a frame waits for the update a handler made', async ({ React, h, root, lane, record, bridge, check, discreteUpdates }) => {
    let setTone;
    const view = tone => h('view', { tone, events: { prevent_default_mask: C.EVENT_MASK_KEY_DOWN } });
    function Button() {
      const [tone, set] = React.useState('old');
      setTone = set;
      return view(tone);
    }
    root.renderSync(h(Button));
    await check(view('old'));
    lane.log.length = 0;
    bridge.acknowledgeEvent(record.root.first, lane.keyEvent(record.nodeId(record.root.first)));
    discreteUpdates(() => setTone('new'));
    await null;
    // One commit carries both.
    assert.deepEqual(lane.log, ['bind', 'chunk', 'present']);
    await check(view('new'));
  });

  // ---- Typing into a controlled input.

  const answers = { accepted: text => text, refused: (_text, value) => value, changed: text => text.toUpperCase() };
  for (const [name, answer] of Object.entries(answers)) {
    scenario(`typing that is ${name}, around a rejection`, async ({ React, h, root, lane, type, check, epoch }) => {
      let value;
      let setNote;
      function Field() {
        const [text, setText] = React.useState('');
        const [note, set] = React.useState('old');
        [value, setNote] = [text, set];
        return h('input', { value: text, note, onChange: typed => setText(answer(typed, text)) });
      }
      root.renderSync(h(Field));
      await check(h('input', { value: '', note: 'old' }));
      let expected = '';
      for (const [letter, note] of [['a', 'old'], ['b', 'new'], ['c', 'new']]) {
        // The next commit is lost: the answer to the edit, or the note if the edit needs none.
        lane.damage = note === 'new' && epoch() === 1n ? 1 : 0;
        expected = answer(expected + letter, expected);
        type(letter);
        setNote(note);
        assert.equal(value, expected);
        await check(h('input', { value: expected, note }));
      }
      assert.equal(epoch(), 2n);
    });
  }

  scenario('text that React clears stays cleared when the caret moves', async ({ React, h, root, lane, type, hear, check }) => {
    let clear;
    function Field() {
      const [text, setText] = React.useState('');
      clear = () => setText('');
      return h('input', { value: text, onChange: setText });
    }
    root.renderSync(h(Field));
    await check(h('input', { value: '' }));
    type('a');
    await check(h('input', { value: 'a' }));
    clear();
    assert.ok(lane.select(0)); // The host still shows the old text.
    hear();
    await check(h('input', { value: '' }));
  });

  scenario('a component that measured refused text measures again', async ({ React, app, h, root, lane, type, hear, check }) => {
    // As wide as the text on screen.
    function Fitted() {
      const ref = React.useRef(null);
      const [fits, setFits] = React.useState('');
      React.useLayoutEffect(() => app.bridge.registerMeasuring(() => {
        if (app.bridge.measure(ref.current).status === C.MEASURE_STATUS_OK) setFits(lane.inputText);
      }), []);
      return h('view', { ref, fits });
    }
    const view = more => [h('input', { key: 1, value: 'a', onChange() {} }), more && h(Fitted, { key: 2 })];
    const shown = [h('input', { value: 'a' }), h('view', { fits: 'a' })];
    root.renderSync(view(false));
    await check(h('input', { value: 'a' }));
    // It mounts when the text is on screen, and before the handler runs.
    assert.ok(lane.type('bc'));
    root.renderSync(view(true));
    hear();
    await check(shown);
    for (const change of ['resize', 'changeFont']) {
      type('bc');
      lane[change]();
      hear();
      await check(shown);
    }
  });

  scenario('typing while another root fails', async context => {
    const { React, app, major, h, root, record, type, check, discreteUpdates } = context;
    app.failsOnPurpose = true;
    function Field() {
      const [text, setText] = React.useState('');
      return h('input', { value: text, onChange: setText });
    }
    const fails = ['b', 'c'].map(name => fragileRoot(context, name));
    root.renderSync(h(Field));
    await check(h('input', { value: '' }));
    for (const fail of fails) discreteUpdates(fail);
    // React 18 throws before it gets to this root.
    if (major === 18) assert.throws(() => type('a'), /b failed/);
    else type('a');
    assert.equal(record.root.first.input.text, 'a', 'an accepted edit was taken back');
    await check(h('input', { value: 'a' }));
    assert.deepEqual(app.thrown.map(error => error.message), major === 18 ? ['c failed'] : []);
  });

  // ---- What the bridge relies on in React.

  scenario('flushSync finishes all synchronous work before it returns', async ({ React, app, h, root, flushSync, discreteUpdates, check }) => {
    let set;
    const drawn = [];
    function Steps() {
      const [step, setStep] = React.useState(0);
      const [other, setOther] = React.useState('old');
      set = { setStep, setOther };
      React.useLayoutEffect(() => {
        drawn.push(`${step} ${other}`);
        if (step > 0 && step < 4) setStep(step + 1);
      });
      return h('view', { step, other });
    }
    root.renderSync(h(Steps));
    await check(h('view', { step: 0, other: 'old' }));
    // An update inside, and the ones its layout effects make.
    flushSync(() => set.setStep(1));
    assert.equal(drawn.at(-1), '4 old');
    // One that was waiting already.
    discreteUpdates(() => set.setOther('new'));
    assert.equal(drawn.at(-1), '4 old');
    flushSync(() => {});
    assert.equal(drawn.at(-1), '4 new');
    // An ordinary update is not synchronous work, and is left alone.
    const { commits } = app;
    set.setOther('later');
    flushSync(() => {});
    assert.equal(app.commits, commits);
    await check(h('view', { step: 4, other: 'later' }));
  }, ['queued']);

  scenario('React ends every commit it begins', async ({ React, app, h, root, check, settle }) => {
    // Neither of these changes the host tree.
    const view = h('view');
    let snapshots = 0;
    let effects = 0;
    class Snapshot extends React.Component {
      getSnapshotBeforeUpdate() { snapshots++; return null; }
      componentDidUpdate() {}
      render() { return view; }
    }
    function Effect({ value }) {
      React.useLayoutEffect(() => { effects++; }, [value]);
      return view;
    }
    for (const value of [1, 2, 3]) {
      root.renderSync([h(Snapshot, { key: 1, value }), h(Effect, { key: 2, value })]);
      assert.equal(app.open, false);
    }
    await settle();
    assert.deepEqual([snapshots, effects], [2, 3]);
    await check([view, view]);
    root.renderSync(null);
    root.renderSync(null);
    assert.equal(app.open, false);
    await check(null);
  }, ['queued']);

  scenario('StrictMode runs layout effects twice', async ({ React, h, root, check, spoil, Sized, drawnSized, sized }) => {
    const strict = (...children) => h(React.StrictMode, null, ...children);
    root.renderSync(strict(h(Sized, { id: 'a' })));
    await check(drawnSized('a', 1));
    spoil(() => root.renderSync(strict(h(Sized, { id: 'a' }), 'text')));
    await check([drawnSized('a', 2), 'text']);
    assert.equal(sized.size, 1);
  });
}
