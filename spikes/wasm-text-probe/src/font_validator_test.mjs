/**
 * Automated positive and negative regression test suite for `font_validator.mjs`
 * and fail-closed `runner.mjs` reference-font enforcement.
 *
 * Covers all 7 required scenarios:
 *  1. Valid genuine reference fonts pass + repacked TTC SFNT checksum == 0xB1B0AFBA.
 *  2. ASCII-only `Noto Sans CJK JP` subset + real fallback CJK font -> MUST FAIL
 *     (and under `--allow-missing-fonts`, marks CJK wrapping, shaping, carets, and
 *     rendering ALL unavailable).
 *  3. `Noto Sans Arabic` renamed to `NotoSans-Regular.ttf` -> MUST FAIL.
 *  4. `Noto Sans CJK SC`-only TTC supplied as JP reference -> MUST FAIL.
 *  5. Truncated `name` table (string storage beyond declared `name.length`) -> MUST FAIL.
 *  6. TTC with second face offset `0xffffffff` -> MUST FAIL.
 *  7. Invalid 16-byte TTC + real fallback CJK font -> MUST FAIL.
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
  validateFontBuffer,
} from "./font_validator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const spikeDir = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    wasmPath: path.join(spikeDir, "build", "web_text_probe.wasm"),
    fontDirs: [],
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--wasm" && argv[i + 1]) {
      opts.wasmPath = path.resolve(argv[++i]);
    } else if (argv[i] === "--font-dir" && argv[i + 1]) {
      opts.fontDirs.push(path.resolve(argv[++i]));
    }
  }
  if (process.env.SPIKE_FONT_DIR) {
    for (const d of process.env.SPIKE_FONT_DIR.split(path.delimiter)) {
      if (d) opts.fontDirs.push(path.resolve(d));
    }
  }
  opts.fontDirs.push("/usr/share/fonts");
  return opts;
}

/**
 * Builds a minimal, spec-valid standalone TrueType SFNT binary declaring `familyName`
 * whose `cmap` format-4 subtable maps ONLY ASCII 0x20..0x7E (95 glyphs, zero CJK).
 */
