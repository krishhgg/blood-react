# Browser, CSS/Tailwind, React, and Desktop Platform Compatibility Matrix

**Status:** Phase 0 pre-lock specification (planned contract, not yet shipped).  
This document explicitly states what Blood React plans to support, what will remain intentionally limited or unsupported, and where browser and OS capabilities diverge.

---

## 1. CSS & Tailwind Support Matrix

Blood React compiles static Tailwind utilities at build time (`packages/tailwind`) into compact typed style tokens and evaluates dynamic variants in a cached Blood runtime (`pkg/style`) over Blood's custom Flexbox + CSS Grid layout engine (`pkg/layout`). Blood React does **not** embed a full HTML/CSS browser layout engine.

| Category | Planned Supported (Tier 1) | Partial / Scoped (Tier 2) | Unsupported / Non-Goal |
| --- | --- | --- | --- |
| **Layout** | Flexbox (`flex`, `flex-row/col`, `flex-wrap`, `grow`, `shrink`, `basis`, `items-*`, `justify-*`, `self-*`, `gap-*`, `order-*`); CSS Grid (`grid`, `grid-cols-*`, `grid-rows-*`, `col-span-*`, `row-span-*`, `auto-cols/rows`, `fr`/`auto`/fixed tracks); `block`, `inline-block`, `hidden` | `position: relative/absolute/fixed/sticky`, `inset-*`, `z-*`, `aspect-*`, `overflow-hidden/scroll/auto` | `float` / `clear`, CSS `display: table*`, multi-column (`columns-*`), CSS Subgrid (initial release), inline formatting context mixing arbitrary inline boxes & floats |
| **Sizing & Spacing** | `w-*`, `h-*`, `min/max-w/h-*`, `p-*`, `m-*`, `space-*`, `px`, `rem`, `%`, `vw`/`vh`, fractional widths (`1/2`, `1/3`), arbitrary numeric values (`w-[320px]`) | `calc()` for simple linear expressions resolved at layout time | Complex nested `calc()` / `clamp()` mixing `ch`/`ex`/`lh`/container units in early phases; `margin` collapsing across arbitrary block siblings |
| **Typography** | `text-*` size/line-height, `font-sans/serif/mono`, weights (`100–900`), `italic`, `tracking-*`, `leading-*`, `text-left/center/right`, `truncate`, `whitespace-nowrap/pre/pre-wrap`, `break-words`, `tabular-nums`, `underline`/`line-through` | `line-clamp-*`, rich inline spans, RTL/BiDi shaping via host text engines | Vertical writing modes (`writing-mode: vertical-*`), CSS `text-justify` inter-word justification, arbitrary `@font-face` variable-axis animation in v0.1 |
| **Colors & Surfaces** | Tailwind palette, hex/rgb/rgba/hsl/oklch parsed at compile time, `bg-*`, `text-*`, `border-*`, `opacity-*`, linear gradients (`bg-gradient-to-*`), rounded corners (`rounded-*`, per-corner radii), solid borders, `ring-*` | Box shadows (`shadow-*`), `outline-*`, radial gradients (GPU shader phase) | `conic-gradient`, `background-blend-mode`, `mix-blend-mode`, complex multi-layered CSS `background-image` tiling |
| **Effects & Motion** | `translate-*`, `scale-*`, `rotate-*`, `origin-*`, `transition-*`, `duration-*`, Blood spring animations, `cursor-*`, `pointer-events-none/auto`, `select-none/text` | `backdrop-blur-*` (`frost` vibrancy available on macOS first; Linux/Windows fallback to translucent tinted surface initially) | Arbitrary CSS `filter: url(...)`, 3D perspective (`preserve-3d`, `rotateX/Y`), `@keyframes` arbitrary spline timelines (spring/tween primitives preferred) |
| **Selectors & Variants** | `hover:`, `active:`, `focus:`, `focus-visible:`, `disabled:`, `checked:`, `dark:`, responsive breakpoints (`sm:`, `md:`, `lg:`, `xl:`), `group-hover:`, `data-[*]:`, `aria-[*]:` | `first:`, `last:`, `odd:`, `even:` | Full CSS cascade/specificity across external `.css` files, `:has()`, `:nth-child(an+b)` arbitrary formulas, `::before`/`::after` pseudo-elements (use JSX children instead) |

---

## 2. React 18.3 vs React 19.3 Compatibility

Blood React plans to support both **React 18.3** (`react-reconciler@0.29.2`) and **React 19.3** (`react-reconciler@0.34.0`) through an internal reconciler adapter layer sharing the same binary command protocol. No adapter exists yet, so you cannot render an application with either version today.

What the repository checks now:

