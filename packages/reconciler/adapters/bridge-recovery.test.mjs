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

function setup(renderer, pump) {
  const { React, attach, change, settle, flushSync, expected } = renderer;
  const h = React.createElement;
  const lane = new BridgeLane({ pump });
  const app = { lane, closes: [], thrown: [], commits: 0, open: false, inCommit() {} };
  const sized = new Set(); // The components that are registered now.

  const bridge = app.bridge = lane.bridge = new RootBridge({
    root_id: 1, root_incarnation: 1n, transport: lane, flushSync,
    schedule: work => queueMicrotask(() => {
      try { work(); } catch (error) { app.thrown.push(error); }
    }),
    onClose: reason => { app.closes.push(reason); },
  });
  const epoch = () => bridge.structural_epoch;

  lane.checkReady = ({ structural_epoch, commit_seq }) => {
    assert.equal(app.open, false);
    assert.equal(structural_epoch, String(epoch()));
    assert.equal(commit_seq, String(bridge.record.commit_seq));
    for (const { ranIn, asked, drawn } of sized) {
      assert.equal(ranIn, epoch(), 'asked to present before a component measured again');
      assert.equal(drawn, asked, 'asked to present before React drew the new size');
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

  /** A view that shows the epoch it was last measured in. */
  function Sized({ id, children }) {
    const ref = React.useRef(null);
    const me = React.useRef({}).current;
    const [size, setSize] = React.useState('none');
    React.useLayoutEffect(() => { me.drawn = size; });
    React.useLayoutEffect(() => {
      Object.assign(me, { asked: size });
      sized.add(me);
      const unregister = bridge.registerMeasuring(() => {
        me.ranIn = epoch();
        if (bridge.measure(ref.current).status !== C.MEASURE_STATUS_OK) return;
        me.asked = String(epoch());
        setSize(me.asked);
      });
      return () => { sized.delete(me); unregister(); };
    }, []);
    return h('view', { ref, id, size }, children);
  }
  const drawnSized = (id, size, ...children) => h('view', { key: id, id, size: String(size) }, ...children);

  const deliver = () => { lane.runHost(); lane.deliverAll(); };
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
    } while (bridge.scheduled || lane.queue.length + lane.inbox.length > 0);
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
  function scenario(name, run, pumps = ['queued', 'measuring', 'direct', 'late']) {
    for (const pump of pumps) {
      test(`${directory} ${mode}: ${name} (${pump})`, async t => {
        const consoleError = t.mock.method(console, 'error', () => {});
        const renderer = openRecordRenderer(directory);
        assert.equal(`react${renderer.major}`, directory);
        const app = setup(renderer, pump);
        await run({ ...renderer, ...app, app, pump });
        if (!app.failsOnPurpose) assert.deepEqual([...renderer.errors, ...app.thrown], []);
        assert.deepEqual(app.lane.misuses, []);
        // React only warns when it ignores a flushSync.
        const warnings = consoleError.mock.calls.map(call => call.arguments.map(String).join(' '));
        assert.deepEqual(warnings.filter(text => text.includes('flushSync')), []);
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
      assert.equal(lane.queue.at(-1)?.name, lane.pump === 'direct' ? undefined : 'present');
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
    assert.equal(hidden.props.get('size').value, '1');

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
  });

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
    assert.equal(lane.sim.event_ack_count, 3 * C.MAX_PENDING_EVENT_ACKS);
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
