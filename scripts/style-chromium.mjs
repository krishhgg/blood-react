#!/usr/bin/env node
/**
 * Asks Chromium what the style contract claims about CSS: initial values, inheritance, accepted
 * and rejected values, and what percentages refer to. The answers are kept in
 * `style/v1/chromium.json`, and `scripts/style-contract.test.mjs` compares them with the contract.
 *
 * The record comes from Chromium 159 on Linux. On macOS the initial font family is another one.
 *
 * Usage:
 *   node scripts/style-chromium.mjs CHROMIUM          # ask again and write the answers
 *   node scripts/style-chromium.mjs CHROMIUM --check  # compare the contract with this Chromium, write nothing
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, accepts, loadContract } from './style-contract.mjs';

const RECORD_PATH = 'style/v1/chromium.json';

/** Wire values to try for every property, whether or not it accepts the kind. */
const SAMPLES = {
  milli_px: [-(2 ** 31), -1, 0, 5000],
  percent_milli: [-1, 0, 5000],
  float64: [-0.001, 0, 1.5, 2],
  int32: [-1, 0, 1, 1000, 1001, 10000, 10001],
  color_rgba8: [[1, 2, 3, 255], [0, 0, 0, 0]],
};
const FAMILIES = [
  'Noto Sans', '"Noto Sans", sans-serif', "'3a'", 'é', '""', '--brand', '-', 'Arial, serif foo', 'Arial, foo serif', 'a, revert-rule', 'a,,b', '3a', 'a, ', '',
  '"a\nb"', '"a\rb"', '"a\fb"', '"a, inherit, b"', 'a, inherit', 'a, default',
];

/** CSS values of a form that no wire value has yet. */
const OTHER_FORMS = { transform: ['rotate(10deg)'] };

/** No property has this keyword. Grid lines can have it as a name. */
const NO_KEYWORD = 'nonsense';

const cssNameOf = property => property.chromium ?? property.css;

function cssText(property, kind, value) {
  switch (kind) {
    case 'milli_px': return `${value / 1000}px`;
    case 'percent_milli': return `${value / 1000}%`;
    case 'color_rgba8': return `rgba(${value.slice(0, 3).join(', ')}, ${value[3] / 255})`;
    case 'int32': return property.css.startsWith('grid-template') ? `repeat(${value}, minmax(0, 1fr))` : `${value}`;
    default: return `${value}`;
  }
}

/** Each CSS value to try, and whether the contract expects Chromium to accept it. */
function expectedValues(contract, property) {
  const expected = new Map(property.accepts.string ? [] : [[NO_KEYWORD, false]]);
  for (const name of [...Object.keys(property.accepts.enum ?? {}), ...property.omitted ?? []]) expected.set(name, true);
  for (const [kind, values] of Object.entries(SAMPLES)) {
    // CSS writes 3 and 3.0 alike, so an integer says nothing new about a property that takes numbers.
    if (kind === 'int32' && property.accepts.float64) continue;
    for (const value of values) {
      if (kind === 'float64' && Number.isInteger(value) && !property.accepts.float64) continue;
      // CSS lets a length be written 0 without a unit.
      if (kind === 'int32' && value === 0 && !property.accepts.int32) continue;
      expected.set(cssText(property, kind, value), accepts(contract, property, kind, value));
    }
  }
  if (property.accepts.string) {
    for (const text of FAMILIES) expected.set(text, accepts(contract, property, 'string', text));
  }
  for (const text of OTHER_FORMS[property.css] ?? []) expected.set(text, false);
  const [[kind, value]] = Object.entries(property.initial);
  expected.set(cssText(property, kind, value), true);
  return expected;
}

/** What the page is asked. The record keeps it, so a change of the contract needs new answers. */
export function questions(contract) {
  return contract.properties.map(property => ({
    css: cssNameOf(property),
    values: [...expectedValues(contract, property).keys()],
    percent: property.accepts.percent_milli !== undefined,
    inherited: [
      ...property.accepts.percent_milli ? ['10%'] : [], ...property.inherits && property.accepts.float64 ? ['1.5'] : [],
    ],
    unknown: property.accepts.percent_milli?.unknown === undefined ? [] :
      ['10%', '0px', ...Object.keys(property.accepts.enum ?? {})],
  }));
}

