/**
 * Strict OpenType / TrueType / TTC reference-font validator and TTC face extractor.
 *
 * Enforces:
 * 1. Symlink resolution + readable regular file bounds (`fs.statSync` + `fs.accessSync`).
 * 2. Overflow-safe unsigned bounds checking on every TTC face, every SFNT table record,
 *    every `name` record (strictly bounded against declared `name.length`, never outer
 *    file length), and every `cmap` format-4 / format-12 subtable.
 * 3. Full TTC validation: EVERY face offset and table directory in a TTC container is
 *    validated before accepting any face (never stopping at the first matching face).
 * 4. Exact normalized family name equality (`nameID 1` / `nameID 16`, trimmed lowercase,
 *    never substring `.includes()`).
 * 5. Direct OpenType `cmap` (single preferred Unicode subtable: `(3,10)` fmt 12 >
 *    `(0,4)` fmt 12 > `(3,1)` fmt 4 > `(0,3)` fmt 4 — never unioning across subtables)
 *    glyph coverage verification: every required test code point for the font's role
 *    must map to a non-zero glyph ID (`gid !== 0`) in that single preferred subtable.
 * 6. Spec-valid SFNT repacking for TTC faces with safe non-bitwise 4-byte alignment,
 *    recomputed 32-bit unsigned table checksums, and recomputed `head.checkSumAdjustment`.
 */

import fs from "node:fs";
import path from "node:path";

const MAX_FONT_BYTES = 256 * 1024 * 1024; // 256 MiB safe upper bound
const CHECKSUM_MAGIC = 0xb1b0afba;

/**
 * Overflow-safe 4-byte alignment without signed 32-bit bitwise truncation.
 */
export function align4(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_FONT_BYTES) {
    throw new Error(`Invalid byte length for 4-byte alignment: ${n}`);
  }
  const rem = n % 4;
  const aligned = rem === 0 ? n : n + (4 - rem);
  if (!Number.isSafeInteger(aligned) || aligned > MAX_FONT_BYTES) {
    throw new Error(`Aligned byte length out of range: ${aligned}`);
  }
  return aligned;
}

/**
 * Computes the OpenType unsigned 32-bit table checksum over `[offset, offset + length)`.
 */
export function calcTableChecksum(buf, offset, length) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > buf.length ||
    length > buf.length - offset
  ) {
    throw new Error(`Checksum slice out of bounds: off=${offset}, len=${length}, file=${buf.length}`);
  }
  let sum = 0;
  const fullWords = Math.floor(length / 4);
  for (let i = 0; i < fullWords; i++) {
    sum = (sum + buf.readUInt32BE(offset + i * 4)) >>> 0;
  }
  const rem = length % 4;
  if (rem > 0) {
    let tail = 0;
    const base = offset + fullWords * 4;
    for (let b = 0; b < rem; b++) {
      tail = (tail | (buf[base + b] << (24 - b * 8))) >>> 0;
    }
    sum = (sum + tail) >>> 0;
  }
  return sum >>> 0;
}

export function normalizeFamilyName(raw) {
  return String(raw).trim().replace(/\s+/g, " ").toLowerCase();
}

export function uniqueCodePoints(str) {
  const seen = new Set();
  const out = [];
  for (const ch of Array.from(str)) {
    const cp = ch.codePointAt(0);
    if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) continue;
    if (!seen.has(cp)) {
      seen.add(cp);
      out.push(cp);
    }
  }
  return out;
}

/**
 * Strictly parses an OpenType `name` table bounded to `[nameOff, nameOff + nameLen)`.
 * Returns `null` if ANY record or string storage escapes the declared `nameLen`.
 */
