/**
 * Measures a frame from React to the display list, and the ways to read the tree without the lock. Layout
 * is a stand-in. Run it on an idle machine.
 *
 *   node adapters/quickjs/run-measure-frames.mjs [--react react18] [--frames N] [--calls N]
 *
 * `--frames` is for each number of changed nodes up to 100, and `--calls` for each way. It takes about a
 * minute.
 */
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.mjs';
import { programInput, withProgram } from './program.mjs';

const { values: options } = parseArgs({
  options: {
    react: { type: 'string', default: 'react19' }, frames: { type: 'string', default: '1000' }, calls: { type: 'string', default: '3000' },
  },
});
const measureFrames = 3; // The first word that the program reads.
const load = () => os.loadavg()[0].toFixed(1);

await withProgram({}, async program => {
  const script = await bundle(join(import.meta.dirname, 'measure-frames.mjs'), options.react, 'production');
  console.log(`${options.react}, ${os.cpus().length} CPUs`);
  const frames = Number(options.frames), calls = Number(options.calls);
  for (const what of [{ nodes: 1000, frames }, { nodes: 10_000, frames }, { nodes: 10_000, calls }, { nodes: 100_000, calls }, { nodes: 1000, storm: 3 }]) {
    const settings = Buffer.from(JSON.stringify(what));
    const before = load();
    const input = programInput([measureFrames, settings.length], Buffer.concat([settings, script]));
    const { status, signal } = spawnSync(program, { input, stdio: ['pipe', 'inherit', 'inherit'] });
    if (status !== 0) throw new Error(`the program ended with ${signal ?? status}`);
    console.log(`  load before ${before}, after ${load()}`);
  }
});
