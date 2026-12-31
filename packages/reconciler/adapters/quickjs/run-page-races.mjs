/**
 * Random runs of a whole page: React changes an app, a stand-in for the window gives input, and after each turn the
 * page must be what it would be without a past (pkg/page_check/src/races).
 *
 *   node adapters/quickjs/run-page-races.mjs [--first SEED] [--seeds N] [--react react18 | react19] [--asan | --tsan]
 *
 * A seed fixes what each side tries, but not how the threads meet and when timers end. So a failure can need many
 * tries, also in every fourth seed, where the two sides take turns. Without `--react` both versions take turns.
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
const seeds = Number(options.seeds ?? (options.asan || options.tsan ? 40 : 400));
const parts = Math.min(4, seeds);
const patience = 90; // Seconds for one seed. The host itself gives up on a run after 40.
const enough = 10; // Failures. A page that is broken would take hours otherwise.

await withProgram({ ...options, main: 'breact.page_check.races.main' }, async program => {
  const versions = options.react ? [options.react] : ['react18', 'react19'];
  const scripts = await Promise.all(versions.map(react => bundle(join(import.meta.dirname, 'page-race.mjs'), react, 'production')));
  const seen = {};
  const failures = [];
  await Promise.all(Array.from({ length: parts }, async (_, part) => {
    const react = part % versions.length;
    let from = first + Math.floor(seeds * part / parts);
    const end = first + Math.floor(seeds * (part + 1) / parts);
    // A program stops at its first failure, and another one goes on after it.
    while (from < end && failures.length < enough) {
      const output = await outputOf(program, [], { input: programInput([end - from, from], scripts[react]), patience });
      const lines = output.trimEnd().split('\n');
      const wrong = lines.findIndex((line, i) => !new RegExp(`^seed ${from + i}: (ok|stopped) `).test(line));
      const good = wrong === -1 ? lines : lines.slice(0, wrong);
      for (const line of good) {
        const [, way] = /: (\w+)/.exec(line);
        seen[way] = (seen[way] ?? 0) + 1;
        for (const [, name, times] of line.matchAll(/(\w+)=(\d+)/g)) seen[name] = (seen[name] ?? 0) + Number(times);
      }
      from += good.length;
      if (from >= end) return;
      failures.push(`FAIL: ${lines.slice(good.length).join('\n').slice(0, 5000)}
Repeat it with: node adapters/quickjs/run-page-races.mjs --react ${versions[react]} --first ${from} --seeds 1${options.asan ? ' --asan' : options.tsan ? ' --tsan' : ''}`);
      from++;
    }
  }));
  const all = `${seeds} seeds from ${first}`;
  console.log(`${failures.length === 0 ? `ok: ${all}` : failures.length < enough ? `${failures.length} of ${all}` : `stopped after ${failures.length} failures, of ${all}`}: ${Object.entries(seen).map(([name, times]) => `${name} ${times}`).join(', ')}`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
    return;
  }
  const missing = Object.keys(seen).filter(name => seen[name] === 0);
  if (missing.length > 0 && seeds >= 400) throw new Error(`these never happened: ${missing.join(', ')}`);
});
