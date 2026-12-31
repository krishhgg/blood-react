#!/usr/bin/env node
/**
 * Compares which boxes lie under a point, in the scenes of `pkg/view` and in Chromium: the painting order,
 * clips with round corners, scrolling, `sticky`, `pointer-events` and `visibility`.
 *
 *   node scripts/compare-scene.mjs                                  # the recorded pages, no browser needed
 *   node scripts/compare-scene.mjs --chromium PATH [--first SEED] [--seeds N] [--write]
 *
 * --write records the answers for the tests of pkg/view_check. It needs `blood` on PATH.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './style-contract.mjs';
import { randomFrom } from './random-commits.mjs';

const FIXTURE_PATH = 'pkg/view_check/src/pages_fixture.blood';
const [WIDTH, HEIGHT, STEP, START] = [400, 300, 20, 7];
const AUTO = -9999;

const DISPLAY = ['none', 'flow-root', 'flex', 'inline-block'];
const POSITION = ['static', 'relative', 'absolute', 'fixed', 'sticky'];
const OVERFLOW = ['visible', 'hidden', 'clip', 'scroll', 'auto'];
const RECORDED = 60;

/** The boxes in the order of the page. The names of the fields are in the order of `read_box`. */
function randomPage(seed) {
  const random = randomFrom(seed);
  const { below, chance, pick } = random;
  const boxes = [];
  const length = () => 10 + below(171);
  // `around` says what the boxes around are, as far as it counts for this one.
  const add = (depth, parent, around) => {
    const isLeaf = depth > 4 || chance(0.35);
    // See `layout-engine.md` for three sticky boxes in each other.
    const position = chance(0.5) ? 0 : 1 + below(around.stickies < 2 && !around.isHalf ? 4 : 3);
    const display = chance(0.04) ? 0 : pick([1, 1, 1, 2, 3]);
    const isInLine = around.isInLine || DISPLAY[display] === 'inline-block';
    let [across, down] = chance(0.65) ? [0, 0] : [below(5), below(5)];
    // As the contract resolves them: next to an axis that scrolls, `visible` is `auto`, and `clip` stays.
    if (across === 0 && [1, 3, 4].includes(down)) across = 4;
    if (down === 0 && [1, 3, 4].includes(across)) down = 4;
    // Where a box scrolls on one axis and clips on the other, Chromium takes each axis of its own: a sticky box in it
    // can stick to two boxes, and only one that scrolls down stands on its bottom edge in a row. Layout does neither.
    if (isInLine && down === 2 && across !== 0 && across !== 2) down = 1;
    const isHalf = around.isHalf || (across !== 0 && down !== 0 && (across === 2) !== (down === 2));
    // How far one can scroll differs if a box is all left of the page, so there is none.
    const inset = () => (position === 0 || chance(0.3) ? AUTO : below(171) - 10);
    // A scene has no round corners between borders of different widths, or where only one axis clips.
    const [borderA, radius] = [chance(0.8) ? 0 : 10, chance(0.75) || (across === 0) !== (down === 0) ? 0 : pick([10, 30, 1000])];
    const box = {
      depth, display, position,
      z: chance(0.65) ? AUTO : below(5) - 2, opacity: chance(0.85) ? 100 : 50,
      isVisible: chance(0.1) ? 0 : parent?.isVisible ?? 1, isHit: chance(0.1) ? 0 : parent?.isHit ?? 1,
      across, down, width: isLeaf || chance(0.7) ? length() : AUTO, height: isLeaf || chance(0.5) ? length() : AUTO,
      marginTop: chance(0.7) ? 0 : below(71) - 50, marginLeft: chance(0.7) ? 0 : below(51) - 10,
      top: inset(), left: inset(), borderA, borderB: radius > 0 ? borderA : chance(0.8) ? 0 : 20,
      radius, scrollX: below(111), scrollY: below(111),
    };
    boxes.push(box);
    // Chromium finds a box that has lines also outside of its round corners.
    if (parent && DISPLAY[box.display] === 'inline-block') parent.radius = 0;
    if (!isLeaf) for (let i = below(4) + (depth === 1 ? 1 : 0); i > 0 && boxes.length < 14; i--) add(depth + 1, box, { stickies: around.stickies + (position === 4 ? 1 : 0), isHalf, isInLine });
    // Chromium counts an empty `relative` box for how far one can scroll where it would be without its insets, and
    // layout does not. So there is none.
    const isInFlow = (each) => each.depth === depth + 1 && each.display !== 0 && each.position !== 2 && each.position !== 3;
    if (position === 1 && box.height === AUTO && !boxes.slice(boxes.indexOf(box)).some(isInFlow)) box.height = length();
  };
  const scroll = { x: chance(0.5) ? 0 : below(191), y: chance(0.5) ? 0 : below(191) };
  for (let i = 1 + below(4); i > 0; i--) add(1, null, { stickies: 0, isHalf: false, isInLine: false });
  return { scroll, boxes };
}

