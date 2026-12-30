#!/usr/bin/env node
/**
 * Compares the text fields of `pkg/view` with Chrome on this Mac, px for px: the text, the caret, the selection, what
 * is composed, the placeholder and the scrolling.
 *
 *   node scripts/compare-fields.mjs CHROME [DIR]
 *
 * It needs `blood` on PATH. Chrome runs without a window and with a profile of its own. With DIR, the pictures of the
 * fields that differ are written there, ours beside Chrome's.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { readPng } from './png.mjs';
import { REPO_ROOT } from './style-contract.mjs';

const [WIDTH, HEIGHT] = [240, 80];
const SANS = 'ui-sans-serif, system-ui, sans-serif';
const LONG = 'The quick brown fox jumps over the lazy dog';
const PLAIN = { families: SANS, size: 16, weight: 400, lineHeight: 24, align: 0, color: 0x0f172aff, ground: 0xffffffff, isArea: false,
  width: 200, height: 40, padding: [0, 0, 0, 0], isFocused: true, hasWindow: true, from: 0, to: 0, text: '', placeholder: '', composed: '' };

/** `from` and `to` are in the units of JavaScript. If there is no `to`, the caret is at the end. */
function cases() {
  const found = [];
  const add = (way, each) => found.push({ ...PLAIN, from: (each.text ?? '').length, to: each.from ?? (each.text ?? '').length, ...each, way });
  const styles = [{}, { size: 14, lineHeight: 20, height: 20 }, { size: 12, weight: 600, lineHeight: 16, height: 30 }, { size: 20, lineHeight: 28 }, { size: 30, lineHeight: 36, weight: 700 },
    { height: 14 }, { height: 24, padding: [5, 20, 5, 20] }, { color: 0xffffffff, ground: 0x2563ebff }, { align: 1 }, { align: 2 }, { families: 'Menlo', size: 13, lineHeight: 0 }, { families: 'Georgia', size: 18 }];
  for (const style of styles) {
    add('caret', { ...style, text: 'Hello gypsy' });
    add('caret', { ...style, text: 'Hello gypsy', from: 4 });
    add('caret', { ...style });
    add('selection', { ...style, text: 'Hello gypsy', from: 2, to: 8 });
    add('selection without the focus of the window', { ...style, text: 'Hello gypsy', from: 2, to: 8, hasWindow: false });
    add('field without the focus', { ...style, text: LONG, from: 2, to: 8, isFocused: false });
    add('scrolled to the end', { ...style, text: LONG });
    add('composition', { ...style, text: 'ab', composed: 'nihon' });
    add('composition', { ...style, text: LONG, composed: 'é' });
    add('placeholder', { ...style, placeholder: 'What is next?' });
  }
  for (const text of ['naïve déjà vu', 'a😀b', '日本語の文', 'مرحبا بالعالم', 'abc مرحبا def']) {
    add('other scripts', { text });
    add('other scripts', { text, from: 1, to: text.length - 1 });
  }
  const area = { isArea: true, height: 60, padding: [6, 8, 6, 8] };
  for (const style of [area, { ...area, size: 14, lineHeight: 20 }, { ...area, align: 2 }, { ...area, families: 'Menlo', size: 13, lineHeight: 0 }]) {
    add('text area', { ...style, text: 'one two\nthree', from: 5 });
    add('text area', { ...style, text: 'one two\nthree', from: 2, to: 11 });
    add('text area', { ...style, text: 'a\n\nb', from: 0, to: 4, lineHeight: 20, height: 68, padding: [4, 8, 4, 8] });
    add('text area', { ...style, text: 'one two three four five six seven', from: 4, to: 30 });
    add('text area', { ...style, text: 'one\n' });
    add('text area', { ...style, placeholder: 'What is next? Something longer than a line' });
  }
  // Chrome's page keeps a focus that it once had.
  return found.sort((a, b) => a.hasWindow - b.hasWindow);
}

const css = (color) => `#${color.toString(16).padStart(8, '0')}`;

/** Runs in Chrome. */
function show(each, style) {
  document.body.replaceChildren();
  const field = document.createElement(each.isArea ? 'textarea' : 'input');
  field.style.cssText = style;
  field.value = each.text;
  field.placeholder = each.placeholder;
  document.body.append(field);
  field.focus();
  field.setSelectionRange(Math.min(each.from, each.to), Math.max(each.from, each.to));
  if (!each.isFocused) field.blur();
}

