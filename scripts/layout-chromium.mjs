#!/usr/bin/env node
/**
 * Asks Chromium where the boxes of the test pages are. The answers are kept in
 * `layout/v1/chromium.json`, and `scripts/compare-layout.mjs` compares them with `pkg/layout`.
 *
 * Usage:
 *   node scripts/layout-chromium.mjs CHROMIUM          # ask again and write the answers
 *   node scripts/layout-chromium.mjs CHROMIUM --check  # compare this Chromium with the record, write nothing
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './style-contract.mjs';
import { STEPS, VIEWPORT, htmlOf, loadCases, randomPage } from './layout-pages.mjs';
import { testFont } from './test-font.mjs';

const RECORD_PATH = 'layout/v1/chromium.json';

/** The seeds of the random pages in the record. */
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

/** All pages of the record: the cases by name, then random ones by seed. */
export function recordedPages() {
  return [
    ...loadCases().map(({ name, page }) => ({ name, page })),
    ...SEEDS.map((seed) => ({ name: `random ${seed}`, page: randomPage(seed) })),
  ];
}

export function loadRecord() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RECORD_PATH), 'utf8'));
}

/**
 * Runs in the page. A box is relative to its parent, and one outside of the flow to its containing block. One that is not
 * displayed is null. If one can scroll in a box, four numbers more say how far.
 *
 * A `sticky` box is where the flow puts it. `shifts` says how far it moves from there after each of `steps`, in which every
 * box is scrolled by this part of the way. It has null for a box that the window scrolls, because that is larger here.
 */
function ask(pages, steps) {
  const host = document.getElementById('host');
  const holds = (style, fixed) => style.translate !== 'none' || (!fixed && style.position !== 'static');
  const holderOf = (element) => {
    const { position } = getComputedStyle(element);
    let above = element.parentElement;
    if (position !== 'absolute' && position !== 'fixed') return above;
    while (above !== host && !holds(getComputedStyle(above), position === 'fixed')) above = above.parentElement;
    return above;
  };
  // How far one can scroll to the left, up, to the right and down, or nothing.
  const scrollOf = (element) => {
    const [across, down] = [element.scrollWidth - element.clientWidth, element.scrollHeight - element.clientHeight];
    if (across === 0 && down === 0) return [];
    element.scrollTo(-1e7, -1e7);
    const [isBack, isUp] = [element.scrollLeft < 0, element.scrollTop < 0];
    element.scrollTo(0, 0);
    return [isBack ? across : 0, isUp ? down : 0, isBack ? 0 : across, isUp ? 0 : down];
  };
  const isScroller = (element) => /auto|scroll|hidden/.test(getComputedStyle(element).overflow);
  const scrollerOf = (element) => {
    let above = holderOf(element);
    while (above !== host && !isScroller(above)) above = holderOf(above);
    return above;
  };
  // From the parent, without what that is scrolled by.
  const placeOf = (element) => {
    const { parentElement } = element;
    const [box, parent] = [element, parentElement].map((each) => each.getBoundingClientRect());
    return [box.x - parent.x + parentElement.scrollLeft, box.y - parent.y + parentElement.scrollTop];
  };
  return pages.map((html) => {
    host.innerHTML = html;
    const elements = [...host.querySelectorAll('div, canvas')];
    const sticky = elements.filter((element) => getComputedStyle(element).position === 'sticky');
    for (const element of sticky) element.classList.add('in-place');
    const boxes = elements.map((element) => {
      if (element.getClientRects().length === 0) return null;
      const [box, holder] = [element, holderOf(element)].map((each) => each.getBoundingClientRect());
      return [box.x - holder.x, box.y - holder.y, box.width, box.height];
    }).map((box, i) => (box === null || elements[i].tagName === 'CANVAS' ? box : [...box, ...scrollOf(elements[i])]));
    if (sticky.length === 0) return { boxes };
    const places = sticky.map(placeOf);
    for (const element of sticky) element.classList.remove('in-place');
    const shifts = steps.map((part) => {
      for (const [i, box] of boxes.entries()) {
        const [left, up, right, down] = (box?.slice(4) ?? []).map((most) => Math.trunc(Math.max(most - 1, 0) * part));
        if (down !== undefined) elements[i].scrollTo(right - left, down - up);
      }
      return sticky.map((element, i) => (element.getClientRects().length === 0 || scrollerOf(element) === host
        ? null : placeOf(element).map((value, axis) => value - places[i][axis])));
    });
    return { boxes, shifts };
  });
}

