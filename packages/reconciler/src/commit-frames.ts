import * as wire from '../../../wire/v1/constants.js';
import { checkU32, checkU64, checkedIdentity, type CommitIdentity, type NodeId } from './wire-fields.js';

export type StructuralOp =
  | { kind: 'CreateNode'; node_id: NodeId; node_kind: number; initial_flags: number }
  | { kind: 'InsertBefore' | 'MoveBefore'; parent: NodeId | null; child: NodeId; before_sibling: NodeId | null }
  | { kind: 'RemoveChild'; parent: NodeId | null; child: NodeId }
  | { kind: 'DeleteSubtree'; node_id: NodeId }
  | { kind: 'SetHidden'; node_id: NodeId; hidden: boolean };

export type EventOp =
  | {
      kind: 'SetEventMask';
      node_id: NodeId;
      capture_mask: number;
      bubble_mask: number;
      passive_mask: number;
      prevent_default_mask: number;
    }
  | { kind: 'EventAck'; node_id: NodeId | null; event_seq: bigint; event_bit: number; prevented: boolean };

export interface SetEditStateOp {
  kind: 'SetEditState';
  node_id: NodeId;
  ack_edit_rev: bigint;
  sel_start_utf8: number;
  sel_end_utf8: number;
  sel_start_utf16: number;
  sel_end_utf16: number;
  ime_behavior: number;
  edit_flags: number;
}

export type CommitOp = StructuralOp | EventOp | SetEditStateOp;

export interface Commit extends CommitIdentity {
  tx_group_id?: 0n;
  flags?: 0;
  ops: readonly CommitOp[];
}

export interface StructuralCommit extends Commit {
  ops: readonly StructuralOp[];
}

// Wire V1 §5.12 SetEditState is the widest supported operation (37 bytes).
const maxOpBytes = 1 + wire.NODE_ID_BYTES + 8 + 4 * 4 + 1 + 1 + 2;

function encodePayload(ops: readonly CommitOp[], count: number): Uint8Array {
  const bytes = new Uint8Array(count * maxOpBytes);
  const view = new DataView(bytes.buffer);
  let offset = 0;

  function node(id: NodeId | null, optional = false): void {
    if (id === null && optional) {
      offset += wire.NODE_ID_BYTES; // Zero-filled canonical null.
      return;
    }
    if (!id) throw new RangeError('Missing node ID');
    const { index, gen } = id;
    if (!optional || index !== wire.NULL_NODE_INDEX || gen !== wire.NULL_NODE_GEN) {
      checkU32('node_id.index', index);
      checkU32('node_id.gen', gen);
    }
    view.setUint32(offset, index, true);
    view.setUint32(offset + 4, gen, true);
    offset += wire.NODE_ID_BYTES;
  }

  function eventMask(field: string, value: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** 32 ||
        (value & wire.EVENT_MASK_RESERVED_BITS) !== 0) {
      throw new RangeError(`Invalid ${field}`);
    }
    view.setUint32(offset, value, true);
    offset += 4;
  }

  function selectionOffset(field: string, value: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** 32) {
      throw new RangeError(`Invalid ${field}`);
    }
    view.setUint32(offset, value, true);
    offset += 4;
  }

  for (let i = 0; i < count; i++) {
    const op = ops[i];
    if (op == null) throw new RangeError(`Missing operation at index ${i}`);
    const kind = op.kind;
    switch (kind) {
      case 'CreateNode': {
        const { node_kind, initial_flags } = op;
        if (!Number.isInteger(node_kind) || node_kind < wire.NODE_KIND_VIEW ||
            node_kind > wire.NODE_KIND_FRAGMENT_ROOT) {
          throw new RangeError('Invalid node_kind');
        }
        if (!Number.isInteger(initial_flags) || initial_flags < 0 || initial_flags > 0xff ||
            (initial_flags & wire.NODE_FLAG_RESERVED_MASK) !== 0) {
          throw new RangeError('Invalid initial_flags');
        }
        bytes[offset++] = wire.OP_CREATE_NODE;
        node(op.node_id);
        bytes[offset++] = node_kind;
        bytes[offset++] = initial_flags;
        offset += 2; // Reserved u16.
        break;
      }
      case 'InsertBefore':
      case 'MoveBefore':
        bytes[offset++] = kind === 'InsertBefore' ? wire.OP_INSERT_BEFORE : wire.OP_MOVE_BEFORE;
        node(op.parent, true);
        node(op.child);
        node(op.before_sibling, true);
        break;
      case 'RemoveChild':
        bytes[offset++] = wire.OP_REMOVE_CHILD;
        node(op.parent, true);
        node(op.child);
        break;
      case 'DeleteSubtree':
        bytes[offset++] = wire.OP_DELETE_SUBTREE;
        node(op.node_id);
        break;
      case 'SetHidden': {
        const { hidden } = op;
        if (typeof hidden !== 'boolean') throw new RangeError('Invalid hidden');
        bytes[offset++] = wire.OP_SET_HIDDEN;
        node(op.node_id);
        bytes[offset++] = hidden ? 1 : 0;
        offset += 3; // Reserved bytes.
        break;
      }
      case 'SetEventMask':
        bytes[offset++] = wire.OP_SET_EVENT_MASK;
        node(op.node_id);
        eventMask('capture_mask', op.capture_mask);
        eventMask('bubble_mask', op.bubble_mask);
        eventMask('passive_mask', op.passive_mask);
        eventMask('prevent_default_mask', op.prevent_default_mask);
        break;
      case 'SetEditState': {
        bytes[offset++] = wire.OP_SET_EDIT_STATE;
        node(op.node_id);
        const { ack_edit_rev, ime_behavior, edit_flags } = op;
        if (typeof ack_edit_rev !== 'bigint' || ack_edit_rev < 0n || ack_edit_rev > wire.U64_MAX_SENTINEL) {
          throw new RangeError('ack_edit_rev must be a u64 bigint');
        }
        view.setBigUint64(offset, ack_edit_rev, true);
        offset += 8;
        selectionOffset('sel_start_utf8', op.sel_start_utf8);
        selectionOffset('sel_end_utf8', op.sel_end_utf8);
        selectionOffset('sel_start_utf16', op.sel_start_utf16);
        selectionOffset('sel_end_utf16', op.sel_end_utf16);
        if (ime_behavior !== wire.IME_BEHAVIOR_PRESERVE &&
            ime_behavior !== wire.IME_BEHAVIOR_COMMIT_COMPOSITION &&
            ime_behavior !== wire.IME_BEHAVIOR_CANCEL_COMPOSITION) {
          throw new RangeError('Invalid ime_behavior');
        }
        if (!Number.isInteger(edit_flags) || edit_flags < 0 || edit_flags > 0xff ||
            (edit_flags & wire.EDIT_FLAG_RESERVED_MASK) !== 0) {
          throw new RangeError('Invalid edit_flags');
        }
        bytes[offset++] = ime_behavior;
        bytes[offset++] = edit_flags;
        offset += 2; // Reserved u16.
        break;
      }
      case 'EventAck': {
        bytes[offset++] = wire.OP_EVENT_ACK;
        node(op.node_id, true);
        const { event_seq, prevented } = op;
        checkU64('event_seq', event_seq);
        view.setBigUint64(offset, event_seq, true);
        offset += 8;
        // Matching a pending event is stateful. The wire field accepts any valid mask.
        eventMask('event_bit', op.event_bit);
        if (typeof prevented !== 'boolean') throw new RangeError('Invalid prevented');
        bytes[offset++] = prevented ? 1 : 0;
        offset += 3; // Reserved bytes.
        break;
      }
      default:
        throw new RangeError(`Unsupported operation at index ${i}`);
    }
  }
  return bytes.subarray(0, offset);
}

