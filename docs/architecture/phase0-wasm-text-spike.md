# Phase 0 (`T0.5`) — Zero-Import Wasm Pre-Layout Batched Text Measurement & Browser Shaping Feasibility Spike

## Executive Summary

This report empirically validates Blood React's **zero-import WebAssembly pre-layout batched text measurement protocol** (`probe_prepare` -> `NEED_TEXT` -> browser `CanvasRenderingContext2D.measureText` -> `probe_supply_metrics` -> `probe_layout` -> `probe_read_layout`) before freezing the Phase 1 wire ABI and designing the Phase 2 WebGPU text renderer.

**Verdict: FEASIBLE — with concrete ABI, caret-shaping, and renderer design requirements validated by real browser measurements.**

Key measured outcomes (compiled with Blood `0.0.23`, LLVM/LLD `18.1.3`, Binaryen `wasm-opt 108`, executed inside headless `Chromium 161.0.8219.4` on Linux ARM64 with true subpixel Fontconfig slight-hinting metrics and verified reference OpenType/TrueType shaping fonts: Noto Sans, EB Garamond, Noto Sans Arabic, Noto Sans Devanagari, Noto Sans CJK, and Noto Color Emoji):

1. **Zero Wasm imports & compact binary size**: `pkg/web_text_probe` compiles cleanly to `wasm32-unknown-unknown --emit cdylib` with **`WebAssembly.Module.imports(mod).length === 0`**, **`84,904` bytes raw (`38,176` bytes / `37.3 KiB` gzipped)** at `--opt z --lto full` + `wasm-opt -Oz` with Wasm 2.0 feature flags (`113,619` B raw / `39,719` B gzipped at plain `--opt s`, `131,112` B raw / `43,047` B gzipped at `--opt 2`), including collision-safe UTF-8 cache buckets, monotonic `batch_id`/`request_id` replay protection, full >256-grapheme mid-word breaking, terminal newline line/caret emission, and UAX #29 GB9c Indic ZWJ/ZWNJ rules.
2. **Round counts are bounded and predictable (`0–2` rounds for standard layouts, `3` rounds for compound edge cases)**: Warm cache and ancestor-width resizes above `min-content` run in **0 rounds**; cold word wrapping and webfont/DPI epoch bumps run in **1 round**; ellipsis truncation, mid-word breaking (including 300-char unbroken ASCII words), whole-line verification, and caret computation run in **2 rounds**; combined cold-cache mid-word break + downstream line-2 ellipsis (or >256 distinct-grapheme unbroken words / whole-line shaping expansion refitting) takes **3 rounds**, bounded deterministically by `MAX_ROUNDS = 6` with explicit `OUT_FLAG_ROUND_CAP_EXHAUSTED` signaling (never falsely marking unverified lines `OUT_FLAG_WHOLE_LINE_VERIFIED`).
3. **Word-level summing is NOT sufficient on all scripts (`> 0.5 px` error found on CJK brackets and on every mid-word/grapheme/codepoint split)**:
   - **Codepoint summing** fails catastrophically (`+5.8` to `+263.0 px` error on Latin kerning/ligatures, Arabic, Devanagari, and Emoji ZWJ).
   - **Grapheme-cluster summing** fixes Devanagari (`0.000 px`) and Emoji ZWJ (`0.000 px`), but still fails badly on **Latin kerning (`+17.7` to `+35.4 px`)**, **Latin ligatures (`+8.8` to `+17.6 px`)**, **Arabic joining (`+34.1` to `+123.1 px`)**, and **CJK fullwidth punctuation (`+8.32 px`)**.
   - **Word/token summing** achieves `0.000 px` error on space-delimited Latin, Arabic, Devanagari, and Emoji on Chromium subpixel Canvas2D, **but STILL hits `+8.000 px` error (`> 0.5 px`) on CJK text with fullwidth brackets** (`「日本語」（テキスト）の『折り返し』テスト。`) due to OpenType contextual half-width spacing across split tokens, and loses intra-word shaping on any mid-word break.
   - **Phase 2 conclusion**: Keep word/token batching in Round 1 for fast candidate wrapping, and **require Round-2 whole-line measurement** (`TEXT_FLAG_VERIFY_LINES`) for CJK with punctuation, mid-word breaks, ellipsis candidates (`prefix + "…"`), caret prefixes, and cross-platform subpixel accuracy.
