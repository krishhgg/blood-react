#!/usr/bin/env node
/**
 * Compares `pkg/coretext` with Chrome on this Mac: how wide and how high texts are with its installed fonts, and the
 * pixels of single words.
 *
 *   node scripts/compare-coretext.mjs CHROME [--record]
 *
 * It needs `blood` on PATH. Chrome runs without a window and with a profile of its own.
 * It ends with 1 if something differs that is not in `scripts/known-differences/coretext.json`, or differs in another way. With
 * --record, what differs now becomes that list.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { judge, readArguments } from './known-differences.mjs';
import { readPng } from './png.mjs';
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
  // Also a space and digits have the room of a picture there.
  for (const size of [12, 14, 16, 20, 29.5, 48]) {
    for (const text of ['🎉 👋🏽', '1 #', '🎉 2 ❤️']) found.push({ way: 'the emoji font alone', families: '"Apple Color Emoji"', size, text });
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

/** The size of the box of each drawn word, in CSS px. */
const [WIDTH, HEIGHT] = [260, 80];

function drawings() {
  const colors = [[0x000000, 0xffffff], [0xffffff, 0x000000], [0x6b7280, 0xffffff], [0xffffff, 0x2563eb], [0xdc2626, 0xfef2f2], [0x94a3b8, 0x0f172a]];
  const found = [];
  for (const families of [SANS, MONO, 'sans-serif', 'serif', 'Avenir Next']) {
    for (const [size, weight] of [[12, 400], [14, 500], [16, 400], [16, 700], [36, 800]]) {
      for (const text of ['Hamburgefonstiv', 'AVATAR,Type.0123']) {
        for (const [color, ground] of colors) found.push({ way: 'letters', families, size, weight, text, color, ground, isPlain: 0 });
        found.push({ way: 'plain letters', families, size, weight, text, color: 0x111827, ground: 0xffffff, isPlain: 1 });
      }
    }
  }
  for (const size of [24, 32, 48]) {
    for (const text of ['🎉', '👋🏽', '👨‍👩‍👧‍👦', '🇺🇸']) found.push({ way: 'emoji', families: SANS, size, weight: 400, text, color: 0, ground: 0xffffff, isPlain: 0 });
  }
  return found;
}