/**
 * A scene has one tree of groups. If a box in a group with an opacity has its containing block outside of it, a scroller or
 * clip between the two still cuts it off, which it does not in CSS. Such pages are left out.
 */
function isBeyondGroups({ boxes }) {
  return boxes.some((box, i) => {
    if (box.position !== 2 && box.position !== 3) return false;
    let [depth, fades, cuts] = [box.depth, false, false];
    if (box.display === 0) return false;
    for (let at = i - 1; at >= 0; at--) {
      const above = boxes[at];
      if (above.depth >= depth) continue;
      depth = above.depth;
      if (box.position === 2 && above.position !== 0) return fades && cuts;
      if (above.across !== 0 || above.down !== 0) cuts = true;
      if (above.opacity < 100) fades = true;
    }
    // Only a `fixed` box that nothing on the way to the window cuts off stands there in both.
    return fades && (box.position === 2 || cuts);
  });
}

const encode = ({ scroll, boxes }) => `0 ${scroll.x} ${scroll.y}\n${boxes.map((box) => `${Object.values(box).join(' ')}\n`).join('')}`;

function htmlOf({ boxes }) {
  const px = (value) => (value === AUTO ? 'auto' : `${value}px`);
  let html = '';
  let depth = 0;
  for (const box of boxes) {
    html += '</div>'.repeat(Math.max(depth - box.depth + 1, 0));
    depth = box.depth;
    html += `<div style="display:${DISPLAY[box.display]};position:${POSITION[box.position]};z-index:${box.z === AUTO ? 'auto' : box.z};` +
      `opacity:${box.opacity / 100};visibility:${box.isVisible ? 'visible' : 'hidden'};pointer-events:${box.isHit ? 'auto' : 'none'};` +
      `overflow-x:${OVERFLOW[box.across]};overflow-y:${OVERFLOW[box.down]};width:${px(box.width)};height:${px(box.height)};` +
      `margin-top:${px(box.marginTop)};margin-left:${px(box.marginLeft)};top:${px(box.top)};left:${px(box.left)};` +
      `border-width:${box.borderA}px ${box.borderB}px ${box.borderB}px ${box.borderA}px;border-radius:${box.radius}px">`;
  }
  return html + '</div>'.repeat(depth);
}

