// Builds an app from its source and runs it in a test window.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { runInThisContext } from 'node:vm';
import { TestWindow } from '../../core/test/window.mjs';
import { bundle } from '../dist/packages/cli/src/bundle.js';

/** Calls `use` with a folder that has these files. */
export async function withFiles(files, use) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'blood-react-app-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(dirname(join(dir, name)), { recursive: true });
      fs.writeFileSync(join(dir, name), text);
    }
    return await use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const build = (source, options, files) =>
  withFiles({ 'app.tsx': source, ...files }, dir => bundle(join(dir, 'app.tsx'), options));

const imports = `
  import { useEffect, useRef, useState } from 'react';
  import { Button, ScrollView, Text, TextArea, TextInput, View, clsx, render } from '@blood-react/core';
`;

let Host;
/** Which host the windows get from now on. */
export const useHost = each => { Host = each; };
/** What was built, for quickjs/run.mjs. */
export const opened = [];

/** `body` is the module of the app without its imports. What it puts into `log` is in `window.log`. */
export const open = async (body, options, files) =>
  start(await build(`${imports}\nconst log = globalThis.appLog;\n${body}`, options, files));

/** `path` is that of the app's entry from the root of the repository. */
export const openFile = async path => start(await bundle(join(import.meta.dirname, '../../..', path)));

async function start({ code, problems, gaps }) {
  assert.deepEqual(problems, []);
  opened.push({ code, gaps });
  const window = new TestWindow(Host);
  Object.assign(globalThis, { bloodLane: window.bloodLane, appLog: [] });
  Object.assign(window, { log: globalThis.appLog, gaps, code });
  runInThisContext(code, 'app.js');
  await window.settle();
  return window;
}
