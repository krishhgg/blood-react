import * as wire from '../../../wire/v1/constants.js';
import type { InputEdit } from './node-fields.js';
import type { HostMessage, Measurement } from './root-bridge.js';
import type { NodeId } from './wire-fields.js';

// What the host sends (Wire V1 §§6 and 7). Blood wrote these frames in the same process, so they
// are not checked again.

interface TreeEventLabel {
  readonly root_id: number;
  readonly root_incarnation: bigint;
  /** Of the frame that the event was aimed at. */
  readonly structural_epoch: bigint;
  readonly event_seq: bigint;
  readonly timestamp_us: bigint;
  readonly target_node: NodeId;
}

/** An event on the tree. The codes are those of the wire. */
export type TreeEvent = Readonly<TreeEventLabel & (
  | {
    kind: 'pointer'; phase: number; button: number; pointer_type: number; pointer_id: number;
    mods: number; x_milli: number; y_milli: number;
  }
  | { kind: 'key'; phase: number; key_flags: number; mods: number; key_code: number; key: string; code: string }
  | { kind: 'input'; input_kind: number } & InputEdit
  | {
    kind: 'ime'; ime_phase: number; text: string; cursor_start_utf8: number; cursor_end_utf8: number;
    cursor_start_utf16: number; cursor_end_utf16: number;
  }
  | {
    kind: 'scroll'; scroll_x_milli: bigint; scroll_y_milli: bigint; delta_x_milli: number; delta_y_milli: number;
    scroll_phase: number; viewport_w_milli: number; viewport_h_milli: number;
  }
  | { kind: 'focus'; related_node: NodeId; focus_kind: number }
)>;

/** For the whole thread. The size events that follow say all that there is to do. */
export type FontNotice = Readonly<{ kind: 'font'; font_epoch: bigint; dpi_scale_milli: number }>;

export type HostFrame = HostMessage | TreeEvent | FontNotice;

/** `bytes` can be longer than its first frame, which is the one that is read. */
export function decodeHostFrame(bytes: Uint8Array): HostFrame {
  const reader = new Reader(bytes);
  if (reader.isEvent) return decodeEvent(reader);
  if (reader.kind === wire.CTRL_FONT_EPOCH) {
    return { kind: 'font', font_epoch: reader.u64(), dpi_scale_milli: reader.u32() };
  }
  const label = { root_id: reader.u32(), root_incarnation: reader.u64(), structural_epoch: reader.u64() };
  const commit_seq = reader.u64();
  if (reader.kind === wire.CTRL_COMMIT_ACCEPTED) return { ...label, kind: 'accepted', commit_seq, acked_delete_seq: reader.u64() };
  if (reader.kind === wire.CTRL_COMMIT_REJECTED) {
    return { ...label, kind: 'rejected', commit_seq, error_code: reader.u16() };
  }
  throw reader.unknown();
}

/** Reads the host's answer to a request to measure. */
export function decodeMeasurement(bytes: Uint8Array): Measurement {
  const reader = new Reader(bytes);
  if (reader.isEvent || reader.kind !== wire.CTRL_MEASURE_REPLY) throw reader.unknown();
  reader.skip(4 + 5 * 8 + wire.NODE_ID_BYTES); // What the request said.
  return {
    status: reader.u32(), x_milli: reader.i32(), y_milli: reader.i32(), width_milli: reader.i32(), height_milli: reader.i32(),
  };
}

