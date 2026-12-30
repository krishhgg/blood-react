#!/usr/bin/env node
/**
 * Runs demos/first-app without a window: React in QuickJS, the tree, styles, layout, texts and the scene. After each
 * step of a user it compares what is where with the same app in Chromium with real Tailwind.
 *
 *   node scripts/compare-app.mjs
 *
 * The record of Chromium comes from pkg/app_check/web/record.mjs. Build the app with demos/first-app/build.sh first.
 * It needs `blood` on PATH.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './style-contract.mjs';

/** In 1/1000 px. Chromium rounds the height of a font, and places letters on whole px. */
const TOLERANCE = 20;
const TOLERANCE_OF_TEXT = 1000;
/** How far outside of a scroller the host may leave out boxes. */
const REACH = 300_000;

/** The steps from here on need typing, which the view cannot do yet. */
const NOT_YET = 'typed a text';

const HERE = path.join(REPO_ROOT, 'pkg/app_check');
const record = JSON.parse(fs.readFileSync(path.join(HERE, 'first-app.json'), 'utf8'));
const compared = record.steps.slice(0, record.steps.findIndex(({ name }) => name === NOT_YET));
const colorOf = (value) => [24, 16, 8, 0].map((shift) => (value / 2 ** shift) & 255);
const areNear = (found, expected, tolerance) => found.every((each, i) => Math.abs(each - expected[i]) <= tolerance);
const isColor = (found, expected) => (expected[3] === 0 ? found[3] === 0 : areNear(found, expected, 1));

function readNode(line) {
  const [kind, ...words] = line.split(' ');
  const numbers = words.map(Number);
  const rect = numbers.slice(0, 4);
  if (kind === 'none') return null;
  if (kind === 'text') return { rect, color: colorOf(numbers[4]), size: numbers[5] / 1000, weight: numbers[6], text: words.slice(7).join(' ') };
  return { rect, fill: colorOf(numbers[4]), radius: numbers[5] / 1000, border: numbers.slice(6, 10).map((width) => width / 1000), border_color: colorOf(numbers[10]) };
}

/** Whether the host has to have a node: one that has a size, and is not far outside of the box that scrolls it. */
function isNeeded({ rect: [x, y, width, height], window }) {
  if (width === 0 || height === 0) return false;
  return !window || (y < window[1] + window[3] + REACH && y + height > window[1] - REACH && x < window[0] + window[2] && x + width > window[0]);
}

/** What a line of `truncate` shows of a text, where Chromium only tells the whole of it. */
function cutText(expected) {
  const { text, size, rect: [x, y, width, height], line } = expected;
  const letter = size * 500;
  if (!line || width <= line[2]) return expected;
  const count = Math.floor(line[2] / letter) - 1;
  return { ...expected, text: `${text.slice(0, count)}…`, rect: [x, y, (count + 1) * letter, height] };
}

/** What differs in a node, as text. */
function differencesOf(found, node) {
  if (!found) return isNeeded(node) ? ['is not there'] : [];
  const expected = node.text === undefined ? node : cutText(node);
  const wrong = [];
  const check = (name, isSame) => { if (!isSame) wrong.push(`${name} ${JSON.stringify(found[name])}, in Chromium ${JSON.stringify(expected[name])}`); };
  if ((found.text === undefined) !== (expected.text === undefined)) return ['is another kind of node'];
  if (expected.text !== undefined) {
    // A space has no glyph. Its width shows in the place of the others.
    check('text', found.text === expected.text.replaceAll(' ', ''));
    for (const name of ['size', 'weight']) check(name, found[name] === expected[name]);
    check('color', isColor(found.color, expected.color));
    check('rect', areNear(found.rect, expected.rect, TOLERANCE_OF_TEXT));
    return wrong;
  }
  check('rect', areNear(found.rect, expected.rect, TOLERANCE));
  check('fill', isColor(found.fill, expected.fill));
  check('radius', found.radius === expected.radius);
  check('border', expected.border.every((width, i) => width === found.border[i]));
  if (expected.border.some((width) => width > 0)) check('border_color', isColor(found.border_color, expected.border_color));
  return wrong;
}

/** Prints what differs after a step, and returns how much. */
function compareNodes(name, lines, nodes) {
  const wrong = lines.filter((line) => line.startsWith('note '));
  const found = lines.filter((line) => !line.startsWith('note '));
  if (found.length !== nodes.length) wrong.push(`${found.length} nodes, in Chromium ${nodes.length}`);
  else found.forEach((line, i) => wrong.push(...differencesOf(readNode(line), nodes[i]).map((each) => `node ${i} (${nodes[i].text ?? nodes[i].kind}): ${each}`)));
  for (const each of wrong) console.error(`${name}: ${each}`);
  return wrong.length;
}

/** The record names only elements and texts. This adds the box that scrolls a node, and the line that a text is in. */
function addSurroundings(nodes) {
  let window = null;
  let line = null;
  return nodes.map((node) => {
    if (node.text !== undefined) return { ...node, window, line };
    line = node.rect;
    const own = { ...node, window };
    if (node.scrolls) window = node.rect;
    return own;
  });
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-app-'));
  try {
    const program = path.join(dir, 'app-check');
    execFileSync('blood', ['build', 'breact.app_check.main', '-o', program, '--release'], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const words = compared.flatMap(({ actions }) => [...actions.map((action) => action.flat().join(' ')), 'look']);
    const steps = Buffer.from([`size ${record.size.join(' ')}`, ...words].join('\n'));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(steps.length);
    const run = spawnSync(program, { input: Buffer.concat([length, steps, fs.readFileSync(path.join(REPO_ROOT, 'demos/first-app/dist/app.js'))]), encoding: 'utf8', timeout: 55_000 });
    if (run.status !== 0) throw new Error(`the program ended with ${run.signal ?? run.status}\n${run.stderr}`);
    const looks = run.stdout.split('done\n').slice(0, -1).map((text) => text.trimEnd().split('\n'));
    let count = 0;
    const failed = compared.filter(({ name, nodes }, i) => {
      count += nodes.length;
      return compareNodes(name, looks[i], addSurroundings(nodes)) > 0;
    });
    if (failed.length > 0) {
      console.error(`${failed.length} of ${compared.length} steps differ`);
      process.exitCode = 1;
    } else {
      console.log(`ok: after each of ${compared.length} steps (of ${record.steps.length} in the record), ${count} nodes are as ${record.browser} has them`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
