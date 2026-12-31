# Phase 0 spike: QuickJS-ng v0.19.0, React 18.3 and 19.3, and dedicated-thread concurrency

This document records the architecture, verification results, and measured performance of the Phase 0 QuickJS-ng integration spike (`pkg/js`, `pkg/js/spike`, and `third_party/quickjs-ng`).

> **This is a report on the Phase 0 prototype, not on the current code.** The coordinator, the buffer pool, their tests and the React fixtures that it describes are gone. [Two threads](scheduler-boundary.md#two-threads) describes what replaced them. The numbers below were not measured again, and `pkg/js` is now compiled with `-O2`.

## Architecture summary

### Vendored engine and narrow FFI boundary

- **Engine:** QuickJS-ng `v0.19.0`, unmodified upstream C sources vendored in `third_party/quickjs-ng/` and verified against the upstream `v0.19.0` tarball SHA-256 (`99e20b45dc75293abad3a795957de1a5302e16bdbc707c93550aaf20c9891baf`). See `third_party/quickjs-ng/UPSTREAM.md` and `THIRD-PARTY-NOTICES.md`.
- **Compilation model:** `pkg/js/package.blood` compiles `c/breact_qjs.c` and four forwarding units (`c/qjs_quickjs.c`, `c/qjs_dtoa.c`, `c/qjs_libregexp.c`, `c/qjs_libunicode.c`) via `Ffi.common.c_sources` with `-Os`. No external shared libraries or DLLs are required. On macOS arm64, `otool -L` on the stripped spike executable lists only Apple system frameworks, `libSystem.B.dylib`, and `libobjc.A.dylib`.
- **Blood service contract:** `pkg/js/src/service.blood` defines `breact.JsRuntime`, implemented by `breact.js.QuickJs` over `breact.js.QjsHost`. Runtime handles (`breact.js.RuntimeHandle`) are linear types so every opened JS thread must be explicitly closed with `breact.JsRuntime.close(move handle)`.

### Dedicated OS JS thread and 2 MB stack

- QuickJS `JSRuntime` and `JSContext` are created, executed, and destroyed exclusively on a dedicated OS thread spawned by `breact_qjs_open`. No QuickJS C API function is ever called from the UI thread.
- The thread is created with an explicit stack size via `pthread_attr_setstacksize` on POSIX (and `_beginthreadex` with `STACK_SIZE_PARAM_IS_A_RESERVATION` on Windows), sized to at least 2 MiB plus headroom above `JS_SetMaxStackSize(rt, 2 * 1024 * 1024)` so infinite JS recursion throws a catchable `RangeError` rather than faulting on the OS guard page.
- On macOS arm64, where default secondary `pthread` stacks are 512 KiB, `RuntimeStats.actual_os_stack_bytes` confirms at least 2,097,152 bytes at runtime, and both 500-frame recursive JS calls and 150-level nested React component trees execute without overflow under normal, ASan, and TSan builds.

### Three-buffer detach-safe ownership state machine

Commit payloads pass from JS to the C host pool through a fixed pool of three backing buffers (`BREACT_BUFFER_POOL_SIZE = 3`, default 64 KiB each). `JS_DetachArrayBuffer` transfers buffer ownership out of JS with no JS-side copy; across the C-to-Blood FFI boundary, `breact_qjs_read_ui_buffer` (`pkg/js/c/breact_qjs.c`) copies the committed byte slice into a Blood-owned `Vec<u8>` while the slot is `UiOwned`. Each slot transitions through five explicit states guarded by a single runtime mutex:

```text
Recycled -> JsOwned -> DetachingForCommit -> InFlightToUi -> UiOwned -> Recycled
               |
               +--> (GC finalizer or ArrayBuffer.prototype.transfer(0)) --> Recycled
```

QuickJS-ng's `JS_DetachArrayBuffer` (`third_party/quickjs-ng/quickjs.c:60278-60306`) synchronously invokes the `ArrayBuffer` `realloc_func(rt, opaque, ptr, 0)` callback during detach, which uses the same size-0 signature as ordinary GC finalization (`js_array_buffer_finalizer`) and `ArrayBuffer.prototype.transfer(0)`. `breact_ab_realloc` disambiguates these paths explicitly:

1. In `DetachingForCommit`, the size-0 callback sets `detach_cb_seen = 1` and leaves the backing buffer intact so `js_breact_commit_apply` hands ownership to `InFlightToUi` after `JS_DetachArrayBuffer` has cleared the buffer pointer and neutered all attached `TypedArray` and `DataView` instances.
2. In `JsOwned`, a size-0 callback comes from GC reclamation, runtime teardown, or JS-initiated `transfer(0)`. It transitions the slot directly back to `Recycled`, signals `pool_cv`, and never enqueues a commit to the UI thread.
3. Resizing requests (`size != 0`, such as `ab.transfer(128)`) return `NULL` so fixed-capacity pool memory is never reallocated out from under the pool.
4. Backing memory is allocated once at runtime open and freed once in `breact_qjs_close` after the JS thread has joined.

### Host event loop and trusted bytecode envelope

- **Event loop:** The dedicated JS thread provides monotonic `performance.now()`, native `queueMicrotask` via `JS_EnqueueJob`, a host macrotask FIFO `MessageChannel` (never shimmed with `queueMicrotask`, with `setImmediate` intentionally absent so React's scheduler uses `MessageChannel`), monotonic `setTimeout` and `clearTimeout`, `requestAnimationFrame` and `cancelAnimationFrame` driven by host vsync or fallback interval, and `console.log`/`warn`/`error`. Every macrotask drains all microtasks before the next macrotask executes.
- **Bytecode envelope (`BRBC`):** `compile_bytecode` compiles source with `JS_EVAL_FLAG_COMPILE_ONLY`, serializes with `JS_WriteObject(..., JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE)`, and prepends a 20-byte header containing magic `"BRBC"`, format version `1`, exact QuickJS-ng version bytes (`0.19.0`), pointer-width and endianness tag, trusted flag, payload length, and FNV-1a 32-bit checksum. `eval_bytecode` validates the header, exact engine version tag, length, and checksum before calling `JS_ReadObject`. Deserialization remains trusted-only per QuickJS-ng's `quickjs.h` contract.

### Per-root Apply, Measure, and Present synchronization

- Each React root tracks `(root.id, root.epoch, root.latestCommit, root.alive)` independently.
- `resetAfterCommit` encodes binary tree ops into an acquired pool buffer, detaches it via `__breact_commit_apply`, and schedules a `queueMicrotask` that authorizes `Present` only when `root.alive && root.epoch === epochAtCommit && commitSeq === root.latestCommit`.
- Synchronous `useLayoutEffect` measurement calls `__breact_measure_sync(root_id, epoch, commit_seq, node_id)`, which blocks one-way on `measure_cv` without pumping QuickJS jobs or microtasks. When the UI thread applies commit `N`, measures layout, and replies `Ok`, `useLayoutEffect` schedules corrective commit `N+1`. The end-of-commit microtask for `N` sees `N !== root.latestCommit` and skips `Present`; only `N+1` is authorized.
- Concurrent resize (`Coordinator.resize_root`) bumps `root.epoch` and calls `breact_qjs_resize_root(root_id, old_epoch, new_epoch)`, waking any waiting old-epoch `Measure` immediately with `MeasureStatus.Closed` and posting `MSG_ROOT_RESIZED` while keeping `root.alive = true` and preserving live-root structural `Apply` commits across resize. Stale-epoch `Present` authorizations are rejected; if an initial measurement was aborted by resize, presentation stays suppressed across any consecutive resize notifications (`1 -> 2 -> 3`) until a `useLayoutEffect` measurement on the current live `root.epoch` succeeds (`MeasureStatus.Ok`), after which the corrective commit authorizes `Present` on the live epoch (and non-aborted live roots re-authorize `Present` on `new_epoch`). Window close (`Coordinator.close_root`) marks `alive = false` and calls `cancel_root` (`MSG_ROOT_CLOSED`), waking any waiting `Measure` with `MeasureStatus.Closed` and rejecting all further commits and present authorizations.
- Input dispatch checks `node.prevent_default_mask`: masked events queue asynchronously via `post_message` without blocking or mutating local UI state; unmasked edits apply optimistically on the UI thread, increment `node.edit_rev`, and ignore stale JS commits with `ack_edit_rev < node.edit_rev`. Sequential identical allowed inputs acknowledge every revision immediately, while rapid back-to-back inputs batched within a single render coalesce to the latest state revision (with all masked `OP_EVENT_ACK` entries preserved).

## Measured results

All measurements were collected on macOS arm64 (Apple silicon) with Blood `0.0.23` and Clang.

### Stripped binary size and QuickJS-ng `-Os` vs `-O2` contribution

The spike executable (`breact.js.spike.main`) links the Blood runtime, `pkg/js` (QuickJS-ng `v0.19.0` + `breact_qjs.c`), and Blood `ui` (native AppKit, Metal, and CoreText host). Sizes are reported in decimal MB (`bytes / 1,000,000`) alongside exact byte counts.

| Build configuration | Unstripped (bytes) | Stripped (bytes) | Stripped (decimal MB) | Stripped `__TEXT` (bytes) | Delta vs `-Os` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blood `--opt s --lto full`, QuickJS-ng `-Os` | 1,827,339 | 1,826,624 | 1.83 MB | 1,687,552 | baseline |
| Blood `--opt s --lto full`, QuickJS-ng `-O2` | 2,091,378 | 2,089,376 | 2.09 MB | 1,949,696 | +262,752 B (+0.26 MB, +14.4%) |
| Blood `--release`, QuickJS-ng `-Os` | 2,044,566 | 2,042,528 | 2.04 MB | 1,900,544 | baseline |
| Blood `--release`, QuickJS-ng `-O2` | 2,308,637 | 2,305,312 | 2.31 MB | 2,162,688 | +262,784 B (+0.26 MB, +12.9%) |

Object-file section breakdown (`size`) for the five C translation units in `pkg/js/c/`:

| Translation unit | `-Os` `__TEXT` (B) | `-Os` total (B) | `-O2` `__TEXT` (B) | `-O2` total (B) | `-O2 - -Os` total (B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `qjs_quickjs.o` | 569,043 | 650,843 | 826,885 | 915,061 | +264,218 |
| `qjs_libunicode.o` | 57,147 | 59,443 | 63,139 | 65,243 | +5,800 |
| `qjs_libregexp.o` | 27,129 | 29,065 | 32,253 | 34,061 | +4,996 |
| `qjs_dtoa.o` | 8,619 | 9,323 | 11,610 | 12,154 | +2,831 |
| **QuickJS-ng subtotal** | **661,938** | **748,674** | **933,887** | **1,026,519** | **+277,845 (+0.28 MB)** |
| `breact_qjs.o` | 20,728 | 24,016 | 24,680 | 27,840 | +3,824 |
| **C runtime total** | **682,666** | **772,690** | **958,567** | **1,054,359** | **+281,669 (+0.28 MB)** |

Bundle sizes (minified production bundles including `react`, `react-reconciler`, `scheduler`, and the Blood React spike host config):

| Fixture | Source JS (bytes) | Precompiled `.brbc` bytecode (bytes) | Packaged total with `--opt s --lto full` stripped binary |
| --- | ---: | ---: | ---: |
| React 18.3.1 (`react-reconciler@0.29.2`) | 113,808 | 129,145 | 1.96 MB decimal (bytecode) / 1.94 MB (source) |
| React 19.3.1 (`react-reconciler@0.34.0`) | 153,904 | 178,387 | 2.00 MB decimal (bytecode) / 1.98 MB (source) |

Compiling QuickJS-ng with `-Os` saves 262.8 KB in the stripped executable (0.26 MB decimal) and stays well under the 5 MB packaged desktop target.

### Cold startup to first presented React frame (`N = 35` cold OS processes each)

Each configuration ran 35 separate OS process launches (`subprocess.Popen` + `os.wait4`). Every run (`35/35` per configuration) opened a live macOS headless Metal `ui.Window` (`host_live=true`), mounted React, decoded the binary commit buffer, built a `ui.Scene`, and executed `present_offscreen`.

| Configuration (`N = 35`) | JS load p50 / p95 / range (ms) | In-process total p50 / p95 / range (ms) | End-to-end wall p50 / p95 / range (ms) |
| --- | --- | --- | --- |
| React 19.3.1 source (`-Os`) | 8.225 / 10.886 / [7.482, 13.251] | 31.317 / 41.298 / [26.728, 42.462] | 38.791 / 48.832 / [33.831, 288.595] |
| React 19.3.1 bytecode (`-Os`) | 0.932 / 1.261 / [0.860, 1.389] | 21.362 / 26.101 / [18.275, 36.081] | 27.986 / 33.407 / [25.424, 44.323] |
| React 18.3.1 source (`-Os`) | 6.191 / 7.880 / [5.435, 10.399] | 28.877 / 38.657 / [22.399, 53.325] | 36.193 / 49.320 / [28.797, 64.273] |
| React 18.3.1 bytecode (`-Os`) | 0.721 / 1.128 / [0.647, 8.233] | 23.341 / 47.397 / [17.492, 93.960] | 30.284 / 76.235 / [24.043, 148.069] |
| React 19.3.1 source (`-O2`) | 9.193 / 12.982 / [7.618, 16.890] | 38.503 / 66.138 / [29.580, 153.075] | 48.204 / 78.619 / [37.180, 422.154] |
| React 19.3.1 bytecode (`-O2`) | 0.958 / 1.297 / [0.846, 2.200] | 23.040 / 30.828 / [20.894, 130.152] | 30.397 / 41.397 / [28.516, 144.711] |

Phase breakdown for React 19.3.1 bytecode (`-Os`, `N = 35` cold runs, p50):

| Stage | p50 (ms) | p95 (ms) | Range (ms) |
| --- | ---: | ---: | --- |
| QuickJS-ng runtime + 2 MB OS thread startup (`open_ms`) | 0.215 | 0.272 | [0.201, 0.405] |
| Precompiled bytecode validation + eval (`load_ms`) | 0.932 | 1.261 | [0.860, 1.389] |
| React 19.3.1 mount + detach-safe commit + `Apply`/`PresentAuth` (`commit_ms`) | 0.129 | 0.203 | [0.108, 0.255] |
| Headless `ui.Window` open + `ui.Scene` step + offscreen Metal present (`present_ms`) | 19.684 | 24.724 | [17.051, 34.791] |
| In-process total (`inproc_total_ms`) | 21.362 | 26.101 | [18.275, 36.081] |
| External process exec/dyld + teardown overhead (`wall - inproc`) | 6.624 | n/a | n/a |

**Key findings and limiters:**

1. Precompiled bytecode cuts JS load time by **8.8x** on React 19.3.1 (8.225 ms down to 0.932 ms p50) and **8.6x** on React 18.3.1 (6.191 ms down to 0.721 ms p50).
2. QuickJS-ng `-Os` is both smaller (-262.8 KB) and faster on cold load than `-O2` (0.932 ms vs 0.958 ms bytecode p50; 8.225 ms vs 9.193 ms source p50), so `-Os` is kept as the default in `pkg/js/package.blood`.
3. With bytecode, the entire JavaScript side from thread creation through React 19.3.1 first commit takes **1.28 ms** p50. Over 92% of in-process latency (19.68 ms p50) is macOS AppKit and Metal headless surface initialization inside `ui.Window.open`.
4. The first cold launch of a newly codesigned binary on macOS occasionally incurs a kernel code-signature verification outlier (seen in the `r19_source_os` max of 288.6 ms and `r19_source_o2` max of 422.2 ms). Steady cold runs with React 19.3.1 bytecode achieve 27.99 ms end-to-end wall p50 and 21.36 ms in-process p50.

### Memory footprint

| Metric (`N = 35` unless noted) | QuickJS `memory_used` p50 | QuickJS `malloc_size` p50 | QuickJS objects | Process peak RSS p50 / range (decimal MB) |
| --- | ---: | ---: | ---: | --- |
| React 19.3.1 bytecode + live Metal `ui.Window` | 602,066 B (0.60 MB) | 697,128 B (0.70 MB) | 968 | 28.97 MB / [28.80, 29.23] |
| React 19.3.1 source + live Metal `ui.Window` | 891,951 B (0.89 MB) | 1,011,320 B (1.01 MB) | 968 | 30.47 MB / [30.16, 30.83] |
| React 18.3.1 bytecode + live Metal `ui.Window` | 431,542 B (0.43 MB) | 496,744 B (0.50 MB) | 772 | 28.62 MB / [28.46, 29.08] |
| React 18.3.1 source + live Metal `ui.Window` | 533,558 B (0.53 MB) | 615,080 B (0.62 MB) | 772 | 29.82 MB / [29.43, 30.21] |
| JS-only (`--compile-bytecode`, no Metal init, `N = 15`) | n/a | n/a | n/a | 11.63 MB / [11.45, 12.12] |

**Limiter note:** Precompiled bytecode reduces QuickJS-ng heap usage by 32.5% on React 19.3.1 (0.60 MB vs 0.89 MB) by avoiding parser AST allocations and stripping function source strings. The three 64 KiB commit pool buffers add 192 KiB. Process peak RSS (`ru_maxrss`) climbs by ~17.3 MB when macOS initializes AppKit and Metal for the headless window, pushing startup peak RSS to 28.97 MB on macOS even though QuickJS-ng accounts for under 1 MB.

## Sanitizer and protocol verification results

All 55 workspace tests at PR #5 (`73666e3`: 1 `pkg/core`, 9 `pkg/host`, 15 `pkg/web_text_probe`, 28 `pkg/js/src`, 2 `pkg/js/spike`) pass under normal and ASan builds, and all 29 QuickJS/protocol and core tests (`pkg/core` and `pkg/js/src`) pass deterministically with 0 data races under TSan (run separately because Blood `0.0.23` does not combine `--asan` and `--tsan`):

| Command | Result |
| --- | --- |
| `blood check` | `ok: check` |
| `blood lint` | `ok: 0 lint findings` (`blood-lint.json` unchanged: `{"lexicon": true}`) |
| `blood test` | 55/55 workspace tests passed (31/31 in `pkg/core`, `pkg/js`, `pkg/js/spike`), 0 failed, 0 skipped |
| `blood test --asan` | 55/55 workspace tests passed, 0 leaks, 0 memory errors |
| `blood test --tsan pkg/core pkg/js/src` | 29/29 passed deterministically, 0 data races |

**macOS TSan scope note:** Scoping `--tsan` to `pkg/core pkg/js/src` exercises every QuickJS-ng, dedicated-thread, buffer-pool, and React 18/19 protocol test deterministically without Metal. On macOS, tests that invoke live headless Metal rendering via upstream Blood `pkg/ui` (`pkg/host` and `pkg/js/spike`, which sits inside `pkg/js/`) can intermittently hit an upstream Apple Metal ObjC-block TSan warning inside `__ui_metal_render_frame_block_invoke` / `MTLCommandBuffer`.

### React 18.3.1 and React 19.3.1 protocol trace matrix

| Scenario | React 18.3.1 (`0.29.2`) | React 19.3.1 (`0.34.0`) | Verified invariants |
| --- | --- | --- | --- |
| (a) Synchronous `useLayoutEffect` `measure()` to corrective commit `N+1` (source and bytecode) | Pass | Pass | Trace records `measure-enter` then `measure-no-reentry` (no `measure-reentrant-bug`); `applied_commits == [1, 2]`, `presented_commits == [2]` (zero flicker of commit 1); final node width corrected from 100 to 140 |
| (b) Two independent roots (`A` and `B`) committing in the same tick | Pass | Pass | Both root 1 (`window-A`) and root 2 (`window-B`) receive `PresentAuth` with `commit_seq == 1`; neither suppresses the other |
| (c) Concurrent and consecutive resizes (epoch bumps) and window close cancel waiting `Measure`, and resized measuring roots recover cleanly | Pass | Pass | Waiting `Measure` wakes immediately with `MeasureStatus.Closed` (`measure-closed` trace); stale epoch 1 is never presented; pre-cancelled queued `MeasureRequest` drains cleanly in `step_once`; both single (`1 -> 2`) and consecutive (`1 -> 2 -> 3`) resizes during initial measurement keep presentation suppressed until `Measure` succeeds on the live epoch, then authorize a single corrected `PresentAuthorized` (`width == 140`, `corrected:140`) with zero unmeasured frames; window close marks `alive = false` and suppresses all further presentation |
| (d) `prevent_default_mask` async dispatch vs optimistic `edit_rev` edits and multi-root isolation | Pass | Pass | Masked `"x"` queues async to JS without local mutation and returns `prevented = true`; unmasked `"a"` then `"b"` apply immediately on UI (`edit_rev = 1, 2`) before JS replies; stale `ack_edit_rev < edit_rev` commits never overwrite newer UI text; two mounted input roots stay isolated and unmounting one removes its subtree recursively via `OP_REMOVE_NODE` without disrupting the other |
| Deep component tree on 2 MB JS stack | Pass | Pass | 150-level nested functional component tree with hooks renders to leaf `leaf:d0` under normal, ASan, and TSan |
| 3-buffer pool stress (GC drops, `transfer(0)`, same-length `transfer()`, resize rejection, saturation, backpressure storm, shutdown unblock) | Pass | Pass | `total_invalid_state_events == 0`; `total_commits == total_detach_commits == total_recycles`; GC and `transfer(0)` increment `total_gc_reclaims` without transferring to UI; double-recycle and read-after-recycle fail with `Error.InvalidState`; shutdown unblocks saturated JS waiter cleanly |
| Headless `ui.Window` first-frame presentation | Pass | Pass | Both React 18.3.1 and React 19.3.1 (source and bytecode) decode commits into `ui.Scene` and present via `ui.Window` |
