/** Class names against the wire values, conditions and gaps that the style contract asks for. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { accepts, loadContract } from '../../../scripts/style-contract.mjs';
import { conditionText, loadTranslator } from '../dist/packages/tailwind/src/index.js';
import { EMPTY_VARIABLES, OTHER_VARIABLES, loadDesign } from '../dist/packages/tailwind/src/tailwind.js';

const contract = loadContract();
const plain = await loadTranslator();
const translate = (name, translator = plain) => translator.translate([name]).get(name);

/** The entries of a class without conditions, by CSS name. */
function values(name, translator) {
  const { rules, gaps } = translate(name, translator);
  assert.deepEqual(gaps, [], name);
  return Object.fromEntries(rules.flatMap(rule => rule.entries)
    .map(({ property: id, kind, value }) => [contract.properties[id - 1].css, [kind, value]]));
}
const reasons = (name, translator) => translate(name, translator).gaps.map(gap => gap.reason);
const conditions = (name, translator) => translate(name, translator).rules.map(rule => rule.conditions.map(conditionText));

test('lengths, percentages and numbers', () => {
  const cases = {
    'w-4': ['milli_px', 16000],
    'w-[1.0005px]': ['milli_px', 1001],
    'w-[1in]': ['milli_px', 96000],
    'w-[calc(1rem+4px)]': ['milli_px', 20000],
    'w-[calc(1px-9px)]': ['milli_px', 0],
    'w-[calc(NaN*1px)]': ['milli_px', 0],
    'w-[calc(infinity*1px)]': ['milli_px', 2147483647],
    'w-[0]': ['milli_px', 0],
    'w-1/6': ['percent_milli', 16666],
    // 28.999999999999996 in floating point
    'w-[calc(0.29*100%)]': ['percent_milli', 29000],
    'w-auto': ['enum', 1],
    'w-[inherit]': ['enum', 1000],
    '[width:unset]': ['enum', 1001],
  };
  for (const [name, expected] of Object.entries(cases)) assert.deepEqual(values(name), { width: expected }, name);
  // 0.0625rem is 1px, and halves go away from zero.
  assert.deepEqual(values('mt-[-1.0005px]'), { 'margin-top': ['milli_px', -1001] });
  assert.deepEqual(values('-mt-[33.3339%]'), { 'margin-top': ['percent_milli', -33333] });
  assert.deepEqual(values('opacity-35'), { opacity: ['float64', 0.35] });
  assert.deepEqual(values('-z-10'), { 'z-index': ['int32', -10] });
  assert.deepEqual(values('[font-weight:bold]'), { 'font-weight': ['int32', 700] });
  assert.deepEqual(values('[color:unset]'), { color: ['enum', 1000] });
  assert.deepEqual(values('tracking-wide'), { 'letter-spacing': ['percent_milli', 2500] });
  assert.deepEqual(values('grid-cols-3'), { 'grid-template-columns': ['int32', 3] });
  assert.deepEqual(values('rounded-full'), { 'border-radius': ['milli_px', 2147483647] });
});

test('colors', () => {
  const cases = {
    'bg-red-500': [251, 44, 54, 255],
    'bg-red-500/50': [251, 44, 54, 128],
    'bg-black/30': [0, 0, 0, 77],
    'bg-transparent': [0, 0, 0, 0],
    'bg-[#12345678]': [18, 52, 86, 120],
    'bg-[color(display-p3_1_0_0)]': [255, 0, 0, 255],
    // 156.509 by the definitions of CSS Color 4, where Chromium says 156.487.
    'bg-[lab(60_40_-70)]': [157, 121, 255, 255],
  };
  for (const [name, rgba] of Object.entries(cases)) assert.deepEqual(values(name), { 'background-color': ['color_rgba8', rgba] }, name);
  assert.deepEqual(values('border-current'), { 'border-color': ['enum', 1] });
});