- **Dependency versions.** [Both React versions load in one Node process](../../packages/reconciler/adapters/isolation.test.mjs), each with its own pinned reconciler and scheduler. This test does not render anything.
- **Host callback order.** [Small trees rendered on an in-memory host](../../packages/reconciler/adapters/callback-order.test.mjs) show when each React version creates, places, updates and removes host nodes. The cases include Suspense, a layout effect that updates state, a failed host update and two roots. This tests React itself, not a Blood React adapter.
- **Phase 0 spike.** [An early prototype](../architecture/phase0-quickjs-spike.md) ran both versions in QuickJS-ng with `useState`, `useRef` and a measuring `useLayoutEffect`. It is gone. The bridge and the [recovery scenarios](../../packages/reconciler/adapters/bridge-recovery.scenarios.mjs) now run in QuickJS with both versions instead. They are not an adapter for applications, and do not cover the other features below.

"Planned" in this table means designed for but not implemented or tested.

| Feature / Hook | React 18.3 (`0.29.2`) | React 19.3 (`0.34.0`) | Blood React Notes |
| --- | --- | --- | --- |
| Core hooks (`useState`, `useReducer`, `useEffect`, `useLayoutEffect`, `useMemo`, `useCallback`, `useRef`, `useContext`, `useId`, `useSyncExternalStore`) | Planned | Planned | React finishes a commit's host changes (`resetAfterCommit`) before it runs layout effects. If a layout effect updates state, the resulting host changes can arrive in a later batch. Blood React plans to hold the frame until that correction is applied |
| Concurrent scheduling (`useTransition`, `useDeferredValue`, `startTransition`, `<Suspense>`) | Planned | Planned | To be mapped onto reconciler update priorities (`getCurrentUpdatePriority`, `setCurrentUpdatePriority` and `resolveUpdatePriority` on 19.3, `getCurrentEventPriority` on 18.3) |
| `ref` as prop & ref cleanup functions | Not in React 18.3 (use `forwardRef`; no ref cleanup return) | Planned | The adapter is planned to keep each version's own ref behavior |
| Core React 19 action hooks (`useActionState`, `useOptimistic`, `use()`) | Not in React 18.3 | Planned | Part of core `react` in 19.3. `@blood-react/forms` is planned to offer compatible primitives for 18.3 |
| Form status hook (`useFormStatus`) | Not in React 18.3 | Exported by `react-dom` (not core `react`) | Because `useFormStatus` lives in `react-dom` rather than core `react`, Blood React will provide explicit custom-renderer support through `@blood-react/forms` / `@blood-react/core` on both 18.3 and 19.3 |
| `ReactDOM.createPortal` / DOM APIs (`document.querySelector`, `getBoundingClientRect`) | Not applicable | Not applicable | Planned replacements are Blood React `<Portal>` (backed by overlay bands) and ref `measure()` / layout callbacks |
| React Server Components (RSC) & HTML SSR streaming | Out of scope (Phase 0–2) | Out of scope (Phase 0–2) | Blood React is a client-side native/Wasm UI renderer; server data fetching uses standard HTTP/RPC clients |

---

## 3. Browser Runtime Limitations (`packages/web`)

Because the browser target runs inside standard web security sandboxes over freestanding `wasm32-unknown-unknown`, several desktop capabilities are structurally restricted or behave differently:

The web build needs Chrome 111, Safari 16.4 or Firefox 119, or a newer version, because the bridge checks text with `String.prototype.isWellFormed`.

| Area | Browser Limitation | Blood React Mitigation |
| --- | --- | --- |
| **OS Windowing & Chrome** | No OS-level multi-window orchestration, frameless floating panels, native system menu bar, tray icons, or global OS hotkeys | Single-viewport canvas surface; `<Menu>` and `<Window>` render as in-viewport overlay bands / dialogs |
| **Filesystem & Native Bridges** | No unrestricted filesystem paths, local SQLite files, or OS Keychain access | File open/save routes through user-gesture File System Access API / `<input type="file">`; credentials remain in browser storage/WebAuthn only |
| **Threading Model** | Single-threaded JS + Wasm execution by default (`SharedArrayBuffer` requires `COOP`/`COEP` headers unavailable on many static hosts) | Zero-copy linear-memory command buffer flushed once per animation frame without requiring cross-origin isolation |
| **GPU Rendering Tiers** | Not all browsers/devices expose WebGPU (`navigator.gpu`) | Planned 3-tier automatic fallback: **Tier 1 WebGPU** -> **Tier 2 WebGL2** -> **Tier 3 Canvas 2D** (note: Blood `v0.0.23` `pkg/ui/web/js/render.js` currently ships WebGPU + Canvas 2D only; Blood React adds WebGL2) |
| **Typography & Text Metrics** | Blood `v0.0.23` `pkg/ui/web/surface.blood` uses `ui.OutlineText {}` approximation | Blood React web host must bridge measured browser font metrics into `pkg/layout` so line wrapping and caret hit testing match rendered glyphs |
| **Accessibility & IME** | Canvas/WebGPU surfaces are opaque to screen readers and OS IMEs | Synchronized semantic DOM projection (ARIA roles, focus targets, hidden/aligned `<input>` editor bridge adapted from `pkg/ui/web/js/editor.js`) |
| **Clipboard** | Async `navigator.clipboard` requires HTTPS + transient user activation | Graceful permission handling and fallback for keyboard copy/cut/paste events |

