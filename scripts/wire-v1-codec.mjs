/**
 * Reference Wire V1 (`BRW1`) codec, strict RFC 3629 UTF-8 validator,
 * FNV-1a-64 canonical tree hasher, and authoritative scheduler simulator.
 *
 * Loads all constants directly from `wire/v1/schema.json` so there is
 * a single source of truth across Blood, TypeScript, and verification tooling.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

export function loadSchema() {
  const schemaPath = path.join(REPO_ROOT, 'wire', 'v1', 'schema.json');
  return JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
}

export function loadConstants(schema = loadSchema()) {
  const C = {};
  const errorNames = {};
  for (const [groupName, entries] of Object.entries(schema.groups)) {
    for (const entry of entries) {
      if (entry.type === 'u64') {
        C[entry.name] = BigInt(entry.value);
      } else {
        C[entry.name] = typeof entry.value === 'string' ? Number(BigInt(entry.value)) : entry.value;
      }
      if (groupName === 'error_codes') {
        errorNames[C[entry.name]] = entry.name;
      }
    }
  }
  C.ERROR_NAMES = errorNames;
  return C;
}

export const C = loadConstants();

const U64_MASK = 0xffffffffffffffffn;
const I64_SIGN = 0x8000000000000000n;
const U32_MOD = 0x100000000n;

/**
 * Splits a BigInt u64 into explicit paired (lo, hi) u32 limbs (never lossy Number > 53 bits).
 */
export function splitU64(val) {
  const b = BigInt(val);
  if (b < 0n || b > U64_MASK) {
    throw new RangeError(`u64 out of range: ${val}`);
  }
  return {
    lo: Number(b & 0xffffffffn),
    hi: Number((b >> 32n) & 0xffffffffn),
  };
}

export function joinU64(lo, hi) {
  return (BigInt(lo >>> 0)) | (BigInt(hi >>> 0) << 32n);
}

export function splitI64(val) {
  let b = BigInt(val);
  if (b < -I64_SIGN || b >= I64_SIGN) {
    throw new RangeError(`i64 out of range: ${val}`);
  }
  if (b < 0n) {
    b += U64_MASK + 1n;
  }
  return splitU64(b);
}

export function joinI64(lo, hi) {
  const u = joinU64(lo, hi);
  return u >= I64_SIGN ? u - (U64_MASK + 1n) : u;
}

/**
 * Strict RFC 3629 UTF-8 byte sequence validator.
 * Rejects overlong encodings, UTF-16 surrogates (U+D800..U+DFFF),
 * code points > U+10FFFF, and truncated or stray continuation bytes.
 */
export function isValidUtf8(bytes) {
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const b0 = bytes[i];
    if (b0 <= 0x7f) {
      i += 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= n) return false;
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return false;
      i += 2;
    } else if (b0 === 0xe0) {
      if (i + 2 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (b1 < 0xa0 || b1 > 0xbf || (b2 & 0xc0) !== 0x80) return false;
      i += 3;
    } else if ((b0 >= 0xe1 && b0 <= 0xec) || (b0 >= 0xee && b0 <= 0xef)) {
      if (i + 2 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return false;
      i += 3;
    } else if (b0 === 0xed) {
      // Surrogates U+D800..U+DFFF are b1 in 0xA0..0xBF — forbidden!
      if (i + 2 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (b1 < 0x80 || b1 > 0x9f || (b2 & 0xc0) !== 0x80) return false;
      i += 3;
    } else if (b0 === 0xf0) {
      if (i + 3 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (b1 < 0x90 || b1 > 0xbf || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      i += 4;
    } else if (b0 >= 0xf1 && b0 <= 0xf3) {
      if (i + 3 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      i += 4;
    } else if (b0 === 0xf4) {
      if (i + 3 >= n) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (b1 < 0x80 || b1 > 0x8f || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function fnv1a64(bytes) {
  let hash = C.FNV1A_64_OFFSET_BASIS;
  const prime = C.FNV1A_64_PRIME;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & U64_MASK;
  }
  return hash;
}

export function fnv1a64Hex(bytes) {
  return '0x' + fnv1a64(bytes).toString(16).padStart(16, '0');
}

export class WireWriter {
  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
    this.len = 0;
  }

  ensure(extra) {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len), 0);
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v) {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v) {
    this.ensure(2);
    this.view.setUint16(this.len, v >>> 0, true);
    this.len += 2;
  }

  u32(v) {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }

  i32(v) {
    this.ensure(4);
    this.view.setInt32(this.len, v | 0, true);
    this.len += 4;
  }

  u64(v) {
    const { lo, hi } = splitU64(v);
    this.u32(lo);
    this.u32(hi);
  }

  i64(v) {
    const { lo, hi } = splitI64(v);
    this.u32(lo);
    this.u32(hi);
  }

  f64(v) {
    this.ensure(8);
    this.view.setFloat64(this.len, v, true);
    this.len += 8;
  }

  bytes(arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.len);
    this.len += arr.length;
  }

  zeros(count) {
    this.ensure(count);
    this.buf.fill(0, this.len, this.len + count);
    this.len += count;
  }

  nodeId(id) {
    this.u32(id.index);
    this.u32(id.gen);
  }

  utf8Str(str) {
    const raw = utf8Encoder.encode(str);
    this.u32(raw.length);
    this.bytes(raw);
  }

  rawStrBytes(raw) {
    this.u32(raw.length);
    this.bytes(raw);
  }

  finish() {
    return this.buf.slice(0, this.len);
  }
}

export class WireDecodeError extends Error {
  constructor(code, failedOpIndex = C.NO_OP_INDEX, detail = '') {
    const name = C.ERROR_NAMES[code] ?? `UNKNOWN_${code}`;
    super(`${name} (${code}) at op=${failedOpIndex}${detail ? `: ${detail}` : ''}`);
    this.code = code;
    this.errorName = name;
    this.failedOpIndex = failedOpIndex;
  }
}

class WireReader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.end = end;
    this.opIndex = C.NO_OP_INDEX;
  }

  remaining() {
    return this.end - this.pos;
  }

  need(n) {
    if (this.remaining() < n) {
      throw new WireDecodeError(C.ERR_TRUNCATED, this.opIndex, `needed ${n}, have ${this.remaining()}`);
    }
  }

  u8() {
    this.need(1);
    return this.bytes[this.pos++];
  }

  u16() {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i32() {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64() {
    const lo = this.u32();
    const hi = this.u32();
    return joinU64(lo, hi);
  }

  i64() {
    const lo = this.u32();
    const hi = this.u32();
    return joinI64(lo, hi);
  }

  f64() {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  takeBytes(n) {
    this.need(n);
    const slice = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return slice;
  }

  expectZeroBytes(n) {
    const slice = this.takeBytes(n);
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] !== 0) {
        throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, this.opIndex);
      }
    }
  }

  nodeId(allowNull) {
    const index = this.u32();
    const gen = this.u32();
    if (index === 0 && gen === 0) {
      if (!allowNull) {
        throw new WireDecodeError(C.ERR_BAD_NODE_ID, this.opIndex, 'null NodeId forbidden');
      }
      return { index: 0, gen: 0 };
    }
    if (gen === 0 || index === 0) {
      throw new WireDecodeError(C.ERR_BAD_NODE_ID, this.opIndex, `invalid NodeId {${index}, ${gen}}`);
    }
    return { index, gen };
  }

  utf8Str() {
    const byteLen = this.u32();
    if (byteLen > C.MAX_STRING_BYTES) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED, this.opIndex, `string len ${byteLen}`);
    }
    const raw = this.takeBytes(byteLen);
    if (!isValidUtf8(raw)) {
      throw new WireDecodeError(C.ERR_INVALID_UTF8, this.opIndex);
    }
    return utf8Decoder.decode(raw);
  }
}

// --- Encoders ---

