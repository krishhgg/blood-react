// Runs one scenario on the model, and in step with it on Blood if there is a `native` lane.
import { MirroredRoot } from '../../../../scripts/mirrored-root.mjs';
import { BridgeThread } from '../../test/bridge-lane.mjs';
import { LiveRecorder, nativeHost } from '../../test/native-lane.mjs';
import { runScenario, scenarios } from '../bridge-recovery.scenarios.mjs';
import { openRecordRenderer } from '../record-renderer.mjs';

/** In the other scenarios the host shares JavaScript's thread, as in a browser. */
export const nativeScenarios = scenarios.filter(({ pump }) => pump !== 'direct');

/** `packages` are those of `loadReact`. Returns how many steps there were, and their hash. */
export async function runInStep(scenario, packages, native) {
  const recorder = MirroredRoot.recorder = new LiveRecorder();
  const thread = new BridgeThread({ pump: scenario.pump, ...scenario.room }, nativeHost(native));
  await runScenario(scenario, openRecordRenderer(packages), thread);
  return `${recorder.count} steps ${recorder.hash.toString(16).padStart(8, '0')}`;
}
