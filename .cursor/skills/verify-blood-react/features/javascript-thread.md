# JavaScript thread

Contributors can check that JavaScript runs on a thread of its own, talks to the lane of its host in the right order, waits only where it may, and always stops when the runtime closes.

## Sub-features

- `javascript-thread-loop` checks timers, microtasks, `MessageChannel`, `requestAnimationFrame`, errors, unhandled rejections and the log.
- `javascript-thread-waits` checks that a chunk waits for a slot and a measure for its answer, that nothing else ends these waits, and that closing the root or the runtime does.
- `javascript-thread-bells` brings a ring and a sleep together in every order.
- `javascript-thread-messages` checks the order of messages, a message that is longer than the buffer, that such a message goes with its root, that the receiver runs again until it asks for the next one, and that messages and timers take turns.
- `javascript-thread-bytecode` compiles a script, runs it, and refuses bytecode that is damaged or from another build.
- `javascript-thread-react` runs React and the bridge on the thread. It is part of [Bridge recovery](./bridge-recovery.md).
- `javascript-thread-transport` checks the TypeScript side: what each call passes on, every field of every frame from the host, and that a message that could not be received comes again.

## How to get to it (user POV)

From the checkout root, run `blood test pkg/js/src/thread_tests.blood pkg/js/src/port_tests.blood`. The TypeScript side is part of `corepack pnpm test` in `packages/reconciler`.

## Driving it with Blood

Preconditions: Use Blood 0.0.23 and Clang 16 or newer. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/javascript-thread/`. No window is needed, and Node 22 only for the TypeScript side.

- **Tests** — Run the command above. Expect 34 passing tests.
- **Sanitizers** — Run it again with `--asan` and then with `--tsan`. Expect the same 34 tests and no report. The two need separate `--slot` names to run at the same time.
- **Transport** — Run `corepack pnpm test` in `packages/reconciler`, as described in [Bridge recovery](./bridge-recovery.md). 11 of its tests are in `test/native-transport.test.mjs`.

## Gotchas

- An error in a C file shows up as a refused test. The first run compiles QuickJS, which takes about half a minute.
- `JSON.parse` in the vendored QuickJS reads numbers with the decimal separator of the C locale. `pkg/js/c/qjs_quickjs.c` replaces that function, so an update of QuickJS has to keep the replacement.
