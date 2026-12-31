#!/usr/bin/env node
/**
 * The cases in which a text field is compared with one of the Mac, written to `text/v1/field-cases.json`.
 *
 *   node scripts/field-cases.mjs [--check]
 *
 * Each case has a text, the selection it starts with and commands. `[` and `|` are both ends of the selection, or
 * `|` is the caret. A line is `columns` letters wide. A command is the selector of a key binding of the Mac, or
 *
 *   ["insertText", TEXT]                or with FROM and TO, the part that it takes the place of
 *   ["setMarkedText", TEXT, FROM, TO]   what an input method shows, with its own selection, and FROM and TO as above
 *   ["select", FROM, TO]                a program sets the selection
 *   ["unmarkText"], ["selectAll"], ["undo"], ["redo"]
 *   ["word", AT], ["paragraph", AT]     a double and a triple click on a character
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './style-contract.mjs';

const CASES_PATH = 'text/v1/field-cases.json';
const WIDE = 60;

const words = 'one two, three.four  don\'t stop\n\nx_1 = f(a, b); 3.14 co-op\n  end';
const wrapped = 'aaa bbb ccc ddd eee fff';

const MOVES = ['moveLeft:', 'moveRight:', 'moveBackward:', 'moveForward:', 'moveUp:', 'moveDown:', 'moveWordLeft:', 'moveWordRight:',
  'moveWordBackward:', 'moveWordForward:', 'moveToLeftEndOfLine:', 'moveToRightEndOfLine:', 'moveToBeginningOfLine:', 'moveToEndOfLine:',
  'moveToBeginningOfParagraph:', 'moveToEndOfParagraph:', 'moveToBeginningOfDocument:', 'moveToEndOfDocument:'];
const extending = (selector) => selector.replace(':', 'AndModifySelection:');
const PARAGRAPH_MOVES = ['moveParagraphBackwardAndModifySelection:', 'moveParagraphForwardAndModifySelection:'];
const DELETES = ['deleteBackward:', 'deleteForward:', 'deleteWordBackward:', 'deleteWordForward:', 'deleteToBeginningOfLine:', 'deleteToEndOfLine:',
  'deleteToBeginningOfParagraph:', 'deleteToEndOfParagraph:'];

const times = (count, command) => Array(count).fill(command);
const typed = (text) => [...text].map((each) => ['insertText', each]);

function casesByHand() {
  const cases = [];
  const add = (name, text, commands, columns = WIDE) => cases.push({ name, text, columns, commands });
  for (const selector of ['moveWordLeft:', 'moveWordRight:', extending('moveWordLeft:'), extending('moveWordRight:'), 'deleteWordBackward:', 'deleteWordForward:']) {
    const isBack = /Left|Backward/.test(selector);
    add(`words, ${selector}`, isBack ? `${words}|` : `|${words}`, times(24, selector));
  }
  for (const selector of [...MOVES, ...MOVES.map(extending), ...PARAGRAPH_MOVES]) {
    for (const [name, text] of [['a selection', 'ab cd\nef [gh ij| kl\nmn op'], ['a selection to the left', 'ab cd\nef |gh ij[ kl\nmn op'], ['a selection of lines', 'ab c[d\nef gh\nij| kl'], ['a caret', 'ab cd\nef gh| ij\nkl']]) {
      add(`${name}, ${selector}`, text, times(3, selector));
    }
  }
  for (const selector of DELETES) {
    add(`from the middle, ${selector}`, 'ab cd\nef gh| ij\nkl mn', times(4, selector));
    add(`a selection, ${selector}`, 'ab cd\nef [gh| ij\nkl mn', times(2, selector));
    add(`wrapped, ${selector}`, 'aaa bbb cc|c ddd eee fff', times(3, selector), 8);
  }
  for (const [first, second] of [['moveToLeftEndOfLine:', 'moveToRightEndOfLine:'], ['moveToBeginningOfParagraph:', 'moveToEndOfParagraph:'], ['moveToBeginningOfDocument:', 'moveToEndOfDocument:'], ['moveWordLeft:', 'moveWordRight:'], ['moveLeft:', 'moveRight:'], ['moveUp:', 'moveDown:']]) {
    add(`${first} and back, extending`, 'ab cd\nef gh| ij\nkl mn', [first, second, second, first].map(extending));
    add(`${first} and back from a selection`, 'ab cd\nef [gh| ij\nkl mn', [first, second, second, first].map(extending));
  }
  add('columns', 'abcdef|\ngh\n\nijklmnop', [...times(4, 'moveDown:'), ...times(4, 'moveUp:'), 'moveLeft:', 'moveDown:', 'moveDown:']);
  add('columns from the end of the text', 'abcdef\ngh|', ['moveDown:', 'moveUp:', 'moveUp:', 'moveDown:', 'moveDown:']);
  add('columns, extending', 'abc|def\ngh\nijklmnop', [...times(4, extending('moveDown:')), ...times(5, extending('moveUp:'))]);
  add('Option+Up', 'ab cd\nef gh| ij\nkl', times(3, ['moveBackward:', 'moveToBeginningOfParagraph:']).flat());
  add('Option+Down', 'ab cd\nef gh| ij\nkl', times(3, ['moveForward:', 'moveToEndOfParagraph:']).flat());
  add('wrapped, by letter', `|${wrapped}`, times(12, 'moveRight:'), 8);
  add('wrapped, down', `a|${wrapped.slice(1)}`, [...times(4, 'moveDown:'), ...times(4, 'moveUp:')], 8);
  add('wrapped, line ends', `aa|${wrapped.slice(2)}`, ['moveToRightEndOfLine:', 'moveToRightEndOfLine:', 'moveRight:', 'moveToLeftEndOfLine:', 'moveLeft:', 'moveToRightEndOfLine:', 'moveDown:', ['insertText', 'x']], 8);
  add('wrapped, line ends, extending', `aa|${wrapped.slice(2)}`, ['moveToRightEndOfLine:', 'moveDown:', 'moveToLeftEndOfLine:', 'moveUp:'].map(extending), 8);
  add('a long word', '|abcdefghijklmnopqrst uv', [...times(4, 'moveDown:'), 'moveToLeftEndOfLine:', 'moveUp:', 'moveToRightEndOfLine:'], 8);
  add('an empty text', '|', [...MOVES, ...DELETES, 'insertNewline:', 'deleteBackward:']);
  add('after the last line end', 'ab\n|', ['moveUp:', 'moveDown:', 'moveToLeftEndOfLine:', 'deleteToBeginningOfLine:', 'insertNewline:', 'moveUp:', 'moveUp:', 'moveDown:']);
  add('emoji and marks', 'e\u0301👋🏽👨‍👩‍👧🇺🇸🇩🇪é|', times(6, 'moveLeft:'));
  add('deleting emoji and marks', 'ae\u0301👋🏽👨‍👩‍👧🇺🇸🇩🇪é|', times(8, 'deleteBackward:'));
  add('deleting emoji and marks forward', '|ae\u0301👋🏽👨‍👩‍👧🇺🇸🇩🇪é', times(8, 'deleteForward:'));
  add('Chinese and Japanese', '|日本語のテキスト。カタカナ、漢字', times(8, 'moveWordRight:'));
  add('right to left', 'ab |שלום עולם cd', times(14, 'moveRight:'));
  add('right to left, back', 'ab שלום עולם c|d', times(14, 'moveLeft:'));
  add('right to left, words', '|ab שלום עולם cd', [...times(5, 'moveWordRight:'), ...times(5, 'moveWordLeft:')]);
  add('right to left, forward', '|ab שלום cd', times(10, 'moveForward:'));
  add('right to left, a selection', 'ab ש[לו|ם cd', ['moveLeft:', extending('moveLeft:'), extending('moveLeft:'), extending('moveRight:'), 'moveRight:']);
  for (const kind of ['word', 'paragraph']) {
    for (const at of [0, 3, 4, 7, 9, 13, 14, 19, 21, 25, 30, 31, 32, 35, 39, 47, 53, 57, 60, 62]) add(`${kind} at ${at}`, `|${words}`, [[kind, at]]);
  }
  add('typing', '|', [...typed('ab c'), 'insertNewline:', ...typed('de'), 'deleteBackward:', ['insertText', '日本']]);
  add('typing over a selection', 'a[bc|d', typed('xy'));
  add('undo typing', '|', [...typed('ab c'), ['undo'], ['redo'], ['undo']]);
  add('undo typing in two places', 'xy|', [...typed('ab'), 'moveLeft:', ...typed('cd'), ['undo'], ['undo'], ['redo'], ['redo']]);
  add('undo typing over a selection', 'a[bc|d', [...typed('xy'), ['undo'], ['redo']]);
  add('undo deleting', 'abcdef|', [...times(3, 'deleteBackward:'), ['undo'], ['redo']]);
  add('undo deleting forward', 'ab|cdef', [...times(3, 'deleteForward:'), ['undo'], ['redo']]);
  add('undo deleting words', 'ab cd ef|', [...times(2, 'deleteWordBackward:'), ['undo'], ['undo'], ['redo']]);
  add('undo typing and deleting', '|', [...typed('abc'), 'deleteBackward:', 'deleteBackward:', ...typed('de'), ['undo'], ['undo'], ['undo']]);
  add('undo a new line', 'ab|', [...typed('c'), 'insertNewline:', ...typed('d'), ['undo'], ['undo'], ['undo']]);
  add('undo a deleted selection', 'a[bc|d', ['deleteBackward:', ['undo'], ['redo']]);
  add('a composition', 'ab|c', [['setMarkedText', 'k', 1, 1], ['setMarkedText', 'か', 1, 1], ['setMarkedText', 'かん', 2, 2], ['insertText', '感'], ['undo'], ['redo']]);
  add('a composition over a selection', 'a[bc|d', [['setMarkedText', 'k', 1, 1], ['setMarkedText', 'か', 0, 1], ['insertText', '化'], ['undo']]);
  add('a composition that ends', 'ab|c', [['setMarkedText', 'かん', 0, 1], ['unmarkText'], ['insertText', 'x']]);
  add('a composition that is given up', 'ab|c', [['setMarkedText', 'k', 1, 1], ['setMarkedText', '', 0, 0], ['insertText', 'x']]);
  add('a composition that is given up over a selection', 'a[bc|d', [['setMarkedText', 'k', 1, 1], ['setMarkedText', '', 0, 0], ['undo']]);
  add('moving in a composition', 'ab|c', [['setMarkedText', 'かん', 2, 2], 'moveLeft:', ['insertText', 'x']]);
  for (const text of ['a = b', 'a + b == c', 'a => b', 'a $5 b', 'a €5 b', 'a → b', 'a 👋 b', 'a ... b', 'a -- b', 'a "" b', '(=) b', 'a* b', 'a # b', 'a % b', 'a @b', 'a & b', 'a ~ b', 'a | b'.replace('|', '¦'), 'a × b', 'a © b', 'a ^ b', 'a \\ b', 'a / b', 'a _ b', 'x=1;', 'a.b(c)=d']) {
    for (const [mark, selectors] of [['back', ['moveWordLeft:', 'deleteWordBackward:']], ['forward', ['moveWordRight:', 'deleteWordForward:']]]) {
      for (const selector of selectors) add(`symbols ${text}, ${selector}`, mark === 'back' ? `${text}|` : `|${text}`, times(4, selector));
    }
  }
  add('undo typing and deleting more', 'xy|', [...typed('ab'), ...times(3, 'deleteBackward:'), ['undo'], ['undo'], ['redo'], ['redo']]);
  add('undo all that was typed', 'xy|', [...typed('ab'), ...times(2, 'deleteBackward:'), ['undo'], ['undo']]);
  add('undo deleting and typing', 'xyz|', [...times(2, 'deleteBackward:'), ...typed('ab'), ['undo'], ['undo'], ['redo']]);
  add('undo typing over a selection and deleting', 'a[bc|d', [...typed('xy'), 'deleteBackward:', 'deleteBackward:', ['undo'], ['undo']]);
  add('undo typing and deleting a word', '|', [...typed('ab cd'), 'deleteWordBackward:', ['undo'], ['undo']]);
  add('undo deleting in both directions', 'ab|cd', ['deleteBackward:', 'deleteForward:', ['undo'], ['undo']]);
  add('undo typing with a selection between', 'ab|', [...typed('c'), extending('moveLeft:'), 'moveRight:', ...typed('d'), ['undo'], ['undo']]);
  add('undo new lines', '|', [...times(3, 'insertNewline:'), ['undo'], ['redo']]);
  add('undo a composition and typing', 'ab|', [...typed('c'), ['setMarkedText', 'か', 1, 1], ['insertText', '化'], ...typed('d'), ['undo'], ['undo'], ['undo']]);
  for (const side of ['Backward', 'Forward']) {
    for (const text of ['ab cd\nef gh| ij\nkl', 'ab\nc[d\n\nef| gh\nij', 'ab\nc|d\n\nef[ gh\nij']) add(`paragraphs ${side}, ${text}`, text, times(4, `moveParagraph${side}AndModifySelection:`));
  }
  add('select all', 'ab\ncd|', [['selectAll'], 'moveLeft:', ['selectAll'], 'moveDown:', ['selectAll'], extending('moveLeft:')]);
  const [left, right] = [extending('moveLeft:'), extending('moveRight:')];
  for (const [text, selector] of [['ab |אבג cd', right], ['a|b אבג cd', right], ['ab אבג| cd', left], ['ab אבג c|d', left], ['|שלום עולם', left], ['שלום עולם|', right], ['שלום 12|34 עולם', left], ['שלום 12|34 עולם', right]]) {
    add(`both directions, ${text}, ${selector}`, text, times(10, selector));
  }
  add('from the right, extending and back', 'שלום ע|ולם', [...times(3, right), ...times(3, left)]);
  for (const text of ['ab c[d\nef g|h', 'ab c|d\nef g[h', 'ab c[d\n|ef\ngh', 'ab [cd| ef', 'ab |cd[ ef']) {
    for (const [first, second] of [['moveToLeftEndOfLine:', 'moveToRightEndOfLine:'], ['moveToEndOfLine:', 'moveToBeginningOfLine:'], ['moveToBeginningOfParagraph:', 'moveToEndOfParagraph:'], ['moveToEndOfDocument:', 'moveToBeginningOfDocument:']]) {
      add(`to the edges, ${first} ${text}`, text, [first, second, first].map(extending));
    }
  }
  add('undo and redo, then typing', '|', [...typed('a'), ['undo'], ['redo'], ...typed('b'), ['undo'], ['undo']]);
  add('undo, then typing', 'xy|', [...typed('ab'), 'moveLeft:', ...typed('cd'), ['undo'], ...typed('e'), ['undo'], ['undo']]);
  add('undo taking back, then typing', '|', [...typed('abc'), 'deleteBackward:', ['undo'], ...typed('d'), ['undo']]);
  add('undo deleting a word, then taking back', 'ab cd|', ['deleteWordBackward:', ...typed('x'), ['undo'], 'deleteBackward:', ['undo'], ['undo']]);
  add('columns, a selection that ends', 'abcdefgh|\nij\nklmnopqrs', [extending('moveDown:'), extending('moveDown:'), 'moveUp:', 'moveUp:']);
  add('columns, at the edge of the text', 'abcdefgh\nijk|', ['moveDown:', 'moveUp:', 'moveUp:', 'moveDown:']);
  add('columns, back from the edge', 'abcdefg|h\nijk', ['moveDown:', 'moveDown:', 'moveUp:']);
  // A caret never stands inside of a character, also when an edit joins what is around it: marks, Korean letters, flags and emoji.
  const mark = '\u0301';
  add('a caret that is set inside of a character', `ae${mark}x|`, [['select', 2, 2], 'deleteBackward:', ['undo'], ['select', 2, 2], ['insertText', 'Z']]);
  add('a selection that starts inside of a character', `|ae${mark}o${mark}x`, [['select', 2, 4], ['select', 2, 3], ['insertText', 'Z']]);
  add('a selection that ends inside of a character', `ae${mark}x|`, [['select', 0, 2], ['insertText', 'Z']]);
  add('typing before a mark', `|${mark}x`, [...typed('ab'), 'moveRight:', 'moveLeft:', 'moveLeft:', 'deleteForward:']);
  add('undo typing before a mark', `|${mark}x`, [...typed('a'), ['undo'], ['redo'], ...typed('b')]);
  for (const [name, first, second] of [['Korean letters', '\u1100', '\u1161'], ['halves of a flag', '\u{1F1FA}', '\u{1F1F8}'], ['a joiner and an emoji', '\u{1F469}\u200D', '\u{1F467}']]) {
    add(`deleting between ${name}`, `z${first}x|${second}y`, ['deleteBackward:', ['insertText', 'Z'], 'deleteBackward:', 'deleteForward:']);
    add(`deleting forward between ${name}`, `z${first}|x${second}y`, ['deleteForward:', 'moveRight:', 'deleteBackward:']);
    add(`deleting a selection between ${name}`, `z${first}[xy|${second}y`, ['deleteBackward:', 'deleteBackward:']);
  }
  add('a composition before a mark', `|${mark}x`, [['setMarkedText', 'k', 1, 1], ['insertText', 'c'], ...typed('d')]);
  add('a composition before a mark that ends', `|${mark}x`, [['setMarkedText', 'k', 1, 1], ['unmarkText'], 'moveRight:']);
  add('a composition before a mark that is given up', `|${mark}x`, [['setMarkedText', 'k', 1, 1], ['setMarkedText', '', 0, 0], ...typed('d')]);
  add('a caret inside of a character of a composition', 'a|x', [['setMarkedText', `e${mark}o`, 1, 1], ['setMarkedText', `e${mark}o`, 1, 2], ['unmarkText']]);
  // The system can name any part of the text, also one that starts or ends inside of a character.
  for (const [text, ranges] of [[`ae${mark}o${mark}x|`, [[2, 2], [2, 3], [2, 4], [0, 2], [1, 4], [1, 3]]], ['z\u1100\u1161y|', [[2, 2], [2, 3], [1, 2]]], ['z\u{1F1FA}\u{1F1F8}y|', [[3, 3], [3, 5], [1, 3]]]]) {
    for (const [from, to] of ranges) {
      add(`${from} to ${to} of ${text} replaced`, text, [['insertText', 'Z', from, to], ['insertText', 'Q']]);
      add(`${from} to ${to} of ${text} composed`, text, [['setMarkedText', 'k', 1, 1, from, to], ['setMarkedText', 'ka', 2, 2], ['insertText', 'c']]);
    }
  }
  for (const [from, to] of [[1, 1], [2, 2], [2, 3], [1, 2], [2, 4]]) {
    add(`${from} to ${to} replaced in a composition`, 'a|x', [['setMarkedText', `e${mark}o`, 3, 3], ['insertText', 'Z', from, to], ['insertText', 'Q']]);
    add(`${from} to ${to} composed in a composition`, 'a|x', [['setMarkedText', `e${mark}o`, 3, 3], ['setMarkedText', 'k', 1, 1, from, to], ['insertText', 'Q']]);
  }
  for (const text of ['a|bcdef', 'ab|cdef', 'abc|def', 'abcd|ef', 'abcde|f', 'a[b|cdef', 'a[bc|def', 'abc[d|ef', 'abcd[e|f', 'abcd|e[f']) {
    add(`2 to 4 replaced in ${text}`, text, [['insertText', 'XYZ', 2, 4], ['insertText', 'Q']]);
    add(`2 to 4 deleted in ${text}`, text, [['insertText', '', 2, 4]]);
    add(`2 to 2 replaced in ${text}`, text, [['insertText', 'XY', 2, 2]]);
  }
  add('2 to 4 deleted by an input method', 'abcdef|', [['setMarkedText', '', 0, 0, 2, 4], ['insertText', 'Q']]);
  add('deleting between Korean letters, with the caret after them', 'z\u1100x\u1161y|', [['insertText', '', 2, 3], ['insertText', 'Q']]);
  return cases;
}

/** The same numbers for a seed on every machine. */
function randomFrom(seed) {
  let state = seed;
  const below = (count) => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
  return { below, pick: (list) => list[below(list.length)] };
}

