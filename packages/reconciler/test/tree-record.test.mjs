import assert from 'node:assert/strict';
import test from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { TreeRecord } from '../dist/packages/reconciler/src/tree-record.js';
import { ageSlots, connect, readEdit, selectionIn } from './record-sim.mjs';

const text = value => ({ text: value });
const props = entries => ({ props: new Map(Object.entries(entries).map(([key, value]) => [key, { kind: 'String', value }])) });
const kinds = commit => commit.ops.map(op => op.kind);

function setup() {
  const record = new TreeRecord();
  const host = connect(record);
  const view = (fields = {}, parent = null, before = null) => {
    const node = record.createNode(C.NODE_KIND_VIEW, fields);
    if (parent) record.insertBefore(parent, node, before);
    return node;
  };
  const commit = () => {
    const commits = record.seal();
    assert.equal(commits.length, 1);
    host.send(commits);
    host.acknowledge();
    return commits[0];
  };
  const field = (fields, kind = C.NODE_KIND_INPUT, parent = record.root) => {
    const node = record.createNode(kind, fields);
    record.insertBefore(parent, node);
    return node;
  };
  return { record, view, field, commit, ...host };
}

test('IDs are given out when a commit is sealed and cleared when its delete is', () => {
  const { record, view, commit } = setup();
  const parent = view({}, record.root);
  const child = view({}, parent);
  assert.equal(record.nodeId(parent), null);
  commit();
  assert.deepEqual([parent, child].map(node => record.nodeId(node)), [{ index: 1, gen: 1 }, { index: 2, gen: 1 }]);
  assert.equal(record.nodeId(record.root), null);
  record.removeChild(record.root, parent);
  assert.deepEqual(record.nodeId(child), { index: 2, gen: 1 });
  assert.deepEqual(commit().ops, [{ kind: 'DeleteSubtree', node_id: { index: 1, gen: 1 } }]);
  assert.deepEqual([parent, child].map(node => record.nodeId(node)), [null, null]);
});

test('a node created and removed before the seal is left out', () => {
  const { record, view, commit, sim } = setup();
  const kept = view({}, record.root);
  const dropped = view(props({ a: '1' }), record.root, kept);
  view({}, dropped);
  record.removeChild(record.root, dropped);
  assert.deepEqual(kinds(commit()), ['CreateNode', 'InsertBefore']);
  assert.equal(sim.high_water_index, 1);

  // The same inside a subtree that is itself going away.
  view({}, kept);
  record.update(kept, props({ a: '2' }));
  record.removeChild(record.root, kept);
  assert.deepEqual(kinds(commit()), ['DeleteSubtree']);

  view({}, view({}, record.root));
  view({}, record.root);
  commit();
  record.clear();
  assert.deepEqual(kinds(commit()), ['DeleteSubtree', 'DeleteSubtree']);
  assert.equal(sim.nodes.size, 0);
});

test('a subtree is deleted once, whatever order its nodes were removed in', () => {
  for (const order of [['child', 'top'], ['top', 'child'], ['grandchild', 'top'], ['grandchild', 'child', 'top'], ['top', 'grandchild']]) {
    const { record, view, commit, tree } = setup();
    const top = view({}, record.root);
    const child = view({}, top);
    const grandchild = view({}, child);
    commit();
    for (const name of order) {
      const node = { top, child, grandchild }[name];
      record.removeChild(node.parent, node);
    }
    commit();
    assert.deepEqual(tree(), []);
    assert.deepEqual([top, child, grandchild].map(node => record.nodeId(node)), [null, null, null]);
  }
});

test('a slot is reused only after its delete is acknowledged', () => {
  const { record, view, send, acknowledge } = setup();
  const seal = () => send(record.seal());
  const first = view({}, record.root);
  seal();
  record.removeChild(record.root, first);
  seal();
  const second = view({}, record.root);
  seal();
  assert.deepEqual(record.nodeId(second), { index: 2, gen: 1 });
  record.acknowledgeCommit(1n, 1n, 1n); // The delete was in commit 2.
  const third = view({}, record.root);
  seal();
  assert.deepEqual(record.nodeId(third), { index: 3, gen: 1 });
  acknowledge();
  const fourth = view({}, record.root);
  seal();
  assert.deepEqual(record.nodeId(fourth), { index: 1, gen: 2 });
});

test('an acknowledgment from an old epoch frees nothing', () => {
  const { record, view, commit, send, fail, rebuild } = setup();
  const node = view({}, record.root);
  view({}, record.root);
  commit();
  fail();
  rebuild();
  record.removeChild(record.root, node);
  send(record.seal());
  record.acknowledgeCommit(1n, 99n, 99n);
  const next = view({}, record.root);
  send(record.seal());
  assert.deepEqual(record.nodeId(next), { index: 3, gen: 1 });
});

test('a slot retires at the last generation, also across rebuilds', () => {
  const { record, view, commit, sim, fail, rebuild, tree } = setup();
  ageSlots(record, sim, 1, C.MAX_NODE_GEN - 1);
  const node = view({}, record.root);
  commit();
  assert.deepEqual(record.nodeId(node), { index: 1, gen: C.MAX_NODE_GEN });
  record.removeChild(record.root, node);
  commit();
  assert.equal(sim.slots.get(1).state, C.SLOT_STATE_RETIRED);

  const others = [view({}, record.root), view({}, record.root)];
  commit();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(others.map(other => record.nodeId(other)), [{ index: 2, gen: 1 }, { index: 3, gen: 1 }]);
    fail();
    rebuild();
  }
  assert.equal(tree().length, 2);
});

