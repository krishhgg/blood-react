// `blood-react start`, with a stand-in for the toolchain. It "builds" a program that writes down how it was started.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { withFiles } from './open-app.mjs';

const main = join(import.meta.dirname, '../dist/packages/cli/src/main.js');
const app = `import { View, render } from '@blood-react/core';\nrender(<View className="p-1" />);\n`;
const blood = `#!/bin/sh
echo "$@" > "$SEEN/build"
[ -z "$BUILD_WAITS" ] || exec sleep 60
[ -z "$BUILD_FAILS" ] || exit 3
cp "$SEEN/program.sh" "$4"; chmod +x "$4"`;
const program = `#!/bin/sh
echo "$#" "$1" > "$SEEN/started.part"
cp "$1" "$SEEN/app.js"
mv "$SEEN/started.part" "$SEEN/started"
[ -z "$WAITS" ] || exec sleep 60
exit "$ENDS_WITH"`;

const inFolder = use => withFiles({ 'app.tsx': app, 'program.sh': program, blood }, dir => {
  chmodSync(join(dir, 'blood'), 0o755);
  const args = ['--import', join(import.meta.dirname, 'on-mac.mjs'), main, 'start', 'app.tsx'];
  return use(dir, args, env => ({ cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, SEEN: dir, ...env } }));
});
const read = (dir, name) => readFileSync(join(dir, name), 'utf8').trim();

test('start builds both, runs the program with the file, and passes its exit code on', async () => {
  for (const code of [0, 1, 7]) {
    await inFolder((dir, args, options) => {
      const { status, stderr } = spawnSync(process.execPath, args, options({ ENDS_WITH: String(code) }));
      assert.deepEqual([status, stderr], [code, '']);
      assert.match(read(dir, 'build'), /^build breact\.app\.main -o \S+ --release$/);
      const [count, file] = read(dir, 'started').split(' ');
      assert.equal(count, '1');
      assert.ok(read(dir, 'app.js').length > 10_000);
      assert.ok(!existsSync(file), 'the file of the app is left behind');
    });
  }
});

test('nothing starts when a build fails or the toolchain is missing', async () => {
  await inFolder((dir, args, options) => {
    assert.equal(spawnSync(process.execPath, args, options({ BUILD_FAILS: '1' })).status, 3);
    const { status, stderr } = spawnSync(process.execPath, args, options({ PATH: join(dir, 'nowhere') }));
    assert.deepEqual([status, stderr], [1, '`blood` was not found. The Blood toolchain has to be on PATH.\n']);
    assert.ok(!existsSync(join(dir, 'started')));
  });
});

/** Runs the command until it has written `name`, and ends it. Only its own process gets the signal. */
const endWith = (signal, name, env) => inFolder(async (dir, args, options) => {
  const running = spawn(process.execPath, args, { ...options(env), stdio: 'inherit' });
  const ended = once(running, 'close');
  try {
    while (!existsSync(join(dir, name)) && running.exitCode === null) await new Promise(resolve => setTimeout(resolve, 20));
    const words = read(dir, name).split(' ');
    running.kill(signal);
    // The program would run for a minute.
    const result = await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 10_000, 'it goes on').unref())]);
    return { result, words, hasStarted: existsSync(join(dir, 'started')) };
  } finally {
    running.kill('SIGKILL');
  }
});

for (const [signal, number] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) {
  test(`${signal} to the command ends the program, and removes its file`, async () => {
    const { result, words: [, file] } = await endWith(signal, 'started', { WAITS: '1' });
    assert.deepEqual(result, [128 + number, null]);
    assert.ok(!existsSync(dirname(file)));
  });

  test(`${signal} to the command ends the build, and nothing starts`, async () => {
    const { result, words, hasStarted } = await endWith(signal, 'build', { BUILD_WAITS: '1' });
    assert.deepEqual([result, hasStarted], [[128 + number, null], false]);
    assert.ok(!existsSync(dirname(words[3])));
  });
}

test('a wrong call says so, with the usage', async () => {
  await inFolder((dir, args, options) => {
    const { status, stderr } = spawnSync(process.execPath, [...args, '--wrong'], options({}));
    assert.equal(status, 2);
    assert.match(stderr, /^Unknown option '--wrong'[^]*\nusage: [^]*start APP\.tsx/);
    assert.doesNotMatch(stderr, /^ +at /m);
    assert.ok(!existsSync(join(dir, 'build')));
  });
});

test('another system than macOS gets one sentence', { skip: process.platform === 'darwin' }, async () => {
  await inFolder((dir, args, options) => {
    const { status, stderr } = spawnSync(process.execPath, args.slice(2), options({}));
    assert.equal(status, 1);
    assert.match(stderr, /^`blood-react start` opens a window, which only works on macOS so far\..*\n$/);
    assert.ok(!existsSync(join(dir, 'build')));
  });
});
