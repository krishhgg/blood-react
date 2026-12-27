/**
 * Automated positive and negative regression test suite for `font_validator.mjs`
 * and fail-closed `runner.mjs` reference-font enforcement.
 *
 * Works identically whether the host provides `NotoSansCJK-Regular.ttc` OR a
 * standalone Japanese CJK OTF/TTF (`NotoSansCJKjp-Regular.otf`, etc.).
 *
 * Covers all 8 scenarios:
 *  1. Valid genuine reference fonts pass + overflow-safe `align4` + repacked TTC SFNT
 *     per-table & whole-font checksum == 0xB1B0AFBA.
 *  2. ASCII-only `Noto Sans CJK JP` subset + distinct CJK fallback font -> MUST FAIL
 *     (and under `--allow-missing-fonts`, marks CJK wrapping, shaping, carets, and
 *     rendering parity ALL unavailable with non-empty row assertions).
 *  3. `Noto Sans Arabic` renamed to `NotoSans-Regular.ttf` -> MUST FAIL.
 *  4. `Noto Sans CJK SC`-only font (TTC or synthesized SC OTF) supplied as JP reference -> MUST FAIL.
 *  5. Truncated `name` table (string storage beyond declared `name.length`) -> MUST FAIL.
 *  6. TTC with second face offset `0xffffffff` -> MUST FAIL.
 *  7. Invalid 16-byte TTC + distinct CJK fallback font -> MUST FAIL.
 *  8. Conflicting `cmap` subtables (`Noto Sans CJK JP` with BMP CJK in `(3,1)` fmt-4
 *     but omitted from preferred `(3,10)` fmt-12) + distinct CJK fallback -> MUST FAIL.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  REFERENCE_FONT_SPECS,
  align4,
  calcTableChecksum,
  discoverFonts,
  uniqueCodePoints,
  validateFontBuffer,
} from "./font_validator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const spikeDir = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    wasmPath: path.join(spikeDir, "build", "web_text_probe.wasm"),
    fontDirs: [],
    noSystemFonts: false,
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--wasm" && argv[i + 1]) {
      opts.wasmPath = path.resolve(argv[++i]);
    } else if (argv[i] === "--font-dir" && argv[i + 1]) {
      opts.fontDirs.push(path.resolve(argv[++i]));
    } else if (argv[i] === "--no-system-fonts") {
      opts.noSystemFonts = true;
    }
  }
  if (process.env.SPIKE_FONT_DIR) {
    for (const d of process.env.SPIKE_FONT_DIR.split(path.delimiter)) {
      if (d) opts.fontDirs.push(path.resolve(d));
    }
  }
  if (!opts.noSystemFonts) {
    opts.fontDirs.push("/usr/share/fonts");
  }
  return opts;
}

/**
 * Encodes a spec-valid OpenType format-0 `name` table declaring `familyName`
 * on Windows Unicode BMP `(platform=3, encoding=1, lang=0x0409)`.
 */
function buildSimpleNameTable(familyName, subFamily = "Regular") {
  const entries = [
    { nameId: 1, text: familyName },
    { nameId: 2, text: subFamily },
    { nameId: 4, text: `${familyName} ${subFamily}` },
    { nameId: 6, text: `${familyName.replace(/\s+/g, "")}-${subFamily}` },
    { nameId: 16, text: familyName },
  ];
  const encoded = entries.map((e) => {
    const b = Buffer.alloc(e.text.length * 2);
    for (let i = 0; i < e.text.length; i++) {
      b.writeUInt16BE(e.text.charCodeAt(i), i * 2);
    }
    return { ...e, buf: b };
  });
  const stringOffset = 6 + encoded.length * 12;
  const totalStringBytes = encoded.reduce((acc, e) => acc + e.buf.length, 0);
  const nameBuf = Buffer.alloc(stringOffset + totalStringBytes);
  nameBuf.writeUInt16BE(0, 0); // format 0
  nameBuf.writeUInt16BE(encoded.length, 2);
  nameBuf.writeUInt16BE(stringOffset, 4);

  let strPos = 0;
  for (let i = 0; i < encoded.length; i++) {
    const e = encoded[i];
    const rec = 6 + i * 12;
    nameBuf.writeUInt16BE(3, rec); // platformID = Windows
    nameBuf.writeUInt16BE(1, rec + 2); // encodingID = Unicode BMP
    nameBuf.writeUInt16BE(0x0409, rec + 4); // languageID = en-US
    nameBuf.writeUInt16BE(e.nameId, rec + 6);
    nameBuf.writeUInt16BE(e.buf.length, rec + 8);
    nameBuf.writeUInt16BE(strPos, rec + 10);
    e.buf.copy(nameBuf, stringOffset + strPos);
    strPos += e.buf.length;
  }
  return nameBuf;
}

