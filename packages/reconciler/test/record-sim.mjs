// Sends what a TreeRecord seals to the Wire V1 reference model, as bytes.
import assert from 'node:assert/strict';
import { C, RootSim, decodeFrame, encodeEventFrame } from '../../../scripts/wire-v1-codec.mjs';
import { encodeCommitFrames } from '../dist/packages/reconciler/src/commit-frames.js';

export const sameId = (a, b) => a.index === b.index && a.gen === b.gen;
export const isInput = node => node.kind === C.NODE_KIND_INPUT || node.kind === C.NODE_KIND_TEXT_AREA;

/** Both forms of a selection in some text, as an event or operation carries them. */
export function selectionIn(text, start, end = start) {
  const bytes = offset => Buffer.byteLength(text.slice(0, offset));
  return { sel_start_utf8: bytes(start), sel_end_utf8: bytes(end), sel_start_utf16: start, sel_end_utf16: end };
}

/** Checks that an input's selection is a real place in its text, the same one in both forms. */
function checkSelection(node) {
  const { text, sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16 } = node;
  const selection = { sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16 };
  assert.ok(sel_start_utf16 <= text.length && sel_end_utf16 <= text.length, 'a selection is past the end');
  assert.ok(text.slice(0, sel_start_utf16).isWellFormed() && text.slice(0, sel_end_utf16).isWellFormed(), 'a selection splits a pair');
  assert.deepEqual(selection, selectionIn(text, sel_start_utf16, sel_end_utf16));
}

/**
 * The tree in the reference model as plain data. A relation becomes the path of
 * the node it points to, so trees with different IDs can be compared. Without
 * `hidden`, hidden nodes, portals with nothing to show, and relations to either
 * are left out.
 */
export function readTree(sim, { hidden = true } = {}) {
  const visible = node => !(node.flags & C.NODE_FLAG_HIDDEN)
    && (node.kind !== C.NODE_KIND_PORTAL || shown(node.children).length > 0);
  const shown = ids => ids.map(id => sim.nodes.get(id.index)).filter(node => hidden || visible(node));
  const paths = new Map();
  (function walk(ids, prefix) {
    shown(ids).forEach((node, i) => {
      paths.set(node, `${prefix}${i}`);
      walk(node.children, `${prefix}${i}.`);
    });
  })(sim.root_children, '');

  function relation(id) {
    if (id.index === 0) return null;
    const target = sim.nodes.get(id.index);
    assert.ok(target && sameId(target.id, id), 'a relation points to a deleted node');
    return paths.get(target) ?? null;
  }
  const read = node => ({
    kind: node.kind,
    flags: node.flags,
    text: node.text,
    props: Object.fromEntries([...node.props].map(([key, { value = null }]) => [key, value])),
    style: Object.fromEntries([...node.style_overrides]
      .map(([key, { value }]) => [key, ArrayBuffer.isView(value) ? [...value] : value])),
    table: [node.style_table_version, node.style_table_id],
    events: [node.capture_mask, node.bubble_mask, node.passive_mask, node.prevent_default_mask],
    a11y: node.a11y && {
      ...node.a11y,
      labelled_by: relation(node.a11y.labelled_by),
      described_by: relation(node.a11y.described_by),
      controls: relation(node.a11y.controls),
      active_descendant: relation(node.a11y.active_descendant),
    },
    children: shown(node.children).map(read),
  });
  const tree = shown(sim.root_children).map(read);
  if (hidden) assert.equal(paths.size, sim.nodes.size, 'a node was left out of the tree');
  return tree;
}

/** An edit of an input's text or selection, before anything has changed. */
const editOf = (model, text, start, end, revisions) => ({ edit_rev: model.edit_rev + revisions, text, ...selectionIn(text, start, end) });

/** The user types over the selection. */
export function typeOver(model, typed) {
  const { text, sel_start_utf16, sel_end_utf16 } = model;
  const [start, end] = [sel_start_utf16, sel_end_utf16].sort((a, b) => a - b);
  const caret = start + typed.length;
  return editOf(model, text.slice(0, start) + typed + text.slice(end), caret, caret, 1n);
}

