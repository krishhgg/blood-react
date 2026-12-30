# Blood React

> **Status: Phase 0 feasibility complete (exit hardening).** Phase 0 spikes (`pkg/host`, `pkg/js`, `pkg/js/spike`, `pkg/web_text_probe`, and `benchmarks/harness`) have shipped runnable native spike binaries (one for windows, since replaced by `pkg/paint` and the window of `pkg/host`, and `breact.js.spike.main`) and a zero-import Wasm text layout probe. The full React reconciler, CSS/Tailwind compiler, layout engine, and demo applications are planned for Phase 1 and later.

Cross-platform React application framework powered by the Blood programming language.

The architecture lets developers write React, TypeScript, JSX, and Tailwind while Blood runs the native application shell, layout engine, text shaping, hit testing, accessibility tree, and GPU rendering directly on Metal, Vulkan, Direct3D 12, and WebGPU/WebGL2/Canvas 2D without embedding Chromium, Electron, or OS WebViews.

The same React codebase targets a native desktop binary (macOS, Linux, Windows) and a freestanding WebAssembly browser application.

## Performance targets

Engineering targets tracked under our predeclared decimal-MB measurement contract ([benchmarks/harness/README.md](benchmarks/harness/README.md), `1 MB = 1,000,000 bytes`, accounting for all JavaScript runtime code, bundled dynamic libraries, and assets):

| Metric | Engineering target |
| --- | --- |
| Packaged desktop app | `<= 5 MB` (decimal MB) |
| Idle memory | `< 20 MB` (`phys_footprint` / PSS / Private Working Set; tracked alongside RSS) |
| Cold startup to first frame (`p50`) | `< 30 ms` (`>= 100` randomized runs) |
| Raw WebAssembly runtime | `< 1 MB` (decimal MB) |
| Frame pacing | `120 FPS` on supported hardware |

## Measured feasibility status (Phase 0 probes)

Baseline measurements collected against Blood `v0.0.23` across the Phase 0 spikes ahead of Phase 1 (Wire Protocol V1, retained tree, authoritative scheduler, formal verification, dual-version React reconciler, and zero-import Wasm core), Phase 2 (CSS layout engine and Tailwind compiler), and Phase 3+ (native GPU rendering and full performance validation):

| Probe / baseline | Current measurement | Target budget | Phase 0 status |
| --- | --- | --- | --- |
| Native `pkg/ui` macOS counter baseline memory | `~33 MB` `phys_footprint` / `~84 MB` RSS *(pre-JS baseline)*; the first window demo (since removed) settles at `20 MB` headless 1x and `47 MB` visible 2x Retina | `< 20 MB` idle | **Unmet on visible Retina macOS** (requires GPU pool, glyph atlas, and allocator slimming) |
| Stock Linux `wgpu-native` `v29.0.1.1` (`libwgpu_native.so`) | `9.33 MB` raw `x86_64` (`7.68 MB` stripped; `2.30 MB` raw `xz -9`) / `9.50 MB` raw `arm64` (`7.02 MB` stripped) | `<= 5 MB` total app | **Unmet (blocker)**: stock `libwgpu_native.so` alone exceeds the `5 MB` ceiling |
| Minimized custom `wgpu-native` `v29.0.1.1` (`vulkan,wgsl`, `opt-level=z`, fat LTO, `panic=abort`, `arm64`) | `2.46 MB` stripped (`0.93 MB` `xz -9`, `1.10 MB` `zstd -19`) | `<= 5 MB` total app | **Tight (~49% of budget)**: viable only as a temporary bring-up bridge |
| Direct minimal Linux Vulkan 1.1 prototype (`arm64`, Blood `v0.0.23` C23 Vulkan core + `60.3 KB` offline SPIR-V; 7 unresolved Android surface/text hooks) | `0.126 MB` stripped (`0.041 MB` `xz -9`) + `0.120 MB` Linux shell/text | `<= 5 MB` total app | **Size probe feasible (preferred Linux direction)**: conditional on Phase 3 desktop WSI, readback, `VkFence`, text, memory, and startup validation |
| Stripped macOS Metal host and QuickJS React spikes | the first window demo (since removed): `0.71 MB` stripped (`--opt=z --lto=full`, `0.91 MB` `--release`); `breact.js.spike.main`: `1.83 MB` stripped (`--opt s --lto full`, `2.00 MB` packaged with React 19.3.1 `.brbc` bytecode) | `<= 5 MB` total app | **Within probe budget** (headroom remains for Blood layout and style packages) |
| Zero-import Wasm text probe (`pkg/web_text_probe`) & `pkg/ui/web` baseline | `pkg/web_text_probe`: `84.9 KB` raw / `38.2 KB` gzipped (`0` Wasm imports); `pkg/ui/web` baseline: `726 KB` raw / `267 KB` gzipped | `< 1 MB` raw Wasm | **Within probe budget** (pre-reconciler and full layout) |
| Cold startup (`p50`) & 120 FPS end-to-end app | Spike binaries measured on macOS arm64: the first window demo (since removed) `28.4 ms` median headless (`N = 10`, `158.0 ms` visible 2x Retina); `breact.js.spike.main` React 19.3.1 bytecode `27.99 ms` wall `p50` / `21.36 ms` in-process `p50` headless (`N = 35`) | `< 30 ms` `p50` / `120 FPS` | **Spike measured; release benchmark pending**: `>= 100`-run startup and 120 FPS full-app checks move to Phase 3+ |

