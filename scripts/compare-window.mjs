#!/usr/bin/env node
/**
 * Compares pictures of the first app in a real window with Chromium on the same system, so that the texts have the
 * same font and take the same room. Boxes, borders, corners and colors count, and the px of texts do not.
 *
 *   node scripts/compare-window.mjs CHROMIUM PICTURE...
 *
 * A picture is called as its step in pkg/app_check/web/steps.mjs, such as `1-start.png`, and `1-start@2x.png` with two
 * px for each CSS px. Build the app with demos/first-app/build.sh first. With `--test-font` the pictures have the font
 * of pkg/app_check, and with `--save FOLDER` those of Chromium are kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { versionOf } from '../packages/tailwind/test/browser.mjs';
import { runInChromium } from '../pkg/app_check/web/chromium.mjs';
import { addSurroundings, comparePictures } from '../pkg/app_check/web/pictures.mjs';
import { readPng, writePng } from '../pkg/app_check/web/png.mjs';
import { WINDOWS } from '../pkg/app_check/web/steps.mjs';

const { values: { 'test-font': hasTestFont, save }, positionals: [executable, ...files] } = parseArgs({
  allowPositionals: true,
  options: { 'test-font': { type: 'boolean', default: false }, save: { type: 'string' } },
});
if (files.length === 0) throw new Error('usage: node scripts/compare-window.mjs CHROMIUM PICTURE...');

const waiting = new Map(files.map((file) => [path.basename(file, '.png'), file]));
let failed = 0;
for (const scale of [1, 2]) {
  const ending = scale === 1 ? '' : `@${scale}x`;
  for (const app of WINDOWS) {
    if (!app.steps.some(({ name }) => waiting.has(name + ending))) continue;
    await runInChromium(executable, { ...app, scale, hasTestFont }, async ({ name, nodes, takePicture }) => {
      const file = waiting.get(name + ending);
      if (!file) return;
      waiting.delete(name + ending);
      const expected = await takePicture();
      if (save) fs.writeFileSync(path.join(save, `${name}${ending}-chromium.png`), writePng(expected));
      const { summary, wrong } = comparePictures(readPng(fs.readFileSync(file)), expected, addSurroundings(nodes), { scale });
      console.log(`${name}${ending}: ${summary}`);
      if (!wrong) return;
      failed++;
      console.error(`${name}${ending}: ${wrong}`);
    });
  }
}
for (const [name, file] of waiting) {
  failed++;
  console.error(`${file}: no step is called ${name}`);
}
if (failed > 0) process.exitCode = 1;
else console.log(`ok: ${files.length} pictures are as in ${versionOf(executable)}`);
