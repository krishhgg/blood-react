# Lane of several roots

One ordered lane carries everything between a JavaScript thread and its host: commits, aborts, resyncs, presentations, measurements and closes. Each root has its space from the moment it mounts, so a full lane never stops a rejection, a close or a new size. A new font reaches all roots of the thread at once. Blood gives the same results as the JavaScript reference model, in the same order.

## Sub-features

- `lane-traces` replays the golden lane traces, and the scheduler traces with sizes and fonts, on native and the VM.
- `lane-model` compares random calls of JavaScript and the host on up to five roots with the reference model, with one or two transfer slots, and with a host on its own thread or on JavaScript's.
- `lane-states` makes every transition of the verifier's searches for two roots with fonts and for a full lane.
- `lane-memory` checks that after a mount nothing allocates but the contents of commits, events and commits in parts.
- `lane-loan` checks that taking a tree out and giving it back allocates nothing, that a root can close meanwhile, and that a frame names the size it is for.
- `lane-cost` measures one round of a small commit with 1 and with 32 roots.
- `lane-asan` runs the tests and the comparison under the address sanitizer.

## How to get to it (user POV)

Contributors run the commands below from the checkout root. No window or JavaScript bridge uses the lane in Blood yet. The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines its rules in §9.6 and §9.7.

## Driving it with Node and Blood

Preconditions: Use Node 22, Blood 0.0.23 and Clang, with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map, then run `mkdir -p "$EVIDENCE_DIR/lane"` and save each output and exit code there. No GPU is needed.

- **Traces and memory** — Run the tests of the [scheduler of one root](./root-scheduler.md). Expect the three tests of the 15 lane traces and the 21 tests in `pkg/core/src/lane_tests.blood` to pass on native and the VM.
- **Comparison with the model** — Run `node scripts/compare-lane.mjs`. Expect `ok: 727188 steps from 1000 seeds match the model`, the number of times each outcome occurred, and `ok: all 100 outcomes occurred`. Another range, as with `--first 900000`, must pass too. It takes about a minute on four cores. A failure prints the seed, the shortest failing sequence and the command that repeats it.
- **Every state of small models** — Run `node scripts/verify-wire-vectors.mjs --blood`. Expect 55,718 states for two roots with fonts, and 196,223, 12,462 and 34,239 for the capacity of one root, two roots and a browser.
- **Cost** — Run `node scripts/compare-lane.mjs --measure` on an idle machine. Expect 10,000 samples for each step with 1 and with 32 roots of 1,000 nodes. All times are in nanoseconds. Report the numbers with the machine and its load.
- **Address sanitizer** — Run `node scripts/compare-lane.mjs --asan --seeds 420`. Expect 302,376 steps with all 100 outcomes. It takes about a minute.

## Gotchas

- The comparison follows the reference model. A rule that the model gets wrong would pass.
- Below 200,000 steps, `compare-lane.mjs` does not check that every outcome occurred.
- The lane has no lock and starts no thread. These checks make one call at a time.
- Two Blood builds of one folder at the same time cancel each other. Run the comparisons in turn, or in copies.
- Running out of memory ends the process, as everywhere in Blood 0.0.23. These checks do not provoke it.
- The same comparison runs on [Wasm](./scheduler-wasm.md) with `--wasm`.
