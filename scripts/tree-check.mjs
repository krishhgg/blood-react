// Builds and runs `pkg/tree_check`, the Blood side of the comparisons with the reference model.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { REPO_ROOT } from './wire-v1-codec.mjs';

export function buildProgram(dir, asan) {
  const out = path.join(dir, 'tree-check');
  const args = ['build', 'breact.tree_check.main', '-o', out, ...(asan ? ['--dev', '--asan'] : ['--release'])];
  const built = spawnSync('blood', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`blood ${args.join(' ')} failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

/** `steps` list the `bytes` of each command. The first one opens a root. */
export function runProgram(program, steps) {
  const run = spawnSync(program, { input: Buffer.concat(steps.map(({ bytes }) => bytes)), encoding: 'utf8', maxBuffer: 1 << 30 });
  if (run.error) throw run.error;
  // The first line of a crash has no end, and the first root gives no line.
  return { lines: ['root', ...run.stdout.split('\n').slice(0, -1)], status: run.status ?? run.signal, stderr: run.stderr };
}

// Every step before the first wrong one agreed, so the steps up to it are the shortest failing prefix.
export function reportFailure(script, options, seed, steps, wrong, run) {
  const json = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  console.error(`FAIL: seed ${seed}, step ${wrong} of ${steps.length} (${steps[wrong]?.name ?? 'after the last'})`);
  console.error(`  model: ${steps[wrong]?.line}\n  Blood: ${run.lines[wrong] ?? `nothing, exit ${run.status}\n${run.stderr}`}`);
  console.error('The shortest failing prefix:');
  for (const { name, ops } of steps.slice(0, wrong + 1)) console.error(`  ${name}${ops ? ` ${json(ops)}` : ''}`);
  console.error(`Repeat it with: node scripts/${script} --first ${seed} --seeds 1 ${options}`);
}

/** Counts how often each case occurred. */
export const count = (seen, what, times = 1) => seen.set(what, (seen.get(what) ?? 0) + times);
