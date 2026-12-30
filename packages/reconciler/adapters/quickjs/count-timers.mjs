// Counts the timers that wait. React has some of its own: it shows what a Suspense waited for only a while after its
// fallback. Import it before React, which keeps the functions that it finds.
import './globals.mjs';

const { setTimeout: start, clearTimeout: stop } = globalThis;
const waiting = new Set();

globalThis.setTimeout = (work, ...rest) => {
  const id = start((...given) => { waiting.delete(id); work(...given); }, ...rest);
  waiting.add(id);
  return id;
};
globalThis.clearTimeout = id => { waiting.delete(id); stop(id); };

export const countTimers = () => waiting.size;
/** One that does not count. */
export const pause = milliseconds => new Promise(resolve => { start(resolve, milliseconds); });
