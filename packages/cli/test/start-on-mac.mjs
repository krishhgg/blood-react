/**
 * Runs `blood-react start` with the real program on a Mac that has a screen: the first app until this ends it, and an
 * app that throws while it loads.
 *
 *   node packages/cli/test/start-on-mac.mjs
 *
 * Run demos/first-app/build.sh first. The `blood` toolchain must be on PATH.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { withFiles } from './open-app.mjs';

const main = join(import.meta.dirname, '../dist/packages/cli/src/main.js');
const firstApp = join(import.meta.dirname, '../../../demos/first-app/src/App');
const files = {
  'app.tsx': `
    import { useEffect } from 'react';
    import { render } from '@blood-react/core';
    import { App } from ${JSON.stringify(firstApp)};
    function Shown() {
      useEffect(() => console.log('the first app is there'), []);
      return <App />;
    }
    render(<Shown />);`,
  'broken.tsx': `
    function load() { throw new Error('this app is broken'); }
    load();`,
};
/** For one build of the program and one start. */
const PATIENCE_MS = 240_000;

/** Starts an app. Once it writes `last`, the command is ended. */
async function start(dir, file, last) {
  const child = spawn(process.execPath, [main, 'start', file], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => child.kill('SIGTERM'), PATIENCE_MS);
  const written = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) {
    child[name].setEncoding('utf8').on('data', text => {
      written[name] += text;
      if (last !== undefined && written.stdout.includes(last)) child.kill('SIGTERM');
    });
  }
  const [status] = await once(child, 'close');
  clearTimeout(timer);
  return { status, ...written };
}

await withFiles(files, async dir => {
  const shown = await start(dir, 'app.tsx', 'the first app is there');
  assert.match(shown.stdout, /the first app is there/, shown.stderr);
  assert.equal(shown.status, 143, 'the command ends as its program does');
  const broken = await start(dir, 'broken.tsx');
  assert.equal(broken.status, 1, broken.stderr);
  assert.match(broken.stderr, /this app is broken[^]*broken\.tsx:2:\d+/);
});
console.log('ok: `blood-react start` opens the first app, and ends with 1 when an app throws while it loads');