export function parseSfntNameFamilies(buf, nameOff, nameLen) {
  if (
    !Number.isSafeInteger(nameOff) ||
    !Number.isSafeInteger(nameLen) ||
    nameOff < 0 ||
    nameLen < 6 ||
    nameOff > buf.length ||
    nameLen > buf.length - nameOff
  ) {
    return null;
  }
  const format = buf.readUInt16BE(nameOff);
  if (format !== 0 && format !== 1) return null;
  const count = buf.readUInt16BE(nameOff + 2);
  const stringOffset = buf.readUInt16BE(nameOff + 4);
  if (stringOffset > nameLen) return null;
  const recordsEnd = 6 + count * 12;
  if (recordsEnd > nameLen || recordsEnd > stringOffset) return null;

  if (format === 1) {
    if (recordsEnd + 2 > nameLen) return null;
    const langTagCount = buf.readUInt16BE(nameOff + recordsEnd);
    const langTagsEnd = recordsEnd + 2 + langTagCount * 4;
    if (langTagsEnd > nameLen || langTagsEnd > stringOffset) return null;
    for (let li = 0; li < langTagCount; li++) {
      const lr = nameOff + recordsEnd + 2 + li * 4;
      const lLen = buf.readUInt16BE(lr);
      const lOff = buf.readUInt16BE(lr + 2);
      if (stringOffset + lOff + lLen > nameLen) return null;
    }
  }

  const families = new Set();
  for (let i = 0; i < count; i++) {
    const rec = nameOff + 6 + i * 12;
    const platformId = buf.readUInt16BE(rec);
    const encodingId = buf.readUInt16BE(rec + 2);
    const nameId = buf.readUInt16BE(rec + 6);
    const length = buf.readUInt16BE(rec + 8);
    const offset = buf.readUInt16BE(rec + 10);

    // Every name record's string storage MUST fit strictly inside declared `nameLen`.
    const relStart = stringOffset + offset;
    const relEnd = relStart + length;
    if (relEnd > nameLen) {
      return null;
    }

    if (nameId !== 1 && nameId !== 16) continue;
    const absStart = nameOff + relStart;
    if (platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10))) {
      if (length % 2 !== 0) return null;
      let s = "";
      for (let j = 0; j < length; j += 2) {
        s += String.fromCharCode(buf.readUInt16BE(absStart + j));
      }
      if (s.trim().length > 0) families.add(s);
    } else if (platformId === 1 && encodingId === 0) {
      const s = buf.subarray(absStart, absStart + length).toString("latin1");
      if (s.trim().length > 0) families.add(s);
    }
  }
  return Array.from(families);
}

/**
 * OpenType / HarfBuzz preferred Unicode `cmap` subtable priority (lower non-zero = higher priority):
 *  1. (platform=3, encoding=10) format 12 — Windows Unicode full repertoire (UCS-4)
 *  2. (platform=0, encoding=4)  format 12 — Unicode 2.0+ full repertoire
 *  3. (platform=3, encoding=1)  format 4  — Windows Unicode BMP
 *  4. (platform=0, encoding=3)  format 4  — Unicode 2.0+ BMP
 */
function cmapSubtablePriority(platformId, encodingId, format) {
  if (platformId === 3 && encodingId === 10 && format === 12) return 1;
  if (platformId === 0 && encodingId === 4 && format === 12) return 2;
  if (platformId === 3 && encodingId === 1 && format === 4) return 3;
  if (platformId === 0 && encodingId === 3 && format === 4) return 4;
  return 0;
}

/**
 * Strictly parses an OpenType `cmap` table bounded to `[cmapOff, cmapOff + cmapLen)`.
 * Validates bounds on every encoding record and Unicode subtable, then selects the
 * SINGLE highest-priority Unicode subtable matching OpenType/HarfBuzz selection order
 * (never unioning coverage across multiple subtables).
 * Returns `{ selectedSubtable, lookup(cp) -> gid }` or `null` if malformed.
 */
