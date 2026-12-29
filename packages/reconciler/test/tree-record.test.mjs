import assert from 'node:assert/strict';
import test from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { TreeRecord } from '../dist/packages/reconciler/src/tree-record.js';
import { ageSlots, connect } from './record-sim.mjs';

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
  return { record, view, commit, ...host };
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
  record.acknowledgeDeletes(1n, 1n); // The delete was in commit 2.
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
  record.acknowledgeDeletes(1n, 99n);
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
  record.acknowledgeDeletes(1n, sim.acked_delete_seq);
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