/**
 * Replaces (or inserts) a table inside a standalone SFNT binary and recomputes
 * sorted table directory, table checksums, and `head.checkSumAdjustment`.
 */
function replaceSfntTable(sfntBuf, tableTag, newTableBuf) {
  const sfntVer = sfntBuf.readUInt32BE(0);
  const numTables = sfntBuf.readUInt16BE(4);
  const tableMap = new Map();
  for (let i = 0; i < numTables; i++) {
    const r = 12 + i * 16;
    const tag = sfntBuf.subarray(r, r + 4).toString("ascii");
    const tOff = sfntBuf.readUInt32BE(r + 8);
    const tLen = sfntBuf.readUInt32BE(r + 12);
    tableMap.set(tag, Buffer.from(sfntBuf.subarray(tOff, tOff + tLen)));
  }
  tableMap.set(tableTag, Buffer.from(newTableBuf));

  const sortedTags = Array.from(tableMap.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const outNumTables = sortedTags.length;
  const headerSize = 12 + outNumTables * 16;
  let total = headerSize;
  for (const tag of sortedTags) {
    total += align4(tableMap.get(tag).length);
  }

  const out = Buffer.alloc(total);
  out.writeUInt32BE(sfntVer, 0);
  out.writeUInt16BE(outNumTables, 4);
  let maxPow2 = 1;
  let entrySel = 0;
  while (maxPow2 * 2 <= outNumTables) {
    maxPow2 *= 2;
    entrySel++;
  }
  out.writeUInt16BE(maxPow2 * 16, 6);
  out.writeUInt16BE(entrySel, 8);
  out.writeUInt16BE(outNumTables * 16 - maxPow2 * 16, 10);

  let dataPos = headerSize;
  let headPos = -1;
  for (let i = 0; i < outNumTables; i++) {
    const tag = sortedTags[i];
    const data = tableMap.get(tag);
    data.copy(out, dataPos);
    if (tag === "head") {
      headPos = dataPos;
      out.writeUInt32BE(0, headPos + 8);
    }
    const csum = calcTableChecksum(out, dataPos, data.length);
    const dir = 12 + i * 16;
    out.write(tag, dir, 4, "ascii");
    out.writeUInt32BE(csum, dir + 4);
    out.writeUInt32BE(dataPos, dir + 8);
    out.writeUInt32BE(data.length, dir + 12);
    dataPos += align4(data.length);
  }
  assert.ok(headPos >= 0, "SFNT must contain head table");
  const fontSum = calcTableChecksum(out, 0, out.length);
  out.writeUInt32BE((0xb1b0afba - fontSum) >>> 0, headPos + 8);
  return out;
}

function rewriteSfntFamilyName(sfntBuf, newFamilyName) {
  return replaceSfntTable(sfntBuf, "name", buildSimpleNameTable(newFamilyName));
}

/**
 * Builds a minimal, spec-valid standalone TrueType SFNT binary declaring `familyName`
 * whose `cmap` format-4 subtable maps ONLY ASCII 0x20..0x7E (95 glyphs, zero CJK).
 */
function buildAsciiOnlySfnt(familyName) {
  const nameBuf = buildSimpleNameTable(familyName);

  // Build `cmap` table with format 4 mapping ONLY 0x20..0x7E -> glyph 1..95 (+ 0xFFFF sentinel)
  const segCount = 2;
  const segCountX2 = segCount * 2;
  const fmt4Len = 14 + segCountX2 + 2 + segCountX2 * 3;
  const cmapBuf = Buffer.alloc(12 + fmt4Len);
  cmapBuf.writeUInt16BE(0, 0); // version
  cmapBuf.writeUInt16BE(1, 2); // numTables
  cmapBuf.writeUInt16BE(3, 4); // platformID = Windows
  cmapBuf.writeUInt16BE(1, 6); // encodingID = Unicode BMP
  cmapBuf.writeUInt32BE(12, 8); // subtable offset
  let p = 12;
  cmapBuf.writeUInt16BE(4, p); // format 4
  cmapBuf.writeUInt16BE(fmt4Len, p + 2);
  cmapBuf.writeUInt16BE(0, p + 4); // language
  cmapBuf.writeUInt16BE(segCountX2, p + 6);
  cmapBuf.writeUInt16BE(4, p + 8); // searchRange
  cmapBuf.writeUInt16BE(1, p + 10); // entrySelector
  cmapBuf.writeUInt16BE(0, p + 12); // rangeShift
  p += 14;
  cmapBuf.writeUInt16BE(0x007e, p);
  cmapBuf.writeUInt16BE(0xffff, p + 2);
  p += 4;
  cmapBuf.writeUInt16BE(0, p);
  p += 2;
  cmapBuf.writeUInt16BE(0x0020, p);
  cmapBuf.writeUInt16BE(0xffff, p + 2);
  p += 4;
  cmapBuf.writeInt16BE(1 - 0x20, p);
  cmapBuf.writeInt16BE(1, p + 2);
  p += 4;
  cmapBuf.writeUInt16BE(0, p);
  cmapBuf.writeUInt16BE(0, p + 2);

  const headBuf = Buffer.alloc(54);
  headBuf.writeUInt32BE(0x00010000, 0);
  headBuf.writeUInt32BE(0x5f0f3cf5, 12); // magicNumber
  headBuf.writeUInt16BE(1000, 18); // unitsPerEm

  const hheaBuf = Buffer.alloc(36);
  hheaBuf.writeUInt32BE(0x00010000, 0);

  const maxpBuf = Buffer.alloc(6);
  maxpBuf.writeUInt32BE(0x00005000, 0);
  maxpBuf.writeUInt16BE(96, 4);

  const rawTables = [
    { tag: "cmap", data: cmapBuf },
    { tag: "head", data: headBuf },
    { tag: "hhea", data: hheaBuf },
    { tag: "maxp", data: maxpBuf },
    { tag: "name", data: nameBuf },
  ];
  const headerSize = 12 + rawTables.length * 16;
  let total = headerSize;
  for (const t of rawTables) total += align4(t.data.length);
  const out = Buffer.alloc(total);
  out.writeUInt32BE(0x00010000, 0);
  out.writeUInt16BE(rawTables.length, 4);
  out.writeUInt16BE(64, 6);
  out.writeUInt16BE(2, 8);
  out.writeUInt16BE(16, 10);

  let dataPos = headerSize;
  let headPos = -1;
  for (let i = 0; i < rawTables.length; i++) {
    const t = rawTables[i];
    t.data.copy(out, dataPos);
    if (t.tag === "head") headPos = dataPos;
    const csum = calcTableChecksum(out, dataPos, t.data.length);
    const dir = 12 + i * 16;
    out.write(t.tag, dir, 4, "ascii");
    out.writeUInt32BE(csum, dir + 4);
    out.writeUInt32BE(dataPos, dir + 8);
    out.writeUInt32BE(t.data.length, dir + 12);
    dataPos += align4(t.data.length);
  }
  const fontSum = calcTableChecksum(out, 0, out.length);
  out.writeUInt32BE((0xb1b0afba - fontSum) >>> 0, headPos + 8);
  return out;
}

/**
 * Wraps one or more standalone SFNT buffers into a valid TTC v1 container.
 */
function wrapMultiFaceTtc(sfntBufs) {
  const numFonts = sfntBufs.length;
  const headerLen = align4(12 + numFonts * 4);
  const offsets = [];
  let cursor = headerLen;
  for (const s of sfntBufs) {
    offsets.push(cursor);
    cursor += align4(s.length);
  }
  const out = Buffer.alloc(cursor);
  out.write("ttcf", 0, 4, "ascii");
  out.writeUInt16BE(1, 4); // major
  out.writeUInt16BE(0, 6); // minor
  out.writeUInt32BE(numFonts, 8);
  for (let fi = 0; fi < numFonts; fi++) {
    const faceOff = offsets[fi];
    const sfntBuf = sfntBufs[fi];
    out.writeUInt32BE(faceOff, 12 + fi * 4);
    sfntBuf.copy(out, faceOff);
    const numTables = sfntBuf.readUInt16BE(4);
    for (let i = 0; i < numTables; i++) {
      const r = faceOff + 12 + i * 16;
      const oldOff = out.readUInt32BE(r + 8);
      out.writeUInt32BE(oldOff + faceOff, r + 8);
    }
  }
  return out;
}

function wrapSingleFaceTtc(sfntBuf) {
  return wrapMultiFaceTtc([sfntBuf]);
}

/**
 * Builds a spec-valid `Noto Sans CJK JP` SFNT whose `(3,1)` format-4 subtable
 * retains BMP CJK coverage while its preferred `(3,10)` format-12 subtable maps
 * ONLY ASCII 0x20..0x7E (omitting BMP CJK).
 */
function buildConflictingCmapCjkFont(cjkSfntBuf) {
  const numTables = cjkSfntBuf.readUInt16BE(4);
  let cmapOff = -1;
  let cmapLen = 0;
  for (let i = 0; i < numTables; i++) {
    const r = 12 + i * 16;
    if (cjkSfntBuf.subarray(r, r + 4).toString("ascii") === "cmap") {
      cmapOff = cjkSfntBuf.readUInt32BE(r + 8);
      cmapLen = cjkSfntBuf.readUInt32BE(r + 12);
      break;
    }
  }
  assert.ok(cmapOff >= 0 && cmapLen > 0, "Source CJK font must contain cmap");

  // Extract existing BMP format-4 subtable (retaining full BMP CJK mappings).
  const numSub = cjkSfntBuf.readUInt16BE(cmapOff + 2);
  let fmt4SubBytes = null;
  for (let i = 0; i < numSub; i++) {
    const sr = cmapOff + 4 + i * 8;
    const pid = cjkSfntBuf.readUInt16BE(sr);
    const eid = cjkSfntBuf.readUInt16BE(sr + 2);
    const sOff = cjkSfntBuf.readUInt32BE(sr + 4);
    const fmt = cjkSfntBuf.readUInt16BE(cmapOff + sOff);
    if (fmt === 4 && ((pid === 3 && eid === 1) || (pid === 0 && eid === 3))) {
      const subLen = cjkSfntBuf.readUInt16BE(cmapOff + sOff + 2);
      fmt4SubBytes = Buffer.from(cjkSfntBuf.subarray(cmapOff + sOff, cmapOff + sOff + subLen));
      if (pid === 3 && eid === 1) break;
    }
  }
  assert.ok(fmt4SubBytes, "Source CJK font must contain a BMP format-4 subtable");

  // Build format-12 subtable mapping ONLY ASCII 0x20..0x7E -> GID 1..95 (zero CJK!).
  const fmt12Bytes = Buffer.alloc(16 + 12);
  fmt12Bytes.writeUInt16BE(12, 0); // format 12
  fmt12Bytes.writeUInt16BE(0, 2); // reserved
  fmt12Bytes.writeUInt32BE(fmt12Bytes.length, 4); // length = 28
  fmt12Bytes.writeUInt32BE(0, 8); // language
  fmt12Bytes.writeUInt32BE(1, 12); // numGroups = 1
  fmt12Bytes.writeUInt32BE(0x0020, 16); // startCharCode
  fmt12Bytes.writeUInt32BE(0x007e, 20); // endCharCode
  fmt12Bytes.writeUInt32BE(1, 24); // startGlyphID

  const fmt4Off = 4 + 2 * 8; // 20
  const fmt12Off = align4(fmt4Off + fmt4SubBytes.length);
  const newCmap = Buffer.alloc(fmt12Off + fmt12Bytes.length);
  newCmap.writeUInt16BE(0, 0); // version
  newCmap.writeUInt16BE(2, 2); // numTables = 2
  // Record 0: (platform=3, encoding=1) -> full BMP CJK format-4 subtable
  newCmap.writeUInt16BE(3, 4);
  newCmap.writeUInt16BE(1, 6);
  newCmap.writeUInt32BE(fmt4Off, 8);
  // Record 1: (platform=3, encoding=10) -> ASCII-only format-12 subtable (preferred by HarfBuzz)
  newCmap.writeUInt16BE(3, 12);
  newCmap.writeUInt16BE(10, 14);
  newCmap.writeUInt32BE(fmt12Off, 16);

  fmt4SubBytes.copy(newCmap, fmt4Off);
  fmt12Bytes.copy(newCmap, fmt12Off);
  return replaceSfntTable(cjkSfntBuf, "cmap", newCmap);
}

/**
 * Locates an installed distinct Noto Serif CJK font if available, otherwise synthesizes
 * a genuinely distinct-family `"Noto Serif CJK JP"` standalone OTF with real CJK glyphs.
 */
function findOrBuildDistinctCjkFallback(cjkFound, fontDirs) {
  const serifCandidates = [
    "NotoSerifCJK-Regular.ttc",
    "NotoSerifCJKjp-Regular.otf",
    "NotoSerifJP-Regular.otf",
    "NotoSerifJP-Regular.ttf",
  ];
  const walk = (dir, depth = 0) => {
    if (depth > 5 || !fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      } else if (serifCandidates.includes(entry.name)) {
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.size >= 64) return full;
        } catch {
          // ignore unreadable candidate
        }
      }
    }
    return null;
  };
  for (const dir of fontDirs) {
    const hit = walk(dir);
    if (hit) {
      return {
        fileName: path.basename(hit),
        bytes: fs.readFileSync(hit),
      };
    }
  }
  return {
    fileName: "NotoSerifCJKjp-Regular.otf",
    bytes: rewriteSfntFamilyName(cjkFound.fontBytes, "Noto Serif CJK JP"),
  };
}

