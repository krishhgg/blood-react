// Runs random steps through the reference model and `pkg/tree_check`, and compares their lines.
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, isWasm, reportFailure, runProgram } from './tree-check.mjs';

const WORKERS = 4;
// A shorter run can't meet every case.
const FULL_RUN = 200000;

/** In a worker: plays every `WORKERS`th seed. Returns what happened, up to the first difference. */
export function compareSeeds({ program, first, end, length }, play) {
  const seen = new Map();
  let total = 0;
  for (let seed = first; seed < end; seed += WORKERS) {
    const recorder = play(seed, length);
    const { steps } = recorder;
    const run = runProgram(program, steps);
    const wrong = steps.findIndex(({ line }, i) => line !== run.lines[i]);
    if (wrong >= 0 || run.status !== 0 || run.lines.length !== steps.length) {
      return { seen, total, failure: [seed, steps, wrong < 0 ? steps.length : wrong, run] };
    }
    total += steps.length;
    for (const [name, times] of recorder.seen) count(seen, name, times);
  }
  return { seen, total };
}

function startWorker(url, work) {
  return new Promise((resolve, reject) => {
    new Worker(new URL(url), { workerData: work })
      .on('message', resolve)
      .on('error', reject)
      .on('exit', () => reject(new Error('a worker ended without a result')));
  });
}

/** `url` is the script that calls `compareSeeds` when it is a worker. `groups` are the kinds of steps to list. */
export async function compareRandom({ url, program, seeds, first, length, groups, checkCoverage }) {
  const started = performance.now();
  const starts = Array.from({ length: Math.min(WORKERS, seeds) }, (_, i) => first + i);
  const results = await Promise.all(starts.map((start) => startWorker(url, { program, first: start, end: first + seeds, length })));
  const [failure] = results.flatMap((result) => (result.failure ? [result.failure] : [])).sort(([a], [b]) => a - b);
  if (failure) {
    reportFailure(path.basename(fileURLToPath(url)), `--steps ${length}${isWasm(program) ? ' --wasm' : ''}`, ...failure);
    process.exitCode = 1;
    return;
  }
  const seen = new Map();
  for (const result of results) for (const [name, times] of result.seen) count(seen, name, times);
  const total = results.reduce((sum, result) => sum + result.total, 0);
  console.log(`ok: ${total} steps from ${seeds} seeds${isWasm(program) ? ' on Wasm' : ''} match the model in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  for (const group of groups) {
    const times = [...seen].filter(([key]) => key.startsWith(`${group}: `)).map(([key, n]) => `${key.slice(group.length + 2)} ${n}`);
    console.log(`  ${group}: ${times.join('; ')}`);
  }
  if (total >= FULL_RUN) console.log(`ok: all ${checkCoverage(seen)} outcomes occurred`);
}
