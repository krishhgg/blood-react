// What a user does in the apps, with the keys of the Mac. Elements are named by their label or their text.

const [shift, alt, cmd] = [1, 4, 8];

/** What a key means in a field on the Mac: `[KEY, MODIFIERS]`, the command of Chromium, and what pkg/app_check calls that. */
const MEANINGS = [
  ['Backspace', 0, 'deleteBackward', 'delete Back'], ['Delete', 0, 'deleteForward', 'delete Forward'],
  ...[
    ['ArrowLeft', 0, 'moveLeft', 'Left'], ['ArrowRight', 0, 'moveRight', 'Right'], ['ArrowUp', 0, 'moveUp', 'Up'], ['ArrowDown', 0, 'moveDown', 'Down'],
    ['ArrowLeft', alt, 'moveWordLeft', 'WordLeft'], ['ArrowRight', alt, 'moveWordRight', 'WordRight'],
    ['ArrowLeft', cmd, 'moveToLeftEndOfLine', 'LineLeft'], ['ArrowRight', cmd, 'moveToRightEndOfLine', 'LineRight'],
    ['ArrowUp', cmd, 'moveToBeginningOfDocument', 'TextStart'], ['ArrowDown', cmd, 'moveToEndOfDocument', 'TextEnd'],
  ].flatMap(([key, mods, command, motion]) => [[key, mods, command, `move ${motion}`], [key, mods | shift, `${command}AndModifySelection`, `extend ${motion}`]]),
  ['a', cmd, 'selectAll', 'all'], ['c', cmd, 'copy', 'copy'], ['x', cmd, 'cut', 'cut'], ['v', cmd, 'paste', 'paste'],
  ['z', cmd, 'undo', 'undo'], ['z', cmd | shift, 'redo', 'redo'],
];
const WINDOWS_CODES = { Backspace: 8, Tab: 9, Enter: 13, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };

/** Of `Enter`, `cmd+a` or a letter, for Chromium and for pkg/app_check. */
export function keyOf(name) {
  const names = name.split('+');
  const key = names.pop();
  const mods = names.reduce((bits, each) => bits | { shift, alt, cmd }[each], 0);
  const isLetter = key.length === 1;
  const code = key === ' ' ? 'Space' : !isLetter ? key : key >= '0' && key <= '9' ? `Digit${key}` : `Key${key.toUpperCase()}`;
  const [, , command, meaning] = MEANINGS.find(([other, bits]) => other === key && bits === mods) ?? [];
  const text = key === 'Enter' ? '\r' : isLetter && mods === 0 ? key : undefined;
  return { key, code, mods, windowsCode: WINDOWS_CODES[key] ?? key.toUpperCase().charCodeAt(0), command, text, meaning: meaning ?? (key === 'Enter' ? 'line' : text ? `insert ${text}` : 'nothing') };
}

const click = name => [['point', name], ['press'], ['release']];
const add = text => [['type', text], ['key', 'Enter']];

const steps = [
  { name: 'the app has started', actions: [] },
  { name: 'the pointer is over a button', actions: [['point', 'More']] },
  { name: 'the button is pressed', actions: [['press']] },
  { name: 'the button has counted', actions: [['release']] },
  { name: 'the pointer has left', actions: [['point', null]] },
  { name: 'counted down below 0', actions: [...click('Less'), ...click('Less')] },
  { name: 'the field has the focus', actions: click('New entry') },
  { name: 'typed a text', actions: [['type', 'Buy milk']] },
  { name: 'deleted a letter', actions: [['key', 'Backspace']] },
  { name: 'added with the button', actions: click('Add') },
  { name: 'added a long text with Enter', actions: [...click('New entry'), ...add('Call the dentist about the appointment that was moved to next week, and ask whether they have anything earlier')] },
  { name: 'more entries than fit', actions: Array.from({ length: 10 }, (_, i) => add(`Entry ${i + 1}`)).flat() },
  { name: 'scrolled the list', actions: [['point', 'Entries'], ['wheel', 130]] },
  { name: 'scrolled to the end', actions: [['wheel', 5000]] },
  { name: 'removed an entry', actions: click('Remove Entry 9') },
  { name: 'scrolled back', actions: [['wheel', -5000]] },
  { name: 'the key Tab gives the focus to a button', actions: [['key', 'Tab']] },
  { name: 'Enter clicks it', actions: [['key', 'Enter']] },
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
  { name: 'Tab passes over the disabled button', actions: [['key', 'Tab']] },
  { name: 'Tab goes on', actions: [['key', 'Tab']] },
  { name: 'Enter removes the entry with the focus', actions: [['key', 'Enter']] },
  { name: 'a narrow window', actions: [['resize', [420, 500]]] },
  { name: 'a wide window again', actions: [['resize', [800, 600]]] },
  { name: 'Tab after the focused button is gone', actions: [['key', 'Tab']] },
  { name: 'the field has the focus again', actions: click('New entry') },
  { name: 'Tab to an entry out of sight', actions: Array.from({ length: 9 }, () => ['key', 'Tab']) },
];