test('shorthands', () => {
  const px = value => ['milli_px', value * 1000];
  assert.deepEqual(values('p-[1px_2px_3px]'), { 'padding-top': px(1), 'padding-right': px(2), 'padding-bottom': px(3), 'padding-left': px(2) });
  assert.deepEqual(values('ps-1'), { 'padding-left': px(4) });
  assert.deepEqual(values('flex-1'), { 'flex-grow': ['float64', 1], 'flex-shrink': ['float64', 1], 'flex-basis': ['percent_milli', 0] });
  assert.deepEqual(values('flex-none'), { 'flex-grow': ['float64', 0], 'flex-shrink': ['float64', 0], 'flex-basis': ['enum', 1] });
  const flex = (grow, shrink, basis) => ({ 'flex-grow': ['float64', grow], 'flex-shrink': ['float64', shrink], 'flex-basis': basis });
  assert.deepEqual(values('flex-[2]'), flex(2, 1, ['percent_milli', 0]));
  assert.deepEqual(values('flex-[1_0]'), flex(1, 0, ['percent_milli', 0]));
  assert.deepEqual(values('flex-[2_3_0]'), flex(2, 3, px(0)));
  assert.deepEqual(values('flex-[20px_2]'), flex(2, 1, px(20)));
  assert.deepEqual(values('flex-[20px_2_3]'), flex(2, 3, px(20)));
  assert.deepEqual(values('flex-[10px_1_0]'), flex(1, 0, px(10)));
  assert.deepEqual(values('flex-[auto_2_0]'), flex(2, 0, ['enum', 1]));
  assert.deepEqual(values('flex-[0_0_0]'), flex(0, 0, px(0)));
  assert.deepEqual(values('line-clamp-3'), { 'overflow-x': ['enum', 2], 'overflow-y': ['enum', 2], 'max-lines': ['int32', 3] });
  assert.deepEqual(values('line-clamp-none'), { 'overflow-x': ['enum', 1], 'overflow-y': ['enum', 1], 'max-lines': ['enum', 1001] });
  assert.deepEqual(Object.values(values('border-none')), [px(0), px(0), px(0), px(0)]);
  assert.deepEqual(values('border-solid'), {});
});

test('font families', () => {
  assert.deepEqual(values('font-["Open_Sans",Arial_Black,serif]'), { 'font-family': ['string', '"Open Sans", Arial Black, serif'] });
  assert.deepEqual(values(`font-['serif',Arial]`), { 'font-family': ['string', '"serif", Arial'] });
  assert.deepEqual(values(String.raw`[font-family:\33_a]`), { 'font-family': ['string', '"3a"'] });
  // In browsers every character outside of ASCII can be part of a name.
  for (const name of ['My©Font', 'x®', 'a\u00a0b', '©\\2a', '\u{1f600}']) {
    const string = name.replace('\\2a', '*');
    assert.deepEqual(values(`[font-family:'${name}']`), { 'font-family': ['string', `"${string}"`] });
    assert.deepEqual(values(`hover:[font-family:${name}]`), { 'font-family': ['string', string === name ? name : `"${string}"`] });
  }
});

test('conditions', () => {
  const cases = {
    'md:p-1': [['md']],
    'min-[768px]:p-1': [['md']],
    'min-[768.0px]:p-1': [['md']],
    'dark:md:hover:p-1': [['dark', 'md', 'hover']],
    '2xl:group-hover:focus:p-1': [['2xl', 'group-hover', 'focus']],
    'data-open:p-1': [['data-[open]']],
    'data-[size=very_big]:p-1': [['data-[size=very big]']],
    'aria-checked:p-1': [['aria-[checked=true]']],
    'group-hover:p-1': [['group-hover']],
    'group-data-[a=b]/2x:p-1': [['group-data-[a=b]/2x']],
    'group-hover:group-focus/card:active:p-1': [['group-focus/card', 'group-hover', 'active']],
    'container': [[], ['sm'], ['md'], ['lg'], ['xl'], ['2xl']],
  };
  for (const [name, expected] of Object.entries(cases)) assert.deepEqual(conditions(name), expected, name);
  const none = [
    'max-md:p-1', 'min-[700px]:p-1', 'min-[48.rem]:p-1', 'min-[48.0.0rem]:p-1', 'first:p-1', 'peer-hover:p-1', 'not-hover:p-1', 'has-checked:p-1', 'in-focus:p-1', '*:p-1', 'space-x-2',
    'before:p-1', 'focus-within:p-1', 'print:p-1', '@md:p-1', 'data-[a^=b]:p-1', 'data-[a=b_i]:p-1', 'group-[.is-x]:p-1', '[&>p]:p-1',
    'supports-[display:grid]:p-1',
    // One ancestor has to meet both, and conditions of V1 could be met by two.
    'group-[&[data-a][data-b]]:p-1', 'group-[&:focus:active]/card:p-1',
    // Without (hover: hover) it would also hold after a touch.
    '[&:hover]:p-1', '[@media(hover:hover)]:p-1',
  ];
  for (const name of none) {
    assert.match(reasons(name)[0], /^V1 has no condition for /, name);
    assert.deepEqual(translate(name).rules.flatMap(rule => rule.entries), [], name);
  }
});

