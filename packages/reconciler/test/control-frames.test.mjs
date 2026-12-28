import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { C, decodeFrame } from '../../../scripts/wire-v1-codec.mjs';
import {
  encodeMeasureRequest,
  encodePresentAuthorization,
} from '../dist/packages/reconciler/src/control-frames.js';

const present = {
  root_id: 1,
  root_incarnation: 9007199254740995n,
  structural_epoch: 2n,
  resize_epoch: 3n,
  commit_seq: 2n,
};
const measure = {
  ...present,
  commit_seq: 1n,
  request_id: 18014398509482001n,
  node_id: { index: 1, gen: 1 },
};

const cases = [
  ['ctrl_measure_req', C.CTRL_MEASURE_REQ, encodeMeasureRequest, measure],
  ['ctrl_present_auth', C.CTRL_PRESENT_AUTH, encodePresentAuthorization, present],
];
const invalidU32 = [0, -1, 2 ** 32, 1.5, NaN, Infinity, '1', 1n, undefined];

for (const [name, kind, encode, fields] of cases) {
  test(`${name} matches committed bytes and owns its buffer`, () => {
    const url = new URL(`../../../wire/v1/vectors/valid/${name}.bin`, import.meta.url);
    const golden = new Uint8Array(readFileSync(url));
    const first = encode(fields);
    assert.deepEqual(first, golden);
    const second = encode({ ...fields, commit_seq: 9n });
    assert.notEqual(second.buffer, first.buffer);
    second.fill(0);
    assert.deepEqual(first, golden);
    assert.deepEqual(encode(fields), golden);
  });

  test(`${name} preserves exact identities through reference decoding`, () => {
    const counters = {
      root_id: 0xffffffff,
      root_incarnation: 2n ** 53n + 1n,
      structural_epoch: 2n ** 63n + 3n,
      resize_epoch: 0x0102030405060708n,
      commit_seq: 2n ** 64n - 1n,
    };
    const extra = kind === C.CTRL_MEASURE_REQ
      ? { request_id: 2n ** 64n - 1n, node_id: { index: 0xffffffff, gen: 0x89abcdef } }
      : { ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED };
    const input = { ctrl_flags: 0, ...counters, ...extra };
    const expected = { frame_kind: C.FRAME_KIND_CONTROL, ctrl_kind: kind, ...input };
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'bigint') expected[key] = value.toString();
    }
    assert.deepEqual(decodeFrame(encode(input)), expected);
  });

  test(`${name} checks every u64 at both limits and rejects coercion`, () => {
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value !== 'bigint') continue;
      for (const valid of [1n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
        assert.equal(decodeFrame(encode({ ...fields, [key]: valid }))[key], valid.toString(), key);
      }
      for (const invalid of [0n, -1n, 2n ** 64n, 1, 2 ** 53, '1', undefined]) {
        assert.throws(() => encode({ ...fields, [key]: invalid }), RangeError, key);
      }
    }
  });

  test(`${name} requires a nonzero u32 root ID`, () => {
    for (const root_id of invalidU32) {
      assert.throws(() => encode({ ...fields, root_id }), RangeError);
    }
  });

  test(`${name} rejects reserved and out-of-range flags before truncation`, () => {
    for (const ctrl_flags of [-1, 2, 3, 128, 256, 257, 1.5, NaN, '0', null]) {
      assert.throws(() => encode({ ...fields, ctrl_flags }), RangeError);
    }
  });
}

test('measure requires two nonzero u32 node components', () => {
  assert.throws(() => encodeMeasureRequest({ ...measure, node_id: { index: 0, gen: 0 } }), RangeError);
  for (const key of ['index', 'gen']) {
    for (const invalid of invalidU32) {
      const node_id = { ...measure.node_id, [key]: invalid };
      assert.throws(() => encodeMeasureRequest({ ...measure, node_id }), RangeError, key);
    }
  }
});

test('measure rejects the present-only flag', () => {
  assert.throws(() => encodeMeasureRequest({
    ...measure, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED,
  }), RangeError);
});
