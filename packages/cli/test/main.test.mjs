// The command itself: its messages, its exit code and its file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { withFiles } from './open-app.mjs';

const main = join(import.meta.dirname, '../dist/packages/cli/src/main.js');
const app = className => `import { View, render } from '@blood-react/core';\nrender(<View className=${className} />);\n`;

const run = (source, ...args) => withFiles({ 'app.tsx': source }, dir => {
  const { status, stderr } = spawnSync(process.execPath, [main, 'build', 'app.tsx', ...args], { cwd: dir, encoding: 'utf8' });
  const out = join(dir, 'new/folder/app.js');
  return { status, stderr, code: existsSync(out) ? readFileSync(out, 'utf8') : null };
});

test('the command makes the file, or says what stops it', async () => {
  const out = ['--out', 'new/folder/app.js'];
  const good = await run(app('"p-1"'), ...out);
  assert.deepEqual([good.status, good.stderr], [0, '']);
  assert.ok(good.code.length > 10_000);
  const gap = await run(app('"shadow-md"'), ...out);
  assert.equal(gap.status, 0);
  assert.match(gap.stderr, /^app\.tsx:2:24: warning: `shadow-md` does not all work: /);
  assert.ok(gap.code);
  for (const [className, message] of [
    ["{'p-' + Math.random()}", /^app\.tsx:2:\d+: error: the build cannot know the classes of /],
    ['"no-such-class"', /^app\.tsx:2:24: error: /],
  ]) {
    const bad = await run(app(className), ...out);
    assert.deepEqual([bad.status, bad.code], [1, null]);
    assert.match(bad.stderr, message);
  }
  const syntax = await run('render(<View>);', ...out);
  assert.deepEqual([syntax.status, syntax.code], [1, null]);
  assert.match(syntax.stderr, /app\.tsx/);
  for (const [args, message] of [[[], ''], [['--out', ''], ''], [[...out, 'more'], ''], [[...out, '--wrong'], `Unknown option '--wrong'`]]) {
    const { status, stderr, code } = await run(app('"p-1"'), ...args);
    assert.deepEqual([status, code], [2, null], args.join(' '));
    assert.ok(stderr.startsWith(message) && stderr.trimEnd().split('\n').at(-1).startsWith('usage: '), stderr);
    assert.doesNotMatch(stderr, /^ +at /m);
  }
});
