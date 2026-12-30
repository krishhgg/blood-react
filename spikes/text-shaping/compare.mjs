#!/usr/bin/env node
/**
 * Compares the widths of HarfBuzz with the ones of Chromium, for the same font files.
 *
 *   node spikes/text-shaping/compare.mjs CHROMIUM   # the widths
 *   node spikes/text-shaping/compare.mjs --measure  # times and memory
 *
 * It needs `blood` on PATH, the libraries HarfBuzz and FreeType, and the fonts of `scripts/text-chromium.mjs`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from '../../scripts/style-contract.mjs';
import { FONTS } from '../../scripts/text-chromium.mjs';

const PATHS = ['Sans', 'Devanagari', 'CJK', 'Emoji'].map((name) => FONTS.find(([each]) => each === name)[1]);

const TEXTS = {
  Latin: ['Measure', 'The quick brown fox jumps over the lazy dog.', 'office waffle affix', 'AVATAR Type. We Yo To', 'naïve café', 'https://example.org/a?b=c'],
  Arabic: ['مرحبا', 'مرحبا بالعالم', 'كِتَاب', 'لا إله', 'نعم، 123', '١٢٣ (مرحبا)'],
  Hebrew: ['שלום עולם', 'עִבְרִית'],
  Devanagari: ['नमस्ते दुनिया', 'क्षत्रिय', 'हिन्दी भाषा।'],
  CJK: ['日本語のテスト', '「引用」、（注）', '중국어 한국어', '東京・大阪'],
  Emoji: ['🎉', '👋🏽', '👨‍👩‍👧‍👦', '❤️', '❤', '🇺🇸'],
};

/** How Chromium is asked. The first way turns off what depends on the screen or on more than one word. */
const WAYS = [
  { name: 'geometricPrecision, CJK trimming off', css: 'text-rendering:geometricPrecision;text-spacing-trim:space-all', kerning: 1, whole: true },
  { name: 'the same without kerning', css: 'text-rendering:geometricPrecision;text-spacing-trim:space-all;font-kerning:none', kerning: 0, whole: true },
  { name: 'words of HarfBuzz against whole texts', css: 'text-rendering:geometricPrecision;text-spacing-trim:space-all', kerning: 1, whole: false },
  { name: 'words with letter-spacing: 1.3px', css: 'text-rendering:geometricPrecision;text-spacing-trim:space-all;letter-spacing:1.3px', kerning: 1, spacing: 1300, whole: false },
  { name: 'the initial values', css: '', kerning: 1, whole: true },
];
const SIZES = [13, 16, 29.5];
/** What the shaper has to be right about: 1/64 px of Chromium, and half a thousandth of ours for each word. */
const TOLERANCE = 0.02;

function ask(texts, ways, sizes) {
  const span = document.createElement('span');
  span.style.whiteSpace = 'pre';
  document.body.append(span);
  return ways.map(({ css }) => sizes.map((size) => texts.map((text) => {
    span.style.cssText = `${css};white-space:pre;font:${size}px F0,F1,F2,F3`;
    // `font` resets the kerning.
    span.style.cssText += `;${css}`;
    span.textContent = text;
    return span.getBoundingClientRect().width;
  })));
}

function askChromium(executable, texts, dir) {
  const file = path.join(dir, 'page.html');
  const faces = PATHS.map((font, i) => `@font-face { font-family: F${i}; src: url("${pathToFileURL(font).href}") }`).join('\n');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${faces}</style><body><script>${ask}
Promise.all(${JSON.stringify(PATHS.map((_, i) => `16px F${i}`))}.map((font) => document.fonts.load(font))).then(() => {
  const answer = JSON.stringify(ask(${JSON.stringify(texts)}, ${JSON.stringify(WAYS)}, ${JSON.stringify(SIZES)}));
  document.body.textContent = 'answers:' + answer + ':end';
});</script>`);
  const html = execFileSync(executable, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
    `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(file).href],
  { encoding: 'utf8', timeout: 55_000, stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(html.match(/answers:(\[.*\]):end/)[1]);
}

function compare(executable, run, dir) {
  const texts = Object.entries(TEXTS).flatMap(([script, each]) => each.map((text) => ({ script, text })));
  const answers = askChromium(executable, texts.map(({ text }) => text), dir);
  for (const [w, { name, kerning, spacing = 0, whole }] of WAYS.entries()) {
    const lines = SIZES.flatMap((size) => texts.map(({ text }) => `${size * 1000}\t${kerning}\t${spacing}\t${text}`));
    const found = run(lines).map((line) => Number(line.split(' ')[whole ? 0 : 1]) / 1000);
    const differences = SIZES.flatMap((size, s) => texts.map(({ script, text }, t) => {
      const expected = answers[w][s][t];
      return { script, text, size, expected, found: found[s * texts.length + t] };
    }));
    const wrong = differences.filter((each) => Math.abs(each.found - each.expected) > TOLERANCE);
    console.log(`\n${name}: ${differences.length - wrong.length} of ${differences.length} widths within ${TOLERANCE} px`);
    for (const { script, text, size, expected, found: ours } of wrong) {
      console.log(`  ${script} ${JSON.stringify(text)} at ${size}px: Chromium ${expected.toFixed(3)}, HarfBuzz ${ours.toFixed(3)}, ${(ours - expected).toFixed(3)}`);
    }
  }
}

function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (first === undefined || rest.length > 0) {
    console.error('Usage: node spikes/text-shaping/compare.mjs CHROMIUM | --measure');
    process.exit(2);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'text-shaping-'));
  try {
    const program = path.join(dir, 'text-shaping');
    execFileSync('blood', ['build', 'breact.text_shaping.main', '-o', program, '--release'], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const run = (lines) => execFileSync(program, { input: [PATHS.join('\t'), ...lines].join('\n'), encoding: 'utf8' }).trim().split('\n');
    if (first === '--measure') console.log(`load ${os.loadavg()[0].toFixed(1)} on ${os.cpus().length} cores\n${run(['measure']).join('\n')}`);
    else compare(first, run, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main();
