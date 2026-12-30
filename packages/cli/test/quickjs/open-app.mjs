// Stands in for ../open-app.mjs, because QuickJS cannot build: takes the next of the files made in Node.
import { TestWindow } from '../../../core/test/window.mjs';

let Host;
export const useHost = each => { Host = each; };

export async function open() {
  const { code, gaps } = globalThis.testApps.shift();
  const window = new TestWindow(Host);
  Object.assign(globalThis, { bloodLane: window.bloodLane, appLog: [] });
  Object.assign(window, { log: globalThis.appLog, gaps, code });
  (0, eval)(code);
  await window.settle();
  return window;
}
export const openFile = open;
