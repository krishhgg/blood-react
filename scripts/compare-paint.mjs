#!/usr/bin/env node
/**
 * Compares the slow painter of `pkg/paint_check` with Chromium: random scenes of boxes with borders and round corners, in
 * groups that move, clip and fade. The tests of `pkg/paint_check` compare the tables of the real painter with the slow one.
 *
 *   node scripts/compare-paint.mjs                                    # the recorded pictures, no browser needed
 *   node scripts/compare-paint.mjs --chromium PATH [--first SEED] [--write]
 *
 * A picture has 48 scenes. --write records the ones of the seeds from 1. Texts are not in it. It needs `blood` on PATH.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readPng } from './png.mjs';
import { randomFrom } from './random-commits.mjs';
import { REPO_ROOT } from './style-contract.mjs';
import { spawnWithInput } from './tree-check.mjs';

const [SIDE, COLUMNS, ROWS] = [96, 8, 6];
const SCALES = [1, 2];
const AROUND = [-2, -1, 0, 1, 2];
const recordOf = (scale) => path.join(REPO_ROOT, `paint/v1/chromium-${scale}x.png`);

/**
 * How far a channel may be off, from 0 to 255. A px is flat if no round edge is within 2 px. Of the others, 99 % have to
 * be within a limit, and all within a higher one. Chromium's software smoothing is rough: with a border, the same outer
 * corner looks otherwise. In the record that is 71 at most, and in other scenes up to 173.
 */
const [FLAT_LIMIT, CURVED_LIMIT] = [3, 30];
const [WORST_IN_RECORD, WORST_LIVE] = [80, 190];

/** Lengths are in 1/1000 px. They are whole quarters, because Chromium counts in 1/64 px. */
function randomScene(seed) {
  const { below, chance, pick } = randomFrom(seed);
  const length = (from, to) => (chance(0.5) ? 1000 * (from + below(to - from)) : 250 * (4 * from + below(4 * (to - from))));
  const color = () => below(2 ** 24) * 256 + (chance(0.6) ? 255 : below(256));
  const rect = () => [length(-20, 80), length(-20, 80), length(1, 90), length(1, 90)];
  const four = (limit) => pick([() => [0, 0, 0, 0], () => Array(4).fill(length(0, limit)), () => Array.from({ length: 4 }, () => length(0, limit))])();
  const groups = [];
  const boxes = [];
  const open = [0];
  for (let i = 5 + below(20); i > 0; i--) {
    const kind = below(8);
    if (kind < 2 && open.length < 6) {
      groups.push({ parent: open.at(-1), x: length(-20, 20), y: length(-20, 20), opacity: chance(0.5) ? 1000 : below(1000), clip: chance(0.4) ? null : { rect: rect(), radius: four(40) } });
      open.push(groups.length);
    } else if (kind === 2) {
      if (open.length > 1) open.pop();
    } else {
      const box = { group: open.at(-1), rect: rect(), radius: four(40), fill: color(), border: four(12), borderColor: color() };
      // CSS makes a box larger if its borders do not fit.
      for (const [from, to, size] of [[0, 2, box.rect[3]], [1, 3, box.rect[2]]]) if (box.border[from] + box.border[to] > size - 1000) box.border[from] = box.border[to] = 0;
      boxes.push(box);
    }
  }
  return { background: color(), groups, boxes };
}

const encode = ({ background, groups, boxes }) => [
  background, groups.length,
  ...groups.flatMap(({ parent, x, y, opacity, clip }) => [parent, x, y, opacity, clip ? 1 : 0, ...(clip ? [...clip.rect, ...clip.radius] : Array(8).fill(0))]),
  ...boxes.flatMap(({ group, rect, radius, fill, border, borderColor }) => [group, ...rect, ...radius, fill, ...border, borderColor]),
].join(' ');

const css = (color) => `#${color.toString(16).padStart(8, '0')}`;
const px = (lengths) => lengths.map((length) => `${length / 1000}px`).join(' ');
const place = ([x, y, width, height]) => `left:${x / 1000}px;top:${y / 1000}px;width:${width / 1000}px;height:${height / 1000}px`;

/** The boxes of a group follow each other, so its elements are open from the first one to the last. */
function htmlOf({ background, groups, boxes }) {
  const pathOf = (group) => (group === 0 ? [] : [...pathOf(groups[group - 1].parent), group]);
  const start = ({ x, y, opacity, clip }) => (clip
    ? `<div style="${place(clip.rect)};overflow:hidden;border-radius:${px(clip.radius)};opacity:${opacity / 1000}"><div style="${place([x - clip.rect[0], y - clip.rect[1], 0, 0])}">`
    : `<div style="${place([x, y, 0, 0])};opacity:${opacity / 1000}"><div>`);
  let html = `<div style="background:${css(background)};width:100%;height:100%"></div>`;
  let open = [];
  for (const box of [...boxes, { group: 0 }]) {
    const wanted = pathOf(box.group);
    const shared = open.findIndex((group, i) => group !== wanted[i]);
    const kept = shared < 0 ? open.length : shared;
    html += '</div></div>'.repeat(open.length - kept) + wanted.slice(kept).map((group) => start(groups[group - 1])).join('');
    open = wanted;
    if (box.rect) html += `<div style="${place(box.rect)};border-radius:${px(box.radius)};background:${css(box.fill)};border:solid ${css(box.borderColor)};border-width:${px(box.border)}"></div>`;
  }
  return html;
}

