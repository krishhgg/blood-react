/**
 * Playwright headless Chromium harness for the Phase 0 zero-import Wasm
 * pre-layout batched text measurement spike.
 *
 * Serves `web_text_probe.wasm`, the ES module test suite, and local OpenType/TrueType
 * fonts over an ephemeral 127.0.0.1 HTTP server, launches real Chromium, runs the
 * entire suite inside the browser engine, and prints verified empirical measurements.
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const spikeDir = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    wasmPath: path.join(spikeDir, "build", "web_text_probe.wasm"),
    fontDirs: [],
    jsonOut: null,
    allowMissingFonts: false,
    noSystemFonts: false,
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--wasm" && argv[i + 1]) {
      opts.wasmPath = path.resolve(argv[++i]);
    } else if (argv[i] === "--font-dir" && argv[i + 1]) {
      opts.fontDirs.push(path.resolve(argv[++i]));
    } else if (argv[i] === "--json-out" && argv[i + 1]) {
      opts.jsonOut = path.resolve(argv[++i]);
    } else if (argv[i] === "--allow-missing-fonts") {
      opts.allowMissingFonts = true;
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

function findChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    if (fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
      return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    }
  }
  const cacheRoot = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const entries = fs
      .readdirSync(cacheRoot)
      .filter((e) => e.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const entry of entries) {
      for (const sub of [
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
        "chrome-linux-arm64/chrome",
      ]) {
        const candidate = path.join(cacheRoot, entry, sub);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  for (const sysPath of [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    if (fs.existsSync(sysPath)) return sysPath;
  }
  return undefined;
}

function parseSfntNameFamilies(buf, nameOff, nameLen) {
  if (nameOff + 6 > buf.length || nameOff + nameLen > buf.length) return [];
  const count = buf.readUInt16BE(nameOff + 2);
  const strOff = nameOff + buf.readUInt16BE(nameOff + 4);
  const families = new Set();
  for (let i = 0; i < count; i++) {
    const rec = nameOff + 6 + i * 12;
    if (rec + 12 > nameOff + nameLen || rec + 12 > buf.length) break;
    const platformId = buf.readUInt16BE(rec);
    const nameId = buf.readUInt16BE(rec + 6);
    const length = buf.readUInt16BE(rec + 8);
    const offset = buf.readUInt16BE(rec + 10);
    if (nameId !== 1 && nameId !== 16) continue;
    const start = strOff + offset;
    if (start + length > buf.length) continue;
    if (platformId === 3 || platformId === 0) {
      let s = "";
      for (let j = 0; j + 1 < length; j += 2) {
        s += String.fromCharCode(buf.readUInt16BE(start + j));
      }
      if (s) families.add(s);
    } else if (platformId === 1) {
      const s = buf.subarray(start, start + length).toString("latin1");
      if (s) families.add(s);
    }
  }
  return Array.from(families);
}

/**
 * Validates that `filePath` resolves to a readable SFNT/OTF/TTF/TTC binary whose
 * table directory is fully in-bounds, contains core OpenType tables (`cmap`, `head`,
 * `hhea`, `maxp`, `name`), and declares a family matching `requiredFamilySubstrs`.
 * For TTC collections, extracts the matching face into a standalone SFNT buffer so
 * Chromium can load it directly via `FontFace` without relying on system fallback.
 */
