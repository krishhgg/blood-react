/** Builds an app and the program with the window, and runs them until the window closes. */

import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const repository = join(import.meta.dirname, '../../../../../..');

/** What asks this command to end: another program, Ctrl-C, and a terminal that closes. */
const endings = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

/** Starts the program with the file of an app, and returns its exit code. */
export async function start(code: string): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'blood-react-'));
  let child: ChildProcess | undefined;
  let ending: NodeJS.Signals | undefined;
  // This process ends after its child, and removes the file of the app.
  const stop = (signal: NodeJS.Signals) => {
    ending = signal;
    child?.kill(signal);
  };
  const run = (command: string, args: readonly string[], stdio: StdioOptions) => resultOf(command, child = spawn(command, args, { cwd: repository, stdio }));
  for (const signal of endings) process.on(signal, stop);
  try {
    const [program, file] = [join(dir, 'app'), join(dir, 'app.js')];
    const built = await run('blood', ['build', 'breact.app.main', '-o', program, '--release'], ['ignore', 2, 2]);
    if (ending) return codeOf(ending);
    if (built !== 0) return built;
    writeFileSync(file, code);
    return await run(program, [file], 'inherit');
  } finally {
    for (const signal of endings) process.off(signal, stop);
    rmSync(dir, { recursive: true, force: true });
  }
}

const codeOf = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

/** The exit code of the child, once it ends. */
function resultOf(command: string, child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once('error', error => {
      const isMissing = 'code' in error && error.code === 'ENOENT';
      reject(isMissing ? new Error(`\`${command}\` was not found. The Blood toolchain has to be on PATH.`) : error);
    });
    child.once('close', (status, signal) => { resolve(status ?? codeOf(signal!)); });
  });
}