const key = (name, count = 1) => Array.from({ length: count }, () => ['key', name]);
const letters = text => [...text].flatMap(each => key(each));
/** From one letter of a field to another. */
const drag = (name, from, to) => [['at', [name, from]], ['press'], ['at', [name, to]], ['release']];
/** Faster than React can answer. Only after the last one does everything come to rest. */
const inHurry = actions => actions.map(([name, value], i) => i < actions.length - 1 ? [name, value, 'hurry'] : [name, value]);
const clickTwice = (name, column) => [['at', [name, column]], ['press'], ['release'], ['press', 2], ['release', 2]];

/** Fields that React changes. A place in one is a column, and a line of a text area. */
const fieldSteps = [
  { name: 'the fields', actions: [] },

  { name: 'upper: typed', actions: [...click('upper'), ...letters('one two three')] },
  { name: 'upper: dragged over two letters', actions: drag('upper', 1, 3) },
  { name: 'upper: typed over the selection', actions: letters('x') },
  { name: 'upper: typed on at the end', actions: [...key('cmd+ArrowRight'), ...letters('yz')] },
  { name: 'upper: selected a word with a double click', actions: clickTwice('upper', 7.5) },
  { name: 'upper: cut the word', actions: key('cmd+x') },
  { name: 'upper: undo', actions: key('cmd+z') },
  { name: 'upper: redo', actions: key('shift+cmd+z') },
  { name: 'upper: pasted at the end', actions: [...key('cmd+ArrowRight'), ...key('cmd+v')] },
  { name: 'upper: undo of the paste', actions: key('cmd+z') },
  { name: 'upper: arrows', actions: [...key('cmd+ArrowLeft'), ...key('ArrowRight', 2)] },
  { name: 'upper: arrows with shift', actions: key('shift+ArrowRight', 3) },
  { name: 'upper: back over the start with shift', actions: key('shift+ArrowLeft', 4) },
  { name: 'upper: an arrow ends the selection', actions: key('ArrowRight') },
  { name: 'upper: words', actions: [...key('alt+ArrowRight'), ...key('shift+alt+ArrowLeft')] },
  { name: 'upper: deleted the selection', actions: key('Backspace') },
  { name: 'upper: deleted forward', actions: [...key('cmd+ArrowLeft'), ...key('Delete')] },
  { name: 'upper: a composition', actions: [...key('cmd+ArrowRight'), ['compose', ['n', 1, 1]]] },
  { name: 'upper: the composition ends', actions: [['type', 'n']] },

  { name: 'short: typed more than fits', actions: [...click('short'), ...letters('abcdefg')] },
  { name: 'short: typed in the middle of a full field', actions: [...key('ArrowLeft', 3), ...letters('x')] },
  { name: 'short: copied all', actions: [...key('cmd+a'), ...key('cmd+c')] },
  { name: 'short: pasted twice', actions: [...key('cmd+v'), ...key('cmd+v')] },
  { name: 'short: undo', actions: key('cmd+z') },
  { name: 'short: undo again', actions: key('cmd+z') },
  { name: 'short: redo', actions: key('shift+cmd+z') },

  { name: 'digits: typed letters too', actions: [...click('digits'), ...letters('1a2b3')] },
  { name: 'digits: a letter in the middle', actions: [...key('ArrowLeft', 2), ...letters('x')] },
  { name: 'digits: a letter over a selection', actions: [...key('cmd+ArrowRight'), ...key('shift+ArrowLeft'), ...letters('x')] },
  { name: 'digits: undo', actions: key('cmd+z') },
  { name: 'digits: a composition', actions: [...key('cmd+ArrowRight'), ['compose', ['ka', 2, 2]]] },
  { name: 'digits: the composition ends', actions: [['type', 'か']] },
  { name: 'digits: typed in a hurry', actions: inHurry([...key('cmd+ArrowRight'), ...letters('4x5')]) },

  { name: 'message: typed', actions: [...click('message'), ...letters('hello')] },
  { name: 'message: sent with Enter', actions: key('Enter') },
  { name: 'message: undo after React cleared it', actions: key('cmd+z') },
  { name: 'message: composed', actions: [['compose', ['n', 1, 1]], ['compose', ['ni', 2, 2]]] },
  { name: 'message: chose a part', actions: [['compose', ['にほん', 0, 2]]] },
  { name: 'message: Enter ends the composition', actions: [['confirm', '日本']] },
  { name: 'message: undo of the composition', actions: key('cmd+z') },
  { name: 'message: redo of the composition', actions: key('shift+cmd+z') },
  { name: 'message: sent it', actions: key('Enter') },

  // This field has a handler for keys, so the cut waits for JavaScript.
  { name: 'message: cut and pasted', actions: [...letters('cut'), ...key('cmd+a'), ...key('cmd+x'), ...key('cmd+v', 2)] },
  { name: 'message: sent that too', actions: key('Enter') },
  { name: 'message: cut and pasted in a hurry', actions: inHurry([...letters('cat'), ...key('cmd+a'), ...key('cmd+x'), ...key('cmd+v', 2)]) },
  { name: 'message: sent the cat', actions: key('Enter') },

  { name: 'message: typed on right after Enter', actions: inHurry([...letters('one'), ...key('Enter'), ...letters('two')]) },

  { name: 'free: selected all', actions: [...click('free'), ...key('cmd+a')] },
  { name: 'free: typed over it', actions: letters('new text') },
  { name: 'free: undo', actions: key('cmd+z') },
  { name: 'free: redo', actions: key('shift+cmd+z') },
  { name: 'free: composed in the middle', actions: [...key('cmd+ArrowLeft'), ...key('ArrowRight', 2), ['compose', ['mo', 2, 2]]] },
  { name: 'free: lost the focus in the composition', actions: click('notes') },

  { name: 'notes: three lines', actions: [...letters('first line'), ...key('Enter'), ...letters('second'), ...key('Enter'), ...letters('third line')] },
  { name: 'notes: up and down', actions: [...key('ArrowUp', 2), ...key('ArrowDown')] },
  { name: 'notes: to the end of a selected line', actions: [...key('cmd+ArrowLeft'), ...key('shift+ArrowDown'), ...key('shift+cmd+ArrowRight')] },
  { name: 'notes: selected lines', actions: [...key('ArrowLeft'), ...key('shift+ArrowDown'), ...key('shift+ArrowRight', 10)] },
  { name: 'notes: cut them', actions: key('cmd+x') },
  { name: 'notes: pasted them at the start', actions: [...key('cmd+ArrowUp'), ...key('cmd+v')] },
  { name: 'notes: dragged over lines', actions: [['at', ['notes', 3, 0]], ['press'], ['at', ['notes', 2, 1]], ['release']] },
  { name: 'notes: a line end over the selection', actions: key('Enter') },
  { name: 'notes: undo', actions: key('cmd+z') },

  { name: 'pasted lines into a field of one line', actions: [...key('cmd+a'), ...key('cmd+c'), ...key('cmd+ArrowUp'), ...key('ArrowRight', 3), ...click('free'), ...key('cmd+a'), ...key('cmd+v')] },
  { name: 'Tab leaves the selection of a text area', actions: key('Tab') },
  { name: 'Tab back selects all of a line', actions: key('shift+Tab') },
  { name: 'Tab selects all', actions: [...click('upper'), ...key('Tab')] },
  { name: 'Home', actions: [...key('ArrowRight'), ...key('Home')] },
  { name: 'End', actions: [...key('cmd+ArrowLeft'), ...key('End')] },
  { name: 'undo beyond the first change of a field', actions: [...click('free'), ...key('cmd+z', 3), ...key('shift+cmd+z', 3)] },
];

