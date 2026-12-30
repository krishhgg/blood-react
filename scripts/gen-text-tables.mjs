#!/usr/bin/env node
/**
 * Writes `pkg/text/src/unicode_tables.blood`: what text layout asks about a character.
 *
 *   node scripts/gen-text-tables.mjs DIR           # write the file
 *   node scripts/gen-text-tables.mjs DIR --check   # compare it with the data, write nothing
 *
 * DIR has these files of the Unicode Character Database 17.0.0, from https://www.unicode.org/Public/17.0.0/ucd/:
 * LineBreak.txt, EastAsianWidth.txt, DerivedCoreProperties.txt, auxiliary/GraphemeBreakProperty.txt,
 * auxiliary/WordBreakProperty.txt, emoji/emoji-data.txt, extracted/DerivedGeneralCategory.txt, extracted/DerivedBidiClass.txt and BidiBrackets.txt.
 * Their directories don't matter. The license is in THIRD-PARTY-NOTICES.md.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '17.0.0';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'pkg/text/src/unicode_tables.blood');
const CODE_POINTS = 0x110000;

/** The classes of UAX 14 after its rule LB1. `SA` is what is left of it without marks. */
const LINE_CLASSES = ['AL', 'AK', 'AP', 'AS', 'B2', 'BA', 'BB', 'BK', 'CB', 'CL', 'CM', 'CP', 'CR', 'EB', 'EM', 'EX',
  'GL', 'H2', 'H3', 'HH', 'HL', 'HY', 'ID', 'IN', 'IS', 'JL', 'JT', 'JV', 'LF', 'NL', 'NS', 'NU', 'OP', 'PO', 'PR',
  'QU', 'RI', 'SP', 'SY', 'VF', 'VI', 'WJ', 'ZW', 'ZWJ', 'SA', 'QU_PI', 'QU_PF'];
/** The classes of UAX 29. */
const CLUSTER_CLASSES = ['Other', 'CR', 'LF', 'Control', 'Extend', 'ZWJ', 'Regional_Indicator', 'Prepend',
  'SpacingMark', 'L', 'V', 'T', 'LV', 'LVT'];
/** The word classes of UAX 29. */
const WORD_CLASSES = ['Other', 'CR', 'LF', 'Newline', 'Extend', 'ZWJ', 'Format', 'Regional_Indicator', 'Katakana',
  'Hebrew_Letter', 'ALetter', 'Single_Quote', 'Double_Quote', 'MidNumLet', 'MidLetter', 'MidNum', 'Numeric',
  'ExtendNumLet', 'WSegSpace'];
/** `Indic_Conjunct_Break`. */
const CONJUNCT_CLASSES = ['None', 'Consonant', 'Linker', 'Extend'];
/** The classes of UAX 9. The ones from `R` on make a text need its rules. */
const BIDI_CLASSES = ['L', 'EN', 'ES', 'ET', 'CS', 'NSM', 'BN', 'B', 'S', 'WS', 'ON', 'LRE', 'LRO', 'PDF', 'LRI', 'FSI',
  'PDI', 'R', 'AL', 'AN', 'RLE', 'RLO', 'RLI'];
const LONG_BIDI_CLASSES = { Left_To_Right: 'L', Right_To_Left: 'R', Arabic_Letter: 'AL', European_Terminator: 'ET' };

/** The value of each code point, from lines like `0041..005A ; AL # comment`. */
function readProperty(dir, name, valueOf) {
  const text = fs.readFileSync(path.join(dir, name), 'utf8');
  if (!text.includes(VERSION) && !text.includes('Version: 17.0')) throw new Error(`${name} is not of Unicode ${VERSION}`);
  const values = new Array(CODE_POINTS);
  for (const line of text.split('\n')) {
    const [range, ...fields] = line.split('#')[0].split(';').map((field) => field.trim());
    const value = fields.length > 0 ? valueOf(fields) : undefined;
    if (value === undefined) continue;
    const [from, to = from] = range.split('..').map((digits) => parseInt(digits, 16));
    values.fill(value, from, to + 1);
  }
  return values;
}

