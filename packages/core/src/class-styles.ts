/** Finds the V1 style of a class list in the table that `blood-react` makes from the app's source. */

import type { NodeFields, StyleValue } from '../../reconciler/src/node-fields.js';
import * as wire from '../../../wire/v1/constants.js';

export type Style = NonNullable<NodeFields['style']>;

/** The conditions of a rule, as bits. */
export const conditionBits = {
  hover: 1, active: 2, focus: 4, 'focus-visible': 8, disabled: 16,
  dark: 32, sm: 64, md: 128, lg: 256, xl: 512, '2xl': 1024,
} as const;

/** The widths in px from which on a condition holds. */
export const breakpoints = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 } as const;

const widthBits = Object.keys(breakpoints).reduce((bits, name) => bits | conditionBits[name as keyof typeof breakpoints], 0);

/** What holds if all of the bits do. Of the rules that apply, a later one wins. */
export type ClassRule = readonly [bits: number, entries: readonly (readonly [property: number, value: StyleValue])[]];

export interface ClassTable {
  /** What browsers and Preflight give to an element. `buttonContent` is for a button without a `display` of its own. */
  readonly elements: Readonly<Record<'root' | 'button' | 'buttonContent' | 'input' | 'area' | 'scroll', readonly ClassRule[]>>;
  /** By the names of the list, each once, sorted, with a space between them. */
  readonly lists: Readonly<Record<string, readonly ClassRule[]>>;
}

export const listKey = (className: string): string =>
  [...new Set(className.split(/[ \t\n\f\r]+/).filter(name => name !== ''))].sort().join(' ');

export type ElementStyle = keyof ClassTable['elements'] | 'plain';

/** All that a class list gives to one type of element. */
export class ClassStyle {
  /** The conditions that change something. */
  readonly bits: number;
  private readonly known = new Map<number, Style>();

  constructor(private readonly base: readonly ClassRule[], private readonly own: readonly ClassRule[], private readonly content: readonly ClassRule[]) {
    this.bits = [...base, ...own].reduce((bits, [needed]) => bits | needed, 0);
  }

  /** The same map for the same conditions, so that comparing two styles is quick. */
  when(holds: number): Style {
    const bits = holds & this.bits;
    const known = this.known.get(bits);
    if (known) return known;
    const own = valuesOf(this.own, bits);
    const style = new Map([...own.has(wire.STYLE_PROP_DISPLAY) ? [] : valuesOf(this.content, bits), ...valuesOf(this.base, bits), ...own]);
    this.known.set(bits, style);
    return style;
  }
}

function valuesOf(rules: readonly ClassRule[], holds: number): Map<number, StyleValue> {
  const values = new Map<number, StyleValue>();
  for (const [bits, entries] of rules) {
    if ((bits & holds) === bits) for (const [property, value] of entries) values.set(property, value);
  }
  return values;
}

export class ClassStyles {
  /** Whether some class depends on the width, so that a new width needs new styles. */
  readonly needsWidth: boolean;
  private readonly found = new Map<string, ClassStyle>();

  constructor(private readonly table: ClassTable) {
    this.needsWidth = Object.values(table.lists).some(rules => rules.some(([bits]) => bits & widthBits));
  }

  /** Throws if the list is not in the table, because its classes would do nothing. As in React DOM, only text can name classes. */
  find(element: ElementStyle, given?: unknown): ClassStyle {
    const className = given && given !== true ? String(given) : '';
    const name = `${element} ${className}`;
    let style = this.found.get(name);
    if (style) return style;
    const key = listKey(className);
    const own = key === '' ? [] : Object.hasOwn(this.table.lists, key) ? this.table.lists[key] : undefined;
    if (!own) {
      throw new Error(`The build did not see the class list "${className}". Write its classes as text where className is set, or put them together with clsx`);
    }
    const { elements } = this.table;
    style = new ClassStyle(element === 'plain' ? [] : elements[element], own, element === 'button' ? elements.buttonContent : []);
    this.found.set(name, style);
    return style;
  }
}

/** The bits of the widths that a window of this size has. */
export function bitsOfWidth(width_milli: number): number {
  let bits = 0;
  for (const [name, px] of Object.entries(breakpoints)) {
    if (width_milli >= px * 1000) bits |= conditionBits[name as keyof typeof breakpoints];
  }
  return bits;
}
