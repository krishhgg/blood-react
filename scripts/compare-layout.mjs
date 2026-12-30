#!/usr/bin/env node
/**
 * Compares the boxes of `pkg/layout` with the ones of Chromium.
 *
 *   node scripts/compare-layout.mjs [--write]                             # the recorded pages, no browser needed
 *   node scripts/compare-layout.mjs --chromium PATH [--first SEED] [--seeds N]  # more random pages
 *   node scripts/compare-layout.mjs --measure                             # times layout
 *
 * The program also lays out each page with delayed text and after random changes, and checks that
 * the boxes are the same. It needs `blood` on PATH.
 *
 * The first form also checks that `pages_fixture.blood` has the exact boxes that the program gave. The
 * tests of pkg/layout_check compare them on native and the VM. --write updates the file.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from './style-contract.mjs';
import { LEFT_OUT, VIEWPORT, boxesOf, encodePage, hasLostMargins, randomPage } from './layout-pages.mjs';
import { askChromium, loadRecord, recordedPages } from './layout-chromium.mjs';

const FIXTURE_PATH = 'pkg/layout_check/src/pages_fixture.blood';

/** For a build and for a run of the program, in ms. */
const TIMEOUT = 300_000;

/** Chromium counts in 1/64 px and layout in 1/1000 px. */
const EXACT = 0.02;

/**
 * Chromium cuts each length to 1/64 px, and in these recorded pages that adds up to more than `EXACT`. A page that no longer
 * needs its line fails too.
 */
const ROUNDED = 0.04;
const ROUNDED_PAGES = {
  'random 58': 'places after two gaps of 10% of a height that is the sum of cut ones',
  'random 110': 'two gaps of 33.3vw, both cut',
  'random 125': 'places after two shares of free space beside a margin of 25%, all cut',
  'random 152': '120% of 120% of a width, both cut',
  'random 185': 'a place after two gaps of 33.3vw, both cut',
};

/** In a live comparison a page with a larger difference fails. The ones above `EXACT` are counted. */
const LIVE = 0.1;