/** Finds the words with px that are more than 2 of 255 away from Chrome in any channel. */
function comparePixels(chrome, program, dir, scale, differences) {
  const asked = drawings();
  const css = (color) => `#${color.toString(16).padStart(6, '0')}`;
  const boxes = asked.map((each, i) => `<div style='left:${(i % 5) * WIDTH}px;top:${Math.floor(i / 5) * HEIGHT}px;font:${each.weight} ${each.size}px ${each.families};color:${css(each.color)};background:${css(each.ground)};${each.isPlain ? '-webkit-font-smoothing:antialiased' : ''}'>${each.text}</div>`);
  const [page, picture] = [path.join(dir, 'pixels.html'), path.join(dir, `pixels-${scale}.png`)];
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>body{margin:0}div{position:absolute;box-sizing:border-box;width:${WIDTH}px;height:${HEIGHT}px;padding-left:10px;overflow:hidden;white-space:pre}</style>${boxes.join('')}`);
  execFileSync(chrome, ['--headless', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`, `--force-device-scale-factor=${scale}`,
    `--window-size=${5 * WIDTH},${Math.ceil(asked.length / 5) * HEIGHT}`, `--screenshot=${picture}`, pathToFileURL(page).href], { timeout: 55_000, stdio: 'ignore' });
  const theirs = readPng(fs.readFileSync(picture));
  const [width, height] = [WIDTH * scale, HEIGHT * scale];
  const input = asked.map((each) => [each.families, each.size * 1000, 0, each.weight, each.text, scale * 1000, each.color, each.ground, each.isPlain, width, height].join('\t'));
  const ours = execFileSync(program, { input: input.join('\n'), maxBuffer: 1 << 29 });
  if (ours.length !== asked.length * width * height * 4) throw new Error(`${ours.length} bytes of pictures`);
  /** How many px differ, the largest step, and the px of ink, if our picture is moved down by `shift`. */
  const compare = (i, shift) => {
    const ground = [asked[i].ground & 255, (asked[i].ground >> 8) & 255, asked[i].ground >> 16];
    let [count, most, ink] = [0, 0, 0];
    for (let y = 0; y < height; y++) {
      const from = y >= shift && y - shift < height ? (i * height + y - shift) * width * 4 : -1;
      const to = ((Math.floor(i / 5) * height + y) * theirs.width + (i % 5) * width) * theirs.size;
      for (let x = 0; x < width; x++) {
        let [step, isInk] = [0, false];
        for (let channel = 0; channel < 3; channel++) {
          const expected = theirs.pixels[to + x * theirs.size + 2 - channel];
          step = Math.max(step, Math.abs((from < 0 ? ground[channel] : ours[from + x * 4 + channel]) - expected));
          isInk ||= expected !== ground[channel];
        }
        if (isInk) ink++;
        if (step > 2) count++;
        most = Math.max(most, step);
      }
    }
    return { count, most, ink, shift };
  };
  for (const way of new Set(asked.map((each) => each.way))) {
    const found = [];
    for (const [i, each] of asked.entries()) {
      if (each.way !== way) continue;
      // An emoji makes its line higher.
      const far = way === 'emoji' ? 8 * scale : 0;
      let best = compare(i, 0);
      for (let shift = -far; shift <= far && best.count > 0; shift++) {
        const other = compare(i, shift);
        if (other.count < best.count) best = other;
      }
      found.push(best);
      if (best.count > 0) differences.set(`${way} at ${scale}x: ${JSON.stringify(each.text)} ${each.weight} ${each.size}px ${css(each.color)} on ${css(each.ground)} ${each.families}`, `${best.count} px, at most ${best.most}, moved by ${best.shift}`);
    }
    const sum = (pick) => found.reduce((total, each) => total + pick(each), 0);
    console.log(`${way} at ${scale}x: ${found.filter((each) => each.count === 0).length} of ${found.length} words have the pixels of Chrome, ${sum((each) => each.shift !== 0)} of all after moving them up or down; ${sum((each) => each.count)} of ${sum((each) => each.ink)} px differ, by at most ${Math.max(...found.map((each) => each.most))} of 255`);
  }
}

function main() {
  const { chrome, isRecording } = readArguments('compare-coretext', false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coretext-'));
  try {
    const program = path.join(dir, 'coretext-check');
    execFileSync('blood', ['build', 'breact.coretext_check.main', '-o', program], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const asked = cases();
    const answers = askChrome(chrome, asked, dir);
    const input = asked.map((each) => [each.families, Math.round(each.size * 1000), Math.round(each.spacing * 1000), each.weight, each.text].join('\t'));
    const found = execFileSync(program, { input: input.join('\n'), encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n');
    if (found.length !== asked.length) throw new Error(`${found.length} answers for ${asked.length} texts`);
    const differences = new Map();
    for (const way of new Set(asked.map((each) => each.way))) {
      let [all, same] = [0, 0];
      for (const [i, each] of asked.entries()) {
        if (each.way !== way) continue;
        const [width, height] = found[i].split(' ').map((number) => Number(number) / 1000);
        all++;
        const [is_width, is_height] = [Math.abs(width - answers[i][0]) <= TOLERANCE * each.text.split(/( )/).length, height === answers[i][1]];
        if (is_width && is_height) { same++; continue; }
        const { families, size, weight, spacing, text } = each;
        differences.set(`${way}: ${JSON.stringify(text)} ${weight} ${size}px ${spacing}px ${families}`, `${width} x ${height}, Chrome ${answers[i][0].toFixed(3)} x ${answers[i][1]}`);
      }
      console.log(`${way}: ${same} of ${all} texts have the width and height of Chrome`);
    }
    for (const scale of [1, 2]) comparePixels(chrome, program, dir, scale, differences);
    process.exitCode = judge('coretext', chrome, differences, isRecording);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main();
