// Plays the golden traces of wire/v1/traces against the reference model, one step at a time.
// The verifier checks what each step expects, and gen-wire-vectors.mjs records what reaches the tree.
import {
  C,
  LaneSim,
  RootSim,
  ThreadSim,
  decodeFrame,
  encodeCommitBatch,
  encodeCommitChunk,
  encodeControlFrame,
  encodeEventFrame,
  encodeOpsPayload,
} from './wire-v1-codec.mjs';

export const traceSize = (width_milli) => ({ width_milli, height_milli: 800000, dpi_scale_milli: 2000 });

// What JavaScript decodes when it reads a message from the host.
export function overTheWire(message) {
  return decodeFrame(message.event_kind ? encodeEventFrame({ ...message, timestamp_us: 1n }) : encodeControlFrame(message));
}

const newRoot = (...args) => new RootSim(...args);

/** The roots of a scheduler trace, and `run`, which carries out a step and returns its result. */
export function openSchedulerTrace(trace, makeRoot = newRoot, thread = new ThreadSim(trace.font_epoch)) {
  const sims = new Map((trace.roots ?? [trace.root_id]).map((root_id) => [root_id, makeRoot(root_id,
    BigInt(trace.root_incarnation), BigInt(trace.structural_epoch), BigInt(trace.resize_epoch), traceSize(1000000))]));
  for (const slot of trace.pre_advance_slots ?? []) {
    sims.get(trace.root_id).preAdvanceSlot(slot.index, slot.gen, slot.state, 0n);
  }
  for (const sim of sims.values()) thread.mount(sim);
  let eventSeqCounter = 1n;
  let queued, dequeued;

  function run(step) {
    const root = step.root ?? trace.root_id;
    let sim = sims.get(root);
    let res;
    if (step.action === 'apply_commit') {
      const frameBytes = encodeCommitBatch(
        {
          root_id: step.root_id ?? sim.root_id,
          root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
          structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
          commit_seq: BigInt(step.commit_seq),
        },
        step.ops
      );
      res = sim.applyCommitFrameBytes(frameBytes, step.binding);
    } else if (step.action === 'bind_commit') {
      res = sim.bindCommit(step.binding);
    } else if (step.action === 'deliver_bytes') {
      res = sim.applyCommitFrameBytes(new Uint8Array(Buffer.from(step.frame_hex, 'hex')), step.binding);
    } else if (step.action === 'transport_abort') {
      res = sim.abortCommit(step.binding);
    } else if (step.action === 'dequeue_measure') {
      res = sim.dequeueMeasure(step.request_id);
    } else if (step.action === 'stage_chunk') {
      // Encode and decode as a genuine BRW1 binary commit chunk frame!
      const payload = new Uint8Array(Buffer.from(step.payload_hex, 'hex'));
      const frameBytes = encodeCommitChunk({
        root_id: step.root_id ?? sim.root_id,
        root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
        structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
        commit_seq: BigInt(step.commit_seq),
        chunk_index: step.chunk_index,
        chunk_count: step.chunk_count,
        op_count: step.op_count,
        payload,
      });
      res = sim.applyCommitFrameBytes(frameBytes, step.binding);
    } else if (step.action === 'capture') {
      queued = encodeEventFrame(step.event);
      dequeued = decodeFrame(queued, C.FRAME_KIND_EVENT);
      res = { status: 'captured' };
    } else if (step.action === 'dispatch_queued') {
      res = sim.dispatchTreeEvent(decodeFrame(queued, C.FRAME_KIND_EVENT));
    } else if (step.action === 'dispatch_dequeued') {
      res = sim.dispatchTreeEvent(dequeued);
    } else if (step.action === 'dispatch') {
      res = sim.dispatchTreeEvent(decodeFrame(encodeEventFrame(step.event), C.FRAME_KIND_EVENT));
    } else if (step.action === 'measure_req') {
      const frameBytes = encodeControlFrame({
        ctrl_kind: C.CTRL_MEASURE_REQ,
        root_id: step.root_id ?? sim.root_id,
        root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
        structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
        resize_epoch: BigInt(step.resize_epoch),
        commit_seq: BigInt(step.commit_seq),
        request_id: BigInt(step.request_id),
        node_id: step.node_id,
      });
      const decoded = decodeFrame(frameBytes, C.FRAME_KIND_CONTROL);
      res = sim.requestMeasure({ ...decoded, defer_until_resize: Boolean(step.defer_until_resize) });
    } else if (step.action === 'resize') {
      const frameBytes = encodeEventFrame({
        event_kind: C.EV_RESIZE,
        root_id: step.root_id ?? sim.root_id,
        root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
        event_seq: eventSeqCounter++,
        timestamp_us: 1000n * eventSeqCounter,
        old_resize_epoch: BigInt(step.old_resize_epoch),
        new_resize_epoch: BigInt(step.new_resize_epoch),
        width_milli: 1280000,
        height_milli: 800000,
        dpi_scale_milli: 2000,
      });
      const decoded = decodeFrame(frameBytes, C.FRAME_KIND_EVENT);
      res = sim.resize(decoded);
    } else if (step.action === 'present_auth') {
      const frameBytes = encodeControlFrame({
        ctrl_kind: C.CTRL_PRESENT_AUTH,
        ctrl_flags: step.ctrl_flags ?? 0,
        root_id: step.root_id ?? sim.root_id,
        root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
        structural_epoch: BigInt(step.structural_epoch ?? sim.structural_epoch),
        resize_epoch: BigInt(step.resize_epoch),
        commit_seq: BigInt(step.commit_seq),
      });
      const decoded = decodeFrame(frameBytes, C.FRAME_KIND_CONTROL);
      res = sim.authorizePresent(decoded);
    } else if (step.action === 'resync') {
      res = sim.resync(step.target);
    } else if (step.action === 'close') {
      const frameBytes = encodeEventFrame({
        event_kind: C.EV_CLOSE,
        root_id: step.root_id ?? sim.root_id,
        root_incarnation: BigInt(step.root_incarnation ?? sim.root_incarnation),
        event_seq: eventSeqCounter++,
        timestamp_us: 1000n * eventSeqCounter,
        close_reason: C.CLOSE_REASON_USER,
      });
      res = sim.close(decodeFrame(frameBytes, C.FRAME_KIND_EVENT));
    } else if (step.action === 'remount') {
      sim = makeRoot(root, BigInt(step.root_incarnation), 1n, 1n, traceSize(1000000));
      sims.set(root, sim);
      thread.mount(sim);
      res = { status: 'remounted' };
    } else if (step.action === 'size') {
      res = thread.resize(root, traceSize(step.width_milli));
    } else if (step.action === 'font') {
      res = thread.changeFont({ dpi_scale_milli: step.dpi_scale_milli });
    } else if (step.action === 'read') {
      res = thread.read(root);
    } else {
      throw new Error(`Unknown trace action ${step.action}`);
    }
    return { root, sim, res };
  }
  return { thread, sims, run };
}

