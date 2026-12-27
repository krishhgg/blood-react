# Wasm text probe

Wasm text probe drives `./spikes/wasm-text-probe/run.sh` to compile `pkg/web_text_probe` into a zero-import `wasm32-unknown-unknown` binary, execute the headless Chromium batched text measurement, caret round-trip, `memory.grow`, and Canvas2D/OffscreenCanvas/WebGL2/WebGPU rendering parity suite against validated reference OpenType/TrueType/TTC fonts (including standalone JP OTF), run `--allow-missing-fonts` partial smoke checks when fonts are absent, and execute `font_validator_test.mjs` across 8 positive and negative font validation regressions.

## Sub-features

- `wasm-zero-import-build` compiles `pkg/web_text_probe` to `wasm32-unknown-unknown --emit cdylib` across optimization profiles and verifies `imports=0` with exact raw and gzipped byte sizes.
- `wasm-browser-suite-full` runs `./spikes/wasm-text-probe/run.sh` in headless Chromium against validated Noto and EB Garamond reference fonts (accepting either `NotoSansCJK-Regular.ttc` or a standalone JP OTF) and records round counts, shaping error deltas, caret round trips, `memory.grow` safety, and rendering parity.
- `wasm-allow-missing-fonts` runs `./spikes/wasm-text-probe/run.sh --allow-missing-fonts` as a partial smoke check when reference fonts are not installed, marking affected script rows `UNAVAILABLE` and skipping the full reference-font validator step.
- `wasm-standalone-jp-otf` runs both `runner.mjs` and `font_validator_test.mjs` with a standalone Japanese OTF/TTF (`NotoSansCJKjp-Regular.otf`, `NotoSansJP-Regular.otf`, or `NotoSansJP-Regular.ttf`) in place of `NotoSansCJK-Regular.ttc`.
- `wasm-font-validator` runs `spikes/wasm-text-probe/src/font_validator_test.mjs` to check valid reference fonts, repacked TTC checksum `0xB1B0AFBA`, and 7 fail-closed negative OpenType/TTC/cmap fixtures.

## How to get to it (user POV)

- Run `./spikes/wasm-text-probe/run.sh` (optionally with `--font-dir <dir>` or `SPIKE_FONT_DIR=<dir>`, and `SPIKE_JSON_OUT=<path>`) from the repository root for the full Wasm build, Chromium suite, and font validator run.
- Run `./spikes/wasm-text-probe/run.sh --allow-missing-fonts` (optionally with `--no-system-fonts`) from the repository root for a partial smoke run without the full reference font set.
- Run `node spikes/wasm-text-probe/src/font_validator_test.mjs --wasm spikes/wasm-text-probe/build/web_text_probe.wasm` (optionally with `--font-dir <dir>` or `--no-system-fonts`) from the repository root to verify all 8 OpenType/TTC positive and negative validator cases directly.
- Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/web_text_probe` from the repository root to verify the native Blood unit tests for `pkg/web_text_probe`.

## Driving it with spikes/wasm-text-probe/run.sh

Preconditions:

- `EVIDENCE_DIR` is exported for the current `RUN_ID`, and `"$EVIDENCE_DIR/wasm-text-probe"` is created with `mkdir -p "$EVIDENCE_DIR/wasm-text-probe"` before redirection (each recipe below includes `mkdir -p` so it can run standalone on a fresh `$EVIDENCE_DIR`).
- Blood `0.0.23` (`blood`), `wasm-ld`, Node.js `22+`, and a Chromium executable (Playwright cache, system Chromium, or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`) are available.
- For full mode and `font_validator_test.mjs`, the 6 validated reference font roles (`NotoSans-Regular.ttf`, `EBGaramond12-Regular.otf`, `NotoSansArabic-Regular.ttf`, `NotoSansDevanagari-Regular.ttf`, `NotoSansCJK-Regular.ttc` or standalone JP OTF `NotoSansCJKjp-Regular.otf` / `NotoSansJP-Regular.otf` / `NotoSansJP-Regular.ttf`, and `NotoColorEmoji.ttf`) are present in `/usr/share/fonts` or a directory passed via `--font-dir` or `SPIKE_FONT_DIR`.

