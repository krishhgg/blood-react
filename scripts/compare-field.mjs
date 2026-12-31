#!/usr/bin/env node
/**
 * Compares the text field of `pkg/text` with an NSTextView of the Mac.
 *
 *   node scripts/compare-field.mjs [--all]
 *
 * `scripts/field-cases.mjs` writes the cases, and `scripts/field-mac.m` records on a Mac what its field does after
 * each command. The comparison needs no Mac. The system has two halves for text, TextKit 1 and 2, which differ in some
 * cases. Ours has to be as one of them in all of a case, or the case is named in `ON_PURPOSE`. --all shows all other
 * differences, and not only 40. It needs `blood` on PATH.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areCurrent, readCases } from './field-cases.mjs';
import { REPO_ROOT } from './style-contract.mjs';
import { buildProgram, execute } from './tree-check.mjs';

const RECORD_PATH = 'text/v1/field-mac.json';

/** Differences that we want, as reasons with the names of the cases. */
const ON_PURPOSE = [
  ['Chinese and Japanese words need a dictionary', ['Chinese and Japanese']],
  ['a selection goes on letter by letter where the direction of the text changes, and the one of the Mac jumps or stands still', [
    'right to left, a selection', 'both directions, a|b אבג cd, moveRightAndModifySelection:', 'both directions, ab אבג c|d, moveLeftAndModifySelection:',
    'both directions, שלום 12|34 עולם, moveLeftAndModifySelection:', 'both directions, שלום 12|34 עולם, moveRightAndModifySelection:',
  ]],
  ['a motion ends a composition, because the input method gets the keys that move in it', ['moving in a composition']],
  ['undo gives back the caret as it was before a character was deleted forward', ['undo deleting forward', 'undo deleting in both directions']],
  ['an emoji is deleted alone in both directions', ['symbols a 👋 b, deleteWordBackward:']],
  ['the TextKits differ in paragraphs, and ours takes no line end and stops where the selection started', [
    'a selection to the left, moveParagraphForwardAndModifySelection:', 'paragraphs Forward, ab\nc|d\n\nef[ gh\nij',
  ]],
  ['a motion to an edge never makes a selection smaller, as TextKit 2 does, and the end that it moved goes on, where TextKit 1 can move the other one', [
    'random 16', 'random 103', 'random 248', 'random 353',
  ]],
  ['down goes one line on from the end of a wrapped line, where TextKit 2 goes on two, and TextKit 1 moves the other end after the next motion to an edge', ['wrapped, line ends, extending']],
  ['by words a selection first shrinks to nothing and goes on from there, where TextKit 2 goes past that, and TextKit 1 still knows the other end', ['random 352']],
  ['a selection takes whole characters at both ends, where the Mac lets one that starts at an edge end inside of a character and then takes that apart', [
    'a selection that ends inside of a character',
  ]],
];

const MOTIONS = {
  Left: 'Left', Right: 'Right', Backward: 'Back', Forward: 'Forward', Up: 'Up', Down: 'Down', WordLeft: 'WordLeft', WordRight: 'WordRight',
  WordBackward: 'WordBack', WordForward: 'WordForward', ToLeftEndOfLine: 'LineLeft', ToRightEndOfLine: 'LineRight', ToBeginningOfLine: 'LineStart',
  ToEndOfLine: 'LineEnd', ToBeginningOfParagraph: 'ParagraphStart', ToEndOfParagraph: 'ParagraphEnd', ParagraphBackward: 'ParagraphBack',
  ParagraphForward: 'ParagraphForward', ToBeginningOfDocument: 'TextStart', ToEndOfDocument: 'TextEnd',
};

const escape = (text) => text.replaceAll('\\', '\\s').replaceAll('\n', '\\n').replaceAll('\t', '\\t');

function encodeCommand(command) {
  if (Array.isArray(command)) return command.map((each) => (typeof each === 'string' ? escape(each) : each)).join('\t');
  if (command === 'insertNewline:') return 'insertText\t\\n';
  const [, verb, name, extends_] = command.match(/^(move|delete)(.*?)(AndModifySelection)?:$/) ?? [];
  if (MOTIONS[name] === undefined) throw new Error(`no motion for ${command}`);
  return `${verb === 'delete' ? 'delete' : extends_ ? 'extend' : 'move'}\t${MOTIONS[name]}`;
}