export function parseCmapTable(buf, cmapOff, cmapLen) {
  if (
    !Number.isSafeInteger(cmapOff) ||
    !Number.isSafeInteger(cmapLen) ||
    cmapOff < 0 ||
    cmapLen < 4 ||
    cmapOff > buf.length ||
    cmapLen > buf.length - cmapOff
  ) {
    return null;
  }
  const numSubtables = buf.readUInt16BE(cmapOff + 2);
  if (numSubtables === 0 || 4 + numSubtables * 8 > cmapLen) {
    return null;
  }

  const seenPlatformEnc = new Set();
  let preferred = null;

  for (let i = 0; i < numSubtables; i++) {
    const rec = cmapOff + 4 + i * 8;
    const platformId = buf.readUInt16BE(rec);
    const encodingId = buf.readUInt16BE(rec + 2);
    const subRelOff = buf.readUInt32BE(rec + 4);
    const key = `${platformId}:${encodingId}`;
    if (seenPlatformEnc.has(key)) return null;
    seenPlatformEnc.add(key);

    if (subRelOff >= cmapLen || cmapLen - subRelOff < 4) {
      return null;
    }
    const isUnicodeSubtable =
      platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicodeSubtable) continue;

    const subAbsOff = cmapOff + subRelOff;
    const fmt = buf.readUInt16BE(subAbsOff);
    const priority = cmapSubtablePriority(platformId, encodingId, fmt);

    if (fmt === 4) {
      if (cmapLen - subRelOff < 16) return null;
      const subLen = buf.readUInt16BE(subAbsOff + 2);
      if (subLen < 16 || subLen > cmapLen - subRelOff) return null;
      const segCountX2 = buf.readUInt16BE(subAbsOff + 6);
      if (segCountX2 < 2 || segCountX2 % 2 !== 0) return null;
      const segCount = segCountX2 / 2;
      if (16 + 4 * segCountX2 > subLen) return null;
      const endCodeOff = subAbsOff + 14;
      const startCodeOff = endCodeOff + segCountX2 + 2;
      const idDeltaOff = startCodeOff + segCountX2;
      const idRangeOff = idDeltaOff + segCountX2;
      if (priority > 0 && (!preferred || priority < preferred.priority)) {
        preferred = {
          priority,
          platformId,
          encodingId,
          format: 4,
          subAbsOff,
          subEnd: subAbsOff + subLen,
          segCount,
          endCodeOff,
          startCodeOff,
          idDeltaOff,
          idRangeOff,
        };
      }
    } else if (fmt === 12) {
      if (cmapLen - subRelOff < 16) return null;
      const subLen = buf.readUInt32BE(subAbsOff + 4);
      if (subLen < 16 || subLen > cmapLen - subRelOff) return null;
      const numGroups = buf.readUInt32BE(subAbsOff + 12);
      if (16 + numGroups * 12 > subLen) return null;
      if (priority > 0 && (!preferred || priority < preferred.priority)) {
        preferred = {
          priority,
          platformId,
          encodingId,
          format: 12,
          groupsOff: subAbsOff + 16,
          numGroups,
        };
      }
    } else if (fmt === 14) {
      if (cmapLen - subRelOff < 10) return null;
      const subLen = buf.readUInt32BE(subAbsOff + 2);
      if (subLen < 10 || subLen > cmapLen - subRelOff) return null;
    }
  }

  if (!preferred) {
    return null;
  }

  const lookupFormat12 = (t, cp) => {
    let lo = 0;
    let hi = t.numGroups - 1;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const g = t.groupsOff + mid * 12;
      const startChar = buf.readUInt32BE(g);
      const endChar = buf.readUInt32BE(g + 4);
      if (cp < startChar) {
        hi = mid - 1;
      } else if (cp > endChar) {
        lo = mid + 1;
      } else {
        const startGlyph = buf.readUInt32BE(g + 8);
        return startGlyph + (cp - startChar);
      }
    }
    return 0;
  };

  const lookupFormat4 = (t, cp) => {
    if (cp > 0xffff) return 0;
    let lo = 0;
    let hi = t.segCount - 1;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const endCode = buf.readUInt16BE(t.endCodeOff + mid * 2);
      if (cp > endCode) {
        lo = mid + 1;
      } else {
        const startCode = buf.readUInt16BE(t.startCodeOff + mid * 2);
        if (cp < startCode) {
          hi = mid - 1;
        } else {
          const idDelta = buf.readInt16BE(t.idDeltaOff + mid * 2);
          const rangeOffPos = t.idRangeOff + mid * 2;
          const rangeOff = buf.readUInt16BE(rangeOffPos);
          if (rangeOff === 0) {
            return (cp + idDelta) & 0xffff;
          }
          if (rangeOff % 2 !== 0) return 0;
          const glyphIdxPos = rangeOffPos + rangeOff + 2 * (cp - startCode);
          if (glyphIdxPos + 2 > t.subEnd) return 0;
          const rawGid = buf.readUInt16BE(glyphIdxPos);
          if (rawGid === 0) return 0;
          return (rawGid + idDelta) & 0xffff;
        }
      }
    }
    return 0;
  };

  return {
    selectedSubtable: {
      platformId: preferred.platformId,
      encodingId: preferred.encodingId,
      format: preferred.format,
    },
    lookup(cp) {
      return preferred.format === 12
        ? lookupFormat12(preferred, cp)
        : lookupFormat4(preferred, cp);
    },
  };
}

