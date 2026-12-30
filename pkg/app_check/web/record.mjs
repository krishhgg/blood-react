#!/usr/bin/env node
/**
 * Runs the apps of steps.mjs in Chromium, and writes down what is where after each step of a user.
 * `scripts/compare-app.mjs` compares that with our own host.
 *
 *   node pkg/app_check/web/record.mjs CHROMIUM
 *
 * Install packages/tailwind, core and cli first.
 */
import fs from 'node:fs';
import { join } from 'node:path';
import { versionOf } from '../../../packages/tailwind/test/browser.mjs';
import { runInChromium } from './chromium.mjs';
import { writePng } from './png.mjs';
import { APPS } from './steps.mjs';

const HERE = join(import.meta.dirname, '..');
const executable = process.argv[2];
if (!executable) throw new Error('usage: node pkg/app_check/web/record.mjs CHROMIUM');
const browser = versionOf(executable);

for (const app of APPS) {
  const { entry, record: file, size, pictures } = app;
  const record = [];
  await runInChromium(executable, app, async ({ name, actions, nodes, written, isComposing, takePicture }) => {
    if (pictures[name]) fs.writeFileSync(join(HERE, pictures[name]), writePng(await takePicture()));
    record.push({ name, actions, nodes, written, isComposing });
  });
  const lines = record.map(({ name, actions, nodes, written, isComposing }) => `    {"name": ${JSON.stringify(name)}, "actions": ${JSON.stringify(actions)}, "written": ${JSON.stringify(written)}, ${isComposing ? '"composes": true, ' : ''} "nodes": [\n${nodes.map(node => `      ${JSON.stringify(node)}`).join(',\n')}\n    ]}`);
  fs.writeFileSync(join(HERE, file), `{\n  "browser": ${JSON.stringify(browser)},\n  "size": ${JSON.stringify(size)},\n  "steps": [\n${lines.join(',\n')}\n  ]\n}\n`);
  console.log(`ok: recorded ${record.length} steps of ${entry} from ${browser}`);
}