function encodeCase({ text, columns, commands }) {
  const [caret, start] = [text.indexOf('|'), text.indexOf('[')];
  const anchor = start < 0 ? caret : start < caret ? start : start - 1;
  const head = [columns, anchor, start >= 0 && start < caret ? caret - 1 : caret, escape(text.replace(/[|[]/g, ''))];
  return `${[head.join('\t'), ...commands.map(encodeCommand)].join('\n')}\n\n`;
}

/** [from, to, from and to of what is composed, side, text] after each command. */
const parseLine = (line) => line.split('\t').map((step) => {
  const [, from, to, markedFrom, markedTo, side, text] = step.match(/^(\d+),(\d+),(-?\d+),(-?\d+),([-01]),(.*)$/) ?? [];
  if (from === undefined) throw new Error(`the program answered ${JSON.stringify(line)}`);
  return [Number(from), Number(to), Number(markedFrom), Number(markedTo), side === '-' ? null : Number(side), text.replaceAll('\\n', '\n').replaceAll('\\t', '\t').replaceAll('\\s', '\\')];
});

/** The place of the first step that differs, or -1. TextKit 2 often says that a caret is at the end of a line where it is not. */
const firstDifference = (expected, other, found) => expected.findIndex((step, j) => step.some((value, i) => (
  value !== found[j][i] && !(i === 4 && (found[j][i] === null || other[j][i] === found[j][i])))));

/** The text with its selection in brackets, or with `|` for a caret. */
function show([from, to, markedFrom, markedTo, side, text]) {
  const shown = from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`;
  return JSON.stringify(shown) + (markedFrom < 0 ? '' : ` composed ${markedFrom} to ${markedTo}`) + (from === to && side === 1 ? ' at the end of the line' : '');
}

function main() {
  if (!areCurrent()) throw new Error('the cases are not the ones of scripts/field-cases.mjs');
  const cases = readCases();
  const { system, cases: recorded } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RECORD_PATH), 'utf8'));
  if (recorded.length !== cases.length || cases.some(({ name }, i) => name !== recorded[i].name)) throw new Error('the record has other cases; run scripts/field-mac.m on a Mac');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'field-check-'));
  let lines;
  try {
    const run = execute(buildProgram(dir, {}, 'text_check'), Buffer.from(`field\n${cases.map(encodeCase).join('')}`));
    if (run.status !== 0 || run.lines.length !== cases.length) throw new Error(`the program ended with ${run.status} in case ${run.lines.length}\n${run.stderr}`);
    lines = run.lines;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const wanted = new Map(ON_PURPOSE.flatMap(([reason, names]) => names.map((name) => [name, reason])));
  const count = wanted.size;
  const failures = [];
  let steps = 0;
  for (const [i, test] of cases.entries()) {
    const found = parseLine(lines[i]);
    const expected = recorded[i].steps;
    if (expected.length !== found.length) throw new Error(`${test.name}: the record has ${expected.length} steps, and we have ${found.length}`);
    const older = recorded[i].older ?? expected;
    const at = firstDifference(older, expected, found) < 0 ? -1 : firstDifference(expected, older, found);
    steps += at < 0 ? expected.length : at;
    if (at < 0) continue;
    if (!wanted.delete(test.name)) failures.push(`${test.name}, ${test.columns} columns, command ${at + 1}, ${JSON.stringify(test.commands[at])}\n  before: ${at === 0 ? JSON.stringify(test.text) : show(expected[at - 1])}\n  Mac:    ${show(expected[at])}\n  ours:   ${show(found[at])}`);
  }
  for (const [reason, names] of ON_PURPOSE) console.log(`on purpose, ${names.length} cases: ${reason}`);
  for (const [name, reason] of wanted) failures.push(`${name} does not differ any more: ${reason}`);
  if (failures.length > 0) {
    console.log((process.argv.includes('--all') ? failures : failures.slice(0, 40)).join('\n'));
    console.log(`${failures.length} differences from ${system}`);
    process.exitCode = 1;
    return;
  }
  console.log(`ok: ${cases.length} cases with ${steps} commands are as on ${system}, but for ${count} on purpose`);
}

main();
