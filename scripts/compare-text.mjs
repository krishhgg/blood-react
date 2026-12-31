#!/usr/bin/env node
/**
 * Compares the lines of `pkg/text` with the ones of Chromium.
 *
 *   node scripts/compare-text.mjs [--write]                                   # the recorded texts, no browser needed
 *   node scripts/compare-text.mjs --chromium PATH [--first SEED] [--seeds N]  # more random texts
 *   node scripts/compare-text.mjs --wasm                                      # the recorded texts on Wasm and on native
 *   node scripts/compare-text.mjs --measure                                   # times on native and on Wasm
 *
 * It needs `blood` on PATH. The first form also checks that `texts_fixture.blood` has the exact lines that the
 * program gave. The tests of pkg/text_check compare them on native and the VM. --write updates the file.
 * --wasm and --measure also need `wasm-ld`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from './style-contract.mjs';
import { canBeCut, encodeCase, isRightToLeft, randomCase, spansOf, styleOf, textsOf } from './text-cases.mjs';
import { askChromium, loadRecord, questionsHash, recordedCases } from './text-chromium.mjs';
import { buildProgram, execute } from './tree-check.mjs';
import { WasmProgram } from './wasm-program.mjs';

const FIXTURE_PATH = 'pkg/text_check/src/texts_fixture.blood';

/** In 1/1000 px. Chromium rounds each part of a line up to 1/64 px, and a long line has more parts. */
const TOLERANCE = 100;
const toleranceOf = (width) => TOLERANCE + width / 10_000;

/** It cuts each line height to 1/64 px as well, and those of the lines above add up. */
const TOLERANCE_OF_LINE = 16;

/** The same for a text in one line, which can have many parts. */
const TOLERANCE_OF_ALL = 250;

/** The recorded texts in which a line or a tab exactly fits its space. */
const FITTING = ['random 139'];

/** One line for each text. */
export function runProgram(program, inputs) {
  const run = execute(program, Buffer.from(inputs.join('')));
  const { lines } = run;
  if (run.status !== 0 || lines.length !== inputs.length) {
    throw new Error(`the program ended with ${run.status} on text ${lines.length}:\n${inputs[lines.length]}\n${run.stderr}`);
  }
  return lines;
}

const numbers = (text, separator) => text.split(separator).map(Number);

function parseAnswer(line) {
  const [widest, ...widths] = line.split('|');
  return {
    widest: numbers(widest, ' '),
    answers: widths.map((each) => {
      const [lines, ...others] = each.split(' ');
      const [height, ...rest] = lines.split(';');
      const starting = (mark) => others.filter((other) => other[0] === mark).map((other) => other.slice(1));
      const ranges = starting('=').map((parts) => (parts === '' ? [] : parts.split('/').map((part) => numbers(part, ','))));
      return { height: Number(height), lines: rest.map((fields) => numbers(fields, ',')), points: starting('@').map(Number), ranges, cuts: starting('…').map((cut) => numbers(cut, ',')) };
    }),
  };
}

/** The first character with a width at or after an offset. A browser says nothing of the place of others. */
function visibleFrom({ advances }, offset) {
  let at = 0;
  for (const [length, advance] of advances.flat()) {
    if (at >= offset && advance > 0) return at;
    at += length;
  }
  return at;
}

const isNear = (a, b, tolerance = TOLERANCE) => Math.abs(a - b) <= tolerance;

const contentOf = (text) => textsOf(text).map((each) => each.text).join('');

/** For a line of a text. The first six parts, cut where the span or the script changes, are in `TOLERANCE`. */
function toleranceOfLine(text, width) {
  const parts = textsOf(text).flatMap((each) => each.text.match(/[\p{Script=Arabic}\p{Script=Hebrew}]+|[^\p{Script=Arabic}\p{Script=Hebrew}]+/gu));
  return toleranceOf(width) + Math.max(parts.length - 6, 0) * 1000 / 64;
}

/** White space that is dropped before a newline has the same place on both sides. */
function isSamePlace(text, a, b) {
  const all = contentOf(text);
  const between = all.slice(Math.min(a, b), Math.max(a, b));
  const whiteSpace = styleOf(text)['white-space'];
  // And so has white space that is dropped after other white space.
  if (/^(normal|nowrap|pre-line)$/.test(whiteSpace) && /^[ \t\n]*$/.test(all.slice(Math.max(Math.min(a, b) - 1, 0), Math.max(a, b)))) return true;
  return between === '' || (whiteSpace === 'pre-line' && /^[ \t]*$/.test(between) && all[Math.max(a, b)] === '\n');
}

