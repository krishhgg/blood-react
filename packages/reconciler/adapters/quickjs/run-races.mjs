/**
 * Random runs of React in QuickJS against the native lane, where the two threads really race.
 *
 *   node adapters/quickjs/run-races.mjs [--first SEED] [--seeds N] [--react react18 | react19] [--asan | --tsan]
 *
 * A seed fixes the lane, the roots and the random numbers of both sides. How the threads meet is different
 * each time, and with it what a number is used for. So repeat a failure a few times.
 * Without `--react` both versions take turns.
 * Build the package and install both adapters first. The `blood` toolchain must be on PATH.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.mjs';
import { outputOf, programInput, withProgram } from './program.mjs';

const { values: options } = parseArgs({
  options: {
    first: { type: 'string', default: '1' }, seeds: { type: 'string' }, react: { type: 'string' },
    asan: { type: 'boolean' }, tsan: { type: 'boolean' },
  },
});
const first = Number(options.first);
const seeds = Number(options.seeds ?? (options.asan || options.tsan ? 60 : 400));
if (!Number.isSafeInteger(first) || first < 0 || !(Number.isSafeInteger(seeds) && seeds > 0)) throw new Error('--first and --seeds take whole numbers');
const parts = Math.min(4, seeds);
const patience = 90; // Seconds for one seed. The host itself gives up on a ring after 20.
const races = 1; // The first word that the program reads.

await withProgram(options, async program => {
  const versions = options.react ? [options.react] : ['react18', 'react19'];
  const scripts = await Promise.all(versions.map(react => bundle(join(import.meta.dirname, 'race.mjs'), react, 'production')));
  const outputs = await Promise.all(Array.from({ length: parts }, async (_, part) => {
    const from = first + Math.floor(seeds * part / parts);
    const count = first + Math.floor(seeds * (part + 1) / parts) - from;
    const output = await outputOf(program, [], { input: programInput([races, count, from], scripts[part % versions.length]), patience });
    const lines = output.trimEnd().split('\n');
    const wrong = lines.find((line, i) => !new RegExp(`^seed ${from + i}: (ok|stopped) `).test(line));
    if (wrong === undefined && lines.length === count) return lines;
    const at = wrong === undefined ? lines.length - 1 : lines.indexOf(wrong);
    console.error(`FAIL:\n${lines.slice(at).join('\n').slice(0, 5000)}`);
    console.error(`Repeat it with: node adapters/quickjs/run-races.mjs --react ${versions[part % versions.length]} --first ${from + at} --seeds 1${options.tsan ? ' --tsan' : options.asan ? ' --asan' : ''}`);
    process.exitCode = 1;
    return [];
  }));
  if (process.exitCode) return;
  const seen = {};
  for (const line of outputs.flat()) {
    const [, end] = /: (\w+)/.exec(line);
    seen[end] = (seen[end] ?? 0) + 1;
    for (const [, name, times] of line.matchAll(/(\w+)=(\d+)/g)) seen[name] = (seen[name] ?? 0) + Number(times);
  }
  const missing = Object.keys(seen).filter(name => seen[name] === 0);
  console.log(`ok: ${seeds} seeds from ${first}: ${Object.entries(seen).map(([name, times]) => `${name} ${times}`).join(', ')}`);
  if (missing.length > 0 && seeds >= 400) throw new Error(`these never happened: ${missing.join(', ')}`);
});
