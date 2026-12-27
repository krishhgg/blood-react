# Blood React Benchmark Harness (Predeclared Measurement Contract)

This directory defines the reproducible measurement scripts and reporting contract for Blood React size, startup latency, and memory audits. Every public claim in `README.md` or release notes must be backed by JSON artifacts emitted by this harness under these rules.

## Predeclared Rules

1. **Decimal megabytes only (`1 MB = 1,000,000 bytes`, `1 KB = 1,000 bytes`):**
   - Never silently report binary mebibytes (`MiB = 1,048,576 bytes`) as `MB`.
   - When quoting OS or GPU allocator pool granularities defined in powers of two (for example, `wgpu-native`'s `128 MiB` initial device heap block), label them explicitly as `MiB`.
2. **Three-tier size accounting (`run-size-audit.sh`):**
   - Every size audit dereferences symlinks (failing closed on dangling symlinks, symlink cycles, and unreadable directories or files) and reports **installed bytes** (uncompressed files on disk), **packaged bytes** (complete distributable payload excluding separated debug sidecars such as `.pdb`/`.dwp`/`.debug`/`.dSYM`), and **download bytes** (`xz -9`, `zstd -19`, and `gzip -9` computed over the **exact same non-debug packaged file manifest**, or an explicit release archive).
   - Desktop audits fail closed if a payload contains **zero inspectable native binaries** or if `scripts/audit-no-webview.sh` detects any Chromium, Electron, CEF, WebKit, WKWebView, WebView2, or `libwebkit` library (direct, transitive, or delay-loaded) or forbidden imported symbol.
   - Predeclared engineering targets:
     - Desktop packaged/installed ceiling: **`<= 5.00 MB` (`5,000,000` bytes)**
     - WebAssembly raw runtime ceiling: **`< 1.00 MB` (`1,000,000` bytes)**
3. **Startup latency (`run-startup.mjs`):**
   - **Release-eligible runs require `n >= 100` measured iterations** per target with zero measured or warmup failures. Every run explicitly emits `release_eligible` and concrete `ineligibility_reasons`:
     - `cold_page_cache` requires `warmup === 0` AND a verified `--cache-drop-cmd` succeeding before every measured trial.
     - `warm_page_cache` requires `warmup >= 1` with zero warmup failures (failed warmups are always recorded and fail closed).
   - When comparing multiple candidates, execution order is **randomized/interleaved** across targets using a recorded deterministic PRNG seed so CPU frequency scaling, thermal throttling, or OS cache drift cannot bias one candidate.
   - On `--ready-marker`, the harness captures the exact nanosecond marker timestamp and still waits for child termination (`SIGTERM` -> bounded `--cleanup-grace-ms` -> `SIGKILL`) before advancing, preventing overlapping process launches.
   - Reports **`p50`, `p95`, `p99`, `min`, `max`, `mean`, `stddev`, `iqr`, sample count `n`, failure count, warmup failure count, hardware profile, target event (`process_exit` vs `ready_marker`), and cache state (`warm_page_cache` | `cold_page_cache` | `uncontrolled`)**.
   - Never drop outliers, never report best-of-N, and never claim cold startup when OS file caches were warmed without verified cache eviction.
4. **Memory footprint separation:**
   - Process memory measurements must explicitly record the OS-native metric rather than conflating shared system frameworks with per-app memory:
     - **macOS:** `phys_footprint` (`footprint` / `task_vm_info.phys_footprint`) reported alongside `RSS`.
     - **Linux:** `PSS` (Proportional Set Size from `/proc/<pid>/smaps_rollup`) and `Private_Dirty` reported alongside `RSS`.
     - **Windows:** `Private Working Set` (`WorkingSetPrivate`) and `Commit` reported alongside total `WorkingSet`.
   - Target budget: `< 20 MB` (`20,000,000` bytes) idle memory.
5. **Privacy / artifact hygiene:**
   - Harness JSON outputs never emit hostnames, usernames, local home directories, IP addresses, or raw filesystem paths (spawn errors are emitted strictly as structured error codes + sanitized target basenames).

## Self-tests

```sh
bash scripts/audit-no-webview.sh --self-test
bash benchmarks/harness/run-size-audit.sh --self-test
node benchmarks/harness/run-startup.mjs --self-test
```

## Scripts

### `run-size-audit.sh`

Measures installed, packaged, and compressed download sizes (decimal MB and exact bytes) and runs `scripts/audit-no-webview.sh` on native binaries inside the target.

```sh
# Audit a desktop executable or app directory
benchmarks/harness/run-size-audit.sh --kind desktop --name demo-linux ./dist/demo

# Audit a raw WebAssembly artifact
benchmarks/harness/run-size-audit.sh --kind wasm --name core-wasm ./dist/breact.wasm

# Include a pre-built release archive for exact download bytes
benchmarks/harness/run-size-audit.sh --kind desktop --archive ./dist/demo.tar.xz ./dist/demo
```

### `run-startup.mjs`

Runs randomized, interleaved startup latency measurements with nanosecond monotonic timing (`process.hrtime.bigint()`) and emits structured JSON statistics.

```sh
# Release-grade measurement (100 measured runs + 5 warmup runs)
node benchmarks/harness/run-startup.mjs --runs 100 --warmup 5 --cache-state warm_page_cache -- ./dist/demo --exit-after-first-frame

# Smoke check (automatically marked release_eligible: false; portable across macOS, Linux, and Windows)
node benchmarks/harness/run-startup.mjs --runs 10 -- node -e "process.exit(0)"

# Interleaved comparison of two candidates with explicit ready marker
node benchmarks/harness/run-startup.mjs --runs 100 --warmup 5 --seed 42 \
  --ready-marker "FIRST_FRAME" \
  --target blood-react=./dist/demo \
  --target baseline=./dist/baseline
```

## Sample JSON Output Schemas

### Size Audit Schema (`run-size-audit.sh`)

```json
{
  "schema_version": "blood-react.size-audit.v1",
  "timestamp_utc": "2026-12-27T00:00:00Z",
  "name": "demo-linux",
  "target_kind": "desktop",
  "unit_system": "decimal_mb (1 MB = 1,000,000 bytes)",
  "environment": {
    "os": "Linux",
    "arch": "aarch64"
  },
  "totals": {
    "file_count": 2,
    "installed_bytes": 1850000,
    "installed_mb": 1.85,
    "packaged_bytes": 1850000,
    "packaged_mb": 1.85,
    "download_bytes": {
      "provided_archive": null,
      "xz_9": 612400,
      "zstd_19": 698100,
      "gzip_9": 841200
    },
    "download_mb": {
      "provided_archive": null,
      "xz_9": 0.612,
      "zstd_19": 0.698,
      "gzip_9": 0.841
    }
  },
  "budget": {
    "metric": "packaged_bytes",
    "limit_bytes": 5000000,
    "limit_mb": 5.0,
    "within_budget": true
  },
  "no_webview_audit": {
    "executed": true,
    "passed": true,
    "checked_binaries": 1
  }
}
```

### Startup Latency Schema (`run-startup.mjs`)

```json
{
  "schema_version": "blood-react.startup-bench.v1",
  "timestamp_utc": "2026-12-27T00:00:00Z",
  "mode": "release",
  "release_eligible": true,
  "required_release_runs": 100,
  "seed": 1337,
  "measurement_event": "process_exit",
  "cache_state": "warm_page_cache",
  "warmup_runs_per_target": 5,
  "measured_runs_per_target": 100,
  "hardware": {
    "platform": "linux",
    "arch": "arm64",
    "os_release": "6.x",
    "cpu_model": "ARM64",
    "cpu_count": 16,
    "total_memory_mb": 64000,
    "node_version": "v22.24.0"
  },
  "memory_contract": {
    "macos": "phys_footprint + rss",
    "linux": "pss + private_dirty + rss",
    "windows": "private_working_set + commit + working_set",
    "captured_in_this_run": false
  },
  "results": [
    {
      "name": "demo",
      "runs_requested": 100,
      "runs_succeeded": 100,
      "runs_failed": 0,
      "unit": "ms",
      "percentile_method": "nearest_rank",
      "stats": {
        "min": 1.12,
        "p50": 1.48,
        "p95": 1.89,
        "p99": 2.15,
        "max": 2.41,
        "mean": 1.51,
        "stddev": 0.22,
        "iqr": 0.24
      }
    }
  ],
  "contract_warnings": []
}
```
