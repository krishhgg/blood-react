// Install with `corepack pnpm install --frozen-lockfile --ignore-scripts` in each
// adapter. Run `node --test isolation.test.mjs` in separate development and
// production NODE_ENV processes so the two modes never share a module cache.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, sep } from 'node:path';
import test from 'node:test';

const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';

function loadAdapter(directory, versions) {
  const root = join(import.meta.dirname, directory);
  const adapter = createRequire(join(root, 'package.json'));
  const manifest = adapter('./package.json');
  assert.equal(manifest.private, true);
  assert.equal(manifest.packageManager, 'pnpm@10.33.2');

  function assertLocal(filename) {
    assert.ok(realpathSync(filename).startsWith(join(root, 'node_modules') + sep),
      `${filename} resolved outside ${directory}/node_modules`);
  }

  // The public entry points forward to mode-specific CommonJS modules.
  function implementation(name) {
    const filename = adapter.resolve(name);
    assertLocal(filename);
    const value = adapter(name);
    const loaded = adapter.cache[filename].children.find(child => child.exports === value);
    assert.ok(loaded, `missing ${name} implementation`);
    assertLocal(loaded.filename);
    assert.ok(basename(loaded.filename).includes(`.${mode}.`), loaded.filename);
    return loaded;
  }

  for (const [name, version] of Object.entries(versions)) {
    assert.equal(manifest.dependencies[name], version);
    assertLocal(adapter.resolve(`${name}/package.json`));
    assert.equal(adapter(`${name}/package.json`).version, version);
  }

  const caller = implementation('react-reconciler');
  const factory = caller.exports;
  const constants = implementation('react-reconciler/constants').exports;
  const react = implementation('react').exports;
  const scheduler = implementation('scheduler').exports;
  assert.equal(typeof factory, 'function');
  assert.equal(constants.ConcurrentRoot, 1);
  assert.equal(react.version, versions.react);

  // The factory defers both requires until construction. Use its own module's
  // require to exercise the same lookup without constructing a renderer.
  assert.equal(caller.require('react'), react, `${directory} React singleton`);
  assert.equal(caller.require('scheduler'), scheduler, `${directory} scheduler singleton`);
  return { react, scheduler, factory, constants };
}

test(`React 18 and 19 resolve isolated reconciler dependencies (${mode})`, () => {
  const react18 = loadAdapter('react18', {
    react: '18.3.1', 'react-reconciler': '0.29.2', scheduler: '0.23.2',
  });
  const react19 = loadAdapter('react19', {
    react: '19.3.1', 'react-reconciler': '0.34.0', scheduler: '0.28.0',
  });
  for (const name of Object.keys(react18)) {
    assert.notEqual(react18[name], react19[name], `shared ${name} across adapters`);
  }
});
