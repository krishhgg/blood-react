import assert from 'node:assert/strict';
import test from 'node:test';
import { C } from '../../../../scripts/wire-v1-codec.mjs';
import { TreeRecord } from '../../dist/packages/reconciler/src/tree-record.js';
import { placeOf } from './race-tools.mjs';

test('a field under a removed node is removed, also while its delete is not sealed', () => {
  const record = new TreeRecord();
  const parent = record.createNode(C.NODE_KIND_VIEW, {});
  const field = record.createNode(C.NODE_KIND_INPUT, { value: '' });
  record.insertBefore(parent, field);
  record.insertBefore(record.root, parent);
  record.seal();
  assert.equal(placeOf(field, record.root), 'shown');
  record.setHidden(parent, true);
  assert.equal(placeOf(field, record.root), 'hidden');
  record.removeChild(record.root, parent);
  assert.notEqual(record.nodeId(field), null);
  assert.equal(placeOf(field, record.root), 'removed');
});
