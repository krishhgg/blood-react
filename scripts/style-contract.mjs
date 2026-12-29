/**
 * Loads the style value contract, checks it against `wire/v1/schema.json`, and says which wire
 * values it accepts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

export const loadContract = () => readJson('style/v1/contract.json');
export const loadSchema = () => readJson('wire/v1/schema.json');

/** The names a percentage may refer to, and whether that size can be unknown during layout. */
const PERCENT_BASES = {
  containing_block_width: false,
  containing_block_height: true,
  flex_container_main_size: true,
  own_content_width: false,
  own_content_height: true,
  own_border_box: false,
  own_font_size: false,
  parent_font_size: false,
};

const I32_MIN = -(2 ** 31);
const I32_MAX = 2 ** 31 - 1;
const isI32 = value => Number.isInteger(value) && value >= I32_MIN && value <= I32_MAX;

/** Kind numbers by the names used in the contract, such as `milli_px`. */
export function wireKinds(schema) {
  return Object.fromEntries(schema.groups.style_val_kinds.map(entry =>
    [entry.name.replace('STYLE_VAL_', '').toLowerCase(), entry.value]));
}

const IDENT = String.raw`(?:--|-?(?:[A-Za-z_]|[^\0-\x7f]))(?:[\w-]|[^\0-\x7f])*`;
const FAMILY = String.raw`(?:"[^"\\\n\r\f]*"|'[^'\\\n\r\f]*'|${IDENT}(?: +${IDENT})*)`;
const FAMILY_LIST = new RegExp(`^ *${FAMILY} *(?:, *${FAMILY} *)*$`);
const NAMES = new RegExp(FAMILY, 'g');
// Of the generic names, CSS keeps these out of the start of a longer name.
const NOT_A_FAMILY =
  /^(?:(?:inherit|initial|unset|revert|revert-layer|revert-rule|default)$|(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math) )/i;

export function isFontFamilyList(value) {
  return FAMILY_LIST.test(value) && !value.match(NAMES).some(name => NOT_A_FAMILY.test(name));
}

const inRange = (rule, value) => value >= (rule.min ?? -Infinity) && value <= (rule.max ?? Infinity);

/** Whether the style layer uses this value. It ignores the others, and the next layer applies. */
export function accepts(contract, property, kind, value) {
  const rule = property.accepts[kind];
  switch (kind) {
    case 'enum':
      return Object.values(contract.wide_keywords).includes(value) || Object.values(rule ?? {}).includes(value);
    case 'milli_px':
    case 'percent_milli':
    case 'int32':
      return rule !== undefined && isI32(value) && inRange(rule, value);
    case 'float64':
      return rule !== undefined && Number.isFinite(value) && (rule.clamp === true || inRange(rule, value));
    case 'color_rgba8':
      return rule !== undefined && Array.isArray(value) && value.length === 4 &&
        value.every(channel => Number.isInteger(channel) && channel >= 0 && channel <= 255);
    case 'string':
      return rule === 'font_family_list' && typeof value === 'string' && isFontFamilyList(value);
    default:
      return false;
  }
}

/** The initial value as a wire kind and value. */
export function initialValue(property) {
  const [[kind, value]] = Object.entries(property.initial);
  return { kind, value: kind === 'enum' ? property.accepts.enum?.[value] : value };
}

const PROPERTY_FIELDS = ['id', 'css', 'chromium', 'inherits', 'accepts', 'omitted', 'initial', 'note'];
const RULE_FIELDS = {
  milli_px: ['min'],
  percent_milli: ['min', 'of', 'unknown'],
  float64: ['min', 'max', 'clamp'],
  int32: ['min', 'max'],
  color_rgba8: [],
};

