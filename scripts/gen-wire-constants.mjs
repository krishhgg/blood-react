#!/usr/bin/env node
/**
 * Generates Blood (`pkg/wire/src/constants.blood`) and TypeScript (`wire/v1/constants.ts`)
 * protocol constants from the single source of truth `wire/v1/schema.json`.
 *
 * Usage:
 *   node scripts/gen-wire-constants.mjs          # write generated files
 *   node scripts/gen-wire-constants.mjs --check  # fail non-zero on any drift
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SCHEMA_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'schema.json');
const BLOOD_OUT_PATH = path.join(REPO_ROOT, 'pkg', 'wire', 'src', 'constants.blood');
const TS_OUT_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'constants.ts');

const GROUP_TITLES = {
  envelope: 'Outer envelope, identity, and canonical hash constants',
  commit_header_offsets: 'Commit batch header byte offsets (60-byte packed header)',
  envelope_header_offsets: 'Event, Control, and TextMeasure envelope byte offsets (16-byte packed header)',
  limits: 'Hard protocol size and count limits',
  frame_kinds: 'Outer envelope frame kind discriminators',
  opcodes: 'Commit mutation opcodes',
  node_kinds: 'Retained tree node kinds',
  node_flags: 'Initial node flags for OP_CREATE_NODE',
  props_mode_flags: 'Mode flags for OP_SET_PROPS',
  prop_val_kinds: 'Value kind tags for OP_SET_PROPS',
  style_flags: 'Style flags for OP_SET_STYLE',
  style_val_kinds: 'Dynamic override value kinds for OP_SET_STYLE',
  style_prop_ids: 'Static and dynamic style property IDs',
  set_text_flags: 'Flags for OP_SET_TEXT',
  event_mask_bits: 'Event listener and preventDefault bitmask bits',
  a11y_flags: 'Flags for OP_SET_A11Y',
  a11y_field_bits: 'Present and clear field mask bits for OP_SET_A11Y',
  a11y_roles: 'ARIA role enum values',
  a11y_state_bits: 'ARIA state flag bits',
  ime_behaviors: 'IME composition reconciliation behaviors for OP_SET_EDIT_STATE',
  edit_flags: 'Flags for OP_SET_EDIT_STATE',
  event_kinds: 'Host-to-JS event kind discriminators',
  pointer_phases: 'Pointer event phases',
  pointer_buttons: 'Pointer button identifiers (Left, Right, Middle, Aux)',
  pointer_types: 'Pointer device types',
  input_mods: 'Keyboard and pointer modifier bits',
  key_phases: 'Keyboard event phases',
  key_flags: 'Keyboard event flags',
  input_kinds: 'Input event routing kinds',
  ime_phases: 'IME event phases',
  scroll_phases: 'Scroll event phases',
  focus_kinds: 'Focus transition kinds',
  close_reasons: 'Root close reasons',
  control_kinds: 'Protocol control and reply frame kinds',
  measure_statuses: 'CTRL_MEASURE_REPLY status codes',
  present_flags: 'CTRL_PRESENT_AUTH sub_flags bits',
  text_measure_kinds: 'Pre-layout text measurement frame kinds',
  text_measure_statuses: 'Pre-layout text measurement pull-supply status codes',
  text_batch_flags: 'TEXT_MEASURE_BATCH_REQ batch flags',
  text_req_flags: 'TEXT_MEASURE_BATCH_REQ per-item flags',
  text_line_flags: 'Laid-out text line result flags',
  text_out_flags: 'Laid-out text node output flags',
  handle_owners: 'Opaque Wasm handle-table ownership states',
  allocator_slot_states: 'Authoritative Blood node-slot allocator states',
  error_codes: 'Typed Wire V1 and scheduler error codes',
};

const TYPE_BOUNDS = {
  u8: { min: 0n, max: 0xffn },
  u16: { min: 0n, max: 0xffffn },
  u32: { min: 0n, max: 0xffffffffn },
  u64: { min: 0n, max: 0xffffffffffffffffn },
};

function parseBigIntValue(entry) {
  const raw = entry.value;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || !Number.isSafeInteger(raw) || raw < 0) {
      throw new Error(`Invalid numeric value for ${entry.name}: ${raw}`);
    }
    return BigInt(raw);
  }
  if (typeof raw === 'string') {
    if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(raw)) {
      throw new Error(`Invalid string integer for ${entry.name}: ${raw}`);
    }
    return BigInt(raw);
  }
  throw new Error(`Unsupported value type for ${entry.name}`);
}

function validateSchema(schema) {
  if (schema.schema_version !== 1) {
    throw new Error(`Expected schema_version == 1, got ${schema.schema_version}`);
  }
  if (schema.endianness !== 'little') {
    throw new Error(`Expected little endianness, got ${schema.endianness}`);
  }
  const seen = new Map();
  for (const [groupName, entries] of Object.entries(schema.groups)) {
    if (!Array.isArray(entries)) {
      throw new Error(`Group ${groupName} must be an array`);
    }
    for (const entry of entries) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(entry.name)) {
        throw new Error(`Invalid constant name: ${entry.name}`);
      }
      if (seen.has(entry.name)) {
        throw new Error(`Duplicate constant name: ${entry.name}`);
      }
      const bounds = TYPE_BOUNDS[entry.type];
      if (!bounds) {
        throw new Error(`Unsupported constant type ${entry.type} on ${entry.name}`);
      }
      const val = parseBigIntValue(entry);
      if (val < bounds.min || val > bounds.max) {
        throw new Error(`Constant ${entry.name} value ${val} out of range for ${entry.type}`);
      }
      if (entry.hex !== undefined) {
        const hexVal = BigInt(entry.hex);
        if (hexVal !== val) {
          throw new Error(`Constant ${entry.name} hex ${entry.hex} != value ${val}`);
        }
      }
      seen.set(entry.name, { ...entry, bigVal: val });
    }
  }

  // Cross-check key invariants in schema.json.
  const magicBytes = [
    Number(seen.get('WIRE_MAGIC_B0').bigVal),
    Number(seen.get('WIRE_MAGIC_B1').bigVal),
    Number(seen.get('WIRE_MAGIC_B2').bigVal),
    Number(seen.get('WIRE_MAGIC_B3').bigVal),
  ];
  const magicAscii = String.fromCharCode(...magicBytes);
  if (magicAscii !== schema.magic_ascii) {
    throw new Error(`WIRE_MAGIC_B0..B3 (${magicAscii}) != magic_ascii (${schema.magic_ascii})`);
  }
  const magicLe =
    (BigInt(magicBytes[0])) |
    (BigInt(magicBytes[1]) << 8n) |
    (BigInt(magicBytes[2]) << 16n) |
    (BigInt(magicBytes[3]) << 24n);
  if (magicLe !== seen.get('WIRE_MAGIC_U32').bigVal) {
    throw new Error(`WIRE_MAGIC_U32 mismatch: expected ${magicLe}`);
  }
  if (typeof schema.canonical_tree_magic_ascii !== 'string' || schema.canonical_tree_magic_ascii.length !== 4) {
    throw new Error(`canonical_tree_magic_ascii must be a 4-byte ASCII string`);
  }
  const canonicalMagicLe =
    BigInt(schema.canonical_tree_magic_ascii.charCodeAt(0)) |
    (BigInt(schema.canonical_tree_magic_ascii.charCodeAt(1)) << 8n) |
    (BigInt(schema.canonical_tree_magic_ascii.charCodeAt(2)) << 16n) |
    (BigInt(schema.canonical_tree_magic_ascii.charCodeAt(3)) << 24n);
  if (canonicalMagicLe !== seen.get('CANONICAL_TREE_MAGIC_U32').bigVal) {
    throw new Error(
      `CANONICAL_TREE_MAGIC_U32 (${seen.get('CANONICAL_TREE_MAGIC_U32').bigVal}) != canonical_tree_magic_ascii (${schema.canonical_tree_magic_ascii} -> ${canonicalMagicLe})`
    );
  }
  const maxChunkFrame = seen.get('MAX_CHUNK_FRAME_BYTES').bigVal;
  const commitHeader = seen.get('COMMIT_HEADER_BYTES').bigVal;
  const maxChunkPayload = seen.get('MAX_CHUNK_PAYLOAD_BYTES').bigVal;
  const maxChunks = seen.get('MAX_CHUNKS_PER_COMMIT').bigVal;
  const maxCommitPayload = seen.get('MAX_COMMIT_PAYLOAD_BYTES').bigVal;
  if (maxChunkFrame - commitHeader !== maxChunkPayload) {
    throw new Error(
      `MAX_CHUNK_PAYLOAD_BYTES (${maxChunkPayload}) != MAX_CHUNK_FRAME_BYTES - COMMIT_HEADER_BYTES (${maxChunkFrame - commitHeader})`
    );
  }
  if (maxChunks * maxChunkPayload !== maxCommitPayload) {
    throw new Error(
      `MAX_COMMIT_PAYLOAD_BYTES (${maxCommitPayload}) != MAX_CHUNKS_PER_COMMIT * MAX_CHUNK_PAYLOAD_BYTES (${maxChunks * maxChunkPayload})`
    );
  }
  return seen;
}

function formatBloodLiteral(entry, bigVal) {
  const lit = entry.hex !== undefined
    ? entry.hex
    : (typeof entry.value === 'string' && entry.value.startsWith('0x')
      ? entry.value
      : bigVal.toString(10));
  return `${lit}${entry.type}`;
}

function formatTsLiteral(entry, bigVal) {
  const lit = entry.hex !== undefined
    ? entry.hex
    : (typeof entry.value === 'string' && entry.value.startsWith('0x')
      ? entry.value
      : bigVal.toString(10));
  if (entry.type === 'u64') {
    return `${lit}n`;
  }
  return lit;
}

function generateBlood(schema) {
  const lines = [
    '/// Generated from `wire/v1/schema.json` by `scripts/gen-wire-constants.mjs`.',
    '/// Do not edit manually; run `node scripts/gen-wire-constants.mjs`.',
    'namespace breact.wire',
    '',
  ];

  for (const [groupName, entries] of Object.entries(schema.groups)) {
    const title = GROUP_TITLES[groupName] ?? groupName;
    lines.push(`// --- ${title} ---`);
    lines.push('');
    for (const entry of entries) {
      const bigVal = parseBigIntValue(entry);
      if (entry.doc) {
        lines.push(`/// ${entry.doc}`);
      }
      lines.push(`pub const ${entry.name}: ${entry.type} = ${formatBloodLiteral(entry, bigVal)}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function generateTs(schema) {
  const lines = [
    '// Generated from `wire/v1/schema.json` by `scripts/gen-wire-constants.mjs`.',
    '// Do not edit manually; run `node scripts/gen-wire-constants.mjs`.',
    '',
  ];

  for (const [groupName, entries] of Object.entries(schema.groups)) {
    const title = GROUP_TITLES[groupName] ?? groupName;
    lines.push(`// --- ${title} ---`);
    lines.push('');
    for (const entry of entries) {
      const bigVal = parseBigIntValue(entry);
      const tsType = entry.type === 'u64' ? 'bigint' : 'number';
      if (entry.doc) {
        lines.push(`/** ${entry.doc} */`);
      }
      lines.push(`export const ${entry.name}: ${tsType} = ${formatTsLiteral(entry, bigVal)};`);
    }
    lines.push('');
  }

  lines.push('// --- Convenience Views ---');
  lines.push('');
  lines.push('export const WIRE_MAGIC_BYTES: Uint8Array = new Uint8Array([');
  lines.push('  WIRE_MAGIC_B0,');
  lines.push('  WIRE_MAGIC_B1,');
  lines.push('  WIRE_MAGIC_B2,');
  lines.push('  WIRE_MAGIC_B3,');
  lines.push(']);');
  lines.push('');
  lines.push('export const ERROR_CODE_NAMES: Readonly<Record<number, string>> = Object.freeze({');
  for (const entry of schema.groups.error_codes) {
    lines.push(`  [${entry.name}]: ${JSON.stringify(entry.name)},`);
  }
  lines.push('});');
  lines.push('');

  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  if (args.some((arg) => arg !== '--check')) {
    console.error(`Unknown arguments: ${args.join(' ')}`);
    process.exit(2);
  }

  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  const constantsMap = validateSchema(schema);
  const bloodContent = generateBlood(schema);
  const tsContent = generateTs(schema);

  const targets = [
    { label: 'pkg/wire/src/constants.blood', filePath: BLOOD_OUT_PATH, expected: bloodContent },
    { label: 'wire/v1/constants.ts', filePath: TS_OUT_PATH, expected: tsContent },
  ];

  if (checkOnly) {
    const drifted = [];
    for (const target of targets) {
      if (!fs.existsSync(target.filePath)) {
        drifted.push(`${target.label} (missing)`);
        continue;
      }
      const actual = fs.readFileSync(target.filePath, 'utf8');
      if (actual !== target.expected) {
        drifted.push(`${target.label} (drifted)`);
      }
    }
    if (drifted.length > 0) {
      console.error('FAIL: generated wire constants are out of sync with wire/v1/schema.json:');
      for (const item of drifted) {
        console.error(`  - ${item}`);
      }
      console.error('Run: node scripts/gen-wire-constants.mjs');
      process.exit(1);
    }
    console.log(
      `ok: wire constants in sync (${constantsMap.size} constants verified across Blood and TypeScript)`
    );
    return;
  }

  for (const target of targets) {
    fs.mkdirSync(path.dirname(target.filePath), { recursive: true });
    fs.writeFileSync(target.filePath, target.expected, 'utf8');
  }
  console.log(
    `ok: generated ${constantsMap.size} wire constants into pkg/wire/src/constants.blood and wire/v1/constants.ts`
  );
}

main();
