/**
 * Browser-executed empirical test suite for the Phase 0 zero-import Wasm
 * pre-layout batched text measurement spike.
 *
 * Runs inside a real headless Chromium engine (Blink + HarfBuzz + Skia + FreeType)
 * using real `CanvasRenderingContext2D.measureText()`, `OffscreenCanvas`,
 * `document.fonts`, `Intl.Segmenter`, and WebGL2/WebGPU texture readback.
 */

import {
  WasmTextProbeDriver,
  STATUS_NEED_TEXT,
  STATUS_OK,
  NODE_KIND_FLEX_ROW,
  NODE_KIND_FLEX_COL,
  NODE_KIND_GRID,
  TEXT_FLAG_ELLIPSIS,
  TEXT_FLAG_VERIFY_LINES,
  TEXT_FLAG_COMPUTE_CARETS,
  TEXT_FLAG_RTL,
  LINE_FLAG_ELLIPSIS,
  LINE_FLAG_MID_WORD_BREAK,
  OUT_FLAG_TRUNCATED,
  OUT_FLAG_INVALIDATED_BY_WIDTH,
  OUT_FLAG_WHOLE_LINE_VERIFIED,
  OUT_FLAG_CACHE_REUSED,
} from "./driver.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

/**
 * Simple JS reference tokenizer mirroring Blood's line-break segments so we can
 * directly measure summed-segment vs whole-line Canvas `measureText` error.
 */
function segmentGraphemesIntl(text) {
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  return Array.from(seg.segment(text), (s) => ({
    segment: s.segment,
    index: s.index,
  }));
}

function tokenizeLikeWasm(text) {
  const graphemes = segmentGraphemesIntl(text);
  const tokens = [];
  let i = 0;
  const isCjk = (cp) =>
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef);
  const isCjkClose = (cp) =>
    [
      0x3001, 0x3002, 0xff0c, 0xff0e, 0xff01, 0xff1f, 0x3009, 0x300b, 0x300d,
      0x300f, 0x3011, 0xff09,
    ].includes(cp);
  const isEmoji = (cp) =>
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff);

  while (i < graphemes.length) {
    const g = graphemes[i].segment;
    const cp = g.codePointAt(0);
    if (cp === 0x20 || cp === 0x09) {
      let buf = g;
      i++;
      while (i < graphemes.length) {
        const ncp = graphemes[i].segment.codePointAt(0);
        if (ncp !== 0x20 && ncp !== 0x09) break;
        buf += graphemes[i].segment;
        i++;
      }
      tokens.push(buf);
    } else if (isCjk(cp)) {
      let buf = g;
      i++;
      while (i < graphemes.length && isCjkClose(graphemes[i].segment.codePointAt(0))) {
        buf += graphemes[i].segment;
        i++;
      }
      tokens.push(buf);
    } else if (isEmoji(cp)) {
      tokens.push(g);
      i++;
    } else {
      let buf = g;
      let endedHyphen = cp === 0x2d;
      i++;
      while (i < graphemes.length && !endedHyphen) {
        const ncp = graphemes[i].segment.codePointAt(0);
        if (ncp === 0x20 || ncp === 0x09 || isCjk(ncp) || isEmoji(ncp)) break;
        buf += graphemes[i].segment;
        i++;
        if (ncp === 0x2d) endedHyphen = true;
      }
      tokens.push(buf);
    }
  }
  return tokens;
}

function verifyCjkFontInCanvas(family) {
  const W = 64;
  const H = 48;
  const renderOne = (fontCss, text, w = W, h = H) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.clearRect(0, 0, w, h);
    g.font = fontCss;
    g.fillStyle = "#ffffff";
    g.textBaseline = "alphabetic";
    g.fillText(text, 4, 34);
    const img = g.getImageData(0, 0, w, h);
    return { img, ink: scanInkBounds(img, w, h), width: g.measureText(text).width };
  };

  // Verify real CJK glyphs rendered (not missing-glyph tofu / hex boxes):
  // 1. "一" (U+4E00) is a flat horizontal stroke (wide, very short: width / height >= 2.5),
  //    whereas missing-glyph tofu/hex boxes are tall rectangles (width / height < 1.5).
  // 2. "語" (U+8A9E) is a dense 14-stroke kanji with far more ink pixels and tall height,
  //    distinct from both "一" and a guaranteed PUA missing glyph ("\uE000").
  const cjkCss = `400 24px "${family}", "ProbeLatin", sans-serif`;
  const one = renderOne(cjkCss, "一");
  const go = renderOne(cjkCss, "語");
  const tofu = renderOne(cjkCss, "\uE000");

  if (one.ink.empty || go.ink.empty) {
    return { ok: false, reason: "CJK glyphs rendered empty ink" };
  }
  const oneAspect = one.ink.width / Math.max(1, one.ink.height);
  if (oneAspect < 2.5 || one.ink.height > 10) {
    return {
      ok: false,
      reason: `CJK '一' (U+4E00) rendered box-like ink (${one.ink.width}x${one.ink.height}, aspect=${oneAspect.toFixed(2)}; likely tofu fallback)`,
    };
  }
  if (go.ink.height < 14 || go.ink.nonZeroAlphaPixels < one.ink.nonZeroAlphaPixels * 1.8) {
    return {
      ok: false,
      reason: `CJK '語' ink (${go.ink.width}x${go.ink.height}, ${go.ink.nonZeroAlphaPixels}px) did not exceed '一' (${one.ink.nonZeroAlphaPixels}px) as expected`,
    };
  }
  const glyphDiff = diffRgbaBuffers(one.img.data, go.img.data);
  const vsTofuDiff = diffRgbaBuffers(go.img.data, tofu.img.data);
  if (glyphDiff.diffPixels < 20 || vsTofuDiff.diffPixels < 20) {
    return {
      ok: false,
      reason: `CJK glyphs failed tofu discrimination (oneVsGo=${glyphDiff.diffPixels}px, goVsTofu=${vsTofuDiff.diffPixels}px)`,
    };
  }
  return {
    ok: true,
    oneInkBox: `${one.ink.width}x${one.ink.height}`,
    goInkBox: `${go.ink.width}x${go.ink.height}`,
    glyphDiffPixels: glyphDiff.diffPixels,
    vsTofuDiffPixels: vsTofuDiff.diffPixels,
  };
}

async function loadProbeFonts(availableFonts, allowMissingFonts) {
  const loaded = [];
  const loadedIds = new Set();
  // Load WebFonts first so non-CJK baseline ("ProbeLatin") is available for CJK contrast checks.
  const webFonts = availableFonts.filter((f) => f.webFont && !f.deferred);
  const fontconfigFonts = availableFonts.filter((f) => !f.webFont);

  for (const item of webFonts) {
    try {
      const face = new FontFace(item.family, `url(${item.url})`, {
        weight: item.weight || "400",
        style: "normal",
      });
      await face.load();
      document.fonts.add(face);
      if (face.status === "loaded") {
        if (item.id === "cjk") {
          const ver = verifyCjkFontInCanvas(item.family);
          if (!ver.ok) {
            loaded.push({
              id: item.id,
              family: item.family,
              url: item.url,
              status: "error",
              error: ver.reason,
            });
            if (!allowMissingFonts) {
              throw new Error(`CJK FontFace ${item.family} failed glyph check: ${ver.reason}`);
            }
            continue;
          }
          loaded.push({
            id: item.id,
            family: item.family,
            url: item.url,
            status: face.status,
            oneInkBox: ver.oneInkBox,
            goInkBox: ver.goInkBox,
            glyphDiffPixels: ver.glyphDiffPixels,
            vsTofuDiffPixels: ver.vsTofuDiffPixels,
          });
        } else {
          loaded.push({ id: item.id, family: item.family, url: item.url, status: face.status });
        }
        loadedIds.add(item.id);
      } else if (!allowMissingFonts) {
        loaded.push({ id: item.id, family: item.family, url: item.url, status: face.status });
        throw new Error(`FontFace ${item.family} loaded with unexpected status: ${face.status}`);
      }
    } catch (err) {
      loaded.push({
        id: item.id,
        family: item.family,
        url: item.url,
        status: "error",
        error: String(err),
      });
      if (!allowMissingFonts) {
        throw new Error(`Failed to load required reference font ${item.family}: ${err}`);
      }
    }
  }
  await document.fonts.ready;

  for (const item of fontconfigFonts) {
    if (item.id === "cjk") {
      const ver = verifyCjkFontInCanvas(item.family);
      if (ver.ok) {
        loaded.push({
          id: item.id,
          family: item.family,
          url: null,
          status: "loaded_fontconfig",
          oneInkBox: ver.oneInkBox,
          goInkBox: ver.goInkBox,
          glyphDiffPixels: ver.glyphDiffPixels,
          vsTofuDiffPixels: ver.vsTofuDiffPixels,
        });
        loadedIds.add(item.id);
      } else {
        loaded.push({
          id: item.id,
          family: item.family,
          url: null,
          status: "error",
          error: ver.reason,
        });
        if (!allowMissingFonts) {
          throw new Error(`Failed to verify Fontconfig CJK font ${item.family}: ${ver.reason}`);
        }
      }
    } else {
      loaded.push({ id: item.id, family: item.family, url: null, status: "fontconfig" });
      loadedIds.add(item.id);
    }
  }
  return { loaded, loadedIds };
}

