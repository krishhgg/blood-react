import {
  A11Y_FIELD_ACTIVE_DESCENDANT, A11Y_FIELD_CONTROLS, A11Y_FIELD_DESCRIPTION, A11Y_FIELD_DESCRIBED_BY,
  A11Y_FIELD_LABEL, A11Y_FIELD_LABELLED_BY, A11Y_FIELD_VALUE, A11Y_OP_CLEAR_ALL, A11Y_ROLE_COMBOBOX,
  A11Y_STATE_EXPANDED,
  EDIT_FLAG_HAS_SELECTION, EVENT_MASK_KEY_DOWN, FRAME_KIND_COMMIT, IME_BEHAVIOR_PRESERVE, NODE_KIND_INPUT,
  PRESENT_FLAG_NO_CORRECTION_NEEDED, PROPS_MODE_PATCH, PROPS_MODE_REPLACE_ALL, SET_TEXT_FLAG_HAS_ACK_EDIT_REV,
  STYLE_FLAG_APPLY_TABLE, STYLE_FLAG_CLEAR_OVERRIDES, STYLE_PROP_BACKGROUND_COLOR,
} from '../../../wire/v1/constants.js';
import {
  encodeCommitFrames, type Commit, type CommitOp, type EventOp, type SetA11yOp, type SetEditStateOp,
  type PropEntry, type SetPropsOp, type SetStyleOp, type SetTextOp, type StructuralCommit, type StructuralOp,
  type StyleOverride,
} from '../src/commit-frames.js';
import {
  encodeMeasureRequest, encodePresentAuthorization, type MeasureRequest, type PresentAuthorization,
} from '../src/control-frames.js';
import type { InputEdit, NodeFields } from '../src/node-fields.js';
import {
  RootBridge, type BridgeTransport, type Measurement, type RootBridgeOptions, type RootSize,
} from '../src/root-bridge.js';
import { TreeRecord } from '../src/tree-record.js';
import type { CommitIdentity, NodeId } from '../src/wire-fields.js';

const identity: CommitIdentity = { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n };
const node: NodeId = { index: 1, gen: 1 };
const structuralOps: readonly StructuralOp[] = [
  { kind: 'CreateNode', node_id: node, node_kind: NODE_KIND_INPUT, initial_flags: 0 },
  { kind: 'InsertBefore', parent: null, child: node, before_sibling: null },
];
const structural: StructuralCommit = { ...identity, ops: structuralOps };
const frames: Uint8Array<ArrayBuffer>[] = encodeCommitFrames(structural);
// Commit flags have one valid value, so callers can omit the field or write a literal 0.
encodeCommitFrames({ ...identity, flags: 0, ops: structuralOps });
const zeroFlags: Commit = { ...identity, flags: 0, ops: structuralOps };
encodeCommitFrames(zeroFlags);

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

const entries: readonly PropEntry[] = [
  { key: 'title', kind: 'String', value: '' },
  { key: 'rows', kind: 'Int64', value: -(2n ** 63n) },
  { key: 'ratio', kind: 'Float64', value: -0 },
  { key: 'enabled', kind: 'Bool', value: false },
  { key: 'title', kind: 'Null' },
  { key: 'title', kind: 'Remove' },
];
const props: SetPropsOp = { kind: 'SetProps', node_id: node, mode_flags: PROPS_MODE_REPLACE_ALL, entries };
encodeCommitFrames({ ...identity, ops: [props, ...ops, { ...props, mode_flags: PROPS_MODE_PATCH, entries: [] }] });