/**
 * Repacks a validated face from an SFNT or TTC buffer into a spec-compliant standalone
 * SFNT binary with sorted table directory, safe 4-byte alignment, recomputed 32-bit
 * table checksums, and recomputed `head.checkSumAdjustment`.
 */
export function repackSfntFace(buf, face) {
  const sortedTables = [...face.tables].sort((a, b) =>
    a.tTag < b.tTag ? -1 : a.tTag > b.tTag ? 1 : 0
  );
  const numTables = sortedTables.length;
  const headerSize = 12 + numTables * 16;
  let totalSize = headerSize;
  for (const t of sortedTables) {
    const padded = align4(t.tLen);
    totalSize += padded;
    if (!Number.isSafeInteger(totalSize) || totalSize > MAX_FONT_BYTES) {
      throw new Error(`Repacked SFNT exceeds safe byte limit: ${totalSize}`);
    }
  }

  const out = Buffer.alloc(totalSize);
  out.writeUInt32BE(face.sfntVer, 0);
  out.writeUInt16BE(numTables, 4);

  let maxPow2 = 1;
  let entrySel = 0;
  while (maxPow2 * 2 <= numTables) {
    maxPow2 *= 2;
    entrySel++;
  }
  out.writeUInt16BE(maxPow2 * 16, 6);
  out.writeUInt16BE(entrySel, 8);
  out.writeUInt16BE(numTables * 16 - maxPow2 * 16, 10);

  let dataPos = headerSize;
  let headOutPos = -1;
  for (let i = 0; i < numTables; i++) {
    const t = sortedTables[i];
    buf.copy(out, dataPos, t.tOff, t.tOff + t.tLen);
    if (t.tTag === "head") {
      if (t.tLen < 12) {
        throw new Error(`Invalid head table length: ${t.tLen}`);
      }
      headOutPos = dataPos;
      // Zero checkSumAdjustment before computing `head` table checksum and font checksum.
      out.writeUInt32BE(0, headOutPos + 8);
    }
    const tableChecksum = calcTableChecksum(out, dataPos, t.tLen);
    const dirOff = 12 + i * 16;
    out.write(t.tTag, dirOff, 4, "ascii");
    out.writeUInt32BE(tableChecksum, dirOff + 4);
    out.writeUInt32BE(dataPos, dirOff + 8);
    out.writeUInt32BE(t.tLen, dirOff + 12);
    dataPos += align4(t.tLen);
  }

  if (headOutPos < 0) {
    throw new Error("Missing head table while repacking SFNT");
  }
  const fontChecksum = calcTableChecksum(out, 0, out.length);
  const adjustment = (CHECKSUM_MAGIC - fontChecksum) >>> 0;
  out.writeUInt32BE(adjustment, headOutPos + 8);
  return out;
}