test('event acknowledgments are dropped once their target or epoch is gone', () => {
  const { record, view, commit, send, sim, fail, rebuild } = setup();
  const events = { prevent_default_mask: C.EVENT_MASK_FOCUS };
  const [leaving, staying] = [view({ events }, record.root), view({ events }, record.root)];
  commit();
  let event_seq = 0n;
  const focus = node => {
    const { structural_epoch } = sim;
    const target_node = record.nodeId(node);
    assert.deepEqual(sim.dispatchTreeEvent({
      root_id: 1, root_incarnation: 1n, structural_epoch, event_seq: ++event_seq,
      event_kind: C.EV_FOCUS, focus_kind: 1, target_node, related_node: null,
    }), { status: 'delivered', ack_required: true });
    return { structural_epoch, node_id: target_node, event_seq, event_bit: C.EVENT_MASK_FOCUS, prevented: true };
  };

  record.acknowledgeEvent(leaving, focus(leaving));
  record.acknowledgeEvent(staying, focus(staying));
  const late = focus(leaving);
  record.removeChild(record.root, leaving);
  assert.deepEqual(kinds(commit()), ['EventAck', 'DeleteSubtree']);
  record.acknowledgeEvent(leaving, late);
  assert.deepEqual(commit().ops, []);
  assert.equal(sim.pending_event_acks.size, 0);

  // A split must not send the answer in an earlier commit than the delete.
  const [parent, child] = [view({}, record.root), view({ events })];
  record.insertBefore(parent, child);
  commit();
  record.acknowledgeEvent(child, focus(child));
  record.removeChild(record.root, parent);
  const long = 'a'.repeat(C.MAX_STRING_BYTES);
  for (let bytes = 0; bytes <= C.MAX_COMMIT_PAYLOAD_BYTES; bytes += long.length) view(props({ long }), record.root);
  const commits = record.seal();
  assert.ok(commits.length > 1);
  assert.ok(!commits.some(sealed => kinds(sealed).includes('EventAck')));
  send(commits);
  assert.equal(sim.pending_event_acks.size, 0);
  while (record.root.last !== staying) record.removeChild(record.root, record.root.last);
  commit();

  // The same container under a new ID is a new target, in a new slot or in a used one.
  for (const acknowledges of [false, true]) {
    const portal = record.createPortalContainer({ events });
    record.insertBefore(portal, view());
    commit();
    const first = focus(portal);
    const { index } = first.node_id;
    record.removeChild(portal, portal.first);
    if (acknowledges) commit();
    else send(record.seal());
    record.insertBefore(portal, view());
    commit();
    assert.equal(record.nodeId(portal).index === index, acknowledges);
    record.acknowledgeEvent(portal, first);
    assert.deepEqual(commit().ops, []);
    record.acknowledgeEvent(portal, focus(portal));
    assert.deepEqual(kinds(commit()), ['EventAck']);
    record.removeChild(portal, portal.first);
    commit();
  }

  // From the first rebuild on, the node has the same ID in every epoch.
  for (const same of [false, true]) {
    const old = focus(staying);
    record.acknowledgeEvent(staying, old);
    fail();
    rebuild();
    assert.equal(record.nodeId(staying).index === old.node_id.index, same);
    assert.deepEqual(commit().ops, []);
    record.acknowledgeEvent(staying, old);
    assert.deepEqual(commit().ops, []);
  }
});

test('a change that throws leaves the record as it was', () => {
  const { record, view, commit, fail, rebuild, tree } = setup();
  const parent = view(props({ a: '1' }), record.root);
  const child = view({}, parent);
  const removed = view({}, parent);
  record.removeChild(parent, removed);
  const label = record.createNode(C.NODE_KIND_TEXT_SPAN, text('old'));
  record.insertBefore(parent, label);
  commit();
  const before = tree();
  const other = new TreeRecord();
  const foreign = other.createNode(C.NODE_KIND_VIEW, {});
  other.insertBefore(other.root, foreign);
  other.seal();
  assert.deepEqual(foreign.sealed.id, record.nodeId(parent)); // The same ID means another node there.
  assert.equal(record.nodeId(foreign), null);
  const answer = { structural_epoch: 1n, node_id: record.nodeId(parent), event_seq: 1n, event_bit: 1, prevented: false };
  const loose = view();
  const inner = view({}, loose);
  const lone = '\ud800';

  for (const change of [
    () => record.update(parent, { ...props({ a: '2', b: lone }) }),
    () => record.update(parent, { ...props({ a: '2' }), name: 'x', a11y: { label: lone } }),
    () => record.update(parent, { ...props({ a: '2' }), a11y: { role: C.A11Y_ROLE_MAX_V1 + 1 } }),
    () => record.update(parent, { ...props({ a: '2' }), events: { bubble_mask: 1 << 16 } }),
    () => record.update(parent, { style: new Map([[C.STYLE_PROP_MAX_V1 + 1, { kind: 'Int32', value: 1 }]]) }),
    () => record.update(parent, text('a view has no text')),
    () => record.update(label, text(lone)),
    () => record.createNode(C.NODE_KIND_INPUT, text('typed')),
    () => record.createNode(99, {}),
    () => record.insertBefore(record.root, child), // Still under its first parent.
    () => record.insertBefore(parent, removed),
    () => record.insertBefore(child, parent),
    () => record.insertBefore(parent, parent),
    () => record.insertBefore(parent, loose, parent),
    () => record.insertBefore(parent, child, child),
    () => record.insertBefore(parent, loose, removed),
    () => record.insertBefore(parent, foreign),
    () => record.insertBefore(other.root, loose),
    () => record.insertBefore(foreign, loose),
    () => record.insertBefore(parent, record.root),
    () => record.insertBefore(parent, record.createPortalContainer()),
    () => record.insertBefore(inner, loose),
    () => record.createPortalContainer(props({ a: lone })),
    () => record.update(foreign, props({ a: '2' })),
    () => record.setHidden(foreign, true),
    () => record.removeChild(other.root, foreign),
    () => record.acknowledgeEvent(foreign, answer),
    () => record.update(record.root, props({ a: '2' })),
    () => record.setHidden(record.root, true),
    () => record.acknowledgeEvent(record.root, answer),
  ]) assert.throws(change, undefined, change.toString());

  // React also removes a child whose placement threw.
  record.removeChild(record.root, child);
  record.removeChild(parent, removed);
  record.removeChild(parent, loose);

  // Make the next commit look at these nodes again.
  for (const node of [parent, child, label]) record.setHidden(node, false);
  assert.deepEqual(commit().ops, []);
  assert.deepEqual(tree(), before);
  assert.deepEqual(other.seal()[0].ops, []);
  // A rebuild also shows a node that the record lost without saying so.
  fail();
  rebuild();
  assert.deepEqual(tree(), before);
});