const color = [0, 10, 20, 255] as const;
const overrides: readonly StyleOverride[] = [
  { prop_id: 1, kind: 'Enum', value: 0xffffffff },
  { prop_id: 2, kind: 'MilliPx', value: -500 },
  { prop_id: 3, kind: 'PercentMilli', value: 100000 },
  { prop_id: STYLE_PROP_BACKGROUND_COLOR, kind: 'ColorRGBA8', value: color },
  { prop_id: 4, kind: 'Float64', value: -0 },
  { prop_id: 5, kind: 'Int32', value: -1 },
  { prop_id: 60, kind: 'String', value: '' },
  { prop_id: 60, kind: 'Unset' },
];
const style: SetStyleOp = {
  kind: 'SetStyle', node_id: node, style_flags: STYLE_FLAG_APPLY_TABLE | STYLE_FLAG_CLEAR_OVERRIDES,
  style_table_version: 1, style_table_id: 0, overrides,
};
encodeCommitFrames({ ...identity, ops: [props, style, ...ops, { ...style, style_flags: 0, style_table_version: 0 }] });

const a11y: SetA11yOp = {
  kind: 'SetA11y', node_id: node, a11y_flags: 0, role: A11Y_ROLE_COMBOBOX,
  present_mask: A11Y_FIELD_LABEL | A11Y_FIELD_VALUE | A11Y_FIELD_DESCRIPTION |
    A11Y_FIELD_LABELLED_BY | A11Y_FIELD_DESCRIBED_BY | A11Y_FIELD_CONTROLS | A11Y_FIELD_ACTIVE_DESCENDANT,
  clear_mask: 0, state_flags: A11Y_STATE_EXPANDED, label: '', value: '\ufeff', description: 'Choose',
  labelled_by: { index: 2, gen: 3 }, described_by: null, controls: { index: 0, gen: 0 }, active_descendant: node,
};
const clearA11y: SetA11yOp = {
  kind: 'SetA11y', node_id: node, a11y_flags: A11Y_OP_CLEAR_ALL, role: 0, present_mask: 0, clear_mask: 0, state_flags: 0,
};
encodeCommitFrames({ ...identity, ops: [props, style, a11y, ...ops, clearA11y] });

const control = { ...identity, resize_epoch: 1n };
const request: MeasureRequest = { ...control, request_id: 1n, node_id: node };
const auth: PresentAuthorization = { ...control, ctrl_flags: PRESENT_FLAG_NO_CORRECTION_NEEDED };
const measurement: Uint8Array<ArrayBuffer> = encodeMeasureRequest(request);
const authorization: Uint8Array<ArrayBuffer> = encodePresentAuthorization(auth);

