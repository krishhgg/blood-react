/**
 * Builds `breact.js.spike.main` and shows the first frame of both React versions, from source and from
 * bytecode.
 *
 *   node adapters/quickjs/run-first-frame.mjs [--out DIR]
 *
 * With `--out` the program, the scripts and the bytecode stay in DIR.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from '../../../../scripts/wire-v1-codec.mjs';
import { bundle } from './bundle.mjs';

const { values: options } = parseArgs({ options: { out: { type: 'string' } } });
const versions = { react18: '18.3.1', react19: '19.3.1' };

function run(program, ...args) {
  const { status, stdout, stderr, error } = spawnSync(program, args, { cwd: REPO_ROOT, encoding: 'utf8' });
  if (status !== 0) throw new Error(`${program} ${args.join(' ')} failed:\n${error ?? stdout + stderr}`);
  return stdout;
}

const dir = options.out ? resolve(options.out) : fs.mkdtempSync(join(os.tmpdir(), 'first-frame-'));
try {
  fs.mkdirSync(dir, { recursive: true });
  const program = join(dir, 'breact-js-spike');
  run('blood', 'build', 'breact.js.spike.main', '--slot', 'first-frame', '--opt', 's', '--lto', 'full', '-o', program);
  for (const [react, version] of Object.entries(versions)) {
    const [source, bytecode] = ['js', 'brbc'].map(type => join(dir, `${react}.${type}`));
    fs.writeFileSync(source, await bundle(join(import.meta.dirname, 'first-frame.mjs'), react, 'production', { minify: true }));
    run(program, '--compile-bytecode', source, bytecode);
    for (const [mode, file] of [['source', source], ['bytecode', bytecode]]) {
      const line = run(program, `--${mode}`, file).trim();
      assert.match(line, new RegExp(`^mode=${mode} start_us=\\d+ react_us=\\d+ present_us=\\d+ total_us=\\d+ host_live=(true|false) ` +
        `texts=Blood React\\|React ${version.replaceAll('.', '\\.')} on QuickJS-ng 0\\.19\\.0$`));
      console.log(line);
    }
  }
} finally {
  if (!options.out) fs.rmSync(dir, { recursive: true, force: true });
}
