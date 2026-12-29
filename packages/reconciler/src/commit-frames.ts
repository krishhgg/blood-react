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

export interface SetTextOp {
  kind: 'SetText';
  node_id: NodeId;
  text_flags: number;
  ack_edit_rev: bigint;
  text: string;
}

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

export type PropEntry = Readonly<{ key: string } & (
  | { kind: 'String'; value: string }
  | { kind: 'Int64'; value: bigint }
  | { kind: 'Float64'; value: number }
  | { kind: 'Bool'; value: boolean }
  | { kind: 'Null'; value?: never }
  | { kind: 'Remove'; value?: never }
)>;

export interface SetPropsOp {
  readonly kind: 'SetProps';
  readonly node_id: NodeId;
  /** Wire V1 §5.6 PROPS_MODE_PATCH or PROPS_MODE_REPLACE_ALL. */
  readonly mode_flags: number;
  readonly entries: readonly PropEntry[];
}

export type StyleOverride = Readonly<{ prop_id: number } & (
  | { kind: 'Unset'; value?: never }
  | { kind: 'MilliPx'; value: number }
  | { kind: 'PercentMilli'; value: number }
  | { kind: 'Enum'; value: number }
  | { kind: 'ColorRGBA8'; value: readonly [number, number, number, number] }
  | { kind: 'Float64'; value: number }
  | { kind: 'Int32'; value: number }
  | { kind: 'String'; value: string }
)>;

export interface SetStyleOp {
  readonly kind: 'SetStyle';
  readonly node_id: NodeId;
  /** Wire V1 §5.7. Both table fields must be zero unless STYLE_FLAG_APPLY_TABLE is set. */
  readonly style_flags: number;
  readonly style_table_version: number;
  readonly style_table_id: number;
  readonly overrides: readonly StyleOverride[];
}

/** Wire V1 §5.11. Only the strings and relations depend on present_mask. */
export interface SetA11yOp {
  readonly kind: 'SetA11y';
  readonly node_id: NodeId;
  readonly a11y_flags: number;
  readonly role: number;
  readonly present_mask: number;
  readonly clear_mask: number;
  readonly state_flags: number;
  readonly label?: string;
  readonly value?: string;
  readonly description?: string;
  readonly labelled_by?: NodeId | null;
  readonly described_by?: NodeId | null;
  readonly controls?: NodeId | null;
  readonly active_descendant?: NodeId | null;
}

export type CommitOp = StructuralOp | EventOp | SetPropsOp | SetStyleOp | SetTextOp | SetEditStateOp | SetA11yOp;

export interface Commit extends CommitIdentity {
  tx_group_id?: 0n;
  flags?: 0;
  ops: readonly CommitOp[];
}

export interface StructuralCommit extends Commit {
  ops: readonly StructuralOp[];
}

// DeleteSubtree is the shortest record. SetEditState has the widest fixed portion.
const minFixedBytes = 1 + wire.NODE_ID_BYTES;
const maxFixedBytes = 1 + wire.NODE_ID_BYTES + 8 + 4 * 4 + 1 + 1 + 2;
const i64Limit = 1n << 63n;

// Variable fields follow the header in ascending bit order.
const a11yStrings = [
  ['label', wire.A11Y_FIELD_LABEL],
  ['value', wire.A11Y_FIELD_VALUE],
  ['description', wire.A11Y_FIELD_DESCRIPTION],
] as const;
const a11yRelations = [
  ['labelled_by', wire.A11Y_FIELD_LABELLED_BY],
  ['described_by', wire.A11Y_FIELD_DESCRIBED_BY],
  ['controls', wire.A11Y_FIELD_CONTROLS],
  ['active_descendant', wire.A11Y_FIELD_ACTIVE_DESCENDANT],
] as const;

function checkA11yBits(field: string, value: number, max: number, reserved: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max || (value & reserved) !== 0) {
    throw new RangeError(`Invalid ${field}`);
  }
}

