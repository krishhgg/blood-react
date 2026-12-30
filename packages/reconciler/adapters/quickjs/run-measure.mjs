/**
 * Measures React and the bridge in QuickJS on the native lane. Run it on an idle machine.
 *
 *   node adapters/quickjs/run-measure.mjs [--react react18] [--seconds N] [--samples N] [--split]
 *
 * It takes six times `--seconds`, 30 by default, and about a minute more. With `--split` it measures only
 * which part the time of a commit goes to, with 1,000 `--samples` of each kind of commit.
 */
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.mjs';
import { programInput, withProgram } from './program.mjs';

const { values: options } = parseArgs({
  options: {
    react: { type: 'string', default: 'react19' }, seconds: { type: 'string', default: '30' }, samples: { type: 'string' },
    split: { type: 'boolean', default: false },
  },
});
const { react, split } = options;
const samples = Number(options.samples ?? (split ? 1000 : 10_000));
const measure = 2; // The first word that the program reads.
const load = () => os.loadavg().map(value => value.toFixed(1)).join(' ');

await withProgram({}, async program => {
  const script = await bundle(join(import.meta.dirname, split ? 'measure-split.mjs' : 'measure.mjs'), react, 'production', { timed: split });
  console.log(`${react}, ${os.cpus().length} CPUs`);
  const frames = [true, false].flatMap(inItems => (split ? [50, 200, 500] : [1, 10, 100]).map(changed => ({ changed, inItems })));
  for (const what of split ? frames : [{ changed: 0 }, ...frames]) {
    const settings = Buffer.from(JSON.stringify({ seconds: Number(options.seconds), samples, ...what }));
    const before = load();
    const input = programInput([measure, settings.length], Buffer.concat([settings, script]));
    const { status, signal } = spawnSync(program, { input, stdio: ['pipe', 'inherit', 'inherit'] });
    if (status !== 0) throw new Error(`the program ended with ${signal ?? status}`);
    console.log(`  load before ${before}, after ${load()}`);
  }
});
