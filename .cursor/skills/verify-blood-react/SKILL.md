---
name: verify-blood-react
description: "End-to-end verification skill for Blood React native executables (`breact.render_check.main`, `breact.js.spike.main`), the zero-import Wasm text probe (`spikes/wasm-text-probe/run.sh`), and workspace checks. Use when verifying Metal rendering, the input, sizes and frames of windows, dedicated-thread QuickJS-ng React 18.3/19.3 execution, or Wasm batched text measurement and OpenType/TTC font validation."
---

# Verify Blood React

This skill drives compiled Blood React executables and tests and captures reproducible proof artifacts. Read [features/README.md](./features/README.md) before driving a feature, then follow the matching feature recipe.

## Surface and isolation

- **Primary runnable surfaces:**
  - [React dependency isolation](./features/react-isolation.md) checks the React 18 and 19 installations together, and the order of each version's host callbacks, in development and production. Only Node 22 and Corepack are needed.
  - [Bridge tree record](./features/bridge-tree-record.md) renders with React 18 and 19 and checks that the sealed commits build the same tree, also after a failed commit and a rebuild. Only Node 22 and Corepack are needed.
  - [Bridge recovery](./features/bridge-recovery.md) makes commits fail at different moments and checks that the root rebuilds and presents again, or closes with the reason. It also checks new sizes and fonts, and several roots that share one lane with little room. It needs the same tools, and Blood and Clang to run the scenarios in QuickJS.
  - [JavaScript thread](./features/javascript-thread.md) runs QuickJS on its own thread against a real lane, with small scripts. It also races React against a host that does what it likes. It needs Blood and Clang, and Node 22 for the TypeScript side, but no window.
  - [Retained tree](./features/retained-tree.md) applies fixture and random commits to the native tree and compares every result with the reference model. It needs Node 22, Blood and Clang, but no window.
  - [Scheduler of one root](./features/root-scheduler.md) runs golden traces, random transitions and exhaustive searches through the Blood scheduler and the reference model. It needs Node 22, Blood and Clang, but no window.
  - [Lane of several roots](./features/lane.md) runs golden traces, random calls and exhaustive searches with several roots, sizes and fonts through Blood and the reference model. It needs the same tools.
  - [Scheduler on Wasm](./features/scheduler-wasm.md) runs the same comparisons on a WebAssembly module in Node, and checks its memory, traps and size. It needs the same tools and `wasm-ld`.
  - [Commit encoding](./features/wire-v1.md) checks TypeScript callers, tree changes, typed properties, styles, accessibility fields and relations, event masks, acknowledgments, text and edit state, including UTF-8 sequences split across frames.
  - [Wire V1 conformance](./features/wire-v1.md) provides standalone Node, TypeScript and Blood checks for contributors, including outbound measurement and presentation frames, measurement replay, commit rejection, resync and rebuild, new sizes and fonts, several roots with full queues, and sparse allocator snapshots. Skip host setup when running only these checks.
    The same checks cover reassembled commit limits and UTF-8 validation.
  - [Style contract](./features/style-contract.md) checks what each style value means, against the wire vectors and against Chromium. It needs Node 22, Blood and, for new answers, a Chromium or Chrome.
  - [Tailwind classes](./features/tailwind-classes.md) turns class names into values of the style contract and compares them with Chromium. Only Node 22 and Corepack are needed, and a Chromium for new answers.
  - [React app with Tailwind](./features/react-app.md) builds apps in TSX into a file for the QuickJS runtime and checks their classes and states. Only Node 22 and Corepack are needed.
  - [Layout](./features/layout.md) checks where `pkg/layout` puts boxes, against recorded answers of Chromium. It needs Node 22, Blood and, for new answers, a Chromium or Chrome.
  - [Text](./features/text.md) checks where `pkg/text` breaks lines, how large texts are and where carets and selections are, against recorded answers of Chromium. It needs the same tools.
  - [Text on the Mac](./features/coretext.md) checks which fonts `pkg/coretext` takes and how wide and high texts are and their pixels, against the Chrome of the same Mac, the look of text fields, and the running first app. It needs macOS, Node 22, Blood, Clang and Chrome, but no window.
  - [View](./features/view.md) checks the resolved styles and boxes that the host makes of a tree, and what pointing, typing and scrolling do. It needs Blood, and Node 22 to run a React app in it.
  - [Scene](./features/scene.md) checks what the host paints in which order and what is under a point, against recorded answers of Chromium. It needs Node 22, Blood and, for new answers, a Chromium.
  - [Scenes as pixels](./features/scene-pixels.md) paints scenes on the CPU and compares them with pictures of Chromium. It needs Node 22 and Blood, but no window and no GPU.
  - [Painting](./features/painting.md) draws random scenes with Metal and compares all pixels with a slow painter on the CPU. It needs Blood and a Mac with a GPU, but no visible window.
  - [The input method on the Mac](./features/input-method.md) checks from outside that dead keys and the text of input methods come out of the window of `pkg/host`. It needs macOS and Blood, and opens a hidden window.
  - [Window](./features/window.md) sends clicks, keys and text to real windows that stay hidden, and checks what arrives, their sizes and their frames. It needs Blood and a Mac.
  - [An app in a window](./features/app-window.md) runs the first app in a real window that stays hidden, clicks in it, and reads its texts and colors back. It needs Blood, Node 22 and a Mac.
  - [Scenes as pixels](./features/scene-pixels.md) paints scenes on the CPU and compares them with pictures of Chromium. It needs Node 22 and Blood, but no window and no GPU.
  - [QuickJS React runtime](./features/quickjs-react-runtime.md) builds `breact.js.spike.main` (`pkg/js/spike/src/main.blood`), runs React 18 and 19 in it from source and from bytecode, shows the first frame through Blood `ui`, and prints how long each part took.
  - `spikes/wasm-text-probe/run.sh` (`pkg/web_text_probe`), a standalone Wasm build and headless Chromium test runner that compiles zero-import `wasm32-unknown-unknown` builds, runs multi-script batched text measurement and rendering parity checks (with full reference fonts, standalone JP OTF, or `--allow-missing-fonts` partial smoke mode), and executes `font_validator_test.mjs`.