/** The lane of a lane trace, and `run`, which carries out a step and returns its result. */
export function openLaneTrace(trace, makeRoot = newRoot, lane = new LaneSim(trace)) {
  const actions = {
    mount: (key, _, label) => ({ status: 'mounted', key: lane.mount(makeRoot(label.root_id, label.root_incarnation, 1n, 1n, traceSize(1000000))) }),
    send_chunk: (key, { ops, chunk, commit_seq, frame_hex }, label) => {
      const binding = { ...label, commit_seq: BigInt(commit_seq) };
      if (frame_hex) return lane.sendChunk(key, binding, new Uint8Array(Buffer.from(frame_hex, 'hex')));
      const payload = encodeOpsPayload(ops);
      const [chunk_index, chunk_count] = chunk;
      const cut = (part) => Math.floor((payload.length * part) / chunk_count);
      return lane.sendChunk(key, binding, encodeCommitChunk({ ...binding, chunk_index, chunk_count, op_count: ops.length,
        payload: payload.slice(cut(chunk_index), cut(chunk_index + 1)) }));
    },
    abort: (key, { commit_seq }, label) => lane.abort(key, { ...label, commit_seq: BigInt(commit_seq) }),
    resync: (key, _, label) => lane.resync(key, label),
    present: (key, { resize_epoch, commit_seq, ctrl_flags }, label) =>
      lane.present(key, overTheWire({ ctrl_kind: C.CTRL_PRESENT_AUTH, ctrl_flags, ...label, resize_epoch, commit_seq })),
    measure: (key, { resize_epoch, commit_seq, request_id, node_id }, label) =>
      lane.measure(key, overTheWire({ ctrl_kind: C.CTRL_MEASURE_REQ, ...label, resize_epoch, commit_seq, request_id, node_id })),
    close: (key) => lane.close(key),
    read: (key) => ({ message: lane.read(key) }),
    step: () => lane.step(),
    size: (key, { width_milli }) => lane.resize(key, traceSize(width_milli)),
    font: (_, { dpi_scale_milli }) => lane.changeFont({ dpi_scale_milli }),
    dispatch: (key, { target_node }, { structural_epoch }) =>
      lane.dispatch(key, { event_kind: C.EV_KEY, phase: C.KEY_PHASE_DOWN, structural_epoch, target_node }),
    edit: (key, { target_node, edit_rev, text, caret }, { structural_epoch }) => {
      const edit = { edit_rev: BigInt(edit_rev), text, sel_start_utf8: caret, sel_end_utf8: caret, sel_start_utf16: caret, sel_end_utf16: caret };
      const res = lane.dispatch(key, { event_kind: C.EV_INPUT, input_kind: C.INPUT_KIND_OPTIMISTIC, structural_epoch, target_node, ...edit });
      if (res.status === 'delivered') lane.recordLocalEdit(key, target_node, edit);
      return res;
    },
    close_root: (key, { close_reason }) => lane.closeRoot(key, close_reason),
  };

  function run(step) {
    const [root_id, mounted] = (step.key ?? '').split('/');
    const label = { root_id: Number(root_id), root_incarnation: BigInt(mounted ?? 0), structural_epoch: BigInt(step.structural_epoch ?? 1) };
    return { label, res: actions[step.action](step.key, step, label) };
  }
  return { lane, run };
}
