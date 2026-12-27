# Blood React

> **Status: Early development (Phase 0 feasibility).** Blood React is in pre-lock architecture, feasibility verification, and foundation setup. The runtime packages, React reconciler, CSS/Tailwind compiler, layout engine, and demo applications described below are **planned / in progress** and have not shipped yet.

Cross-platform React application framework powered by the Blood programming language.

The planned architecture lets developers write React, TypeScript, JSX, and Tailwind while Blood runs the native application shell, layout engine, text shaping, hit testing, accessibility tree, and GPU rendering directly on Metal, Vulkan, Direct3D 12, and WebGPU/WebGL2/Canvas 2D without embedding Chromium, Electron, or OS WebViews.

The same React codebase is designed to target a native desktop binary (macOS, Linux, Windows) and a freestanding WebAssembly browser application.

## Performance targets

Engineering targets tracked under our predeclared decimal-MB measurement contract ([benchmarks/harness/README.md](benchmarks/harness/README.md), `1 MB = 1,000,000 bytes`, accounting for all JavaScript runtime code, bundled dynamic libraries, and assets):

| Metric | Engineering Target |
| --- | --- |
| Packaged desktop app | `<= 5 MB` (decimal MB) |
| Idle memory | `< 20 MB` (`phys_footprint` / PSS / Private Working Set; tracked alongside RSS) |
| Cold startup to first frame (`p50`) | `< 30 ms` (`>= 100` randomized runs) |
| Raw WebAssembly runtime | `< 1 MB` (decimal MB) |
| Frame pacing | `120 FPS` on supported hardware |

## Measured feasibility status (Phase 0 probes)

Current baseline measurements taken against Blood `v0.0.23` and candidate native dependencies **before** Blood React's JS runtime, reconciler, or layout engine are integrated:

| Probe / Baseline | Current Measurement | Target Budget | Phase 0 Status |
| --- | --- | --- | --- |
| Native `pkg/ui` macOS counter baseline memory | `~33 MB` `phys_footprint` / `~84 MB` RSS *(before embedded JS runtime)* | `< 20 MB` idle | **Unmet (pre-JS baseline)** — requires GPU pool / atlas / allocator slimming |
| Stock Linux `wgpu-native` `v29.0.1.1` (`libwgpu_native.so`) | `9.33 MB` raw `x86_64` (`7.68 MB` stripped; `2.30 MB` raw `xz -9`) / `9.50 MB` raw `arm64` (`7.02 MB` stripped) | `<= 5 MB` total app | **Unmet (blocker)** — stock `libwgpu_native.so` alone exceeds the `5 MB` ceiling |
| Minimized custom `wgpu-native` `v29.0.1.1` (`vulkan,wgsl`, `opt-level=z`, fat LTO, `panic=abort`, `arm64`) | `2.46 MB` stripped (`0.93 MB` `xz -9`, `1.10 MB` `zstd -19`) | `<= 5 MB` total app | **Tight (~49% of budget)** — viable only as a temporary bring-up bridge |
| Direct minimal Linux Vulkan 1.1 prototype (`arm64`, Blood `v0.0.23` C23 Vulkan core + `60.3 KB` offline SPIR-V; 7 unresolved Android surface/text hooks) | `0.126 MB` stripped (`0.041 MB` `xz -9`) + `0.120 MB` Linux shell/text | `<= 5 MB` total app | **Size probe feasible (selected Linux direction)** — desktop WSI/text/memory/startup still to be proven in Phase 3 |
| Stripped macOS Metal probe | `1.17 MB` stripped | `<= 5 MB` total app | **Within probe budget (pre-JS/reconciler)** |
| `pkg/ui/web` freestanding Wasm baseline | `726 KB` raw / `267 KB` gzipped | `< 1 MB` raw Wasm | **Within probe budget (pre-reconciler/layout)** |
| Cold startup (`p50`) & 120 FPS end-to-end app | Harness ready (`benchmarks/harness/`); no Blood React UI binary yet | `< 30 ms` `p50` / `120 FPS` | **Not yet measured** — blocked on Phase 1 vertical slice |

See [docs/architecture/phase0-feasibility.md](docs/architecture/phase0-feasibility.md) for the full byte-level Linux GPU decision and Windows WARP findings.

## Planned architecture