- **Full end-to-end probe with reference fonts.** Run `mkdir -p "$EVIDENCE_DIR/wasm-text-probe" && SPIKE_JSON_OUT="$EVIDENCE_DIR/wasm-text-probe/results.json" ./spikes/wasm-text-probe/run.sh > "$EVIDENCE_DIR/wasm-text-probe/run-full.stdout.txt" 2> "$EVIDENCE_DIR/wasm-text-probe/run-full.stderr.txt"` (append `--font-dir <dir>` if fonts live outside `/usr/share/fonts`). Exit code is `0`, `run-full.stdout.txt` reports `imports=0` for every built `.wasm` artifact, `assertions_passed=...` from Chromium, and `ALL 8/8 FONT VALIDATOR REGRESSION CASES PASSED!`, and `results.json` is non-empty JSON with zero `UNAVAILABLE` rows.
- **Partial smoke mode without full reference fonts.** Run `mkdir -p "$EVIDENCE_DIR/wasm-text-probe" && ./spikes/wasm-text-probe/run.sh --no-system-fonts --allow-missing-fonts > "$EVIDENCE_DIR/wasm-text-probe/run-smoke.stdout.txt" 2> "$EVIDENCE_DIR/wasm-text-probe/run-smoke.stderr.txt"`. Exit code is `0`, `run-smoke.stdout.txt` marks affected script rows `[UNAVAILABLE: ...]` instead of `0 px`, and Step 5 prints `Skipping full reference-font validator regression suite because --allow-missing-fonts partial smoke-test mode was requested.`.
- **Standalone JP OTF verification.** Supply a font directory containing `NotoSansCJKjp-Regular.otf` (or `NotoSansJP-Regular.otf` or `NotoSansJP-Regular.ttf`) alongside the other five reference fonts and run `mkdir -p "$EVIDENCE_DIR/wasm-text-probe" && ./spikes/wasm-text-probe/run.sh --no-system-fonts --font-dir <jp-otf-font-dir> > "$EVIDENCE_DIR/wasm-text-probe/run-jp-otf.stdout.txt"`. Exit code is `0`, both `runner.mjs` and `font_validator_test.mjs` accept the standalone JP OTF without requiring `NotoSansCJK-Regular.ttc`, and all 8 validator regression cases pass.
- **Direct OpenType/TTC font validator suite.** Run `mkdir -p "$EVIDENCE_DIR/wasm-text-probe" && node spikes/wasm-text-probe/src/font_validator_test.mjs --wasm spikes/wasm-text-probe/build/web_text_probe.wasm > "$EVIDENCE_DIR/wasm-text-probe/font-validator.stdout.txt"` (pass `--font-dir <dir>` and optional `--no-system-fonts` when using a custom font directory). Exit code is `0` and stdout prints `PASS [1/8]` through `PASS [8/8]` followed by `ALL 8/8 FONT VALIDATOR REGRESSION CASES PASSED!`.
- **Proof (native Blood unit tests).** Run `mkdir -p "$EVIDENCE_DIR/wasm-text-probe" && BLOOD_NO_VERDICT_CACHE=1 blood test pkg/web_text_probe > "$EVIDENCE_DIR/wasm-text-probe/blood-test.stdout.txt"`. Exit code is `0` with `failed=0`, `skipped=0`, and `refused=0`.

## Gotchas

- `run.sh` needs both `wasm-ld` and a local Chromium binary; if either is missing on the current host, report the Wasm build or browser suite as blocked with the exact command and error instead of claiming it passed.
- By default `runner.mjs` fails closed if any of the 6 reference font roles is missing or fails OpenType validation. Use `--allow-missing-fonts` only for partial smoke checks, and never report `UNAVAILABLE` rows or a skipped Step 5 as full verification.
- `./spikes/wasm-text-probe/run.sh` writes compiled `.wasm` artifacts into `spikes/wasm-text-probe/build/` and installs `playwright-core` into `spikes/wasm-text-probe/node_modules/` if absent; remove those disposable directories when returning to a clean checkout while keeping `$EVIDENCE_DIR/wasm-text-probe/` intact.
- Without `wasm-opt` on `PATH`, `run.sh` skips `-Oz` post-optimization and copies `web_text_probe_opts.wasm` (~114 KB raw instead of ~85 KB raw); both still verify `imports=0`.