export function encodeOp(w, op) {
  w.u8(op.opcode);
  switch (op.opcode) {
    case C.OP_CREATE_NODE:
      w.nodeId(op.node_id);
      w.u8(op.node_kind);
      w.u8(op.initial_flags ?? 0);
      w.u16(0);
      break;
    case C.OP_INSERT_BEFORE:
    case C.OP_MOVE_BEFORE:
      w.nodeId(op.parent);
      w.nodeId(op.child);
      w.nodeId(op.before_sibling);
      break;
    case C.OP_REMOVE_CHILD:
      w.nodeId(op.parent);
      w.nodeId(op.child);
      break;
    case C.OP_DELETE_SUBTREE:
      w.nodeId(op.node_id);
      break;
    case C.OP_SET_PROPS:
      w.nodeId(op.node_id);
      w.u8(op.mode_flags ?? 0);
      w.u8(0);
      w.u16(op.entries.length);
      for (const e of op.entries) {
        w.utf8Str(e.key);
        w.u8(e.val_kind);
        if (e.val_kind === C.PROP_VAL_SET_STRING) w.utf8Str(e.value);
        else if (e.val_kind === C.PROP_VAL_SET_INT64) w.i64(BigInt(e.value));
        else if (e.val_kind === C.PROP_VAL_SET_FLOAT64) w.f64(e.value);
        else if (e.val_kind === C.PROP_VAL_SET_BOOL) w.u8(e.value ? 1 : 0);
        else if (e.val_kind === C.PROP_VAL_SET_NULL || e.val_kind === C.PROP_VAL_REMOVE) {
          // zero payload bytes
        } else {
          throw new Error(`Unknown prop val_kind ${e.val_kind}`);
        }
      }
      break;
    case C.OP_SET_STYLE:
      w.nodeId(op.node_id);
      w.u8(op.style_flags ?? 0);
      w.u8(0);
      w.u16(op.overrides.length);
      w.u32(op.style_table_version ?? 0);
      w.u32(op.style_table_id ?? 0);
      for (const o of op.overrides) {
        w.u16(o.prop_id);
        w.u8(o.val_kind);
        w.u8(0);
        if (o.val_kind === C.STYLE_VAL_UNSET) {
          // zero bytes
        } else if (o.val_kind === C.STYLE_VAL_MILLI_PX || o.val_kind === C.STYLE_VAL_PERCENT_MILLI || o.val_kind === C.STYLE_VAL_INT32) {
          w.i32(o.value);
        } else if (o.val_kind === C.STYLE_VAL_ENUM) {
          w.u32(o.value);
        } else if (o.val_kind === C.STYLE_VAL_COLOR_RGBA8) {
          w.u8(o.value[0]);
          w.u8(o.value[1]);
          w.u8(o.value[2]);
          w.u8(o.value[3]);
        } else if (o.val_kind === C.STYLE_VAL_FLOAT64) {
          w.f64(o.value);
        } else if (o.val_kind === C.STYLE_VAL_STRING) {
          w.utf8Str(o.value);
        } else {
          throw new Error(`Unknown style val_kind ${o.val_kind}`);
        }
      }
      break;
    case C.OP_SET_TEXT:
      w.nodeId(op.node_id);
      w.u8(op.text_flags ?? 0);
      w.zeros(3);
      w.u64(BigInt(op.ack_edit_rev ?? 0n));
      w.utf8Str(op.text);
      break;
    case C.OP_SET_HIDDEN:
      w.nodeId(op.node_id);
      w.u8(op.hidden ? 1 : 0);
      w.zeros(3);
      break;
    case C.OP_SET_EVENT_MASK:
      w.nodeId(op.node_id);
      w.u32(op.capture_mask ?? 0);
      w.u32(op.bubble_mask ?? 0);
      w.u32(op.passive_mask ?? 0);
      w.u32(op.prevent_default_mask ?? 0);
      break;
    case C.OP_SET_A11Y:
      w.nodeId(op.node_id);
      w.u8(op.a11y_flags ?? 0);
      w.u8(op.role ?? 0);
      w.u16(op.present_mask ?? 0);
      w.u16(op.clear_mask ?? 0);
      w.u16(0);
      w.u32(op.state_flags ?? 0);
      if ((op.a11y_flags ?? 0) === 0) {
        const pm = op.present_mask ?? 0;
        if (pm & C.A11Y_FIELD_LABEL) w.utf8Str(op.label);
        if (pm & C.A11Y_FIELD_VALUE) w.utf8Str(op.value);
        if (pm & C.A11Y_FIELD_DESCRIPTION) w.utf8Str(op.description);
        if (pm & C.A11Y_FIELD_LABELLED_BY) w.nodeId(op.labelled_by);
        if (pm & C.A11Y_FIELD_DESCRIBED_BY) w.nodeId(op.described_by);
        if (pm & C.A11Y_FIELD_CONTROLS) w.nodeId(op.controls);
        if (pm & C.A11Y_FIELD_ACTIVE_DESCENDANT) w.nodeId(op.active_descendant);
      }
      break;
    case C.OP_SET_EDIT_STATE:
      w.nodeId(op.node_id);
      w.u64(BigInt(op.ack_edit_rev ?? 0n));
      w.u32(op.sel_start_utf8 ?? 0);
      w.u32(op.sel_end_utf8 ?? 0);
      w.u32(op.sel_start_utf16 ?? 0);
      w.u32(op.sel_end_utf16 ?? 0);
      w.u8(op.ime_behavior ?? 0);
      w.u8(op.edit_flags ?? 0);
      w.u16(0);
      break;
    case C.OP_EVENT_ACK:
      w.nodeId(op.node_id);
      w.u64(BigInt(op.event_seq));
      w.u32(op.event_bit);
      w.u8(op.prevented ? 1 : 0);
      w.zeros(3);
      break;
    default:
      throw new Error(`Unknown opcode ${op.opcode}`);
  }
}

export function encodeOpsPayload(ops) {
  const w = new WireWriter();
  for (const op of ops) {
    encodeOp(w, op);
  }
  return w.finish();
}

export function encodeCommitChunk({
  root_id,
  root_incarnation,
  structural_epoch,
  commit_seq,
  tx_group_id = 0n,
  chunk_index = 0,
  chunk_count = 1,
  op_count,
  payload,
}) {
  const w = new WireWriter(C.COMMIT_HEADER_BYTES + payload.length);
  w.u32(C.WIRE_MAGIC_U32);
  w.u16(C.WIRE_VERSION);
  w.u16(C.FRAME_KIND_COMMIT);
  w.u32(root_id);
  w.u64(BigInt(root_incarnation));
  w.u64(BigInt(structural_epoch));
  w.u64(BigInt(commit_seq));
  w.u64(BigInt(tx_group_id));
  w.u32(chunk_index);
  w.u32(chunk_count);
  w.u32(op_count);
  w.u32(payload.length);
  w.bytes(payload);
  return w.finish();
}

export function encodeCommitBatch(header, ops) {
  const payload = encodeOpsPayload(ops);
  return encodeCommitChunk({
    ...header,
    chunk_index: header.chunk_index ?? 0,
    chunk_count: header.chunk_count ?? 1,
    op_count: ops.length,
    payload,
  });
}

function encodeEnvelope(frameKind, kindByte, subFlags, bodyBytes) {
  const w = new WireWriter(C.ENVELOPE_HEADER_BYTES + bodyBytes.length);
  w.u32(C.WIRE_MAGIC_U32);
  w.u16(C.WIRE_VERSION);
  w.u16(frameKind);
  w.u8(kindByte);
  w.u8(subFlags);
  w.u16(0);
  w.u32(bodyBytes.length);
  w.bytes(bodyBytes);
  return w.finish();
}

export function encodeEventFrame(ev) {
  const w = new WireWriter();
  w.u32(ev.root_id);
  w.u64(BigInt(ev.root_incarnation));
  w.u64(BigInt(ev.event_seq));
  w.u64(BigInt(ev.timestamp_us));
  switch (ev.event_kind) {
    case C.EV_POINTER:
      w.nodeId(ev.target_node);
      w.u8(ev.phase);
      w.u8(ev.button);
      w.u8(ev.pointer_type);
      w.u8(0);
      w.u32(ev.pointer_id);
      w.u32(ev.mods);
      w.i32(ev.x_milli);
      w.i32(ev.y_milli);
      break;
    case C.EV_KEY:
      w.nodeId(ev.target_node);
      w.u8(ev.phase);
      w.u8(ev.key_flags ?? 0);
      w.u16(0);
      w.u32(ev.mods ?? 0);
      w.u32(ev.key_code);
      w.utf8Str(ev.key);
      w.utf8Str(ev.code);
      break;
    case C.EV_INPUT:
      w.nodeId(ev.target_node);
      w.u64(BigInt(ev.edit_rev));
      w.u32(ev.sel_start_utf8);
      w.u32(ev.sel_end_utf8);
      w.u32(ev.sel_start_utf16);
      w.u32(ev.sel_end_utf16);
      w.u8(ev.input_kind);
      w.zeros(3);
      w.utf8Str(ev.text);
      break;
    case C.EV_IME:
      w.nodeId(ev.target_node);
      w.u8(ev.ime_phase);
      w.zeros(3);
      w.u32(ev.cursor_start_utf8);
      w.u32(ev.cursor_end_utf8);
      w.u32(ev.cursor_start_utf16);
      w.u32(ev.cursor_end_utf16);
      w.utf8Str(ev.text);
      break;
    case C.EV_SCROLL:
      w.nodeId(ev.target_node);
      w.i64(BigInt(ev.scroll_x_milli));
      w.i64(BigInt(ev.scroll_y_milli));
      w.i32(ev.delta_x_milli);
      w.i32(ev.delta_y_milli);
      w.u8(ev.scroll_phase);
      w.zeros(3);
      w.i32(ev.viewport_w_milli);
      w.i32(ev.viewport_h_milli);
      break;
    case C.EV_FOCUS:
      w.nodeId(ev.target_node);
      w.nodeId(ev.related_node);
      w.u8(ev.focus_kind);
      w.zeros(3);
      break;
    case C.EV_RESIZE:
      w.u64(BigInt(ev.old_resize_epoch));
      w.u64(BigInt(ev.new_resize_epoch));
      w.i32(ev.width_milli);
      w.i32(ev.height_milli);
      w.u32(ev.dpi_scale_milli);
      break;
    case C.EV_CLOSE:
      w.u8(ev.close_reason);
      w.zeros(3);
      break;
    default:
      throw new Error(`Unknown event_kind ${ev.event_kind}`);
  }
  return encodeEnvelope(C.FRAME_KIND_EVENT, ev.event_kind, ev.event_flags ?? 0, w.finish());
}