function decodeEvent(reader: Reader): HostFrame {
  const root = { root_id: reader.u32(), root_incarnation: reader.u64() };
  const event_seq = reader.u64();
  const timestamp_us = reader.u64();
  if (reader.kind === wire.EV_CLOSE) return { ...root, kind: 'closed', close_reason: reader.u8() };
  if (reader.kind === wire.EV_RESIZE) {
    reader.skip(8); // The old epoch.
    const resize_epoch = reader.u64();
    const size = { width_milli: reader.i32(), height_milli: reader.i32(), dpi_scale_milli: reader.u32() };
    return { ...root, kind: 'resized', resize_epoch, size };
  }
  const label = { ...root, event_seq, timestamp_us, target_node: reader.nodeId() };
  // The epoch comes after all else, so it is read last.
  switch (reader.kind) {
    case wire.EV_POINTER: {
      const codes = { phase: reader.u8(), button: reader.u8(), pointer_type: reader.u8() };
      reader.skip(1);
      const place = { pointer_id: reader.u32(), mods: reader.u32(), x_milli: reader.i32(), y_milli: reader.i32() };
      return { ...label, kind: 'pointer', ...codes, ...place, structural_epoch: reader.u64() };
    }
    case wire.EV_KEY: {
      const codes = { phase: reader.u8(), key_flags: reader.u8() };
      reader.skip(2);
      const key = { mods: reader.u32(), key_code: reader.u32(), key: reader.text(), code: reader.text() };
      return { ...label, kind: 'key', ...codes, ...key, structural_epoch: reader.u64() };
    }
    case wire.EV_INPUT: {
      const edit_rev = reader.u64();
      const [sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16] = reader.selection();
      const selection = { sel_start_utf8, sel_end_utf8, sel_start_utf16, sel_end_utf16 };
      const edit = { edit_rev, ...selection, input_kind: reader.u32(), text: reader.text() };
      return { ...label, kind: 'input', ...edit, structural_epoch: reader.u64() };
    }
    case wire.EV_IME: {
      const ime_phase = reader.u32();
      const [cursor_start_utf8, cursor_end_utf8, cursor_start_utf16, cursor_end_utf16] = reader.selection();
      const cursor = { cursor_start_utf8, cursor_end_utf8, cursor_start_utf16, cursor_end_utf16 };
      return { ...label, kind: 'ime', ime_phase, ...cursor, text: reader.text(), structural_epoch: reader.u64() };
    }
    case wire.EV_SCROLL: {
      const scroll = {
        scroll_x_milli: reader.i64(), scroll_y_milli: reader.i64(), delta_x_milli: reader.i32(), delta_y_milli: reader.i32(),
        scroll_phase: reader.u32(), viewport_w_milli: reader.i32(), viewport_h_milli: reader.i32(),
      };
      return { ...label, kind: 'scroll', ...scroll, structural_epoch: reader.u64() };
    }
    case wire.EV_FOCUS: {
      const focus = { related_node: reader.nodeId(), focus_kind: reader.u32() };
      return { ...label, kind: 'focus', ...focus, structural_epoch: reader.u64() };
    }
  }
  throw reader.unknown();
}

/** Reads the fields of one frame in order. */
class Reader {
  readonly isEvent: boolean;
  readonly kind: number;
  private readonly view: DataView;
  private at = wire.ENVELOPE_HEADER_BYTES;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.isEvent = this.view.getUint16(wire.ENV_OFF_FLAGS, true) === wire.FRAME_KIND_EVENT;
    this.kind = this.view.getUint8(wire.ENV_OFF_KIND);
  }

  /** Returns where the bytes that it skips begin. */
  skip(bytes: number): number {
    this.at += bytes;
    return this.at - bytes;
  }

  u8(): number { return this.view.getUint8(this.skip(1)); }
  u16(): number { return this.view.getUint16(this.skip(2), true); }
  /** Also reads a code that three zero bytes follow. */
  u32(): number { return this.view.getUint32(this.skip(4), true); }
  i32(): number { return this.view.getInt32(this.skip(4), true); }
  u64(): bigint { return this.view.getBigUint64(this.skip(8), true); }
  i64(): bigint { return this.view.getBigInt64(this.skip(8), true); }
  nodeId(): NodeId { return { index: this.u32(), gen: this.u32() }; }
  selection(): [number, number, number, number] { return [this.u32(), this.u32(), this.u32(), this.u32()]; }

  /** Blood only sends well-formed UTF-8. QuickJS has no TextDecoder. */
  text(): string {
    const end = this.u32() + this.at;
    let text = '';
    while (this.at < end) {
      const first = this.u8();
      if (first < 0x80) text += String.fromCharCode(first);
      else if (first < 0xe0) text += String.fromCharCode((first & 0x1f) << 6 | this.next6());
      else if (first < 0xf0) text += String.fromCharCode((first & 0x0f) << 12 | this.next6() << 6 | this.next6());
      else text += String.fromCodePoint((first & 0x07) << 18 | this.next6() << 12 | this.next6() << 6 | this.next6());
    }
    return text;
  }

  private next6(): number { return this.u8() & 0x3f; }

  unknown(): Error {
    return new Error(`The host sent an unknown ${this.isEvent ? 'event' : 'control'} frame ${this.kind}`);
  }
}
