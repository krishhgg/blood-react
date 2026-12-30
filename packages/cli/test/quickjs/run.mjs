/**
 * Runs tests of whole apps in QuickJS, on its own thread and on the native lane. There each step of
 * the host is compared with the reference model when it happens, and then all of them with the model in Node.
 *
 *   node test/quickjs/run.mjs [--asan | --tsan] [TEST_FILE]
 *
 * Without a file it takes those of this package. A test file imports `open` or `openFile` from ../open-app.mjs.
 * Build the package first. The `blood` toolchain must be on PATH.
 */
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { C } from '../../../../scripts/wire-v1-codec.mjs';
import { bundle } from '../../../reconciler/adapters/quickjs/bundle.mjs';
import { outputOf, programInput, withProgram } from '../../../reconciler/adapters/quickjs/program.mjs';
import { nativeHost } from '../../../reconciler/test/native-lane.mjs';
import { brokenPlace } from '../broken-app.mjs';

const { values: options, positionals: [file] } = parseArgs({ allowPositionals: true, options: { asan: { type: 'boolean' }, tsan: { type: 'boolean' } } });
const here = import.meta.dirname;
const casesUrl = pathToFileURL(join(here, 'cases.mjs')).href;
registerHooks({ resolve: (name, context, next) => (name === 'node:test' ? { url: casesUrl, shortCircuit: true } : next(name, context)) });

const tests = file ? resolve(file) : join(here, 'all.mjs');
const { cases } = await import(casesUrl);
await import(pathToFileURL(tests).href);
const { runCase } = await import('./run-case.mjs');
const { opened } = await import('../open-app.mjs');

// The model in Node says which lines to expect, and leaves the apps that the build made.
let expectsError = false;
process.on('uncaughtException', error => {
  if (expectsError && error.message === 'broken') return;
  console.error(error.message, error); // The stack of an app has no message.
  process.exit(1);
});
const expected = [];
for (const [i, each] of cases.entries()) {
  expectsError = !file && i === cases.length - 1;
  opened.length = 0;
  const line = await runCase(each, nativeHost());
  expected.push({ line, apps: [...opened] });
}

delete Error.prepareStackTrace; // The apps set it.

const script = await bundle(join(here, 'main.mjs'), 'react19', 'production', {
  // Tests in other folders name the same file by another way.
  replace: path => (path === 'node:test' ? join(here, 'cases.mjs') : path === './all.mjs' ? tests : path.endsWith('/open-app.mjs') ? join(here, 'open-app.mjs') : null),
});
const room = [8, 64, C.MAX_COMMIT_PAYLOAD_BYTES + C.COMMIT_HEADER_BYTES];

await withProgram(options, async program => {
  const waiting = [...expected.keys()];
  let failed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (waiting.length > 0) {
      const number = waiting.shift();
      const { line, apps } = expected[number];
      const source = Buffer.concat([Buffer.from(`globalThis.testApps = ${JSON.stringify(apps)};\n`), script]);
      const output = await outputOf(program, [], { input: programInput([0, 1, number, ...room], source) });
      const lines = output.trimEnd().split('\n').slice(1); // The first one is about the locale.
      const hasError = !file && number === expected.length - 1;
      const log = lines.slice(0, -1).join('\n');
      if (lines.at(-1) === line && (hasError ? log.includes('broken') && log.includes(brokenPlace.quickjs) : log === '')) continue;
      failed += 1;
      console.error(`FAIL: ${line}\n  QuickJS and Blood: ${lines.join('\n  ')}`);
    }
  }));
  if (failed > 0) process.exitCode = 1;
  else console.log(`ok: ${expected.length} tests make the same steps in Node, in QuickJS and in Blood`);
});
