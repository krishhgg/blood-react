#!/usr/bin/env node
/**
 * Runs the first app without a window: React in QuickJS, the tree, styles, layout, texts and the scene. After each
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
import { addSurroundings, comparePictures } from '../pkg/app_check/web/pictures.mjs';
import { readPng } from '../pkg/app_check/web/png.mjs';
import { APPS } from '../pkg/app_check/web/steps.mjs';
import { REPO_ROOT } from './style-contract.mjs';

/** In 1/1000 px. Chromium rounds the height of a font, and places letters on whole px. */
const TOLERANCE = 20;
const TOLERANCE_OF_TEXT = 1000;
/** How far outside of a scroller the host may leave out boxes. */
const REACH = 300_000;

const colorOf = (value) => [24, 16, 8, 0].map((shift) => (value / 2 ** shift) & 255);
const areNear = (found, expected, tolerance) => found.every((each, i) => Math.abs(each - expected[i]) <= tolerance);
const isColor = (found, expected) => (expected[3] === 0 ? found[3] === 0 : areNear(found, expected, 1));

function readNode(line) {
  const [kind, ...words] = line.split(' ');
  const numbers = words.map(Number);
  const rect = numbers.slice(0, 4);
  if (kind === 'none') return null;
  if (kind === 'text') return { rect, color: colorOf(numbers[4]), size: numbers[5] / 1000, weight: numbers[6], text: words.slice(7).join(' ') };
  return { rect, fill: colorOf(numbers[4]), radius: numbers[5] / 1000, border: numbers.slice(6, 10).map((width) => width / 1000), border_color: colorOf(numbers[10]), letters: words.slice(11).join(' ') };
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
  if (expected.kind === 'input') check('letters', found.letters === (expected.value || expected.placeholder).replaceAll(' ', ''));
  if (expected.border.some((width) => width > 0)) check('border_color', isColor(found.border_color, expected.border_color));
  return wrong;
}

/** What differs after a step. */
function compareNodes(lines, nodes) {
  const wrong = lines.filter((line) => line.startsWith('note '));
  const found = lines.filter((line) => !line.startsWith('note '));
  if (found.length !== nodes.length) wrong.push(`${found.length} nodes, in Chromium ${nodes.length}`);
  else found.forEach((line, i) => wrong.push(...differencesOf(readNode(line), nodes[i]).map((each) => `node ${i} (${nodes[i].text ?? nodes[i].kind}): ${each}`)));
  return wrong;
}

/** Whether every step is as in Chromium, but for the known mistakes, which must be there. */
function compareApp(program, { entry, record: file, pictures, findings }, dir) {
  const { browser, size, steps } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'pkg/app_check', file), 'utf8'));
  const app = path.join(dir, `${file}.js`);
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'packages/cli/dist/packages/cli/src/main.js'), 'build', path.join(REPO_ROOT, entry), '--out', app], { stdio: 'inherit' });
  const words = Buffer.from([`size ${size.join(' ')}`, ...steps.flatMap(({ name, actions }) => [...actions.map((action) => action.flat().join(' ')), ...(pictures[name] ? ['draw'] : []), 'look'])].join('\n'));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(words.length);
  const run = spawnSync(program, { input: Buffer.concat([length, words, fs.readFileSync(app)]), encoding: 'utf8', maxBuffer: 2 ** 26, timeout: 55_000 });
  if (run.status !== 0) throw new Error(`the program ended with ${run.signal ?? run.status}\n${run.stderr}`);
  const looks = run.stdout.split('done\n').slice(0, -1).map((text) => text.trimEnd().split('\n'));
  let failed = 0;
  let count = 0;
  steps.forEach(({ name, nodes }, i) => {
    const picture = pictures[name] && looks[i].shift();
    const differences = compareNodes(looks[i], addSurroundings(nodes));
    if (picture) {
      const [, width, height, hex] = picture.split(' ');
      const drawn = { width: Number(width), height: Number(height), rgb: Buffer.from(hex, 'hex') };
      const { summary, wrong } = comparePictures(drawn, readPng(fs.readFileSync(path.join(REPO_ROOT, 'pkg/app_check', pictures[name]))), addSurroundings(nodes));
      console.log(`${pictures[name]}: ${summary}`);
      if (wrong) differences.push(`${pictures[name]}: ${wrong}`);
    }
    const known = findings[name];
    const unknown = known ? differences.filter((each) => !known.looks.test(each)) : differences;
    if (known && differences.length === 0) unknown.push(`as in Chromium now, so this is no finding any more: ${known.what}`);
    else if (known) console.log(`known mistake after "${name}": ${known.what} (${differences.length} differences)`);
    else count += nodes.length;
    for (const each of unknown) console.error(`${name}: ${each}`);
    if (unknown.length > 0) failed++;
  });
  if (failed > 0) console.error(`${entry}: ${failed} of ${steps.length} steps differ`);
  else console.log(`ok: ${entry}: ${steps.length - Object.keys(findings).length} steps with ${count} nodes are as in ${browser}`);
  return failed === 0;
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-app-'));
  try {
    const program = path.join(dir, 'app-check');
    execFileSync('blood', ['build', 'breact.app_check.main', '-o', program, '--release'], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (!APPS.map((app) => compareApp(program, app, dir)).every(Boolean)) process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