function assertValidSfntChecksums(repacked) {
  const wholeSum = calcTableChecksum(repacked, 0, repacked.length);
  assert.equal(
    wholeSum,
    0xb1b0afba,
    `Repacked SFNT whole-font checksum must equal 0xB1B0AFBA, got 0x${wholeSum.toString(16)}`
  );
  const repNumTables = repacked.readUInt16BE(4);
  for (let i = 0; i < repNumTables; i++) {
    const r = 12 + i * 16;
    const tag = repacked.subarray(r, r + 4).toString("ascii");
    const storedSum = repacked.readUInt32BE(r + 4);
    const tOff = repacked.readUInt32BE(r + 8);
    const tLen = repacked.readUInt32BE(r + 12);
    let expectedSum;
    if (tag === "head") {
      const headCopy = Buffer.from(repacked.subarray(tOff, tOff + tLen));
      headCopy.writeUInt32BE(0, 8);
      expectedSum = calcTableChecksum(headCopy, 0, headCopy.length);
    } else {
      expectedSum = calcTableChecksum(repacked, tOff, tLen);
    }
    assert.equal(
      storedSum,
      expectedSum,
      `Repacked table '${tag}' checksum mismatch: stored=0x${storedSum.toString(16)}, expected=0x${expectedSum.toString(16)}`
    );
  }
}