test('what V1 cannot carry is reported', () => {
  const cases = {
    'w-screen': 'V1 has no unit vw here',
    'w-[calc(100%-1rem)]': 'V1 cannot mix the units % and px',
    'w-[2em]': 'V1 has no unit em here',
    'p-[-1px]': 'the value is outside the range of the property',
    'p-4!': 'V1 has no !important',
    'w-(--mine)': 'V1 has no CSS variables, and --mine is not in the theme',
    '[--mine:1px]': 'V1 has no CSS variables',
    'border-current/50': 'V1 has no currentcolor with an alpha or in a mix',
    'border-dashed': 'V1 only has solid borders',
    'rotate-45': 'V1 has no rotate',
    'float-left': 'float is not planned',
    'shadow-red-500': 'it only sets a variable for other classes to read',
    'grid-cols-[200px_1fr]': 'V1 only has repeat(N, minmax(0, 1fr)) for grid tracks',
    '[mask:none]': 'the style contract does not know mask',
    '[max-lines:3]': 'the style contract does not know max-lines',
    'box-content': 'every box of V1 is border-box',
    'text-justify': 'V1 has no form for justify',
    '[font-size:constructor]': 'V1 has no form for constructor',
    '[padding:1px_initial]': 'padding does not take 1px initial',
    '[margin:inherit_2px]': 'margin does not take inherit 2px',
    '[flex:1_1_inherit]': 'flex does not take 1 1 inherit',
    'flex-[2_10px_3]': 'V1 has no form for flex: 2 10px 3',
    'flex-[1_1_1]': 'V1 has no form for flex: 1 1 1',
  };
  for (const [name, reason] of Object.entries(cases)) assert.deepEqual(reasons(name), [reason], name);
  assert.deepEqual(translate('px-4!').gaps, [
    { className: 'px-4!', css: 'padding-inline: calc(var(--spacing) * 4) !important', reason: 'V1 has no !important' },
  ]);
  for (const name of ['foo', 'p-x', 'group', 'nope:p-1']) assert.equal(translate(name).isKnown, false, name);
});

test('every class that Tailwind lists gives accepted values or a reason', async () => {
  const names = (await loadDesign()).getClassList().map(([name]) => name);
  assert.equal(names.length, 23286);
  const nodes = (await loadDesign()).candidatesToAst(names).flat();
  assert.deepEqual(new Set(JSON.stringify(nodes).match(/--tw-[\w-]*\w/g)), new Set([...EMPTY_VARIABLES, ...OTHER_VARIABLES]));
  const isEmpty = node => node.name === '@property' && !node.nodes.some(({ property }) => property === 'initial-value');
  assert.deepEqual(new Set(nodes.filter(isEmpty).map(({ params }) => params)), EMPTY_VARIABLES);
  const silent = [];
  let inFull = 0;
  for (const { name, isKnown, rules, gaps } of plain.translate(names).values()) {
    assert.ok(isKnown, name);
    const entries = rules.flatMap(rule => rule.entries);
    for (const { property: id, kind, value } of entries) assert.ok(accepts(contract, contract.properties[id - 1], kind, value), name);
    if (gaps.length === 0) inFull++;
    if (entries.length === 0 && gaps.length === 0) silent.push(name);
  }
  assert.equal(inFull, 4931);
  assert.deepEqual(silent, ['border-solid', 'box-border']);
});

