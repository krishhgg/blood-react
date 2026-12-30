// Packs scripts for QuickJS, with one pinned React and what they use of Node.
import { basename, join } from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;
const shims = join(here, 'shims.mjs');

/** What each of Node's modules exports here. Any other is empty. */
const nodeModules = {
  'node:assert/strict': `export { assert as default } from ${JSON.stringify(shims)}`,
  'node:util': `export { isDeepStrictEqual } from ${JSON.stringify(shims)}`,
  'node:fs': `import { readFileSync } from ${JSON.stringify(shims)}; export default { readFileSync }`,
  'node:path': `const nowhere = () => ''; export const join = nowhere; export default { dirname: nowhere, join: nowhere, resolve: nowhere }`,
  'node:url': `export const fileURLToPath = () => ''`,
};

const reactSource = `
  export { default as React } from 'react';
  export { default as Scheduler } from 'scheduler';
  export { default as constants } from 'react-reconciler/constants';
  export { default as createReconciler } from 'react-reconciler';
`;

/** Who gets a module with timers instead of the real one. */
const timedModules = { 'tree-record.js': './node-fields.js', 'root-bridge.js': './commit-frames.js' };

/**
 * Returns the source of `entry` with everything it imports. `react` is `react18` or `react19`. With
 * `timed`, the bridge has the timers that measure-split.mjs reads. `replace` gives the file for an import, or null.
 */
export async function bundle(entry, react, mode, { minify = false, timed = false, replace = () => null } = {}) {
  const { outputFiles: [{ contents }] } = await build({
    entryPoints: [entry],
    bundle: true,
    minify,
    write: false,
    format: 'iife',
    target: 'es2023',
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    logOverride: { 'empty-import-meta': 'silent' },
    plugins: [{
      name: 'quickjs',
      setup({ onResolve, onLoad }) {
        onResolve({ filter: /.*/ }, ({ path }) => {
          const file = replace(path);
          return file ? { path: file } : undefined;
        });
        onResolve({ filter: /^react-of-this-bundle$/ }, ({ path }) => ({ path, namespace: 'react' }));
        onLoad({ filter: /.*/, namespace: 'react' }, () => ({ contents: reactSource, resolveDir: join(here, '..', react) }));
        if (timed) {
          onResolve({ filter: /^\.\// }, ({ path, importer }) => (
            timedModules[basename(importer)] === path ? { path: join(here, `timed-${basename(path, '.js')}.mjs`) } : undefined));
        }
        onResolve({ filter: /^node:/ }, ({ path }) => ({ path, namespace: 'node' }));
        onLoad({ filter: /.*/, namespace: 'node' }, ({ path }) => ({ contents: nodeModules[path] ?? 'module.exports = {}', resolveDir: here }));
      },
    }],
  });
  return contents;
}
