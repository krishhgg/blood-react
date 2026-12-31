import * as wire from '../../../wire/v1/constants.js';
import { encodeCommitFrames } from './commit-frames.js';
import { encodeMeasureRequest, encodePresentAuthorization } from './control-frames.js';
import type { InputEdit, NodeFields } from './node-fields.js';
import { TreeRecord, type EventAcknowledgment, type HostNode, type SealedCommit } from './tree-record.js';
import { checkU32, checkU64, type CommitIdentity } from './wire-fields.js';

type Bytes = Uint8Array<ArrayBuffer>;

/** What a synchronous measurement gives. The rectangle is zero unless `status` is `MEASURE_STATUS_OK`. */
export interface Measurement {
  readonly status: number;
  readonly x_milli: number;
  readonly y_milli: number;
  readonly width_milli: number;
  readonly height_milli: number;
}

/**
 * The ordered lane from JavaScript to the host. Every call adds to its end. The host's
 * messages go to `RootBridge.receive`, which may also be called while one of these runs.
 * Only `sendChunk` may throw: the others use space that is reserved for the root.
 */
export interface BridgeTransport {
  /**
   * Names the commit that the next chunks belong to. The sequence can be one past the last
   * that a frame can carry. The host then closes the root when it gets to the abort that follows.
   */
  bindCommit(binding: CommitIdentity): void;
  /** Sends all of one chunk, or throws. It may wait for the host. Closing the root has to end the wait. */
  sendChunk(frame: Bytes): void;
  /** The bound commit will not be completed. */
  abortCommit(binding: CommitIdentity): void;
  resync(root: Omit<CommitIdentity, 'commit_seq'>): void;
  /** Returns the host's answer. Closing the root has to end the wait. */
  measure(request: Bytes): Measurement;
  present(authorization: Bytes): void;
  /** The owner closed the root. The host sends no close event back. */
  close(root: Omit<CommitIdentity, 'structural_epoch' | 'commit_seq'>, close_reason: number): void;
}

/** The space a root has, in thousandths of a pixel, and the display scale in thousandths. */
export interface RootSize {
  readonly width_milli: number;
  readonly height_milli: number;
  readonly dpi_scale_milli: number;
}

/** What the host tells one root. Pass on each message in the order that spec §9.7 gives. */
export type HostMessage = Readonly<{ root_id: number; root_incarnation: bigint } & (
  | { kind: 'accepted'; structural_epoch: bigint; commit_seq: bigint; acked_delete_seq: bigint }
  | { kind: 'rejected'; structural_epoch: bigint; commit_seq: bigint; error_code: number }
  | { kind: 'resized'; resize_epoch: bigint; size: RootSize }
  | { kind: 'closed'; close_reason: number }
)>;

export interface CloseReason {
  /** One of the `CLOSE_REASON_*` values. */
  readonly close_reason: number;
  /** The last rejection, if no commit was accepted after it. A failed rebuild leaves one. */
  readonly rejection: Readonly<{ error_code: number; cause?: unknown }> | null;
}

export interface RootBridgeOptions {
  readonly root_id: number;
  readonly root_incarnation: bigint;
  readonly transport: BridgeTransport;
  /**
   * React's own `flushSync`. It gives updates made inside `work` synchronous priority, and
   * finishes all synchronous work before it returns, including work that was already waiting.
   */
  readonly flushSync: (work: () => void) => void;
  /**
   * Runs `work` soon, but never before it returns, and never while code of React, a bridge or a
   * transport is on the stack. So a transport that waits must not run it. It keeps the order.
   * `queueMicrotask` does all that. It may throw when there is no memory, and then never runs
   * that `work`. The bridge asks again when it gets the same message again. Errors of components
   * and of `onClose` leave through `work`, so they reach whatever handles its errors.
   */
  readonly schedule: (work: () => void) => void;
  /**
   * Called in `flushSync` when the root gets a new size or font, before components measure
   * again. The size can be the same as before.
   */
  readonly onResize: (size: RootSize) => void;
  /**
   * Called once, in `schedule`, also after `close`. So it never runs in the middle of a commit,
   * and can use other roots. The bridge never mounts the root again. An owner that did so in the
   * meantime still gets this call for the old mount.
   */
  readonly onClose: (reason: CloseReason) => void;
}

const unmeasured = (status: number): Measurement =>
  ({ status, x_milli: 0, y_milli: 0, width_milli: 0, height_milli: 0 });

/**
 * Drives one mounted root: sends what React commits, and rebuilds the tree in a new
 * structural epoch when the host rejects a commit. After a rebuild or a new size, components
 * measure again before a frame is asked for.
 */
export class RootBridge {
  readonly record = new TreeRecord();
  private readonly root: Readonly<{ root_id: number; root_incarnation: bigint }>;
  private structural_epoch = 1n;
  private resize_epoch = 1n; // Of the last size the application heard of.
  private commit_seq = 0n; // The last one bound in this epoch.
  private request_id = 0n;
  private readonly measuring = new Set<{ readonly run: () => void }>();

