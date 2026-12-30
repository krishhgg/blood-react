/** Turns the text of one CSS value into a wire value of `style/v1/contract.json`. */

import { calc } from '@csstools/css-calc';
import { ColorNotation, color, type ColorData } from '@csstools/css-color-parser';
import {
  isFunctionNode, isTokenNode, isWhitespaceNode, isCommentNode, parseComponentValue, parseListOfComponentValues,
  type ComponentValue, type TokenNode,
} from '@csstools/css-parser-algorithms';
import {
  NumberType, isTokenComma, isTokenComment, isTokenDelim, isTokenDimension, isTokenEOF, isTokenFunction, isTokenIdent, isTokenNumber, isTokenPercentage, isTokenString,
  isTokenWhitespace, tokenize, type CSSToken,
} from '@csstools/css-tokenizer';
import { STYLE_PROPERTIES, STYLE_WIDE_KEYWORDS } from '../../../style/v1/constants.js';

export type StyleProperty = keyof typeof STYLE_PROPERTIES;
export type Rgba = readonly [number, number, number, number];
export type StyleValue =
  | { readonly kind: 'enum' | 'milli_px' | 'percent_milli' | 'float64' | 'int32'; readonly value: number }
  | { readonly kind: 'color_rgba8'; readonly value: Rgba }
  | { readonly kind: 'string'; readonly value: string };

/** Why V1 cannot carry a value. */
export class Unsupported extends Error {}

interface Range { readonly min?: number; readonly max?: number; readonly clamp?: boolean }
interface Accepts {
  readonly enum?: Readonly<Record<string, number>>;
  readonly milli_px?: Range;
  readonly percent_milli?: Range & { readonly of: string };
  readonly float64?: Range;
  readonly int32?: Range;
  readonly color_rgba8?: object;
  readonly string?: string;
}

const ROOT_FONT_SIZE_PX = 16;
const I32_MIN = -(2 ** 31);
const I32_MAX = 2 ** 31 - 1;

const BORDER_WIDTHS = { thin: '1px', medium: '3px', thick: '5px' };
const KEYWORD_VALUES: { readonly [css in StyleProperty]?: Readonly<Record<string, string>> } = {
  'font-weight': { normal: '400', bold: '700' },
  'font-size': {
    'xx-small': '9px', 'x-small': '10px', small: '13px', medium: '16px', large: '18px', 'x-large': '24px',
    'xx-large': '32px', 'xxx-large': '48px',
  },
  'border-top-width': BORDER_WIDTHS,
  'border-right-width': BORDER_WIDTHS,
  'border-bottom-width': BORDER_WIDTHS,
  'border-left-width': BORDER_WIDTHS,
};
/** Where 1em is 100%. */
const EM_IS_PERCENT: ReadonlySet<StyleProperty> = new Set(['font-size', 'line-height', 'letter-spacing']);
/** The length of a unit in px, as a fraction. */
const PX: Readonly<Record<string, readonly [bigint, bigint]>> = {
  px: [1n, 1n], rem: [BigInt(ROOT_FONT_SIZE_PX), 1n], in: [96n, 1n], pc: [16n, 1n], pt: [4n, 3n],
  cm: [4800n, 127n], mm: [480n, 127n], q: [120n, 127n],
};
/** Keywords that every property takes, but only as its whole value. */
const WIDE_KEYWORD = /^(?:inherit|initial|unset|revert|revert-layer|revert-rule)$/i;

/** Only for ASCII, as in CSS. JavaScript also turns the Kelvin sign into a k. */
export const lowerCase = (text: string): string => text.replace(/[A-Z]+/g, letters => letters.toLowerCase());

/**
 * As in browsers, where every character outside of ASCII can be part of a name. The tokenizer follows a later
 * draft, which leaves some out, such as U+00A9. An escape means the same and always is part of a name.
 */
export function tokensOf(text: string, onParseError?: () => void): CSSToken[] {
  const css = text.replace(/\\?[^\0-\x7f]|\\[^]/gu, part => {
    const code = part.codePointAt(part.length > 1 && part.startsWith('\\') ? 1 : 0)!;
    return code < 0x80 ? part : `\\${code.toString(16)} `;
  });
  return tokenize({ css }, { onParseError });
}