4. **UTF-8 <-> UTF-16 caret round trips match browser ICU `Intl.Segmenter` 100% — and uncovered a key Arabic caret shaping requirement**:
   - All `8/8` multi-script test cases (`45/45` boundaries, including NFD `e\u0301`, 25B/11u ZWJ emoji `👨‍👩‍👧‍👦`, Devanagari conjuncts `क्षत्रिय`, Devanagari Virama+ZWJ `क + ् + ZWJ + ष` -> `[0, 4]`, Devanagari Virama+ZWNJ `क + ् + ZWNJ + ष` -> `[0, 3, 4]`, Arabic `مرحبا`, and CJK) passed strict `Intl.Segmenter` equality assertions, `0` UTF-8/UTF-16 mismatches, `<= 0.0002 px` max x-error, and non-trivial quarter-span & out-of-bounds hit-test assertions.
   - **Arabic medial-joining caret discovery**: Measuring raw cumulative prefix `"مرحب"` of `"مرحبا"` forces `ب` into wide final form (`51.26 px > 42.08 px` full word!), causing a `-9.18 px` non-monotonic caret regression. Appending `ZWJ (U+200D)` on interior Arabic-joining boundaries (`"مرحب\u200D"` -> `36.26 px`) preserves medial joining form and restores strictly monotonic, accurate caret positions (`10.50 < 18.42 < 29.40 < 36.26 < 42.08 px`).
5. **Wasm `memory.grow` safety verified across 13 growth transitions**: Both explicit `2 MiB` `probe_alloc` growth (`1.12 MiB -> 3.12 MiB`) and internal Blood allocator growth from an 80-node `1.56 MiB` UTF-8 tree (`3.12 MiB -> 15.94 MiB`) safely detached old `ArrayBuffer`s and reacquired views with zero errors.
6. **Browser rendering parity proven end-to-end (Canvas2D = OffscreenCanvas = WebGL2 = WebGPU)**: `HTMLCanvasElement` vs `OffscreenCanvas` had **`0` diff pixels** across all 5 scripts; `WebGL2` `texImage2D` had **`0` diff pixels** across all 5 scripts; `WebGPU` `copyExternalImageToTexture` had **`0` diff pixels** on all 4 monochrome vector scripts (Latin, Arabic, Devanagari, CJK) and `1` pixel (`maxChannelDelta = 1` LSB out of `40,960` pixels) on color emoji unpremultiplication. Rasterized ink matched `measureText` bounding boxes within `0.000–0.289 px` on all vector fonts, while naive per-codepoint rendering diverged by `24–175 px` of ink width.

---

## 1. Test Environment & Reproduction