test('replacing more properties than one patch can hold', () => {
  const { record, view, commit, tree } = setup();
  const many = prefix => Object.fromEntries(Array.from({ length: C.MAX_PROPS_PER_OP }, (_, i) => [`${prefix}${i}`, prefix]));
  const node = view(props(many('a')), record.root);
  commit();
  record.update(node, props(many('b')));
  commit();
  assert.deepEqual(tree()[0].props, many('b'));
  assert.throws(() => record.update(node, props({ ...many('b'), extra: '' })), RangeError);
});

test('a patch over the byte limit is sent as a replacement', () => {
  const { record, view, send, tree } = setup();
  const commit = () => {
    const commits = record.seal();
    send(commits);
    return commits.flatMap(({ ops }) => ops);
  };
  const long = letter => letter.repeat(C.MAX_STRING_BYTES);
  const named = letters => ({ props: new Map([...letters].map(letter => [long(letter), { kind: 'Null' }])) });
  const node = view(named('abc'), record.root);
  commit();
  record.update(node, named('de')); // Three names to remove and two to add.
  commit();
  assert.deepEqual(Object.keys(tree()[0].props), [long('d'), long('e')]);
  record.update(node, named('d'));
  assert.deepEqual(commit().map(op => op.mode_flags), [C.PROPS_MODE_PATCH]);

  const styled = (entries, id) => ({ style_table: { version: 1, id }, style: new Map(entries) });
  const small = Array.from({ length: C.STYLE_PROP_MAX_V1 }, (_, i) => [i + 1, { kind: 'Int32', value: i }]);
  record.update(node, styled(small, 1));
  commit();
  record.update(node, styled(small.slice(1), 1));
  assert.deepEqual(commit().map(op => op.overrides), [[{ prop_id: 1, kind: 'Unset' }]]);
  // As much text as one node can take: 13 bytes create it, 21 begin its styles and each style has 8 more.
  const rest = C.MAX_COMMIT_PAYLOAD_BYTES - 3 * C.MAX_STRING_BYTES - 13 - 21 - 4 * 8;
  const large = [long('a'), long('b'), long('c'), 'd'.repeat(rest)].map((value, i) => [i + 1, { kind: 'String', value }]);
  assert.throws(() => record.update(node, styled([...large, [5, { kind: 'Int32', value: 0 }]], 2)), RangeError);
  record.update(node, styled(large, 2));
  commit();
  const [{ style, table }] = tree();
  assert.deepEqual([Object.keys(style), table], [['1', '2', '3', '4'], [1, 2]]);
});

test('rebuilding an empty tree gives one empty commit', () => {
  const { record, view, commit, fail, rebuild, tree } = setup();
  fail();
  assert.deepEqual(rebuild(), [{ structural_epoch: 2n, commit_seq: 1n, ops: [] }]);
  // The next commit takes the next sequence.
  view({}, record.root);
  assert.equal(commit().commit_seq, 2n);
  assert.equal(tree().length, 1);
  for (const epoch of [2n, 2n ** 64n]) assert.throws(() => record.rebuild(epoch), RangeError);
  for (const epoch of [-1n, 2n ** 64n]) assert.throws(() => new TreeRecord(epoch), RangeError);
});

test('changes sealed or left unsealed before a rebuild are all in it', () => {
  const { record, view, commit, fail, rebuild, tree } = setup();
  const a = view({ ...props({ a: '1' }), name: 'a' }, record.root);
  const b = view({ a11y: { controls: 'a' } }, record.root);
  commit();
  fail();
  record.update(a, { ...props({ a: '2' }), name: 'a' });
  record.seal(); // Fails with the epoch, so it is never sent.
  record.removeChild(record.root, b);
  view(props({ c: '3' }), record.root, a);
  rebuild();
  assert.deepEqual(tree().map(node => node.props), [{ c: '3' }, { a: '2' }]);
  assert.ok(tree().every(node => !node.a11y), 'a removed node was described');
  assert.deepEqual(commit().ops, []);
});

test('changes over the operation limit are sealed and rebuilt in several commits', () => {
  const { record, view, commit, send, sim, fail, rebuild, tree } = setup();
  const old = view({}, record.root);
  commit();
  record.removeChild(record.root, old);
  const list = view({}, record.root);
  for (let i = 0; i < 25_000; i++) view({ ...props({ i: `${i}` }), name: `n${i}`, a11y: { controls: `n${i + 1}` } }, list);
  const [first, second, ...others] = record.seal();
  assert.deepEqual([first.commit_seq, second.commit_seq, others.length], [2n, 3n, 0]);
  assert.equal(first.ops.length, C.MAX_OPS_PER_COMMIT);
  assert.equal(second.ops.at(-1).kind, 'DeleteSubtree');

  // The delete is in the second commit, so accepting the first frees nothing.
  send([first]);
  record.acknowledgeCommit(1n, sim.latest_applied_commit, sim.acked_delete_seq);
  const last = view({}, record.root);
  const third = record.seal();
  assert.deepEqual(record.nodeId(last), { index: 25_003, gen: 1 });
  send([second, ...third]);

  const before = tree();
  const { children } = before[0];
  assert.deepEqual(children.map(node => node.props.i), Array.from({ length: 25_000 }, (_, i) => `${i}`));
  assert.equal(children[0].a11y.controls, '0.1');
  fail();
  assert.equal(rebuild().length, 2);
  assert.deepEqual(tree(), before);
});