/** The pictures of Chrome, over its debugging protocol. */
async function drawInChrome(executable, asked, scale, dir) {
  const chrome = spawn(executable, ['--headless', '--no-first-run', `--user-data-dir=${path.join(dir, `profile-${scale}`)}`, '--remote-debugging-port=0',
    `--force-device-scale-factor=${scale}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ended = new Promise((resolve) => chrome.on('exit', resolve));
  try {
    const port = await new Promise((resolve, reject) => {
      let said = '';
      chrome.stderr.on('data', (part) => {
        said += part;
        const found = said.match(/ws:\/\/[^:]+:(\d+)/);
        if (found) resolve(found[1]);
      });
      chrome.on('exit', () => reject(new Error(`Chrome ended: ${said}`)));
    });
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const waiting = new Map();
    let count = 0;
    socket.onmessage = ({ data }) => {
      const { id, error, result } = JSON.parse(data);
      if (!waiting.has(id)) return;
      const [resolve, reject] = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error.message)); else resolve(result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      waiting.set(++count, [resolve, reject]);
      socket.send(JSON.stringify({ id: count, method, params }));
    });
    const run = async (expression) => {
      const { exceptionDetails } = await send('Runtime.evaluate', { expression });
      if (exceptionDetails) throw new Error(exceptionDetails.exception.description);
    };
    await run(`document.head.innerHTML = '<style>body{margin:0;background:#fff}::placeholder{color:color-mix(in srgb,currentcolor 50%,transparent)}::-webkit-scrollbar{display:none}</style>'`);
    const pictures = [];
    for (const each of asked) {
      const style = `all:unset;position:absolute;left:10px;top:10px;box-sizing:border-box;width:${each.width}px;height:${each.height}px;padding:${each.padding.join('px ')}px;`
        + `font:${each.weight} ${each.size}px/${each.lineHeight === 0 ? 'normal' : `${each.lineHeight}px`} ${each.families};color:${css(each.color)};background:${css(each.ground)};`
        + `text-align:${['left', 'center', 'right'][each.align]};white-space:${each.isArea ? 'pre-wrap' : 'pre'};overflow-wrap:break-word`;
      if (each.hasWindow) await send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await run(`(${show})(${JSON.stringify(each)}, ${JSON.stringify(style)})`);
      if (each.composed) await send('Input.imeSetComposition', { text: each.composed, selectionStart: each.composed.length, selectionEnd: each.composed.length });
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT, scale: 1 } });
      pictures.push(readPng(Buffer.from(data, 'base64')));
    }
    return pictures;
  } finally {
    chrome.kill();
    await ended;
  }
}

function lineOf(each, scale) {
  const bytes = (units) => Buffer.byteLength(each.text.slice(0, units));
  const px = (length) => Math.round(length * 1000);
  return [scale * 1000, each.families, px(each.size), each.weight, px(each.lineHeight), each.align, each.color, each.ground, Number(each.isArea), px(each.width), px(each.height),
    ...each.padding.map(px), Number(each.isFocused), Number(each.hasWindow), bytes(each.from), bytes(each.to), each.text.replaceAll('\n', '↵'), each.placeholder, each.composed].join('\t');
}

/** How many px are more than 2 of 255 away from Chrome, if ours is moved down by `shift`, and the largest step. */
function compare(ours, theirs, scale, shift) {
  const [width, height] = [WIDTH * scale, HEIGHT * scale];
  let [count, most] = [0, 0];
  for (let y = Math.max(shift, 0); y < Math.min(height, height + shift); y++) {
    for (let x = 0; x < width; x++) {
      let step = 0;
      for (let channel = 0; channel < 3; channel++) {
        step = Math.max(step, Math.abs(ours[((y - shift) * width + x) * 4 + channel] - theirs.pixels[(y * width + x) * theirs.size + 2 - channel]));
      }
      if (step > 2) count++;
      most = Math.max(most, step);
    }
  }
  return { count, most, shift };
}

/** Both as one picture without colors that are not theirs, for eyes. */
function writePair(file, ours, theirs, scale) {
  const [width, height] = [WIDTH * scale, HEIGHT * scale];
  const pixels = Buffer.alloc(width * height * 2 * 3);
  for (let i = 0; i < width * height; i++) {
    for (let channel = 0; channel < 3; channel++) {
      pixels[i * 3 + channel] = ours[i * 4 + 2 - channel];
      pixels[(width * height + i) * 3 + channel] = theirs.pixels[i * theirs.size + channel];
    }
  }
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`P6 ${width} ${height * 2} 255\n`), pixels]));
}

async function main() {
  const [chrome, pairs, ...rest] = process.argv.slice(2);
  if (chrome === undefined || rest.length > 0) {
    console.error('Usage: node scripts/compare-fields.mjs CHROME [DIR]');
    process.exit(2);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fields-'));
  try {
    const program = path.join(dir, 'fields');
    execFileSync('blood', ['build', 'breact.coretext_check.main', '-o', program], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const asked = cases();
    const scales = [1, 2];
    const theirs = await Promise.all(scales.map((scale) => drawInChrome(chrome, asked, scale, dir)));
    const input = ['fields', ...scales.flatMap((scale) => asked.map((each) => lineOf(each, scale)))].join('\n');
    const all = execFileSync(program, { input, maxBuffer: 1 << 29, timeout: 55_000 });
    let [at, wrong] = [0, 0];
    for (const [i, scale] of scales.entries()) {
      const size = WIDTH * HEIGHT * 4 * scale * scale;
      const found = asked.map((each, k) => {
        const ours = all.subarray(at, at + size);
        at += size;
        let best = compare(ours, theirs[i][k], scale, 0);
        // At 2x, Chrome rounds the ascent to half CSS px, and we to whole ones.
        for (const shift of scale === 2 ? [-1, 1, -2, 2] : []) {
          const other = compare(ours, theirs[i][k], scale, shift);
          if (other.count < best.count) best = other;
        }
        if (pairs && best.count > 0) writePair(path.join(pairs, `${scale}x-${k}.ppm`), ours, theirs[i][k], scale);
        return best;
      });
      for (const way of new Set(asked.map((each) => each.way))) {
        const places = asked.keys().filter((k) => asked[k].way === way).toArray();
        const different = places.filter((k) => found[k].count > 0);
        console.log(`${way} at ${scale}x: ${places.length - different.length} of ${places.length} fields have the pixels of Chrome, ${places.filter((k) => found[k].shift !== 0).length} of all after moving them up or down`);
        for (const k of different) {
          const changed = Object.entries(asked[k]).filter(([name, value]) => name !== 'way' && JSON.stringify(value) !== JSON.stringify(PLAIN[name]));
          console.log(`  ${k}: ${found[k].count} px, at most ${found[k].most}, moved by ${found[k].shift}: ${JSON.stringify(Object.fromEntries(changed))}`);
        }
        wrong += different.length;
      }
    }
    if (at !== all.length) throw new Error(`${all.length} bytes of pictures instead of ${at}`);
    process.exitCode = wrong === 0 ? 0 : 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

await main();
