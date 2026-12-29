#!/usr/bin/env node
/**
 * Generates `pkg/style/src/constants.blood`, `style/v1/constants.ts` and the tables of
 * `docs/architecture/style-contract.md` from `style/v1/contract.json`.
 *
 * Usage:
 *   node scripts/gen-style-contract.mjs          # write generated files
 *   node scripts/gen-style-contract.mjs --check  # fail non-zero on any drift
 */

import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, checkContract, initialValue, loadContract, loadSchema, wireKinds } from './style-contract.mjs';

const BLOOD_PATH = 'pkg/style/src/constants.blood';
const TS_PATH = 'style/v1/constants.ts';
const SPEC_PATH = 'docs/architecture/style-contract.md';

const F64_MAX = '1.7976931348623157e308';
const constant = name => name.toUpperCase().replaceAll(/[ -]/g, '_');
const float = value => (Number.isInteger(value) ? `${value}.0` : `${value}`);

function generateBlood(contract, kinds) {
  const { properties } = contract;
  const lines = [
    '/// Generated from `style/v1/contract.json` by `scripts/gen-style-contract.mjs`.',
    '/// Do not edit manually; run `node scripts/gen-style-contract.mjs`.',
    '/// The rules are explained in `docs/architecture/style-contract.md`.',
    'namespace breact.style',
    '',
    '// --- Keywords of every property ---',
    '',
    ...Object.entries(contract.wide_keywords).map(([name, number]) =>
      `pub const KEYWORD_${constant(name)}: u32 = ${number}u32`),
    '',
    '// --- Keywords ---',
    '',
  ];
  for (const { css, accepts } of properties) {
    for (const [name, number] of Object.entries(accepts.enum ?? {})) {
      lines.push(`pub const ${constant(css)}_${constant(name)}: u32 = ${number}u32`);
    }
  }
  lines.push('', '// --- Initial values ---', '');
  for (const property of properties) {
    const { kind, value } = initialValue(property);
    const [type, literal] = {
      enum: () => ['u32', `${constant(property.css)}_${constant(property.initial.enum)}`],
      milli_px: () => ['i32', `${value}i32`],
      int32: () => ['i32', `${value}i32`],
      float64: () => ['f64', float(value)],
      color_rgba8: () => ['[u8; 4]', `[${value.map(channel => `${channel}u8`).join(', ')}]`],
      string: () => ['str', JSON.stringify(value)],
    }[kind]();
    lines.push(`pub const INITIAL_${constant(property.css)}: ${type} = ${literal}`);
  }
  lines.push(
    '',
    '// --- Rules ---',
    '',
    '/// What one property accepts. A value that breaks its rule is ignored.',
    '@derive(Copy, Eq, Show)',
    'pub struct Rule {',
    '    pub inherits: bool',
    '    /// Bit `1 << STYLE_VAL_*` for each accepted kind. `ENUM` is always set, for the keywords of every property.',
    '    pub kinds: u32',
    '    /// The property\'s own keywords are `1 ..= keywords`.',
    '    pub keywords: u32',
    '    pub milli_px_min: i32',
    '    pub percent_milli_min: i32',
    '    /// Range of `INT32` or `FLOAT64`. No property accepts both.',
    '    pub number_min: f64',
    '    pub number_max: f64',
    '    /// A finite number outside the range is moved to its nearest end instead of being ignored.',
    '    pub clamp: bool',
    '}',
    '',
    '/// The rule of `prop_id` is at index `prop_id - 1`.',
    `pub const RULES: [Rule; ${properties.length}] = [`,
  );
  for (const { css, inherits, accepts } of properties) {
    const mask = Object.keys(accepts).reduce((bits, kind) => bits | (1 << kinds[kind]), 1 << kinds.enum);
    const number = accepts.int32 ?? accepts.float64 ?? {};
    const fields = [
      `inherits: ${inherits}`,
      `kinds: ${mask}u32`,
      `keywords: ${Object.keys(accepts.enum ?? {}).length}u32`,
      `milli_px_min: ${accepts.milli_px?.min ?? '-2147483648'}i32`,
      `percent_milli_min: ${accepts.percent_milli?.min ?? '-2147483648'}i32`,
      `number_min: ${number.min === undefined ? `-${F64_MAX}` : float(number.min)}`,
      `number_max: ${number.max === undefined ? F64_MAX : float(number.max)}`,
      `clamp: ${number.clamp === true}`,
    ];
    lines.push(`    // ${css}`, `    Rule { ${fields.join(', ')} },`);
  }
  lines.push(']', '');
  return lines.join('\n');
}

function generateTs(contract) {
  const entries = object => Object.entries(object)
    .map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  const properties = Object.fromEntries(contract.properties.map(({ id, css, inherits, accepts, omitted, initial }) =>
    [css, { id, inherits, accepts, omitted, initial }]));
  return [
    '// Generated from `style/v1/contract.json` by `scripts/gen-style-contract.mjs`.',
    '// Do not edit manually; run `node scripts/gen-style-contract.mjs`.',
    '// The rules are explained in `docs/architecture/style-contract.md`.',
    '',
    '/** Keywords of every property. */',
    'export const STYLE_WIDE_KEYWORDS = {',
    ...entries(contract.wide_keywords),
    '} as const;',
    '',
    '/** Properties by CSS name. `id` is the `STYLE_PROP_*` number, and `accepts` has the wire kinds with their rules. */',
    'export const STYLE_PROPERTIES = {',
    ...entries(properties),
    '} as const;',
    '',
    '/** Shorthands and logical names, with the properties that each one sets. */',
    'export const STYLE_ALIASES = {',
    ...entries(contract.aliases),
    '} as const;',
    '',
    '/** Variant conditions. More state conditions win, then the later rule. */',
    'export const STYLE_CONDITIONS = [',
    ...contract.conditions.map(condition => `  ${JSON.stringify(condition)},`),
    '] as const;',
    '',
  ].join('\n');
}