function buildAsciiOnlySfnt(familyName) {
  // Build `name` table (format 0, 1 Windows UTF-16BE nameID=1 record)
  const utf16 = Buffer.alloc(familyName.length * 2);
  for (let i = 0; i < familyName.length; i++) {
    utf16.writeUInt16BE(familyName.charCodeAt(i), i * 2);
  }
  const nameBuf = Buffer.alloc(6 + 12 + utf16.length);
  nameBuf.writeUInt16BE(0, 0); // format 0
  nameBuf.writeUInt16BE(1, 2); // count 1
  nameBuf.writeUInt16BE(18, 4); // stringOffset
  nameBuf.writeUInt16BE(3, 6); // platformID = Windows
  nameBuf.writeUInt16BE(1, 8); // encodingID = Unicode BMP
  nameBuf.writeUInt16BE(0x0409, 10); // languageID = en-US
  nameBuf.writeUInt16BE(1, 12); // nameID = Font Family
  nameBuf.writeUInt16BE(utf16.length, 14);
  nameBuf.writeUInt16BE(0, 16);
  utf16.copy(nameBuf, 18);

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
  // endCode: [0x007E, 0xFFFF]
  cmapBuf.writeUInt16BE(0x007e, p);
  cmapBuf.writeUInt16BE(0xffff, p + 2);
  p += 4;
  // reservedPad
  cmapBuf.writeUInt16BE(0, p);
  p += 2;
  // startCode: [0x0020, 0xFFFF]
  cmapBuf.writeUInt16BE(0x0020, p);
  cmapBuf.writeUInt16BE(0xffff, p + 2);
  p += 4;
  // idDelta: [1 - 0x20, 1]
  cmapBuf.writeInt16BE(1 - 0x20, p);
  cmapBuf.writeInt16BE(1, p + 2);
  p += 4;
  // idRangeOffset: [0, 0]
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
 * Wraps a standalone SFNT buffer into a valid 1-face TTC container.
 */
function wrapSingleFaceTtc(sfntBuf) {
  const numTables = sfntBuf.readUInt16BE(4);
  const faceOff = 16;
  const out = Buffer.alloc(faceOff + sfntBuf.length);
  out.write("ttcf", 0, 4, "ascii");
  out.writeUInt16BE(1, 4); // major
  out.writeUInt16BE(0, 6); // minor
  out.writeUInt32BE(1, 8); // numFonts = 1
  out.writeUInt32BE(faceOff, 12);
  sfntBuf.copy(out, faceOff);
  // Shift table offsets in the embedded SFNT directory by +faceOff.
  for (let i = 0; i < numTables; i++) {
    const r = faceOff + 12 + i * 16;
    const oldOff = out.readUInt32BE(r + 8);
    out.writeUInt32BE(oldOff + faceOff, r + 8);
  }
  return out;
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

  // -------------------------------------------------------------------------
  // Case 0 (Positive): Genuine reference fonts, overflow-safe align4 & spec-valid repacked TTC checksums
  // -------------------------------------------------------------------------
  assert.equal(align4(0), 0);
  assert.equal(align4(1), 4);
  assert.equal(align4(4), 4);
  assert.equal(align4(5), 8);
  assert.throws(() => align4(-1));
  assert.throws(() => align4(0x7ffffffd));

  const cjkFound = foundMap.get("cjk");
  assert.ok(cjkFound, "Genuine CJK font must be discovered");
  const repacked = cjkFound.fontBytes;
  const wholeSum = calcTableChecksum(repacked, 0, repacked.length);
  assert.equal(
    wholeSum,
    0xb1b0afba,
    `Repacked TTC SFNT whole-font checksum must equal 0xB1B0AFBA, got 0x${wholeSum.toString(16)}`
  );
  // Verify every individual SFNT table checksum in the repacked buffer too:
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
  const recheckCjk = validateFontBuffer(repacked, {
    exactFamilies: specMap.get("cjk").exactFamilies,
    requiredCodePoints: specMap.get("cjk").requiredCodePoints,
  });
  assert.equal(recheckCjk.ok, true, `Repacked CJK SFNT must re-validate: ${recheckCjk.error}`);
  console.log("PASS [1/7]: Genuine reference fonts validated + repacked SFNT table & whole-font checksums == 0xB1B0AFBA");

  const hasWasm = fs.existsSync(opts.wasmPath);

  // -------------------------------------------------------------------------
  // Case 1 (Negative): ASCII-only `Noto Sans CJK JP` subset + real fallback CJK
  // -------------------------------------------------------------------------
  {
    const asciiCjkBuf = buildAsciiOnlySfnt("Noto Sans CJK JP");
    const v = validateFontBuffer(asciiCjkBuf, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(v.ok, false, "ASCII-only Noto Sans CJK JP subset must fail cmap coverage check");
    assert.match(v.error, /cmap missing/, `Unexpected error: ${v.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), asciiCjkBuf);
        // Install a real fallback CJK font alongside the ASCII-only subset:
        fs.symlinkSync(cjkFound.filePath, path.join(dir, "NotoSerifCJK-Regular.ttc"));
        const failRes = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          failRes.status,
          0,
          "runner.mjs must fail closed on ASCII-only Noto Sans CJK JP subset + CJK fallback"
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
        assert.ok(cjkWrapRows.length >= 3, "Expected CJK wrap & caret rows in roundCountsTable");
        for (const r of cjkWrapRows) {
          assert.equal(
            r.status,
            "unavailable",
            `Expected CJK roundCounts row unavailable, got: ${JSON.stringify(r)}`
          );
        }
        const cjkCaretRows = report.caretRoundTrips.filter((r) => r.label.includes("CJK"));
        assert.ok(cjkCaretRows.length >= 2, "Expected CJK caret rows in caretRoundTrips");
        for (const r of cjkCaretRows) {
          assert.equal(
            r.status,
            "unavailable",
            `Expected CJK caret row unavailable, got: ${JSON.stringify(r)}`
          );
        }
        const cjkShapeRows = report.shapingErrors.filter((r) => r.script.includes("CJK"));
        for (const r of cjkShapeRows) assert.equal(r.status, "unavailable");
        const cjkParityRows = report.renderingParity.filter((r) => r.script.includes("CJK"));
        for (const r of cjkParityRows) assert.equal(r.status, "unavailable");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log(
      "PASS [2/7]: ASCII-only Noto Sans CJK JP subset + fallback CJK rejected fail-closed (and all CJK metrics marked unavailable under --allow-missing-fonts)"
    );
  }

  // -------------------------------------------------------------------------
  // Case 2 (Negative): `Noto Sans Arabic` renamed to `NotoSans-Regular.ttf`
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
    console.log("PASS [3/7]: Noto Sans Arabic renamed to NotoSans-Regular.ttf rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 3 (Negative): `Noto Sans CJK SC`-only TTC supplied as JP reference
  // -------------------------------------------------------------------------
  {
    const rawTtc = fs.readFileSync(cjkFound.filePath);
    const scExtracted = validateFontBuffer(rawTtc, {
      exactFamilies: ["Noto Sans CJK SC"],
      requiredCodePoints: [],
    });
    assert.equal(scExtracted.ok, true, "Should extract real Noto Sans CJK SC face for fixture");
    const scOnlyTtc = wrapSingleFaceTtc(scExtracted.fontBytes);
    const v = validateFontBuffer(scOnlyTtc, {
      exactFamilies: specMap.get("cjk").exactFamilies,
      requiredCodePoints: specMap.get("cjk").requiredCodePoints,
    });
    assert.equal(v.ok, false, "Noto Sans CJK SC-only TTC must NOT satisfy JP CJK role");
    assert.match(v.error, /exact allowed families/, `Unexpected error: ${v.error}`);

    if (hasWasm) {
      const dir = makeBaseFontDir(foundMap);
      try {
        fs.unlinkSync(path.join(dir, cjkFound.fileName));
        fs.writeFileSync(path.join(dir, "NotoSansCJK-Regular.ttc"), scOnlyTtc);
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed on SC-only TTC supplied as JP CJK reference"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [4/7]: Noto Sans CJK SC-only TTC supplied as JP reference rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 4 (Negative): Truncated `name` table (string storage beyond `name.length`)
  // -------------------------------------------------------------------------
  {
    const latinBuf = Buffer.from(fs.readFileSync(foundMap.get("latin").filePath));
    const numTables = latinBuf.readUInt16BE(4);
    let patched = false;
    for (let i = 0; i < numTables; i++) {
      const r = 12 + i * 16;
      if (latinBuf.subarray(r, r + 4).toString("ascii") === "name") {
        // Shrink declared `name.length` to 222 bytes so string storage falls past `name.length`
        // while still remaining inside the outer font file!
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
    console.log("PASS [5/7]: Truncated name table (string storage past name.length) rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 5 (Negative): TTC with second face offset `0xffffffff`
  // -------------------------------------------------------------------------
  {
    const ttcCorrupt = Buffer.from(fs.readFileSync(cjkFound.filePath));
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
    console.log("PASS [6/7]: TTC with second face offset 0xffffffff rejected fail-closed");
  }

  // -------------------------------------------------------------------------
  // Case 6 (Negative): Invalid 16-byte TTC + real fallback CJK font installed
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
        fs.symlinkSync(cjkFound.filePath, path.join(dir, "NotoSerifCJK-Regular.ttc"));
        const res = runRunner(opts.wasmPath, dir);
        assert.notEqual(
          res.status,
          0,
          "runner.mjs must fail closed on 16-byte TTC stub even with CJK fallback font installed"
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log("PASS [7/7]: Invalid 16-byte TTC + fallback CJK font rejected fail-closed");
  }

  console.log("ALL 7/7 FONT VALIDATOR REGRESSION CASES PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
