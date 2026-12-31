// Build the package and install both adapters first. Run the file once in a development and once in a
// production NODE_ENV process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeThread } from '../test/bridge-lane.mjs';
import { runScenario, scenarios } from './bridge-recovery.scenarios.mjs';
import { loadReact } from './react-host.mjs';
import { openRecordRenderer } from './record-renderer.mjs';

const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';

for (const directory of ['react18', 'react19']) {
  for (const scenario of scenarios) {
    test(`${directory} ${mode}: ${scenario.name}`, async () => {
      const renderer = openRecordRenderer(loadReact(directory));
      assert.equal(`react${renderer.major}`, directory);
      await runScenario(scenario, renderer, new BridgeThread({ pump: scenario.pump, ...scenario.room }));
    });
  }
}
