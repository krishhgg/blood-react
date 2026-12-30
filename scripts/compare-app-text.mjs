#!/usr/bin/env node
/**
 * Compares demos/first-app in our own window with the same app in the Chrome of this Mac, px for px, with the fonts of
 * the Mac. React, the native host and the painter run as for a user, but the window stays hidden.
 *
 *   node scripts/compare-app-text.mjs CHROME [DIR] [--record]
 *
 * Build the app with demos/first-app/build.sh first. It needs `blood` on PATH. With DIR, the pictures of each step are
 * written there: ours, Chrome's, and what differs.
 * It ends with 1 if something differs that is not in `scripts/known-differences/app-text.json`, or differs in another way. With
 * --record, what differs now becomes that list.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openPage } from '../packages/tailwind/test/browser.mjs';
import { readPng, writePng } from '../pkg/app_check/web/png.mjs';
import { judge, readArguments } from './known-differences.mjs';
import { REPO_ROOT } from './style-contract.mjs';

const [WIDTH, HEIGHT] = [800, 600];
const SCALES = [1, 2];
const LONG = 'The quick brown fox jumps over the lazy dog, and the dog sleeps on. '.repeat(3).trim();

/** What a user does. A click names an element by its label or its text. */
const STEPS = [
  { name: 'the first picture', actions: [] },
  { name: 'counted to 3', actions: [['click', 'More'], ['click', 'More'], ['click', 'More']] },
  { name: 'counted below 0', actions: Array.from({ length: 16 }, () => ['click', 'Less']) },
  { name: 'the caret in the empty field', actions: [['click', 'New entry']] },
  { name: 'typed', actions: [['type', 'Café déjà vu, gypsy']] },
  // The protocol puts yellow behind it, which no input method does. The red in that is as in white.
  { name: 'typed with a composition', actions: [['compose', ' né']], channels: 1 },
  { name: 'selected', actions: [['type', ' né'], ['press', 'a']] },
  { name: 'typed emoji', actions: [['type', 'a 😀 b 👩‍👩‍👧 c']] },
  { name: 'typed Japanese', actions: [['press', 'a'], ['type', '日本語の文']] },
  { name: 'typed Arabic', actions: [['press', 'a'], ['type', 'abc مرحبا def']] },
  { name: 'typed more than fits', actions: [['press', 'a'], ['type', LONG]] },
  { name: 'added', actions: [['press', 'Enter'], ...['Café déjà vu, gypsy', 'a 😀 b 👩‍👩‍👧 c', '日本語の文', 'abc مرحبا def'].flatMap((text) => [['type', text], ['press', 'Enter']])] },
];