/** Runs in the page. */
function ask(pages, width, height, step, start) {
  const host = document.getElementById('host');
  return pages.map(({ html, scroll, offsets }) => {
    host.innerHTML = html;
    const elements = [...host.querySelectorAll('div')];
    host.scrollTo(scroll.x, scroll.y);
    elements.forEach((element, i) => element.scrollTo(offsets[i].x, offsets[i].y));
    const rects = elements.map((element) => element.getBoundingClientRect());
    // Chromium also names the parent of a box in a line, even where the parent is not.
    const isIn = (i, x, y) => x >= rects[i].left && x < rects[i].right && y >= rects[i].top && y < rects[i].bottom;
    // It finds what the border of a clipping box hides.
    const borders = elements.map((element, i) => {
      const style = getComputedStyle(element);
      const [left, top] = [rects[i].left + element.clientLeft, rects[i].top + element.clientTop];
      return { cutsX: style.overflowX !== 'visible', cutsY: style.overflowY !== 'visible', left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
    });
    const isInBorder = (i, x, y) =>
      (borders[i].cutsX && ((x >= rects[i].left && x < borders[i].left) || (x >= borders[i].right && x < rects[i].right))) ||
      (borders[i].cutsY && ((y >= rects[i].top && y < borders[i].top) || (y >= borders[i].bottom && y < rects[i].bottom)));
    const under = (x, y) => {
      if (elements.some((_, i) => isInBorder(i, x, y))) return '?';
      return document.elementsFromPoint(x, y).map((element) => elements.indexOf(element))
        .filter((i) => i >= 0 && isIn(i, x, y)).map((i) => i + 1).join('.') || '-';
    };
    const points = [];
    for (let y = start; y < height; y += step) for (let x = start; x < width; x += step) points.push(under(x, y));
    return points.join(' ');
  });
}

function askChromium(executable, pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-chromium-'));
  try {
    const file = path.join(dir, 'page.html');
    const asked = pages.map((page) => ({ html: htmlOf(page), scroll: page.scroll, offsets: page.boxes.map(({ scrollX: x, scrollY: y }) => ({ x, y })) }));
    const frame = `<!doctype html><style>
* { scrollbar-width: none }
body { margin: 0; font-size: 0; line-height: 0 }
#host { position: relative; overflow: auto; width: ${WIDTH}px; height: ${HEIGHT}px }
div { box-sizing: border-box; border: 0 solid; flex-shrink: 0 }
</style><body><div id="host"></div><script>
${ask}
const answer = (value) => { parent.document.body.textContent = 'answers:' + encodeURIComponent(JSON.stringify(value)) + ':end'; };
onload = () => { try { answer(ask(${JSON.stringify(asked)}, ${WIDTH}, ${HEIGHT}, ${STEP}, ${START})); } catch (error) { answer(String(error)); } };
</script>`;
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><body><iframe width="${WIDTH}" height="${HEIGHT}" style="border:0"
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

function askBlood(pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-blood-'));
  try {
    const program = path.join(dir, 'view-check');
    const built = spawnSync('blood', ['build', 'breact.view_check.main', '-o', program, '--release'], { cwd: REPO_ROOT, encoding: 'utf8' });
    if (built.status !== 0) throw new Error(`the build failed:\n${built.error ?? built.stdout + built.stderr}`);
    const run = spawnSync(program, [], { input: pages.map((page) => `${page}\n`).join(''), encoding: 'utf8', maxBuffer: 1 << 28 });
    const lines = run.stdout.split('\n').slice(0, -1);
    if (run.status !== 0 || lines.length !== pages.length) {
      throw new Error(`the program ended with ${run.status ?? run.signal} on page ${lines.length}:\n${pages[lines.length]}\n${run.stderr}`);
    }
    return lines;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The recorded pages with their answers, as the fixture has them. */
function loadFixture() {
  const text = fs.readFileSync(path.join(REPO_ROOT, FIXTURE_PATH), 'utf8');
  return [...text.matchAll(/^    pages\.push\((.*)\)$/gm)].map(([, pair]) => JSON.parse(`[${pair.slice(1, -1)}]`));
}

const fixtureOf = (browser, pages) => `/// Generated by \`scripts/compare-scene.mjs --write\`. Do not edit manually.
///
/// Random pages, and which boxes ${browser} has under each point, from the front to the back.
namespace breact.view_check

priv fn recorded_pages() -> Vec<(str, str)> {
    let pages: Vec<(str, str)> = []
${pages.map(([page, answer]) => `    pages.push((${JSON.stringify(page)}, ${JSON.stringify(answer)}))\n`).join('')}    pages
}
`;

/** Points that only one side can answer: round edges and borders of clipping boxes. */
const without = (answer, other) => {
  const points = other.split(' ');
  return answer.split(' ').map((point, i) => (points[i] === '?' ? '?' : point)).join(' ');
};

/**
 * Chromium names a box with lines before its own turn, where a line of it is. So of those only the names are
 * compared, and not the order: they come last here.
 */
function withLinesLast({ boxes }, answer) {
  const above = [];
  const hasLines = new Set();
  boxes.forEach((box, i) => {
    above.length = box.depth - 1;
    const parent = above.at(-1);
    if (DISPLAY[box.display] === 'inline-block' && DISPLAY[boxes[parent - 1]?.display] !== 'flex') hasLines.add(String(parent));
    above.push(i + 1);
  });
  return answer.split(' ').map((point) => {
    const names = point.split('.');
    return [...names.filter((name) => !hasLines.has(name)), ...names.filter((name) => hasLines.has(name)).sort()].join('.');
  }).join(' ');
}

function report(names, pages, expected, found) {
  const wrong = names.filter((_, i) => expected[i] !== found[i]);
  for (const name of wrong.slice(0, 3)) {
    const i = names.indexOf(name);
    const [a, b] = [expected[i].split(' '), found[i].split(' ')];
    const perRow = Math.ceil((WIDTH - START) / STEP);
    const at = a.findIndex((point, j) => point !== b[j]);
    console.error(`${name}: at ${START + STEP * (at % perRow)},${START + STEP * Math.floor(at / perRow)} expected ${a[at]}, found ${b[at] ?? found[i]}\n${pages[i]}`);
  }
  return wrong;
}

const { values: options } = parseArgs({ options: {
  chromium: { type: 'string' }, first: { type: 'string', default: '1' }, seeds: { type: 'string', default: '2000' }, write: { type: 'boolean', default: false },
} });

if (options.chromium === undefined) {
  const recorded = loadFixture();
  const pages = recorded.map(([page]) => page);
  const expected = recorded.map(([, answer]) => answer);
  if (report(pages.map((_, i) => `recorded page ${i}`), pages, expected, askBlood(pages)).length > 0) process.exit(1);
  console.log(`ok: ${pages.length} recorded pages have the same boxes under all points`);
} else {
  const seeds = Array.from({ length: Number(options.seeds) }, (_, i) => Number(options.first) + i);
  const all = seeds.map((seed) => ({ seed, page: randomPage(seed) }));
  const asked = all.filter(({ page }) => !isBeyondGroups(page));
  const pages = asked.map(({ page }) => encode(page));
  const theirs = askChromium(options.chromium, asked.map(({ page }) => page));
  const ours = askBlood(pages);
  const expected = theirs.map((answer, i) => withLinesLast(asked[i].page, without(answer, ours[i])));
  const found = ours.map((answer, i) => withLinesLast(asked[i].page, without(answer, theirs[i])));
  const browser = execFileSync(options.chromium, ['--version'], { encoding: 'utf8' }).trim();
  const wrong = report(asked.map(({ seed }) => `seed ${seed}`), pages, expected, found);
  if (wrong.length > 0) {
    console.error(`FAIL: ${wrong.length} of ${asked.length} pages differ from ${browser}: ${wrong.slice(0, 20).join(', ')}`);
    process.exit(1);
  }
  const points = expected.flatMap((answer) => answer.split(' '));
  const edges = points.filter((point) => point === '?').length;
  if (edges > points.length / 10) throw new Error(`${edges} of ${points.length} points were not compared`);
  const depths = points.map((point) => (point === '-' ? 0 : point.split('.').length));
  console.log(`ok: ${asked.length} pages have the same boxes as ${browser} under ${points.length - edges} points (${edges} on round edges and borders left out), up to ${depths.reduce((a, b) => Math.max(a, b))} at one point; ` +
    `${all.length - asked.length} pages left out`);
  if (options.write) fs.writeFileSync(path.join(REPO_ROOT, FIXTURE_PATH), fixtureOf(browser, pages.slice(0, RECORDED).map((page, i) => [page, ours[i]])));
}
