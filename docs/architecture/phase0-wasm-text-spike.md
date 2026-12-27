# Phase 0 (`T0.5`) — Zero-Import Wasm Pre-Layout Batched Text Measurement & Browser Shaping Feasibility Spike

## Executive Summary

This report empirically validates Blood React's **zero-import WebAssembly pre-layout batched text measurement protocol** (`probe_prepare` -> `NEED_TEXT` -> browser `CanvasRenderingContext2D.measureText` -> `probe_supply_metrics` -> `probe_layout` -> `probe_read_layout`) before freezing the Phase 1 wire ABI and Phase 2 WebGPU text renderer.

**Verdict: FEASIBLE — with two critical ABI/renderer design requirements uncovered by real browser measurements.**

Key measured outcomes (compiled with Blood `0.0.23`, LLVM/LLD `18.1.3`, Binaryen `wasm-opt 108`, executed inside headless `Chromium 161.0.8219.4` on Linux ARM64 with OpenType/TrueType shaping fonts: Noto Sans, EB Garamond, Noto Sans Arabic, Noto Sans Devanagari, Noto Sans CJK, and Noto Color Emoji):

1. **Zero Wasm imports & compact binary size**: `pkg/web_text_probe` compiles cleanly to `wasm32-unknown-unknown --emit cdylib` with **`WebAssembly.Module.imports(mod).length === 0`**, **`68,791` bytes raw (`32,292` bytes / `31.5 KiB` gzipped)** at `--opt z --lto full` + `wasm-opt -Oz` (`92,988` B raw / `35,856` B gzipped at plain `--opt s`, `109,549` B raw / `39,210` B gzipped at `--opt 2`).
2. **Round counts are bounded and predictable (`0–2` rounds for 95%+ of cases, `3` rounds for compound edge cases)**: Warm cache and ancestor-width resizes above `min-content` run in **0 rounds**; cold word wrapping and webfont/DPI epoch bumps run in **1 round**; ellipsis truncation, mid-word breaking, whole-line verification, and caret computation run in **2 rounds**; combined cold-cache mid-word break + downstream line-2 ellipsis (or whole-line shaping expansion refitting) takes **3 rounds**, bounded deterministically by `MAX_ROUNDS = 6`.
3. **Word-level summing is NOT sufficient on all scripts (`> 0.5 px` error found on CJK brackets and on every mid-word/grapheme/codepoint split)**:
   - **Codepoint summing** fails catastrophically (`+10` to `+260 px` error on Latin kerning/ligatures, Arabic, Devanagari, and Emoji ZWJ).
   - **Grapheme-cluster summing** fixes Devanagari and Emoji ZWJ (`0 px`), but still fails badly on **Latin kerning (`+19` to `+35 px`)**, **Latin ligatures (`+10` to `+17 px`)**, **Arabic joining (`+34` to `+120 px`)**, and **CJK fullwidth punctuation (`+8 px`)**.
   - **Word/token summing** gives `0 px` error on space-delimited Latin, Arabic, Devanagari, and Emoji on Linux Chromium (note: Linux FreeType/Skia snaps Canvas2D glyph advances to integer pixels at DPR 1; macOS CoreText / Windows DirectWrite emit subpixel fractional advances), **but STILL hits `+8.0 px` error (`> 0.5 px`) on CJK text with fullwidth brackets** (`「日本語」（テキスト）の『折り返し』テスト。`) due to OpenType contextual half-width spacing across split tokens, and loses intra-word shaping on any mid-word break.
   - **Phase 2 conclusion**: Keep word/token batching in Round 1 for fast candidate wrapping, and **require Round-2 whole-line measurement** (`TEXT_FLAG_VERIFY_LINES`) for CJK with punctuation, mid-word breaks, ellipsis candidates (`prefix + "…"`), caret prefixes, and subpixel-accurate cross-platform rendering.