test('themes', async () => {
  const themed = await loadTranslator(String.raw`
    @theme {
      --color-*: initial;
      --color-brand: oklch(63.7% 0.237 25.331);
      --color-accent: var(--color-brand);
      --color-loop: var(--color-loop);
      --color-one: var(--color-two);
      --color-two: var(--color-one);
      --spacing: 5px;
      --spacing-1\.5: 7px;
      --breakpoint-md: 50rem;
      --breakpoint-wide: 80rem;
      --font-body: var(--font-from-page);
    }
    @custom-variant dark (&:where(.dark, .dark *));
    @custom-variant other (:is(:where(.group\ffffff):focus &));
    @custom-variant zero (:is(:where(.group\/a\0):focus &));`);
  assert.deepEqual(reasons('other:flex', themed).length, 1);
  assert.deepEqual(translate('zero:flex', themed).rules[0].conditions, [{ name: 'group-focus', group: 'a\ufffd' }]);
  assert.deepEqual(values('bg-accent/50', themed), { 'background-color': ['color_rgba8', [251, 44, 54, 128]] });
  assert.deepEqual(values('w-2', themed), { width: ['milli_px', 10000] });
  assert.deepEqual(values('w-1.5', themed), { width: ['milli_px', 7000] });
  assert.deepEqual(conditions('wide:p-1', themed), [['xl']]);
  assert.equal(translate('bg-red-500', themed).isKnown, false);
  assert.deepEqual(reasons('bg-loop', themed), ['--color-loop refers to itself']);
  assert.deepEqual(reasons('bg-one', themed), ['--color-one refers to itself']);
  assert.deepEqual(reasons('font-body', themed), ['V1 has no CSS variables, and --font-from-page is not in the theme']);
  assert.match(reasons('md:p-1', themed)[0], /^V1 has no condition for @media \(width >= 50rem\)/);
  assert.match(reasons('dark:p-1', themed)[0], /^V1 has no condition for /);
  await assert.rejects(loadTranslator('@theme {'));
});

test('a theme with a prefix', async () => {
  const prefixed = await loadTranslator(`
    @theme prefix(tw) {
      --color-brand: red;
      --color-accent: var(--tw-color-brand);
      --color-lost: var(--color-brand);
    }`);
  assert.deepEqual(values('tw:bg-brand/50', prefixed), { 'background-color': ['color_rgba8', [255, 0, 0, 128]] });
  assert.deepEqual(values('tw:bg-accent', prefixed), { 'background-color': ['color_rgba8', [255, 0, 0, 255]] });
  assert.deepEqual(values('tw:w-4', prefixed), { width: ['milli_px', 16000] });
  assert.deepEqual(reasons('tw:bg-lost', prefixed), ['V1 has no CSS variables, and --color-brand is not in the theme']);
  // Only a variable that another class can set is one that the rule reads.
  assert.deepEqual([...translate('tw:text-lg', prefixed).rules[0].links.reads.keys()], ['--tw-leading']);
  assert.equal(translate('w-4', prefixed).isKnown, false);
});

test('a utility with several rules', async () => {
  const own = await loadTranslator(`
    @theme { --number: 12px; }
    @utility outer { --number: 8px; height: 1px; @media (width >= 40rem) { width: var(--number); } }
    @utility inner { width: var(--number); @media (width >= 40rem) { --number: 8px; } }
    @utility each { --number: 8px; width: var(--number); @media (width >= 40rem) { height: 2px; } }
    @utility hidden-outside { border-style: none; @media (width >= 40rem) { border-width: 2px; } }
    @utility hidden-inside { border-width: 2px; @media (width >= 40rem) { border-top-style: hidden; } }
    @utility solid { border-style: solid; border-width: 1px; @media (width >= 40rem) { border-width: 2px; } }`);
  const css = name => translate(name, own).rules.flatMap(rule => rule.entries.map(({ property, value }) =>
    [...rule.conditions.map(conditionText), contract.properties[property - 1].css, value].join(' ')));
  // Which value counts depends on the condition of the other rule.
  assert.deepEqual(css('outer'), ['height 1000']);
  assert.deepEqual(reasons('outer', own), ['V1 has no CSS variables', 'another rule of the class sets --number']);
  assert.deepEqual(css('inner'), []);
  assert.deepEqual(css('each'), ['width 8000', 'sm height 2000']);
  const shared = 'another rule of the class sets this border too';
  assert.deepEqual([css('hidden-outside'), reasons('hidden-outside', own)], [[], [shared, shared]]);
  assert.deepEqual([css('hidden-inside'), reasons('hidden-inside', own)], [[], [shared, shared]]);
  assert.deepEqual(css('solid').slice(3), ['border-left-width 1000', 'sm border-top-width 2000', 'sm border-right-width 2000', 'sm border-bottom-width 2000', 'sm border-left-width 2000']);
});

