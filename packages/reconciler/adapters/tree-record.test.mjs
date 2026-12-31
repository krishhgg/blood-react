// Drives TreeRecord from real React roots and compares the tree its commits build
// in the Wire V1 reference model with the one the rendered elements describe.
// Build the package and install both adapters first. Run the file once in a
// development and once in a production NODE_ENV process.
import assert from 'node:assert/strict';
import test from 'node:test';

import { C } from '../../../scripts/wire-v1-codec.mjs';
import { ageSlots } from '../test/record-sim.mjs';
import { loadReact } from './react-host.mjs';
import { deliveries, openRecordRenderer } from './record-renderer.mjs';

const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';
const never = new Promise(() => {});
const Wait = ({ ready, children }) => {
  if (!ready) throw never;
  return children ?? null;
};
const invalid = '\ud800'; // Wire V1 has no encoding for half of a surrogate pair.

const opKinds = commit => commit.ops.map(op => op.kind);

for (const directory of ['react18', 'react19']) {
  // Runs with each delivery, so that every commit in it is also followed by a rebuild.
  function scenario(name, run, ways = Object.keys(deliveries)) {
    for (const way of ways) {
      test(`${directory} ${mode}: ${name} (commits ${way})`, async t => {
        t.mock.method(console, 'error', () => {});
        const renderer = openRecordRenderer(loadReact(directory));
        assert.equal(`react${renderer.major}`, directory);
        const { React } = renderer;
        class Boundary extends React.Component {
          state = { failed: false };
          static getDerivedStateFromError() { return { failed: true }; }
          render() { return this.state.failed ? this.props.fallback : this.props.children; }
        }
        const root = renderer.createRoot(deliveries[way]);
        const check = element => assert.deepEqual(root.tree({ hidden: false }), renderer.expected(element));
        await run({
          ...renderer, h: React.createElement, Boundary, root, way, check,
          show(element) { root.renderSync(element); check(element); },
        });
        assert.deepEqual(renderer.errors.filter(({ kind }) => kind !== 'onCaughtError'), []);
      });
    }
  }

  scenario('every kind of field, changed and cleared', async ({ h, root, show }) => {
    const focus = C.EVENT_MASK_FOCUS;
    const screen = (first, second) => h('view', { id: 'top' },
      h('scroll', { focusable: true, ...first }, 'text'), h('image', second), h('span'), h('input', first));
    const full = {
      word: 'é😺', count: 1.5, big: 2n ** 40n, on: true, nothing: null, style: { 1: 10, 2: 'auto', 3: [1, 2, 3, 4] },
      table: [2, 7], events: { capture_mask: focus, bubble_mask: 1, passive_mask: 2, prevent_default_mask: focus },
      a11y: { role: C.A11Y_ROLE_BUTTON, state_flags: 1, label: 'l', value: 'v', description: 'd', controls: 'top' },
    };
    show(screen(full, {}));
    show(screen(full, full));
    show(screen({ ...full, word: 'x', on: false, nothing: 0, style: { 1: 10, 3: [1, 2, 3, 5] }, table: [2, 8] }, {}));
    let { events } = full;
    for (const mask of ['capture_mask', 'bubble_mask', 'passive_mask', 'prevent_default_mask']) {
      events = { ...events, [mask]: events[mask] ^ focus };
      show(screen({ ...full, events }, {}));
    }
    show(screen({ a11y: {} }, { a11y: { label: 'only' }, events: { bubble_mask: 4 } }));
    show(screen({}, {}));
    // Equal props in new objects reach commitUpdate, and change nothing.
    show(screen(full, full));
    const sent = root.commits.length;
    show(screen({ ...full, style: { ...full.style, 3: [1, 2, 3, 4] }, a11y: { ...full.a11y } }, { ...full }));
    assert.equal(root.commits.length, sent + 1);
    assert.deepEqual(root.commits[sent].ops, []);
  });

  scenario('inserts, moves, keyed reorders and deletes', async ({ h, root, show, way }) => {
    const list = order => h('view', null, [...order].map(key => h('view', { key, id: key }, key)));
    show(list('abcd'));
    const ids = () => root.sim.nodes.get(root.sim.root_children[0].index).children;
    const [a, b, c, d] = ids();
    show(list('dbac'));
    if (way === 'applied') {
      assert.deepEqual(ids(), [d, b, a, c]);
      assert.deepEqual(new Set(opKinds(root.commits.at(-1))), new Set(['MoveBefore']));
    }
    for (const order of ['abcd', 'bcda', 'dabc', 'dcba', 'xdyczbwa', 'awbzcydx', 'zx', '', 'xz', 'abxcz']) show(list(order));
    // The same children directly in the root.
    for (const order of ['abc', 'cxab', 'bc', '', 'cab']) show([...order].map(key => h('view', { key }, key)));
    show(null);
    show(list('a'));
  });

  scenario('deleted slots come back with a new generation', async ({ h, root, show }) => {
    show(h('view', { key: 1 }, h('view'), 'text'));
    show(h('view', { key: 2 }, 'other'));
    show(h('view', { key: 3 }, h('view'), 'third'));
    const slots = [...root.sim.slots.values()];
    assert.deepEqual(slots.map(slot => slot.index), [1, 2, 3, 4, 5]);
    assert.equal(slots.filter(slot => slot.gen === 2).length, 3);
  }, ['applied']);

  scenario('text and conditional children', async ({ h, show }) => {
    const view = (text, first, last) => h('view', null, first && h('view', { id: 'first' }), text, last ? 'yes' : null, 7);
    show(view('one', false, false));
    show(view('two', true, false));
    show(view('\ufeff😺', true, true));
    show(view('', false, true));
    show(view('three', false, false));
    show('text in the root');
    show(['a', 'b']);
  });

  scenario('Suspense hides a tree and shows it again', async ({ React, h, root, show, way }) => {
    const view = (ready, tone) => h('view', null, h(React.Suspense, { fallback: h('view', { id: 'fallback' }) },
      h('view', { id: 'kept', tone }, 'inside'), 'bare', h(Wait, { ready })), h('view', { id: 'after' }));
    show(view(true, 'old'));
    const kept = root.sim.nodes.get(root.sim.root_children[0].index).children[0];
    show(view(false, 'old'));
    const hidden = root.tree()[0].children.filter(node => node.flags & C.NODE_FLAG_HIDDEN);
    assert.deepEqual(hidden.map(node => node.text), ['', 'bare']);
    assert.equal(hidden[0].children[0].text, 'inside');
    show(view(true, 'new'));
    show(view(false, 'new'));
    show(h('view'));
    if (way === 'applied') {
      const shown = root.commits[2].ops.filter(op => op.kind === 'SetHidden' && !op.hidden);
      assert.deepEqual(shown[0].node_id, kept);
    }
  });

  scenario('a suspended first render that resolves', async ({ React, h, root, check, settle }) => {
    let ready = false;
    let resolve;
    const wait = new Promise(done => { resolve = done; });
    const Late = () => { if (!ready) throw wait; return 'late'; };
    const view = h(React.Suspense, { fallback: 'loading' }, h('view', { id: 'sibling' }), h(Late));
    root.render(view);
    await settle();
    check(view);
    ready = true;
    resolve();
    await settle();
    check(view);
    // React reveals nodes that it never hid. There is nothing to send for them.
    assert.ok(root.commits.every(commit => !opKinds(commit).includes('SetHidden')));
  });

  scenario('a discarded render leaves nothing behind', async ({ React, h, root, show, check, settle }) => {
    const view = content => h(React.Suspense, { fallback: null }, content);
    show(view(h('view', { key: 'old' })));
    const sent = root.commits.length;
    React.startTransition(() => root.render(view([h('view', { key: 1, id: 'gone' }, 'gone'), h(Wait, { key: 2 })])));
    await settle();
    assert.equal(root.commits.length, sent);
    check(view(h('view', { key: 'old' })));
    show(view(h('view', { key: 'new' })));
    assert.equal(root.sim.high_water_index, 2 - (root.sim.structural_epoch > 1n));
    await settle();
    check(view(h('view', { key: 'new' })));
  });

  scenario('a component throws inside an error boundary', async ({ h, Boundary, show, root, check }) => {
    const Broken = () => { throw new Error('render failed'); };
    const view = content => h('view', null, h(Boundary, { fallback: h('view', { id: 'sorry' }) }, content), 'after');
    show(view(h('view', { id: 'fine' }, 'text')));
    root.renderSync(view([h('view', { key: 1 }), h(Broken, { key: 2 })]));
    check(h('view', null, h('view', { id: 'sorry' }), 'after'));
  });

  scenario('an update that throws', async ({ h, Boundary, root, show, check, expected }) => {
    const rows = (tone, broken = tone) => ['before', 'broken', 'after']
      .map(id => h('view', { key: id, id, count: tone, tone: id === 'broken' ? broken : tone }));
    const recovered = h('view', { id: 'recovered' });
    show(h(Boundary, { fallback: recovered }, rows('old')));
    const sent = root.trees.length;
    root.renderSync(h(Boundary, { fallback: recovered }, rows('new', invalid)));
    // React finishes that commit around the failed row, which keeps all its old
    // fields. The boundary then replaces the rows in a second commit.
    const [partial, recovery, ...others] = root.trees.slice(sent);
    const [before, , after] = rows('new');
    assert.deepEqual(partial, expected([before, rows('old')[1], after]));
    assert.deepEqual(recovery, expected(recovered));
    assert.deepEqual(others, []);
    // The same value in a new node never gets as far as a commit.
    root.renderSync(h(Boundary, { key: 'again', fallback: recovered }, h('view', { tone: invalid })));
    check(recovered);
    show(h('view', null, 'fine again'));
  });

  scenario('portals into containers of the same root', async ({ h, createPortal, root, show, way }) => {
    const [menu, dialog] = [root.record.createPortalContainer(), root.record.createPortalContainer()];
    const into = (container, ...children) => createPortal(children.map(key => h('view', { key, id: key }, key)), container);
    show(h('view', null, 'main', into(menu, 'a', 'b')));
    show([h('view', { key: 'main' }, into(menu, 'b', 'c', 'a')), h('view', { key: 'late' })]);
    show(h('view', null, into(menu, 'x'), into(dialog, 'y')));
    show(h('view', null, into(dialog, 'y')));
    if (way === 'applied') assert.equal(root.record.nodeId(menu), null);
    // Relations reach across, and removing the owner takes the content along.
    show([h('view', { key: 1, a11y: { controls: 'z' } }, into(dialog, 'z')), 'rest']);
    show([null, 'rest']);
    // Empty containers leave no trace.
    assert.equal(root.tree().length, 1);
  });

  scenario('a portal hidden with its Suspense boundary', async ({ React, major, h, createPortal, root, show }) => {
    const container = root.record.createPortalContainer();
    const view = (ready, nested) => {
      const portal = createPortal(h('view', { id: 'overlay' }), container);
      return h(React.Suspense, { fallback: 'loading' }, nested ? h('view', null, portal) : portal, h(Wait, { ready }));
    };
    const hidden = () => (root.tree().at(-1).children[0].flags & C.NODE_FLAG_HIDDEN) !== 0;
    show(view(true, false));
    root.renderSync(view(false, false));
    assert.ok(hidden());
    show(view(true, true));
    root.renderSync(view(false, true));
    // React 18 stops at the first host node, so it leaves this overlay visible.
    assert.equal(hidden(), major === 19);
    show(view(true, true));
  });

  scenario('a portal into another root', async ({ h, createPortal, createRoot, Boundary, root, show, check, expected }) => {
    const other = createRoot();
    const theirs = h('view', { id: 'theirs' });
    other.renderSync(theirs);
    const sent = other.commits.length;
    for (const target of [other.record.root, other.record.createPortalContainer()]) {
      // The host node around the portal must still go when the boundary recovers.
      const portal = h('view', { id: 'around' }, createPortal(h('view'), target));
      show(h('view', { id: 'ours' }));
      root.renderSync([h(Boundary, { key: 1, fallback: 'refused' }, portal), h('view', { key: 2 })]);
      check(['refused', h('view', { key: 2 })]);
    }
    assert.equal(other.commits.length, sent);
    other.renderSync([theirs, 'more']);
    assert.deepEqual(other.tree(), expected([theirs, 'more']));
  });

  scenario('accessibility relations', async ({ h, root, show, way }) => {
    const from = (a11y, key) => h('view', { key, a11y });
    const to = (id, key = id) => h('view', { key, id });
    // The target is created later in the same commit.
    show([from({ labelled_by: 'x', described_by: 'x', controls: 'y', active_descendant: 'self' }, 1),
      h('view', { key: 2 }, h('view', { id: 'y' }), to('x')), h('view', { key: 3, id: 'self', a11y: { controls: 'self' } })]);
    // It arrives in a later commit, is replaced, renamed and removed. The node that
    // points to it is not updated.
    const pointer = from({ labelled_by: 'x', described_by: 'x', controls: 'x', active_descendant: 'x' }, 'pointer');
    show([pointer]);
    show([pointer, to('x', 1)]);
    show([pointer, to('x', 2)]);
    show([pointer, to('other', 2)]);
    show([pointer, to('x', 2)]);
    show([pointer]);
    if (way === 'applied') assert.deepEqual(opKinds(root.commits.at(-1)), ['SetA11y', 'DeleteSubtree']);
    // The first of two equal names wins, also after a move.
    show([pointer, to('x', 1), h('view', { key: 2, id: 'x' }, 'two')]);
    show([pointer, h('view', { key: 2, id: 'x' }, 'two'), to('x', 1)]);
    show([pointer, to('x', 1)]);
  });

  scenario('a layout effect sees its node ID and updates again', async ({ React, h, root, check, expected }) => {
    let seen;
    function Panel() {
      const ref = React.useRef(null);
      const [size, setSize] = React.useState('unmeasured');
      React.useLayoutEffect(() => {
        seen = root.sim.nodes.get(root.record.nodeId(ref.current).index).kind;
        setSize('measured');
      }, []);
      return h('scroll', { ref, size });
    }
    root.renderSync(h(Panel));
    assert.equal(seen, C.NODE_KIND_SCROLL_VIEW);
    assert.deepEqual(root.trees, [expected(h('scroll', { size: 'unmeasured' })), expected(h('scroll', { size: 'measured' }))]);
    check(h('scroll', { size: 'measured' }));
  });

  scenario('a rebuild when React only runs passive effects', async ({ React, major, h, root, settle, check }) => {
    let setCount;
    let ran;
    const view = h('view', null, 'counter'); // The same element each time, so no host update.
    function Counter() {
      const [count, set] = React.useState(0);
      setCount = set;
      React.useEffect(() => { ran = count; }, [count]);
      return view;
    }
    root.renderSync(h(Counter));
    const sent = root.commits.length;
    root.fail();
    root.deliver = () => {}; // Nothing sent in the failed epoch counts.
    setCount(1);
    await settle();
    assert.equal(ran, 1);
    assert.equal(root.commits.length - sent, major === 18 ? 1 : 0);
    root.rebuild();
    check(view);
  }, ['applied']);

  scenario('two roots stay separate', async ({ h, createRoot, root, show, expected }) => {
    const other = createRoot(deliveries.rebuilt);
    for (let i = 0; i < 3; i++) {
      const theirs = h('view', { id: 'x', a11y: { controls: 'x' } }, `other ${i}`);
      other.renderSync(theirs);
      show(h('view', { id: 'x', i }, `main ${i}`));
      assert.deepEqual(other.tree(), expected(theirs));
    }
  });

  scenario('a controlled input accepts, rewrites and rejects typing', async ({ React, h, root, check, settle }) => {
    for (const type of ['input', 'area']) {
      const ref = React.createRef();
      function Field() {
        const [text, setText] = React.useState('');
        const onChange = typed => { if (!typed.includes('!')) setText(typed.toUpperCase()); };
        return h(type, { key: type, ref, value: text, onChange });
      }
      const enter = async text => {
        root.handle(ref.current, root.type(ref.current, text));
        await settle();
        root.finish(ref.current);
      };
      root.renderSync(h(Field, { key: type }));
      check(h(type, { value: '' }));
      await enter('1😺');
      check(h(type, { value: '1😺' }));
      await enter('ß'); // Two letters in upper case.
      check(h(type, { value: '1😺SS' }));
      assert.deepEqual(root.shown(ref.current), ['1😺SS', 5, 5]);
      await enter('!'); // React has nothing to render, so only `finish` takes this back.
      check(h(type, { value: '1😺SS' }));
      assert.deepEqual(root.shown(ref.current), ['1😺SS', 5, 5]);
    }
  });

  scenario('a handler that renders again with the same value', async ({ React, h, root, check, settle }) => {
    const ref = React.createRef();
    function Field() {
      const [tries, setTries] = React.useState(0);
      return h('input', { ref, value: 'fixed', tries, onChange: () => setTries(tries + 1) });
    }
    root.renderSync(h(Field));
    for (let tries = 1; tries < 4; tries++) {
      root.handle(ref.current, root.type(ref.current, 'x'));
      await settle();
      root.finish(ref.current);
      check(h('input', { value: 'fixed', tries }));
    }
  });

  scenario('an input React does not control keeps what the user typed', async ({ React, h, root, expected }) => {
    const ref = React.createRef();
    const typed = new Map();
    const view = tone => h('view', { tone }, h('input', { ref, id: 'field', tone, defaultValue: 'é' }));
    const show = tone => {
      root.renderSync(view(tone));
      assert.deepEqual(root.tree({ hidden: false }), expected(view(tone), [], typed));
    };
    show('red');
    for (const text of ['a', '😺', 'b']) {
      root.handle(ref.current, root.type(ref.current, text));
      typed.set('field', root.shown(ref.current)[0]);
      const { length } = typed.get('field');
      root.handle(ref.current, root.select(ref.current, length, 0)); // The next letter replaces it all.
      show(text);
      assert.deepEqual(root.shown(ref.current), [typed.get('field'), length, 0]);
    }
    assert.equal(typed.get('field'), 'b');
  });

  scenario('typing before, during and after a commit', async ({ React, h, root, settle }) => {
    const ref = React.createRef();
    const lane = [];
    function Field() {
      const [text, setText] = React.useState('');
      return h('input', { ref, value: text, onChange: typed => setText(typed.toUpperCase()) });
    }
    root.renderSync(h(Field));
    root.deliver = (_host, sealed) => lane.push(sealed);
    const deliver = () => { while (lane.length > 0) root.send(lane.shift()); };
    const events = [];
    const type = text => events.push(root.type(ref.current, text));
    const handle = () => { while (events.length > 0) root.handle(ref.current, events.shift()); };

    type('a');
    handle();
    type('b'); // Before React commits its answer to the first letter.
    await settle();
    root.finish(ref.current);
    type('c'); // While that commit is on its way.
    deliver();
    assert.equal(root.shown(ref.current)[0], 'abc');
    type('d'); // After it was ignored.
    handle();
    await settle();
    root.finish(ref.current);
    deliver();
    assert.deepEqual(root.shown(ref.current), ['ABCD', 4, 4]);
    type('e');
    handle();
    await settle();
    deliver();
    assert.deepEqual(root.shown(ref.current), ['ABCDE', 5, 5]);
  }, ['applied']);

  scenario('an unrelated render before React answers an edit', async ({ React, h, root, settle, check }) => {
    const ref = React.createRef();
    function Field({ tone }) {
      const [text, setText] = React.useState('');
      return h('input', { ref, tone, value: text, onChange: typed => React.startTransition(() => setText(typed)) });
    }
    root.renderSync(h(Field, { tone: 'red' }));
    root.handle(ref.current, root.type(ref.current, 'a'));
    root.renderSync(h(Field, { tone: 'blue' }));
    assert.deepEqual(opKinds(root.commits.at(-1)), ['SetProps']);
    assert.equal(ref.current.fields.value, ''); // React has not answered yet.
    root.handle(ref.current, root.type(ref.current, 'b'));
    await settle();
    root.finish(ref.current);
    check(h('input', { tone: 'blue', value: 'ab' }));
  }, ['applied']);

  scenario('typing across two rebuilds', async ({ React, h, root, settle, check }) => {
    const [controlled, free] = [React.createRef(), React.createRef()];
    function Form() {
      const [text, setText] = React.useState('');
      return [
        h('input', { key: 1, ref: controlled, value: text, onChange: typed => setText(typed.toUpperCase()) }),
        h('area', { key: 2, ref: free, defaultValue: '-' }),
      ];
    }
    const both = [controlled, free];
    const type = text => both.map(({ current }) => [current, root.type(current, text)]);
    const handle = events => { for (const event of events) root.handle(...event); };
    const shown = () => both.map(({ current }) => root.shown(current)[0]);
    root.renderSync(h(Form));
    handle(type('a'));
    for (const [before, after] of [['b', 'c'], ['d', 'e']]) {
      await settle();
      root.finish(controlled.current);
      const [value, text] = shown();
      handle(type(before)); // React answers this only after the rebuild.
      const lost = type('?');
      root.fail();
      root.rebuild();
      for (const event of lost) root.receive(...event); // Too late, so no handler runs.
      assert.deepEqual(shown(), [value + before, text.slice(0, -1) + before + '-']);
      const newer = type(after);
      const typed = shown();
      await settle();
      root.finish(controlled.current);
      assert.deepEqual(shown(), typed);
      handle(newer);
    }
    await settle();
    root.finish(controlled.current);
    check([h('input', { value: 'ABCDE' }), h('area', { defaultValue: 'abcde-' })]);
  }, ['applied']);

  scenario('an input value that Wire V1 cannot carry', async ({ React, h, Boundary, root, check }) => {
    const ref = React.createRef();
    const view = value => h(Boundary, { fallback: 'refused' }, h('input', { ref, value }));
    root.renderSync(view('fine'));
    root.handle(ref.current, root.type(ref.current, 'x'));
    root.renderSync(view(invalid));
    check('refused');
  });

  // Edits a random tree. Commits are applied, applied and then rebuilt, or lost
  // for a while. Deletes are acknowledged late, and slots start near retirement.
  scenario('random edits and rebuilds', async ({ React, major, h, createPortal, createRoot, Boundary, expected }) => {
    const seeds = process.env.TREE_SEED ? [Number(process.env.TREE_SEED)] : Array.from({ length: 12 }, (_, i) => i + 1);
    const totals = { typed: 0, commits: 0, rebuilds: 0, lost: 0, refused: 0, retired: 0 };
    for (const seed of seeds) {
      try {
        randomRun(seed);
      } catch (error) {
        error.message = `TREE_SEED=${seed}: ${error.message}`;
        throw error;
      }
    }
    if (seeds.length > 1) assert.ok(Object.values(totals).every(count => count > 10), JSON.stringify(totals));

    function randomRun(seed) {
      let state = seed;
      const random = limit => { // mulberry32
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) % limit;
      };
      const pick = list => list[random(list.length)];

      const root = createRoot((host, sealed) => {
        totals.commits++;
        if (host.sim.requires_resync) return; // Still in the failed epoch.
        if (random(12) === 0) {
          host.fail();
          totals.lost++;
          return;
        }
        host.send(sealed);
        if (random(3) === 0) host.acknowledge();
      });
      ageSlots(root.record, root.sim, 30, C.MAX_NODE_GEN - 1);
      const containers = new Map(); // One for each portal, by key.
      // Portals stay in the order they got content, which the elements do not show.
      const portalOrder = () => root.sim.root_children.flatMap(({ index }) =>
        [...containers.values()].filter(container => root.record.nodeId(container)?.index === index));

      const inputs = new Map(); // The mounted inputs, by key.
      const typed = new Map(); // What the user typed where React has no say.

      let lastKey = 0;
      const name = () => `n${1 + random(lastKey + 3)}`;
      const someProps = () => ({
        ...random(2) && { tone: pick(['red', 'blue', '😺']) },
        ...random(3) === 0 && { count: random(3) },
        ...random(3) === 0 && { style: { [1 + random(3)]: random(3), 4: pick(['a', 'b']) } },
        ...random(4) === 0 && { table: [1, random(3)] },
        ...random(4) === 0 && { events: { bubble_mask: random(4) } },
        ...random(3) === 0 && { a11y: { role: random(3), ...random(2) && { controls: name() }, ...random(2) && { labelled_by: name() } } },
      });
      const make = depth => {
        const type = pick(['view', 'view', 'view', 'text', 'text', 'input', 'fragment', 'suspense', 'portal']);
        const node = { key: ++lastKey, type, props: someProps(), text: `t${random(9)}`, ready: random(3) > 0, children: [] };
        if (type === 'input') node.controlled = random(2) === 0;
        if (!['text', 'input'].includes(type) && depth < 3) node.children = Array.from({ length: random(4) }, () => make(depth + 1));
        return node;
      };
      const top = { type: 'fragment', children: [make(0), make(0)] };
      const all = (node = top) => [node, ...node.children.flatMap(all)];
      const element = ({ key, type, props, text, ready, controlled, children }, inBoundary = false) => {
        const inside = children.map(child => element(child, inBoundary || type === 'suspense'));
        if (type === 'text') return h(React.Fragment, { key }, text);
        if (type === 'input') {
          const ref = node => { if (node) inputs.set(key, node); else inputs.delete(key); };
          return h('input', { key, id: `n${key}`, ref, ...props, [controlled ? 'value' : 'defaultValue']: text });
        }
        // React 18 does not hide a portal inside a hidden host node.
        if (type === 'portal' && !(major === 18 && inBoundary)) {
          if (!containers.has(key)) containers.set(key, root.record.createPortalContainer());
          return createPortal(inside, containers.get(key), null, String(key));
        }
        if (type === 'suspense') {
          // The boundary reacts as one, so its content sits behind the part that waits.
          return h(React.Suspense, { key, fallback: `wait${key}` }, h(Wait, { ready }, inside));
        }
        return type === 'view' ? h('view', { key, id: `n${key}`, ...props }, inside) : h(React.Fragment, { key }, inside);
      };
      const edit = () => {
        const node = pick(all());
        switch (random(5)) {
          case 0:
            if (!['text', 'input'].includes(node.type) && all().length < 60) node.children.splice(random(node.children.length + 1), 0, make(1));
            break;
          case 1:
            if (node.children.length > 0) node.children.splice(random(node.children.length), 1);
            break;
          case 2: { // Move one child, or shuffle them all.
            const [child] = node.children.splice(random(node.children.length || 1), 1);
            if (child) node.children.splice(random(node.children.length + 1), 0, child);
            if (random(4) === 0) node.children.reverse();
            break;
          }
          case 3:
            node.props = someProps();
            if (node.controlled !== false) node.text = `t${random(9)}`; // A default never changes the text again.
            break;
          case 4:
            node.ready = !node.ready;
        }
      };

      // The user types into some input, and React's answer comes with the next render.
      // Returns the input that waits for it.
      const typeSomewhere = () => {
        const node = pick(all().filter(({ key }) => inputs.has(key)));
        const input = node && inputs.get(node.key);
        if (!input || root.sim.requires_resync || root.record.nodeId(input) === null) return null;
        totals.typed++;
        const { length } = root.shown(input)[0];
        root.receive(input, root.select(input, pick([0, length]), pick([0, length])));
        const { text } = root.receive(input, root.type(input, pick(['a', 'é', '😺'])));
        if (!node.controlled) typed.set(`n${node.key}`, text);
        else if (random(3) > 0) node.text = pick([text, text.toUpperCase(), '']);
        return input;
      };

      let attempt = 0;
      for (let step = 0; step < 120; step++) {
        for (let edits = random(4); edits >= 0; edits--) edit();
        const edited = typeSomewhere();
        const views = all().filter(node => node.type === 'view');
        const victim = random(15) === 0 && all().every(node => node.type !== 'suspense' || node.ready) ? pick(views) : null;
        const good = victim?.props;
        if (victim) victim.props = { ...good, tone: invalid };
        root.renderSync(h(Boundary, { key: attempt, fallback: 'refused' }, element(top)));
        if (edited) root.finish(edited);
        let shown = element(top);
        if (victim) {
          victim.props = good;
          attempt++;
          typed.clear(); // The next tree has new inputs.
          shown = 'refused';
          totals.refused++;
        }

        if (root.sim.requires_resync ? random(2) === 0 : random(10) === 0) {
          if (!root.sim.requires_resync) root.fail();
          root.rebuild();
          totals.rebuilds++;
        }
        if (!root.sim.requires_resync) {
          assert.deepEqual(root.tree({ hidden: false }), expected(shown, portalOrder(), typed), `after step ${step}`);
        }
      }
      if (root.sim.requires_resync) root.rebuild();
      totals.retired += [...root.sim.slots.values()].filter(slot => slot.state === C.SLOT_STATE_RETIRED).length;
      root.renderSync(null);
      if (root.sim.requires_resync) root.rebuild();
      assert.deepEqual(root.tree(), []);
    }
  }, ['applied']);
}
