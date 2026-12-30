#!/usr/bin/env node
/**
 * Compares `pkg/coretext` with Chrome on this Mac: how wide and how high texts are with its installed fonts.
 *
 *   node scripts/compare-coretext.mjs CHROME
 *
 * It needs `blood` on PATH. Chrome runs without a window and with a profile of its own.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './style-contract.mjs';

const SANS = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const LISTS = [SANS, MONO, 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif', 'sans-serif', 'serif', 'monospace',
  '"Helvetica Neue"', 'Avenir Next', 'Arial', 'Nowhere, HELVETICA', 'cursive', 'fantasy'];

const LATIN = ['Measure', 'The quick brown fox jumps over the lazy dog.', 'office waffle affix fjord', 'AVATAR Type. We Yo To',
  'naïve café e\u030b', 'https://example.org/a?b=c', '0123456789 1:30 → != <= #1', 'soft\u00adhyphen', '“Quotes” – and … more'];
const OTHER = ['مرحبا بالعالم', 'كِتَاب', 'نعم، 123', 'שלום עולם (א)', 'עִבְרִית', 'नमस्ते दुनिया', 'क्षत्रिय हिन्दी', '日本語のテスト', '東京・大阪',
  '중국어 한국어', 'Ελληνικά Кириллица', '🎉', 'a👋🏽b', '👨‍👩‍👧‍👦', '❤️', '❤', '🇺🇸 ok', '1️⃣'];

/** Chrome rounds each word up to 1/64 px. */
const TOLERANCE = 0.02;

function cases() {
  const found = [];
  for (const families of LISTS) {
    for (const size of [12, 14, 16, 20, 29.5, 48]) {
      for (const text of LATIN) found.push({ way: 'Latin', families, size, text });
    }
    for (const weight of [100, 300, 500, 600, 700, 800, 900]) {
      for (const text of LATIN) found.push({ way: 'weights', families, size: 18, weight, text });
    }
    for (const spacing of [-0.4, 1.3]) {
      for (const text of LATIN) found.push({ way: 'letter-spacing', families, size: 16, spacing, text });
    }
  }
  for (const families of [SANS, MONO, 'sans-serif']) {
    for (const size of [14, 16, 29.5]) {
      for (const text of OTHER) found.push({ way: 'other scripts and emoji', families, size, text });
    }
    for (const text of OTHER) found.push({ way: 'other scripts with letter-spacing', families, size: 16, spacing: 1.3, text });
  }
  return found.map((each) => ({ weight: 400, spacing: 0, ...each }));
}

function ask(asked) {
  const line = document.createElement('div');
  document.body.append(line);
  return asked.map(({ families, size, weight, spacing, text }) => {
    line.style.cssText = `width:max-content;white-space:pre;font:${weight} ${size}px ${families};letter-spacing:${spacing}px;text-spacing-trim:space-all`;
    // Each word on its own, because our words are shaped so. Chrome kerns some letters with a space.
    line.replaceChildren(...text.split(/( )/).map((word) => Object.assign(document.createElement('span'), { textContent: word })));
    for (const word of line.children) word.style.display = 'inline-block';
    return [[...line.children].reduce((sum, word) => sum + word.getBoundingClientRect().width, 0), line.getBoundingClientRect().height];
  });
}

function askChrome(executable, asked, dir) {
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><body><script>${ask}
const answer = JSON.stringify(ask(${JSON.stringify(asked)}));
document.body.textContent = 'answers:' + answer + ':end';</script>`);
  const html = execFileSync(executable, ['--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`,
    '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 55_000, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(html.match(/answers:(\[.*\]):end/)[1]);
}

function main() {
  const [chrome, ...rest] = process.argv.slice(2);
  if (chrome === undefined || rest.length > 0) {
    console.error('Usage: node scripts/compare-coretext.mjs CHROME');
    process.exit(2);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coretext-'));
  try {
    const program = path.join(dir, 'coretext-check');
    execFileSync('blood', ['build', 'breact.coretext_check.main', '-o', program], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const asked = cases();
    const answers = askChrome(chrome, asked, dir);
    const input = asked.map((each) => [each.families, Math.round(each.size * 1000), Math.round(each.spacing * 1000), each.weight, each.text].join('\t'));
    const found = execFileSync(program, { input: input.join('\n'), encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n');
    if (found.length !== asked.length) throw new Error(`${found.length} answers for ${asked.length} texts`);
    let wrong = 0;
    for (const way of new Set(asked.map((each) => each.way))) {
      const [all, bad] = [[], []];
      for (const [i, each] of asked.entries()) {
        if (each.way !== way) continue;
        const [width, height] = found[i].split(' ').map((number) => Number(number) / 1000);
        all.push(each);
        const [is_width, is_height] = [Math.abs(width - answers[i][0]) <= TOLERANCE * each.text.split(/( )/).length, height === answers[i][1]];
        if (!is_width || !is_height) bad.push({ ...each, width, height, expected: answers[i] });
      }
      console.log(`${way}: ${all.length - bad.length} of ${all.length} texts have the width and height of Chrome`);
      for (const { families, size, weight, spacing, text, width, height, expected } of bad) {
        console.log(`  ${JSON.stringify(text)} ${weight} ${size}px ${spacing}px ${families}: ${width} x ${height}, Chrome ${expected[0].toFixed(3)} x ${expected[1]}`);
      }
      wrong += bad.length;
    }
    process.exitCode = wrong === 0 ? 0 : 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main();