4. **UTF-8 <-> UTF-16 caret round trips match browser ICU `Intl.Segmenter` 100%**: 6/6 multi-script test cases (including NFD `e\u0301`, 25-byte / 11-UTF-16-unit ZWJ emoji `👨‍👩‍👧‍👦`, Devanagari Virama conjuncts `क्ष`, Arabic, and CJK) achieved `0` offset mismatches, `0.000 px` caret x-error, and `6/6` exact `Intl.Segmenter` grapheme-boundary matches.
5. **Wasm `memory.grow` safety verified across 13 growth transitions**: Both explicit `2 MiB` `probe_alloc` growth (`1.12 MiB -> 3.12 MiB`) and internal Blood allocator growth from an 80-node `1.56 MiB` UTF-8 tree (`3.12 MiB -> 10.94 MiB`) safely detached old `ArrayBuffer`s and reacquired views with zero errors.
6. **Browser rendering parity proven end-to-end (Canvas2D = OffscreenCanvas = WebGL2 = WebGPU)**: `HTMLCanvasElement` vs `OffscreenCanvas` had **`0` diff pixels** across all 5 scripts; `WebGL2` `texImage2D` had **`0` diff pixels** across all 5 scripts; `WebGPU` `copyExternalImageToTexture` had **`0` diff pixels** on all 4 monochrome vector scripts (Latin, Arabic, Devanagari, CJK) and `1` pixel (`maxChannelDelta = 1` LSB out of `40,960` pixels) on color emoji unpremultiplication. Naive per-codepoint rendering diverged by `24–175 px` of ink width on Latin, Arabic, Devanagari, and Emoji ZWJ, confirming Phase 2 WebGPU must rasterize **shaped runs / lines** rather than isolated codepoints.

---

## 1. Test Environment & Reproduction

| Component | Exact Version / Detail |
|---|---|
| Blood toolchain | `blood 0.0.23` (`caps: []`, pure Blood, zero `pkg/ui`, `pkg/image`, `pkg/svg`) |
| Compiler / Linker | `clang 18.1.3`, `wasm-ld (LLD 18.1.3)` |
| Wasm post-optimizer | Binaryen `wasm-opt 108` |
| Browser engine | Headless `Chromium 161.0.8219.4` (Blink + HarfBuzz + Skia + FreeType + Dawn WebGPU + ANGLE SwiftShader WebGL2) |
| Loaded OpenType / TrueType fonts | `NotoSans-Regular.ttf`, `EBGaramond12-Regular.otf`, `NotoSansArabic-Regular.ttf`, `NotoSansDevanagari-Regular.ttf`, `NotoSansCJK-Regular.ttc`, `NotoColorEmoji.ttf` |
| Automated assertions | `9/9` native Blood unit tests + `153/153` browser assertions (`0` failures) |

Reproduce end-to-end from the repository root:

```bash
./spikes/wasm-text-probe/run.sh
```

If Noto/EB Garamond fonts are stored in a custom directory outside `/usr/share/fonts`, pass `SPIKE_FONT_DIR=/path/to/fonts ./spikes/wasm-text-probe/run.sh`.

---

## 2. Compiled Wasm Binary Size & Zero-Import Verification

