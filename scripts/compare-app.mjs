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

const record = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'pkg/app_check/first-app.json'), 'utf8'));
const colorOf = (value) => [24, 16, 8, 0].map((shift) => (value / 2 ** shift) & 255);
const areNear = (found, expected, tolerance) => found.every((each, i) => Math.abs(each - expected[i]) <= tolerance);
const isColor = (found, expected) => (expected[3] === 0 ? found[3] === 0 : areNear(found, expected, 1));

function readNode(line) {
  const [kind, ...words] = line.split(' ');
  const numbers = words.map(Number);
  const rect = numbers.slice(0, 4);
  if (kind === 'text') return { rect, color: colorOf(numbers[4]), size: numbers[5] / 1000, weight: numbers[6], text: words.slice(7).join(' ') };
  return { kind, rect, fill: colorOf(numbers[4]), radius: numbers[5] / 1000, border: numbers[6] / 1000, border_color: colorOf(numbers[7]) };
}

/** What differs in a node, as text. */
function differencesOf(found, expected) {
  const wrong = [];
  const check = (name, isSame) => { if (!isSame) wrong.push(`${name} ${JSON.stringify(found[name])}, in Chromium ${JSON.stringify(expected[name])}`); };
  if ((found.text === undefined) !== (expected.text === undefined)) return ['another kind of node'];
  if (expected.text !== undefined) {
    for (const name of ['text', 'size', 'weight']) check(name, found[name] === expected[name]);
    check('color', isColor(found.color, expected.color));
    check('rect', areNear(found.rect, expected.rect, TOLERANCE_OF_TEXT));
    return wrong;
  }
  check('rect', areNear(found.rect, expected.rect, TOLERANCE));
  check('fill', isColor(found.fill, expected.fill));
  check('radius', found.radius === expected.radius);
  check('border', expected.border.every((width) => width === found.border));
  if (expected.border.some((width) => width > 0)) check('border_color', isColor(found.border_color, expected.border_color));
  return wrong;
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-app-'));
  try {
    const program = path.join(dir, 'app-check');
    execFileSync('blood', ['build', 'breact.app_check.main', '-o', program, '--release'], { cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const steps = Buffer.from([`size ${record.size.join(' ')}`, 'look'].join('\n'));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(steps.length);
    const run = spawnSync(program, { input: Buffer.concat([length, steps, fs.readFileSync(path.join(REPO_ROOT, 'demos/first-app/dist/app.js'))]), encoding: 'utf8', timeout: 55_000 });
    const lines = run.stdout.split('\n').filter((line) => line !== '');
    const notes = lines.filter((line) => line.startsWith('note '));
    if (run.status !== 0 || notes.length > 0) throw new Error(`the program ended with ${run.signal ?? run.status}\n${notes.join('\n')}\n${run.stderr}`);
    const [{ name, nodes }] = record.steps;
    let wrong = lines.length === nodes.length ? 0 : 1;
    if (wrong) console.error(`${name}: ${lines.length} nodes, in Chromium ${nodes.length}`);
    lines.forEach((line, i) => {
      for (const difference of nodes[i] ? differencesOf(readNode(line), nodes[i]) : []) {
        wrong++;
        console.error(`${name}: node ${i} (${nodes[i].text ?? nodes[i].kind}): ${difference}`);
      }
    });
    if (wrong > 0) process.exitCode = 1;
    else console.log(`ok: ${nodes.length} nodes are where ${record.browser} has them`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