/** 10% of each size on the page that `measure` builds. The main size depends on the direction. */
const TEN_PERCENT = {
  containing_block_width: 40,
  containing_block_height: 30,
  flex_container_main_size: { row: 40, column: 30 },
  own_content_width: 20,
  own_content_height: 10,
  own_border_box: 2.5, // what radii of 20px / 10px give; 20px gives 6 and 10px gives 0.5
  own_font_size: 4,
  parent_font_size: 2,
};

/** Runs in the page. */
function ask(list) {
  const host = document.body.appendChild(document.createElement('div'));
  const computed = (element, css) => getComputedStyle(element).getPropertyValue(css);
  const style = document.head.appendChild(document.createElement('style'));
  // The last two are hover:x and dark:x as Tailwind writes them: a selector with a state, then a media rule.
  style.textContent = '.flex{display:flex} .a[data-state]{z-index:1} @media all{.b{z-index:2}}';

  function answer({ css, values, percent, inherited, unknown }) {
    // Without a box, getComputedStyle gives the computed value and not the size after layout.
    // Transform needs a box, and the automatic minimum is only told apart from 0 in a flex item.
    const needsBox = ['transform', 'min-width', 'min-height'].includes(css);
    // The color tells currentcolor apart from black.
    host.innerHTML = `<div style="display:${needsBox ? 'block' : 'none'};color:rgb(7, 8, 9)">` +
      `<div class="${needsBox ? 'flex' : ''}"><div></div></div></div>`;
    const parent = host.firstChild.firstChild;
    const child = parent.firstChild;
    const set = (element, value) => {
      element.style.cssText = '';
      element.style.setProperty(css, value);
      if (element.style.length === 0) return null;
      if (css.startsWith('border')) element.style.borderStyle = 'solid';
      return computed(element, css);
    };
    const initial = set(child, 'initial');
    const answers = Object.fromEntries(values.map(value => [value, set(child, value)]));
    child.style.cssText = css.startsWith('border') ? 'border-style:solid' : '';
    const other = values.find(value => answers[value] !== null && answers[value] !== initial);
    const inherits = other === undefined ? null : set(parent, other) === computed(child, css);
    const result = { initial, inherits, values: answers };
    if (inherited.length > 0) {
      host.firstChild.style.fontSize = '20px';
      if (css !== 'font-size') child.style.fontSize = '40px';
      child.style.setProperty(css, 'inherit');
      result.inherited = Object.fromEntries(inherited.map(value => [value, (set(parent, value), computed(child, css))]));
    }
    if (percent) {
      const layouts = css === 'flex-basis' ? ['row', 'column'] : ['block', 'row'];
      result.ten_percent = Object.fromEntries(layouts.map(layout => [layout, measure(css, '10%', layout, '300px')]));
    }
    if (unknown.length > 0) {
      // Only in a column, `auto` is not the same as `content` or 0 for these two.
      const layouts = css === 'flex-basis' || css === 'min-height' ? ['column'] : ['block', 'row'];
      result.unknown = Object.fromEntries(unknown.map(value => [value, layouts.map(layout => measure(css, value, layout, 'auto'))]));
    }
    return result;
  }

  /**
   * The size in px that `value` gives to a 200 x 100 box in a 400px wide container. The container is a
   * block, or a flex container with the given direction.
   */
  function measure(css, value, layout, height) {
    const isUnknown = height === 'auto';
    const isGap = css.endsWith('-gap');
    const extra = {
      'width': 'width:auto', 'height': 'height:auto',
      'min-width': 'width:0', 'min-height': isUnknown ? 'height:auto;flex:0 1 0px' : 'height:0',
      'max-width': 'width:1000px', 'max-height': 'height:1000px',
      'flex-basis': 'height:200px', 'letter-spacing': 'width:auto',
      'row-gap': `display:flex;flex-direction:column;height:${isUnknown ? 'auto' : '100px'}`,
      'column-gap': 'display:flex',
    }[css] ?? '';
    const inset = ['top', 'right', 'bottom', 'left'].includes(css);
    host.innerHTML = `<div style="${layout === 'block' ? '' : `display:flex;flex-direction:${layout};`}align-items:flex-start;` +
      `width:400px;height:${height};padding:10px;font-size:20px">` +
      `<div style="box-sizing:border-box;flex:none;min-width:0;min-height:0;width:200px;height:100px;font-size:40px;` +
      `${inset ? 'position:relative;' : ''}${extra}">` +
      (css === 'letter-spacing' ? '<span>aaaa</span>' :
        '<div style="flex:none;width:50px;height:50px"></div>'.repeat(2)) + '</div></div>';
    const box = host.firstChild.firstChild;
    const rect = element => element.getBoundingClientRect();
    const before = rect(box);
    const textBefore = rect(box.firstChild).width;
    // This moves the box if `top` is auto, but not if it is 0.
    if (css === 'top' && isUnknown) box.style.bottom = '20px';
    box.style.setProperty(css, value);
    const after = rect(box);
    const [first, second] = [...box.children].map(rect);
    if (inset) return Math.abs(after.x - before.x) + Math.abs(after.y - before.y);
    if (isGap) return css === 'row-gap' ? second.top - first.bottom : second.left - first.right;
    if (css === 'letter-spacing') return Math.round((first.width - textBefore) * 16 / 4) / 16;
    if (css === 'flex-basis') return layout === 'row' ? after.width : after.height;
    if (css.endsWith('width')) return after.width;
    if (css.endsWith('height') && css !== 'line-height') return after.height;
    if (css === 'border-radius') {
      // How far down the rounded corner ends, 4px from the left edge, for hit testing.
      let y = 0;
      box.textContent = '';
      while (y < after.height && document.elementFromPoint(after.x + 4, after.y + y) !== box) y += 0.5;
      return y;
    }
    return parseFloat(computed(box, css));
  }

  host.innerHTML = '<div class="a b" data-state></div>';
  const stateBeatsMedia = computed(host.firstChild, 'z-index') === '1';
  return { state_beats_media: stateBeatsMedia, properties: Object.fromEntries(list.map(item => [item.css, answer(item)])) };
}