test('changes over the byte limit are sealed and rebuilt in several commits', () => {
  const { record, view, send, fail, rebuild, tree } = setup();
  // Two UTF-16 units and four bytes each, up to the longest string allowed.
  const long = '😺'.repeat(C.MAX_STRING_BYTES / 4);
  for (let i = 0; i < 5; i++) view(props({ long }), record.root);
  const commits = record.seal();
  assert.equal(commits.length, 3); // Two strings fit in one commit.
  send(commits);
  const before = tree();
  assert.ok(before.every(node => node.props.long === long) && before.length === 5);
  fail();
  assert.equal(rebuild().length, commits.length);
  assert.deepEqual(tree(), before);

  // Plain letters take a third of the space that is set aside for them.
  const letters = 'x'.repeat(C.MAX_STRING_BYTES);
  record.update(record.root.first, props({ a: letters, b: letters, c: letters }));
  assert.deepEqual(record.seal().map(kinds), [['SetProps']]);
});

test('everything but text counts towards the byte limit too', () => {
  const { record, view, commit, send, tree } = setup();
  const nodes = Array.from({ length: 400 }, () => view({}, record.root));
  record.update(nodes[0], { name: 'a' });
  commit();
  // Three bytes per UTF-16 unit, so nothing is set aside that the text does not use. The text
  // fits in one commit. The rest of each operation is what takes it over.
  const label = '字'.repeat(13_955);
  assert.ok(nodes.length * 3 * label.length < C.MAX_COMMIT_PAYLOAD_BYTES);
  for (const node of nodes) {
    record.update(node, {
      ...node.fields, a11y: { label, labelled_by: 'a', described_by: 'a', controls: 'a', active_descendant: 'a' },
    });
  }
  const commits = record.seal();
  assert.equal(commits.length, 2);
  send(commits);
  assert.ok(tree().every(({ a11y }) => a11y.label === label && a11y.active_descendant === '0'));
});

test('a portal keeps its place while its content is replaced', () => {
  const { record, view, commit, tree } = setup();
  const [first, second] = [record.createPortalContainer(), record.createPortalContainer()];
  const old = view(props({ in: 'first' }), first);
  view(props({ in: 'second' }), second);
  view(props({ in: 'root' }), record.root);
  commit();
  const layout = () => tree().map(node => node.props.in ?? node.children.map(child => child.props.in));
  assert.deepEqual(layout(), ['root', ['first'], ['second']]);

  record.removeChild(first, old);
  const next = view(props({ in: 'new' }), first);
  view(props({ in: 'end' }), record.root);
  commit();
  assert.deepEqual(layout(), ['root', 'end', ['new'], ['second']]);

  // An empty container leaves the tree and comes back as a new node at the end.
  record.removeChild(first, next);
  commit();
  assert.deepEqual(layout(), ['root', 'end', ['second']]);
  assert.equal(record.nodeId(first), null);
  view(props({ in: 'again' }), first);
  commit();
  assert.deepEqual(layout(), ['root', 'end', ['second'], ['again']]);
});

test('nodes React discards or removes can be collected', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc');
  const { record, view, commit } = setup();
  const refs = [];
  (() => {
    refs.push(new WeakRef(view()));
    const removed = view({ name: 'a', a11y: { controls: 'a' } }, record.root);
    refs.push(new WeakRef(removed));
    commit();
    record.removeChild(record.root, removed);
    commit();
  })();
  await new Promise(resolve => setImmediate(resolve)); // A WeakRef lives until its task ends.
  collect();
  assert.deepEqual(refs.map(ref => ref.deref()), [undefined, undefined]);
});

test('an accepted edit sends nothing, and a rewritten one goes back with its revision', () => {
  for (const kind of [C.NODE_KIND_INPUT, C.NODE_KIND_TEXT_AREA]) {
    const { record, field, commit, sim, type, receive, shown } = setup();
    const node = field({ value: '' }, kind);
    assert.deepEqual(kinds(commit()), ['CreateNode', 'InsertBefore']);
    const { text } = receive(node, type(node, 'é😺'));
    record.update(node, { value: text });
    assert.deepEqual(commit().ops, []);

    receive(node, type(node, 'x'));
    record.update(node, { value: 'É😺, X' });
    const node_id = record.nodeId(node);
    assert.deepEqual(commit().ops, [
      { kind: 'SetText', node_id, text_flags: C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, ack_edit_rev: 2n, text: 'É😺, X' },
      {
        kind: 'SetEditState', node_id, ack_edit_rev: 2n, ...selectionIn('É😺, X', 6),
        ime_behavior: C.IME_BEHAVIOR_PRESERVE, edit_flags: C.EDIT_FLAG_HAS_SELECTION,
      },
    ]);
    assert.deepEqual(shown(node), ['É😺, X', 6, 6]);
    assert.equal(sim.nodes.get(node_id.index).synced_edit_rev, 2n);
  }
});

