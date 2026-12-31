// Runs an app in Chromium with real Tailwind, and does what a user does with real mouse and key events.
// Install packages/tailwind, core and cli first.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { openPage } from '../../../packages/tailwind/test/browser.mjs';
import { testFont } from './font.mjs';
import { readPng } from './png.mjs';
import { keyOf } from './steps.mjs';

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

const FONT = `
@font-face { font-family: Test; src: url(data:font/ttf;base64,${Buffer.from(testFont()).toString('base64')}) }
* { font-family: Test !important; font-synthesis: none !important }`;

/** The host draws no outline, and its caret and scroll bars are its own. */
const OWN = `
* { scrollbar-width: none; caret-color: transparent; outline: none !important }
html, body { height: 100%; margin: 0 }`;

/** Runs in the page. All elements and texts in the order of the tree, each with the index of its parent. Lengths are in 1/1000 px. */
function look(hasTestFont) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colorOf = css => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = css;
    canvas.fillRect(0, 0, 1, 1);
    return [...canvas.getImageData(0, 0, 1, 1).data];
  };
  const isField = ({ localName }) => localName === 'input' || localName === 'textarea';
  const milli = ({ x, y, width, height }) => [x, y, width, height].map(length => Math.round(length * 1000));
  const nodes = [];
  /** Where a field can have letters. Those of the test font are half as wide as their size. */
  const textRectOf = (field, style) => {
    const rect = field.getBoundingClientRect();
    const side = name => parseFloat(style[`border${name}Width`]) + parseFloat(style[`padding${name}`]);
    const room = rect.width - side('Left') - side('Right');
    const width = hasTestFont ? Math.min((field.value || field.placeholder).length * parseFloat(style.fontSize) / 2, room) : room;
    return { x: rect.x + side('Left'), y: rect.y + side('Top'), width, height: rect.height - side('Top') - side('Bottom') };
  };
  const visit = (node, parent) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(node.parentElement);
      nodes.push({ parent, text: node.data, rect: milli(range.getBoundingClientRect()), color: colorOf(style.color), size: parseFloat(style.fontSize), weight: Number(style.fontWeight) });
      return;
    }
    const style = getComputedStyle(node);
    const at = nodes.length;
    nodes.push({
      parent, kind: node.localName, rect: milli(node.getBoundingClientRect()), fill: colorOf(style.backgroundColor), radius: parseFloat(style.borderTopLeftRadius),
      border: ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(style[`border${side}Width`])), border_color: colorOf(style.borderTopColor),
      ...(isField(node) ? { value: node.value, selection: [node.selectionStart, node.selectionEnd], placeholder: node.placeholder, text_rect: milli(textRectOf(node, style)) } : {}),
      ...(node === document.activeElement ? { has_focus: true } : {}),
      ...(style.overflowY === 'auto' ? { scrolls: true } : {}),
      ...(node.scrollTop > 0 ? { scrolled: node.scrollTop } : {}),
    });
    node.childNodes.forEach(child => { visit(child, at); });
  };
  visit(document.getElementById('root'), null);
  return nodes;
}

