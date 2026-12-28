import * as wire from '../../../wire/v1/constants.js';
import { checkU32, checkU64, checkedIdentity, type CommitIdentity, type NodeId } from './wire-fields.js';

// Wire V1 §7. Both controls start with a root ID and four u64 counters.
const identityBytes = 4 + 4 * 8;
const payloadOffset = wire.ENVELOPE_HEADER_BYTES;

interface ControlIdentity extends CommitIdentity {
  resize_epoch: bigint;
}

export interface MeasureRequest extends ControlIdentity {
  ctrl_flags?: 0;
  request_id: bigint;
  node_id: NodeId;
}

export interface PresentAuthorization extends ControlIdentity {
  ctrl_flags?: number;
}

function startControl(
  identity: ControlIdentity,
  kind: number,
  flags: number,
  payloadBytes: number,
): DataView<ArrayBuffer> {
  const { root_id, root_incarnation, structural_epoch, commit_seq } = checkedIdentity(identity);
  const { resize_epoch } = identity;
  checkU64('resize_epoch', resize_epoch);

  // A fresh, zero-filled buffer keeps reserved bytes zero and belongs to the caller.
  const view = new DataView(new ArrayBuffer(payloadOffset + payloadBytes));
  view.setUint32(wire.ENV_OFF_MAGIC, wire.WIRE_MAGIC_U32, true);
  view.setUint16(wire.ENV_OFF_VERSION, wire.WIRE_VERSION, true);
  view.setUint16(wire.ENV_OFF_FLAGS, wire.FRAME_KIND_CONTROL, true);
  view.setUint8(wire.ENV_OFF_KIND, kind);
  view.setUint8(wire.ENV_OFF_SUB_FLAGS, flags);
  view.setUint32(wire.ENV_OFF_PAYLOAD_LEN, payloadBytes, true);
  view.setUint32(payloadOffset, root_id, true);
  view.setBigUint64(payloadOffset + 4, root_incarnation, true);
  view.setBigUint64(payloadOffset + 12, structural_epoch, true);
  view.setBigUint64(payloadOffset + 20, resize_epoch, true);
  view.setBigUint64(payloadOffset + 28, commit_seq, true);
  return view;
}

/** The caller reserves request_id until it consumes the reply or cancellation. */
export function encodeMeasureRequest(request: MeasureRequest): Uint8Array<ArrayBuffer> {
  const { ctrl_flags = 0, request_id, node_id } = request;
  const { index, gen } = node_id;
  if (ctrl_flags !== 0) throw new RangeError('Invalid measure ctrl_flags');
  checkU64('request_id', request_id);
  checkU32('node_id.index', index);
  checkU32('node_id.gen', gen);

  const nodeOffset = identityBytes + 8;
  const view = startControl(request, wire.CTRL_MEASURE_REQ, ctrl_flags, nodeOffset + wire.NODE_ID_BYTES);
  view.setBigUint64(payloadOffset + identityBytes, request_id, true);
  view.setUint32(payloadOffset + nodeOffset, index, true);
  view.setUint32(payloadOffset + nodeOffset + 4, gen, true);
  return new Uint8Array(view.buffer);
}

export function encodePresentAuthorization(auth: PresentAuthorization): Uint8Array<ArrayBuffer> {
  const { ctrl_flags = 0 } = auth;
  if (ctrl_flags !== 0 && ctrl_flags !== wire.PRESENT_FLAG_NO_CORRECTION_NEEDED) {
    throw new RangeError('Invalid present ctrl_flags');
  }
  const view = startControl(auth, wire.CTRL_PRESENT_AUTH, ctrl_flags, identityBytes);
  return new Uint8Array(view.buffer);
}
