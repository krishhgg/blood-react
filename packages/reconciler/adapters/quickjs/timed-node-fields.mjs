// Stands in for node-fields.js when TreeRecord imports it. See `timed` in bundle.mjs.
import * as fields from '../../dist/packages/reconciler/src/node-fields.js';
import { timed } from './timers.mjs';

export * from '../../dist/packages/reconciler/src/node-fields.js';
export const checkNode = timed('check', fields.checkNode);