test('the order of the rules', async () => {
  const orders = (names, translator) => [...translator.translate(names).values()].map(({ rules }) => rules.map(({ order }) => order));
  assert.deepEqual(orders(['w-4', 'md:flex', 'w-2', 'p-3'], plain), [[1], [3], [0], [2]]);
  // The app adds to a class of Tailwind, and the rule of w-2 stands between the two rules.
  const own = await loadTranslator('@utility w-4 { display: flex; } @utility w-* { height: --value(integer)px; }');
  assert.deepEqual(orders(['w-4', 'w-2'], own), [[0, 2, 4], [1, 3]]);
  assert.deepEqual(own.translate(['w-4', 'w-2']).get('w-4').rules.map(({ entries }) => entries.map(({ value }) => value)), [[2], [4000], [16000]]);
  assert.deepEqual(own.translate(['w-4!', 'w-2!']).get('w-4!').gaps.map(({ css }) => css),
    ['display: flex !important', 'height: 4px !important', 'width: calc(var(--spacing) * 4) !important']);
  const same = await loadTranslator('@utility w-4 { width: 9px; }');
  assert.deepEqual(orders(['w-40', 'w-4', 'w-2'], same), [[2], [1], [0]]);
  // With nothing between them they are one rule.
  assert.deepEqual(orders(['md:w-4', 'p-1', 'flex'], own), [[2], [1], [0]]);
  assert.deepEqual(own.translate(['md:w-4', 'md:w-2']).get('md:w-4').rules.map(({ conditions }) => conditions.map(conditionText)), [['md'], ['md'], ['md']]);
  assert.deepEqual(own.translate(['peer-focus:w-4', 'peer-focus:w-2']).get('peer-focus:w-4').gaps.map(({ css, reason }) => [css, reason])[0],
    ['display: flex', 'V1 has no condition for :is(:where(.peer):focus ~ .peer-focus\\:w-4)']);
  // Names that sort before and after one with the same properties.
  for (const [first, second] of [['w-4', 'w-40'], ['w-3.5', 'w-4'], ['w-4', 'w-[4px]']]) {
    const [[a], [b]] = orders([first, second], plain);
    assert.ok(a < b, `${first} ${second}`);
  }
});

test('variables that another element or stylesheet sets', async () => {
  for (const prefix of ['', 'tw']) {
    const start = prefix && `${prefix}:`, name = prefix ? '--tw-far' : '--far';
    const own = await loadTranslator(`@theme ${prefix && 'prefix(tw)'} { --near: 1px; } @theme reference { --far: 7px; }`);
    assert.deepEqual(reasons(`${start}[width:var(${name},3px)]`, own), [`V1 has no CSS variables, and the theme only refers to ${name}`]);
    assert.deepEqual(values(`${start}[width:var(${name.replace('far', 'near')},3px)]`, own), { width: ['milli_px', 1000] });
  }
  // `border-none` on a parent sets it, and only `border` keeps it from the children.
  const others = name => [`V1 has no CSS variables, and other classes of the page can change ${name}`];
  assert.deepEqual(reasons('[display:var(--tw-border-style,flex)]'), others('--tw-border-style'));
  assert.deepEqual(reasons('border'), []);
  // `translate-x-1` on any element gives it an initial value on all of them.
  assert.deepEqual(reasons('[width:var(--tw-translate-x,5px)]'), others('--tw-translate-x'));
  assert.deepEqual(values('[width:var(--tw-leading,5px)]'), { width: ['milli_px', 5000] });
  // The theme sets it on the root element, and `leading-6` keeps that from every element.
  for (const [theme, start] of [['@theme { --tw-border-style: flex; --tw-leading: 3px; }', ''], ['@theme prefix(tw) { --border-style: flex; --leading: 3px; }', 'tw:']]) {
    const own = await loadTranslator(`${theme} @utility tight { --tw-leading: 5px; width: var(--tw-leading); }`);
    assert.deepEqual(translate(`${start}tight`, own).rules[0].entries.map(({ value }) => value), [5000]);
    assert.deepEqual(reasons(`${start}[display:var(--tw-border-style,grid)]`, own), others('--tw-border-style'));
    assert.deepEqual(reasons(`${start}text-sm`, own), others('--tw-leading'));
    assert.deepEqual(reasons(`${start}leading-6`, own), []);
  }
  // Only Tailwind's own names are special.
  assert.deepEqual(reasons('[width:var(--tw-mine,3px)]'), ['V1 has no CSS variables, and --tw-mine is not in the theme']);
});