// @ts-expect-error Commit flags cannot be nonzero.
encodeCommitFrames({ ...identity, flags: 1, ops: structuralOps });
// @ts-expect-error The generated constant is typed as number, which is wider than literal 0.
encodeCommitFrames({ ...identity, flags: FRAME_KIND_COMMIT, ops: structuralOps });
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
// @ts-expect-error Structural commits exclude property updates.
const propsStructural: StructuralCommit = { ...identity, ops: [props] };
// @ts-expect-error Properties require a non-null target.
const missingPropsTarget: CommitOp = { ...props, node_id: null };
// @ts-expect-error Each update requires an explicit mode.
const missingMode: SetPropsOp = { kind: 'SetProps', node_id: node, entries };
// @ts-expect-error Property entries form a readonly sequence.
props.entries.push({ key: 'title', kind: 'Null' });
// @ts-expect-error Keys are readonly.
entries[0]!.key = 'other';
// @ts-expect-error Int64 requires an exact bigint.
const numericProp: PropEntry = { key: 'n', kind: 'Int64', value: 1 };
// @ts-expect-error Float64 requires a number.
const bigintProp: PropEntry = { key: 'n', kind: 'Float64', value: 1n };
// @ts-expect-error Boolean properties do not coerce numbers.
const numericBool: PropEntry = { key: 'b', kind: 'Bool', value: 1 };
// @ts-expect-error String properties require a value.
const missingString: PropEntry = { key: 's', kind: 'String' };
// @ts-expect-error Neither deletion nor explicit null carries a value.
const removePayload: PropEntry = { key: 'n', kind: 'Remove', value: null };
// @ts-expect-error Null still needs a string key.
const numericKey: PropEntry = { key: 1, kind: 'Null' };
// @ts-expect-error Structural commits exclude style updates.
const styleStructural: StructuralCommit = { ...identity, ops: [style] };
// @ts-expect-error Style updates require a non-null node.
const missingStyleTarget: CommitOp = { ...style, node_id: null };
// @ts-expect-error Table fields are required even when the flags are zero.
const missingTable: SetStyleOp = { kind: 'SetStyle', node_id: node, style_flags: 0, overrides };
// @ts-expect-error A table ID is a number.
const bigintTable: CommitOp = { ...style, style_table_id: 1n };
// @ts-expect-error The style operation is readonly.
style.style_flags = 0;
// @ts-expect-error Overrides form a readonly sequence.
style.overrides.push({ prop_id: 1, kind: 'Unset' });
// @ts-expect-error Override fields are readonly.
overrides[0]!.prop_id = 1;
// @ts-expect-error The property ID is numeric.
const namedStyle: StyleOverride = { prop_id: 'width', kind: 'Unset' };
// @ts-expect-error Unset carries no payload.
const unsetPayload: StyleOverride = { prop_id: 1, kind: 'Unset', value: 0 };
// @ts-expect-error Numeric overrides require a number.
const bigintStyle: StyleOverride = { prop_id: 1, kind: 'MilliPx', value: 1n };
// @ts-expect-error Strings require a payload.
const absentStyleString: StyleOverride = { prop_id: 1, kind: 'String' };
// @ts-expect-error Style strings do not coerce numbers.
const numericStyleString: StyleOverride = { prop_id: 1, kind: 'String', value: 1 };
// @ts-expect-error RGBA requires all four channels.
const rgb: StyleOverride = { prop_id: 1, kind: 'ColorRGBA8', value: [1, 2, 3] };
// @ts-expect-error RGBA cannot have a fifth channel.
const extraChannel: StyleOverride = { prop_id: 1, kind: 'ColorRGBA8', value: [1, 2, 3, 4, 5] };
if (overrides[0]?.kind === 'ColorRGBA8') {
  // @ts-expect-error The channel tuple is readonly.
  overrides[0].value[0] = 1;
}
// @ts-expect-error Structural commits exclude accessibility updates.
const a11yStructural: StructuralCommit = { ...identity, ops: [a11y] };
// @ts-expect-error Only relation fields accept null IDs.
const nullA11yTarget: CommitOp = { ...a11y, node_id: null };
const { role, state_flags, ...a11yHeader } = clearA11y;
// @ts-expect-error Role is required even when its bit is absent.
const missingRole: SetA11yOp = { ...a11yHeader, state_flags };
// @ts-expect-error State is required even when its bit is absent.
const missingState: SetA11yOp = { ...a11yHeader, role };
// @ts-expect-error Masks must be numbers.
const bigintMask: CommitOp = { ...a11y, present_mask: 1n };
// @ts-expect-error Flags must be numbers.
const booleanFlags: CommitOp = { ...a11y, a11y_flags: false };
// @ts-expect-error Labels must be strings.
const numericLabel: CommitOp = { ...a11y, label: 1 };
// @ts-expect-error Relations require a generation.
const partialRelation: CommitOp = { ...a11y, controls: { index: 2 } };
// @ts-expect-error Header fields are readonly.
a11y.state_flags = 0;
// @ts-expect-error Optional fields are readonly.
a11y.active_descendant = null;
// @ts-expect-error Root IDs are numbers.
encodeCommitFrames({ ...mixed, root_id: 1n });
// @ts-expect-error Measurement requests require a request ID.
encodeMeasureRequest({ ...control, node_id: node });
// @ts-expect-error Measurement request IDs are bigint counters.
encodeMeasureRequest({ ...request, request_id: 1 });
// @ts-expect-error Presentation authorizations use a bigint resize epoch.
encodePresentAuthorization({ ...auth, resize_epoch: 1 });

