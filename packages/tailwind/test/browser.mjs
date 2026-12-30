/** Asks a headless Chromium for the computed styles of the cases, with real states and media. */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PSEUDO_CLASSES = new Set(['hover', 'focus', 'focus-visible', 'active', 'disabled', 'checked']);

/** Speaks the DevTools protocol over the pipes 3 and 4. */
export async function openPage(executable, profile, more = []) {
  const chromium = spawn(executable, [
    '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    // A mouse, so that (hover: hover) holds on a machine without one.
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', ...more,
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  const fail = error => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  const exited = new Promise(resolve => chromium.once('close', resolve));
  chromium.once('error', fail);
  exited.then(() => fail(new Error('Chromium stopped')));
  chromium.stdio[3].on('error', fail);
  let received = '';
  chromium.stdio[4].setEncoding('utf8').on('data', data => {
    const messages = (received + data).split('\0');
    received = messages.pop();
    for (const { id, error, result } of messages.map(text => JSON.parse(text))) {
      const caller = waiting.get(id);
      waiting.delete(id);
      if (error) caller?.reject(new Error(error.message));
      else caller?.resolve(result);
    }
  });
  let lastId = 0;
  let sessionId;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject });
    chromium.stdio[3].write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`);
  });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const close = () => (chromium.kill(), exited);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  return { send, evaluate, close };
}

/** Runs in the page. Each case is a box inside of `group/card` inside of `group`. */
function build(css, cases) {
  document.head.appendChild(document.createElement('style')).textContent = css;
  // Without boxes, getComputedStyle gives computed values and not sizes after layout.
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'display:none;line-height:normal';
  for (const { classes, states } of cases) {
    const outer = host.appendChild(document.createElement('div'));
    const inner = outer.appendChild(document.createElement('div'));
    const box = inner.appendChild(document.createElement('div'));
    outer.className = 'group';
    inner.className = 'group/card';
    box.className = classes.join(' ');
    for (const state of states) {
      const [, isGroup, kind, attribute, value, isCard] = /^(group-)?(?:(data-|aria-)\[([^=]+)(?:=(.*))?\]|[a-z-]+)(\/card)?$/.exec(state);
      if (kind) (isCard ? inner : isGroup ? outer : box).setAttribute(kind + attribute, value ?? '');
    }
  }
}

/** Runs in the page. Gives the properties of the chosen cases that differ from a box without classes, the last case. */
function read(properties, colors, chosen) {
  const host = document.body.lastChild;
  const probe = document.body.appendChild(document.createElement('div'));
  const srgb = new Map();
  const toSrgb = value => {
    if (!srgb.has(value)) {
      probe.style.color = `color(from ${value} srgb r g b / alpha)`;
      // The name of another color space goes in front, because its conversion is not exact.
      const [, space] = /^(?:color\()?([\w-]+)/.exec(value);
      srgb.set(value, (/^s?rgba?$/.test(space) ? '' : `${space}: `) + getComputedStyle(probe).color);
    }
    return srgb.get(value);
  };
  const UNITS = { number: '', px: 'px', percent: '%' };
  /** Chromium keeps 32 bits of a number. This is the shortest one with the same bits, so 12.346 and not 12.345999717712402. */
  const shortest = value => {
    if (Number.isInteger(value)) return value;
    let digits = 1;
    while (Math.fround(value.toPrecision(digits)) !== Math.fround(value)) digits++;
    return Number(value.toPrecision(digits));
  };
  const stylesOf = index => {
    const box = host.children[index].firstChild.firstChild;
    const style = getComputedStyle(box);
    const typed = box.computedStyleMap();
    return properties.map(css => {
      const text = style.getPropertyValue(css);
      if (colors.includes(css)) return toSrgb(text);
      // Only the text has 0px for the width of a hidden border. The widths are whole pixels.
      if (/^border-.*-width$/.test(css)) return text;
      // Of other numbers it has only six digits, and it says 0px for a min-width of auto.
      const value = typed.get(css === 'border-radius' && !text.includes(' ') ? 'border-top-left-radius' : css);
      if (value instanceof CSSKeywordValue) return value.value;
      if (!(value instanceof CSSUnitValue)) return text;
      if (UNITS[value.unit] === undefined) throw new Error(`${css} is in ${value.unit}`);
      return shortest(value.value) + UNITS[value.unit];
    });
  };
  const plain = stylesOf(host.children.length - 1);
  const answers = chosen.map(index => Object.fromEntries(
    stylesOf(index).flatMap((value, i) => value === plain[i] ? [] : [[properties[i], value]])));
  probe.remove();
  return { plain: Object.fromEntries(plain.map((value, i) => [properties[i], value])), answers };
}

/** Turns on the pseudo-classes of each case, on the box or on the group that they name. */
async function forceStates({ send }, cases) {
  await send('DOM.enable');
  await send('CSS.enable');
  const { root } = await send('DOM.getDocument', { depth: -1 });
  const body = root.children[0].children.find(node => node.nodeName === 'BODY');
  const outers = body.children.at(-1).children;
  await Promise.all(cases.flatMap(({ states }, i) => {
    const outer = outers[i];
    const inner = outer.children[0];
    const forced = new Map();
    for (const state of states) {
      const [, isGroup, name, isCard] = /^(group-)?(.*?)(\/card)?$/.exec(state);
      if (!PSEUDO_CLASSES.has(name)) continue;
      const { nodeId } = isCard ? inner : isGroup ? outer : inner.children[0];
      forced.set(nodeId, [...forced.get(nodeId) ?? [], name]);
    }
    return [...forced].map(([nodeId, forcedPseudoClasses]) => send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses }));
  }));
}

export async function askChromium(executable, css, cases, properties, colors) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tailwind-chromium-'));
  let page;
  try {
    page = await openPage(executable, profile);
    const all = [...cases, { classes: [], states: [] }];
    await page.evaluate(`(${build})(${JSON.stringify(css)}, ${JSON.stringify(all)})`);
    await forceStates(page, all);
    const windows = Map.groupBy(cases.keys(), i => `${cases[i].width} ${cases[i].dark}`);
    const answers = [];
    let plain;
    for (const chosen of windows.values()) {
      const { width, dark } = cases[chosen[0]];
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 600, deviceScaleFactor: 1, mobile: false });
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      const result = await page.evaluate(`(${read})(${JSON.stringify(properties)}, ${JSON.stringify(colors)}, ${JSON.stringify(chosen)})`);
      if (plain !== undefined && JSON.stringify(plain) !== JSON.stringify(result.plain)) throw new Error('a box without classes changed');
      plain = result.plain;
      chosen.forEach((index, i) => { answers[index] = result.answers[i]; });
    }
    return { plain, answers };
  } finally {
    await page?.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

export const versionOf = executable => execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
