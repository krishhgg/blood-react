#!/usr/bin/env node
/**
 * Runs the apps of steps.mjs in Chromium with real Tailwind, does the steps of a user with real mouse and key events, and
 * writes down what is where after each of them. `scripts/compare-app.mjs` compares that with our own host.
 *
 *   node pkg/app_check/web/record.mjs CHROMIUM
 *
 * Install packages/tailwind, core and cli first.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { openPage } from '../../../packages/tailwind/test/browser.mjs';
import { testFont } from './font.mjs';
import { readPng, writePng } from './png.mjs';
import { APPS } from './steps.mjs';

const REPO = join(import.meta.dirname, '../../..');
const { build } = createRequire(join(REPO, 'packages/cli/package.json'))('esbuild');
const tailwind = join(REPO, 'packages/tailwind/node_modules/tailwindcss');
const { compile } = await import(join(tailwind, 'dist/lib.mjs'));

async function pageOf(app) {
  const { outputFiles, metafile } = await build({
    entryPoints: [join(REPO, app)], bundle: true, write: false, metafile: true, absWorkingDir: REPO, format: 'iife', jsx: 'automatic', tsconfigRaw: {},
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: {
      '@blood-react/core': join(import.meta.dirname, 'elements.mjs'),
      ...Object.fromEntries(['react', 'react-reconciler'].map(name => [name, join(REPO, 'packages/core/node_modules', name)])),
    },
  });
  // Every word of the source can be a class. Tailwind ignores the others.
  const words = Object.keys(metafile.inputs).filter(file => file.startsWith('demos/')).flatMap(file => fs.readFileSync(join(REPO, file), 'utf8').split(/["'`\s]+/));
  const { build: cssOf } = await compile('@import "tailwindcss";', { loadStylesheet: async () => ({ path: '', base: '', content: fs.readFileSync(join(tailwind, 'index.css'), 'utf8') }) });
  return { script: outputFiles[0].text, css: cssOf([...words, 'overflow-y-auto', 'h-full', 'font-sans', 'leading-normal']) };
}

const own = font => `
@font-face { font-family: Test; src: url(data:font/ttf;base64,${Buffer.from(font).toString('base64')}) }
* { font-family: Test !important; font-synthesis: none !important; scrollbar-width: none; caret-color: transparent; outline: none !important }
html, body { height: 100%; margin: 0 }`;

/** Runs in the page. All elements and texts in the order of the tree. Lengths are in 1/1000 px. */
function look() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colorOf = css => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = css;
    canvas.fillRect(0, 0, 1, 1);
    return [...canvas.getImageData(0, 0, 1, 1).data];
  };
  const milli = ({ x, y, width, height }) => [x, y, width, height].map(length => Math.round(length * 1000));
  const nodes = [];
  /** Letters of the test font are half as wide as their size. */
  const textRectOf = (field, style) => {
    const rect = field.getBoundingClientRect();
    const side = name => parseFloat(style[`border${name}Width`]) + parseFloat(style[`padding${name}`]);
    const width = Math.min((field.value || field.placeholder).length * parseFloat(style.fontSize) / 2, rect.width - side('Left') - side('Right'));
    return { x: rect.x + side('Left'), y: rect.y + side('Top'), width, height: rect.height - side('Top') - side('Bottom') };
  };
  const visit = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(node.parentElement);
      nodes.push({ text: node.data, rect: milli(range.getBoundingClientRect()), color: colorOf(style.color), size: parseFloat(style.fontSize), weight: Number(style.fontWeight) });
      return;
    }
    const style = getComputedStyle(node);
    nodes.push({
      kind: node.localName, rect: milli(node.getBoundingClientRect()), fill: colorOf(style.backgroundColor), radius: parseFloat(style.borderTopLeftRadius),
      border: ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(style[`border${side}Width`])), border_color: colorOf(style.borderTopColor),
      ...(node.localName === 'input' ? { value: node.value, placeholder: node.placeholder, text_rect: milli(textRectOf(node, style)) } : {}),
      ...(node === document.activeElement ? { has_focus: true } : {}),
      ...(style.overflowY === 'auto' ? { scrolls: true } : {}),
      ...(node.scrollTop > 0 ? { scrolled: node.scrollTop } : {}),
    });
    node.childNodes.forEach(visit);
  };
  visit(document.getElementById('root'));
  return nodes;
}