test('variables of the theme that Tailwind writes', async () => {
  const own = await loadTranslator(String.raw`
    @theme { --number: 12; --half\.5: 13; --number\/1: 14; --number\/a\ b: 15; --back\\slash: 16; --back: 17; --hidden: calc(1*var(--number)); --shown: calc(1 * var(--number)); }
    @utility with-space { z-index: var(--number\/a\ b); }
    @utility tight { z-index: calc(1*var(--number)); }
    @utility loose { z-index: calc(1* var(--number)); }
    @utility lines { z-index: calc(1 *\r\n var(\r\n--number\r\n)); }`.replaceAll('\\r\\n', '\r\n'));
  const written = ['[z-index:var(--number)]', '[z-index:var(--number/**/)]', '[z-index:var(/**/--number)]', '[z-index:var(/**/_--number_/**/,2)]',
    '[z-index:CALC(var(--number))]', '[z-index:calc(1*var(--number))]', '[z-index:var(--number,VAR(--number))]', '[z-index:var(--tw-leading,calc(VAR(--number)))]', 'z-(--shown)', 'loose', 'lines'];
  for (const name of written) assert.deepEqual(values(name, own), { 'z-index': ['int32', 12] }, name);
  // Each name means exactly that variable, whatever characters it has.
  const special = { '--half\\.5': 13, '--number\\/1': 14, '--numb\\65r\\/1': 14, '--back\\\\slash': 16 };
  for (const [name, number] of Object.entries(special)) assert.deepEqual(values(`z-(${name})`, own), { 'z-index': ['int32', number] }, name);
  assert.deepEqual(values('with-space', own), { 'z-index': ['int32', 15] });
  const called = await loadTranslator('@theme { --unused: unset; --size: theme(spacing.4, var(--unused)); --spacing-brand: --spacing(3); --color-half: --alpha(#ff0000 / 50%); }');
  assert.deepEqual(values('w-[var(--size,3px)]', called), { width: ['milli_px', 16000] });
  assert.deepEqual(values('w-brand', called), { width: ['milli_px', 12000] });
  assert.deepEqual(values('bg-half', called), { 'background-color': ['color_rgba8', [255, 0, 0, 128]] });
  assert.deepEqual(values('w-(--©)', await loadTranslator('@theme { --©: 5px; }')), { width: ['milli_px', 5000] });
  // The browser does not have these, as Tailwind reads `1*var` as the name of a function.
  const missing = ['[z-index:VAR(--number)]', String.raw`[z-index:v\61r(--number)]`, `[z-index:var(/*'*/--number/*'*/)]`, 'z-(--hidden)', 'tight', '[z-index:max(var(--tw-leading,1),VAR(--number))]'];
  for (const name of missing) assert.deepEqual(reasons(name, own), ['Tailwind does not see that the class uses --number'], name);
});