function validateAndLoadFontFace(filePath, requiredFamilySubstrs = []) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 64) return null;
    fs.accessSync(filePath, fs.constants.R_OK);
    const buf = fs.readFileSync(filePath);
    if (buf.length < 64) return null;

    const tag = buf.subarray(0, 4).toString("ascii");
    let faceOffsets = [];
    if (tag === "ttcf") {
      const numFonts = buf.readUInt32BE(8);
      if (numFonts === 0 || numFonts > 64 || 12 + numFonts * 4 > buf.length) {
        return null;
      }
      for (let i = 0; i < numFonts; i++) {
        faceOffsets.push(buf.readUInt32BE(12 + i * 4));
      }
    } else if (
      tag === "OTTO" ||
      tag === "true" ||
      tag === "typ1" ||
      (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00)
    ) {
      faceOffsets = [0];
    } else {
      return null;
    }

    const matchesRequired = (families) =>
      requiredFamilySubstrs.length === 0 ||
      families.some((fam) =>
        requiredFamilySubstrs.some((sub) => fam.toLowerCase().includes(sub.toLowerCase()))
      );

    let chosen = null;
    for (const off of faceOffsets) {
      if (off + 12 > buf.length) return null;
      const sfntVer = buf.readUInt32BE(off);
      const numTables = buf.readUInt16BE(off + 4);
      if (numTables === 0 || numTables > 128 || off + 12 + numTables * 16 > buf.length) {
        return null;
      }
      const tables = [];
      const tableMap = new Map();
      for (let i = 0; i < numTables; i++) {
        const r = off + 12 + i * 16;
        const tTag = buf.subarray(r, r + 4).toString("ascii");
        const checksum = buf.readUInt32BE(r + 4);
        const tOff = buf.readUInt32BE(r + 8);
        const tLen = buf.readUInt32BE(r + 12);
        if (tLen === 0 || tOff + tLen > buf.length) return null;
        const rec = { tTag, checksum, tOff, tLen };
        tables.push(rec);
        tableMap.set(tTag, rec);
      }
      for (const reqTag of ["cmap", "head", "hhea", "maxp", "name"]) {
        if (!tableMap.has(reqTag)) return null;
      }
      const nameRec = tableMap.get("name");
      const families = parseSfntNameFamilies(buf, nameRec.tOff, nameRec.tLen);
      if (families.length === 0) return null;
      if (matchesRequired(families)) {
        chosen = { sfntVer, tables, families, isTtc: tag === "ttcf" };
        // Prefer JP face when extracting from a CJK TTC collection.
        if (!chosen.isTtc || families.some((f) => f.includes("JP"))) {
          break;
        }
      }
    }
    if (!chosen) return null;

    if (!chosen.isTtc) {
      const mime = tag === "OTTO" ? "font/otf" : "font/ttf";
      return { fontBytes: buf, mime, families: chosen.families };
    }

    // Repack matched TTC face into a standalone SFNT binary for direct Chromium FontFace loading.
    const numTables = chosen.tables.length;
    let totalSize = 12 + numTables * 16;
    for (const t of chosen.tables) {
      totalSize += (t.tLen + 3) & ~3;
    }
    const out = Buffer.alloc(totalSize);
    out.writeUInt32BE(chosen.sfntVer, 0);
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
    let dataPos = 12 + numTables * 16;
    for (let i = 0; i < numTables; i++) {
      const t = chosen.tables[i];
      const r = 12 + i * 16;
      out.write(t.tTag, r, 4, "ascii");
      out.writeUInt32BE(t.checksum, r + 4);
      out.writeUInt32BE(dataPos, r + 8);
      out.writeUInt32BE(t.tLen, r + 12);
      buf.copy(out, dataPos, t.tOff, t.tOff + t.tLen);
      dataPos += (t.tLen + 3) & ~3;
    }
    const mime = chosen.sfntVer === 0x4f54544f ? "font/otf" : "font/ttf";
    return { fontBytes: out, mime, families: chosen.families };
  } catch {
    return null;
  }
}

function findValidatedFont(fontDirs, filenames, requiredFamilySubstrs) {
  const walk = (dir, depth = 0) => {
    if (depth > 5 || !fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      } else if (filenames.includes(entry.name)) {
        const loaded = validateAndLoadFontFace(full, requiredFamilySubstrs);
        if (loaded) {
          return { filePath: full, ...loaded };
        }
      }
    }
    return null;
  };
  for (const dir of fontDirs) {
    const hit = walk(dir);
    if (hit) return hit;
  }
  return null;
}