const CARET_STAYS = 'the caret stays where the user types, and in browsers it goes to the end when an app changes the text';
const TYPING_GOES_ON = 'typing does not wait for React, so the app can hear of a text with a letter that it is about to refuse, and the text ends the same';
const HOME_AND_END = 'on the Mac, Home and End scroll and leave the caret where it is';
const ENDS_LINE = 'on the Mac, a selection that takes a line end is at the end of that line already, and in browsers it goes on to the end of the next one';
const UNDO_IN_FIELD = 'each field has its own undo, and Chromium has one list for the page, so that undo moves the focus to another field';

/**
 * `record` is the file for what Chromium shows, and `pictures` are the files for its pixels after some steps.
 * `findings` are known mistakes of the host: what is wrong after a step, and how each difference looks. A step
 * without its mistake fails too, so that none stays here. `all` has every difference instead, and each has to be there.
 * `others` are the same for what differs on purpose, because the Mac is not as Chromium on Linux, or better for the user.
 */
export const APPS = [
  {
    entry: 'demos/first-app/src/main.tsx', record: 'first-app.json', size: [800, 600], steps,
    pictures: { 'the app has started': 'started.png' },
    findings: {},
  },
  {
    entry: 'demos/first-app/test/full-list.tsx', record: 'full-list.json', size: [800, 600], steps: listSteps,
    pictures: { 'scrolled the list': 'scrolled.png', 'a narrow window': 'narrow.png' },
    findings: {},
  },
  { entry: 'demos/first-app/test/fields.tsx', record: 'fields.json', size: [800, 600], steps: fieldSteps, pictures: {}, findings: {},
    others: {
      'upper: typed over the selection': { what: CARET_STAYS, looks: /("ONXTWO THREE" from|has the selection) 3 to 3, in Chromium .*12 to 12$/ },
      'short: typed in the middle of a full field': { what: CARET_STAYS, looks: /("abxcd" from|has the selection) 3 to 3, in Chromium .*5 to 5$/ },
      'digits: a letter in the middle': { what: CARET_STAYS, looks: /("123" from|has the selection) 1 to 1, in Chromium .*3 to 3$/ },
      'digits: typed in a hurry': { what: TYPING_GOES_ON, looks: /^event 7: change digits "124x5", in Chromium change digits "1245"$/ },
      'notes: to the end of a selected line': { what: ENDS_LINE, looks: /(third line" from|has the selection) 11 to 18, in Chromium .*11 to 28$/ },
      Home: { what: HOME_AND_END, looks: /("abxcd" from|has the selection) 5 to 5, in Chromium .*0 to 0$/ },
      End: { what: HOME_AND_END, looks: /("abxcd" from|has the selection) 0 to 0, in Chromium .*5 to 5$/ },
      'undo beyond the first change of a field': {
        what: UNDO_IN_FIELD, all: [
          'field 1: "abxcd" from 0 to 0, in Chromium "abxcd" from 5 to 5',
          'field 5: "second\\nthird linefirst line\\n" from 3 to 3, in Chromium "second\\nthird linefirst line\\n" from 17 to 17',
          'event 7: change free "new text", in Chromium change notes "first line\\n"',
          'event 8: keydown free "new text" z meta, in Chromium blur free "nemow text"',
          'event 9: change free "one two", in Chromium focus notes "first line\\n"',
          'event 10: keydown free "one two" z shift meta, in Chromium keydown notes "first line\\n" z meta',
          'event 11: change free "new text", in Chromium change notes "first line\\nsecond\\nthird line"',
          'event 12: keydown free "new text" z shift meta, in Chromium keydown notes "first line\\nsecond\\nthird line" z shift meta',
          'event 13: change free "nemow text", in Chromium change notes "first line\\n"',
          'event 14: keydown free "nemow text" z shift meta, in Chromium keydown notes "first line\\n" z shift meta',
          'event 15: change free "second third linefirst line", in Chromium change notes "second\\nthird linefirst line\\n"',
          'event 16: none, in Chromium keydown notes "second\\nthird linefirst line\\n" z shift meta',
          'event 17: none, in Chromium change free "second third linefirst line"',
          'event 18: none, in Chromium blur notes "second\\nthird linefirst line\\n"',
          'event 19: none, in Chromium focus free "second third linefirst line"',
        ],
      },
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
