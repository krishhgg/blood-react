// The file that the build makes: where its errors are, and its size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runInThisContext } from 'node:vm';
import { bundle } from '../dist/packages/cli/src/bundle.js';
import { tableOf } from '../dist/packages/cli/src/source-map.js';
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

test('an app and its files can have any name', async () => {
  const code = await withFiles({
    'start.js': `import { text } from './app.js'; globalThis.appLog.push(text);`, 'app.js': `export const text = 'from app.js';`,
    'package.json': '{ "sideEffects": false }',
  }, async dir => (await bundle(join(dir, 'start.js'))).code);
  globalThis.appLog = [];
  runInThisContext(code);
  assert.deepEqual(globalThis.appLog, ['from app.js']);
  const window = await open(`import { text } from './start.js'; render(<Text>{text}</Text>);`, {}, { 'start.js': `export const text = 'from start.js';` });
  window.find('from start.js');
});

test('code of a package has no place in the source of the app', async () => {
  const files = {
    'a.tsx': `export const tag = 'hello';`,
    'node_modules/pkg/index.js': `export function boom() { throw new Error('inside'); }`,
    'app.tsx': `import { tag } from './a';\nimport { boom } from 'pkg';\nglobalThis.appTag = tag;\nboom();`,
  };
  for (const minify of [false, true]) {
    const { code } = await withFiles(files, dir => bundle(join(dir, 'app.tsx'), { minify }));
    assert.throws(() => runInThisContext(code, { filename: 'app.js' }), ({ stack }) => {
      const [boom, app] = stack.split('\n').filter(line => line.startsWith('    at '));
      assert.match(boom, /app\.js:\d+:\d+/);
      assert.match(app, /app\.tsx:4:1\b/);
      return true;
    });
  }
});

test('the CSS of the app and of packages is for Tailwind, and what is not read is an error', async () => {
  const app = css => ({
    'app.tsx': `import './app.css';\nimport 'theme/theme.css';\nimport { View, render } from '@blood-react/core';\nrender(<View className="bg-mine text-theirs" />);`,
    'app.css': css, 'node_modules/theme/theme.css': '@theme { --color-theirs: #123456; }', 'node_modules/theme/package.json': '{ "name": "theme" }',
  });
  const run = css => withFiles(app(css), dir => bundle(join(dir, 'app.tsx')));
  const { problems, gaps } = await run(`/* The theme */ @import "tailwindcss";\n@source "./*.tsx"; /* ' */\n@theme { --color-mine: #abcdef; }`);
  assert.deepEqual([problems, gaps], [[], []]);
  const bad = await run(`/* a\n */ @import "./more.css";\n@theme { --color-mine: #abcdef; }`);
  assert.equal(bad.code, undefined);
  assert.deepEqual(bad.problems.map(({ line, column, text }) => [line, column, text]), [[2, 5, '`@import "./more.css"` is not built yet. Import the file from the app itself']]);
  const missing = await withFiles({ 'app.tsx': `import 'no-theme/theme.css';` }, dir => bundle(join(dir, 'app.tsx')));
  assert.match(missing.problems[0].text, /cannot find the CSS file "no-theme\/theme.css"/);
  const absent = await withFiles({ 'app.tsx': `const a = 1;\nimport './missing.css';` }, dir => bundle(join(dir, 'app.tsx')));
  assert.deepEqual(absent.problems.map(({ line, text }) => [line, text]), [[2, 'cannot find the CSS file "./missing.css"']]);
});

test('strings and comments in CSS hide nothing, and nothing in them counts', async () => {
  for (const css of [
    String.raw`.a::before { content: "x \" /*"; } @theme { --color-mine: #123456; } /* end */`,
    String.raw`.q::before{content:"\""}.r::after{content:"/*"}@theme{--color-mine:#123456}/* v1 */`,
    String.raw`.a::before { content: '\'/*'; } @theme { --color-mine: #123456; } /* end */`,
    String.raw`.a\" { top: 0; } @theme { --color-mine: #123456; } /* " */`,
    String.raw`.a::before { content: "\""; /* @import "./x.css"; */ content: "ok"; } @theme { --color-mine: #123456; }`,
    `.a::before { content: "see @import docs"; } @theme { --color-mine: #123456; }`,
    `@source "./a/*"; @theme { --color-mine: #123456; } /* end */`,
  ]) {
    const { problems, code } = await withFiles({
      'app.tsx': `import './app.css';\nimport { View, render } from '@blood-react/core';\nrender(<View className="bg-mine" />);`, 'app.css': css,
    }, dir => bundle(join(dir, 'app.tsx')));
    assert.deepEqual(problems, [], css);
    assert.match(code, /\b18\b[^\]]{0,20}\b52\b[^\]]{0,20}\b86\b/, css);
  }
  const { problems } = await withFiles({
    'app.tsx': `import './app.css';`, 'app.css': String.raw`.a { content: "\""; } @import "./b;c.css" screen;`,
  }, dir => bundle(join(dir, 'app.tsx')));
  assert.deepEqual(problems.map(({ column, text }) => [column, text]), [[23, '`@import "./b;c.css" screen` is not built yet. Import the file from the app itself']]);
});

test('what no file made ends the place before it', () => {
  const map = JSON.stringify({ sources: ['app.tsx'], mappings: 'AAAA,K,CACE' });
  assert.deepEqual(tableOf(map, () => true, 1).lines, { 2: [1, 0, 1, 1, 6, -1, 0, 0, 7, 0, 2, 3] });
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