test('an update never replaces typing that JavaScript has not heard of', () => {
  const { record, field, commit, send, type, receive, shown } = setup();
  const node = field({ value: 'a' });
  commit();
  // Before JavaScript has heard of any edit at all.
  const first = type(node, 'b');
  record.update(node, { value: 'A' });
  commit();
  assert.deepEqual(shown(node), ['ba', 1, 1]);
  receive(node, first);
  // While the answer is on its way.
  record.update(node, { value: 'BA' });
  const sealed = record.seal();
  const second = type(node, 'c');
  send(sealed);
  assert.deepEqual(shown(node), ['bca', 2, 2]);
  receive(node, second);
  record.update(node, { value: 'BCA' });
  commit();
  assert.deepEqual(shown(node), ['BCA', 2, 2]);
});

test('a rejected edit is taken back, and an unrelated update leaves it alone', () => {
  const { record, field, commit, type, receive, shown } = setup();
  const node = field({ value: 'a' });
  commit();
  receive(node, type(node, 'b'));
  // React has the event, but this render does not answer it yet.
  record.update(node, { value: 'a', ...props({ tone: 'red' }) });
  assert.deepEqual(kinds(commit()), ['SetProps']);
  assert.deepEqual(shown(node), ['ba', 1, 1]);
  record.restoreValue(node);
  assert.deepEqual(kinds(commit()), ['SetText', 'SetEditState']);
  assert.deepEqual(shown(node), ['a', 0, 0]); // The caret is where it was before the edit.
  record.restoreValue(node);
  assert.deepEqual(commit().ops, []);

  // The next one is typed before the correction arrives, and then rejected too.
  receive(node, type(node, 'c'));
  record.restoreValue(node);
  const late = type(node, 'd');
  commit();
  assert.deepEqual(shown(node), ['cda', 2, 2]);
  receive(node, late);
  record.restoreValue(node);
  commit();
  assert.deepEqual(shown(node), ['a', 0, 0]);
});

test('an input React does not control keeps its text and selection through two rebuilds', () => {
  const { record, field, commit, fail, rebuild, type, select, receive, shown, sim } = setup();
  const node = field({ default_value: 'a😺b' });
  commit();
  assert.deepEqual(shown(node), ['a😺b', 0, 0]);
  receive(node, select(node, 3));
  receive(node, type(node, 'é'));
  receive(node, select(node, 5, 1)); // Backwards.
  record.update(node, { default_value: 'ignored', ...props({ tone: 'red' }) });
  assert.deepEqual(kinds(commit()), ['SetProps']);
  for (let i = 0; i < 2; i++) {
    const old = type(node, 'lost');
    fail();
    rebuild();
    receive(node, old);
    assert.deepEqual(shown(node), ['a😺éb', 5, 1]);
    assert.equal(sim.nodes.get(record.nodeId(node).index).edit_rev, 0n);
  }
  receive(node, type(node, '!'));
  fail();
  rebuild();
  assert.deepEqual(shown(node), ['a!', 2, 2]);
});

test('an answer to an edit from an older epoch does not replace newer typing', () => {
  for (const answer of ['value', 'restore']) {
    for (const typed of [false, true]) {
      const { record, field, commit, fail, rebuild, type, receive, shown } = setup();
      const node = field({ value: '' });
      commit();
      for (const text of 'abc') receive(node, type(node, text));
      fail();
      rebuild();
      assert.deepEqual(shown(node), ['abc', 3, 3]); // React has not answered, so the typing stands.
      const newer = typed && type(node, 'd');
      if (answer === 'value') record.update(node, { value: 'ABC' });
      else record.restoreValue(node);
      const [text] = commit().ops;
      assert.deepEqual([text.text_flags, text.ack_edit_rev], [C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, 0n]);
      const value = answer === 'value' ? 'ABC' : '';
      assert.equal(shown(node)[0], typed ? 'abcd' : value);
      if (!typed) continue;
      receive(node, newer);
      record.restoreValue(node);
      commit();
      assert.equal(shown(node)[0], value);
    }
  }
});

test('a rebuild sends an answer that was never sealed or never arrived', () => {
  for (const seal of [false, true]) {
    const { record, field, commit, fail, rebuild, type, receive, shown } = setup();
    const node = field({ value: '' });
    commit();
    receive(node, type(node, 'a'));
    fail();
    record.update(node, { value: 'A' });
    if (seal) record.seal();
    rebuild();
    assert.deepEqual(shown(node), ['A', 1, 1]);
  }
});

test('edits that are out of date change nothing', () => {
  const { record, field, commit, fail, rebuild, type, select, receive, shown } = setup();
  const [node, leaving] = [field({}), field({})];
  commit();
  const first = type(node, 'a');
  select(node, 0);
  const second = type(node, 'b');
  receive(node, second);
  receive(node, first);
  const last = type(leaving, 'x');
  record.removeChild(record.root, leaving);
  receive(leaving, last); // Removed, but its delete is not sealed.
  assert.deepEqual(kinds(commit()), ['DeleteSubtree']);
  receive(leaving, last);
  assert.deepEqual(commit().ops, []);
  fail();
  rebuild();
  receive(node, second);
  fail();
  rebuild();
  assert.deepEqual(shown(node), ['ba', 1, 1]);
  // A late event does not take the revision back either.
  const [older, newer] = [type(node, 'c'), type(node, 'd')];
  receive(node, newer);
  assert.equal(record.recordEdit(node, readEdit(older)), false);
  assert.equal(record.recordEdit(node, readEdit(select(node, 0))), false); // The selection is new, but not the text.
  assert.equal(record.recordEdit(node, readEdit(type(node, 'e'))), true);
  const same = readEdit(select(node, 0));
  assert.equal(record.recordEdit(node, { ...same, edit_rev: same.edit_rev + 1n }), false); // Nor with a revision of its own.
  record.update(node, { value: 'set' });
  commit();
  assert.equal(shown(node)[0], 'set');
  // A node that was never sent cannot have been edited.
  const loose = record.createNode(C.NODE_KIND_INPUT, {});
  record.recordEdit(loose, { structural_epoch: 3n, edit_rev: 1n, text: 'x', ...selectionIn('x', 1) });
  record.insertBefore(record.root, loose);
  commit();
  assert.deepEqual(shown(loose), ['', 0, 0]);
});

