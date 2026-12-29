// Builds and runs `pkg/tree_check`, the Blood side of the comparisons with the reference model.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './wire-v1-codec.mjs';

export function buildProgram(dir, asan) {
  const out = path.join(dir, 'tree-check');
  const args = ['build', 'breact.tree_check.main', '-o', out, ...(asan ? ['--dev', '--asan'] : ['--release'])];
  const built = spawnSync('blood', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`blood ${args.join(' ')} failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

/** Builds the program for as long as `use` runs. */
export async function withProgram(asan, use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-check-'));
  try {
    return await use(buildProgram(dir, asan));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a command with `input` as its standard input, from a file. With `spawnSync`'s own `input`
 * on macOS, a program sometimes read all bytes and then waited forever for the end of its input.
 */
export function spawnWithInput(command, args, input, { stdout = 'pipe', stderr = 'pipe' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-check-input-'));
  let stdin;
  try {
    const file = path.join(dir, 'stdin');
    fs.writeFileSync(file, input);
    stdin = fs.openSync(file, 'r');
    return spawnSync(command, args, { stdio: [stdin, stdout, stderr], encoding: 'utf8', maxBuffer: 1 << 30 });
  } finally {
    if (stdin !== undefined) fs.closeSync(stdin);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs one of the program's measurements, which print their own results. */
export function runMeasurement(program, input) {
  const run = spawnWithInput(program, [], input, { stdout: 'inherit', stderr: 'inherit' });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`the measurement ended with ${run.status ?? run.signal}`);
}

/** `steps` list the `bytes` of each command. The first one opens a root. */
export function runProgram(program, steps) {
  const run = spawnWithInput(program, [], Buffer.concat(steps.map(({ bytes }) => bytes)));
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