  private closed = false;
  private epochFailed = false; // Nothing more can be sent until the rebuild.
  private rebuildDue = false; // The host has reported that failure, so a resync will work.
  private committing = false; // React is between prepareForCommit and resetAfterCommit.
  private changesDue = false; // The record holds some that no React commit will send.
  private presentDue = false;
  private measureDue = false; // Components have not all measured in the current epochs.
  private newSize: Readonly<{ resize_epoch: bigint; size: RootSize }> | null = null; // The application has not heard of it.
  private scheduled = false;
  private undelivered: { commit_seq: bigint; error: unknown } | null = null;
  private rejection: CloseReason['rejection'] = null;

  constructor(private readonly options: RootBridgeOptions) {
    const { root_id, root_incarnation } = options;
    checkU32('root_id', root_id);
    checkU64('root_incarnation', root_incarnation);
    this.root = { root_id, root_incarnation };
  }

  /** Call from `prepareForCommit`. */
  beginCommit(): void {
    this.committing = true;
  }

  /** Call from `resetAfterCommit`. Layout effects run next, and can measure what this sent. */
  endCommit(): void {
    this.committing = false;
    this.sendChanges();
    this.schedule();
  }

  /** Changes a node without React, such as its style when the pointer comes over it. */
  updateNode(node: HostNode, fields: NodeFields): void {
    this.record.update(node, fields);
    this.sendSoon();
  }

  /** Puts another text into an input without React. */
  setText(node: HostNode, text: string): void {
    this.record.setText(node, text);
    this.sendSoon();
  }

  private sendSoon(): void {
    if (this.committing) return; // React's commit sends it.
    this.changesDue = true;
    this.schedule();
  }

  /** Call when a handler is done with an event that waits for an answer, even if it changed nothing. */
  acknowledgeEvent(node: HostNode, ack: EventAcknowledgment): void {
    if (this.closed) return;
    this.record.acknowledgeEvent(node, ack);
    this.changesDue = true;
    this.schedule();
  }

  /**
   * Call for each input event, outside a React commit. `handle` runs the application's
   * handlers, whose updates React finishes at once. Text that a controlled input did not
   * accept then goes back, also when a handler throws. Nothing runs if only the selection is new.
   */
  handleEdit(node: HostNode, edit: InputEdit, handle: () => void): void {
    if (this.closed || !this.record.recordEdit(node, edit)) return;
    try {
      this.options.flushSync(handle);
    } catch (error) {
      this.flush(() => {}); // React 18 may not have come to this root yet.
      throw error;
    } finally {
      if (this.record.restoreValue(node)) {
        this.changesDue = true;
        // Some may have measured the text that goes back, and React has nothing to tell them.
        this.measureDue = true;
        this.schedule();
      }
    }
  }

  /**
   * Call from a layout effect, and return the result from it. Runs `run` now, and again after
   * each rebuild, new size or font, and when a controlled input does not accept what was typed.
   * It should measure and update state before it returns.
   */
  registerMeasuring(run: () => void): () => void {
    if (this.closed) return () => {};
    run();
    if (this.closed) return () => {};
    const entry = { run };
    this.measuring.add(entry);
    return () => { this.measuring.delete(entry); };
  }

  /**
   * Gives `MEASURE_STATUS_CLOSED` while a new size waits for the application. Registered
   * components run again after that.
   */
  measure(node: HostNode): Measurement {
    if (this.closed) return unmeasured(wire.MEASURE_STATUS_CLOSED);
    const node_id = this.record.nodeId(node);
    if (!node_id) return unmeasured(wire.MEASURE_STATUS_INVALID_NODE);
    // Blood also answers for an epoch that failed, so that has no rule here.
    return this.options.transport.measure(encodeMeasureRequest({
      ...this.identity(), resize_epoch: this.resize_epoch, request_id: ++this.request_id, node_id,
    }));
  }

  receive(message: HostMessage): void {
    const { root_id, root_incarnation } = this.root;
    if (this.closed || message.root_id !== root_id || message.root_incarnation !== root_incarnation) return;
    if (message.kind === 'closed') {
      this.end(message.close_reason);
      return;
    }
    if (message.kind === 'resized') {
      this.newSize = message;
      this.measureDue = true;
      this.presentDue = true;
      this.schedule();
      return;
    }
    if (message.structural_epoch !== this.structural_epoch) return;
    if (message.kind === 'accepted') {
      this.rejection = null;
      this.record.acknowledgeCommit(message.structural_epoch, message.commit_seq, message.acked_delete_seq);
    } else {
      if (!this.rebuildDue) {
        const { commit_seq, error_code } = message;
        const local = this.undelivered?.commit_seq === commit_seq ? this.undelivered : null;
        this.rejection = local ? { error_code, cause: local.error } : { error_code };
        this.epochFailed = true;
        this.rebuildDue = true;
      }
      this.schedule();
    }
  }

