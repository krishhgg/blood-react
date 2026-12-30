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
  if (values['letter-spacing'] === 'normal') values['letter-spacing'] = { px: 0 };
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
  values.opacity = { number: Math.min(Math.max(values.opacity.number, 0), 1) };
}

/** Chromium keeps 24 bits of a number, so each step of a calculation can be off by this part of it. */
const NOISE = 2 ** -24;

const isNear = (wire, source, step) => Math.abs(wire - source) <= step + Math.abs(source) * 2 * NOISE;

/**
 * The compiler cuts percentages to 0.001%, so 50% can only be 50000. Where Chromium's calculation ends a little
 * below a step, it can also have started there, so both numbers are right. It has no more digits than that above 4000%.
 */
function isCut(wirePercent, source, noise) {
  const wire = Math.round(wirePercent * 1000);
  const steps = Number((source * 1000).toPrecision(14));
  const lost = Math.abs(steps) * noise;
  return wire === Math.trunc(steps) || ((lost > 1 || !Number.isInteger(steps)) && Math.abs(wire - steps) <= lost);
}

/** Chromium leaves the quotes out where they change nothing. `"serif"` is a font of that name, and `serif` is any serif font. */
const GENERIC = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math)$/i;
const familyNames = text => [...text.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|([^,]*))\s*(?:,|$)/g)].map(([, double, single, bare]) =>
  GENERIC.test(bare) ? bare : JSON.stringify(double ?? single ?? bare)).join();

function isSame(expected, found) {
  if (typeof expected === 'string' || typeof found === 'string') return expected === found;
  if (expected.px === LONGEST_PX) return found.px >= LONGEST_PX;
  // The compiler rounds lengths to 0.001px.
  if (expected.px !== undefined) return isNear(expected.px, found.px, 0.0005);
  if (expected.wholePx === 0) return found.px === 0;
  if (expected.wholePx !== undefined) return isCut(expected.percent, found.px / expected.wholePx * 100, 4 * NOISE);
  if (expected.percent !== undefined) return isCut(expected.percent, found.percent, NOISE);
  if (expected.integer !== undefined) return expected.integer === found.integer;
  if (expected.number !== undefined) return isNear(expected.number, found.number, 0);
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