/**
 * Whether a hyphen starts a span or a part in another direction. For the smallest width Chromium counts no break
 * after it, but its lines do break there.
 */
const hasHyphenAtBorder = (text) => textsOf(text).some((each) => each.text[0] === '-' || (isRightToLeft(text) && each.text.includes('-')));

/** Whether the parts of a selection are the same, each with its line, its left and its width. */
const areNear = (text, found, expected) => found.length === expected.length
  && expected.every(([line, left, width], i) => found[i][0] === line && isNear(found[i][1], left, toleranceOfLine(text, left)) && isNear(found[i][2], width, toleranceOfLine(text, left + width)));

/**
 * Whether a line is cut where Chromium does it. That can only be seen inside of a part with one span, one
 * direction and one script, between tabs and before the spaces at the end. If the last line of `max-lines` is not
 * at the left, the ellipsis of Chromium sticks out at the right.
 */
function isSameCut(text, { cuts, lines }, line, expected, width) {
  const cut = cuts.find(([at]) => at === line);
  if (isRightToLeft(text) && styleOf(text)['white-space'] === 'break-spaces' && (lines.length > 1 || text.style.includes('max-lines'))) return true;
  if (text.style.includes('max-lines') && line + 1 === lines.length && lines[line][1] > 0) return true;
  if (expected === undefined) return cut === undefined || (canBeCut(text) && !/^[ -~][!-~]$/.test(contentOf(text).slice(cut[2] - 1, cut[2] + 1)));
  // Chromium also cuts a line with enough room if it just fits together with the space that is dropped after it.
  if (cut === undefined) return text.fonts.some(({ space }) => isNear(lines[line][2] + space, width * 1000, 2 * 1000 / 64));
  return isNear(cut[1], expected, toleranceOf(expected));
}

/** What differs from the lines of Chromium, or null. */
export function differenceOf(text, line) {
  if (/^[a-z]/.test(line)) return line;
  const found = parseAnswer(line);
  const isUnclear = hasHyphenAtBorder(text);
  const wrongWidth = found.widest.findIndex((width, i) => !(i === 0 && isUnclear) && !isNear(width, text.widest[i], TOLERANCE_OF_ALL + toleranceOf(text.widest[i]) - TOLERANCE));
  if (wrongWidth >= 0) return `${['min', 'max'][wrongWidth]}-content: expected ${text.widest[wrongWidth]}, found ${found.widest[wrongWidth]}`;
  for (const [i, { width, height, lines, points, ranges }] of text.answers.entries()) {
    // Lines without anything visible have no place in a browser.
    const all = found.answers[i].lines.map(([from, ...rest]) => [visibleFrom(text, from), ...rest]);
    const seen = all.filter(([,, size]) => size > 0);
    const isSame = seen.length === lines.length && lines.every((expected, j) => seen[j][0] === expected[0]
      && [1, 2].every((k) => isNear(seen[j][k], expected[k], toleranceOfLine(text, expected[2])))
      && isNear(seen[j][3], expected[3], TOLERANCE + j * TOLERANCE_OF_LINE));
    if (!isSame) return `at ${width} px: expected ${JSON.stringify(lines)}, found ${JSON.stringify(seen)}`;
    if (!isNear(found.answers[i].height, height, TOLERANCE + lines.length * TOLERANCE_OF_LINE)) return `height at ${width} px: expected ${height}, found ${found.answers[i].height}`;
    const wrongCut = lines.findIndex(([,,,, cut], j) => !isSameCut(text, found.answers[i], all.indexOf(seen[j]), cut, width));
    if (wrongCut >= 0) return `at ${width} px, line ${wrongCut}: expected a cut at ${lines[wrongCut][4]}, found ${JSON.stringify(found.answers[i].cuts)}`;
    const wrong = found.answers[i].points.findIndex((at, j) => !isSamePlace(text, at, points[j][2]));
    if (wrong >= 0) return `at ${width} px, point ${points[wrong].slice(0, 2)}: expected ${points[wrong][2]}, found ${found.answers[i].points[wrong]}`;
    const selected = found.answers[i].ranges.map((parts) => parts.map(([line, ...rest]) => [seen.indexOf(all[line]), ...rest]));
    const wrongRange = ranges.findIndex(([,, parts], j) => !areNear(text, selected[j], parts));
    if (wrongRange >= 0) return `at ${width} px, range ${JSON.stringify(ranges[wrongRange])}: found ${JSON.stringify(selected[wrongRange])}`;
  }
  return null;
}