test('utilities of the app', async () => {
  const own = await loadTranslator(`
    @theme { --number: 12; --pair: 1px 2px; --base: 3px; --same: var(--base); --from-page: var(--tw-leading, 4px); --x: unset; --y: INHERIT; --z: r\\65vert; --of-x: var(--x); --empty: var(--x, initial); --loud: 3px !IMPORTANT; }
    @utility cut { display: grid; -webkit-line-clamp: 2; width: 5px; }
    @utility upright { display: grid; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    @utility uncut { display: block; -webkit-line-clamp: unset; }
    @utility strong-box { display: grid; display: -webkit-box !important; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
    @utility strong-grid { display: grid !important; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
    @utility local { --number: 5px; width: var(--number); }
    @utility escaped { --b\\61se: 5px; w\\69 DTH: var(--bas\\65); Height: 1Fr; width x: 6px; }
    @utility own-style { --tw-border-style: 37px; --tw-mine: solid; border-style: solid; width: 5px; }
    @utility like-border { --tw-border-style: solid; border-style: solid; }
    @utility preset { --tw-border-style: initial; display: var(--tw-border-style, grid); }
    @utility escaped-words { --number: \\69nitial; w\\69 dth: var(--number, 7px); display: fl\\65 x; opacity: s\\69n(1); border-style: n\\6fne; border-top-width: 2px; }
    @utility kelvin { bac\u212aground-color: red; display: bloc\u212a; }
    @utility root { --base: 5px; width: var(--same); }
    @utility root-later { width: var(--same); @media (width >= 40rem) { --base: 9px; } }
    @utility root-too { --base: var(--same); width: var(--base); }
    @utility spaced { z-index: var( --number ); }
    @utility hidden-first { border-style: none; border-width: 2px; border-top-style: solid; }
    @utility strong { --number: 6px !important; --number: 7px; width: var(--number); }
    @utility loud { --number: 6px ! Important; --number: 7px; width: var(--number); height: var(--loud); opacity: 1!IMPORTANT; }
    @utility chain { --number: var(--x, initial); width: var(--empty, 20px); height: var(--number, 8px); }
    @utility chain-up { --number: var(--x, inherit); width: var(--number, 8px); }
    @utility unset { --number: initial; width: var(--number, 8px); height: var(--number); }
    @utility parent { --number: inherit; width: var(--number, 8px); }
    @utility aside { --tw-aside: 2px !important; height: 5px; }
    @utility beside { --tw-beside: 2px; height: 5px; }
    @utility root-later { width: var(--same); @media (width >= 40rem) { --base: 9px; } }
    @utility nested { --other: var(--number); --number: 9px; width: var(--other); }`);
  assert.deepEqual(values('cut', own), { display: ['enum', 4], 'max-lines': ['int32', 2], width: ['milli_px', 5000] });
  assert.deepEqual(values('uncut', own), { display: ['enum', 3], 'max-lines': ['enum', 1001] });
  const width = name => translate(name, own).rules.flatMap(rule => rule.entries).map(({ property, value }) => [contract.properties[property - 1].css, value]);
  assert.deepEqual(width('upright'), [['display', 4], ['max-lines', 2]]);
  // Only the declarations that count make a clamp, and no important one is dropped without a word.
  assert.deepEqual(width('strong-box'), [['display', 4], ['max-lines', 3]]);
  assert.deepEqual(reasons('strong-box', own), ['V1 has no !important', '-webkit-box-orient is not planned']);
  assert.deepEqual(width('strong-grid'), [['max-lines', 3]]);
  assert.deepEqual(reasons('strong-grid', own), ['V1 has no !important']);
  assert.deepEqual(values('line-clamp-[calc(1+2)]'), values('line-clamp-3'));
  // Without a number of lines there is no clamp, and the box stays.
  for (const name of ['line-clamp-[none]', 'line-clamp-[-1]']) assert.ok(reasons(name).includes('-webkit-box-orient is not planned'), name);
  assert.deepEqual(reasons('line-clamp-3!'), Array(4).fill('V1 has no !important'));
  assert.deepEqual(reasons('leading-6!'), Array(2).fill('V1 has no !important'));
  assert.deepEqual([width('aside'), reasons('aside', own)], [[['height', 5000]], ['V1 has no !important']]);
  // Children inherit both, unlike the ones that Tailwind registers. Only its own border-solid needs no gap.
  assert.deepEqual([width('own-style'), reasons('own-style', own)], [[['width', 5000]], ['V1 has no CSS variables', 'V1 has no CSS variables']]);
  assert.deepEqual([reasons('like-border', own), reasons('border-solid', own)], [['V1 has no CSS variables'], []]);
  assert.deepEqual([width('beside'), reasons('beside', own)], [[['height', 5000]], ['V1 has no CSS variables']]);
  assert.deepEqual(reasons('leading-6'), []);
  assert.deepEqual(width('local'), [['width', 5000]]);
  assert.deepEqual([width('loud'), reasons('loud', own)], [[['width', 6000], ['height', 3000]], ['V1 has no !important', 'V1 has no CSS variables', 'V1 has no !important']]);
  assert.deepEqual(width('chain'), [['width', 20000], ['height', 8000]]);
  assert.deepEqual(reasons('chain-up', own), ['V1 has no CSS variables', 'V1 has no CSS variables, and --number is inherit']);
  // `border` on any element makes `solid` of `initial`.
  assert.deepEqual(reasons('preset', own), ['V1 has no CSS variables', 'V1 has no CSS variables, and other classes of the page can change --tw-border-style']);
  assert.deepEqual(width('escaped'), [['width', 5000]]);
  assert.deepEqual(width('escaped-words'), [
    ['width', 7000], ['display', 2], ['border-top-width', 0], ['border-right-width', 0], ['border-bottom-width', 0], ['border-left-width', 0],
  ]);
  assert.deepEqual([translate('kelvin', own).rules, reasons('kelvin', own).length], [[], 2]);
  assert.deepEqual(reasons('escaped-words', own), ['V1 has no CSS variables', 'V1 cannot calculate with sin()']);
  assert.deepEqual(translate('escaped', own).gaps.map(({ css }) => css), [String.raw`--b\61se: 5px`, 'Height: 1Fr', 'width x: 6px']);
  // The theme stands on the root element and doesn't see the other value.
  assert.deepEqual(width('root'), [['width', 3000]]);
  assert.deepEqual(width('root-too'), [['width', 3000]]);
  for (const name of ['x', 'y', 'z', 'of-x']) assert.deepEqual(values(`w-[var(--${name},9px)]`, own), { width: ['milli_px', 9000] });
  assert.deepEqual(width('root-later'), [['width', 3000]]);
  // A class of that element can set the other one.
  assert.deepEqual(reasons('w-(--from-page)', own), ['V1 has no CSS variables, and other classes of the page can change --tw-leading']);
  assert.deepEqual(reasons('leading-(--from-page)', own), reasons('w-(--from-page)', own));
  assert.deepEqual(width('root-later'), [['width', 3000]]);
  assert.deepEqual(width('strong'), [['width', 6000]]);
  assert.deepEqual(width('unset'), [['width', 8000]]);
  assert.deepEqual(width('nested'), [['width', 9000]]);
  assert.deepEqual(reasons('parent', own), ['V1 has no CSS variables', 'V1 has no CSS variables, and --number is inherit']);
  for (const argument of ['--number+2px', '--number*2', '1,--number', 'number', '--', '']) {
    assert.match(reasons(`[z-index:var(${argument})]`, own)[0], / needs one name$/, argument);
    // Also in a fallback that is not used.
    assert.match(reasons(`[z-index:var(--number,x(var(${argument})))]`, own)[0], / needs one name$/, argument);
    assert.match(reasons(`[z-index:var(--number,[var(${argument})])]`, own)[0], / needs one name$/, argument);
  }
  assert.deepEqual(values('hidden-first', own), {
    'border-top-width': ['milli_px', 2000], 'border-right-width': ['milli_px', 0], 'border-bottom-width': ['milli_px', 0], 'border-left-width': ['milli_px', 0],
  });
  assert.deepEqual(reasons('[z-index:var(--number,1_!_2)]', own), ['the fallback of --number is not valid']);
  for (const text of ['1/*', '"1', 'var(--number,[(1/*)*/])']) {
    assert.deepEqual(reasons(`[z-index:${text}]`, own), [`${text} is not valid CSS`]);
  }
  assert.deepEqual(values('[z-index:var(--number,)]', own), { 'z-index': ['int32', 12] });
  assert.deepEqual(values('w-[calc((var(--base)_+_2px)*2)]', own), { width: ['milli_px', 10000] });
  assert.deepEqual(values('spaced', own), { 'z-index': ['int32', 12] });
  assert.deepEqual(values('m-(--pair)', own), values('m-[1px_2px]'));
  // In a browser the two stay two tokens.
  assert.equal(translate('[width:var(--number)px]', own).gaps.length, 1);
  assert.equal(translate('[padding:var(--number)px]', own).gaps.length, 1);
});