export function parseList(text: string): ComponentValue[] {
  // Such as an open bracket, which also takes the CSS after the value.
  const onParseError = () => { throw new Unsupported(`${text} is not valid CSS`); };
  return parseListOfComponentValues(tokensOf(text, onParseError), { onParseError });
}

/** The name without escapes: spacing-1.5 and not spacing-1\.5. */
export function identOf(css: string): string {
  const [token, end] = tokensOf(css);
  return token && isTokenIdent(token) && end && isTokenEOF(end) ? token[4].value : '';
}

/** Writes words and names of functions without escapes, so that all later code can compare them. */
export const withoutEscapes = (css: string): string => tokensOf(css).map(token => {
  if (!isTokenIdent(token) && !isTokenFunction(token)) return token[1];
  return PLAIN_NAME.test(token[4].value) ? token[4].value + (isTokenFunction(token) ? '(' : '') : token[1];
}).join('');

export const isSpace = (node: ComponentValue) => isWhitespaceNode(node) || isCommentNode(node);

/** Splits `1px calc(1px + 2px)` at the spaces outside of functions. */
export function splitAtSpaces(text: string): string[] {
  const parts: string[] = [];
  let isInside = false;
  for (const node of parseList(text)) {
    if (isSpace(node)) {
      isInside = false;
    } else {
      if (isInside) parts[parts.length - 1] += node.toString();
      else parts.push(node.toString());
      isInside = true;
    }
  }
  return parts;
}

/** With one space between the parts. `trim` also takes spaces that are part of a name in CSS. */
const withoutSpaces = (text: string): string => splitAtSpaces(text).join(' ');

/** For comparing the value with a keyword. */
export const keywordOf = (text: string): string => lowerCase(withoutSpaces(text));

/** Takes `!important` off. Tailwind only does so when it is written in just this way. */
export function readImportant(text: string): { value: string; important: boolean } {
  if (!text.includes('!')) return { value: text, important: false };
  const tokens = tokensOf(text);
  const [word, mark] = tokens.filter(token => !isTokenWhitespace(token) && !isTokenComment(token) && !isTokenEOF(token)).slice(-2).reverse();
  const important = word !== undefined && isTokenIdent(word) && lowerCase(word[4].value) === 'important' &&
    mark !== undefined && isTokenDelim(mark) && mark[4].value === '!';
  return important ? { value: tokens.slice(0, tokens.indexOf(mark)).map(token => token[1]).join(''), important } : { value: text, important };
}

export const isWideKeyword = (text: string): boolean => WIDE_KEYWORD.test(text);

export function translateValue(property: StyleProperty, text: string): StyleValue {
  const accepts: Accepts = STYLE_PROPERTIES[property].accepts;
  const keyword = keywordOf(text);
  if (keyword === 'unset') return wideKeyword(STYLE_PROPERTIES[property].inherits ? 'inherit' : 'initial');
  if (keyword === 'inherit' || keyword === 'initial') return wideKeyword(keyword);
  const number = accepts.enum && Object.hasOwn(accepts.enum, keyword) ? accepts.enum[keyword] : undefined;
  if (number !== undefined) return { kind: 'enum', value: number };
  const meanings = KEYWORD_VALUES[property];
  if (meanings && Object.hasOwn(meanings, keyword)) return translateValue(property, meanings[keyword]!);

  if (accepts.color_rgba8) return { kind: 'color_rgba8', value: translateColor(text) };
  if (accepts.string) return { kind: 'string', value: translateFamilies(text) };
  if (property === 'grid-template-columns' || property === 'grid-template-rows') {
    return { kind: 'int32', value: trackCount(keyword, accepts.int32 ?? {}) };
  }
  if (!accepts.milli_px && !accepts.float64 && !accepts.int32) throw noForm(text);
  return translateNumber(property, accepts, text);
}

const wideKeyword = (name: 'inherit' | 'initial'): StyleValue => ({ kind: 'enum', value: STYLE_WIDE_KEYWORDS[name] });
const noForm = (text: string) => new Unsupported(`V1 has no form for ${text.trim()}`);