const encode = (text) => encodeCase(text, text, text.answers);

/**
 * Whether a little more or less space gives the lines of Chromium. Then a line is exactly as wide as its space,
 * or a tab has exactly the least room.
 * Chromium rounds the space down to 1/64 px and each part of a line up, so the sum is less exact with more spans.
 */
function isAtEdge(program, text) {
  if (text.refused !== undefined) return false;
  const most = Math.min(1 + spansOf(text).length, 6);
  const shifts = Array.from({ length: 2 * most + 1 }, (_, i) => (i - most) / 64);
  return text.answers.every((answer) => {
    const single = { ...text, answers: [answer] };
    const spaces = [answer.width, Math.floor(answer.width * 64) / 64].flatMap((width) => shifts.map((shift) => Math.max(width + shift, 0)));
    const widths = spaces.map((width) => encodeCase(text, text, [{ ...answer, width }]));
    const tabs = [shifts[0], -shifts[0]].map((shift) => {
      const fonts = text.fonts.map((font) => ({ ...font, least_tab: Math.round(font.least_tab + shift * 1000) }));
      return encodeCase(text, { ...text, fonts }, [answer]);
    });
    const inputs = [...widths, ...tabs];
    return runProgram(program, inputs).some((line) => differenceOf(single, line) === null);
  });
}

/**
 * Compares texts with the lines they should have. Returns whether all agree. `known` has the only texts that
 * may exactly fit their space, if it is given.
 */
function compare(program, texts, lines, known) {
  let failed = 0;
  const edges = [];
  for (const [i, text] of texts.entries()) {
    const difference = differenceOf(text, lines[i]);
    if ((text.refused ?? null) !== null ? difference === `refused ${text.refused}` : difference === null) continue;
    if ((known?.includes(text.name) ?? true) && isAtEdge(program, text)) {
      edges.push(text.name);
      continue;
    }
    failed++;
    if (failed <= 14) console.error(`FAIL: ${text.name}: ${difference}\n  ${JSON.stringify(text.style)} ${JSON.stringify(text.content)}`);
  }
  if (edges.length > 0) console.log(`not compared, a line or a tab exactly fits its space: ${edges.join(', ')}`);
  if (failed > 0) console.error(`FAIL: ${failed} of ${texts.length} texts differ`);
  return failed === 0;
}

/** The recorded texts, if they are still the ones that `text-cases.mjs` gives. */
function expectedTexts() {
  const { texts, questions } = loadRecord();
  const cases = recordedCases();
  const isSame = texts.length === cases.length && cases.every((test, i) => Object.keys(test).every((key) => JSON.stringify(test[key]) === JSON.stringify(texts[i][key])));
  if (!isSame) throw new Error('the record has other texts; run scripts/text-chromium.mjs');
  if (questions !== questionsHash(cases)) throw new Error('the page asks something else than for the record; run scripts/text-chromium.mjs');
  return texts;
}

/** The cases, and enough random texts for a test that runs in the VM as well. */
function fixtureSource(texts, lines) {
  const kept = texts.map((text, i) => ({ text, line: lines[i] }))
    .filter(({ text: { name } }) => !name.startsWith('random') || Number(name.split(' ')[1]) <= 60);
  // Blood writes control characters in another way than JSON.
  const quoted = (text) => JSON.stringify(text).replaceAll('$', '$$$$').replace(/\\(\\|u([0-9a-f]{4}))/g, (all, _, hex) => (hex ? `\\u{${hex}}` : all));
  return [
    '/// Generated by `scripts/compare-text.mjs --write`. Do not edit manually.',
    '///',
    '/// The recorded texts and the exact lines that pkg/text gives. The script has compared them with the',
    '/// ones of Chromium.',
    'namespace breact.text_check',
    '',
    'priv fn recorded_texts() -> Vec<(str, str, str)> {',
    '    let texts: Vec<(str, str, str)> = []',
    ...kept.map(({ text, line }) => `    texts.push((${quoted(text.name)}, ${quoted(encode(text).slice(0, -2))}, ${quoted(line)}))`),
    '    texts',
    '}',
    '',
  ].join('\n');
}

const countOf = (texts) => {
  const lines = texts.flatMap(({ answers }) => answers).reduce((sum, answer) => sum + answer.lines.length, 0);
  return `${texts.length} texts with ${lines} lines`;
};