  /** Closes the root from this side. The host follows when it reaches this in the lane. */
  close(close_reason: number = wire.CLOSE_REASON_PROGRAMMATIC): void {
    if (this.closed) return;
    this.options.transport.close(this.root, close_reason);
    this.end(close_reason);
  }

  private end(close_reason: number): void {
    if (this.closed) return; // The host may have closed it while `close` told it to.
    // Another root may be sending a commit right now, and nothing may come between its chunks.
    const reason = { close_reason, rejection: this.rejection };
    this.options.schedule(() => { this.options.onClose(reason); });
    this.closed = true; // Not if there was no memory. The same message can then close it again.
    this.measuring.clear();
  }

  private identity(): CommitIdentity {
    return { ...this.root, structural_epoch: this.structural_epoch, commit_seq: this.commit_seq };
  }

  private schedule(): void {
    if (this.closed || this.scheduled) return;
    this.options.schedule(() => {
      this.scheduled = false;
      this.settle();
    });
    this.scheduled = true; // Not if there was no memory. A message that asked can then ask again.
  }

  /** Brings the host up to date. Afterwards nothing waits for React to commit again. */
  private settle(): void {
    if (this.closed || this.committing) return; // endCommit schedules this again.
    if (this.rebuildDue) this.rebuild();
    if (!this.canSend()) return;
    this.finishReactWork();
    this.present();
  }

  private canSend(): boolean {
    return !this.closed && !this.epochFailed;
  }

  private rebuild(): void {
    this.rebuildDue = false;
    const { structural_epoch } = this;
    this.options.transport.resync({ ...this.root, structural_epoch });
    // With no epoch left, Blood closes the root instead.
    if (this.closed || structural_epoch === wire.U64_MAX_SENTINEL) return;
    this.structural_epoch++;
    this.undelivered = null;
    this.epochFailed = false;
    this.changesDue = false; // The rebuild has them.
    this.measureDue = true;
    this.send(this.record.rebuild(this.structural_epoch));
  }

  /**
   * After this, React has no synchronous work left, the host has every change, and every
   * registered component has measured in the current epochs. That is what makes it true that a
   * frame needs no correction. If something new came meanwhile, `measureDue` stays set.
   */
  private finishReactWork(): void {
    const { newSize } = this;
    this.newSize = null;
    // Until now, a measurement named the old epoch, so Blood refused it. Components have to
    // measure what the application draws for the new size.
    if (newSize) this.resize_epoch = newSize.resize_epoch;
    this.flush(() => { if (newSize) this.options.onResize(newSize.size); });
    if (this.changesDue) this.sendChanges();
    if (!this.measureDue || this.newSize || !this.canSend()) return;
    this.measureDue = false;
    this.flush(() => {
      for (const entry of [...this.measuring]) {
        if (this.measureDue || !this.canSend()) return; // They all measure again later.
        if (!this.measuring.has(entry)) continue; // An earlier one unmounted it.
        try {
          entry.run();
        } catch (error) {
          this.report(error);
        }
      }
    });
  }

  /**
   * All roots share React's synchronous work. React 18 stops at the first one that fails to
   * render, takes it off the list and throws, so it is called again until it gets to the end.
   */
  private flush(work: () => void): void {
    for (let next = work; ; next = () => {}) {
      try {
        this.options.flushSync(next);
        return;
      } catch (error) {
        this.report(error);
      }
    }
  }

  /** One component that throws must not keep the others from measuring, or the frame from showing. */
  private report(error: unknown): void {
    this.options.schedule(() => { throw error; });
  }

  private sendChanges(): void {
    if (!this.canSend()) return; // The record keeps the changes for the rebuild.
    this.changesDue = false;
    this.send(this.record.seal());
  }

  private send(commits: readonly SealedCommit[]): void {
    const { transport } = this.options;
    for (const { commit_seq, ops } of commits) {
      // The host can answer while a call to it runs, so each call can end the epoch or the root.
      if (!this.canSend()) return;
      const binding = { ...this.identity(), commit_seq };
      transport.bindCommit(binding);
      try {
        const frames = encodeCommitFrames({ ...binding, ops }); // Throws when no sequence is left.
        this.commit_seq = commit_seq;
        for (const frame of frames) {
          if (!this.canSend()) return;
          transport.sendChunk(frame);
        }
      } catch (error) {
        if (!this.canSend()) return; // The host has already settled this commit.
        this.epochFailed = true;
        this.undelivered = { commit_seq, error };
        transport.abortCommit(binding);
        return;
      }
    }
    this.presentDue = true;
  }

  private present(): void {
    // A size can come before there is anything to show.
    if (!this.presentDue || this.measureDue || this.commit_seq === 0n || !this.canSend()) return;
    this.presentDue = false;
    this.options.transport.present(encodePresentAuthorization({
      ...this.identity(), resize_epoch: this.resize_epoch, ctrl_flags: wire.PRESENT_FLAG_NO_CORRECTION_NEEDED,
    }));
  }
}