export function encodeControlFrame(ctrl) {
  const w = new WireWriter();
  switch (ctrl.ctrl_kind) {
    case C.CTRL_COMMIT_ACCEPTED:
      w.u32(ctrl.root_id);
      w.u64(BigInt(ctrl.root_incarnation));
      w.u64(BigInt(ctrl.structural_epoch));
      w.u64(BigInt(ctrl.commit_seq));
      w.u64(BigInt(ctrl.acked_delete_seq));
      w.u32(ctrl.released_node_count);
      w.u32(ctrl.released_image_count);
      break;
    case C.CTRL_COMMIT_REJECTED:
      w.u32(ctrl.root_id);
      w.u64(BigInt(ctrl.root_incarnation));
      w.u64(BigInt(ctrl.structural_epoch));
      w.u64(BigInt(ctrl.commit_seq));
      w.u16(ctrl.error_code);
      w.u8(ctrl.requires_resync ?? 1);
      w.u8(0);
      w.u32(ctrl.failed_op_index);
      break;
    case C.CTRL_MEASURE_REQ:
      w.u32(ctrl.root_id);
      w.u64(BigInt(ctrl.root_incarnation));
      w.u64(BigInt(ctrl.resize_epoch));
      w.u64(BigInt(ctrl.commit_seq));
      w.u64(BigInt(ctrl.request_id));
      w.nodeId(ctrl.node_id);
      break;
    case C.CTRL_MEASURE_REPLY:
      w.u32(ctrl.root_id);
      w.u64(BigInt(ctrl.root_incarnation));
      w.u64(BigInt(ctrl.resize_epoch));
      w.u64(BigInt(ctrl.commit_seq));
      w.u64(BigInt(ctrl.request_id));
      w.nodeId(ctrl.node_id);
      w.u8(ctrl.status);
      w.zeros(3);
      w.i32(ctrl.x_milli ?? 0);
      w.i32(ctrl.y_milli ?? 0);
      w.i32(ctrl.width_milli ?? 0);
      w.i32(ctrl.height_milli ?? 0);
      break;
    case C.CTRL_PRESENT_AUTH:
      w.u32(ctrl.root_id);
      w.u64(BigInt(ctrl.root_incarnation));
      w.u64(BigInt(ctrl.resize_epoch));
      w.u64(BigInt(ctrl.commit_seq));
      break;
    case C.CTRL_FONT_EPOCH:
      w.u64(BigInt(ctrl.font_epoch));
      w.u32(ctrl.dpi_scale_milli);
      w.u32(0);
      break;
    default:
      throw new Error(`Unknown ctrl_kind ${ctrl.ctrl_kind}`);
  }
  return encodeEnvelope(C.FRAME_KIND_CONTROL, ctrl.ctrl_kind, ctrl.ctrl_flags ?? 0, w.finish());
}

export function encodeTextMeasureFrame(msg) {
  const w = new WireWriter();
  if (msg.measure_kind === C.TEXT_MEASURE_BATCH_REQ) {
    w.u64(BigInt(msg.batch_id));
    w.u64(BigInt(msg.font_epoch));
    w.u32(msg.dpi_scale_milli);
    w.u32(msg.items.length);
    w.u32(msg.round_index);
    w.u32(msg.req_batch_flags ?? 0);
    for (const item of msg.items) {
      w.u64(BigInt(item.request_id));
      w.u32(item.font_id);
      w.u32(item.size_milli);
      w.u16(item.weight);
      w.u16(item.req_flags ?? 0);
      w.u32(item.features ?? 0);
      w.i32(item.letter_spacing_milli ?? 0);
      w.u32(0);
      w.utf8Str(item.text);
    }
  } else if (msg.measure_kind === C.TEXT_MEASURE_BATCH_RESP) {
    w.u64(BigInt(msg.batch_id));
    w.u64(BigInt(msg.font_epoch));
    w.u32(msg.items.length);
    w.u32(0);
    for (const item of msg.items) {
      w.u64(BigInt(item.request_id));
      w.u64(BigInt(item.font_epoch));
      w.i32(item.advance_milli);
      w.i32(item.ascent_milli);
      w.i32(item.descent_milli);
      w.i32(item.bbox_left_milli);
      w.i32(item.bbox_right_milli);
      w.u32(0);
    }
  } else {
    throw new Error(`Unknown measure_kind ${msg.measure_kind}`);
  }
  return encodeEnvelope(C.FRAME_KIND_TEXT_MEASURE, msg.measure_kind, msg.measure_flags ?? 0, w.finish());
}

// --- Decoders implementing exact error precedence (§2.4) ---