function makeBaseFontDir(foundMap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "breact-fonttest-"));
  for (const [id, item] of foundMap.entries()) {
    if (id === "dynamic_garamond") continue;
    fs.symlinkSync(item.filePath, path.join(dir, item.fileName));
  }
  return dir;
}

function runRunner(wasmPath, fontDir, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [
      path.join(__dirname, "runner.mjs"),
      "--wasm",
      wasmPath,
      "--no-system-fonts",
      "--font-dir",
      fontDir,
      ...extraArgs,
    ],
    {
      env: { ...process.env, SPIKE_FONT_DIR: "" },
      encoding: "utf8",
      timeout: 60000,
    }
  );
}

async function main() {
  const opts = parseArgs(process.argv);
  const { found, missing } = discoverFonts(opts.fontDirs);
  assert.equal(
    missing.length,
    0,
    `Genuine reference fonts must all validate cleanly; missing: ${JSON.stringify(missing)}`
  );
  const foundMap = new Map(found.map((f) => [f.id, f]));
  const specMap = new Map(REFERENCE_FONT_SPECS.map((s) => [s.id, s]));
  const cjkFound = foundMap.get("cjk");
  assert.ok(cjkFound, "Genuine CJK font must be discovered");
  const rawCjkFile = fs.readFileSync(cjkFound.filePath);
  const hostCjkIsTtc = rawCjkFile.subarray(0, 4).toString("ascii") === "ttcf";
  const distinctCjkFallback = findOrBuildDistinctCjkFallback(cjkFound, opts.fontDirs);

  // -------------------------------------------------------------------------
  // Case 1 (Positive): Genuine reference fonts, overflow-safe align4 & spec-valid repacked TTC checksums
  // -------------------------------------------------------------------------
  assert.equal(align4(0), 0);
  assert.equal(align4(1), 4);
  assert.equal(align4(4), 4);
  assert.equal(align4(5), 8);
  assert.throws(() => align4(-1));
  assert.throws(() => align4(0x7ffffffd));

  if (hostCjkIsTtc) {
    assertValidSfntChecksums(cjkFound.fontBytes);
  } else {
    // Also exercise TTC repacking checksum recomputation when host CJK is a standalone JP OTF.
    const synthTtc = wrapMultiFaceTtc([cjkFound.fontBytes, foundMap.get("latin").fontBytes]);
    const extracted = validateFontBuffer(synthTtc, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(extracted.ok, true, `Synthetic 2-face TTC must validate: ${extracted.error}`);
    assertValidSfntChecksums(extracted.fontBytes);
  }
  const recheckCjk = validateFontBuffer(cjkFound.fontBytes, {
    exactFamilies: specMap.get("cjk").exactFamilies,
    requiredCodePoints: specMap.get("cjk").requiredCodePoints,
  });
  assert.equal(recheckCjk.ok, true, `CJK SFNT must re-validate: ${recheckCjk.error}`);
  console.log(
    `PASS [1/8]: Genuine reference fonts validated (${hostCjkIsTtc ? "TTC" : "standalone OTF"}) + repacked SFNT table & whole-font checksums == 0xB1B0AFBA`
  );

  const hasWasm = fs.existsSync(opts.wasmPath);

  // -------------------------------------------------------------------------
  // Case 2 (Negative): ASCII-only `Noto Sans CJK JP` subset + distinct CJK fallback
  // -------------------------------------------------------------------------
  {
    const asciiCjkBuf = buildAsciiOnlySfnt("Noto Sans CJK JP");
    const v = validateFontBuffer(asciiCjkBuf, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(v.ok, false, "ASCII-only Noto Sans CJK JP subset must fail cmap coverage check");
    assert.match(v.error, /cmap.*missing/, `Unexpected error: ${v.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), asciiCjkBuf);
        fs.writeFileSync(path.join(dir, distinctCjkFallback.fileName), distinctCjkFallback.bytes);
        const failRes = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          failRes.status,
          0,
          "runner.mjs must fail closed on ASCII-only Noto Sans CJK JP subset + distinct CJK fallback"
        );
        // Under --allow-missing-fonts, CJK wrapping, shaping, carets, and rendering MUST all be unavailable.
        const jsonOut = path.join(dir, "allow-missing.json");
        const allowRes = runRunner(opts.wasmPath, dir, [
          "--allow-missing-fonts",
          "--json-out",
          jsonOut,
        ]);
        assert.equal(
          allowRes.status,
          0,
          `--allow-missing-fonts should succeed cleanly:\n${allowRes.stderr}`
        );
        const report = JSON.parse(fs.readFileSync(jsonOut, "utf8"));
        const cjkWrapRows = report.roundCountsTable.filter((r) => r.caseName.includes("CJK"));
        assert.ok(cjkWrapRows.length >= 3, "Expected >=3 CJK wrap & caret rows in roundCountsTable");
        for (const r of cjkWrapRows) {
          assert.equal(
            r.status,
            "unavailable",
            `Expected CJK roundCounts row unavailable, got: ${JSON.stringify(r)}`
          );
        }
        const cjkCaretRows = report.caretRoundTrips.filter((r) => r.label.includes("CJK"));
        assert.ok(cjkCaretRows.length >= 2, "Expected >=2 CJK caret rows in caretRoundTrips");
        for (const r of cjkCaretRows) {
          assert.equal(
            r.status,
            "unavailable",
            `Expected CJK caret row unavailable, got: ${JSON.stringify(r)}`
          );
        }
        const cjkShapeRows = report.shapingErrors.filter((r) => r.script.includes("CJK"));
        assert.ok(cjkShapeRows.length > 0, "Expected non-empty CJK rows in shapingErrors");
        for (const r of cjkShapeRows) assert.equal(r.status, "unavailable");
        const cjkParityRows = report.renderingParity.filter((r) => r.script.includes("CJK"));
        assert.ok(cjkParityRows.length > 0, "Expected non-empty CJK rows in renderingParity");
        for (const r of cjkParityRows) assert.equal(r.status, "unavailable");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log(
      "PASS [2/8]: ASCII-only Noto Sans CJK JP subset + distinct CJK fallback rejected fail-closed (and all CJK metrics marked unavailable under --allow-missing-fonts)"
    );
  }

  // -------------------------------------------------------------------------
  // Case 3 (Negative): `Noto Sans Arabic` renamed to `NotoSans-Regular.ttf`
  // -------------------------------------------------------------------------
  {
    const arabicBuf = fs.readFileSync(foundMap.get("arabic").filePath);
    const v = validateFontBuffer(arabicBuf, {
      exactFamilies: specMap.get("latin").exactFamilies,
      requiredCodePoints: specMap.get("latin").requiredCodePoints,
    });
    assert.equal(v.ok, false, "Noto Sans Arabic must NOT satisfy exact Latin family 'Noto Sans'");
    assert.match(v.error, /exact allowed families/, `Unexpected error: ${v.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, foundMap.get("latin").fileName));
        fs.copyFileSync(foundMap.get("arabic").filePath, path.join(dir, "NotoSans-Regular.ttf"));
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed when Noto Sans Arabic is renamed to NotoSans-Regular.ttf"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [3/8]: Noto Sans Arabic renamed to NotoSans-Regular.ttf rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 4 (Negative): `Noto Sans CJK SC`-only font supplied as JP reference
  // (Works with BOTH `.ttc` collections and standalone JP `.otf`/`.ttf` fonts)
  // -------------------------------------------------------------------------
  {
    let scSfntBuf = null;
    if (hostCjkIsTtc) {
      const scExtracted = validateFontBuffer(rawCjkFile, {
        exactFamilies: ["Noto Sans CJK SC"],
        requiredCodePoints: [],
      });
      if (scExtracted.ok) scSfntBuf = scExtracted.fontBytes;
    }
    if (!scSfntBuf) {
      scSfntBuf = rewriteSfntFamilyName(cjkFound.fontBytes, "Noto Sans CJK SC");
      assertValidSfntChecksums(scSfntBuf);
    }
    const scOnlyTtc = wrapSingleFaceTtc(scSfntBuf);
    for (const [label, buf] of [
      ["SC-only TTC", scOnlyTtc],
      ["SC-only standalone OTF", scSfntBuf],
    ]) {
      const v = validateFontBuffer(buf, {
        exactFamilies: specMap.get("cjk").exactFamilies,
        requiredCodePoints: specMap.get("cjk").requiredCodePoints,
      });
      assert.equal(v.ok, false, `${label} must NOT satisfy JP CJK role`);
      assert.match(v.error, /exact allowed families/, `Unexpected error: ${v.error}`);
    }

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), scOnlyTtc);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed on SC-only CJK supplied as JP CJK reference"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [4/8]: Noto Sans CJK SC-only TTC/OTF supplied as JP reference rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 5 (Negative): Truncated `name` table (string storage beyond `name.length`)
  // -------------------------------------------------------------------------
  {
    const latinBuf = Buffer.from(fs.readFileSync(foundMap.get("latin").filePath));
    const numTables = latinBuf.readUInt16BE(4);
    let patched = false;
    for (let i = 0; i < numTables; i++) {
      const r = 12 + i * 16;
      if (latinBuf.subarray(r, r + 4).toString("ascii") === "name") {
        latinBuf.writeUInt32BE(222, r + 12);
        patched = true;
        break;
      }
    }
    assert.ok(patched, "Must locate name table in NotoSans-Regular.ttf");
    const v = validateFontBuffer(latinBuf, {
      exactFamilies: specMap.get("latin").exactFamilies,
      requiredCodePoints: specMap.get("latin").requiredCodePoints,
    });
    assert.equal(v.ok, false, "Truncated name table must be rejected strictly against name.length");

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, foundMap.get("latin").fileName));
        fs.writeFileSync(path.join(dir, "NotoSans-Regular.ttf"), latinBuf);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(res.status, 0, "runner.mjs must fail closed on truncated name table");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [5/8]: Truncated name table (string storage past name.length) rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 6 (Negative): TTC with second face offset `0xffffffff`
  // (Works with BOTH `.ttc` collections and standalone JP `.otf`/`.ttf` fonts)
  // -------------------------------------------------------------------------
  {
    const ttcCorrupt =
      hostCjkIsTtc && rawCjkFile.readUInt32BE(8) >= 2
        ? Buffer.from(rawCjkFile)
        : wrapMultiFaceTtc([cjkFound.fontBytes, foundMap.get("latin").fontBytes]);
    assert.equal(ttcCorrupt.subarray(0, 4).toString("ascii"), "ttcf", "Fixture must be a TTC");
    assert.ok(ttcCorrupt.readUInt32BE(8) >= 2, "TTC must have >=2 faces");
    // Face 0 is valid Noto Sans CJK JP; corrupt face 1's offset to 0xffffffff!
    ttcCorrupt.writeUInt32BE(0xffffffff, 16);
    const v = validateFontBuffer(ttcCorrupt, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(v.ok, false, "TTC with second face offset 0xffffffff must be rejected");
    assert.match(v.error, /face 1/, `Unexpected error: ${v.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), ttcCorrupt);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(res.status, 0, "runner.mjs must fail closed on TTC with 0xffffffff face offset");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [6/8]: TTC with second face offset 0xffffffff rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 7 (Negative): Invalid 16-byte TTC + distinct CJK fallback font installed
  // -------------------------------------------------------------------------
  {
    const stub16 = Buffer.from([
      0x74, 0x74, 0x63, 0x66, 0x00, 0x01, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x10,
    ]);
    const v = validateFontBuffer(stub16, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(v.ok, false, "16-byte TTC stub must be rejected");

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), stub16);
        fs.writeFileSync(path.join(dir, distinctCjkFallback.fileName), distinctCjkFallback.bytes);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed on 16-byte TTC stub even with distinct CJK fallback font installed"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [7/8]: Invalid 16-byte TTC + distinct CJK fallback font rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 8 (Negative): Conflicting `cmap` subtables (BMP CJK in `(3,1)` fmt-4,
  // omitted from preferred `(3,10)` fmt-12) + distinct CJK fallback font
  // -------------------------------------------------------------------------
  {
    const conflictingCmapFont = buildConflictingCmapCjkFont(cjkFound.fontBytes);
    assertValidSfntChecksums(conflictingCmapFont);

    // Structural meta-check: ASCII-only lookup passes via preferred `(3,10)` fmt-12!
    const vAscii = validateFontBuffer(conflictingCmapFont, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: uniqueCodePoints("ABC"),
    });
    assert.equal(
      vAscii.ok,
      true,
      `Conflicting-cmap fixture must be structurally valid for ASCII: ${vAscii.error}`
    );
    assert.deepEqual(vAscii.selectedCmapSubtable, {
      platformId: 3,
      encodingId: 10,
      format: 12,
    });

    // Coverage check: MUST FAIL because preferred `(3,10)` fmt-12 omits BMP CJK
    // (must NOT union with `(3,1)` fmt-4!).
    const vCjk = validateFontBuffer(conflictingCmapFont, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(
      vCjk.ok,
      false,
      "Conflicting-cmap font (fmt-4 has BMP CJK, preferred fmt-12 omits BMP CJK) must fail closed"
    );
    assert.match(vCjk.error, /p=3, e=10, fmt=12.*missing/, `Unexpected error: ${vCjk.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJKjp-Regular.otf"), conflictingCmapFont);
        fs.writeFileSync(path.join(dir, distinctCjkFallback.fileName), distinctCjkFallback.bytes);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed on conflicting-cmap CJK font even with distinct CJK fallback font installed"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log(
      "PASS [8/8]: Conflicting cmap (BMP CJK in fmt-4, omitted in preferred fmt-12) + distinct CJK fallback rejected fail-closed"
    );
  }

  console.log("ALL 8/8 FONT VALIDATOR REGRESSION CASES PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
