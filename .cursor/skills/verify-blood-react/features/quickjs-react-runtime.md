# QuickJS React runtime

Contributors can run React 18.3.1 and 19.3.1 in one native program, `breact-js-spike` (`breact.js.spike.main`). JavaScript runs in QuickJS-ng `v0.19.0` on [a thread of its own](./javascript-thread.md), and the bridge commits to a real lane. The program shows two lines of text in a headless Blood `ui.Window` and prints how long each part took. It has no layout, input or styles.

## Sub-features

- `qjs-source-first-frame` runs a script from source and shows its first frame.
- `qjs-bytecode-compile` compiles a script to bytecode, which starts with `BRBC` and names the version of QuickJS.
- `qjs-bytecode-first-frame` shows the same frame from bytecode.

## How to get to it (user POV)

- Run `node adapters/quickjs/run-first-frame.mjs` in `packages/reconciler`.
- Run `breact-js-spike --source FILE`, `--compile-bytecode SOURCE FILE` or `--bytecode FILE` with a script of your own.

## Driving it with Node.js and Blood

Preconditions: Use Node 22, Blood 0.0.23 and Clang 16 or newer. Run `blood pkg fetch` once. Install and build `packages/reconciler` and both adapters as in [Bridge recovery](./bridge-recovery.md). Set `VERIFY_DIR` and `EVIDENCE_DIR` as in the [skill](../SKILL.md).

- **All four first frames** — Run `node adapters/quickjs/run-first-frame.mjs --out "$VERIFY_DIR/first-frame" > "$EVIDENCE_DIR/quickjs-react-runtime/first-frame.stdout.txt"` in `packages/reconciler`. Expect exit code `0` and four lines, from source and from bytecode for each version, such as `mode=bytecode start_us=... react_us=... present_us=... total_us=... host_live=... texts=Blood React|React 19.3.1 on QuickJS-ng 0.19.0`. The version comes from an effect, so it shows that a second commit arrived too.
- **By hand** — The program, the scripts and the bytecode are in `"$VERIFY_DIR/first-frame"`. Run `"$VERIFY_DIR/first-frame/breact-js-spike" --bytecode "$VERIFY_DIR/first-frame/react19.brbc"`.
- **Other input** — Run it with `--source` and a script that throws. Expect exit code `1` and the error.

## Gotchas

- Without a window host, as on Linux without `wgpu_native`, the program reports `host_live=false`. Everything but the real window still runs.
- Bytecode is only for the same version of QuickJS, pointer size and byte order. The program refuses other bytecode, but it trusts what the bytecode does. Never run bytecode from someone else.
- One run is no measurement of the startup time. The numbers in the [Phase 0 report](../../../../docs/architecture/phase0-quickjs-spike.md) come from an older program.