/** Wire V1 §4. Return all chunks in order, each in its own caller-owned buffer. */
export function encodeCommitFrames(commit: Commit): Uint8Array<ArrayBuffer>[] {
  const { root_id, root_incarnation, structural_epoch, commit_seq } = checkedIdentity(commit);
  const { tx_group_id = 0n, flags = 0, ops } = commit;
  if (tx_group_id !== 0n) throw new RangeError('Unsupported tx_group_id');
  if (flags !== wire.FRAME_KIND_COMMIT) throw new RangeError('Invalid commit flags');
  if (!Array.isArray(ops)) throw new TypeError('Expected an array of operations');
  const count = ops.length;
  if (!Number.isInteger(count) || count < 0 || count > wire.MAX_OPS_PER_COMMIT) {
    throw new RangeError('Invalid operation count');
  }

  const payload = encodePayload(ops, count);
  const chunkCount = Math.max(1, Math.ceil(payload.length / wire.MAX_CHUNK_PAYLOAD_BYTES));
  if (chunkCount > wire.MAX_CHUNKS_PER_COMMIT || payload.length > wire.MAX_COMMIT_PAYLOAD_BYTES) {
    throw new RangeError('Commit payload too large');
  }

  const frames: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * wire.MAX_CHUNK_PAYLOAD_BYTES;
    const chunk = payload.subarray(start, start + wire.MAX_CHUNK_PAYLOAD_BYTES);
    const frame = new Uint8Array(wire.COMMIT_HEADER_BYTES + chunk.length);
    const view = new DataView(frame.buffer);
    view.setUint32(wire.COMMIT_OFF_MAGIC, wire.WIRE_MAGIC_U32, true);
    view.setUint16(wire.COMMIT_OFF_VERSION, wire.WIRE_VERSION, true);
    view.setUint16(wire.COMMIT_OFF_FLAGS, wire.FRAME_KIND_COMMIT, true);
    view.setUint32(wire.COMMIT_OFF_ROOT_ID, root_id, true);
    view.setBigUint64(wire.COMMIT_OFF_ROOT_INCARNATION, root_incarnation, true);
    view.setBigUint64(wire.COMMIT_OFF_STRUCTURAL_EPOCH, structural_epoch, true);
    view.setBigUint64(wire.COMMIT_OFF_COMMIT_SEQ, commit_seq, true);
    view.setBigUint64(wire.COMMIT_OFF_TX_GROUP_ID, 0n, true);
    view.setUint32(wire.COMMIT_OFF_CHUNK_INDEX, i, true);
    view.setUint32(wire.COMMIT_OFF_CHUNK_COUNT, chunkCount, true);
    view.setUint32(wire.COMMIT_OFF_OP_COUNT, count, true);
    view.setUint32(wire.COMMIT_OFF_PAYLOAD_LEN, chunk.length, true);
    frame.set(chunk, wire.COMMIT_HEADER_BYTES);
    frames.push(frame);
  }
  return frames;
}