/** Runs in the page: the middle of the element with this label or text, on whole px. */
function placeOf(name) {
  const all = [...document.querySelectorAll('button, input, [aria-label]')];
  const found = all.find(each => each.getAttribute('aria-label') === name) ?? all.find(each => each.textContent === name);
  if (!found) throw new Error(`nothing is called ${name}`);
  const { x, y, width, height } = found.getBoundingClientRect();
  return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

const executable = process.argv[2];
if (!executable) throw new Error('usage: node pkg/app_check/web/record.mjs CHROMIUM');
const browser = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();

async function recordApp({ entry, record: file, size, steps, pictures }) {
  const profile = fs.mkdtempSync(join(os.tmpdir(), 'app-chromium-'));
  const page = await openPage(executable, profile, ['--disable-lcd-text']);
  try {
    const { send, evaluate } = page;
    let [width, height] = size;
    const resize = () => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await resize();
    const { script, css } = await pageOf(entry);
    await evaluate(`document.open(); document.write('<!doctype html><title></title><body></body>'); document.close();
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css + own(testFont()))};
      document.body.innerHTML = '<div id="root" class="h-full font-sans leading-normal"></div>'; document.compatMode`).then(mode => { if (mode !== 'CSS1Compat') throw new Error(`the page is in ${mode}`); });
    await send('Runtime.evaluate', { expression: `document.fonts.load('16px Test').then(fonts => { if (fonts.length !== 1) throw new Error('the font is missing'); })`, awaitPromise: true });
    await evaluate(script);

    let at = [0, 0];
    const mouse = (type, more = {}) => send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], ...more });
    const left = { button: 'left', clickCount: 1 };
    const key = async (name, code, text) => {
      const event = { key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) };
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const does = {
      point: async name => { at = name === null ? [1, 1] : await evaluate(`(${placeOf})(${JSON.stringify(name)})`); await mouse('mouseMoved'); return at; },
      press: () => mouse('mousePressed', left),
      release: () => mouse('mouseReleased', left),
      type: text => send('Input.insertText', { text }),
      enter: () => key('Enter', 13, '\r'),
      tab: () => key('Tab', 9),
      backspace: () => key('Backspace', 8),
      wheel: deltaY => mouse('mouseWheel', { deltaX: 0, deltaY }),
      resize: async size => { [width, height] = size; await resize(); },
    };
    const settle = () => send('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
    const record = [];
    for (const { name, actions } of steps) {
      const done = [];
      for (const [action, value] of actions) {
        const place = await does[action](value);
        await settle();
        done.push(action === 'point' ? ['point', place] : [action, ...(value === undefined ? [] : [value])]);
      }
      const title = await evaluate('document.title');
      if (title) throw new Error(title);
      const picture = pictures[name];
      if (picture) fs.writeFileSync(join(import.meta.dirname, '..', picture), writePng(readPng(Buffer.from((await send('Page.captureScreenshot')).data, 'base64'))));
      record.push({ name, actions: done, nodes: await evaluate(`(${look})()`) });
    }
    const lines = record.map(({ name, actions, nodes }) => `    {"name": ${JSON.stringify(name)}, "actions": ${JSON.stringify(actions)}, "nodes": [\n${nodes.map(node => `      ${JSON.stringify(node)}`).join(',\n')}\n    ]}`);
    fs.writeFileSync(join(import.meta.dirname, '..', file), `{\n  "browser": ${JSON.stringify(browser)},\n  "size": ${JSON.stringify(size)},\n  "steps": [\n${lines.join(',\n')}\n  ]\n}\n`);
    console.log(`ok: recorded ${record.length} steps of ${entry} from ${browser}`);
  } finally {
    await page.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

for (const app of APPS) await recordApp(app);