// Whatever a tree record seals can be encoded as it is.
const record = new TreeRecord();
const fields: NodeFields = {
  name: 'title',
  props: new Map([['tone', { kind: 'String', value: 'plain' }]]),
  style: new Map([[1, { kind: 'MilliPx', value: 1000 }]]),
  a11y: { role: 7, labelled_by: 'title' },
};
record.insertBefore(record.root, record.createNode(1, fields));
for (const commit of [...record.seal(), ...record.rebuild(2n)]) {
  encodeCommitFrames({ root_id: 1, root_incarnation: 1n, ...commit });
}
// @ts-expect-error A property is removed by leaving it out.
record.createNode(1, { props: new Map([['tone', { kind: 'Remove' }]]) });
// @ts-expect-error Relations name a node. IDs are only known when a commit is sealed.
record.createNode(1, { a11y: { controls: { index: 1, gen: 1 } } });
// @ts-expect-error Wire V1 can set focusable only when it creates a node.
record.update(record.createNode(1, {}), { focusable: true });

// A bridge needs a transport for its lane, and gets plain messages back.
const measured: Measurement = { status: 0, x_milli: 0, y_milli: 0, width_milli: 1, height_milli: 1 };
const transport: BridgeTransport = {
  bindCommit() {}, sendChunk() {}, abortCommit() {}, resync() {}, measure: () => measured, present() {}, close() {},
};
declare function queueMicrotask(work: () => void): void;
const options: RootBridgeOptions = {
  root_id: 1, root_incarnation: 1n, transport, flushSync: work => work(), schedule: queueMicrotask, onResize() {}, onClose() {},
};
const bridge = new RootBridge(options);
bridge.receive({ kind: 'accepted', root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, acked_delete_seq: 1n });
const size: RootSize = { width_milli: 800_000, height_milli: 600_000, dpi_scale_milli: 2000 };
bridge.receive({ kind: 'resized', root_id: 1, root_incarnation: 1n, resize_epoch: 2n, size });
// @ts-expect-error A new size comes with its epoch.
bridge.receive({ kind: 'resized', root_id: 1, root_incarnation: 1n, size });
// @ts-expect-error The bridge keeps the size it was given.
size.width_milli = 1;
// @ts-expect-error A rejection has to name its error.
bridge.receive({ kind: 'rejected', root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n });
// @ts-expect-error The owner has to hear that the root closed.
new RootBridge({ root_id: 1, root_incarnation: 1n, transport, flushSync: options.flushSync, schedule: options.schedule, onResize() {} });

// Inputs. An edit holds everything the host said about the text and selection.
const field = record.createNode(NODE_KIND_INPUT, { value: '', default_value: 'unused' });
const typed: InputEdit = {
  structural_epoch: 1n, edit_rev: 1n, text: 'a',
  sel_start_utf8: 1, sel_end_utf8: 1, sel_start_utf16: 1, sel_end_utf16: 1,
};
const isNew: boolean = record.recordEdit(field, typed);
const tellHost: boolean = record.restoreValue(field);
bridge.handleEdit(field, typed, () => {});
// @ts-expect-error A value is a string.
record.createNode(NODE_KIND_INPUT, { value: 1 });
// @ts-expect-error So is a default value, and null is not left out.
record.createNode(NODE_KIND_INPUT, { default_value: null });
// @ts-expect-error Edit revisions must retain all 64 bits.
record.recordEdit(field, { ...typed, edit_rev: 1 });
const { sel_end_utf16, ...halfSelected } = typed;
// @ts-expect-error A selection has two ends, each in both forms.
record.recordEdit(field, halfSelected);
// @ts-expect-error Something has to handle the edit.
bridge.handleEdit(field, typed);
