// Every test that runs whole apps, and a last one that leaves an error for the log.
import test, { cases } from 'node:test';
import '../elements.test.mjs';
import '../states.test.mjs';
import { brokenApp } from '../broken-app.mjs';
import { open } from '../open-app.mjs';

test('an error of a handler', async () => {
  const window = await open(brokenApp);
  await window.click(window.find('a'));
});

export { cases };