/** The user moves the selection, which is not an edit and so has no revision of its own. */
export const moveCaret = (model, start, end = start) => editOf(model, model.text, start, end, 0n);

/** Admitting an input event does not change the input. The host does that afterwards. */
export function applyEdit(sim, model, edit) { assert.ok(sim.recordLocalEdit(model.id, edit)); }

/** The host makes an edit and tells JavaScript. Returns the event's bytes. */
function editInput(sim, model, edit) {
  const { root_id, root_incarnation, structural_epoch } = sim;
  const event_seq = sim.last_tree_event_seq + 1n;
  const event = {
    event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC, root_id, root_incarnation,
    structural_epoch, event_seq, timestamp_us: event_seq, target_node: { ...model.id }, ...edit,
  };
  assert.deepEqual(sim.dispatchTreeEvent(event), { status: 'delivered', ack_required: false });
  applyEdit(sim, model, edit);
  return encodeEventFrame(event);
}

/** Reads the bytes of an input event as the bridge takes it. */
export function readEdit(frame) {
  const event = decodeFrame(frame);
  return { ...event, structural_epoch: BigInt(event.structural_epoch), edit_rev: BigInt(event.edit_rev) };
}

/** Connects a record to its own reference root. */
export function connect(record, root_id = 1) {
  const sim = new RootSim(root_id, 1n);

  // The caller passes deletes on.
  function send(commits) {
    for (const commit of commits) {
      let result;
      for (const frame of encodeCommitFrames({ root_id, root_incarnation: 1n, ...commit })) {
        result = sim.applyCommitFrameBytes(frame);
      }
      assert.equal(result.status, 'accepted', result.error_name);
      assert.equal(result.commit_seq, commit.commit_seq.toString());
      for (const node of sim.nodes.values()) if (isInput(node)) checkSelection(node);
    }
  }

  const input = node => sim.nodes.get(record.nodeId(node).index);
  const type = (node, typed) => editInput(sim, input(node), typeOver(input(node), typed));
  const select = (node, start, end) => editInput(sim, input(node), moveCaret(input(node), start, end));
  /** JavaScript hears of an edit. Returns the event as the bridge would read it. */
  function receive(node, frame) {
    const edit = readEdit(frame);
    record.recordEdit(node, edit);
    return edit;
  }
  function shown(node) {
    const { text, sel_start_utf16, sel_end_utf16 } = input(node);
    return [text, sel_start_utf16, sel_end_utf16];
  }
  const acknowledge = () => record.acknowledgeCommit(sim.structural_epoch, sim.latest_applied_commit, sim.acked_delete_seq);
  // Whatever commit comes next does not arrive.
  function fail() {
    assert.equal(sim.abortCommit(sim.nextAttempt()).error_code, C.ERR_TRUNCATED);
  }
  // Presenting ends the recovery. Until then, another failure would close the root.
  function rebuild() {
    const { root_incarnation, structural_epoch, resize_epoch } = sim;
    assert.equal(sim.resync({ root_id, root_incarnation, structural_epoch }).status, 'resynced');
    const commits = record.rebuild(sim.structural_epoch);
    send(commits);
    acknowledge();
    const { commit_seq } = commits.at(-1);
    const frame = { root_id, root_incarnation, structural_epoch: sim.structural_epoch, resize_epoch, commit_seq };
    assert.equal(sim.authorizePresent(frame).status, 'authorized');
    return commits;
  }
  /** The selection of every input, in tree order. */
  function selections(ids = sim.root_children) {
    return ids.map(id => sim.nodes.get(id.index)).flatMap(node => [
      ...isInput(node) ? [[node.sel_start_utf16, node.sel_end_utf16]] : [], ...selections(node.children),
    ]);
  }
  return {
    sim, send, acknowledge, fail, rebuild, type, select, receive, shown, selections, tree: options => readTree(sim, options),
  };
}

/** Starts slots 1 to `count` close to the last generation, in both the record and the model. */
export function ageSlots({ slots }, sim, count, gen) {
  for (let index = 1; index <= count; index++) {
    slots.generations.set(index, gen);
    slots.free.push(index);
    sim.preAdvanceSlot(index, gen);
  }
  slots.next = count + 1;
}
