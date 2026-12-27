# Blood React — Pre-Lock Architecture Research Report

**Phase:** Phase 0 (Pre-Lock Feasibility & Architecture Research)  
**Pinned Toolchain Baseline:** Blood `v0.0.23` (`anomalyco/blood`, tag `v0.0.23`)  
**Status:** Evidence-backed pre-lock analysis. No claims here describe shipped Blood React features; all Blood `v0.0.23` behaviors were verified directly against the upstream `v0.0.23` source tree and package signatures.

---

## 1. Blood `v0.0.23` Platform Stack Audit

Blood `v0.0.23` already ships a substantial native UI and media stack under `pkg/`. Understanding what `v0.0.23` actually provides — and where its real limits sit — determines what Blood React should wrap versus build in-repo.

### 1.1 Package Capability Matrix (`anomalyco/blood` `v0.0.23`)

| Package | Role in `v0.0.23` | Key Verified Capabilities | Key Verified Limits / Gaps for Blood React |
| --- | --- | --- | --- |
| `pkg/ui` | Retained UI engine, GPU scene encoding, native desktop hosts (`mac/`, `linux/`, `win/`) | `ui.Scene`, `ui.View`, `ui.Window`, `ui.Style`, `ui.kit` widgets, spring motion (`ui.motion`), a11y (`ui.a11y`), 5 GPU instance types (`QuadInst` 80 B, `TriInst`, `GlyphInst` 32 B, `StrokeInst` 64 B, `ImageInst` 64 B) + `ClipRect` table | `LayoutOptions` (`wrap`, `aspect`, `sticky`, `positioned`) is interned but **unread** by `pkg/ui/slab/layout.blood`; Linux `gpu_fence` returns `0`; desktop apps receive left-click only; `v.canvas` caps at 256 strokes / 128 tris (`v.tris` needed for meshes); `frost` is macOS-only (max 8 nodes) |
| `pkg/ui/web` | Freestanding `wasm32` browser adapter + JS host (`js/`) | Zero-import `Surface`, 128-byte (32-word) `FrameHeader`, growable 12-plane frame snapshot, UTF-16/UTF-8 DOM editor bridge (`editor.js`), WebGPU + Canvas 2D renderer (`render.js`) | Hardcodes `ui.OutlineText {}` in `surface.blood` (lines 522, 599) instead of real browser font metrics; no WebGL2 fallback tier in `render.js` (only WebGPU and Canvas 2D) |
| `pkg/ui/desktop` | Optional desktop OS integration (`Host`, `CredentialHost`) | Native file dialogs, dock badges, URL open, file-manager reveal, notifications, file/PNG clipboard, macOS Keychain (`keychain_darwin.m`) | Linux links `desktop_stub.c` (all calls return `Unsupported`); Windows (`desktop_win.c`) returns `Unsupported` for dock badges, notifications, and stored credentials |
| `pkg/ui/app` | Multi-window application runner (`ui.app.Runner`) | Manages `Standard`, `FloatingPanel`, and `OverlayHud` windows, idle/active polling (`DEFAULT_IDLE_WAIT_MS = 60_000`, `ACTIVE_WAIT_MS = 16`, `DEGRADED_FD_WAIT_MS = 4`), `PER_WINDOW_EVENT_CAP = 64` | Bound to `UI_MAX_WINDOWS = 16` per process in `ui_host_abi.h`; native multi-window menu/panel semantics vary across macOS, Wayland/X11, and Win32 |
| `pkg/gpu` | Pure-Blood, zero-FFI GPU resource/fence primitives | `RowLayout`, `LeaseTracker` (epoch/gen/serial fences), `FrameRing`, BLAKE3 `CacheKey` + `LruIndex`, typestate `service Gpu`, `Gpu.Sim` test layer; `@budget(max_heap_allocs: 0)` on core hot paths | Standalone package with no in-repo `pkg/ui` consumer yet; backend hardware drivers remain outside `pkg/gpu` |
| `pkg/svg` | Pure-Blood, zero-FFI SVG 1.1 parser & analytic AA RGBA8 rasterizer | Full path `d`, basic shapes, transforms, 148 CSS3 colors + `currentColor`, `<linearGradient>`, stroke caps/joins, `<defs>`/`<use>` with cycle/depth guards & strict work budgets | No `<radialGradient>`, `stroke-dasharray`, `<style>` stylesheets, `<clipPath>`, `<mask>`, `<filter>`, blend modes, or `<text>` |
| `pkg/image` | Pure-Blood, zero-FFI image codecs & processing | Decode/encode PNG, JPEG, GIF (including animated reader), WebP (VP8/VP8L), BMP, QOI, PPM; SIMD Lanczos3 `resize`, Pillow-parity `resample`, `image.diff`, BLAKE3 `LodCache`, C/Wasm ABI (`pkg/image/cabi`) | Bounded working-set caps (256 MiB per raster/inflate stream); no EXIF orientation or ICC color profile transforms |

