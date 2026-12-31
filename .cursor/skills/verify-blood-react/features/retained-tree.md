# Retained tree

The native tree of one React root takes a whole commit or none of it. After every commit it holds the same nodes, slots and unanswered events as the JavaScript reference model.

## Sub-features

- `tree-fixture` replays every golden commit and every trace commit that reaches the tree, on native and the VM.
- `tree-model` compares random commits, events, local edits and rebuilds with the reference model.
- `tree-refusals` checks that only a live node owes an answer to an event, and that only a live input or text area takes a local edit.
- `tree-rollback` checks that a rejected commit leaves the tree as it was and needs no memory to undo.
- `tree-changes` checks that each changed position is noted once, none after a rejected commit, and all after a rebuild.
- `tree-cost` measures commits that change one node in trees of 1,000, 10,000 and 100,000 nodes and commits that change up to 40,000 properties of one node, and takes a tree of 100,000 levels through a rejected commit and a deletion.
- `tree-asan` runs the tests and the comparison under the address sanitizer.

## How to get to it (user POV)

Contributors run the commands below from the checkout root. No window or JavaScript bridge uses the tree yet, only the [scheduler of one root](./root-scheduler.md). The [Wire V1 specification](../../../../docs/architecture/wire-v1-spec.md) defines the operations and the canonical bytes.

## Driving it with Node and Blood

Preconditions: Use Node 22, Blood 0.0.23 and Clang, with locked dependencies fetched. Set `EVIDENCE_DIR` as described in the verification map, then run `mkdir -p "$EVIDENCE_DIR/retained-tree"` and save each output and exit code there. No GPU is needed.

- **Fixture** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/core/ pkg/wire/` and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/core/ pkg/wire/`. Expect every test to pass with zero skips and refusals. The fixture compares the result, failed operation, canonical hash and slots after each commit. `node scripts/verify-wire-vectors.mjs` fails if the fixture no longer matches its generator.
- **Comparison with the model** — Run `node scripts/compare-tree.mjs`. Expect `ok: 15000 commits from 60 seeds match the model`, with a count above zero for each of the eleven errors, for many props of one node and for props and styles that are replaced whole, both applied and rolled back, for each unusual value the commits must hold (other NaN bits, SVG, canvas and portal nodes, the last style property, a table ID or version of 0, positive and negative style integers), and for local edits and events that the tree refuses. It takes about 15 seconds. After each rejected commit both sides check that nothing changed. A failure prints the seed, the shortest failing sequence and the command that repeats it. Use `--first` and `--seeds` for other seeds.
- **Cost and depth** — Run `node scripts/compare-tree.mjs --measure` on an idle machine. Expect a table with 10,000 samples per line, in nanoseconds, then one with 1 to 40,000 properties of one node, and then `100000 levels: hashed, rolled back and deleted`. Changing the same node must cost the same in all three trees. Changing random nodes costs somewhat more in a large tree, because fewer of them are in the processor's cache. The command fails if the fastest run with 40,000 properties takes 24 times as long as the one with 5,000 or more. The table shows medians. Report the numbers with the machine and its load.
- **Address sanitizer** — Run `BLOOD_NO_VERDICT_CACHE=1 blood test --asan pkg/core/ pkg/wire/` and `node scripts/compare-tree.mjs --asan`. Expect the same results as without it.

## Gotchas

- `blood test --asan` is refused when Clang has no sanitizer runtime. On Ubuntu, `libclang-rt-18-dev` holds the one for Clang 18.
- The comparison follows the reference model. A rule that the model gets wrong would pass.
- Chunks, aborts, wrong sequence numbers and wrong epochs never reach the tree. The [scheduler of one root](./root-scheduler.md) covers them.
- Running out of memory ends the process, as everywhere in Blood 0.0.23. These checks do not provoke it.
- The same comparison runs on [Wasm](./scheduler-wasm.md) with `--wasm`.
