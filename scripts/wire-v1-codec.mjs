/**
 * Reference Wire V1 (`BRW1`) codec, strict RFC 3629 UTF-8 validator (preserving leading U+FEFF),
 * FNV-1a-64 canonical tree hasher, stateful text-measurement replay-fencing session,
 * and authoritative scheduler + retained-tree simulator.
 *
 * Loads all constants directly from `wire/v1/schema.json` so there is
 * a single source of truth across Blood, TypeScript, and verification tooling.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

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

/**
 * Coerces a 64-bit unsigned integer input strictly, rejecting unsafe IEEE-754 Numbers
 * (> Number.MAX_SAFE_INTEGER, non-integer, or negative). Accepts BigInt, safe-integer Number,
 * exact decimal/hex string, or paired `{ lo: u32, hi: u32 }` limbs.
 */
export function coerceU64(val) {
  if (typeof val === 'bigint') {
    if (val < 0n || val > U64_MASK) throw new RangeError(`u64 out of range: ${val}`);
    return val;
  }
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new RangeError(`Unsafe JS Number for u64 (use BigInt or {lo, hi}): ${val}`);
    }
    return BigInt(val);
  }
  if (typeof val === 'string') {
    if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(val)) {
      throw new RangeError(`Invalid u64 string: ${val}`);
    }
    const b = BigInt(val);
    if (b < 0n || b > U64_MASK) throw new RangeError(`u64 out of range: ${val}`);
    return b;
  }
  if (val && typeof val === 'object' && Number.isInteger(val.lo) && Number.isInteger(val.hi)) {
    if (val.lo < 0 || val.lo > 0xffffffff || val.hi < 0 || val.hi > 0xffffffff) {
      throw new RangeError(`u64 limbs out of u32 range: {lo: ${val.lo}, hi: ${val.hi}}`);
    }
    return joinU64(val.lo, val.hi);
  }
  throw new TypeError(`Unsupported u64 input type: ${typeof val}`);
}

/**
 * Coerces a 64-bit signed integer input strictly, rejecting unsafe IEEE-754 Numbers
 * outside [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]. Accepts BigInt, safe-integer Number,
 * exact decimal string, or paired `{ lo: u32, hi: u32 }` two's-complement limbs.
 */
export function coerceI64(val) {
  if (typeof val === 'bigint') {
    if (val < -I64_SIGN || val >= I64_SIGN) throw new RangeError(`i64 out of range: ${val}`);
    return val;
  }
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val)) {
      throw new RangeError(`Unsafe JS Number for i64 (use BigInt or {lo, hi}): ${val}`);
    }
    return BigInt(val);
  }
  if (typeof val === 'string') {
    if (!/^-?[0-9]+$/.test(val)) {
      throw new RangeError(`Invalid i64 string: ${val}`);
    }
    const b = BigInt(val);
    if (b < -I64_SIGN || b >= I64_SIGN) throw new RangeError(`i64 out of range: ${val}`);
    return b;
  }
  if (val && typeof val === 'object' && Number.isInteger(val.lo) && Number.isInteger(val.hi)) {
    if (val.lo < 0 || val.lo > 0xffffffff || val.hi < 0 || val.hi > 0xffffffff) {
      throw new RangeError(`i64 limbs out of u32 range: {lo: ${val.lo}, hi: ${val.hi}}`);
    }
    return joinI64(val.lo, val.hi);
  }
  throw new TypeError(`Unsupported i64 input type: ${typeof val}`);
}

export function splitU64(val) {
  const b = coerceU64(val);
  return {
    lo: Number(b & 0xffffffffn),
    hi: Number((b >> 32n) & 0xffffffffn),
  };
}

export function joinU64(lo, hi) {
  return (BigInt(lo >>> 0)) | (BigInt(hi >>> 0) << 32n);
}

export function splitI64(val) {
  let b = coerceI64(val);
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
// ignoreBOM: true guarantees leading U+FEFF bytes (EF BB BF) are preserved verbatim identically to Blood!
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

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
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`u8 out of range: ${v}`);
    this.ensure(1);
    this.buf[this.len++] = v;
  }

  u16(v) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new RangeError(`u16 out of range: ${v}`);
    this.ensure(2);
    this.view.setUint16(this.len, v, true);
    this.len += 2;
  }

  u32(v) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`u32 out of range: ${v}`);
    this.ensure(4);
    this.view.setUint32(this.len, v, true);
    this.len += 4;
  }

  i32(v) {
    if (!Number.isInteger(v) || v < -0x80000000 || v > 0x7fffffff) throw new RangeError(`i32 out of range: ${v}`);
    this.ensure(4);
    this.view.setInt32(this.len, v, true);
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

  /** A BigInt gives the bits themselves, because JavaScript may change those of a NaN. */
  f64(v) {
    if (typeof v === 'bigint') {
      this.u64(v);
      return;
    }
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
    this.need(8);
    const lo = this.view.getUint32(this.pos, true);
    const hi = this.view.getUint32(this.pos + 4, true);
    this.pos += 8;
    return joinU64(lo, hi);
  }

  i64() {
    this.need(8);
    const lo = this.view.getUint32(this.pos, true);
    const hi = this.view.getUint32(this.pos + 4, true);
    this.pos += 8;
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

  /**
   * Validates `reserved: [u8; N]` strictly one byte at a time so an invalid byte
   * followed by EOF produces ERR_RESERVED_BITS_NON_ZERO identically in Blood and JS.
   */
  expectZeroBytesEach(n) {
    for (let i = 0; i < n; i++) {
      const b = this.u8();
      if (b !== 0) {
        throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, this.opIndex);
      }
    }
  }

  expectU16Zero() {
    if (this.u16() !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, this.opIndex);
    }
  }

  expectU32Zero() {
    if (this.u32() !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, this.opIndex);
    }
  }

  /** Indivisible 8-byte NodeId primitive: checks 8 bytes first, then validates NodeId. */
  nodeId(allowNull) {
    this.need(8);
    const index = this.view.getUint32(this.pos, true);
    const gen = this.view.getUint32(this.pos + 4, true);
    this.pos += 8;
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

  utf8Str(requireNonEmpty = false) {
    const byteLen = this.u32();
    if (byteLen > C.MAX_STRING_BYTES) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED, this.opIndex, `string len ${byteLen}`);
    }
    const raw = this.takeBytes(byteLen);
    if (!isValidUtf8(raw)) {
      throw new WireDecodeError(C.ERR_INVALID_UTF8, this.opIndex);
    }
    if (requireNonEmpty && byteLen === 0) {
      throw new WireDecodeError(C.ERR_INVALID_PROP_KEY, this.opIndex);
    }
    return { text: utf8Decoder.decode(raw), byteLen };
  }
}

// --- Encoders ---

// This reference codec favors conformance over throughput. Reuse the decoder's
// stateless rules so new field constraints apply in both directions.
function checkedEncoding(bytes, validate = decodeFrame) {
  try {
    validate(bytes);
  } catch (cause) {
    if (!(cause instanceof WireDecodeError)) throw cause;
    throw new RangeError(`Invalid Wire V1 encoding: ${cause.message}`, { cause });
  }
  return bytes;
}

// Check before DataView narrows the value and silently drops out-of-range bits.
function checkedFlags(value, reserved, max = 0xff) {
  if (!Number.isInteger(value) || value < 0 || value > max || (value & reserved) !== 0) {
    throw new RangeError(`Invalid Wire V1 flags: ${value}`);
  }
  return value;
}