- **Isolation:** Each run uses a unique `RUN_ID` with two separate directories outside the repository checkout:
  - Disposable build and scratch state: `VERIFY_DIR="/tmp/blood-react-verify-${RUN_ID}"`
  - Surviving proof artifacts: `EVIDENCE_DIR="/tmp/blood-react-evidence-${RUN_ID}"`
- Headless invocations run independently and can run side by side across distinct `RUN_ID` directories.
- Visible invocations (`BREACT_RUN_VISIBLE_TESTS=1`) attach to the active desktop GUI session. Never run two visible verification sessions concurrently against the same desktop session.

## Launch

Run all commands from the repository root with `blood` (`0.0.23`) on `PATH`.

```bash
export RUN_ID="verify-$(date +%Y%m%d-%H%M%S)-$$"
export VERIFY_DIR="/tmp/blood-react-verify-${RUN_ID}"
export EVIDENCE_DIR="/tmp/blood-react-evidence-${RUN_ID}"
mkdir -p "$VERIFY_DIR" "$EVIDENCE_DIR"

# Fetch locked Blood dependencies if not cached, then build the standalone binary once.
blood pkg fetch
blood build pkg/render_check --release -o "$VERIFY_DIR/render-check"
```

**Ready check:** `"$VERIFY_DIR/render-check"` exists and is executable (`test -x "$VERIFY_DIR/render-check"`). Because `render-check` is a short-lived native binary rather than a background daemon, no server stays running between feature drives.

## Doctor

Run this read-only check before driving features or whenever output looks unexpected:

```bash
set -euo pipefail
blood --version
bash scripts/hygiene-check.sh
test -x "$VERIFY_DIR/render-check"
echo 1 5 | "$VERIFY_DIR/render-check"
```

Expected healthy output on macOS:

- `blood --version` starts with `blood 0.0.23`.
- `scripts/hygiene-check.sh` ends with `ok: all repository hygiene checks passed`.
- `echo 1 5 | "$VERIFY_DIR/render-check"` exits `0` and prints a line with `worst is seed` for the scales 1000 and 2000.