/**
 * Validates one SFNT face header + every table record + `name` table + `cmap` table.
 */
function parseAndValidateSfntFace(buf, off) {
  if (!Number.isSafeInteger(off) || off < 0 || off > buf.length || buf.length - off < 12) {
    return null;
  }
  const sfntVer = buf.readUInt32BE(off);
  const validSfntVer =
    sfntVer === 0x00010000 ||
    sfntVer === 0x4f54544f || // "OTTO"
    sfntVer === 0x74727565 || // "true"
    sfntVer === 0x74797031; // "typ1"
  if (!validSfntVer) return null;

  const numTables = buf.readUInt16BE(off + 4);
  if (numTables === 0 || numTables > 128) return null;
  const dirBytes = 12 + numTables * 16;
  if (dirBytes > buf.length - off) return null;

  const tables = [];
  const tableMap = new Map();
  for (let i = 0; i < numTables; i++) {
    const r = off + 12 + i * 16;
    const tTag = buf.subarray(r, r + 4).toString("ascii");
    const checksum = buf.readUInt32BE(r + 4);
    const tOff = buf.readUInt32BE(r + 8);
    const tLen = buf.readUInt32BE(r + 12);
    if (tLen === 0 || tOff >= buf.length || tLen > buf.length - tOff) {
      return null;
    }
    if (tableMap.has(tTag)) return null; // Duplicate table tags are malformed
    const rec = { tTag, checksum, tOff, tLen };
    tables.push(rec);
    tableMap.set(tTag, rec);
  }

  for (const reqTag of ["cmap", "head", "hhea", "maxp", "name"]) {
    if (!tableMap.has(reqTag)) return null;
  }
  const headRec = tableMap.get("head");
  if (headRec.tLen < 54) return null;
  if (buf.readUInt32BE(headRec.tOff + 12) !== 0x5f0f3cf5) return null;

  const nameRec = tableMap.get("name");
  const families = parseSfntNameFamilies(buf, nameRec.tOff, nameRec.tLen);
  if (!families || families.length === 0) return null;

  const cmapRec = tableMap.get("cmap");
  const cmap = parseCmapTable(buf, cmapRec.tOff, cmapRec.tLen);
  if (!cmap) return null;

  return {
    sfntVer,
    tables,
    tableMap,
    families,
    normalizedFamilies: families.map(normalizeFamilyName),
    cmap,
  };
}

/**
 * Validates a font buffer (`fileBuf`) against exact allowed family names, required
 * OpenType `cmap` code points, and strict SFNT/TTC structural bounds (validating EVERY
 * face in a TTC container). Returns `{ fontBytes, mime, families, faceCount }` or
 * `{ error }` on failure.
 */
