# QuickJS React runtime (`pkg/js` and `pkg/js/spike`)

## Sub-features

- Dedicated-thread QuickJS-ng `v0.19.0` execution behind `breact.JsRuntime` (`pkg/js`), with a 2 MiB OS thread stack and `JS_SetMaxStackSize(rt, 2 * 1024 * 1024)`.
- Zero-copy 3-buffer commit pool (`Recycled -> JsOwned -> DetachingForCommit -> InFlightToUi -> UiOwned -> Recycled`) distinguishing intentional `JS_DetachArrayBuffer` commits from GC reclamation and `ArrayBuffer.prototype.transfer(0)`.
- Host event loop (`performance.now()`, `queueMicrotask`, macrotask `MessageChannel`, `setTimeout`/`clearTimeout`, `requestAnimationFrame`/`cancelAnimationFrame` including active-batch cancellation, and `console`) plus trusted `BRBC` precompiled bytecode with exact `0.19.0` engine-version tag and FNV-1a checksum checks.
- Per-root `Apply`, `Measure`, and `Present` coordination (`pkg/js/src/protocol.blood`), root resize epoch advancement without killing the JS root, recursive `OP_REMOVE_NODE` subtree cleanup, `prevent_default_mask` async dispatch, and optimistic `edit_rev` merging on both React 18.3.1 (`react-reconciler@0.29.2`) and React 19.3.1 (`react-reconciler@0.34.0`).
- Headless desktop spike executable (`pkg/js/spike`) linking `breact.js` and Blood `ui` to render and present a real React first frame and print timing and QuickJS heap metrics.

## How to get to it (user POV)

The spike executable is the workspace binary entry `breact.js.spike.main` under `pkg/js/spike/`. A developer or verification run invokes it from the repository root with one of three CLI modes:

- `--source <bundle.js>`: evaluates a bundled React JS file from source, mounts the first-frame React tree, applies the binary commit buffer, builds a `ui.Scene`, presents to a headless `ui.Window`, and prints one structured metrics line to stdout.
- `--compile-bytecode <in.js> <out.brbc>`: compiles a JS bundle into a version-tagged `BRBC` bytecode artifact on disk.
- `--bytecode <in.brbc>`: validates the `BRBC` header (`0.19.0` version tag and checksum), evaluates precompiled bytecode without parsing JS source, mounts React, presents the headless frame, and prints the structured metrics line.

Default argument (no flags) runs `--source pkg/js/fixtures/react19_3_1_spike.bundle.js`.

## Driving it with blood build/run

Run all commands from the repository root with Blood `0.0.23` on `PATH`:

```sh
# 1. Fetch locked Blood packages (required once per clean checkout for pkg/ui)
blood pkg fetch

# 2. Typecheck, lint (0 findings), and run unit + React 18.3/19.3 + headless UI tests
blood check
blood lint
blood test

# 3. Run sanitizer suites separately (Blood 0.0.23 rejects combining --asan and --tsan)
blood test --asan
blood test --tsan

# 4. Build the optimized spike binary into tmp/ (ignored by .gitignore)
mkdir -p tmp
blood build breact.js.spike.main --opt s --lto full -o tmp/breact-js-spike

# 5. Run source mode against React 19.3.1 and React 18.3.1 fixtures
./tmp/breact-js-spike --source pkg/js/fixtures/react19_3_1_spike.bundle.js
./tmp/breact-js-spike --source pkg/js/fixtures/react18_3_1_spike.bundle.js

# 6. Compile trusted BRBC bytecode and execute cold bytecode first-frame presentation
./tmp/breact-js-spike --compile-bytecode pkg/js/fixtures/react19_3_1_spike.bundle.js tmp/react19.brbc
./tmp/breact-js-spike --compile-bytecode pkg/js/fixtures/react18_3_1_spike.bundle.js tmp/react18.brbc
./tmp/breact-js-spike --bytecode tmp/react19.brbc
./tmp/breact-js-spike --bytecode tmp/react18.brbc

# 7. Clean temporary build artifacts
rm -rf tmp/breact-js-spike tmp/react19.brbc tmp/react18.brbc
```

Expected stdout format for steps 5 and 6 (all numeric fields non-negative, `nodes=2`, `qjs_mem>0`):

```text
mode=bytecode open_us=... load_us=... commit_us=... present_us=... total_us=... qjs_mem=... qjs_malloc=... qjs_objs=... nodes=2 host_live=true
```

## Gotchas

- Run `blood test --asan` and `blood test --tsan` as two separate commands; Blood `0.0.23` refuses `--asan --tsan` together.
- On headless Linux runners without a GPU or Wayland/X11 session, `ui.Window.open(..., .Headless {})` falls back cleanly to `ui.Window.headless(...)`, so `host_live=false` is expected there while `nodes=2` and all timing and QuickJS memory fields still report normally.
- Precompiled `.brbc` bytecode is trusted-only (`JS_ReadObject`) and tied to exact QuickJS-ng `0.19.0`, pointer width, and endianness; never pass untrusted external bytecode files to `--bytecode`.
- Always remove temporary binaries and `.brbc` files under `tmp/` after verification so the working tree stays clean.
