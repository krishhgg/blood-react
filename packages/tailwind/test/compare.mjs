/** Compares wire values with the computed styles of Chromium. */

import { loadContract } from '../../../scripts/style-contract.mjs';

const contract = loadContract();
const cssName = property => property.chromium ?? property.css;
export const PROPERTIES = contract.properties.map(cssName);
export const COLORS = contract.properties.filter(property => property.accepts.color_rgba8).map(cssName);

const ROOT_FONT_PX = 16;
/** The wire stops here, and Chromium 16 times later. */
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
  if (!number) return text;
  if (property.accepts.int32) return { integer: Number(number[1]) };
  return { [{ px: 'px', '%': 'percent' }[number[2]] ?? 'number']: Number(number[1]) };
}

/** The changes that CSS makes from what a rule says to the computed value. */
function compute(values) {
  const fontPx = values['font-size'].percent === undefined ? values['font-size'].px : values['font-size'].percent / 100 * ROOT_FONT_PX;
  values['font-size'] = { px: fontPx };
  for (const css of ['line-height', 'letter-spacing']) {
    const { percent, number } = values[css];
    const factor = percent === undefined ? number : percent / 100;
    if (factor !== undefined) values[css] = { px: factor * fontPx };
  }
  if (values['letter-spacing'].px === 0) values['letter-spacing'] = 'normal';
  for (const css of ['border-color', 'background-color']) {
    if (values[css] === 'currentcolor') values[css] = values.color;
  }
  for (const css of PROPERTIES.filter(name => /^border-.*-width$/.test(name))) {
    const { px } = values[css];
    values[css] = { px: px > 0 && px < 1 ? 1 : Math.floor(px) };
  }
  const { 'overflow-x': x, 'overflow-y': y } = values;
  const scrolls = value => value !== 'visible' && value !== 'clip';
  if (x === 'visible' && scrolls(y)) values['overflow-x'] = 'auto';
  if (y === 'visible' && scrolls(x)) values['overflow-y'] = 'auto';
  if (values.position === 'absolute' || values.position === 'fixed') {
    const outside = { 'inline-block': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid', inline: 'block' };
    values.display = outside[values.display] ?? values.display;
  }
  // Only the items of a flex or grid container keep it.
  for (const css of ['min-width', 'min-height']) if (values[css] === 'auto') values[css] = { px: 0 };
  values.opacity = { number: Math.min(Math.max(values.opacity.number, 0), 1) };
}

/** Chromium prints six digits, so half of the last one can be missing. */
const lostDigits = value => value === 0 ? 0 : 0.501 * 10 ** (Math.floor(Math.log10(Math.abs(value))) - 5);
const isNear = (a, b, step) => Math.abs(a - b) <= step + lostDigits(b);

/** Chromium leaves the quotes out where they change nothing. `"serif"` is a font of that name, and `serif` is any serif font. */
const GENERIC = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math)$/i;
const familyNames = text => [...text.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|([^,]*))\s*(?:,|$)/g)].map(([, double, single, bare]) =>
  GENERIC.test(bare) ? bare : JSON.stringify(double ?? single ?? bare)).join();

function isSame(expected, found) {
  if (typeof expected === 'string' || typeof found === 'string') return expected === found;
  if (expected.px === LONGEST_PX) return found.px >= LONGEST_PX;
  // The compiler rounds lengths to 0.001px and cuts percentages to 0.001%.
  if (expected.px !== undefined) return isNear(expected.px, found.px, 0.000501);
  if (expected.percent !== undefined) return isNear(expected.percent, found.percent, 0.001);
  if (expected.integer !== undefined) return expected.integer === found.integer;
  if (expected.number !== undefined) return isNear(expected.number, found.number, 0);
  if (expected.families !== undefined) return familyNames(expected.families) === familyNames(found.families);
  // Its matrices for lab() are a little off: 156.487 where the definitions give 156.509.
  return expected.rgba.every((channel, i) => Math.abs(Math.min(Math.max(found.rgba[i], 0), 255) - channel) <= 0.525);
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
  compute(expected);
  return contract.properties.flatMap(property => {
    const css = cssName(property);
    // Chromium writes flex-end as flow-end, also in `style/v1/chromium.json`.
    const found = fromChromium(property, (answer[css] ?? plain[css]).replace(/\bflow-(start|end)$/, 'flex-$1'));
    return isSame(expected[css], found) ? [] : [{ property: property.id, text: `${css}: ${JSON.stringify(expected[css])}, but Chromium says ${JSON.stringify(found)}` }];
  });
}
