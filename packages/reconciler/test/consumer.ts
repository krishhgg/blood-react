import {
  EDIT_FLAG_HAS_SELECTION, EVENT_MASK_KEY_DOWN, IME_BEHAVIOR_PRESERVE, NODE_KIND_INPUT,
  PRESENT_FLAG_NO_CORRECTION_NEEDED, SET_TEXT_FLAG_HAS_ACK_EDIT_REV,
} from '../../../wire/v1/constants.js';
import {
  encodeCommitFrames, type Commit, type CommitOp, type EventOp, type SetEditStateOp,
  type SetTextOp, type StructuralCommit, type StructuralOp,
} from '../src/commit-frames.js';
import {
  encodeMeasureRequest, encodePresentAuthorization, type MeasureRequest, type PresentAuthorization,
} from '../src/control-frames.js';
import type { CommitIdentity, NodeId } from '../src/wire-fields.js';

const identity: CommitIdentity = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n };
const node: NodeId = { index: 1, gen: 1 };
const structuralOps: readonly StructuralOp[] = [
  { kind: 'CreateNode', node_id: node, node_kind: NODE_KIND_INPUT, initial_flags: 0 },
  { kind: 'InsertBefore', parent: null, child: node, before_sibling: null },
];
const structural: StructuralCommit = { ...identity, ops: structuralOps };
const frames: Uint8Array<ArrayBuffer>[] = encodeCommitFrames(structural);

const mask: EventOp = {
  kind: 'SetEventMask', node_id: node, capture_mask: 0, bubble_mask: EVENT_MASK_KEY_DOWN,
  passive_mask: 0, prevent_default_mask: 0,
};
const ack: EventOp = {
  kind: 'EventAck', node_id: null, event_seq: 2n, event_bit: EVENT_MASK_KEY_DOWN, prevented: false,
};
const text: SetTextOp = {
  kind: 'SetText', node_id: node, text_flags: SET_TEXT_FLAG_HAS_ACK_EDIT_REV,
  ack_edit_rev: 2n ** 53n + 1n, text: '\ufeffHello',
};
const edit: SetEditStateOp = {
  kind: 'SetEditState', node_id: node, ack_edit_rev: 0n,
  sel_start_utf8: 0, sel_end_utf8: 0, sel_start_utf16: 0, sel_end_utf16: 0,
  ime_behavior: IME_BEHAVIOR_PRESERVE, edit_flags: EDIT_FLAG_HAS_SELECTION,
};
const ops: readonly CommitOp[] = [
  ...structural.ops, mask, text, edit, ack, { ...ack, node_id: node, event_seq: 3n },
  { kind: 'MoveBefore', parent: null, child: node, before_sibling: null },
  { kind: 'SetHidden', node_id: node, hidden: true },
  { kind: 'RemoveChild', parent: null, child: node },
  { kind: 'DeleteSubtree', node_id: node },
];
const mixed: Commit = { ...identity, ops };
const mixedFrames: Uint8Array<ArrayBuffer>[] = encodeCommitFrames(mixed);
encodeCommitFrames({ ...identity, ops: [{ ...text, text_flags: 0, ack_edit_rev: 0n, text: '' }] });

const control = { ...identity, resize_epoch: 1n };
const request: MeasureRequest = { ...control, request_id: 1n, node_id: node };
const auth: PresentAuthorization = { ...control, ctrl_flags: PRESENT_FLAG_NO_CORRECTION_NEEDED };
const measurement: Uint8Array<ArrayBuffer> = encodeMeasureRequest(request);
const authorization: Uint8Array<ArrayBuffer> = encodePresentAuthorization(auth);

// @ts-expect-error Structural callers cannot include event operations.
const invalidStructural: StructuralCommit = { ...identity, ops: [mask] };
// @ts-expect-error A child is required even when removing from the root.
const missingChild: StructuralOp = { kind: 'RemoveChild', parent: null, child: null };
// @ts-expect-error SetEventMask requires a node target.
const missingTarget: EventOp = { ...mask, node_id: null };
// @ts-expect-error Event sequences are bigint counters.
const numericSequence: EventOp = { ...ack, event_seq: 2 };
// @ts-expect-error Acknowledgments require an explicit prevention decision.
const incompleteAck: EventOp = { kind: 'EventAck', node_id: node, event_seq: 2n, event_bit: EVENT_MASK_KEY_DOWN };
// @ts-expect-error Structural commits exclude text updates.
const textStructural: StructuralCommit = { ...identity, ops: [text] };
// @ts-expect-error SetText requires a non-null node.
encodeCommitFrames({ ...identity, ops: [{ ...text, node_id: null }] });
// @ts-expect-error SetText consumes a string.
encodeCommitFrames({ ...identity, ops: [{ ...text, text: new Uint8Array() }] });
// @ts-expect-error Text flags must be numbers.
encodeCommitFrames({ ...identity, ops: [{ ...text, text_flags: true }] });
// @ts-expect-error Text revisions must be bigints.
encodeCommitFrames({ ...identity, ops: [{ ...text, ack_edit_rev: 1 }] });
// @ts-expect-error Even an unacknowledged write requires an explicit revision.
encodeCommitFrames({ ...identity, ops: [{ kind: 'SetText', node_id: node, text: '', text_flags: 0 }] });
// @ts-expect-error Edit revisions must retain all 64 bits.
const numericRevision: CommitOp = { ...edit, ack_edit_rev: 1 };
// @ts-expect-error Selection offsets use numbers, unlike edit revisions.
const bigintOffset: CommitOp = { ...edit, sel_end_utf16: 1n };
// @ts-expect-error Root IDs are numbers.
encodeCommitFrames({ ...mixed, root_id: 1n });
// @ts-expect-error Measurement requests require a request ID.
encodeMeasureRequest({ ...control, node_id: node });
// @ts-expect-error Measurement request IDs are bigint counters.
encodeMeasureRequest({ ...request, request_id: 1 });
// @ts-expect-error Presentation authorizations use a bigint resize epoch.
encodePresentAuthorization({ ...auth, resize_epoch: 1 });