export function encodeOp(w, op) {
  w.u8(op.opcode);
  switch (op.opcode) {
    case C.OP_CREATE_NODE:
      w.nodeId(op.node_id);
      w.u8(op.node_kind);
      w.u8(checkedFlags(op.initial_flags ?? 0, C.NODE_FLAG_RESERVED_MASK));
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
      w.u8(checkedFlags(op.mode_flags ?? 0, C.PROPS_MODE_RESERVED_MASK));
      w.u8(0);
      w.u16(op.entries.length);
      for (const e of op.entries) {
        w.utf8Str(e.key);
        w.u8(e.val_kind);
        if (e.val_kind === C.PROP_VAL_SET_STRING) w.utf8Str(e.value);
        else if (e.val_kind === C.PROP_VAL_SET_INT64) w.i64(e.value);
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
      if (!(op.style_flags & C.STYLE_FLAG_APPLY_TABLE) &&
          ((op.style_table_version ?? 0) !== 0 || (op.style_table_id ?? 0) !== 0)) {
        throw new RangeError('Style table fields require STYLE_FLAG_APPLY_TABLE');
      }
      w.nodeId(op.node_id);
      w.u8(checkedFlags(op.style_flags ?? 0, C.STYLE_FLAG_RESERVED_MASK));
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
      if (!(op.text_flags & C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV) && coerceU64(op.ack_edit_rev ?? 0n) !== 0n) {
        throw new RangeError('Nonzero ack_edit_rev requires SET_TEXT_FLAG_HAS_ACK_EDIT_REV');
      }
      w.nodeId(op.node_id);
      w.u8(checkedFlags(op.text_flags ?? 0, C.SET_TEXT_FLAG_RESERVED_MASK));
      w.zeros(3);
      w.u64(op.ack_edit_rev ?? 0n);
      w.utf8Str(op.text);
      break;
    case C.OP_SET_HIDDEN:
      w.nodeId(op.node_id);
      w.u8(op.hidden ? 1 : 0);
      w.zeros(3);
      break;
    case C.OP_SET_EVENT_MASK:
      w.nodeId(op.node_id);
      w.u32(checkedFlags(op.capture_mask ?? 0, C.EVENT_MASK_RESERVED_BITS, 0xffffffff));
      w.u32(checkedFlags(op.bubble_mask ?? 0, C.EVENT_MASK_RESERVED_BITS, 0xffffffff));
      w.u32(checkedFlags(op.passive_mask ?? 0, C.EVENT_MASK_RESERVED_BITS, 0xffffffff));
      w.u32(checkedFlags(op.prevent_default_mask ?? 0, C.EVENT_MASK_RESERVED_BITS, 0xffffffff));
      break;
    case C.OP_SET_A11Y: {
      const flags = checkedFlags(op.a11y_flags ?? 0, C.A11Y_OP_RESERVED_MASK);
      const role = op.role ?? 0;
      const pm = checkedFlags(op.present_mask ?? 0, C.A11Y_FIELD_RESERVED_MASK, 0xffff);
      const cm = checkedFlags(op.clear_mask ?? 0, C.A11Y_FIELD_RESERVED_MASK, 0xffff);
      const state = checkedFlags(op.state_flags ?? 0, C.A11Y_STATE_RESERVED_BITS, 0xffffffff);
      if (!Number.isInteger(role) || role < 0 || role > C.A11Y_ROLE_MAX_V1) {
        throw new RangeError('Invalid accessibility role');
      }
      if ((flags & C.A11Y_OP_CLEAR_ALL) && (role || pm || cm || state)) {
        throw new RangeError('A11Y_OP_CLEAR_ALL requires zero role, masks and state');
      }
      if (pm & cm) throw new RangeError('Cannot set and clear the same accessibility field');
      w.nodeId(op.node_id);
      w.u8(flags);
      w.u8(role);
      w.u16(pm);
      w.u16(cm);
      w.u16(0);
      w.u32(state);
      if (pm) {
        if (pm & C.A11Y_FIELD_LABEL) w.utf8Str(op.label);
        if (pm & C.A11Y_FIELD_VALUE) w.utf8Str(op.value);
        if (pm & C.A11Y_FIELD_DESCRIPTION) w.utf8Str(op.description);
        if (pm & C.A11Y_FIELD_LABELLED_BY) w.nodeId(op.labelled_by);
        if (pm & C.A11Y_FIELD_DESCRIBED_BY) w.nodeId(op.described_by);
        if (pm & C.A11Y_FIELD_CONTROLS) w.nodeId(op.controls);
        if (pm & C.A11Y_FIELD_ACTIVE_DESCENDANT) w.nodeId(op.active_descendant);
      }
      break;
    }
    case C.OP_SET_EDIT_STATE:
      w.nodeId(op.node_id);
      w.u64(op.ack_edit_rev ?? 0n);
      w.u32(op.sel_start_utf8 ?? 0);
      w.u32(op.sel_end_utf8 ?? 0);
      w.u32(op.sel_start_utf16 ?? 0);
      w.u32(op.sel_end_utf16 ?? 0);
      w.u8(op.ime_behavior ?? 0);
      w.u8(checkedFlags(op.edit_flags ?? 0, C.EDIT_FLAG_RESERVED_MASK));
      w.u16(0);
      break;
    case C.OP_EVENT_ACK:
      w.nodeId(op.node_id);
      w.u64(op.event_seq);
      w.u32(checkedFlags(op.event_bit, C.EVENT_MASK_RESERVED_BITS, 0xffffffff));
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

/**
 * Raw chunk encoder ONLY for synthesizing malformed test fixtures (e.g. non-zero tx_group_id,
 * invalid chunk indices, or oversized limits). Production callers MUST use `encodeCommitBatch`
 * or `encodeCommitBatches`.
 */
export function encodeCommitChunkRawForTesting({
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
  w.u64(root_incarnation);
  w.u64(structural_epoch);
  w.u64(commit_seq);
  w.u64(tx_group_id);
  w.u32(chunk_index);
  w.u32(chunk_count);
  w.u32(op_count);
  w.u32(payload.length);
  w.bytes(payload);
  return w.finish();
}

/**
 * Raw single-chunk commit encoder ONLY for synthesizing malformed test fixtures.
 */
export function encodeCommitBatchRawForTesting(header, ops) {
  const payload = encodeOpsPayload(ops);
  return encodeCommitChunkRawForTesting({
    ...header,
    chunk_index: header.chunk_index ?? 0,
    chunk_count: header.chunk_count ?? 1,
    op_count: ops.length,
    payload,
  });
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
  if (coerceU64(tx_group_id) !== 0n) {
    throw new RangeError(`tx_group_id MUST be 0 in Wire V1 (got ${tx_group_id})`);
  }
  if (payload.length > C.MAX_CHUNK_PAYLOAD_BYTES) {
    throw new RangeError(
      `Commit chunk payload (${payload.length} B) exceeds MAX_CHUNK_PAYLOAD_BYTES (${C.MAX_CHUNK_PAYLOAD_BYTES} B); use encodeCommitBatches() for multi-chunk segmentation`
    );
  }
  return checkedEncoding(encodeCommitChunkRawForTesting({
    root_id,
    root_incarnation,
    structural_epoch,
    commit_seq,
    tx_group_id: 0n,
    chunk_index,
    chunk_count,
    op_count,
    payload,
  }));
}

/**
 * Encodes a single-chunk Commit Batch frame. Enforces tx_group_id === 0n (§4.2)
 * and rejects payloads > MAX_CHUNK_PAYLOAD_BYTES so callers never emit an invalid
 * oversized single chunk.
 */
export function encodeCommitBatch(header, ops) {
  if ((header.chunk_index ?? 0) !== 0 || (header.chunk_count ?? 1) !== 1) {
    throw new RangeError('Single-batch encoding requires chunk 0 of 1; use encodeCommitBatches for segmentation');
  }
  if (coerceU64(header.tx_group_id ?? 0n) !== 0n) {
    throw new RangeError(`tx_group_id MUST be 0 in Wire V1 (got ${header.tx_group_id})`);
  }
  const payload = encodeOpsPayload(ops);
  if (payload.length > C.MAX_CHUNK_PAYLOAD_BYTES) {
    throw new RangeError(
      `Single-chunk commit payload (${payload.length} B) exceeds MAX_CHUNK_PAYLOAD_BYTES (${C.MAX_CHUNK_PAYLOAD_BYTES} B); use encodeCommitBatches()`
    );
  }
  return encodeCommitChunk({
    ...header,
    tx_group_id: 0n,
    chunk_index: 0,
    chunk_count: 1,
    op_count: ops.length,
    payload,
  });
}

/**
 * Automatically segments any commit (including > 64 KiB commits) into 1..=MAX_CHUNKS_PER_COMMIT
 * valid Commit Batch chunk frames. Enforces tx_group_id === 0n (§4.2).
 */
export function encodeCommitBatches(header, ops) {
  if (coerceU64(header.tx_group_id ?? 0n) !== 0n) {
    throw new RangeError(`tx_group_id MUST be 0 in Wire V1 (got ${header.tx_group_id})`);
  }
  if (ops.length > C.MAX_OPS_PER_COMMIT) {
    throw new RangeError(`op_count ${ops.length} exceeds MAX_OPS_PER_COMMIT (${C.MAX_OPS_PER_COMMIT})`);
  }
  const payload = encodeOpsPayload(ops);
  if (payload.length > C.MAX_COMMIT_PAYLOAD_BYTES) {
    throw new RangeError(
      `Reassembled commit payload (${payload.length} B) exceeds MAX_COMMIT_PAYLOAD_BYTES (${C.MAX_COMMIT_PAYLOAD_BYTES} B)`
    );
  }
  if (payload.length <= C.MAX_CHUNK_PAYLOAD_BYTES) {
    return [
      encodeCommitChunk({
        ...header,
        tx_group_id: 0n,
        chunk_index: 0,
        chunk_count: 1,
        op_count: ops.length,
        payload,
      }),
    ];
  }
  // A chunk may end mid-operation. Validate the complete stream before splitting.
  checkedEncoding(payload, (bytes) => decodeCommitOps(bytes, ops.length));
  const chunkCount = Math.ceil(payload.length / C.MAX_CHUNK_PAYLOAD_BYTES);
  const frames = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * C.MAX_CHUNK_PAYLOAD_BYTES;
    const end = Math.min(payload.length, start + C.MAX_CHUNK_PAYLOAD_BYTES);
    frames.push(
      encodeCommitChunk({
        ...header,
        tx_group_id: 0n,
        chunk_index: i,
        chunk_count: chunkCount,
        op_count: ops.length,
        payload: payload.subarray(start, end),
      })
    );
  }
  return frames;
}

function encodeEnvelope(frameKind, kindByte, subFlags, bodyBytes) {
  const present = frameKind === C.FRAME_KIND_CONTROL && kindByte === C.CTRL_PRESENT_AUTH;
  const w = new WireWriter(C.ENVELOPE_HEADER_BYTES + bodyBytes.length);
  w.u32(C.WIRE_MAGIC_U32);
  w.u16(C.WIRE_VERSION);
  w.u16(frameKind);
  w.u8(kindByte);
  w.u8(checkedFlags(subFlags, present ? C.PRESENT_FLAG_RESERVED_MASK : 0xff));
  w.u16(0);
  w.u32(bodyBytes.length);
  w.bytes(bodyBytes);
  return checkedEncoding(w.finish());
}

export function encodeEventFrame(ev) {
  const w = new WireWriter();
  w.u32(ev.root_id);
  w.u64(ev.root_incarnation);
  w.u64(ev.event_seq);
  w.u64(ev.timestamp_us);
  switch (ev.event_kind) {
    case C.EV_POINTER:
      w.nodeId(ev.target_node);
      w.u8(ev.phase);
      w.u8(ev.button);
      w.u8(ev.pointer_type);
      w.u8(0);
      w.u32(ev.pointer_id);
      w.u32(checkedFlags(ev.mods ?? 0, C.MOD_RESERVED_BITS, 0xffffffff));
      w.i32(ev.x_milli);
      w.i32(ev.y_milli);
      break;
    case C.EV_KEY:
      w.nodeId(ev.target_node);
      w.u8(ev.phase);
      w.u8(checkedFlags(ev.key_flags ?? 0, C.KEY_FLAG_RESERVED_MASK));
      w.u16(0);
      w.u32(checkedFlags(ev.mods ?? 0, C.MOD_RESERVED_BITS, 0xffffffff));
      w.u32(ev.key_code ?? 0);
      w.utf8Str(ev.key);
      w.utf8Str(ev.code);
      break;
    case C.EV_INPUT:
      w.nodeId(ev.target_node);
      w.u64(ev.edit_rev);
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
      w.i64(ev.scroll_x_milli);
      w.i64(ev.scroll_y_milli);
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
      w.u64(ev.old_resize_epoch);
      w.u64(ev.new_resize_epoch);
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
  if (ev.event_kind <= C.EV_FOCUS) {
    const epoch = coerceU64(ev.structural_epoch);
    if (epoch === 0n) throw new RangeError('Tree events require a nonzero structural_epoch');
    w.u64(epoch);
  }
  return encodeEnvelope(C.FRAME_KIND_EVENT, ev.event_kind, ev.event_flags ?? 0, w.finish());
}

export function encodeControlFrame(ctrl) {
  const w = new WireWriter();
  switch (ctrl.ctrl_kind) {
    case C.CTRL_COMMIT_ACCEPTED:
      w.u32(ctrl.root_id);
      w.u64(ctrl.root_incarnation);
      w.u64(ctrl.structural_epoch);
      w.u64(ctrl.commit_seq);
      w.u64(ctrl.acked_delete_seq);
      w.u32(ctrl.released_node_count);
      w.u32(ctrl.released_image_count);
      break;
    case C.CTRL_COMMIT_REJECTED:
      w.u32(ctrl.root_id);
      w.u64(ctrl.root_incarnation);
      w.u64(ctrl.structural_epoch);
      w.u64(ctrl.commit_seq);
      w.u16(ctrl.error_code);
      w.u8(ctrl.requires_resync ?? 1);
      w.u8(0);
      w.u32(ctrl.failed_op_index);
      break;
    case C.CTRL_MEASURE_REQ:
      w.u32(ctrl.root_id);
      w.u64(ctrl.root_incarnation);
      w.u64(ctrl.structural_epoch);
      w.u64(ctrl.resize_epoch);
      w.u64(ctrl.commit_seq);
      w.u64(ctrl.request_id);
      w.nodeId(ctrl.node_id);
      break;
    case C.CTRL_MEASURE_REPLY:
      w.u32(ctrl.root_id);
      w.u64(ctrl.root_incarnation);
      w.u64(ctrl.structural_epoch);
      w.u64(ctrl.resize_epoch);
      w.u64(ctrl.commit_seq);
      w.u64(ctrl.request_id);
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
      w.u64(ctrl.root_incarnation);
      w.u64(ctrl.structural_epoch);
      w.u64(ctrl.resize_epoch);
      w.u64(ctrl.commit_seq);
      break;
    case C.CTRL_FONT_EPOCH:
      w.u64(ctrl.font_epoch);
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
    w.u64(msg.batch_id);
    w.u64(msg.font_epoch);
    w.u32(msg.dpi_scale_milli);
    w.u32(msg.items.length);
    w.u32(msg.round_index);
    w.u32(checkedFlags(msg.req_batch_flags ?? 0, C.TEXT_BATCH_FLAG_RESERVED_BITS, 0xffffffff));
    for (const item of msg.items) {
      w.u64(item.request_id);
      w.u32(item.font_id);
      w.u32(item.size_milli);
      w.u16(item.weight);
      w.u16(checkedFlags(item.req_flags ?? 0, C.TEXT_REQ_FLAG_RESERVED_MASK, 0xffff));
      w.u32(item.features ?? 0);
      w.i32(item.letter_spacing_milli ?? 0);
      w.u32(0);
      w.utf8Str(item.text);
    }
  } else if (msg.measure_kind === C.TEXT_MEASURE_BATCH_RESP) {
    w.u64(msg.batch_id);
    w.u64(msg.font_epoch);
    w.u32(msg.items.length);
    w.u32(0);
    for (const item of msg.items) {
      w.u64(item.request_id);
      w.u64(item.font_epoch);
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

// --- Decoders implementing strict field-by-field sequential precedence (§2.4) ---

export function decodeCommitOps(payloadBytes, opCount) {
  if (!Number.isSafeInteger(opCount) || opCount < 0) {
    throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
  }
  if (opCount > C.MAX_OPS_PER_COMMIT || payloadBytes.byteLength > C.MAX_COMMIT_PAYLOAD_BYTES) {
    throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
  }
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
        r.expectU16Zero();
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
          const { text: key } = r.utf8Str(true);
          const val_kind = r.u8();
          if (val_kind === C.PROP_VAL_SET_STRING) {
            entries.push({ key, val_kind, value: r.utf8Str(false).text });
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
        if ((style_flags & C.STYLE_FLAG_APPLY_TABLE) === 0 && style_table_version !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const style_table_id = r.u32();
        if ((style_flags & C.STYLE_FLAG_APPLY_TABLE) === 0 && style_table_id !== 0) {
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
            overrides.push({ prop_id, val_kind, value: r.utf8Str(false).text });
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
        r.expectZeroBytesEach(3);
        const ack_edit_rev = r.u64();
        if ((text_flags & C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV) === 0 && ack_edit_rev !== 0n) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const { text } = r.utf8Str(false);
        ops.push({ opcode, node_id, text_flags, ack_edit_rev: ack_edit_rev.toString(), text });
        break;
      }
      case C.OP_SET_HIDDEN: {
        const node_id = r.nodeId(false);
        const hiddenByte = r.u8();
        if (hiddenByte > 1) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        r.expectZeroBytesEach(3);
        ops.push({ opcode, node_id, hidden: hiddenByte === 1 });
        break;
      }
      case C.OP_SET_EVENT_MASK: {
        const node_id = r.nodeId(false);
        const capture_mask = r.u32();
        if (((capture_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const bubble_mask = r.u32();
        if (((bubble_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const passive_mask = r.u32();
        if (((passive_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        const prevent_default_mask = r.u32();
        if (((prevent_default_mask & C.EVENT_MASK_RESERVED_BITS) >>> 0) !== 0) {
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
        const clearAll = (a11y_flags & C.A11Y_OP_CLEAR_ALL) !== 0;
        const role = r.u8();
        if (role > C.A11Y_ROLE_MAX_V1) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE, i);
        }
        if (clearAll && role !== 0) {
          throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
        }
        const present_mask = r.u16();
        if ((present_mask & C.A11Y_FIELD_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        if (clearAll && present_mask !== 0) {
          throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
        }
        const clear_mask = r.u16();
        if ((clear_mask & C.A11Y_FIELD_RESERVED_MASK) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        if ((clearAll && clear_mask !== 0) || (present_mask & clear_mask) !== 0) {
          throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
        }
        r.expectU16Zero();
        const state_flags = r.u32();
        if (((state_flags & C.A11Y_STATE_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO, i);
        }
        if (clearAll && state_flags !== 0) {
          throw new WireDecodeError(C.ERR_CONFLICTING_FLAGS, i);
        }
        if (clearAll) {
          ops.push({ opcode, node_id, a11y_flags, role, present_mask, clear_mask, state_flags });
        } else {
          const rec = { opcode, node_id, a11y_flags, role, present_mask, clear_mask, state_flags };
          if (present_mask & C.A11Y_FIELD_LABEL) rec.label = r.utf8Str(false).text;
          if (present_mask & C.A11Y_FIELD_VALUE) rec.value = r.utf8Str(false).text;
          if (present_mask & C.A11Y_FIELD_DESCRIPTION) rec.description = r.utf8Str(false).text;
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
        r.expectU16Zero();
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
        r.expectZeroBytesEach(3);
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

    if (tx_group_id !== 0n) {
      throw new WireDecodeError(C.ERR_UNSUPPORTED_TX_GROUP);
    }
    if (root_id === 0 || root_incarnation === 0n || structural_epoch === 0n || commit_seq === 0n) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    if (chunk_count === 0 || chunk_count > C.MAX_CHUNKS_PER_COMMIT || chunk_index >= chunk_count) {
      throw new WireDecodeError(C.ERR_INVALID_CHUNK_HEADER);
    }
    if (op_count > C.MAX_OPS_PER_COMMIT || payload_len > C.MAX_CHUNK_PAYLOAD_BYTES) {
      throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    }
    if (chunk_count > 1 && payload_len === 0) {
      throw new WireDecodeError(C.ERR_INVALID_CHUNK_HEADER);
    }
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
    if (root_id === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const root_incarnation = br.u64();
    if (root_incarnation === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const event_seq = br.u64();
    if (event_seq === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const timestamp_us = br.u64();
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
        const res_b = br.u8();
        if (res_b !== 0) throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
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
        br.expectU16Zero();
        const mods = br.u32();
        if (((mods & C.MOD_RESERVED_BITS) >>> 0) !== 0) {
          throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
        }
        const key_code = br.u32();
        const key = br.utf8Str(false).text;
        const code = br.utf8Str(false).text;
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
        br.expectZeroBytesEach(3);
        const text = br.utf8Str(false).text;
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
        br.expectZeroBytesEach(3);
        const cursor_start_utf8 = br.u32();
        const cursor_end_utf8 = br.u32();
        const cursor_start_utf16 = br.u32();
        const cursor_end_utf16 = br.u32();
        const { text, byteLen } = br.utf8Str(false);
        if (ime_phase === C.IME_PHASE_CANCEL && byteLen !== 0) {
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
        br.expectZeroBytesEach(3);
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
        br.expectZeroBytesEach(3);
        ev = { ...base, target_node, related_node, focus_kind };
        break;
      }
      case C.EV_RESIZE: {
        const old_resize_epoch = br.u64();
        if (old_resize_epoch === 0n || old_resize_epoch === C.U64_MAX_SENTINEL) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        const new_resize_epoch = br.u64();
        if (new_resize_epoch !== old_resize_epoch + 1n) {
          throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        }
        const width_milli = br.i32();
        if (width_milli < 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const height_milli = br.i32();
        if (height_milli < 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const dpi_scale_milli = br.u32();
        if (dpi_scale_milli === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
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
        br.expectZeroBytesEach(3);
        ev = { ...base, close_reason };
        break;
      }
    }
    if (kind <= C.EV_FOCUS) {
      const epoch = br.u64();
      if (epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      ev.structural_epoch = epoch.toString();
    }
    if (br.remaining() !== 0) throw new WireDecodeError(C.ERR_TRAILING_BYTES);
    return ev;
  }

  if (frame_kind === C.FRAME_KIND_CONTROL) {
    let ctrl;
    switch (kind) {
      case C.CTRL_COMMIT_ACCEPTED: {
        const root_id = br.u32();
        if (root_id === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const root_incarnation = br.u64();
        if (root_incarnation === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const structural_epoch = br.u64();
        if (structural_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const commit_seq = br.u64();
        if (commit_seq === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const acked_delete_seq = br.u64();
        const released_node_count = br.u32();
        const released_image_count = br.u32();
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
        const res_b = br.u8();
        if (res_b !== 0) throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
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
        if (root_id === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const root_incarnation = br.u64();
        if (root_incarnation === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const structural_epoch = br.u64();
        if (structural_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const resize_epoch = br.u64();
        if (resize_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const commit_seq = br.u64();
        if (commit_seq === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const request_id = br.u64();
        if (request_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const node_id = br.nodeId(false);
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          structural_epoch: structural_epoch.toString(),
          resize_epoch: resize_epoch.toString(),
          commit_seq: commit_seq.toString(),
          request_id: request_id.toString(),
          node_id,
        };
        break;
      }
      case C.CTRL_MEASURE_REPLY: {
        const root_id = br.u32();
        if (root_id === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const root_incarnation = br.u64();
        if (root_incarnation === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const structural_epoch = br.u64();
        if (structural_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const resize_epoch = br.u64();
        if (resize_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const commit_seq = br.u64();
        if (commit_seq === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const request_id = br.u64();
        if (request_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const node_id = br.nodeId(false);
        const status = br.u8();
        if (status > C.MEASURE_STATUS_INVALID_NODE) {
          throw new WireDecodeError(C.ERR_INVALID_ENUM_VALUE);
        }
        br.expectZeroBytesEach(3);
        const x_milli = br.i32();
        if (status !== C.MEASURE_STATUS_OK && x_milli !== 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const y_milli = br.i32();
        if (status !== C.MEASURE_STATUS_OK && y_milli !== 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const width_milli = br.i32();
        if (status !== C.MEASURE_STATUS_OK && width_milli !== 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const height_milli = br.i32();
        if (status !== C.MEASURE_STATUS_OK && height_milli !== 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          structural_epoch: structural_epoch.toString(),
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
        if (root_id === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const root_incarnation = br.u64();
        if (root_incarnation === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const structural_epoch = br.u64();
        if (structural_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const resize_epoch = br.u64();
        if (resize_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const commit_seq = br.u64();
        if (commit_seq === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        ctrl = {
          frame_kind,
          ctrl_kind: kind,
          ctrl_flags: sub_flags,
          root_id,
          root_incarnation: root_incarnation.toString(),
          structural_epoch: structural_epoch.toString(),
          resize_epoch: resize_epoch.toString(),
          commit_seq: commit_seq.toString(),
        };
        break;
      }
      case C.CTRL_FONT_EPOCH: {
        const font_epoch = br.u64();
        if (font_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        const dpi_scale_milli = br.u32();
        if (dpi_scale_milli === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
        br.expectU32Zero();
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

  // FRAME_KIND_TEXT_MEASURE — strictly field-by-field!
  let msg;
  if (kind === C.TEXT_MEASURE_BATCH_REQ) {
    const batch_id = br.u64();
    if (batch_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const font_epoch = br.u64();
    if (font_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const dpi_scale_milli = br.u32();
    if (dpi_scale_milli === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const item_count = br.u32();
    if (item_count > C.MAX_TEXT_MEASURE_ITEMS) throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    const round_index = br.u32();
    if (round_index === 0 || round_index > C.MAX_TEXT_MEASURE_ROUNDS) {
      throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    }
    const req_batch_flags = br.u32();
    if (((req_batch_flags & C.TEXT_BATCH_FLAG_RESERVED_BITS) >>> 0) !== 0) {
      throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
    }
    const items = [];
    for (let k = 0; k < item_count; k++) {
      const request_id = br.u64();
      if (request_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      const font_id = br.u32();
      const size_milli = br.u32();
      if (size_milli === 0) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      const weight = br.u16();
      const req_flags = br.u16();
      if ((req_flags & C.TEXT_REQ_FLAG_RESERVED_MASK) !== 0) {
        throw new WireDecodeError(C.ERR_RESERVED_BITS_NON_ZERO);
      }
      const features = br.u32();
      const letter_spacing_milli = br.i32();
      br.expectU32Zero();
      const text = br.utf8Str(false).text;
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
    if (batch_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const font_epoch = br.u64();
    if (font_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
    const item_count = br.u32();
    if (item_count > C.MAX_TEXT_MEASURE_ITEMS) throw new WireDecodeError(C.ERR_LIMIT_EXCEEDED);
    br.expectU32Zero();
    const items = [];
    for (let k = 0; k < item_count; k++) {
      const request_id = br.u64();
      if (request_id === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      const item_font_epoch = br.u64();
      if (item_font_epoch === 0n) throw new WireDecodeError(C.ERR_INVALID_HEADER_FIELD);
      const advance_milli = br.i32();
      const ascent_milli = br.i32();
      const descent_milli = br.i32();
      const bbox_left_milli = br.i32();
      const bbox_right_milli = br.i32();
      br.expectU32Zero();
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

// --- Stateful Text Measurement Replay-Fencing Session (§8.2) ---

export class TextMeasureSession {
  constructor(initialFontEpoch = 1n, initialBatchId = 0n, initialReqId = 0n) {
    this.font_epoch = coerceU64(initialFontEpoch);
    this.next_batch_id = coerceU64(initialBatchId);
    this.next_request_id = coerceU64(initialReqId);
    this.active_batch_id = 0n;
    this.pending_requests = new Map(); // BigInt(request_id) -> { text }
    this.cache = new Map(); // `${font_epoch}:${text}` -> metrics
  }

  bumpFontEpoch() {
    if (this.font_epoch === C.U64_MAX_SENTINEL) {
      return { status: 'rejected', error_code: C.ERR_COUNTER_EXHAUSTED };
    }
    this.font_epoch += 1n;
    this.pending_requests.clear();
    this.active_batch_id = 0n;
    this.cache.clear();
    return { status: 'ok', font_epoch: this.font_epoch.toString() };
  }

  emitBatch(texts) {
    if (this.next_batch_id === C.U64_MAX_SENTINEL) {
      return { status: 'rejected', error_code: C.ERR_COUNTER_EXHAUSTED };
    }
    if (BigInt(texts.length) > C.U64_MAX_SENTINEL - this.next_request_id) {
      return { status: 'rejected', error_code: C.ERR_COUNTER_EXHAUSTED };
    }
    this.next_batch_id += 1n;
    this.active_batch_id = this.next_batch_id;
    this.pending_requests.clear();
    const items = [];
    for (const text of texts) {
      this.next_request_id += 1n;
      const reqId = this.next_request_id;
      this.pending_requests.set(reqId, { text });
      items.push({ request_id: reqId.toString(), text });
    }
    return {
      status: 'ok',
      batch_id: this.active_batch_id.toString(),
      font_epoch: this.font_epoch.toString(),
      items,
    };
  }

  /**
   * Atomically validates and applies a decoded TEXT_MEASURE_BATCH_RESP.
   * Rejects mismatched batch_id, mismatched batch or per-item font_epoch,
   * duplicate request_id within the batch, or unknown/already-consumed request_id
   * with ERR_STALE_MEASURE_BATCH and ZERO cache mutations.
   */
  supplyResponse(respFrameBytes) {
    const resp = decodeFrame(respFrameBytes, C.FRAME_KIND_TEXT_MEASURE);
    if (resp.measure_kind !== C.TEXT_MEASURE_BATCH_RESP) {
      return { status: 'rejected', error_code: C.ERR_UNKNOWN_OPCODE };
    }
    const batchId = coerceU64(resp.batch_id);
    const batchEpoch = coerceU64(resp.font_epoch);
    if (this.active_batch_id === 0n || batchId !== this.active_batch_id || batchEpoch !== this.font_epoch) {
      return { status: 'rejected', error_code: C.ERR_STALE_MEASURE_BATCH };
    }
    // Atomic pre-validation pass (zero cache mutation on any failure!)
    const seenIds = new Set();
    for (const item of resp.items) {
      const reqId = coerceU64(item.request_id);
      const itemEpoch = coerceU64(item.font_epoch);
      if (itemEpoch !== this.font_epoch) {
        return { status: 'rejected', error_code: C.ERR_STALE_MEASURE_BATCH };
      }
      if (seenIds.has(reqId)) {
        return { status: 'rejected', error_code: C.ERR_STALE_MEASURE_BATCH };
      }
      if (!this.pending_requests.has(reqId)) {
        return { status: 'rejected', error_code: C.ERR_STALE_MEASURE_BATCH };
      }
      seenIds.add(reqId);
    }
    // Commit all items and consume request_ids permanently.
    for (const item of resp.items) {
      const reqId = coerceU64(item.request_id);
      const meta = this.pending_requests.get(reqId);
      this.pending_requests.delete(reqId);
      this.cache.set(`${this.font_epoch}:${meta.text}`, {
        advance_milli: item.advance_milli,
        ascent_milli: item.ascent_milli,
        descent_milli: item.descent_milli,
        bbox_left_milli: item.bbox_left_milli,
        bbox_right_milli: item.bbox_right_milli,
      });
    }
    if (this.pending_requests.size === 0) this.active_batch_id = 0n;
    return { status: 'accepted', accepted_count: resp.items.length };
  }
}

// --- Authoritative Scheduler & Retained Tree Reference Simulator ---

function defaultA11y() {
  return {
    role: 0,
    state_flags: 0,
    label: '',
    value: '',
    description: '',
    labelled_by: { index: 0, gen: 0 },
    described_by: { index: 0, gen: 0 },
    controls: { index: 0, gen: 0 },
    active_descendant: { index: 0, gen: 0 },
  };
}

function cloneA11y(a) {
  if (!a) return null;
  return {
    role: a.role,
    state_flags: a.state_flags,
    label: a.label,
    value: a.value,
    description: a.description,
    labelled_by: { ...a.labelled_by },
    described_by: { ...a.described_by },
    controls: { ...a.controls },
    active_descendant: { ...a.active_descendant },
  };
}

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
    a11y: cloneA11y(n.a11y),
  };
}

function sameId(a, b) {
  return a.index === b.index && a.gen === b.gen;
}

const takesEdits = (kind) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA;

function isNullId(id) {
  return id.index === 0 && id.gen === 0;
}

function compareNodeIds(a, b) {
  if (a.index !== b.index) return a.index - b.index;
  return a.gen - b.gen;
}

// Map one delivered event to its prevent-default bit. Optimistic edits use
// ack_edit_rev instead of blocking on an OP_EVENT_ACK.
function eventBit(ev) {
  switch (ev.event_kind) {
    case C.EV_POINTER:
      return [0, C.EVENT_MASK_POINTER_DOWN, C.EVENT_MASK_POINTER_UP, C.EVENT_MASK_POINTER_MOVE,
        C.EVENT_MASK_POINTER_CANCEL, C.EVENT_MASK_POINTER_ENTER_LEAVE, C.EVENT_MASK_POINTER_ENTER_LEAVE][ev.phase];
    case C.EV_KEY: return ev.phase === C.KEY_PHASE_DOWN ? C.EVENT_MASK_KEY_DOWN : C.EVENT_MASK_KEY_UP;
    case C.EV_INPUT: return ev.input_kind === C.INPUT_KIND_PREVENTABLE ? C.EVENT_MASK_TEXT_INPUT : 0;
    case C.EV_IME: return C.EVENT_MASK_IME;
    case C.EV_SCROLL: return C.EVENT_MASK_SCROLL;
    case C.EV_FOCUS:
      return ev.focus_kind === C.FOCUS_GAINED || ev.focus_kind === C.FOCUS_WINDOW_GAINED
        ? C.EVENT_MASK_FOCUS : C.EVENT_MASK_BLUR;
    default: throw new RangeError('Expected a tree event');
  }
}

// One past U64_MAX_SENTINEL. No frame can carry it, so it only appears where the host needs the next value.
const PAST_LAST_U64 = U64_MASK + 1n;
const coerceNextU64 = (val) => (val === PAST_LAST_U64 ? val : coerceU64(val));
// Kept for EV_CLOSE, so a root that runs out can still say it closed.
const CLOSE_EVENT_SEQ = C.U64_MAX_SENTINEL;
const sizeOf = ({ width_milli, height_milli, dpi_scale_milli }) => ({ width_milli, height_milli, dpi_scale_milli });

export class RootSim {
  constructor(root_id, root_incarnation, structural_epoch = 1n, resize_epoch = 1n, viewport = {}) {
    this.root_id = root_id;
    this.root_incarnation = coerceU64(root_incarnation);
    this.structural_epoch = coerceU64(structural_epoch);
    this.resize_epoch = coerceU64(resize_epoch);
    this.viewport = sizeOf(viewport);
    this.alive = true;
    this.requires_resync = false;
    this.rebuilding = false; // From a resync until the first frame of its epoch.
    this.latest_applied_commit = 0n;
    this.last_bound_commit = 0n; // Highest sequence reserved for a submitted attempt in this epoch.
    this.acked_delete_seq = 0n;
    this.latest_presented_structural_epoch = 0n;
    this.latest_presented_resize_epoch = 0n;
    this.latest_presented_commit = 0n;
    this.measured = false; // From the first measure of this mount until it closes.
    this.settle_required = false; // Measuring components must run again before the next frame.
    this.active_measures = new Map(); // BigInt(request_id) -> { structural_epoch, resize_epoch, commit_seq, node_id, waiting_for_commit }
    this.staged_chunks = null;

    this.root_children = [];
    this.nodes = new Map(); // index -> Node
    this.slots = new Map(); // index -> { index, gen, state, delete_commit_seq }
    this.high_water_index = 0;
    this.presented_frames = [];
    this.last_tree_event_seq = 0n;
    this.blocked_tree_event = null;
    this.pending_event_acks = new Map();
    this.event_ack_count = 0;
  }

  // Final admission, including events decoded before a concurrent resync.
  dispatchTreeEvent(ev) {
    const reject = (error_code) => ({ status: 'rejected', error_code });
    if (!this.alive) return reject(C.ERR_ROOT_CLOSED);
    if (ev.root_id !== this.root_id) return reject(C.ERR_ROOT_MISMATCH);
    if (coerceU64(ev.root_incarnation) !== this.root_incarnation) return reject(C.ERR_STALE_INCARNATION);
    // The last frame of the old epoch stays on screen until the rebuilt tree is presented.
    if (this.requires_resync || this.rebuilding) return reject(C.ERR_RESYNC_REQUIRED);
    if (coerceU64(ev.structural_epoch) !== this.structural_epoch) return reject(C.ERR_STALE_STRUCTURAL_EPOCH);
    const seq = coerceU64(ev.event_seq);
    if (seq <= this.last_tree_event_seq) return reject(C.ERR_STALE_EVENT);
    const bit = eventBit(ev);
    // Only the original queue head may retry, even after an ACK frees space.
    const head = this.blocked_tree_event;
    if (head) {
      if (!isDeepStrictEqual(ev, head)) {
        return reject(C.ERR_LIMIT_EXCEEDED);
      }
      // Revalidate the head. A deleted target ends this retry without delivery.
      this.blocked_tree_event = null;
    }
    for (const id of [ev.target_node, ev.related_node]) {
      if (!id || isNullId(id)) continue;
      const node = this.nodes.get(id.index);
      if (!node) return reject(C.ERR_NODE_NOT_FOUND);
      if (!sameId(node.id, id)) return reject(C.ERR_GENERATION_MISMATCH);
    }
    const target = this.nodes.get(ev.target_node.index);
    const pending = (target?.prevent_default_mask & bit) !== 0;
    if (pending && this.pending_event_acks.size >= C.MAX_PENDING_EVENT_ACKS) {
      this.blocked_tree_event = head ?? structuredClone(ev);
      return reject(C.ERR_LIMIT_EXCEEDED);
    }
    if (seq === CLOSE_EVENT_SEQ) return this.closeExhausted();
    if (pending) this.recordPendingAck(seq, ev.target_node, bit);
    this.last_tree_event_seq = seq;
    return { status: 'delivered', ack_required: pending };
  }

  liveNode(id) {
    const node = this.nodes.get(id.index);
    return node && sameId(node.id, id) ? node : undefined;
  }

  /** Records an event that needs an answer. Returns false for a node that isn't live, or if the table is full (§6.2). */
  recordPendingAck(event_seq, node_id, event_bit) {
    if (!this.liveNode(node_id) || this.pending_event_acks.size >= C.MAX_PENDING_EVENT_ACKS) return false;
    this.pending_event_acks.set(event_seq, { node_id: { ...node_id }, event_bit });
    return true;
  }

  /** Stores what the user typed or selected. Returns false if the node isn't live or takes no edits (§5.12). */
  recordLocalEdit(node_id, { edit_rev, text, sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16 }) {
    const node = this.liveNode(node_id);
    if (!node || !takesEdits(node.kind)) return false;
    Object.assign(node, { edit_rev, text, sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16 });
    return true;
  }

  preAdvanceSlot(index, gen, state = C.SLOT_STATE_REUSABLE, delete_commit_seq = 0n) {
    if (index > this.high_water_index) this.high_water_index = index;
    this.slots.set(index, { index, gen, state, delete_commit_seq: coerceU64(delete_commit_seq) });
  }

  allocatorSnapshot() {
    const slots = Array.from(this.slots.values()).sort((a, b) => a.index - b.index);
    const records = slots.map(s => `${s.index}:${s.gen}:${s.state}:${s.delete_commit_seq}`);
    return `hw=${this.high_water_index}|${records.join(',')}`;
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
    // Iterative pre-order DFS (left-to-right) avoids JS call-stack overflow on deep chains.
    const visit = (startId) => {
      const stack = [startId];
      while (stack.length > 0) {
        const id = stack.pop();
        const n = this.nodes.get(id.index);
        if (!n) continue;
        attached.add(id.index);
        ordered.push(n);
        for (let ci = n.children.length - 1; ci >= 0; ci--) {
          stack.push(n.children[ci]);
        }
      }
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
        else if (pv.val_kind === C.PROP_VAL_SET_INT64) w.i64(pv.value);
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

  // Why this binding has no authority over the root, or 0 when it is current and unsettled.
  bindingError(binding) {
    if (!this.alive) return C.ERR_ROOT_CLOSED;
    if (binding.root_id !== this.root_id) return C.ERR_ROOT_MISMATCH;
    if (coerceU64(binding.root_incarnation) !== this.root_incarnation) return C.ERR_STALE_INCARNATION;
    if (this.requires_resync) return C.ERR_RESYNC_REQUIRED; // The first rejection ended the epoch.
    if (coerceU64(binding.structural_epoch) !== this.structural_epoch) return C.ERR_STALE_STRUCTURAL_EPOCH;
    const seq = coerceNextU64(binding.commit_seq);
    if (seq <= this.latest_applied_commit) return C.ERR_DUPLICATE_COMMIT_SEQ;
    return seq > this.last_bound_commit ? C.ERR_COMMIT_SEQ_GAP : 0;
  }

  // Reserve the next sequence before its attempt is sent. Each sequence is bound once.
  bindCommit(binding) {
    let code = this.bindingError(binding);
    const seq = coerceNextU64(binding.commit_seq);
    if (code === 0) code = C.ERR_DUPLICATE_COMMIT_SEQ;
    else if (code === C.ERR_COMMIT_SEQ_GAP && seq === this.last_bound_commit + 1n) code = 0;
    if (code !== 0) return { status: 'rejected', error_code: code, error_name: C.ERROR_NAMES[code] };
    if (seq === PAST_LAST_U64) return this.closeExhausted();
    this.last_bound_commit = seq;
    return { status: 'bound' };
  }

  // The lane is ordered, so an unlabelled delivery belongs to the first unsettled sequence.
  nextAttempt() {
    const binding = {
      root_id: this.root_id,
      root_incarnation: this.root_incarnation,
      structural_epoch: this.structural_epoch,
      commit_seq: this.latest_applied_commit + 1n,
    };
    if (binding.commit_seq > this.last_bound_commit) this.bindCommit(binding);
    return binding;
  }

  // `boundSeq` comes from a current, unsettled binding, never from the frame bytes.
  rejectCommit(boundSeq, code, failedOpIndex = C.NO_OP_INDEX) {
    this.staged_chunks = null;
    this.requires_resync = true;
    const cancelledRequests = this.cancelMeasures();
    // A rebuild that fails before its first frame would fail again, so it is not retried.
    const rootClosed = this.rebuilding;
    if (rootClosed) this.release();
    return {
      status: 'rejected',
      ctrl_kind: C.CTRL_COMMIT_REJECTED,
      error_code: code,
      error_name: C.ERROR_NAMES[code],
      failed_op_index: failedOpIndex,
      requires_resync: 1, // The wire field is always 1. A resync for a closed root does nothing.
      root_closed: rootClosed,
      commit_seq: boundSeq.toString(),
      cancelled_requests: cancelledRequests,
    };
  }

  /**
   * Decodes and processes a raw Wire V1 Commit Batch binary frame. The binding was
   * made at submission and decides who owns a failure, whatever the bytes say.
   */
  applyCommitFrameBytes(frameBytes, binding = this.nextAttempt()) {
    const localError = this.bindingError(binding);
    if (localError !== 0) {
      return { status: 'rejected', error_code: localError, error_name: C.ERROR_NAMES[localError] };
    }
    const boundSeq = coerceU64(binding.commit_seq);
    let decoded;
    try {
      decoded = decodeFrame(frameBytes, C.FRAME_KIND_COMMIT);
    } catch (err) {
      if (err instanceof WireDecodeError) {
        return this.rejectCommit(boundSeq, err.code, err.failedOpIndex);
      }
      throw err;
    }
    return this.applyCommitChunk(
      boundSeq,
      decoded.header,
      decoded.header.chunk_count > 1 ? decoded.chunk_payload : decoded.ops
    );
  }

  // The bridge cannot finish delivering this attempt.
  abortCommit(binding) {
    if (this.bindingError(binding) !== 0) return { status: 'ignored' };
    return this.rejectCommit(coerceU64(binding.commit_seq), C.ERR_TRUNCATED);
  }

  applyCommitChunk(boundSeq, header, opsOrPayload) {
    const inc = coerceU64(header.root_incarnation);
    const se = coerceU64(header.structural_epoch);
    const cseq = coerceU64(header.commit_seq);
    const chunkCount = header.chunk_count ?? 1;
    const chunkIndex = header.chunk_index ?? 0;

    if (header.root_id !== this.root_id) {
      return this.rejectCommit(boundSeq, C.ERR_ROOT_MISMATCH);
    }

    // Active multi-chunk staging lock (§4.3): compare against staged metadata BEFORE
    // standalone incarnation/epoch checks or branching on chunkCount === 1.
    if (this.staged_chunks) {
      const st = this.staged_chunks;
      if (
        st.bound_seq !== boundSeq ||
        st.root_incarnation !== inc ||
        st.structural_epoch !== se ||
        st.commit_seq !== cseq ||
        st.chunk_count !== chunkCount ||
        st.op_count !== header.op_count
      ) {
        return this.rejectCommit(boundSeq, C.ERR_CHUNK_HEADER_MISMATCH);
      }
      if (chunkIndex < st.next_index) {
        return this.rejectCommit(boundSeq, C.ERR_DUPLICATE_CHUNK);
      }
      if (chunkIndex > st.next_index) {
        return this.rejectCommit(boundSeq, C.ERR_CHUNK_OUT_OF_ORDER);
      }
      // Copy chunk bytes into owned storage so caller buffer reuse never aliases staged data!
      const ownedPayload = Uint8Array.from(opsOrPayload);
      if (st.total_bytes + ownedPayload.length > C.MAX_COMMIT_PAYLOAD_BYTES) {
        return this.rejectCommit(boundSeq, C.ERR_LIMIT_EXCEEDED);
      }
      st.parts.push(ownedPayload);
      st.total_bytes += ownedPayload.length;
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
          return this.rejectCommit(boundSeq, err.code, err.failedOpIndex);
        }
        throw err;
      }
      return this.applyDecodedOps(boundSeq, cseq, decodedOps);
    }

    if (inc !== this.root_incarnation) {
      return this.rejectCommit(boundSeq, C.ERR_STALE_INCARNATION);
    }
    if (se !== this.structural_epoch) {
      return this.rejectCommit(boundSeq, C.ERR_STALE_STRUCTURAL_EPOCH);
    }

    if (chunkCount > 1) {
      if (chunkIndex !== 0) {
        return this.rejectCommit(boundSeq, C.ERR_CHUNK_OUT_OF_ORDER);
      }
      // Copy chunk 0 bytes into owned storage so caller buffer reuse never aliases staged data!
      const ownedPayload = Uint8Array.from(opsOrPayload);
      this.staged_chunks = {
        bound_seq: boundSeq,
        root_incarnation: inc,
        commit_seq: cseq,
        structural_epoch: se,
        chunk_count: chunkCount,
        op_count: header.op_count,
        next_index: 1,
        total_bytes: ownedPayload.length,
        parts: [ownedPayload],
      };
      return { status: 'staged', chunk_index: 0, chunk_count: chunkCount };
    }

    return this.applyDecodedOps(boundSeq, cseq, opsOrPayload);
  }

  applyDecodedOps(boundSeq, cseq, ops) {
    if (cseq <= this.latest_applied_commit) {
      return this.rejectCommit(boundSeq, C.ERR_DUPLICATE_COMMIT_SEQ);
    }
    if (cseq !== this.latest_applied_commit + 1n || cseq !== boundSeq) {
      return this.rejectCommit(boundSeq, C.ERR_COMMIT_SEQ_GAP);
    }

    const stagedNodes = new Map();
    for (const [k, v] of this.nodes.entries()) stagedNodes.set(k, cloneNode(v));
    const stagedRootChildren = this.root_children.map((c) => ({ ...c }));
    const stagedSlots = new Map();
    for (const [k, v] of this.slots.entries()) stagedSlots.set(k, { ...v });
    const pendingAcks = new Map(this.pending_event_acks);
    const stagedEventAcks = [];
    let stagedHighWater = this.high_water_index;
    const deletedInCommit = [];
    let releasedImageCount = 0;
    let showsHiddenNode = false;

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

    const getChildList = (parentId) => {
      if (isNullId(parentId)) return stagedRootChildren;
      return stagedNodes.get(parentId.index).children;
    };

    const unlinkFromCurrentParent = (childNode) => {
      if (!isNullId(childNode.parent_id)) {
        const oldParent = stagedNodes.get(childNode.parent_id.index);
        if (oldParent) {
          const idx = oldParent.children.findIndex((c) => sameId(c, childNode.id));
          if (idx >= 0) oldParent.children.splice(idx, 1);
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
            if (!isNullId(op.parent)) {
              getLive(op.parent, i);
              if (sameId(op.parent, op.child) || isAncestor(op.child, op.parent)) {
                throw new WireDecodeError(C.ERR_CYCLE_DETECTED, i);
              }
            }
            const list = getChildList(op.parent);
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
            if (!isNullId(op.parent)) {
              getLive(op.parent, i);
              if (sameId(op.parent, op.child) || isAncestor(op.child, op.parent)) {
                throw new WireDecodeError(C.ERR_CYCLE_DETECTED, i);
              }
            }
            if (!isNullId(op.before_sibling)) {
              if (sameId(op.before_sibling, op.child)) throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              getLive(op.before_sibling, i);
              const preList = getChildList(op.parent);
              if (!preList.some((c) => sameId(c, op.before_sibling))) {
                throw new WireDecodeError(C.ERR_INVALID_SIBLING, i);
              }
            }
            unlinkFromCurrentParent(child);
            const list = getChildList(op.parent);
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
            if (!isNullId(op.parent)) getLive(op.parent, i);
            const list = getChildList(op.parent);
            const pos = list.findIndex((c) => sameId(c, op.child));
            if (pos < 0) throw new WireDecodeError(C.ERR_NOT_CHILD_OF_PARENT, i);
            list.splice(pos, 1);
            child.parent_id = { index: 0, gen: 0 };
            break;
          }
          case C.OP_DELETE_SUBTREE: {
            const target = getLive(op.node_id, i);
            unlinkFromCurrentParent(target);
            // Iterative deterministic post-order DFS (children left-to-right, then parent).
            const postOrder = [];
            const stack = [{ id: op.node_id, expanded: false }];
            while (stack.length > 0) {
              const frame = stack.pop();
              const n = stagedNodes.get(frame.id.index);
              if (!n) continue;
              if (frame.expanded) {
                postOrder.push(n);
              } else {
                stack.push({ id: frame.id, expanded: true });
                for (let ci = n.children.length - 1; ci >= 0; ci--) {
                  stack.push({ id: n.children[ci], expanded: false });
                }
              }
            }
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
          case C.OP_SET_PROPS: {
            const n = getLive(op.node_id, i);
            if ((op.mode_flags & C.PROPS_MODE_REPLACE_ALL) !== 0) {
              n.props.clear();
            }
            for (const entry of op.entries) {
              if (entry.val_kind === C.PROP_VAL_REMOVE) {
                n.props.delete(entry.key);
              } else if (entry.val_kind === C.PROP_VAL_SET_NULL) {
                n.props.set(entry.key, { val_kind: C.PROP_VAL_SET_NULL });
              } else if (entry.val_kind === C.PROP_VAL_SET_INT64) {
                n.props.set(entry.key, { val_kind: C.PROP_VAL_SET_INT64, value: coerceI64(entry.value) });
              } else {
                n.props.set(entry.key, { val_kind: entry.val_kind, value: entry.value });
              }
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
            const ackRev = coerceU64(op.ack_edit_rev ?? 0n);
            if (!hasAck || ackRev >= n.edit_rev) {
              n.text = op.text;
              if (hasAck && ackRev > n.synced_edit_rev) n.synced_edit_rev = ackRev;
            } else if (ackRev > n.synced_edit_rev) {
              n.synced_edit_rev = ackRev;
            }
            break;
          }
          case C.OP_SET_HIDDEN: {
            const n = getLive(op.node_id, i);
            if (op.hidden) {
              n.flags |= C.NODE_FLAG_HIDDEN;
            } else {
              if (n.flags & C.NODE_FLAG_HIDDEN) showsHiddenNode = true;
              n.flags &= ~C.NODE_FLAG_HIDDEN;
            }
            break;
          }
          case C.OP_SET_EVENT_MASK: {
            const n = getLive(op.node_id, i);
            n.capture_mask = op.capture_mask;
            n.bubble_mask = op.bubble_mask;
            n.passive_mask = op.passive_mask;
            n.prevent_default_mask = op.prevent_default_mask;
            break;
          }
          case C.OP_SET_A11Y: {
            const n = getLive(op.node_id, i);
            if ((op.a11y_flags & C.A11Y_OP_CLEAR_ALL) !== 0) {
              n.a11y = null;
            } else {
              if (!n.a11y) n.a11y = defaultA11y();
              const cm = op.clear_mask ?? 0;
              const pm = op.present_mask ?? 0;
              if (cm & C.A11Y_FIELD_ROLE) n.a11y.role = 0;
              if (cm & C.A11Y_FIELD_STATE_FLAGS) n.a11y.state_flags = 0;
              if (cm & C.A11Y_FIELD_LABEL) n.a11y.label = '';
              if (cm & C.A11Y_FIELD_VALUE) n.a11y.value = '';
              if (cm & C.A11Y_FIELD_DESCRIPTION) n.a11y.description = '';
              if (cm & C.A11Y_FIELD_LABELLED_BY) n.a11y.labelled_by = { index: 0, gen: 0 };
              if (cm & C.A11Y_FIELD_DESCRIBED_BY) n.a11y.described_by = { index: 0, gen: 0 };
              if (cm & C.A11Y_FIELD_CONTROLS) n.a11y.controls = { index: 0, gen: 0 };
              if (cm & C.A11Y_FIELD_ACTIVE_DESCENDANT) n.a11y.active_descendant = { index: 0, gen: 0 };

              if (pm & C.A11Y_FIELD_ROLE) n.a11y.role = op.role;
              if (pm & C.A11Y_FIELD_STATE_FLAGS) n.a11y.state_flags = op.state_flags;
              if (pm & C.A11Y_FIELD_LABEL) n.a11y.label = op.label;
              if (pm & C.A11Y_FIELD_VALUE) n.a11y.value = op.value;
              if (pm & C.A11Y_FIELD_DESCRIPTION) n.a11y.description = op.description;
              if (pm & C.A11Y_FIELD_LABELLED_BY) n.a11y.labelled_by = { ...op.labelled_by };
              if (pm & C.A11Y_FIELD_DESCRIBED_BY) n.a11y.described_by = { ...op.described_by };
              if (pm & C.A11Y_FIELD_CONTROLS) n.a11y.controls = { ...op.controls };
              if (pm & C.A11Y_FIELD_ACTIVE_DESCENDANT) n.a11y.active_descendant = { ...op.active_descendant };
            }
            break;
          }
          case C.OP_SET_EDIT_STATE: {
            const n = getLive(op.node_id, i);
            if (!takesEdits(n.kind)) {
              throw new WireDecodeError(C.ERR_NODE_KIND_MISMATCH, i);
            }
            const ackRev = coerceU64(op.ack_edit_rev ?? 0n);
            if (ackRev > n.synced_edit_rev) n.synced_edit_rev = ackRev;
            if ((op.edit_flags & C.EDIT_FLAG_HAS_SELECTION) !== 0 && ackRev >= n.edit_rev) {
              n.sel_start_utf8 = op.sel_start_utf8;
              n.sel_end_utf8 = op.sel_end_utf8;
              n.sel_start_utf16 = op.sel_start_utf16;
              n.sel_end_utf16 = op.sel_end_utf16;
            }
            break;
          }
          case C.OP_EVENT_ACK: {
            if (!isNullId(op.node_id)) {
              getLive(op.node_id, i);
            }
            const seq = coerceU64(op.event_seq);
            const pending = pendingAcks.get(seq);
            if (!pending || !sameId(pending.node_id, op.node_id) || pending.event_bit !== op.event_bit) {
              throw new WireDecodeError(C.ERR_UNMATCHED_EVENT_ACK, i);
            }
            pendingAcks.delete(seq);
            stagedEventAcks.push({
              node_id: { ...op.node_id },
              event_seq: seq.toString(),
              event_bit: op.event_bit,
              prevented: Boolean(op.prevented),
            });
            break;
          }
          default:
            throw new WireDecodeError(C.ERR_UNKNOWN_OPCODE, i);
        }
      }
    } catch (err) {
      if (err instanceof WireDecodeError) {
        return this.rejectCommit(boundSeq, err.code, err.failedOpIndex);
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
    // Deletion cancels even an ACK earlier in the same transaction.
    const stillLive = ({ node_id }) => stagedNodes.get(node_id.index)?.id.gen === node_id.gen;
    for (const [seq, ack] of pendingAcks) {
      if (!stillLive(ack)) pendingAcks.delete(seq);
    }
    this.pending_event_acks = pendingAcks;
    const event_acks = stagedEventAcks.filter(stillLive);
    this.event_ack_count += event_acks.length;
    this.latest_applied_commit = cseq;
    this.acked_delete_seq = cseq;

    if (showsHiddenNode) this.requireSettle();

    // Resolve any pending future-commit Measure requests whose target commit_seq is now applied (§9.2).
    const resolvedMeasures = [];
    for (const [reqId, info] of Array.from(this.active_measures.entries())) {
      if (
        info.waiting_for_commit &&
        info.structural_epoch === this.structural_epoch &&
        info.resize_epoch === this.resize_epoch &&
        info.commit_seq <= this.latest_applied_commit
      ) {
        this.active_measures.delete(reqId);
        const { status, ...answer } = this.measureNode(info.node_id);
        resolvedMeasures.push({ request_id: reqId.toString(), ...answer });
      }
    }

    return {
      status: 'accepted',
      ctrl_kind: C.CTRL_COMMIT_ACCEPTED,
      commit_seq: cseq.toString(),
      acked_delete_seq: cseq.toString(),
      event_acks,
      released_node_count: deletedInCommit.length,
      released_image_count: releasedImageCount,
      resolved_measures: resolvedMeasures,
    };
  }

  // A root that never measured has no component to wait for.
  requireSettle() {
    if (this.measured) this.settle_required = true;
  }

  epochsPresented() {
    return this.latest_presented_structural_epoch === this.structural_epoch &&
      this.latest_presented_resize_epoch === this.resize_epoch;
  }

  requestMeasure(req) {
    const inc = coerceU64(req.root_incarnation);
    const se = coerceU64(req.structural_epoch);
    const epoch = coerceU64(req.resize_epoch);
    const cseq = coerceU64(req.commit_seq);
    const reqId = coerceU64(req.request_id);

    // No frame can carry this, and nothing may follow from it.
    if ([inc, se, epoch, cseq, reqId].includes(0n) || req.root_id === 0 || req.node_id.index === 0 || req.node_id.gen === 0) {
      return { status: 'rejected', error_code: C.ERR_INVALID_HEADER_FIELD };
    }
    const closed = { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
    if (!this.alive || (req.root_id !== undefined && req.root_id !== this.root_id) || inc !== this.root_incarnation) {
      return closed;
    }
    this.measured = true; // Even if this one closes, a component is now waiting to measure.
    if (se !== this.structural_epoch) return closed;
    if (epoch < this.resize_epoch && !this.epochsPresented()) this.requireSettle();
    if (epoch !== this.resize_epoch) return closed;
    // A second reply under an outstanding ID could complete the wrong caller.
    if (this.active_measures.has(reqId)) {
      return { status: 'rejected', error_code: C.ERR_INVALID_HEADER_FIELD };
    }
    // Rejection closed the earlier waiters, and nothing before resync can satisfy a new one.
    if (this.requires_resync) return closed;
    // No attempt exists for this sequence, so nothing would ever complete the wait.
    if (cseq > this.last_bound_commit) return closed;
    if (cseq > this.latest_applied_commit) {
      // Queue waiting for future commit_seq per §9.2!
      this.active_measures.set(reqId, {
        structural_epoch: se,
        resize_epoch: epoch,
        commit_seq: cseq,
        node_id: { ...req.node_id },
        waiting_for_commit: true,
      });
      return { status: 'pending', request_id: reqId.toString(), waiting_for_commit: true };
    }
    if (req.defer_until_resize) {
      this.active_measures.set(reqId, {
        structural_epoch: se,
        resize_epoch: epoch,
        commit_seq: cseq,
        node_id: { ...req.node_id },
        waiting_for_commit: false,
      });
      return { status: 'pending', request_id: reqId.toString() };
    }
    return this.measureNode(req.node_id);
  }

  // Layout finished for an admitted request. One that already completed is left alone.
  dequeueMeasure(request_id) {
    const reqId = coerceU64(request_id);
    const info = this.active_measures.get(reqId);
    if (!info) return { status: 'ignored' };
    if (info.waiting_for_commit) return { status: 'pending', waiting_for_commit: true };
    this.active_measures.delete(reqId);
    return this.measureNode(info.node_id);
  }

  measureNode(node_id) {
    const slot = this.slots.get(node_id.index);
    if (!slot || slot.state !== C.SLOT_STATE_LIVE || slot.gen !== node_id.gen) {
      return { status: 'replied', measure_status: C.MEASURE_STATUS_INVALID_NODE };
    }
    return {
      status: 'replied',
      measure_status: C.MEASURE_STATUS_OK,
      rect: { x_milli: 0, y_milli: 0, width_milli: 120000, height_milli: 40000 },
    };
  }

  resize(ev) {
    const inc = coerceU64(ev.root_incarnation);
    const oldEp = coerceU64(ev.old_resize_epoch);
    const newEp = coerceNextU64(ev.new_resize_epoch);
    const eventSeq = coerceU64(ev.event_seq);
    if (!this.alive) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED };
    if (ev.root_id !== undefined && ev.root_id !== this.root_id) {
      return { status: 'rejected', error_code: C.ERR_ROOT_MISMATCH };
    }
    if (inc !== this.root_incarnation) return { status: 'rejected', error_code: C.ERR_STALE_INCARNATION };
    if (oldEp !== this.resize_epoch || newEp !== oldEp + 1n) {
      return { status: 'rejected', error_code: C.ERR_INVALID_HEADER_FIELD };
    }
    if (newEp === PAST_LAST_U64 || eventSeq === CLOSE_EVENT_SEQ) return this.closeExhausted();
    this.resize_epoch = newEp;
    this.viewport = sizeOf(ev);
    this.requireSettle();
    return { status: 'resized', cancelled_requests: this.cancelMeasures() };
  }

  // JavaScript has not read the current resize epoch, so no measure or presentation has named it yet.
  replaceUnreadSize(size) {
    this.viewport = sizeOf(size);
  }

  authorizePresent(auth) {
    const inc = coerceU64(auth.root_incarnation);
    const se = coerceU64(auth.structural_epoch);
    const epoch = coerceU64(auth.resize_epoch);
    const cseq = coerceU64(auth.commit_seq);
    const flags = auth.ctrl_flags ?? 0;

    const reject = (error_code) => ({ status: 'rejected', error_code, error_name: C.ERROR_NAMES[error_code] });
    if (!this.alive) return reject(C.ERR_ROOT_CLOSED);
    if (auth.root_id !== undefined && auth.root_id !== this.root_id) return reject(C.ERR_ROOT_MISMATCH);
    if (inc !== this.root_incarnation) return reject(C.ERR_STALE_INCARNATION);
    if (this.requires_resync) return reject(C.ERR_RESYNC_REQUIRED);
    if (se !== this.structural_epoch) return reject(C.ERR_STALE_STRUCTURAL_EPOCH);
    if (cseq > this.latest_applied_commit) return reject(C.ERR_COMMIT_NOT_APPLIED);
    // Nothing in a root that never measured depends on the size, so its older request still draws the current one.
    // The frame counts for the epoch the request names. JavaScript asks again once it reads the newer event.
    const staleSize = epoch === 0n || epoch > this.resize_epoch || (this.measured && epoch !== this.resize_epoch);
    if (staleSize || cseq !== this.latest_applied_commit || cseq === 0n) return reject(C.ERR_STALE_PRESENT_AUTH);
    // Lexicographic monotonicity over (structural_epoch, resize_epoch, commit_seq)!
    const strictlyNewer =
      se > this.latest_presented_structural_epoch ||
      (se === this.latest_presented_structural_epoch && epoch > this.latest_presented_resize_epoch) ||
      (se === this.latest_presented_structural_epoch &&
        epoch === this.latest_presented_resize_epoch &&
        cseq > this.latest_presented_commit);
    if (!strictlyNewer) return reject(C.ERR_STALE_PRESENT_AUTH);
    if (this.settle_required && (flags & C.PRESENT_FLAG_NO_CORRECTION_NEEDED) === 0) return reject(C.ERR_PRESENT_SUPPRESSED);
    this.settle_required = false;

    this.latest_presented_structural_epoch = se;
    this.latest_presented_resize_epoch = epoch;
    this.latest_presented_commit = cseq;
    this.rebuilding = false;
    this.presented_frames.push({
      structural_epoch: se.toString(),
      resize_epoch: epoch.toString(),
      commit_seq: cseq.toString(),
    });
    // The frame is drawn at this size, even if a held one is admitted before the next lane entry.
    return { status: 'authorized', size: this.viewport };
  }

  /**
   * Host call that starts a rebuild (§9.2 / §9.3). It names the root, mount and epoch it is
   * for, and does nothing unless that epoch is current and ended in a rejection.
   * - Increments structural_epoch, or closes the root if it cannot increase.
   * - Resets commit sequences and tree state. The rejection already discarded staged chunks
   *   and closed every measure. A root that has measured must measure the rebuilt tree.
   * - Keeps the resize epoch, the event sequence and permanently retired slots.
   */
  resync(target) {
    if (
      !this.alive ||
      !this.requires_resync ||
      target.root_id !== this.root_id ||
      coerceU64(target.root_incarnation) !== this.root_incarnation ||
      coerceU64(target.structural_epoch) !== this.structural_epoch
    ) {
      return { status: 'ignored' };
    }
    if (this.structural_epoch === C.U64_MAX_SENTINEL) return this.closeExhausted();
    this.structural_epoch += 1n;
    this.requires_resync = false;
    this.rebuilding = true;
    this.latest_applied_commit = 0n;
    this.last_bound_commit = 0n;
    this.acked_delete_seq = 0n;
    this.requireSettle();

    this.root_children = [];
    this.nodes.clear();
    this.blocked_tree_event = null;
    this.pending_event_acks.clear();
    this.event_ack_count = 0;

    // Preserve ALL permanently retired 0xFFFF_FFFF slot indices across structural resync!
    const preservedRetired = new Map();
    let maxRetired = 0;
    for (const [idx, slot] of this.slots.entries()) {
      if (slot.state === C.SLOT_STATE_RETIRED) {
        preservedRetired.set(idx, { ...slot });
        if (idx > maxRetired) maxRetired = idx;
      }
    }
    this.slots = preservedRetired;
    this.high_water_index = maxRetired;

    return {
      status: 'resynced',
      structural_epoch: this.structural_epoch.toString(),
      preserved_retired_slots: Array.from(preservedRetired.keys()).sort((a, b) => a - b),
    };
  }

  close(ev) {
    if (!this.alive) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED };
    if (ev.root_id !== this.root_id) return { status: 'rejected', error_code: C.ERR_ROOT_MISMATCH };
    if (coerceU64(ev.root_incarnation) !== this.root_incarnation) {
      return { status: 'rejected', error_code: C.ERR_STALE_INCARNATION };
    }
    return { status: 'closed', cancelled_requests: this.release() };
  }

  // A counter has no value left, so the host closes the root and sends EV_CLOSE.
  closeExhausted() {
    const code = C.ERR_COUNTER_EXHAUSTED;
    return { status: 'closed', error_code: code, error_name: C.ERROR_NAMES[code], cancelled_requests: this.release() };
  }

  // Each listed request completes once with MEASURE_STATUS_CLOSED and a zero rectangle.
  cancelMeasures() {
    const cancelled = Array.from(this.active_measures.keys(), (id) => id.toString());
    this.active_measures.clear();
    return cancelled;
  }

  // End the mount and drop everything it holds. Returns the measures this closes.
  release() {
    this.alive = false;
    this.staged_chunks = null;
    this.root_children = [];
    this.nodes.clear();
    this.slots.clear();
    this.blocked_tree_event = null;
    this.pending_event_acks.clear();
    this.event_ack_count = 0;
    this.high_water_index = 0;
    return this.cancelMeasures();
  }
}

// The host's part of resizing for one JavaScript thread (§9.6). It decides when a size or a font
// may reach Blood, and keeps what JavaScript has not read. RootSim takes each admitted size in one step.
export class ThreadSim {
  constructor(font_epoch = 1n) {
    this.font_epoch = coerceU64(font_epoch);
    this.waiting_font = null; // The latest font. It waits until every root has been able to take it once.
    this.unread_font = null; // CTRL_FONT_EPOCH
    this.roots = new Map(); // key -> { key, sim, last_event_seq, unread_resize, held_size, font_ready }
  }

  // Every mount needs its own `key`. The root_id is enough if it is never mounted again before its last mount closed.
  mount(sim, key = sim.root_id) {
    this.roots.set(key, { key, sim, last_event_seq: 0n, unread_resize: null, held_size: null, font_ready: this.waiting_font !== null });
  }

  // `timestamp_us` is when the size came. A held one keeps it.
  resize(key, size) {
    const root = this.roots.get(key);
    if (!root) return { status: 'ignored' };
    if (root.unread_resize) {
      Object.assign(root.unread_resize, sizeOf(size));
      root.sim.replaceUnreadSize(size);
      return { status: 'replaced' };
    }
    if (this.waiting_font || !this.canTakeLayout(root)) {
      root.held_size = { ...sizeOf(size), timestamp_us: size.timestamp_us };
      return { status: 'held' };
    }
    return this.admitSize(root, size);
  }

  changeFont({ dpi_scale_milli, timestamp_us }) {
    if (this.font_epoch === C.U64_MAX_SENTINEL) return { status: 'rejected', error_code: C.ERR_COUNTER_EXHAUSTED };
    this.waiting_font = { dpi_scale_milli, timestamp_us };
    return this.switchFont() ?? { status: 'held' };
  }

  // The next message JavaScript reads for this root. The font notice is for the whole thread and comes first.
  read(key) {
    const root = this.roots.get(key);
    const message = this.unread_font ?? root?.unread_resize ?? null;
    if (this.unread_font) this.unread_font = null;
    else if (root) root.unread_resize = null;
    return { status: message ? 'read' : 'empty', message, admitted: this.switchFont() };
  }

  // Call after every lane entry, and after anything else that can close the root, before the next entry.
  afterEntry(key) {
    const root = this.roots.get(key);
    if (root && !root.sim.alive) this.roots.delete(key);
    else if (root?.held_size && !this.waiting_font && this.canTakeLayout(root)) return this.admitSize(root, root.held_size);
    return this.switchFont();
  }

  // A blocked tree event keeps its sequence for the retry. The very last one closes the root, whoever takes it.
  nextEventSeq({ sim, last_event_seq }) {
    const tree = coerceU64(sim.blocked_tree_event?.event_seq ?? sim.last_tree_event_seq);
    const last = last_event_seq > tree ? last_event_seq : tree;
    return last === CLOSE_EVENT_SEQ ? last : last + 1n;
  }

  admitSize(root, size) {
    const { sim } = root;
    const event = {
      event_kind: C.EV_RESIZE,
      root_id: sim.root_id,
      root_incarnation: sim.root_incarnation,
      event_seq: this.nextEventSeq(root),
      timestamp_us: size.timestamp_us ?? 0n,
      old_resize_epoch: sim.resize_epoch,
      new_resize_epoch: sim.resize_epoch + 1n,
      ...sizeOf(size),
    };
    const result = sim.resize(event);
    if (result.status === 'resized') {
      Object.assign(root, { last_event_seq: event.event_seq, unread_resize: event, held_size: null });
    } else {
      this.roots.delete(root.key); // Out of epochs or event sequences.
    }
    return result;
  }

  // A resync makes every component measure again, so a root that needs one has nothing left to finish.
  canTakeLayout({ sim, unread_resize }) {
    return !unread_resize && (sim.requires_resync || !sim.settle_required);
  }

  // One step: the new font, then a new resize epoch for every root. Returns null while the font has to wait.
  switchFont() {
    if (!this.waiting_font) return null;
    const roots = [...this.roots.values()];
    // Roots need not be ready together, or two that unsettle in turn could delay a font without limit.
    for (const root of roots) root.font_ready ||= this.canTakeLayout(root);
    if (this.unread_font || !roots.every(({ sim, font_ready }) => font_ready && sim.active_measures.size === 0)) return null;
    this.font_epoch += 1n;
    const { dpi_scale_milli, timestamp_us } = this.waiting_font;
    this.unread_font = { ctrl_kind: C.CTRL_FONT_EPOCH, font_epoch: this.font_epoch, dpi_scale_milli };
    this.waiting_font = null;
    for (const root of roots) {
      root.font_ready = false;
      this.admitSize(root, root.held_size ?? { ...root.sim.viewport, timestamp_us });
    }
    return { status: 'font_changed' };
  }
}

const labelOf = ({ root_id, root_incarnation }) => ({ root_id, root_incarnation });
const addU32 = (a, b) => Math.min(a + b, 0xffffffff);

const SELECTION_FIELDS = ['sel_start_utf8', 'sel_end_utf8', 'sel_start_utf16', 'sel_end_utf16'];

/** Whether the input has another text or caret now, without a newer edit. A commit put them there, or a later event names them. */
function isOldCaret(sim, { event_kind, input_kind, target_node, edit_rev, text, ...event }) {
  if (event_kind !== C.EV_INPUT || input_kind !== C.INPUT_KIND_OPTIMISTIC) return false;
  const node = sim.liveNode(target_node);
  return Boolean(node) && edit_rev === node.edit_rev &&
    (text !== node.text || SELECTION_FIELDS.some((field) => event[field] !== node[field]));
}

// The host's part of capacity for one JavaScript thread (§9.7). Everything JavaScript sends goes through one
// ordered lane. All the room it needs is reserved: transfer slots and tree events for the thread, records for each root.
export class LaneSim {
  constructor({ slots, events, buffer_bytes = C.MAX_COMMIT_PAYLOAD_BYTES + C.COMMIT_HEADER_BYTES, direct = false, font_epoch }) {
    this.thread = new ThreadSim(font_epoch);
    this.free_slots = slots;
    this.free_events = events;
    this.buffer_bytes = buffer_bytes; // The most that the buffer for a commit in parts can grow to.
    this.direct = direct; // A browser. The host shares JavaScript's thread, so each submission runs its step.
    this.lane = []; // { kind, key, ... }
    this.measure_reply = null; // JavaScript waits for one measure at a time.
    this.roots = new Map(); // key -> { sim, done, acceptance, rejection, close, events }
  }

  // Reserves everything the root will need. A mount has its own key, so the same root_id can be mounted
  // again while the lane still has entries of its last mount.
  mount(sim) {
    const key = `${sim.root_id}/${sim.root_incarnation}`;
    this.roots.set(key, { sim, done: false, acceptance: null, rejection: null, close: null, events: [] });
    this.thread.mount(sim, key);
    return key;
  }

  // ---- JavaScript's calls. Only `sendChunk` can say 'wait', and only until the host's next steps free a slot.

  sendChunk(key, binding, frame) {
    if (this.isOpen(key) && this.free_slots === 0) return { status: 'wait' };
    return this.push({ kind: 'chunk', key, binding, frame });
  }

  // JavaScript aborts once per epoch, and only starts an epoch after the last one was rejected.
  // So an abort still in the lane is for an epoch that has ended, and has nothing left to do.
  abort(key, binding) {
    if (!this.isOpen(key)) return { status: 'closed' };
    this.lane = this.lane.filter((entry) => entry.kind !== 'abort' || entry.key !== key);
    return this.push({ kind: 'abort', key, binding });
  }

  resync(key, target) {
    return this.push({ kind: 'resync', key, target });
  }

  // The first request that waits keeps its place, so newer ones cannot keep a frame from being drawn.
  // Only the second is replaced. The newest goes last, after the commit it needs.
  present(key, auth) {
    if (!this.isOpen(key)) return { status: 'closed' };
    const [, second] = this.lane.filter((entry) => entry.kind === 'present' && entry.key === key);
    if (second) this.lane = this.lane.filter((entry) => entry !== second);
    return this.push({ kind: 'present', key, auth });
  }

  // The reply arrives in `measure_reply`. JavaScript does nothing else until it has taken it.
  measure(key, request) {
    const { status } = this.push({ kind: 'measure', key, request });
    if (status === 'closed') this.measure_reply = { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
    return { status };
  }

  takeMeasureReply() {
    const reply = this.measure_reply;
    this.measure_reply = null;
    return reply;
  }

  // The owner closes the root. JavaScript is done with it at once, and the host follows in the lane's order.
  close(key) {
    const result = this.push({ kind: 'close', key });
    const root = this.roots.get(key);
    if (root) this.finish(root);
    this.settle();
    return result;
  }

  // The next message for this root. It learns which commits were applied before it learns that one failed,
  // and that one failed before it learns that the root closed.
  read(key) {
    const message = this.nextMessage(key);
    this.settle();
    return message;
  }

  // ---- The host's calls.

  // Handles the first entry. A measure can take two steps, and other host calls may come between them.
  step() {
    const entry = this.lane[0];
    if (!entry) return { status: 'idle' };
    this.endPartCommit(entry);
    const result = this.handle(entry);
    if (result.status === 'pending') entry.started = true;
    else {
      this.lane.shift();
      if (entry.kind === 'chunk') this.free_slots += 1;
      // JavaScript waits, so it also hears about a measure that its root refused.
      if (entry.kind === 'measure') {
        this.measure_reply = result.status === 'rejected' ? { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED } : result;
      }
    }
    this.settle(); // Also for a measure that goes on, because an unfinished commit may just have closed a root.
    return result;
  }

  resize(key, size) {
    const result = this.thread.resize(key, size);
    this.settle();
    return result;
  }

  changeFont(font) {
    const result = this.thread.changeFont(font);
    this.settle();
    return result;
  }

  // Takes room for the event before Blood sees it, so an event that JavaScript cannot be told about has no effect.
  dispatch(key, event) {
    if (!this.isOpen(key)) return { status: 'rejected', error_code: C.ERR_ROOT_CLOSED };
    const { sim } = this.roots.get(key);
    return this.deliver(key, { ...event, ...labelOf(sim), event_seq: this.thread.nextEventSeq(this.thread.roots.get(key)) });
  }

  // Offers the event that waits for acknowledgments again.
  retry(key) {
    const event = this.isOpen(key) ? this.roots.get(key).sim.blocked_tree_event : null;
    return event ? this.deliver(key, event) : { status: 'ignored' };
  }

  // Stores what the user typed, right after `dispatch` delivered it as an optimistic input event.
  recordLocalEdit(key, node_id, edit) {
    return { status: this.isOpen(key) && this.roots.get(key).sim.recordLocalEdit(node_id, edit) ? 'recorded' : 'ignored' };
  }

  closeRoot(key, close_reason) {
    if (!this.isOpen(key)) return { status: 'ignored' };
    const root = this.roots.get(key);
    const result = root.sim.close(labelOf(root.sim));
    root.close = this.closeMessage(root, close_reason);
    this.settle();
    return result;
  }

  // ---- Shared parts.

  isOpen(key) {
    const root = this.roots.get(key);
    return root !== undefined && root.sim.alive && !root.done;
  }

  push(entry) {
    if (!this.isOpen(entry.key)) return { status: 'closed' };
    if (entry.kind === 'chunk') this.free_slots -= 1;
    this.lane.push(entry);
    while (this.direct && this.lane.length > 0) this.step();
    return { status: 'queued' };
  }

  // A commit's chunks are sent together. Anything else in between means that the rest will not come.
  endPartCommit({ kind, key, binding }) {
    for (const [partKey, root] of this.roots) {
      const part = root.sim.staged_chunks;
      if (!part) continue;
      const { structural_epoch } = root.sim;
      if (kind === 'chunk' && key === partKey && binding.structural_epoch === structural_epoch && binding.commit_seq === part.bound_seq) continue;
      this.report(root, root.sim.abortCommit({ ...labelOf(root.sim), structural_epoch, commit_seq: part.bound_seq }));
    }
  }

  handle(entry) {
    const root = this.roots.get(entry.key);
    const { sim } = root;
    switch (entry.kind) {
      case 'chunk':
      case 'abort': {
        sim.bindCommit(entry.binding); // Does nothing after the attempt's first entry.
        const arrived = entry.kind === 'chunk' && this.hasRoomFor(sim, entry.frame);
        return this.report(root, arrived ? sim.applyCommitFrameBytes(entry.frame, entry.binding) : sim.abortCommit(entry.binding));
      }
      case 'resync': return sim.resync(entry.target);
      case 'present': return sim.authorizePresent(entry.auth);
      case 'measure':
        return entry.started ? sim.dequeueMeasure(entry.request.request_id)
          : sim.requestMeasure({ ...entry.request, defer_until_resize: true });
      case 'close': return sim.close(labelOf(sim));
      default: throw new Error(`Unknown lane entry ${entry.kind}`);
    }
  }

  // Only a commit in parts is copied. The host makes room for the whole frame before Blood sees it.
  hasRoomFor(sim, frame) {
    const inParts = frame.length >= C.COMMIT_HEADER_BYTES &&
      new DataView(frame.buffer, frame.byteOffset).getUint32(C.COMMIT_OFF_CHUNK_COUNT, true) > 1;
    return !inParts || (sim.staged_chunks?.total_bytes ?? 0) + frame.length <= this.buffer_bytes;
  }

  // Keeps what Blood decided about a commit until JavaScript reads it.
  report(root, result) {
    const { sim } = root;
    if (result.ctrl_kind === undefined) return result;
    const { ctrl_kind, commit_seq } = result;
    const frame = { ctrl_kind, ...labelOf(sim), structural_epoch: sim.structural_epoch, commit_seq };
    if (ctrl_kind === C.CTRL_COMMIT_REJECTED) {
      const { error_code, failed_op_index } = result;
      root.rejection = { ...frame, error_code, failed_op_index };
    } else {
      const { acked_delete_seq, released_node_count, released_image_count } = result;
      root.acceptance = {
        ...frame,
        acked_delete_seq,
        released_node_count: addU32(root.acceptance?.released_node_count ?? 0, released_node_count),
        released_image_count: addU32(root.acceptance?.released_image_count ?? 0, released_image_count),
      };
      this.dropOldCarets(root);
    }
    return result;
  }

  // JavaScript reads the acceptance first. It must not take a caret from before the commit for one from after it.
  dropOldCarets(root) {
    const { length } = root.events;
    root.events = root.events.filter((event) => !isOldCaret(root.sim, event));
    this.free_events += length - root.events.length;
  }

  deliver(key, event) {
    if (this.free_events === 0) return { status: 'rejected', error_code: C.ERR_LIMIT_EXCEEDED };
    const root = this.roots.get(key);
    const result = root.sim.dispatchTreeEvent(event);
    if (result.status === 'delivered') {
      this.free_events -= 1;
      root.events.push(event);
    }
    this.settle();
    return result;
  }

  nextMessage(key) {
    const root = this.roots.get(key);
    if (!root || root.done) return null;
    if (this.thread.unread_font) return this.thread.read(key).message;
    for (const name of ['acceptance', 'rejection', 'close']) {
      const message = root[name];
      if (!message) continue;
      root[name] = null;
      if (name === 'close') this.finish(root);
      return message;
    }
    const resize = this.thread.roots.get(key)?.unread_resize;
    if (root.events.length === 0 || resize?.event_seq < root.events[0].event_seq) return this.thread.read(key).message;
    this.free_events += 1;
    return root.events.shift();
  }

  closeMessage({ sim }, close_reason) {
    return { event_kind: C.EV_CLOSE, ...labelOf(sim), event_seq: CLOSE_EVENT_SEQ, close_reason };
  }

  // JavaScript reads nothing more from this root.
  finish(root) {
    root.done = true;
    this.dropEvents(root);
  }

  dropEvents(root) {
    this.free_events += root.events.length;
    root.events = [];
  }

  // Runs after every call. It admits held sizes and fonts, tells JavaScript about roots that closed on their own,
  // ends the waits of closed roots and frees what nothing names any more.
  settle() {
    for (const key of [...this.thread.roots.keys()]) this.thread.afterEntry(key);
    const measure = this.lane.find((entry) => entry.kind === 'measure');
    if (measure) {
      const { sim } = this.roots.get(measure.key);
      if (!sim.alive || (measure.started && sim.active_measures.size === 0)) {
        this.lane = this.lane.filter((entry) => entry !== measure);
        this.measure_reply = { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
      }
    }
    for (const [key, root] of this.roots) {
      if (root.sim.alive) continue;
      this.dropEvents(root);
      if (!root.done) root.close ??= this.closeMessage(root, C.CLOSE_REASON_SYSTEM_SHUTDOWN);
      else if (!this.lane.some((entry) => entry.key === key)) this.roots.delete(key);
    }
  }
}
