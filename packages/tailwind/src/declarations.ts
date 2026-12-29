/** Splits a CSS declaration into the 60 properties of the style contract and translates its values. */

import contract from '../../../style/v1/contract.json' with { type: 'json' };
import { STYLE_ALIASES, STYLE_PROPERTIES } from '../../../style/v1/constants.js';
import { Unsupported, splitAtSpaces, translateValue, type StyleProperty, type StyleValue } from './values.js';

export type Translated = readonly (readonly [StyleProperty, StyleValue])[];

const GAPS: ReadonlySet<string> = new Set(contract.gaps.flatMap(gap => gap.css));
const NOT_PLANNED: ReadonlySet<string> = new Set(contract.unsupported);
const WIDE_KEYWORD = /^(?:inherit|initial|unset)$/i;
const BORDER_WIDTHS = STYLE_ALIASES['border-width'];

type BorderWidth = (typeof BORDER_WIDTHS)[number];

/** The sides whose style a property such as `border-inline-style` sets, as the names of their widths. */
export function borderSides(property: string): readonly BorderWidth[] {
  const width = /^border(?:-.+)?-style$/.test(property) ? property.replace(/style$/, 'width') : '';
  if (Object.hasOwn(STYLE_ALIASES, width)) return STYLE_ALIASES[width as 'border-width'];
  return BORDER_WIDTHS.filter(name => name === width);
}

export const hidesBorder = (style: string): boolean => /^(?:none|hidden)$/i.test(style.trim());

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
  if (sides.length > 0) return translateBorderStyle(sides, text);
  if (property === 'box-sizing') {
    if (text.trim().toLowerCase() === 'border-box') return [];
    throw new Unsupported('every box of V1 is border-box');
  }
  if (property === 'flex') return translateFlex(text);
  if (Object.hasOwn(STYLE_ALIASES, property)) return translateAlias(property as keyof typeof STYLE_ALIASES, text);
  return [[property as StyleProperty, translateValue(property as StyleProperty, text)]];
}

/** V1 draws every border solid, so a hidden one has the width 0. */
function translateBorderStyle(sides: readonly BorderWidth[], text: string): Translated {
  if (hidesBorder(text)) return sides.map(side => [side, { kind: 'milli_px', value: 0 }]);
  if (text.trim().toLowerCase() === 'solid') return [];
  throw new Unsupported('V1 only has solid borders');
}

/** Gives 1 to 4 values to the properties of an alias, which stand in the order of CSS. */
function translateAlias(alias: keyof typeof STYLE_ALIASES, text: string): Translated {
  const properties: readonly StyleProperty[] = STYLE_ALIASES[alias];
  const parts = splitAtSpaces(text);
  if (parts.length === 0 || parts.length > properties.length) throw new Unsupported(`${alias} does not take ${text.trim()}`);
  return properties.map((property, i) => {
    // The left side takes the value of the right one, and the bottom that of the top.
    const part = parts[i] ?? parts[i - 2] ?? parts[0]!;
    return [property, translateValue(property, part)];
  });
}

function translateFlex(text: string): Translated {
  const [grow, shrink, basis] = flexParts(splitAtSpaces(text), text);
  return [
    ['flex-grow', translateValue('flex-grow', grow)],
    ['flex-shrink', translateValue('flex-shrink', shrink)],
    ['flex-basis', translateValue('flex-basis', basis)],
  ];
}

function flexParts(parts: readonly string[], text: string): readonly [string, string, string] {
  const [first = '', second] = parts;
  if (parts.length === 1 && WIDE_KEYWORD.test(first)) return [first, first, first];
  if (parts.length === 1 && first.toLowerCase() === 'none') return ['0', '0', 'auto'];
  const numbers = parts.findIndex(part => !isNumber(part));
  const count = numbers < 0 ? parts.length : numbers;
  const basis = parts[count];
  if (parts.length === 0 || parts.length > 3 || count > 2 || parts.length > count + 1) {
    throw new Unsupported(`V1 has no form for flex: ${text.trim()}`);
  }
  // Without a basis it is 0%, as in Chromium.
  return [count > 0 ? first : '1', count > 1 ? second! : '1', basis ?? '0%'];
}

function isNumber(text: string): boolean {
  try {
    translateValue('flex-grow', text);
    return true;
  } catch {
    return false;
  }
}
