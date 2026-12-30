// What a user does in the apps. Elements are named by their label or their text.

const click = name => [['point', name], ['press'], ['release']];
const add = text => [['type', text], ['enter']];

const steps = [
  { name: 'the app has started', actions: [] },
  { name: 'the pointer is over a button', actions: [['point', 'More']] },
  { name: 'the button is pressed', actions: [['press']] },
  { name: 'the button has counted', actions: [['release']] },
  { name: 'the pointer has left', actions: [['point', null]] },
  { name: 'counted down below 0', actions: [...click('Less'), ...click('Less')] },
  { name: 'the field has the focus', actions: click('New entry') },
  { name: 'typed a text', actions: [['type', 'Buy milk']] },
  { name: 'deleted a letter', actions: [['backspace']] },
  { name: 'added with the button', actions: click('Add') },
  { name: 'added a long text with Enter', actions: [...click('New entry'), ...add('Call the dentist about the appointment that was moved to next week, and ask whether they have anything earlier')] },
  { name: 'more entries than fit', actions: Array.from({ length: 10 }, (_, i) => add(`Entry ${i + 1}`)).flat() },
  { name: 'scrolled the list', actions: [['point', 'Entries'], ['wheel', 130]] },
  { name: 'scrolled to the end', actions: [['wheel', 5000]] },
  { name: 'removed an entry', actions: click('Remove Entry 9') },
  { name: 'scrolled back', actions: [['wheel', -5000]] },
  { name: 'the key Tab gives the focus to a button', actions: [['tab']] },
  { name: 'Enter clicks it', actions: [['enter']] },
  { name: 'a narrow window', actions: [['resize', [420, 500]]] },
];

/** The same app with 12 entries from the start. */
const listSteps = [
  { name: 'the list is full', actions: [] },
  { name: 'scrolled the list', actions: [['point', 'Entries'], ['wheel', 130]] },
  { name: 'scrolled to the end', actions: [['wheel', 5000]] },
  { name: 'pressed Remove', actions: [['point', 'Remove Entry 9'], ['press']] },
  { name: 'removed an entry', actions: [['release']] },
  { name: 'pointed at another Remove', actions: [['point', 'Remove Entry 8']] },
  { name: 'scrolled under the pointer', actions: [['wheel', -45]] },
  { name: 'scrolled back', actions: [['wheel', -5000]] },
  { name: 'the field has the focus', actions: click('New entry') },
  { name: 'Tab passes over the disabled button', actions: [['tab']] },
  { name: 'Tab goes on', actions: [['tab']] },
  { name: 'Enter removes the entry with the focus', actions: [['enter']] },
  { name: 'a narrow window', actions: [['resize', [420, 500]]] },
  { name: 'a wide window again', actions: [['resize', [800, 600]]] },
  { name: 'Tab after the focused button is gone', actions: [['tab']] },
  { name: 'the field has the focus again', actions: click('New entry') },
  { name: 'Tab to an entry out of sight', actions: Array.from({ length: 9 }, () => ['tab']) },
];

const TAB_AT_TOP = 'Tab begins at the top of the page, and not where the button was that is gone';

/**
 * `record` is the file for what Chromium shows, and `pictures` are the files for its pixels after some steps.
 * `findings` are known mistakes of the host: what is wrong after a step, and how each difference looks. A step
 * without its mistake fails too, so that none stays here.
 */
export const APPS = [
  {
    entry: 'demos/first-app/src/main.tsx', record: 'first-app.json', size: [800, 600], steps,
    pictures: { 'the app has started': 'started.png' },
    findings: {
      'the key Tab gives the focus to a button': { what: TAB_AT_TOP, looks: /: (fill|rect) / },
      'Enter clicks it': { what: TAB_AT_TOP, looks: /^77 nodes, in Chromium 72$/ },
      'a narrow window': { what: TAB_AT_TOP, looks: /^77 nodes, in Chromium 72$/ },
    },
  },
  {
    entry: 'demos/first-app/test/full-list.tsx', record: 'full-list.json', size: [800, 600], steps: listSteps,
    pictures: { 'scrolled the list': 'scrolled.png', 'a narrow window': 'narrow.png' },
    findings: {
      'Tab after the focused button is gone': { what: TAB_AT_TOP, looks: /\(button\): fill / },
      'Tab to an entry out of sight': { what: 'the list does not scroll to the focus', looks: /: rect / },
    },
  },
];

/** What the pictures of a real window show, which the test of pkg/app and `scripts/compare-window.mjs` both do. */
export const WINDOWS = [
  {
    entry: 'demos/first-app/src/main.tsx', size: [800, 600],
    steps: [
      { name: '1-start', actions: [] },
      { name: '2-pressed', actions: [['point', 'More'], ['press']] },
      { name: '3-typed', actions: [['release'], ...click('New entry'), ['type', 'Buy milk']] },
    ],
  },
  {
    entry: 'demos/first-app/test/full-list.tsx', size: [800, 600],
    steps: [
      { name: '4-scrolled', actions: [['point', 'Entries'], ['wheel', 130]] },
      { name: '5-narrow', actions: [['resize', [420, 500]]] },
    ],
  },
];
