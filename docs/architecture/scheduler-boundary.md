# How the Blood scheduler publishes a commit

**Design proposal.** A React commit should become visible only when the host can deliver every resulting notification, including cancellation if the commit fails. This document describes how to make that decision without waiting for JavaScript.

[Wire V1](wire-v1-spec.md) §§2–7 and 9–10 remain authoritative. The proposal uses one pure Blood transition function for native, VM and zero-import Wasm. Keep all frame layouts, limits, error codes and precedence, including `tx_group_id = 0`. Bindings, reservations and evidence of correction below are internal values. None adds wire bytes or changes the reference traces.

## What exists

The [Blood validator](../../pkg/wire/src/validator.blood) checks frames and reassembled operations. Its successful frame summary alone cannot establish ownership. The [JS reference](../../scripts/wire-v1-codec.mjs) (`RootSim`) models an already selected root. It reports a decode failure with sequence zero and rejects commits for the wrong root or structural epoch. Rejection leaves pending measurements in place and allows new measurements through the barrier. One live measurement and a higher commit can clear resize recovery.

The [Phase 0 coordinator](../../pkg/js/src/protocol.blood) uses one epoch and accepts presentation up to the applied sequence. The [QuickJS host](../../pkg/js/c/breact_qjs.c) has three transfer slots and one synchronous waiter. It can signal that waiter directly, but `push_ui_event_locked` can fail allocation silently after detach. The [React fixture](../../pkg/js/fixtures/react_spike_harness.mjs) retries via a resize handler and requests presentation in a microtask. These are spike mechanisms. The following admission, wakeup and recovery rules are proposed for the renderer.

## One decision per input

Serialize each root's decisions with mount replacement and capacity accounting. Model a step as
`(state, immutable input, reserved capacity) → (next state, outcome, ordered effects, capacity changes)`.

| Part | Responsibility |
| --- | --- |
| Blood state | §9.1 plus committed tree, allocator and delete watermark, owned staging bytes, event and measurement obligations, recovery evidence and outstanding effect identities. Use exact counters and deterministic order for ties. |
| Input | Mount, bound frame or validation failure, final event admission, resize, close, explicit resync, registration or withdrawal, or a correlated layout result, failure or consumption receipt. Include captured identity and owned data. Time and delivery order enter only through inputs. |
| Output | Local result, backpressure, staged, pending or terminal decision, with bounded records for controls, waiter signals, layout work, handler delivery, ACK dispositions, resource release or presentation authorization. |
| Host | Own queues, buffers, threads, clocks, JS calls, platform layout services, accessibility and drawing. Publish the decision and reserved records together, then perform effects outside the lock. Feed results back as inputs. Never run callbacks, wait, or invoke FFI inside a step. |

Only Blood admits mutations and authorizes presentation. Tag each effect with its originating mount, applicable epochs and a unique attempt. Recheck at use. Late or duplicate results release only their own resources. Authorization permits drawing the identified snapshot. Actual display is a host effect. A failed effect cannot undo a published commit. Report failure through its reserved path and recover or close if progress is lost.

JS alone issues `NodeId(index, gen)`. Quarantine every deleted subtree slot until JS consumes the matching acceptance covering its deletion. Blood independently checks first generation 1, acknowledged reuse at exactly the next generation, and permanent retirement on committed deletion at maximum generation (§3). Never wrap or use a transport slot as a node identity.

## Admission and lifetime

Before enqueue, detach, handle handoff or waiter installation, reserve **all or none** of the applicable resources under one admission decision. Charge shared and per-root limits in records and bytes. Size local bounds explicitly at initialization, within V1 limits.

- Reserve the input, owned payload or bounded assembly space, transaction outcome including rejection, transport settlement and dependent wakeups. Guarantee capacity for success effects and rollback before starting speculative work.
- Reserve one terminal cell per admitted measure, including immediate replies. Reserve recovery storage for the union of carried targets and every potentially interrupted request, including unpresented successes. Account for registrations and a retry path even with every ordinary slot occupied. Reuse the target's reservation for orphan retries with a fresh request identity.
- At mount reserve independent capacity for close, resize, rejection and fenced recovery, including failure before enqueue. A full table must be cancellable using existing cells without allocation or draining JS first. Keep the first rejection available until consumed or teardown accounts for it.

On shortage release tentative reservations, leave ownership with the caller and return local backpressure before admission. Retry on capacity return. If a required submission is abandoned, use the local failure path below. Once admitted, never drop an item or require another ordinary slot to finish it.