function discoverFonts(fontDirs) {
  // Exact reference shaping fonts required for meaningful cross-script measurements.
  // Every font file is binary-validated against its OpenType SFNT/TTC tables and `name`
  // family metadata, and served directly to Chromium `FontFace` (including CJK extracted
  // from `.ttc`) so Chromium never silently masks a corrupt font via system fallback.
  const specs = [
    {
      id: "latin",
      family: "ProbeLatin",
      route: "/fonts/latin.ttf",
      files: ["NotoSans-Regular.ttf"],
      requiredFamilies: ["Noto Sans"],
      deferred: false,
      webFont: true,
    },
    {
      id: "garamond",
      family: "ProbeGaramond",
      route: "/fonts/garamond.otf",
      files: ["EBGaramond12-Regular.otf"],
      requiredFamilies: ["EB Garamond"],
      deferred: false,
      webFont: true,
    },
    {
      id: "dynamic_garamond",
      family: "DynamicEBGaramond",
      route: "/fonts/dynamic-garamond.otf",
      files: ["EBGaramond12-Regular.otf"],
      requiredFamilies: ["EB Garamond"],
      deferred: true,
      webFont: true,
    },
    {
      id: "arabic",
      family: "ProbeArabic",
      route: "/fonts/arabic.ttf",
      files: ["NotoSansArabic-Regular.ttf"],
      requiredFamilies: ["Noto Sans Arabic"],
      deferred: false,
      webFont: true,
    },
    {
      id: "devanagari",
      family: "ProbeDevanagari",
      route: "/fonts/devanagari.ttf",
      files: ["NotoSansDevanagari-Regular.ttf"],
      requiredFamilies: ["Noto Sans Devanagari"],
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
      requiredFamilies: ["Noto Sans CJK", "Noto Sans JP"],
      deferred: false,
      webFont: true,
    },
    {
      id: "emoji",
      family: "ProbeEmoji",
      route: "/fonts/emoji.ttf",
      files: ["NotoColorEmoji.ttf"],
      requiredFamilies: ["Noto Color Emoji"],
      deferred: false,
      webFont: true,
    },
  ];

  const found = [];
  const missing = [];
  for (const s of specs) {
    const match = findValidatedFont(fontDirs, s.files, s.requiredFamilies);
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
        requiredFamilies: s.requiredFamilies,
      });
    }
  }
  return { found, missing };
}