export function decodeCommitOps(payloadBytes, opCount) {
  const r = new WireReader(payloadBytes, 0, payloadBytes.length);
  const ops = [];
  for (let i = 0; i < opCount; i++) {
    r.opIndex = i;
    const opcode = r.u8();
    switch (opcode) {
      case C.OP_CREATE_NODE: {
        const node_id = r.nodeId(false);
        const node_kind = r.u8();
        if (node_kind < C.NODE_KIND_VIEW || node_kind > C.NODE_KIND_FRAGMENT_ROOT) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        const initial_flags = r.u8();
        if ((initial_flags & C.NODE_FLAG_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const reserved = r.u16();
        if (reserved !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        ops.push({ opcode, node_id, node_kind, initial_flags });
        break;
      }
      case C.OP_INSERT_BEFORE:
      case C.OP_MOVE_BEFORE: {
        const parent = r.nodeId(true);
        const child = r.nodeId(false);
        const before_sibling = r.nodeId(true);
        ops.push({ opcode, parent, child, before_sibling });
        break;
      }
      case C.OP_REMOVE_CHILD: {
        const parent = r.nodeId(true);
        const child = r.nodeId(false);
        ops.push({ opcode, parent, child });
        break;
      }
      case C.OP_DELETE_SUBTREE: {
        const node_id = r.nodeId(false);
        ops.push({ opcode, node_id });
        break;
      }
      case C.OP_SET_PROPS: {
        const node_id = r.nodeId(false);
        const mode_flags = r.u8();
        if ((mode_flags & C.PROPS_MODE_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const reserved = r.u8();
        if (reserved !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const entryCount = r.u16();
        if (entryCount > C.MAX_PROPS_PER_OP) {
          throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED, i);
        }
        const entries = [];
        for (let k = 0; k < entryCount; k++) {
          const key = r.utf8Str();
          if (key.length === 0) {
            throw new WireDecodeError(C.ERR_INVALID_PROP_KEY, i);
          }
          const val_kind = r.u8();
          if (val_kind === C.PROP_VAL_SET_STRING) {
            entries.push({ key, val_kind, value: r.utf8Str() });
          } else if (val_kind === C.PROP_VAL_SET_INT64) {
            entries.push({ key, val_kind, value: r.i64().toString() });
          } else if (val_kind === C.PROP_VAL_SET_FLOAT64) {
            entries.push({ key, val_kind, value: r.f64() });
          } else if (val_kind === C.PROP_VAL_SET_BOOL) {
            const b = r.u8();
            if (b > 1) throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
            entries.push({ key, val_kind, value: b === 1 });
          } else if (val_kind === C.PROP_VAL_SET_NULL || val_kind === C.PROP_VAL_REMOVE) {
            entries.push({ key, val_kind });
          } else {
            throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
          }
        }
        ops.push({ opcode, node_id, mode_flags, entries });
        break;
      }
      case C.OP_SET_STYLE: {
        const node_id = r.nodeId(false);
        const style_flags = r.u8();
        if ((style_flags & C.STYLE_FLAG_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const reserved = r.u8();
        if (reserved !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const overrideCount = r.u16();
        if (overrideCount > C.MAX_STYLE_OVERRIDES_PER_OP) {
          throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED, i);
        }
        const style_table_version = r.u32();
        const style_table_id = r.u32();
        if ((style_flags & C.STYLE_FLAG_APPLY_TABLE) === 0 && (style_table_version !== 0 || style_table_id !== 0)) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const overrides = [];
        for (let k = 0; k < overrideCount; k++) {
          const prop_id = r.u16();
          if (prop_id === 0 || prop_id > C.STYLE_PROP_MAX_V1) {
            throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
          }
          const val_kind = r.u8();
          if (val_kind > C.STYLE_VAL_STRING) {
            throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
          }
          const val_reserved = r.u8();
          if (val_reserved !== 0) {
            throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
          }
          if (val_kind === C.STYLE_VAL_UNSET) {
            overrides.push({ prop_id, val_kind });
          } else if (val_kind === C.STYLE_VAL_MILLI_PX || val_kind === C.STYLE_VAL_PERCENT_MILLI || val_kind === C.STYLE_VAL_INT32) {
            overrides.push({ prop_id, val_kind, value: r.i32() });
          } else if (val_kind === C.STYLE_VAL_ENUM) {
            overrides.push({ prop_id, val_kind, value: r.u32() });
          } else if (val_kind === C.STYLE_VAL_COLOR_RGBA8) {
            const rgba = Array.from(r.takeBytes(4));
            overrides.push({ prop_id, val_kind, value: rgba });
          } else if (val_kind === C.STYLE_VAL_FLOAT64) {
            overrides.push({ prop_id, val_kind, value: r.f64() });
          } else if (val_kind === C.STYLE_VAL_STRING) {
            overrides.push({ prop_id, val_kind, value: r.utf8Str() });
          }
        }
        ops.push({ opcode, node_id, style_flags, style_table_version, style_table_id, overrides });
        break;
      }
      case C.OP_SET_TEXT: {
        const node_id = r.nodeId(false);
        const text_flags = r.u8();
        if ((text_flags & C.SET_TEXT_FLAG_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        r.expectZeroBytes(3);
        const ack_edit_rev = r.u64();
        if ((text_flags & C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV) === 0 && ack_edit_rev !== 0n) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const text = r.utf8Str();
        ops.push({ opcode, node_id, text_flags, ack_edit_rev: ack_edit_rev.toString(), text });
        break;
      }
      case C.OP_SET_HIDDEN: {
        const node_id = r.nodeId(false);
        const hiddenByte = r.u8();
        if (hiddenByte > 1) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        r.expectZeroBytes(3);
        ops.push({ opcode, node_id, hidden: hiddenByte === 1 });
        break;
      }
      case C.OP_SET_EVENT_MASK: {
        const node_id = r.nodeId(false);
        const capture_mask = r.u32();
        const bubble_mask = r.u32();
        const passive_mask = r.u32();
        const prevent_default_mask = r.u32();
        if (
          ((capture_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0 ||
          ((bubble_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0 ||
          ((passive_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0 ||
          ((prevent_default_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0
        ) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        ops.push({ opcode, node_id, capture_mask, bubble_mask, passive_mask, prevent_default_mask });
        break;
      }
      case C.OP_SET_A11Y: {
        const node_id = r.nodeId(false);
        const a11y_flags = r.u8();
        if ((a11y_flags & C.A11Y_OP_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const role = r.u8();
        if (role > C.A11Y_ROLE_MAX_V1) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        const present_mask = r.u16();
        if ((present_mask & C.A11Y_FIELD_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const clear_mask = r.u16();
        if ((clear_mask & C.A11Y_FIELD_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const reserved = r.u16();
        if (reserved !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const state_flags = r.u32();
        if (((state_flags & C.A11Y_STATE_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        if ((a11y_flags & C.A11Y_OP_CLEAR_ALL) !== 0) {
          if (role !== 0 || present_mask !== 0 || clear_mask !== 0 || state_flags !== 0) {
            throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
          }
          ops.push({ opcode, node_id, a11y_flags, role, present_mask, clear_mask, state_flags });
        } else {
          if ((present_mask & clear_mask) !== 0) {
            throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
          }
          const rec = { opcode, node_id, a11y_flags, role, present_mask, clear_mask, state_flags };
          if (present_mask & C.A11Y_FIELD_LABEL) rec.label = r.utf8Str();
          if (present_mask & C.A11Y_FIELD_VALUE) rec.value = r.utf8Str();
          if (present_mask & C.A11Y_FIELD_DESCRIPTION) rec.description = r.utf8Str();
          if (present_mask & C.A11Y_FIELD_LABELLED_BY) rec.labelled_by = r.nodeId(true);
          if (present_mask & C.A11Y_FIELD_DESCRIBED_BY) rec.described_by = r.nodeId(true);
          if (present_mask & C.A11Y_FIELD_CONTROLS) rec.controls = r.nodeId(true);
          if (present_mask & C.A11Y_FIELD_ACTIVE_DESCENDANT) rec.active_descendant = r.nodeId(true);
          ops.push(rec);
        }
        break;
      }
      case C.OP_SET_EDIT_STATE: {
        const node_id = r.nodeId(false);
        const ack_edit_rev = r.u64();
        const sel_start_utf8 = r.u32();
        const sel_end_utf8 = r.u32();
        const sel_start_utf16 = r.u32();
        const sel_end_utf16 = r.u32();
        const ime_behavior = r.u8();
        if (ime_behavior > C.IME_BEHAVIOR_CANCEL_COMPOSITION) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        const edit_flags = r.u8();
        if ((edit_flags & C.EDIT_FLAG_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const reserved = r.u16();
        if (reserved !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        ops.push({
          opcode,
          node_id,
          ack_edit_rev: ack_edit_rev.toString(),
          sel_start_utf8,
          sel_end_utf8,
          sel_start_utf16,
          sel_end_utf16,
          ime_behavior,
          edit_flags,
        });
        break;
      }
      case C.OP_EVENT_ACK: {
        const node_id = r.nodeId(true);
        const event_seq = r.u64();
        if (event_seq === 0n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD, i);
        }
        const event_bit = r.u32();
        if (((event_bit & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const preventedByte = r.u8();
        if (preventedByte > 1) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        r.expectZeroBytes(3);
        ops.push({
          opcode,
          node_id,
          event_seq: event_seq.toString(),
          event_bit,
          prevented: preventedByte === 1,
        });
        break;
      }
      default:
        throw new WireDecodeError(C.ERR_UNKNOWN_OPCODE, i);
    }
  }
  if (r.remaining() !== 0) {
    throw new WireDecodeError(C.ERR_TRAILING_BYTES, C.NO_OP_INDEX);
  }
  return ops;
}

export function decodeFrame(bytes, expectedFrameKind = null) {
  const r = new WireReader(bytes, 0, bytes.length);

  // Precedence 1..2: magic
  if (bytes.length < 4) throw new WireDecodeError(C.ERR_TRUNCATED);
  const magic = r.u32();
  if (magic !== C.WIRE_MAGIC_U32) throw new WireDecodeError(C.ERR_BAD_MAGIC);

  // Precedence 3..4: version
  if (bytes.length < 6) throw new WireDecodeError(C.ERR_TRUNCATED);
  const version = r.u16();
  if (version !== C.WIRE_VERSION) throw new WireDecodeError(C.ERR_UNSUPPORTED_VERSION);

  // Precedence 5..7: flags & frame_kind
  if (bytes.length < 8) throw new WireDecodeError(C.ERR_TRUNCATED);
  const flags = r.u16();
  if ((flags & C.FRAME_FLAGS_RESERVED_MASK) !== 0) {
    throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
  }
  const frame_kind = flags & C.FRAME_KIND_MASK;
  if (frame_kind > C.FRAME_KIND_TEXT_MEASURE) {
    throw new WireDecodeError(C.ERR_UNKNOWN_FRAME_KIND);
  }
  if (expectedFrameKind !== null && frame_kind !== expectedFrameKind) {
    throw new WireDecodeError(C.ERR_UNKNOWN_FRAME_KIND);
  }

  if (frame_kind === C.FRAME_KIND_COMMIT) {
    if (bytes.length < C.COMMIT_HEADER_BYTES) {
      throw new WireDecodeError(C.ERR_TRUNCATED);
    }
    const root_id = r.u32();
    const root_incarnation = r.u64();
    const structural_epoch = r.u64();
    const commit_seq = r.u64();
    const tx_group_id = r.u64();
    const chunk_index = r.u32();
    const chunk_count = r.u32();
    const op_count = r.u32();
    const payload_len = r.u32();

    // Precedence 9: tx_group_id
    if (tx_group_id !== 0n) {
      throw new WireDecodeError(C.ERR_UNSUPPORTED_TX_GROUP);
    }
    // Precedence 10: header non-zero invariants
    if (root_id === 0 || root_incarnation === 0n || structural_epoch === 0n || commit_seq === 0n) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    // Precedence 11: chunk header bounds
    if (chunk_count === 0 || chunk_count > C.MAX_CHUNKS_PER_COMMIT || chunk_index >= chunk_count) {
      throw new WireDecodeError(C.ERR_INVALID_CHUNK_HEADER);
    }
    // Precedence 12: limits
    if (op_count > C.MAX_OPS_PER_COMMIT || payload_len > C.MAX_CHUNK_PAYLOAD_BYTES) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    }
    // Precedence 13: empty chunk forbidden in multi-chunk commit
    if (chunk_count > 1 && payload_len === 0) {
      throw new WireDecodeError(C.ERR_INVALID_CHUNK_HEADER);
    }
    // Precedence 14..15: exact frame length vs payload_len
    const expectedLen = C.COMMIT_HEADER_BYTES + payload_len;
    if (bytes.length < expectedLen) {
      throw new WireDecodeError(C.ERR_PAYLOAD_LENGTH_MISMATCH);
    }
    if (bytes.length > expectedLen) {
      throw new WireDecodeError(C.ERR_TRAILING_BYTES);
    }

    const payload = bytes.subarray(C.COMMIT_HEADER_BYTES, expectedLen);
    const header = {
      frame_kind,
      root_id,
      root_incarnation: root_incarnation.toString(),
      structural_epoch: structural_epoch.toString(),
      commit_seq: commit_seq.toString(),
      tx_group_id: tx_group_id.toString(),
      chunk_index,
      chunk_count,
      op_count,
      payload_len,
    };

    if (chunk_count === 1) {
      const ops = decodeCommitOps(payload, op_count);
      return { frame_kind, header, ops };
    }
    return { frame_kind, header, chunk_payload: payload };
  }

  // Non-commit 16-byte envelope
  if (bytes.length < C.ENVELOPE_HEADER_BYTES) {
    throw new WireDecodeError(C.ERR_TRUNCATED);
  }
  const kind = r.u8();
  const sub_flags = r.u8();
  const reserved = r.u16();
  const payload_len = r.u32();

  if (reserved !== 0) {
    throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
  }

  if (frame_kind === C.FRAME_KIND_EVENT) {
    if (kind < C.EV_POINTER || kind > C.EV_CLOSE) {
      throw new WireDecodeError(C.ERR_UNKNOWN_OPCODE);
    }
    if (sub_flags !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
    }
  } else if (frame_kind === C.FRAME_KIND_CONTROL) {
    if (kind < C.CTRL_COMMIT_ACCEPTED || kind > C.CTRL_FONT_EPOCH) {
      throw new WireDecodeError(C.ERR_UNKNOWN_OPCODE);
    }
    if (kind === C.CTRL_PRESENT_AUTH) {
      if ((sub_flags & C.PRESENT_FLAG_RESERVED_MASK) !== 0) {
        throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
      }
    } else if (sub_flags !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
    }
  } else if (frame_kind === C.FRAME_KIND_TEXT_MEASURE) {
    if (kind !== C.TEXT_MEASURE_BATCH_REQ && kind !== C.TEXT_MEASURE_BATCH_RESP) {
      throw new WireDecodeError(C.ERR_UNKNOWN_OPCODE);
    }
    if (sub_flags !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
    }
  }

  if (payload_len > C.MAX_FRAME_PAYLOAD_BYTES) {
    throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
  }
  const expectedLen = C.ENVELOPE_HEADER_BYTES + payload_len;
  if (bytes.length < expectedLen) {
    throw new WireDecodeError(C.ERR_PAYLOAD_LENGTH_MISMATCH);
  }
  if (bytes.length > expectedLen) {
    throw new WireDecodeError(C.ERR_TRAILING_BYTES);
  }

  const br = new WireReader(bytes, C.ENVELOPE_HEADER_BYTES, expectedLen);

  if (frame_kind === C.FRAME_KIND_EVENT) {
    const root_id = br.u32();
    const root_incarnation = br.u64();
    const event_seq = br.u64();
    const timestamp_us = br.u64();
    if (root_id === 0 || root_incarnation === 0n || event_seq === 0n) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    const base = {
      frame_kind,
      event_kind: kind,
      event_flags: sub_flags,
      root_id,
      root_incarnation: root_incarnation.toString(),
      event_seq: event_seq.toString(),
      timestamp_us: timestamp_us.toString(),
    };
    let ev;
    switch (kind) {
      case C.EV_POINTER: {
        const target_node = br.nodeId(true);
        const phase = br.u8();
        if (phase < C.POINTER_PHASE_DOWN || phase > C.POINTER_PHASE_LEAVE) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        const button = br.u8();
        if (button > C.POINTER_BUTTON_AUX2) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        const pointer_type = br.u8();
        if (pointer_type < C.POINTER_TYPE_MOUSE || pointer_type > C.POINTER_TYPE_PEN) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(1);
        const pointer_id = br.u32();
        const mods = br.u32();
        if (((mods & C.MOD_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
        }
        const x_milli = br.i32();
        const y_milli = br.i32();
        ev = { ...base, target_node, phase, button, pointer_type, pointer_id, mods, x_milli, y_milli };
        break;
      }
      case C.EV_KEY: {
        const target_node = br.nodeId(true);
        const phase = br.u8();
        if (phase !== C.KEY_PHASE_DOWN && phase !== C.KEY_PHASE_UP) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        const key_flags = br.u8();
        if ((key_flags & C.KEY_FLAG_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
        }
        br.expectZeroBytes(2);
        const mods = br.u32();
        if (((mods & C.MOD_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
        }
        const key_code = br.u32();
        const key = br.utf8Str();
        const code = br.utf8Str();
        ev = { ...base, target_node, phase, key_flags, mods, key_code, key, code };
        break;
      }
      case C.EV_INPUT: {
        const target_node = br.nodeId(false);
        const edit_rev = br.u64();
        const sel_start_utf8 = br.u32();
        const sel_end_utf8 = br.u32();
        const sel_start_utf16 = br.u32();
        const sel_end_utf16 = br.u32();
        const input_kind = br.u8();
        if (input_kind !== C.INPUT_KIND_OPTIMISTIC && input_kind !== C.INPUT_KIND_PREVENTABLE) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        const text = br.utf8Str();
        ev = {
          ...base,
          target_node,
          edit_rev: edit_rev.toString(),
          sel_start_utf8,
          sel_end_utf8,
          sel_start_utf16,
          sel_end_utf16,
          input_kind,
          text,
        };
        break;
      }
      case C.EV_IME: {
        const target_node = br.nodeId(false);
        const ime_phase = br.u8();
        if (ime_phase < C.IME_PHASE_PREEDIT || ime_phase > C.IME_PHASE_CANCEL) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        const cursor_start_utf8 = br.u32();
        const cursor_end_utf8 = br.u32();
        const cursor_start_utf16 = br.u32();
        const cursor_end_utf16 = br.u32();
        const text = br.utf8Str();
        if (ime_phase === C.IME_PHASE_CANCEL && text.length !== 0) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        ev = {
          ...base,
          target_node,
          ime_phase,
          cursor_start_utf8,
          cursor_end_utf8,
          cursor_start_utf16,
          cursor_end_utf16,
          text,
        };
        break;
      }
      case C.EV_SCROLL: {
        const target_node = br.nodeId(true);
        const scroll_x_milli = br.i64();
        const scroll_y_milli = br.i64();
        const delta_x_milli = br.i32();
        const delta_y_milli = br.i32();
        const scroll_phase = br.u8();
        if (scroll_phase > C.SCROLL_PHASE_MOMENTUM) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        const viewport_w_milli = br.i32();
        const viewport_h_milli = br.i32();
        ev = {
          ...base,
          target_node,
          scroll_x_milli: scroll_x_milli.toString(),
          scroll_y_milli: scroll_y_milli.toString(),
          delta_x_milli,
          delta_y_milli,
          scroll_phase,
          viewport_w_milli,
          viewport_h_milli,
        };
        break;
      }
      case C.EV_FOCUS: {
        const target_node = br.nodeId(true);
        const related_node = br.nodeId(true);
        const focus_kind = br.u8();
        if (focus_kind < C.FOCUS_GAINED || focus_kind > C.FOCUS_WINDOW_LOST) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        ev = { ...base, target_node, related_node, focus_kind };
        break;
      }
      case C.EV_RESIZE: {
        const old_resize_epoch = br.u64();
        const new_resize_epoch = br.u64();
        const width_milli = br.i32();
        const height_milli = br.i32();
        const dpi_scale_milli = br.u32();
        if (
          old_resize_epoch === 0n ||
          new_resize_epoch !== old_resize_epoch + 1n ||
          width_milli < 0 ||
          height_milli < 0 ||
          dpi_scale_milli === 0
        ) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        ev = {
          ...base,
          old_resize_epoch: old_resize_epoch.toString(),
          new_resize_epoch: new_resize_epoch.toString(),
          width_milli,
          height_milli,
          dpi_scale_milli,
        };
        break;
      }
      case C.EV_CLOSE: {
        const close_reason = br.u8();
        if (close_reason < C.CLOSE_REASON_USER || close_reason > C.CLOSE_REASON_SYSTEM_SHUTDOWN) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        ev = { ...base, close_reason };
        break;
      }
    }
    if (br.remaining() !== 0) throw new WireDecodeError(C.ERR_TRAILING_BYTES);
    return ev;
  }

  if (frame_kind === C.FRAME_KIND_CONTROL) {
    let ctrl;
    switch (kind) {
      case C.CTRL_COMMIT_ACCEPTED: {
        const root_id = br.u32();
        const root_incarnation = br.u64();
        const structural_epoch = br.u64();
        const commit_seq = br.u64();
        const acked_delete_seq = br.u64();
        const released_node_count = br.u32();
        const released_image_count = br.u32();
        if (root_id === 0 || root_incarnation === 0n || structural_epoch === 0n || commit_seq === 0n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          structural_epoch: structural_epoch.toString(),
          commit_seq: commit_seq.toString(),
          acked_delete_seq: acked_delete_seq.toString(),
          released_node_count,
          released_image_count,
        };
        break;
      }
      case C.CTRL_COMMIT_REJECTED: {
        const root_id = br.u32();
        const root_incarnation = br.u64();
        const structural_epoch = br.u64();
        const commit_seq = br.u64();
        const error_code = br.u16();
        if (error_code === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const requires_resync = br.u8();
        if (requires_resync !== 1) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        br.expectZeroBytes(1);
        const failed_op_index = br.u32();
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          structural_epoch: structural_epoch.toString(),
          commit_seq: commit_seq.toString(),
          error_code,
          requires_resync,
          failed_op_index,
        };
        break;
      }
      case C.CTRL_MEASURE_REQ: {
        const root_id = br.u32();
        const root_incarnation = br.u64();
        const resize_epoch = br.u64();
        const commit_seq = br.u64();
        const request_id = br.u64();
        if (root_id === 0 || root_incarnation === 0n || resize_epoch === 0n || commit_seq === 0n || request_id === 0n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        const node_id = br.nodeId(false);
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          resize_epoch: resize_epoch.toString(),
          commit_seq: commit_seq.toString(),
          request_id: request_id.toString(),
          node_id,
        };
        break;
      }
      case C.CTRL_MEASURE_REPLY: {
        const root_id = br.u32();
        const root_incarnation = br.u64();
        const resize_epoch = br.u64();
        const commit_seq = br.u64();
        const request_id = br.u64();
        if (root_id === 0 || root_incarnation === 0n || resize_epoch === 0n || commit_seq === 0n || request_id === 0n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        const node_id = br.nodeId(false);
        const status = br.u8();
        if (status > C.MEASURE_STATUS_INVALID_NODE) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytes(3);
        const x_milli = br.i32();
        const y_milli = br.i32();
        const width_milli = br.i32();
        const height_milli = br.i32();
        if (status !== C.MEASURE_STATUS_OK && (x_milli !== 0 || y_milli !== 0 || width_milli !== 0 || height_milli !== 0)) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          resize_epoch: resize_epoch.toString(),
          commit_seq: commit_seq.toString(),
          request_id: request_id.toString(),
          node_id,
          status,
          x_milli,
          y_milli,
          width_milli,
          height_milli,
        };
        break;
      }
      case C.CTRL_PRESENT_AUTH: {
        const root_id = br.u32();
        const root_incarnation = br.u64();
        const resize_epoch = br.u64();
        const commit_seq = br.u64();
        if (root_id === 0 || root_incarnation === 0n || resize_epoch === 0n || commit_seq === 0n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          resize_epoch: resize_epoch.toString(),
          commit_seq: commit_seq.toString(),
        };
        break;
      }
      case C.CTRL_FONT_EPOCH: {
        const font_epoch = br.u64();
        const dpi_scale_milli = br.u32();
        if (font_epoch === 0n || dpi_scale_milli === 0) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        br.expectZeroBytes(4);
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          font_epoch: font_epoch.toString(),
          dpi_scale_milli,
        };
        break;
      }
    }
    if (br.remaining() !== 0) throw new WireDecodeError(C.ERR_TRAILING_BYTES);
    return ctrl;
  }

  // FRAME_KIND_TEXT_MEASURE
  let msg;
  if (kind === C.TEXT_MEASURE_BATCH_REQ) {
    const batch_id = br.u64();
    const font_epoch = br.u64();
    const dpi_scale_milli = br.u32();
    const item_count = br.u32();
    const round_index = br.u32();
    const req_batch_flags = br.u32();
    if (batch_id === 0n || font_epoch === 0n || dpi_scale_milli === 0 || round_index === 0 || round_index > C.MAX_TEXT_MEASURE_ROUNDS) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    if (((req_batch_flags & C.TEXT_BATCH_FLAG_RESERVED_BITS) >>> 0) !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
    }
    if (item_count > C.MAX_TEXT_MEASURE_ITEMS) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    }
    const items = [];
    for (let k = 0; k < item_count; k++) {
      const request_id = br.u64();
      const font_id = br.u32();
      const size_milli = br.u32();
      const weight = br.u16();
      const req_flags = br.u16();
      const features = br.u32();
      const letter_spacing_milli = br.i32();
      if (request_id === 0n || size_milli === 0) {
        throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      }
      if ((req_flags & C.TEXT_REQ_FLAG_RESERVED_MASK) !== 0) {
        throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
      }
      br.expectZeroBytes(4);
      const text = br.utf8Str();
      items.push({
        request_id: request_id.toString(),
        font_id,
        size_milli,
        weight,
        req_flags,
        features,
        letter_spacing_milli,
        text,
      });
    }
    msg = {
      frame_kind,
      measure_kind: kind,
      measure_flags: sub_flags,
      batch_id: batch_id.toString(),
      font_epoch: font_epoch.toString(),
      dpi_scale_milli,
      round_index,
      req_batch_flags,
      items,
    };
  } else {
    const batch_id = br.u64();
    const font_epoch = br.u64();
    const item_count = br.u32();
    if (batch_id === 0n || font_epoch === 0n) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    if (item_count > C.MAX_TEXT_MEASURE_ITEMS) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    }
    br.expectZeroBytes(4);
    const items = [];
    for (let k = 0; k < item_count; k++) {
      const request_id = br.u64();
      const item_font_epoch = br.u64();
      if (request_id === 0n || item_font_epoch === 0n) {
        throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      }
      const advance_milli = br.i32();
      const ascent_milli = br.i32();
      const descent_milli = br.i32();
      const bbox_left_milli = br.i32();
      const bbox_right_milli = br.i32();
      br.expectZeroBytes(4);
      items.push({
        request_id: request_id.toString(),
        font_epoch: item_font_epoch.toString(),
        advance_milli,
        ascent_milli,
        descent_milli,
        bbox_left_milli,
        bbox_right_milli,
      });
    }
    msg = {
      frame_kind,
      measure_kind: kind,
      measure_flags: sub_flags,
      batch_id: batch_id.toString(),
      font_epoch: font_epoch.toString(),
      items,
    };
  }
  if (br.remaining() !== 0) throw new WireDecodeError(C.ERR_TRAILING_BYTES);
  return msg;
}

// --- Authoritative Scheduler & Retained Tree Reference Simulator ---

function cloneNode(n) {
  return {
    id: { ...n.id },
    parent_id: { ...n.parent_id },
    kind: n.kind,
    flags: n.flags,
    children: n.children.map((c) => ({ ...c })),
    text: n.text,
    edit_rev: n.edit_rev,
    synced_edit_rev: n.synced_edit_rev,
    sel_start_utf8: n.sel_start_utf8,
    sel_end_utf8: n.sel_end_utf8,
    sel_start_utf16: n.sel_start_utf16,
    sel_end_utf16: n.sel_end_utf16,
    style_table_version: n.style_table_version,
    style_table_id: n.style_table_id,
    style_overrides: new Map(n.style_overrides),
    props: new Map(n.props),
    capture_mask: n.capture_mask,
    bubble_mask: n.bubble_mask,
    passive_mask: n.passive_mask,
    prevent_default_mask: n.prevent_default_mask,
    a11y: n.a11y ? { ...n.a11y } : null,
  };
}

function sameId(a, b) {
  return a.index === b.index && a.gen === b.gen;
}

function isNullId(id) {
  return id.index === 0 && id.gen === 0;
}

function compareNodeIds(a, b) {
  if (a.index !== b.index) return a.index - b.index;
  return a.gen - b.gen;
}

export class RootSim {
  constructor(root_id, root_incarnation, structural_epoch = 1n, resize_epoch = 1n) {
    this.root_id = root_id;
    this.root_incarnation = BigInt(root_incarnation);
    this.structural_epoch = BigInt(structural_epoch);
    this.resize_epoch = BigInt(resize_epoch);
    this.alive = true;
    this.requires_resync = false;
    this.latest_applied_commit = 0n;
    this.acked_delete_seq = 0n;
    this.latest_presented_resize_epoch = 0n;
    this.latest_presented_commit = 0n;
    this.measure_recovery = { stage: 'None', floor_commit: 0n };
    this.active_measures = new Map();
    this.staged_chunks = null;

    this.root_children = [];
    this.nodes = new Map(); // index -> Node
    this.slots = new Map(); // index -> { index, gen, state, delete_commit_seq }
    this.high_water_index = 0;
    this.presented_frames = [];
  }

  preAdvanceSlot(index, gen, state = C.SLOT_STATE_REUSABLE, delete_commit_seq = 0n) {
    if (index > this.high_water_index) this.high_water_index = index;
    this.slots.set(index, { index, gen, state, delete_commit_seq: BigInt(delete_commit_seq) });
  }

  allocatorSnapshot() {
    const out = [];
    for (let idx = 1; idx <= this.high_water_index; idx++) {
      const s = this.slots.get(idx);
      if (s) {
        out.push(`${s.index}:${s.gen}:${s.state}:${s.delete_commit_seq}`);
      }
    }
    return `hw=${this.high_water_index}|${out.join(',')}`;
  }

  canonicalTreeBytes() {
    const w = new WireWriter();
    w.u32(C.CANONICAL_TREE_MAGIC_U32);
    w.u32(C.CANONICAL_TREE_VERSION);
    w.u32(this.root_id);
    w.u64(this.root_incarnation);
    w.u64(this.structural_epoch);
    w.u64(this.latest_applied_commit);

    w.u32(this.root_children.length);
    for (const c of this.root_children) w.nodeId(c);

    const attached = new Set();
    const ordered = [];
    const visit = (id) => {
      const n = this.nodes.get(id.index);
      if (!n) return;
      attached.add(id.index);
      ordered.push(n);
      for (const ch of n.children) visit(ch);
    };
    for (const c of this.root_children) visit(c);

    const detachedRoots = [];
    for (const n of this.nodes.values()) {
      if (!attached.has(n.id.index) && isNullId(n.parent_id)) {
        detachedRoots.push(n.id);
      }
    }
    detachedRoots.sort(compareNodeIds);
    w.u32(detachedRoots.length);
    for (const id of detachedRoots) w.nodeId(id);
    for (const id of detachedRoots) visit(id);

    w.u32(ordered.length);
    for (const n of ordered) {
      w.nodeId(n.id);
      w.nodeId(n.parent_id);
      w.u8(n.kind);
      w.u8(n.flags);
      w.u16(0);
      w.u32(n.children.length);
      for (const ch of n.children) w.nodeId(ch);
      w.utf8Str(n.text);
      w.u64(n.edit_rev);
      w.u64(n.synced_edit_rev);
      w.u32(n.sel_start_utf8);
      w.u32(n.sel_end_utf8);
      w.u32(n.sel_start_utf16);
      w.u32(n.sel_end_utf16);
      w.u32(n.style_table_version);
      w.u32(n.style_table_id);

      const styleKeys = Array.from(n.style_overrides.keys()).sort((a, b) => a - b);
      w.u32(styleKeys.length);
      for (const pid of styleKeys) {
        const sv = n.style_overrides.get(pid);
        w.u16(pid);
        w.u8(sv.val_kind);
        if (sv.val_kind === C.STYLE_VAL_MILLI_PX || sv.val_kind === C.STYLE_VAL_PERCENT_MILLI || sv.val_kind === C.STYLE_VAL_INT32) w.i32(sv.value);
        else if (sv.val_kind === C.STYLE_VAL_ENUM) w.u32(sv.value);
        else if (sv.val_kind === C.STYLE_VAL_COLOR_RGBA8) w.bytes(sv.value);
        else if (sv.val_kind === C.STYLE_VAL_FLOAT64) {
          if (Number.isNaN(sv.value)) w.u64(C.CANONICAL_NAN_BITS);
          else w.f64(sv.value);
        } else if (sv.val_kind === C.STYLE_VAL_STRING) w.utf8Str(sv.value);
      }

      const propKeys = Array.from(n.props.keys()).sort((a, b) => {
        const ba = utf8Encoder.encode(a);
        const bb = utf8Encoder.encode(b);
        const m = Math.min(ba.length, bb.length);
        for (let i = 0; i < m; i++) {
          if (ba[i] !== bb[i]) return ba[i] - bb[i];
        }
        return ba.length - bb.length;
      });
      w.u32(propKeys.length);
      for (const pk of propKeys) {
        const pv = n.props.get(pk);
        w.utf8Str(pk);
        w.u8(pv.val_kind);
        if (pv.val_kind === C.PROP_VAL_SET_STRING) w.utf8Str(pv.value);
        else if (pv.val_kind === C.PROP_VAL_SET_INT64) w.i64(BigInt(pv.value));
        else if (pv.val_kind === C.PROP_VAL_SET_FLOAT64) {
          if (Number.isNaN(pv.value)) w.u64(C.CANONICAL_NAN_BITS);
          else w.f64(pv.value);
        } else if (pv.val_kind === C.PROP_VAL_SET_BOOL) w.u8(pv.value ? 1 : 0);
      }

      w.u32(n.capture_mask);
      w.u32(n.bubble_mask);
      w.u32(n.passive_mask);
      w.u32(n.prevent_default_mask);

      if (n.a11y) {
        w.u8(1);
        w.u8(n.a11y.role);
        w.u16(0);
        w.u32(n.a11y.state_flags);
        w.utf8Str(n.a11y.label);
        w.utf8Str(n.a11y.value);
        w.utf8Str(n.a11y.description);
        w.nodeId(n.a11y.labelled_by);
        w.nodeId(n.a11y.described_by);
        w.nodeId(n.a11y.controls);
        w.nodeId(n.a11y.active_descendant);
      } else {
        w.u8(0);
        w.u8(0);
        w.u16(0);
        w.u32(0);
        w.utf8Str('');
        w.utf8Str('');
        w.utf8Str('');
        w.nodeId({ index: 0, gen: 0 });
        w.nodeId({ index: 0, gen: 0 });
        w.nodeId({ index: 0, gen: 0 });
        w.nodeId({ index: 0, gen: 0 });
      }
    }
    return w.finish();
  }

  canonicalTreeHashHex() {
    return fnv1a64Hex(this.canonicalTreeBytes());
  }

  rejectCommit(commitSeq, code, failedOpIndex = C.NO_OP_INDEX) {
    this.staged_chunks = null;
    this.requires_resync = true;
    return {
      status: 'rejected',
      ctrl_kind: C.CTRL_COMMIT_REJECTED,
      error_code: code,
      error_name: C.ERROR_NAMES[code],
      failed_op_index: failedOpIndex,
      requires_resync: 1,
      commit_seq: commitSeq.toString(),
    };
  }

  applyCommitChunk(header, opsOrPayload) {
    const inc = BigInt(header.root_incarnation);
    const se = BigInt(header.structural_epoch);
    const cseq = BigInt(header.commit_seq);

    if (!this.alive) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED, error_name: 'ERR_ROOT_CLOSED' };
    if (inc !== this.root_incarnation) {
      return { status: 'rejected', error_code: C.ERR_STALE_INCARNATION, error_name: 'ERR_STALE_INCARNATION' };
    }
    if (this.requires_resync) {
      return this.rejectCommit(cseq, C.ERR_RESYNC_REQUIRED);
    }
    if (se !== this.structural_epoch) {
      return this.rejectCommit(cseq, C.ERR_STALE_STRUCTURAL_EPOCH);
    }

    const chunkCount = header.chunk_count ?? 1;
    const chunkIndex = header.chunk_index ?? 0;

    if (chunkCount > 1) {
      const payload = opsOrPayload;
      if (!this.staged_chunks) {
        if (chunkIndex !== 0) {
          return this.rejectCommit(cseq, C.ERR_CHUNK_OUT_OF_ORDER);
        }
        this.staged_chunks = {
          commit_seq: cseq,
          structural_epoch: se,
          chunk_count: chunkCount,
          op_count: header.op_count,
          next_index: 1,
          total_bytes: payload.length,
          parts: [payload],
        };
        return { status: 'staged', chunk_index: 0, chunk_count: chunkCount };
      }
      const st = this.staged_chunks;
      if (
        st.commit_seq !== cseq ||
        st.structural_epoch !== se ||
        st.chunk_count !== chunkCount ||
        st.op_count !== header.op_count
      ) {
        return this.rejectCommit(cseq, C.ERR_CHUNK_HEADER_MISMATCH);
      }
      if (chunkIndex < st.next_index) {
        return this.rejectCommit(cseq, C.ERR_DUPLICATE_CHUNK);
      }
      if (chunkIndex > st.next_index) {
        return this.rejectCommit(cseq, C.ERR_CHUNK_OUT_OF_ORDER);
      }
      if (st.total_bytes + payload.length > C.MAX_COMMIT_PAYLOAD_BYTES) {
        return this.rejectCommit(cseq, C.ERR_LIMIT_EXCEEDED);
      }
      st.parts.push(payload);
      st.total_bytes += payload.length;
      st.next_index += 1;
      if (st.next_index < st.chunk_count) {
        return { status: 'staged', chunk_index: chunkIndex, chunk_count: chunkCount };
      }
      const joined = new Uint8Array(st.total_bytes);
      let off = 0;
      for (const p of st.parts) {
        joined.set(p, off);
        off += p.length;
      }
      this.staged_chunks = null;
      let decodedOps;
      try {
        decodedOps = decodeCommitOps(joined, st.op_count);
      } catch (err) {
        if (err instanceof WireDecodeError) {
          return this.rejectCommit(cseq, err.code, err.failedOpIndex);
        }
        throw err;
      }
      return this.applyDecodedOps(cseq, decodedOps);
    }

    return this.applyDecodedOps(cseq, opsOrPayload);
  }

  applyDecodedOps(cseq, ops) {
    if (cseq <= this.latest_applied_commit) {
      return this.rejectCommit(cseq, C.ERR_DUPLICATE_COMMIT_SEQ);
    }
    if (cseq !== this.latest_applied_commit + 1n) {
      return this.rejectCommit(cseq, C.ERR_COMMIT_SEQ_GAP);
    }

    // Stage copies for strict atomic commit/rollback!
    const stagedNodes = new Map();
    for (const [k, v] of this.nodes.entries()) stagedNodes.set(k, cloneNode(v));
    const stagedRootChildren = this.root_children.map((c) => ({ ...c }));
    const stagedSlots = new Map();
    for (const [k, v] of this.slots.entries()) stagedSlots.set(k, { ...v });
    let stagedHighWater = this.high_water_index;
    const deletedInCommit = [];
    let releasedImageCount = 0;

    const getLive = (id, opIdx) => {
      const slot = stagedSlots.get(id.index);
      if (!slot || slot.state !== C.SLOT_STATE_LIVE) {
        throw new WireDecodeError(C.ERR_NODE_NOT_FOUND, opIdx);
      }
      if (slot.gen !== id.gen) {
        throw new WireDecodeError(C.ERR_GENERATION_MISMATCH, opIdx);
      }
      return stagedNodes.get(id.index);
    };

    const isAttached = (id) => {
      const n = stagedNodes.get(id.index);
      if (!n) return false;
      if (!isNullId(n.parent_id)) return true;
      return stagedRootChildren.some((c) => sameId(c, id));
    };

    const isAncestor = (maybeAnc, nodeId) => {
      let cur = nodeId;
      while (!isNullId(cur)) {
        if (sameId(cur, maybeAnc)) return true;
        const n = stagedNodes.get(cur.index);
        if (!n) break;
        cur = n.parent_id;
      }
      return false;
    };

    const unlinkFromCurrentParent = (childNode) => {
      if (!isNullId(childNode.parent_id)) {
        const oldParent = stagedNodes.get(childNode.parent_id.index);
        if (oldParent) {
          oldParent.children = oldParent.children.filter((c) => !sameId(c, childNode.id));
        }
        childNode.parent_id = { index: 0, gen: 0 };
      } else {
        const idx = stagedRootChildren.findIndex((c) => sameId(c, childNode.id));
        if (idx >= 0) stagedRootChildren.splice(idx, 1);
      }
    };

    try {
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        switch (op.opcode) {
          case C.OP_CREATE_NODE: {
            const { index, gen } = op.node_id;
            const slot = stagedSlots.get(index);
            if (!slot) {
              if (gen !== 1) throw new WireDecodeError(C.ERR_GENERATION_MISMATCH, i);
              if (index > stagedHighWater) stagedHighWater = index;
              stagedSlots.set(index, { index, gen: 1, state: C.SLOT_STATE_LIVE, delete_commit_seq: 0n });
            } else if (slot.state === C.SLOT_STATE_LIVE) {
              throw new WireDecodeError(C.ERR_NODE_ALREADY_EXISTS, i);
            } else if (slot.state === C.SLOT_STATE_RETIRED) {
              throw new WireDecodeError(C.ERR_SLOT_RETIRED, i);
            } else if (slot.state === C.SLOT_STATE_PENDING_DELETE_ACK) {
              throw new WireDecodeError(C.ERR_REUSE_BEFORE_ACK, i);
            } else if (slot.state === C.SLOT_STATE_REUSABLE) {
              if (slot.gen === C.MAX_NODE_GEN) {
                throw new WireDecodeError(C.ERR_SLOT_RETIRED, i);
              }
              const expectedGen = slot.gen + 1;
              if (gen !== expectedGen) {
                throw new WireDecodeError(C.ERR_GENERATION_MISMATCH, i);
              }
              slot.gen = gen;
              slot.state = C.SLOT_STATE_LIVE;
              slot.delete_commit_seq = 0n;
            }
            stagedNodes.set(index, {
              id: { index, gen },
              parent_id: { index: 0, gen: 0 },
              kind: op.node_kind,
              flags: op.initial_flags ?? 0,
              children: [],
              text: '',
              edit_rev: 0n,
              synced_edit_rev: 0n,
              sel_start_utf8: 0,
              sel_end_utf8: 0,
              sel_start_utf16: 0,
              sel_end_utf16: 0,
              style_table_version: 0,
              style_table_id: 0,
              style_overrides: new Map(),
              props: new Map(),
              capture_mask: 0,
              bubble_mask: 0,
              passive_mask: 0,
              prevent_default_mask: 0,
              a11y: null,
            });
            break;
          }
          case C.OP_INSERT_BEFORE: {
            const child = getLive(op.child, i);
            if (isAttached(op.child)) throw new WireDecodeError(C.ERR_ALREADY_ATTACHED, i);
            let list;
            if (isNullId(op.parent)) {
              list = stagedRootChildren;
            } else {
              const parent = getLive(op.parent, i);
              if (sameId(op.parent, op.child) || isAncestor(op.child, op.parent)) {
                throw new WireDecodeError(C.ERR_CYCLE_DETECTED, i);
              }
              list = parent.children;
            }
            if (isNullId(op.before_sibling)) {
              list.push({ ...op.child });
            } else {
              if (sameId(op.before_sibling, op.child)) throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              getLive(op.before_sibling, i);
              const pos = list.findIndex((c) => sameId(c, op.before_sibling));
              if (pos < 0) throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              list.splice(pos, 0, { ...op.child });
            }
            child.parent_id = { ...op.parent };
            break;
          }
          case C.OP_MOVE_BEFORE: {
            const child = getLive(op.child, i);
            let list;
            if (isNullId(op.parent)) {
              list = stagedRootChildren;
            } else {
              const parent = getLive(op.parent, i);
              if (sameId(op.parent, op.child) || isAncestor(op.child, op.parent)) {
                throw new WireDecodeError(C.ERR_CYCLE_DETECTED, i);
              }
              list = parent.children;
            }
            if (!isNullId(op.before_sibling)) {
              if (sameId(op.before_sibling, op.child)) throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              getLive(op.before_sibling, i);
              if (!list.some((c) => sameId(c, op.before_sibling))) {
                throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              }
            }
            unlinkFromCurrentParent(child);
            if (isNullId(op.before_sibling)) {
              list.push({ ...op.child });
            } else {
              const pos = list.findIndex((c) => sameId(c, op.before_sibling));
              list.splice(pos, 0, { ...op.child });
            }
            child.parent_id = { ...op.parent };
            break;
          }
          case C.OP_REMOVE_CHILD: {
            const child = getLive(op.child, i);
            let list;
            if (isNullId(op.parent)) {
              list = stagedRootChildren;
            } else {
              const parent = getLive(op.parent, i);
              list = parent.children;
            }
            const pos = list.findIndex((c) => sameId(c, op.child));
            if (pos < 0) throw new WireDecodeError(C.ERR_NOT_CHILD_OF_PARENT, i);
            list.splice(pos, 1);
            child.parent_id = { index: 0, gen: 0 };
            break;
          }
          case C.OP_DELETE_SUBTREE: {
            const target = getLive(op.node_id, i);
            unlinkFromCurrentParent(target);
            const postOrder = [];
            const collect = (id) => {
              const n = stagedNodes.get(id.index);
              if (!n) return;
              for (const ch of n.children) collect(ch);
              postOrder.push(n);
            };
            collect(op.node_id);
            for (const n of postOrder) {
              stagedNodes.delete(n.id.index);
              if (n.kind === C.NODE_KIND_IMAGE) releasedImageCount += 1;
              const slot = stagedSlots.get(n.id.index);
              slot.delete_commit_seq = cseq;
              if (slot.gen === C.MAX_NODE_GEN) {
                slot.state = C.SLOT_STATE_RETIRED;
              } else {
                slot.state = C.SLOT_STATE_PENDING_DELETE_ACK;
              }
              deletedInCommit.push(n.id);
            }
            break;
          }
          case C.OP_SET_STYLE: {
            const n = getLive(op.node_id, i);
            if ((op.style_flags & C.STYLE_FLAG_APPLY_TABLE) !== 0) {
              n.style_table_version = op.style_table_version;
              n.style_table_id = op.style_table_id;
            }
            if ((op.style_flags & C.STYLE_FLAG_CLEAR_OVERRIDES) !== 0) {
              n.style_overrides.clear();
            }
            for (const ov of op.overrides) {
              if (ov.val_kind === C.STYLE_VAL_UNSET) n.style_overrides.delete(ov.prop_id);
              else n.style_overrides.set(ov.prop_id, ov);
            }
            break;
          }
          case C.OP_SET_TEXT: {
            const n = getLive(op.node_id, i);
            if (
              n.kind !== C.NODE_KIND_TEXT &&
              n.kind !== C.NODE_KIND_TEXT_SPAN &&
              n.kind !== C.NODE_KIND_INPUT &&
              n.kind !== C.NODE_KIND_TEXT_AREA
            ) {
              throw new WireDecodeError(C.ERR_NODE_KIND_MISMATCH, i);
            }
            const hasAck = (op.text_flags & C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV) !== 0;
            const ackRev = BigInt(op.ack_edit_rev ?? 0n);
            if (!hasAck || ackRev >= n.edit_rev) {
              n.text = op.text;
              if (hasAck && ackRev > n.synced_edit_rev) n.synced_edit_rev = ackRev;
            } else if (ackRev > n.synced_edit_rev) {
              n.synced_edit_rev = ackRev;
            }
            break;
          }
          default:
            break;
        }
      }
    } catch (err) {
      if (err instanceof WireDecodeError) {
        return this.rejectCommit(cseq, err.code, err.failedOpIndex);
      }
      throw err;
    }

    // Commit atomically: finalize PendingDeleteAck -> Reusable (except Retired)
    for (const delId of deletedInCommit) {
      const slot = stagedSlots.get(delId.index);
      if (slot.state === C.SLOT_STATE_PENDING_DELETE_ACK) {
        slot.state = C.SLOT_STATE_REUSABLE;
      }
    }

    this.nodes = stagedNodes;
    this.root_children = stagedRootChildren;
    this.slots = stagedSlots;
    this.high_water_index = stagedHighWater;
    this.latest_applied_commit = cseq;
    this.acked_delete_seq = cseq;

    if (this.measure_recovery.stage === 'AwaitingCorrectiveCommit' && cseq > this.measure_recovery.floor_commit) {
      this.measure_recovery = { stage: 'None', floor_commit: 0n };
    }

    return {
      status: 'accepted',
      ctrl_kind: C.CTRL_COMMIT_ACCEPTED,
      commit_seq: cseq.toString(),
      acked_delete_seq: cseq.toString(),
      released_node_count: deletedInCommit.length,
      released_image_count: releasedImageCount,
    };
  }

  requestMeasure(req) {
    const inc = BigInt(req.root_incarnation);
    const epoch = BigInt(req.resize_epoch);
    const cseq = BigInt(req.commit_seq);
    const reqId = BigInt(req.request_id);

    if (!this.alive || inc !== this.root_incarnation || epoch !== this.resize_epoch) {
      return { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
    }
    if (req.defer_until_resize) {
      this.active_measures.set(reqId, { resize_epoch: epoch, commit_seq: cseq, node_id: req.node_id });
      return { status: 'pending', request_id: reqId.toString() };
    }
    if (cseq === 0n || cseq > this.latest_applied_commit) {
      return { status: 'replied', measure_status: C.MEASURE_STATUS_CANCELLED };
    }
    const slot = this.slots.get(req.node_id.index);
    if (!slot || slot.state !== C.SLOT_STATE_LIVE || slot.gen !== req.node_id.gen) {
      return { status: 'replied', measure_status: C.MEASURE_STATUS_INVALID_NODE };
    }
    if (this.measure_recovery.stage === 'AwaitingLiveMeasure') {
      this.measure_recovery = { stage: 'AwaitingCorrectiveCommit', floor_commit: this.latest_applied_commit };
    }
    return {
      status: 'replied',
      measure_status: C.MEASURE_STATUS_OK,
      rect: { x_milli: 0, y_milli: 0, width_milli: 120000, height_milli: 40000 },
    };
  }

  resize(ev) {
    const inc = BigInt(ev.root_incarnation);
    const oldEp = BigInt(ev.old_resize_epoch);
    const newEp = BigInt(ev.new_resize_epoch);
    if (!this.alive) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED };
    if (inc !== this.root_incarnation) return { status: 'rejected', error_code: C.ERR_STALE_INCARNATION };
    if (oldEp !== this.resize_epoch || newEp !== oldEp + 1n) {
      return { status: 'rejected', error_code: C.ERR_INVALID_HEADER_FIELD };
    }
    this.resize_epoch = newEp;
    const cancelledRequests = [];
    for (const [reqId, info] of Array.from(this.active_measures.entries())) {
      if (info.resize_epoch <= oldEp) {
        this.active_measures.delete(reqId);
        cancelledRequests.push(reqId.toString());
      }
    }
    if (cancelledRequests.length > 0 || this.measure_recovery.stage !== 'None') {
      this.measure_recovery = { stage: 'AwaitingLiveMeasure', floor_commit: 0n };
    }
    return {
      status: 'resized',
      new_resize_epoch: newEp.toString(),
      cancelled_requests: cancelledRequests,
      measure_recovery_stage: this.measure_recovery.stage,
    };
  }

  authorizePresent(auth) {
    const inc = BigInt(auth.root_incarnation);
    const epoch = BigInt(auth.resize_epoch);
    const cseq = BigInt(auth.commit_seq);
    const flags = auth.ctrl_flags ?? 0;

    if (!this.alive) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED, error_name: 'ERR_ROOT_CLOSED' };
    if (inc !== this.root_incarnation) {
      return { status: 'rejected', error_code: C.ERR_STALE_INCARNATION, error_name: 'ERR_STALE_INCARNATION' };
    }
    if (this.requires_resync) {
      return { status: 'rejected', error_code: C.ERR_RESYNC_REQUIRED, error_name: 'ERR_RESYNC_REQUIRED' };
    }
    if (cseq > this.latest_applied_commit) {
      return { status: 'rejected', error_code: C.ERR_COMMIT_NOT_APPLIED, error_name: 'ERR_COMMIT_NOT_APPLIED' };
    }
    if (epoch !== this.resize_epoch || cseq !== this.latest_applied_commit || cseq === 0n) {
      return { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, error_name: 'ERR_STALE_PRESENT_AUTH' };
    }
    const strictlyNewer =
      epoch > this.latest_presented_resize_epoch ||
      (epoch === this.latest_presented_resize_epoch && cseq > this.latest_presented_commit);
    if (!strictlyNewer) {
      return { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, error_name: 'ERR_STALE_PRESENT_AUTH' };
    }
    if (this.measure_recovery.stage === 'AwaitingLiveMeasure') {
      return { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' };
    }
    if (this.measure_recovery.stage === 'AwaitingCorrectiveCommit') {
      if ((flags & C.PRESENT_FLAG_NO_CORRECTION_NEEDED) === 0) {
        return { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' };
      }
      this.measure_recovery = { stage: 'None', floor_commit: 0n };
    }

    this.latest_presented_resize_epoch = epoch;
    this.latest_presented_commit = cseq;
    this.presented_frames.push({ resize_epoch: epoch.toString(), commit_seq: cseq.toString() });
    return { status: 'authorized', resize_epoch: epoch.toString(), commit_seq: cseq.toString() };
  }

  resync() {
    this.structural_epoch += 1n;
    this.requires_resync = false;
    this.latest_applied_commit = 0n;
    this.acked_delete_seq = 0n;
    this.staged_chunks = null;
    this.root_children = [];
    this.nodes.clear();
    this.slots.clear();
    this.high_water_index = 0;
    this.measure_recovery = { stage: 'None', floor_commit: 0n };
    return { status: 'resynced', structural_epoch: this.structural_epoch.toString() };
  }

  close() {
    this.alive = false;
    this.staged_chunks = null;
    const cancelled = Array.from(this.active_measures.keys()).map((k) => k.toString());
    this.active_measures.clear();
    this.root_children = [];
    this.nodes.clear();
    this.slots.clear();
    this.high_water_index = 0;
    return { status: 'closed', cancelled_requests: cancelled };
  }
}