Service ready roots round-robin with bounded work per turn. Preserve commit/chunk order and tree-event FIFO within each root. Give control, completions and ordinary ready work service each round. Skip blocked lanes. At `MAX_PENDING_EVENT_ACKS` (256), §6.2 retains the identical blocked event for revalidation and returns `ERR_LIMIT_EXCEEDED` to later tree events. ACK-bearing commits, resize, close and other roots can still run.

| Resource | Release point |
| --- | --- |
| Queue entry | Dequeue transfers responsibility to the consumer. Return queue credit only after securing the next owner. Keep undelivered control records and terminal cells charged independently. |
| Transfer slot | Check owner, generation and initialized length. Copy each staged slice before recycling its input exactly once, including discard paths. Never pin the pool waiting for the final chunk. Respect §10 handle ownership and refresh Wasm views after growth. |
| Transaction | Keep the binding and staged bytes across chunk deliveries. Release assembly on final decision, attributable failure, resync or close. Recycling a buffer says nothing about acceptance. |
| Measure | Match mount, both epochs, requested sequence, full node, request ID and local attempt. Completion removes the receiver's pending entry and fills one terminal cell. The sender holds its ID and cell through consumption of reply or cancellation, even after a wake. Teardown explicitly drains abandoned results. |

Native synchronous measurement may wait only after all required work, including the last chunk, is submitted and can finish independently of the waiting JS thread. Never pump JS or wait for JS-dependent text metrics. Otherwise defer asynchronously. Wasm always returns control for pull, supply and retry.

## Which transaction can fail

At submission bind the producer and transaction attempt to `(root_id, root_incarnation, structural_epoch, commit_seq)` independently of payload bytes. Keep this immutable through queueing and staging. Revalidate it at delivery, even after prior decoding. Resize never invalidates structural Apply. Preserve the §2.4 first error and `failed_op_index` independently of who receives the result. Compare identity only from a complete fixed header with a valid V1 commit prefix and valid identity fields.

1. **Local failure.** Unknown, closed, stale or unbound destinations, unreadable identity and unstaged conflicts with the binding cannot enter Apply. Never infer authority from partial bytes, a current root lookup or a payload naming another root. Emit no rejection, change no root and preserve unrelated staging.
2. **Current bound staging.** For a trustworthy commit header delivered to the active transaction, apply §4.3 before choosing the single-frame path. Wrong root rejects the staged transaction with `ERR_ROOT_MISMATCH`. Changed incarnation, epoch, sequence, chunk count (including substitution by one frame) or op count gives `ERR_CHUNK_HEADER_MISMATCH`. Enforce order, uniqueness and cumulative bounds. A stale transport attempt never acquires this authority.
3. **Attributable transaction.** A matching current identity with a bad body or invalid final assembly rejects that transaction. Decode the joined operation stream only when complete. Validate sequence and tree semantics against committed state. Agreement with the binding does not excuse a duplicate sequence or gap.

For example, a frame naming B on A's current submission fails locally before staging. The same wrong root on a bound continuation rejects A's stage. Neither can touch B.

**Local failure still ends the wait.** Release only the failed transfer's storage and directly settle the submitting transport and its dependent waiters once, including queued dependencies, without JS. Fence later deliveries of that attempt. If an abandoned or failed submission makes a required commit unreachable, the host initiates a separate reserved recovery or close action against the original binding. Recheck the missing submission, mount, epoch and attempt before acting. Superseded actions are inert. Use close/remount if structural resync is inapplicable. Bad bytes alone authorize no mutation.

## Publication and restart

On success publish the entire tree, slot table, watermarks, cleanup, ACK changes and recovery changes together with `CTRL_COMMIT_ACCEPTED`, release counts and delete watermark. Resolve eligible future measures against the published generation. Reserve masked event ACKs before handler dispatch and recheck captured epoch, sequence, target and related node at final admission (§6.2). Committed deletion cancels that generation's ACKs, including dispositions staged earlier in the commit.

On first attributable rejection discard staging and all speculative changes, including cleanup, registration withdrawals, correction decisions and ACK consumption. Preserve committed ACKs and emit no dispositions. Atomically publish the persistent `CTRL_COMMIT_REJECTED` for the bound transaction, latch `requires_resync` and detach every outstanding waiter for that epoch, including queued requests. Then signal each directly once with `MEASURE_STATUS_CLOSED` and four zeros. Fence late layout results. Further incremental commits meet `ERR_RESYNC_REQUIRED` without replacing the first failure.

