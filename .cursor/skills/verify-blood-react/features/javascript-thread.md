# JavaScript thread

Contributors can check that JavaScript runs on a thread of its own, talks to the lane of its host in the right order, waits only where it may, and always stops when the runtime closes.

## Sub-features

- `javascript-thread-loop` checks timers, microtasks, `MessageChannel`, `requestAnimationFrame`, errors, unhandled rejections and the log.
- `javascript-thread-waits` checks that a chunk waits for a slot and a measure for its answer, that nothing else ends these waits, and that closing the root or the runtime does.
- `javascript-thread-bells` brings a ring and a sleep together in every order. A host that is about to sleep hears once of what came before.
- `javascript-thread-messages` checks the order of messages, a message that is longer than the buffer, that such a message goes with its root, that the receiver runs again until it asks for the next one, and that messages and timers take turns.
- `javascript-thread-bytecode` compiles a script, runs it, and refuses bytecode that is damaged or from another build.
- `javascript-thread-react` runs React and the bridge on the thread. It is part of [Bridge recovery](./bridge-recovery.md).
- `javascript-thread-races` lets React and the host both do what they like at the same time: commits that fail or cannot be sent, new sizes and fonts, keys, typing, closing and mounting again. In the end both must be at rest with the same tree. The host lays out and draws every frame meanwhile, from a tree that it took out of the lane or from a copy, and each frame must show its tree. A third of the runs draws with the real view of `pkg/view`. The others use a small stand-in for layout.
- `javascript-thread-transport` checks the TypeScript side: what each call passes on, every field of every frame from the host, and that a message that could not be received comes again.

## How to get to it (user POV)

From the checkout root, run `blood test pkg/js/src/thread_tests.blood pkg/js/src/port_tests.blood`. The TypeScript side is part of `corepack pnpm test` in `packages/reconciler`.

## Driving it with Blood

Preconditions: Use Blood 0.0.23 and Clang 16 or newer. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/javascript-thread/`. No window is needed, and Node 22 only for the TypeScript side.

- **Tests** — Run the command above. Expect 38 passing tests.
- **Sanitizers** — Run it again with `--asan` and then with `--tsan`. Expect the same 38 tests and no report. The two need separate `--slot` names to run at the same time.
- **Transport** — Run `corepack pnpm test` in `packages/reconciler`, as described in [Bridge recovery](./bridge-recovery.md). 13 of its tests are in `test/native-transport.test.mjs`.
- **Random runs** — Install React as in [Bridge recovery](./bridge-recovery.md), and run `node adapters/quickjs/run-races.mjs` in `packages/reconciler`. Expect `ok: 400 seeds from 1`, and how often each thing happened. The numbers differ from run to run. It uses four processes and takes about 45 seconds. With `--tsan` or `--asan` it runs 60 seeds in about a minute.
- **Cost** — Run `node adapters/quickjs/run-measure.mjs` there on an idle machine. It takes about five minutes. It prints the round trip of a small commit and of a measure, how long the host holds the lock, what checking a node costs, and how many of 120 commits per second were late. `--seconds 2 --samples 1000` tries it out. With `--split` it prints instead how much of a commit goes to React, to `TreeRecord`, to `checkNode`, to the encoding and to Blood, for 50, 200 and 500 changed nodes. That takes about three minutes.
- **Cost of a frame** — Run `node adapters/quickjs/run-measure-frames.mjs` there on an idle machine. It takes about a minute. It prints how long a frame takes from React to the display list with 1, 100 and 1,000 changed nodes, and how long JavaScript waits for the lane while the host lays out 10,000 and 100,000 nodes. Then JavaScript asks for 1,000 frames per second, and it prints how many the host makes. `--frames 50 --calls 100` tries it out.

## Gotchas

- A failure in the random runs prints the command that repeats it. The seed fixes the lane, the roots and the random numbers of both sides. How the threads meet is different each time, and with it what a number is used for, so run it several times. A seed that writes nothing for 90 seconds counts as hung.
- An error in a C file shows up as a refused test. The first run compiles QuickJS, which takes about half a minute.
- `JSON.parse` in the vendored QuickJS reads numbers with the decimal separator of the C locale. `pkg/js/c/qjs_quickjs.c` replaces that function, so an update of QuickJS has to keep the replacement.