const PARTS = ['a', 'to', 'the', 'end', 'x.', '(b', 'c)', '3.14', 'it\'s', 'co-op', 'one,', '\n', '\n', ' ', 'word', 'foo_bar', 'a/b', '"q"'];

/** Few commands on a short text, because all after a first difference says little. */
function randomCase(seed) {
  const random = randomFrom(seed * 104729);
  const columns = random.pick([WIDE, 12, 9]);
  // The Mac ends a line after the slash of `a/b`, and Chromium does not.
  const parts = columns === WIDE ? PARTS : PARTS.filter((part) => part !== 'a/b');
  const text = Array.from({ length: 4 + random.below(9) }, () => random.pick(parts)).join(' ');
  const [from, to] = [random.below(text.length + 1), random.below(text.length + 1)];
  const marks = random.below(2) === 0 ? [[from, '|']] : from === to ? [[from, '|']] : [[from, '['], [to, '|']];
  marks.sort((a, b) => b[0] - a[0]);
  const marked = marks.reduce((all, [at, mark]) => all.slice(0, at) + mark + all.slice(at), text);
  const command = () => {
    const kind = random.below(10);
    if (kind < 4) return random.pick(MOVES);
    if (kind < 8) return extending(random.pick(MOVES));
    return kind === 8 ? random.pick(DELETES) : ['insertText', random.pick(['x', 'y z', ' '])];
  };
  return { name: `random ${seed}`, text: marked, columns, commands: Array.from({ length: 5 }, command) };
}

/** One line for each case. */
export const fieldCases = () => [...casesByHand(), ...Array.from({ length: 400 }, (_, i) => randomCase(i + 1))];
const format = (cases) => `[\n${cases.map((each) => `  ${JSON.stringify(each)}`).join(',\n')}\n]\n`;

export const readCases = () => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, CASES_PATH), 'utf8'));
export const areCurrent = () => fs.readFileSync(path.join(REPO_ROOT, CASES_PATH), 'utf8') === format(fieldCases());

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    if (!areCurrent()) throw new Error(`${CASES_PATH} is not what this script writes`);
  } else {
    fs.writeFileSync(path.join(REPO_ROOT, CASES_PATH), format(fieldCases()));
  }
  console.log(`ok: ${fieldCases().length} cases with ${fieldCases().reduce((sum, { commands }) => sum + commands.length, 0)} commands`);
}
