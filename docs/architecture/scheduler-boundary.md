# How the Blood scheduler publishes and recovers a commit

**Status: design, not implemented.** A React commit should reach the screen whole or not at all. If one fails, no layout effect may wait forever and the root must be able to recover. This page sets the rules for that. No renderer code follows them yet.

[Wire V1](wire-v1-spec.md) defines the bytes, limits, error codes and error precedence, and this design changes none of them. It does change some of the scheduler behavior in §§4.3, 6.2 and 9 of that spec, and the expectations of at least two [reference traces](../../wire/v1/traces/scheduler_traces.json). Each [build step](#build-order) updates the spec, the traces and the reference model together. Until a step lands, the spec describes the current behavior.

## What exists today

- The [Blood validator](../../pkg/wire/src/validator.blood) checks frames and operations. It does not decide which commit a bad frame belongs to.
- The [JavaScript reference model](../../scripts/wire-v1-codec.mjs) (`RootSim`) models one root. A rejected commit leaves pending measurements waiting, and new ones are still accepted. One measurement plus any later commit ends resize recovery.
- The Phase 0 [coordinator](../../pkg/js/src/protocol.blood) and [QuickJS host](../../pkg/js/c/breact_qjs.c) are prototypes. They have one synchronous waiter and can lose an event if an allocation fails.

## Who does what

| Part | Responsibility |
| --- | --- |
| Blood | Decides whether a commit applies, whether a measurement can be answered and whether a frame may be presented. It is a pure step from state and input to new state and effects. It never waits or calls JavaScript. |
| Host | Owns queues, buffers, threads, layout services and drawing. It carries out the effects Blood returns. |
| Bridge | The JavaScript side. It turns React's callbacks into commits, issues node IDs, tracks components that measure, and rebuilds the tree after a failure. |

Each JavaScript thread has one ordered lane to the host. Commits, measurements, presentation requests and aborts all travel in it, so the host sees them in the order JavaScript sent them. A large commit on one root therefore delays the other roots on that thread.

## When a commit fails

Before sending a commit, the bridge binds the attempt to its root, mount, structural epoch and sequence. This binding is separate from the bytes, so a damaged frame still has a known owner.

- **Current attempt.** Any failure rejects the bound sequence when its turn comes in the lane. This includes an unreadable header, bytes that name another root, and a bad final chunk. The first error in Wire V1 order is reported.
- **Any other attempt.** If the binding is unknown, stale, closed or already settled, the failure stays local. It changes no root and leaves other staged chunks alone.
- **Undelivered attempt.** If a commit cannot be fully sent, the bridge sends an abort for its binding before submission returns. The abort rejects the commit like any other failure, with the first decode error or `ERR_TRUNCATED` if there is none.

A sequence gets one attempt and is never retried. An abort that arrives after its commit has settled does nothing.

Rejection does all of this in one step:

1. Discard the staged chunks and every change the commit made.
2. Report `CTRL_COMMIT_REJECTED`.
3. Require a resync before any other commit.
4. Answer every unfinished measurement for the root once with `MEASURE_STATUS_CLOSED`.

Measurements that already succeeded keep their results. New measurements return `CLOSED` until the resync. A measurement also returns without waiting if it names a commit that was never submitted or a node that has no ID yet. The thread that answers measurements never waits for JavaScript.

## Rebuilding the tree

Resync names the root, mount and epoch it is for. It works only while that root needs it, so a repeated or late resync does nothing.

- **Start.** Receiving the rejection schedules the rebuild, and it runs once no React commit is open. It cannot wait for React's next `resetAfterCommit`, because React 19 skips that callback when a commit has only passive effects.
- **Source.** The bridge rebuilds from its own record of the host tree. React's current tree can be one commit behind at that point. Each React callback updates the record completely or not at all.
- **Commits.** The bridge sends the rebuild as one or more small commits in a single synchronous turn. React cannot commit in between. An empty tree still sends one empty commit. The same turn measures again and requests presentation.
- **What the user sees.** From rejection until the first frame of the new epoch, the host keeps the last presented frame on screen and in the accessibility tree. It refuses tree events.
- **Failure.** If any commit is rejected before that first frame, the root closes and reports the error. It is not remounted automatically, because the same bad value would fail again.

The bridge assigns node IDs when it seals a commit, not when React creates an instance, since React may discard instances without telling the renderer. Sealing takes two passes: assign IDs and emit creates, then resolve structure and accessibility relations. Nodes created and removed before the seal are left out. An ID is stored with its epoch and cleared after the commit that deletes it is sealed. Event acknowledgments go before deletes, and one for an already deleted node is dropped. A rebuild starts again at generation 1, and the epoch tells old IDs from new ones. Retired slots stay retired.

### What a rebuild loses

- Text the user typed that JavaScript had not received.
- Input focus and any unfinished IME composition.
- The default action of an event whose acknowledgment was not applied.
- Events refused during recovery, including a pointer release.
- Scroll position, unless the bridge restores it.

Rebuilt inputs start at edit revision 0. The bridge records the epoch with each revision and ignores older epochs, so an old acknowledgment cannot overwrite new typing.

## Resizing

When a root changes size, components that measured the old size must measure again before a new frame appears. Blood keeps two flags per root:

- **`measured`** is set by the first measurement and stays set until the root closes.
- **`settle_required`** is set on a root with `measured` by a resize, a resync or showing a hidden node. A measurement that carries an old resize epoch also sets it, unless the current resize epoch has already been presented. That measurement returns `CLOSED`.

While `settle_required` is set, Blood presents only the latest applied commit, for the current epochs, with `PRESENT_FLAG_NO_CORRECTION_NEEDED`. Presenting it clears the flag. The wire flag then means that every live, visible, registered component has run against the current size and all synchronous React work is finished.

Blood cannot check that claim, so the bridge must:

- Measure every live, visible, registered component again after a resize, before unrelated work can be presented.
- Remember components in hidden subtrees and measure them before they are shown.
- End every measuring pass with a presentation request, even if nothing changed.

**Limits.** Only components that register and update synchronously are covered. An update made in `startTransition`, `useEffect` or a timer, or by a one-off `measure()` call, can appear a frame or more after the new size.

Font and DPI changes also invalidate measurements, so the host treats them as resizes. They affect measurement and drawing only once admitted. While `settle_required` is set, the host holds one merged pending change with the latest size, DPI and font state. It admits that change after a presentation, a rejection or a close. There is no deadline: in simulated window drags, a fixed deadline kept restarting the work and presented no frames.

## Capacity

- **Chunks.** A commit's chunks are contiguous in the lane, so each JavaScript thread has at most one partly received commit. It uses one buffer that can grow and shrink. If the buffer cannot grow, the commit is aborted.
- **Transfer slots.** Each chunk borrows a slot, and the host frees it without JavaScript. Submission may wait for a slot. Closing the root ends that wait.
- **Reserved records.** Each root reserves space at mount for one rejection, abort, close, resync and resize. It also reserves one acceptance record that merges the latest sequence, delete acknowledgment and release counts, so accepting a commit never waits for JavaScript.
- **Aborts.** After an abort, later submissions in that epoch fail locally. An abort in the next epoch waits for the host to free the record.
- **Measurements.** Each JavaScript thread has one reserved result for a synchronous measurement.
- **Events.** Events to JavaScript use a separate pool. If it is full, commits and measurements still move.

## Build order

1. Failure ownership, rejection, waiting measurements and aborts.
2. Resync and rebuild, with a JavaScript-only bridge tested on React 18.3 and 19.3.
3. The two resize flags, with the bridge's measuring and reveal rules on both versions.
4. Capacity with several roots.
5. The same behavior in Blood, compared with the reference model on native, VM and Wasm.
6. The QuickJS host, then the native bridge.

Steps 1 to 4 change the reference model, its traces and the matching spec text. The renderer uses this scheduler only after all six steps pass.

### Checks each step must add

| Step | Must fail if |
| --- | --- |
| 1 | A measurement stays pending after its commit fails, a request is answered twice, or a stale attempt changes a root. |
| 2 | A repeated resync changes the rebuilt tree, a React update made during recovery is lost, or an empty root never presents. |
| 3 | An old-size frame is presented after a resize, an unrelated commit or a reveal, or a resize that changes nothing never presents. |
| 4 | Admitted work cannot finish with every pool full, or one root's failure blocks another. |
| 5 | Any outcome, effect order, tree hash or allocator snapshot differs from the reference model. |
| 6 | A synchronous measurement outlives a rejection, or recovery needs a new allocation. |