function checkProperty(contract, property, kinds, fail) {
  for (const field of Object.keys(property)) {
    if (!PROPERTY_FIELDS.includes(field)) fail(`unknown field ${field}`);
  }
  if ('chromium' in property && (!property.chromium || property.chromium === property.css)) fail('chromium must be another name');
  if (typeof property.inherits !== 'boolean') fail('inherits must be true or false');

  const { omitted } = property;
  if (omitted && (!Array.isArray(omitted) || omitted.length === 0 || new Set(omitted).size !== omitted.length)) fail('omitted must list each keyword once');
  for (const name of omitted ?? []) {
    if (name in (property.accepts.enum ?? {})) fail(`${name} is both accepted and omitted`);
    if (name in contract.wide_keywords) fail(`${name} is a keyword of every property`);
  }

  const { int32, float64 } = property.accepts;
  if (int32 && float64) fail('int32 and float64 share one range, so only one of them can be accepted');
  for (const [kind, rule] of Object.entries(property.accepts)) {
    if (!(kind in kinds) || kind === 'unset') {
      fail(`unknown value kind ${kind}`);
    } else if (kind === 'enum') {
      const numbers = Object.values(rule);
      if (numbers.length === 0) fail('an enum needs keywords');
      if (new Set(numbers).size !== numbers.length) fail('two keywords have the same number');
      if (!numbers.every((number, i) => number === i + 1)) fail('keywords must be numbered 1, 2, 3 and so on');
      for (const [name, number] of Object.entries(contract.wide_keywords)) {
        if (name in rule || !(number > numbers.length)) fail(`${name} is a keyword of every property`);
      }
    } else if (kind === 'string') {
      if (rule !== 'font_family_list') fail(`unknown string form ${rule}`);
    } else {
      for (const field of Object.keys(rule)) {
        if (!RULE_FIELDS[kind].includes(field)) fail(`unknown field ${kind}.${field}`);
      }
      const { min, max } = rule;
      for (const bound of [min, max]) {
        if (bound !== undefined && !(kind === 'float64' ? Number.isFinite(bound) : isI32(bound))) {
          fail(`${kind} has a bound that the kind cannot hold`);
        }
      }
      if (min >= max) fail(`${kind} has min not below max`);
      if (max !== undefined && min === undefined) fail(`${kind} has max without min`);
      if ('clamp' in rule && (rule.clamp !== true || max === undefined)) fail('clamp must be true, with min and max');
    }
  }

  const percent = property.accepts.percent_milli;
  if (percent) {
    const canBeUnknown = PERCENT_BASES[percent.of];
    if (canBeUnknown === undefined) fail(`percentages refer to an unknown size ${percent.of}`);
    else if (canBeUnknown !== (percent.unknown !== undefined)) {
      fail(`percentages of ${percent.of} ${canBeUnknown ? 'need' : 'cannot have'} a rule for an unknown size`);
    } else if (canBeUnknown && percent.unknown !== '0px' && !(percent.unknown in (property.accepts.enum ?? {}))) {
      fail(`${percent.unknown} is not a value of the property`);
    }
  }

  if (Object.keys(property.initial ?? {}).length !== 1) {
    fail('exactly one initial value is needed');
  } else {
    const { kind, value } = initialValue(property);
    const isOutside = typeof value === 'number' && !inRange(property.accepts[kind] ?? {}, value);
    if (isOutside || !accepts(contract, property, kind, value)) {
      fail('the initial value breaks the rule of its own property');
    }
  }
}

/** The CSS name of a constant such as `STYLE_PROP_FLEX_BASIS`. */
export function cssName(constant) {
  const name = constant.replace('STYLE_PROP_', '').toLowerCase().replaceAll('_', '-');
  return { 'gap-row': 'row-gap', 'gap-col': 'column-gap' }[name] ?? name;
}

/** Returns every problem found, so an empty array means the contract is sound. */
export function checkContract(contract, schema) {
  const problems = [];
  const kinds = wireKinds(schema);
  const numbers = new Map(schema.groups.style_prop_ids
    .filter(entry => entry.name !== 'STYLE_PROP_MAX_V1')
    .map(entry => [cssName(entry.name), entry.value]));

  if (contract.schema_version !== 1) problems.push('schema_version must be 1');
  const { inherit, initial } = contract.wide_keywords;
  if (Object.keys(contract.wide_keywords).length !== 2 || inherit === initial ||
      ![inherit, initial].every(number => Number.isInteger(number) && number > 0 && number < 2 ** 32)) {
    problems.push('wide_keywords must number inherit and initial');
  }

  const seen = new Set();
  for (const [i, property] of contract.properties.entries()) {
    const fail = problem => problems.push(`${property.css}: ${problem}`);
    if (seen.has(property.css)) fail('listed twice');
    seen.add(property.css);
    if (numbers.get(property.css) !== property.id) fail(`number ${property.id} is not the one in the wire schema`);
    if (property.id !== i + 1) fail('out of order: the generated rules are found by position');
    checkProperty(contract, property, kinds, fail);
  }
  for (const css of numbers.keys()) {
    if (!seen.has(css)) problems.push(`${css}: missing`);
  }

  // Every other CSS name has one place: an alias, a gap or unsupported.
  const placed = new Set(seen);
  const place = css => {
    if (placed.has(css)) problems.push(`${css}: listed twice`);
    placed.add(css);
  };
  for (const [css, targets] of Object.entries(contract.aliases)) {
    place(css);
    if (targets.length === 0 || new Set(targets).size !== targets.length) problems.push(`${css}: needs different properties`);
    for (const target of targets) {
      if (!seen.has(target)) problems.push(`${css}: stands for ${target}, which is not a property`);
    }
  }
  contract.gaps.flatMap(gap => gap.css).forEach(place);
  if (contract.gaps.some(gap => gap.css.length === 0)) problems.push('gaps: one names no property');
  contract.unsupported.forEach(place);

  const pairs = contract.differences.flatMap(({ css, values }) => css.flatMap(name => values.map(value => `${name} ${value}`)));
  if (new Set(pairs).size !== pairs.length) problems.push('differences: a value is listed twice');
  for (const { css, values, chromium, why, ...others } of contract.differences) {
    const isWhole = css.length > 0 && css.every(name => seen.has(name)) && values.length > 0 && chromium !== undefined && why;
    if (!isWhole || Object.keys(others).length > 0) problems.push(`differences: the entry of ${css} is not complete`);
  }

  const names = contract.conditions.map(condition => condition.name);
  if (new Set(names).size !== names.length) problems.push('conditions: a name is listed twice');
  for (const { name, kind, min_width_px: width, ...others } of contract.conditions) {
    if (Object.keys(others).length > 0) problems.push(`conditions: ${name} has unknown fields ${Object.keys(others)}`);
    if (kind !== 'state' && kind !== 'media') problems.push(`conditions: ${name} has unknown kind ${kind}`);
    if (width !== undefined && !(kind === 'media' && Number.isInteger(width) && width > 0)) problems.push(`conditions: ${name} has a bad width`);
  }
  return problems;
}