- **React reconciler (`packages/reconciler`, `packages/core` — planned):** Dual-version adapter supporting React 18.3 (`react-reconciler@0.29.2`) and React 19.3 (`react-reconciler@0.34.0`) that batches tree mutations into a commit-scoped binary command stream (`PROTOCOL_VERSION = 1`).
- **Tailwind & style pipeline (`packages/tailwind`, `pkg/style` — planned):** TypeScript build-time Tailwind compiler that lowers static utility classes into compact integer style tables, paired with a cached Blood runtime evaluator for dynamic classes and interactive/theme variants.
- **Blood core (`pkg/*` — in progress):** Retained UI tree, custom CSS Flexbox and CSS Grid layout engine (`pkg/layout`), **O(1) arithmetic + sparse/paged virtualization** (avoiding dense Fenwick memory overhead on million-row tables), SVG/image pipeline (`pkg/svg`, `pkg/image`), spring animations, hit testing, and accessibility projection.
- **Desktop runtime (`pkg/host`, `pkg/js` — planned):** Embedded **QuickJS-ng (`v0.19.0`) on a dedicated JS worker thread** communicating over a lock-free command buffer with a native Blood UI/GPU thread (Metal on macOS, direct minimal Vulkan 1.1 target on Linux, Direct3D 12 on Windows with `BLOOD_UI_FORCE_WARP=1` CI support), plus multi-window management, native menus, dialogs, clipboard, and notifications. Standalone WebView-free binary auditing is provided in [scripts/audit-no-webview.sh](scripts/audit-no-webview.sh) and ready to be wired into desktop packaging CI once runnable desktop binaries exist.
- **Web runtime (`packages/web` — planned):** Compiles Blood core to freestanding `wasm32-unknown-unknown`, renders the 12-plane GPU snapshot through WebGPU with planned WebGL2 and Canvas 2D fallback tiers, and bridges real browser font metrics and DOM accessibility/IME.
- **CLI and dev tooling (`packages/cli`, `packages/devtools` — planned):** Project scaffolding, JSX/TSX bundling, build-time Tailwind compilation, hot module replacement, DevTools inspector, profiler, and cross-platform packaging.

## Prerequisites

### Core prerequisites (workspace checks, VM tests, TypeScript/harness tooling)

- Blood `0.0.23` (`blood --version`; pinned in `workspace.blood`)
- Clang `16+` (for native `blood test` / `blood build`; `blood test --engine vm` works without Clang)
- Node.js `22+` (for TypeScript packages, benchmark harness, and browser tests)

### Platform native UI build dependencies (required once native desktop hosts build)

- **macOS:** Xcode Command Line Tools `16.3+` (Metal, AppKit, CoreText, QuartzCore)
- **Linux:** Clang `19+`, `lld`, Vulkan ICD / headers (`libvulkan-dev`, Mesa Lavapipe for headless CI), Wayland (`libwayland-dev`), XCB (`libxcb1-dev`, `libxcb-randr0-dev`), `libxkbcommon-dev`, FreeType (`libfreetype-dev`), HarfBuzz (`libharfbuzz-dev`), and Fontconfig (`libfontconfig-dev`)
- **Windows (`x86_64`, experimental in Blood `0.x`):** Clang `16+` (`clang.exe` + `lld-link.exe`), Visual Studio Build Tools (C++ desktop workload / MSVC), Windows 10/11 SDK (`d3d12.lib`, `dxgi.lib`, `dwrite.lib`, `dcomp.lib`), and Direct3D 12 runtime (or WARP via `BLOOD_UI_FORCE_WARP=1` on headless runners)

## Quick verify

```sh
blood check
blood test
blood lint
```

Audit harness & no-webview self-tests:

```sh
./scripts/audit-no-webview.sh --self-test
node benchmarks/harness/run-startup.mjs --runs 10 -- /bin/true
```

## Documentation

- [Pre-Lock Architecture Research](docs/architecture/research.md)
- [Phase 0 Feasibility Decision (Linux GPU & Windows WARP)](docs/architecture/phase0-feasibility.md)
- [Browser, CSS/Tailwind, React, and Desktop Compatibility Matrix](docs/compatibility/browser-and-platform-limits.md)
- [Benchmark Harness Contract](benchmarks/harness/README.md)

## License

MIT. See [LICENSE](LICENSE).
