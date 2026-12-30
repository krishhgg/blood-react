// Builds and runs `pkg/js_check`, the host of React in QuickJS, or another such program.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { REPO_ROOT } from '../../../../scripts/wire-v1-codec.mjs';

const run = promisify(execFile);
const limits = { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28 };

/** Calls `use` with the program and its folder, which is gone afterwards. `options` are those of the scripts, and `main` if it is another program. */
export async function withProgram(options, use) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'js-check-'));
  try {
    return await use(buildProgram(dir, options), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildProgram(dir, options) {
  const out = join(dir, 'js-check');
  const sanitizer = ['asan', 'tsan'].filter(name => options[name]).flatMap(name => [`--${name}`, '--slot', name]); // Two builds in one slot would stop each other.
  const args = ['build', options.main ?? 'breact.js_check.main', '-o', out, '--release', ...sanitizer];
  const built = spawnSync('blood', args, limits);
  if (built.status !== 0) throw new Error(`blood ${args.join(' ')} failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

/** The input of the program: some words, and then a script. */
export const programInput = (words, script) => Buffer.concat([Buffer.from(Uint32Array.from(words).buffer), script]);

/**
 * A failure still has the output up to it. With `patience`, a program that writes nothing for so many
 * seconds has failed too.
 */
export async function outputOf(program, args, { input, env, patience }) {
  const running = run(program, args, { ...limits, env: { ...process.env, ...env } });
  let timer, hangs = false;
  const wait = () => {
    clearTimeout(timer);
    timer = patience && setTimeout(() => { hangs = true; running.child.kill('SIGKILL'); }, patience * 1000);
  };
  wait();
  running.child.stdout.on('data', wait);
  running.child.stdin.on('error', () => {}); // The program ended without reading it all.
  running.child.stdin.end(input);
  try {
    return (await running).stdout;
  } catch ({ stdout, stderr, code, signal }) {
    return `${stdout}\n${hangs ? `wrote nothing for ${patience} s` : `ended with ${signal ?? code}`}\n${stderr}`;
  } finally {
    clearTimeout(timer);
  }
}
