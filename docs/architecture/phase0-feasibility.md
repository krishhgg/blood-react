# Phase 0 Feasibility Decision — Linux GPU Size Budget & Windows WARP Lane

**Phase:** Phase 0 (`T0.4`)  
**Toolchain Baseline:** Blood `v0.0.23`, `wgpu-native` `v29.0.1.1`, Ubuntu 24.04 (`aarch64`, Clang 19 + `lld-19`)  
**Unit Convention:** All size figures use **decimal MB** (`1 MB = 1,000,000 bytes`, `1 KB = 1,000 bytes`). GPU allocator block sizes defined in powers of two are labeled explicitly in **MiB** (`1 MiB = 1,048,576 bytes`).

---

## 1. Executive Decisions

1. **Linux Desktop GPU Backend — Preferred Direction Option (c): Direct Minimal Linux Vulkan 1.1 Renderer** (adapting Blood `v0.0.23`'s own C23 Vulkan renderer and offline SPIR-V pipeline rather than shipping `wgpu-native`, conditional on Phase 3 desktop WSI, readback, and `VkFence` validation).
   - **Stock `libwgpu_native.so` (`v29.0.1.1`)** is **9.331 MB** (`x86_64`) / **9.498 MB** (`aarch64`) raw (**7.675 MB** / **7.018 MB** stripped) — exceeding the entire `<= 5.000 MB` packaged desktop budget on its own, while reserving `128 MiB + 64 MiB` initial GPU heaps.
   - **Minimized custom `wgpu-native`** (`vulkan,wgsl`, `opt-level="z"`, fat LTO, `panic="abort"`, `strip`, `MemoryHints::MemoryUsage`) shrinks to **2.458 MB** stripped (**0.930 MB** `xz -9`) — an impressive 74.1% drop, yet it still consumes **49% of the entire 5.000 MB desktop budget** for a single C-to-Rust-to-Vulkan translation layer, requires carrying a patched Rust fork, retains runtime WGSL compilation overhead, and still leaves `blood_ui_gpu_fence == 0`.
   - **Direct minimal Vulkan 1.1** (size-probed by compiling Blood `v0.0.23`'s `vulkan_android.c` + `vulkan_text_android.c` + `text_atlas_android.c` + `60,256 B` of offline SPIR-V on Linux `aarch64` with Clang 19 `-Os -flto`) measures **126,152 bytes (0.126 MB) stripped** (**0.041 MB** `xz -9`) — **75× smaller than stock `wgpu-native` and 19.5× smaller than minimized `wgpu-native`**. **Important qualification:** this compiled probe links with `--allow-shlib-undefined` and retains **7 unresolved Android surface/text host symbols** (since `vulkan_android.c` targets Android WSI/text hooks); it validates the compiled C23 Vulkan + SPIR-V code/bytecode size envelope, while Linux desktop Wayland/XCB WSI integration, text-atlas wiring, real runtime idle memory, and cold startup latency remain to be implemented and proven in Phase 3. Even adding desktop WSI + headless readback + triangle/stroke/image SPIR-V pipelines (~0.20–0.28 MB projected stripped), it preserves > 4.5 MB of budget headroom for Blood core, QuickJS-ng, and user app bundles, eliminates runtime WGSL/Naga shader-source compilation, and enables direct `VkFence` and GPU pool control.
   - *Interim bring-up note:* Minimized custom `wgpu-native` (Option b1) may optionally serve as a temporary bring-up bridge while testing against upstream `pkg/ui/linux/wgpu_linux.c`, while **Option (c) is the preferred production Linux direction conditional on Phase 3 desktop Wayland/XCB WSI, offscreen readback, and `VkFence` validation** (not unconditionally locked prior to Phase 3 proof).

2. **Windows Verification Lane — Stand up `.github/workflows/windows-warp-spike.yml` on `windows-latest` using Blood `v0.0.23` + `BLOOD_UI_FORCE_WARP=1`:**
   - Verified that `anomalyco/blood` release `v0.0.23` publishes `blood-0.0.23-windows-x86_64.zip` (`119,491,657` bytes, verified against `SHA256SUMS.txt` digest `5db3eb5c56217271f373b0000e5e6f8943a2eb22bf043af9d9da8aa95a2869dc`, experimental in 0.x) containing `bin/blood.exe`, `bin/bdev.exe`, and `share/blood/std-store/`.
   - Verified that Blood `pkg/ui/win/d3d12_win.c` natively checks `BLOOD_UI_FORCE_WARP=1` and falls back cleanly to `IDXGIFactory6::EnumWarpAdapter` with offline signed DXIL bytecode (`shaders_dxil.inc`) and zero external GPU DLLs.

---

## 2. Linux Desktop GPU Size Measurement & Analysis

All Linux library measurements below were collected empirically in isolated `ubuntu:24.04` (`aarch64`) containers (4-job cap) using `gfx-rs/wgpu-native` `v29.0.1.1`, Rust `1.93.1` + Clang `19` + `lld-19`, and Blood `v0.0.23` sources.

### 2.1 Measured Byte Comparison (Decimal MB)

| Candidate | Architecture & Build Profile | Raw (Unstripped) | Stripped / Installed | `xz -9` Download | `zstd -19` Download | `gzip -9` Download | ELF `NEEDED` Shared Libs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **(a1) Stock `wgpu-native` `v29.0.1.1`** | `linux-x86_64` upstream release (`wgsl,spirv,glsl,vulkan,gles`, `panic=unwind`) | **9,330,952 B** (9.331 MB) | **7,675,432 B** (7.675 MB) | 2,300,916 B raw / **2,058,596 B** stripped (2.059 MB) | 2,501,088 B raw / **2,246,401 B** stripped (2.246 MB) | 3,274,967 B raw / **2,919,212 B** stripped (2.919 MB) | `libdl`, `libgcc_s`, `libpthread`, `libm`, `libc` |
| **(a2) Stock `wgpu-native` `v29.0.1.1`** | `linux-aarch64` upstream release (`wgsl,spirv,glsl,vulkan,gles`, `panic=unwind`) | **9,498,288 B** (9.498 MB) | **7,017,880 B** (7.018 MB) | 2,149,436 B raw / **1,830,472 B** stripped (1.830 MB) | 2,502,923 B raw / **2,140,255 B** stripped (2.140 MB) | 3,283,167 B raw (3.283 MB) | `libdl`, `libgcc_s`, `libpthread`, `libm`, `libc` |
| **(b1) Minimized `wgpu-native` (`vulkan,wgsl`)** | `linux-aarch64` custom build: `--no-default-features --features vulkan,wgsl`, `opt-level="z"`, `lto="fat"`, `codegen-units=1`, `panic="abort"`, `strip="symbols"`, `MemoryHints::MemoryUsage` | 2,457,896 B (2.458 MB) | **2,457,888 B** (2.458 MB) | **930,284 B** (0.930 MB) | **1,095,357 B** (1.095 MB) | **1,226,040 B** (1.226 MB) | `libgcc_s`, `libm`, `libc` |
| **(b2) Minimized `wgpu-native` (`vulkan,spirv`)** | `linux-aarch64` custom build: `--no-default-features --features vulkan,spirv` (WGSL parser removed), same release-min flags | 2,398,488 B (2.398 MB) | **2,398,480 B** (2.398 MB) | **898,404 B** (0.898 MB) | **1,062,145 B** (1.062 MB) | **1,190,319 B** (1.190 MB) | `libgcc_s`, `libm`, `libc` |
| **(c) Direct Minimal Vulkan 1.1 Core *(size probe)*** | `linux-aarch64` Clang 19 `-std=c23 -Os -flto -Wl,--gc-sections --allow-shlib-undefined` on Blood `v0.0.23` `vulkan_android.c` + `vulkan_text_android.c` + `text_atlas_android.c` + offline SPIR-V (`60,256 B`); **retains 7 unresolved Android surface/text hooks** | 135,688 B (0.136 MB) | **126,152 B** (**0.126 MB**) | **40,868 B** (0.041 MB) | **48,624 B** (0.049 MB) | **53,858 B** (0.054 MB) | `libm`, `libc` (lazy `dlopen("libvulkan.so.1")`) |
| *Context: Blood Linux Shell + Text* | `linux-aarch64` Clang 19 `-Os -flto` on `shell_linux.c`, `text_linux.c`, `a11y_linux.c`, `protocols_linux.c`, `wayland_stubs.c` | 146,592 B (0.147 MB) | **119,776 B** (0.120 MB) | **43,736 B** (0.044 MB) | **49,910 B** (0.050 MB) | — | `wayland-client`, `xkbcommon`, `xcb`, `xcb-randr`, `harfbuzz`, `fontconfig`, `freetype`, `m`, `libc` |

### 2.2 Why Stock `libwgpu_native.so` Is 9.33–9.50 MB (ELF Anatomy)

Inspecting `aarch64/lib/libwgpu_native.so` (`9,498,288` bytes) with `readelf -S` and `Cargo.toml` exposes four distinct sources of bloat:
1. **Unstripped symbol tables (`.symtab` + `.strtab`):** `1,423,368 + 1,056,003 = 2,479,371` bytes (**2.48 MB**) shipped inside the upstream release `.so`.
2. **Rust unwinding metadata (`.eh_frame` + `.eh_frame_hdr` + `.gcc_except_table`):** `592,392 + 78,460 + 179,164 = 850,016` bytes (**0.85 MB**) because default builds use `panic=unwind`.
3. **Unused backends & shader frontends:** Default features compile `["wgsl", "spirv", "glsl", "dx12", "metal", "vulkan", "gles"]` plus `renderdoc`, pulling GLES/EGL, GLSL-in, SPIRV-in, and WGSL-in into `.text` (**4.70 MB**) and `.rodata` (**0.84 MB**).
4. **Irreducible `wgpu-core` + `naga` + `gpu-allocator` floor (~2.40–2.46 MB):** Even after stripping all unused backends, switching to `panic=abort`, applying `opt-level="z"` + fat LTO + `codegen-units=1`, and even removing the WGSL parser (`b2`), `wgpu-core` WebGPU validation, `naga` IR + SPIR-V emitter, `gpu-allocator`, and `ash` still floor out at **2.398–2.458 MB** (`text`: 2.29–2.34 MB, `data`: ~110 KB).

### 2.3 Full Linux Desktop Package Budget Projection (`<= 5.000 MB` Target)

Comparing estimated total installed/packaged payload sizes for a Linux Blood React desktop app across the three GPU choices:

| Budget Component | Option (a) Stock `wgpu-native` | Option (b1) Minimized `wgpu-native` | Option (c) Direct Minimal Vulkan 1.1 |
| --- | ---: | ---: | ---: |
| GPU renderer library / code + shaders | 7.02–9.50 MB | 2.46 MB | **0.20–0.28 MB** *(0.126 MB measured core + ~0.08–0.15 MB desktop WSI & tri/stroke/image SPIR-V)* |
| Linux shell + text bridge (Wayland/X11/HarfBuzz/FreeType) | 0.12 MB *(measured)* | 0.12 MB *(measured)* | **0.12 MB** *(measured)* |
| Blood core (`pkg/core`, `pkg/layout`, `pkg/style`, `pkg/ui`, `pkg/svg`, `pkg/image`) | ~1.0–1.5 MB *(est.)* | ~1.0–1.5 MB *(est.)* | **~1.0–1.5 MB** *(est.)* |
| Embedded JS runtime (QuickJS-ng `v0.19.0`, stripped) | ~0.7–0.9 MB *(est.)* | ~0.7–0.9 MB *(est.)* | **~0.7–0.9 MB** *(est.)* |
| Bundled React reconciler + app JS/assets | ~0.3–0.5 MB *(est.)* | ~0.3–0.5 MB *(est.)* | **~0.3–0.5 MB** *(est.)* |
| **Projected Packaged Total** | **9.1–12.5 MB (FAILS `<= 5 MB`)** | **4.6–5.5 MB (AT/OVER LIMIT)** | **2.3–3.3 MB (PASSES WITH ~1.7–2.7 MB HEADROOM)** |

### 2.4 Memory, Startup, and Feature Impact

Beyond binary size, Option (c) addresses three additional Linux blockers identified in Blood `v0.0.23` (with actual Linux runtime memory and startup numbers to be measured once the Phase 3 desktop Vulkan host runs end-to-end):
- **Idle memory (`< 20 MB` target):** Stock `wgpu-native` allocates `128 MiB` device + `64 MiB` host-visible initial pools (`pkg/ui/README.md`). Minimized `wgpu-native` with `MemoryHints::MemoryUsage` reduces initial blocks to `8 MiB + 4 MiB` (`12 MiB` before swapchain/glyph atlas/JS heap). Direct Vulkan 1.1 mirrors `pkg/ui/android/host/vulkan_android.c` with explicit persistently mapped per-frame vertex/staging buffers (initial 256–4096 instances) and tightly sized image/atlas memory — giving us direct pool sizing control, though final Linux PSS/RSS remains to be proven on live Wayland/X11/Lavapipe runs in Phase 3.
- **Cold startup (`< 30 ms` `p50` target):** Blood's embedded SPIR-V (`shaders_spv.h`: `47,208 B`, `shaders_card_spv.h`: `2,792 B`, `shaders_text_spv.h`: `10,256 B`; total `60,256 B`) loads straight into `vkCreateShaderModule`, eliminating runtime WGSL/GLSL source parsing and `naga` translation overhead (analogous to macOS offline `.metallib` and Windows offline DXIL `shaders_dxil.inc`). Note that Vulkan ICD drivers may still perform driver-side SPIR-V-to-ISA pipeline compilation on first launch; Phase 3 will mitigate this with a persistent on-disk `VkPipelineCache` and measure cold vs warm `p50` directly.
- **Real GPU fences & CI testability:** Implementing `blood_ui_gpu_fence` directly over Vulkan `VkFence` replaces Linux's `return 0u` stub in `pkg/ui/linux/shell_linux.c`, and lazy `dlopen("libvulkan.so.1")` with `VK_NO_PROTOTYPES` runs identically on hardware GPUs and headless Mesa Lavapipe in CI once Phase 3 Wayland/XCB/offscreen surface wiring lands.

### 2.5 Concrete Scope for Option (c) Implementation (Phase 3)

1. Reuse Blood's `pkg/ui/android/host/vulkan_android.c` synchronization & format-selection design (`BLOOD_VK_FRAMES = 2`, `acquire_fence`, `VK_ERROR_DEVICE_LOST` latch, portable binary16 unpacking, `VK_NO_PROTOTYPES` lazy loader).
2. Swap `VK_KHR_android_surface` for `VK_KHR_wayland_surface` + `VK_KHR_xcb_surface` + offscreen headless `VkImage` render target with `vkCmdCopyImageToBuffer` PNG readback for CI golden diffs (`pkg/image.diff`).
3. Compile all 5 Blood UI pipelines (`quad`, `tri`, `glyph`, `stroke`, `image`) offline to Vulkan 1.1 SPIR-V headers (checked in with SHA-256 source/bytecode manifests, mirroring `pkg/ui/win/build-dxil.sh` and `pkg/ui/win_shell_tests.blood`).
4. Keep `pkg/ui/linux/{shell_linux,wayland_linux,x11_linux,text_linux}.c` (already measured at `119,776 B` stripped) as the windowing and HarfBuzz/FreeType/Fontconfig shaping layer.

---

## 3. Windows `v0.0.23` Release Asset & WARP Verification Design

### 3.1 Verified `anomalyco/blood` `v0.0.23` Windows Release Findings

Inspected directly via `gh release view v0.0.23 --repo anomalyco/blood` and verified by downloading and checksum-validating the release archive:
- **Published Windows archive:** `blood-0.0.23-windows-x86_64.zip` (`119,491,657` bytes compressed, `217,955,329` bytes uncompressed across 61 entries).
- **Verified SHA-256 (`SHA256SUMS.txt` match):** `5db3eb5c56217271f373b0000e5e6f8943a2eb22bf043af9d9da8aa95a2869dc`.
- **Archive layout:**
  - `bin/blood.exe` (`47,217,152` bytes)
  - `bin/bdev.exe` (`5,050,368` bytes)
  - `share/blood/std-store/...` (pre-populated standard library store located relative to `bin/blood.exe`)
  - `share/blood/migrations/`, `share/blood/skill/`
- **Upstream maturity note:** Explicitly marked **experimental in 0.x** by `anomalyco/blood` (cold-bootstrapped and verified via `.github/workflows/windows.yml`, targeting native `x86_64-pc-windows-msvc` with `clang.exe`, `lld-link.exe`, Visual Studio Build Tools, and Windows SDK — zero MinGW/POSIX shim).

### 3.2 Verified `BLOOD_UI_FORCE_WARP=1` Path (`pkg/ui/win/d3d12_win.c`)

Direct inspection of `anomalyco/blood` `v0.0.23` `pkg/ui/win/d3d12_win.c` (lines 1–120, 275–405) confirms:
- **Zero external GPU DLLs:** `pkg/ui/package.blood` links only inbox Windows SDK import libraries (`d3d12`, `dxgi`, `dwrite`, `dcomp`, `dwmapi`, `imm32`, `ole32`, `oleaut32`, `dxguid`, `user32`, `gdi32`), and all 6 instanced PSOs (`quad`, `vibrancy`, `tri`, `glyph`, `stroke`, `image`) load from offline-compiled signed DXIL bytecode (`shaders_dxil.inc`) with `0.0 ms` runtime HLSL compilation.
- **Deterministic headless WARP selection:** Setting `BLOOD_UI_FORCE_WARP=1` triggers `env_is_one("BLOOD_UI_FORCE_WARP")` (`d3d12_win.c:309`), bypassing hardware adapter enumeration and selecting `IDXGIFactory6::EnumWarpAdapter` -> `D3D12CreateDevice(..., D3D_FEATURE_LEVEL_11_0, ...)` (`d3d12_win.c:356–367`), with `s->is_warp = true`. Even without the env var, `d3d12_win.c` explicitly skips the Microsoft Basic Render Driver (`0x1414:0x008c`) proxy and falls back to WARP on headless runners.
- **Readback & CI proof pattern:** `d3d12_win.c` handles odd-width BGRA readback respecting `D3D12_TEXTURE_DATA_PITCH_ALIGNMENT` (256 bytes) and `pkg/ui/win_shell_tests.blood` exercises `smoke_win.exe --headless-render --both --frames 60` on Windows runners.

### 3.3 Windows WARP CI Lane Design (`.github/workflows/windows-warp-spike.yml`)

A standalone GitHub-hosted `windows-latest` workflow (`.github/workflows/windows-warp-spike.yml`, isolated from `.github/workflows/ci.yml`) implements Phase 0 Windows verification:
1. Wires up Visual Studio x64 Native Tools (`LIB`/`INCLUDE`/Windows SDK via `vswhere.exe` + `vcvars64.bat`) and LLVM (`clang.exe`, `lld-link.exe`, `llvm-objdump.exe`).
2. Audits and logs exact Windows toolchain & WARP readiness (`clang.exe`, `lld-link.exe`, `d3d12.lib`/`dxgi.lib`/`dwrite.lib`/`dcomp.lib`, `System32\d3d10warp.dll`, `d3d12.dll`, `dwrite.dll`) to the GitHub Job Summary.
3. Downloads `blood-0.0.23-windows-x86_64.zip` and `SHA256SUMS.txt`, verifies **both** the manifest entry and archive SHA-256 digest fail-closed before extracting, and verifies `bin/blood.exe --version`.
4. Exports `BLOOD_UI_FORCE_WARP=1` and `BLOOD_WIN_DIRECT_LLD=1`, then runs `blood check`, `blood lint`, `blood test` (native MSVC), and `blood test --engine vm pkg/core/`.
5. In Phase 3 (once the native Windows Blood React host renderer lands), this lane extends directly to compile and run headless D3D12 WARP first-frame PNG golden verification plus PE import verification via `scripts/audit-no-webview.sh`.
