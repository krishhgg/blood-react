# Wire V1 conformance

Contributors can check a protocol change against the committed binary examples before connecting a renderer or opening a window.

## Sub-features

- `wire-constants` checks the generated Blood and TypeScript files against the schema.
- `wire-ts-commits` checks structural operations against five committed examples and reassembles batches split across frames.
- `wire-ts-props` checks patch and replacement modes, all six property kinds, ordered duplicate keys and the entry limit.
- `wire-ts-style` checks style table binding, clearing, all eight override kinds, property IDs and split override records.
- `wire-ts-a11y` checks accessibility masks, role, state, three strings, four node relations and clearing all fields.
- `wire-ts-events` checks the four event masks, acknowledgment target, sequence, event bits and prevention flag.
- `wire-ts-text` checks Unicode text, conditional edit revisions, string and commit byte limits, and UTF-8 sequences split across frames.
- `wire-ts-edits` checks revision counters, UTF-8 and UTF-16 selection offsets, composition modes and edit flags.
- `wire-ts-callers` compiles supported TypeScript calls and checks that invalid argument types still fail.
- `wire-ts-controls` compares outbound measurement requests and presentation authorizations with the committed binary examples.
- `wire-vectors` checks the reference codec, valid and malformed frames, and scheduler traces. The same command checks that partial text responses can finish, completed batches reject empty replays, and sparse snapshots preserve numeric order without scanning unused indices.
- `wire-recovery` checks in the reference model that a failure rejects the commit that was submitted, that aborts and late frames cannot disturb a settled commit, and that a rejection answers every waiting measurement once.
- `wire-resync` checks in the reference model that a resync runs only when it is needed, that tree events wait for the first new frame, and that a failed rebuild or an exhausted counter closes the root.
- `wire-blood` runs the Blood validator on native and VM targets.
- `wire-commit-limits` checks exact operation and byte limits, rejection one over each limit, and error precedence for malformed streams.

## How to get to it (user POV)

Run the protocol checks in the repository README from the checkout root. The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines the expected results.

## Driving it with Node and Blood

Preconditions: Use Node 22 and Blood 0.0.23 with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map. These commands run without GPU setup.