/** Whether everything that the page was asked about a property has an answer. */
function isComplete(asked, { initial, inherits, values = {}, ten_percent: percents = {}, inherited = {}, unknown = {} }) {
  const sizes = [...Object.values(percents), ...Object.values(unknown).flat()];
  return typeof initial === 'string' && typeof inherits === 'boolean' &&
    asked.values.every(value => values[value] !== undefined) &&
    asked.inherited.every(value => typeof inherited[value] === 'string') &&
    Object.keys(percents).length === (asked.percent ? 2 : 0) &&
    asked.unknown.every(value => unknown[value]?.length > 0) && sizes.every(Number.isFinite);
}

/**
 * Compares the answers with the contract. A difference that the contract lists must be exactly
 * the one found, and every listed difference must be found.
 */
export function compare(contract, record) {
  const problems = [];
  const used = new Set();
  const differs = (css, value, found) => {
    const listed = contract.differences.find(entry => entry.css.includes(css) && entry.values.includes(value));
    if (listed?.chromium === found) used.add(`${css} ${value}`);
    else problems.push(`${css}: ${value}: Chromium says ${JSON.stringify(found)}`);
  };
  if (JSON.stringify(record.questions) !== JSON.stringify(questions(contract))) {
    problems.push('the record answers other questions; run scripts/style-chromium.mjs');
  }
  if (record.answers.state_beats_media !== true) problems.push('conditions: a media rule beats a state rule');
  for (const property of contract.properties) {
    const { css } = property;
    const answer = record.answers.properties[cssNameOf(property)] ?? {};
    const asked = record.questions.find(item => item.css === cssNameOf(property));
    if (asked === undefined || !isComplete(asked, answer)) {
      problems.push(`${css}: an answer is missing`);
      continue;
    }
    for (const [text, expected] of expectedValues(contract, property)) {
      if (answer.values[text] === undefined) problems.push(`${css}: ${text}: not asked`);
      else if (expected !== (answer.values[text] !== null)) differs(css, text, answer.values[text] === null ? null : true);
    }
    const [[kind, value]] = Object.entries(property.initial);
    if (answer.initial !== answer.values[cssText(property, kind, value)]) differs(css, 'initial', answer.initial);
    if (answer.inherits !== property.inherits) differs(css, 'inherits', answer.inherits);
    const { float64: number, percent_milli: percent } = property.accepts;
    if (number?.clamp) {
      for (const sample of SAMPLES.float64) {
        const text = `${Math.min(Math.max(sample, number.min), number.max)}`;
        if (Number(answer.values[sample]) !== Number(text)) differs(css, `${sample}`, answer.values[sample]);
      }
    }
    // The page gives the parent a 20px font and the child a 40px one. Only percentages of a
    // font size are inherited as a length.
    const inherited = { '10%': percent?.of.endsWith('font_size') ? '2px' : '10%', 1.5: '60px' };
    for (const [value, found] of Object.entries(answer.inherited ?? {})) {
      if (found !== inherited[value]) differs(css, `${value} inherited`, found);
    }
    if (percent) {
      for (const [layout, found] of Object.entries(answer.ten_percent ?? {})) {
        if (found !== (TEN_PERCENT[percent.of][layout] ?? TEN_PERCENT[percent.of])) differs(css, `10% in ${layout}`, found);
      }
    }
    if (percent?.unknown !== undefined && answer.unknown !== undefined) {
      const found = value => JSON.stringify(answer.unknown[value]);
      if (found('10%') !== found(percent.unknown)) differs(css, '10% of an unknown size', found('10%'));
      // No page can do that for `bottom`: auto and 0 are the same where the height is unknown.
      if (css !== 'bottom' && found('0px') === found('auto')) problems.push(`${css}: the page can't tell 0px and auto apart`);
    }
  }
  for (const entry of contract.differences) {
    for (const css of entry.css) {
      for (const value of entry.values) {
        if (!used.has(`${css} ${value}`)) problems.push(`${css}: ${value}: listed as a difference, but none was found`);
      }
    }
  }
  return problems;
}