export function validateFontBuffer(
  buf,
  { exactFamilies = [], requiredCodePoints = [] } = {}
) {
  if (!Buffer.isBuffer(buf) || buf.length < 64 || buf.length > MAX_FONT_BYTES) {
    return { ok: false, error: `invalid font size (${buf ? buf.length : 0} bytes)` };
  }
  const allowedSet = new Set(exactFamilies.map(normalizeFamilyName));
  const tag = buf.subarray(0, 4).toString("ascii");

  let faceOffsets = [];
  let isTtc = false;
  if (tag === "ttcf") {
    isTtc = true;
    const major = buf.readUInt16BE(4);
    const minor = buf.readUInt16BE(6);
    if (!((major === 1 || major === 2) && minor === 0)) {
      return { ok: false, error: `unsupported TTC version ${major}.${minor}` };
    }
    const numFonts = buf.readUInt32BE(8);
    if (numFonts === 0 || numFonts > 64) {
      return { ok: false, error: `invalid TTC numFonts=${numFonts}` };
    }
    const headerMin = 12 + numFonts * 4 + (major === 2 ? 12 : 0);
    if (headerMin > buf.length) {
      return { ok: false, error: `truncated TTC header (need ${headerMin}, have ${buf.length})` };
    }
    if (major === 2) {
      const dsigBase = 12 + numFonts * 4;
      const dsigTag = buf.readUInt32BE(dsigBase);
      const dsigLen = buf.readUInt32BE(dsigBase + 4);
      const dsigOff = buf.readUInt32BE(dsigBase + 8);
      if (dsigTag === 0x44534947 && dsigLen > 0) {
        if (dsigOff >= buf.length || dsigLen > buf.length - dsigOff) {
          return { ok: false, error: `invalid TTC v2 DSIG bounds (off=${dsigOff}, len=${dsigLen})` };
        }
      }
    }
    for (let i = 0; i < numFonts; i++) {
      faceOffsets.push(buf.readUInt32BE(12 + i * 4));
    }
  } else {
    faceOffsets = [0];
  }

  // Validate EVERY face in the container before accepting any match.
  let chosen = null;
  for (let fi = 0; fi < faceOffsets.length; fi++) {
    const parsed = parseAndValidateSfntFace(buf, faceOffsets[fi]);
    if (!parsed) {
      return {
        ok: false,
        error: `invalid SFNT structure at face ${fi} (offset ${faceOffsets[fi]})`,
      };
    }
    if (!chosen) {
      const exactMatch =
        allowedSet.size === 0 ||
        parsed.normalizedFamilies.some((nf) => allowedSet.has(nf));
      if (exactMatch) {
        chosen = parsed;
      }
    }
  }

  if (!chosen) {
    return {
      ok: false,
      error: `no face matched exact allowed families [${Array.from(allowedSet).join(", ")}]`,
    };
  }

  // Verify direct OpenType `cmap` coverage in the single preferred Unicode subtable.
  const missingCodePoints = [];
  for (const cp of requiredCodePoints) {
    if (chosen.cmap.lookup(cp) === 0) {
      missingCodePoints.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
    }
  }
  if (missingCodePoints.length > 0) {
    const sel = chosen.cmap.selectedSubtable;
    return {
      ok: false,
      error: `preferred cmap (p=${sel.platformId}, e=${sel.encodingId}, fmt=${sel.format}) missing ${missingCodePoints.length} required code point(s): ${missingCodePoints.slice(0, 8).join(", ")}`,
    };
  }

  const fontBytes = isTtc ? repackSfntFace(buf, chosen) : buf;
  const mime = chosen.sfntVer === 0x4f54544f ? "font/otf" : "font/ttf";
  return {
    ok: true,
    fontBytes,
    mime,
    families: chosen.families,
    faceCount: faceOffsets.length,
    repackedFromTtc: isTtc,
    selectedCmapSubtable: chosen.cmap.selectedSubtable,
  };
}

