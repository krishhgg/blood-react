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
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--wasm" && argv[i + 1]) {
      opts.wasmPath = path.resolve(argv[++i]);
    } else if (argv[i] === "--font-dir" && argv[i + 1]) {
      opts.fontDirs.push(path.resolve(argv[++i]));
    } else if (argv[i] === "--json-out" && argv[i + 1]) {
      opts.jsonOut = path.resolve(argv[++i]);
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

function findFontFile(fontDirs, filenames) {
  const walk = (dir, depth = 0) => {
    if (depth > 5 || !fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      } else if (filenames.includes(entry.name)) {
        return full;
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
  const specs = [
    {
      family: "ProbeLatin",
      route: "/fonts/latin.ttf",
      files: ["NotoSans-Regular.ttf", "DejaVuSans.ttf"],
      deferred: false,
    },
    {
      family: "ProbeGaramond",
      route: "/fonts/garamond.otf",
      files: ["EBGaramond12-Regular.otf", "NotoSerif-Regular.ttf", "DejaVuSerif.ttf"],
      deferred: false,
    },
    {
      family: "DynamicEBGaramond",
      route: "/fonts/dynamic-garamond.otf",
      files: ["EBGaramond12-Regular.otf", "NotoSerif-Regular.ttf", "DejaVuSerif.ttf"],
      deferred: true,
    },
    {
      family: "ProbeArabic",
      route: "/fonts/arabic.ttf",
      files: ["NotoSansArabic-Regular.ttf", "DejaVuSans.ttf"],
      deferred: false,
    },
    {
      family: "ProbeDevanagari",
      route: "/fonts/devanagari.ttf",
      files: ["NotoSansDevanagari-Regular.ttf"],
      deferred: false,
    },
    {
      family: "ProbeEmoji",
      route: "/fonts/emoji.ttf",
      files: ["NotoColorEmoji.ttf"],
      deferred: false,
    },
  ];

  const found = [];
  for (const s of specs) {
    const filePath = findFontFile(fontDirs, s.files);
    if (filePath) {
      found.push({
        family: s.family,
        url: s.route,
        filePath,
        fileName: path.basename(filePath),
        deferred: s.deferred,
      });
    }
  }
  return found;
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
  const discoveredFonts = discoverFonts(opts.fontDirs);
  const fontRouteMap = new Map(discoveredFonts.map((f) => [f.url, f]));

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
      const ext = path.extname(fontItem.filePath).toLowerCase();
      const mime = ext === ".otf" ? "font/otf" : "font/ttf";
      res.writeHead(200, { "content-type": mime });
      res.end(fs.readFileSync(fontItem.filePath));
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
      family: f.family,
      url: f.url,
      fileName: f.fileName,
      deferred: f.deferred,
    }));

    const results = await page.evaluate(
      async ({ wasmUrl, availableFonts }) => {
        return await window.__runSuite({ wasmUrl, availableFonts });
      },
      { wasmUrl: "/web_text_probe.wasm", availableFonts: clientFonts }
    );

    results.browserEngine = `Chromium ${browserVersion}`;
    results.discoveredFontFiles = clientFonts.map((f) => ({
      family: f.family,
      fileName: f.fileName,
      deferred: f.deferred,
    }));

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
