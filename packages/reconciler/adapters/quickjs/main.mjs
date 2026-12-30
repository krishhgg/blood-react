// The script that pkg/js_check runs, once for each scenario.
import './globals.mjs';
import * as packages from 'react-of-this-bundle';
import { nativeScenarios, runInStep } from './scenario.mjs';

const { bloodLane: lane, hostRun, hostLater, hostResult, hostDone, scenarioNumber } = globalThis;
// The driver chooses a locale with a decimal comma.
const numbers = [JSON.parse('1.5'), Number('2.5e3'), parseFloat('0.25'), 1.5.toFixed(1)].join(' ');
if (numbers !== '1.5 2500 0.25 1.5') throw new Error(`numbers depend on the locale: ${numbers}`);

const scenario = nativeScenarios[scenarioNumber];

runInStep(scenario, packages, { lane, hostRun, hostLater, hostResult }).then(
  report => hostDone(`${scenario.name}: ${report}`),
  error => hostDone(`${scenario.name}: FAIL\n${error}\n${error.stack}`),
);
