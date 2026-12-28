# Wire V1 conformance

Contributors can check a protocol change against the committed binary examples before connecting a renderer or opening a window.

## Sub-features

- `wire-constants` checks the generated Blood and TypeScript files against the schema.
- `wire-ts-controls` compares outbound measurement requests and presentation authorizations with the committed binary examples.
- `wire-vectors` checks the reference codec, valid and malformed frames, and scheduler traces. The same command checks that partial text responses can finish, completed batches reject empty replays, and sparse snapshots preserve numeric order without scanning unused indices.
- `wire-blood` runs the Blood validator on native and VM targets.
- `wire-commit-limits` checks exact operation and byte limits, rejection one over each limit, and error precedence for malformed streams.

## How to get to it (user POV)

Run the protocol checks in the repository README from the checkout root. The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines the expected results.

## Driving it with Node and Blood

Preconditions: Use Node 22 and Blood 0.0.23 with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map. These commands run without GPU setup.

- **Constants** — Run `mkdir -p "$EVIDENCE_DIR/wire-v1"` then `node scripts/gen-wire-constants.mjs --check`. Expect a zero exit and 409 synchronized constants.
- **TypeScript controls** — With Node 22 and Corepack, run `(cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm test)`. Expect a strict build, 12 passing tests and no skips. Check byte equality for `ctrl_measure_req.bin` and `ctrl_present_auth.bin`, independent buffers, exact 64-bit counters through reference decoding, and rejection of invalid IDs and flags. Save the output and exit code under `$EVIDENCE_DIR/wire-v1/`.
- **Binary replay** — Run `node scripts/verify-wire-vectors.mjs`. Expect 31 valid frames, 34 malformed frames, 12 traces, and Blood fixture parity. Verify that a duplicate measurement ID leaves the first waiter intact and IDs can be reused after completion or cancellation. This includes delayed commits and close events after remount, stale input after tree replacement, acknowledgment rollback and ordered retry at capacity, conflicting accessibility masks, and reserved flag rejection. Check that the public encoders reject nonempty IME cancellation, rejected commits without resync, and nonzero rectangles on failed measurement replies.
- **Commit limits** — In the same Node run, expect `standalone commit limits verified` with 65,536 operations and 16,761,856 bytes across 256 chunks. These are separate valid inputs. Exceeding either limit by one must yield `ERR_LIMIT_EXCEEDED` with `NO_OP_INDEX` even with an empty or malformed body. At the byte limit, an unknown first opcode still fails at index zero. Invalid JavaScript counts must yield `ERR_INVALID_HEADER_FIELD` with `NO_OP_INDEX`. A zero count accepts only an empty payload.
- **Blood validation** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test --engine native pkg/wire/` and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/core/ pkg/wire/`. Both runs check the two limits, a valid four-operation payload at the byte limit, split frames, and mixed or malformed UTF-8 across eight-byte boundaries and short tails. The VM run also validates 1 MiB of mixed ASCII and two-byte text five times inside one test's step budget. Expect every selected test to execute and pass with zero skips and refusals. Record the commands, outputs and exit codes under `$EVIDENCE_DIR/wire-v1/`.

## Gotchas

- The control tests verify the encoded bytes. They do not reserve request IDs, schedule layout or display frames.
- Run the checks before regenerating fixtures. A drift failure should remain visible until the changed bytes have been reviewed.
- Scheduler replay exercises the reference model. It does not demonstrate a native presentation or a compiled Wasm runtime.
