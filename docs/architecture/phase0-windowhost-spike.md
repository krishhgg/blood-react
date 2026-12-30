# Phase 0 `WindowHost` capability and resource-lifetime spike

This document records the empirical findings from Phase 0 (`T0.2`) for `pkg/host` (`breact.host`) running against Blood `0.0.23` (`pkg/ui` and `pkg/ui/desktop`).

**The code that this page describes is gone.** [Section 8 of the native bridge](native-bridge.md#8-what-stays-of-pkghost-and-the-renderer) says what replaced it. The measurements stay as a record of that time.

## Verdict

An external Blood `0.0.23` package (`pkg/host`) can own `ui.Window` lifecycle and submit custom multi-plane GPU frames and accessibility updates directly through `ui.WindowHost.present_frame` and `ui.WindowHost.a11y_update` without importing or calling `ui.Scene`, `ui.View`, `ui.Window.flush`, `Window.core.fb`, or `Window.a11y_*`.

All `pkg/ui` imports stay strictly inside `pkg/host`. `pkg/core` has zero `pkg/ui` dependencies.

Key architectural constraints discovered during the spike:

1. **Multi-plane draw bands work directly via `present_frame`.** Headless Metal pixel readback and `image.diff` confirm that a band-1 semi-transparent quad blends over band-0 text without band-0 text bleeding through, band-1 text renders above the band-1 quad, and uploaded RGBA textures honor rounded `ClipRect` corner arcs. Overlap depth beyond `255` must fail explicitly (`Error.BandOverflow`) because the wire format encodes draw bands in 8 bits (`0..=255`).
2. **GPU fence semantics differ across all three desktop hosts.** macOS Metal and Windows D3D12 implement real completion fences, while Linux `shell_linux.c:2274` returns `0` unconditionally. `breact.host.ResourceRetirer` checks platform and `CAP_EXTERNAL_TEX` to distinguish unsupported `0` returns from completed `0` returns, holding Linux retirements across a 3-frame conservative ring window.
3. **`ui.WindowHost` is not `shareable`.** Blood's concurrency checker rejects calling `ui.WindowHost.post_event` inside `fork {}` tasks even though the C symbol `blood_ui_post_event` is mutex-protected across macOS, Linux, and Windows. Binding `blood_ui_post_event` in a single-function `shareable extern service EventWake` lets worker tasks wake `Window.poll` cross-thread with 12 us median latency headless and 124 us median latency on visible macOS windows.
4. **Right and middle mouse clicks are not delivered by any Blood `0.0.23` desktop host.** `ui.engine.button_from_mods` already decodes bits 16..17, but macOS, Wayland, X11, and Win32 only emit left-button `EV_DOWN` / `EV_UP` events.
5. **macOS memory baseline exceeds the README `< 20 MB` RSS target for visible Retina windows.** A visible `1280x800` Retina 2x (`2560x1600`) Metal window settles at 47 MB physical footprint (89.7 MiB `ps` RSS, 142 MB transient peak during Metal pipeline init) even with one scene and no JS runtime. A headless `320x200` 1x Metal surface settles at 20 MB physical footprint (18.4 MiB `ps` RSS). Stripped `--opt=z --lto=full` binary size is 0.71 MB (0.91 MB at `--release`).

## Direct `WindowHost` adapter proof

`pkg/host` implements five focused modules under `namespace breact.host`:

- `pkg/host/src/bands.blood`: `BandPlanner` assigns plane-aware draw bands (`quad < tri < image < stroke < icon < glyph` matching `pkg/ui/ui_clips.h`) and strict overlap depths (`band(p) = max over earlier overlapping q`), failing with `Error.BandOverflow { required: 256, limit: 255 }` past band 255 instead of silently saturating.
- `pkg/host/src/frame.blood`: `Frame` and `A11yBatch` build independent GPU instance vectors (`QuadInst`, `TriInst`, `IconRun`, `TextRun`, `StrokeInst`, `ImageInst`, `ClipRect`) and `A11yNode` diffs without touching `Window.core.fb` or `Window.a11y_*`.
- `pkg/host/src/retire.blood`: `ResourceRetirer` and `detect_fence_support` manage upload, replace, and fence-guarded retirement of `ui.ImageId` handles across both real-fence and conservative-ring hosts.
- `pkg/host/src/window.blood`: `Window` wraps `ui.Window` lifecycle (`open`, `open_headless`, `headless`, `close`, `try_close`, `poll`, `poll_live`, `font`, `measure_text`, `upload_image`, `replace_image`, `release_image`, `set_ime_cursor`, `ime_preedit`, `ime_commit`, `screenshot`, `pixel_size`, `read_pixels`) and submits directly to `ui.WindowHost.present_frame` and `ui.WindowHost.a11y_update`. `EventWake` exposes `blood_ui_post_event` as a `shareable extern service`. `replace_image` rejects handles currently pending retirement, and `try_close` / `close` close the native surface before draining `ResourceRetirer` so rejected closes (such as `CLOSE_WRONG_THREAD`) never lose live texture ownership.
- `pkg/host/src/spike.blood`: shared 320x200 interleaved multi-plane scene builder and standalone binary for visible-window runs, wakeup benchmarking, and macOS memory profiling.

### End-to-end rendering verification

The headless Metal test (`host_tests.blood`) renders a 320x200 1x scene built through `BandPlanner` and `Frame`:

1. Band 0 dark slate background quad `(24, 30, 44, 255)`.
2. Band 0 bold bright green text `"MMMMMM"` (`(0, 255, 0, 255)`, 32 pt).
3. Band 1 semi-transparent blue overlay quad (`(20, 90, 240)`, alpha 0.65) covering the right half of the band-0 text.
4. Band 1 bold yellow overlay text `"TOP"` (`(255, 240, 0, 255)`, 24 pt) drawn over the band-1 quad.
5. Band 0 uploaded 48x48 4-quadrant RGBA image (red, green, blue, yellow) clipped by a 16 pt uniform rounded `ClipRect`.

Verification runs two independent checks on the rendered pixels:

- `Window.screenshot` writes a PNG that `image.decode` decodes and `image.diff(..., DiffOptions.within(1))` compares against `bgra_to_rgba(Window.read_pixels(...))`, passing with zero mismatches.
- Exact region assertions verify background RGB, uncovered green band-0 glyphs, blended overlap pixels (green rises above pure overlay-over-background while blue stays dominant and zero unblended green pixels bleed above band 1), bright yellow band-1 glyphs over the blue quad, all four uploaded texture quadrants, and the clipped top-left corner pixel matching dark slate rather than red.

### Visible-window lifecycle verification

`host_tests.blood` includes a visible-window creation, programmatic resize (`320x200` to `480x300` with verified `pixel_size()` growth), `poll_live`, `post_event`, and 2-cycle close/reopen test gated behind `BREACT_RUN_VISIBLE_TESTS=1`.

- Default CI mode (env unset): exercises hostless `Window.headless` initialization and close cleanly without requiring a display server.
- Interactive macOS run (`BREACT_RUN_VISIBLE_TESTS=1 blood test -k "visible window"`): opens real Cocoa `NSWindow` + `CAMetalLayer` surfaces, presents frames, resizes and pumps `poll_live`, verifies backing pixel growth, releases tracked textures, and completes 2 full open/close cycles cleanly.

## Cross-platform capability matrix (Blood `0.0.23` source inspection)

Every cell below is grounded in Blood `v0.0.23` source files under `pkg/ui/{mac,linux,win,desktop,window,host}`.

| Capability / behavior | macOS Metal (`pkg/ui/mac/*`) | Linux wgpu-Vulkan (`pkg/ui/linux/*`) | Windows D3D12 (`pkg/ui/win/*`) |
| --- | --- | --- | --- |
| `blood_ui_capabilities()` mask | All 15 active bits (`UI_CAP_MAC_ALL = 0x7FFF`, `shell_mac.m:6584`) | `UI_CAP_UI_SCALE`, optional `UI_CAP_PANEL_ORIGIN` (X11), optional `UI_CAP_IME` (Wayland `text-input-v3` header); `0` in headless stub (`shell_linux.c:1881-1901`) | 9 bits (`UI_CAP_WIN_ALL`: `TRIS`, `HOTKEYS`, `EXTERNAL_TEX`, `UI_SCALE`, `PANEL_ORIGIN`, `LAYER_OVERLAY`, `SCREEN_SHARE_PRIV`, `A11Y`, `IME`; `ui_win.h:207-217`) |
| Unified 256 draw bands (`0..=255`) | Full (`ui_clips.h` + `metal_mac.m`) | Full (`wgpu_linux.c:1281, 1337` via `ui_clips.h`) | Full (`d3d12_win.c` via `ui_clips.h`) |
| Instance buffer limits | Dynamically grown per ring slot up to `device.maxBufferLength` (`metal_mac.m:2049-2065`) | Quads/tris/strokes grow from 4096; fixed `MAX_GLYPHS=32768`, `MAX_IMAGE_INSTS=1024`, `MAX_IMAGES=256`, `MAX_CLIPS=16384` (`wgpu_linux.c:45-53`) | Fixed caps: `MAX_QUADS=4096`, `MAX_TRIS=4096`, `MAX_STROKES=4096`, `MAX_GLYPHS=32768`, `MAX_IMAGE_INSTS=1024`, `MAX_IMAGES=256`, `MAX_CLIPS=16384` (`d3d12_win.c:43-50`) |
| `TriInst` rendering | Supported (`CAP_TRIS` set) | Rendered in `wgpu_linux.c:1337`, but `UI_CAP_TRIS` is omitted from `blood_ui_capabilities()` (`shell_linux.c:1886`) | Supported (`CAP_TRIS` set) |
| `IconRun` rendering | Native 1024 to 2048 BGRA8 icon atlas (`CAP_ICONS` set) | Lowered to text runs; `UI_CAP_ICONS` unset (`shell_linux.c:1256`) | Lowered to DirectWrite text runs (`shell_win.c:2877-2883`); `UI_CAP_ICONS` unset |
| `QUAD_FROST` / window glass | Full (`CAP_GLASS`, blur passes in `metal_mac.m:5659-5696`) | Unsupported (`CAP_GLASS` unset) | Unsupported (`CAP_GLASS` unset, `ui_win.h:205`) |
| Offscreen group opacity (`PushLayer`) | Absent (no generic intermediate render target pass) | Absent | Absent |
| `blood_ui_gpu_fence` | Real: per-ring `dispatch_group_t gpu_done[3]` + `gpu_serial` (`metal_mac.m:5749-5757`) | Stub: always returns `0u` (`shell_linux.c:2274`) | Real: `ID3D12Fence_GetCompletedValue(g->fence) < token ? token : 0` (`d3d12_win.c:556-560`) |
| Image upload / replace / release GPU safety | 3-slot `image_ring` guarded by `slot_done`; Metal command buffers retain bound `id<MTLTexture>` until completion (`metal_mac.m:455-460, 1870-1927`) | Fresh `WGPUTexture`+`BindGroup` per upload; `drop_image` drops host refs immediately, relying on wgpu-core command-buffer reference retention until `wgpuDevicePoll` (`wgpu_linux.c:55-60, 906-912, 974-1007, 1540, 1944`) | Synchronous queue wait: `upload_rgba_to_tex` and `ui_gpu_release_image` call `wait_gpu_idle` before `COM_RELEASE` (`d3d12_win.c:1765-1774`) |
| Mouse buttons (`EV_DOWN` / `EV_UP`) | Left only (`shell_mac.m:1446, 3144-3221`); right button forwarded to AppKit without `inbox_push` (`shell_mac.m:3248-3256`), middle unhandled | Left only: Wayland checks `button == 0x110u` (`wayland_linux.c:576`); X11 checks `bp->detail == 1` (`x11_linux.c:1352`) | Left only: `WM_LBUTTONDOWN` / `WM_LBUTTONUP` (`shell_win.c:1425-1454`) |
| Horizontal scroll (`EV_SCROLL.a`) | Supported (`scrollingDeltaX` + phase/momentum, `shell_mac.m:3239-3246`) | Missing: Wayland ignores non-vertical axes (`wayland_linux.c:586`); X11 handles only buttons 4 and 5 (`x11_linux.c:1355`) | Supported (`WM_MOUSEHWHEEL`, `shell_win.c:1472-1486`) |
| Keyboard focus (`EV_FOCUS` / `EV_BLUR`) | Supported (`shell_mac.m:2125, 2141, 5100`) | Supported (`wayland_linux.c`, `x11_linux.c`) | Supported (`shell_win.c:1382, 1392, 2545`) |
| IME (`set_ime_cursor`, `ime_preedit`, `ime_commit`) | Full `NSTextInputClient` (`CAP_IME`, `shell_mac.m:4493-4545`) | Wayland `zwp_text_input_v3` only when protocol header is built (`ui_linux.h:39-41`, `wayland_linux.c:754-833`); no X11 XIM/IBus implementation | Full IMM32 (`CAP_IME`, `shell_win.c`) |
| Accessibility (`a11y_update`, `a11y_announce`) | Full NSAccessibility (`CAP_A11Y`, `a11y_mac.m`, `shell_mac.m:4461-4491`) | Disabled (`UI_LINUX_A11Y_ENABLED == 0`, `shell_linux.c:60, 1892-1895`, partial D-Bus code in `a11y_linux.c`) | Full UI Automation (`CAP_A11Y`, `uia_win.c`) |
| `watch_fd` wakeup | Supported (GCD dispatch source) | Supported (`poll`) | Unsupported (returns `0`) |
| `pkg/ui/desktop` integrations | Full: file dialogs, dock badge, `open_url`, `reveal_file`, `UserNotifications`, clipboard files/PNG, Keychain (`desktop_mac.m`) | Stub only (`desktop_stub.c`, `desktop/package.blood:19-22`): every op returns `BLOOD_DESKTOP_ERR_UNSUPPORTED` (no XDG Desktop Portal) | Partial (`desktop_win.c`): file dialogs, `open_url`, `reveal_file`, clipboard files/PNG work; `set_dock_badge`, `notify`, `dismiss_notification`, `poll_notification_click` return `BLOOD_DESKTOP_ERR_UNSUPPORTED` (`desktop_win.c:1341-1389`) |

## Deep-dive audits

### 1. Linux `wgpu_linux.c` texture release completion guarantee

Inspection of `pkg/ui/linux/wgpu_linux.c` answers the exact texture-lifetime question:

- **Mechanism:** `wgpu_linux.c` relies on **wgpu-core internal reference retention**, not explicit Vulkan fence tracking or synchronous queue drains on release.
- **Upload / replace (`wgpu_linux.c:960-1002`):** Every `ui_gpu_upload_image` allocates a brand-new `WGPUTexture`, `WGPUTextureView`, and `WGPUBindGroup`, copies texels via staging buffer(s) and `wgpuQueueSubmit`, then calls `drop_image(&g->images[slot])` on the previous occupant (`wgpuBindGroupRelease`, `wgpuTextureViewRelease`, `wgpuTextureRelease`, `wgpu_linux.c:906-912`).
- **Release (`wgpu_linux.c:1004-1007`):** `ui_gpu_release_image` calls `drop_image` immediately without blocking on the GPU queue. Because `wgpu-native` / `wgpu-core` retains internal `Arc` references to resources bound in submitted command buffers until those submissions retire during `wgpuDevicePoll` (`wgpu_linux.c:1540` non-blocking per windowed frame, blocking in headless; `wgpu_linux.c:1944` blocking on `ui_gpu_destroy`), dropping the host C handles does not trigger Vulkan use-after-free.
- **Why `ResourceRetirer` still enforces a conservative ring window on Linux:** `shell_linux.c:2274` returns `0` unconditionally from `blood_ui_gpu_fence`. If a higher-level pool or external buffer allocator treated `gpu_fence == 0` as proof that the GPU finished reading CPU/staging memory or a recycled slot ID, it would corrupt in-flight frames or immediately reuse a slot ID while frames are queued. `detect_fence_support` classifies Linux (`target_os == 0` or missing `CAP_EXTERNAL_TEX`) as `FenceSupport.UnsupportedConservative`, deferring `release_image` for `CONSERVATIVE_RETIRE_FRAMES = 3` subsequent `present_frame` commits (or draining safely on `Window.close`).

### 2. IME, keyboard focus, and `a11y_update`

- **IME:** `breact.host.Window` wraps `set_ime_cursor`, `ime_preedit`, and `ime_commit` with zero-allocation stack buffers. On macOS (`CAP_IME` set), `set_ime_cursor` updates the committed `UiImeCursor` snapshot read synchronously by AppKit's `NSTextInputClient` callbacks and discards marked text on active to inactive transitions (`shell_mac.m:4493-4516`).
- **Keyboard focus:** All three hosts emit `EV_FOCUS` (13) and `EV_BLUR` (12), and `a11y_update` takes explicit `(focus_id, focus_changed)` parameters so Blood React can synchronize native screen-reader focus independently of `ui.Scene`.
- **`a11y_update`:** `Window.submit_a11y` packs `A11yNode` structs and UTF-8 label/value slices directly into `ui.WindowHost.a11y_update`. Tested live on macOS with root group, button, text field, focus transition, and incremental removal diff (`returns true`, 2 committed updates).

### 3. Right and middle mouse button delivery in `HostEvent`

- `pkg/ui/window/core.blood:55-67` already defines `BUTTON_SHIFT = 16`, `BUTTON_MASK = 0x00030000`, and `button_from_mods` decoding `0 = Left, 1 = Right, 2 = Middle`.
- However, **none of the three native desktop hosts emit right or middle button events in Blood `0.0.23`**:
  - macOS (`shell_mac.m:3248-3256`) routes `NSEventTypeRightMouseDown/Up/Dragged` directly to `[NSApp sendEvent:e]` without `inbox_push` and leaves `NSEventTypeOtherMouse*` unhandled.
  - Wayland (`wayland_linux.c:576`) filters `if (button == 0x110u)` (`BTN_LEFT` only).
  - X11 (`x11_linux.c:1352`) filters `if (bp->detail == 1)` (button 1 only).
  - Windows (`shell_win.c:1425-1454`) handles only `WM_LBUTTONDOWN` and `WM_LBUTTONUP` with an explicit comment noting primary-button-only delivery.
- **Required Phase 3/7 host extension:** Pack `(1u << 16)` for right click and `(2u << 16)` for middle click into `HostEvent.mods` on `EV_DOWN` and `EV_UP` in `shell_mac.m`, `wayland_linux.c`, `x11_linux.c`, and `shell_win.c`. No ABI struct layout change is needed.

### 4. Offscreen group opacity feasibility

- CSS `opacity < 1` on a container with overlapping children requires rendering the subtree into an isolated transparent offscreen target (`RGBA`/`BGRA` premultiplied), then compositing that texture once onto the parent target with the group alpha. Multiplying each descendant's alpha individually produces double-darkening/bleed-through where children overlap.
- In Blood `0.0.23`, `metal_mac.m` only renders to the main drawable/offscreen target, an optional overlay drawable, and two fixed blur textures (`blur_tex_a`, `blur_tex_b`) dedicated to `QUAD_FROST` (`metal_mac.m:5659-5696`). `wgpu_linux.c` and `d3d12_win.c` have no intermediate layer targets at all.
- **Workaround limit:** A single-level non-overlapping subtree can multiply alpha per primitive, and Blood React can pre-rasterize small static groups into an uploaded `ImageId` on the CPU (slow for animated/text subtrees). True general CSS group opacity, `mix-blend-mode`, and `filter: blur(...)` require a Phase 3/7 host extension adding pooled offscreen render-target layer commands (`PushLayer` / `PopLayer`) across Metal, wgpu, and D3D12.

### 5. `post_event` wakeup latency and live-resize behavior

- **Compiler shareability finding:** `ui.WindowHost` (`pkg/ui/host/abi.blood:466`) is not declared `shareable`, so Blood's access checker rejects `ui.WindowHost.post_event` inside `fork {}` worker tasks. Declaring `shareable extern service EventWake` bound to the existing thread-safe `blood_ui_post_event` symbol resolves this cleanly with zero extra C code.
- **Measured cross-thread wakeup latency (macOS arm64, N=50 samples, 2 ms worker delay, `--release` binary):**
  - Headless (`pthread_cond_signal` inside `inbox_push_locked`, `shell_mac.m:2852`): **min 7 us, median 12 us, p95 28 us, max 138 us**.
  - Visible macOS window (`dispatch_async(main_queue)` posting `[NSApp postEvent:NSEventTypeApplicationDefined]`, `shell_mac.m:696-712`): **min 46 us, median 124 us, p95 185 us, max 1025 us**.
- **Behavior during OS modal live resize (`inLiveResize`):** During a user window-border drag on macOS, AppKit executes its own modal event-tracking loop inside `[NSApp sendEvent:e]` (`NSEventTrackingRunLoopMode`) rather than returning to `blood_ui_poll_impl`'s `NSDefaultRunLoopMode` loop (`shell_mac.m:3050-3070`). `dispatch_live_modal_event` (`shell_mac.m:666-690`) only forwards `EV_RESIZE` (from `setFrameSize:` / `viewDidChangeBackingProperties`) and `EV_TICK` (from the modal display link) to the `poll_live` callback. Events posted by background threads via `blood_ui_post_event` during a live-resize drag are safely queued in `s->inbox`, but their `NSEventTypeApplicationDefined` wakeup does not interrupt AppKit's modal tracking loop; they drain on the next `poll` / `poll_live` return after the drag ends (or if Blood React explicitly drains non-UI async queues inside its `poll_live` `EV_TICK` callback).

## Gaps requiring Phase 3 / Phase 7 host extensions

| Priority | Gap | Platforms affected | Needed extension |
| --- | --- | --- | --- |
| Phase 3 (Core UI) | Right and middle mouse button `EV_DOWN` / `EV_UP` delivery | macOS, Linux (Wayland + X11), Windows | Pack `1 << 16` (right) and `2 << 16` (middle) into `HostEvent.mods` across all 4 native event loops (decoder already exists in `core.blood:59`) |
| Phase 3 (Core UI) | Offscreen group opacity / isolated layer compositing | macOS, Linux, Windows | Add pooled offscreen layer pass (`PushLayer` / `PopLayer` with opacity + clip) to `present_frame` or companion command stream |
| Phase 3 (Core UI) | Linux horizontal scroll (`EV_SCROLL.a`) | Linux (Wayland + X11) | Handle `WL_POINTER_AXIS_HORIZONTAL_SCROLL` in `wayland_linux.c:586` and buttons 6/7 in `x11_linux.c:1355` |
| Phase 3 (Core UI) | Windows D3D12 fixed 4096 quad/tri/stroke caps | Windows | Dynamically grow D3D12 upload ring buffers like `metal_mac.m` and `wgpu_linux.c` for dense data grids and infinite canvases |
| Phase 3 (Core UI) | Thread-safe `post_event` upstream service split | All | Split `blood_ui_post_event` into a `shareable extern service` in `pkg/ui` (currently bridged in `pkg/host` via `EventWake`), and optionally drain posted wakes during macOS modal `inLiveResize` ticks |
| Phase 7 (Desktop parity) | Linux AT-SPI2 accessibility | Linux | Finish `org.a11y.Bus` object registration + `siiva{sv}` signals in `a11y_linux.c` and enable `UI_LINUX_A11Y_ENABLED` |
| Phase 7 (Desktop parity) | Linux XDG Desktop Portal integration | Linux | Replace `desktop_stub.c` with XDG Portal D-Bus backend (file dialogs, open URL, reveal file, notifications, clipboard PNG/files) |
| Phase 7 (Desktop parity) | Linux X11 IME + `CAP_IME` per-session probe | Linux X11 | Add XIM/IBus support on X11 and gate `CAP_IME` on the active session backend rather than compile-time Wayland header presence |
| Phase 7 (Desktop parity) | Linux `gpu_fence` / `CAP_TRIS` / `CAP_EXTERNAL_TEX` | Linux | Advertise `UI_CAP_TRIS` in `shell_linux.c:1886` and wire real `wgpuQueueOnSubmittedWorkDone` fence tracking |
| Phase 7 (Desktop parity) | Windows notifications and taskbar badge | Windows | Implement WinRT/COM Toast notifications + `ITaskbarList3::SetOverlayIcon` in `pkg/ui/desktop/win/desktop_win.c:1341-1389` |

## Measured macOS baseline: binary size, startup, and memory breakdown

### Measurement environment

- OS and CPU: macOS 26.2 (25C56), Apple Silicon (Apple M5, 32 GiB unified memory, 16 KiB VM page size)
- Toolchain: Blood `0.0.23`, Apple clang `21.0.0`
- Measured binary: standalone `breact.host.main` (`pkg/host/src/spike.blood`) compiled with zero test harness code and zero `ui.Scene`/`ui.View` imports

### Stripped binary size (decimal MB)

| Build flags | Unstripped bytes | Stripped bytes | Stripped size (decimal MB) | Stripped size (MiB) |
| --- | ---: | ---: | ---: | ---: |
| `blood build breact.host.main --release` | 909,456 | 906,912 | **0.91 MB** | 0.86 MiB |
| `blood build breact.host.main --opt=z --lto=full` | 709,403 | 706,875 | **0.71 MB** | 0.67 MiB |

Mach-O segment breakdown of the `--release` stripped binary (`size -m`):

- `__TEXT`: 819,200 B (`__text` 546,556 B, `__const` 177,576 B including embedded `shaders.metallib` at 110,601 B and `shaders.metal.inc` at ~49 KB, `__cstring` 21,467 B, `__objc_methname` 14,554 B, `__blood_blame` 13,087 B, `__objc_stubs` 12,288 B)
- `__DATA_CONST`: 16,384 B
- `__DATA`: 32,768 B (22,648 B sections)

This leaves 4.1 to 4.3 MB of headroom under the `<= 5 MB` packaged desktop app target for the Blood core engine and embedded JS runtime.

### Cold startup to first frame (N=10 runs, `--release`)

| Mode | Pixel size | Min | Median | Max | Host `present_us` (last run) |
| --- | --- | ---: | ---: | ---: | ---: |
| `--headless --size 320 200` | `320x200` (1x) | 27.4 ms | **28.4 ms** | 48.9 ms | 1,406 us |
| `--visible --size 1280 800` | `2560x1600` (2x) | 124.6 ms | **158.0 ms** | 210.1 ms | 4,007 us |

Note that `--visible` includes full AppKit `NSApplication` launch, WindowServer connection, Metal device/PSO setup, `NSWindow` realization, and first drawable presentation; headless Metal meets the `< 30 ms` target at 28.4 ms median, while a cold visible Cocoa window spends ~130 ms in AppKit + WindowServer + Metal PSO initialization.

### Memory footprint breakdown (`footprint`, `vmmap --summary`, `/usr/bin/time -l`, `ps`)

Each configuration ran with a 5.2-second hold (`--hold-ms 5200`) using the standalone `--release` binary, sampled at `t = 4.2s` after Metal pipeline initialization settled. On Apple Silicon macOS, `phys_footprint` (reported by `footprint` and `/usr/bin/time -l`) tracks private dirty + compressed + graphics memory charged to the process, while `ps -o rss=` and `ru_maxrss` also include shared clean dyld/framework pages. Note that `footprint` reports two distinct unmapped rows: `Owned physical footprint (unmapped) (graphics)` (Metal textures such as the glyph atlas) and `Owned physical footprint (unmapped)` (a constant `4,096 KB` non-graphics allocation across all modes).

| Configuration | Settled `phys_footprint` (`footprint`) | Peak `phys_footprint` (`footprint` / `time -l`) | Steady `ps` RSS | Max RSS (`/usr/bin/time -l`) | `IOSurface` (dirty) | `IOAccelerator (graphics)` (dirty) | `Owned unmapped (graphics)` (dirty) | `Owned unmapped (other)` (dirty) | `MALLOC` total (dirty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Headless `320x200` (1x, full scene) | **20 MB** | 114 MB (119.4 MB) | 18.4 MiB | 25.3 MB | 0 B | 1,936 KB | 5,200 KB | 4,096 KB | 6.5 MiB |
| Headless `1280x800` (2x `2560x1600`, full scene) | **35 MB** | 129 MB (135.6 MB) | 19.0 MiB | 25.4 MB | 0 B | 17 MB | 5,216 KB | 4,096 KB | 6.3 MiB |
| Visible `320x200` (2x `640x400`, full scene) | **32 MB** | 127 MB (132.7 MB) | 87.4 MiB | 100.2 MB | 1,024 KB | 1,600 KB | 5,200 KB | 4,096 KB | 14.0 MB |
| Visible `1280x800` (2x `2560x1600`, quad-only, no text/atlas) | **42 MB** | 96 MB (100.6 MB) | 83.0 MiB | 93.0 MB | 16 MB | 1,008 KB | 992 KB | 4,096 KB | 14.1 MB |
| Visible `1280x800` (2x `2560x1600`, full scene, settled at t=4.2s) | **47 MB** | 142 MB (148.5 MB) | 89.7 MiB | 100.3 MB | 16 MB | 1,600 KB | 5,216 KB (+46 MB recl.) | 4,096 KB | 15.1 MB |

### What drives macOS baseline memory

1. **Swapchain `IOSurface` backing scales strictly with Retina pixel area (`16 MB` at `1280x800` 2x).** Comparing `visible_320_2x` (`640x400`, `1,024 KB` `IOSurface`) against `visible_1280_full` (`2560x1600`, `16 MB` `IOSurface`, exact `2560 * 1600 * 4 = 16,384,000 B`) confirms one resident drawable costs 16 MB. During continuous 120 Hz rendering, `CAMetalLayer.maximumDrawableCount = 3` (`metal_mac.m:5363`) can hold up to 3 drawables (~48 MB) concurrently.
2. **CoreText 2048x2048 R8 glyph atlas + staging + font cache (`+5 MB` total `phys_footprint` delta).** Comparing `visible_1280_quad` (`42 MB` settled `phys_footprint`) against `visible_1280_full` (`47 MB` settled `phys_footprint`) in `footprint` shows `Owned physical footprint (unmapped) (graphics)` dirty rising from `992 KB` to `5,216 KB` (**+4,224 KB**, matching `2048 * 2048 * 1 = 4,096 KiB` `atlas_tex` plus the 48x48 RGBA test image), `IOAccelerator (graphics)` rising from `1,008 KB` to `1,600 KB` (**+592 KB** for glyph instance and staging buffers), and `MALLOC` rising by ~1 MB for CoreText font tables.
3. **AppKit + Cocoa + CoreText heap and dirty framework pages (`~19 MB` visible vs `~8.5 MB` headless).** Loading `NSApplication`, `NSWindow`, CoreAnimation, and CoreUI adds ~7.5 to 8.5 MB to `MALLOC` (6.5 MiB headless to 14.1 to 15.1 MB visible) and ~3.0 MB to `__DATA` / `__DATA_DIRTY` / `CoreUI` / `page table` / `stack` (2.0 MB headless to 5.0 MB visible), plus ~65 to 70 MiB of clean shared dyld framework mappings counted in `ps` RSS but not in `phys_footprint`.
4. **Transient Metal/AGX pipeline initialization spike (96 to 142 MB peak `phys_footprint`, settling in 1 to 4 seconds).** Immediately after pipeline init, Metal shader-compilation / AGX driver pool allocations peak at `96 MB` (quad-only) to `142 MB` (full scene). By `t = 4.2s`, macOS marks 46 MB of `Owned unmapped (graphics)` and 2.4 MB of `IOAccelerator (graphics)` as purgeable (`Reclaimable`), dropping steady-state `phys_footprint` from `142 MB` down to **`47 MB`**.
5. **Fixed Blood / `UiMetal` and `ui.Window` per-window allocations.** `metal_mac.m` allocates a single `calloc(1, sizeof(UiMetal))` containing inline fixed arrays (`glyph_map[32768]`, `width_cache[4096]`, `labels`, `txb_frames[128]`, `clip_dedup`, `icon_map[2048]`, 1.5 to 2 MB), 3 `InstanceSlot` rings (`RING_COUNT = 3`), and a constant `4,096 KB` unmapped non-graphics allocation. Upstream `ui.Window.open` -> `ShellCore.open_host` -> `ShellCore.new` (`pkg/ui/window/core.blood:200`) also constructs `Window.core.fb` via `FrameBuffers.new()` (~1.05 MB pre-reserved vectors) even when `breact.host.Window` never encodes into `core.fb`. `atlas_tex` (2048x2048 R8 = 4 MB) allocates lazily on first text draw; `color_atlas_tex` (1024x1024 BGRA8 = 4 MB), `icon_atlas_tex` (1024 to 2048 BGRA8 = 4 to 16 MB), and `blur_tex_{a,b}` only allocate when color emoji, native icons, or `QUAD_FROST` are drawn (and `blur_tex_{a,b}` plus staging buffers release after 60 idle frames, `metal_mac.m:6623-6649`).

### What Blood React can reduce vs irreducible OS floor

- **Irreducible macOS floor (cannot be eliminated inside Blood React alone):**
  - ~16 MB per active `2560x1600` Retina `IOSurface` swapchain drawable.
  - 18 to 22 MB AppKit, CoreAnimation, dyld dirty data, and Metal driver runtime for any visible Cocoa window.
  - 38 to 42 MB steady-state `phys_footprint` (`~83 MiB` `ps` RSS) is the physical floor for a visible `1280x800` Retina macOS Metal window even before text rendering or any React/JavaScript code runs.
- **Reducible inside Blood React:**
  - Bypassing `ui.Scene` and `ui.View` immediately avoids retained `Scene` slab copies (`Decl`, `Laid`, `Shown`, `prev`, `Access`, `Routing`) while keeping `breact.host.Frame` buffers sized only to emitted instances.
  - Wrapping `ui.Window` via `ui.Window.open` still incurs `ShellCore.new`'s `FrameBuffers.new()` pre-reservation (~1.05 MB per window in `Window.core.fb`). In Phase 3, `pkg/host` can reclaim that ~1.05 MB per window by either owning the raw `ui.WindowHost` handle directly (skipping `ui.Window`/`ShellCore`) or having upstream `ShellCore.new` initialize `FrameBuffers.empty()` lazily on first `encode`.
  - Keeping the Blood React core tree, layout cache, and embedded JS runtime within 4 to 8 MB keeps total steady-state `phys_footprint` around 50 to 55 MB on a `1280x800` Retina macOS display (4 to 8x below Chromium/Electron).
- **Reducible with targeted upstream `pkg/ui` changes (5 to 6 MB further savings):**
  - Switch `ShellCore.new` (`pkg/ui/window/core.blood:200`) from `FrameBuffers.new()` to `FrameBuffers.empty()` (-1.05 MB per window for direct `WindowHost` callers).
  - Grow `atlas_tex` from `1024x1024` R8 (1 MB) to `2048x2048` (4 MB) on demand instead of allocating 4 MB on the first glyph (-3 MB for light UIs).
  - Heap-allocate `UiMetal`'s cold tables (`glyph_map`, `width_cache`, `icon_map`, `txb_frames`) lazily instead of inline inside `struct UiMetal` (-1.5 to 2 MB).
  - Expose optional `maximumDrawableCount = 2` for static/idle windows to cap worst-case swapchain `IOSurface` residency.

## Sanitizer and verification notes

- `blood check`: passes with 0 errors.
- `blood lint`: passes with `0 lint findings` under `blood-lint.json` (`{"lexicon": true}`).
- `blood test`: passes 10/10 tests (measured at PR #4 / `ac0e673` covering `pkg/core` and `pkg/host`, including headless Metal rendering + `image.diff`, 5x close/reopen fence-retirement lifecycle, pending-release reactivation rejection + duplicate-drain prevention + rejected-close ownership preservation, draw-band overflow detection, cross-thread `EventWake` wakeup, IME, and `a11y_update`).
- `BREACT_RUN_VISIBLE_TESTS=1 blood test -k "visible window"`: passes 1/1 on interactive macOS (visible window open, present, resize with pixel-size growth, `poll_live`, 2x close/reopen).
- `blood test --asan`: passes 10/10 (at PR #4 / `ac0e673`) with zero AddressSanitizer findings.
- `blood test --tsan`: passes 7/7 (at PR #4 / `ac0e673`) on all non-Metal-present tests (including `Window.complete_close` and the multi-threaded `std.tasks.PoolTasks` + `fork {}` + `EventWake.post_event` test) with zero warnings. On the three tests that call `ui_metal_render_frame`, raw macOS `--tsan` reports an uninstrumented-framework false positive inside Apple's `Metal.framework` (`MTLDispatchListApply` invoking Blood `0.0.23`'s `[cb addCompletedHandler:^...]` block in `pkg/ui/mac/metal_mac.m:6668` on a GCD worker thread without TSan seeing Metal's internal `[cb commit]` happens-before edge). Running `blood test --tsan` with `TSAN_OPTIONS="suppressions=..."` containing only `race:MTLDispatchListApply` passes 10/10 with zero warnings.
