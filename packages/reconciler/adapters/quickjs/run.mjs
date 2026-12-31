/**
 * Runs the scenarios of bridge-recovery.scenarios.mjs in QuickJS, on its own thread and on the native
 * lane, with both React versions in development and production builds. Each step is compared with the
 * reference model when it happens. Then the steps are compared with those of the model in Node.
 *
 *   node adapters/quickjs/run.mjs [--asan | --tsan]
 *
 * With a sanitizer it only runs React 19 in production, in four parts, because each step is much slower.
 * Build the package and install both adapters first. The `blood` toolchain must be on PATH.
 */
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { C, REPO_ROOT } from '../../../../scripts/wire-v1-codec.mjs';
import { loadReact } from '../react-host.mjs';
import { bundle } from './bundle.mjs';
import { nativeScenarios, runInStep } from './scenario.mjs';

const { values: options } = parseArgs({
  options: { asan: { type: 'boolean' }, tsan: { type: 'boolean' }, model: { type: 'string' } },
});
const run = promisify(execFile);
const limits = { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28 };

/** The lines that the native program must print, from the model alone. */
async function printModel(react) {
  for (const scenario of nativeScenarios) {
    console.log(`${scenario.name}: ${await runInStep(scenario, loadReact(react))}`);
  }
}

function buildProgram(dir) {
  const out = join(dir, 'js-check');
  const sanitizer = ['asan', 'tsan'].filter(name => options[name]).map(name => `--${name}`);
  const args = ['build', 'breact.js_check.main', '-o', out, '--release', ...sanitizer];
  const built = spawnSync('blood', args, limits);
  if (built.status !== 0) throw new Error(`blood ${args.join(' ')} failed:\n${built.error ?? built.stdout + built.stderr}`);
  return out;
}

/** What `pkg/js_check` reads. `numbers` are the places of the scenarios in `nativeScenarios`. */
function programInput(numbers, script) {
  const largestPartCommit = C.MAX_COMMIT_PAYLOAD_BYTES + C.COMMIT_HEADER_BYTES;
  const words = numbers.flatMap(number => {
    const { slots = 8, events = 8, buffer_bytes = largestPartCommit } = nativeScenarios[number].room;
    return [number, slots, events, buffer_bytes];
  });
  return Buffer.concat([Buffer.from(Uint32Array.of(numbers.length, ...words).buffer), script]);
}

/** A failure still has the output up to it. */
async function outputOf(program, args, { input, env }) {
  const running = run(program, args, { ...limits, env: { ...process.env, ...env } });
  running.child.stdin.on('error', () => {}); // The program ended without reading it all.
  running.child.stdin.end(input);
  try {
    return (await running).stdout;
  } catch ({ stdout, stderr, code, signal }) {
    return `${stdout}\nended with ${signal ?? code}\n${stderr}`;
  }
}

/** A locale where 1.5 is written "1,5", which must not change what a number in a script means. */
function commaLocale(dir) {
  const made = spawnSync('localedef', ['-i', 'de_DE', '-f', 'UTF-8', join(dir, 'de_DE.UTF-8')]);
  return made.status === 0 ? { LOCPATH: dir, LC_ALL: 'de_DE.UTF-8' } : null;
}

async function compare(program, react, mode, numbers, env) {
  const [script, model] = await Promise.all([
    bundle(join(import.meta.dirname, 'main.mjs'), react, mode),
    outputOf(process.execPath, [import.meta.filename, '--model', react], { env: { NODE_ENV: mode } }),
  ]);
  const blood = await outputOf(program, [], { input: programInput(numbers, script), env });
  const decimalPoint = env.LC_ALL ? ',' : '.';
  const modelLines = model.trimEnd().split('\n');
  const expected = [`decimal point ${decimalPoint.charCodeAt(0)}`, ...numbers.map(number => modelLines[number])];
  const found = blood.trimEnd().split('\n');
  const wrong = expected.findIndex((line, i) => line !== found[i]);
  const steps = expected.reduce((sum, line) => sum + Number(/: (\d+) steps/.exec(line)?.[1] ?? 0), 0);
  if (wrong === -1 && found.length === expected.length && modelLines.length === nativeScenarios.length) {
    console.log(`ok: ${react} ${mode}: ${steps} steps in ${numbers.length} scenarios are the same in Node, in QuickJS and in Blood`);
    return true;
  }
  const at = wrong === -1 ? expected.length : wrong;
  console.error(`FAIL: ${react} ${mode}\n  Node: ${expected[at]}\n  QuickJS and Blood: ${found.slice(at, at + 40).join('\n  ')}`);
  return false;
}

if (options.model) await printModel(options.model);
else {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'js-check-'));
  try {
    const program = buildProgram(dir);
    const comma = commaLocale(dir);
    if (!comma) console.log('note: localedef cannot make a locale with a decimal comma, so that is not checked');
    const all = [...nativeScenarios.keys()];
    const runs = options.asan || options.tsan
      ? [0, 1, 2, 3].map(part => ['react19', 'production', all.filter(number => number % 4 === part)])
      : ['react18', 'react19'].flatMap(react => ['development', 'production'].map(mode => [react, mode, all]));
    const passed = await Promise.all(runs.map(run => compare(program, ...run, comma ?? {})));
    if (!passed.every(Boolean)) process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