function createTempFontconfig(fontDirs) {
  const existing = fontDirs.filter((d) => fs.existsSync(d));
  if (existing.length === 0) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "breact-fc-"));
  const confPath = path.join(tmpDir, "fonts.conf");
  const cacheDir = path.join(tmpDir, "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const dirTags = existing.map((d) => `  <dir>${d}</dir>`).join("\n");
  const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
${dirTags}
  <cachedir>${cacheDir}</cachedir>
</fontconfig>
`;
  fs.writeFileSync(confPath, xml, "utf8");
  return { tmpDir, confPath };
}

async function main() {
  const opts = parseArgs(process.argv);
  if (!fs.existsSync(opts.wasmPath)) {
    throw new Error(`Wasm file not found: ${opts.wasmPath}`);
  }
  const wasmBytes = fs.readFileSync(opts.wasmPath);
  const { found: discoveredFonts, missing: missingFonts } = discoverFonts(opts.fontDirs);

  if (missingFonts.length > 0 && !opts.allowMissingFonts) {
    const details = missingFonts
      .map((m) => `  - ${m.family} (${m.id}): expected one of [${m.expectedFiles.join(", ")}]`)
      .join("\n");
    throw new Error(
      `Missing required reference shaping fonts (fail-closed):\n${details}\n` +
        `Provide font directories via --font-dir / SPIKE_FONT_DIR (e.g. fonts-noto-core, fonts-noto-cjk, fonts-noto-color-emoji, fonts-ebgaramond), ` +
        `or pass --allow-missing-fonts to mark affected script metrics unavailable instead of failing.`
    );
  }

  const fontRouteMap = new Map(
    discoveredFonts.filter((f) => f.url).map((f) => [f.url, f])
  );

  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Blood React Wasm Text Probe</title></head>
<body>
<script type="module">
  import { runBrowserSuite } from "/src/browser_suite.mjs";
  window.__runSuite = runBrowserSuite;
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (reqUrl.pathname === "/web_text_probe.wasm") {
      res.writeHead(200, { "content-type": "application/wasm" });
      res.end(wasmBytes);
      return;
    }
    if (reqUrl.pathname === "/src/driver.mjs" || reqUrl.pathname === "/src/browser_suite.mjs") {
      const target = path.join(spikeDir, reqUrl.pathname.slice(1));
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(fs.readFileSync(target));
      return;
    }
    const fontItem = fontRouteMap.get(reqUrl.pathname);
    if (fontItem) {
      res.writeHead(200, { "content-type": fontItem.mime || "font/otf" });
      res.end(fontItem.fontBytes);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const fc = createTempFontconfig(opts.fontDirs);
  const executablePath = findChromiumExecutable();

  let browser;
  try {
    const env = { ...process.env };
    if (fc) {
      env.FONTCONFIG_FILE = fc.confPath;
    }
    browser = await chromium.launch({
      headless: true,
      executablePath,
      env,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--enable-unsafe-webgpu",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-webgl",
      ],
    });
    const browserVersion = browser.version();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });

    page.on("pageerror", (err) => {
      console.error("[pageerror]", err);
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof window.__runSuite === "function");

    const clientFonts = discoveredFonts.map((f) => ({
      id: f.id,
      family: f.family,
      url: f.url,
      fileName: f.fileName,
      deferred: f.deferred,
      webFont: f.webFont,
    }));
    const missingFontIds = missingFonts.map((m) => m.id);

    const results = await page.evaluate(
      async ({ wasmUrl, availableFonts, missingFontIds, allowMissingFonts }) => {
        return await window.__runSuite({
          wasmUrl,
          availableFonts,
          missingFontIds,
          allowMissingFonts,
        });
      },
      {
        wasmUrl: "/web_text_probe.wasm",
        availableFonts: clientFonts,
        missingFontIds,
        allowMissingFonts: opts.allowMissingFonts,
      }
    );

    results.browserEngine = `Chromium ${browserVersion}`;
    results.discoveredFontFiles = clientFonts.map((f) => ({
      id: f.id,
      family: f.family,
      fileName: f.fileName,
      deferred: f.deferred,
    }));
    results.missingReferenceFonts = missingFonts;

    if (opts.jsonOut) {
      fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true });
      fs.writeFileSync(opts.jsonOut, JSON.stringify(results, null, 2), "utf8");
    }

    console.log(`=== Browser Engine: ${results.browserEngine} ===`);
    console.log(
      `Wasm: ${results.wasm.byteLength} bytes, imports=${results.wasm.importCount}, exports=${results.wasm.exportCount}, assertions_passed=${results.passedAssertions}`
    );
    console.log("\n=== Round Counts Table ===");
    for (const row of results.roundCountsTable) {
      console.log(
        `  [${row.rounds} rounds, ${row.segmentsMeasured} segs, ${row.lines} lines] ${row.caseName} :: ${row.notes}`
      );
    }
    console.log("\n=== Summed-Segment vs Whole-Line Shaping Error (px) ===");
    for (const row of results.shapingErrors) {
      if (row.status === "unavailable") {
        console.log(`  ${row.script}: [UNAVAILABLE: ${row.reason}]`);
        continue;
      }
      const wFlag = row.wordExceeds05Px ? " [>0.5px!]" : "";
      const gFlag = row.graphemeExceeds05Px ? " [>0.5px!]" : "";
      const cFlag = row.codepointExceeds05Px ? " [>0.5px!]" : "";
      console.log(
        `  ${row.script}: whole=${row.wholeLinePx}px | wordErr=${row.wordAbsErrPx}px${wFlag} | graphErr=${row.graphemeAbsErrPx}px${gFlag} | cpErr=${row.codepointAbsErrPx}px${cFlag}`
      );
    }
    console.log("\n=== Caret UTF-8 <-> UTF-16 Round Trips ===");
    for (const row of results.caretRoundTrips) {
      console.log(
        `  ${row.label}: utf8=${row.utf8Bytes}B, utf16=${row.utf16Units}u, carets=${row.wasmCaretCount} (intl=${row.intlBoundaryCount}, match=${row.intlExactMatch}), mismatches=${row.roundTripMismatches}, maxXErr=${row.maxXErrPx}px`
      );
    }
    console.log("\n=== Font Epoch, Fallback, DPI & Ancestor-Width Invalidation ===");
    console.log(JSON.stringify(results.fontEpochAndInvalidation, null, 2));
    console.log("\n=== Wasm memory.grow Safety ===");
    console.log(JSON.stringify(results.memoryGrowSafety, null, 2));
    console.log("\n=== Browser Rendering Parity ===");
    for (const row of results.renderingParity) {
      if (row.status === "unavailable") {
        console.log(`  ${row.script}: [UNAVAILABLE: ${row.reason}]`);
        continue;
      }
      console.log(
        `  ${row.script}: adv=${row.measureTextAdvancePx}px, bboxW=${row.measureTextInkBoxWidthPx}px, rasterW=${row.rasterizedInkWidthPx}px (delta=${row.inkVsMeasureDeltaPx}px), mainVsOff=${row.htmlVsOffscreenDiffPixels}px, webgpu=${row.webgpuAvailable ? row.webgpuDiffPixels + "px" : row.webgpuReason}, webgl2=${row.webgl2Available ? row.webgl2DiffPixels + "px" : "n/a"}, wholeVsNaiveInkDelta=${row.wholeVsNaiveInkDeltaPx}px`
      );
    }
  } finally {
    if (browser) await browser.close();
    server.close();
    if (fc) fs.rmSync(fc.tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
