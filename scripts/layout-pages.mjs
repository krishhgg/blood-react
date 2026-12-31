// The test pages of layout: `layout/v1/cases.json`, and pages made at random from a seed.
//
// A page is a list of boxes. A box is a list too: its style, then its children, or one string if it
// holds text, or `{"image": [width, height]}`. In styles, `margin`, `padding`, `border-width`, `gap` and `flex` stand for the
// properties they set.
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
  'gap': (value) => [`row-gap:${value}`, `column-gap:${value}`],
  'flex': (value) => {
    const [grow, shrink, basis] = value.split(' ');
    return [`flex-grow:${grow}`, `flex-shrink:${shrink}`, `flex-basis:${basis}`];
  },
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
const imageOf = ([, content]) => content?.image;
const hasBoxes = (box) => !isText(box) && !imageOf(box);

/** All boxes of a page in order, with their depth from 1. */
export function boxesOf(page, depth = 1) {
  return page.flatMap((box) => [{ box, depth }, ...(hasBoxes(box) ? boxesOf(box.slice(1), depth + 1) : [])]);
}

/** Whether it is a flex container that does not scroll and has items with margins. Chromium leaves those out of `scrollWidth`. */
export function hasLostMargins(box) {
  const isScroller = /(^|;)overflow(-.)?:(hidden|auto|scroll)/.test(box[0]);
  return hasBoxes(box) && !isScroller && isFlex(box) && box.slice(1).some(([style]) => /(^|;)margin/.test(style));
}

/** At which parts of the way `sticky` boxes are compared. */
export const STEPS = [0, 0.35, 0.7, 1];

/**
 * The offsets of all boxes at one step, as `scrollTo` gets them in Chromium. It says in whole px how far one can scroll, and
 * then sometimes stops earlier. So the last step is 1 px before the end.
 */
const encodeStep = (boxes, part) => `@${boxes.map((box, i) => {
  const [left, up, right, down] = (box?.slice(4) ?? []).map((most) => Math.trunc(Math.max(most - 1, 0) * part));
  return down === undefined ? '' : `${i + 1},${right - left},${down - up}`;
}).filter(Boolean).join(' ')}\n`;

/** A page as pkg/layout_check reads it. If it has `shifts`, the offsets follow at which they are asked for. */
export function encodePage({ page, boxes, shifts }) {
  const steps = shifts === undefined ? '' : STEPS.map((part) => encodeStep(boxes, part)).join('');
  return `${boxesOf(page).map(({ box, depth }) =>
    `${depth} ${longhands(box[0])}${isText(box) ? `\t${box[1]}` : imageOf(box) ? `\t\t${imageOf(box).join(' ')}` : ''}\n`).join('')}${steps}\n`;
}

/**
 * Margins do not collapse in the style contract. In a browser, a `flow-root` keeps the margins of its
 * children inside, and an empty one between two boxes keeps their margins apart.
 */
const SEPARATOR = '<span style="display:flow-root"></span>';

const hasDisplay = (kinds) => ([style]) => new RegExp(`(^|;)display:(${kinds})(;|$)`).test(style);
/** Whether the children are items. */
const hasItems = hasDisplay('flex|inline-flex|grid|inline-grid');
const isFlex = hasDisplay('flex|inline-flex');
const isInline = hasDisplay('inline-block|inline-flex|inline-grid');
const isHidden = hasDisplay('none');
/** Whether the box is outside of the flow. */
export const isOut = ([style]) => /(^|;)position:(absolute|fixed)(;|$)/.test(style);

/** In the contract a row of inline boxes has no text, no spaces and no height of its own. */
const ROW = 'font-size:0;line-height:0;';

/** A canvas has a size and a ratio like an image, and nothing to load. */
function imageHtml(box) {
  const [width, height] = imageOf(box);
  return `<canvas style="${longhands(box[0])}" width="${width}" height="${height}"></canvas>`;
}

export function htmlOf(page, areItems = false) {
  let last = null;
  let isSeparated = false;
  return page.map((box) => {
    const content = isText(box) ? box[1] : hasBoxes(box) ? htmlOf(box.slice(1), hasItems(box)) : '';
    const hasRows = hasBoxes(box) && !hasItems(box) && box.slice(1).some(isInline);
    const html = imageOf(box) ? imageHtml(box) : `<div style="${hasRows ? ROW : ''}${longhands(box[0])}">${content}</div>`;
    if (isHidden(box)) return html;
    // A box outside of the flow stays in a row of inline boxes, also in the next one. After a block it comes below its margin.
    const isApart = !areItems && last !== null && !isSeparated && !(isInline(last) && (isInline(box) || isOut(box)));
    if (isOut(box)) isSeparated ||= isApart;
    else [last, isSeparated] = [box, false];
    return isApart ? SEPARATOR + html : html;
  }).join('');
}

