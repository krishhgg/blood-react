/** The class lists that `chromium.mjs` asks Chromium about. The same seed always gives the same lists. */

import { conditionText, finalValues, findConflicts, loadTranslator } from '../dist/packages/tailwind/src/index.js';
import { STYLE_PROPERTIES } from '../dist/style/v1/constants.js';
import { loadDesign } from '../dist/packages/tailwind/src/tailwind.js';

export const THEME = `
@theme {
  --color-brand: oklch(72% 0.19 149.6);
  --color-accent: var(--color-brand);
  --spacing-gutter: 1.125rem;
  --text-title: 1.75rem;
  --text-title--line-height: 1.2;
  --text-title--letter-spacing: -0.02em;
  --text-title--font-weight: 650;
  --font-display: "Open Sans", Example Serif, serif;
}
@theme inline { --color-inlined: var(--color-red-500); }
`;

/** Values that Tailwind's own list of classes does not have. */
export const ARBITRARY = [
  'w-[13px]', 'w-[1.5rem]', 'w-[33.3333%]', 'w-[1in]', 'w-[calc(1rem+4px)]', 'w-[calc(100%/7)]', 'w-[min(1rem,20px)]',
  'w-[clamp(1px,5px,3px)]', 'w-[calc(1px-9px)]', 'h-[2.5pt]', 'h-[0.1234px]', 'h-(--spacing-gutter)', 'min-w-[calc(var(--spacing)*3)]',
  'max-h-[--spacing(7)]', '-m-[7px]', '-mt-[calc(1rem-3px)]', 'mt-[-3%]', 'm-[1px_2px]', 'm-[1px_auto_3%]', 'p-[1px_2px_3px_4px]',
  'px-[0.3rem]', 'px-[1px_3px]', 'p-gutter', 'gap-[3px_7%]', 'gap-x-[1.25em*0]', 'inset-[1px_2%]', '-top-[12%]', 'left-[calc(50%*3)]',
  'z-[1234]', '-z-[7]', 'z-[calc(7/2)]', 'opacity-[0.37]', 'opacity-[250%]', 'grow-[2.5]', 'shrink-[3]', 'flex-[2]', 'flex-[2_3]',
  'flex-[2_30px]', 'flex-[3_1_12%]', 'flex-3/4', 'basis-[17%]', 'basis-[content]',
  'text-[13px]', 'text-[150%]', 'text-[1.5em]', 'text-[13px]/[1.7]', 'text-lg/7', 'text-sm/[133%]', 'text-title', 'text-title/tight',
  'leading-[1.35]', 'leading-[22px]', 'leading-[1.4em]', 'tracking-[0.3px]', 'tracking-[-0.07em]', 'font-[650]', '[font-weight:bold]',
  'font-["Open_Sans",serif]', 'font-[Example_Serif,sans-serif]', 'font-display', '[font-size:x-large]',
  'bg-brand', 'bg-brand/30', 'bg-accent', 'bg-inlined/45', 'bg-red-500/50', 'bg-black/30', 'bg-white/[0.125]', 'bg-[#12345678]', 'bg-[#abc]',
  'bg-[rgb(10_20_30/0.3)]', 'bg-[hsl(200_80%_40%)]', 'bg-[hwb(30_10%_20%)]', 'bg-[lab(60_40_-70)]', 'bg-[lch(70_90_140)]',
  'bg-[oklab(0.7_0.2_-0.1/40%)]', 'bg-[oklch(0.85_0.35_145)]', 'bg-[color(display-p3_0.2_1_0.1)]', 'bg-[color-mix(in_oklch,red,blue)]',
  'bg-[color-mix(in_srgb,red_30%,lime)]', 'bg-[rebeccapurple]', 'text-blue-600/75', 'text-[tomato]', 'border-emerald-300/20', 'border-[#0f0]',
  'border-[3px]', 'border-[1.5px]', 'border-x-[0.4px]', 'border-[thick]', '[border-width:1px_2px]', '[border-style:solid]', 'rounded-[7px]', 'rounded-[12.5%]',
  'grid-cols-[repeat(4,minmax(0,1fr))]', 'line-clamp-[9]', '[overflow:hidden_scroll]', '[display:inherit]', '[display:initial]', '[width:inherit]',
  'border-solid', 'border-hidden', 'box-border', 'text-xl', 'leading-6', 'font-bold', 'tracking-wide', '[color:inherit]', '[color:initial]', '[margin:unset]', '[font-size:unset]', '[border-width:initial]', '[text-align:initial]', '[cursor:initial]',
];

const VARIANTS = [
  'sm', 'md', 'lg', 'xl', '2xl', 'dark', 'hover', 'focus', 'focus-visible', 'active', 'disabled', 'checked',
  'data-open', 'data-[size=big]', 'aria-checked', 'aria-[sort=asc]',
  'group-hover', 'group-focus', 'group-focus-visible', 'group-active', 'group-disabled', 'group-checked', 'group-data-open',
  'group-data-[size=big]', 'group-aria-checked', 'group-hover/card', 'group-focus/card', 'group-data-open/card', 'min-[48rem]',
];
const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };
export const WIDTHS = [500, 700, 800, 1100, 1300, 1600];
const RECORDED_LISTS = 1000;
const CHECKED_LISTS = 8000;
const VALUES_PER_UTILITY = 5;

