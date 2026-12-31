// Records what reaches the retained tree when the reference model plays the golden commits and traces, and
// writes it as pkg/core/src/commits_fixture_tests.blood. gen-wire-vectors.mjs calls it.
//
// Commits that fail before their payload is complete and next in sequence belong to the scheduler, so they
// are not recorded. A payload that is a golden vector is named and not copied.
import assert from 'node:assert/strict';
import { C, RootSim, encodeOpsPayload } from './wire-v1-codec.mjs';
import { openLaneTrace, openSchedulerTrace } from './trace-player.mjs';

const NULL_ID = { index: 0, gen: 0 };
const hex = (bytes) => Buffer.from(bytes).toString('hex');

class RecordingRoot extends RootSim {
  constructor(...args) {
    super(...args);
    this.steps = [];
  }

  start(applied = 0n) {
    this.latest_applied_commit = applied;
    this.first = `root(${this.root_id}, ${this.root_incarnation}, ${this.structural_epoch}, ${applied})`;
  }

  state() {
    return `${this.canonicalTreeHashHex()}, "${this.allocatorSnapshot()}"`;
  }

  preAdvanceSlot(index, gen, state = C.SLOT_STATE_REUSABLE, seq = 0n) {
    super.preAdvanceSlot(index, gen, state, seq);
    this.steps.push({ line: `preset(${index}, ${gen}, ${state})` });
  }

  dispatchTreeEvent(ev) {
    const res = super.dispatchTreeEvent(ev);
    if (res.ack_required) this.recordPending();
    return res;
  }

  recordLocalEdit(node_id, edit) {
    const isStored = super.recordLocalEdit(node_id, edit);
    if (isStored) this.steps.push({ line: `typed(${node_id.index}, ${node_id.gen}, ${edit.edit_rev}, ${JSON.stringify(edit.text)}, ${edit.sel_start_utf8})` });
    return isStored;
  }

  recordPending() {
    const [seq, { node_id, event_bit }] = [...this.pending_event_acks].at(-1);
    this.steps.push({ line: `pending(${seq}, ${node_id.index}, ${node_id.gen}, ${event_bit})` });
  }

  resync(target) {
    const res = super.resync(target);
    if (res.status === 'resynced') this.steps.push({ line: `resync(${this.state()})` });
    return res;
  }

  applyDecodedOps(boundSeq, cseq, ops) {
    const isNext = cseq === this.latest_applied_commit + 1n && cseq === boundSeq;
    const before = this.state();
    const res = super.applyDecodedOps(boundSeq, cseq, ops);
    if (isNext) this.record(cseq, ops.length, encodeOpsPayload(ops), res, before);
    return res;
  }

  applyCommitFrameBytes(frame, binding) {
    const staged = this.staged_chunks?.parts ?? [];
    const before = this.state();
    const recorded = this.steps.length;
    const res = binding ? super.applyCommitFrameBytes(frame, binding) : super.applyCommitFrameBytes(frame);
    // An operation that can't be decoded never reaches applyDecodedOps.
    if (res.status === 'rejected' && (res.failed_op_index ?? C.NO_OP_INDEX) !== C.NO_OP_INDEX && this.steps.length === recorded) {
      const payload = Buffer.concat([...staged, frame.subarray(C.COMMIT_HEADER_BYTES)]);
      const op_count = new DataView(frame.buffer, frame.byteOffset).getUint32(52, true);
      this.record(BigInt(res.commit_seq), op_count, payload, res, before);
    }
    return res;
  }

  record(seq, op_count, payload, res, before) {
    // A rejected commit changes nothing. The model may close the root afterwards, but that is not the tree's work.
    const outcome = res.status === 'rejected'
      ? `rejected(${res.error_code}, ${res.failed_op_index}), ${before}`
      : `applied(${res.released_node_count}, ${res.released_image_count}, ${res.event_acks.length}), ${this.state()}`;
    this.steps.push({ payload, line: (name) => `commit(${seq}, ${op_count}, ${name}, ${outcome})` });
  }
}