| Component | Exact Version / Detail |
|---|---|
| Blood toolchain | `blood 0.0.23` (`caps: []`, pure Blood, zero `pkg/ui`, `pkg/image`, `pkg/svg`) |
| Compiler / Linker | `clang 18.1.3`, `wasm-ld (LLD 18.1.3)` |
| Wasm post-optimizer | Binaryen `wasm-opt 108` (`--enable-simd --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals`) |
| Browser engine | Headless `Chromium 161.0.8219.4` (Blink + HarfBuzz + Skia + FreeType subpixel slight hinting + Dawn WebGPU + ANGLE SwiftShader WebGL2) |
| Verified reference fonts | `NotoSans-Regular.ttf`, `EBGaramond12-Regular.otf`, `NotoSansArabic-Regular.ttf`, `NotoSansDevanagari-Regular.ttf`, `NotoSansCJK-Regular.ttc` (or standalone JP OTF; TTC JP face repacked into spec-valid standalone SFNT with recomputed table checksums & `head.checkSumAdjustment`, loaded via `FontFace`), `NotoColorEmoji.ttf` — validated fail-closed by `src/font_validator.mjs` (full-TTC face validation, strict `name.length` bounds, exact family matching, direct OpenType `cmap` code-point coverage in the single preferred Unicode subtable `(3,10)` fmt-12 > `(0,4)` fmt-12 > `(3,1)` fmt-4 > `(0,3)` fmt-4 without subtable unioning, overflow-safe alignment, plus Chromium `FontFace` OTS & CJK canvas tofu checks; `--allow-missing-fonts` marks affected wrapping, shaping, caret, and parity rows `unavailable`) |
| Automated assertions | `16/16` native Blood unit tests (measured at PR #3 / `a114625`, covering `pkg/core` and `pkg/web_text_probe`) + `464/464` Chromium browser assertions + `8/8` positive/negative OpenType/TTC font validator regressions (`0` failures) |

Reproduce end-to-end from the repository root:

```bash
./spikes/wasm-text-probe/run.sh
```

Pass `SPIKE_FONT_DIR=/path/to/fonts ./spikes/wasm-text-probe/run.sh` (or `--font-dir /path/to/fonts`) when Noto/EB Garamond fonts live outside `/usr/share/fonts`. Without valid reference fonts installed, `runner.mjs` fails closed by default; pass `--allow-missing-fonts` only for partial smoke checks (affected wrapping, shaping, caret, and rendering parity rows report `status: "unavailable"` rather than `0 px`, and Step 5 is skipped so partial smoke runs exit `0`). In full mode, `run.sh` also runs `src/font_validator_test.mjs`, covering genuine font + `0xB1B0AFBA` repacked SFNT checksum verification alongside 7 negative fixtures (ASCII-only `Noto Sans CJK JP` subset + distinct CJK fallback, renamed `Noto Sans Arabic`, `Noto Sans CJK SC`-only TTC/OTF, truncated `name` table, TTC with corrupt `0xffffffff` second face offset, 16-byte TTC stub + distinct CJK fallback, and conflicting `cmap` where BMP CJK is present in `(3,1)` format-4 but omitted from preferred `(3,10)` format-12).

---

## 2. Compiled Wasm Binary Size & Zero-Import Verification

All builds target `wasm32-unknown-unknown --emit cdylib` from `pkg/web_text_probe` (Blood runtime allocator, `std.hot` generational handle store, collision-safe `Map<MeasureKey, Vec<CacheEntry>>`, monotonic `batch_id`/`request_id` replay fence, UAX #29 GB9c/GB11 grapheme clusterer, UTF-8/UTF-16 offset converter, FlexRow/FlexCol/Grid layout tree, batched wire codec, unbounded-length mid-word breaker, terminal-newline line/caret handling, ellipsis/whole-line/caret passes).

| Build Configuration | Raw Bytes | Gzip (`-9`) Bytes | Gzip KiB | `imports.length` | `exports.length` |
|---|---:|---:|---:|---:|---:|
| `blood build --opt 2` | 131,112 | 43,047 | 42.0 | `0` | 19 |
| `blood build --opt s` | 113,619 | 39,719 | 38.8 | `0` | 19 |
| `blood build --opt z` | 108,160 | 37,956 | 37.1 | `0` | 19 |
| `blood build --opt s --lto full` | 101,497 | 39,974 | 39.0 | `0` | 19 |
| `blood build --opt z --lto full` | 98,200 | 39,072 | 38.2 | `0` | 19 |
| `blood build --opt s` + `wasm-opt -Oz` | 95,678 | 41,495 | 40.5 | `0` | 19 |
| `blood build --opt z --lto full` + `wasm-opt -Oz` | **84,904** | **38,176** | **37.3** | **`0`** | 19 |

> **Toolchain note**: When running older Binaryen (`wasm-opt 108`), pass explicit Wasm 2.0 feature flags (`--enable-simd --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals`) rather than `--all-features`; `--all-features` on Binaryen 108 enables pre-standard 2022 WasmGC opcodes rejected by modern V8/Chromium.

Exported surface (19 symbols total, 0 imports):
- Blood runtime exports: `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, `__blood_last_trap_ptr`.
- Probe ABI exports: `probe_init`, `probe_destroy`, `probe_alloc`, `probe_free`, `probe_set_node_text`, `probe_set_node_container`, `probe_bump_font_epoch`, `probe_prepare`, `probe_supply_metrics`, `probe_layout`, `probe_read_layout`, `probe_req_buf_size`, `probe_copy_requests`, `probe_cache_stats`.

---

## 3. Measured Round Counts Across All Cases

All rows below were measured inside `Chromium 161.0.8219.4` driving `web_text_probe.wasm` via real `CanvasRenderingContext2D.measureText()`.

| Scenario | Rounds | Segments Measured | Lines | Measured Notes |
|---|---:|---:|---:|---|
| Nested `FlexCol -> Grid(2) -> FlexRow` (cold cache) | **1** | 26 | 3 | `min=105.1px`, `max=556.8px` |
| Nested `FlexCol -> Grid(2) -> FlexRow` (warm cache, same width) | **0** | 0 | 3 | `layoutGeneration` unchanged (`1 -> 1`), `CACHE_REUSED` |
| Ancestor width shrink `640px -> 420px` (above `min-content`, unchanged children) | **0** | 0 | 4 | `cacheHits +325`, `INVALIDATED_BY_WIDTH`, `gen 1 -> 2` |
| Ancestor width shrink `420px -> 260px` (forces mid-word break in inner FlexRow) | **1** | 20 | 7 | Only 20 new mid-word graphemes measured; `cacheHits +550`, `gen 2 -> 3` |
| Ellipsis truncation (`max_lines=1`, `avail=180px`) | **2** | 33 | 1 | `"Zero-import WebAsse…"` (`175.10px <= 180px`) |
| Overlong unbreakable word mid-word break (`avail=90px`) | **2** | 4 | 3 | `"Supercalifragilisticexpialidocious"` broken into 3 grapheme-safe lines |
| **300-char unbroken word mid-word break (`max_lines=0`, `avail=90px`)** | **2** | 11 | 27 | Exact contiguous coverage `0..300` bytes across 27 lines, `0` silent loss |
| **Mid-word break + `max_lines=2` ellipsis (cold cache)** | **3** | 50 | 2 | **R1**=words+`"…"`, **R2**=line-1 mid-word graphemes, **R3**=line-2 ellipsis (`"isticexpialido…"`) |
| Latin kerning/ligatures (EB Garamond) `[summed / verified]` | **1 / 2** | 11 / 14 | 3 | `avail=220px`, `max \|sum-shaped\| = 0.001px` |
| Latin NFD combining marks (`e\u0301`) `[summed / verified]` | **1 / 2** | 6 / 7 | 2 | `avail=160px`, `max \|sum-shaped\| = 0.000px` |
| Arabic RTL joining `[summed / verified]` | **1 / 2** | 8 / 10 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.001px` |
| Arabic + Latin mixed bidi `[summed / verified]` | **1 / 2** | 7 / 9 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.000px` |
| Devanagari conjuncts & matras `[summed / verified]` | **1 / 2** | 8 / 10 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.000px` |
| CJK line breaking + kinsoku `[summed / verified]` | **1 / 2** | 25 / 29 | 4 | `avail=150px`, `max \|sum-shaped\| = 0.001px` |
| Emoji ZWJ sequences `[summed / verified]` | **1 / 2** | 11 / 15 | 5 | `avail=140px`, `max \|sum-shaped\| = 0.001px` |
| `document.fonts` webfont load + `probe_bump_font_epoch` | **1** | 7 | 1 | Width `524.1px -> 402.1px` (`-122.0px`), 7 entries evicted |
| Caret prefix computation (8 scripts, single line) | **1–2** | 1–17 | 1 | `1` round for 1-cluster `क+्+ZWJ+ष`, `2` rounds for multi-cluster strings |

### Where a 3rd Round Occurs & Deterministic Recovery

The "max 2 rounds" property holds for single-mechanism passes (normal wrap = 1, mid-word break = 2, ellipsis = 2, whole-line verification without overflow = 2, caret prefixes = 2), **while a 3rd round legitimately occurs in three scenarios**:

1. **Cascading dependency (mid-word break -> downstream ellipsis)**: Line 1's overlong word splits in Round 2, revealing line 2's start offset so line 2's `prefix + "…"` ellipsis candidates are measured in Round 3 (verified in Chromium: `3 rounds`, 50 segments).
2. **Whole-line shaping growth refit**: Round 2 detects that exact whole-line shaping exceeds `avail_width`, pops the trailing token, and Round 3 verifies the shortened line (verified in Blood unit tests).
3. **Bounded-chunk mid-word breaking (>256 distinct graphemes)**: An unbroken word with 300 *distinct* Unicode characters pages its uncached grapheme requests across `MAX_MID_WORD_GRAPHEMES = 256` per batch (`R1` whole word, `R2` first 256 distinct graphemes, `R3` remaining 44 distinct graphemes — verified in Blood unit tests with exact `0..600` UTF-8 byte coverage and zero silent loss).

**Deterministic recovery without false verification**: `ProbeState` enforces `MAX_ROUNDS = 6`. If exhausted before all requested measurements finish (including ellipsis candidate probes during forced finalization), `probe_layout` commits a bounded fallback with `OUT_FLAG_FALLBACK_USED | OUT_FLAG_ROUND_CAP_EXHAUSTED`, **omits `OUT_FLAG_WHOLE_LINE_VERIFIED`** (and omits `LINE_FLAG_WHOLE_LINE_MEASURED` on unmeasured ellipsis fallbacks), and keeps `node.dirty = true` so subsequent layouts finish verification instead of silently reusing an incomplete snapshot (verified in both the synthetic 8-word expansion test and the 1,025-distinct-grapheme ellipsis + verify round-cap test).

---

## 4. Summed-Segment vs Whole-Line Canvas `measureText` Shaping Error

Every row compares exact subpixel `CanvasRenderingContext2D.measureText(fullLine).width` against the sum of individual `measureText()` calls at **three segmentation granularities**: (1) word/token segments, (2) UAX #29 extended grapheme clusters, and (3) Unicode code points. Errors exceeding **`0.5 px`** are explicitly flagged (`>0.5px!`).

| Script / Test Case | Whole Line (px) | Word Sum Err (px) | Grapheme Sum Err (px) | Codepoint Sum Err (px) | Flag (`> 0.5 px`) |
|---|---:|---:|---:|---:|---|
| Latin kerning (`AVATAR To Wa Va TY WAV`, EB Garamond 16px) | 177.6805 | 0.0000 | +17.6800 | +17.6800 | **Grapheme & CP `>0.5px!`** |
| Latin kerning (`AVATAR To Wa Va TY WAV`, EB Garamond 32px) | 355.3608 | 0.0000 | +35.3600 | +35.3600 | **Grapheme & CP `>0.5px!`** |
| Latin ligatures (`office waffle fluff efficient difficult`, EB Garamond 16px) | 202.8485 | 0.0000 | +8.8161 | +8.8161 | **Grapheme & CP `>0.5px!`** |
| Latin ligatures (`office waffle fluff efficient difficult`, EB Garamond 32px) | 405.6968 | 0.0000 | +17.6321 | +17.6321 | **Grapheme & CP `>0.5px!`** |
| Latin hyphenated kerning (`To-Wa-Va-Te-Yo-Av-Ta-Vo-We`, EB Garamond 24px) | 279.9111 | 0.0000 | +21.2400 | +21.2400 | **Grapheme & CP `>0.5px!`** |
| Latin fractional `15.3px` multi-word (EB Garamond) | 370.9627 | 0.0000 | +25.3351 | +25.3351 | **Grapheme & CP `>0.5px!`** |
| Latin kerning + `letterSpacing=2px` (EB Garamond 16px) | 178.6243 | 0.0000 | +5.7600 | +5.7600 | **Grapheme & CP `>0.5px!`** |
| Latin NFD combining marks (`Cafe\u0301 re\u0301sume\u0301 na\u0308ive`, Noto Sans 16px) | 138.9283 | 0.0000 | +0.3200 | +0.3200 | Within `0.5px` |
| Arabic RTL sentence (`مرحبا بالعالم العربي الجميل`, Noto Sans Arabic 16px) | 169.1843 | 0.0000 | +61.5681 | +61.5681 | **Grapheme & CP `>0.5px!`** |
| Arabic RTL with harakat (`فِي الْبِدَايَةِ كَانَ الْكَلَامُ جَمِيلًا`, 24px) | 245.6393 | 0.0000 | +100.9677 | +100.9677 | **Grapheme & CP `>0.5px!`** |
| Arabic RTL sentence (Noto Sans Arabic 32px) | 338.3687 | 0.0000 | +123.1363 | +123.1363 | **Grapheme & CP `>0.5px!`** |
| Arabic single joined word (`العربية`, Noto Sans Arabic 24px) | 61.0318 | 0.0000 | +34.1279 | +34.1279 | **Grapheme & CP `>0.5px!`** (+55.9%) |
| Arabic + Latin mixed bidi (`مرحبا World 123 بالعالم`, 20px) | 198.3943 | 0.0000 | +41.4319 | +41.4319 | **Grapheme & CP `>0.5px!`** |
| Devanagari sentence (`नमस्ते दुनिया क्षत्रिय हिन्दी भाषा`, 16px) | 177.6804 | 0.0000 | 0.0000 | +131.4883 | **CP `>0.5px!`** |
| Devanagari sentence (Noto Sans Devanagari 32px) | 355.3607 | 0.0000 | 0.0000 | +262.9766 | **CP `>0.5px!`** |
| Devanagari conjunct word (`क्षत्रिय`, 24px) | 50.4718 | 0.0000 | 0.0000 | +62.0398 | **CP `>0.5px!`** (+122.9%) |
| Devanagari fractional `15.3px` multi-word | 214.7078 | 0.0000 | 0.0000 | +150.9197 | **CP `>0.5px!`** |
| **CJK sentence + brackets (`「日本語」（テキスト）の『折り返し』テスト。`, 16px)** | **343.6807** | **+8.0000** | **+8.3200** | **+8.3200** | **WORD, Grapheme & CP `>0.5px!`** |
| Emoji ZWJ sentence (`Family 👨‍👩‍👧‍👦 flag 🇺🇸 wave 👋🏽`, 20px) | 344.1339 | 0.0000 | 0.0000 | +124.7706 | **CP `>0.5px!`** |

### Analysis of Shaping Error Findings

1. **Why word-level summing failed on CJK brackets (`+8.000 px`)**: Per-ideograph CJK line-break tokenization splits adjacent fullwidth brackets (`「`, `」（`, `）の`, `の『`) across separate `measureText()` calls, disabling OpenType `halt`/`palt`/`chws` contextual half-width compression between adjacent punctuation glyphs.
2. **Why grapheme-level summing fails on Arabic (`+34.1` to `+123.1 px`) and Latin (`+5.8` to `+35.4 px`)**: Measuring isolated Arabic letters forces isolated contextual forms instead of initial/medial/final joined forms, inflating widths by 35%–56%. Measuring isolated Latin letters drops all GPOS kerning (`AV`, `To`, `Wa`, `TY`) and GSUB ligatures (`fi`, `fl`, `ffi`, `ffl`).
3. **Subpixel note**: Preserving standard system Fontconfig slight hinting enabled true subpixel float measurements (`0.320 px` NFD kerning delta, `0.001 px` line rounding delta) on Linux Chromium. Even where word-level sums match on spaces, cross-token kerning (CJK brackets, tight punctuation, or CoreText/DirectWrite subpixel accumulation) means **Phase 2 must treat Round-1 token sums as a candidate-line estimator and support Round-2 whole-line verification (`TEXT_FLAG_VERIFY_LINES`)**.

---

## 5. Caret UTF-8 <-> UTF-16 Round-Trip Verification & Terminal Newlines

Every caret boundary computed in pure Blood Wasm (`byte_offset`, `utf16_offset`, `x_milli`) was cross-checked in Chromium with **strict assertions** against `TextDecoder("utf-8")` slicing, JS `String.prototype.slice(0, utf16Offset)`, browser ICU `Intl.Segmenter("en", { granularity: "grapheme" })`, `CanvasRenderingContext2D.measureText()`, and non-trivial quarter-span (`25%` / `75%`) + out-of-bounds (`-10px`, `end + 25px`) hit-test probes.

| Test String | UTF-8 Bytes | UTF-16 Units | Wasm Carets | `Intl.Segmenter` Boundaries | Exact Match (Asserted) | Offset Mismatches | Max `x` Err (px) | Rounds |
|---|---:|---:|---:|---:|:---:|---:|---:|---:|
| `Cafe\u0301!` (Latin + NFD combining) | 7 | 6 | 6 | 6 | `true` | 0 | `0.0001` | 2 |
| `A👨‍👩‍👧‍👦🇺🇸B` (Emoji ZWJ + flag) | 35 | 17 | 5 | 5 | `true` | 0 | `0.0002` | 2 |
| `क्षत्रिय` (Devanagari Virama conjuncts) | 24 | 8 | 4 | 4 | `true` | 0 | `0.0000` | 2 |
| `क + ् + ZWJ + ष` (Devanagari Virama+ZWJ) | 12 | 4 | 2 | 2 | `true` | 0 | `0.0000` | 1 |
| `क + ् + ZWNJ + ष` (Devanagari Virama+ZWNJ) | 12 | 4 | 3 | 3 | `true` | 0 | `0.0000` | 2 |
| `مرحبا` (Arabic RTL with ZWJ caret joining) | 10 | 5 | 6 | 6 | `true` | 0 | `0.0000` | 2 |
| `日本語テスト` (CJK) | 18 | 6 | 7 | 7 | `true` | 0 | `0.0001` | 2 |
| `Hi e\u0301 👨‍👩‍👧‍👦 क्ष 日!` (Mixed multi-script) | 47 | 24 | 12 | 12 | `true` | 0 | `0.0001` | 2 |

- **UAX #29 GB9c Indic ZWJ/ZWNJ alignment**: `ZWJ (U+200D)` has `InCB = Extend` and preserves Devanagari Virama conjunct joining (`[0, 4]` UTF-16), whereas `ZWNJ (U+200C)` has `InCB = None` and breaks before the following consonant (`[0, 3, 4]` UTF-16), matching ICU `Intl.Segmenter` 100%.
- **Arabic interior caret prefix joining**: Without ZWJ context preservation, raw `measureText("مرحب")` measured `51.26 px` vs `42.08 px` for `"مرحبا"` (`-9.18 px` non-monotonic regression because `ب` fell back to wide final form). Appending `U+200D` ZWJ on interior Arabic-letter boundaries (`"مرحب\u200D"` -> `36.26 px`) preserved medial joining and passed every quarter-span hit-test probe.
- **Terminal LF / CR / CRLF**: Verified in both Blood unit tests and Chromium that `"a\n"`, `"a\r\n"`, `"a\r"`, and `"\n"` all emit the trailing empty line, double single-line height (propagated to `FlexCol` ancestors), and emit the final line-1 caret at the exact end byte/UTF-16 offset (`x = 0`).

---

## 6. Font Loading (`document.fonts`), Cache Safety, Ancestor-Width Invalidation, and `memory.grow`

### 6.1 Font Epoch, Fallback Stack, DPI, Replay Protection, Collision Safety & Ancestor-Width Invalidation
- **`document.fonts` dynamic webfont load**: Measuring `"AVATAR Typography waffle efficiency 12345"` at 24px with fallback `DejaVu Sans` yielded `524.086 px` (`font_epoch = 1`). Dynamically loading `EBGaramond12-Regular.otf` via `FontFace` + `document.fonts.add()` and calling `probe_bump_font_epoch(handle, 1000)` advanced `font_epoch` to `2`, evicted all `7` stale cache entries, and re-laid out in **1 round** at `402.095 px` (`-121.991 px` delta).
- **Stale same-epoch & cross-epoch response rejection**: Request batches carry a strictly monotonic `batch_id: u32` and each request carries a strictly monotonic `request_id: u32` that never resets to `0`. Replaying an earlier same-epoch supply buffer (or tampering `batch_id` with an old `request_id`) returns `0` accepted and never pollutes the cache (verified in both Blood unit tests and compiled Wasm inside Chromium).
- **Collision-safe cache buckets**: `ProbeState.cache` maps `MeasureKey` -> `Vec<CacheEntry { text: str, metrics: TextMetrics }>` and checks exact UTF-8 byte equality on lookup so 64-bit hash collisions can never cross-contaminate widths (verified in unit test with two distinct strings inserted under an identical `MeasureKey`).
- **Fallback stack & DPI**: Multi-script fallback stack measured `215.274 px`; `probe_bump_font_epoch(handle, 2000)` advanced `font_epoch` to `3`, set `dpi_scale_milli = 2000`, evicted stale entries, and re-measured in **1 round**.
- **Ancestor-width invalidation**: Shrinking `FlexCol -> Grid(2) -> FlexRow` from `640px -> 420px` (unchanged children) bumped child `layoutGeneration` (`1 -> 2`), set `OUT_FLAG_INVALIDATED_BY_WIDTH`, wrapped child 10 from `3 -> 4` lines, and completed in **0 JS rounds** (`0` segments measured, `+325` cache hits). Shrinking `420px -> 260px` forced a mid-word break inside the inner `FlexRow` (`gen 2 -> 3`, `4 -> 7` lines) in **1 JS round** (`20` new graphemes, `+550` cache hits).

### 6.2 Wasm `memory.grow` Safety & Trusted Host-Runtime Pointer Contract
- **Explicit JS allocation**: Allocating `2,097,152` bytes (2 MiB) via `probe_alloc` grew Wasm linear memory from `1,179,648` B to `3,276,800` B, detached the prior `ArrayBuffer` (`detached === true`), and verified sentinel writes/reads across offset `0`, `1 MiB`, and `2 MiB - 1` after view reacquisition.
- **Internal Blood heap growth**: Inserting `80` text nodes totaling `1,639,030` UTF-8 bytes (`1.56 MiB`) triggered **11 additional `memory.grow` transitions** inside Blood's own `Vec`/`Map` allocations (`3,276,800` B -> `16,711,680` B, `13` total `memory.grow` events tracked), followed by a clean 1-round layout across `171` deduplicated segments with zero stale-buffer errors.
- **Trusted host-runtime pointer contract**: `probe_alloc`, `probe_free`, and slice-accepting exports follow the standard trusted host-runtime C/Wasm ABI contract (zero pointers and zero lengths are guarded as safe no-ops in `probe_free`; callers must only pass live `(ptr, len)` pairs previously returned by `probe_alloc(len)` and must refresh `memory.buffer` views after every allocating Wasm call). If Phase 1 ever exposes a Wasm instance across an untrusted boundary, transfer buffers should move behind an opaque host-buffer handle table.

---

## 7. Browser Rendering Parity (Canvas2D vs OffscreenCanvas vs WebGL2 vs WebGPU)

Each script was measured with `measureText()` and rasterized at `512x80` (`40,960` pixels) across `HTMLCanvasElement`, `OffscreenCanvas`, `WebGL2` (`texImage2D` -> FBO `readPixels`), and **real `WebGPU`** (`navigator.gpu` -> `queue.copyExternalImageToTexture` -> `copyTextureToBuffer`), plus compared against naive isolated per-codepoint rendering.

| Script | `measureText` Adv (px) | `measureText` Ink BBox (px) | Rasterized Ink (px) | Ink vs BBox Delta (px) | HTML vs Offscreen Diff | WebGL2 Diff | WebGPU Diff (`maxΔ`) | Whole vs Naive Per-CP Ink Delta (px) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Latin ligatures/kerning (EB Garamond 28px) | 283.193 | 287.289 | 287 | `0.289` | `0 px` | `0 px` | **`0 px` (`0`)** | **24.0 px** |
| Arabic RTL joining (Noto Sans Arabic 28px) | 209.945 | 209.245 | 209 | `0.245` | `0 px` | `0 px` | **`0 px` (`0`)** | **89.0 px** |
| Devanagari conjuncts (Noto Sans Devanagari 28px) | 185.165 | 185.205 | 185 | `0.205` | `0 px` | `0 px` | **`0 px` (`0`)** | **158.0 px** |
| CJK ideographs (Noto Sans CJK 26px) | 234.000 | 229.000 | 229 | `0.000` | `0 px` | `0 px` | **`0 px` (`0`)** | `0.0 px` |
| Emoji ZWJ (Noto Color Emoji 28px) | 174.534 | 174.598 | 169* | `5.598`* | `0 px` | `0 px` | `1 px` (`1` LSB)** | **175.0 px** |

\* *Noto Color Emoji bitmap/COLR glyph tiles carry ~2–3px of internal transparent padding per edge inside the reported `175px` glyph tile bbox; opaque pixels (`170px`) stay strictly inside the `measureText` bbox with `0px` clipping.*
\*\* *1 semi-transparent colored edge pixel out of 40,960 (`0.0024%`) differed by `1` LSB (`maxChannelDelta = 1`) due to CPU Skia `getImageData` vs Dawn GPU unpremultiplication rounding; monochrome alpha-mask text was 100% bit-exact (`0` diff pixels).*

---

## 8. Concrete ABI Recommendations for Phase 1 & Phase 2

### Phase 1 Wire ABI Freeze Recommendations

1. **Preserve the zero-import pull-supply state machine** (`prepare` -> `NEED_TEXT` -> `supply_metrics` -> `layout`) with **integer milli-pixels (`i32`, `1/1000 px`)** on the wire for cross-platform determinism and `0.001 px` subpixel precision.
2. **Fence every response batch with monotonic `batch_id` + monotonic `request_id` + `font_epoch`**: Never reset `request_id` to `0` across batches; consume `request_id` on accept and reject mismatched `batch_id` or `font_epoch` responses cleanly.
3. **Use collision-safe cache buckets (`MeasureKey` -> exact UTF-8 byte verification)** and exclude available width from the measurement cache key so ancestor-width resizes hit cached segment metrics in **0 JS rounds** while invalidating node layouts via `last_avail_width_milli != avail_width_milli`.
4. **Include explicit buffer-growth negotiation (`STATUS_BUF_TOO_SMALL` + `req_buf_size` + `copy_requests`)** and mandate `memory.buffer` view reacquisition after every allocating Wasm call under the documented trusted host-runtime pointer contract.
5. **Emit dual `(byte_offset, utf16_offset)` on every line and caret record**, emit trailing empty lines & end carets after terminal LF/CR/CRLF, and never mark cap-exhausted layouts `WHOLE_LINE_VERIFIED` (emit `ROUND_CAP_EXHAUSTED` and keep the node dirty).
6. **Bound per-round batch sizes without dropping text**: Page large unbroken tokens (>256 unique graphemes) across bounded rounds so every character is laid out with zero silent truncation.

### Phase 2 Web Layout & WebGPU Text Renderer Recommendations

1. **Hybrid measurement policy (fast Round-1 tokens + selective Round-2 whole-line verification)**:
   - Round 1 measures whole paragraphs (`max-content`), word/token segments (`min-content` + candidate packing), and prefetches `"…"` when ellipsis is enabled.
   - Trigger Round-2 whole-line verification (`TEXT_FLAG_VERIFY_LINES`) for CJK punctuation/brackets (`+8.0 px` word error measured!), mid-word breaks, RTL/Indic scripts under tight fit margins, and subpixel-accurate cross-platform wrapping.
   - Measure ellipsis candidates as full `prefix + "…"` strings and caret prefixes cumulatively (appending `U+200D` ZWJ on interior Arabic-joining boundaries to prevent final-form width regressions).
2. **Shaped-run / shaped-line texture atlas for WebGPU**: Rasterize **shaped line / styled run tiles** via `OffscreenCanvas` (padded by `ceil(bboxLeft/Right) + 2px`) and upload with `queue.copyExternalImageToTexture(..., premultipliedAlpha: true)` so GPU rendering stays 100% aligned with `measureText()` across Arabic, Devanagari, Emoji ZWJ, CJK, and Latin ligatures/kerning.
3. **Keep UAX #29 core grapheme rules in Blood Wasm**: Including GB9c Indic Virama + ZWJ/ZWNJ and GB11 Emoji ZWJ matched Chromium's ICU `Intl.Segmenter` on `8/8` multi-script cases (`45/45` boundaries) in a zero-import `37.3 KiB` gzipped Wasm binary.