For new measures check identity and both epochs first (Closed on mismatch), then pending ID duplication (§7, local error and no reply), then return Closed at the barrier. Otherwise wait for the requested commit before checking generation. Missing or stale nodes yield `MEASURE_STATUS_INVALID_NODE`. Every non-OK reply has a zero rectangle.

Explicit resync names the rejected mount and structural epoch. Consume that authority once, ignoring repeated or late commands. Apply §9.3 atomically, cancel outstanding ACKs without defaults, discard blocked events and preserve retired slots, resize epoch and event sequence continuity. Never signal an already completed waiter again. JS rebuilds from the **current committed React snapshot** at sequence 1 in the new epoch before resuming incremental commits. The bridge schedules fresh measurements for interrupted consumers that survive the rebuild, even if React keeps their layout effects mounted. On exhaustion or failed rebuild close and remount with a greater incarnation.

## Resize through presentation

Carry a bounded union keyed by full `NodeId` within the structural epoch. On each resize merge interrupted targets with unpresented obligations, keeping the greatest requested commit per target as its horizon. Close old waiters, invalidate geometry and correction evidence, and repeat even if this resize cancels nobody. Retire a target on committed deletion of that exact generation. Otherwise wait until the applied sequence reaches its horizon and check for absence or a different generation. Earlier absence, rollback and effect cleanup prove nothing. An empty set restores ordinary §9.2 presentation.

The bridge remeasures every survivor even if effects never rerun. Cleanup withdraws only the matching registration for that target and epoch. An orphan still needs a fresh matching OK at or beyond its horizon. Retain successful geometry through presentation unless invalidated. Track the greatest applied sequence used by relevant measurements as the correction floor.

After **all** survivors are ready, require either a committed correction strictly above the floor or explicit `PRESENT_FLAG_NO_CORRECTION_NEEDED` after checking all remaining consumers. Record the measured set, revision, both epochs, mount and floor in host metadata. Carry that identity from the consumers' update to the specific correcting submission, or attach it to the no-correction decision for the latest applied sequence. Blood verifies this link, membership, freshness and §9.2 presentation checks at authorization. Keep this evidence until successful presentation. Invalidate and retry stale evidence. An unrelated higher sequence cannot clear recovery.

For example, A awaits commits 2 and 4 and B awaits 3. Resize twice. At 3, B's OK and A's absence cannot unlock presentation. At 4, A's OK raises the floor to 4. Unrelated commit 5 proves nothing. A correction based on the still-valid set at 6 can authorize 6.

## Acceptance evidence required before integration

Run `node scripts/verify-wire-vectors.mjs` for the unchanged [reference traces](../../wire/v1/traces/scheduler_traces.json). The left column names baseline cases. First add the new expectations to the JS model. Then replay them on native Blood, Blood VM and Wasm with React 18.3 and 19.3 inputs. Compare ordered outcomes, effects, reservations and §9.4–9.5 snapshots after each step. Require actual bridge runs for wakeup and presentation claims.

| Existing trace IDs | Additional falsifiable checks |
| --- | --- |
| `multichunk_staging_mixed_chunk_count_wrong_root_and_close_discard` | Recycle and overwrite each slice. Contrast stale delivery, unreadable header, unstaged wrong root and bound substitution. Only attributable errors discard the stage. A failed final submission wakes queued dependents with JS stopped. |
| `ce2_duplicate_commit_seq`, `commit_rejection_rollback_and_resync_gate`, `full_canonical_mutation_coverage_and_rollback` | Fail after delete and ACK. Tree hash, allocator snapshot and committed ACKs stay equal. No cleanup or default escapes. |
| `resync_fences_present_and_cancels_pending_measures`, `generation_exhaustion_survives_resync_until_close` | The reference lists request 10 at resync. Separately require one wake at rejection and zero further wakes at repeated resync. Rebuild skips retired slots and ignores late old work. |
| `event_epoch_reuse_and_ack_fence` | Fill 256 entries. Free one and attempt overtaking. Only the identical valid head proceeds. Another root and close progress throughout. |
| `outstanding_measure_ids_are_unique`, `future_commit_measure_waits_for_apply` | Exhaust each reservation in turn. No partial transfer or stranded waiter. Delay consumption, race late completion with cancellation and verify no premature ID reuse or second terminal. |
| `measuring_root_burst_resize_1_2_3`, `non_measuring_root_resize_preserves_present`, `ce3_stale_present_auth` | Replay the two-target example at capacity. Withdraw one of two registrations, then both. Require orphan retry, reject premature no-correction and unrelated commits as proof, and allow ordinary presentation when all targets disappear. |