function takePicture(chromium, scenes, scale) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-chromium-'));
  try {
    const [page, picture] = [path.join(dir, 'page.html'), path.join(dir, 'picture.png')];
    const cells = scenes.map((scene, i) => `<section style="left:${(i % COLUMNS) * SIDE}px;top:${Math.floor(i / COLUMNS) * SIDE}px">${htmlOf(scene)}</section>`);
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>
body { margin: 0; background: white }
section { position: absolute; overflow: hidden; width: ${SIDE}px; height: ${SIDE}px }
div { position: absolute; box-sizing: border-box }
</style>${cells.join('\n')}`);
    execFileSync(chromium, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb', `--user-data-dir=${path.join(dir, 'profile')}`,
      `--force-device-scale-factor=${scale}`, `--window-size=${COLUMNS * SIDE},${ROWS * SIDE}`, `--screenshot=${picture}`, pathToFileURL(page).href,
    ], { timeout: 50_000, stdio: 'ignore' });
    return fs.readFileSync(picture);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Red, green, blue, and whether an edge goes through it, for each px of each scene. */
function draw(program, scenes, scale) {
  const run = spawnWithInput(program, [], `${scale * 1000}\n${scenes.map(encode).join('\n')}\n`);
  if (run.error) throw run.error;
  const lines = run.stdout.split('\n').slice(0, -1);
  if (run.status !== 0 || lines.length !== scenes.length) throw new Error(`the program ended with ${run.status ?? run.signal} in scene ${lines.length}\n${run.stderr}`);
  return lines.map((line) => Buffer.from(line, 'hex'));
}

function main() {
  const { values: options } = parseArgs({ options: { chromium: { type: 'string' }, first: { type: 'string', default: '1' }, write: { type: 'boolean', default: false } } });
  const first = Number(options.first);
  if (first !== 1 && (!options.chromium || options.write)) throw new Error('only the seeds from 1 are recorded');
  const scenes = Array.from({ length: COLUMNS * ROWS }, (_, i) => randomScene(first + i));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-check-'));
  const worstLimit = options.chromium && first !== 1 ? WORST_LIVE : WORST_IN_RECORD;
  let failed = false;
  try {
    const program = path.join(dir, 'paint-check');
    const built = spawnSync('blood', ['build', 'breact.paint_check.main', '-o', program, '--release'], { cwd: REPO_ROOT, encoding: 'utf8' });
    if (built.status !== 0) throw new Error(`the build failed:\n${built.error ?? built.stdout + built.stderr}`);
    for (const scale of SCALES) {
      const png = options.chromium ? takePicture(options.chromium, scenes, scale) : fs.readFileSync(recordOf(scale));
      const { width, size, pixels } = readPng(png);
      const side = SIDE * scale;
      if (width !== side * COLUMNS || pixels.length !== width * side * ROWS * size) throw new Error(`the picture at scale ${scale} has another size`);
      const counts = { flat: [], curved: [] };
      draw(program, scenes, scale).forEach((found, i) => {
        let worst = [0];
        for (let at = 0; at < side * side; at++) {
          const [x, y] = [at % side, Math.floor(at / side)];
          const there = ((Math.floor(i / COLUMNS) * side + y) * width + (i % COLUMNS) * side + x) * size;
          const isCurved = (dx, dy) => x + dx >= 0 && x + dx < side && y + dy >= 0 && y + dy < side && found[((y + dy) * side + x + dx) * 4 + 3] === 1;
          const isNear = AROUND.some((dy) => AROUND.some((dx) => isCurved(dx, dy)));
          const kind = isNear ? 'curved' : 'flat';
          let off = 0;
          for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(found[at * 4 + c] - pixels[there + c]));
          counts[kind][off] = (counts[kind][off] ?? 0) + 1;
          if (!isNear && off > worst[0]) worst = [off, x, y, [...found.subarray(at * 4, at * 4 + 3)], [...pixels.subarray(there, there + 3)]];
        }
        const [off, x, y, ours, theirs] = worst;
        if (off <= FLAT_LIMIT) return;
        failed = true;
        console.error(`seed ${first + i} at scale ${scale}: the px at ${x},${y} is ${ours}, in Chromium ${theirs}`);
      });
      for (const kind of ['flat', 'curved']) {
        const total = counts[kind].reduce((sum, each) => sum + (each ?? 0), 0);
        const sorted = [0.5, 0.99, 1].map((part) => { let left = Math.ceil(total * part); return counts[kind].findIndex((each) => (left -= each ?? 0) <= 0); });
        console.log(`scale ${scale}: ${total} ${kind} px, off by ${sorted[0]} (median), ${sorted[1]} (99 %), ${sorted[2]} (most)`);
        if (kind === 'flat' || (sorted[1] <= CURVED_LIMIT && sorted[2] <= worstLimit)) continue;
        failed = true;
        console.error(`at scale ${scale}, px at round edges are off by too much: the limits are ${CURVED_LIMIT} for 99 % and ${worstLimit} for all`);
      }
      if (options.write && !failed) {
        fs.mkdirSync(path.dirname(recordOf(scale)), { recursive: true });
        fs.writeFileSync(recordOf(scale), png);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
  else console.log(`ok: ${scenes.length} scenes look as in Chromium`);
}

main();
