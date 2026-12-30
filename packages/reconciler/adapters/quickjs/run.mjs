/**
 * Runs the scenarios of bridge-recovery.scenarios.mjs in QuickJS, on its own thread and on the native
 * lane, with both React versions in development and production builds. Each step is compared with the
 * reference model when it happens. Then the steps are compared with those of the model in Node.
 *
 *   node adapters/quickjs/run.mjs [--asan | --tsan]
 *
 * With a sanitizer it only runs React 19 in production, because each step is much slower. A few scenarios
 * take most of the time, so four programs take one scenario after another.
 * Build the package and install both adapters first. The `blood` toolchain must be on PATH.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { C } from '../../../../scripts/wire-v1-codec.mjs';
import { loadReact } from '../react-host.mjs';
import { bundle } from './bundle.mjs';
import { outputOf, programInput, withProgram } from './program.mjs';
import { nativeScenarios, runInStep } from './scenario.mjs';

const { values: options } = parseArgs({
  options: { asan: { type: 'boolean' }, tsan: { type: 'boolean' }, model: { type: 'string' } },
});

/** The lines that the native program must print, from the model alone. */
async function printModel(react) {
  for (const scenario of nativeScenarios) {
    console.log(`${scenario.name}: ${await runInStep(scenario, loadReact(react))}`);
  }
}

/** The number and the room of each scenario. `numbers` are their places in `nativeScenarios`. */
function wordsOf(numbers) {
  const largestPartCommit = C.MAX_COMMIT_PAYLOAD_BYTES + C.COMMIT_HEADER_BYTES;
  return [0, numbers.length, ...numbers.flatMap(number => {
    const { slots = 8, events = 8, buffer_bytes = largestPartCommit } = nativeScenarios[number].room;
    return [number, slots, events, buffer_bytes];
  })];
}

/** A locale where 1.5 is written "1,5", which must not change what a number in a script means. */
function commaLocale(dir) {
  const made = spawnSync('localedef', ['-i', 'de_DE', '-f', 'UTF-8', join(dir, 'de_DE.UTF-8')]);
  return made.status === 0 ? { LOCPATH: dir, LC_ALL: 'de_DE.UTF-8' } : null;
}

/** Runs all scenarios in `programs` programs at a time, each with the next `size` of them. */
async function compare(program, react, mode, env, { programs, size }) {
  const [script, model] = await Promise.all([
    bundle(join(import.meta.dirname, 'main.mjs'), react, mode),
    outputOf(process.execPath, [import.meta.filename, '--model', react], { env: { NODE_ENV: mode } }),
  ]);
  const modelLines = model.trimEnd().split('\n');
  const decimalPoint = env.LC_ALL ? ',' : '.';
  const waiting = [...nativeScenarios.keys()];
  let steps = 0;
  let passed = modelLines.length === nativeScenarios.length;
  if (!passed) console.error(`FAIL: ${react} ${mode} in Node:\n${model}`);
  await Promise.all(Array.from({ length: programs }, async () => {
    while (passed && waiting.length > 0) {
      const numbers = waiting.splice(0, size);
      const blood = await outputOf(program, [], { input: programInput(wordsOf(numbers), script), env });
      const expected = [`decimal point ${decimalPoint.charCodeAt(0)}`, ...numbers.map(number => modelLines[number])];
      const found = blood.trimEnd().split('\n');
      const wrong = expected.findIndex((line, i) => line !== found[i]);
      steps += expected.reduce((sum, line) => sum + Number(/: (\d+) steps/.exec(line)?.[1] ?? 0), 0);
      if (wrong === -1 && found.length === expected.length) continue;
      passed = false;
      const at = wrong === -1 ? expected.length : wrong;
      console.error(`FAIL: ${react} ${mode}\n  Node: ${expected[at]}\n  QuickJS and Blood: ${found.slice(at, at + 40).join('\n  ')}`);
    }
  }));
  if (passed) {
    console.log(`ok: ${react} ${mode}: ${steps} steps in ${nativeScenarios.length} scenarios are the same in Node, in QuickJS and in Blood`);
  }
  return passed;
}

if (options.model) await printModel(options.model);
else {
  await withProgram(options, async (program, dir) => {
    const comma = commaLocale(dir);
    if (!comma) console.log('note: localedef cannot make a locale with a decimal comma, so that is not checked');
    const versions = options.asan || options.tsan
      ? [['react19', 'production']]
      : ['react18', 'react19'].flatMap(react => ['development', 'production'].map(mode => [react, mode]));
    const parts = versions.length === 1 ? { programs: 4, size: 1 } : { programs: 1, size: nativeScenarios.length };
    const passed = await Promise.all(versions.map(([react, mode]) => compare(program, react, mode, comma ?? {}, parts)));
    if (!passed.every(Boolean)) process.exitCode = 1;
  });
}
