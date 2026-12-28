import * as wire from '../../../wire/v1/constants.js';

export interface NodeId {
  index: number;
  gen: number;
}

export interface CommitIdentity {
  root_id: number;
  root_incarnation: bigint;
  structural_epoch: bigint;
  commit_seq: bigint;
}

export function checkU32(field: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0 || value >= 2 ** 32) {
    throw new RangeError(`${field} must be a nonzero u32`);
  }
}

export function checkU64(field: string, value: bigint): void {
  if (typeof value !== 'bigint' || value <= 0n || value > wire.U64_MAX_SENTINEL) {
    throw new RangeError(`${field} must be a nonzero u64 bigint`);
  }
}

export function checkedIdentity({
  root_id, root_incarnation, structural_epoch, commit_seq,
}: CommitIdentity): CommitIdentity {
  checkU32('root_id', root_id);
  checkU64('root_incarnation', root_incarnation);
  checkU64('structural_epoch', structural_epoch);
  checkU64('commit_seq', commit_seq);
  return { root_id, root_incarnation, structural_epoch, commit_seq };
}