test('an input can be edited until React removes it or a node around it', () => {
  for (const [container, gone] of ['root', 'portal'].flatMap(name => [[name, 'outer'], [name, 'inner'], [name, 'field']])) {
    const { record, view, field, commit, fail, type } = setup();
    const outer = view({}, container === 'root' ? record.root : record.createPortalContainer());
    const inner = view({}, outer);
    const nodes = { outer, inner, field: field({ value: '' }, C.NODE_KIND_INPUT, inner) };
    commit();
    assert.equal(record.recordEdit(nodes.field, readEdit(type(nodes.field, 'a'))), true, container);
    assert.equal(record.restoreValue(nodes.field), true);
    const late = readEdit(type(nodes.field, 'b'));
    fail(); // React removes nodes now, but nothing can be sealed.
    record.removeChild(nodes[gone].parent, nodes[gone]);
    assert.equal(record.recordEdit(nodes.field, late), false, `${gone} is gone`);
    assert.equal(record.restoreValue(nodes.field), false);
  }
  // An event from an older epoch can name an ID that another kind of node has by now.
  const { record, view, commit, rebuild, fail } = setup();
  const node = view({}, record.root);
  commit();
  fail();
  rebuild();
  assert.equal(record.recordEdit(node, { structural_epoch: 1n, edit_rev: 1n, text: 'x', ...selectionIn('x', 1) }), false);
});

test('a selection event does not undo the text React sent for the same revision', () => {
  const { record, field, commit, send, fail, rebuild, type, select, receive, shown } = setup();
  const node = field({ value: '' });
  commit();
  receive(node, type(node, 'abc'));
  record.update(node, { value: 'ABC' });
  const sealed = record.seal();
  const crossing = select(node, 1); // Its text is still "abc".
  send(sealed);
  assert.deepEqual(shown(node), ['ABC', 3, 3]);
  receive(node, crossing);
  assert.deepEqual(node.input.selection, [3, 3]); // As the host has it since that commit.
  record.update(node, { value: 'abc' });
  commit();
  assert.deepEqual(shown(node), ['abc', 3, 3]);
  record.update(node, { value: 'ABC' });
  receive(node, select(node, 2)); // Before the answer is sealed.
  fail();
  rebuild();
  assert.deepEqual(shown(node), ['ABC', 2, 2]);

  // The text React sent can be too short for the selection in the event.
  receive(node, select(node, 0, 3));
  receive(node, type(node, 'abc'));
  record.update(node, { value: '😺' });
  receive(node, select(node, 1));
  fail();
  rebuild();
  assert.deepEqual(shown(node), ['😺', 2, 2]);
});

test('a selection counts again once the part of a commit with the text is accepted', () => {
  const long = letter => text(letter.repeat(C.MAX_COMMIT_PAYLOAD_BYTES * 0.2)); // Counted as three bytes for each letter, so two don't fit into one commit.
  for (const isTextFirst of [true, false]) {
    const { record, view, field, commit, send, sim, select, type, receive } = setup();
    const node = field({ value: '' });
    const others = [1, 2].map(() => record.createNode(C.NODE_KIND_TEXT, long('a')));
    for (const other of others) record.insertBefore(record.root, other);
    send(record.seal());
    receive(node, type(node, 'abc'));
    commit();
    const changes = [() => record.update(node, { value: 'ABC' }), () => { for (const other of others) record.update(other, long('b')); }];
    for (const change of isTextFirst ? changes : changes.reverse()) change();
    const [first, second, ...rest] = record.seal();
    assert.deepEqual([first, second].map(part => kinds(part).includes('SetEditState')), [isTextFirst, !isTextFirst]);
    assert.equal(rest.length, 0);
    const accept = () => record.acknowledgeCommit(1n, sim.latest_applied_commit, 0n);
    if (isTextFirst) send([first]);
    const edit = select(node, 1);
    if (!isTextFirst) send([first]);
    accept();
    receive(node, edit);
    assert.deepEqual(node.input.selection, isTextFirst ? [1, 1] : [3, 3]);
    send([second]);
    accept();
    receive(node, select(node, 2));
    assert.deepEqual(node.input.selection, [2, 2]);
  }
});

test('the caret stays beside what React left as it was', () => {
  const { record, field, commit, type, select, receive, shown } = setup();
  const node = field({ value: '' });
  commit();
  for (const [typed, caret, text, expected] of [
    ['12x3', 3, '123', 2], ['ONxTWO', 3, 'ONXTWO', 3], ['abxcde', 3, 'abxcd', 3], ['12345', 4, '12,345', 5], ['one', 2, 'ONE', 2],
    ['5', 1, '5 €', 3], ['aaXa', 3, 'aaa', 2], ['hello', 0, '', 0],
  ]) {
    receive(node, select(node, 0, shown(node)[0].length));
    receive(node, type(node, typed));
    receive(node, select(node, caret));
    record.update(node, { value: text });
    record.restoreValue(node);
    commit();
    assert.deepEqual(shown(node), [text, expected, expected], `${typed} at ${caret}`);
  }
});