// The golden commits were written to be decoded, so most of them name nodes that nothing has created.
// An earlier commit creates those here, as inputs because an input takes every operation.
function playGolden(commits) {
  return commits.map(({ name, header, ops }) => {
    const sim = new RecordingRoot(header.root_id, header.root_incarnation, header.structural_epoch);
    const seq = BigInt(header.commit_seq);
    const created = new Set();
    const setup = [];
    const pending = [];
    for (const { opcode, node_id, event_seq, event_bit } of ops) {
      if (opcode === C.OP_CREATE_NODE) created.add(node_id.index);
      if (opcode === C.OP_EVENT_ACK) pending.push([BigInt(event_seq), { node_id, event_bit }]);
      if (!node_id || created.has(node_id.index)) continue;
      created.add(node_id.index);
      if (node_id.gen > 1) sim.preAdvanceSlot(node_id.index, node_id.gen - 1);
      setup.push({ opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_INPUT, initial_flags: 0 },
        { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: node_id, before_sibling: NULL_ID });
    }
    sim.start(setup.length > 0 ? seq - 2n : seq - 1n);
    if (setup.length > 0) sim.applyDecodedOps(seq - 1n, seq - 1n, setup);
    for (const [event_seq, ack] of pending) {
      assert.ok(sim.recordPendingAck(event_seq, ack.node_id, ack.event_bit));
      sim.recordPending();
    }
    sim.applyDecodedOps(seq, seq, ops);
    return { name, sim };
  });
}

function playTraces(open, { traces }) {
  return traces.flatMap((trace) => {
    const roots = [];
    const player = open(trace, (...args) => {
      const sim = new RecordingRoot(...args);
      sim.start();
      roots.push({ name: trace.id, sim });
      return sim;
    });
    for (const step of trace.steps) player.run(step);
    return roots;
  });
}

/** `golden` lists `{ name, header, ops }`. The payload of `oversized` is built by the test, so it is not written out. */
export function treeFixtureSource({ golden, oversized, schedulerTraces, laneTraces }) {
  const names = new Map(golden.filter(({ name }) => name !== oversized)
    .map(({ name, ops }) => [hex(encodeOpsPayload(ops)), `golden("${name}")`]));
  names.set(hex(encodeOpsPayload(golden.find(({ name }) => name === oversized).ops)), 'oversized()');
  const payloads = [];
  const nameOf = (payload) => {
    const key = hex(payload);
    if (!names.has(key)) {
      names.set(key, `other(${payloads.length})`);
      payloads.push(key);
    }
    return names.get(key);
  };
  const seen = new Set();
  const roots = [
    ...playGolden(golden),
    ...playTraces(openSchedulerTrace, schedulerTraces),
    ...playTraces(openLaneTrace, laneTraces),
  ].flatMap(({ name, sim }) => {
    const lines = sim.steps.map(({ line, payload }) => (payload ? line(nameOf(payload)) : line));
    const text = [sim.first, ...lines].join('\n');
    // Many traces start with the same commits, and one copy of each history is enough.
    if (lines.length === 0 || seen.has(text)) return [];
    seen.add(text);
    return [`    // ${name}`, ...text.split('\n').map((line) => `    steps.push(${line})`)];
  });
  return [
    '/// Generated by `scripts/gen-wire-vectors.mjs` from the golden commits and traces of Wire V1.',
    '/// Do not edit manually. `scripts/verify-wire-vectors.mjs` checks that it is up to date.',
    'namespace breact.core',
    '',
    '/// Commits that reach the tree, with the outcome, canonical hash and allocator snapshot of the model.',
    'priv fn fixture_steps() -> Vec<Step> {',
    '    let steps: Vec<Step> = []',
    ...roots,
    '    steps',
    '}',
    '',
    '/// Payloads that no golden vector holds, in hex.',
    'priv const OTHER_PAYLOADS: [str; ' + payloads.length + '] = [',
    ...payloads.map((payload) => `    "${payload}",`),
    ']',
    '',
  ].join('\n');
}
