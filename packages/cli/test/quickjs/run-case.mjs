import { MirroredRoot } from '../../../../scripts/mirrored-root.mjs';
import { LiveRecorder } from '../../../reconciler/test/native-lane.mjs';
import { useHost } from '../open-app.mjs';

/** Returns how many steps the host made, and their hash. */
export async function runCase({ name, run }, Host) {
  const recorder = MirroredRoot.recorder = new LiveRecorder();
  useHost(Host);
  const { error } = console; // Some apps replace it.
  try {
    await run();
  } finally {
    console.error = error;
  }
  return `${name}: ${recorder.count} steps ${recorder.hash.toString(16).padStart(8, '0')}`;
}
