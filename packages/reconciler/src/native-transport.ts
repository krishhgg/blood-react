import * as wire from '../../../wire/v1/constants.js';
import { decodeHostFrame, decodeMeasurement, type FontNotice, type TreeEvent } from './host-frames.js';
import type { BridgeTransport, HostMessage, Measurement } from './root-bridge.js';
import type { CommitIdentity } from './wire-fields.js';

/**
 * The lane that the native host gives JavaScript's thread, as `globalThis.bloodLane`. The functions
 * are in `pkg/js/c/breact_js.c`. Counters are BigInt, so none loses bits. No call keeps a buffer.
 */
export interface BloodLane {
  /** From now on `read` also returns this root's messages. */
  listen(root_id: number, root_incarnation: bigint): void;
  /** Returns when the host has its copy, or the root is closed. A `commit_seq` of 0 is the one after the last. */
  sendChunk(root_id: number, root_incarnation: bigint, structural_epoch: bigint, commit_seq: bigint, frame: Uint8Array): void;
  abortCommit(root_id: number, root_incarnation: bigint, structural_epoch: bigint, commit_seq: bigint): void;
  resync(root_id: number, root_incarnation: bigint, structural_epoch: bigint): void;
  present(authorization: Uint8Array): void;
  /** Waits for the host's answer and writes it to `reply`. */
  measure(request: Uint8Array, reply: Uint8Array): number;
  close(root_id: number, root_incarnation: bigint): void;
  /**
   * Writes the next message to `inbox` and returns its length, or 0 if there is none. Until the next
   * call the host counts the message as unread. If it is longer than `inbox`, nothing is written.
   */
  read(inbox: Uint8Array): number;
  /** `receive` runs as a task of its own while there are messages. */
  onMessages(receive: () => void): void;
}

type Root = Readonly<{ root_id: number; root_incarnation: bigint }>;

/** What happens on one root. Nothing here runs while JavaScript calls the transport. */
export interface RootListener {
  /** Pass this on to `RootBridge.receive`. It may be called again with the same message if it throws. */
  receive(message: HostMessage): void;
  /** Each event has a task of its own, so its microtasks run before the next one. */
  onEvent(event: TreeEvent): void;
}

const replyBytes = wire.ENVELOPE_HEADER_BYTES + 72;
/** Others wait for the next round of the event loop, after one timer and one task of React's scheduler. */
const messagesPerTask = 32;

/** All roots that JavaScript's thread has on a native host. Make one per thread. */
export class NativeThread {
  private readonly listeners = new Map<string, RootListener>();
  private inbox = new Uint8Array(1024);
  private unfinished = false; // `inbox` holds a message that JavaScript has not dealt with.

  constructor(private readonly lane: BloodLane, private readonly onFont: (font: FontNotice) => void = () => {}) {
    lane.onMessages(() => { this.receive(); });
  }

  /** The host must have mounted the root. */
  openRoot(root: Root, listener: RootListener): BridgeTransport {
    const { root_id, root_incarnation } = root;
    this.listeners.set(keyOf(root), listener);
    this.lane.listen(root_id, root_incarnation);
    return new NativeTransport(this.lane, () => { this.listeners.delete(keyOf(root)); });
  }

  private receive(): void {
    for (let count = 0; count < messagesPerTask; count++) {
      this.unfinished ||= this.readNext();
      if (!this.unfinished) return;
      // Whatever throws up to the end of `receive` leaves the message for another try.
      const message = decodeHostFrame(this.inbox);
      if (message.kind === 'font') {
        this.unfinished = false;
        this.onFont(message);
        continue;
      }
      const listener = this.listeners.get(keyOf(message));
      switch (message.kind) {
        case 'accepted': case 'rejected': case 'resized': case 'closed':
          listener?.receive(message);
          this.unfinished = false;
          if (message.kind === 'closed') this.listeners.delete(keyOf(message));
          break;
        default:
          this.unfinished = false;
          listener?.onEvent(message);
          return;
      }
    }
  }

  private readNext(): boolean {
    let length = this.lane.read(this.inbox);
    if (length > this.inbox.length) {
      this.inbox = new Uint8Array(length);
      length = this.lane.read(this.inbox);
    }
    return length > 0;
  }
}

const keyOf = ({ root_id, root_incarnation }: Root): string => `${root_id}/${root_incarnation}`;

/** One root's way to the host. `sendChunk` and `measure` can wait, and no JavaScript runs meanwhile. */
class NativeTransport implements BridgeTransport {
  private binding: CommitIdentity | null = null;
  private readonly reply = new Uint8Array(replyBytes);

  constructor(private readonly lane: BloodLane, private readonly onClose: () => void) {}

  bindCommit(binding: CommitIdentity): void {
    this.binding = binding;
  }

  sendChunk(frame: Uint8Array): void {
    const { root_id, root_incarnation, structural_epoch, commit_seq } = this.binding!;
    this.lane.sendChunk(root_id, root_incarnation, structural_epoch, commit_seq, frame);
  }

  abortCommit({ root_id, root_incarnation, structural_epoch, commit_seq }: CommitIdentity): void {
    const sequence = commit_seq > wire.U64_MAX_SENTINEL ? 0n : commit_seq;
    this.lane.abortCommit(root_id, root_incarnation, structural_epoch, sequence);
  }

  resync({ root_id, root_incarnation, structural_epoch }: Omit<CommitIdentity, 'commit_seq'>): void {
    this.lane.resync(root_id, root_incarnation, structural_epoch);
  }

  measure(request: Uint8Array): Measurement {
    this.lane.measure(request, this.reply);
    return decodeMeasurement(this.reply);
  }

  present(authorization: Uint8Array): void {
    this.lane.present(authorization);
  }

  /** The host only needs to know that the owner closed the root, not why. */
  close({ root_id, root_incarnation }: Root): void {
    this.lane.close(root_id, root_incarnation);
    this.onClose();
  }
}
