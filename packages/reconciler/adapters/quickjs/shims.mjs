// The parts of Node that the scenarios and the reference model use. The bridge and React need none
// of them. `shims.test.mjs` compares them with Node's own.
import schema from '../../../../wire/v1/schema.json';

const isObject = value => typeof value === 'object' && value !== null;

export function isDeepStrictEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Map) {
    return a.size === b.size && [...a].every(([key, value]) => b.has(key) && isDeepStrictEqual(value, b.get(key)));
  }
  if (a instanceof Set) return a.size === b.size && [...a].every(value => b.has(value));
  if (a instanceof Error && (a.name !== b.name || a.message !== b.message)) return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && isDeepStrictEqual(a[key], b[key]));
}

const show = value => JSON.stringify(value, (_key, each) => {
  if (typeof each === 'bigint') return `${each}n`;
  if (each instanceof Map || each instanceof Set) return [...each];
  return each === undefined ? 'undefined' : each;
});

class AssertionError extends Error {}

function check(passes, message, ...values) {
  if (passes) return;
  throw message instanceof Error ? message : new AssertionError([message ?? 'an assertion failed', ...values.map(show)].join('\n  '));
}

export const assert = {
  AssertionError,
  ok: (value, message) => check(value, message, value),
  equal: (actual, expected, message) => check(Object.is(actual, expected), message, actual, expected),
  notEqual: (actual, expected, message) => check(!Object.is(actual, expected), message, actual),
  deepEqual: (actual, expected, message) => check(isDeepStrictEqual(actual, expected), message, actual, expected),
  match: (text, pattern, message) => check(typeof text === 'string' && pattern.test(text), message, text, String(pattern)),
  throws(run, pattern) {
    try { run(); } catch (error) {
      check(!pattern || pattern.test(String(error)), 'another error was thrown', String(error));
      return;
    }
    check(false, 'nothing was thrown');
  },
};

export function encodeUtf8(text) {
  const bytes = [];
  for (const char of text.toWellFormed()) {
    const code = char.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | code >> 6, 0x80 | code & 63);
    else if (code < 0x10000) bytes.push(0xe0 | code >> 12, 0x80 | code >> 6 & 63, 0x80 | code & 63);
    else bytes.push(0xf0 | code >> 18, 0x80 | code >> 12 & 63, 0x80 | code >> 6 & 63, 0x80 | code & 63);
  }
  return Uint8Array.from(bytes);
}

/** The model checks the bytes before it asks for the text. */
export function decodeUtf8(bytes) {
  let escaped = '';
  for (const byte of bytes) escaped += `%${byte.toString(16).padStart(2, '0')}`;
  return decodeURIComponent(escaped);
}

export function clone(value) {
  if (!isObject(value)) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error('only plain objects can be cloned here');
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, clone(each)]));
}

/** One character for each byte. A call takes at most 65,535 arguments. */
function inLatin1(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.slice(i, i + 4096));
  return text;
}

const inHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export const buffer = {
  from: bytes => ({ toString: encoding => (encoding === 'hex' ? inHex(bytes) : inLatin1(bytes)) }),
  concat: parts => Uint8Array.from(parts.flatMap(part => [...part])),
  byteLength: text => encodeUtf8(text).length,
};

/** Of Node's files, only the schema of the wire is read. */
export const readFileSync = () => JSON.stringify(schema);
