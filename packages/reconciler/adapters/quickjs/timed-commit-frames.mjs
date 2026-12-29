// Stands in for commit-frames.js when RootBridge imports it. See `timed` in bundle.mjs.
import * as frames from '../../dist/packages/reconciler/src/commit-frames.js';
import { timed } from './timers.mjs';

export * from '../../dist/packages/reconciler/src/commit-frames.js';
export const encodeCommitFrames = timed('encode', frames.encodeCommitFrames);