### 1.2 Public `ui.WindowHost` ABI (`pkg/ui/host/abi.blood`, `pkg/ui/ui_host_abi.h`)

`ui.WindowHost` exposes a single cross-platform C ABI of **59 `blood_ui_*` functions** shared across macOS (`mac/*.m`), Linux (`linux/*.c`), and Windows (`win/*.c`), backed by an ABA-safe handle table (`UI_MAX_WINDOWS = 16`) and a 15-bit `ui.Capabilities` mask (`CAP_MAC_ALL = 0x7FFF`):

- **Window & Surface Lifecycle:** `open` (`SurfaceMode`: `Standard`, `FloatingPanel`, `OverlayHud`, `Headless`), `adopt`, `close`, `set_visible`, `set_title`, `set_logical_size`, `set_min_size`, `set_window_level`, `set_cursor`, `set_overlay_hits` (capped at `16,384` rects), `toggle_fullscreen`, `set_ui_scale` (`750..1600` milli-units), `display_at_pointer`, `window_display`.
- **Event Loop & Live Resize:** `poll`, `poll_live` (with C callback `blood_ui_live_relayout_cb` for smooth resize redraws), `wait`, `post_event`, `register_hotkey` / `unregister_hotkey`.
- **Frame Submission & GPU Resources:** `present_frame` (accepting typed slices of `QuadInst`, `TriInst`, `IconRun`, `TextRun`, `text_bytes`, `StrokeInst`, `ImageInst`, `ClipRect`, plus `PRESENT_OFFSCREEN` / `PRESENT_SYNC_TX` flags), `gpu_fence`, `image`, `release_image`, `screenshot`, `read_pixels`.
- **Text & Clipboard:** `font`, `measure_text`, `font_metrics`, `field_offsets`, `clipboard_read`, `clipboard_write`.

### 1.3 Verified `v0.0.23` Limits That Directly Shape Blood React's Architecture

1. **Unread `ui.LayoutOptions` (`pkg/ui/layers.blood` vs `pkg/ui/slab/layout.blood`):**  
   `pkg/ui/layers.blood` (lines 1167–1310) defines `ui.LayoutOptions` (`min_w`, `max_w`, `min_h`, `max_h`, `aspect_num`/`aspect_den`, `wrap: LayoutWrap`, `sticky: LayoutSticky`, `positioned: bool`) and an interning `LayoutOptionsTable`. However, `pkg/ui/slab/layout.blood` and `pkg/ui/view.blood` contain **zero references** to `LayoutOptions`, `LayoutWrap`, `aspect_num`, or `positioned`.  
   **Architectural consequence:** Blood React cannot rely on `pkg/ui`'s built-in box layout for Tailwind/CSS semantics. Blood React must implement a dedicated CSS Flexbox + CSS Grid + flow/wrap/absolute/sticky/aspect-ratio layout engine in `pkg/layout` and emit resolved geometry to the GPU/Web snapshot layer.

2. **Linux `blood_ui_gpu_fence` Returns `0` (`pkg/ui/linux/shell_linux.c`):**  
   In `pkg/ui/linux/shell_linux.c` (lines 2274 and 2663), `blood_ui_gpu_fence` is explicitly stubbed to return `0u` (`// This backend has no external texture leases`). Additionally, Linux disables AT-SPI by default (`UI_LINUX_A11Y_ENABLED = 0`), omits Wayland `text-input-v3` IME bindings, lacks horizontal scrolling, and renders non-antialiased triangle edges (`pkg/ui/linux/AGENTS.md`, `pkg/ui/README.md`).  
   **Architectural consequence:** Blood React's Linux desktop host must not depend on `blood_ui_gpu_fence` for external texture synchronization until a native Vulkan host supplies real `VkFence` tracking, and accessibility/IME parity on Linux must be planned as explicit host deliverables rather than assumed inherited from `pkg/ui`.