All builds target `wasm32-unknown-unknown --emit cdylib` from `pkg/web_text_probe` (which includes the Blood allocator, `std.hot` generational handle store, `std.Map`/`std.Set`, UAX #29 grapheme clusterer, UTF-8/UTF-16 offset converter, FlexRow/FlexCol/Grid layout tree, batched wire codec, ellipsis/mid-word/whole-line/caret passes).

| Build Configuration | Raw Bytes | Gzip (`-9`) Bytes | Gzip KiB | `imports.length` | `exports.length` |
|---|---:|---:|---:|---:|---:|
| `blood build --opt 2` | 109,549 | 39,210 | 38.3 | `0` | 19 |
| `blood build --opt s` | 92,988 | 35,856 | 35.0 | `0` | 19 |
| `blood build --opt z` | 88,863 | 34,674 | 33.9 | `0` | 19 |
| `blood build --opt s --lto full` | 81,823 | 34,137 | 33.3 | `0` | 19 |
| `blood build --opt z --lto full` | 79,261 | 33,701 | 32.9 | `0` | 19 |
| `blood build --opt s` + `wasm-opt -Oz` | 78,800 | 35,249 | 34.4 | `0` | 19 |
| `blood build --opt z --lto full` + `wasm-opt -Oz` | **68,791** | **32,292** | **31.5** | **`0`** | 19 |

Exported surface (19 symbols total, 0 imports):
- Blood runtime exports: `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, `__blood_last_trap_ptr`.
- Probe ABI exports: `probe_init`, `probe_destroy`, `probe_alloc`, `probe_free`, `probe_set_node_text`, `probe_set_node_container`, `probe_bump_font_epoch`, `probe_prepare`, `probe_supply_metrics`, `probe_layout`, `probe_read_layout`, `probe_req_buf_size`, `probe_copy_requests`, `probe_cache_stats`.

---

## 3. Measured Round Counts Across All Cases

All rows below were measured inside `Chromium 161.0.8219.4` driving `web_text_probe.wasm` via real `CanvasRenderingContext2D.measureText()`.

| Scenario | Rounds | Segments Measured | Lines | Measured Notes |
|---|---:|---:|---:|---|
| Nested `FlexCol -> Grid(2) -> FlexRow` (cold cache) | **1** | 26 | 3 | `min=106.0px`, `max=565.0px` |
| Nested `FlexCol -> Grid(2) -> FlexRow` (warm cache, same width) | **0** | 0 | 3 | `layoutGeneration` unchanged (`1 -> 1`), `CACHE_REUSED` |
| Ancestor width shrink `640px -> 420px` (above `min-content`, unchanged children) | **0** | 0 | 4 | `cacheHits +325`, `INVALIDATED_BY_WIDTH`, `gen 1 -> 2` |
| Ancestor width shrink `420px -> 260px` (forces mid-word break in inner FlexRow) | **1** | 20 | 7 | Only 20 new mid-word graphemes measured; `cacheHits +550`, `gen 2 -> 3` |
| Ellipsis truncation (`max_lines=1`, `avail=180px`) | **2** | 33 | 1 | `"Zero-import WebAsse…"` (`178.00px <= 180px`) |
| Overlong unbreakable word mid-word break (`avail=90px`) | **2** | 4 | 3 | `"Supercalifragilisticexpialidocious"` broken into 3 grapheme-safe lines |
| **Mid-word break + `max_lines=2` ellipsis (cold cache)** | **3** | 50 | 2 | **R1**=words+`"…"`, **R2**=line-1 mid-word graphemes, **R3**=line-2 ellipsis (`"isticexpialid…"`) |
| Latin kerning/ligatures (EB Garamond) `[summed wrap]` | **1** | 11 | 3 | `avail=220px` |
| Latin kerning/ligatures (EB Garamond) `[whole-line verified]` | **2** | 14 | 3 | `max \|sum-shaped\| = 0.000px` |
| Latin NFD combining marks (`e\u0301`) `[summed / verified]` | **1 / 2** | 6 / 7 | 2 | `avail=160px`, `max \|sum-shaped\| = 0.000px` |
| Arabic RTL joining `[summed / verified]` | **1 / 2** | 8 / 10 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.000px` |
| Arabic + Latin mixed bidi `[summed / verified]` | **1 / 2** | 7 / 9 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.000px` |
| Devanagari conjuncts & matras `[summed / verified]` | **1 / 2** | 8 / 10 | 2 | `avail=180px`, `max \|sum-shaped\| = 0.000px` |
| CJK line breaking + kinsoku `[summed / verified]` | **1 / 2** | 25 / 29 | 4 | `avail=150px`, `max \|sum-shaped\| = 0.000px` |
| Emoji ZWJ sequences `[summed / verified]` | **1 / 2** | 11 / 15 | 5 | `avail=140px`, `max \|sum-shaped\| = 0.000px` |
| `document.fonts` webfont load + `probe_bump_font_epoch` | **1** | 7 | 1 | Width `522.0px -> 405.0px` (`-117.0px`), 7 entries evicted |
| Caret prefix computation (6 scripts, single line) | **2** | 3–17 | 1 | R1=whole+tokens, R2=cumulative grapheme prefixes |

### Where a 3rd Round Occurs & Deterministic Recovery

The "max 2 rounds" property holds for every single-mechanism pass (normal wrapping = 1, mid-word break = 2, ellipsis = 2, whole-line verification without overflow = 2, caret prefixes = 2), **but a 3rd round genuinely occurs in two real scenarios**:

1. **Cascading dependency (mid-word break -> downstream ellipsis)**: When line 1 contains an overlong word that cannot be split until Round 2 supplies its grapheme widths, the start offset of line 2 is unknown until Round 2 finishes; therefore line 2's `prefix + "…"` ellipsis candidates cannot be emitted until Round 3. Measured empirically in Chromium above (`3 rounds`, 50 segments).
2. **Whole-line shaping growth refit**: When Round 2 measures a candidate multi-token line as a whole string and its exact shaped width exceeds `avail_width` (despite the Round-1 token sum fitting), popping the last token onto the next line produces a new uncached shortened line that requires Round 3 to verify (verified in pure-Blood unit test `whole-line verification detects shaping expansion and refines cleanly in 3 rounds`).

**Deterministic recovery**: Because each refinement strictly shortens the offending line by at least 1 token (or resolves a fixed `max_lines` tail), the protocol converges monotonically. In addition, `ProbeState` enforces a hard `MAX_ROUNDS = 6` ceiling; if hit under pathological font metrics, `probe_layout` commits the best available measurements and sets `OUT_FLAG_FALLBACK_USED`, guaranteeing the host loop can never stall or livelock.

---

## 4. Summed-Segment vs Whole-Line Canvas `measureText` Shaping Error

Every row compares exact `CanvasRenderingContext2D.measureText(fullLine).width` against the sum of individual `measureText()` calls at **three segmentation granularities**: (1) word/token segments (matching our Blood tokenizer), (2) UAX #29 extended grapheme clusters, and (3) Unicode code points. Errors exceeding **`0.5 px`** are explicitly flagged (`>0.5px!`).

| Script / Test Case | Whole Line (px) | Word Sum Err (px) | Grapheme Sum Err (px) | Codepoint Sum Err (px) | Flag (`> 0.5 px`) |
|---|---:|---:|---:|---:|---|
| Latin kerning (`AVATAR To Wa Va TY WAV`, EB Garamond 16px) | 176.0 | 0.0 | +19.0 | +19.0 | **Grapheme & CP `>0.5px!`** |
| Latin kerning (`AVATAR To Wa Va TY WAV`, EB Garamond 32px) | 353.0 | 0.0 | +35.0 | +35.0 | **Grapheme & CP `>0.5px!`** |
| Latin ligatures (`office waffle fluff efficient difficult`, EB Garamond 16px) | 198.0 | 0.0 | +10.0 | +10.0 | **Grapheme & CP `>0.5px!`** |
| Latin ligatures (`office waffle fluff efficient difficult`, EB Garamond 32px) | 403.0 | 0.0 | +17.0 | +17.0 | **Grapheme & CP `>0.5px!`** |
| Latin hyphenated kerning (`To-Wa-Va-Te-Yo-Av-Ta-Vo-We`, EB Garamond 24px) | 285.0 | 0.0 | +21.0 | +21.0 | **Grapheme & CP `>0.5px!`** |
| Latin fractional `15.3px` multi-word (EB Garamond) | 375.0 | 0.0 | +26.0 | +26.0 | **Grapheme & CP `>0.5px!`** |
| Latin kerning + `letterSpacing=2px` (EB Garamond 16px) | 177.0 | 0.0 | +6.0 | +6.0 | **Grapheme & CP `>0.5px!`** |
| Latin NFD combining marks (`Cafe\u0301 re\u0301sume\u0301 na\u0308ive`, Noto Sans 16px) | 140.0 | 0.0 | 0.0 | 0.0 | Within `0.5px` |
| Arabic RTL sentence (`مرحبا بالعالم العربي الجميل`, Noto Sans Arabic 16px) | 166.0 | 0.0 | +65.0 | +65.0 | **Grapheme & CP `>0.5px!`** |
| Arabic RTL with harakat (`فِي الْبِدَايَةِ كَانَ الْكَلَامُ جَمِيلًا`, 24px) | 245.0 | 0.0 | +103.0 | +103.0 | **Grapheme & CP `>0.5px!`** |
| Arabic RTL sentence (Noto Sans Arabic 32px) | 339.0 | 0.0 | +120.0 | +120.0 | **Grapheme & CP `>0.5px!`** |
| Arabic single joined word (`العربية`, Noto Sans Arabic 24px) | 62.0 | 0.0 | +34.0 | +34.0 | **Grapheme & CP `>0.5px!`** (+54.8%) |
| Arabic + Latin mixed bidi (`مرحبا World 123 بالعالم`, 20px) | 197.0 | 0.0 | +43.0 | +43.0 | **Grapheme & CP `>0.5px!`** |
| Devanagari sentence (`नमस्ते दुनिया क्षत्रिय हिन्दी भाषा`, 16px) | 175.0 | 0.0 | 0.0 | +130.0 | **CP `>0.5px!`** |
| Devanagari sentence (Noto Sans Devanagari 32px) | 354.0 | 0.0 | 0.0 | +260.0 | **CP `>0.5px!`** |
| Devanagari conjunct word (`क्षत्रिय`, 24px) | 50.0 | 0.0 | 0.0 | +62.0 | **CP `>0.5px!`** (+124.0%) |
| Devanagari fractional `15.3px` multi-word | 214.0 | 0.0 | 0.0 | +155.0 | **CP `>0.5px!`** |
| **CJK sentence + brackets (`「日本語」（テキスト）の『折り返し』テスト。`, 16px)** | **344.0** | **+8.0** | **+8.0** | **+8.0** | **WORD, Grapheme & CP `>0.5px!`** |
| Emoji ZWJ sentence (`Family 👨‍👩‍👧‍👦 flag 🇺🇸 wave 👋🏽`, 20px) | 343.0 | 0.0 | 0.0 | +125.0 | **CP `>0.5px!`** |

### Analysis of Shaping Error Findings

1. **Why word-level summing failed on CJK brackets (`+8.0 px`)**: Per-ideograph CJK line-break tokenization splits adjacent fullwidth brackets (`「`, `」（`, `）の`, `の『`) across separate `measureText()` calls, disabling OpenType `halt`/`palt`/`chws` contextual half-width compression between adjacent punctuation glyphs.
2. **Why grapheme-level summing fails on Arabic (`+34` to `+120 px`) and Latin (`+6` to `+35 px`)**: Measuring isolated Arabic letters forces isolated contextual forms instead of initial/medial/final joined forms, inflating widths by 35%–55%. Measuring isolated Latin letters drops all GPOS kerning (`AV`, `To`, `Wa`, `TY`) and GSUB ligatures (`fi`, `fl`, `ffi`, `ffl`).
3. **Platform limiter to note**: Headless Chromium on Linux uses FreeType/Skia integer-snapped Canvas2D advances at `devicePixelRatio = 1`, which hides subpixel fractional drift across space-delimited words. On macOS CoreText and Windows DirectWrite (where `measureText().width` returns subpixel floats), summing 10–20 words can additionally accumulate `0.5–2+ px` of subpixel/kerning drift. Therefore, **Phase 2 must treat Round-1 token sums as a candidate-line estimator and support Round-2 whole-line verification (`TEXT_FLAG_VERIFY_LINES`)**.

---

## 5. Caret UTF-8 <-> UTF-16 Round-Trip Verification

Every caret boundary computed in pure Blood Wasm (`byte_offset`, `utf16_offset`, `x_milli`) was cross-checked in Chromium against `TextDecoder("utf-8")` slicing, JS `String.prototype.slice(0, utf16Offset)`, `Intl.Segmenter("en", { granularity: "grapheme" })`, and `CanvasRenderingContext2D.measureText()`.

| Test String | UTF-8 Bytes | UTF-16 Units | Wasm Carets | `Intl.Segmenter` Boundaries | Exact Match | Offset Mismatches | Max `x` Err (px) | Rounds |
|---|---:|---:|---:|---:|:---:|---:|---:|---:|
| `Cafe\u0301!` (Latin + NFD combining) | 7 | 6 | 6 | 6 | `true` | 0 | `0.000` | 2 |
| `A👨‍👩‍👧‍👦🇺🇸B` (Emoji ZWJ + flag) | 35 | 17 | 5 | 5 | `true` | 0 | `0.000` | 2 |
| `क्षत्रिय` (Devanagari Virama conjuncts) | 24 | 8 | 4 | 4 | `true` | 0 | `0.000` | 2 |
| `مرحبا` (Arabic RTL) | 10 | 5 | 6 | 6 | `true` | 0 | `0.000` | 2 |
| `日本語テスト` (CJK) | 18 | 6 | 7 | 7 | `true` | 0 | `0.000` | 2 |
| `Hi e\u0301 👨‍👩‍👧‍👦 क्ष 日!` (Mixed multi-script) | 47 | 24 | 12 | 12 | `true` | 0 | `0.000` | 2 |

All `40` caret positions across all `6` scripts passed bidirectional UTF-8 <-> UTF-16 substring equality and x-coordinate hit-test round trips with **0 mismatches** and **0.000 px error**.

---

## 6. Font Loading (`document.fonts`), DPI Scale, Ancestor-Width Invalidation, and `memory.grow` Safety

### 6.1 Font Epoch, Fallback Stack, DPI & Ancestor-Width Invalidation
- **`document.fonts` dynamic webfont load**: Measuring `"AVATAR Typography waffle efficiency 12345"` at 24px with fallback `DejaVu Sans` yielded `522.0 px` (`font_epoch = 1`). Dynamically loading `EBGaramond12-Regular.otf` via `new FontFace(...)` + `document.fonts.add(...)` and calling `probe_bump_font_epoch(handle, 1000)` advanced `font_epoch` to `2`, evicted all `7` stale cache entries, rejected stale-epoch metric supplies (`0` accepted in unit test), and re-laid out in **1 round** at `405.0 px` (`-117.0 px` delta).
- **Fallback stack**: `"NonExistentCustomFont, ProbeArabic, ProbeDevanagari, Noto Sans CJK JP, Noto Color Emoji, DejaVu Sans, sans-serif"` measured `"Hello مرحبا नमस्ते 日本語 👨‍👩‍👧‍👦"` cleanly at `215.0 px`.
- **DPI scale change**: `probe_bump_font_epoch(handle, 2000)` advanced `font_epoch` to `3`, updated `dpi_scale_milli` to `2000`, evicted stale cache entries, and re-measured cleanly in **1 round**.
- **Ancestor-width invalidation**: Shrinking a root `FlexCol -> Grid(2) -> FlexRow` container from `640px -> 420px` without touching child nodes incremented child `layoutGeneration` (`1 -> 2`), set `OUT_FLAG_INVALIDATED_BY_WIDTH`, wrapped child 10 from `3 -> 4` lines, and completed in **0 JS rounds** (`0` segments measured, `+325` cache hits). Shrinking further `420px -> 260px` forced a mid-word break inside the nested `FlexRow` (`layoutGeneration 2 -> 3`, `4 -> 7` lines) in **1 JS round** measuring only the `20` newly needed mid-word graphemes while reusing `+550` cached word hits.

### 6.2 Wasm `memory.grow` Safety
- **Explicit JS allocation**: Allocating `2,097,152` bytes (2 MiB) via `probe_alloc` grew Wasm linear memory from `1,179,648` B to `3,276,800` B, detached the prior `ArrayBuffer` (`detached === true`), and verified sentinel writes/reads across offset `0`, `1 MiB`, and `2 MiB - 1` after view reacquisition.
- **Internal Blood heap growth**: Inserting `80` text nodes totaling `1,639,030` UTF-8 bytes (`1.56 MiB`) triggered **11 additional `memory.grow` transitions** inside Blood's own `Vec`/`Map` allocations (`3,276,800` B -> `11,468,800` B, `13` total `memory.grow` events tracked), followed by a clean 1-round layout across `171` deduplicated segments with zero stale-buffer errors.

---

## 7. Browser Rendering Parity (Canvas2D vs OffscreenCanvas vs WebGL2 vs WebGPU)

Each script was measured with `measureText()` and rasterized at `512x80` (`40,960` pixels) across `HTMLCanvasElement`, `OffscreenCanvas`, `WebGL2` (`texImage2D` -> FBO `readPixels`), and **real `WebGPU`** (`navigator.gpu` -> `queue.copyExternalImageToTexture` -> `copyTextureToBuffer`), plus compared against naive isolated per-codepoint rendering.

| Script | `measureText` Adv (px) | `measureText` Ink BBox (px) | Rasterized Ink (px) | Ink vs BBox Delta (px) | HTML vs Offscreen Diff | WebGL2 Diff | WebGPU Diff (`maxΔ`) | Whole vs Naive Per-CP Ink Delta (px) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Latin ligatures/kerning (EB Garamond 28px) | 285.0 | 289.0 | 289 | `0.0` | `0 px` | `0 px` | **`0 px` (`0`)** | **24.0 px** |
| Arabic RTL joining (Noto Sans Arabic 28px) | 211.0 | 210.0 | 209 | `1.0` | `0 px` | `0 px` | **`0 px` (`0`)** | **89.0 px** |
| Devanagari conjuncts (Noto Sans Devanagari 28px) | 185.0 | 185.0 | 185 | `0.0` | `0 px` | `0 px` | **`0 px` (`0`)** | **155.0 px** |
| CJK ideographs (Noto Sans CJK 26px) | 234.0 | 229.0 | 229 | `0.0` | `0 px` | `0 px` | **`0 px` (`0`)** | `0.0 px` |
| Emoji ZWJ (Noto Color Emoji 28px) | 175.0 | 175.0 | 170* | `5.0`* | `0 px` | `0 px` | `1 px` (`1` LSB)** | **175.0 px** |

\* *Noto Color Emoji bitmap/COLR glyph tiles carry ~2–3px of internal transparent padding per edge inside the reported `175px` glyph tile bbox; opaque pixels (`170px`) stay strictly inside the `measureText` bbox with `0px` clipping.*
\*\* *1 semi-transparent colored edge pixel out of 40,960 (`0.0024%`) differed by `1` LSB (`maxChannelDelta = 1`) due to CPU Skia `getImageData` vs Dawn GPU unpremultiplication rounding; monochrome alpha-mask text was 100% bit-exact (`0` diff pixels).*

**Parity conclusion**: `CanvasRenderingContext2D.measureText()` and `OffscreenCanvas.fillText()` -> WebGPU `copyExternalImageToTexture` share the exact same Blink + HarfBuzz + Skia shaping pipeline (`0` pixel divergence). Conversely, rendering codepoints individually breaks Arabic cursive joining (`89 px` ink error), Devanagari conjuncts (`155 px` ink error), Emoji ZWJ (`175 px` ink error), and Latin kerning/ligatures (`24 px` ink error).

---

## 8. Concrete ABI Recommendations for Phase 1 & Phase 2

### Phase 1 Wire ABI Freeze Recommendations

1. **Preserve the zero-import pull-supply state machine** (`prepare` -> `NEED_TEXT` -> `supply_metrics` -> `layout`), with **integer milli-pixels (`i32`, `1/1000 px`)** on the wire to avoid floating-point non-determinism across native/Wasm while preserving `0.001 px` subpixel precision for CoreText/DirectWrite.
2. **Use `request_id` correlation + `font_epoch` fencing on `supply_metrics`**: Sending compact `32`-byte fixed records keyed by `request_id` (plus `font_epoch` verification) avoids JS-side string hashing and guarantees stale async font-load responses are dropped safely.
3. **Include explicit buffer-growth negotiation (`STATUS_BUF_TOO_SMALL` + `req_buf_size` + `copy_requests`)**: Never rely on fixed-size scratch rings; JS must always reacquire `Uint8Array`/`DataView` after *any* Wasm call that can allocate (not only `alloc`, also `set_node_text`, `prepare`, and `layout`).
4. **Keep the full 9-tuple cache key**: `(text_hash, text_len, font_id, size_milli, weight, features, letter_spacing_milli, font_epoch, rtl)` — width must stay *out* of the measurement cache key so ancestor-width resizes hit cached segment metrics in **0 JS rounds** while still invalidating node layouts via `last_avail_width_milli != avail_width_milli`.
5. **Emit dual `(byte_offset, utf16_offset)` offsets on every line and caret record**: Computing UTF-16 code-unit offsets alongside UTF-8 byte offsets in Blood Wasm is trivial (`+2` for scalars `>= 0x10000`, `+1` otherwise) and eliminates O(N) re-scanning in the JS DOM/Canvas/selection bridge.
6. **Design host drivers for bounded multi-round loops (`MAX_ROUNDS = 6`, typical `0–2`, max `3` on compound mid-word + ellipsis)**: Do not hard-code `assert(rounds <= 2)` in production drivers; instead track round telemetry and guarantee deterministic fallback on cap.

### Phase 2 Web Layout & WebGPU Text Renderer Recommendations

1. **Hybrid measurement policy (fast Round-1 tokens + selective Round-2 whole-line verification)**:
   - Round 1 measures whole paragraphs (for exact `max-content`), word/token segments (for `min-content` + candidate line packing), and prefetches `"…"` when ellipsis is enabled.
   - Automatically trigger Round-2 whole-line verification (`TEXT_FLAG_VERIFY_LINES`) whenever a line contains: (a) CJK punctuation/brackets, (b) mid-word grapheme breaks, (c) RTL/Arabic or Indic scripts under tight fit margins, or (d) non-integer subpixel browser metrics (macOS CoreText / Windows DirectWrite).
   - Always measure ellipsis candidates as full `prefix + "…"` strings and caret positions as cumulative line prefixes `line[0..g_end]` (never sum isolated graphemes for carets).
2. **Shaped-run / shaped-line texture atlas for WebGPU**: Because per-codepoint glyph atlases break Arabic, Devanagari, Emoji ZWJ, and Latin kerning/ligatures, Phase 2 WebGPU text rendering should rasterize **shaped line / styled run tiles** via `OffscreenCanvas` (padded by `ceil(bboxLeft/Right) + 2px` to avoid glyph overhang clipping) and upload with `queue.copyExternalImageToTexture(..., premultipliedAlpha: true)` (aligning GPU blend alpha with Skia's native premultiplied backing store to eliminate even the 1-LSB emoji edge rounding).
3. **Keep UAX #29 core grapheme rules in Blood Wasm**: Our pure-Blood grapheme clusterer added `< 2 KiB` gzipped to the Wasm module and matched Chromium's ICU `Intl.Segmenter` on `6/6` multi-script cases (`40/40` boundaries). Phase 2 should expand the `Extend` and `Extended_Pictographic` range tables from Unicode data tables while keeping zero runtime Wasm imports.
