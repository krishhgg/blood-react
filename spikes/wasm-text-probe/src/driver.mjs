/**
 * Zero-import Wasm pre-layout batched text measurement JS driver.
 *
 * Key invariants enforced by this driver:
 * 1. Asserts `WebAssembly.Module.imports(mod).length === 0`.
 * 2. Never retains stale TypedArray / DataView views across Wasm calls that may
 *    trigger `memory.grow`; reacquires views whenever `memory.buffer` changes.
 * 3. Measures every text segment using a real browser `CanvasRenderingContext2D`
 *    (or `OffscreenCanvasRenderingContext2D`) `measureText()` call.
 */

export const STATUS_OK = 0;
export const STATUS_NEED_TEXT = 1;
export const STATUS_BUF_TOO_SMALL = 2;
export const STATUS_ERR = 3;

export const MAGIC_REQS = 0x53514552; // "REQS"
export const MAGIC_METR = 0x5254454d; // "METR"
export const MAGIC_LAYO = 0x4f59414c; // "LAYO"

export const NODE_KIND_TEXT = 0;
export const NODE_KIND_FLEX_ROW = 1;
export const NODE_KIND_FLEX_COL = 2;
export const NODE_KIND_GRID = 3;

export const TEXT_FLAG_ELLIPSIS = 1;
export const TEXT_FLAG_VERIFY_LINES = 2;
export const TEXT_FLAG_COMPUTE_CARETS = 4;
export const TEXT_FLAG_RTL = 8;
export const TEXT_FLAG_NO_WRAP = 16;

export const REQ_FLAG_RTL = 1;
export const REQ_FLAG_WHOLE_LINE = 2;
export const REQ_FLAG_ELLIPSIS_CANDIDATE = 4;
export const REQ_FLAG_CARET_PREFIX = 8;
export const REQ_FLAG_GRAPHEME = 16;

export const LINE_FLAG_ELLIPSIS = 1;
export const LINE_FLAG_MID_WORD_BREAK = 2;
export const LINE_FLAG_WHOLE_LINE_MEASURED = 4;

export const OUT_FLAG_TRUNCATED = 1;
export const OUT_FLAG_INVALIDATED_BY_WIDTH = 2;
export const OUT_FLAG_WHOLE_LINE_VERIFIED = 4;
export const OUT_FLAG_FALLBACK_USED = 8;
export const OUT_FLAG_CACHE_REUSED = 16;
export const OUT_FLAG_ROUND_CAP_EXHAUSTED = 32;

export const READ_TOO_SMALL_BIT = 0x80000000;

