# QuickJS React runtime

QuickJS React runtime launches `breact-js-spike` (`breact.js.spike.main`) to execute bundled React 18.3.1 (`react-reconciler@0.29.2`) and React 19.3.1 (`react-reconciler@0.34.0`) test components on a dedicated 2 MiB stack QuickJS-ng `v0.19.0` thread from JS source or trusted `BRBC` precompiled bytecode, apply the resulting mutation buffer through the per-root coordinator, present the first frame to a headless Blood `ui.Window`, and emit timing and heap metrics.

## Sub-features

- `qjs-source-first-frame` evaluates a minified React 18.3.1 or 19.3.1 JS bundle from source, mounts the root, presents a headless frame, and prints microsecond stage timings and QuickJS heap usage.
- `qjs-bytecode-compile` compiles a JS bundle into a version-tagged `BRBC` bytecode file pinned to QuickJS-ng `0.19.0`, pointer width, endianness, and FNV-1a checksum.
- `qjs-bytecode-first-frame` validates and executes a `BRBC` bytecode file without parsing JS source, mounts React, presents a headless frame, and verifies reduced load latency and heap usage.
- `qjs-protocol-and-sanitizers` verifies 3-buffer pool ownership, dedicated-thread concurrency, `Apply`/`Measure`/`Present` synchronization, root resize/close lifecycle, and per-root input isolation under `blood test`, `blood test --asan`, and `blood test --tsan`.

## How to get to it (user POV)

- Run `"$VERIFY_DIR/breact-js-spike" --source pkg/js/fixtures/react19_3_1_spike.bundle.js` (or `react18_3_1_spike.bundle.js`) in a terminal to measure source cold startup and headless first-frame presentation.
- Run `"$VERIFY_DIR/breact-js-spike" --compile-bytecode <in.js> <out.brbc>` in a terminal to emit a trusted precompiled `BRBC` bytecode bundle.
- Run `"$VERIFY_DIR/breact-js-spike" --bytecode <in.brbc>` in a terminal to measure precompiled bytecode cold startup and headless first-frame presentation.
- Run `BLOOD_NO_VERDICT_CACHE=1 blood test`, `blood test --asan`, and `blood test --tsan pkg/core pkg/js/src` from the repository root to verify all protocol, buffer-pool, and sanitizer invariants.

## Driving it with blood build/run

Preconditions:

- `VERIFY_DIR` and `EVIDENCE_DIR` are exported for the current `RUN_ID`.
- `blood pkg fetch` has populated locked Blood dependencies (`pkg/ui`).
- `"$VERIFY_DIR/breact-js-spike"` is built via `blood build breact.js.spike.main --opt s --lto full -o "$VERIFY_DIR/breact-js-spike"`.

- **React 19.3.1 and 18.3.1 source first frame.** Run `mkdir -p "$EVIDENCE_DIR/quickjs-react-runtime" && "$VERIFY_DIR/breact-js-spike" --source pkg/js/fixtures/react19_3_1_spike.bundle.js > "$EVIDENCE_DIR/quickjs-react-runtime/r19-source.stdout.txt" 2> "$EVIDENCE_DIR/quickjs-react-runtime/r19-source.stderr.txt"` and `"$VERIFY_DIR/breact-js-spike" --source pkg/js/fixtures/react18_3_1_spike.bundle.js > "$EVIDENCE_DIR/quickjs-react-runtime/r18-source.stdout.txt" 2> "$EVIDENCE_DIR/quickjs-react-runtime/r18-source.stderr.txt"`. Both exit `0`, stderr files are empty, and each stdout line matches `mode=source open_us=... load_us=... commit_us=... present_us=... total_us=... qjs_mem=... qjs_malloc=... qjs_objs=... nodes=2 host_live=...`.
- **Compile trusted `BRBC` bytecode.** Run `"$VERIFY_DIR/breact-js-spike" --compile-bytecode pkg/js/fixtures/react19_3_1_spike.bundle.js "$VERIFY_DIR/react19.brbc"` and `"$VERIFY_DIR/breact-js-spike" --compile-bytecode pkg/js/fixtures/react18_3_1_spike.bundle.js "$VERIFY_DIR/react18.brbc"`. Both exit `0` and write non-empty `.brbc` files starting with the 4-byte ASCII magic `BRBC`.
- **Bytecode first-frame presentation.** Run `"$VERIFY_DIR/breact-js-spike" --bytecode "$VERIFY_DIR/react19.brbc" > "$EVIDENCE_DIR/quickjs-react-runtime/r19-bytecode.stdout.txt"` and `"$VERIFY_DIR/breact-js-spike" --bytecode "$VERIFY_DIR/react18.brbc" > "$EVIDENCE_DIR/quickjs-react-runtime/r18-bytecode.stdout.txt"`. Both exit `0` and report `mode=bytecode`, `nodes=2`, `qjs_mem>0`, and substantially lower `load_us` than the corresponding source runs.
- **Proof (native, ASan, and TSan suites).** Run `BLOOD_NO_VERDICT_CACHE=1 blood test > "$EVIDENCE_DIR/quickjs-react-runtime/blood-test.stdout.txt"`, `BLOOD_NO_VERDICT_CACHE=1 blood test --asan > "$EVIDENCE_DIR/quickjs-react-runtime/blood-test-asan.stdout.txt"`, and `BLOOD_NO_VERDICT_CACHE=1 blood test --tsan pkg/core pkg/js/src > "$EVIDENCE_DIR/quickjs-react-runtime/blood-test-tsan.stdout.txt"`. All three exit `0` with `failed=0`, `skipped=0`, and `refused=0`.

## Gotchas

- Run `blood test --asan` and `blood test --tsan` as separate commands; Blood `0.0.23` rejects combining `--asan --tsan`. On macOS, pass `pkg/core pkg/js/src` (rather than `pkg/js`, which also matches the nested `pkg/js/spike` package) for deterministic 0-race QuickJS and protocol verification because upstream Blood `pkg/ui`'s macOS Metal ObjC completion-block dispatch (`__ui_metal_render_frame_block_invoke` / `MTLCommandBuffer`) triggers an intermittent uninstrumented ObjC-block TSan warning in both `pkg/host` and `pkg/js/spike`.
- On headless Linux hosts without `wgpu_native` or a display session, `breact-js-spike` falls back cleanly to `ui.Window.headless` and reports `host_live=false` while still verifying `nodes=2`, `qjs_mem>0`, and all timing stages.
- Precompiled `.brbc` files use QuickJS-ng `JS_ReadObject`, which is trusted-only and bound to QuickJS-ng `0.19.0`, pointer width, and endianness; never feed untrusted external bytecode into `--bytecode`.
- Place compiled binaries and temporary `.brbc` files in `$VERIFY_DIR` (outside the checkout) and keep captured transcripts in `$EVIDENCE_DIR` intact during cleanup.
