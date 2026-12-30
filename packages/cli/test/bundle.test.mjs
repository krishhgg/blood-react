// The file that the build makes: where its errors are, and its size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runInThisContext } from 'node:vm';
import { bundle } from '../dist/packages/cli/src/bundle.js';
import { build, open, withFiles } from './open-app.mjs';
import { brokenApp, brokenPlace } from './broken-app.mjs';

test('one handler that throws does not stop the others, and the error has its place in the source', async () => {
  for (const options of [{}, { minify: true }, { mode: 'development' }]) {
    const errors = [];
    const listeners = process.rawListeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', error => errors.push(error));
    try {
      const window = await open(brokenApp, options);
      await window.click(window.find('a'));
      assert.deepEqual(window.log, ['view']);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].message, 'broken');
      assert.ok(errors[0].stack.includes(brokenPlace.node), errors[0].stack);
    } finally {
      process.removeAllListeners('uncaughtException');
      for (const listener of listeners) process.on('uncaughtException', listener);
    }
  }
});

test('the places in errors are right for an app behind a link', async () => {
  const code = await withFiles({ 'app.tsx': `throw new Error('at the start');` }, async dir => {
    const link = `${dir}-link`;
    fs.symlinkSync(dir, link);
    try {
      return (await bundle(join(link, 'app.tsx'))).code;
    } finally {
      fs.unlinkSync(link);
    }
  });
  assert.throws(() => runInThisContext(code, { filename: 'app.js' }), ({ stack }) => /\(app\.tsx:1:7\)|at app\.tsx:1:7/.test(stack));
});

test('the file is minified on demand, and does the same', async () => {
  const body = `function App() { const [count, setCount] = useState(0); return <Button onClick={() => setCount(count + 1)}>{'n' + count}</Button>; } render(<App />);`;
  const [plain, small] = [await open(body), await open(body, { minify: true })];
  assert.ok(small.code.length < plain.code.length * 0.6);
  await small.click(small.find('n0'));
  small.find('n1');
  const development = await build(`import { useState } from 'react'; useState;`, { mode: 'development' });
  assert.ok(development.code.length > 0);
});
