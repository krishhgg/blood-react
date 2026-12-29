# Scheduler of one root

The scheduler decides what happens to one React root when a commit, measurement, resize, presentation, resync, close or tree event arrives. It gives the same answers as the JavaScript reference model, sends the same frames and ends in the same state.

## Sub-features

- `scheduler-traces` replays all golden scheduler traces, on native and the VM.
- `scheduler-model` compares random valid and invalid transitions with the reference model.
- `scheduler-states` makes every transition of the verifier's searches for measuring, recovery and resizing.
- `scheduler-memory` checks that a commit in one chunk is not copied, that staged chunks take a limited amount of memory and give it back, and that rejecting and closing allocate nothing.
- `scheduler-cost` measures binding, delivering and presenting a small commit in trees of 1,000 and 100,000 nodes, and the largest commit in 256 chunks.
- `scheduler-asan` runs the tests and the comparison under the address sanitizer.

## How to get to it (user POV)

Contributors run the commands below from the checkout root. No window or JavaScript bridge uses the scheduler yet. The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines its rules in §9.

## Driving it with Node and Blood

Preconditions: Use Node 22, Blood 0.0.23 and Clang, with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map, then run `mkdir -p "$EVIDENCE_DIR/root-scheduler"` and save each output and exit code there. No GPU is needed.

- **Traces and memory** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/core/ pkg/wire/ pkg/tree_check/`, and the same with `--engine vm`. Expect 62 tests to pass on each, with zero skips and refusals: 37 in `pkg/core`, 20 in `pkg/wire` and 5 in `pkg/tree_check`. Two of the tests in `pkg/tree_check` replay the 51 scheduler traces, and the other three the [lane](./lane.md) traces. `node scripts/verify-wire-vectors.mjs` fails if the fixture no longer matches its generator.
- **Comparison with the model** — Run `node scripts/compare-scheduler.mjs`. Expect `ok: 1007779 steps from 1000 seeds match the model`, the number of times each outcome occurred, and `ok: all 131 outcomes occurred`. Another range, as with `--first 900000`, must pass too. It takes about 25 seconds on four free cores. A failure prints the seed, the shortest failing sequence and the command that repeats it.
- **Every state of small models** — Run `node scripts/verify-wire-vectors.mjs --blood`. Expect one line for each search, with 1,723 states for measuring, 11,021 + 762 for recovery, 41,502 and 55,718 for resizing one and two roots with fonts, and 196,223, 12,462 and 34,239 for the [lane](./lane.md). These are the states that the same command finds without `--blood`. It takes about a minute and 4 GB of memory.
- **Cost** — Run `node scripts/compare-scheduler.mjs --measure` on an idle machine with GNU time in `/usr/bin/time`. Expect 10,000 samples for each step and tree size, 20 of the largest commits, and the peak memory with and without one. All times are in nanoseconds. A step must cost about the same in both trees. Report the numbers with the machine and its load.
- **Address sanitizer** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test --asan pkg/core/ pkg/wire/ pkg/tree_check/` and `node scripts/compare-scheduler.mjs --asan --seeds 200`. Expect the same 62 tests, and 201,804 steps with all 131 outcomes.

## Gotchas

- The comparison follows the reference model. A rule that the model gets wrong would pass.
- Layout does not exist yet. The test program gives every measured node the rectangle of the model.
- `blood test --asan` is refused when Clang has no sanitizer runtime. On Ubuntu, `libclang-rt-18-dev` holds the one for Clang 18.
- Running out of memory ends the process, as everywhere in Blood 0.0.23. These checks do not provoke it.
- The same comparison runs on [Wasm](./scheduler-wasm.md) with `--wasm`.