const REQUIRED_EXPORTS = [
  "memory",
  "probe_init",
  "probe_destroy",
  "probe_alloc",
  "probe_free",
  "probe_set_node_text",
  "probe_set_node_container",
  "probe_bump_font_epoch",
  "probe_prepare",
  "probe_supply_metrics",
  "probe_layout",
  "probe_read_layout",
  "probe_req_buf_size",
  "probe_copy_requests",
  "probe_cache_stats",
];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export class WasmTextProbeDriver {
  constructor(instance, mod, { fontMap, measureContext }) {
    this.instance = instance;
    this.module = mod;
    this.exports = instance.exports;
    this.memory = instance.exports.memory;
    this.fontMap = fontMap;
    this.ctx = measureContext;

    this._cachedBuffer = this.memory.buffer;
    this._cachedByteLength = this._cachedBuffer.byteLength;
    this._u8 = new Uint8Array(this._cachedBuffer);
    this._dv = new DataView(this._cachedBuffer);
    this.memoryGrowEvents = [];

    if (typeof this.exports.__wasm_call_ctors === "function") {
      this.exports.__wasm_call_ctors();
    }

    this.handle = this.exports.probe_init();
    if (this.handle === 0n) {
      throw new Error("probe_init returned null handle");
    }

    // Transfer scratch buffers in Wasm linear memory (resized on demand).
    this.reqBufCap = 8192;
    this.reqBufPtr = this.alloc(this.reqBufCap);
    this.outBufCap = 8192;
    this.outBufPtr = this.alloc(this.outBufCap);
  }

  static async load(wasmBytes, { fontMap, measureContext }) {
    const mod = await WebAssembly.compile(wasmBytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) {
      throw new Error(
        `Expected 0 Wasm imports, found ${imports.length}: ${JSON.stringify(imports)}`
      );
    }
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    for (const req of REQUIRED_EXPORTS) {
      if (!exportNames.includes(req)) {
        throw new Error(`Missing required Wasm export: ${req}`);
      }
    }
    const instance = await WebAssembly.instantiate(mod, {});
    return new WasmTextProbeDriver(instance, mod, { fontMap, measureContext });
  }

  /**
   * Always reacquires `Uint8Array` and `DataView` whenever `memory.grow`
   * detaches the previous `ArrayBuffer`.
   */
  views() {
    const cur = this.memory.buffer;
    if (cur !== this._cachedBuffer) {
      const prevBytes = this._cachedByteLength;
      const prevDetached =
        typeof this._cachedBuffer.detached === "boolean"
          ? this._cachedBuffer.detached
          : this._cachedBuffer.byteLength === 0;
      this.memoryGrowEvents.push({
        prevBytes,
        nextBytes: cur.byteLength,
        prevDetached,
      });
      this._cachedBuffer = cur;
      this._cachedByteLength = cur.byteLength;
      this._u8 = new Uint8Array(cur);
      this._dv = new DataView(cur);
    }
    return { u8: this._u8, dv: this._dv };
  }

  alloc(len) {
    if (len <= 0) return 0;
    const ptr = this.exports.probe_alloc(len >>> 0) >>> 0;
    this.views(); // Refresh immediately if allocation triggered memory.grow.
    if (ptr === 0) {
      throw new Error(`probe_alloc(${len}) failed`);
    }
    return ptr;
  }

  free(ptr, len) {
    if (ptr !== 0 && len > 0) {
      this.exports.probe_free(ptr >>> 0, len >>> 0);
    }
  }

  ensureReqBuf(need) {
    if (need <= this.reqBufCap) return;
    this.free(this.reqBufPtr, this.reqBufCap);
    this.reqBufCap = Math.max(need, this.reqBufCap * 2);
    this.reqBufPtr = this.alloc(this.reqBufCap);
  }

  ensureOutBuf(need) {
    if (need <= this.outBufCap) return;
    this.free(this.outBufPtr, this.outBufCap);
    this.outBufCap = Math.max(need, this.outBufCap * 2);
    this.outBufPtr = this.alloc(this.outBufCap);
  }

  setNodeText(
    nodeId,
    text,
    {
      fontId = 1,
      sizePx = 16,
      weight = 400,
      features = 0,
      letterSpacingPx = 0,
      maxLines = 0,
      flags = 0,
    } = {}
  ) {
    const encoded = textEncoder.encode(text);
    const ptr = encoded.length > 0 ? this.alloc(encoded.length) : 0;
    try {
      if (encoded.length > 0) {
        this.views().u8.set(encoded, ptr);
      }
      const status =
        this.exports.probe_set_node_text(
          this.handle,
          nodeId >>> 0,
          ptr >>> 0,
          encoded.length >>> 0,
          fontId >>> 0,
          Math.round(sizePx * 1000) >>> 0,
          weight >>> 0,
          features >>> 0,
          Math.round(letterSpacingPx * 1000) | 0,
          maxLines >>> 0,
          flags >>> 0
        ) >>> 0;
      this.views();
      if (status !== STATUS_OK) {
        throw new Error(`probe_set_node_text(${nodeId}) failed with status ${status}`);
      }
    } finally {
      this.free(ptr, encoded.length);
    }
  }

  setNodeContainer(
    nodeId,
    {
      kind = NODE_KIND_FLEX_COL,
      fixedWidthPx = -1,
      gapPx = 0,
      paddingPx = 0,
      columns = 1,
      flexGrow = 1,
      children = [],
    } = {}
  ) {
    const byteLen = children.length * 4;
    const ptr = byteLen > 0 ? this.alloc(byteLen) : 0;
    try {
      if (byteLen > 0) {
        const { dv } = this.views();
        for (let i = 0; i < children.length; i++) {
          dv.setUint32(ptr + i * 4, children[i] >>> 0, true);
        }
      }
      const fixedMilli = fixedWidthPx < 0 ? -1 : Math.round(fixedWidthPx * 1000);
      const status =
        this.exports.probe_set_node_container(
          this.handle,
          nodeId >>> 0,
          kind >>> 0,
          fixedMilli | 0,
          Math.round(gapPx * 1000) >>> 0,
          Math.round(paddingPx * 1000) >>> 0,
          columns >>> 0,
          Math.round(flexGrow * 1000) >>> 0,
          ptr >>> 0,
          byteLen >>> 0
        ) >>> 0;
      this.views();
      if (status !== STATUS_OK) {
        throw new Error(`probe_set_node_container(${nodeId}) failed with status ${status}`);
      }
    } finally {
      this.free(ptr, byteLen);
    }
  }

  bumpFontEpoch(scale = 1.0) {
    const epoch =
      this.exports.probe_bump_font_epoch(
        this.handle,
        Math.round(scale * 1000) >>> 0
      ) >>> 0;
    this.views();
    return epoch;
  }

  /**
   * Decodes the binary request batch currently stored at `this.reqBufPtr`.
   */
  decodeRequestBatch(byteLen) {
    const { u8, dv } = this.views();
    let off = this.reqBufPtr;
    const magic = dv.getUint32(off, true);
    if (magic !== MAGIC_REQS) {
      throw new Error(`Bad request batch magic: 0x${magic.toString(16)}`);
    }
    const fontEpoch = dv.getUint32(off + 4, true);
    const dpiScaleMilli = dv.getUint32(off + 8, true);
    const count = dv.getUint32(off + 12, true);
    const totalBytes = dv.getUint32(off + 16, true);
    const batchId = dv.getUint32(off + 20, true);
    if (totalBytes > byteLen) {
      throw new Error(`Request batch truncated: need ${totalBytes}, have ${byteLen}`);
    }
    off += 24;
    const requests = new Array(count);
    for (let i = 0; i < count; i++) {
      const requestId = dv.getUint32(off, true);
      const fontId = dv.getUint32(off + 4, true);
      const sizeMilli = dv.getUint32(off + 8, true);
      const weight = dv.getUint16(off + 12, true);
      const flags = dv.getUint16(off + 14, true);
      const features = dv.getUint32(off + 16, true);
      const letterSpacingMilli = dv.getInt32(off + 20, true);
      const textByteLen = dv.getUint32(off + 24, true);
      off += 28;
      const text = textDecoder.decode(u8.subarray(off, off + textByteLen));
      off += textByteLen;
      requests[i] = {
        requestId,
        fontId,
        sizeMilli,
        weight,
        flags,
        features,
        letterSpacingMilli,
        text,
      };
    }
    return { fontEpoch, dpiScaleMilli, batchId, requests };
  }

  /**
   * Measures a single segment via the real browser Canvas 2D engine.
   */
  measureWithCanvas(req, dpiScaleMilli) {
    const ctx = this.ctx;
    const fontFamily = this.fontMap[req.fontId] || "sans-serif";
    const sizePx = req.sizeMilli / 1000;
    ctx.font = `${req.weight} ${sizePx}px ${fontFamily}`;
    ctx.direction = (req.flags & REQ_FLAG_RTL) !== 0 ? "rtl" : "ltr";
    if ("fontKerning" in ctx) {
      ctx.fontKerning = "normal";
    }
    if ("letterSpacing" in ctx) {
      ctx.letterSpacing = `${req.letterSpacingMilli / 1000}px`;
    }
    // Note: CSS pixels are independent of DPR, while subpixel snapping in Chromium
    // depends on backing scale / CTM when transformed; keep logical CSS px units.
    const _scale = dpiScaleMilli / 1000;
    const m = ctx.measureText(req.text);
    const ascent =
      typeof m.fontBoundingBoxAscent === "number" && m.fontBoundingBoxAscent > 0
        ? m.fontBoundingBoxAscent
        : m.actualBoundingBoxAscent || sizePx * 0.9;
    const descent =
      typeof m.fontBoundingBoxDescent === "number" && m.fontBoundingBoxDescent > 0
        ? m.fontBoundingBoxDescent
        : m.actualBoundingBoxDescent || sizePx * 0.3;
    return {
      advanceMilli: Math.round(m.width * 1000),
      ascentMilli: Math.round(ascent * 1000),
      descentMilli: Math.round(descent * 1000),
      bboxLeftMilli: Math.round((m.actualBoundingBoxLeft || 0) * 1000),
      bboxRightMilli: Math.round((m.actualBoundingBoxRight || m.width) * 1000),
      rawWidthPx: m.width,
    };
  }

  /**
   * Measures a batch of requests in the browser and supplies them to Wasm.
   * Returns a copy of the serialized supply buffer so tests can verify replay rejection.
   */
  fulfillPendingBatch({ overrideEpoch = null, overrideBatchId = null } = {}) {
    const needLen = this.exports.probe_req_buf_size(this.handle) >>> 0;
    const batch = this.decodeRequestBatch(Math.max(needLen, this.reqBufCap));
    const count = batch.requests.length;
    const supplyBytes = 12 + count * 32;
    const supplyPtr = this.alloc(supplyBytes);
    try {
      const { dv, u8 } = this.views();
      const supplyBatchId = overrideBatchId !== null ? overrideBatchId : batch.batchId;
      dv.setUint32(supplyPtr, MAGIC_METR, true);
      dv.setUint32(supplyPtr + 4, count >>> 0, true);
      dv.setUint32(supplyPtr + 8, supplyBatchId >>> 0, true);
      const supplyEpoch = overrideEpoch !== null ? overrideEpoch : batch.fontEpoch;
      for (let i = 0; i < count; i++) {
        const req = batch.requests[i];
        const m = this.measureWithCanvas(req, batch.dpiScaleMilli);
        const entryOff = supplyPtr + 12 + i * 32;
        dv.setUint32(entryOff, req.requestId >>> 0, true);
        dv.setUint32(entryOff + 4, supplyEpoch >>> 0, true);
        dv.setInt32(entryOff + 8, m.advanceMilli | 0, true);
        dv.setInt32(entryOff + 12, m.ascentMilli | 0, true);
        dv.setInt32(entryOff + 16, m.descentMilli | 0, true);
        dv.setInt32(entryOff + 20, m.bboxLeftMilli | 0, true);
        dv.setInt32(entryOff + 24, m.bboxRightMilli | 0, true);
        dv.setUint32(entryOff + 28, 0, true);
      }
      const supplyCopy = new Uint8Array(supplyBytes);
      supplyCopy.set(u8.subarray(supplyPtr, supplyPtr + supplyBytes));
      const accepted =
        this.exports.probe_supply_metrics(
          this.handle,
          supplyPtr >>> 0,
          supplyBytes >>> 0
        ) >>> 0;
      this.views();
      return {
        batchId: batch.batchId,
        batchCount: count,
        accepted,
        fontEpoch: batch.fontEpoch,
        requests: batch.requests,
        supplyCopy,
      };
    } finally {
      this.free(supplyPtr, supplyBytes);
    }
  }

  /**
   * Sends a raw `MAGIC_METR` byte buffer directly to `probe_supply_metrics`
   * (used to verify stale/replayed response rejection).
   */
  supplyRawMetrics(rawBytes) {
    const ptr = this.alloc(rawBytes.length);
    try {
      this.views().u8.set(rawBytes, ptr);
      const accepted =
        this.exports.probe_supply_metrics(
          this.handle,
          ptr >>> 0,
          rawBytes.length >>> 0
        ) >>> 0;
      this.views();
      return accepted;
    } finally {
      this.free(ptr, rawBytes.length);
    }
  }

  /**
   * Copies pending requests when `probe_prepare` or `probe_layout` returns
   * `STATUS_BUF_TOO_SMALL`, dynamically growing the linear-memory transfer buffer.
   */
  syncRequestsAfterResize() {
    const need = this.exports.probe_req_buf_size(this.handle) >>> 0;
    this.ensureReqBuf(need);
    const copied =
      this.exports.probe_copy_requests(
        this.handle,
        this.reqBufPtr >>> 0,
        this.reqBufCap >>> 0
      ) >>> 0;
    this.views();
    if ((copied & READ_TOO_SMALL_BIT) !== 0 || copied !== need) {
      throw new Error(`probe_copy_requests failed: copied=${copied}, need=${need}`);
    }
  }

  /**
   * Executes the full zero-import pre-layout batched measurement protocol:
   * `probe_prepare` -> (optional supply) -> loop `probe_layout` -> (supply on NEED_TEXT) -> OK.
   */
  runLayout(rootId, availWidthPx) {
    const t0 = performance.now();
    const roundBatches = [];
    let totalSegmentsMeasured = 0;

    let status =
      this.exports.probe_prepare(
        this.handle,
        rootId >>> 0,
        this.reqBufPtr >>> 0,
        this.reqBufCap >>> 0
      ) >>> 0;
    this.views();

    if (status === STATUS_BUF_TOO_SMALL) {
      this.syncRequestsAfterResize();
      status = STATUS_NEED_TEXT;
    }
    if (status === STATUS_NEED_TEXT) {
      const res = this.fulfillPendingBatch();
      roundBatches.push({ phase: "prepare", count: res.batchCount });
      totalSegmentsMeasured += res.batchCount;
    } else if (status !== STATUS_OK) {
      throw new Error(`probe_prepare(${rootId}) failed with status ${status}`);
    }

    const availMilli = Math.round(availWidthPx * 1000) | 0;
    for (let iter = 0; iter < 16; iter++) {
      let lStatus =
        this.exports.probe_layout(
          this.handle,
          rootId >>> 0,
          availMilli,
          this.reqBufPtr >>> 0,
          this.reqBufCap >>> 0
        ) >>> 0;
      this.views();

      if (lStatus === STATUS_BUF_TOO_SMALL) {
        this.syncRequestsAfterResize();
        lStatus = STATUS_NEED_TEXT;
      }
      if (lStatus === STATUS_OK) {
        const elapsedMs = performance.now() - t0;
        const stats = this.readCacheStats();
        return {
          rounds: stats.frameRounds,
          roundBatches,
          totalSegmentsMeasured,
          elapsedMs,
          stats,
        };
      }
      if (lStatus === STATUS_NEED_TEXT) {
        const res = this.fulfillPendingBatch();
        roundBatches.push({ phase: `layout#${iter + 1}`, count: res.batchCount });
        totalSegmentsMeasured += res.batchCount;
      } else {
        throw new Error(`probe_layout(${rootId}) failed with status ${lStatus}`);
      }
    }
    throw new Error("Layout loop exceeded safety cap");
  }

  readLayout(nodeId) {
    let written =
      this.exports.probe_read_layout(
        this.handle,
        nodeId >>> 0,
        this.outBufPtr >>> 0,
        this.outBufCap >>> 0
      ) >>> 0;
    this.views();
    if ((written & READ_TOO_SMALL_BIT) !== 0) {
      const need = written & 0x7fffffff;
      this.ensureOutBuf(need);
      written =
        this.exports.probe_read_layout(
          this.handle,
          nodeId >>> 0,
          this.outBufPtr >>> 0,
          this.outBufCap >>> 0
        ) >>> 0;
      this.views();
    }
    if (written === 0) {
      throw new Error(`probe_read_layout(${nodeId}) returned empty`);
    }
    const { dv } = this.views();
    let off = this.outBufPtr;
    const magic = dv.getUint32(off, true);
    if (magic !== MAGIC_LAYO) {
      throw new Error(`Bad layout snapshot magic: 0x${magic.toString(16)}`);
    }
    const snap = {
      nodeId: dv.getUint32(off + 4, true),
      kind: dv.getUint32(off + 8, true),
      layoutGeneration: dv.getUint32(off + 12, true),
      availWidthPx: dv.getInt32(off + 16, true) / 1000,
      minContentPx: dv.getInt32(off + 20, true) / 1000,
      maxContentPx: dv.getInt32(off + 24, true) / 1000,
      xPx: dv.getInt32(off + 28, true) / 1000,
      yPx: dv.getInt32(off + 32, true) / 1000,
      widthPx: dv.getInt32(off + 36, true) / 1000,
      heightPx: dv.getInt32(off + 40, true) / 1000,
      lineCount: dv.getUint32(off + 44, true),
      caretCount: dv.getUint32(off + 48, true),
      roundCount: dv.getUint32(off + 52, true),
      flagsOut: dv.getUint32(off + 56, true),
      cacheHits: dv.getUint32(off + 60, true),
      lines: [],
      carets: [],
    };
    off += 64;
    for (let i = 0; i < snap.lineCount; i++) {
      snap.lines.push({
        byteStart: dv.getUint32(off, true),
        byteEnd: dv.getUint32(off + 4, true),
        utf16Start: dv.getUint32(off + 8, true),
        utf16End: dv.getUint32(off + 12, true),
        summedWidthPx: dv.getInt32(off + 16, true) / 1000,
        shapedWidthPx: dv.getInt32(off + 20, true) / 1000,
        lineHeightPx: dv.getInt32(off + 24, true) / 1000,
        flags: dv.getUint32(off + 28, true),
      });
      off += 32;
    }
    for (let i = 0; i < snap.caretCount; i++) {
      snap.carets.push({
        byteOffset: dv.getUint32(off, true),
        utf16Offset: dv.getUint32(off + 4, true),
        lineIndex: dv.getUint32(off + 8, true),
        xPx: dv.getInt32(off + 12, true) / 1000,
      });
      off += 16;
    }
    return snap;
  }

  readCacheStats() {
    this.ensureOutBuf(28);
    const written =
      this.exports.probe_cache_stats(
        this.handle,
        this.outBufPtr >>> 0,
        this.outBufCap >>> 0
      ) >>> 0;
    this.views();
    if (written !== 28) {
      throw new Error(`probe_cache_stats failed: written=${written}`);
    }
    const { dv } = this.views();
    const off = this.outBufPtr;
    return {
      cacheLen: dv.getUint32(off, true),
      fontEpoch: dv.getUint32(off + 4, true),
      dpiScaleMilli: dv.getUint32(off + 8, true),
      totalHits: dv.getUint32(off + 12, true),
      totalMisses: dv.getUint32(off + 16, true),
      totalEvictions: dv.getUint32(off + 20, true),
      frameRounds: dv.getUint32(off + 24, true),
    };
  }

  destroy() {
    this.free(this.reqBufPtr, this.reqBufCap);
    this.free(this.outBufPtr, this.outBufCap);
    this.reqBufPtr = 0;
    this.outBufPtr = 0;
    if (this.handle !== 0n) {
      this.exports.probe_destroy(this.handle);
      this.handle = 0n;
    }
  }
}
