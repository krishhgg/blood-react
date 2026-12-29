// Sends what a TreeRecord seals to the Wire V1 reference model, as bytes.
import assert from 'node:assert/strict';
import { C, RootSim } from '../../../scripts/wire-v1-codec.mjs';
import { encodeCommitFrames } from '../dist/packages/reconciler/src/commit-frames.js';

const sameId = (a, b) => a.index === b.index && a.gen === b.gen;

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
    }
  }
  const acknowledge = () => record.acknowledgeDeletes(sim.structural_epoch, sim.acked_delete_seq);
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
  return { sim, send, acknowledge, fail, rebuild, tree: options => readTree(sim, options) };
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
