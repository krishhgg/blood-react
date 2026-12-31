# How the Blood scheduler publishes and recovers a commit

**Status: design, with [steps 1 to 5](#build-order) built.** A React commit should reach the screen whole or not at all. If one fails, no layout effect may wait forever and the root must be able to recover. This page sets the rules for that. No renderer code follows them yet.

[Wire V1](wire-v1-spec.md) defines the bytes. This design keeps every frame layout, limit and error code. It changes scheduler behavior in §§4.3, 6.2, 7 and 9 of that spec, the matching notes in the [schema](../../wire/v1/schema.json), and many of the [reference traces](../../wire/v1/traces/scheduler_traces.json). Each [build step](#build-order) updates all of them together with the reference model. Until a step lands, the spec describes the current behavior.

## What exists today

- The [Blood validator](../../pkg/wire/src/validator.blood) checks frames and operations. It does not decide which commit a bad frame belongs to.
- The [scheduler of one root](../../pkg/core/src/root.blood) in `pkg/core` does decide it. It is `RootSim` in Blood, on top of the retained tree.
- The [sizes and fonts](../../pkg/core/src/thread.blood) of several roots and the [lane](../../pkg/core/src/lane.blood) with its reserved space are `ThreadSim` and `LaneSim` in Blood. The calls of [JavaScript's thread](../../pkg/core/src/lane_requests.blood) and those of [the host's thread](../../pkg/core/src/lane_host.blood) are in separate files.
- The [port](../../pkg/js/src/port.blood) holds a lane for two threads, and the [runtime](../../pkg/js/src/thread.blood) runs QuickJS on one of them. [Two threads](#two-threads) describes both. [`NativeThread`](../../packages/reconciler/src/native-transport.ts) is their TypeScript side, and gives each `RootBridge` its way to the lane. The [recovery scenarios](../../packages/reconciler/adapters/bridge-recovery.scenarios.mjs) run on its calls with both React versions, in step with the reference model. They read the messages themselves, so its loop over the messages has [tests of its own](../../packages/reconciler/test/native-transport.test.mjs).
- The [JavaScript reference model](../../scripts/wire-v1-codec.mjs) models each root as `RootSim`, which is Blood's part. It follows [When a commit fails](#when-a-commit-fails), the host's side of [Rebuilding the tree](#rebuilding-the-tree), and Blood's flags in [Resizing](#resizing). `ThreadSim` is the host's part of resizing and fonts, and `LaneSim` its part of [Capacity](#capacity). [`RootBridge`](../../packages/reconciler/src/root-bridge.ts) is the bridge's side of all four. The verifier also has small models of it, to check both sides together.

## Who does what

| Part | Responsibility |
| --- | --- |
| Blood | Decides whether a commit applies, whether a measurement can be answered and whether a frame may be presented. It is a pure step from state and input to new state and effects. It never waits or calls JavaScript. |
| Host | Owns queues, buffers, threads, layout services and drawing. It carries out the effects Blood returns. |
| Bridge | The JavaScript side. It turns React's callbacks into commits, issues node IDs, tracks components that measure, and rebuilds the tree after a failure. |

Each JavaScript thread has one ordered lane to the host. Commits, measurements, presentation requests, aborts, resyncs and closes all travel in it, so the host sees them in the order JavaScript sent them. A large commit on one root therefore delays the other roots on that thread.

The host labels layout work with its root, mount, epochs and request, and drops a result whose label is no longer current. If drawing fails after a commit applied, the commit stands. The host draws again, or closes the root and reports the error.

## When a commit fails

Before sending a commit, the bridge binds the attempt to its root, mount, structural epoch and sequence. The binding goes into the lane before the first chunk, and Blood remembers the last sequence it bound. It is separate from the bytes, so a damaged frame still has a known owner. Sequences are bound in order, once each, and never retried.

- **Current attempt.** The binding matches the live root, mount and epoch, and the commit is not settled. Any failure rejects the bound sequence. This includes an unreadable header, a bad final chunk, and bytes that name another root, mount, epoch or sequence. The first error is reported: decoding errors in the order of spec §2.4, then state errors in the order of §9.2. A new commit whose bytes repeat an applied sequence is therefore rejected with `ERR_DUPLICATE_COMMIT_SEQ`.
- **Any other attempt.** If the binding is unknown, stale, closed or already settled, the failure stays local. It sends no reply and changes no root.
- **Undelivered attempt.** If a commit cannot be fully sent, the bridge sends an abort for its binding before submission returns. That rejects the commit with `ERR_TRUNCATED`. An abort for a commit that has already settled does nothing. Later commits in the epoch fail locally and need no abort.

Rejection does all of this in one step:

1. Discard the staged chunks and every change the commit made.
2. Report `CTRL_COMMIT_REJECTED`.
3. End the epoch. Every other attempt in it now fails locally, without a second report.
4. Answer every unfinished measurement for the root once with `MEASURE_STATUS_CLOSED`.

Measurements that already succeeded keep their results. Blood answers a new measurement with `CLOSED` at once if the root needs a resync, or if it names a sequence above the last one bound. It waits only for a commit that is bound and not yet settled, and that commit's result or its rejection always ends the wait. If its node has no ID yet, the bridge returns `INVALID_NODE` without sending it.

The bridge only measures synchronously, so each JavaScript thread has at most one measurement in progress. The reference model allows several, to check that each is answered exactly once.

## Rebuilding the tree

Resync names the root, mount and epoch it is for. It works only while that root needs it, so a repeated or late resync does nothing. Resize epochs and event sequences continue across it. If a counter cannot increase, the root closes. Spec §3.4 lists when that happens for each one. The last event sequence is kept for the close event.

- **Start.** Receiving the rejection schedules the rebuild, and it runs once no React commit is open. It cannot wait for React's next `resetAfterCommit`, because React 19 skips that callback when a commit has only passive effects.
- **Source.** The bridge rebuilds from its own record of the host tree. React's current tree is private and is out of date while a commit is open. Each React callback updates the record completely or not at all.
- **Commits.** The bridge first sends the whole tree as one or more small commits, without letting React commit in between. An empty tree still sends one empty commit.
- **Measuring.** In the same turn, the registered components then measure again inside React's `flushSync`, which commits what they change before it returns. The bridge then asks to present. `flushSync` also finishes other synchronous work, so an update from a click may commit a little early. React 18 throws from it when any root fails to render, and leaves the roots after that one for later. The bridge reports the error and calls it again until nothing is left. A component that throws while measuring counts as finished: its error is reported, and the others still measure.
- **What the user sees.** From rejection until the first frame of the new epoch, the host keeps the last presented frame on screen and in the accessibility tree. Blood refuses tree events with `ERR_RESYNC_REQUIRED` for that whole time, not only until the resync. It ends when Blood authorizes the frame. The host labels each tree event with the epoch of the frame it was aimed at, so an event on the old frame is still refused if drawing the new one is delayed.
- **Failure.** If any commit is rejected after the resync and before Blood authorizes that first frame, Blood closes the root in the same step. It drops a held size instead of admitting it. The host sends the rejection and then a close event, because the rejection alone does not say that the root closed. The root is not remounted automatically, because the same bad value would fail again. A new mount that has never been resynced recovers in the ordinary way.

### Node IDs

The bridge assigns node IDs when it seals a commit, not when React creates an instance, since React may discard instances without telling the renderer. Sealing takes two passes: assign IDs and emit creates, then resolve structure and accessibility relations. Nodes created and removed before the seal are left out. A node that is already attached is moved, not inserted again.

A portal's content goes under a node that the bridge adds after the root's own children while there is content. A container works only in the root that made it: a portal into another root throws. Changes over the limits of one commit go out as several commits, one after the other.

An ID is stored with its epoch. Deleting a node clears the IDs of its whole subtree once that commit is sealed. Event acknowledgments go before deletes. One for a node that is deleted, or that the same change deletes, is dropped. If a handler changes nothing, React commits nothing, so the bridge sends the acknowledgment in a commit of its own. A rebuild starts again at generation 1, and the epoch tells old IDs from new ones. Retired slots stay retired.

### Text and what a rebuild loses

The bridge keeps the latest text and selection from each input's events, including inputs React does not control, and the rebuild restores them. Rebuilt inputs start at edit revision 0, and the bridge stores the epoch with each revision. A text update that answers an older epoch is sent with `SET_TEXT_FLAG_HAS_ACK_EDIT_REV` and revision 0, so Blood ignores it if the user has typed since. Leaving the flag out would overwrite the new text.

An input event with a new edit revision has new text. Without one only the selection is new, and its text can be older than what React has given the input since. The bridge remembers that selection but runs no handler, because the handler would take the old text for something the user typed. It also runs none for an input that React has removed, itself or with a node around it, even if the delete is not sent yet.

React does not commit when a handler refuses an edit to a controlled input. So the bridge runs each input handler in `flushSync`, then puts back the text React last gave the input. If that differs from what the host shows, the bridge sends it in a commit of its own. This also happens when the handler throws. Registered components then measure again, after that commit: they may have measured the text that went back, and React has nothing to tell them.

A rebuild loses:

- Text and selection changes that JavaScript had not received.
- Input focus and any unfinished IME composition.
- Events from the old epoch that were still queued (JavaScript still reads them but must not act on them), their default actions, and events refused during recovery, including a pointer release.
- Scroll position and drawn canvas content, unless the bridge restores them.
- Results of a one-off `measure()` call. Only registered components measure again.

## Resizing

When a root changes size, components that measured the old size must measure again before a new frame appears. A component registers with the bridge in a layout effect. Blood keeps two flags per root:

- **`measured`** is set by the first measurement for the live root and mount, even one answered with `CLOSED`, and stays set until the root closes.
- **`settle_required`** is set on a root with `measured` by a resize, a resync or showing a hidden node. A measurement that carries the current structural epoch and an old resize epoch also sets it, unless the current pair of structural and resize epochs has already been presented. That measurement returns `CLOSED`.

While `settle_required` is set, Blood presents only the latest applied commit, for the current epochs, with `PRESENT_FLAG_NO_CORRECTION_NEEDED`. Presenting it clears the flag.

A root without `measured` may also present with an older resize epoch of the current structural epoch. Nothing in it depends on a measured size, so refusing the request would only delay frames during a drag. Blood draws the current size and records the resize epoch that the request names. When JavaScript then reads the newer event, its next request is not a repeat, so a size that was replaced inside the event still gets its frame. The cost is at most one repeated frame per resize event read. As two requests can wait in the lane, two of those frames can follow each other. A resize epoch above the current one is refused, and a root with `measured` always needs the current one.

The wire flag gets a new meaning: every visible registered component has run against the epochs in this request, and all synchronous React work is finished. This is also true when no component is registered. Blood cannot check it, so the bridge must:

- Set the flag on every request for which it is true, including after a corrective commit, and send no request while it is false.
- Ask to present after every resize event, commit and measuring pass, even if nothing changed or no component is registered.
- After a resize, measure every visible registered component before asking to present anything else.

The bridge acts on a resize event once no React commit is open. It tells the application the new size in `flushSync`, so that components measure what the application draws for it. Then it sends what no React commit sent, runs the registered components, also in `flushSync`, and asks to present. If another size arrives meanwhile, it does all of this again first. Until the application has heard of a size, measurements name the old resize epoch and return `CLOSED`, so no component mixes the new size with a tree drawn for the old one. A size that arrives with a rejection is handled in the same turn, right after the rebuild. An error in the application's handler is reported and stops neither the components nor the frame.

Hidden subtrees need no list of their own. React cleans up layout effects when it hides a subtree and runs them again when it shows it, so its components unregister and register again. They measure after the commit that shows them is applied and before it is presented.

**Limits.** Only components that register and update synchronously are covered. An update made in `startTransition`, `useEffect` or a timer, or by a one-off `measure()` call, can appear a frame or more after the new size. In a root without `measured`, what the application draws for a size can appear at the next size, because Blood doesn't hold sizes for it. The last size always gets its own frame.

### Several resizes in a row

Wire V1 requires each resize event to advance the epoch by exactly one, and each root has room for one unread event.

- While JavaScript has not read the event, a newer size replaces the one inside it and the epoch stays the same. No measurement or presentation has named that epoch yet.
- Once it has been read, a new size is admitted at once unless `settle_required` is set. In that case the host keeps only the latest size, and admits it after the next presentation or rejection. A root that needs a resync takes a new size at once even with the flag set, because its rebuild measures again. After the resync, sizes are held as before. Closing the root discards it.

There is no deadline: in simulated window drags, a fixed deadline kept restarting the work and presented no frames.

A DPI change counts as a resize.

### Font changes

Wire V1 has one font epoch for the whole JavaScript thread, so its roots must take a new font together. A font or fallback change counts as a resize of every open root on the thread, at an unchanged size.

- **Waiting.** The host holds the new font until every open root has been able to take a new layout once since the wait began. A root can when it has no unread resize event and either has nothing to settle or needs a resync. The roots need not be ready at the same moment. Otherwise two roots that keep showing hidden nodes in turn could delay the font without limit. A closed root no longer counts. A newer font replaces the one that waits, and roots that were ready still count.
- **Sizes.** While a font waits, the host also holds new sizes, so a root that was ready gets no new event to read. An unread resize event still takes a newer size.
- **The change.** In one step, before the lane's next entry, the host switches the font and gives every open root a new resize epoch with its latest size. It never does this in the middle of a measurement. Until then all layout and measuring uses the old font.
- **What JavaScript sees.** One `CTRL_FONT_EPOCH` for the thread, then a resize event for each root. JavaScript reads the font notice first. The next font also waits until it has.
- **Cost.** A root may have to settle again when the font changes. Its queued presentations then carry an old resize epoch and are refused, and it measures again. So a root that has measured loses at most two queued presentations per font change, and never shows a frame measured with the old font.

In a browser, `measureText` uses a font as soon as the document has it. The host therefore loads a font without adding it to the document's font set (`document.fonts`), and adds it in the step that changes the font. It cannot hold back a fallback change made by the system. It treats one as a font change as soon as it notices, and layout in between may mix both fonts.

[Spec §9.6](wire-v1-spec.md#96-sizes-and-fonts-on-one-javascript-thread) has the exact rules.

## Capacity

- **Chunks.** A commit's chunks are contiguous in the lane, so each JavaScript thread has at most one partly received commit. Its bytes are copied into one buffer that can grow and shrink before the transfer slot is freed. If the buffer cannot grow, the host aborts the commit. If the next entry is anything but the commit's next chunk, the host aborts it too.
- **Transfer slots.** Each chunk borrows a slot, and the host frees it without JavaScript. Submission may wait for a slot.
- **Reserved records.** Each root reserves space at mount for one rejection, abort, close, resync, resize and acceptance, and for two presentation requests. None of these waits for JavaScript or needs an allocation.
- **Acceptance.** The record merges the latest sequence, delete acknowledgment and release counts of one epoch. Counts stop at their maximum. JavaScript reads it before a rejection, so it knows which deletes succeeded and which slots to retire. It resyncs only after reading the rejection, so the record is always empty by then.
- **Presentation.** Two requests can wait. The first keeps its place. A newer one removes the second and goes to the end of the lane. With only one record, JavaScript that keeps sending commits would keep replacing the request, and no frame would appear. The newest must not take an older one's place, because it would then run before the commit or resync it depends on and be refused, and nothing would ask again.
- **Aborts.** An abort never waits. JavaScript aborts once per epoch, so an older abort still in the lane has nothing left to do and is replaced.
- **Closing.** Closing the root ends any wait for a slot or a record. If the owner closes it, the bridge stops at once and sends a close through the lane. The host handles everything before it, then closes the root and sends no close event back. Either way, the bridge tells the owner in a task of its own. The owner may then use other roots, and that must not come between the chunks of a commit. The same root can be mounted again meanwhile, because each mount has its own records.
- **Measurements.** Each JavaScript thread has one reserved result.
- **Fonts.** Each JavaScript thread has one reserved font notice.
- **Events.** Events to JavaScript use a separate pool. The host reserves space before it applies an event's local effect or records its acknowledgment, so a full pool refuses the whole event and leaves nothing half done. Commits and measurements still move.

[Spec §9.7](wire-v1-spec.md#97-the-lane-and-its-reserved-space) has the exact rules.

### Two threads

On a native host, JavaScript has a thread of its own. `Lane` has no lock, so a `Port` holds it in one, together with what else the threads tell each other: scripts, logs, and which roots JavaScript listens to. Each runtime has its own port and thread, and a process can have several.

- **One way in.** Every call of either thread runs inside `enter`, which takes the lock, does the call, and then looks whether the wait of either thread is over. If so, it rings that thread's bell. No call has to remember to do this.
- **Waiting.** A thread first says inside the lock what it waits for, and then sleeps on its bell. A bell counts, so a ring between the two is not lost. A ring can be out of date, so a thread always looks again after one. JavaScript's thread waits for a slot, for the answer to a measure, or in its event loop for anything to do. The first two waits are inside a call from JavaScript, so no other JavaScript runs. They end when the root or the runtime closes. The host's thread only waits if it asks to, with a time limit.
- **Closing the runtime.** This also interrupts a script that never ends. Commits that wait in the lane are not handled any more.
- **Messages.** They are tasks of the event loop. One round of the loop runs the receiver of messages once, one timer that is due and one message of a `MessageChannel`, with microtasks after each, so none can hold up the others. `NativeThread` reads at most 32 messages per round, and at most one tree event, so that React can finish the updates of one event before the next. Roots take turns.
- **Nothing is lost.** The lane keeps a message until JavaScript asks for it. The port then keeps its bytes until JavaScript asks for the next one. If JavaScript throws, for example because it has no memory to decode one, or needs a longer buffer, its receiver runs again in the next round. It must keep the bytes that it has read, and only ask for the next message when it is done with them. If JavaScript closes a root, a message about that root that did not fit into its buffer goes too, and a font stays.
- **Fonts and sizes.** A message that JavaScript reads can let a font in that had to wait. `Runtime.step` therefore handles no entry while there is a font epoch that the host has not heard of. It reports the font instead.
- **Repeated resyncs.** The lane has space for one resync per root. The port leaves out a resync that names the same root, mount and epoch as one that still waits. A resync for another epoch goes through. The lane itself and the reference model do not do this, because the bridge never sends one twice.
- **Typed text.** The host sends an optimistic input event with `Lane.dispatch`. If it was delivered, the host stores the new text and selection with `Lane.record_local_edit` in the same `Runtime.call`, so that no commit comes between the two.
- **Copies.** A chunk is copied once, from JavaScript's buffer into a transfer slot. If its commit has more than one chunk, it is copied a second time, into the lane's buffer for the whole commit. Blood reads operations from there, and copies only text and property values into the tree. A message to JavaScript is encoded in the port and copied once into JavaScript's buffer.

**The lock.** Handling a chunk holds the lock until the whole commit is applied. JavaScript only notices if it calls the lane meanwhile. Layout and drawing must not run inside the lock, but both read the tree, and the tree is part of `Lane`. JavaScript's calls never use a tree, except that a used-up counter releases it, but they do change the state that is stored beside it: reading a size event admits the next size. So the host's thread cannot read a tree without the lock as things are. The native bridge has two ways out. `Lane` could lend a root's tree to the host between two steps and take it back before the next one, which needs a rule for a root that closes meanwhile. Or the host copies what layout needs while it holds the lock.

**What it costs.** [`run-measure.mjs`](../../packages/reconciler/adapters/quickjs/run-measure.mjs) measures this with a host that answers at once and does no layout or drawing. These numbers are from one run with React 19.3.1 in a production build, on a shared arm64 Linux server with 16 cores. Other work kept about half of them busy at the start and few at the end: the load average of one minute fell from 12 to 3. Another machine gives other numbers, and a busy one much longer worst times.

| In microseconds | n | min | p50 | p99 | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Commit with one changed node, without React, until the acceptance | 10,000 | 46 | 49 | 56 | 2,938 |
| Synchronous measurement | 10,000 | 11 | 15 | 20 | 1,089 |
| Lock held: one chunk of several, 1 MB text | 300 | 2.3 | 4.4 | 40 | 45 |
| Lock held: one chunk of several, 10,000 new nodes | 380 | 2.4 | 4.5 | 56 | 324 |
| Lock held: commit that applies 1,000 new nodes | 20 | 367 | 395 | 476 | 476 |
| Lock held: commit that applies 10,000 new nodes | 20 | 4,162 | 4,247 | 11,089 | 11,089 |
| The whole commit with 1,000 new nodes, without `createNode` | 20 | 22,834 | 25,354 | 26,554 | 26,554 |
| The whole commit with 10,000 new nodes, without `createNode` | 20 | 224,989 | 252,792 | 268,081 | 268,081 |
| `checkNode` for 1,000 views with 2 properties and 2 styles | 30 | 2,480 | 2,494 | 2,512 | 2,512 |
| `checkNode` for 10,000 such views | 30 | 24,444 | 24,490 | 24,732 | 24,732 |

The next table has 120 commits per second for 30 seconds, on a tree of 1,000 nodes. A frame is late if its commit is accepted more than 8.33 ms after the frame was due. The times are the work of React and the bridge for one frame.

| State is kept in | Changed nodes | Late | p50 | p99 | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| each item | 1 | 0 of 3,600 | 2.2 ms | 2.5 ms | 3.6 ms |
| each item | 10 | 0 of 3,600 | 2.4 ms | 2.7 ms | 4.9 ms |
| each item | 100 | 0 of 3,600 | 4.6 ms | 4.9 ms | 7.4 ms |
| the list, which makes the elements of all items again | 1 | 2 of 3,600 | 6.4 ms | 6.5 ms | 7.9 ms |
| the list, which makes the elements of all items again | 10 | 0 of 3,600 | 6.5 ms | 6.8 ms | 8.1 ms |
| the list, which makes the elements of all items again | 100 | 3,600 of 3,600 | 8.4 ms | 8.6 ms | 10.1 ms |

An earlier run on the same server, with 11 to 19 threads busy, had 30 to 216 late frames in each of the first five rows, and frames of up to 22 ms. So on a busy machine even these rows miss some frames.

The time goes to JavaScript. In the first two rows the host handles a commit in 1 to 2 microseconds at p50.

`run-measure.mjs --split` shows where in JavaScript. Only one property of each node changes, and the state is in each item. These are milliseconds from one run of 1,000 commits each, at a load average of 3. The columns after the first are medians.

| Changed nodes | All, p95 | All | React | `checkNode` | Rest of `TreeRecord` | Fields from props | Encoding |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 3.38 | 3.30 | 2.52 | 0.16 | 0.35 | 0.10 | 0.16 |
| 200 | 7.39 | 7.14 | 4.05 | 0.64 | 1.39 | 0.43 | 0.62 |
| 500 | 15.8 | 15.4 | 7.28 | 1.60 | 3.80 | 1.14 | 1.54 |

A run of 1,000 commits with 11 to 17 busy threads had a p95 of 4.77, 10.0 and 20.9 ms. React alone takes most of a frame for 500 nodes, so large amounts of live data need another way than one React component for each value.

`checkNode` only encodes a node that it is about to refuse, for the encoder's error, or one with more than about 1.4 million UTF-16 units of text.

`pkg/js` is compiled with `-O2`, because QuickJS then needs about a third less time for React's part. `breact.js.spike.main` for arm64 Linux, stripped and built with `--opt s --lto full`, has 1,924,712 bytes this way, and 1,680,040 with `-Os`. Blood has one set of C flags per package, so our own C file is compiled this way too, which adds 0.9 KB of that.

**Memory.** In Blood 0.0.23, running out of memory ends the process. These places ask for memory while a runtime works:

- a commit, for its nodes, texts and the buffer for its parts, and a tree event, for its text;
- a root that JavaScript starts to read messages for, and a measure, for its reply. The names of the roots stay until JavaScript closes them or reads their `EV_CLOSE`;
- a script that the host sends, and a line that JavaScript logs, of which at most 1,000 wait;
- the encoding of a tree event that is longer than 256 bytes. All other messages fit in space that is reserved.

QuickJS has its own memory. Without any left it throws an error in JavaScript, and the process goes on. The host can set a limit for it. If a chunk cannot be made, the bridge aborts its commit and rebuilds later. An error inside React's own work can leave React unable to go on, and nothing here repairs that.

### One thread in the browser

A Wasm host shares its thread with JavaScript, so it can never wait. Submission runs the host's step directly, which frees the slot or record. Text that needs JavaScript metrics returns to JavaScript and is retried, as in spec §8. The first try releases its request ID, so the retry is not refused as a duplicate. A native host must not call back into JavaScript to answer a synchronous measurement.

The module imports nothing. It has no clock, so the host passes every time in. Any call can grow its memory, so JavaScript makes a new view for each use. A trap reaches JavaScript as an exception, a `RuntimeError` or, when the stack overflows, a `RangeError`. The instance must not be used again after either: later calls can look as if they work, but the state is half changed and each trap loses some of the stack.

## Build order

1. Failure ownership, rejection, waiting measurements and aborts. Done in the spec, traces and reference model.
2. Resync and rebuild, with a JavaScript-only bridge tested on React 18.3 and 19.3. Done for the host in the spec, traces and reference model, and for the bridge in [`root-bridge.ts`](../../packages/reconciler/src/root-bridge.ts).
3. The two resize flags and font changes, with the bridge's measuring rules on both versions. Done for the host in the spec, traces and reference model, and for the bridge in `root-bridge.ts`.
4. Capacity with several roots. Done for the host in the spec, traces and reference model. The bridge needed one rule: the owner hears that a root closed only when no commit is being sent. Its tests run on this model with several roots.
5. The same behavior in Blood, compared with the reference model on native, VM and Wasm. The three parts in `pkg/core` are done: the [tree](../../pkg/core/src/apply.blood), with whole commits, rollback and clearing for a rebuild, the [scheduler of one root](../../pkg/core/src/root.blood), with bindings, chunks, measures, resizing, presenting, recovery, closing and tree events, and the [lane](../../pkg/core/src/lane.blood) of several roots, with their sizes and fonts. The golden traces run on native, the VM and [Wasm](../../scripts/check-wasm.mjs), and the random comparisons and searches on native and Wasm.
6. The QuickJS host, then the native bridge. Of the QuickJS host, the [thread, its port and the TypeScript transport](#two-threads) are done, and React recovers on them as it does on the reference model.

Steps 1 to 4 change the reference model, its traces and the matching spec text. Each adds an exhaustive check over short input sequences to the [verifier](../../scripts/verify-wire-vectors.mjs). The renderer uses this scheduler only after all six steps pass.

### Checks each step must add

A step's tests must fail if any of these happens.

1. **Failure ownership**
   - A measurement stays pending after its commit fails, or a request is answered twice.
   - A stale, settled or repeated attempt or abort changes a root, or one epoch reports two rejections.
   - A bad header on the current attempt does not reject it, or a rejected commit leaves any change behind.
2. **Rebuild**
   - A repeated resync changes the rebuilt tree, or a React update made during recovery is lost.
   - Recovery stalls when the next React commit has only passive effects.
   - An empty root never presents, or a failed rebuild loops instead of closing, or closes without telling JavaScript.
   - An event is delivered before the first new frame, or an old text update overwrites new typing.
   - A retired slot is reused, or a relation between rebuilt nodes is missing.
3. **Resizing**
   - An old-size frame is presented after a resize, an unrelated commit or showing a hidden node.
   - A root with `measured` set never presents after a resize that changes nothing, after its last component unmounts, or after showing a subtree with nothing registered.
   - A rebuild never presents because a resize closed a measurement and the measured node was then deleted.
   - A resize epoch is skipped, or a size is lost while an event is unread or held.
   - A frame measured with an old font is presented, a font changes in the middle of a measurement, or a font waits after every root has been able to take it.
4. **Capacity**
   - Admitted work cannot finish with every pool full, or one root's failure blocks another.
   - A wait outlives its root, or a full event pool leaves a half-applied event.
   - An acceptance from an old epoch releases a new slot.
   - Two commits, or a rebuild, queued behind an unhandled presentation request are never presented.
   - JavaScript that keeps sending commits keeps any frame from being presented.
5. **Blood**
   - Any outcome, effect order, tree hash, allocator snapshot or count of reserved records differs from the reference model.
   - The Wasm build waits or imports a host function that blocks.
6. **Hosts**
   - A synchronous measurement outlives a rejection or a close.
   - The host needs an allocation to report or recover from a failure.
   - After an allocation trap in Blood, the host keeps using that tree or its root.