3. **Web `ui.OutlineText {}` Hardcoding (`pkg/ui/web/surface.blood`):**  
   `pkg/ui/web/surface.blood` (lines 522 and 599) drives `ui.Scene` with `ui.OutlineText {}` (a fixed mathematical approximation) rather than measuring actual browser fonts.  
   **Architectural consequence:** For accurate proportional typography, wrapping, and caret geometry on the web, Blood React's `packages/web` runtime must provide a cached font-measurement bridge (Canvas `measureText` / HarfBuzz-in-Wasm or metric table sync) back into `pkg/layout` instead of relying on `OutlineText`.

4. **Dense Fenwick Virtualization Memory Overhead (`pkg/ui/slab/fenwick.blood`):**  
   `pkg/ui/slab/fenwick.blood` allocates `each: Vec<i64>` and `sum: Vec<i64>` across the full item capacity (`16 * cap` bytes). At 1,000,000 rows, a dense Fenwick tree consumes **16.0 MB** solely for height bookkeeping — nearly exhausting Blood React's `< 20 MB` idle memory target before rendering a single cell.  
   **Architectural consequence:** Blood React replaces Fenwick-only virtualization with **O(1) closed-form arithmetic** for uniform-height lists/grids plus **sparse/paged prefix sums** (default row height + sparse measured-height overrides grouped by page) for variable-height content, keeping 1M-row metadata well under 100 KB for uniform or mostly-uniform datasets.

---

## 2. Competitor Landscape & Adoption Analysis

| Framework | Rendering & UI Architecture | Why Developers Adopt It | Structural Bottlenecks |
| --- | --- | --- | --- |
| **Electron** | Bundled Chromium + Node.js (multi-process: main + renderer + GPU) | 100% Web/CSS/React/DevTools compatibility; massive npm ecosystem; predictable cross-OS rendering | 150–300+ MB packaged apps; 150–400+ MB idle memory; 300–1000+ ms cold start; DOM layout/GC pauses on dense 120 FPS editors/grids |
| **Tauri (v2)** | Rust native host + OS system WebView (`WKWebView` / `WebKitGTK` / `WebView2`) | Small 3–10 MB installers; familiar web frontend; safe Rust backend | Cross-OS engine fragmentation (Safari vs WebKitGTK vs Edge Chromium); WebView process still consumes 60–150+ MB RAM; async IPC marshaling overhead on high-frequency data grids/canvases; Linux WebKitGTK DMA-BUF/rendering quirks |
| **React Native (New Arch)** | React reconciler -> C++ Fabric Shadow Tree (Yoga Flexbox) -> native OS widgets + Hermes/JSC | Standard React DX; authentic native OS widgets; dominant mobile ecosystem | Desktop (macOS/Windows/Linux) remains secondary with uneven platform parity; Yoga lacks CSS Grid; C++ JSI/Fabric bridge complexity; styling diverges across OS native controls |
| **Flutter** | Dart AOT -> Impeller (Metal/Vulkan) / Skia custom GPU engine + retained Element/RenderObject tree | Consistent 60/120 FPS rendering across mobile and desktop; hot reload; rich widget catalog | Requires Dart (locks out React/TypeScript/Tailwind teams and npm libraries); larger engine binary (~15–25 MB); web target suffers heavy Wasm/CanvasKit download and non-native DOM/a11y friction |
| **GPUI (Zed)** | Rust hybrid immediate/retained UI -> custom Metal/Vulkan/Blade/D3D GPU pipelines + Taffy layout | Ultra-low latency (< 1 ms frame times, 120 FPS); tiny memory footprint; desktop-grade text & editor performance | Rust-only UI authoring with steep entity/borrow-checker complexity; no React/TS/Tailwind ecosystem; web support is not first-class |
| **GPUIX / GPUI Component Ecosystems** | Community widget/theme libraries layered over GPUI | Accelerates GPUI app development with prebuilt desktop controls | Inherits GPUI's Rust-only authoring barrier and lack of React/web reach |
| **WebGPUI / `gpui_web`** | Experimental Rust-to-Wasm + WebGPU ports of GPUI | Promises GPUI-style GPU rendering inside browsers | Early/experimental maturity; Rust Wasm + font shaping + `wgpu` browser bindings inflate bundle size (> 2–5 MB) and face browser text/IME/a11y parity gaps |