- **Constants** — Run `mkdir -p "$EVIDENCE_DIR/wire-v1"` then `node scripts/gen-wire-constants.mjs --check`. Expect a zero exit and 409 synchronized constants.
- **TypeScript encoders** — With Node 22 and Corepack, run `(cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm test)`. Expect a strict build with `noUncheckedIndexedAccess`, a no-emit consumer check, 159 passing runtime tests and no skips. 31 of them belong to the [bridge tree record](./bridge-tree-record.md) and 51 to [bridge recovery](./bridge-recovery.md). Check byte equality for `ctrl_measure_req.bin` and `ctrl_present_auth.bin`, independent buffers, exact 64-bit counters through reference decoding, and rejection of invalid IDs and flags. Save the output and exit code under `$EVIDENCE_DIR/wire-v1/`.
- **Structural commits** — In the same test output, confirm exact bytes for `commit_empty`, `commit_create_insert`, `commit_insert_move_order`, `commit_suspense_hidden` and `commit_delete_subtree`. Verify that 65,476 payload bytes fit one frame and one extra byte starts another. The 65,536-operation case must reassemble a split node ID across frames. A bad final operation must fail the whole call.
- **Properties** — Check exact bytes for `commit_props_all_modes` and `commit_utf8_leading_bom_ufeff`. Verify signed 64-bit endpoints, negative zero, duplicate keys and distinct null and removal tags. Expect 1,024 entries to pass and 1,025 to fail before any entry is read. Confirm that a split key, string value and integer survive reassembly and that oversized strings and commits fail.
- **Styles** — Check exact bytes for `commit_style_table_and_overrides`. Verify that table fields must be zero without the apply flag. Confirm that the encoder preserves override order, accepts 512 entries and rejects 513. Check invalid property IDs, signed and unsigned integer limits, RGBA channels and split values across frames.
- **Accessibility** — Compare the entire 203-byte `commit_a11y_relations_and_clear` fixture. Check that sparse updates preserve field order, relation IDs retain their generations and null relations use eight zero bytes. Confirm rejection of overlapping masks, reserved bits and nonzero fields on a clear-all operation. Verify reassembly across split strings and node IDs.
- **Event operations** — In the same output, check byte equality for `commit_event_mask_and_ack`, mixed operation order and exact recovery of a 64-bit sequence split across two frames. Confirm rejection of reserved mask bits, a missing mask target, invalid sequences and non-boolean prevention flags.
- **Text** — In the same output, check byte equality for the entire `commit_text_and_edit_state` example, both `commit_multichunk` parts and the full `commit_utf8_leading_bom_ufeff` frame. Confirm that a four-byte scalar split across frames reassembles correctly. Expect rejection of unpaired surrogates and nonzero revisions without the acknowledgment flag. Verify acceptance at exactly 4,194,304 bytes per string and 16,761,856 bytes per commit payload, and rejection one byte over each limit.
- **Edit state** — Check the final 37 bytes of `commit_text_and_edit_state` independently. Confirm that backward selections and independent UTF-8 and UTF-16 offsets survive round trips. The 65,536-edit case must reassemble offsets and 64-bit revisions across frame boundaries.
- **TypeScript callers** — From `packages/reconciler`, run `corepack pnpm exec tsc -p test/tsconfig.json --listEmittedFiles`. Expect a zero exit and no emitted files. The test includes valid readonly batches, mixed operations, omitted and literal zero commit flags, and both controls. An unused `@ts-expect-error` means a call expected to fail now compiles.
- **Binary replay** — Run `node scripts/verify-wire-vectors.mjs`. Expect 31 valid frames, 34 malformed frames, 29 traces, 1,677 measure completion states, 11,021 + 762 recovery states, and Blood fixture parity. Verify that a duplicate measurement ID leaves the first waiter intact and IDs can be reused after completion or cancellation. This includes delayed commits and close events after remount, stale input after tree replacement, acknowledgment rollback and ordered retry at capacity, conflicting accessibility masks, and reserved flag rejection. Check that the public encoders reject nonempty IME cancellation, rejected commits without resync, and nonzero rectangles on failed measurement replies.
- **Failed commits** — The same command replays twelve recovery traces, then tries every sequence of up to seven inputs with up to three measurements. The inputs are commits, chunks, unreadable frames, aborts, late frames, measurements, resizes and resyncs. Expect no measurement left open after a rejection, none answered twice, no change to the root from a settled or stale attempt, and at most one reported rejection per epoch. The state count must be the same on every run and machine. Update it here if the model or the inputs change.
- **Resync and rebuild** — The same command replays five resync traces, then tries every sequence of up to seven inputs from two starts: a new root, and a root with one value left in each counter. The inputs are empty, creating and slot-retiring commits, a first chunk, unreadable frames, aborts, presentations, tree events, resizes, resyncs and closes. A separate record of the rules predicts the result and state after each one. Expect a repeated, late or mislabeled resync to change nothing, no tree event delivered between a rejection and the first new frame, and a rejection in a rebuild to report its own error and close the root. Resize epochs, event sequences and retired slots must survive a resync. Both state counts must be the same on every run and machine. Update them here if the model or the inputs change.
- **Commit limits** — In the same Node run, expect `standalone commit limits verified` with 65,536 operations and 16,761,856 bytes across 256 chunks. These are separate valid inputs. Exceeding either limit by one must yield `ERR_LIMIT_EXCEEDED` with `NO_OP_INDEX` even with an empty or malformed body. At the byte limit, an unknown first opcode still fails at index zero. Invalid JavaScript counts must yield `ERR_INVALID_HEADER_FIELD` with `NO_OP_INDEX`. A zero count accepts only an empty payload.
- **Blood validation** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test --engine native pkg/wire/` and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/core/ pkg/wire/`. Both runs check the two limits, a valid four-operation payload at the byte limit, split frames, and mixed or malformed UTF-8 across eight-byte boundaries and short tails. The VM run also validates 1 MiB of mixed ASCII and two-byte text five times inside one test's step budget. Expect every selected test to execute and pass with zero skips and refusals. Record the commands, outputs and exit codes under `$EVIDENCE_DIR/wire-v1/`.

## Gotchas

- Accessibility encoding checks the bytes. Checking that a related node exists and exposing the result to assistive technology require a live host.
- Style encoding validates wire fields. It does not load a style table, resolve a property or render a view.
- A `Null` entry stores an explicit null. A `Remove` entry deletes the key. The encoder preserves both operations without applying them to a live property map.
- Encoding a selection does not verify that its offsets match live text.
- A root acknowledgment can use a null target. The encoder accepts any low 16-bit event mask. Matching an acknowledgment to a pending event requires runtime state.
- Structural encoding checks the wire format. A valid encoding can still refer to a missing node or an invalid tree position.
- The control tests verify the encoded bytes. They do not reserve request IDs, schedule layout or display frames.
- Run the checks before regenerating fixtures. A drift failure should remain visible until the changed bytes have been reviewed.
- Scheduler replay exercises the reference model. It does not demonstrate a native presentation or a compiled Wasm runtime.
