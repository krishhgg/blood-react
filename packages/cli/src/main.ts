#!/usr/bin/env node
/** `blood-react build APP.tsx --out FILE` */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.js';
import type { Problem } from './find-classes.js';

const usage = 'usage: blood-react build APP.tsx --out FILE.js [--development] [--minify]';

const show = (kind: string) => ({ file, line, column, text }: Problem) =>
  console.error(`${relative(process.cwd(), file)}:${line}:${column}: ${kind}: ${text}`);

function wrongUse(...reason: string[]): never {
  console.error([...reason, usage].join('\n'));
  process.exit(2);
}

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { out: { type: 'string' }, development: { type: 'boolean' }, minify: { type: 'boolean' } },
    });
  } catch (error) {
    return wrongUse((error as Error).message);
  }
}

const { values, positionals: [command, entry, ...rest] } = parse();
if (command !== 'build' || !entry || rest.length > 0 || !values.out) wrongUse();
try {
  const { code, problems, gaps } = await bundle(entry, { mode: values.development ? 'development' : 'production', minify: values.minify });
  gaps.forEach(show('warning'));
  problems.forEach(show('error'));
  if (code === undefined) process.exitCode = 1;
  else {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, code);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