/** Counts the bytes of a string, and throws if Wire V1 cannot carry it. */
export function utf8Length(text: string, remaining = wire.MAX_STRING_BYTES): number {
  if (typeof text !== 'string') throw new RangeError('Invalid text');
  const limit = Math.min(wire.MAX_STRING_BYTES, remaining);
  if (text.length > limit) throw new RangeError('Text exceeds payload limit');
  let length = 0;
  for (let i = 0; i < text.length; i++) {
    const scalar = text.codePointAt(i)!;
    // codePointAt combines valid pairs and returns unpaired code units unchanged.
    if (scalar >= 0xd800 && scalar <= 0xdfff) throw new RangeError('Unpaired surrogate in text');
    if (scalar > 0xffff) i++;
    length += scalar <= 0x7f ? 1 : scalar <= 0x7ff ? 2 : scalar <= 0xffff ? 3 : 4;
    if (length > limit) throw new RangeError('Text exceeds payload limit');
  }
  return length;
}

// Only called with strings already checked by utf8Length.
function writeUtf8(text: string, byte: (value: number) => void): void {
  for (let i = 0; i < text.length; i++) {
    const scalar = text.codePointAt(i)!;
    if (scalar <= 0x7f) {
      byte(scalar);
    } else if (scalar <= 0x7ff) {
      byte(0xc0 | (scalar >> 6));
      byte(0x80 | (scalar & 0x3f));
    } else if (scalar <= 0xffff) {
      byte(0xe0 | (scalar >> 12));
      byte(0x80 | ((scalar >> 6) & 0x3f));
      byte(0x80 | (scalar & 0x3f));
    } else {
      i++;
      byte(0xf0 | (scalar >> 18));
      byte(0x80 | ((scalar >> 12) & 0x3f));
      byte(0x80 | ((scalar >> 6) & 0x3f));
      byte(0x80 | (scalar & 0x3f));
    }
  }
}

interface Payload {
  fixed: Uint8Array;
  texts: { offset: number; text: string }[];
  length: number;
}

