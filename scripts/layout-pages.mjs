// The test pages of layout: `layout/v1/cases.json`, and pages made at random from a seed.
//
// A page is a list of boxes. A box is a list too: its style, then its children, or one string if it
// holds text. In styles, `margin`, `padding` and `border-width` stand for the properties they set.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './style-contract.mjs';
import { randomFrom } from './random-commits.mjs';

export const VIEWPORT = { width: 400, height: 300 };

export function loadCases() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'layout/v1/cases.json'), 'utf8'));
}

const SIDES = ['top', 'right', 'bottom', 'left'];
const SHORTHANDS = {
  'margin': (value) => SIDES.map((side) => `margin-${side}:${value}`),
  'padding': (value) => SIDES.map((side) => `padding-${side}:${value}`),
  'border-width': (value) => SIDES.map((side) => `border-${side}-width:${value}`),
};

/** The declarations with shorthands written out. */
export function longhands(style) {
  return style.split(';').filter(Boolean).flatMap((declaration) => {
    const colon = declaration.indexOf(':');
    const [name, value] = [declaration.slice(0, colon), declaration.slice(colon + 1)];
    return SHORTHANDS[name]?.(value) ?? [declaration];
  }).join(';');
}

const isText = ([, content]) => typeof content === 'string';
const hasBoxes = (box) => !isText(box);

/** All boxes of a page in order, with their depth from 1. */
export function boxesOf(page, depth = 1) {
  return page.flatMap((box) => [{ box, depth }, ...(hasBoxes(box) ? boxesOf(box.slice(1), depth + 1) : [])]);
}

/** A page as pkg/layout_check reads it. */
export function encodePage(page) {
  return `${boxesOf(page).map(({ box, depth }) =>
    `${depth} ${longhands(box[0])}${isText(box) ? `\t${box[1]}` : ''}\n`).join('')}\n`;
}

/**
 * Margins do not collapse in the style contract. In a browser, a `flow-root` keeps the margins of its
 * children inside, and an empty one between two boxes keeps their margins apart.
 */
const SEPARATOR = '<span style="display:flow-root"></span>';

const hasDisplay = (kinds) => ([style]) => new RegExp(`(^|;)display:(${kinds})(;|$)`).test(style);
const isHidden = hasDisplay('none');

export function htmlOf(page) {
  let isFirst = true;
  return page.map((box) => {
    const html = `<div style="${longhands(box[0])}">${isText(box) ? box[1] : htmlOf(box.slice(1))}</div>`;
    if (isHidden(box)) return html;
    const isApart = !isFirst;
    isFirst = false;
    return isApart ? SEPARATOR + html : html;
  }).join('');
}

// --- Random pages ----------------------------------------------------------------------------

const PX = [0, 5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250];
const WORDS = ['a', 'on', 'the', 'some', 'words', 'longer', 'content'];
const CONTENT_SIZES = ['min-content', 'max-content', 'fit-content'];

/** A page made from a seed. */
export function randomPage(seed) {
  const random = randomFrom(seed);
  const px = () => `${random.pick(PX)}px`;
  const percent = () => `${random.pick([10, 25, 30, 50, 75, 100, 120])}%`;
  let left = 4 + random.below(22);

  function sizes(add) {
    const size = () => (random.chance(0.6) ? px() : random.chance(0.7) ? percent() : random.pick(CONTENT_SIZES));
    if (random.chance(0.35)) add(`width:${size()}`);
    if (random.chance(0.3)) add(`height:${random.chance(0.7) ? px() : percent()}`);
    if (random.chance(0.15)) add(`min-width:${size()}`);
    if (random.chance(0.15)) add(`max-width:${size()}`);
    if (random.chance(0.15)) add(`min-height:${random.chance(0.7) ? px() : percent()}`);
    if (random.chance(0.15)) add(`max-height:${random.chance(0.7) ? px() : percent()}`);
  }

  function box(depth) {
    left--;
    const declarations = [];
    const style = () => declarations.join(';');
    const add = (declaration) => declarations.push(declaration);
    const isHidden = random.chance(0.04);
    if (isHidden) add('display:none');
    sizes(add);
    if (random.chance(0.2)) add(`padding-${random.pick(SIDES)}:${random.chance(0.8) ? px() : percent()}`);
    if (random.chance(0.1)) add(`border-${random.pick(SIDES)}-width:${random.pick([1, 2, 5])}px`);
    if (random.chance(0.2)) {
      const side = random.pick(SIDES);
      add(`margin-${side}:${random.chance(0.7) ? px() : random.chance(0.5) ? '-10px' : percent()}`);
    }
    if (depth > 1 && (left <= 0 || random.chance(0.3))) {
      const words = Array.from({ length: 1 + random.below(6) }, () => random.pick(WORDS)).join(' ');
      return [style(), words];
    }
    const children = [];
    for (let n = random.below(5); n > 0 && left > 0 && depth < 7; n--) children.push(box(depth + 1));
    return [style(), ...children];
  }

  return [box(1), box(1)];
}