### Blood React Positioning

Blood React targets the unserved intersection of **React + TypeScript + Tailwind ergonomics** and **GPUI-class native GPU performance** across desktop and browser:
- **No Chromium, Electron, or OS WebView** on desktop (audited by standalone [scripts/audit-no-webview.sh](../../scripts/audit-no-webview.sh), ready to wire into desktop packaging CI once runnable desktop binaries exist).
- **One retained Blood core (`pkg/*`)** owning layout, cached style evaluation, sparse/paged virtualization, hit testing, spring animations, SVG/image decoding, and a11y projection — compiled natively for desktop and to freestanding `wasm32-unknown-unknown` for browsers.
- **Zero-rewrite React authoring** via standard React hooks, Context, Suspense/Transitions, and a build-time Tailwind compiler.

---

## 3. React Custom Renderer & Desktop JS Runtime Strategy

### 3.1 React 18.3 (`react-reconciler@0.29.2`) & React 19.3 (`react-reconciler@0.34.0`)

Verified npm peer dependencies:
- `react-reconciler@0.29.2` -> `peerDependencies: { "react": "^18.3.1" }`
- `react-reconciler@0.34.0` -> `peerDependencies: { "react": "^19.3.0" }`

Key host-config differences between `0.29.2` and `0.34.0` that `packages/reconciler` must isolate behind a thin version-adapter layer:
- **Priority & Transition hooks:** `0.34.0` replaces legacy `getCurrentEventPriority` usage with `resolveUpdatePriority`, `getCurrentUpdatePriority`, `setCurrentUpdatePriority`, `NotPendingTransition`, and `HostTransitionContext`.
- **Commit & Preload lifecycle:** `0.34.0` adds `maySuspendCommit`, `preloadInstance`, `startSuspendingCommit`, `suspendInstance`, `waitForCommitToBeReady`, and `resetFormInstance`.
- **Refs & Cleanup:** React 19 passes `ref` as a regular prop (removing `forwardRef` boilerplate) and supports returning cleanup functions from ref callbacks.
- **Single wire protocol:** Both adapter builds serialize mutations into the exact same binary command stream (`PROTOCOL_VERSION = 1` in `pkg/core`), flushed **once per React commit** (`resetAfterCommit`) over a single FFI/Wasm call. No per-node host calls occur during render or commit.

### 3.2 Desktop Embedded JS Engine Comparison

| Runtime | Footprint (Installed Binary) | Base Idle Memory | Cold VM Boot | Platform & Legal/Security Fit | Verdict |
| --- | --- | --- | --- | --- | --- |
| **QuickJS-ng (`v0.19.0`)** | **~0.6–0.9 MB** stripped static C lib | **~1–2 MB** | **< 1 ms** | MIT license; pure C11; no JIT W^X / macOS Hardened Runtime entitlements; identical build on macOS/Linux/Windows; ES2023+ | **Primary default (Phase 1–2)** |
| **JavaScriptCore (JSC)** | 0 MB on macOS (system framework); **15–25 MB** + ICU on Windows; pulls WebKitGTK stack on Linux | ~8–15 MB | ~5–15 ms | Great on macOS only; violates Linux no-webview/size policy and blows Windows `<= 5 MB` budget | Rejected as cross-platform default |
| **Hermes** | ~2.5–4.0 MB (+ C++ runtime / ICU options) | ~3–6 MB | ~2–5 ms | Bytecode AOT; heavier CMake/C++ build and partial ES spec edges vs QuickJS-ng | Optional future Tier-2 engine if JS-bound profiles require bytecode AOT |
| **V8** | **20–40 MB** (+ ICU data) | **15–35 MB** | ~15–40 ms | Peak JIT speed, but immediately breaches both `<= 5 MB` package and `< 20 MB` idle RAM targets | Disqualified |

### 3.3 Threading Model (Desktop vs Web)

