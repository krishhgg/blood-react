// The stand-ins for Node's own functions, which decide whether a scenario in QuickJS passes.
import nodeAssert from 'node:assert/strict';
import { readFileSync as nodeRead } from 'node:fs';
import test from 'node:test';
import { isDeepStrictEqual as nodeEqual } from 'node:util';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  export async function load(url, context, next) {
    return next(url, url.endsWith('.json') ? { ...context, importAttributes: { type: 'json' } } : context);
  }`));
const { assert, buffer, clone, decodeUtf8, encodeUtf8, isDeepStrictEqual, readFileSync } = await import('./shims.mjs');

const texts = ['', 'plain', 'äß€', '𝄞 and \u{10FFFF}', '\uFEFFmark', 'lone \uD800 half', '\0'];

test('isDeepStrictEqual agrees with Node on every pair', () => {
  class Point { x = 1; }
  const values = [
    undefined, null, 0, -0, NaN, 1, 1n, '1', true, [], [undefined], [1, 2], [1, [2]], [1, [3]], {}, { x: 1 }, { x: 1n }, { x: undefined },
    { x: 1, y: 2 }, { y: 2, x: 1 }, new Point(), new Map(), new Map([[1, { a: 1 }]]), new Map([[1, { a: 2 }]]), new Map([[2, { a: 1 }]]),
    new Set(), new Set([1]), new Set([2]), Uint8Array.of(1, 2), Uint8Array.of(1, 3), Int8Array.of(1, 2), new Error('a'), new Error('b'), new TypeError('a'),
  ];
  const again = [undefined, null, 0, -0, NaN, 1, 1n, [1, [2]], { x: 1 }, new Point(), new Map([[1, { a: 1 }]]), new Set([1]), Uint8Array.of(1, 2), new Error('a')];
  for (const a of values) {
    for (const b of [...values, ...again]) nodeAssert.equal(isDeepStrictEqual(a, b), nodeEqual(a, b), `${String(a)} and ${String(b)}`);
  }
});

test('assertions throw when Node throws', () => {
  for (const [name, ...values] of [
    ['ok', 0], ['ok', 1], ['ok', ''], ['equal', 0, -0], ['equal', NaN, NaN], ['equal', 1, 1n], ['notEqual', 1, 1], ['notEqual', 1, 2],
    ['deepEqual', [1], [1]], ['deepEqual', [1], [2]], ['deepEqual', { a: 1n }, { a: 1n }],
    ['match', 'abc', /b/], ['match', 'abc', /d/], ['match', 1, /1/],
    ['throws', () => {}], ['throws', () => { throw new Error('this'); }, /this/], ['throws', () => { throw new Error('this'); }, /that/],
  ]) {
    const throws = checks => { try { checks[name](...values); return false; } catch { return true; } };
    nodeAssert.equal(throws(assert), throws(nodeAssert), `${name} ${values.map(String)}`);
  }
});

test('text, buffers, copies and the schema are those of Node', () => {
  for (const text of texts) {
    const bytes = new TextEncoder().encode(text);
    nodeAssert.deepEqual(encodeUtf8(text), bytes);
    nodeAssert.equal(decodeUtf8(bytes), text.toWellFormed());
    nodeAssert.equal(buffer.byteLength(text), Buffer.byteLength(text));
    for (const encoding of ['hex', 'latin1']) nodeAssert.equal(buffer.from(bytes).toString(encoding), Buffer.from(bytes).toString(encoding));
  }
  const long = Uint8Array.from({ length: 200_000 }, (_, i) => i);
  nodeAssert.equal(buffer.from(long).toString('latin1'), Buffer.from(long).toString('latin1'));
  nodeAssert.deepEqual(buffer.concat([long, long]), new Uint8Array(Buffer.concat([long, long])));
  const event = { id: { index: 1, gen: 2 }, seq: 3n, list: [{ a: 1 }] };
  nodeAssert.deepEqual(clone(event), event);
  nodeAssert.notEqual(clone(event).id, event.id);
  nodeAssert.throws(() => clone(new Map()));
  nodeAssert.deepEqual(JSON.parse(readFileSync()), JSON.parse(nodeRead(new URL('../../../../wire/v1/schema.json', import.meta.url), 'utf8')));
});