function scanInkBounds(imageData, width, height) {
  const d = imageData.data;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let nonZeroAlphaPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = d[(y * width + x) * 4 + 3];
      if (a > 0) {
        nonZeroAlphaPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (nonZeroAlphaPixels === 0) {
    return { empty: true, minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0, nonZeroAlphaPixels: 0 };
  }
  return {
    empty: false,
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    nonZeroAlphaPixels,
  };
}

function diffRgbaBuffers(a, b) {
  assert(a.length === b.length, `Buffer lengths differ: ${a.length} vs ${b.length}`);
  let diffPixels = 0;
  let maxChannelDelta = 0;
  const totalPixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const da = Math.abs(a[i + 3] - b[i + 3]);
    const m = Math.max(dr, dg, db, da);
    if (m > 0) {
      diffPixels++;
      if (m > maxChannelDelta) maxChannelDelta = m;
    }
  }
  return {
    totalPixels,
    diffPixels,
    diffPct: Number(((diffPixels / totalPixels) * 100).toFixed(4)),
    maxChannelDelta,
  };
}

async function readbackViaWebGPU(sourceCanvas) {
  if (!("gpu" in navigator) || !navigator.gpu) {
    return { available: false, reason: "navigator.gpu absent" };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, reason: "requestAdapter returned null" };
    }
    const device = await adapter.requestDevice();
    const width = sourceCanvas.width;
    const height = sourceCanvas.height;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const texture = device.createTexture({
      size: [width, height, 1],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: sourceCanvas },
      { texture },
      [width, height]
    );
    const readBuf = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer(
      { texture },
      { buffer: readBuf, bytesPerRow, rowsPerImage: height },
      [width, height, 1]
    );
    device.queue.submit([enc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(readBuf.getMappedRange());
    const unpacked = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      unpacked.set(
        mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4),
        y * width * 4
      );
    }
    readBuf.unmap();
    readBuf.destroy();
    texture.destroy();
    device.destroy();
    return { available: true, rgba: unpacked };
  } catch (err) {
    return { available: false, reason: String(err) };
  }
}

function readbackViaWebGL2(sourceCanvas) {
  const glCanvas = document.createElement("canvas");
  glCanvas.width = sourceCanvas.width;
  glCanvas.height = sourceCanvas.height;
  const gl = glCanvas.getContext("webgl2", { premultipliedAlpha: false });
  if (!gl) {
    return { available: false, reason: "webgl2 context unavailable" };
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0
  );
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    return { available: false, reason: `FBO incomplete: 0x${status.toString(16)}` };
  }
  const rgba = new Uint8Array(sourceCanvas.width * sourceCanvas.height * 4);
  gl.readPixels(
    0,
    0,
    sourceCanvas.width,
    sourceCanvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    rgba
  );
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(tex);
  return { available: true, rgba };
}

