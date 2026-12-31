// One input, its record and the host's lane. The user types and moves the caret while React's answers are on
// their way. Once everything has arrived, both sides must have the same text and the same caret.
import assert from 'node:assert/strict';
import test from 'node:test';
import { C, LaneSim, RootSim } from '../../../scripts/wire-v1-codec.mjs';
import { encodeCommitFrames } from '../dist/packages/reconciler/src/commit-frames.js';
import { TreeRecord } from '../dist/packages/reconciler/src/tree-record.js';
import { moveCaret, typeOver } from './record-sim.mjs';

const root = { root_id: 1, root_incarnation: 1n };
const EVENTS = 8;

/** Named steps of the user, the host, JavaScript and React. Each returns false if it can't happen now. */
function start() {
  const host = new LaneSim({ slots: 32, events: EVENTS });
  const sim = new RootSim(1, 1n, 1n, 1n, { width_milli: 1, height_milli: 1, dpi_scale_milli: 1000 });
  const key = host.mount(sim);
  const record = new TreeRecord();
  const node = record.createNode(C.NODE_KIND_INPUT, { value: '' });
  record.insertBefore(record.root, node);
  const sent = new Map(); // What each commit says, for `state`.
  let heard = ''; // The last text that JavaScript heard of.
  let typed = 0;
  let isLost = false;
  let epoch = 1n;

  function send(commits, isDamaged = false) {
    for (const { structural_epoch, commit_seq, ops } of commits) {
      const binding = { ...root, structural_epoch, commit_seq };
      for (const frame of encodeCommitFrames({ ...binding, ops })) host.sendChunk(key, binding, isDamaged ? new Uint8Array(3) : frame);
      sent.set(`${structural_epoch}/${commit_seq}`, isDamaged ? 'lost' : ops.map(({ text, ack_edit_rev, sel_start_utf16 }) => [text, ack_edit_rev, sel_start_utf16]));
    }
  }
  const input = () => sim.nodes.get(1); // None between a resync and the commit that rebuilds the tree.
  function edit(edited) {
    const target_node = { ...input().id };
    const event = { event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC, structural_epoch: sim.structural_epoch, target_node, ...edited };
    if (host.dispatch(key, event).status !== 'delivered') return false;
    host.recordLocalEdit(key, target_node, edited);
  }
  function rebuild() {
    host.resync(key, { ...root, structural_epoch: epoch });
    const commits = record.rebuild(++epoch);
    send(commits);
    host.present(key, { ...root, structural_epoch: epoch, resize_epoch: 1n, commit_seq: commits.at(-1).commit_seq, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED });
  }
  const answer = value => {
    const isNew = value !== node.fields.value;
    record.update(node, { value });
    const mustSend = record.restoreValue(node);
    if (mustSend) send(record.seal());
    return isNew || mustSend;
  };
  const steps = {
    type: () => Boolean(input()) && typed < 2 && edit(typeOver(input(), 'ab'[typed++])),
    select: () => Boolean(input()?.text) && edit(moveCaret(input(), input().sel_start_utf16 === 0 ? input().text.length : 0)),
    host: () => host.lane.length > 0 && host.step(),
    read: () => {
      const message = host.read(key);
      if (!message) return false;
      if (message.ctrl_kind === C.CTRL_COMMIT_REJECTED) rebuild();
      else if (message.ctrl_kind) record.acknowledgeCommit(...['structural_epoch', 'commit_seq', 'acked_delete_seq'].map(field => BigInt(message[field])));
      else if (record.recordEdit(node, message)) heard = message.text;
    },
    accept: () => answer(heard),
    refuse: () => answer(''),
    rewrite: () => answer(`-${heard}`),
    lose: () => {
      if (isLost) return false;
      isLost = true;
      record.setHidden(node, false);
      send(record.seal(), true);
    },
  };
  function run(name) { return steps[name]() !== false; }
  function finish() {
    while (run('host') || run('read'));
    const { text, sel_start_utf16, sel_end_utf16 } = input();
    assert.deepEqual([node.input.text, node.input.selection], [text, [sel_start_utf16, sel_end_utf16]], 'the record and the host differ');
    assert.equal(host.free_events, EVENTS, 'room for an event was lost');
  }
  const caret = () => [input()?.text, input()?.sel_start_utf16];
  send(record.seal());
  while (run('host') || run('read'));
  /** Commits by their distance to the newest one, because the numbers themselves decide nothing. */
  const state = () => {
    const { acceptance, rejection, events } = host.roots.get(key);
    const age = seq => record.commit_seq - seq;
    const { input_text, input_seq } = node.sealed;
    return JSON.stringify([
      caret(), input()?.edit_rev, input()?.synced_edit_rev, sim.requires_resync, sim.rebuilding,
      host.lane.map(({ kind, binding }) => [kind, binding && [age(binding.commit_seq), binding.structural_epoch, sent.get(`${binding.structural_epoch}/${binding.commit_seq}`)]]),
      acceptance && [acceptance.structural_epoch, age(BigInt(acceptance.commit_seq))], Boolean(rejection),
      events.map(({ structural_epoch, edit_rev, text, sel_start_utf16 }) => [structural_epoch, edit_rev, text, sel_start_utf16]),
      node.input, node.fields.value, input_text, input_seq > record.accepted_seq && age(input_seq), age(record.accepted_seq), heard, typed, isLost, epoch,
    ], (_, value) => (typeof value === 'bigint' ? `${value}` : value));
  };
  return { names: Object.keys(steps), run, finish, state, caret, node, host };
}