// --- Random pages ----------------------------------------------------------------------------

const PX = [0, 5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250];
const WORDS = ['a', 'on', 'the', 'some', 'words', 'longer', 'content'];
const CONTENT_SIZES = ['min-content', 'max-content', 'fit-content'];
const IMAGES = [[80, 40], [30, 90], [50, 50], [300, 100], [0, 0]];
const DISTRIBUTE = ['flex-start', 'flex-end', 'center', 'start', 'end', 'safe center', 'safe flex-end',
  'space-between', 'space-around', 'space-evenly', 'stretch', 'normal'];
const ALIGN = ['stretch', 'flex-start', 'flex-end', 'center', 'start', 'end', 'safe center', 'safe flex-end', 'baseline', 'last baseline'];

const OVERFLOW = ['overflow:hidden', 'overflow:auto', 'overflow:scroll', 'overflow:clip', 'overflow-x:clip', 'overflow-y:clip', 'overflow-x:hidden', 'overflow-y:auto'];

const has = ({ style }, pattern) => style.some((declaration) => pattern.test(declaration));
const isGridBox = (box) => has(box, /^display:(inline-)?grid$/);
const alignOf = (box, parent) => [...parent.style.filter((declaration) => declaration.startsWith('align-items')),
  ...box.style.filter((declaration) => declaration.startsWith('align-self'))].pop() ?? '';

/**
 * Declarations that random pages never have, by the reason. Browsers disagree about most of them, and
 * docs/architecture/layout-engine.md says which way layout goes. A box is `{ style, isImage, isInGrid, isInScroller }`, and its parent too.
 */
export const LEFT_OUT = {
  'a limit in px beside a height in percent, on a grid item': (declaration, box, parent) =>
    /^m..-height:\d+px/.test(declaration) && isGridBox(parent) && has(box, /height:\d+%/),
  'a negative margin on the left or right of an inline box': (declaration, box) =>
    /^margin-(left|right):-/.test(declaration) && has(box, /^display:inline/),
  'a smallest width of `fit-content` beside a width of `max-content`, on a grid item': (declaration, box, parent) =>
    declaration === 'min-width:fit-content' && isGridBox(parent) && has(box, /^width:max-content/),
  'a height or a padding in percent on an image in a grid': (declaration, box) =>
    /(height|padding-.*):\d+%/.test(declaration) && box.isImage && box.isInGrid,
  'a `max-content` width beside a largest width in percent, on an image in a grid': (declaration, box, parent) =>
    /^max-width:\d+%/.test(declaration) && box.isImage && isGridBox(parent) && has(box, /^width:max-content/),
  'a largest height on a grid with tracks for its rows': (declaration, box) =>
    declaration.startsWith('max-height') && has(box, /^grid-template-rows/),
  'a smallest height on a grid item that is aligned at a baseline': (declaration, box, parent) =>
    declaration.startsWith('min-height') && isGridBox(parent) && alignOf(box, parent).endsWith('baseline'),
  'a smallest size on the main axis of a flex container, on a grid': (declaration, box, parent) =>
    declaration.startsWith(has(parent, /^flex-direction:row/) ? 'min-width' : 'min-height') && has(parent, /^display:(inline-)?flex/) && isGridBox(box),
  'a largest width in percent beside a smallest one from the content, on an image in a flex container that wraps': (declaration, box, parent) =>
    /^max-width:\d+%/.test(declaration) && box.isImage && has(parent, /^flex-wrap:wrap/) && has(box, /^min-width:.*content/),
  'a value of `overflow` that scrolls on only one axis, on an item': (declaration, box, parent) =>
    /^overflow-.:(hidden|auto)/.test(declaration) && has(parent, /^display:(inline-)?(flex|grid)/),
  'an `align-self` on an `absolute` or `fixed` box with `top` and `bottom`, in something that scrolls': (declaration, box) =>
    /^align-self/.test(declaration) && box.isInScroller && has(box, /^position:(absolute|fixed)/) && has(box, /^top:/) && has(box, /^bottom:/),
  '`absolute` or `fixed` with a `safe` alignment, unless all four insets are set': (declaration, box, parent) =>
    /^position:(absolute|fixed)/.test(declaration) && /safe/.test(alignOf(box, parent)) && !SIDES.every((side) => has(box, new RegExp(`^${side}:`))),
  'an `align-self` on an `absolute` or `fixed` box in a block, unless `top` and `bottom` are set': (declaration, box, parent) =>
    /^align-self/.test(declaration) && has(box, /^position:(absolute|fixed)/) && !has(parent, /^display:(inline-)?(flex|grid)/)
      && !(has(box, /^top:/) && has(box, /^bottom:/)),
  'a `sticky` box in a `sticky` box that is in another one': (declaration, box) => declaration === 'position:sticky' && box.stickyAround > 1,
};

