// The script of one test in QuickJS. `testApps` has the files that the build made for it.
import '../../../reconciler/adapters/quickjs/globals.mjs';
import { nativeHost } from '../../../reconciler/test/native-lane.mjs';
import './all.mjs';
import { cases } from './cases.mjs';
import { runCase } from './run-case.mjs';

const { bloodLane: lane, hostRun, hostLater, hostResult, hostDone, scenarioNumber } = globalThis;

runCase(cases[scenarioNumber], nativeHost({ lane, hostRun, hostLater, hostResult })).then(
  hostDone,
  error => hostDone(`FAIL ${cases[scenarioNumber].name}\n${error}\n${error.stack}`),
);