See [docs/architecture/phase0-feasibility.md](docs/architecture/phase0-feasibility.md), [docs/architecture/phase0-windowhost-spike.md](docs/architecture/phase0-windowhost-spike.md), [docs/architecture/phase0-wasm-text-spike.md](docs/architecture/phase0-wasm-text-spike.md), and [docs/architecture/phase0-quickjs-spike.md](docs/architecture/phase0-quickjs-spike.md) for exact sample counts, ranges, and limiters.

## Architecture status

- **React reconciler** — The TypeScript package encodes [structural changes, typed properties, styles, accessibility updates, event operations, text and edit state](packages/reconciler/src/commit-frames.ts) and [measurement and presentation controls](packages/reconciler/src/control-frames.ts) for Wire V1. [Separate dependency trees](packages/reconciler/adapters/) let contributors load React 18.3 and 19.3 with their matching reconcilers in one Node process. The adapter implementations are still planned. The [bridge](packages/reconciler/src/root-bridge.ts) already runs with both React versions in QuickJS, on a [native lane](docs/architecture/scheduler-boundary.md#two-threads) without layout or drawing.
- **Tailwind & style pipeline (`packages/tailwind`, `pkg/style`):** [Class names become values of the style contract](packages/tailwind/README.md) at build time. [`packages/cli`](packages/cli/README.md) finds them in TSX files, and [`packages/core`](packages/core/src) follows states such as `hover:` and `md:`. Still planned are compact integer style tables and a cached Blood runtime evaluator for dynamic classes.
- **Blood core (`pkg/core`, `pkg/web_text_probe`, in progress):** Retained UI tree, custom CSS Flexbox and CSS Grid layout engine (`pkg/layout`), O(1) arithmetic plus sparse/paged virtualization (avoiding dense Fenwick memory overhead on million-row tables), SVG/image pipeline (`pkg/svg`, `pkg/image`), spring animations, hit testing, and accessibility projection.
- **Desktop runtime (`pkg/host`, `pkg/js`, `pkg/js/spike`, Phase 0 spikes landed; full runtime in progress):** Embedded QuickJS-ng (`v0.19.0`) on a dedicated JavaScript thread that shares a [locked lane](docs/architecture/scheduler-boundary.md#two-threads) with a native Blood UI/GPU thread (Metal on macOS, direct minimal Vulkan 1.1 target on Linux, Direct3D 12 on Windows with `BLOOD_UI_FORCE_WARP=1` CI support), plus multi-window management, native menus, dialogs, clipboard, and notifications. The runnable spike binary `breact.js.spike.main` already builds and runs today; WebView-free auditing ([scripts/audit-no-webview.sh](scripts/audit-no-webview.sh)), size auditing ([benchmarks/harness/run-size-audit.sh](benchmarks/harness/run-size-audit.sh)), and startup benchmarking ([benchmarks/harness/run-startup.mjs](benchmarks/harness/run-startup.mjs)) run their self-tests in CI on Ubuntu and macOS.
- **Web runtime (`pkg/web_text_probe` landed; `packages/web` planned):** Compiles Blood core to freestanding `wasm32-unknown-unknown`, renders the 12-plane GPU snapshot through WebGPU with planned WebGL2 and Canvas 2D fallback tiers, and bridges real browser font metrics and DOM accessibility/IME.
- **CLI and dev tooling (`packages/cli`, in progress; `packages/devtools`, planned):** `blood-react build` [makes one file for QuickJS](packages/cli/README.md) from an app in TSX with Tailwind classes, such as the [first app](demos/first-app/README.md). Planned: project scaffolding, hot module replacement, DevTools inspector, profiler, and cross-platform packaging.

## Prerequisites

### Core prerequisites (workspace checks, VM tests, TypeScript/harness tooling)

- Blood `0.0.23` (`blood --version`; pinned in `workspace.blood`)
- Clang `16+` (for native `blood test` and `blood build`; pure-Blood packages support `blood test --engine vm pkg/core/` without Clang, while native FFI and host packages require native execution)
- Node.js `22+` (for TypeScript packages, benchmark harness, and browser tests)
- `wasm-ld` from `lld`, in the version of Clang (for `check-wasm.mjs` and the `--wasm` options)
- Python `3.9+` (for cycle-safe size auditing and synthetic PE self-tests)

### Platform native UI build dependencies

- **macOS:** Xcode Command Line Tools `16.3+` (Metal, AppKit, CoreText, QuartzCore)
- **Linux:** Clang `19+`, `lld`, Vulkan ICD / headers (`libvulkan-dev`, Mesa Lavapipe for headless CI), Wayland (`libwayland-dev`), XCB (`libxcb1-dev`, `libxcb-randr0-dev`), `libxkbcommon-dev`, FreeType (`libfreetype-dev`), HarfBuzz (`libharfbuzz-dev`), and Fontconfig (`libfontconfig-dev`)
- **Windows (`x86_64`, experimental in Blood `0.x`):** Clang `16+` (`clang.exe` + `lld-link.exe`), Visual Studio Build Tools (C++ desktop workload / MSVC), Windows 10/11 SDK (`d3d12.lib`, `dxgi.lib`, `dwrite.lib`, `dcomp.lib`), and Direct3D 12 runtime (or WARP via `BLOOD_UI_FORCE_WARP=1` on headless runners)

## Quick verify

```sh
blood check
blood lint
blood test
blood test --engine vm pkg/core/ pkg/wire/ pkg/tree_check/ pkg/style/ pkg/layout/ pkg/layout_check/ pkg/text/ pkg/text_check/ pkg/scene/ pkg/view_check/
node scripts/gen-wire-constants.mjs --check
node scripts/gen-style-contract.mjs --check
node --test scripts/style-contract.test.mjs
node scripts/verify-wire-vectors.mjs
node scripts/verify-wire-vectors.mjs --blood
node scripts/compare-tree.mjs
node scripts/compare-scheduler.mjs
node scripts/compare-lane.mjs
node scripts/compare-layout.mjs
node --test scripts/layout-pages.test.mjs
node scripts/compare-text.mjs
node scripts/compare-field.mjs
node scripts/compare-paint.mjs
node scripts/compare-scene.mjs
node scripts/check-wasm.mjs
```

Use Node 22 with Corepack to compare TypeScript commits and control frames with the committed Wire V1 examples. The package pins pnpm and TypeScript. Its test command also type-checks [example callers](packages/reconciler/test/consumer.ts) without emitting test code.

```sh
(
  cd packages/reconciler &&
  corepack pnpm install --frozen-lockfile --ignore-scripts &&
  corepack pnpm test
)
```

`encodeCommitFrames` takes a commit identity and an ordered array of `CreateNode`, `InsertBefore`, `MoveBefore`, `RemoveChild`, `DeleteSubtree`, `SetHidden`, `SetProps`, `SetStyle`, `SetA11y`, `SetEventMask`, `EventAck`, `SetText` or `SetEditState` operations. It returns independent byte buffers in transmission order, including one frame for an empty commit. Leave out `flags` or pass a literal `0`. TypeScript rejects `FRAME_KIND_COMMIT` there because it is typed as `number`. An operation can span multiple frames. A frame can end inside a UTF-8 sequence, so reassemble the payload before decoding it. Tree validation and transport are separate steps.

Use a node ID for `SetEventMask` and a node ID or `null` (root) for `EventAck`. The four masks and `event_bit` accept values from 0 through 65,535. Pass `event_seq` as a positive 64-bit `bigint` and `prevented` as a boolean. Encoding an acknowledgment does not dispatch an event or confirm that the receiver is waiting for it.

For `SetProps`, supply a node ID, `mode_flags` (`PROPS_MODE_PATCH` or `PROPS_MODE_REPLACE_ALL`) and up to 1,024 ordered `PropEntry` objects in `entries`. Each entry needs a nonempty string key. Use `String`, `Int64`, `Float64` or `Bool` with a matching value. Pass signed 64-bit integers as `bigint`. Omit the value for `Null` (store null) and `Remove` (delete the key). The encoder preserves duplicate keys in order. Keys and string values share the UTF-8 limits below.

For `SetA11y`, supply a node ID, `a11y_flags`, `role`, `state_flags`, `present_mask` and `clear_mask`. Use `A11Y_FIELD_*` bits to select fields to set or clear. Leave a bit out of both masks to keep that field unchanged. A bit cannot appear in both masks. Always supply the numeric role and state fields. Include strings (`label`, `value`, `description`) and relations (`labelled_by`, `described_by`, `controls`, `active_descendant`) only when their bits are present. A relation takes a node ID or `null`. To remove all accessibility information, use `A11Y_OP_CLEAR_ALL` with zero role, state and masks and omit all strings and relations.

For `SetStyle`, supply a node ID, `style_flags`, `style_table_version`, `style_table_id` and an ordered array of up to 512 overrides. Set both table fields to zero unless you pass `STYLE_FLAG_APPLY_TABLE`. With that flag, a zero table ID clears the binding. Use `STYLE_FLAG_CLEAR_OVERRIDES` to clear previous overrides. Each `StyleOverride` takes a `prop_id` from 1 through 60 and a `kind` of `Unset`, `MilliPx`, `PercentMilli`, `Enum`, `ColorRGBA8`, `Float64`, `Int32` or `String`. Omit `value` for `Unset`. For `ColorRGBA8`, pass four integer channels in RGBA order, each from 0 through 255.

For `SetText`, supply a node ID, a string, `text_flags` and `ack_edit_rev`. Use `0n` for the revision unless `SET_TEXT_FLAG_HAS_ACK_EDIT_REV` is set. The encoder preserves leading U+FEFF and rejects unpaired surrogates. The limits are 4,194,304 UTF-8 bytes per string and 16,761,856 payload bytes per commit, including operation records.

For `SetEditState`, pass the acknowledged edit revision as an unsigned 64-bit `bigint` (zero is valid). Supply the selection anchor and focus in both UTF-8 bytes and UTF-16 code units. The encoder preserves their order, including backward selections. It checks field ranges and flags without consulting live text or applying the edit.

To check React dependency isolation with Node 22, install each version from its own lockfile. The isolation test loads both versions together. The callback order test renders small trees with each version on an in-memory host and checks when React creates, places, updates and removes host nodes. It does not use the Blood React renderer.

```sh
(
  set -e
  cd packages/reconciler/adapters
  (cd react18 && corepack pnpm install --frozen-lockfile --ignore-scripts)
  (cd react19 && corepack pnpm install --frozen-lockfile --ignore-scripts)
  NODE_ENV=development node --test isolation.test.mjs
  NODE_ENV=production node --test isolation.test.mjs
  NODE_ENV=development node --test callback-order.test.mjs
  NODE_ENV=production node --test callback-order.test.mjs
)
```

Hygiene, no-webview, and benchmark harness self-tests (portable across macOS and Linux):

```sh
bash scripts/hygiene-check.sh
bash scripts/audit-no-webview.sh --self-test
bash benchmarks/harness/run-size-audit.sh --self-test
node benchmarks/harness/run-startup.mjs --self-test
node benchmarks/harness/run-startup.mjs --runs 10 -- node -e "process.exit(0)"
```

## Documentation

- [Wire Protocol V1 Canonical Specification](docs/architecture/wire-v1-spec.md)
- [Style Value Contract](docs/architecture/style-contract.md)
- [Layout Engine](docs/architecture/layout-engine.md)
- [Text Engine](docs/architecture/text-engine.md)
- [Text on the Mac](docs/architecture/coretext.md)
- [The Window on the Mac](docs/architecture/mac-window.md)
- [Tailwind utilities](docs/compatibility/tailwind-utilities.md)
- [Pre-Lock Architecture Research](docs/architecture/research.md)
- [Phase 0 Feasibility Decision (Linux GPU & Windows WARP)](docs/architecture/phase0-feasibility.md)
- [Phase 0 WindowHost Capability & Resource-Lifetime Spike](docs/architecture/phase0-windowhost-spike.md)
- [Phase 0 Zero-Import Wasm Text Measurement Spike](docs/architecture/phase0-wasm-text-spike.md)
- [Phase 0 QuickJS-ng & React 18.3/19.3 Spike](docs/architecture/phase0-quickjs-spike.md)
- [Browser, CSS/Tailwind, React, and Desktop Compatibility Matrix](docs/compatibility/browser-and-platform-limits.md)
- [Benchmark Harness Contract](benchmarks/harness/README.md)
- [Third-Party Notices](THIRD-PARTY-NOTICES.md)

## License

MIT. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