/** The bidi classes. Those of characters that are not assigned stand in comments. */
function readBidi(dir) {
  const name = 'DerivedBidiClass.txt';
  const values = new Array(CODE_POINTS).fill('L');
  for (const [, from, to, long] of fs.readFileSync(path.join(dir, name), 'utf8').matchAll(/@missing: (\w+)\.\.(\w+); (\w+)/g)) {
    values.fill(LONG_BIDI_CLASSES[long], parseInt(from, 16), parseInt(to, 16) + 1);
  }
  readProperty(dir, name, ([value]) => value).forEach((value, c) => { values[c] = value; });
  return values;
}

/** The opening brackets with the closing one of each. */
function readBrackets(dir) {
  const pairs = [];
  readProperty(dir, 'BidiBrackets.txt', ([other, type]) => (type === 'o' ? parseInt(other, 16) : undefined))
    .forEach((closing, opening) => pairs.push([opening, closing]));
  return pairs;
}

function readData(dir) {
  const first = ([value]) => value;
  return {
    line: readProperty(dir, 'LineBreak.txt', first),
    width: readProperty(dir, 'EastAsianWidth.txt', first),
    category: readProperty(dir, 'DerivedGeneralCategory.txt', first),
    cluster: readProperty(dir, 'GraphemeBreakProperty.txt', first),
    word: readProperty(dir, 'WordBreakProperty.txt', first),
    bidi: readBidi(dir),
    brackets: readBrackets(dir),
    pictographic: readProperty(dir, 'emoji-data.txt', ([name]) => (name === 'Extended_Pictographic' ? true : undefined)),
    conjunct: readProperty(dir, 'DerivedCoreProperties.txt', ([name, value]) => (name === 'InCB' ? value : undefined)),
  };
}

function lineClass(data, c) {
  const given = data.line[c] ?? 'XX';
  const category = data.category[c] ?? 'Cn';
  switch (given) {
    case 'AI': case 'SG': case 'XX': return 'AL';
    // UAX 14 makes small kana NS. Chromium lets them start a line.
    case 'CJ': return 'ID';
    case 'SA': return category === 'Mn' || category === 'Mc' ? 'CM' : 'SA';
    case 'QU': return category === 'Pi' ? 'QU_PI' : category === 'Pf' ? 'QU_PF' : 'QU';
    default: return given;
  }
}

/** The bits that `unicode.blood` reads. */
function propertiesOf(data, c) {
  const line = LINE_CLASSES.indexOf(lineClass(data, c));
  const cluster = CLUSTER_CLASSES.indexOf(data.cluster[c] ?? 'Other');
  const conjunct = CONJUNCT_CLASSES.indexOf(data.conjunct[c] ?? 'None');
  const bidi = BIDI_CLASSES.indexOf(data.bidi[c]);
  const word = WORD_CLASSES.indexOf(data.word[c] ?? 'Other');
  if (line < 0 || cluster < 0 || conjunct < 0 || bidi < 0 || word < 0) throw new Error(`U+${c.toString(16)} has an unknown class`);
  const isUnassigned = (data.category[c] ?? 'Cn') === 'Cn';
  const isWide = ['F', 'W', 'H'].includes(data.width[c]) || (data.width[c] === undefined && c >= 0x20000 && line === LINE_CLASSES.indexOf('ID'));
  return line | cluster << 6 | conjunct << 10 | (data.pictographic[c] ? 1 << 12 : 0)
    | (isWide ? 1 << 13 : 0) | (data.pictographic[c] && isUnassigned ? 1 << 14 : 0) | bidi << 16 | word << 21;
}

/** Cuts values into blocks and keeps each block once. */
function deduplicated(values, size) {
  const blocks = new Map();
  const index = [];
  for (let at = 0; at < values.length; at += size) {
    const block = values.slice(at, at + size);
    const key = block.join();
    if (!blocks.has(key)) blocks.set(key, { number: blocks.size, block });
    index.push(blocks.get(key).number);
  }
  return { index, blocks: [...blocks.values()].flatMap(({ block }) => block) };
}