// Read each caller field once. Stage fixed records and small property fields
// together. Defer large strings so they go directly into exact-sized frames.
function preparePayload(ops: readonly CommitOp[], count: number): Payload {
  let bytes = new Uint8Array(count * maxFixedBytes);
  let view = new DataView(bytes.buffer);
  const texts: Payload['texts'] = [];
  let textBytes = 0;
  let offset = 0;

  function remaining(): number {
    return wire.MAX_COMMIT_PAYLOAD_BYTES - textBytes - offset;
  }

  function reserve(size: number): void {
    if (size > remaining()) throw new RangeError('Commit payload too large');
    const end = offset + size;
    if (end <= bytes.length) return;
    const capacity = Math.min(wire.MAX_COMMIT_PAYLOAD_BYTES - textBytes, Math.max(end, bytes.length * 2));
    const grown = new Uint8Array(capacity);
    grown.set(bytes);
    bytes = grown;
    view = new DataView(bytes.buffer);
  }

  function byte(value: number): void {
    bytes[offset++] = value;
  }

  function stringField(text: string, property = false): void {
    const length = utf8Length(text, remaining() - 4);
    // Avoid a deferred object per tiny key/value in densely packed property batches.
    const inline = property && length <= 64;
    reserve(4 + (inline ? length : 0));
    view.setUint32(offset, length, true);
    offset += 4;
    if (inline) {
      writeUtf8(text, byte);
    } else if (length) {
      texts.push({ offset, text });
      textBytes += length;
    }
  }

  function prop(entry: PropEntry | undefined): void {
    if (entry == null) throw new RangeError('Missing property entry');
    const key = entry.key;
    if (key === '') throw new RangeError('Empty property key');
    stringField(key, true);
    const { kind, value } = entry;
    switch (kind) {
      case 'String':
        reserve(1);
        byte(wire.PROP_VAL_SET_STRING);
        stringField(value, true);
        break;
      case 'Int64':
        if (typeof value !== 'bigint' || value < -i64Limit || value >= i64Limit) {
          throw new RangeError('Invalid Int64 property');
        }
        reserve(9);
        byte(wire.PROP_VAL_SET_INT64);
        view.setBigInt64(offset, value, true);
        offset += 8;
        break;
      case 'Float64':
        if (typeof value !== 'number') throw new RangeError('Invalid Float64 property');
        reserve(9);
        byte(wire.PROP_VAL_SET_FLOAT64);
        view.setFloat64(offset, value, true);
        offset += 8;
        break;
      case 'Bool':
        if (typeof value !== 'boolean') throw new RangeError('Invalid Bool property');
        reserve(2);
        byte(wire.PROP_VAL_SET_BOOL);
        byte(value ? 1 : 0);
        break;
      case 'Null':
      case 'Remove':
        if (value !== undefined) throw new RangeError('Unexpected property value');
        reserve(1);
        byte(kind === 'Null' ? wire.PROP_VAL_SET_NULL : wire.PROP_VAL_REMOVE);
        break;
      default:
        throw new RangeError('Invalid property kind');
    }
  }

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

  function revision(value: bigint): void {
    if (typeof value !== 'bigint' || value < 0n || value > wire.U64_MAX_SENTINEL) {
      throw new RangeError('ack_edit_rev must be a u64 bigint');
    }
    view.setBigUint64(offset, value, true);
    offset += 8;
  }

  function writeU32(field: string, value: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** 32) {
      throw new RangeError(`Invalid ${field}`);
    }
    view.setUint32(offset, value, true);
    offset += 4;
  }

  function styleHeader(propId: number, tag: number, valueBytes: number): void {
    reserve(4 + valueBytes);
    view.setUint16(offset, propId, true);
    offset += 2;
    byte(tag);
    offset++; // Reserved byte.
  }

  function styleOverride(entry: StyleOverride | undefined): void {
    if (entry == null) throw new RangeError('Missing style override');
    const { prop_id, kind, value } = entry;
    if (!Number.isInteger(prop_id) || prop_id < 1 || prop_id > wire.STYLE_PROP_MAX_V1) {
      throw new RangeError('Invalid style prop_id');
    }
    switch (kind) {
      case 'Unset':
        if (value !== undefined) throw new RangeError('Unexpected Unset value');
        styleHeader(prop_id, wire.STYLE_VAL_UNSET, 0);
        break;
      case 'MilliPx':
      case 'PercentMilli':
      case 'Int32': {
        if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
          throw new RangeError('Invalid signed style value');
        }
        const tag = kind === 'MilliPx' ? wire.STYLE_VAL_MILLI_PX :
          kind === 'PercentMilli' ? wire.STYLE_VAL_PERCENT_MILLI : wire.STYLE_VAL_INT32;
        styleHeader(prop_id, tag, 4);
        view.setInt32(offset, value, true);
        offset += 4;
        break;
      }
      case 'Enum':
        styleHeader(prop_id, wire.STYLE_VAL_ENUM, 4);
        writeU32('style enum', value);
        break;
      case 'ColorRGBA8':
        if (!Array.isArray(value) || value.length !== 4) throw new RangeError('Expected four RGBA channels');
        styleHeader(prop_id, wire.STYLE_VAL_COLOR_RGBA8, 4);
        for (let i = 0; i < 4; i++) {
          const channel = value[i]!;
          if (!Number.isInteger(channel) || channel < 0 || channel > 0xff) {
            throw new RangeError('Invalid RGBA channel');
          }
          byte(channel);
        }
        break;
      case 'Float64':
        if (typeof value !== 'number') throw new RangeError('Invalid Float64 style value');
        styleHeader(prop_id, wire.STYLE_VAL_FLOAT64, 8);
        view.setFloat64(offset, value, true);
        offset += 8;
        break;
      case 'String':
        styleHeader(prop_id, wire.STYLE_VAL_STRING, 0);
        stringField(value, true);
        break;
      default:
        throw new RangeError('Invalid style kind');
    }
  }

  for (let i = 0; i < count; i++) {
    if ((count - i) * minFixedBytes > remaining()) throw new RangeError('Commit payload too large');
    // Property entries may have consumed the space initially allotted to later ops.
    reserve(Math.min(maxFixedBytes, remaining()));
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
      case 'SetProps': {
        const { mode_flags, entries } = op;
        if (mode_flags !== wire.PROPS_MODE_PATCH && mode_flags !== wire.PROPS_MODE_REPLACE_ALL) {
          throw new RangeError('Invalid mode_flags');
        }
        if (!Array.isArray(entries)) throw new RangeError('Expected an array of property entries');
        const length = entries.length;
        if (!Number.isInteger(length) || length < 0 || length > wire.MAX_PROPS_PER_OP) {
          throw new RangeError('Invalid property count');
        }
        byte(wire.OP_SET_PROPS);
        node(op.node_id);
        byte(mode_flags);
        offset++; // Reserved byte.
        view.setUint16(offset, length, true);
        offset += 2;
        for (let j = 0; j < length; j++) {
          // Even a one-byte key needs a u32 length and a value tag.
          if ((length - j) * 6 > remaining()) throw new RangeError('Commit payload too large');
          prop(entries[j]);
        }
        break;
      }
      case 'SetStyle': {
        const { style_flags, style_table_version, style_table_id, overrides } = op;
        if (!Number.isInteger(style_flags) || style_flags < 0 || style_flags > 0xff ||
            (style_flags & wire.STYLE_FLAG_RESERVED_MASK) !== 0) {
          throw new RangeError('Invalid style_flags');
        }
        if (!(style_flags & wire.STYLE_FLAG_APPLY_TABLE) && (style_table_version !== 0 || style_table_id !== 0)) {
          throw new RangeError('Nonzero style table fields require STYLE_FLAG_APPLY_TABLE');
        }
        if (!Array.isArray(overrides)) throw new RangeError('Expected an array of style overrides');
        const length = overrides.length;
        if (!Number.isInteger(length) || length < 0 || length > wire.MAX_STYLE_OVERRIDES_PER_OP) {
          throw new RangeError('Invalid style override count');
        }
        reserve(1 + wire.NODE_ID_BYTES + 1 + 1 + 2 + 4 + 4);
        byte(wire.OP_SET_STYLE);
        node(op.node_id);
        byte(style_flags);
        offset++; // Reserved byte.
        view.setUint16(offset, length, true);
        offset += 2;
        writeU32('style_table_version', style_table_version);
        writeU32('style_table_id', style_table_id);
        for (let j = 0; j < length; j++) {
          // Even Unset needs a property ID, tag and reserved byte.
          if ((length - j) * 4 > remaining()) throw new RangeError('Commit payload too large');
          styleOverride(overrides[j]);
        }
        break;
      }
      case 'SetText': {
        bytes[offset++] = wire.OP_SET_TEXT;
        node(op.node_id);
        const { text_flags, ack_edit_rev, text } = op;
        if (!Number.isInteger(text_flags) || text_flags < 0 || text_flags > 0xff ||
            (text_flags & wire.SET_TEXT_FLAG_RESERVED_MASK) !== 0) {
          throw new RangeError('Invalid text_flags');
        }
        if (!(text_flags & wire.SET_TEXT_FLAG_HAS_ACK_EDIT_REV) && ack_edit_rev !== 0n) {
          throw new RangeError('Nonzero ack_edit_rev requires SET_TEXT_FLAG_HAS_ACK_EDIT_REV');
        }
        bytes[offset++] = text_flags;
        offset += 3; // Reserved bytes.
        revision(ack_edit_rev);
        stringField(text);
        break;
      }
      case 'SetA11y': {
        reserve(1 + wire.NODE_ID_BYTES + 1 + 1 + 2 + 2 + 2 + 4);
        const { a11y_flags, role, present_mask, clear_mask, state_flags } = op;
        checkA11yBits('a11y_flags', a11y_flags, 0xff, wire.A11Y_OP_RESERVED_MASK);
        if (!Number.isInteger(role) || role < wire.A11Y_ROLE_NONE || role > wire.A11Y_ROLE_MAX_V1) {
          throw new RangeError('Invalid role');
        }
        checkA11yBits('present_mask', present_mask, 0xffff, wire.A11Y_FIELD_RESERVED_MASK);
        checkA11yBits('clear_mask', clear_mask, 0xffff, wire.A11Y_FIELD_RESERVED_MASK);
        checkA11yBits('state_flags', state_flags, 0xffffffff, wire.A11Y_STATE_RESERVED_BITS);
        if (present_mask & clear_mask) throw new RangeError('Overlapping accessibility masks');
        if ((a11y_flags & wire.A11Y_OP_CLEAR_ALL) && (role || present_mask || clear_mask || state_flags)) {
          throw new RangeError('A11Y_OP_CLEAR_ALL requires zero role, masks and state');
        }
        byte(wire.OP_SET_A11Y);
        node(op.node_id);
        byte(a11y_flags);
        byte(role);
        view.setUint16(offset, present_mask, true);
        view.setUint16(offset + 2, clear_mask, true);
        offset += 6; // Includes reserved u16.
        view.setUint32(offset, state_flags, true);
        offset += 4;
        for (const [field, bit] of a11yStrings) {
          const text = op[field];
          const selected = (present_mask & bit) !== 0;
          if (selected !== (text !== undefined)) throw new RangeError(`Unexpected or missing ${field}`);
          if (text !== undefined) stringField(text);
        }
        for (const [field, bit] of a11yRelations) {
          const selected = (present_mask & bit) !== 0;
          if (selected) reserve(wire.NODE_ID_BYTES);
          const relation = op[field];
          if (selected !== (relation !== undefined)) throw new RangeError(`Unexpected or missing ${field}`);
          if (relation !== undefined) node(relation, true);
        }
        break;
      }
      case 'SetEditState': {
        bytes[offset++] = wire.OP_SET_EDIT_STATE;
        node(op.node_id);
        const { ack_edit_rev, ime_behavior, edit_flags } = op;
        revision(ack_edit_rev);
        writeU32('sel_start_utf8', op.sel_start_utf8);
        writeU32('sel_end_utf8', op.sel_end_utf8);
        writeU32('sel_start_utf16', op.sel_start_utf16);
        writeU32('sel_end_utf16', op.sel_end_utf16);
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
    if (offset + textBytes > wire.MAX_COMMIT_PAYLOAD_BYTES) throw new RangeError('Commit payload too large');
  }
  return { fixed: bytes.subarray(0, offset), texts, length: offset + textBytes };
}

