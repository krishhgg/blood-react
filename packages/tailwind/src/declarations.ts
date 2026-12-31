/** Splits a CSS declaration into the 60 properties of the style contract and translates its values. */

import contract from '../../../style/v1/contract.json' with { type: 'json' };
import { STYLE_ALIASES, STYLE_PROPERTIES } from '../../../style/v1/constants.js';
import { Unsupported, isWideKeyword, keywordOf, lowerCase, splitAtSpaces, translateValue, type StyleProperty, type StyleValue } from './values.js';

export type Translated = readonly (readonly [StyleProperty, StyleValue])[];

const GAPS: ReadonlySet<string> = new Set(contract.gaps.flatMap(gap => gap.css));
const NOT_PLANNED: ReadonlySet<string> = new Set(contract.unsupported);
const BORDER_WIDTHS = STYLE_ALIASES['border-width'];

type BorderWidth = (typeof BORDER_WIDTHS)[number];

/** The sides whose style a property such as `border-inline-style` sets, as the names of their widths. */
export function borderSides(property: string): readonly BorderWidth[] {
  const width = /^border(?:-.+)?-style$/.test(property) ? property.replace(/style$/, 'width') : '';
  if (Object.hasOwn(STYLE_ALIASES, width)) return STYLE_ALIASES[width as 'border-width'];
  return BORDER_WIDTHS.filter(name => name === width);
}

export const hidesBorder = (style: string): boolean => ['none', 'hidden'].includes(keywordOf(style));
export const showsBorder = (style: string): boolean => /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(keywordOf(style));

/** Throws `Unsupported` when V1 has no place for the property, whatever the value is. */
export function checkProperty(property: string): void {
  // `max-lines` is a name of the contract. CSS has it only as an alias.
  const isCarried = Object.hasOwn(STYLE_PROPERTIES, property) && property !== 'max-lines';
  if (isCarried || Object.hasOwn(STYLE_ALIASES, property) || property === 'box-sizing' || borderSides(property).length > 0) return;
  // The contract leaves out the prefix of names that it also lists without one.
  const plain = property.replace(/^-webkit-/, '');
  if (GAPS.has(plain)) throw new Unsupported(`V1 has no ${plain}`);
  if (NOT_PLANNED.has(property) || NOT_PLANNED.has(plain)) throw new Unsupported(`${property} is not planned`);
  throw new Unsupported(`the style contract does not know ${property}`);
}

/** The values that a declaration of such a property gives. Throws `Unsupported` when V1 cannot carry all of it. */
export function translateDeclaration(property: string, text: string): Translated {
  const sides = borderSides(property);
  if (sides.length > 0) return translateBorderStyle(text);
  if (property === 'box-sizing') {
    if (keywordOf(text) === 'border-box') return [];
    throw new Unsupported('every box of V1 is border-box');
  }
  if (property === 'flex') return translateFlex(text);
  if (Object.hasOwn(STYLE_ALIASES, property)) return translateAlias(property as keyof typeof STYLE_ALIASES, text);
  return [[property as StyleProperty, translateValue(property as StyleProperty, text)]];
}

/** V1 has no border style. `hidesBorder` says which ones make the width 0. */
function translateBorderStyle(text: string): Translated {
  if (hidesBorder(text) || keywordOf(text) === 'solid') return [];
  throw new Unsupported('V1 only has solid borders');
}

/** The parts of a shorthand. A keyword such as `inherit` has to stand alone. */
function shorthandParts(property: string, text: string): string[] {
  const parts = splitAtSpaces(text);
  if (parts.length > 1 && parts.some(isWideKeyword)) throw new Unsupported(`${property} does not take ${text.trim()}`);
  return parts;
}

/** Gives 1 to 4 values to the properties of an alias, which stand in the order of CSS. */
function translateAlias(alias: keyof typeof STYLE_ALIASES, text: string): Translated {
  const properties: readonly StyleProperty[] = STYLE_ALIASES[alias];
  const parts = shorthandParts(alias, text);
  if (parts.length === 0 || parts.length > properties.length) throw new Unsupported(`${alias} does not take ${text.trim()}`);
  return properties.map((property, i) => {
    // The left side takes the value of the right one, and the bottom that of the top.
    const part = parts[i] ?? parts[i - 2] ?? parts[0]!;
    return [property, translateValue(property, part)];
  });
}

function translateFlex(text: string): Translated {
  const [grow, shrink, basis] = flexParts(shorthandParts('flex', text), text);
  return [
    ['flex-grow', translateValue('flex-grow', grow)],
    ['flex-shrink', translateValue('flex-shrink', shrink)],
    ['flex-basis', translateValue('flex-basis', basis)],
  ];
}

function flexParts(parts: readonly string[], text: string): readonly [string, string, string] {
  const [first = ''] = parts;
  if (parts.length === 1 && isWideKeyword(first)) return [first, first, first];
  if (parts.length === 1 && lowerCase(first) === 'none') return ['0', '0', 'auto'];
  // The basis comes before or after the numbers. A 0 without a unit is only the basis as the third part, when no other is.
  const isBasis = parts.map(part => !isNumber(part));
  if (parts.length === 3 && !isBasis.includes(true) && Number(parts[2]) === 0) isBasis[2] = true;
  const at = isBasis.indexOf(true);
  const [grow = '1', shrink = '1', ...rest] = parts.filter((_, i) => i !== at);
  const isBetween = at === 1 && parts.length === 3;
  if (parts.length === 0 || rest.length > 0 || isBetween || isBasis.lastIndexOf(true) !== at) {
    throw new Unsupported(`V1 has no form for flex: ${text.trim()}`);
  }
  // Without a basis it is 0%, as in Chromium.
  return [grow, shrink, parts[at] ?? '0%'];
}

function isNumber(text: string): boolean {
  try {
    translateValue('flex-grow', text);
    return true;
  } catch {
    return false;
  }
}