export async function runBrowserSuite({
  wasmUrl,
  availableFonts,
  missingFontIds = [],
  allowMissingFonts = false,
}) {
  const { loaded: loadedFonts, loadedIds } = await loadProbeFonts(
    availableFonts,
    allowMissingFonts
  );
  const missingSet = new Set(missingFontIds);
  const hasRefFont = (id) => !missingSet.has(id) && loadedIds.has(id);

  // Map fontId -> required reference font id (for fail-closed / unavailable gating).
  const fontIdToRefId = {
    1: "latin",
    2: "garamond",
    3: "arabic",
    4: "devanagari",
    5: "cjk",
    6: "emoji",
  };

  const fontMap = {
    1: '"ProbeLatin", "DejaVu Sans", sans-serif',
    2: '"ProbeGaramond", "DejaVu Serif", serif',
    3: '"ProbeArabic", "DejaVu Sans", sans-serif',
    4: '"ProbeDevanagari", "DejaVu Sans", sans-serif',
    5: '"ProbeCJK", "ProbeLatin", sans-serif',
    6: '"ProbeEmoji", "ProbeLatin", sans-serif',
    7: '"DynamicEBGaramond", "DejaVu Sans", sans-serif',
    8: '"NonExistentCustomFont", "ProbeArabic", "ProbeDevanagari", "ProbeCJK", "ProbeEmoji", "DejaVu Sans", sans-serif',
  };

  const wasmResp = await fetch(wasmUrl);
  assert(wasmResp.ok, `Failed to fetch wasm: ${wasmResp.status}`);
  const wasmBytes = await wasmResp.arrayBuffer();

  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 128;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  assert(ctx !== null, "2D canvas context unavailable");

  // 1. Zero-import & export validation
  const mod = await WebAssembly.compile(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
  assert(imports.length === 0, `Wasm module must have 0 imports, got ${imports.length}`);

  const results = {
    userAgent: navigator.userAgent,
    devicePixelRatio: window.devicePixelRatio,
    loadedFonts,
    wasm: {
      byteLength: wasmBytes.byteLength,
      importCount: imports.length,
      exportCount: exports.length,
      exports,
    },
    roundCountsTable: [],
    shapingErrors: [],
    caretRoundTrips: [],
    fontEpochAndInvalidation: {},
    memoryGrowSafety: {},
    renderingParity: [],
    passedAssertions: 0,
  };

  const check = (cond, msg) => {
    assert(cond, msg);
    results.passedAssertions++;
  };

  const makeDriver = async () =>
    WasmTextProbeDriver.load(wasmBytes, { fontMap, measureContext: ctx });

  // =========================================================================
  // 2. Intrinsic sizing, nested Flex/Grid wrapping, ellipsis, mid-word & 3rd round
  // =========================================================================
  {
    const drv = await makeDriver();
    try {
      const textA = "Blood React brings zero-import WebAssembly text layout to real browsers.";
      const textB = "Flex item one with multiple words";
      const textC = "Second flex child wraps cleanly";

      drv.setNodeText(10, textA, { fontId: 1, sizePx: 16 });
      drv.setNodeText(11, textB, { fontId: 1, sizePx: 16 });
      drv.setNodeText(12, textC, { fontId: 1, sizePx: 16 });
      drv.setNodeContainer(20, {
        kind: NODE_KIND_FLEX_ROW,
        gapPx: 12,
        paddingPx: 4,
        children: [11, 12],
      });
      drv.setNodeContainer(2, {
        kind: NODE_KIND_GRID,
        columns: 2,
        gapPx: 16,
        paddingPx: 8,
        children: [10, 20],
      });
      drv.setNodeContainer(1, {
        kind: NODE_KIND_FLEX_COL,
        paddingPx: 10,
        children: [2],
      });

      const rCold = drv.runLayout(1, 640);
      const snapRoot = drv.readLayout(1);
      const snapA = drv.readLayout(10);
      const snapB = drv.readLayout(11);
      const snapC = drv.readLayout(12);

      check(rCold.rounds === 1, `Nested Grid+Flex cold layout expected 1 round, got ${rCold.rounds}`);
      check(snapA.minContentPx > 0 && snapA.maxContentPx > snapA.minContentPx, "TextA min-content < max-content");
      check(snapRoot.maxContentPx > snapRoot.minContentPx, "Root container max-content > min-content");
      check(snapA.lineCount >= 2, `TextA should wrap in 2-col 640px grid, got ${snapA.lineCount} lines`);
      check(snapC.xPx > snapB.xPx, `FlexRow child C x (${snapC.xPx}) should be > child B x (${snapB.xPx})`);

      results.roundCountsTable.push({
        caseName: "Nested FlexCol -> Grid(2) -> FlexRow (cold cache)",
        rounds: rCold.rounds,
        segmentsMeasured: rCold.totalSegmentsMeasured,
        lines: snapA.lineCount,
        notes: `min=${snapA.minContentPx.toFixed(1)}px, max=${snapA.maxContentPx.toFixed(1)}px`,
      });

      // Warm cache identical layout -> 0 rounds
      const rWarm = drv.runLayout(1, 640);
      const snapAWarm = drv.readLayout(10);
      check(rWarm.rounds === 0, `Warm cache expected 0 rounds, got ${rWarm.rounds}`);
      check(rWarm.totalSegmentsMeasured === 0, "Warm cache should measure 0 segments");
      check(snapAWarm.layoutGeneration === snapA.layoutGeneration, "Warm cache must not bump layoutGeneration");
      check((snapAWarm.flagsOut & OUT_FLAG_CACHE_REUSED) !== 0, "Warm cache must set OUT_FLAG_CACHE_REUSED");

      results.roundCountsTable.push({
        caseName: "Nested FlexCol -> Grid(2) -> FlexRow (warm cache, same width)",
        rounds: rWarm.rounds,
        segmentsMeasured: rWarm.totalSegmentsMeasured,
        lines: snapAWarm.lineCount,
        notes: `layoutGeneration unchanged (${snapAWarm.layoutGeneration})`,
      });

      // Ancestor width shrink 640px -> 420px (stays above child min-content -> 0 extra JS rounds!)
      const hitsBeforeMid = drv.readCacheStats().totalHits;
      const rShrinkZero = drv.runLayout(1, 420);
      const snapAMid = drv.readLayout(10);
      const hitsAfterMid = drv.readCacheStats().totalHits;

      check(
        rShrinkZero.rounds === 0 && rShrinkZero.totalSegmentsMeasured === 0,
        `Ancestor width shrink above min-content (640->420px) expected 0 rounds, got ${rShrinkZero.rounds}`
      );
      check(
        snapAMid.layoutGeneration === snapA.layoutGeneration + 1,
        `Ancestor width shrink (640->420px) must increment child layoutGeneration`
      );
      check(
        (snapAMid.flagsOut & OUT_FLAG_INVALIDATED_BY_WIDTH) !== 0,
        "Child must record OUT_FLAG_INVALIDATED_BY_WIDTH on 640->420px shrink"
      );
      check(
        snapAMid.lineCount > snapA.lineCount,
        `Child should wrap into more lines at 420px (${snapAMid.lineCount} vs ${snapA.lineCount})`
      );

      results.roundCountsTable.push({
        caseName: "Ancestor width shrink 640px -> 420px (above min-content, unchanged children)",
        rounds: rShrinkZero.rounds,
        segmentsMeasured: rShrinkZero.totalSegmentsMeasured,
        lines: snapAMid.lineCount,
        notes: `0 rounds, cacheHits +${hitsAfterMid - hitsBeforeMid}, invalidated_by_width=true`,
      });

      // Deeper ancestor width shrink 420px -> 260px (triggers mid-word break in inner FlexRow!)
      const hitsBeforeShrink = drv.readCacheStats().totalHits;
      const rShrink = drv.runLayout(1, 260);
      const snapAShrink = drv.readLayout(10);
      const hitsAfterShrink = drv.readCacheStats().totalHits;

      check(
        snapAShrink.layoutGeneration === snapAMid.layoutGeneration + 1,
        `Ancestor width shrink must increment child layoutGeneration (${snapAMid.layoutGeneration} -> ${snapAShrink.layoutGeneration})`
      );
      check(
        (snapAShrink.flagsOut & OUT_FLAG_INVALIDATED_BY_WIDTH) !== 0,
        "Child must record OUT_FLAG_INVALIDATED_BY_WIDTH"
      );
      check(
        snapAShrink.lineCount > snapAMid.lineCount,
        `Child should wrap into more lines at 260px (${snapAShrink.lineCount} vs ${snapAMid.lineCount})`
      );
      check(
        hitsAfterShrink > hitsBeforeShrink,
        `Ancestor width shrink must reuse cached word metrics (hits ${hitsBeforeShrink} -> ${hitsAfterShrink})`
      );

      results.roundCountsTable.push({
        caseName: "Ancestor width shrink 420px -> 260px (forces mid-word break in nested FlexRow)",
        rounds: rShrink.rounds,
        segmentsMeasured: rShrink.totalSegmentsMeasured,
        lines: snapAShrink.lineCount,
        notes: `cacheHits +${hitsAfterShrink - hitsBeforeShrink}, invalidated_by_width=true`,
      });

      results.fontEpochAndInvalidation.ancestorWidthInvalidation = {
        wideAvailPx: 640,
        mediumAvailPx: 420,
        narrowAvailPx: 260,
        childLinesWide: snapA.lineCount,
        childLinesMedium: snapAMid.lineCount,
        childLinesNarrow: snapAShrink.lineCount,
        childGenWide: snapA.layoutGeneration,
        childGenMedium: snapAMid.layoutGeneration,
        childGenNarrow: snapAShrink.layoutGeneration,
        roundsOnMediumResize: rShrinkZero.rounds,
        segmentsMeasuredOnMediumResize: rShrinkZero.totalSegmentsMeasured,
        cacheHitsDeltaMedium: hitsAfterMid - hitsBeforeMid,
        roundsOnNarrowResize: rShrink.rounds,
        segmentsMeasuredOnNarrowResize: rShrink.totalSegmentsMeasured,
        cacheHitsDeltaNarrow: hitsAfterShrink - hitsBeforeShrink,
        invalidatedFlagSet: (snapAShrink.flagsOut & OUT_FLAG_INVALIDATED_BY_WIDTH) !== 0,
      };

      // Ellipsis truncation (maxLines = 1)
      const ellText = "Zero-import WebAssembly text measurement with exact ellipsis truncation";
      drv.setNodeText(30, ellText, {
        fontId: 1,
        sizePx: 16,
        maxLines: 1,
        flags: TEXT_FLAG_ELLIPSIS,
      });
      const rEll = drv.runLayout(30, 180);
      const snapEll = drv.readLayout(30);
      check(rEll.rounds === 2, `Ellipsis maxLines=1 expected 2 rounds, got ${rEll.rounds}`);
      check(snapEll.lineCount === 1, `Ellipsis maxLines=1 expected 1 line, got ${snapEll.lineCount}`);
      check((snapEll.flagsOut & OUT_FLAG_TRUNCATED) !== 0, "Ellipsis must set OUT_FLAG_TRUNCATED");
      check((snapEll.lines[0].flags & LINE_FLAG_ELLIPSIS) !== 0, "Line 0 must set LINE_FLAG_ELLIPSIS");
      const renderedEll = ellText.slice(snapEll.lines[0].utf16Start, snapEll.lines[0].utf16End) + "…";
      ctx.font = `400 16px ${fontMap[1]}`;
      ctx.direction = "ltr";
      ctx.letterSpacing = "0px";
      const actualEllPx = ctx.measureText(renderedEll).width;
      check(actualEllPx <= 180.05, `Truncated ellipsis "${renderedEll}" measured ${actualEllPx}px > 180px`);

      results.roundCountsTable.push({
        caseName: "Ellipsis truncation (max_lines=1, avail=180px)",
        rounds: rEll.rounds,
        segmentsMeasured: rEll.totalSegmentsMeasured,
        lines: snapEll.lineCount,
        notes: `"${renderedEll}" (${actualEllPx.toFixed(2)}px <= 180px)`,
      });

      // Overlong word mid-word break -> 2 rounds
      const overlongWord = "Supercalifragilisticexpialidocious";
      drv.setNodeText(31, overlongWord, { fontId: 1, sizePx: 16 });
      const rMid = drv.runLayout(31, 90);
      const snapMid = drv.readLayout(31);
      check(rMid.rounds === 2, `Mid-word break expected 2 rounds, got ${rMid.rounds}`);
      check(snapMid.lineCount >= 3, `Overlong word should break into >=3 lines at 90px, got ${snapMid.lineCount}`);
      check((snapMid.lines[0].flags & LINE_FLAG_MID_WORD_BREAK) !== 0, "Mid-word break flag must be set");

      results.roundCountsTable.push({
        caseName: "Overlong word mid-word break (avail=90px)",
        rounds: rMid.rounds,
        segmentsMeasured: rMid.totalSegmentsMeasured,
        lines: snapMid.lineCount,
        notes: `broken into ${snapMid.lineCount} grapheme-safe slices`,
      });

      // 300-character unbroken word regression test (verifies zero silent truncation past 256 graphemes)
      {
        const drv300 = await makeDriver();
        try {
          const word300 = "abcdefghij".repeat(30);
          check(word300.length === 300, "300-char test fixture length must be 300");
          drv300.setNodeText(33, word300, { fontId: 1, sizePx: 16, maxLines: 0, flags: 0 });
          const r300 = drv300.runLayout(33, 90);
          const snap300 = drv300.readLayout(33);
          check(
            (snap300.flagsOut & OUT_FLAG_TRUNCATED) === 0,
            "300-char unbroken word with max_lines=0 must NOT set OUT_FLAG_TRUNCATED"
          );
          check(snap300.lineCount >= 20, `300-char word at 90px expected >=20 lines, got ${snap300.lineCount}`);
          let curB = 0;
          let curU16 = 0;
          for (const line of snap300.lines) {
            check(line.byteStart === curB, `Line byte gap at ${curB} vs ${line.byteStart}`);
            check(line.utf16Start === curU16, `Line utf16 gap at ${curU16} vs ${line.utf16Start}`);
            check(line.byteEnd > line.byteStart, "300-char mid-word line must be non-empty");
            curB = line.byteEnd;
            curU16 = line.utf16End;
          }
          check(curB === 300 && curU16 === 300, `300-char word must cover 0..300 completely, got ${curB}/${curU16}`);

          results.roundCountsTable.push({
            caseName: "300-char unbroken word mid-word break (zero text loss past 256)",
            rounds: r300.rounds,
            segmentsMeasured: r300.totalSegmentsMeasured,
            lines: snap300.lineCount,
            notes: `covered exact 0..300 bytes across ${snap300.lineCount} lines`,
          });
        } finally {
          drv300.destroy();
        }
      }

      // Stale same-epoch response replay rejection test against compiled Wasm
      {
        const drvStale = await makeDriver();
        try {
          drvStale.setNodeText(40, "a", { fontId: 1, sizePx: 16 });
          const p1 =
            drvStale.exports.probe_prepare(
              drvStale.handle,
              40,
              drvStale.reqBufPtr >>> 0,
              drvStale.reqBufCap >>> 0
            ) >>> 0;
          drvStale.views();
          check(p1 === STATUS_NEED_TEXT, "Batch 1 prepare must return STATUS_NEED_TEXT");
          const b1 = drvStale.fulfillPendingBatch();
          check(b1.accepted === b1.batchCount && b1.batchCount > 0, "Batch 1 supply must accept");
          const l1 =
            drvStale.exports.probe_layout(
              drvStale.handle,
              40,
              200000,
              drvStale.reqBufPtr >>> 0,
              drvStale.reqBufCap >>> 0
            ) >>> 0;
          drvStale.views();
          check(l1 === STATUS_OK, "Batch 1 layout must succeed");

          // Start batch 2 for a wider word in the SAME font_epoch!
          drvStale.setNodeText(41, "wider", { fontId: 1, sizePx: 16 });
          const p2 =
            drvStale.exports.probe_prepare(
              drvStale.handle,
              41,
              drvStale.reqBufPtr >>> 0,
              drvStale.reqBufCap >>> 0
            ) >>> 0;
          drvStale.views();
          check(p2 === STATUS_NEED_TEXT, "Batch 2 prepare must return STATUS_NEED_TEXT");

          // Replay batch 1's exact response -> MUST be rejected (0 accepted)!
          const replayedAccepted = drvStale.supplyRawMetrics(b1.supplyCopy);
          check(
            replayedAccepted === 0,
            `Stale same-epoch batch 1 replay must be rejected (0 accepted), got ${replayedAccepted}`
          );

          // Now supply real batch 2 metrics and verify exact Canvas width of "wider"
          const b2 = drvStale.fulfillPendingBatch();
          check(b2.accepted === b2.batchCount, "Real batch 2 supply must succeed");
          const l2 =
            drvStale.exports.probe_layout(
              drvStale.handle,
              41,
              200000,
              drvStale.reqBufPtr >>> 0,
              drvStale.reqBufCap >>> 0
            ) >>> 0;
          drvStale.views();
          check(l2 === STATUS_OK, "Batch 2 layout must succeed");
          const snapWider = drvStale.readLayout(41);
          ctx.font = `400 16px ${fontMap[1]}`;
          ctx.direction = "ltr";
          ctx.letterSpacing = "0px";
          const expectedWiderPx = ctx.measureText("wider").width;
          check(
            Math.abs(snapWider.maxContentPx - expectedWiderPx) <= 0.01,
            `"wider" width ${snapWider.maxContentPx}px != Canvas ${expectedWiderPx}px (cache polluted?)`
          );
        } finally {
          drvStale.destroy();
        }
      }

      // Terminal LF / CRLF / bare newline trailing empty line, caret & ancestor height test
      {
        const drvNl = await makeDriver();
        try {
          drvNl.setNodeText(50, "a", { fontId: 1, sizePx: 16, flags: TEXT_FLAG_COMPUTE_CARETS });
          drvNl.setNodeText(51, "a\n", { fontId: 1, sizePx: 16, flags: TEXT_FLAG_COMPUTE_CARETS });
          drvNl.setNodeText(52, "a\r\n", { fontId: 1, sizePx: 16, flags: TEXT_FLAG_COMPUTE_CARETS });
          drvNl.setNodeText(53, "\n", { fontId: 1, sizePx: 16, flags: TEXT_FLAG_COMPUTE_CARETS });
          drvNl.setNodeContainer(54, { kind: NODE_KIND_FLEX_COL, children: [51] });

          drvNl.runLayout(50, 200);
          drvNl.runLayout(54, 200);
          drvNl.runLayout(52, 200);
          drvNl.runLayout(53, 200);

          const sA = drvNl.readLayout(50);
          const sLf = drvNl.readLayout(51);
          const sParent = drvNl.readLayout(54);
          const sCrlf = drvNl.readLayout(52);
          const sBare = drvNl.readLayout(53);

          check(sA.lineCount === 1, `"a" expected 1 line, got ${sA.lineCount}`);
          check(sLf.lineCount === 2, `"a\\n" expected 2 lines, got ${sLf.lineCount}`);
          check(
            Math.abs(sLf.heightPx - sA.heightPx * 2) <= 0.01,
            `"a\\n" height (${sLf.heightPx}px) must equal 2x "a" height (${sA.heightPx * 2}px)`
          );
          check(
            Math.abs(sParent.heightPx - sLf.heightPx) <= 0.01,
            `FlexCol parent height (${sParent.heightPx}px) must reflect trailing empty line (${sLf.heightPx}px)`
          );
          check(
            sLf.carets.length === 3 &&
              sLf.carets[2].byteOffset === 2 &&
              sLf.carets[2].utf16Offset === 2 &&
              sLf.carets[2].lineIndex === 1 &&
              sLf.carets[2].xPx === 0,
            `"a\\n" missing trailing caret on line 1: ${JSON.stringify(sLf.carets)}`
          );
          check(
            sCrlf.lineCount === 2 &&
              sCrlf.carets.length === 3 &&
              sCrlf.carets[2].byteOffset === 3 &&
              sCrlf.carets[2].utf16Offset === 3 &&
              sCrlf.carets[2].lineIndex === 1,
            `"a\\r\\n" missing trailing empty line / caret`
          );
          check(
            sBare.lineCount === 2 &&
              sBare.carets.length === 2 &&
              sBare.carets[1].byteOffset === 1 &&
              sBare.carets[1].lineIndex === 1,
            `"\\n" must produce 2 empty lines and 2 carets`
          );
        } finally {
          drvNl.destroy();
        }
      }

      // Combined mid-word break on line 1 pushing overflow into max_lines=2 + ellipsis -> 3 rounds on cold cache!
      const drvThree = await makeDriver();
      try {
        const combinedText = "Supercalifragilisticexpialidocious trailing overflow words";
        drvThree.setNodeText(32, combinedText, {
          fontId: 1,
          sizePx: 16,
          maxLines: 2,
          flags: TEXT_FLAG_ELLIPSIS,
        });
        const rThree = drvThree.runLayout(32, 110);
        const snapThree = drvThree.readLayout(32);
        check(
          rThree.rounds === 3,
          `Combined mid-word break + line-2 ellipsis (cold cache) expected 3 rounds, got ${rThree.rounds}`
        );
        check(snapThree.lineCount === 2, `Expected 2 lines, got ${snapThree.lineCount}`);
        check((snapThree.lines[0].flags & LINE_FLAG_MID_WORD_BREAK) !== 0, "Line 0 must be mid-word break");
        check((snapThree.lines[1].flags & LINE_FLAG_ELLIPSIS) !== 0, "Line 1 must be ellipsis");
        const l2Ell =
          combinedText.slice(snapThree.lines[1].utf16Start, snapThree.lines[1].utf16End) + "…";
        check(ctx.measureText(l2Ell).width <= 110.05, `Line 2 ellipsis "${l2Ell}" exceeded 110px`);

        results.roundCountsTable.push({
          caseName: "Mid-word break + max_lines=2 ellipsis (cold cache, 3rd-round edge case)",
          rounds: rThree.rounds,
          segmentsMeasured: rThree.totalSegmentsMeasured,
          lines: snapThree.lineCount,
          notes: `R1=words, R2=mid-word graphemes, R3=line-2 ellipsis ("${l2Ell}")`,
        });
      } finally {
        drvThree.destroy();
      }
    } finally {
      drv.destroy();
    }
  }

  // =========================================================================
  // 3. Complex scripts through Wasm protocol (summed vs whole-line verified)
  // =========================================================================
  {
    const scriptCases = [
      {
        label: "Latin kerning/ligatures (EB Garamond)",
        fontId: 2,
        sizePx: 24,
        availPx: 220,
        rtl: false,
        text: "AVATAR Office waffle fluff efficient difficult To Wa TY",
      },
      {
        label: "Latin NFD combining marks (e\\u0301)",
        fontId: 2,
        sizePx: 20,
        availPx: 160,
        rtl: false,
        text: "Cafe\u0301 re\u0301sume\u0301 na\u0308ive co\u0308operate",
      },
      {
        label: "Arabic RTL joining",
        fontId: 3,
        sizePx: 22,
        availPx: 180,
        rtl: true,
        text: "مرحبا بالعالم العربي الجميل في المتصفح",
      },
      {
        label: "Arabic + Latin mixed bidi",
        fontId: 3,
        sizePx: 20,
        availPx: 180,
        rtl: true,
        text: "مرحبا World 123 بالعالم العربي",
      },
      {
        label: "Devanagari conjuncts & matras",
        fontId: 4,
        sizePx: 22,
        availPx: 180,
        rtl: false,
        text: "नमस्ते दुनिया क्षत्रिय हिन्दी भाषा परीक्षण",
      },
      {
        label: "CJK line breaking + kinsoku",
        fontId: 5,
        sizePx: 18,
        availPx: 150,
        rtl: false,
        text: "日本語テキストの折り返しテスト。行頭禁則文字も確認します。",
      },
      {
        label: "Emoji ZWJ sequences",
        fontId: 6,
        sizePx: 22,
        availPx: 140,
        rtl: false,
        text: "Family 👨‍👩‍👧‍👦 flag 🇺🇸 wave 👋🏽 rocket 🚀 done",
      },
    ];

    for (const sc of scriptCases) {
      const refId = fontIdToRefId[sc.fontId];
      if (refId && !hasRefFont(refId)) {
        results.roundCountsTable.push({
          caseName: `${sc.label} [summed wrap]`,
          status: "unavailable",
          reason: `missing reference font (${refId})`,
        });
        results.roundCountsTable.push({
          caseName: `${sc.label} [whole-line verified]`,
          status: "unavailable",
          reason: `missing reference font (${refId})`,
        });
        continue;
      }
      const drvSum = await makeDriver();
      const drvVer = await makeDriver();
      try {
        const baseFlags = sc.rtl ? TEXT_FLAG_RTL : 0;
        drvSum.setNodeText(1, sc.text, {
          fontId: sc.fontId,
          sizePx: sc.sizePx,
          flags: baseFlags,
        });
        const rSum = drvSum.runLayout(1, sc.availPx);
        const snapSum = drvSum.readLayout(1);

        drvVer.setNodeText(1, sc.text, {
          fontId: sc.fontId,
          sizePx: sc.sizePx,
          flags: baseFlags | TEXT_FLAG_VERIFY_LINES,
        });
        const rVer = drvVer.runLayout(1, sc.availPx);
        const snapVer = drvVer.readLayout(1);

        check(snapSum.lineCount >= 1, `${sc.label}: expected >=1 lines`);
        check(snapVer.lineCount >= 1, `${sc.label} (verified): expected >=1 lines`);
        check(
          (snapVer.flagsOut & OUT_FLAG_WHOLE_LINE_VERIFIED) !== 0,
          `${sc.label}: expected OUT_FLAG_WHOLE_LINE_VERIFIED`
        );

        let maxLineDeltaPx = 0;
        for (const l of snapVer.lines) {
          const d = Math.abs(l.summedWidthPx - l.shapedWidthPx);
          if (d > maxLineDeltaPx) maxLineDeltaPx = d;
        }

        results.roundCountsTable.push({
          caseName: `${sc.label} [summed wrap]`,
          rounds: rSum.rounds,
          segmentsMeasured: rSum.totalSegmentsMeasured,
          lines: snapSum.lineCount,
          notes: `avail=${sc.availPx}px`,
        });
        results.roundCountsTable.push({
          caseName: `${sc.label} [whole-line verified]`,
          rounds: rVer.rounds,
          segmentsMeasured: rVer.totalSegmentsMeasured,
          lines: snapVer.lineCount,
          notes: `max |sum-shaped|=${maxLineDeltaPx.toFixed(3)}px`,
        });
      } finally {
        drvSum.destroy();
        drvVer.destroy();
      }
    }
  }

  // =========================================================================
  // 4. Summed-Segment vs Whole-Line Canvas `measureText` Shaping Error Matrix
  // =========================================================================
  {
    const measureRaw = (text, fontId, sizePx, rtl = false, letterSpacingPx = 0) => {
      ctx.font = `400 ${sizePx}px ${fontMap[fontId]}`;
      ctx.direction = rtl ? "rtl" : "ltr";
      if ("fontKerning" in ctx) ctx.fontKerning = "normal";
      if ("letterSpacing" in ctx) ctx.letterSpacing = `${letterSpacingPx}px`;
      return ctx.measureText(text).width;
    };

    const matrixCases = [
      {
        script: "Latin kerning (EB Garamond, 16px)",
        fontId: 2,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 0,
        text: "AVATAR To Wa Va TY WAV",
      },
      {
        script: "Latin kerning (EB Garamond, 32px)",
        fontId: 2,
        sizePx: 32,
        rtl: false,
        letterSpacingPx: 0,
        text: "AVATAR To Wa Va TY WAV",
      },
      {
        script: "Latin ligatures fi/fl/ffi/ffl (EB Garamond, 16px)",
        fontId: 2,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 0,
        text: "office waffle fluff efficient difficult",
      },
      {
        script: "Latin ligatures fi/fl/ffi/ffl (EB Garamond, 32px)",
        fontId: 2,
        sizePx: 32,
        rtl: false,
        letterSpacingPx: 0,
        text: "office waffle fluff efficient difficult",
      },
      {
        script: "Latin hyphenated kerning To-Wa-Va-Te-Yo-Av-Ta (EB Garamond, 24px)",
        fontId: 2,
        sizePx: 24,
        rtl: false,
        letterSpacingPx: 0,
        text: "To-Wa-Va-Te-Yo-Av-Ta-Vo-We",
      },
      {
        script: "Latin fractional size 15.3px multi-word (EB Garamond)",
        fontId: 2,
        sizePx: 15.3,
        rtl: false,
        letterSpacingPx: 0,
        text: "AVATAR Office waffle fluff efficient difficult To Wa Va TY WAV",
      },
      {
        script: "Latin kerning + letterSpacing=2px (EB Garamond, 16px)",
        fontId: 2,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 2,
        text: "AVATAR office waffle",
      },
      {
        script: "Latin NFD combining marks (Noto Sans, 16px)",
        fontId: 1,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 0,
        text: "Cafe\u0301 re\u0301sume\u0301 na\u0308ive",
      },
      {
        script: "Arabic RTL sentence (Noto Sans Arabic, 16px)",
        fontId: 3,
        sizePx: 16,
        rtl: true,
        letterSpacingPx: 0,
        text: "مرحبا بالعالم العربي الجميل",
      },
      {
        script: "Arabic RTL with harakat/tashkeel (Noto Sans Arabic, 24px)",
        fontId: 3,
        sizePx: 24,
        rtl: true,
        letterSpacingPx: 0,
        text: "فِي الْبِدَايَةِ كَانَ الْكَلَامُ جَمِيلًا",
      },
      {
        script: "Arabic RTL sentence (Noto Sans Arabic, 32px)",
        fontId: 3,
        sizePx: 32,
        rtl: true,
        letterSpacingPx: 0,
        text: "مرحبا بالعالم العربي الجميل",
      },
      {
        script: "Arabic single joined word (Noto Sans Arabic, 24px)",
        fontId: 3,
        sizePx: 24,
        rtl: true,
        letterSpacingPx: 0,
        text: "العربية",
      },
      {
        script: "Arabic + Latin mixed bidi (Noto Sans Arabic, 20px)",
        fontId: 3,
        sizePx: 20,
        rtl: true,
        letterSpacingPx: 0,
        text: "مرحبا World 123 بالعالم",
      },
      {
        script: "Devanagari sentence (Noto Sans Devanagari, 16px)",
        fontId: 4,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 0,
        text: "नमस्ते दुनिया क्षत्रिय हिन्दी भाषा",
      },
      {
        script: "Devanagari sentence (Noto Sans Devanagari, 32px)",
        fontId: 4,
        sizePx: 32,
        rtl: false,
        letterSpacingPx: 0,
        text: "नमस्ते दुनिया क्षत्रिय हिन्दी भाषा",
      },
      {
        script: "Devanagari conjunct word क्षत्रिय (24px)",
        fontId: 4,
        sizePx: 24,
        rtl: false,
        letterSpacingPx: 0,
        text: "क्षत्रिय",
      },
      {
        script: "Devanagari fractional 15.3px multi-word",
        fontId: 4,
        sizePx: 15.3,
        rtl: false,
        letterSpacingPx: 0,
        text: "नमस्ते दुनिया क्षत्रिय हिन्दी भाषा परीक्षण",
      },
      {
        script: "CJK sentence + brackets (Noto Sans CJK, 16px)",
        fontId: 5,
        sizePx: 16,
        rtl: false,
        letterSpacingPx: 0,
        text: "「日本語」（テキスト）の『折り返し』テスト。",
      },
      {
        script: "Emoji ZWJ sentence (Noto Color Emoji, 20px)",
        fontId: 6,
        sizePx: 20,
        rtl: false,
        letterSpacingPx: 0,
        text: "Family 👨‍👩‍👧‍👦 flag 🇺🇸 wave 👋🏽",
      },
    ];

    for (const mc of matrixCases) {
      const refId = fontIdToRefId[mc.fontId];
      if (refId && !hasRefFont(refId)) {
        results.shapingErrors.push({
          script: mc.script,
          status: "unavailable",
          reason: `missing reference font (${refId})`,
        });
        continue;
      }
      const wholePx = measureRaw(mc.text, mc.fontId, mc.sizePx, mc.rtl, mc.letterSpacingPx);
      const wordTokens = tokenizeLikeWasm(mc.text);
      const wordSumPx = wordTokens.reduce(
        (acc, t) => acc + measureRaw(t, mc.fontId, mc.sizePx, mc.rtl, mc.letterSpacingPx),
        0
      );
      const graphemes = segmentGraphemesIntl(mc.text).map((g) => g.segment);
      const graphemeSumPx = graphemes.reduce(
        (acc, g) => acc + measureRaw(g, mc.fontId, mc.sizePx, mc.rtl, mc.letterSpacingPx),
        0
      );
      const codepoints = Array.from(mc.text);
      const codepointSumPx = codepoints.reduce(
        (acc, cp) => acc + measureRaw(cp, mc.fontId, mc.sizePx, mc.rtl, mc.letterSpacingPx),
        0
      );

      const wordErrPx = wordSumPx - wholePx;
      const graphemeErrPx = graphemeSumPx - wholePx;
      const codepointErrPx = codepointSumPx - wholePx;

      check(wholePx > 0, `Whole-line measurement must be >0 for ${mc.script}`);
      results.shapingErrors.push({
        status: "measured",
        script: mc.script,
        wholeLinePx: Number(wholePx.toFixed(4)),
        wordTokenCount: wordTokens.length,
        wordSumPx: Number(wordSumPx.toFixed(4)),
        wordAbsErrPx: Number(Math.abs(wordErrPx).toFixed(4)),
        wordSignedErrPx: Number(wordErrPx.toFixed(4)),
        wordExceeds05Px: Math.abs(wordErrPx) > 0.5,
        graphemeCount: graphemes.length,
        graphemeSumPx: Number(graphemeSumPx.toFixed(4)),
        graphemeAbsErrPx: Number(Math.abs(graphemeErrPx).toFixed(4)),
        graphemeSignedErrPx: Number(graphemeErrPx.toFixed(4)),
        graphemeExceeds05Px: Math.abs(graphemeErrPx) > 0.5,
        codepointCount: codepoints.length,
        codepointSumPx: Number(codepointSumPx.toFixed(4)),
        codepointAbsErrPx: Number(Math.abs(codepointErrPx).toFixed(4)),
        codepointExceeds05Px: Math.abs(codepointErrPx) > 0.5,
      });
    }
  }

  // =========================================================================
  // 5. Font loading (`document.fonts` epoch bump), fallback fonts, DPI scale change
  // =========================================================================
  {
    const drv = await makeDriver();
    try {
      const sample = "AVATAR Typography waffle efficiency 12345";
      drv.setNodeText(1, sample, { fontId: 7, sizePx: 24 });

      // Before dynamic font load: uses fallback DejaVu Sans
      const rBefore = drv.runLayout(1, 1000);
      const snapBefore = drv.readLayout(1);
      const statsBefore = drv.readCacheStats();
      check(statsBefore.fontEpoch === 1, "Initial font_epoch must be 1");

      // Load DynamicEBGaramond via document.fonts API
      const deferredFont = availableFonts.find((f) => f.deferred);
      let dynamicLoaded = false;
      if (deferredFont && deferredFont.url) {
        const face = new FontFace("DynamicEBGaramond", `url(${deferredFont.url})`, {
          weight: "400",
          style: "normal",
        });
        await face.load();
        document.fonts.add(face);
        await document.fonts.ready;
        dynamicLoaded = face.status === "loaded";
      }
      if (!allowMissingFonts || deferredFont) {
        check(dynamicLoaded, "DynamicEBGaramond FontFace must load cleanly via document.fonts");
      }

      // Bump font epoch for webfont arrival
      const epoch2 = drv.bumpFontEpoch(1.0);
      check(epoch2 === 2, `Expected font_epoch=2 after bump, got ${epoch2}`);
      const statsAfterBump = drv.readCacheStats();
      check(statsAfterBump.cacheLen === 0, "Epoch bump must clear stale-epoch cache entries");
      check(statsAfterBump.totalEvictions > 0, "Epoch bump must record evictions");

      const rAfter = drv.runLayout(1, 1000);
      const snapAfter = drv.readLayout(1);
      check(rAfter.rounds === 1, `Post-font-load layout expected 1 round, got ${rAfter.rounds}`);
      if (dynamicLoaded) {
        check(
          Math.abs(snapAfter.maxContentPx - snapBefore.maxContentPx) > 1.0,
          `Width must change after webfont loads (before=${snapBefore.maxContentPx}px, after=${snapAfter.maxContentPx}px)`
        );
      }

      // Fallback font stack test (multi-script with missing primary family)
      const fallbackSample = "Hello مرحبا नमस्ते 日本語 👨‍👩‍👧‍👦";
      drv.setNodeText(2, fallbackSample, { fontId: 8, sizePx: 18 });
      const rFallback = drv.runLayout(2, 1000);
      const snapFallback = drv.readLayout(2);
      check(snapFallback.maxContentPx > 100, `Fallback multi-script width too small: ${snapFallback.maxContentPx}`);

      // DPI scale change (1.0x -> 2.0x)
      const epoch3 = drv.bumpFontEpoch(2.0);
      check(epoch3 === 3, `Expected font_epoch=3 after DPI bump, got ${epoch3}`);
      const rDpi = drv.runLayout(1, 1000);
      const statsDpi = drv.readCacheStats();
      check(statsDpi.dpiScaleMilli === 2000, `Expected dpiScaleMilli=2000, got ${statsDpi.dpiScaleMilli}`);
      check(rDpi.rounds === 1, `Post-DPI-bump layout expected 1 round, got ${rDpi.rounds}`);

      results.fontEpochAndInvalidation.documentFontsAndDpi = {
        dynamicFontLoaded: dynamicLoaded,
        widthBeforeLoadPx: snapBefore.maxContentPx,
        widthAfterLoadPx: snapAfter.maxContentPx,
        widthDeltaPx: Number((snapAfter.maxContentPx - snapBefore.maxContentPx).toFixed(3)),
        epochBefore: statsBefore.fontEpoch,
        epochAfterFontLoad: epoch2,
        epochAfterDpiChange: epoch3,
        evictionsOnFontBump: statsAfterBump.totalEvictions,
        fallbackStackWidthPx: snapFallback.maxContentPx,
        dpiScaleMilliAfterBump: statsDpi.dpiScaleMilli,
      };

      results.roundCountsTable.push({
        caseName: "document.fonts webfont load + epoch bump",
        rounds: rAfter.rounds,
        segmentsMeasured: rAfter.totalSegmentsMeasured,
        lines: snapAfter.lineCount,
        notes: `width ${snapBefore.maxContentPx.toFixed(1)}px -> ${snapAfter.maxContentPx.toFixed(1)}px`,
      });
    } finally {
      drv.destroy();
    }
  }

  // =========================================================================
  // 6. Grapheme Selection & Caret UTF-8 <-> UTF-16 Round Trips
  // =========================================================================
  {
    const caretSamples = [
      { label: "Latin + NFD combining (Cafe\\u0301)", fontId: 1, requiredRefs: ["latin"], text: "Cafe\u0301!" },
      { label: "Emoji ZWJ family + flag", fontId: 6, requiredRefs: ["emoji"], text: "A👨‍👩‍👧‍👦🇺🇸B" },
      { label: "Devanagari conjunct क्षत्रिय", fontId: 4, requiredRefs: ["devanagari"], text: "क्षत्रिय" },
      { label: "Devanagari Virama+ZWJ (क + ् + ZWJ + ष)", fontId: 4, requiredRefs: ["devanagari"], text: "\u0915\u094D\u200D\u0937" },
      { label: "Devanagari Virama+ZWNJ (क + ् + ZWNJ + ष)", fontId: 4, requiredRefs: ["devanagari"], text: "\u0915\u094D\u200C\u0937" },
      { label: "Arabic مرحبا", fontId: 3, rtl: true, requiredRefs: ["arabic"], text: "مرحبا" },
      { label: "CJK 日本語テスト", fontId: 5, requiredRefs: ["cjk"], text: "日本語テスト" },
      {
        label: "Mixed multi-script (ASCII + combining + ZWJ + Devanagari + CJK)",
        fontId: 8,
        requiredRefs: ["latin", "devanagari", "cjk", "emoji"],
        text: "Hi e\u0301 👨‍👩‍👧‍👦 क्ष 日!",
      },
    ];

    for (const cs of caretSamples) {
      const missingRef = cs.requiredRefs.find((rid) => !hasRefFont(rid));
      if (missingRef) {
        results.caretRoundTrips.push({
          label: cs.label,
          status: "unavailable",
          reason: `missing reference font (${missingRef})`,
        });
        results.roundCountsTable.push({
          caseName: `Caret computation: ${cs.label}`,
          status: "unavailable",
          reason: `missing reference font (${missingRef})`,
        });
        continue;
      }
      const drv = await makeDriver();
      try {
        drv.setNodeText(1, cs.text, {
          fontId: cs.fontId,
          sizePx: 20,
          flags: TEXT_FLAG_COMPUTE_CARETS | (cs.rtl ? TEXT_FLAG_RTL : 0),
        });
        const r = drv.runLayout(1, 1000);
        const snap = drv.readLayout(1);
        const utf8All = encoder.encode(cs.text);

        // Compare Blood grapheme boundaries against browser Intl.Segmenter
        const intlSegs = segmentGraphemesIntl(cs.text);
        const intlUtf16Bounds = [
          ...intlSegs.map((s) => s.index),
          cs.text.length,
        ];
        const wasmUtf16Bounds = snap.carets.map((c) => c.utf16Offset);

        ctx.font = `400 20px ${fontMap[cs.fontId]}`;
        ctx.direction = cs.rtl ? "rtl" : "ltr";
        ctx.letterSpacing = "0px";

        const isArabicJoinCp = (cp) =>
          (cp >= 0x0620 && cp <= 0x064a) ||
          (cp >= 0x066e && cp <= 0x06d3) ||
          cp === 0x06d5 ||
          (cp >= 0x0750 && cp <= 0x077f) ||
          (cp >= 0x08a0 && cp <= 0x08ff);

        let maxXErrPx = 0;
        let roundTripMismatches = 0;
        for (let ci = 0; ci < snap.carets.length; ci++) {
          const caret = snap.carets[ci];
          const decodedFromUtf8 = decoder.decode(utf8All.subarray(0, caret.byteOffset));
          const slicedFromUtf16 = cs.text.slice(0, caret.utf16Offset);
          if (decodedFromUtf8 !== slicedFromUtf16) {
            roundTripMismatches++;
          }
          let measureStr = slicedFromUtf16;
          if (ci > 0 && ci + 1 < snap.carets.length) {
            const prevU16 = snap.carets[ci - 1].utf16Offset;
            const prevCp = cs.text.codePointAt(prevU16) || 0;
            const nextCp = cs.text.codePointAt(caret.utf16Offset) || 0;
            if (isArabicJoinCp(prevCp) && isArabicJoinCp(nextCp)) {
              measureStr = slicedFromUtf16 + "\u200D";
            }
          }
          const expectedX = caret.utf16Offset === 0 ? 0 : ctx.measureText(measureStr).width;
          const xErr = Math.abs(caret.xPx - expectedX);
          if (xErr > maxXErrPx) maxXErrPx = xErr;
        }

        const intlExactMatch =
          intlUtf16Bounds.length === wasmUtf16Bounds.length &&
          intlUtf16Bounds.every((v, idx) => v === wasmUtf16Bounds[idx]);

        check(
          intlExactMatch,
          `${cs.label}: Wasm grapheme boundaries ${JSON.stringify(wasmUtf16Bounds)} != ICU Intl.Segmenter ${JSON.stringify(intlUtf16Bounds)}`
        );
        check(
          roundTripMismatches === 0,
          `${cs.label}: UTF-8 <-> UTF-16 caret round-trip mismatches: ${roundTripMismatches}`
        );
        check(
          maxXErrPx <= 0.002,
          `${cs.label}: caret x error ${maxXErrPx}px exceeds 0.002px rounding tolerance`
        );
        check(
          snap.carets[snap.carets.length - 1].byteOffset === utf8All.length,
          `${cs.label}: final caret byteOffset must equal UTF-8 byte length`
        );
        check(
          snap.carets[snap.carets.length - 1].utf16Offset === cs.text.length,
          `${cs.label}: final caret utf16Offset must equal JS string length`
        );

        // Non-trivial caret hit-test: verify monotonic offsets and probe quarter-span &
        // out-of-bounds coordinates rather than self-matching exact caret x positions.
        const hitTestNearest = (probeX) => {
          let best = snap.carets[0];
          let bestDist = Math.abs(best.xPx - probeX);
          for (let ci = 1; ci < snap.carets.length; ci++) {
            const d = Math.abs(snap.carets[ci].xPx - probeX);
            if (d < bestDist) {
              bestDist = d;
              best = snap.carets[ci];
            }
          }
          return best;
        };
        for (let ci = 0; ci + 1 < snap.carets.length; ci++) {
          const left = snap.carets[ci];
          const right = snap.carets[ci + 1];
          check(
            right.byteOffset > left.byteOffset && right.utf16Offset > left.utf16Offset,
            `${cs.label}: caret offsets must strictly increase at index ${ci}`
          );
          check(
            right.xPx >= left.xPx,
            `${cs.label}: caret xPx regressed (${left.xPx} -> ${right.xPx})`
          );
          const span = right.xPx - left.xPx;
          if (span > 0.05) {
            const hitLeft = hitTestNearest(left.xPx + span * 0.25);
            const hitRight = hitTestNearest(left.xPx + span * 0.75);
            check(
              hitLeft.byteOffset === left.byteOffset && hitLeft.utf16Offset === left.utf16Offset,
              `${cs.label}: 25% span probe between ${left.utf16Offset}..${right.utf16Offset} snapped to ${hitLeft.utf16Offset}`
            );
            check(
              hitRight.byteOffset === right.byteOffset && hitRight.utf16Offset === right.utf16Offset,
              `${cs.label}: 75% span probe between ${left.utf16Offset}..${right.utf16Offset} snapped to ${hitRight.utf16Offset}`
            );
            check(
              decoder.decode(utf8All.subarray(0, hitRight.byteOffset)) ===
                cs.text.slice(0, hitRight.utf16Offset),
              `${cs.label}: hit-test UTF-8/UTF-16 substring mismatch`
            );
          }
        }
        const hitBefore = hitTestNearest(-10);
        check(hitBefore.byteOffset === 0 && hitBefore.utf16Offset === 0, `${cs.label}: x=-10 must snap to start caret`);
        const lastCaret = snap.carets[snap.carets.length - 1];
        const hitAfter = hitTestNearest(lastCaret.xPx + 25);
        check(
          hitAfter.byteOffset === utf8All.length && hitAfter.utf16Offset === cs.text.length,
          `${cs.label}: x=end+25 must snap to final caret`
        );

        results.caretRoundTrips.push({
          label: cs.label,
          utf8Bytes: utf8All.length,
          utf16Units: cs.text.length,
          wasmCaretCount: snap.carets.length,
          intlBoundaryCount: intlUtf16Bounds.length,
          intlExactMatch,
          roundTripMismatches,
          maxXErrPx: Number(maxXErrPx.toFixed(4)),
          rounds: r.rounds,
        });

        results.roundCountsTable.push({
          caseName: `Caret computation: ${cs.label}`,
          rounds: r.rounds,
          segmentsMeasured: r.totalSegmentsMeasured,
          lines: snap.lineCount,
          notes: `${snap.carets.length} carets, utf8=${utf8All.length}B, utf16=${cs.text.length}u, intlMatch=${intlExactMatch}`,
        });
      } finally {
        drv.destroy();
      }
    }
  }

  // =========================================================================
  // 7. Wasm `memory.grow` Safety (>1 MB explicit alloc + >1.5 MB internal Blood heap)
  // =========================================================================
  {
    const drv = await makeDriver();
    try {
      const initialBuffer = drv.memory.buffer;
      const initialBytes = initialBuffer.byteLength;

      // Test A: Explicit 2 MiB allocation via probe_alloc
      const bigSize = 2 * 1024 * 1024;
      const bigPtr = drv.alloc(bigSize);
      const afterAllocBuf = drv.memory.buffer;
      const afterAllocBytes = afterAllocBuf.byteLength;
      const initialDetached =
        typeof initialBuffer.detached === "boolean"
          ? initialBuffer.detached
          : initialBuffer.byteLength === 0;

      check(afterAllocBuf !== initialBuffer, "2 MiB probe_alloc must grow Wasm linear memory");
      check(initialDetached, "Old ArrayBuffer must be detached after memory.grow");
      check(afterAllocBytes >= initialBytes + bigSize, "Grown memory must cover 2 MiB allocation");

      // Write sentinels across start, middle, and end using fresh reacquired view
      const { u8 } = drv.views();
      u8[bigPtr] = 0xa5;
      u8[bigPtr + 1024 * 1024] = 0x5a;
      u8[bigPtr + bigSize - 1] = 0x3c;
      check(
        drv.views().u8[bigPtr] === 0xa5 &&
          drv.views().u8[bigPtr + 1024 * 1024] === 0x5a &&
          drv.views().u8[bigPtr + bigSize - 1] === 0x3c,
        "Sentinel bytes across grown 2 MiB region must read back intact"
      );
      drv.free(bigPtr, bigSize);

      // Test B: Force memory.grow INSIDE Blood's own Vec/Map allocator (>1.5 MiB text tree)
      const preTreeBytes = drv.memory.buffer.byteLength;
      const chunk = "Blood React zero-import Wasm linear memory growth test segment. ";
      const nodeCount = 80;
      const childIds = [];
      let totalUtf8Bytes = 0;
      for (let i = 0; i < nodeCount; i++) {
        // ~20 KiB per node -> ~1.6 MiB total stored inside Blood ProbeState
        const text = `Node#${i} ` + chunk.repeat(320);
        totalUtf8Bytes += encoder.encode(text).length;
        const nid = 1000 + i;
        childIds.push(nid);
        drv.setNodeText(nid, text, { fontId: 1, sizePx: 14 });
      }
      drv.setNodeContainer(999, {
        kind: NODE_KIND_FLEX_COL,
        gapPx: 4,
        children: childIds,
      });

      const rGrow = drv.runLayout(999, 400);
      const snapLast = drv.readLayout(1000 + nodeCount - 1);
      const postTreeBytes = drv.memory.buffer.byteLength;

      check(
        postTreeBytes > preTreeBytes,
        `Internal Blood heap >1.5 MiB text tree must trigger memory.grow (${preTreeBytes} -> ${postTreeBytes})`
      );
      check(snapLast.lineCount > 10, `Last large node must lay out cleanly (${snapLast.lineCount} lines)`);
      check(drv.memoryGrowEvents.length >= 2, `Expected >=2 tracked memory.grow events, got ${drv.memoryGrowEvents.length}`);

      results.memoryGrowSafety = {
        initialMemoryBytes: initialBytes,
        after2MiBAllocBytes: afterAllocBytes,
        oldBufferDetached: initialDetached,
        internalTreeNodeCount: nodeCount,
        internalTreeUtf8Bytes: totalUtf8Bytes,
        preTreeMemoryBytes: preTreeBytes,
        postTreeMemoryBytes: postTreeBytes,
        treeLayoutRounds: rGrow.rounds,
        treeLayoutSegments: rGrow.totalSegmentsMeasured,
        growEventsCaptured: drv.memoryGrowEvents,
      };
    } finally {
      drv.destroy();
    }
  }

  // =========================================================================
  // 8. Browser Rendering Parity Check (Canvas2D vs OffscreenCanvas vs WebGPU/WebGL2)
  // =========================================================================
  {
    const paritySamples = [
      {
        script: "Latin ligatures & kerning (EB Garamond)",
        fontId: 2,
        sizePx: 28,
        rtl: false,
        text: "AVATAR office waffle fluff",
      },
      {
        script: "Arabic RTL joining (Noto Sans Arabic)",
        fontId: 3,
        sizePx: 28,
        rtl: true,
        text: "مرحبا بالعالم العربي",
      },
      {
        script: "Devanagari conjuncts (Noto Sans Devanagari)",
        fontId: 4,
        sizePx: 28,
        rtl: false,
        text: "क्षत्रिय हिन्दी नमस्ते",
      },
      {
        script: "CJK ideographs (Noto Sans CJK)",
        fontId: 5,
        sizePx: 26,
        rtl: false,
        text: "日本語テキスト表示",
      },
      {
        script: "Emoji ZWJ sequence (Noto Color Emoji)",
        fontId: 6,
        sizePx: 28,
        rtl: false,
        text: "👨‍👩‍👧‍👦 🇺🇸 👋🏽",
      },
    ];

    const W = 512;
    const H = 80;
    const originX = 256;
    const originY = 52;

    for (const ps of paritySamples) {
      const refId = fontIdToRefId[ps.fontId];
      if (refId && !hasRefFont(refId)) {
        results.renderingParity.push({
          script: ps.script,
          status: "unavailable",
          reason: `missing reference font (${refId})`,
        });
        continue;
      }
      const fontCss = `400 ${ps.sizePx}px ${fontMap[ps.fontId]}`;
      const dir = ps.rtl ? "rtl" : "ltr";

      // 1) Main-thread HTMLCanvasElement 2D
      const cMain = document.createElement("canvas");
      cMain.width = W;
      cMain.height = H;
      const gMain = cMain.getContext("2d", { willReadFrequently: true });
      gMain.clearRect(0, 0, W, H);
      gMain.font = fontCss;
      gMain.direction = dir;
      gMain.textAlign = "center";
      gMain.textBaseline = "alphabetic";
      gMain.fillStyle = "#ffffff";
      if ("fontKerning" in gMain) gMain.fontKerning = "normal";
      const tmMain = gMain.measureText(ps.text);
      gMain.fillText(ps.text, originX, originY);
      const imgMain = gMain.getImageData(0, 0, W, H);
      const inkMain = scanInkBounds(imgMain, W, H);

      // 2) OffscreenCanvas 2D
      const cOff = new OffscreenCanvas(W, H);
      const gOff = cOff.getContext("2d", { willReadFrequently: true });
      gOff.clearRect(0, 0, W, H);
      gOff.font = fontCss;
      gOff.direction = dir;
      gOff.textAlign = "center";
      gOff.textBaseline = "alphabetic";
      gOff.fillStyle = "#ffffff";
      if ("fontKerning" in gOff) gOff.fontKerning = "normal";
      const tmOff = gOff.measureText(ps.text);
      gOff.fillText(ps.text, originX, originY);
      const imgOff = gOff.getImageData(0, 0, W, H);

      const mainVsOff = diffRgbaBuffers(imgMain.data, imgOff.data);
      check(
        tmMain.width === tmOff.width,
        `${ps.script}: HTMLCanvas measureText (${tmMain.width}) != OffscreenCanvas (${tmOff.width})`
      );
      check(
        mainVsOff.diffPixels === 0,
        `${ps.script}: HTMLCanvas vs OffscreenCanvas had ${mainVsOff.diffPixels} diff pixels`
      );
      check(!inkMain.empty, `${ps.script}: rendered canvas had 0 non-transparent ink pixels!`);

      // Compare measureText actualBoundingBox ink width against actual rasterized pixels.
      // Vector outline fonts match within ~2px (AA fringes); color bitmap/COLR emoji fonts
      // (Noto Color Emoji) report the glyph tile bbox, which may contain a few px of
      // internal transparent margin, so rasterized ink must NEVER clip outside the bbox.
      const measuredInkWidth =
        (tmMain.actualBoundingBoxLeft || 0) + (tmMain.actualBoundingBoxRight || 0);
      const inkWidthDeltaPx = Math.abs(inkMain.width - measuredInkWidth);
      const expectedLeft = originX - (tmMain.actualBoundingBoxLeft || 0);
      const expectedRight = originX + (tmMain.actualBoundingBoxRight || 0);
      const leftOverflowPx = Math.max(0, expectedLeft - inkMain.minX);
      const rightOverflowPx = Math.max(0, inkMain.maxX + 1 - expectedRight);
      check(
        leftOverflowPx <= 2.5 && rightOverflowPx <= 2.5,
        `${ps.script}: rasterized ink [${inkMain.minX}, ${inkMain.maxX}] overflowed measureText bbox [${expectedLeft.toFixed(1)}, ${expectedRight.toFixed(1)}]`
      );
      if (ps.fontId !== 6) {
        check(
          inkWidthDeltaPx <= 2.5,
          `${ps.script}: vector rasterized ink width (${inkMain.width}px) diverged from measureText bbox (${measuredInkWidth.toFixed(2)}px)`
        );
      } else {
        check(
          inkMain.width > 0 && inkMain.width <= measuredInkWidth + 2.5,
          `${ps.script}: emoji ink width (${inkMain.width}px) exceeded measureText bbox (${measuredInkWidth.toFixed(2)}px)`
        );
      }

      // 3) GPU Texture upload readback parity (WebGPU if available + WebGL2)
      const webgpuRes = await readbackViaWebGPU(cOff);
      let webgpuDiffPixels = null;
      let webgpuMaxChannelDelta = null;
      if (webgpuRes.available) {
        const d = diffRgbaBuffers(imgOff.data, webgpuRes.rgba);
        webgpuDiffPixels = d.diffPixels;
        webgpuMaxChannelDelta = d.maxChannelDelta;
        // Monochrome alpha text (RGB=255) must be 100% bit-exact (0 diff pixels);
        // color emoji unpremultiplication (Skia CPU vs WebGPU Dawn) may round by 1 LSB on semi-transparent color edges.
        if (ps.fontId !== 6) {
          check(
            webgpuDiffPixels === 0,
            `${ps.script}: WebGPU copyExternalImageToTexture had ${webgpuDiffPixels} diff pixels (maxDelta=${webgpuMaxChannelDelta})`
          );
        } else {
          check(
            webgpuMaxChannelDelta <= 1,
            `${ps.script}: WebGPU copyExternalImageToTexture color emoji maxChannelDelta=${webgpuMaxChannelDelta} > 1 (diffPixels=${webgpuDiffPixels})`
          );
        }
      }
      const webglRes = readbackViaWebGL2(cMain);
      let webglDiffPixels = null;
      let webglMaxChannelDelta = null;
      if (webglRes.available) {
        const d = diffRgbaBuffers(imgMain.data, webglRes.rgba);
        webglDiffPixels = d.diffPixels;
        webglMaxChannelDelta = d.maxChannelDelta;
        if (ps.fontId !== 6) {
          check(
            webglDiffPixels === 0,
            `${ps.script}: WebGL2 texImage2D had ${webglDiffPixels} diff pixels (maxDelta=${webglMaxChannelDelta})`
          );
        } else {
          check(
            webglMaxChannelDelta <= 1,
            `${ps.script}: WebGL2 texImage2D color emoji maxChannelDelta=${webglMaxChannelDelta} > 1 (diffPixels=${webglDiffPixels})`
          );
        }
      }

      // 4) Compare whole-line rendering vs naive per-codepoint isolated rendering
      const cNaive = document.createElement("canvas");
      cNaive.width = W;
      cNaive.height = H;
      const gNaive = cNaive.getContext("2d", { willReadFrequently: true });
      gNaive.clearRect(0, 0, W, H);
      gNaive.font = fontCss;
      gNaive.direction = "ltr";
      gNaive.textAlign = "left";
      gNaive.textBaseline = "alphabetic";
      gNaive.fillStyle = "#ffffff";
      let cursorX = 20;
      for (const cp of Array.from(ps.text)) {
        gNaive.fillText(cp, cursorX, originY);
        cursorX += gNaive.measureText(cp).width;
      }
      const imgNaive = gNaive.getImageData(0, 0, W, H);
      const inkNaive = scanInkBounds(imgNaive, W, H);

      results.renderingParity.push({
        status: "measured",
        script: ps.script,
        measureTextAdvancePx: Number(tmMain.width.toFixed(3)),
        measureTextInkBoxWidthPx: Number(measuredInkWidth.toFixed(3)),
        rasterizedInkWidthPx: inkMain.width,
        inkVsMeasureDeltaPx: Number(inkWidthDeltaPx.toFixed(3)),
        htmlVsOffscreenDiffPixels: mainVsOff.diffPixels,
        webgpuAvailable: webgpuRes.available,
        webgpuReason: webgpuRes.available ? "ok" : webgpuRes.reason,
        webgpuDiffPixels,
        webgpuMaxChannelDelta,
        webgl2Available: webglRes.available,
        webgl2DiffPixels: webglDiffPixels,
        webgl2MaxChannelDelta: webglMaxChannelDelta,
        naivePerCodepointInkWidthPx: inkNaive.width,
        wholeVsNaiveInkDeltaPx: Number(Math.abs(inkNaive.width - inkMain.width).toFixed(3)),
      });
    }
  }

  return results;
}
