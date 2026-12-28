// Records the order in which each pinned React version calls a host config.
// Install as described in isolation.test.mjs, then run
// `node --test callback-order.test.mjs` in separate development and production
// NODE_ENV processes. Assertions cover partial orders and final values only:
// how often React renders is its own business.
import assert from 'node:assert/strict';
import test from 'node:test';

import { openRenderer } from './callback-recorder.mjs';

const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';

const PLACEMENTS = new Set([
  'appendChild', 'appendChildToContainer', 'insertBefore', 'insertInContainerBefore',
]);
const MUTATIONS = new Set([
  ...PLACEMENTS, 'clearContainer', 'removeChild', 'removeChildFromContainer',
  'commitUpdate', 'commitTextUpdate',
  'hideInstance', 'hideTextInstance', 'unhideInstance', 'unhideTextInstance',
]);

const named = (events, name, id) => events.filter(event =>
  event.name === name && (id === undefined || event.id === id));

function find(events, name, id) {
  const [event] = named(events, name, id);
  assert.ok(event, `React never called ${name}${id === undefined ? '' : ` for ${id}`}`);
  return event;
}

function assertOrder(events, ...expected) {
  const positions = expected.map(event => events.indexOf(event));
  assert.ok(positions.every((position, index) => position > (positions[index - 1] ?? -1)),
    `expected ${expected.map(event => event.name).join(' < ')}, got positions ${positions}`);
}

// Groups mutations by the prepareForCommit and resetAfterCommit around them, and
// checks that nothing mutates outside a commit or in another root's commit.
function readCommits(log) {
  const homes = new Map();
  const commits = [];
  let open = null;
  for (const event of log) {
    if (event.name === 'createInstance' || event.name === 'createTextInstance') {
      assert.equal(open, null, `created ${event.id} during a commit`);
      homes.set(event.node, event.container);
    } else if (event.name === 'prepareForCommit') {
      assert.equal(open, null, 'one commit started inside another');
      open = { container: event.container, start: event, mutations: [] };
    } else if (event.name === 'resetAfterCommit') {
      assert.equal(open?.container, event.container, 'commit ended for a different container');
      commits.push({ ...open, end: event });
      open = null;
    } else if (MUTATIONS.has(event.name)) {
      assert.ok(open, `${event.name} ran outside a commit`);
      if (event.container) assert.equal(event.container, open.container);
      if (event.node) assert.equal(homes.get(event.node), open.container);
      open.mutations.push(event);
    }
  }
  assert.equal(open, null, 'a commit never ended');
  return commits;
}

// Every way a node could have reached a container: placed by itself, or present
// in the committed tree because an ancestor was placed.
const arrivals = (log, node) => log.filter(event =>
  (PLACEMENTS.has(event.name) && event.node === node) || event.contents?.includes(node));

function suspender() {
  let ready = false;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return {
    Component() {
      if (!ready) throw wait;
      return 'ready';
    },
    resolve() {
      ready = true;
      release();
    },
  };
}