Linux and Windows have no renderer yet. There `render-check` prints `no renderer: Unavailable` and exits `1`. Report features of the GPU as blocked there, not as verified.

## Drive

Drive mapped features using the compiled `"$VERIFY_DIR/render-check"` executable and the workspace test suite.

- **Random scenes with the GPU:**
  ```bash
  mkdir -p "$EVIDENCE_DIR/painting"
  echo 1 500 | "$VERIFY_DIR/render-check" > "$EVIDENCE_DIR/painting/random.txt"
  ```
- **Windows (the second one only at a Mac whose screen is on and unlocked):**
  ```bash
  mkdir -p "$EVIDENCE_DIR/window"
  BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/host > "$EVIDENCE_DIR/window/hidden.txt"
  BLOOD_NO_VERDICT_CACHE=1 BREACT_RUN_VISIBLE_TESTS=1 blood test --timeout 60 -k "a visible window" pkg/host \
    > "$EVIDENCE_DIR/window/visible.txt"
  ```
- **QuickJS React 18.3/19.3 first-frame presentation (source and bytecode):**
  ```bash
  mkdir -p "$EVIDENCE_DIR/quickjs-react-runtime"
  (cd packages/reconciler && node adapters/quickjs/run-first-frame.mjs --out "$VERIFY_DIR/first-frame") \
    > "$EVIDENCE_DIR/quickjs-react-runtime/first-frame.stdout.txt"
  ```
- **Wasm text probe (full, `--allow-missing-fonts`, and `font_validator_test.mjs`):**
  ```bash
  mkdir -p "$EVIDENCE_DIR/wasm-text-probe"
  SPIKE_JSON_OUT="$EVIDENCE_DIR/wasm-text-probe/results.json" ./spikes/wasm-text-probe/run.sh \
    > "$EVIDENCE_DIR/wasm-text-probe/run-full.stdout.txt" \
    2> "$EVIDENCE_DIR/wasm-text-probe/run-full.stderr.txt"
  # Partial smoke mode when full reference fonts are absent:
  ./spikes/wasm-text-probe/run.sh --no-system-fonts --allow-missing-fonts \
    > "$EVIDENCE_DIR/wasm-text-probe/run-smoke.stdout.txt"
  # Direct OpenType/TTC font validator suite (supports TTC or standalone JP OTF):
  node spikes/wasm-text-probe/src/font_validator_test.mjs \
    --wasm spikes/wasm-text-probe/build/web_text_probe.wasm \
    > "$EVIDENCE_DIR/wasm-text-probe/font-validator.stdout.txt"
  ```
- **Automated pixel-diff, sanitizer, and resource-lifetime tests:**
  ```bash
  BLOOD_NO_VERDICT_CACHE=1 blood test \
    > "$EVIDENCE_DIR/window/blood-test.stdout.txt"
  BLOOD_NO_VERDICT_CACHE=1 blood test --asan \
    > "$EVIDENCE_DIR/quickjs-react-runtime/blood-test-asan.stdout.txt"
  BLOOD_NO_VERDICT_CACHE=1 blood test --tsan pkg/core/ pkg/js/src/ \
    > "$EVIDENCE_DIR/quickjs-react-runtime/blood-test-tsan.stdout.txt"
  ```

## Evidence

Store all proof artifacts under `$EVIDENCE_DIR/<feature-id>/`.

Required proof standards:

- Exercise the real compiled `render-check` binary from the user CLI entry points, not internal setters.
- Record the exact command, stdout, stderr, and exit code alongside side-effect artifacts.
- For rendering features, the comparison of pixels has to pass, not only the exit code.
- If a path requires an interactive display or GPU driver that is absent on the current host, record the exact command and exit code as blocked. Never mark an unreachable entry point as passed via a different path.

## Cleanup

Tear down only processes and disposable build directories created by this run. Never kill processes by name (`pkill` or `killall`). Never delete `$EVIDENCE_DIR`.

```bash
# Remove disposable binary and scratch files only.
rm -rf "$VERIFY_DIR"

# Confirm proof artifacts survived cleanup.
ls -la "$EVIDENCE_DIR"
```