const words = name => name.replaceAll('_', ' ');
const px = milli => `${milli / 1000}px`;

const keywordsText = keywords => Object.entries(keywords).map(([name, number]) => `\`${name}\` ${number}`).join(', ');

function acceptsText({ accepts }) {
  const range = ({ min, max, clamp }) =>
    clamp ? `, clamped to ${min}..${max}` : max !== undefined ? ` ${min}..${max}` : min !== undefined ? ` >= ${min}` : '';
  const parts = [];
  if (accepts.enum) parts.push(keywordsText(accepts.enum));
  if (accepts.milli_px) parts.push(`MILLI_PX${range(accepts.milli_px)}`);
  if (accepts.percent_milli) parts.push(`PERCENT_MILLI${range(accepts.percent_milli)}`);
  if (accepts.float64) parts.push(`FLOAT64${range(accepts.float64)}`);
  if (accepts.int32) parts.push(`INT32${range(accepts.int32)}`);
  if (accepts.color_rgba8) parts.push('COLOR_RGBA8');
  if (accepts.string) parts.push('STRING, a font family list');
  return parts.join('; ');
}

function initialText({ initial: { enum: keyword, milli_px, color_rgba8: color, ...rest } }) {
  if (keyword !== undefined) return `\`${keyword}\``;
  if (milli_px !== undefined) return px(milli_px);
  if (color !== undefined) return `[${color.join(', ')}]`;
  return String(Object.values(rest)[0]);
}

function percentText({ accepts: { percent_milli: rule } }) {
  if (!rule) return '';
  return words(rule.of) + (rule.unknown === undefined ? '' : `; if unknown, \`${rule.unknown}\``);
}

function specTables(contract) {
  const row = cells => `| ${cells.join(' | ')} |`;
  const code = names => names.map(name => `\`${name}\``).join(', ');
  return {
    properties: [
      row(['#', 'Property', 'Accepts', 'Initial', 'Inherits', 'A percentage refers to', 'Notes']),
      row(['---', '---', '---', '---', '---', '---', '---']),
      row(['', 'every property', keywordsText(contract.wide_keywords), '', '', '', '']),
      ...contract.properties.map(property => row([
        property.id, `\`${property.css}\``, acceptsText(property), initialText(property),
        property.inherits ? 'yes' : 'no', percentText(property), property.note ?? '',
      ])),
    ],
    differences: [
      row(['Property', 'Question', 'Chromium', 'Why we differ']),
      row(['---', '---', '---', '---']),
      ...contract.differences.map(({ css, values, chromium, why }) =>
        row([code(css), code(values), chromium === null ? 'rejects it' : chromium === true ? 'accepts it' : `\`${chromium}\``, why])),
    ],
    omitted: [
      row(['Property', 'CSS keywords left out']),
      row(['---', '---']),
      ...contract.properties.filter(property => property.omitted)
        .map(property => row([`\`${property.css}\``, code(property.omitted)])),
    ],
    conditions: ['state', 'media'].map(kind => `- **${kind}:** ${contract.conditions.filter(condition => condition.kind === kind)
      .map(({ name, min_width_px: width }) => `\`${name}\`${width === undefined ? '' : ` (${width}px)`}`).join(', ')}`),
    gaps: [
      row(['CSS', 'How to add it']),
      row(['---', '---']),
      ...contract.gaps.map(({ css, add }) => row([code(css), add])),
      ...contract.value_gaps.map(({ value, add }) => row([value, add])),
    ],
    unsupported: [`${code(contract.unsupported)}.`],
  };
}

function generateSpec(contract, text) {
  for (const [name, lines] of Object.entries(specTables(contract))) {
    const [start, end] = [`<!-- generated: ${name} -->`, '<!-- end -->'];
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`${SPEC_PATH} has no place for the generated table ${name}`);
    text = `${text.slice(0, from + start.length)}\n${lines.join('\n')}\n${text.slice(to)}`;
  }
  return text;
}

function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check')) {
    console.error(`Unknown arguments: ${args.join(' ')}`);
    process.exit(2);
  }
  const contract = loadContract();
  const schema = loadSchema();
  const problems = checkContract(contract, schema);
  if (problems.length > 0) {
    console.error('FAIL: style/v1/contract.json is not sound:');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  const read = relPath => {
    const filePath = path.join(REPO_ROOT, relPath);
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  };
  const targets = [
    [BLOOD_PATH, generateBlood(contract, wireKinds(schema))],
    [TS_PATH, generateTs(contract)],
    [SPEC_PATH, generateSpec(contract, read(SPEC_PATH))],
  ];
  if (args.includes('--check')) {
    const drifted = targets.filter(([relPath, expected]) => read(relPath) !== expected);
    if (drifted.length > 0) {
      console.error('FAIL: generated files are out of sync with style/v1/contract.json:');
      for (const [relPath] of drifted) console.error(`  - ${relPath}`);
      console.error('Run: node scripts/gen-style-contract.mjs');
      process.exit(1);
    }
    console.log(`ok: style contract in sync (${contract.properties.length} properties)`);
    return;
  }
  for (const [relPath, content] of targets) fs.writeFileSync(path.join(REPO_ROOT, relPath), content);
  console.log(`ok: generated ${targets.map(([relPath]) => relPath).join(', ')}`);
}

main();
