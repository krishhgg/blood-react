/** Compares wire values with the computed styles of Chromium. */

import { loadContract } from '../../../scripts/style-contract.mjs';

const contract = loadContract();
const cssName = property => property.chromium ?? property.css;
export const PROPERTIES = contract.properties.map(cssName);
export const COLORS = contract.properties.filter(property => property.accepts.color_rgba8).map(cssName);

const ROOT_FONT_PX = 16;
/** The wire stops about here on both sides, and Chromium 16 times later. */
const LONGEST_PX = (2 ** 31 - 1) / 1000;
const INHERIT = contract.wide_keywords.inherit;
const INITIAL = contract.wide_keywords.initial;

const keywordOf = (property, number) => Object.entries(property.accepts.enum).find(([, value]) => value === number)?.[0];

/** What CSS would call the value: a keyword, `{ px }`, `{ percent }`, `{ number }`, `{ integer }`, `{ rgba }`, `{ srgb }` or `{ families }`. */
function fromWire(property, { kind, value }, plain) {
  switch (kind) {
    case 'milli_px': return { px: value / 1000 };
    case 'percent_milli': return { percent: value / 1000 };
    case 'float64': return { number: value };
    case 'int32': return property.css.startsWith('grid-template') ? `repeat(${value}, minmax(0px, 1fr))` : { integer: value };
    case 'color_rgba8': return { rgba: value };
    case 'string': return { families: value };
    default:
      // The parent has the values of a box without classes.
      if (value === INHERIT) return plain[cssName(property)];
      return value === INITIAL ? initialInChromium(property) : keywordOf(property, value);
  }
}

function initialInChromium(property) {
  const listed = contract.differences.find(entry => entry.css.includes(property.css) && entry.values.includes('initial'));
  if (listed) return listed.chromium.endsWith('px') ? { px: parseFloat(listed.chromium) } : fromChromium(property, listed.chromium);
  const [[kind, value]] = Object.entries(property.initial);
  return kind === 'enum' ? value : fromWire(property, { kind, value });
}

function fromChromium(property, text) {
  const color = /^(\S+: )?color\(srgb (\S+) (\S+) (\S+?)(?: \/ (\S+))?\)$/.exec(text);
  if (color) return { srgb: [color[2], color[3], color[4], color[5] ?? 1].map(channel => channel === 'none' ? 0 : Number(channel)), isConverted: color[1] !== undefined };
  if (property.accepts.string) return { families: text };
  const number = /^(-?[\d.]+(?:e[+-]\d+)?)(px|%)?$/.exec(text);
  if (!number) return property.css === 'letter-spacing' && text === 'normal' ? { px: 0 } : text;
  if (property.accepts.int32) return { integer: Number(number[1]) };
  return { [{ px: 'px', '%': 'percent' }[number[2]] ?? 'number']: Number(number[1]) };
}