export function validateAndLoadFontFace(filePath, opts) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 64 || st.size > MAX_FONT_BYTES) {
      return { ok: false, error: `unusable font file size (${st.size})` };
    }
    fs.accessSync(filePath, fs.constants.R_OK);
    const buf = fs.readFileSync(filePath);
    return validateFontBuffer(buf, opts);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export const REFERENCE_FONT_SPECS = [
  {
    id: "latin",
    family: "ProbeLatin",
    route: "/fonts/latin.ttf",
    files: ["NotoSans-Regular.ttf"],
    exactFamilies: ["Noto Sans"],
    requiredCodePoints: uniqueCodePoints(
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,-!?…\u0301\u0308"
    ),
    deferred: false,
    webFont: true,
  },
  {
    id: "garamond",
    family: "ProbeGaramond",
    route: "/fonts/garamond.otf",
    files: ["EBGaramond12-Regular.otf"],
    exactFamilies: ["EB Garamond", "EB Garamond 12"],
    requiredCodePoints: uniqueCodePoints(
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,-!?…\u0301\u0308"
    ),
    deferred: false,
    webFont: true,
  },
  {
    id: "dynamic_garamond",
    family: "DynamicEBGaramond",
    route: "/fonts/dynamic-garamond.otf",
    files: ["EBGaramond12-Regular.otf"],
    exactFamilies: ["EB Garamond", "EB Garamond 12"],
    requiredCodePoints: uniqueCodePoints(
      "AVATARTypographywaffleefficiency12345"
    ),
    deferred: true,
    webFont: true,
  },
  {
    id: "arabic",
    family: "ProbeArabic",
    route: "/fonts/arabic.ttf",
    files: ["NotoSansArabic-Regular.ttf"],
    exactFamilies: ["Noto Sans Arabic"],
    requiredCodePoints: uniqueCodePoints(
      "مرحبا بالعالم العربي الجميل في المتصفح فِي الْبِدَايَةِ كَانَ الْكَلَامُ جَمِيلًا"
    ),
    deferred: false,
    webFont: true,
  },
  {
    id: "devanagari",
    family: "ProbeDevanagari",
    route: "/fonts/devanagari.ttf",
    files: ["NotoSansDevanagari-Regular.ttf"],
    exactFamilies: ["Noto Sans Devanagari"],
    requiredCodePoints: uniqueCodePoints(
      "नमस्ते दुनिया क्षत्रिय हिन्दी भाषा परीक्षण"
    ),
    deferred: false,
    webFont: true,
  },
  {
    id: "cjk",
    family: "ProbeCJK",
    route: "/fonts/cjk.otf",
    files: [
      "NotoSansCJK-Regular.ttc",
      "NotoSansCJKjp-Regular.otf",
      "NotoSansJP-Regular.otf",
      "NotoSansJP-Regular.ttf",
    ],
    exactFamilies: ["Noto Sans CJK JP", "Noto Sans JP"],
    requiredCodePoints: uniqueCodePoints(
      "日本語テキストの折り返しテスト。行頭禁則文字も確認します。「」（）『』表示一"
    ),
    deferred: false,
    webFont: true,
  },
  {
    id: "emoji",
    family: "ProbeEmoji",
    route: "/fonts/emoji.ttf",
    files: ["NotoColorEmoji.ttf"],
    exactFamilies: ["Noto Color Emoji"],
    requiredCodePoints: uniqueCodePoints("👨👩👧👦🇺🇸👋🏽🚀"),
    deferred: false,
    webFont: true,
  },
];

function findValidatedFont(fontDirs, spec) {
  const rejections = [];
  const walk = (dir, depth = 0) => {
    if (depth > 5 || !fs.existsSync(dir)) return null;
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      } else if (spec.files.includes(entry.name)) {
        const res = validateAndLoadFontFace(full, {
          exactFamilies: spec.exactFamilies,
          requiredCodePoints: spec.requiredCodePoints,
        });
        if (res.ok) {
          return { filePath: full, ...res };
        }
        rejections.push(`${entry.name}: ${res.error}`);
      }
    }
    return null;
  };
  for (const dir of fontDirs) {
    const hit = walk(dir);
    if (hit) return { match: hit, rejections };
  }
  return { match: null, rejections };
}

export function discoverFonts(fontDirs) {
  const found = [];
  const missing = [];
  for (const s of REFERENCE_FONT_SPECS) {
    const { match, rejections } = findValidatedFont(fontDirs, s);
    if (match) {
      found.push({
        id: s.id,
        family: s.family,
        url: s.route,
        filePath: match.filePath,
        fileName: path.basename(match.filePath),
        embeddedFamilies: match.families,
        fontBytes: match.fontBytes,
        mime: match.mime,
        deferred: s.deferred,
        webFont: s.webFont,
      });
    } else {
      missing.push({
        id: s.id,
        family: s.family,
        expectedFiles: s.files,
        exactFamilies: s.exactFamilies,
        rejections,
      });
    }
  }
  return { found, missing };
}