const play = (app, ...names) => { for (const name of names) assert.ok(app.run(name), name); };

test('a caret from before two commits is not taken when they end with the text it was in', () => {
  const app = start();
  play(app, 'type', 'read', 'accept'); // React has "a", at revision 1.
  assert.deepEqual(app.caret(), ['a', 1]);
  play(app, 'select');
  assert.deepEqual(app.caret(), ['a', 0]);
  play(app, 'refuse', 'accept', 'host', 'host');
  // The commits won. JavaScript reads their acceptance first, and then nothing of the caret.
  assert.deepEqual(app.caret(), ['a', 1]);
  play(app, 'read');
  assert.equal(app.run('read'), false);
  assert.deepEqual(app.node.input.selection, [1, 1]);
  play(app, 'select', 'read');
  assert.deepEqual(app.node.input.selection, [0, 0], 'a caret from after them counts');
  app.finish();
});

test('a caret that JavaScript reads while such commits are on their way is not taken either', () => {
  for (const hostSteps of [0, 1]) {
    const app = start();
    play(app, 'type', 'read', 'accept', 'select', 'refuse', 'accept', 'read');
    assert.deepEqual(app.node.input.selection, [1, 1]);
    for (let i = 0; i < hostSteps; i++) play(app, 'host', 'read');
    app.finish();
    assert.deepEqual(app.caret(), ['a', 1]);
  }
});

test('the record and the host agree on text and caret after every order of typing, answers and a rebuild', t => {
  const depth = 9;
  const seen = new Set();
  let orders = 0;
  let level = [[]];
  for (let length = 0; length <= depth; length++) {
    const next = [];
    for (const path of level) {
      const app = start();
      try {
        const last = path.at(-1);
        for (const name of path.slice(0, -1)) app.run(name);
        if (last && !app.run(last)) continue;
        orders++;
        const state = app.state();
        if (seen.has(state)) continue;
        seen.add(state);
        if (length < depth) for (const name of app.names) next.push([...path, name]);
        app.finish();
      } catch (error) {
        error.message = `after ${path.join(', ')}: ${error.message}`;
        throw error;
      }
    }
    level = next;
  }
  t.diagnostic(`${seen.size} states from ${orders} orders of up to ${depth} steps`);
});