/** The changes that CSS makes from what a rule says to the computed value. `fontPx` is the font size in Chromium. */
function compute(values, fontPx) {
  for (const [css, wholePx] of [['font-size', ROOT_FONT_PX], ['line-height', fontPx], ['letter-spacing', fontPx]]) {
    const { percent } = values[css];
    if (percent !== undefined) values[css] = { percent, wholePx };
  }
  if (values['line-height'].number !== undefined) values['line-height'] = { ...values['line-height'], isLineHeight: true };
  if (values['letter-spacing'] === 'normal') values['letter-spacing'] = { px: 0 };
  for (const css of ['border-color', 'background-color']) {
    if (values[css] === 'currentcolor') values[css] = values.color;
  }
  for (const css of PROPERTIES.filter(name => /^border-.*-width$/.test(name))) {
    const { px } = values[css];
    if (px < LONGEST_PX) values[css] = { px: px > 0 && px < 1 ? 1 : Math.floor(px) };
  }
  const { 'overflow-x': x, 'overflow-y': y } = values;
  const scrolls = value => value !== 'visible' && value !== 'clip';
  if (x === 'visible' && scrolls(y)) values['overflow-x'] = 'auto';
  if (y === 'visible' && scrolls(x)) values['overflow-y'] = 'auto';
  if (values.position === 'absolute' || values.position === 'fixed') {
    const outside = { 'inline-block': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid', inline: 'block' };
    values.display = outside[values.display] ?? values.display;
  }
  values.opacity = { number: Math.min(Math.max(values.opacity.number, 0), 1) };
}

const isBetween = (value, one, other) => (one < value && value < other) || (other < value && value < one);
const withoutNoise = value => Number(value.toPrecision(14));
/** Chromium keeps 32 bits of a number. They hold seven digits, so an answer with no more of them is exact. */
const isExact = (value, digits = 7) => Number(value?.toPrecision(digits)) === value;

/** The compiler rounds lengths to 0.001px and half a step away from zero. */
function isLength(px, found) {
  const answer = Math.fround(found);
  if (Math.abs(px) >= LONGEST_PX) return Math.abs(answer) >= Math.fround(LONGEST_PX) && Math.sign(answer) === Math.sign(px);
  const halfSteps = withoutNoise(Math.abs(found) * 2000);
  if (Number.isInteger(halfSteps)) return Math.round(px * 1000) === Math.sign(found) * Math.floor((halfSteps + 1) / 2);
  // The answer can come from each length that both round like this.
  return Math.fround(px - 0.0005) <= answer && answer <= Math.fround(px + 0.0005);
}

/** It cuts percentages to 0.001%. `stored` repeats the calculation of Chromium, and `source` is the percentage that gives the answer. */
function isPercent(percent, found, stored = Math.fround, source = found) {
  const answer = Math.fround(found);
  if (Math.abs(percent) >= LONGEST_PX) return Math.abs(answer) >= Math.abs(stored(percent)) && Math.sign(answer) === Math.sign(percent);
  const steps = withoutNoise(source * 1000);
  if (Number.isInteger(steps) && (source === found || isExact(steps))) return Math.round(percent * 1000) === steps;
  const next = Number((percent + 0.001 * Math.sign(percent || found)).toFixed(3));
  return answer === stored(percent) || isBetween(answer, stored(percent), stored(next));
}

/** Chromium keeps the number of a line height as a percentage, which takes a digit. */
function isNumber(number, found, isLineHeight) {
  if (isExact(found, isLineHeight ? 6 : 7)) return number === found;
  return Math.fround(isLineHeight ? Math.fround(number * 100) / 100 : number) === Math.fround(found);
}

/** `"serif"` is a font of that name, and `serif` is any serif font. */
const GENERIC = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math)$/i;
const decode = text => text.replace(/\\(?:([\da-f]{1,6})[ \t\n]?|([^]))/gi, (_, hex, character) => hex ? String.fromCodePoint(parseInt(hex, 16)) : character);
/** The names without escapes and in quotes, apart from the generic ones. Case does not count: Chromium can answer `Arial` for `ARIAL`. */
const familyNames = text => [...text.matchAll(/ *(?:"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)'|([^,]*))(?:,|$)/g)].map(([, double, single, bare]) =>
  GENERIC.test(bare) ? bare : JSON.stringify(decode(double ?? single ?? bare))).join().toLowerCase();

function isSame(expected, found) {
  if (typeof expected === 'string' || typeof found === 'string') return expected === found;
  const { px, percent, wholePx, number, isLineHeight } = expected;
  if (px !== undefined) return isLength(px, found.px);
  // Chromium keeps a letter spacing in percent as it is, and one in em as a length.
  if (percent !== undefined && found.percent !== undefined) return isPercent(percent, found.percent);
  if (wholePx === 0) return found.px === 0;
  if (percent !== undefined) return isPercent(percent, found.px, value => Math.fround(value / 100 * Math.fround(wholePx)), found.px / wholePx * 100);
  if (expected.integer !== undefined) return expected.integer === found.integer;
  if (number !== undefined) return isNumber(number, found.number, isLineHeight);
  if (expected.families !== undefined) return familyNames(expected.families) === familyNames(found.families);
  // The color of a box without classes.
  if (expected.srgb !== undefined) return expected.srgb.join() === found.srgb.join();
  return expected.rgba.every((channel, i) => {
    const rest = withoutNoise(Math.min(Math.max(found.srgb[i], 0), 1) * 255) - channel;
    // Chromium prints six digits. Its matrices for lab() are a little off: 156.487 where the definitions give 156.509.
    const lost = found.isConverted && i < 3 ? 0.025 : 0.00013;
    // Half a step is rounded up.
    return rest !== 0.5 && Math.abs(rest) <= 0.5 + lost;
  });
}

/** The properties that differ, by number. All 60 are compared, also those that no class sets. */
export function differences(values, answer, plain) {
  const plainValues = Object.fromEntries(contract.properties.map(property =>
    [cssName(property), fromChromium(property, plain[cssName(property)])]));
  plainValues['border-color'] = 'currentcolor';
  const expected = { ...plainValues };
  for (const property of contract.properties) {
    const value = values.get(property.id);
    if (value === undefined) continue;
    const css = fromWire(property, value, plainValues);
    expected[cssName(property)] = css === 'currentcolor' && property.css === 'color' ? plainValues.color : css;
  }
  compute(expected, parseFloat(answer['font-size'] ?? plain['font-size']));
  return contract.properties.flatMap(property => {
    const css = cssName(property);
    const text = answer[css] ?? plain[css];
    // Chromium writes flex-end as flow-end, also in `style/v1/chromium.json`.
    const found = fromChromium(property, property.accepts.enum?.['flex-end'] ? text.replace(/\bflow-(start|end)$/, 'flex-$1') : text);
    return isSame(expected[css], found) ? [] : [{ property: property.id, text: `${css}: ${JSON.stringify(expected[css])}, but Chromium says ${JSON.stringify(found)}` }];
  });
}