function buildProgram(dir, ...flags) {
  const out = path.join(dir, 'layout-check');
  const built = spawnSync('blood', ['build', 'breact.layout_check.main', '-o', out, '--release', ...flags], { cwd: REPO_ROOT, encoding: 'utf8', timeout: TIMEOUT });
  if (built.status !== 0) throw new Error(`the build failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

/** One line for each page, which is encoded. */
function runProgram(program, pages) {
  const run = spawnSync(program, [], { input: pages.join(''), encoding: 'utf8', maxBuffer: 1 << 28, timeout: TIMEOUT });
  const lines = run.stdout.split('\n').slice(0, -1);
  if (run.status !== 0 || lines.length !== pages.length) {
    throw new Error(`the program ended with ${run.status ?? run.signal} on page ${lines.length}: ` +
      `${JSON.stringify(pages[lines.length])}\n${run.stderr}`);
  }
  return lines;
}

const parseBoxes = (line) => (line === '' ? [] : line.split(' ').map((box) =>
  (box === '-' ? null : box.split(',').map((value) => Number(value) / 1000))));

/** Browsers give whole px for how far one can scroll, and round them in more than one way. */
const SCROLL = 1.01;
/** The boxes of the cases stand on whole px. */
const SCROLL_IN_CASES = 0.51;

/** Whether one can scroll as far as expected. Where Chromium leaves margins out, it can be further. */
function scrollsAsFar(box, found, expected, tolerance) {
  const canBeMore = hasLostMargins(box);
  return [4, 5, 6, 7].every((i) => {
    const more = (found[i] ?? 0) - (expected[i] ?? 0);
    return more >= -tolerance && (more <= tolerance || canBeMore);
  });
}

/** What is wrong with the shifts of the `sticky` boxes, or null. After the boxes, a line has them for each step. */
function shiftsDifferenceOf({ shifts = [] }, lines, tolerance) {
  const found = lines.map((line) => parseBoxes(line.trim()));
  const step = shifts.findIndex((expected, i) => expected.length !== found[i]?.length || expected.some((shift, j) => (shift === null || found[i][j] === null
    ? shift !== found[i][j] : shift.some((value, axis) => !(Math.abs(value - found[i][j][axis]) <= tolerance)))));
  if (step < 0 && found.length === shifts.length) return null;
  return `step ${step} of the sticky boxes: expected ${JSON.stringify(shifts[step])}, found ${JSON.stringify(found[step])}`;
}

/** What is wrong with a line for a page, or null. */
function differenceOf(expectation, line, tolerance, scroll = SCROLL) {
  if (/^[a-z]/.test(line)) return line;
  const { page, boxes: expected } = expectation;
  const [first, ...steps] = line.split(' |');
  const found = parseBoxes(first);
  const boxes = boxesOf(page);
  const wrong = expected.findIndex((box, i) => (box === null || found[i] === null
    ? box !== found[i] : box.slice(0, 4).some((value, j) => !(Math.abs(value - found[i][j]) <= tolerance))
      || !scrollsAsFar(boxes[i].box, found[i], box, scroll)));
  if (wrong < 0 && found.length === expected.length) return shiftsDifferenceOf(expectation, steps, tolerance);
  return `box ${wrong} (${boxes[wrong]?.box[0]}): expected ${JSON.stringify(expected[wrong])}, found ${JSON.stringify(found[wrong])}`;
}

/** Chromium cuts each length to 1/64 px, so a width that is made of several others can be this many of them off. */
const MOST_CUTS = 3;

/** Whether the boxes agree with a little more or less room for each line. Then a text just fits, or just does not. */
function isAtEdge(program, page) {
  const rooms = Array.from({ length: 2 * MOST_CUTS + 1 }, (_, i) => i - MOST_CUTS);
  const inputs = rooms.map((room) => `0 ${room}\n${encodePage(page)}`);
  return runProgram(program, inputs).some((line) => differenceOf(page, line, LIVE) === null);
}

/**
 * Whether the boxes agree when the lengths in `vw` and `vh` are cut to 1/64 px, as Chromium does before it adds them up. In
 * a window of 437px, three gaps of 10vw in each of three equal columns are 9 cuts of 0.0125px.
 */
function hasSummedCuts(program, page) {
  const cut = (_, number, axis) => `${Math.trunc((number * (axis === 'w' ? VIEWPORT.width : VIEWPORT.height) / 100) * 64) / 64}px`;
  const text = JSON.stringify(page.page);
  const other = text.replace(/(-?[\d.]+)[sld]?v([wh])/g, cut);
  return other !== text && differenceOf(page, runProgram(program, [encodePage({ ...page, page: JSON.parse(other) })])[0], LIVE) === null;
}

/**
 * Whether only the scroll sizes differ, on a page where a box without a width or a height has a little of it in Chromium. It
 * comes from cutting: three rows of 50/3 px leave 1/64 px to an empty fourth one. Such a box counts for scrolling, and one
 * without an area does not.
 */
function hasSliver(page, line) {
  if (differenceOf(page, line, LIVE, Infinity) !== null) return false;
  const found = parseBoxes(line.split(' |')[0]);
  return page.boxes.some((box, i) => box !== null && [2, 3].some((side) => found[i][side] === 0 && box[side] > 0 && box[side] <= MOST_CUTS / 64));
}

/** Compares pages with the boxes they should have. Returns whether all agree. */
function compare(pages, lines, toleranceOf) {
  let failed = 0;
  for (const [i, page] of pages.entries()) {
    const { name } = page;
    const difference = differenceOf(page, lines[i], toleranceOf(name), name.startsWith('random') ? SCROLL : SCROLL_IN_CASES);
    if (difference === null) continue;
    failed++;
    if (failed <= 10) console.error(`FAIL: ${name}: ${difference}\n  ${JSON.stringify(page.page)}`);
  }
  if (failed > 0) console.error(`FAIL: ${failed} of ${pages.length} pages differ`);
  return failed === 0;
}

/** The recorded pages, if they are still the ones that `layout-pages.mjs` gives. */
function expectedPages() {
  const { pages } = loadRecord();
  if (JSON.stringify(pages.map(({ name, page }) => ({ name, page }))) !== JSON.stringify(recordedPages())) {
    throw new Error('the record has other pages; run scripts/layout-chromium.mjs');
  }
  return pages;
}

/** The cases, and enough random pages for a test that runs in the VM as well. */
function fixtureSource(pages, lines) {
  const kept = pages.map((page, i) => ({ ...page, line: lines[i] }))
    .filter(({ name }) => !name.startsWith('random') || Number(name.split(' ')[1]) <= 60);
  const quoted = (text) => JSON.stringify(text);
  return [
    '/// Generated by `scripts/compare-layout.mjs --write`. Do not edit manually.',
    '///',
    '/// The recorded pages and the exact boxes that layout gives. The script has compared them with the',
    '/// ones of Chromium.',
    'namespace breact.layout_check',
    '',
    'priv fn recorded_pages() -> Vec<(str, str, str)> {',
    '    let pages: Vec<(str, str, str)> = []',
    ...kept.map((page) =>
      `    pages.push((${quoted(page.name)}, ${quoted(encodePage(page).slice(0, -1))}, ${quoted(page.line)}))`),
    '    pages',
    '}',
    '',
  ].join('\n');
}

function compareRecorded(program, write) {
  const pages = expectedPages();
  const lines = runProgram(program, pages.map(encodePage));
  if (!compare(pages, lines, (name) => (name in ROUNDED_PAGES ? ROUNDED : EXACT))) return false;
  const needless = pages.filter((page, i) => page.name in ROUNDED_PAGES && differenceOf(page, lines[i], EXACT) === null);
  if (needless.length > 0) {
    console.error(`FAIL: ${needless.map(({ name }) => name).join(', ')} agree within ${EXACT} px; take them out of ROUNDED_PAGES`);
    return false;
  }
  const source = fixtureSource(pages, lines);
  const file = path.join(REPO_ROOT, FIXTURE_PATH);
  if (write) {
    fs.writeFileSync(file, source);
  } else if (fs.readFileSync(file, 'utf8') !== source) {
    console.error(`FAIL: ${FIXTURE_PATH} is out of date; run scripts/compare-layout.mjs --write`);
    return false;
  }
  const boxes = pages.reduce((sum, page) => sum + page.boxes.length, 0);
  console.log(`ok: ${pages.length} pages with ${boxes} boxes agree with the record within ${EXACT} px, ` +
    `except for ${Object.keys(ROUNDED_PAGES).join(', ')} within ${ROUNDED} px`);
  return true;
}

function compareLive(program, chromium, first, seeds) {
  const made = Array.from({ length: seeds }, (_, i) => ({ name: `random ${first + i}`, page: randomPage(first + i) }));
  const answers = askChromium(chromium, made.map(({ page }) => page));
  const asked = made.map((page, i) => ({ ...page, ...answers[i] }));
  const all = runProgram(program, asked.map(encodePage));
  const isRefused = (line) => line.startsWith('refused');
  const whyNot = (page, line) => {
    if (isRefused(line)) return 'refused';
    if (differenceOf(page, line, LIVE) === null) return null;
    if (hasSliver(page, line)) return 'a box without a size has 1/64 px of it in Chromium';
    if (hasSummedCuts(program, page)) return 'lengths in `vw` or `vh` that Chromium cuts add up to more';
    return isAtEdge(program, page) ? 'a line of text just fits or just does not' : null;
  };
  const reasons = asked.map((page, i) => whyNot(page, all[i]));
  const isOut = reasons.map((reason) => reason !== null);
  for (const [i, { name }] of made.entries()) {
    if (isOut[i] && !isRefused(all[i])) console.log(`not compared, ${reasons[i]}: ${name}`);
  }
  const pages = asked.filter((_, i) => !isOut[i]);
  const lines = all.filter((_, i) => !isOut[i]);
  if (!compare(pages, lines, () => LIVE)) return false;
  const rounded = pages.filter((page, i) => differenceOf(page, lines[i], EXACT) !== null).length;
  console.log(`ok: ${pages.length} of ${seeds} random pages from seed ${first} agree with Chromium within ${EXACT} px, ` +
    `${rounded} of them only within ${LIVE} px`);
  for (const what of new Set(all.filter(isRefused))) console.log(`${all.filter((line) => line === what).length} ${what}`);
  for (const what of Object.keys(LEFT_OUT)) console.log(`never made: ${what}`);
  return true;
}

/** A whole number from the command line. */
function numberOf(name, value, least) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < least) throw new Error(`--${name} needs a whole number from ${least} on, not ${value}`);
  return number;
}

function main() {
  const { values } = parseArgs({ options: {
    write: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
    chromium: { type: 'string' },
    first: { type: 'string', default: '1001' },
    seeds: { type: 'string', default: '2000' },
  } });
  const [first, seeds] = [numberOf('first', values.first, 0), numberOf('seeds', values.seeds, 1)];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-check-'));
  try {
    if (values.measure) {
      // As apps are built.
      const program = buildProgram(dir, '--lto=full');
      const run = spawnSync(program, [], { input: 'measure', stdio: ['pipe', 'inherit', 'inherit'] });
      if (run.status !== 0) process.exitCode = 1;
      return;
    }
    const program = buildProgram(dir);
    const agrees = values.chromium === undefined ? compareRecorded(program, values.write)
      : compareLive(program, values.chromium, first, seeds);
    if (!agrees) process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
