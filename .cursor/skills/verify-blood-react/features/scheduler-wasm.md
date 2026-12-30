# Scheduler on Wasm

The retained tree, the scheduler and the lane run as one WebAssembly module, as they will in a browser. The module imports nothing. It gives the same results as the JavaScript reference model and the native build.

## Sub-features

- `wasm-traces` replays all golden scheduler and lane traces on one instance of the module.
- `wasm-model` runs the random comparisons of the tree, the scheduler and the lane on the module.
- `wasm-states` makes every transition of the verifier's searches on the module.
- `wasm-memory` checks lengths near 2^32, addresses above 2 GiB, and memory that grows between two calls.
- `wasm-journal` checks that the largest commit takes little memory when its first operation is refused.
- `wasm-traps` checks that a trap and the end of the memory reach JavaScript, and that the instance is not used afterwards.
- `wasm-depth` hashes, rolls back and deletes a tree with 100,000 levels.
- `wasm-cost` measures one round of a small commit with 1 and with 32 roots, and the size of the module.

## How to get to it (user POV)

Contributors run the commands below from the checkout root. No page loads the module yet. It holds the test program as well, so it is larger than what a page would load.

## Driving it with Node and Blood

Preconditions: Use Node 22, Blood 0.0.23, Clang and `wasm-ld`, with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map, then run `mkdir -p "$EVIDENCE_DIR/scheduler-wasm"` and save each output and exit code there. No browser is needed.

- **Traces, memory, traps, depth and size** — Run `node scripts/check-wasm.mjs`. Expect eight lines that start with `ok:`, with 67 golden traces, 7,287 frames, a refused commit of 4,147,928 overrides and 100,000 levels, and then the size of the module as it is, with gzip and with brotli. The largest text must arrive in 65 parts, and the memory must grow between two lines. It takes a few seconds.
- **Comparisons with the model** — Run `node scripts/compare-tree.mjs --wasm`, `node scripts/compare-scheduler.mjs --wasm` and `node scripts/compare-lane.mjs --wasm`. Expect the same numbers of commits, steps and outcomes as without `--wasm`.
- **Every state of small models** — Run `node scripts/verify-wire-vectors.mjs --blood --wasm`. Expect the same seven lines as without `--wasm`, each with `Blood on Wasm`. It takes about 45 seconds and 3 GB of memory.
- **Cost** — Run `node scripts/compare-lane.mjs --measure --wasm` on an idle machine. Expect 10,000 samples for each step. All times are in nanoseconds and include the call from JavaScript and reading its clock. `an empty call` shows how much that is, and a whole round has four calls. It doesn't copy the bytes of the commit or of the reply between JavaScript and the module, which a page would have to do. Report the numbers with the machine, its load and this limit, and every run that you made.

## Gotchas

- The comparisons run in Node. They do not show that another engine has the same limits for the stack or the memory.
- The module has no clock: `std.perf.now_ns` returns 0. Only `compare-lane.mjs` can measure on Wasm.
- The size of the module depends on the version of Clang and `wasm-ld`, so compare only sizes from one machine.
- After a trap, later calls can look as if they work. `scripts/wasm-program.mjs` refuses them, and a host must do the same.
- The address sanitizer runs only on native.