/** `vw` and `vh`, and the ones for windows with bars that come and go. */
const WINDOW_LENGTHS = ['2.5vw', '5vw', '10vw', '25vw', '33.3vw', '50vw', '100vw', '3vh', '10vh', '12.5vh', '40vh', '100vh', '20svw', '15lvh', '30dvh'];

const tracks = (count) => `repeat(${count},minmax(0,1fr))`;

/**
 * A page made from a seed. It has nothing of `LEFT_OUT` and no column that wraps. Only odd seeds have a `position`. Half of
 * these have all values of `overflow`, and the others `sticky` boxes in things that scroll. Every fifth seed has lengths in
 * `vw` and `vh` where px would be.
 */
export function randomPage(seed) {
  const random = randomFrom(seed);
  // Separate, so that the rest of a page does not depend on it.
  const placing = randomFrom(seed + 1_000_000_007);
  const clipping = randomFrom(seed + 2_000_000_011);
  const sticking = randomFrom(seed + 3_000_000_019);
  const resizing = randomFrom(seed + 4_000_000_037);
  const inWindow = (declaration) => (seed % 5 === 0 && !declaration.startsWith('border') && resizing.chance(0.3)
    ? declaration.replace(/[1-9]\d*px/, () => resizing.pick(WINDOW_LENGTHS)) : declaration);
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

  function itemStyle(add) {
    if (random.chance(0.4)) add(`flex-grow:${random.pick([1, 1, 2, 0.5, 0.25])}`);
    if (random.chance(0.3)) add(`flex-shrink:${random.pick([0, 0, 2, 0.5])}`);
    if (random.chance(0.35)) {
      add(`flex-basis:${random.chance(0.6) ? px() : random.chance(0.6) ? percent() : random.pick(['content', ...CONTENT_SIZES])}`);
    }
    if (random.chance(0.25)) add(`align-self:${random.pick(ALIGN)}`);
    if (random.chance(0.15)) add(`order:${random.pick([-1, 1, 1, 2])}`);
    if (random.chance(0.1)) add(`margin-${random.pick(SIDES)}:auto`);
    if (random.chance(0.2)) add('overflow:hidden');
  }

  function position(add) {
    if (placing.chance(0.04)) add('translate:0px');
    if (placing.chance(0.65)) return;
    add(`position:${placing.pick(['relative', 'absolute', 'absolute', 'fixed'])}`);
    for (const side of SIDES) {
      if (placing.chance(0.35)) add(`${side}:${placing.chance(0.6) ? `${placing.pick([0, 0, 5, 10, 30, 80, -15])}px` : `${placing.pick([0, 10, 50, 100, -20])}%`}`);
    }
    if (placing.chance(0.2)) add(`align-self:${placing.pick(ALIGN)}`);
    if (placing.chance(0.2)) add(`margin-${placing.pick(SIDES)}:auto`);
  }

  function stick(add) {
    if (sticking.chance(0.15)) add(sticking.pick(['overflow:auto', 'overflow:hidden']));
    if (!sticking.chance(0.3)) return;
    add('position:sticky');
    for (const side of SIDES) {
      if (sticking.chance(0.5)) add(`${side}:${sticking.chance(0.7) ? `${sticking.pick([0, 0, 5, 10, 20, -10])}px` : `${sticking.pick([0, 10, 30, -10])}%`}`);
    }
  }

  function box(depth, parent) {
    left--;
    const declarations = [];
    const isInScroller = parent.isInScroller || has(parent, /^overflow/);
    const stickyAround = parent.stickyAround + (has(parent, /^position:sticky/) ? 1 : 0);
    const style = (isImage = false) => {
      const reasons = Object.values(LEFT_OUT);
      let kept = declarations;
      // Without one declaration, another one can become one to leave out.
      for (let count = -1; count !== kept.length;) {
        const own = { style: kept, isImage, isInGrid: parent.isInGrid, isInScroller, stickyAround };
        count = kept.length;
        kept = kept.filter((declaration) => !reasons.some((isLeftOut) => isLeftOut(declaration, own, parent)));
      }
      return kept.map(inWindow).join(';');
    };
    const add = (declaration) => declarations.push(declaration);
    const isHidden = random.chance(0.04);
    if (isHidden) add('display:none');
    const isFlex = !isHidden && random.chance(0.6);
    const isGrid = !isHidden && !isFlex && random.chance(0.25);
    const isInline = !isHidden && random.chance(parent.hasRows ? 0.7 : 0.05);
    sizes(add);
    if (parent.hasItems) itemStyle(add);
    if (random.chance(0.2)) add(`padding-${random.pick(SIDES)}:${random.chance(0.8) ? px() : percent()}`);
    if (random.chance(0.1)) add(`border-${random.pick(SIDES)}-width:${random.pick([1, 2, 5])}px`);
    if (random.chance(0.2)) {
      const side = random.pick(SIDES);
      add(`margin-${side}:${random.chance(0.7) ? px() : random.chance(0.5) ? '-10px' : percent()}`);
    }
    if (isInline && !isFlex && !isGrid) add('display:inline-block');
    if (seed % 2 === 1) position(add);
    if (seed % 4 === 1 && !has({ style: declarations }, /^position/)) stick(add);
    if (seed % 4 === 3 && clipping.chance(0.3) && !has({ style: declarations }, /^overflow/)) add(clipping.pick(OVERFLOW));
    if (isInline && random.chance(0.15) && !has({ style: declarations }, /^overflow-|:clip/)) add('overflow:hidden');
    if (depth > 1 && !isGrid && (left <= 0 || random.chance(0.3))) {
      if (random.chance(0.15)) add(`align-content:${random.pick(DISTRIBUTE)}`);
      const words = Array.from({ length: 1 + random.below(6) }, () => random.pick(WORDS)).join(' ');
      return [style(), words];
    }
    if (depth > 1 && !isFlex && !isGrid && random.chance(0.15)) {
      return [style(true), { image: random.pick(IMAGES) }];
    }
    const own = { style: declarations, isInGrid: isGrid || parent.isInGrid, isInScroller, stickyAround, hasItems: isGrid, hasRows: !isGrid && random.chance(0.4) };
    if (random.chance(0.1)) add(`text-align:${random.pick(['left', 'center', 'right'])}`);
    if (random.chance(0.05)) add(`white-space:${random.pick(['nowrap', 'pre-wrap', 'normal'])}`);
    if (isFlex) {
      const direction = random.pick(['row', 'row', 'column', 'column', 'row-reverse', 'column-reverse']);
      const isRow = direction.startsWith('row');
      // pkg/layout_check refuses a wrapping column without its own width and height.
      const wrap = isRow && random.chance(0.4) ? random.pick(['wrap', 'wrap', 'wrap-reverse']) : 'nowrap';
      Object.assign(own, { hasItems: true, hasRows: false });
      add(`display:${isInline ? 'inline-flex' : 'flex'}`);
      add(`flex-direction:${direction}`);
      add(`flex-wrap:${wrap}`);
      if (random.chance(0.4)) add(`justify-content:${random.pick(DISTRIBUTE)}`);
      if (random.chance(0.4)) add(`align-items:${random.pick(ALIGN)}`);
      if (random.chance(0.3)) add(`gap:${random.chance(0.8) ? random.pick(['5px', '10px']) : '10%'}`);
    }
    if (isGrid) {
      add(`display:${isInline ? 'inline-grid' : 'grid'}`);
      if (random.chance(0.7)) add(`grid-template-columns:${tracks(1 + random.below(4))}`);
      if (random.chance(0.3)) add(`grid-template-rows:${tracks(1 + random.below(3))}`);
      if (random.chance(0.2)) add(`justify-content:${random.pick(DISTRIBUTE)}`);
      if (random.chance(0.3)) add(`align-items:${random.pick(ALIGN)}`);
      if (random.chance(0.4)) add(`gap:${random.chance(0.8) ? random.pick(['5px', '10px']) : '10%'}`);
    }
    if (random.chance(isFlex || isGrid ? 0.3 : 0.1)) add(`align-content:${random.pick(DISTRIBUTE)}`);
    const children = [];
    for (let n = random.below(5); n > 0 && left > 0 && depth < 7; n--) children.push(box(depth + 1, own));
    return [style(), ...children];
  }

  const page = { style: [], stickyAround: 0 };
  return [box(1, page), box(1, page)];
}