/** Runs in the page: the middle of the element with this label or text, on whole px. */
function placeOf(name) {
  const all = [...document.querySelectorAll('button, input, textarea, [aria-label]')];
  const found = all.find(each => each.getAttribute('aria-label') === name) ?? all.find(each => each.textContent === name);
  if (!found) throw new Error(`nothing is called ${name}`);
  const { x, y, width, height } = found.getBoundingClientRect();
  return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

/** Runs in the page: where a letter of a field begins, in columns of the test font and in lines. */
function placeInField(name, column, line = 0) {
  const field = document.getElementById(name);
  const { x, y } = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  const px = property => parseFloat(style[property]);
  const height = field.localName === 'input' ? field.clientHeight : px('lineHeight');
  return [Math.round(x + field.clientLeft + px('paddingLeft') - field.scrollLeft + column * px('fontSize') / 2), Math.round(y + field.clientTop - field.scrollTop + (line + 0.5) * height)];
}

/**
 * Runs an app and does the steps of a user. After each step it calls `use` with the name, the actions with the places
 * of the pointer, the nodes, what the app wrote to the console, whether an input
 * method composes, and a function that gives the px. Without `hasTestFont` the texts have the font of the
 * system, and `scale` is px for each CSS px.
 */
export async function runInChromium(executable, { entry, size, steps, scale = 1, hasTestFont = true }, use) {
  const profile = fs.mkdtempSync(join(os.tmpdir(), 'app-chromium-'));
  const page = await openPage(executable, profile, [
    '--disable-lcd-text', '--force-color-profile=srgb', `--force-device-scale-factor=${scale}`,
  ]);
  try {
    const { send, evaluate } = page;
    let [width, height] = size;
    const resize = () => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await resize();
    const { script, css } = await pageOf(entry);
    await evaluate(`document.open(); document.write('<!doctype html><title></title><body></body>'); document.close();
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css + OWN + (hasTestFont ? FONT : ''))};
      document.body.innerHTML = '<div id="root" class="h-full font-sans leading-normal"></div>'; document.compatMode`).then(mode => { if (mode !== 'CSS1Compat') throw new Error(`the page is in ${mode}`); });
    if (hasTestFont) await send('Runtime.evaluate', { expression: `document.fonts.load('16px Test').then(fonts => { if (fonts.length !== 1) throw new Error('the font is missing'); })`, awaitPromise: true });
    await evaluate(`addEventListener('keyup', event => { globalThis.isComposing = event.isComposing; }, true);
      globalThis.written = []; console.log = (...words) => { written.push(words.join(' ')); }`);
    await evaluate(script);

    let at = [0, 0];
    let isDown = false;
    const mouse = (type, more = {}) => send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], buttons: isDown ? 1 : 0, ...more });
    const move = async (place) => {
      at = place;
      await mouse('mouseMoved', isDown ? { button: 'left' } : {});
      return ['point', ...at];
    };
    const button = (type, clickCount = 1) => {
      isDown = type === 'mousePressed';
      return mouse(type, { button: 'left', clickCount });
    };
    /** `does` is what the system makes of the key. */
    const press = async ({ key, code, mods, windowsCode, text, command }, does) => {
      const event = { key, code, windowsVirtualKeyCode: windowsCode, modifiers: (mods & 1 ? 8 : 0) | (mods & 4 ? 1 : 0) | (mods & 8 ? 4 : 0) };
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text ? { text } : {}), ...(command ? { commands: [command] } : {}) });
      await does?.();
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const wordsOf = ({ key, code, mods }, meaning) => ['key', key, code, mods, ...meaning.split(/ (.*)/s).filter(word => word !== '')];
    const does = {
      point: async name => move(name === null ? [1, 1] : await evaluate(`(${placeOf})(${JSON.stringify(name)})`)),
      at: async place => move(await evaluate(`(${placeInField})(...${JSON.stringify(place)})`)),
      press: clicks => button('mousePressed', clicks),
      release: clicks => button('mouseReleased', clicks),
      type: text => send('Input.insertText', { text }),
      key: async name => {
        const key = keyOf(name);
        await press(key);
        return wordsOf(key, key.meaning);
      },
      compose: ([text, selectionStart, selectionEnd]) => send('Input.imeSetComposition', { text, selectionStart, selectionEnd }),
      // The input method uses the key and gives the text. 229 is what Chromium sees then.
      confirm: async text => {
        const key = { ...keyOf('Enter'), windowsCode: 229, text: undefined };
        await press(key, () => send('Input.insertText', { text }));
        return wordsOf(key, `insert ${text}`);
      },
      wheel: deltaY => mouse('mouseWheel', { deltaX: 0, deltaY }),
      resize: async size => { [width, height] = size; await resize(); },
    };
    const settle = () => send('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
    for (const { name, actions } of steps) {
      const done = [];
      for (const [action, value, hurry] of actions) {
        const words = await does[action](value);
        if (!hurry) await settle();
        const [first, ...rest] = Array.isArray(words) ? words : [action, ...(value === undefined ? [] : [value].flat())];
        done.push([hurry ? `+${first}` : first, ...rest]);
      }
      const title = await evaluate('document.title');
      if (title) throw new Error(title);
      const takePicture = async () => readPng(Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      // `compositionend` does not come when a script ends the composition, but each key tells. The app has nothing for keys that go up.
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F13', code: 'F13', windowsVirtualKeyCode: 124 });
      await use({ name, actions: done, nodes: await evaluate(`(${look})(${hasTestFont})`), written: await evaluate('written.splice(0)'), isComposing: await evaluate('isComposing'), takePicture });
    }
  } finally {
    await page.close();
    // Helpers of Chromium can still write for a moment.
    await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