function writePayload({ fixed, texts }: Payload, frames: Uint8Array[]): void {
  let chunk = 0;
  let frame = frames[chunk]!;
  let offset = wire.COMMIT_HEADER_BYTES;
  let start = 0;

  function nextFrame(): void {
    frame = frames[++chunk]!;
    offset = wire.COMMIT_HEADER_BYTES;
  }

  function copyFixed(end: number): void {
    while (start < end) {
      if (offset === frame.length) nextFrame();
      const size = Math.min(end - start, frame.length - offset);
      frame.set(fixed.subarray(start, start + size), offset);
      start += size;
      offset += size;
    }
  }

  // Chunk boundaries can fall between any two bytes, even inside a scalar.
  function byte(value: number): void {
    if (offset === frame.length) nextFrame();
    frame[offset++] = value;
  }

  for (const entry of texts) {
    copyFixed(entry.offset);
    writeUtf8(entry.text, byte);
  }
  copyFixed(fixed.length);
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

  const payload = preparePayload(ops, count);
  const chunkCount = Math.max(1, Math.ceil(payload.length / wire.MAX_CHUNK_PAYLOAD_BYTES));
  if (chunkCount > wire.MAX_CHUNKS_PER_COMMIT || payload.length > wire.MAX_COMMIT_PAYLOAD_BYTES) {
    throw new RangeError('Commit payload too large');
  }

  const frames: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * wire.MAX_CHUNK_PAYLOAD_BYTES;
    const length = Math.min(payload.length - start, wire.MAX_CHUNK_PAYLOAD_BYTES);
    const frame = new Uint8Array(wire.COMMIT_HEADER_BYTES + length);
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
    view.setUint32(wire.COMMIT_OFF_PAYLOAD_LEN, length, true);
    frames.push(frame);
  }
  writePayload(payload, frames);
  return frames;
}
