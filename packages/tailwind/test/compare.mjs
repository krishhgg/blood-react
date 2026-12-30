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

/** What CSS would call the value: a keyword, `{ px }`, `{ percent }`, `{ number }`, `{ integer }`, `{ rgba }` or `{ families }`. */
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
  const color = /^color\(srgb (\S+) (\S+) (\S+?)(?: \/ (\S+))?\)$/.exec(text);
  if (color) return { rgba: [color[1], color[2], color[3], color[4] ?? 1].map(channel => channel === 'none' ? 0 : channel * 255) };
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
  // Chromium keeps this number as a percentage.
  const { number } = values['line-height'];
  if (number !== undefined) values['line-height'] = { number: Math.fround(number * 100) / 100 };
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

/**
 * The compiler rounds lengths to 0.001px and half a step away from zero, and Chromium to 32 bits.
 * Where the answer has at most half a step, it says which wire value is right. Otherwise its source can be any that both round so.
 */
function isLength(px, found) {
  const answer = Math.fround(found);
  if (answer === Math.fround(px)) return true;
  // The wire ends at about 2147483.
  if (Math.abs(px) >= LONGEST_PX) return found / px > 1;
  const halfSteps = Math.abs(Number((found * 2000).toPrecision(14)));
  if (Number.isInteger(halfSteps)) return Math.round(px * 1000) === Math.sign(found) * Math.floor((halfSteps + 1) / 2);
  const [low, high] = [px - 0.0005, px + 0.0005].map(Math.fround);
  return low <= answer && answer <= high;
}

/** The compiler cuts percentages to 0.001%. An answer on a step has started there. `stored` repeats the calculation of Chromium. */
function isPercent(percent, found, stored) {
  const answer = Math.fround(found);
  const step = Math.abs(percent) >= LONGEST_PX ? Infinity : 0.001;
  const next = Number((percent + step * Math.sign(percent || found)).toFixed(3));
  return answer === stored(percent) || isBetween(answer, stored(percent), stored(next));
}

/** `"serif"` is a font of that name, and `serif` is any serif font. */
const GENERIC = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math)$/i;
const decode = text => text.replace(/\\(?:([\da-f]{1,6})[ \t\n]?|([^]))/gi, (_, hex, character) => hex ? String.fromCodePoint(parseInt(hex, 16)) : character);
/** The names without escapes and in quotes, apart from the generic ones. Case does not count: Chromium can answer `Arial` for `ARIAL`. */
const familyNames = text => [...text.matchAll(/ *(?:"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)'|([^,]*))(?:,|$)/g)].map(([, double, single, bare]) =>
  GENERIC.test(bare) ? bare : JSON.stringify(decode(double ?? single ?? bare))).join().toLowerCase();

function isSame(expected, found) {
  if (typeof expected === 'string' || typeof found === 'string') return expected === found;
  const { px, percent, wholePx, number } = expected;
  if (px !== undefined) return isLength(px, found.px);
  // Chromium keeps a letter spacing in percent as it is, and one in em as a length.
  if (wholePx !== undefined && found.percent === undefined) return isPercent(percent, found.px, value => Math.fround(value / 100 * Math.fround(wholePx)));
  if (percent !== undefined) return isPercent(percent, found.percent, Math.fround);
  if (expected.integer !== undefined) return expected.integer === found.integer;
  if (number !== undefined) return Math.fround(number) === Math.fround(found.number);
  if (expected.families !== undefined) return familyNames(expected.families) === familyNames(found.families);
  // Its matrices for lab() are a little off: 156.487 where the definitions give 156.509. Alpha needs none, and half a step is rounded up.
  const [red, green, blue, alpha] = expected.rgba.map((channel, i) => Math.min(Math.max(found.rgba[i], 0), 255) - channel);
  return [red, green, blue].every(rest => Math.abs(rest) <= 0.525) && alpha > -0.5001 && alpha < 0.4999;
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
    // Chromium writes flex-end as flow-end, also in `style/v1/chromium.json`.
    const found = fromChromium(property, (answer[css] ?? plain[css]).replace(/\bflow-(start|end)$/, 'flex-$1'));
    return isSame(expected[css], found) ? [] : [{ property: property.id, text: `${css}: ${JSON.stringify(expected[css])}, but Chromium says ${JSON.stringify(found)}` }];
  });
}