function compareRecorded(program, write) {
  const texts = expectedTexts();
  const lines = runProgram(program, texts.map(encode));
  if (!compare(program, texts, lines, FITTING)) return false;
  const source = fixtureSource(texts, lines);
  const file = path.join(REPO_ROOT, FIXTURE_PATH);
  if (write) {
    fs.writeFileSync(file, source);
  } else if (fs.readFileSync(file, 'utf8') !== source) {
    console.error(`FAIL: ${FIXTURE_PATH} is out of date; run scripts/compare-text.mjs --write`);
    return false;
  }
  console.log(`ok: ${countOf(texts)} agree with the record within ${TOLERANCE / 1000} px, ` +
    `${texts.filter(({ refused }) => refused).length} are refused by name`);
  return true;
}

function compareLive(program, chromium, first, seeds) {
  const cases = Array.from({ length: seeds }, (_, i) => ({ name: `random ${first + i}`, ...randomCase(first + i) }));
  const answers = askChromium(chromium, cases);
  const texts = cases.map((test, i) => ({ ...test, ...answers[i] }));
  if (!compare(program, texts, runProgram(program, texts.map(encode)))) return false;
  console.log(`ok: ${countOf(texts)} from seed ${first} agree with Chromium within ${TOLERANCE / 1000} px`);
  return true;
}

/** The module has to give exactly the lines of the native program. */
function compareWasm(program, module) {
  const texts = expectedTexts();
  const inputs = texts.map(encode);
  const [expected, found] = [program, module].map((each) => runProgram(each, inputs));
  const wrong = texts.filter((_, i) => found[i] !== expected[i]);
  if (wrong.length > 0) {
    console.error(`FAIL: Wasm gives other lines than native for ${wrong.map(({ name }) => name).join(', ')}`);
    return false;
  }
  console.log(`ok: ${texts.length} texts have the same ${Buffer.byteLength(expected.join('\n'))} bytes of answers on Wasm and on native`);
  return true;
}

const [SAMPLES, NO_SAMPLE] = [1000, 0n];

/** Times each step on native, and then the same ones on Wasm, where there is no clock. In nanoseconds. */
function measure(program, file) {
  console.log(`load ${os.loadavg()[0].toFixed(1)} on ${os.cpus().length} cores, V8 ${process.versions.v8}\nnative\ttext\tstep\tsamples\tmin\tmedian\tp99\tmax`);
  const { lines, status, stderr } = execute(program, Buffer.from('measure'));
  assert.equal(status, 0, stderr);
  for (const line of lines) console.log(`native\t${line}`);
  const module = new WasmProgram(file);
  const timed = (sample, result) => {
    const start = process.hrtime.bigint();
    const isRight = module.call('step_run', sample);
    const elapsed = Number(process.hrtime.bigint() - start);
    assert.equal(isRight, result);
    return elapsed;
  };
  const report = (name, times) => {
    times.sort((a, b) => a - b);
    const last = times.length - 1;
    console.log(['wasm', name, times.length, times[0], times[last >> 1], times[Math.floor(last * 0.99)], times[last]].join('\t'));
  };
  const names = lines.map((line) => line.split('\t').slice(0, 2).join('\t'));
  const rows = () => names.map((_, i) => {
    const sample = module.call('step_open', i >> 2, i & 3);
    return Array.from({ length: SAMPLES }, () => {
      module.call('step_prepare', sample);
      return timed(sample, 1);
    });
  });
  rows(); // V8 only makes fast code of what ran for a while, so this round does not count.
  rows().forEach((times, i) => report(names[i], times));
  report('an empty call\t', Array.from({ length: SAMPLES }, () => timed(NO_SAMPLE, 0)));
}

function main() {
  const { values } = parseArgs({ options: {
    write: { type: 'boolean', default: false },
    chromium: { type: 'string' },
    first: { type: 'string', default: '1001' },
    seeds: { type: 'string', default: '1000' },
    wasm: { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
  } });
  const [first, seeds] = [Number(values.first), Number(values.seeds)];
  if (!Number.isSafeInteger(first) || !(Number.isSafeInteger(seeds) && seeds > 0)) throw new Error('--first and --seeds take whole numbers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'text-check-'));
  try {
    const build = (wasm) => buildProgram(dir, { wasm }, 'text_check');
    const program = build(false);
    if (values.measure) return measure(program, build(true));
    const agrees = values.wasm ? compareWasm(program, build(true))
      : values.chromium === undefined ? compareRecorded(program, values.write)
        : compareLive(program, values.chromium, first, seeds);
    if (!agrees) process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) main();
