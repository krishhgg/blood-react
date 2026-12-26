# Blood React

Cross-platform React application framework powered by the Blood programming language.

Write React, TypeScript, JSX, and Tailwind. Blood runs the native application shell, layout engine, text shaping, hit testing, accessibility tree, and GPU rendering directly on Metal, Vulkan/wgpu, Direct3D 12, and WebGPU without embedding Chromium, Electron, or OS WebViews.

The same React codebase builds a native desktop binary (macOS, Linux, Windows) and a WebAssembly browser application.

## Performance targets

Engineering targets tracked continuously in our public benchmark suite (accounting for all JavaScript runtime code, dynamic libraries, and assets):

| Metric | Target |
| --- | --- |
| Packaged desktop app | <= 5 MB |
| Idle memory (RSS) | < 20 MB |
| Cold startup to first frame | < 30 ms |
| WebAssembly runtime | < 1 MB |
| Frame pacing | 120 FPS on supported hardware |

## Architecture

- **React reconciler (`packages/reconciler`, `packages/core`):** Standard React components, hooks, context, router, forms, and state management serialize tree mutations into a compact binary command stream.
- **Blood core (`pkg/*`):** Retained UI tree, Tailwind style compiler, Flexbox and CSS Grid layout engine, Fenwick-backed virtualization, SVG/image pipeline, animation springs, hit testing, and accessibility projection written in Blood.
- **Desktop runtime:** Native GPU rendering through Blood `pkg/ui` (Metal on macOS, wgpu/Vulkan on Linux, D3D12 on Windows), multi-window management, native menus, dialogs, clipboard, drag and drop, notifications, and an embedded JavaScript runtime.
- **Web runtime (`packages/web`):** Compiles the Blood core to freestanding `wasm32-unknown-unknown` and renders the 12-plane GPU snapshot through WebGPU with automatic WebGL2 and Canvas 2D fallback.
- **CLI and dev tooling (`packages/cli`):** Project scaffolding, JSX/TSX bundling, Tailwind compilation, hot module replacement, DevTools inspector, profiler, and cross-platform packaging.

## Prerequisites

- Blood `0.0.23` (`blood --version`)
- Clang 16+
- Node.js 22+ (for TypeScript packages, bundler, and browser tests)

## Quick verify

```sh
blood check
blood test
blood lint
```

## License

MIT. See [LICENSE](LICENSE).
