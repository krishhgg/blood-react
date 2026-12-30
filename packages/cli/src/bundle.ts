/** Makes one file for QuickJS from an app in TSX. */

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { compileClasses } from './compile-classes.js';
import { findClassLists, type Problem } from './find-classes.js';
import { tableOf } from './source-map.js';

const core = join(import.meta.dirname, '../../../../../core');
const ownModules = 'blood-react';

export interface BundleOptions {
  /** `development` has React's warnings, and is slower. */
  readonly mode?: 'production' | 'development';
  readonly minify?: boolean;
}

export interface Bundle {
  /** Undefined when there are problems. */
  readonly code?: string;
  readonly problems: readonly Problem[];
  /** Classes that do less than in a browser. */
  readonly gaps: readonly Problem[];
}

/** The app's own CSS is for Tailwind: `@theme` and `@utility`. Tailwind itself is there without its `@import`. */
const themeOf = (files: readonly string[]): string =>
  files.map(file => readFileSync(file, 'utf8').replace(/^\s*@import\s+(['"])tailwindcss\1\s*;/gm, '')).join('\n');

export async function bundle(entry: string, { mode = 'production', minify = false }: BundleOptions = {}): Promise<Bundle> {
  const app = realpathSync(entry); // esbuild follows links too, and the places in errors are relative to this folder.
  const { lists, problems: unknown, styles } = findClassLists(app);
  const { table, problems, gaps } = await compileClasses(lists, themeOf(styles));
  const all = [...unknown, ...problems];
  if (all.length > 0) return { problems: all, gaps };

  // First come the classes, because the modules of an app can call `render`.
  const start = `import { setClassTable } from '@blood-react/core'; setClassTable(${JSON.stringify(table)});`;
  const own: Plugin = {
    name: ownModules,
    setup({ onResolve, onLoad }) {
      onResolve({ filter: /^blood-react:start$/ }, ({ path }) => ({ path, namespace: ownModules }));
      onLoad({ filter: /.*/, namespace: ownModules }, () => ({ contents: start, resolveDir: core }));
      onLoad({ filter: /\.css$/ }, () => ({ contents: '' }));
    },
  };
  const { outputFiles } = await build({
    stdin: { contents: `import 'blood-react:start'; import ${JSON.stringify(app)};`, resolveDir: dirname(app), sourcefile: 'start.js' },
    absWorkingDir: dirname(app),
    outfile: join(dirname(app), 'app.js'),
    write: false,
    bundle: true,
    minify,
    sourcemap: 'external',
    format: 'iife',
    target: 'es2023',
    jsx: 'automatic',
    tsconfigRaw: {},
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    // One React for the app and the renderer.
    alias: { '@blood-react/core': join(core, 'src/index.ts'), react: join(core, 'node_modules/react') },
    logLevel: 'silent',
    plugins: [own],
  });
  const [code, map] = ['.js', '.map'].map(end => outputFiles.find(({ path }) => path.endsWith(end))!.text);
  const isOfApp = (source: string) => !source.includes('node_modules/') && !isAbsolute(source) && source !== 'start.js' && !isInside(join(dirname(app), source));
  const { outputFiles: [stack] } = await build({
    stdin: {
      contents: `import { mapStacks } from './stack.js'; mapStacks(${JSON.stringify(tableOf(map!, isOfApp, 1))});`,
      resolveDir: join(core, 'src'),
    },
    // A template literal would write a line break as one, and all of this has to be on one line.
    write: false, bundle: true, minify: true, format: 'iife', target: 'es2023', supported: { 'template-literal': false },
  });
  const first = stack!.text.trimEnd();
  if (first.includes('\n')) throw new Error('the source map has to be one line');
  return { code: `${first}\n${code}`, problems: [], gaps };
}

/** The files of this project that end up in every bundle. */
const isInside = (file: string): boolean => ['core', 'reconciler'].some(name => file.startsWith(join(core, '..', name) + '/')) || file.startsWith(join(core, '../../wire') + '/');