- **Desktop:** QuickJS-ng runs on a **dedicated JS worker thread**, isolated from the native UI/GPU main thread. React reconciles and flushes compact binary mutation buffers into a ring/command channel and signals the Blood host wake fd (`Shell.fd` / `post_event`). All layout, text shaping, hit testing, scrolling, spring physics, and 120 FPS GPU frame presentation run on the native Blood side — so scroll, hover, and animations never stall on JS garbage collection or React renders.
- **Web:** JS and freestanding Blood `wasm32` share the browser main thread (with zero-copy linear-memory command buffer writes) to avoid `SharedArrayBuffer` / COOP+COEP deployment restrictions, while still batching all DOM/Canvas/WebGPU updates to `requestAnimationFrame`.

### 3.4 Style Compilation Architecture (Tailwind)

Instead of parsing Tailwind class strings on every frame in Blood:
1. **TypeScript build-time compiler (`packages/tailwind`):** Scans JSX/TSX static `className` literals at build time, resolves Tailwind tokens/variants into compact integer style-token IDs and pre-indexed static style tables embedded in the bundle.
2. **Cached Blood runtime evaluator (`pkg/style`):** Resolves dynamic/conditional class lists and responsive/theme/state (`hover:`, `active:`, `focus:`, `dark:`) variants with an interned style cache in Blood so steady-state frames perform zero string parsing.

---

## 4. GPU Backend Comparison

| Target | Primary Backend | Shader Pipeline | Extra Runtime Lib Size | Text Pipeline | Headless CI Verification |
| --- | --- | --- | --- | --- | --- |
| **macOS** | Metal (`metal_mac.m`) | Offline `.metallib` (0 ms runtime compile) | **0 B** (OS framework) | CoreText glyph atlas | Native Metal on Apple Silicon runners |
| **Windows** | Direct3D 12 (`d3d12_win.c`) | Offline signed DXIL SM 6.0 (`shaders_dxil.inc`, 0 ms compile) | **0 B** (OS `d3d12.dll` / `dxgi.dll`) | DirectWrite R8 grayscale atlas | `BLOOD_UI_FORCE_WARP=1` (`d3d10warp.dll` on `windows-latest`) |
| **Linux (Stock `pkg/ui`)** | `wgpu-native` v29 (Vulkan) | Runtime WGSL -> SPIR-V via embedded `naga` | **9.33–9.50 MB** raw (`libwgpu_native.so`) | HarfBuzz + FreeType + Fontconfig | Mesa Lavapipe (`mesa-vulkan-drivers`) |
| **Linux (Recommended)** | Direct Vulkan 1.1 (`dlopen("libvulkan.so.1")`) | Offline SPIR-V (`shaders*_spv.h`; zero WGSL/Naga parsing; driver pipeline compile cached via `VkPipelineCache`) | **0.126 MB** core / ~0.20–0.28 MB full desktop (see `phase0-feasibility.md`) | HarfBuzz + FreeType + Fontconfig | Mesa Lavapipe (`VK_ICD_FILENAMES`) |
| **Browser** | WebGPU -> WebGL2 -> Canvas 2D | WGSL (WebGPU) / GLSL ES 3.0 (WebGL2) / 2D path ops | JS glue only (~15–30 KB gzipped) | Browser Canvas / font metrics bridge | Headless Chromium (Playwright + SwiftShader) |

---

## 5. Summary of Pre-Lock Decisions

1. **Build `pkg/layout` in Blood** for full Flexbox, CSS Grid, wrap, aspect-ratio, and absolute/sticky positioning rather than assuming `pkg/ui`'s unread `LayoutOptions`.
2. **Use O(1) arithmetic + sparse/paged virtualization** rather than `pkg/ui`'s dense Fenwick tree for million-row scalability within `< 20 MB` idle memory.
3. **Adopt QuickJS-ng `v0.19.0` on a dedicated desktop JS thread** with a React 18.3/19.3 dual-adapter reconciler emitting a single commit-batched binary command stream.
4. **Compile Tailwind statically at build time** (TypeScript) paired with a cached Blood runtime evaluator for dynamic variants.
5. **Replace `wgpu-native` on Linux** with a direct minimal Vulkan 1.1 renderer (detailed with real measurements in [phase0-feasibility.md](phase0-feasibility.md)) to make the `<= 5 MB` Linux desktop package target and `< 20 MB` idle memory target achievable.
6. **Add a WebGL2 fallback tier and browser font-metric bridge** on top of Blood's 12-plane Wasm snapshot in `packages/web` so web typography does not diverge on `OutlineText`.
