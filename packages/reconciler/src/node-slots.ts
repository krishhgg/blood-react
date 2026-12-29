import * as wire from '../../../wire/v1/constants.js';
import type { NodeId } from './wire-fields.js';

/** Wire V1 §3. Issues the node IDs of one mounted root. */
export class NodeSlots {
  private next = 1;
  private readonly generations = new Map<number, number>();
  private free: number[] = [];
  private released: number[] = [];
  private waiting: { index: number; commit_seq: bigint }[] = [];
  private readonly retired = new Set<number>();

  allocate(): NodeId {
    let index = this.free.pop();
    if (index === undefined) {
      while (this.retired.has(this.next)) this.next++;
      index = this.next++;
    }
    const gen = (this.generations.get(index) ?? 0) + 1;
    this.generations.set(index, gen);
    return { index, gen };
  }

  /** The slot stays out of use until `holdUntil` names a commit and `acknowledge` covers it. */
  release({ index, gen }: NodeId): void {
    // Retiring here is safe even if the delete never applies: the slot is only left unused.
    if (gen === wire.MAX_NODE_GEN) this.retired.add(index);
    else this.released.push(index);
  }

  /** Every slot released since the last call was deleted by this commit or one before it. */
  holdUntil(commit_seq: bigint): void {
    for (const index of this.released) this.waiting.push({ index, commit_seq });
    this.released = [];
  }

  acknowledge(acked_delete_seq: bigint): void {
    const held = this.waiting.findIndex(({ commit_seq }) => commit_seq > acked_delete_seq);
    const ready = this.waiting.splice(0, held === -1 ? this.waiting.length : held);
    for (const { index } of ready) this.free.push(index);
  }

  /** Starts a new structural epoch. Only retired slots carry over. */
  reset(): void {
    this.next = 1;
    this.generations.clear();
    this.free = [];
    this.released = [];
    this.waiting = [];
  }
}