/** mulberry32 */
function randomSource(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { chance: share => next() < share, below: count => Math.floor(next() * count), pick: list => list[Math.floor(next() * list.length)] };
}

const entriesOf = translated => translated.rules.flatMap(rule => rule.entries);
export const givesValues = translated => entriesOf(translated).length > 0;

/** Tailwind's own classes that give a value, by utility. */
async function utilities(translator) {
  const design = await loadDesign(THEME);
  const names = design.getClassList().map(([name]) => name);
  const byUtility = new Map();
  for (const translated of translator.translate(names).values()) {
    if (!givesValues(translated)) continue;
    const { root } = design.parseCandidate(translated.name)[0];
    byUtility.set(root, [...byUtility.get(root) ?? [], translated.name]);
  }
  return [...byUtility.values()];
}

/** Where a class can change what another one gives, so these are chosen more often. */
const LINKED_PROPERTIES = ['line-height', 'letter-spacing', 'font-weight', 'border-top-width'];

/** Classes that can stand together in a list, by a property that they all set. */
function byProperty(names, translated) {
  const pools = new Map();
  for (const name of names) {
    for (const { property } of entriesOf(translated.get(name))) pools.set(property, (pools.get(property) ?? new Set()).add(name));
  }
  // These set no value alone, but change what the others give.
  pools.get(STYLE_PROPERTIES['border-top-width'].id).add('border-solid');
  const linked = LINKED_PROPERTIES.map(css => [...pools.get(STYLE_PROPERTIES[css].id)]);
  return { pool: [...pools.values()].map(names => [...names]), linked };
}

function randomList(random, { pool, linked }) {
  const list = [];
  const count = 1 + random.below(7);
  // Few properties, so that the classes compete.
  const chosen = Array.from({ length: 1 + random.below(3) }, () => random.pick(random.chance(0.2) ? linked : pool));
  while (list.length < count) {
    const variants = Array.from({ length: random.pick([0, 0, 0, 1, 1, 1, 2, 3]) }, () => random.pick(VARIANTS));
    const name = random.chance(0.75) ? random.pick(random.pick(chosen)) : random.pick(random.pick(pool));
    list.push([...new Set(variants), name].join(':'));
  }
  return [...new Set(list)];
}

/** A case is a class list, the width and scheme of the window, and the states that are on. */
function withStates(random, classes, translated) {
  const conditions = classes.flatMap(name => translated.get(name).rules).flatMap(rule => rule.conditions);
  const states = new Set(conditions.map(conditionText).filter(text => !(text in BREAKPOINTS) && text !== 'dark'));
  return { classes, width: random.pick(WIDTHS), dark: random.chance(0.5), states: [...states].filter(() => random.chance(0.75)) };
}

export function holdsIn({ width, dark, states }) {
  const breakpoints = Object.entries(BREAKPOINTS).filter(([, min]) => width >= min).map(([name]) => name);
  return new Set([...breakpoints, ...dark ? ['dark'] : [], ...states]);
}

/** The recorded cases. When `thorough`, more random lists and every class of Tailwind's list that gives a value follow. */
export async function buildCases({ thorough = false } = {}) {
  const translator = await loadTranslator(THEME);
  const random = randomSource(20261229);
  const byUtility = await utilities(translator);
  const some = byUtility.flatMap(names => names.length <= VALUES_PER_UTILITY ? names :
    Array.from({ length: VALUES_PER_UTILITY }, (_, i) => names[Math.round(i * (names.length - 1) / (VALUES_PER_UTILITY - 1))]));
  const translated = translator.translate([...byUtility.flat(), ...ARBITRARY]);
  const pools = byProperty([...some.filter(name => translated.get(name).gaps.length === 0), ...ARBITRARY], translated);
  const randomLists = count => Array.from({ length: count }, () => randomList(random, pools));
  const single = names => names.map(name => [name]);
  const lists = [...single([...some, ...ARBITRARY]), ...randomLists(RECORDED_LISTS)];
  if (thorough) lists.push(...randomLists(CHECKED_LISTS), ...single(byUtility.flat().filter(name => !some.includes(name))));
  const inLists = translator.translate(lists.flat());
  return lists.map((classes, i) => withStates(randomSource(i), classes, inLists));
}

/** What the translation gives for each case. */
export async function translateCases(cases) {
  const translated = (await loadTranslator(THEME)).translate(cases.flatMap(({ classes }) => classes));
  return cases.map(item => {
    const classes = item.classes.map(name => translated.get(name));
    return { values: finalValues(classes, holdsIn(item)), conflicts: findConflicts(classes), gaps: classes.flatMap(({ gaps }) => gaps) };
  });
}