function trackCount(text: string, range: Range): number {
  const css = text.replace(/\/\*[^]*?\*\//g, ' ');
  const count = /^repeat\( *(\d+) *, *minmax\( *0(?:px)? *, *1fr *\) *\)$/.exec(css)?.[1];
  if (count === undefined) throw new Unsupported('V1 only has repeat(N, minmax(0, 1fr)) for grid tracks');
  return intoRange(Number(count), range, false);
}

function translateNumber(property: StyleProperty, accepts: Accepts, text: string): StyleValue {
  const { value, decimal, factor, unit, isCalculated, isInteger } = evaluate(text);
  // Before rounding, which can make a small negative number 0.
  if (value < 0 && !isCalculated && !accepts.float64?.clamp && minimum(accepts, unit) === 0) throw outOfRange();
  if (unit === '' && accepts.float64) {
    return { kind: 'float64', value: intoRange(value, accepts.float64, isCalculated) };
  }
  if (unit === '' && accepts.int32) {
    if (property === 'font-weight') {
      const weight = intoRange(value, accepts.int32, isCalculated);
      if (!Number.isInteger(weight)) throw new Unsupported(`V1 only has whole numbers for ${property}`);
      return { kind: 'int32', value: weight };
    }
    // calc() rounds halves up. Without it CSS rejects even 1.0.
    if (!isCalculated && !isInteger) throw new Unsupported(`${text.trim()} is not a whole number`);
    return { kind: 'int32', value: intoRange(intoI32(Math.floor(value + 0.5)), accepts.int32, isCalculated) };
  }
  if (unit === '%' && accepts.float64?.clamp) {
    return { kind: 'float64', value: intoRange(value / 100, accepts.float64, isCalculated) };
  }
  if (accepts.milli_px && (unit === 'px' || (unit === '' && value === 0 && !isCalculated))) {
    return { kind: 'milli_px', value: intoRange(inThousandths(decimal, factor, 'nearest'), accepts.milli_px, isCalculated) };
  }
  const isPercent = unit === '%' || (unit === 'em' && EM_IS_PERCENT.has(property));
  if (accepts.percent_milli && isPercent) {
    const milliPercent = inThousandths(decimal, unit === 'em' ? [100n, 1n] : [1n, 1n], 'cut');
    return { kind: 'percent_milli', value: intoRange(milliPercent, accepts.percent_milli, isCalculated) };
  }
  throw new Unsupported(unit === '' || unit === '%' || unit === 'px' ? `${property} does not take ${text.trim()}` :
    `V1 has no unit ${unit} here`);
}

/** Removes the error that a calculation leaves in the last digits, as in 0.29 * 100. */
const withoutNoise = (value: number, digits: number) => Number(value.toPrecision(digits));
/** A decimal number times a fraction, in thousandths, without the error of floating point. Halves go away from zero. */
function inThousandths(decimal: string, [over, under]: readonly [bigint, bigint], rounding: 'cut' | 'nearest'): number {
  const [, sign, whole = '', fraction = '', exponent = '0'] = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(decimal)!;
  const digits = BigInt(whole + fraction);
  // Far above the largest number and far below the smallest, the exact power doesn't matter.
  const power = Math.min(Math.max(Number(exponent) - fraction.length + 3, -whole.length - fraction.length - 9), 99);
  const dividend = digits * over * 10n ** BigInt(Math.max(power, 0));
  const divisor = under * 10n ** BigInt(Math.max(-power, 0));
  const size = Number(rounding === 'nearest' ? (2n * dividend + divisor) / (2n * divisor) : dividend / divisor);
  return intoI32(sign === '-' ? -size : size);
}
const intoFinite = (value: number) => Math.min(Math.max(value, -Number.MAX_VALUE), Number.MAX_VALUE);
const intoI32 = (value: number) => Math.min(Math.max(value, I32_MIN), I32_MAX) + 0;

function intoRange(value: number, { min = -Infinity, max = Infinity, clamp }: Range, isCalculated: boolean): number {
  if (value >= min && value <= max) return value;
  if (!clamp && !isCalculated) throw outOfRange();
  return Math.min(Math.max(value, min), max);
}

const outOfRange = () => new Unsupported('the value is outside the range of the property');

const minimum = (accepts: Accepts, unit: string): number | undefined =>
  (unit === '%' || unit === 'em' ? accepts.percent_milli : unit === 'px' ? accepts.milli_px : accepts.float64)?.min;

interface Quantity {
  readonly value: number;
  /** The digits as written, which can be more than `value` holds. Those of a calculation have no noise. */
  readonly decimal: string;
  /** What to multiply `decimal` with to get px. */
  readonly factor: readonly [bigint, bigint];
  readonly unit: string;
  readonly isCalculated: boolean;
  /** Written as a whole number: `1`, but not `1.0` or `1e0`. */
  readonly isInteger: boolean;
}

function evaluate(text: string): Quantity {
  const nodes = parseList(text).filter(node => !isSpace(node));
  const [node] = nodes;
  if (node === undefined || nodes.length > 1 || !(isFunctionNode(node) || (isTokenNode(node) && isNumeric(node)))) {
    throw noForm(text);
  }
  checkMath(node.tokens(), [...UNITS, 'em']);
  if (isTokenNode(node)) return writtenNumber(node);
  const result = calc(forCalc(node.toString()), { precision: 17, toCanonicalUnits: true });
  const { value, unit } = readResult(result, text);
  // The font size can be 0, and then sign(1em) is 0 and not 1.
  if (unit !== 'em' && node.tokens().some(token => unitOf(token) === 'em')) throw new Unsupported('V1 cannot calculate with em here');
  const finite = Number.isNaN(value) ? 0 : intoFinite(value);
  const decimal = String(withoutNoise(finite, 14));
  return { value: finite, decimal, factor: PX['px']!, unit, isCalculated: true, isInteger: false };
}

function writtenNumber({ value: token }: TokenNode): Quantity {
  if (!isNumericToken(token)) throw new Error('not a number');
  const written = isTokenNumber(token) ? '' : isTokenPercentage(token) ? '%' : lowerCase(token[4].unit);
  const isLength = Object.hasOwn(PX, written);
  const factor = isLength ? PX[written]! : PX['px']!;
  const [decimal] = /^[+-]?[\d.]+(?:e[+-]?\d+)?/i.exec(token[1])!;
  const isInteger = isTokenNumber(token) && token[4].type === NumberType.Integer;
  return { value: intoFinite(token[4].value), decimal, factor, unit: isLength ? 'px' : written, isCalculated: false, isInteger };
}

/** The units of calculations, also in colors, where a length only occurs in a comparison such as `sign(1px)`. */
const UNITS = [...Object.keys(PX), 'deg', 'grad', 'rad', 'turn'];

/** `calc` takes any unit, even `fr` and the one of `1px-2`, and signs without spaces. CSS does not. */
function checkMath(all: readonly CSSToken[], units: readonly string[]): void {
  const tokens = all.filter(token => !isTokenComment(token));
  const isSpaceAt = (i: number) => tokens[i] !== undefined && isTokenWhitespace(tokens[i]);
  tokens.forEach((token, i) => {
    const isSign = isTokenDelim(token) && /^[+-]$/.test(token[4].value);
    if (isSign && !(isSpaceAt(i - 1) && isSpaceAt(i + 1))) throw new Unsupported(`${token[4].value} needs a space on both sides`);
    // `calc` and Chromium differ in log(x, 0), sin(-0) and the sine of a large number.
    if (/^(?:log|sin|cos|tan)\($/i.test(token[1])) throw new Unsupported(`V1 cannot calculate with ${token[1]})`);
    const unit = unitOf(token);
    if (unit !== undefined && !units.includes(unit)) throw new Unsupported(`V1 has no unit ${unit} here`);
  });
}

const unitOf = (token: CSSToken): string | undefined => isTokenDimension(token) ? lowerCase(token[4].unit) : undefined;

const isNumericToken = (token: CSSToken) => isTokenNumber(token) || isTokenPercentage(token) || isTokenDimension(token);
const isNumeric = (node: ComponentValue): boolean => isTokenNode(node) && isNumericToken(node.value);

/**
 * Gives every length in px, so that round(1cm, 1px) rounds px and not cm.
 * For a number like 1e999, functions such as mod() give what the browser's largest number gives.
 */
const forCalc = (text: string): string => tokensOf(text).map(token => {
  if (!isNumericToken(token)) return token[1];
  const unit = isTokenNumber(token) ? '' : isTokenPercentage(token) ? '%' : token[4].unit;
  const isLength = Object.hasOwn(PX, lowerCase(unit));
  const [px, parts] = isLength ? PX[lowerCase(unit)]!.map(Number) as [number, number] : [1, 1];
  const value = token[4].value * px / parts;
  if (!Number.isFinite(value)) throw new Unsupported(`V1 cannot calculate with ${token[1]}`);
  // The comment keeps the number apart from one before it: in -1+1rem the sign belongs to the second.
  return `/**/${Object.is(value, -0) ? '-0' : value}${isLength ? 'px' : unit}`;
}).join('');

/** Reads `4px`, or `calc(infinity * 1px)`, which has no shorter form. */
function readResult(result: string, text: string): { value: number; unit: string } {
  const special = /^calc\((-?infinity|NaN)(?: \* 1([a-z]+|%))?\)$/i.exec(result);
  if (special) {
    const [, name = '', unit = ''] = special;
    return { value: name === 'NaN' ? NaN : name.startsWith('-') ? -Infinity : Infinity, unit };
  }
  const node = parseComponentValue(tokensOf(result));
  if (node && isTokenNode(node)) {
    const token = node.value;
    if (isTokenNumber(token)) return { value: token[4].value, unit: '' };
    if (isTokenPercentage(token)) return { value: token[4].value, unit: '%' };
    if (isTokenDimension(token)) return { value: token[4].value, unit: lowerCase(token[4].unit) };
  }
  const units = new Set(tokensOf(result).flatMap(token =>
    isTokenDimension(token) ? [lowerCase(token[4].unit)] : isTokenPercentage(token) ? ['%'] : []));
  if (units.size > 1) throw new Unsupported(`V1 cannot mix the units ${[...units].join(' and ')}`);
  throw noForm(text);
}

function translateColor(text: string): Rgba {
  const tokens = tokensOf(text);
  const css = forCalc(withoutSpaces(text));
  checkMath(tokens, UNITS);
  const own = parseColor(css);
  // The relative color brings every other color space to sRGB and leaves the channels unclamped.
  // Going through it, a channel that is far too large would change the others.
  const parsed = own && IN_SRGB.has(own.colorNotation) ? own : parseColor(`color(from ${css} srgb r g b / alpha)`);
  if (!parsed || typeof parsed.alpha !== 'number') {
    if (/currentcolor/i.test(text)) throw new Unsupported('V1 has no currentcolor with an alpha or in a mix');
    throw noForm(text);
  }
  const [red, green, blue] = parsed.channels;
  return [channelByte(red), channelByte(green), channelByte(blue), channelByte(parsed.alpha)];
}

const IN_SRGB = new Set([ColorNotation.HEX, ColorNotation.RGB, ColorNotation.sRGB]);

function parseColor(css: string): ColorData | undefined {
  const node = parseComponentValue(tokensOf(css));
  return node && color(node) || undefined;
}

/** A channel written as `none` counts as 0. */
const channelByte = (channel: number): number =>
  Math.floor(withoutNoise(Math.min(Math.max(channel || 0, 0), 1) * 255, 13) + 0.5);

// Browsers keep these generic names out of the start of a longer name, and no others.
const NOT_A_FAMILY =
  /^(?:(?:inherit|initial|unset|revert|revert-layer|revert-rule|default)$|(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math|-webkit-body) )/i;
const PLAIN_NAME = /^(?:--|-?(?:[A-Za-z_]|[^\0-\x7f]))(?:[\w-]|[^\0-\x7f])*$/;

function translateFamilies(text: string): string {
  const families: ComponentValue[][] = [[]];
  for (const node of parseList(text)) {
    if (isTokenNode(node) && isTokenComma(node.value)) families.push([]);
    else if (!isSpace(node)) families.at(-1)!.push(node);
  }
  return families.map(nodes => familyName(nodes, text)).join(', ');
}

function familyName(nodes: ComponentValue[], text: string): string {
  const tokens = nodes.map(node => isTokenNode(node) ? node.value : undefined);
  const [first] = tokens;
  if (tokens.length === 1 && first && isTokenString(first)) return quote(first[4].value);
  const words = tokens.map(token => {
    if (!token || !isTokenIdent(token)) throw new Unsupported(`${text.trim()} is not a list of font families`);
    return token[4].value;
  });
  const name = words.join(' ');
  if (words.length === 0 || NOT_A_FAMILY.test(name)) throw new Unsupported(`${text.trim()} is not a list of font families`);
  return words.every(word => PLAIN_NAME.test(word)) ? name : quote(name);
}

function quote(name: string): string {
  if (/[\\\n\r\f]/.test(name) || (name.includes('"') && name.includes("'"))) {
    throw new Unsupported('V1 cannot write this font family without an escape');
  }
  return name.includes('"') ? `'${name}'` : `"${name}"`;
}