test('a selection is always a place in the text it is sent with', () => {
  const texts = ['', 'a', 'é', '😺', 'a😺', '😺a', 'x😺y', '😺😺', 'abcdef'];
  const { record, field, commit, type, select, receive, shown } = setup();
  const node = field({ value: '' });
  commit();
  // `send` checks both forms of the offsets after every commit.
  for (const from of texts) {
    const places = [...Array(from.length + 1).keys()].filter(offset => from.slice(0, offset).isWellFormed());
    for (const to of texts) {
      for (const start of places) {
        for (const end of places) {
          receive(node, select(node, 0, shown(node)[0].length));
          receive(node, type(node, from));
          receive(node, select(node, start, end));
          record.update(node, { value: to });
          record.restoreValue(node);
          commit();
          const [text, ...selection] = shown(node);
          assert.equal(text, to);
          for (const [i, offset] of [start, end].entries()) if (offset === from.length) assert.equal(selection[i], to.length);
        }
      }
    }
  }
});

test('an input can start or stop being controlled', () => {
  const { record, field, commit, type, receive, shown } = setup();
  const node = field({ value: 'one', default_value: 'unused' });
  commit();
  assert.equal(shown(node)[0], 'one');
  record.update(node, {});
  assert.deepEqual(commit().ops, []);
  receive(node, type(node, 'x'));
  record.restoreValue(node); // There is no value to go back to.
  assert.deepEqual(commit().ops, []);
  record.update(node, { value: 'two' });
  commit();
  assert.equal(shown(node)[0], 'two');
});

test('an edit or value that throws changes nothing', () => {
  const { record, view, field, commit, fail, rebuild, type, receive, shown } = setup();
  const node = field({ value: 'a' });
  const other = view({}, record.root);
  commit();
  receive(node, type(node, '😺'));
  const foreign = new TreeRecord().createNode(C.NODE_KIND_INPUT, { value: 'theirs' });
  // One, two, three and four bytes, with some of three above the surrogates.
  const text = '😺éa漢！\uffff';
  const edit = { structural_epoch: 1n, edit_rev: 2n, text, ...selectionIn(text, text.length) };
  const lone = '\ud800';
  const long = 'a'.repeat(C.MAX_STRING_BYTES + 1);
  for (const change of [
    () => record.recordEdit(node, { ...edit, text: lone, ...selectionIn('', 0) }),
    () => record.recordEdit(node, { ...edit, text: long }),
    () => record.recordEdit(node, { ...edit, edit_rev: 2 }),
    () => record.recordEdit(node, { ...edit, edit_rev: 0 }), // Checked even if it is out of date.
    () => record.recordEdit(node, { ...edit, edit_rev: -1n }),
    () => record.recordEdit(node, { ...edit, edit_rev: 1n << 64n }),
    () => record.recordEdit(node, { ...edit, structural_epoch: 1 }),
    // The byte offsets are what counting up to such a place gives.
    () => record.recordEdit(node, { ...edit, sel_start_utf16: text.length + 1, sel_start_utf8: Buffer.byteLength(text) + 3 }),
    () => record.recordEdit(node, { ...edit, sel_start_utf16: -1, sel_start_utf8: 0 }),
    () => record.recordEdit(node, { ...edit, sel_end_utf16: 2.5, sel_end_utf8: 6 }),
    () => record.recordEdit(node, { ...edit, sel_end_utf16: 1, sel_end_utf8: 2 }), // Inside the pair.
    () => record.recordEdit(node, { ...edit, sel_start_utf8: 5 }),
    () => record.recordEdit(other, edit),
    () => record.recordEdit(foreign, edit),
    () => record.restoreValue(foreign),
    () => record.restoreValue(other),
    () => record.update(node, { value: lone }),
    () => record.update(node, { value: long }),
    () => record.update(node, { value: null }),
    () => record.update(node, { value: 'b', ...props({ tone: lone }) }),
    () => record.update(node, { default_value: lone }),
    () => record.update(other, { value: 'b' }),
    () => record.createNode(C.NODE_KIND_INPUT, { value: lone }),
    () => record.createNode(C.NODE_KIND_TEXT, { default_value: 'a' }),
  ]) assert.throws(change, undefined, change.toString());
  record.setHidden(node, false); // Make the next commit look at it again.
  assert.deepEqual(commit().ops, []);
  record.recordEdit(node, edit);
  fail();
  rebuild();
  assert.deepEqual(shown(node), [text, text.length, text.length]);
  record.restoreValue(node);
  commit();
  assert.deepEqual(shown(node), ['a', 1, 1]);
});

test('the longest text fits, and is never cut off from its selection', () => {
  const { record, field, view, commit, fail, rebuild, type, receive, shown } = setup();
  const long = '😺'.repeat(C.MAX_STRING_BYTES / 4);
  const node = field({});
  commit();
  receive(node, type(node, long));
  fail();
  rebuild();
  assert.deepEqual(shown(node), [long, long.length, long.length]);
  // Updates go out in this order, so the text would be the last operation that fits.
  const views = Array.from({ length: C.MAX_OPS_PER_COMMIT - 1 }, () => view({}, record.root));
  for (const sealed of record.seal()) assert.ok(sealed.ops.length <= C.MAX_OPS_PER_COMMIT);
  for (const other of views) record.setHidden(other, true);
  record.update(node, { value: 'short' });
  const [first, second] = record.seal();
  assert.equal(first.ops.length, C.MAX_OPS_PER_COMMIT - 1);
  assert.deepEqual(kinds(second), ['SetText', 'SetEditState']);
});

