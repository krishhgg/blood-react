/** Builds an app and the program with the window, and runs them until the window closes. */

import { spawn, type StdioOptions } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const repository = join(import.meta.dirname, '../../../../../..');

/** Starts the program with the file of an app, and returns its exit code. */
export async function start(code: string): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'blood-react-'));
  try {
    const [program, file] = [join(dir, 'app'), join(dir, 'app.js')];
    const built = await run('blood', ['build', 'breact.app.main', '-o', program, '--release'], ['ignore', 2, 2]);
    if (built !== 0) return built;
    writeFileSync(file, code);
    return await run(program, [file], 'inherit');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(command: string, args: readonly string[], stdio: StdioOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: repository, stdio });
    // Ctrl-C reaches the child too. This process ends after it, and removes the file of the app.
    const wait = () => {};
    const stop = () => { child.kill('SIGTERM'); };
    process.on('SIGINT', wait).on('SIGTERM', stop);
    const end = () => { process.off('SIGINT', wait).off('SIGTERM', stop); };
    child.once('error', error => {
      end();
      const isMissing = 'code' in error && error.code === 'ENOENT';
      reject(isMissing ? new Error(`\`${command}\` was not found. The Blood toolchain has to be on PATH.`) : error);
    });
    child.once('close', (status, signal) => {
      end();
      resolve(status ?? 128 + constants.signals[signal!]);
    });
  });
}