/** The boxes of each page in px, and the shifts of its `sticky` boxes if there are any. */
export function askChromium(executable, pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-chromium-'));
  try {
    const file = path.join(dir, 'page.html');
    // The pages stand in a frame, because `vw` and `vh` are parts of the window. `overflow` keeps it free of scrollbars.
    // In the style contract every box is border-box and every border solid. Layout gives scrollbars no space.
    const frame = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Test; src: url(data:font/ttf;base64,${testFont().toString('base64')}) }
html { overflow: hidden }
body { margin: 0 }
#host { width: ${VIEWPORT.width}px; height: ${VIEWPORT.height}px }
#host { display: flow-root; font-size: 0; line-height: 0; translate: 0px }
#host div, #host canvas { font: 20px/20px Test; display: flow-root; box-sizing: border-box; border: 0 solid; scrollbar-width: none }
#host .in-place { position: relative !important; inset: auto !important }
</style><body><div id="host"></div><script>
${ask}
const answer = (value) => { parent.document.body.textContent = 'answers:' + encodeURIComponent(JSON.stringify(value)) + ':end'; };
document.fonts.load('20px Test').then(([font]) => answer(font ? ask(${JSON.stringify(pages.map((page) => htmlOf(page)))}, ${JSON.stringify(STEPS)}) : 'no font'))
  .catch((error) => answer(String(error)));
</script>`;
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><body><iframe width="${VIEWPORT.width}" height="${VIEWPORT.height}" style="border:0"
 srcdoc="${frame.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`);
    const html = execFileSync(executable, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`,
      '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(file).href,
    ], { encoding: 'utf8', timeout: 50_000, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = html.match(/answers:([^\s']*):end/);
    if (!match) throw new Error('Chromium gave no answers');
    const answers = JSON.parse(decodeURIComponent(match[1]));
    if (typeof answers === 'string') throw new Error(`Chromium failed: ${answers}`);
    return answers;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** One line for each page, so that a change is easy to read. */
const format = ({ browser, pages }) => `{
  "browser": ${JSON.stringify(browser)},
  "pages": [
${pages.map((page) => `    ${JSON.stringify(page)}`).join(',\n')}
  ]
}
`;

function main() {
  const [executable, ...rest] = process.argv.slice(2);
  if (executable === undefined || executable.startsWith('--') || rest.some((arg) => arg !== '--check')) {
    console.error('Usage: node scripts/layout-chromium.mjs CHROMIUM [--check]');
    process.exit(2);
  }
  const browser = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const pages = recordedPages();
  const answers = askChromium(executable, pages.map(({ page }) => page));
  const record = { browser, pages: pages.map(({ name, page }, i) => ({ name, page, ...answers[i] })) };
  if (!rest.includes('--check')) {
    fs.writeFileSync(path.join(REPO_ROOT, RECORD_PATH), format(record));
    console.log(`ok: recorded ${pages.length} pages from ${browser}`);
    return;
  }
  const recorded = loadRecord();
  const wrong = record.pages.filter((page, i) => JSON.stringify(page) !== JSON.stringify(recorded.pages[i]));
  if (wrong.length > 0 || recorded.pages.length !== pages.length) {
    console.error(`FAIL: ${browser} and the record of ${recorded.browser} disagree on ${wrong.map(({ name }) => name).join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${browser} agrees with the record of ${recorded.browser} on ${pages.length} pages`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