/** Three levels of bytes: the block of blocks, the block, the kind of character. */
function smallestTables(kinds) {
  let best = null;
  for (const low of [3, 4, 5, 6]) {
    const inner = deduplicated(kinds, 1 << low);
    for (const middle of [3, 4, 5, 6]) {
      const outer = deduplicated(inner.index, 1 << middle);
      const bytes = outer.index.length + outer.blocks.length * 2 + inner.blocks.length;
      if (Math.max(...outer.index) < 256 && (best === null || bytes < best.bytes)) best = { low, middle, outer, inner, bytes };
    }
  }
  return best;
}

function table(name, type, values) {
  const lines = [];
  for (let at = 0; at < values.length; at += 32) lines.push(`    ${values.slice(at, at + 32).join(', ')},`);
  return `priv const ${name}: [${type}; ${values.length}] = [\n${lines.join('\n')}\n]\n`;
}

const constants = (prefix, names) => names.map((name, i) => `priv const ${prefix}_${name.toUpperCase()}: u16 = ${i}\n`).join('');

function sourceOf(data) {
  const numbers = new Map();
  const kinds = new Array(CODE_POINTS);
  for (let c = 0; c < CODE_POINTS; c++) {
    const properties = propertiesOf(data, c);
    if (!numbers.has(properties)) numbers.set(properties, numbers.size);
    kinds[c] = numbers.get(properties);
  }
  if (numbers.size > 256) throw new Error(`${numbers.size} kinds of characters do not fit in a byte`);
  const { low, middle, outer, inner, bytes } = smallestTables(kinds);
  const total = bytes + numbers.size * 4 + data.brackets.length * 4;
  console.log(`${numbers.size} kinds of characters, ${total} bytes`);
  return `/// Generated by \`scripts/gen-text-tables.mjs\` from the Unicode Character Database ${VERSION}. Do not edit
/// manually. The data is under the Unicode License v3, see THIRD-PARTY-NOTICES.md.
///
/// ${total} bytes for ${numbers.size} kinds of characters.
namespace breact.text

/// Line break classes of UAX 14.
${constants('LINE', LINE_CLASSES)}
/// Grapheme cluster classes of UAX 29.
${constants('CLUSTER', CLUSTER_CLASSES)}
/// Its word classes.
${constants('WORD', WORD_CLASSES)}
/// Its classes for conjuncts.
${constants('CONJUNCT', CONJUNCT_CLASSES)}
/// Classes of UAX 9. The ones from \`BIDI_R\` on make a text need its rules.
${constants('BIDI', BIDI_CLASSES)}
priv const LOW_BITS: u32 = ${low}
priv const MIDDLE_BITS: u32 = ${middle}

/// The properties of each kind of character, see \`Properties\`.
${table('KINDS', 'u32', [...numbers.keys()])}
${table('GROUPS', 'u8', outer.index)}
${table('BLOCKS', 'u16', outer.blocks)}
${table('CHARACTERS', 'u8', inner.blocks)}
/// The brackets of UAX 9, and the ones that close them.
${table('OPENING_BRACKETS', 'u16', data.brackets.map(([opening]) => opening))}
${table('CLOSING_BRACKETS', 'u16', data.brackets.map(([, closing]) => closing))}`;
}

function main() {
  const [dir, flag, ...rest] = process.argv.slice(2);
  if (dir === undefined || rest.length > 0 || (flag !== undefined && flag !== '--check')) {
    console.error('Usage: node scripts/gen-text-tables.mjs DIR [--check]');
    process.exit(2);
  }
  const source = sourceOf(readData(dir));
  if (flag === undefined) {
    fs.writeFileSync(OUT, source);
  } else if (fs.readFileSync(OUT, 'utf8') !== source) {
    console.error('FAIL: pkg/text/src/unicode_tables.blood is out of date; run scripts/gen-text-tables.mjs');
    process.exitCode = 1;
  }
}

main();
