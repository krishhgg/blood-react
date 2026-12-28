# Wire V1 conformance

Contributors can check a protocol change against the committed binary examples before connecting a renderer or opening a window.

## Sub-features

- `wire-constants` checks the generated Blood and TypeScript files against the schema.
- `wire-vectors` checks the reference codec, valid and malformed frames, and scheduler traces. The same command checks that partial text responses can finish, completed batches reject empty replays, and sparse snapshots preserve numeric order without scanning unused indices.
- `wire-blood` runs the Blood validator on native and VM targets.

## How to get to it (user POV)

Run the protocol checks in the repository README from the checkout root. The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines the expected results.

## Driving it with Node and Blood

Preconditions: Use Node 22 and Blood 0.0.23 with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map. These commands run without GPU setup.

- **Constants** — Run `mkdir -p "$EVIDENCE_DIR/wire-v1"` then `node scripts/gen-wire-constants.mjs --check`. Expect a zero exit and 409 synchronized constants.
- **Binary replay** — Run `node scripts/verify-wire-vectors.mjs`. Expect 31 valid frames, 34 malformed frames, 12 traces, and Blood fixture parity. Verify that a duplicate measurement ID leaves the first waiter intact and IDs can be reused after completion or cancellation. This includes delayed commits and close events after remount, stale input after tree replacement, acknowledgment rollback and ordered retry at capacity, conflicting accessibility masks, and reserved flag rejection. Check that the public encoders reject nonempty IME cancellation, rejected commits without resync, and nonzero rectangles on failed measurement replies.
- **Blood validation** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/wire/` and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/core/ pkg/wire/`. Expect every selected test to execute and pass with zero skips and refusals. Record the commands, outputs and exit codes under `$EVIDENCE_DIR/wire-v1/`.

## Gotchas

- Run the checks before regenerating fixtures. A drift failure should remain visible until the changed bytes have been reviewed.
- Scheduler replay exercises the reference model. It does not demonstrate a native presentation or a compiled Wasm runtime.