function askChromium(executable, list) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-chromium-'));
  try {
    const page = path.join(dir, 'page.html');
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><body><script>
${ask}
let answers;
try { answers = ask(${JSON.stringify(list)}); } catch (error) { answers = String(error); }
document.body.textContent = 'answers:' + encodeURIComponent(JSON.stringify(answers)) + ':end';
</script>`);
    const html = execFileSync(executable, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`,
      '--dump-dom', pathToFileURL(page).href,
    ], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = html.match(/answers:(\S*):end/);
    if (!match) throw new Error('Chromium gave no answers');
    const answers = JSON.parse(decodeURIComponent(match[1]));
    if (typeof answers === 'string') throw new Error(`Chromium failed: ${answers}`);
    return answers;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** One line for each property, so that a change is easy to read. */
function format({ browser, questions: asked, answers }) {
  const lines = object => Object.entries(object).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n');
  return `{
  "browser": ${JSON.stringify(browser)},
  "questions": [
${asked.map(item => `    ${JSON.stringify(item)}`).join(',\n')}
  ],
  "answers": {
    "state_beats_media": ${answers.state_beats_media},
    "properties": {
${lines(answers.properties)}
    }
  }
}
`;
}

function main() {
  const [executable, ...rest] = process.argv.slice(2);
  if (executable === undefined || executable.startsWith('--') || rest.some(arg => arg !== '--check')) {
    console.error('Usage: node scripts/style-chromium.mjs CHROMIUM [--check]');
    process.exit(2);
  }
  const contract = loadContract();
  const asked = questions(contract);
  const browser = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const record = { browser, questions: asked, answers: askChromium(executable, asked) };
  if (!rest.includes('--check')) fs.writeFileSync(path.join(REPO_ROOT, RECORD_PATH), format(record));
  const problems = compare(contract, record);
  for (const problem of problems) console.error(`  - ${problem}`);
  if (problems.length > 0) {
    console.error(`FAIL: ${browser} and the contract disagree`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${browser} agrees with the contract, apart from ${contract.differences.length} listed differences`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