---

## 4. Desktop Platform Capability Parity Roadmap (macOS / Linux / Windows)

Baseline reflects verified Blood `v0.0.23` host implementations; roadmap phases reflect planned Blood React host parity work.

| Capability | macOS (Apple Silicon / Intel) | Windows (`x86_64` MSVC) | Linux (Wayland / X11) |
| --- | --- | --- | --- |
| **GPU Renderer** | Metal (`metal_mac.m`, offline `.metallib`) — **Ready in `0.0.23`** | D3D12 (`d3d12_win.c`, offline DXIL, `BLOOD_UI_FORCE_WARP=1`) — **Experimental in `0.0.23`** | Stock `0.0.23`: `wgpu-native` v29 (9.33–9.50 MB raw). **Blood React target:** direct minimal Vulkan 1.1 renderer (see [phase0-feasibility.md](../architecture/phase0-feasibility.md)) |
| **Text Shaping & Fonts** | CoreText (`metal_mac.m`) — Ready | DirectWrite (`text_win.c`) — Ready (experimental toolchain) | HarfBuzz + FreeType + Fontconfig (`text_linux.c`) — Ready |
| **Windowing & Multi-Window** | AppKit (`Standard`, `FloatingPanel`, `OverlayHud`, `unified_toolbar`, `tabbed`) — Ready | Win32 + DirectComposition (`shell_win.c`) — Ready | Wayland (`xdg-shell`, optional `wlr-layer-shell`) + X11 fallback (`wayland_linux.c`, `x11_linux.c`) — Ready (layer-shell unavailable on GNOME) |
| **Screen Reader / Accessibility** | NSAccessibility (`a11y_mac.m`, `CAP_A11Y`) — Ready | UI Automation (`uia_win.c`) — Ready | **Gap in `0.0.23`:** AT-SPI disabled (`UI_LINUX_A11Y_ENABLED = 0`); planned in Blood React Linux host phase |
| **IME / CJK Composition** | AppKit `NSTextInputClient` (`CAP_IME`) — Ready | IMM32 (`shell_win.c`) — Ready | **Gap in `0.0.23`:** Wayland `text-input-v3` absent; planned in Blood React Linux host phase |
| **Mouse Buttons & Horizontal Scroll** | Left-click routed in `pkg/ui`; right/middle click & trackpad gestures need host extension | Left-click routed; right/middle click & horizontal wheel need host extension | **Gap in `0.0.23`:** No horizontal scrolling in `pkg/ui/linux`; right/middle/horizontal events planned across all 3 desktop hosts |
| **Vibrancy / Translucent Blur (`frost`)** | `NSVisualEffectView` (`CAP_GLASS`, max 8 nodes) — Ready | Translucent fallback (Mica/Acrylic planned later) | Translucent fallback (compositor-dependent) |
| **File Dialogs / URLs / Clipboard Files** | `pkg/ui/desktop` (`desktop_mac.m`) — Ready | `pkg/ui/desktop` (`desktop_win.c`) — Partial (dialogs/URL/clipboard present; dock badge & notifications `Unsupported`) | **Gap in `0.0.23`:** `desktop_stub.c` returns `Unsupported`; XDG Desktop Portal integration planned in Blood React desktop phase |
| **Notifications & Stored Credentials** | UserNotifications + Darwin Keychain — Ready | **Gap in `0.0.23`:** `Unsupported` (WinRT toast + Credential Manager planned) | **Gap in `0.0.23`:** `Unsupported` (`org.freedesktop.Notifications` + Secret Service portal planned) |
| **GPU Fence / External Texture Leases** | Metal fence (`CAP_EXTERNAL_TEX`) — Ready | D3D12 fence — Partial | **Gap in `0.0.23`:** `blood_ui_gpu_fence` returns `0` unconditionally in `shell_linux.c`; resolved by direct Vulkan host `VkFence` tracking |
| **Packaging Size Budget (`<= 5 MB`)** | Feasible (Metal probe 1.17 MB stripped; full app TBD after JS + layout) | Feasible (0 external GPU DLLs; D3D12/DWrite are OS DLLs) | **Blocked on stock `wgpu-native`** (7.02–9.50 MB alone); **feasible with direct Vulkan 1.1** (0.126 MB measured core / ~0.20–0.28 MB projected desktop) |
