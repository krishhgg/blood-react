#!/usr/bin/env node
/**
 * Compares the text field of `pkg/text` with an NSTextView of the Mac.
 *
 *   node scripts/compare-field.mjs [--all]
 *
 * `scripts/field-cases.mjs` writes the cases, and `scripts/field-mac.m` records on a Mac what its field does after
 * each command. The system has two halves for text, TextKit 1 and 2, which differ in some cases. Ours has to be as one of
 * them in all of a case. The comparison needs no Mac. The differences in `ON_PURPOSE`
 * have to be there. --all shows all others, and not only 40. It needs `blood` on PATH.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areCurrent, readCases } from './field-cases.mjs';
import { REPO_ROOT } from './style-contract.mjs';
import { buildProgram, execute } from './tree-check.mjs';

const RECORD_PATH = 'text/v1/field-mac.json';

/** Differences that we want, each with its reason, as [reason, (case, command, expected, found) => boolean]. */
const ON_PURPOSE = [];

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
  const wanted = ON_PURPOSE.map(() => 0);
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
    const reason = ON_PURPOSE.findIndex(([, matches]) => matches(test, test.commands[at], expected[at], found[at]));
    if (reason >= 0) wanted[reason] += 1;
    else failures.push(`${test.name}, ${test.columns} columns, command ${at + 1}, ${JSON.stringify(test.commands[at])}\n  before: ${at === 0 ? JSON.stringify(test.text) : show(expected[at - 1])}\n  Mac:    ${show(expected[at])}\n  ours:   ${show(found[at])}`);
  }
  for (const [i, [reason]] of ON_PURPOSE.entries()) console.log(`on purpose, ${wanted[i]} cases: ${reason}`);
  const unused = ON_PURPOSE.filter((_, i) => wanted[i] === 0);
  if (unused.length > 0) failures.push(...unused.map(([reason]) => `no case has this any more: ${reason}`));
  if (failures.length > 0) {
    console.log((process.argv.includes('--all') ? failures : failures.slice(0, 40)).join('\n'));
    console.log(`${failures.length} differences from ${system}`);
    process.exitCode = 1;
    return;
  }
  console.log(`ok: ${cases.length} cases with ${steps} commands are as on ${system}, but for ${wanted.reduce((sum, each) => sum + each, 0)} on purpose`);
}

main();