/** The keys that are pressed: for Chrome, and for ours the key code of the Mac, the modifiers and the text. */
const KEYS = {
  // Without a menu Chrome has to be told what the key does.
  a: [{ key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, commands: ['selectAll'] }, `0 ${0x100008} a`],
  Enter: [{ key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, '36 0 ↵'],
};

/** The app as a page, with real React and real Tailwind. */
async function pageOf() {
  const { build } = createRequire(path.join(REPO_ROOT, 'packages/cli/package.json'))('esbuild');
  const tailwind = path.join(REPO_ROOT, 'packages/tailwind/node_modules/tailwindcss');
  const { compile } = await import(path.join(tailwind, 'dist/lib.mjs'));
  const { outputFiles, metafile } = await build({
    entryPoints: [path.join(REPO_ROOT, 'demos/first-app/src/main.tsx')], bundle: true, write: false, metafile: true, absWorkingDir: REPO_ROOT, format: 'iife', jsx: 'automatic', tsconfigRaw: {},
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: {
      '@blood-react/core': path.join(REPO_ROOT, 'pkg/app_check/web/elements.mjs'),
      ...Object.fromEntries(['react', 'react-reconciler'].map((name) => [name, path.join(REPO_ROOT, 'packages/core/node_modules', name)])),
    },
  });
  // Every word of the source can be a class. Tailwind ignores the others.
  const words = Object.keys(metafile.inputs).filter((file) => file.startsWith('demos/')).flatMap((file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').split(/["'`\s]+/));
  const { build: cssOf } = await compile('@import "tailwindcss";', { loadStylesheet: async () => ({ path: '', base: '', content: fs.readFileSync(path.join(tailwind, 'index.css'), 'utf8') }) });
  return { script: outputFiles[0].text, css: `${cssOf([...words, 'overflow-y-auto', 'h-full', 'font-sans', 'leading-normal'])}\nhtml, body { height: 100%; margin: 0 } * { scrollbar-width: none; outline: none !important; caret-animation: manual }` };
}

/** Runs in the page: the middle of an element, on whole px. */
function placeOf(name) {
  const all = [...document.querySelectorAll('button, input, [aria-label]')];
  const found = all.find((each) => each.getAttribute('aria-label') === name) ?? all.find((each) => each.textContent === name);
  if (!found) throw new Error(`nothing is called ${name}`);
  const { x, y, width, height } = found.getBoundingClientRect();
  return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

/** Runs in the page: each text and field with the box around it. */
function textsOf() {
  const found = [];
  const add = (text, { x, y, width, height }) => found.push({ text, x, y, width, height });
  const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      add(node.data, range.getBoundingClientRect());
    } else if (node.localName === 'input') {
      // Without the round corners, which are no text.
      const { x, y, width, height } = node.getBoundingClientRect();
      add(`field: ${node.value || node.placeholder}`, { x: x + 12, y: y + 3, width: width - 24, height: height - 6 });
    }
  }
  return found;
}

/** The pictures and texts of Chrome after each step, and where it was clicked. */
async function askChrome(executable, dir, scale) {
  // Not with `Emulation`, which rounds to whole CSS px at 2x too. A real screen does not.
  // Partial raster would draw round corners a bit differently from run to run.
  const page = await openPage(executable, path.join(dir, `profile-${scale}`), [`--force-device-scale-factor=${scale}`, '--disable-partial-raster']);
  try {
    const { send, evaluate } = page;
    await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 0, mobile: false });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { script, css } = await pageOf();
    await evaluate(`document.open(); document.write('<!doctype html><title></title><body></body>'); document.close();
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css)};
      document.body.innerHTML = '<div id="root" class="h-full font-sans leading-normal"></div>'; 0`);
    await evaluate(script);
    const found = [];
    for (const { name, actions, channels = 3 } of STEPS) {
      const done = [];
      for (const [action, value] of actions) {
        if (action === 'click') {
          const [x, y] = await evaluate(`(${placeOf})(${JSON.stringify(value)})`);
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
          done.push(`click ${x} ${y}`);
        } else if (action === 'type') {
          await send('Input.insertText', { text: value });
          done.push(`type ${value}`);
        } else if (action === 'press') {
          const [event, ours] = KEYS[value];
          await send('Input.dispatchKeyEvent', { type: event.text ? 'keyDown' : 'rawKeyDown', ...event });
          await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
          done.push(`press ${ours}`);
        } else {
          await send('Input.imeSetComposition', { text: value, selectionStart: value.length, selectionEnd: value.length });
          done.push(`compose ${value.length} ${value}`);
        }
      }
      await send('Runtime.evaluate', { expression: 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))', awaitPromise: true });
      const title = await evaluate('document.title');
      if (title) throw new Error(title);
      const texts = await evaluate(`(${textsOf})()`);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      found.push({ name, channels, actions: done, texts, picture: readPng(Buffer.from(data, 'base64')) });
    }
    return found;
  } finally {
    await page.close();
  }
}

/** Ours after the same steps. */
async function askOurs(program, steps, scale) {
  const asked = Buffer.from([`size ${WIDTH} ${HEIGHT} ${scale}`, ...steps.flatMap(({ actions }) => [...actions, 'look'])].join('\n'));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(asked.length);
  const input = Buffer.concat([length, asked, fs.readFileSync(path.join(REPO_ROOT, 'demos/first-app/dist/app.js'))]);
  const running = promisify(execFile)(program, { encoding: 'buffer', maxBuffer: 1 << 29, timeout: 55_000 });
  running.child.stdin.end(input);
  const { stdout: out, stderr } = await running;
  if (stderr.length > 0) throw new Error(String(stderr));
  const found = [];
  for (let at = 0; at < out.length;) {
    const [width, height] = [out.readUInt32LE(at), out.readUInt32LE(at + 4)];
    const rgb = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) for (let channel = 0; channel < 3; channel++) rgb[i * 3 + channel] = out[at + 8 + i * 4 + 2 - channel];
    found.push({ width, height, rgb });
    at += 8 + width * height * 4;
  }
  return found;
}

/** How many px of a part are more than 2 of 255 away from Chrome, with ours moved by `right` and `down`. */
function compare(ours, theirs, { from, to }, right, down, channels, seen) {
  let [count, most] = [0, 0];
  for (let y = from[1]; y < to[1]; y++) {
    for (let x = from[0]; x < to[0]; x++) {
      const [u, v] = [x - right, y - down];
      if (u < 0 || v < 0 || u >= ours.width || v >= ours.height) continue;
      let step = 0;
      for (let channel = 0; channel < channels; channel++) step = Math.max(step, Math.abs(ours.rgb[(v * ours.width + u) * 3 + channel] - theirs.rgb[(y * theirs.width + x) * 3 + channel]));
      if (seen?.[y * theirs.width + x]) continue;
      if (seen) seen[y * theirs.width + x] = 1;
      if (step > 2) count++;
      most = Math.max(most, step);
    }
  }
  return { count, most, right, down };
}

/** Prints how much differs at each step, and adds each difference. */
function report(steps, all, scale, pictures, differences) {
  for (const [i, { name, texts, picture, channels }] of steps.entries()) {
    const ours = all[i];
    if (ours?.width !== picture.width || ours.height !== picture.height) throw new Error(`ours has ${ours?.width} x ${ours?.height} px and not ${picture.width} x ${picture.height}`);
    const seen = new Uint8Array(ours.width * ours.height);
    let same = 0;
    for (const [k, { text, x, y, width, height }] of texts.entries()) {
      const part = { from: [Math.max(Math.floor(x * scale) - 2, 0), Math.max(Math.floor(y * scale) - 2, 0)], to: [Math.min(Math.ceil((x + width) * scale) + 2, ours.width), Math.min(Math.ceil((y + height) * scale) + 2, ours.height)] };
      const found = compare(ours, picture, part, 0, 0, channels, seen);
      if (found.count === 0) { same++; continue; }
      let best = found;
      for (let down = -3; down <= 3; down++) for (let right = -3; right <= 3; right++) {
        const other = compare(ours, picture, part, right, down, channels);
        if (other.count < best.count) best = other;
      }
      differences.set(`${name} at ${scale}x, ${k}: ${text}`, `${found.count} px, at most ${found.most}. Moved by ${best.right}, ${best.down} it is ${best.count} px`);
    }
    const beside = compare(ours, picture, { from: [0, 0], to: [ours.width, ours.height] }, 0, 0, channels, seen);
    console.log(`${name} at ${scale}x: ${same} of ${texts.length} texts have the pixels of Chrome, ${beside.count} px beside them differ, at most ${beside.most}`);
    if (beside.count > 0) differences.set(`${name} at ${scale}x, beside the texts`, `${beside.count} px, at most ${beside.most}`);
    if (pictures) {
      const differing = Buffer.alloc(ours.rgb.length, 255);
      for (let at = 0; at < ours.rgb.length; at += 3) if ([0, 1, 2].slice(0, channels).some((channel) => Math.abs(ours.rgb[at + channel] - picture.rgb[at + channel]) > 2)) differing.fill(0, at + 1, at + 3);
      for (const [who, each] of [['ours', ours], ['chrome', picture], ['differing', { ...ours, rgb: differing }]]) fs.writeFileSync(path.join(pictures, `${scale}x-${i + 1}-${who}.png`), writePng(each));
    }
  }
  if (all.length !== steps.length) throw new Error(`${all.length} pictures for ${steps.length} steps`);
}

async function main() {
  const { chrome, dir: pictures, isRecording } = readArguments('compare-app-text', true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-text-'));
  try {
    const program = path.join(dir, 'app');
    const chromes = await Promise.all([
      ...SCALES.map((scale) => askChrome(chrome, dir, scale)),
      promisify(execFile)('blood', ['build', 'breact.coretext_app_check.main', '-o', program], { cwd: REPO_ROOT }),
    ]);
    const ours = await Promise.all(SCALES.map((scale, i) => askOurs(program, chromes[i], scale)));
    const differences = new Map();
    for (const [i, scale] of SCALES.entries()) report(chromes[i], ours[i], scale, pictures, differences);
    process.exitCode = judge('app-text', chrome, differences, isRecording);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

await main();