for (const directory of ['react18', 'react19']) {
  function scenario(name, run) {
    test(`${directory} ${mode}: ${name}`, async t => {
      const consoleError = t.mock.method(console, 'error', () => {});
      const renderer = openRenderer(directory);
      assert.equal(`react${renderer.major}`, directory);
      // Runs one step to completion and returns only the callbacks it caused.
      const during = async action => {
        const start = renderer.log.length;
        action();
        await renderer.settle();
        return renderer.log.slice(start);
      };
      const consoleErrors = () => consoleError.mock.calls.map(call => call.arguments.map(String).join(' '));
      await run({ ...renderer, h: renderer.React.createElement, during, consoleErrors });
      readCommits(renderer.log);
      assert.deepEqual(named(renderer.log, 'onUncaughtError'), []);
      assert.deepEqual(named(renderer.log, 'onRecoverableError'), []);
      if (!renderer.log.some(event => event.error)) assert.deepEqual(consoleErrors(), []);
    });
  }

  scenario('mount, update, reorder and unmount', async ({ major, h, log, createRoot, during }) => {
    const root = createRoot('main');
    const list = (order, tone, text) => h('list', { id: 'list' },
      order.map(id => h('row', { key: id, id, tone: id === 'a' ? tone : 'plain' })), text);

    // The tree is built detached while rendering and enters the container once.
    const mount = await during(() => root.render(list(['a', 'b', 'c', 'd'], 'old', 'first')));
    assertOrder(mount,
      find(mount, 'createInstance', 'a'),
      find(mount, 'appendInitialChild', 'a'),
      find(mount, 'prepareForCommit'),
      find(mount, 'clearContainer'),
      find(mount, 'appendChildToContainer', 'list'),
      find(mount, 'resetAfterCommit'));
    assert.ok(find(mount, 'createTextInstance', 'first'));
    const original = Object.fromEntries(['a', 'b', 'c', 'd', 'list']
      .map(id => [id, find(mount, 'createInstance', id).node]));

    const update = await during(() => root.render(list(['a', 'b', 'c', 'd'], 'new', 'second')));
    const propUpdate = find(update, 'commitUpdate', 'a');
    assert.equal(propUpdate.node, original.a);
    assert.equal(propUpdate.type, 'row');
    assert.equal(propUpdate.previousProps.tone, 'old');
    assert.equal(propUpdate.nextProps.tone, 'new');
    const textUpdate = find(update, 'commitTextUpdate');
    assert.deepEqual([textUpdate.previousText, textUpdate.nextText], ['first', 'second']);
    for (const mutation of [propUpdate, textUpdate]) {
      assertOrder(update, find(update, 'prepareForCommit'), mutation, find(update, 'resetAfterCommit'));
    }
    if (major === 18) {
      // React 18 diffs while rendering and passes back that same diff. Rows
      // whose diff was empty never reach the commit.
      const prepared = find(update, 'prepareUpdate', 'a');
      assert.deepEqual(prepared.payload, ['tone']);
      assert.equal(propUpdate.payload, prepared.payload);
      assertOrder(update, prepared, find(update, 'prepareForCommit'), propUpdate);
      assert.deepEqual(named(update, 'commitUpdate', 'b'), []);
    } else {
      // React 19 has no diff step, so it also reports rows that did not change.
      const unchanged = find(update, 'commitUpdate', 'b');
      assert.notEqual(unchanged.previousProps, unchanged.nextProps);
      assert.deepEqual(unchanged.previousProps, unchanged.nextProps);
    }

    // React moves a node by placing it again. It does not remove it first.
    const reorder = await during(() => root.render(list(['d', 'a', 'c', 'b'], 'new', 'second')));
    const moves = reorder.filter(event => PLACEMENTS.has(event.name));
    assert.ok(moves.length > 0);
    for (const move of moves) assert.equal(move.node, original[move.id]);
    assert.deepEqual(named(reorder, 'removeChild'), []);
    assert.deepEqual(named(reorder, 'createInstance'), []);
    assert.equal(root.output(), '<list id=list><row id=d tone=plain></row><row id=a tone=new></row>'
      + '<row id=c tone=plain></row><row id=b tone=plain></row>second</list>');

    // Only the top removed node is reported during the commit. Its descendants
    // are released afterwards, and a node may be released more than once.
    const unmount = await during(() => root.render(null));
    assert.equal(find(unmount, 'removeChildFromContainer').node, original.list);
    assert.deepEqual(named(unmount, 'removeChild'), []);
    for (const id of ['a', 'b', 'c', 'd', 'list']) {
      const released = find(unmount, 'detachDeletedInstance', id);
      assert.equal(released.node, original[id]);
      assertOrder(unmount, find(unmount, 'removeChildFromContainer'),
        find(unmount, 'resetAfterCommit'), released);
    }
    assert.equal(root.output(), '');
    assert.ok(readCommits(log).length >= 4);
  });

  scenario('a layout effect reads its ref and changes the host', async context => {
    const { major, React, h, createRoot, during, note } = context;
    const root = createRoot('main');
    function Panel() {
      const ref = React.useRef(null);
      const [size, setSize] = React.useState('unmeasured');
      React.useLayoutEffect(() => {
        note('layoutEffect', { node: ref.current, output: root.output() });
        setSize('measured');
      }, []);
      return h('panel', { id: 'panel', size, ref });
    }
    const events = await during(() => root.render(h(Panel)));

    const placed = find(events, 'appendChildToContainer', 'panel');
    const effect = find(events, 'layoutEffect');
    const update = find(events, 'commitUpdate', 'panel');
    const [first, second] = named(events, 'resetAfterCommit');
    assert.ok(second, 'the state set by the layout effect was never committed');
    assertOrder(events, placed, first, effect, update, second);
    assert.equal(effect.node, find(events, 'createInstance', 'panel').node);
    assert.equal(effect.node, placed.node);
    // The effect must see a finished host tree, so the host has to be up to date
    // by the time resetAfterCommit returns.
    assert.equal(effect.output, '<panel id=panel size=unmeasured></panel>');
    assert.equal(update.previousProps.size, 'unmeasured');
    assert.equal(second.output, '<panel id=panel size=measured></panel>');
    assert.equal(root.output(), second.output);
    // React 19 leaves the ref in the props it gives the host. React 18 removes it,
    // but its development build adds a hidden getter that warns when read, so the
    // host must go by enumerable names.
    assert.equal(Object.keys(placed.node.props).includes('ref'), major === 19);
  });

  scenario('a branch abandoned after its fallback commits', async context => {
    const { React, h, log, createRoot, during } = context;
    const root = createRoot('main');
    const { Component: Neighbour, resolve } = suspender();
    const suspended = await during(() => root.render(h('screen', { id: 'screen' },
      h(React.Suspense, { fallback: h('note', { id: 'fallback' }) },
        h('row', { id: 'marked' }), h(Neighbour)))));

    // The fallback is a real commit with its own nodes, separate from the branch.
    assertOrder(suspended,
      find(suspended, 'createInstance', 'marked'),
      find(suspended, 'createInstance', 'fallback'),
      find(suspended, 'prepareForCommit'),
      find(suspended, 'resetAfterCommit'));
    const fallback = find(suspended, 'createInstance', 'fallback').node;
    assert.ok(arrivals(log, fallback).length > 0);
    assert.equal(root.output(), '<screen id=screen><note id=fallback></note></screen>');

    const superseded = await during(() => root.render(
      h('screen', { id: 'screen' }, h('note', { id: 'replacement' }))));
    assert.equal(find(superseded, 'removeChild', 'fallback').node, fallback);
    await during(resolve);

    const marked = named(log, 'createInstance', 'marked');
    assert.ok(marked.length > 0, 'the marked sibling was never created');
    for (const { node } of marked) assert.deepEqual(arrivals(log, node), []);
    assert.equal(root.output(), '<screen id=screen><note id=replacement></note></screen>');
  });

  scenario('a branch abandoned without any commit', async context => {
    const { React, h, log, createRoot, during } = context;
    const root = createRoot('main');
    const { Component: Neighbour, resolve } = suspender();
    const screen = (...children) => h('screen', { id: 'screen' },
      h(React.Suspense, { fallback: h('note', { id: 'fallback' }) }, ...children));
    await during(() => root.render(screen(h('note', { key: 'old', id: 'old' }))));

    // A transition keeps the old screen up, so React creates nodes and stops.
    const suspended = await during(() => React.startTransition(() => root.render(
      screen(h('row', { key: 'marked', id: 'marked' }), h(Neighbour, { key: 'neighbour' })))));
    assert.ok(find(suspended, 'createInstance', 'marked'));
    assert.deepEqual(named(suspended, 'prepareForCommit'), []);
    assert.deepEqual(named(suspended, 'resetAfterCommit'), []);

    const superseded = await during(() => root.render(screen(h('note', { key: 'new', id: 'new' }))));
    assert.ok(find(superseded, 'resetAfterCommit'));
    await during(resolve);

    const marked = named(log, 'createInstance', 'marked');
    for (const { node } of marked) assert.deepEqual(arrivals(log, node), []);
    assert.equal(root.output(), '<screen id=screen><note id=new></note></screen>');
  });

  // Shows that the two tests above depend on superseding the branch: left alone,
  // the same branch does reach the container once it resolves.
  scenario('a suspended branch that is kept', async context => {
    const { React, h, log, createRoot, during } = context;
    const root = createRoot('main');
    const { Component: Neighbour, resolve } = suspender();
    const suspended = await during(() => root.render(h('screen', { id: 'screen' },
      h(React.Suspense, { fallback: h('note', { id: 'fallback' }) },
        h('row', { id: 'marked' }), h(Neighbour)))));
    const resolved = await during(resolve);
    assert.equal(root.output(), '<screen id=screen><row id=marked></row>ready</screen>');

    // React discards the first instance and commits a newly created one.
    const placed = find(resolved, 'appendChild', 'marked');
    assert.deepEqual(arrivals(log, find(suspended, 'createInstance', 'marked').node), []);
    assert.equal(find(resolved, 'createInstance', 'marked').node, placed.node);
    // It also reveals that instance, although it never asked to hide it.
    const revealed = find(resolved, 'unhideInstance', 'marked');
    assert.equal(revealed.node, placed.node);
    assert.deepEqual(named(log, 'hideInstance'), []);
    assertOrder(resolved, find(resolved, 'removeChild', 'fallback'), placed, revealed,
      find(resolved, 'resetAfterCommit'));
  });

  scenario('commitUpdate throws once', async context => {
    const { major, React, h, log, createRoot, during, note, failNextUpdate, consoleErrors } = context;
    const root = createRoot('main');
    class Boundary extends React.Component {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch(error) { note('componentDidCatch', { error }); }
      render() {
        return this.state.failed ? h('note', { id: 'recovered' }) : this.props.children;
      }
    }
    const rows = tone => h(Boundary, null,
      ['before', 'broken', 'after'].map(id => h('row', { key: id, id, tone })));
    await during(() => root.render(rows('old')));
    const error = new Error('host rejected the update');
    failNextUpdate('broken', error);
    const events = await during(() => root.render(rows('new')));

    // React catches the error and finishes the commit around it. The host is told
    // the commit ended normally even though one update is missing.
    const thrown = find(events, 'commitUpdate', 'broken');
    assert.equal(thrown.error, error);
    const [partial, recovery] = named(events, 'resetAfterCommit');
    assertOrder(events, thrown, find(events, 'commitUpdate', 'after'), partial);
    assert.equal(partial.output, '<row id=before tone=new></row><row id=broken tone=old></row>'
      + '<row id=after tone=new></row>');

    // The boundary then replaces its children in a second commit. React never
    // repeats the failed update.
    assert.ok(recovery, 'the boundary never committed');
    assertOrder(events, partial, find(events, 'createInstance', 'recovered'),
      find(events, 'removeChildFromContainer', 'broken'),
      find(events, 'appendChildToContainer', 'recovered'), recovery,
      find(events, 'componentDidCatch'));
    assert.equal(find(events, 'componentDidCatch').error, error);
    assert.equal(named(events, 'commitUpdate', 'broken').length, 1);
    assert.equal(recovery.output, '<note id=recovered></note>');
    assert.equal(root.output(), recovery.output);

    // React 18 can only log a caught error. React 19 passes it to the root.
    if (major === 18) {
      assert.ok(consoleErrors().length > 0);
      assert.deepEqual(named(log, 'onCaughtError'), []);
    } else {
      assert.equal(find(events, 'onCaughtError').error, error);
      assertOrder(events, recovery, find(events, 'onCaughtError'));
      assert.deepEqual(consoleErrors(), []);
    }
  });

  scenario('two roots stay separate', async context => {
    const { React, h, log, createRoot, during } = context;
    const [left, right] = [createRoot('left'), createRoot('right')];
    const { Component: Neighbour, resolve } = suspender();
    const view = (id, tone, extra) => h(React.Suspense, { fallback: h('note', { id: 'fallback' }) },
      h('row', { key: 'row', id, tone }), extra);
    await during(() => {
      left.render(view('left-row', 'old'));
      right.render(view('right-row', 'old'));
    });
    for (const [root, id] of [[left, 'left-row'], [right, 'right-row']]) {
      assert.equal(find(log, 'createInstance', id).container, root.container);
      assert.equal(find(log, 'appendChildToContainer', id).container, root.container);
    }

    // commitUpdate names no container. The commit around it has to supply one,
    // which readCommits checks against the container the node was created for.
    const updates = await during(() => {
      left.render(view('left-row', 'new'));
      right.render(view('right-row', 'new'));
    });
    for (const [root, id] of [[left, 'left-row'], [right, 'right-row']]) {
      const commit = readCommits(log).find(({ mutations }) =>
        mutations.includes(find(updates, 'commitUpdate', id)));
      assert.equal(commit.container, root.container);
      assert.equal(root.output(), `<row id=${id} tone=new></row>`);
    }

    // One root can commit while the other is part way through building nodes, so
    // created nodes must be kept per root rather than per commit.
    const waiting = await during(() => React.startTransition(() => left.render(
      view('left-row', 'new', [h('row', { key: 'late', id: 'late' }), h(Neighbour, { key: 'neighbour' })]))));
    const created = find(waiting, 'createInstance', 'late');
    assert.equal(created.container, left.container);
    assert.deepEqual(named(waiting, 'prepareForCommit'), []);
    const between = await during(() => right.render(view('right-row', 'newest')));
    assert.ok(named(between, 'prepareForCommit').length > 0);
    for (const event of between.filter(({ container }) => container)) {
      assert.equal(event.container, right.container);
    }
    assert.equal(left.output(), '<row id=left-row tone=new></row>');
    const finished = await during(resolve);
    assert.equal(find(finished, 'prepareForCommit').container, left.container);
    assert.equal(left.output(), '<row id=left-row tone=new></row><row id=late></row>ready');
    assert.equal(right.output(), '<row id=right-row tone=newest></row>');
  });

  // React can finish a commit that changes nothing in the host, and the versions
  // disagree on whether the host hears about it.
  scenario('a commit with only a passive effect', async context => {
    const { major, React, h, createRoot, during, note } = context;
    const root = createRoot('main');
    let setCount;
    function Counter() {
      const [count, set] = React.useState(0);
      setCount = set;
      React.useEffect(() => { note('passiveEffect', { count }); }, [count]);
      return null;
    }
    await during(() => root.render(h(Counter)));
    const events = await during(() => setCount(1));
    assert.equal(find(events, 'passiveEffect').count, 1);
    assert.deepEqual(events.filter(event => MUTATIONS.has(event.name)), []);
    if (major === 18) {
      assertOrder(events, find(events, 'prepareForCommit'), find(events, 'resetAfterCommit'),
        find(events, 'passiveEffect'));
    } else {
      assert.deepEqual(named(events, 'prepareForCommit'), []);
      assert.deepEqual(named(events, 'resetAfterCommit'), []);
    }
  });
}
