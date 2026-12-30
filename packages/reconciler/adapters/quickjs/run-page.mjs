/**
 * Runs an app with both versions of React in `breact.page`, as the loop of a window would (pkg/page_check).
 *
 *   node adapters/quickjs/run-page.mjs [--asan | --tsan]
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.mjs';
import { outputOf, withProgram } from './program.mjs';

const { values: options } = parseArgs({ options: { asan: { type: 'boolean' }, tsan: { type: 'boolean' } } });

await withProgram({ ...options, main: 'breact.page_check.main' }, async program => {
  for (const react of ['react18', 'react19']) {
    const output = await outputOf(program, [], { input: await bundle(join(import.meta.dirname, 'page.mjs'), react, 'production') });
    if (output !== 'closed\nok\n') throw new Error(`${react}:\n${output}`);
    console.log(`ok: ${react} in a page`);
  }
});