// Every order of typing, hearing of it, answering it, delivering commits and failing,
// up to a fixed length. States reached before are not explored again.
test('typing is safe in every short order of edits, answers, commits and failures', t => {
  const letters = 'abc';
  function start(controlled) {
    const { record, field, send, commit, fail, rebuild, type, select, receive, shown, sim } = setup();
    const node = field(controlled ? { value: '' } : { default_value: '' });
    commit();
    const events = [];
    const lane = [];
    let typed = 0; // Over the whole run.
    let edits = 0; // In this epoch, and how many of them JavaScript has heard of.
    let heard = 0;
    let latest = ''; // The last text JavaScript heard of.
    let wanted = ''; // That text, or React's answer to it.
    let tone = 0;
    const fields = value => ({ ...controlled && { value }, ...props({ tone: `${tone}` }) });
    const seal = () => lane.push({ commits: record.seal(), heard });
    const answer = value => {
      record.update(node, fields(value));
      record.restoreValue(node);
      wanted = value;
      seal();
    };
    const running = () => !sim.requires_resync;
    const steps = {
      type: [() => running() && typed < letters.length, () => {
        const frame = type(node, letters[typed++]);
        events.push({ frame, after: shown(node), edits: ++edits, epoch: sim.structural_epoch });
      }],
      select: [() => running() && shown(node)[1] > 0, () => {
        const frame = select(node, 0);
        events.push({ frame, after: shown(node), edits, epoch: sim.structural_epoch });
      }],
      hear: [() => events.length > 0, () => {
        const event = events.shift();
        const { text } = receive(node, event.frame);
        if (event.epoch !== sim.structural_epoch || event.edits === heard) return;
        heard = event.edits;
        latest = wanted = text;
      }],
      accept: [() => controlled, () => answer(latest)],
      rewrite: [() => controlled, () => answer(`😺${[...latest].at(-1) ?? ''}`)],
      reject: [() => controlled, () => answer(node.fields.value)],
      unrelated: [() => tone === 0, () => {
        tone++;
        record.update(node, fields(node.fields.value));
        seal();
      }],
      deliver: [() => running() && lane.length > 0, () => {
        const { commits, heard } = lane.shift();
        const before = shown(node);
        send(commits);
        if (edits > heard) assert.deepEqual(shown(node), before, 'newer typing was overwritten');
      }],
      fail: [() => running() && sim.structural_epoch < 3n, () => { fail(); lane.length = 0; }],
      rebuild: [() => !running(), () => {
        lane.length = edits = heard = 0;
        rebuild();
        assert.equal(shown(node)[0], wanted, 'the rebuild lost text');
      }],
    };
    const { input } = node;
    // Leaves out the counters that only grow and decide nothing here.
    const state = () => JSON.stringify([
      shown(node), sim.nodes.get(1)?.edit_rev, sim.structural_epoch, running(), events, lane,
      input, node.sealed.input_text, node.fields.value, typed, edits, heard, latest, wanted, tone,
    ], (key, value) => {
      if (key === 'frame' || key === 'commit_seq') return undefined;
      return typeof value === 'bigint' ? `${value}` : value;
    });
    const run = name => steps[name][1]();
    /** Lets everything arrive, with no more typing or answers. */
    function finish() {
      if (!running()) run('rebuild');
      while (events.length > 0) run('hear');
      while (lane.length > 0) run('deliver');
      assert.equal(shown(node)[0], wanted, 'the text is neither the value nor the latest typing');
      if (!controlled) return;
      run('reject');
      run('deliver');
      assert.equal(shown(node)[0], node.fields.value);
    }
    return { run, state, finish, choices: () => Object.keys(steps).filter(name => steps[name][0]()) };
  }

  for (const [controlled, depth] of [[true, 8], [false, 9]]) {
    const at = path => {
      const run = start(controlled);
      for (const name of path) run.run(name);
      return run;
    };
    const seen = new Set();
    let orders = 0;
    let level = [[]];
    for (let length = 0; length <= depth; length++) {
      const next = [];
      for (const path of level) {
        try {
          const run = at(path);
          orders++;
          const state = run.state();
          if (seen.has(state)) continue;
          seen.add(state);
          if (length < depth) for (const name of run.choices()) next.push([...path, name]);
          run.finish();
        } catch (error) {
          error.message = `after ${path.join(', ')}: ${error.message}`;
          throw error;
        }
      }
      level = next;
    }
    t.diagnostic(`${controlled ? 'controlled' : 'uncontrolled'}: ${seen.size} states from ${orders} orders of up to ${depth} steps`);
  }
});

test('the node of an event is found until React removes it, and only in its epoch', () => {
  const { record, view, commit, send } = setup();
  const parent = view({}, record.root);
  const child = view({}, parent);
  assert.equal(record.findNode(1n, { index: 2, gen: 1 }), null, 'before the first commit');
  commit();
  assert.equal(record.findNode(1n, { index: 2, gen: 1 }), child);
  for (const [epoch, index, gen] of [[2n, 2, 1], [1n, 2, 2], [1n, 0, 0], [1n, 3, 1]]) assert.equal(record.findNode(epoch, { index, gen }), null);
  record.removeChild(record.root, parent);
  assert.equal(record.findNode(1n, { index: 2, gen: 1 }), null, 'before its delete is sealed');
  commit();
  const next = view({}, record.root);
  commit();
  assert.deepEqual([1, 2].map(gen => record.findNode(1n, { ...record.nodeId(next), gen })), [null, next]);
  record.rebuild(2n);
  assert.equal(record.findNode(2n, record.nodeId(next)), next);
  assert.equal(record.findNode(1n, record.nodeId(next)), null);
});

test('the app can put a text into an input, and a value of React stays its own', () => {
  const { record, field, commit } = setup();
  const [free, controlled] = [field({ default_value: 'a' }), field({ value: 'b' })];
  commit();
  record.setText(free, 'c');
  record.setText(controlled, 'd');
  assert.deepEqual(kinds(commit()), ['SetText', 'SetEditState', 'SetText', 'SetEditState']);
  assert.deepEqual([free.input.text, controlled.input.text], ['c', 'd']);
  assert.equal(record.restoreValue(controlled), true);
  assert.equal(controlled.input.text, 'b');
  assert.throws(() => record.setText(free, '\ud800'));
  assert.equal(free.input.text, 'c');
});
