#!/usr/bin/env node
/**
 * Deterministically generates all Wire V1 golden binary vectors (`wire/v1/vectors/`),
 * manifest (`wire/v1/vectors/manifest.json`), stateful scheduler traces
 * (`wire/v1/traces/scheduler_traces.json`), lane traces
 * (`wire/v1/traces/lane_traces.json`), and pure-Blood test fixtures
 * (`pkg/wire/src/vectors_fixture.blood`, `pkg/core/src/commits_fixture_tests.blood` and
 * `pkg/tree_check/src/scheduler_fixture_tests.blood`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  C,
  REPO_ROOT,
  RootSim,
  WireWriter,
  decodeFrame,
  encodeCommitBatch,
  encodeCommitBatchRawForTesting,
  encodeCommitBatches,
  encodeCommitChunkRawForTesting,
  encodeControlFrame,
  encodeEventFrame,
  encodeOpsPayload,
  encodeTextMeasureFrame,
  fnv1a64Hex,
} from './wire-v1-codec.mjs';
import { laneTraces } from './lane-traces.mjs';
import { schedulerFixtureSource } from './scheduler-fixture.mjs';
import { traceSize } from './trace-player.mjs';
import { treeFixtureSource } from './tree-fixture.mjs';

const VECTORS_DIR = path.join(REPO_ROOT, 'wire', 'v1', 'vectors');
const VALID_DIR = path.join(VECTORS_DIR, 'valid');
const MALFORMED_DIR = path.join(VECTORS_DIR, 'malformed');
const MANIFEST_PATH = path.join(VECTORS_DIR, 'manifest.json');
const TRACES_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'traces', 'scheduler_traces.json');
const LANE_TRACES_PATH = path.join(REPO_ROOT, 'wire', 'v1', 'traces', 'lane_traces.json');
const BLOOD_FIXTURE_PATH = path.join(REPO_ROOT, 'pkg', 'wire', 'src', 'vectors_fixture.blood');
const TREE_FIXTURE_PATH = path.join(REPO_ROOT, 'pkg', 'core', 'src', 'commits_fixture_tests.blood');
const SCHEDULER_FIXTURE_PATH = path.join(REPO_ROOT, 'pkg', 'tree_check', 'src', 'scheduler_fixture_tests.blood');

const NULL_ID = { index: 0, gen: 0 };
// Deterministic > 2^53 64-bit counters proving zero lossy IEEE-754 Number truncation.
const BIG_U64_INC = 9007199254740995n; // 2^53 + 3
const BIG_U64_SEQ = 9007199254741234n; // 2^53 + 242
const BIG_U64_REV = 9007199254745678n; // 2^53 + 4686
const BIG_U64_BATCH = 18014398509481987n; // 2^54 + 3
const BIG_U64_REQ = 18014398509482001n;
const BIG_U64_EPOCH = 9007199254740999n;

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function makeEnvelopeRaw(frameKind, kindByte, subFlags, bodyBytes) {
  const w = new WireWriter(C.ENVELOPE_HEADER_BYTES + bodyBytes.length);
  w.u32(C.WIRE_MAGIC_U32);
  w.u16(C.WIRE_VERSION);
  w.u16(frameKind);
  w.u8(kindByte);
  w.u8(subFlags);
  w.u16(0);
  w.u32(bodyBytes.length);
  w.bytes(bodyBytes);
  return w.finish();
}

export function buildAllArtifacts() {
  const validSpecs = [];
  const malformedSpecs = [];

  function addValid(name, description, bytes, extra = {}) {
    const decoded = decodeFrame(bytes);
    validSpecs.push({
      name,
      relPath: `valid/${name}.bin`,
      description,
      bytes,
      byte_len: bytes.length,
      sha256: sha256Hex(bytes),
      fnv1a64: fnv1a64Hex(bytes),
      frame_kind: decoded.frame_kind,
      expected: extra.expected ?? decoded,
      ...extra.meta,
    });
  }

  function addMalformed(name, description, bytes, expectedErrCode, expectedOpIndex = C.NO_OP_INDEX) {
    let caught = null;
    try {
      decodeFrame(bytes);
    } catch (err) {
      caught = err;
    }
    if (!caught || caught.code !== expectedErrCode || caught.failedOpIndex !== expectedOpIndex) {
      throw new Error(
        `Malformed vector ${name} failed self-check: expected (${C.ERROR_NAMES[expectedErrCode]}, op=${expectedOpIndex}), got (${caught?.errorName}, op=${caught?.failedOpIndex})`
      );
    }
    malformedSpecs.push({
      name,
      relPath: `malformed/${name}.bin`,
      description,
      bytes,
      byte_len: bytes.length,
      sha256: sha256Hex(bytes),
      fnv1a64: fnv1a64Hex(bytes),
      expected_error_code: expectedErrCode,
      expected_error_name: C.ERROR_NAMES[expectedErrCode],
      expected_failed_op_index: expectedOpIndex,
    });
  }

  // =========================================================================
  // 1. VALID COMMIT VECTORS
  // =========================================================================

  addValid(
    'commit_empty',
    'Empty single-chunk commit batch (0 ops, 0 payload bytes, exact 60-byte header).',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n },
      []
    )
  );

  addValid(
    'commit_create_insert',
    'Create a focusable View node {1,1} and append it to the root container.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: BIG_U64_INC, structural_epoch: 1n, commit_seq: 1n },
      [
        {
          opcode: C.OP_CREATE_NODE,
          node_id: { index: 1, gen: 1 },
          node_kind: C.NODE_KIND_VIEW,
          initial_flags: C.NODE_FLAG_FOCUSABLE,
        },
        {
          opcode: C.OP_INSERT_BEFORE,
          parent: NULL_ID,
          child: { index: 1, gen: 1 },
          before_sibling: NULL_ID,
        },
      ]
    )
  );

  addValid(
    'commit_insert_move_order',
    'Create nodes, insert before explicit sibling, reorder via OP_MOVE_BEFORE, and unlink via OP_REMOVE_CHILD.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 2n },
      [
        { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
        { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_TEXT, initial_flags: 0 },
        { opcode: C.OP_CREATE_NODE, node_id: { index: 3, gen: 1 }, node_kind: C.NODE_KIND_TEXT_SPAN, initial_flags: 0 },
        { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
        { opcode: C.OP_INSERT_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 2, gen: 1 }, before_sibling: NULL_ID },
        { opcode: C.OP_INSERT_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 3, gen: 1 }, before_sibling: { index: 2, gen: 1 } },
        { opcode: C.OP_MOVE_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 2, gen: 1 }, before_sibling: { index: 3, gen: 1 } },
        { opcode: C.OP_REMOVE_CHILD, parent: { index: 1, gen: 1 }, child: { index: 3, gen: 1 } },
      ]
    )
  );

  addValid(
    'commit_props_all_modes',
    'OP_SET_PROPS exercising ReplaceAllProps and PatchProps across String, Int64, Float64, Bool, Null, and RemoveProp.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 3n },
      [
        {
          opcode: C.OP_SET_PROPS,
          node_id: { index: 1, gen: 1 },
          mode_flags: C.PROPS_MODE_REPLACE_ALL,
          entries: [
            { key: 'title', val_kind: C.PROP_VAL_SET_STRING, value: 'Blood React 🚀' },
            { key: 'rowCount', val_kind: C.PROP_VAL_SET_INT64, value: '-9007199254740999' },
            { key: 'ratio', val_kind: C.PROP_VAL_SET_FLOAT64, value: 1.5 },
            { key: 'enabled', val_kind: C.PROP_VAL_SET_BOOL, value: true },
            { key: 'placeholder', val_kind: C.PROP_VAL_SET_NULL },
          ],
        },
        {
          opcode: C.OP_SET_PROPS,
          node_id: { index: 1, gen: 1 },
          mode_flags: C.PROPS_MODE_PATCH,
          entries: [
            { key: 'placeholder', val_kind: C.PROP_VAL_REMOVE },
            { key: 'enabled', val_kind: C.PROP_VAL_SET_BOOL, value: false },
          ],
        },
      ]
    )
  );

  addValid(
    'commit_utf8_leading_bom_ufeff',
    'Leading U+FEFF (EF BB BF) preserved verbatim in OP_SET_TEXT and OP_SET_PROPS keys/values (ignoreBOM regression vector).',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 3n },
      [
        {
          opcode: C.OP_SET_TEXT,
          node_id: { index: 2, gen: 1 },
          text_flags: 0,
          ack_edit_rev: 0n,
          text: '\uFEFFA',
        },
        {
          opcode: C.OP_SET_PROPS,
          node_id: { index: 1, gen: 1 },
          mode_flags: C.PROPS_MODE_PATCH,
          entries: [
            { key: '\uFEFF', val_kind: C.PROP_VAL_SET_STRING, value: '\uFEFFhello' },
          ],
        },
      ]
    )
  );

  addValid(
    'commit_style_table_and_overrides',
    'OP_SET_STYLE with static Tailwind style_table_version/id plus all 8 dynamic override kinds.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 4n },
      [
        {
          opcode: C.OP_SET_STYLE,
          node_id: { index: 1, gen: 1 },
          style_flags: C.STYLE_FLAG_APPLY_TABLE | C.STYLE_FLAG_CLEAR_OVERRIDES,
          style_table_version: 3,
          style_table_id: 42,
          overrides: [
            { prop_id: C.STYLE_PROP_WIDTH, val_kind: C.STYLE_VAL_MILLI_PX, value: 320500 },
            { prop_id: C.STYLE_PROP_HEIGHT, val_kind: C.STYLE_VAL_PERCENT_MILLI, value: 100000 },
            { prop_id: C.STYLE_PROP_DISPLAY, val_kind: C.STYLE_VAL_ENUM, value: 2 },
            { prop_id: C.STYLE_PROP_BACKGROUND_COLOR, val_kind: C.STYLE_VAL_COLOR_RGBA8, value: [24, 30, 44, 255] },
            { prop_id: C.STYLE_PROP_OPACITY, val_kind: C.STYLE_VAL_FLOAT64, value: 0.75 },
            { prop_id: C.STYLE_PROP_Z_INDEX, val_kind: C.STYLE_VAL_INT32, value: 10 },
            { prop_id: C.STYLE_PROP_FONT_FAMILY, val_kind: C.STYLE_VAL_STRING, value: 'Noto Sans' },
            { prop_id: C.STYLE_PROP_MIN_WIDTH, val_kind: C.STYLE_VAL_UNSET },
          ],
        },
      ]
    )
  );

  addValid(
    'commit_text_and_edit_state',
    'OP_SET_TEXT (multi-script UTF-8 with and without ack_edit_rev) and OP_SET_EDIT_STATE with dual UTF-8/UTF-16 offsets.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 5n },
      [
        {
          opcode: C.OP_SET_TEXT,
          node_id: { index: 2, gen: 1 },
          text_flags: 0,
          ack_edit_rev: 0n,
          text: 'Cafe\u0301 日本語 مرحبا',
        },
        {
          opcode: C.OP_SET_TEXT,
          node_id: { index: 4, gen: 1 },
          text_flags: C.SET_TEXT_FLAG_HAS_ACK_EDIT_REV,
          ack_edit_rev: BIG_U64_REV,
          text: 'A👨‍👩‍👧‍👦B',
        },
        {
          opcode: C.OP_SET_EDIT_STATE,
          node_id: { index: 4, gen: 1 },
          ack_edit_rev: BIG_U64_REV,
          sel_start_utf8: 1,
          sel_end_utf8: 26,
          sel_start_utf16: 1,
          sel_end_utf16: 12,
          ime_behavior: C.IME_BEHAVIOR_COMMIT_COMPOSITION,
          edit_flags: C.EDIT_FLAG_HAS_SELECTION,
        },
      ]
    )
  );

  addValid(
    'commit_suspense_hidden',
    'OP_SET_HIDDEN toggling Suspense hidden state on and off.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 6n },
      [
        { opcode: C.OP_SET_HIDDEN, node_id: { index: 1, gen: 1 }, hidden: true },
        { opcode: C.OP_SET_HIDDEN, node_id: { index: 2, gen: 1 }, hidden: false },
      ]
    )
  );

  addValid(
    'commit_event_mask_and_ack',
    'OP_SET_EVENT_MASK (capture/bubble/passive/preventDefault) and OP_EVENT_ACK with >2^53 event_seq.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 7n },
      [
        {
          opcode: C.OP_SET_EVENT_MASK,
          node_id: { index: 4, gen: 1 },
          capture_mask: C.EVENT_MASK_POINTER_DOWN,
          bubble_mask: C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_TEXT_INPUT,
          passive_mask: C.EVENT_MASK_SCROLL | C.EVENT_MASK_WHEEL,
          prevent_default_mask: C.EVENT_MASK_KEY_DOWN | C.EVENT_MASK_CONTEXT_MENU,
        },
        {
          opcode: C.OP_EVENT_ACK,
          node_id: { index: 4, gen: 1 },
          event_seq: BIG_U64_SEQ,
          event_bit: C.EVENT_MASK_KEY_DOWN,
          prevented: true,
        },
      ]
    )
  );

  addValid(
    'commit_a11y_relations_and_clear',
    'OP_SET_A11Y setting ARIA role, label, value, description, state flags, and all 4 generation-safe relation NodeIds, followed by A11Y_OP_CLEAR_ALL.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 8n },
      [
        {
          opcode: C.OP_SET_A11Y,
          node_id: { index: 4, gen: 2 },
          a11y_flags: 0,
          role: C.A11Y_ROLE_COMBOBOX,
          present_mask:
            C.A11Y_FIELD_ROLE |
            C.A11Y_FIELD_STATE_FLAGS |
            C.A11Y_FIELD_LABEL |
            C.A11Y_FIELD_VALUE |
            C.A11Y_FIELD_DESCRIPTION |
            C.A11Y_FIELD_LABELLED_BY |
            C.A11Y_FIELD_DESCRIBED_BY |
            C.A11Y_FIELD_CONTROLS |
            C.A11Y_FIELD_ACTIVE_DESCENDANT,
          clear_mask: 0,
          state_flags: C.A11Y_STATE_EXPANDED | C.A11Y_STATE_REQUIRED | C.A11Y_STATE_FOCUSED,
          label: 'Command Palette',
          value: 'Open File',
          description: 'Type to filter workspace commands',
          labelled_by: { index: 2, gen: 1 },
          described_by: { index: 3, gen: 1 },
          controls: { index: 5, gen: 1 },
          active_descendant: { index: 6, gen: 3 },
        },
        {
          opcode: C.OP_SET_A11Y,
          node_id: { index: 7, gen: 1 },
          a11y_flags: C.A11Y_OP_CLEAR_ALL,
          role: 0,
          present_mask: 0,
          clear_mask: 0,
          state_flags: 0,
        },
      ]
    )
  );

  addValid(
    'commit_delete_subtree',
    'OP_DELETE_SUBTREE targeting subtree root {5, 1}.',
    encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 9n },
      [{ opcode: C.OP_DELETE_SUBTREE, node_id: { index: 5, gen: 1 } }]
    )
  );

  // Oversized (>64 KiB) multi-chunk commit pair via auto-segmenting encodeCommitBatches!
  const MULTICHUNK_TEXT_LEN = 69500;
  const multiTextChars = [];
  for (let i = 0; i < MULTICHUNK_TEXT_LEN; i++) {
    multiTextChars.push(String.fromCharCode(65 + (i % 26)));
  }
  const multiText = multiTextChars.join('');
  const multiOps = [
    {
      opcode: C.OP_CREATE_NODE,
      node_id: { index: 10, gen: 1 },
      node_kind: C.NODE_KIND_TEXT,
      initial_flags: 0,
    },
    {
      opcode: C.OP_SET_TEXT,
      node_id: { index: 10, gen: 1 },
      text_flags: 0,
      ack_edit_rev: 0n,
      text: multiText,
    },
  ];
  const multiPayload = encodeOpsPayload(multiOps);
  const multiChunks = encodeCommitBatches(
    { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 10n },
    multiOps
  );
  if (multiChunks.length !== 2) {
    throw new Error(`Expected 2 chunks for multi-chunk golden pair, got ${multiChunks.length}`);
  }
  const [multiPart0, multiPart1] = multiChunks;
  const part0PayloadLen = multiPart0.length - C.COMMIT_HEADER_BYTES;
  const part1PayloadLen = multiPart1.length - C.COMMIT_HEADER_BYTES;

  addValid(
    'commit_multichunk_part0',
    'Chunk 0/2 (exact 65,536-byte frame) of an oversized >64 KiB atomic multi-chunk commit with OP_SET_TEXT spanning the chunk boundary.',
    multiPart0,
    {
      expected: {
        frame_kind: C.FRAME_KIND_COMMIT,
        header: {
          frame_kind: C.FRAME_KIND_COMMIT,
          root_id: 1,
          root_incarnation: '1',
          structural_epoch: '1',
          commit_seq: '10',
          tx_group_id: '0',
          chunk_index: 0,
          chunk_count: 2,
          op_count: 2,
          payload_len: part0PayloadLen,
        },
        chunk_payload_len: part0PayloadLen,
      },
      meta: { multichunk_group: 'commit_multichunk_seq10', is_oversized_fixture: true },
    }
  );
  addValid(
    'commit_multichunk_part1',
    'Chunk 1/2 (final chunk) of an oversized >64 KiB atomic multi-chunk commit completing the boundary-spanning OP_SET_TEXT.',
    multiPart1,
    {
      expected: {
        frame_kind: C.FRAME_KIND_COMMIT,
        header: {
          frame_kind: C.FRAME_KIND_COMMIT,
          root_id: 1,
          root_incarnation: '1',
          structural_epoch: '1',
          commit_seq: '10',
          tx_group_id: '0',
          chunk_index: 1,
          chunk_count: 2,
          op_count: 2,
          payload_len: part1PayloadLen,
        },
        chunk_payload_len: part1PayloadLen,
      },
      meta: { multichunk_group: 'commit_multichunk_seq10', is_oversized_fixture: true },
    }
  );

  // =========================================================================
  // 2. VALID HOST-TO-JS EVENT VECTORS
  // =========================================================================

  addValid(
    'event_pointer_right_click',
    'EV_POINTER right mouse button down with milli-px coordinates, Shift modifier, and >2^53 event_seq.',
    encodeEventFrame({
      event_kind: C.EV_POINTER,
      structural_epoch: BIG_U64_EPOCH,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      event_seq: BIG_U64_SEQ,
      timestamp_us: 1700000000123456n,
      target_node: { index: 1, gen: 1 },
      phase: C.POINTER_PHASE_DOWN,
      button: C.POINTER_BUTTON_RIGHT,
      pointer_type: C.POINTER_TYPE_MOUSE,
      pointer_id: 1,
      mods: C.MOD_SHIFT | C.MOD_BUTTON_RIGHT,
      x_milli: 245500,
      y_milli: 118250,
    })
  );

  addValid(
    'event_pointer_middle_click',
    'EV_POINTER middle mouse button up with milli-px coordinates.',
    encodeEventFrame({
      event_kind: C.EV_POINTER,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 12n,
      timestamp_us: 1700000000124000n,
      target_node: { index: 1, gen: 1 },
      phase: C.POINTER_PHASE_UP,
      button: C.POINTER_BUTTON_MIDDLE,
      pointer_type: C.POINTER_TYPE_MOUSE,
      pointer_id: 1,
      mods: C.MOD_CTRL,
      x_milli: 300000,
      y_milli: 150000,
    })
  );

  addValid(
    'event_key',
    'EV_KEY key down for Enter with Meta modifier.',
    encodeEventFrame({
      event_kind: C.EV_KEY,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 13n,
      timestamp_us: 1700000000125000n,
      target_node: { index: 4, gen: 1 },
      phase: C.KEY_PHASE_DOWN,
      key_flags: 0,
      mods: C.MOD_META,
      key_code: 13,
      key: 'Enter',
      code: 'Enter',
    })
  );

  addValid(
    'event_input_optimistic',
    'EV_INPUT optimistic local edit with >2^53 edit_rev, multi-script UTF-8 text, and dual UTF-8/UTF-16 selection offsets.',
    encodeEventFrame({
      event_kind: C.EV_INPUT,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 14n,
      timestamp_us: 1700000000126000n,
      target_node: { index: 4, gen: 1 },
      edit_rev: BIG_U64_REV,
      sel_start_utf8: 31,
      sel_end_utf8: 31,
      sel_start_utf16: 16,
      sel_end_utf16: 16,
      input_kind: C.INPUT_KIND_OPTIMISTIC,
      text: 'Café 👨‍👩‍👧‍👦',
    })
  );

  addValid(
    'event_ime_preedit',
    'EV_IME preedit composition with Japanese UTF-8 text and dual cursor offsets.',
    encodeEventFrame({
      event_kind: C.EV_IME,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 15n,
      timestamp_us: 1700000000127000n,
      target_node: { index: 4, gen: 1 },
      ime_phase: C.IME_PHASE_PREEDIT,
      cursor_start_utf8: 0,
      cursor_end_utf8: 9,
      cursor_start_utf16: 0,
      cursor_end_utf16: 3,
      text: '日本語',
    })
  );

  addValid(
    'event_scroll_2d_i64',
    'EV_SCROLL 2D scroll with >32-bit signed i64 milli-px offsets for million-row virtualized coordinates.',
    encodeEventFrame({
      event_kind: C.EV_SCROLL,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 16n,
      timestamp_us: 1700000000128000n,
      target_node: { index: 9, gen: 1 },
      scroll_x_milli: -12500n,
      scroll_y_milli: 32000000000n,
      delta_x_milli: 0,
      delta_y_milli: 120000,
      scroll_phase: C.SCROLL_PHASE_MOMENTUM,
      viewport_w_milli: 1280000,
      viewport_h_milli: 800000,
    })
  );

  addValid(
    'event_focus',
    'EV_FOCUS node focus transition with target_node and related_node.',
    encodeEventFrame({
      event_kind: C.EV_FOCUS,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 17n,
      timestamp_us: 1700000000129000n,
      target_node: { index: 4, gen: 1 },
      related_node: { index: 1, gen: 1 },
      focus_kind: C.FOCUS_GAINED,
    })
  );

  addValid(
    'event_resize',
    'EV_RESIZE advancing resize_epoch 1 -> 2 within root_incarnation with Retina 2x DPI.',
    encodeEventFrame({
      event_kind: C.EV_RESIZE,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      event_seq: 18n,
      timestamp_us: 1700000000130000n,
      old_resize_epoch: 1n,
      new_resize_epoch: 2n,
      width_milli: 1280000,
      height_milli: 800000,
      dpi_scale_milli: 2000,
    })
  );

  addValid(
    'event_close',
    'EV_CLOSE terminating root_incarnation due to user window close.',
    encodeEventFrame({
      event_kind: C.EV_CLOSE,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      event_seq: 19n,
      timestamp_us: 1700000000131000n,
      close_reason: C.CLOSE_REASON_USER,
    })
  );

  // =========================================================================
  // 3. VALID PROTOCOL CONTROL & REPLY VECTORS (WITH structural_epoch!)
  // =========================================================================

  addValid(
    'ctrl_commit_accepted',
    'CTRL_COMMIT_ACCEPTED acknowledging commit 9 and 3 deleted nodes for safe JS slot reuse.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_COMMIT_ACCEPTED,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      structural_epoch: 1n,
      commit_seq: 9n,
      acked_delete_seq: 9n,
      released_node_count: 3,
      released_image_count: 1,
    })
  );

  addValid(
    'ctrl_commit_rejected',
    'CTRL_COMMIT_REJECTED signaling ERR_TRUNCATED at failed_op_index=1 with requires_resync=1.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_COMMIT_REJECTED,
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 2n,
      error_code: C.ERR_TRUNCATED,
      requires_resync: 1,
      failed_op_index: 1,
    })
  );

  addValid(
    'ctrl_measure_req',
    'CTRL_MEASURE_REQ synchronous layout measurement request fenced by root_incarnation, structural_epoch, resize_epoch, commit_seq, and request_id.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_MEASURE_REQ,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      structural_epoch: 2n,
      resize_epoch: 3n,
      commit_seq: 1n,
      request_id: BIG_U64_REQ,
      node_id: { index: 1, gen: 1 },
    })
  );

  addValid(
    'ctrl_measure_reply_ok',
    'CTRL_MEASURE_REPLY Ok fenced by structural_epoch with integer milli-px bounding box.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_MEASURE_REPLY,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      structural_epoch: 2n,
      resize_epoch: 3n,
      commit_seq: 1n,
      request_id: BIG_U64_REQ,
      node_id: { index: 1, gen: 1 },
      status: C.MEASURE_STATUS_OK,
      x_milli: 12000,
      y_milli: 20500,
      width_milli: 140250,
      height_milli: 32000,
    })
  );

  addValid(
    'ctrl_measure_reply_closed',
    'CTRL_MEASURE_REPLY Closed fenced by structural_epoch with zeroed rect after resize/resync/close cancellation.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_MEASURE_REPLY,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      structural_epoch: 2n,
      resize_epoch: 1n,
      commit_seq: 1n,
      request_id: BIG_U64_REQ,
      node_id: { index: 1, gen: 1 },
      status: C.MEASURE_STATUS_CLOSED,
      x_milli: 0,
      y_milli: 0,
      width_milli: 0,
      height_milli: 0,
    })
  );

  addValid(
    'ctrl_present_auth',
    'CTRL_PRESENT_AUTH authorizing frame presentation on (root_incarnation, structural_epoch=2, resize_epoch=3, commit_seq=2).',
    encodeControlFrame({
      ctrl_kind: C.CTRL_PRESENT_AUTH,
      ctrl_flags: 0,
      root_id: 1,
      root_incarnation: BIG_U64_INC,
      structural_epoch: 2n,
      resize_epoch: 3n,
      commit_seq: 2n,
    })
  );

  addValid(
    'ctrl_font_epoch',
    'CTRL_FONT_EPOCH advancing 64-bit font_epoch and 2x DPI scale.',
    encodeControlFrame({
      ctrl_kind: C.CTRL_FONT_EPOCH,
      font_epoch: BIG_U64_EPOCH,
      dpi_scale_milli: 2000,
    })
  );

  // =========================================================================
  // 4. VALID PHASE 0 PRE-LAYOUT TEXT MEASUREMENT VECTORS
  // =========================================================================

  addValid(
    'text_measure_batch_req_multiscript',
    'TEXT_MEASURE_BATCH_REQ with >2^53 64-bit batch_id/request_id/font_epoch and multi-script UTF-8 (Latin NFD, Arabic ZWJ caret prefix, Devanagari conjunct, CJK brackets, Emoji ZWJ, CRLF).',
    encodeTextMeasureFrame({
      measure_kind: C.TEXT_MEASURE_BATCH_REQ,
      batch_id: BIG_U64_BATCH,
      font_epoch: BIG_U64_EPOCH,
      dpi_scale_milli: 2000,
      round_index: 2,
      req_batch_flags: C.TEXT_BATCH_FLAG_PAGED_CONTINUATION,
      items: [
        {
          request_id: BIG_U64_REQ,
          font_id: 1,
          size_milli: 16000,
          weight: 400,
          req_flags: 0,
          features: 0,
          letter_spacing_milli: 0,
          text: 'Cafe\u0301',
        },
        {
          request_id: BIG_U64_REQ + 1n,
          font_id: 2,
          size_milli: 16000,
          weight: 400,
          req_flags: C.TEXT_REQ_FLAG_RTL | C.TEXT_REQ_FLAG_CARET_PREFIX,
          features: 0,
          letter_spacing_milli: 0,
          text: 'مرحب\u200D',
        },
        {
          request_id: BIG_U64_REQ + 2n,
          font_id: 3,
          size_milli: 24000,
          weight: 400,
          req_flags: C.TEXT_REQ_FLAG_WHOLE_LINE,
          features: 0,
          letter_spacing_milli: 0,
          text: 'क्षत्रिय 「日本語」 👨‍👩‍👧‍👦 a\r\n',
        },
      ],
    })
  );

  addValid(
    'text_measure_batch_resp_multiscript',
    'TEXT_MEASURE_BATCH_RESP matching multi-script batch with integer milli-px metrics.',
    encodeTextMeasureFrame({
      measure_kind: C.TEXT_MEASURE_BATCH_RESP,
      batch_id: BIG_U64_BATCH,
      font_epoch: BIG_U64_EPOCH,
      items: [
        {
          request_id: BIG_U64_REQ,
          font_epoch: BIG_U64_EPOCH,
          advance_milli: 34210,
          ascent_milli: 14500,
          descent_milli: 3800,
          bbox_left_milli: 120,
          bbox_right_milli: 34350,
        },
        {
          request_id: BIG_U64_REQ + 1n,
          font_epoch: BIG_U64_EPOCH,
          advance_milli: 36260,
          ascent_milli: 15200,
          descent_milli: 4100,
          bbox_left_milli: 0,
          bbox_right_milli: 36400,
        },
        {
          request_id: BIG_U64_REQ + 2n,
          font_epoch: BIG_U64_EPOCH,
          advance_milli: 214708,
          ascent_milli: 22100,
          descent_milli: 6400,
          bbox_left_milli: -250,
          bbox_right_milli: 215100,
        },
      ],
    })
  );

  // =========================================================================
  // 5. ADVERSARIAL MALFORMED BINARY VECTORS
  // =========================================================================

  // 5.1 Counterexample #1: valid OP_CREATE_NODE followed by truncated 2nd OP_CREATE_NODE
  {
    const w = new WireWriter();
    w.u8(C.OP_CREATE_NODE);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(C.NODE_KIND_VIEW);
    w.u8(0);
    w.u16(0);
    w.u8(C.OP_CREATE_NODE);
    w.u32(2);
    w.u32(1);
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 0,
      chunk_count: 1,
      op_count: 2,
      payload: w.finish(),
    });
    addMalformed(
      'ce1_valid_then_truncated_create',
      'Counterexample #1 (partial commit truncation): op 0 is valid OP_CREATE_NODE, op 1 is truncated OP_CREATE_NODE — MUST reject with ERR_TRUNCATED at failed_op_index=1 and zero partial commit.',
      frame,
      C.ERR_TRUNCATED,
      1
    );
  }

  // 5.2 Bad magic
  {
    const frame = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, []);
    frame[3] = 0x30;
    addMalformed('bad_magic', 'Bad magic "BRW0" instead of "BRW1".', frame, C.ERR_BAD_MAGIC, C.NO_OP_INDEX);
  }

  // 5.3 Unsupported version
  {
    const frame = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, []);
    frame[4] = 2;
    frame[5] = 0;
    addMalformed('unsupported_version', 'Unsupported wire version 2.', frame, C.ERR_UNSUPPORTED_VERSION, C.NO_OP_INDEX);
  }

  // 5.4 Non-zero reserved bits in envelope flags
  {
    const frame = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, []);
    frame[6] = 0x10;
    addMalformed('reserved_bits_flags', 'Non-zero reserved bit (0x0010) in envelope flags.', frame, C.ERR_RESERVED_BITS_NON_ZERO, C.NO_OP_INDEX);
  }

  // 5.5 Non-zero reserved padding inside OP_CREATE_NODE
  {
    const frame = encodeCommitBatch(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n },
      [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }]
    );
    frame[frame.length - 1] = 0x01;
    addMalformed('reserved_bits_op_padding', 'Non-zero reserved padding byte inside OP_CREATE_NODE.', frame, C.ERR_RESERVED_BITS_NON_ZERO, 0);
  }

  // 5.6 Trailing garbage bytes after frame
  {
    const base = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, []);
    const frame = new Uint8Array(base.length + 2);
    frame.set(base, 0);
    frame[base.length] = 0xde;
    frame[base.length + 1] = 0xad;
    addMalformed('trailing_bytes_after_frame', 'Valid empty commit followed by 2 trailing garbage bytes.', frame, C.ERR_TRAILING_BYTES, C.NO_OP_INDEX);
  }

  // 5.7 Trailing unconsumed bytes inside declared payload_len
  {
    const opPayload = encodeOpsPayload([{ opcode: C.OP_DELETE_SUBTREE, node_id: { index: 1, gen: 1 } }]);
    const padded = new Uint8Array(opPayload.length + 3);
    padded.set(opPayload, 0);
    padded[opPayload.length] = 0xaa;
    padded[opPayload.length + 1] = 0xbb;
    padded[opPayload.length + 2] = 0xcc;
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: padded,
    });
    addMalformed('trailing_bytes_inside_payload', 'Declared payload_len includes 3 unconsumed bytes after op_count ops.', frame, C.ERR_TRAILING_BYTES, C.NO_OP_INDEX);
  }

  // 5.8 Non-zero tx_group_id
  {
    const frame = encodeCommitBatchRawForTesting(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, tx_group_id: 1n },
      []
    );
    addMalformed('nonzero_tx_group_id', 'Non-zero tx_group_id=1 must be rejected with ERR_UNSUPPORTED_TX_GROUP.', frame, C.ERR_UNSUPPORTED_TX_GROUP, C.NO_OP_INDEX);
  }

  // 5.9 Bad NodeId: gen == 0 with non-zero index
  {
    const w = new WireWriter();
    w.u8(C.OP_CREATE_NODE);
    w.u32(7);
    w.u32(0);
    w.u8(C.NODE_KIND_VIEW);
    w.u8(0);
    w.u16(0);
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed('bad_node_id_gen_zero_nonzero_index', 'NodeId { index: 7, gen: 0 } rejected with ERR_BAD_NODE_ID.', frame, C.ERR_BAD_NODE_ID, 0);
  }

  // 5.10 Bad NodeId: null {0, 0} in non-nullable OP_CREATE_NODE
  {
    const w = new WireWriter();
    w.u8(C.OP_CREATE_NODE);
    w.u32(0);
    w.u32(0);
    w.u8(C.NODE_KIND_VIEW);
    w.u8(0);
    w.u16(0);
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed('bad_node_id_null_create', 'Null NodeId {0, 0} forbidden in OP_CREATE_NODE.', frame, C.ERR_BAD_NODE_ID, 0);
  }

  // 5.11 Invalid UTF-8 in OP_SET_TEXT (UTF-16 surrogate 0xED 0xA0 0x80)
  {
    const w = new WireWriter();
    w.u8(C.OP_SET_TEXT);
    w.nodeId({ index: 2, gen: 1 });
    w.u8(0);
    w.zeros(3);
    w.u64(0n);
    w.rawStrBytes(new Uint8Array([0xed, 0xa0, 0x80]));
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed('invalid_utf8_text', 'OP_SET_TEXT with invalid UTF-8 surrogate sequence (ED A0 80).', frame, C.ERR_INVALID_UTF8, 0);
  }

  // 5.12 Invalid UTF-8 in OP_SET_PROPS value (overlong 0xC0 0xAF)
  {
    const w = new WireWriter();
    w.u8(C.OP_SET_PROPS);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(0);
    w.u8(0);
    w.u16(1);
    w.utf8Str('label');
    w.u8(C.PROP_VAL_SET_STRING);
    w.rawStrBytes(new Uint8Array([0xc0, 0xaf]));
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed('invalid_utf8_prop_value', 'OP_SET_PROPS with overlong UTF-8 sequence (C0 AF).', frame, C.ERR_INVALID_UTF8, 0);
  }

  // 5.13 Unknown opcode at op index 1
  {
    const w = new WireWriter();
    w.u8(C.OP_DELETE_SUBTREE);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(0xfe);
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 2,
      payload: w.finish(),
    });
    addMalformed('unknown_opcode', 'Unknown opcode 0xFE at failed_op_index=1 after valid op 0.', frame, C.ERR_UNKNOWN_OPCODE, 1);
  }

  // 5.14 payload_len mismatch (header claims 20 bytes, frame contains 10)
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: new Uint8Array(10),
    });
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    dv.setUint32(C.COMMIT_OFF_PAYLOAD_LEN, 20, true);
    addMalformed('payload_len_mismatch_short', 'Header payload_len=20 exceeds actual remaining 10 bytes.', frame, C.ERR_PAYLOAD_LENGTH_MISMATCH, C.NO_OP_INDEX);
  }

  // 5.15 chunk_index >= chunk_count
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 2,
      chunk_count: 2,
      op_count: 0,
      payload: new Uint8Array([1]),
    });
    addMalformed('chunk_index_oob', 'chunk_index=2 >= chunk_count=2 rejected with ERR_INVALID_CHUNK_HEADER.', frame, C.ERR_INVALID_CHUNK_HEADER, C.NO_OP_INDEX);
  }

  // 5.16 chunk_count == 0
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      chunk_index: 0,
      chunk_count: 0,
      op_count: 0,
      payload: new Uint8Array(0),
    });
    addMalformed('chunk_count_zero', 'chunk_count=0 rejected with ERR_INVALID_CHUNK_HEADER.', frame, C.ERR_INVALID_CHUNK_HEADER, C.NO_OP_INDEX);
  }

  // 5.17 op_count > MAX_OPS_PER_COMMIT
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: C.MAX_OPS_PER_COMMIT + 1,
      payload: new Uint8Array(0),
    });
    addMalformed('limit_exceeded_op_count', 'op_count = MAX_OPS_PER_COMMIT + 1 rejected with ERR_LIMIT_EXCEEDED.', frame, C.ERR_LIMIT_EXCEEDED, C.NO_OP_INDEX);
  }

  // 5.18 payload_len > MAX_CHUNK_PAYLOAD_BYTES
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 0,
      payload: new Uint8Array(0),
    });
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    dv.setUint32(C.COMMIT_OFF_PAYLOAD_LEN, C.MAX_CHUNK_PAYLOAD_BYTES + 1, true);
    addMalformed('limit_exceeded_chunk_payload', 'payload_len = MAX_CHUNK_PAYLOAD_BYTES + 1 rejected with ERR_LIMIT_EXCEEDED before reading body.', frame, C.ERR_LIMIT_EXCEEDED, C.NO_OP_INDEX);
  }

  // 5.19 Error precedence: BadMagic beats Truncated
  {
    const frame = new Uint8Array([0x58, 0x58, 0x58, 0x58, 0x01]);
    addMalformed('precedence_bad_magic_over_truncated', 'Precedence check: 5-byte frame with bad magic "XXXX" MUST fail ERR_BAD_MAGIC (not ERR_TRUNCATED).', frame, C.ERR_BAD_MAGIC, C.NO_OP_INDEX);
  }

  // 5.20 Error precedence: ReservedBitsNonZero in envelope flags beats UnsupportedTxGroup
  {
    const frame = encodeCommitBatchRawForTesting(
      { root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, tx_group_id: 9n },
      []
    );
    frame[7] = 0x01;
    addMalformed('precedence_reserved_flags_over_tx_group', 'Precedence check: reserved envelope flags bit (0x0100) + tx_group_id=9 MUST fail ERR_RESERVED_BITS_NON_ZERO.', frame, C.ERR_RESERVED_BITS_NON_ZERO, C.NO_OP_INDEX);
  }

  // 5.21 Error precedence: UnsupportedTxGroup beats InvalidChunkHeader
  {
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      tx_group_id: 42n,
      chunk_index: 5,
      chunk_count: 1,
      op_count: 0,
      payload: new Uint8Array(0),
    });
    addMalformed('precedence_tx_group_over_bad_chunk', 'Precedence check: tx_group_id=42 + chunk_index=5 >= chunk_count=1 MUST fail ERR_UNSUPPORTED_TX_GROUP.', frame, C.ERR_UNSUPPORTED_TX_GROUP, C.NO_OP_INDEX);
  }

  // 5.22 Unknown frame kind (flags = 0x0007)
  {
    const frame = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, []);
    frame[6] = 0x07;
    addMalformed('unknown_frame_kind', 'Envelope flags frame_kind=7 rejected with ERR_UNKNOWN_FRAME_KIND.', frame, C.ERR_UNKNOWN_FRAME_KIND, C.NO_OP_INDEX);
  }

  // 5.23 Conflicting a11y present_mask and clear_mask
  {
    const w = new WireWriter();
    w.u8(C.OP_SET_A11Y);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(0);
    w.u8(C.A11Y_ROLE_BUTTON);
    w.u16(C.A11Y_FIELD_ROLE | C.A11Y_FIELD_LABEL);
    w.u16(C.A11Y_FIELD_LABEL);
    w.u16(0);
    w.u32(0);
    w.utf8Str('Click');
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed('conflicting_a11y_masks', 'OP_SET_A11Y with overlapping present_mask & clear_mask bit rejected with ERR_CONFLICTING_FLAGS.', frame, C.ERR_CONFLICTING_FLAGS, 0);
  }

  // 5.24 Sequential precedence (COMMIT): invalid node_kind=0 followed by truncated tail!
  {
    const w = new WireWriter();
    w.u8(C.OP_CREATE_NODE);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(0); // invalid node_kind, missing initial_flags + reserved!
    const frame = encodeCommitChunkRawForTesting({
      root_id: 1,
      root_incarnation: 1n,
      structural_epoch: 1n,
      commit_seq: 1n,
      op_count: 1,
      payload: w.finish(),
    });
    addMalformed(
      'precedence_commit_invalid_kind_then_truncated',
      'Sequential precedence (Commit): OP_CREATE_NODE with valid NodeId, invalid node_kind=0, and truncated tail MUST fail ERR_INVALID_ENUM_VALUE (not ERR_TRUNCATED).',
      frame,
      C.ERR_INVALID_ENUM_VALUE,
      0
    );
  }

  // 5.25 Sequential precedence (EVENT): EV_POINTER with invalid phase=99 followed by truncated tail!
  {
    const w = new WireWriter();
    w.u32(1);
    w.u64(1n);
    w.u64(1n);
    w.u64(100n);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(99); // invalid pointer phase, missing button/type/reserved/coords
    const frame = makeEnvelopeRaw(C.FRAME_KIND_EVENT, C.EV_POINTER, 0, w.finish());
    addMalformed(
      'precedence_event_invalid_phase_then_truncated',
      'Sequential precedence (Event): EV_POINTER with valid routing header + NodeId, invalid phase=99, and truncated tail MUST fail ERR_INVALID_ENUM_VALUE.',
      frame,
      C.ERR_INVALID_ENUM_VALUE,
      C.NO_OP_INDEX
    );
  }

  // 5.26 Leading U+FEFF BOM regression (EVENT): EV_IME Cancel with "\uFEFF" MUST fail ERR_INVALID_HEADER_FIELD!
  {
    const frame = encodeEventFrame({
      event_kind: C.EV_IME,
      structural_epoch: 1n,
      root_id: 1,
      root_incarnation: 1n,
      event_seq: 20n,
      timestamp_us: 1700000000132000n,
      target_node: { index: 4, gen: 1 },
      ime_phase: C.IME_PHASE_PREEDIT,
      cursor_start_utf8: 0,
      cursor_end_utf8: 0,
      cursor_start_utf16: 0,
      cursor_end_utf16: 0,
      text: '\uFEFF',
    });
    // Corrupt only the phase byte (§6.1) after encoding valid preedit text.
    frame[C.ENVELOPE_HEADER_BYTES + 36] = C.IME_PHASE_CANCEL;
    addMalformed(
      'event_ime_cancel_ufeff_nonempty',
      'U+FEFF BOM preservation regression: EV_IME Cancel carrying 3-byte U+FEFF string MUST fail ERR_INVALID_HEADER_FIELD identically in Blood and JS.',
      frame,
      C.ERR_INVALID_HEADER_FIELD,
      C.NO_OP_INDEX
    );
  }

  // 5.27 Sequential precedence (CONTROL): CTRL_MEASURE_REPLY invalid status=9 followed by truncated tail!
  {
    const w = new WireWriter();
    w.u32(1);
    w.u64(1n);
    w.u64(1n);
    w.u64(1n);
    w.u64(1n);
    w.u64(1n);
    w.nodeId({ index: 1, gen: 1 });
    w.u8(9); // invalid status, missing reserved + rect
    const frame = makeEnvelopeRaw(C.FRAME_KIND_CONTROL, C.CTRL_MEASURE_REPLY, 0, w.finish());
    addMalformed(
      'precedence_control_invalid_status_then_truncated',
      'Sequential precedence (Control): CTRL_MEASURE_REPLY with invalid status=9 and truncated tail MUST fail ERR_INVALID_ENUM_VALUE.',
      frame,
      C.ERR_INVALID_ENUM_VALUE,
      C.NO_OP_INDEX
    );
  }

  // 5.28 Sequential precedence (TEXT_MEASURE): item_count=4097 (> limit) followed by round_index=0!
  {
    const w = new WireWriter();
    w.u64(1n); // batch_id
    w.u64(1n); // font_epoch
    w.u32(1000); // dpi_scale_milli
    w.u32(C.MAX_TEXT_MEASURE_ITEMS + 1); // item_count exceeds limit -> ERR_LIMIT_EXCEEDED!
    w.u32(0); // round_index invalid (comes AFTER item_count)
    w.u32(0); // req_batch_flags
    const frame = makeEnvelopeRaw(C.FRAME_KIND_TEXT_MEASURE, C.TEXT_MEASURE_BATCH_REQ, 0, w.finish());
    addMalformed(
      'precedence_text_limit_before_bad_round',
      'Sequential precedence (TextMeasure): TEXT_MEASURE_BATCH_REQ with item_count=4097 followed by round_index=0 MUST fail ERR_LIMIT_EXCEEDED (not ERR_INVALID_HEADER_FIELD).',
      frame,
      C.ERR_LIMIT_EXCEEDED,
      C.NO_OP_INDEX
    );
  }

  // 5.29 Sequential precedence (TEXT_MEASURE): batch_id=0 followed by truncated tail!
  {
    const w = new WireWriter();
    w.u64(0n); // invalid batch_id=0, missing font_epoch/dpi/count/round/flags
    const frame = makeEnvelopeRaw(C.FRAME_KIND_TEXT_MEASURE, C.TEXT_MEASURE_BATCH_REQ, 0, w.finish());
    addMalformed(
      'precedence_text_zero_batch_then_truncated',
      'Sequential precedence (TextMeasure): TEXT_MEASURE_BATCH_REQ with batch_id=0 and truncated tail MUST fail ERR_INVALID_HEADER_FIELD (not ERR_TRUNCATED).',
      frame,
      C.ERR_INVALID_HEADER_FIELD,
      C.NO_OP_INDEX
    );
  }

  // 5.30 Header precedence (CONTROL): reserved sub_flags (0x02) on CTRL_PRESENT_AUTH beats oversized payload_len!
  {
    const w = new WireWriter(C.ENVELOPE_HEADER_BYTES);
    w.u32(C.WIRE_MAGIC_U32);
    w.u16(C.WIRE_VERSION);
    w.u16(C.FRAME_KIND_CONTROL);
    w.u8(C.CTRL_PRESENT_AUTH);
    w.u8(0x02); // reserved bit in PRESENT_FLAG_RESERVED_MASK (0xFE)
    w.u16(0);
    w.u32(C.MAX_FRAME_PAYLOAD_BYTES + 1); // 0x01000001
    const frame = w.finish();
    if (bytesToHex(frame) !== '42525731010002000502000001000001') {
      throw new Error(`Unexpected bytes for precedence_control_sub_flags_over_payload_limit: ${bytesToHex(frame)}`);
    }
    addMalformed(
      'precedence_control_sub_flags_over_payload_limit',
      'Header precedence (Control): CTRL_PRESENT_AUTH with reserved sub_flags=0x02 and oversized payload_len=0x01000001 MUST fail ERR_RESERVED_BITS_NON_ZERO (before ERR_LIMIT_EXCEEDED).',
      frame,
      C.ERR_RESERVED_BITS_NON_ZERO,
      C.NO_OP_INDEX
    );
  }

  // =========================================================================
  // A complete old variable-length event must never be accepted as a new event.
  const input = validSpecs.find((v) => v.name === 'event_input_optimistic').bytes;
  const body = input.slice(0, -C.TREE_EVENT_TRAILER_BYTES);
  for (const [name, trailer, error] of [
    ['legacy', [], C.ERR_TRUNCATED],
    ['partial', [1, 0, 0, 0, 0, 0, 0], C.ERR_TRUNCATED],
    ['zero', new Array(8).fill(0), C.ERR_INVALID_HEADER_FIELD],
    ['trailing', [1, 0, 0, 0, 0, 0, 0, 0, 0], C.ERR_TRAILING_BYTES],
  ]) {
    const frame = Uint8Array.from([...body, ...trailer]);
    new DataView(frame.buffer).setUint32(C.ENV_OFF_PAYLOAD_LEN, frame.length - C.ENVELOPE_HEADER_BYTES, true);
    addMalformed(`event_epoch_${name}`, `EV_INPUT with ${name} structural epoch trailer.`, frame, error);
  }

  // 6. MANIFEST
  // =========================================================================
  const manifest = {
    schema_version: 1,
    wire_version: C.WIRE_VERSION,
    magic: 'BRW1',
    valid_count: validSpecs.length,
    malformed_count: malformedSpecs.length,
    multichunk_groups: [
      {
        group: 'commit_multichunk_seq10',
        parts: ['valid/commit_multichunk_part0.bin', 'valid/commit_multichunk_part1.bin'],
        total_reassembled_payload_bytes: multiPayload.length,
        reassembled_payload_fnv1a64: fnv1a64Hex(multiPayload),
        expected_op_count: multiOps.length,
        expected_text_len: MULTICHUNK_TEXT_LEN,
      },
    ],
    valid: validSpecs.map(({ bytes, ...rest }) => rest),
    malformed: malformedSpecs.map(({ bytes, ...rest }) => rest),
  };

  // =========================================================================
  // 7. COMPUTE DETERMINISTIC CANONICAL HASHES FOR FULL-MUTATION TRACE
  // =========================================================================
  const mutSim = new RootSim(1, 1n, 1n, 1n);
  const mutStep1Ops = [
    { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
    { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_INPUT, initial_flags: C.NODE_FLAG_FOCUSABLE },
    { opcode: C.OP_CREATE_NODE, node_id: { index: 3, gen: 1 }, node_kind: C.NODE_KIND_TEXT, initial_flags: 0 },
    { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
    { opcode: C.OP_INSERT_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 2, gen: 1 }, before_sibling: NULL_ID },
    { opcode: C.OP_INSERT_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 3, gen: 1 }, before_sibling: NULL_ID },
  ];
  mutSim.applyCommitFrameBytes(encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n }, mutStep1Ops));
  const hashAfterCreate = mutSim.canonicalTreeHashHex();

  // Same-parent OP_MOVE_BEFORE moving child 2 to end after child 3 -> children MUST be [3, 2]!
  const mutStep2Ops = [
    { opcode: C.OP_SET_EVENT_MASK, node_id: { index: 2, gen: 1 }, prevent_default_mask: C.EVENT_MASK_KEY_DOWN },
    { opcode: C.OP_MOVE_BEFORE, parent: { index: 1, gen: 1 }, child: { index: 2, gen: 1 }, before_sibling: NULL_ID },
  ];
  mutSim.applyCommitFrameBytes(encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 2n }, mutStep2Ops));
  const hashAfterSameParentMove = mutSim.canonicalTreeHashHex();

  const keyDown = {
    root_id: 1, root_incarnation: '1', structural_epoch: '1', event_seq: '101', timestamp_us: '101000',
    event_kind: C.EV_KEY, target_node: { index: 2, gen: 1 }, phase: C.KEY_PHASE_DOWN,
    key_code: 13, key: 'Enter', code: 'Enter',
  };
  mutSim.dispatchTreeEvent(decodeFrame(encodeEventFrame(keyDown)));

  // OP_SET_PROPS (with U+FEFF), OP_SET_HIDDEN, OP_SET_EVENT_MASK, OP_SET_A11Y, OP_SET_EDIT_STATE, OP_EVENT_ACK
  const mutStep3Ops = [
    {
      opcode: C.OP_SET_PROPS,
      node_id: { index: 1, gen: 1 },
      mode_flags: C.PROPS_MODE_REPLACE_ALL,
      entries: [
        { key: '\uFEFF', val_kind: C.PROP_VAL_SET_STRING, value: '\uFEFFbom' },
        { key: 'count', val_kind: C.PROP_VAL_SET_INT64, value: '42' },
        { key: 'empty', val_kind: C.PROP_VAL_SET_NULL },
      ],
    },
    { opcode: C.OP_SET_HIDDEN, node_id: { index: 3, gen: 1 }, hidden: true },
    {
      opcode: C.OP_SET_EVENT_MASK,
      node_id: { index: 2, gen: 1 },
      capture_mask: C.EVENT_MASK_POINTER_DOWN,
      bubble_mask: C.EVENT_MASK_KEY_DOWN,
      passive_mask: C.EVENT_MASK_SCROLL,
      prevent_default_mask: C.EVENT_MASK_KEY_DOWN,
    },
    {
      opcode: C.OP_SET_A11Y,
      node_id: { index: 2, gen: 1 },
      a11y_flags: 0,
      role: C.A11Y_ROLE_TEXTBOX,
      present_mask: C.A11Y_FIELD_ROLE | C.A11Y_FIELD_LABEL | C.A11Y_FIELD_LABELLED_BY,
      clear_mask: 0,
      state_flags: 0,
      label: 'Search',
      labelled_by: { index: 3, gen: 1 },
    },
    {
      opcode: C.OP_SET_EDIT_STATE,
      node_id: { index: 2, gen: 1 },
      ack_edit_rev: '1',
      sel_start_utf8: 0,
      sel_end_utf8: 4,
      sel_start_utf16: 0,
      sel_end_utf16: 4,
      ime_behavior: C.IME_BEHAVIOR_PRESERVE,
      edit_flags: C.EDIT_FLAG_HAS_SELECTION,
    },
    {
      opcode: C.OP_EVENT_ACK,
      node_id: { index: 2, gen: 1 },
      event_seq: '101',
      event_bit: C.EVENT_MASK_KEY_DOWN,
      prevented: true,
    },
  ];
  mutSim.applyCommitFrameBytes(encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 3n }, mutStep3Ops));
  const hashAfterAllOps = mutSim.canonicalTreeHashHex();

  // =========================================================================
  const inputId = { index: 1, gen: 1 };
  const mountInput = (node_kind) => [
    { opcode: C.OP_CREATE_NODE, node_id: inputId, node_kind },
    { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: inputId, before_sibling: NULL_ID },
    { opcode: C.OP_SET_EVENT_MASK, node_id: inputId, prevent_default_mask: C.EVENT_MASK_TEXT_INPUT },
  ];
  const inputEvent = {
    event_kind: C.EV_INPUT, root_id: 1, root_incarnation: '1', structural_epoch: '1',
    event_seq: '9007199254740993', timestamp_us: '1000', target_node: inputId, edit_rev: '1',
    sel_start_utf8: 1, sel_end_utf8: 1, sel_start_utf16: 1, sel_end_utf16: 1,
    input_kind: C.INPUT_KIND_PREVENTABLE, text: 'a',
  };
  const oldAck = { opcode: C.OP_EVENT_ACK, node_id: inputId, event_seq: inputEvent.event_seq,
    event_bit: C.EVENT_MASK_TEXT_INPUT, prevented: true };
  const freshInput = { ...inputEvent, structural_epoch: '2', event_seq: '9007199254740995' };

  // 8. GOLDEN STATEFUL SCHEDULER TRACES (ALL BINARY-WIRE REPLAYED)
  // =========================================================================
  const measure = (request_id, commit_seq) => ({
    action: 'measure_req', request_id, commit_seq, resize_epoch: '1', node_id: { index: 1, gen: 1 },
  });
  const duplicateMeasure = { status: 'rejected', error_code: C.ERR_INVALID_HEADER_FIELD, no_control_reply: true };
  // A commit step without `binding` belongs to the lane's first unsettled sequence, bound on arrival.
  // `bind_commit` reserves one earlier, so that a measure can wait for it.
  const attempt = (commit_seq, structural_epoch = '1', root_incarnation = '1') =>
    ({ root_id: 1, root_incarnation, structural_epoch, commit_seq });
  const bind = (...args) => ({ action: 'bind_commit', binding: attempt(...args), expect: { status: 'bound' } });
  const create = (index) => [{ opcode: C.OP_CREATE_NODE, node_id: { index, gen: 1 }, node_kind: C.NODE_KIND_VIEW }];
  const waiting = { status: 'pending', waiting_for_commit: true };
  const closed = { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED };
  const rejectedAs = (seq, name, cancelled_requests = []) => ({ status: 'rejected', error_code: C[name],
    error_name: name, requires_resync: 1, rejected_commit_seq: seq, cancelled_requests });
  const failedLocally = { status: 'rejected', rejected_commit_seq: null };
  // A resync names the epoch that ended. It is a host call, so it has no frame.
  const resync = (structural_epoch, expect) => ({ action: 'resync',
    target: { root_id: 1, root_incarnation: '1', structural_epoch }, expect: { status: 'resynced', ...expect } });
  const LAST_U64 = C.U64_MAX_SENTINEL.toString();
  const ignored = { status: 'ignored' };
  const present = (commit_seq, expect, extra) => ({ action: 'present_auth', resize_epoch: '1', commit_seq,
    expect: { status: 'authorized', ...expect }, ...extra });
  // Every visible registered component has run and no React work is left.
  const settled = (commit_seq, resize_epoch, expect, extra) =>
    present(commit_seq, expect, { resize_epoch, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED, ...extra });
  const suppressed = { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED };
  const accept = (commit_seq, ops = [], expect, extra) =>
    ({ action: 'apply_commit', commit_seq, ops, expect: { status: 'accepted', ...expect }, ...extra });
  const measured = (request_id, commit_seq, extra) => ({ ...measure(request_id, commit_seq),
    expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK }, ...extra });
  const hide = (index, hidden) => [{ opcode: C.OP_SET_HIDDEN, node_id: { index, gen: 1 }, hidden }];
  const remove = (index) => [{ opcode: C.OP_DELETE_SUBTREE, node_id: { index, gen: 1 } }];
  const unreadable = (seq, expect, extra) => ({ action: 'deliver_bytes', frame_hex: '425257',
    expect: { ...rejectedAs(seq, 'ERR_TRUNCATED'), ...expect }, ...extra });
  // Host steps for ThreadSim. `expect.then` is what the host does before the next lane entry.
  const size = (width_milli, status, extra) => ({ action: 'size', width_milli, expect: { status }, ...extra });
  const font = (dpi_scale_milli, status, expect) => ({ action: 'font', dpi_scale_milli, expect: { status, ...expect } });
  const readResize = (new_resize_epoch, width_milli, extra) => ({ action: 'read', expect: { status: 'read',
    message: { event_kind: C.EV_RESIZE, old_resize_epoch: String(BigInt(new_resize_epoch) - 1n), new_resize_epoch, width_milli } }, ...extra });
  const readFont = (font_epoch, dpi_scale_milli, extra) => ({ action: 'read', expect: { status: 'read',
    message: { ctrl_kind: C.CTRL_FONT_EPOCH, font_epoch, dpi_scale_milli } }, ...extra });
  const nothingToRead = { action: 'read', expect: { status: 'empty' } };
  const second = { root: 2 };
  // The smallest complete rebuild: one commit and the first frame of the new epoch.
  const rebuild = (ops = []) => [{ action: 'apply_commit', commit_seq: '1', ops, expect: { status: 'accepted' } }, present('1')];
  const exhausted = { status: 'closed', error_code: C.ERR_COUNTER_EXHAUSTED, error_name: 'ERR_COUNTER_EXHAUSTED' };
  const keyEvent = (event_seq, structural_epoch, expect) => ({ action: 'dispatch', expect, event: {
    event_kind: C.EV_KEY, root_id: 1, root_incarnation: '1', structural_epoch, event_seq, timestamp_us: '1000',
    target_node: NULL_ID, phase: C.KEY_PHASE_DOWN, key_code: 13, key: 'Enter', code: 'Enter' } });
  const refused = { status: 'rejected', error_code: C.ERR_RESYNC_REQUIRED };
  // A valid CREATE of node 2, then an opcode that does not exist.
  const BAD_SECOND_OP = '01020000000100000001000000ff';
  const badSecondOpFrame = encodeCommitBatch({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 7n }, [...create(2), ...create(3)]);
  badSecondOpFrame[badSecondOpFrame.length - BAD_SECOND_OP.length / 2 + 1] = 0xff;
  const baseTrace = { root_id: 1, root_incarnation: '1', structural_epoch: '1', resize_epoch: '1' };
  const chunk = (chunk_index, extra) => ({ action: 'stage_chunk', chunk_index, chunk_count: 2, op_count: 1,
    payload_hex: chunk_index === 0 ? '010200000001000000' : '01000000', ...extra });
  const traces = {
    schema_version: 1,
    wire_version: C.WIRE_VERSION,
    traces: [
      {
        id: 'ce2_duplicate_commit_seq',
        description:
          'Counterexample #2 (duplicate commit_seq): Commit 1 creates node A; duplicate commit 1 creating node B MUST be rejected as ERR_DUPLICATE_COMMIT_SEQ (requires_resync=1) while tree retains only A and allocator snapshot stays identical.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: { status: 'accepted', snapshot_label: 'after_commit_1' },
          },
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 2, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: {
              status: 'rejected',
              error_code: C.ERR_DUPLICATE_COMMIT_SEQ,
              error_name: 'ERR_DUPLICATE_COMMIT_SEQ',
              requires_resync: 1,
              tree_hash_equals: 'after_commit_1',
              allocator_snapshot_equals: 'after_commit_1',
              live_node_indices: [1],
            },
          },
        ],
      },
      {
        id: 'ce3_stale_present_auth',
        description:
          'Counterexample #3 (stale PresentAuth): After commit 1 and commit 2 both apply, PresentAuth for commit 1 MUST be rejected with ERR_STALE_PRESENT_AUTH; PresentAuth for commit 2 succeeds.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, error_name: 'ERR_STALE_PRESENT_AUTH' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '2',
            expect: { status: 'authorized', presented_frames: [{ structural_epoch: '1', resize_epoch: '1', commit_seq: '2' }] },
          },
        ],
      },
      {
        id: 'non_measuring_root_resize_preserves_present',
        description:
          'Ordinary non-measuring root commits without requesting Measure, presents on epoch 1, receives EV_RESIZE (1 -> 2), and cleanly re-authorizes Present on epoch 2 (NOT frozen).',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: { status: 'accepted' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            expect: { status: 'authorized' },
          },
          {
            action: 'resize',
            old_resize_epoch: '1',
            new_resize_epoch: '2',
            expect: { status: 'resized', settle_required: false },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '2',
            commit_seq: '1',
            expect: {
              status: 'authorized',
              presented_frames: [
                { structural_epoch: '1', resize_epoch: '1', commit_seq: '1' },
                { structural_epoch: '1', resize_epoch: '2', commit_seq: '1' },
              ],
            },
          },
        ],
      },
      {
        id: 'measuring_root_burst_resize_1_2_3',
        description:
          'Blood alone, given two resizes of a measuring root (1 -> 2 -> 3): Measure(epoch=1) is cancelled (Closed). Neither a Measure on epoch 3 nor corrective commit 2 ends the suppression. Only a Present with PRESENT_FLAG_NO_CORRECTION_NEEDED does, authorizing exactly one frame on epoch 3. A host would hold the second size.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: { status: 'accepted' },
          },
          {
            action: 'measure_req',
            request_id: '1',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            node_id: { index: 1, gen: 1 },
            defer_until_resize: true,
            expect: { status: 'pending' },
          },
          {
            action: 'resize',
            old_resize_epoch: '1',
            new_resize_epoch: '2',
            expect: { status: 'resized', cancelled_requests: ['1'], settle_required: true },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, error_name: 'ERR_STALE_PRESENT_AUTH' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '2',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' },
          },
          {
            action: 'resize',
            old_resize_epoch: '2',
            new_resize_epoch: '3',
            expect: { status: 'resized', cancelled_requests: [], settle_required: true },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '3',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' },
          },
          {
            action: 'measure_req',
            request_id: '2',
            structural_epoch: '1',
            resize_epoch: '3',
            commit_seq: '1',
            node_id: { index: 1, gen: 1 },
            expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '3',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [
              {
                opcode: C.OP_SET_STYLE,
                node_id: { index: 1, gen: 1 },
                style_flags: 0,
                style_table_version: 0,
                style_table_id: 0,
                overrides: [{ prop_id: C.STYLE_PROP_WIDTH, val_kind: C.STYLE_VAL_MILLI_PX, value: 140000 }],
              },
            ],
            expect: { status: 'accepted' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '3',
            commit_seq: '2',
            expect: { status: 'rejected', error_code: C.ERR_PRESENT_SUPPRESSED, error_name: 'ERR_PRESENT_SUPPRESSED' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '3',
            commit_seq: '2',
            ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED,
            expect: {
              status: 'authorized',
              presented_frames: [{ structural_epoch: '1', resize_epoch: '3', commit_seq: '2' }],
            },
          },
        ],
      },
      {
        id: 'generation_exhaustion_survives_resync_until_close',
        description:
          'Slot 1 freed at gen=0xFFFFFFFF retires permanently; even AFTER structural resync within the same root_incarnation, OP_CREATE_NODE {1,1} STILL fails ERR_SLOT_RETIRED. That failed rebuild closes the root. Only a remount under root_incarnation=2 allows fresh {1,1}.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        pre_advance_slots: [{ index: 1, gen: 0xfffffffe, state: C.SLOT_STATE_REUSABLE }],
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 0xffffffff }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [{ opcode: C.OP_DELETE_SUBTREE, node_id: { index: 1, gen: 0xffffffff } }],
            expect: { status: 'accepted', released_node_count: 1, slot_1_state: C.SLOT_STATE_RETIRED },
          },
          {
            action: 'apply_commit',
            commit_seq: '3',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'rejected', error_code: C.ERR_SLOT_RETIRED, error_name: 'ERR_SLOT_RETIRED', requires_resync: 1 },
          },
          resync('1', { structural_epoch: '2', preserved_retired_slots: [1] }),
          {
            action: 'apply_commit',
            structural_epoch: '2',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'rejected', error_code: C.ERR_SLOT_RETIRED, error_name: 'ERR_SLOT_RETIRED', requires_resync: 1, root_closed: true },
          },
          {
            action: 'close',
            expect: { status: 'rejected', error_code: C.ERR_ROOT_CLOSED },
          },
          {
            action: 'remount',
            root_incarnation: '2',
            expect: { status: 'remounted' },
          },
          {
            action: 'apply_commit',
            root_incarnation: '1',
            binding: attempt('1'),
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'rejected', error_code: C.ERR_STALE_INCARNATION, no_control_reply: true, live_node_indices: [] },
          },
          {
            action: 'apply_commit',
            structural_epoch: '1',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted', snapshot_label: 'replacement' },
          },
          {
            action: 'close', root_incarnation: '1',
            expect: { status: 'rejected', error_code: C.ERR_STALE_INCARNATION, live_node_indices: [1],
              tree_hash_equals: 'replacement', allocator_snapshot_equals: 'replacement' },
          },
          {
            action: 'close', root_id: 2,
            expect: { status: 'rejected', error_code: C.ERR_ROOT_MISMATCH, live_node_indices: [1] },
          },
          {
            action: 'apply_commit', commit_seq: '2', ops: [],
            expect: { status: 'accepted', live_node_indices: [1] },
          },
          { action: 'close', expect: { status: 'closed', live_node_indices: [] } },
          { action: 'close', expect: { status: 'rejected', error_code: C.ERR_ROOT_CLOSED } },
        ],
      },
      {
        id: 'resync_fences_present_and_cancels_pending_measures',
        description:
          'After presenting commit 1 and queueing a pending Measure on structural_epoch=1, rejection closes the pending Measure, resync advances structural_epoch -> 2 with nothing left to cancel, rejects pre-resync PresentAuth/Measure, and cleanly authorizes restarted commit_seq=1 under structural_epoch=2 once its measuring components have settled.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            structural_epoch: '1',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            expect: { status: 'authorized' },
          },
          {
            action: 'measure_req',
            request_id: '10',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            node_id: { index: 1, gen: 1 },
            defer_until_resize: true,
            expect: { status: 'pending' },
          },
          {
            action: 'apply_commit',
            structural_epoch: '1',
            commit_seq: '1',
            ops: [],
            expect: { status: 'rejected', error_code: C.ERR_DUPLICATE_COMMIT_SEQ, error_name: 'ERR_DUPLICATE_COMMIT_SEQ', requires_resync: 1, cancelled_requests: ['10'] },
          },
          resync('1', { structural_epoch: '2' }),
          {
            action: 'measure_req',
            request_id: '11',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '1',
            node_id: { index: 1, gen: 1 },
            expect: { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED },
          },
          {
            action: 'resize',
            old_resize_epoch: '1',
            new_resize_epoch: '2',
            expect: { status: 'resized', cancelled_requests: [], settle_required: true },
          },
          {
            action: 'apply_commit',
            structural_epoch: '2',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          {
            action: 'present_auth',
            structural_epoch: '1',
            resize_epoch: '2',
            commit_seq: '1',
            expect: { status: 'rejected', error_code: C.ERR_STALE_STRUCTURAL_EPOCH, error_name: 'ERR_STALE_STRUCTURAL_EPOCH' },
          },
          {
            action: 'present_auth',
            structural_epoch: '2',
            resize_epoch: '2',
            commit_seq: '1',
            ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED,
            expect: {
              status: 'authorized',
              presented_frames: [
                { structural_epoch: '1', resize_epoch: '1', commit_seq: '1' },
                { structural_epoch: '2', resize_epoch: '2', commit_seq: '1' },
              ],
            },
          },
        ],
      },
      {
        id: 'commit_rejection_rollback_and_resync_gate',
        description:
          'Commit with valid op 0 followed by invalid op 1 emits CTRL_COMMIT_REJECTED (requires_resync=1), preserves exact canonical tree hash AND allocator snapshot, rejects further incremental commits with ERR_RESYNC_REQUIRED, and recovers cleanly after resync.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: NULL_ID, child: { index: 1, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: { status: 'accepted', snapshot_label: 'baseline' },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [
              { opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
              { opcode: C.OP_INSERT_BEFORE, parent: { index: 99, gen: 1 }, child: { index: 2, gen: 1 }, before_sibling: NULL_ID },
            ],
            expect: {
              status: 'rejected',
              error_code: C.ERR_NODE_NOT_FOUND,
              error_name: 'ERR_NODE_NOT_FOUND',
              failed_op_index: 1,
              requires_resync: 1,
              tree_hash_equals: 'baseline',
              allocator_snapshot_equals: 'baseline',
            },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: {
              status: 'rejected',
              error_code: C.ERR_RESYNC_REQUIRED,
              error_name: 'ERR_RESYNC_REQUIRED',
              rejected_commit_seq: null,
              tree_hash_equals: 'baseline',
              allocator_snapshot_equals: 'baseline',
            },
          },
          resync('1', { structural_epoch: '2' }),
          {
            action: 'apply_commit',
            structural_epoch: '2',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
        ],
      },
      {
        id: 'multichunk_staging_mixed_chunk_count_wrong_root_and_close_discard',
        description:
          'All chunks decoded as full BRW1 binary frames: verifies staging isolation, duplicate chunk rejection, single-chunk replacement rejection (ERR_CHUNK_HEADER_MISMATCH + staging discard), wrong root_id chunk rejection (ERR_ROOT_MISMATCH + staging discard), and EV_CLOSE staging discard.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted', snapshot_label: 'pre_chunk' },
          },
          {
            action: 'stage_chunk',
            commit_seq: '2',
            chunk_index: 0,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '010200000001000000',
            expect: { status: 'staged', tree_hash_equals: 'pre_chunk', allocator_snapshot_equals: 'pre_chunk' },
          },
          {
            action: 'stage_chunk',
            commit_seq: '2',
            chunk_index: 0,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '010200000001000000',
            expect: {
              status: 'rejected',
              error_code: C.ERR_DUPLICATE_CHUNK,
              error_name: 'ERR_DUPLICATE_CHUNK',
              requires_resync: 1,
              staged_chunks_cleared: true,
              tree_hash_equals: 'pre_chunk',
              allocator_snapshot_equals: 'pre_chunk',
            },
          },
          resync('1', { structural_epoch: '2' }),
          ...rebuild(),
          {
            action: 'stage_chunk',
            structural_epoch: '2',
            commit_seq: '2',
            chunk_index: 0,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '010200000001000000',
            expect: { status: 'staged', snapshot_label: 'se2_pre' },
          },
          {
            action: 'apply_commit',
            structural_epoch: '2',
            commit_seq: '2',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: {
              status: 'rejected',
              error_code: C.ERR_CHUNK_HEADER_MISMATCH,
              error_name: 'ERR_CHUNK_HEADER_MISMATCH',
              requires_resync: 1,
              staged_chunks_cleared: true,
              tree_hash_equals: 'se2_pre',
              allocator_snapshot_equals: 'se2_pre',
            },
          },
          resync('2', { structural_epoch: '3' }),
          ...rebuild(),
          {
            action: 'stage_chunk',
            structural_epoch: '3',
            commit_seq: '2',
            chunk_index: 0,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '010200000001000000',
            expect: { status: 'staged', snapshot_label: 'se3_pre' },
          },
          {
            action: 'stage_chunk',
            root_id: 2,
            binding: attempt('2', '3'),
            structural_epoch: '3',
            commit_seq: '2',
            chunk_index: 1,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '01000000',
            expect: {
              status: 'rejected',
              error_code: C.ERR_ROOT_MISMATCH,
              error_name: 'ERR_ROOT_MISMATCH',
              requires_resync: 1,
              rejected_commit_seq: '2',
              staged_chunks_cleared: true,
              tree_hash_equals: 'se3_pre',
              allocator_snapshot_equals: 'se3_pre',
            },
          },
          resync('3', { structural_epoch: '4' }),
          {
            action: 'stage_chunk',
            structural_epoch: '4',
            commit_seq: '1',
            chunk_index: 0,
            chunk_count: 2,
            op_count: 1,
            payload_hex: '010200000001000000',
            expect: { status: 'staged' },
          },
          {
            action: 'close',
            expect: { status: 'closed', staged_chunks_cleared: true },
          },
        ],
      },
      {
        id: 'full_canonical_mutation_coverage_and_rollback',
        description:
          'Verifies same-parent OP_MOVE_BEFORE child ordering [3, 2], all 6 stateful opcodes (OP_SET_PROPS with U+FEFF, OP_SET_HIDDEN, OP_SET_EVENT_MASK, OP_SET_A11Y, OP_SET_EDIT_STATE, OP_EVENT_ACK) mutate canonical tree hash deterministically, and targeting a nonexistent node rolls back atomically.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: mutStep1Ops,
            expect: {
              status: 'accepted',
              expected_tree_hash: hashAfterCreate,
              node_children: { node_index: 1, child_indices: [2, 3] },
            },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: mutStep2Ops,
            expect: {
              status: 'accepted',
              expected_tree_hash: hashAfterSameParentMove,
              node_children: { node_index: 1, child_indices: [3, 2] },
            },
          },
          { action: 'dispatch', event: keyDown, expect: { status: 'delivered', ack_required: true } },
          {
            action: 'apply_commit',
            commit_seq: '3',
            ops: mutStep3Ops,
            expect: {
              status: 'accepted',
              expected_tree_hash: hashAfterAllOps,
              snapshot_label: 'after_all_ops',
              event_ack_count: 1,
            },
          },
          {
            action: 'apply_commit',
            commit_seq: '4',
            ops: [
              { opcode: C.OP_SET_HIDDEN, node_id: { index: 1, gen: 1 }, hidden: true },
              { opcode: C.OP_EVENT_ACK, node_id: { index: 99, gen: 1 }, event_seq: '102', event_bit: C.EVENT_MASK_KEY_DOWN, prevented: false },
            ],
            expect: {
              status: 'rejected',
              error_code: C.ERR_NODE_NOT_FOUND,
              error_name: 'ERR_NODE_NOT_FOUND',
              failed_op_index: 1,
              requires_resync: 1,
              tree_hash_equals: 'after_all_ops',
              allocator_snapshot_equals: 'after_all_ops',
              event_ack_count: 1,
            },
          },
          resync('1', { live_node_indices: [], event_ack_count: 0 }),
        ],
      },
      {
        id: 'event_epoch_reuse_and_ack_fence',
        description: 'A queued input, a decoded input and a buffered acknowledgment must not target the replacement TextArea after resync.',
        root_id: 1, root_incarnation: '1', structural_epoch: '1', resize_epoch: '1',
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: mountInput(C.NODE_KIND_INPUT), expect: { status: 'accepted' } },
          { action: 'dispatch', event: inputEvent, expect: { status: 'delivered', ack_required: true, pending_acks: 1 } },
          { action: 'capture', event: { ...inputEvent, event_seq: '9007199254740994' }, expect: { status: 'captured' } },
          { action: 'apply_commit', commit_seq: '1', ops: [],
            expect: { status: 'rejected', error_code: C.ERR_DUPLICATE_COMMIT_SEQ, pending_acks: 1 } },
          resync('1', { structural_epoch: '2', pending_acks: 0 }),
          { action: 'apply_commit', commit_seq: '1', ops: mountInput(C.NODE_KIND_TEXT_AREA),
            expect: { status: 'accepted', snapshot_label: 'reused' } },
          { action: 'dispatch_queued', expect: { ...refused, tree_hash_equals: 'reused' } },
          { action: 'dispatch', event: freshInput, expect: { ...refused, pending_acks: 0, tree_hash_equals: 'reused' } },
          present('1'),
          { action: 'dispatch_queued', expect: { status: 'rejected', error_code: C.ERR_STALE_STRUCTURAL_EPOCH,
            pending_acks: 0, tree_hash_equals: 'reused' } },
          { action: 'dispatch_dequeued', expect: { status: 'rejected', error_code: C.ERR_STALE_STRUCTURAL_EPOCH,
            pending_acks: 0, tree_hash_equals: 'reused' } },
          { action: 'dispatch', event: freshInput, expect: { status: 'delivered', ack_required: true, pending_acks: 1 } },
          { action: 'apply_commit', commit_seq: '2', ops: [{ ...oldAck, event_seq: freshInput.event_seq }, oldAck],
            expect: { status: 'rejected', error_code: C.ERR_UNMATCHED_EVENT_ACK, failed_op_index: 1,
              event_ack_count: 0, pending_acks: 1, tree_hash_equals: 'reused', allocator_snapshot_equals: 'reused' } },
        ],
      },
      {
        id: 'outstanding_measure_ids_are_unique',
        description: 'A duplicate cannot replace or complete another waiter. Stale epochs close first. Completed and cancelled IDs become available again.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          bind('1'),
          bind('2'),
          { ...measure('7', '1'), expect: { status: 'pending', waiting_for_commit: true } },
          { ...measure('7', '2'), expect: duplicateMeasure },
          { ...measure('8', '2'), expect: { status: 'pending', waiting_for_commit: true } },
          { action: 'apply_commit', commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW }],
            expect: { status: 'accepted', resolved_measures: [{ request_id: '7', measure_status: C.MEASURE_STATUS_OK }] } },
          { ...measure('8', '1'), expect: duplicateMeasure },
          { ...measure('8', '1'), defer_until_resize: true, expect: duplicateMeasure },
          { ...measure('8', '1'), resize_epoch: '2', expect: { status: 'replied', measure_status: C.MEASURE_STATUS_CLOSED, settle_required: false } },
          { ...measure('7', '1'), expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK } },
          { action: 'apply_commit', commit_seq: '2', ops: [],
            expect: { status: 'accepted', resolved_measures: [{ request_id: '8', measure_status: C.MEASURE_STATUS_OK }] } },
          bind('3'),
          { ...measure('7', '3'), expect: { status: 'pending', waiting_for_commit: true } },
          { action: 'resize', old_resize_epoch: '1', new_resize_epoch: '2',
            expect: { status: 'resized', cancelled_requests: ['7'], settle_required: true } },
          { ...measure('7', '2'), resize_epoch: '2', expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK } },
        ],
      },
      {
        id: 'future_commit_measure_waits_for_apply',
        description:
          'For future commit 2, CTRL_PRESENT_AUTH returns ERR_COMMIT_NOT_APPLIED while CTRL_MEASURE_REQ stays pending and resolves when commit 2 applies: MEASURE_STATUS_OK for a node it created, MEASURE_STATUS_INVALID_NODE for one it did not.',
        root_id: 1,
        root_incarnation: '1',
        structural_epoch: '1',
        resize_epoch: '1',
        steps: [
          {
            action: 'apply_commit',
            commit_seq: '1',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 1, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: { status: 'accepted' },
          },
          bind('2'),
          {
            action: 'measure_req',
            request_id: '50',
            structural_epoch: '1',
            resize_epoch: '1',
            commit_seq: '2',
            node_id: { index: 2, gen: 1 },
            expect: { status: 'pending', waiting_for_commit: true },
          },
          { ...measure('51', '2'), node_id: { index: 3, gen: 1 }, expect: { status: 'pending', waiting_for_commit: true } },
          {
            action: 'present_auth',
            resize_epoch: '1',
            commit_seq: '2',
            expect: { status: 'rejected', error_code: C.ERR_COMMIT_NOT_APPLIED, presented_frames: [] },
          },
          {
            action: 'apply_commit',
            commit_seq: '2',
            ops: [{ opcode: C.OP_CREATE_NODE, node_id: { index: 2, gen: 1 }, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 }],
            expect: {
              status: 'accepted',
              resolved_measures: [
                { request_id: '50', measure_status: C.MEASURE_STATUS_OK },
                { request_id: '51', measure_status: C.MEASURE_STATUS_INVALID_NODE },
              ],
            },
          },
        ],
      },
      {
        id: 'measure_after_failed_commit_closes',
        description: 'Commit 2 fails before its waiter arrives. Measures for it, or for the commit still on screen, close instead of waiting.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { action: 'apply_commit', commit_seq: '2', ops: create(1), expect: rejectedAs('2', 'ERR_NODE_ALREADY_EXISTS') },
          { ...measure('20', '2'), expect: { ...closed, pending_measures: [] } },
          { ...measure('21', '1'), expect: { ...closed, pending_measures: [] } },
        ],
      },
      {
        id: 'transport_abort_closes_waiters_once',
        description: 'An abort rejects its bound sequence and closes both a waiter for that commit and a layout already in progress. Late layout results, repeated aborts and resync do nothing more.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted', snapshot_label: 'applied' } },
          bind('2'),
          { ...measure('30', '2'), expect: waiting },
          { ...measure('31', '1'), defer_until_resize: true, expect: { status: 'pending', pending_measures: ['30', '31'] } },
          { ...chunk(0, { commit_seq: '2' }), expect: { status: 'staged' } },
          { action: 'transport_abort', binding: attempt('2'),
            expect: { ...rejectedAs('2', 'ERR_TRUNCATED', ['30', '31']), staged_chunks_cleared: true, pending_measures: [],
              tree_hash_equals: 'applied', allocator_snapshot_equals: 'applied' } },
          { action: 'dequeue_measure', request_id: '31', expect: { status: 'ignored' } },
          { action: 'transport_abort', binding: attempt('2'), expect: { status: 'ignored' } },
          resync('1'),
        ],
      },
      {
        id: 'late_abort_after_apply_is_ignored',
        description: 'An abort for an already applied commit changes neither tree, allocator nor pending measures. The next commit applies.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted', snapshot_label: 'applied' } },
          { ...measure('40', '1'), defer_until_resize: true, expect: { status: 'pending' } },
          { action: 'transport_abort', binding: attempt('1'),
            expect: { status: 'ignored', pending_measures: ['40'], tree_hash_equals: 'applied', allocator_snapshot_equals: 'applied' } },
          { action: 'dequeue_measure', request_id: '40', expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK } },
          { action: 'apply_commit', commit_seq: '2', ops: create(2), expect: { status: 'accepted', live_node_indices: [1, 2] } },
        ],
      },
      {
        id: 'stale_attempts_preserve_staging',
        description: 'Settled, old-epoch, old-mount, other-root and never-bound attempts fail locally while another commit is staged. Its last chunk still applies.',
        ...baseTrace,
        steps: [
          bind('1'),
          { action: 'transport_abort', binding: attempt('1'), expect: rejectedAs('1', 'ERR_TRUNCATED') },
          resync('1'),
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { ...chunk(0, { commit_seq: '2' }), expect: { status: 'staged', snapshot_label: 'staged' } },
          ...[
            [attempt('1', '2'), 'ERR_DUPLICATE_COMMIT_SEQ'],
            [attempt('2', '1'), 'ERR_STALE_STRUCTURAL_EPOCH'],
            [attempt('2', '2', '9'), 'ERR_STALE_INCARNATION'],
            [{ ...attempt('2', '2'), root_id: 2 }, 'ERR_ROOT_MISMATCH'],
            [attempt('3', '2'), 'ERR_COMMIT_SEQ_GAP'],
          ].flatMap(([binding, name]) => [
            // Bytes that would otherwise match the staged commit give a stale attempt no authority.
            { ...chunk(1, { commit_seq: '2', binding }), expect: { ...failedLocally, error_code: C[name], error_name: name } },
            { action: 'deliver_bytes', frame_hex: '425257', binding, expect: { ...failedLocally, error_code: C[name] } },
            { action: 'transport_abort', binding, expect: { status: 'ignored', tree_hash_equals: 'staged', allocator_snapshot_equals: 'staged' } },
          ]),
          { ...chunk(1, { commit_seq: '2', binding: attempt('2', '2') }), expect: { status: 'accepted', live_node_indices: [1, 2] } },
        ],
      },
      {
        id: 'measure_beyond_last_bound_commit_closes',
        description: 'A measure waits only for a commit that was submitted. Once commit 2 is bound a measure for it can wait, but one for commit 3 closes.',
        ...baseTrace,
        steps: [
          { ...measure('60', '1'), expect: { ...closed, pending_measures: [] } },
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { ...measure('61', '2'), expect: { ...closed, pending_measures: [] } },
          bind('2'),
          { ...measure('62', '2'), expect: waiting },
          { ...measure('62', '3'), expect: duplicateMeasure },
          { ...measure('63', '3'), expect: { ...closed, pending_measures: ['62'] } },
          { action: 'apply_commit', commit_seq: '2', ops: [],
            expect: { status: 'accepted', resolved_measures: [{ request_id: '62', measure_status: C.MEASURE_STATUS_OK }] } },
        ],
      },
      {
        id: 'first_rejection_ends_the_epoch',
        description: 'The first rejection closes every waiter, including one for a later commit. Attempts already bound or bound later in that epoch then fail locally, and a repeated resync does nothing. Once a newer epoch has failed too, an attempt or a presentation that names the old one needs the resync first.',
        ...baseTrace,
        steps: [
          bind('1'),
          bind('2'),
          { ...measure('70', '1'), expect: waiting },
          { ...measure('71', '2'), expect: waiting },
          { action: 'transport_abort', binding: attempt('1'), expect: rejectedAs('1', 'ERR_TRUNCATED', ['70', '71']) },
          { action: 'apply_commit', binding: attempt('2'), commit_seq: '2', ops: [],
            expect: { ...failedLocally, error_code: C.ERR_RESYNC_REQUIRED } },
          { action: 'transport_abort', binding: attempt('2'), expect: { status: 'ignored' } },
          { action: 'bind_commit', binding: attempt('3'), expect: { ...failedLocally, error_code: C.ERR_RESYNC_REQUIRED } },
          { ...measure('72', '2'), expect: { ...closed, pending_measures: [] } },
          resync('1'),
          { ...resync('1'), expect: ignored },
          { action: 'apply_commit', commit_seq: '1', ops: [], expect: { status: 'accepted' } },
          settled('1', '1'),
          { ...bind('2'), expect: { ...failedLocally, error_code: C.ERR_STALE_STRUCTURAL_EPOCH } },
          unreadable('2'),
          { ...bind('2'), expect: { ...failedLocally, error_code: C.ERR_RESYNC_REQUIRED } },
          { action: 'apply_commit', binding: attempt('2'), commit_seq: '2', ops: [],
            expect: { ...failedLocally, error_code: C.ERR_RESYNC_REQUIRED } },
          { ...present('1'), structural_epoch: '1', expect: refused },
        ],
      },
      {
        id: 'binding_owns_failure_whatever_the_bytes_say',
        description: 'A current attempt rejects its own bound sequence when its frame has no readable header, repeats an older sequence, or names another root, mount or epoch.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { action: 'deliver_bytes', frame_hex: '425257', expect: rejectedAs('2', 'ERR_TRUNCATED') },
          resync('1'),
          ...rebuild(create(1)),
          { action: 'apply_commit', commit_seq: '1', ops: [], expect: rejectedAs('2', 'ERR_DUPLICATE_COMMIT_SEQ') },
          resync('2'),
          ...rebuild(),
          { action: 'apply_commit', root_id: 2, commit_seq: '7', ops: [], expect: rejectedAs('2', 'ERR_ROOT_MISMATCH') },
          resync('3'),
          ...rebuild(),
          { action: 'apply_commit', root_incarnation: '9', commit_seq: '7', ops: [], expect: rejectedAs('2', 'ERR_STALE_INCARNATION') },
          resync('4'),
          ...rebuild(),
          bind('2', '5'),
          { ...measure('80', '2'), structural_epoch: '5', expect: waiting },
          { action: 'apply_commit', structural_epoch: '4', commit_seq: '7', ops: [],
            expect: rejectedAs('2', 'ERR_STALE_STRUCTURAL_EPOCH', ['80']) },
        ],
      },
      {
        id: 'sequences_are_bound_once_in_order',
        description: 'A sequence cannot be bound twice or before the one ahead of it. A resync starts again at 1, and a measure for a sequence of the old epoch no longer waits.',
        ...baseTrace,
        steps: [
          { ...bind('2'), expect: { ...failedLocally, error_code: C.ERR_COMMIT_SEQ_GAP } },
          bind('1'),
          { ...bind('1'), expect: { ...failedLocally, error_code: C.ERR_DUPLICATE_COMMIT_SEQ } },
          { ...bind('3'), expect: { ...failedLocally, error_code: C.ERR_COMMIT_SEQ_GAP } },
          bind('2'),
          { action: 'transport_abort', binding: attempt('1'), expect: rejectedAs('1', 'ERR_TRUNCATED') },
          resync('1'),
          { ...measure('90', '1'), structural_epoch: '2', expect: { ...closed, pending_measures: [] } },
          { ...bind('2', '2'), expect: { ...failedLocally, error_code: C.ERR_COMMIT_SEQ_GAP } },
          bind('1', '2'),
          { ...measure('90', '1'), structural_epoch: '2', expect: waiting },
          { action: 'dequeue_measure', request_id: '90', expect: { ...waiting, pending_measures: ['90'] } },
          { action: 'apply_commit', commit_seq: '1', ops: create(1),
            expect: { status: 'accepted', resolved_measures: [{ request_id: '90', measure_status: C.MEASURE_STATUS_OK }] } },
        ],
      },
      {
        id: 'bytes_of_one_attempt_cannot_settle_another',
        description: 'With commits 1 and 2 bound, attempt 2 is rejected if its bytes belong to commit 1, whether they finish its staged chunks or hold the whole commit.',
        ...baseTrace,
        steps: [
          bind('1'),
          bind('2'),
          { ...chunk(0, { commit_seq: '1', binding: attempt('1') }), expect: { status: 'staged' } },
          { ...chunk(1, { commit_seq: '1', binding: attempt('2') }),
            expect: { ...rejectedAs('2', 'ERR_CHUNK_HEADER_MISMATCH'), staged_chunks_cleared: true, live_node_indices: [] } },
          resync('1'),
          ...rebuild(),
          bind('2', '2'),
          bind('3', '2'),
          { action: 'apply_commit', binding: attempt('3', '2'), commit_seq: '2', ops: create(1),
            expect: { ...rejectedAs('3', 'ERR_COMMIT_SEQ_GAP'), live_node_indices: [] } },
          resync('2'),
          ...rebuild(),
          bind('2', '3'),
          bind('3', '3'),
          { action: 'apply_commit', binding: attempt('3', '3'), commit_seq: '3', ops: create(1),
            expect: { ...rejectedAs('3', 'ERR_COMMIT_SEQ_GAP'), live_node_indices: [] } },
        ],
      },
      {
        id: 'a_bad_chunk_rejects_the_bound_sequence',
        description: 'Whatever is wrong with a chunk, its attempt is rejected, a waiting measure closes and nothing stays staged. The chunks name commit 7, but the rejection names the bound commit 2. A bad operation is named by its index.',
        ...baseTrace,
        steps: [
          [[{ action: 'deliver_bytes', frame_hex: bytesToHex(badSecondOpFrame) }], 'ERR_UNKNOWN_OPCODE', 1],
          [[{ ...chunk(0), op_count: 2 }, { ...chunk(1), op_count: 2, payload_hex: BAD_SECOND_OP.slice(18) }], 'ERR_UNKNOWN_OPCODE', 1],
          [[{ ...chunk(1) }], 'ERR_CHUNK_OUT_OF_ORDER'],
          [[{ ...chunk(0) }, { ...chunk(0) }], 'ERR_DUPLICATE_CHUNK'],
          [[{ ...chunk(0), chunk_count: 3 }, { ...chunk(2), chunk_count: 3 }], 'ERR_CHUNK_OUT_OF_ORDER'],
          [[{ ...chunk(0), chunk_count: 3 }, { ...chunk(1), chunk_count: 3 }, { ...chunk(1), chunk_count: 3 }], 'ERR_DUPLICATE_CHUNK'],
          [[{ ...chunk(0) }, { ...chunk(1), chunk_count: 3 }], 'ERR_CHUNK_HEADER_MISMATCH'],
          [[{ ...chunk(0) }, { ...chunk(1), op_count: 2 }], 'ERR_CHUNK_HEADER_MISMATCH'],
          [[{ ...chunk(0) }, { ...chunk(1), commit_seq: '2' }], 'ERR_CHUNK_HEADER_MISMATCH'],
        ].flatMap(([chunks, name, failed_op_index = C.NO_OP_INDEX], i) => {
          const epoch = String(i + 1);
          const binding = attempt('2', epoch);
          return [
            accept('1'),
            settled('1', '1'), // The case before this one measured.
            bind('2', epoch),
            { ...measure('100', '2'), expect: waiting },
            ...chunks.map((sent, n) => ({ action: 'stage_chunk', binding, ...(sent.frame_hex ? {} : { commit_seq: '7' }), ...sent,
              expect: n < chunks.length - 1 ? { status: 'staged', chunk: [n, sent.chunk_count], pending_measures: ['100'] }
                : { ...rejectedAs('2', name, ['100']), failed_op_index, staged_chunks_cleared: true, live_node_indices: [] } })),
            resync(epoch),
          ];
        }),
      },
      {
        id: 'only_the_live_root_can_bind_or_measure',
        description: 'A binding for another root, mount or epoch fails locally and reserves nothing, so a measure for that commit closes. Measures from another root, mount or epoch close too, as do all of them after the root closes.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          ...[
            [{ ...attempt('2'), root_id: 2 }, 'ERR_ROOT_MISMATCH'],
            [attempt('2', '1', '9'), 'ERR_STALE_INCARNATION'],
            [attempt('2', '2'), 'ERR_STALE_STRUCTURAL_EPOCH'],
          ].flatMap(([{ commit_seq, ...from }, name]) => [
            { action: 'bind_commit', binding: { ...from, commit_seq }, expect: { ...failedLocally, error_code: C[name], error_name: name } },
            { ...measure('110', '2'), expect: { ...closed, pending_measures: [] } },
            { ...measure('110', '1'), ...from, expect: closed },
          ]),
          { ...measure('110', '1'), expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK } },
          { ...measure('110', '1'), node_id: { index: 1, gen: 2 }, expect: { status: 'replied', measure_status: C.MEASURE_STATUS_INVALID_NODE } },
          bind('2'),
          { ...measure('111', '2'), expect: waiting },
          { ...measure('112', '1'), defer_until_resize: true, expect: { status: 'pending' } },
          { ...measure('113', '1'), defer_until_resize: true, expect: { status: 'pending' } },
          { action: 'apply_commit', commit_seq: '2', ops: [{ opcode: C.OP_DELETE_SUBTREE, node_id: { index: 1, gen: 1 } }],
            expect: { status: 'accepted', resolved_measures: [{ request_id: '111', measure_status: C.MEASURE_STATUS_INVALID_NODE }],
              pending_measures: ['112', '113'] } },
          { action: 'dequeue_measure', request_id: '112', expect: { status: 'replied', measure_status: C.MEASURE_STATUS_INVALID_NODE } },
          { action: 'close', expect: { status: 'closed', cancelled_requests: ['113'], pending_measures: [] } },
          { ...measure('110', '1'), expect: closed },
        ],
      },
      {
        id: 'closed_root_takes_no_attempts',
        description: 'After the root closes, binding, delivering and aborting all fail locally, even for a sequence bound before.',
        ...baseTrace,
        steps: [
          bind('1'),
          { action: 'close', expect: { status: 'closed', cancelled_requests: [] } },
          { ...bind('2'), expect: { ...failedLocally, error_code: C.ERR_ROOT_CLOSED } },
          { action: 'apply_commit', binding: attempt('1'), commit_seq: '1', ops: create(1),
            expect: { ...failedLocally, error_code: C.ERR_ROOT_CLOSED, live_node_indices: [] } },
          { action: 'transport_abort', binding: attempt('1'), expect: { status: 'ignored' } },
        ],
      },
      {
        id: 'resync_works_once_and_only_when_needed',
        description: 'A resync does nothing on a healthy root, for another root, mount or epoch, or when repeated. A late one leaves the rebuilt tree alone.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted', snapshot_label: 'healthy' } },
          { ...resync('1'), expect: { ...ignored, tree_hash_equals: 'healthy', allocator_snapshot_equals: 'healthy' } },
          { action: 'deliver_bytes', frame_hex: '425257', expect: { ...rejectedAs('2', 'ERR_TRUNCATED'), root_closed: false } },
          ...[{ root_id: 2 }, { root_incarnation: '2' }, { structural_epoch: '2' }].map((other) => ({
            ...resync('1'), target: { ...resync('1').target, ...other },
            expect: { ...ignored, tree_hash_equals: 'healthy', allocator_snapshot_equals: 'healthy' } })),
          resync('1', { structural_epoch: '2', live_node_indices: [] }),
          { ...resync('1'), expect: ignored },
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted', snapshot_label: 'rebuilt' } },
          ...['1', '2'].map((epoch) => ({ ...resync(epoch),
            expect: { ...ignored, tree_hash_equals: 'rebuilt', allocator_snapshot_equals: 'rebuilt' } })),
          present('1'),
          { ...resync('1'), expect: { ...ignored, tree_hash_equals: 'rebuilt', allocator_snapshot_equals: 'rebuilt' } },
          { action: 'apply_commit', commit_seq: '2', ops: create(2), expect: { status: 'accepted', live_node_indices: [1, 2] } },
        ],
      },
      {
        id: 'tree_events_wait_for_the_first_new_frame',
        description: 'A fresh mount takes events before its first frame. After a rejection they are refused until the rebuilt tree is presented, while resizes still work. Refused events do not advance the sequence, which continues across the resync.',
        ...baseTrace,
        steps: [
          keyEvent('5', '1', { status: 'delivered' }),
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          present('1'),
          { action: 'deliver_bytes', frame_hex: '425257', expect: rejectedAs('2', 'ERR_TRUNCATED') },
          keyEvent('6', '1', refused),
          { action: 'resize', old_resize_epoch: '1', new_resize_epoch: '2', expect: { status: 'resized' } },
          resync('1'),
          keyEvent('6', '2', refused),
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          keyEvent('6', '2', refused),
          { action: 'resize', old_resize_epoch: '2', new_resize_epoch: '3', expect: { status: 'resized' } },
          present('1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }, { resize_epoch: '4' }),
          keyEvent('6', '2', refused),
          present('1', {}, { resize_epoch: '3' }),
          keyEvent('5', '2', { status: 'rejected', error_code: C.ERR_STALE_EVENT }),
          keyEvent('6', '2', { status: 'delivered' }),
        ],
      },
      {
        id: 'failed_rebuild_closes_the_root',
        description: 'The first rejection of a fresh mount starts a recovery. After the first new frame, so does another. A rejection before that frame reports its own error, closes the waiting measure and closes the root.',
        ...baseTrace,
        steps: [
          { action: 'deliver_bytes', frame_hex: '425257', expect: { ...rejectedAs('1', 'ERR_TRUNCATED'), root_closed: false } },
          resync('1'),
          ...rebuild(create(1)),
          { action: 'apply_commit', commit_seq: '2', ops: create(1),
            expect: { ...rejectedAs('2', 'ERR_NODE_ALREADY_EXISTS'), root_closed: false } },
          resync('2'),
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { action: 'bind_commit', binding: attempt('2', '3'), expect: { status: 'bound' } },
          { ...measure('80', '2'), expect: waiting },
          { action: 'apply_commit', commit_seq: '2', ops: create(1),
            expect: { ...rejectedAs('2', 'ERR_NODE_ALREADY_EXISTS', ['80']), root_closed: true, live_node_indices: [] } },
          { ...resync('3'), expect: ignored },
          { action: 'bind_commit', binding: attempt('3', '3'), expect: { ...failedLocally, error_code: C.ERR_ROOT_CLOSED } },
          { action: 'close', expect: { status: 'rejected', error_code: C.ERR_ROOT_CLOSED } },
        ],
      },
      {
        id: 'empty_tree_rebuild_presents',
        description: 'A rebuild cannot present before its first commit. One empty commit is enough, even after a resize closed a measure that no node can now answer. A refused presentation does not end the rebuild.',
        ...baseTrace,
        steps: [
          { action: 'apply_commit', commit_seq: '1', ops: create(1), expect: { status: 'accepted' } },
          { ...measure('90', '1'), defer_until_resize: true, expect: { status: 'pending' } },
          { action: 'resize', old_resize_epoch: '1', new_resize_epoch: '2',
            expect: { status: 'resized', cancelled_requests: ['90'], settle_required: true } },
          { action: 'deliver_bytes', frame_hex: '425257', expect: rejectedAs('2', 'ERR_TRUNCATED') },
          resync('1'),
          present('1', { status: 'rejected', error_code: C.ERR_COMMIT_NOT_APPLIED, presented_frames: [] }, { resize_epoch: '2' }),
          { action: 'apply_commit', commit_seq: '1', ops: [], expect: { status: 'accepted' } },
          present('1', suppressed, { resize_epoch: '2' }),
          keyEvent('1', '2', { status: 'rejected', error_code: C.ERR_RESYNC_REQUIRED }),
          settled('1', '2'),
          keyEvent('1', '2', { status: 'delivered', live_node_indices: [],
            presented_frames: [{ structural_epoch: '2', resize_epoch: '2', commit_seq: '1' }] }),
        ],
      },
      {
        id: 'exhausted_structural_epoch_closes_the_root',
        description: 'The last structural epoch works until it fails. A resync that names the wrong root still does nothing. The right one closes the root.',
        ...baseTrace,
        structural_epoch: LAST_U64,
        steps: [
          ...rebuild(create(1)),
          { action: 'deliver_bytes', frame_hex: '425257', expect: { ...rejectedAs('2', 'ERR_TRUNCATED'), root_closed: false } },
          { ...resync(LAST_U64), target: { ...resync(LAST_U64).target, root_id: 2 }, expect: ignored },
          { ...resync(LAST_U64), expect: { ...exhausted, live_node_indices: [] } },
          { ...resync(LAST_U64), expect: ignored },
        ],
      },
      {
        id: 'rebuild_presents_after_its_measured_node_is_deleted',
        description: 'A resize during a rebuild closes a waiting measure, and the next commit deletes the measured node. The rebuilt tree can still be presented, with no further measure.',
        ...baseTrace,
        steps: [
          unreadable('1'),
          resync('1'),
          accept('1', create(1)),
          { ...measure('100', '1'), defer_until_resize: true, expect: { status: 'pending' } },
          size(900000, 'resized'),
          { action: 'dequeue_measure', request_id: '100', expect: { status: 'ignored', pending_measures: [], settle_required: true } },
          readResize('2', 900000),
          accept('2', remove(1), { live_node_indices: [] }),
          settled('2', '2', { presented_frames: [{ structural_epoch: '2', resize_epoch: '2', commit_seq: '2' }], settle_required: false }),
        ],
      },
      {
        id: 'measured_root_settles_after_a_resync',
        description: 'A first measure that closes still marks the root as measured. The resync then keeps the rebuilt tree off screen until its components have settled. A measure or an unrelated commit does not end that.',
        ...baseTrace,
        steps: [
          accept('1', create(1), { measured: false }),
          unreadable('2'),
          { ...measure('110', '1'), expect: { ...closed, measured: true, settle_required: false } },
          resync('1', { measured: true, settle_required: true }),
          accept('1', create(1)),
          present('1', suppressed),
          measured('111', '1'),
          accept('2', create(2)),
          present('2', suppressed),
          settled('2', '1', { settle_required: false }),
          accept('3', create(3)),
          present('3'),
        ],
      },
      {
        id: 'measure_at_an_old_size_must_settle',
        description: 'A measure that still names the old resize epoch closes and makes the root settle, even if it is the first. Once the current epochs are on screen, a late one changes nothing.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          { ...measure('120', '1'), structural_epoch: '9', expect: { ...closed, measured: true, settle_required: false } },
          { ...measure('121', '1'), expect: { ...closed, settle_required: true } },
          readResize('2', 900000),
          present('1', suppressed, { resize_epoch: '2' }),
          settled('1', '2'),
          { ...measure('122', '1'), expect: { ...closed, settle_required: false } },
          accept('2', create(2)),
          present('2', {}, { resize_epoch: '2' }),
        ],
      },
      {
        id: 'showing_a_hidden_node_must_settle',
        description: 'On a root that has measured, a commit that shows a hidden node must settle. Hiding a node, or showing one that is already visible, does not. A root that never measured needs nothing.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          accept('2', hide(1, true)),
          accept('3', hide(1, false), { settle_required: false }),
          measured('130', '3'),
          accept('4', hide(1, true), { settle_required: false }),
          present('4'),
          accept('5', hide(1, false), { settle_required: true }),
          present('5', suppressed),
          settled('5', '1'),
          accept('6', hide(1, false), { settle_required: false }),
          present('6'),
        ],
      },
      {
        id: 'resize_with_nothing_left_to_measure_presents',
        description: 'The last measured node is gone, but the root stays marked as measured. A resize that changes nothing can still be presented.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          measured('140', '1'),
          accept('2', remove(1)),
          present('2'),
          size(900000, 'resized'),
          readResize('2', 900000),
          present('2', { ...suppressed, measured: true }, { resize_epoch: '2' }),
          settled('2', '2'),
        ],
      },
      {
        id: 'unread_resize_takes_the_newest_size',
        description: 'Until JavaScript reads a resize event, a newer size replaces the one inside it at the same epoch. This also holds on a root that must settle. After the read, a root with nothing to settle takes the next size at once.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          size(800000, 'replaced'),
          { ...measure('150', '1'), expect: { ...closed, settle_required: true } },
          { ...size(700000, 'replaced'), expect: { status: 'replaced', resize_epochs: ['2'] } },
          readResize('2', 700000),
          nothingToRead,
          settled('1', '2', { then: null }),
          accept('2', remove(1)),
          present('2', {}, { resize_epoch: '2' }),
          size(600000, 'resized'),
          readResize('3', 600000),
        ],
      },
      {
        id: 'settling_root_holds_only_the_latest_size',
        description: 'A size that arrives after the event was read, while the root must settle, is held. Only the latest is kept. A refused presentation does not release it. The next frame does.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          measured('160', '1'),
          settled('1', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          size(800000, 'held'),
          size(700000, 'held'),
          present('1', { ...suppressed, then: null, resize_epochs: ['2'] }, { resize_epoch: '2' }),
          measured('161', '1', { resize_epoch: '2' }),
          accept('2', create(2), { then: null }),
          settled('2', '2', { size: traceSize(900000), then: 'resized', resize_epochs: ['3'], settle_required: true }),
          readResize('3', 700000),
          settled('2', '3', { size: traceSize(700000), then: null }),
          nothingToRead,
        ],
      },
      {
        id: 'rejection_releases_a_held_size_and_a_failed_rebuild_drops_it',
        description: 'A rejection releases the held size at once, and the root then takes another one before its resync. A size held during the rebuild is dropped when that rebuild fails, together with the root.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          measured('170', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          size(800000, 'held'),
          unreadable('2', { then: 'resized', resize_epochs: ['3'] }),
          readResize('3', 800000),
          size(750000, 'resized'),
          readResize('4', 750000),
          resync('1', { then: null, settle_required: true }),
          size(720000, 'held'),
          accept('1', create(1)),
          size(700000, 'held'),
          unreadable('2', { root_closed: true, then: null, resize_epochs: ['4'] }),
          nothingToRead,
          size(600000, 'ignored'),
        ],
      },
      {
        id: 'close_discards_held_and_unread_sizes',
        description: 'Closing a root drops its held size and its unread event. The other root is unaffected.',
        ...baseTrace,
        roots: [1, 2],
        steps: [
          accept('1', create(1)),
          measured('180', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          size(800000, 'held'),
          size(900000, 'resized', second),
          { action: 'close', expect: { status: 'closed', then: null, resize_epochs: ['2', '2'] } },
          nothingToRead,
          readResize('2', 900000, second),
          size(800000, 'resized', second),
          { action: 'close', ...second, expect: { status: 'closed' } },
          { ...nothingToRead, ...second },
        ],
      },
      {
        id: 'font_waits_until_every_root_can_take_it',
        description: 'One root must settle, so a new font and every new size wait. Its frame then lets the font change, and both roots get a new resize epoch in the same step. JavaScript reads the font notice before either resize event, whichever root it reads first.',
        ...baseTrace,
        roots: [1, 2],
        steps: [
          accept('1', create(1)),
          accept('1', create(1), {}, second),
          measured('190', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          font(1000, 'held', { font_epoch: '1' }),
          size(800000, 'held', second),
          size(700000, 'held', second),
          present('1', { then: null }, second),
          settled('1', '2', { then: 'font_changed', font_epoch: '2', resize_epochs: ['3', '2'], settle_required: true }),
          settled('1', '2', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }),
          readFont('2', 1000, second),
          readResize('2', 700000, second),
          readResize('3', 900000),
          present('1', {}, { resize_epoch: '2', ...second }),
          settled('1', '3'),
        ],
      },
      {
        id: 'font_waits_for_unread_events_and_measures',
        description: 'A font waits for an unread resize event, which still takes newer sizes, and for a measure in progress, which finishes with the old font. A newer font replaces the waiting one.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          font(1000, 'held'),
          size(800000, 'replaced'),
          { ...readResize('2', 800000), expect: { ...readResize('2', 800000).expect, then: 'font_changed', font_epoch: '2' } },
          font(1500, 'held'),
          readFont('2', 1000),
          readResize('3', 800000),
          readFont('3', 1500),
          readResize('4', 800000),
          { ...measure('200', '1'), resize_epoch: '4', defer_until_resize: true, expect: { status: 'pending' } },
          font(2000, 'held'),
          font(2500, 'held'),
          size(700000, 'held'),
          { action: 'dequeue_measure', request_id: '200', expect: { status: 'replied', measure_status: C.MEASURE_STATUS_OK,
            then: 'font_changed', font_epoch: '4', resize_epochs: ['5'], settle_required: true } },
          readFont('4', 2500),
          readResize('5', 700000),
          settled('1', '5'),
        ],
      },
      {
        id: 'font_does_not_wait_for_a_failed_root',
        description: 'A root that needs a resync can take a new font, and its rebuild then measures with it. A failed rebuild and a close also end the wait.',
        ...baseTrace,
        roots: [1, 2],
        steps: [
          accept('1', create(1)),
          accept('1', create(1), {}, second),
          measured('210', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          font(1000, 'held'),
          size(800000, 'held'),
          unreadable('2', { then: 'font_changed', resize_epochs: ['3', '2'] }),
          readFont('2', 1000),
          readResize('3', 800000),
          readResize('2', 1000000, second),
          resync('1', { then: null, settle_required: true }),
          font(1500, 'held'),
          unreadable('1', { root_closed: true, then: 'font_changed', font_epoch: '3', resize_epochs: ['3', '3'] }),
          readFont('3', 1500, second),
          readResize('3', 1000000, second),
          measured('211', '1', { ...second, resize_epoch: '2', expect: { ...closed, settle_required: true } }),
          font(2000, 'held'),
          { action: 'close', ...second, expect: { status: 'closed', then: 'font_changed', font_epoch: '4' } },
          font(2500, 'held'),
          { ...readFont('4', 2000), expect: { ...readFont('4', 2000).expect, then: 'font_changed', font_epoch: '5' } },
          readFont('5', 2500),
        ],
      },
      {
        id: 'font_needs_each_root_ready_once_not_together',
        description: 'Two roots unsettle in turn, so they are never both settled. The font still changes once each has been able to take it, even if a newer font arrives in between. The root that is unsettled at that point loses its queued presentation, then measures and presents again.',
        ...baseTrace,
        roots: [1, 2],
        steps: [
          ...[{}, second].flatMap((on) => [
            accept('1', create(1), {}, on), measured('220', '1', on), accept('2', hide(1, true), {}, on), present('2', {}, on),
          ]),
          accept('3', hide(1, false), { settle_required: true }, second),
          font(1000, 'held'),
          accept('3', hide(1, false), { then: null, settle_required: true }),
          font(1500, 'held'),
          settled('3', '1', { then: 'font_changed', font_epoch: '2', resize_epochs: ['2', '2'] }, second),
          settled('3', '1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }),
          readFont('2', 1500),
          readResize('2', 1000000),
          measured('221', '3', { resize_epoch: '2' }),
          settled('3', '2'),
        ],
      },
      {
        id: 'root_mounted_while_a_font_waits',
        description: 'A root mounted during the wait uses the old font at first and can take the new one at once. It gets a resize event with the others.',
        ...baseTrace,
        roots: [1, 2],
        steps: [
          accept('1', create(1)),
          measured('230', '1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          font(1000, 'held'),
          { action: 'close', ...second, expect: { status: 'closed', then: null } },
          { action: 'remount', root_incarnation: '2', ...second, expect: { status: 'remounted', then: null } },
          settled('1', '2', { then: 'font_changed', resize_epochs: ['3', '2'] }),
          readFont('2', 1000, second),
          { ...second, action: 'read', expect: { status: 'read', message: { root_incarnation: '2', new_resize_epoch: '2' } } },
        ],
      },
      {
        id: 'unmeasured_root_draws_through_a_drag',
        description: 'A size arrives before every request, but nothing in this root depends on it, so each request draws the current size. The frame counts for the epoch the request names. An epoch that does not exist yet, or a repeated request, is refused.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          present('1'),
          size(900000, 'resized'),
          readResize('2', 900000),
          size(800000, 'resized'),
          present('1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }, { resize_epoch: '4' }),
          present('1', {}, { resize_epoch: '2' }),
          readResize('3', 800000),
          size(700000, 'resized'),
          present('1', {}, { resize_epoch: '3' }),
          readResize('4', 700000),
          present('1', {}, { resize_epoch: '4' }),
          present('1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, presented_frames: ['1', '2', '3', '4'].map((resize_epoch) =>
            ({ structural_epoch: '1', resize_epoch, commit_seq: '1' })) }, { resize_epoch: '4' }),
          accept('2'),
          present('2', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }, { resize_epoch: '3' }),
          present('2', {}, { resize_epoch: '4' }),
          // Until the event sequence passes ten.
          ...Array.from({ length: 8 }, (_, i) => [size(600000 - i, 'resized'), readResize(String(i + 5), 600000 - i)]).flat(),
        ],
      },
      {
        id: 'older_request_ends_a_rebuild',
        description: 'A resize arrives before the first request of a rebuilt root that never measured. That request still draws the first new frame, so tree events pass and the next rejection starts an ordinary recovery.',
        ...baseTrace,
        steps: [
          unreadable('1'),
          resync('1'),
          accept('1', create(1)),
          size(900000, 'resized'),
          keyEvent('2', '2', refused),
          present('1', { presented_frames: [{ structural_epoch: '2', resize_epoch: '1', commit_seq: '1' }] }),
          keyEvent('2', '2', { status: 'delivered' }),
          unreadable('2', { root_closed: false }),
        ],
      },
      {
        id: 'frame_before_a_resync_does_not_excuse_an_old_measure',
        description: 'The current resize epoch was presented, but before the resync. A first measure that names an older one must still make the rebuilt tree settle.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          readResize('2', 900000),
          present('1', {}, { resize_epoch: '2' }),
          unreadable('2'),
          resync('1', { settle_required: false }),
          accept('1', create(1)),
          { ...measure('260', '1'), expect: { ...closed, settle_required: true } },
          present('1', suppressed, { resize_epoch: '2' }),
          settled('1', '2'),
        ],
      },
      {
        id: 'size_replaced_after_an_older_request_drew_it',
        description: 'An older request draws the size in an unread event. Repeating it is refused. A newer size then replaces it at the same epoch and gets its own frame, because no request has named that epoch. If the root has measured since, that frame must settle.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          present('1'),
          present('1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH }),
          size(800000, 'replaced'),
          readResize('2', 800000),
          present('1', {}, { resize_epoch: '2' }),
          accept('2', create(2)),
          size(700000, 'resized'),
          present('2', {}, { resize_epoch: '2' }),
          { ...measure('240', '2'), resize_epoch: '2', expect: { ...closed, settle_required: true } },
          size(600000, 'replaced', { expect: { status: 'replaced', settle_required: true } }),
          readResize('3', 600000),
          present('2', suppressed, { resize_epoch: '3' }),
          settled('2', '3'),
        ],
      },
      {
        id: 'first_measure_fences_an_older_request',
        description: 'The first measure arrives before a request that names an older resize epoch. The request is refused from then on.',
        ...baseTrace,
        steps: [
          accept('1', create(1)),
          size(900000, 'resized'),
          { ...measure('250', '1'), expect: { ...closed, measured: true, settle_required: true } },
          settled('1', '1', { status: 'rejected', error_code: C.ERR_STALE_PRESENT_AUTH, presented_frames: [] }),
          readResize('2', 900000),
          measured('251', '1', { resize_epoch: '2' }),
          settled('1', '2'),
        ],
      },
      {
        id: 'exhausted_resize_epoch_closes_only_that_root',
        description: 'A font needs a new resize epoch from every root. One without any left closes, and the font still changes for the others.',
        ...baseTrace,
        resize_epoch: (BigInt(LAST_U64) - 1n).toString(),
        roots: [1, 2],
        steps: [
          size(900000, 'resized'),
          readResize(LAST_U64, 900000),
          font(1000, 'font_changed', { font_epoch: '2', resize_epochs: [LAST_U64, LAST_U64] }),
          readFont('2', 1000),
          nothingToRead,
          readResize(LAST_U64, 1000000, second),
          size(800000, 'closed', second),
          { ...nothingToRead, ...second },
        ],
      },
      {
        id: 'exhausted_font_epoch_keeps_the_font',
        description: 'Without a font epoch left, the font stays as it is and every root goes on.',
        ...baseTrace,
        font_epoch: LAST_U64,
        steps: [
          font(1000, 'rejected', { error_code: C.ERR_COUNTER_EXHAUSTED, font_epoch: LAST_U64, resize_epochs: ['1'] }),
          nothingToRead,
          size(900000, 'resized'),
          readResize('2', 900000),
        ],
      },
      {
        id: 'resize_names_the_root_and_the_current_epoch',
        description: 'A resize for another root or mount, or from another epoch, changes nothing.',
        ...baseTrace,
        steps: [
          ...[
            [{ root_id: 2 }, 'ERR_ROOT_MISMATCH'],
            [{ root_incarnation: '2' }, 'ERR_STALE_INCARNATION'],
            [{ old_resize_epoch: '2', new_resize_epoch: '3' }, 'ERR_INVALID_HEADER_FIELD'],
          ].map(([wrong, name]) => ({ action: 'resize', old_resize_epoch: '1', new_resize_epoch: '2', ...wrong,
            expect: { status: 'rejected', error_code: C[name], resize_epochs: ['1'] } })),
          { action: 'close', expect: { status: 'closed' } },
          { action: 'resize', old_resize_epoch: '1', new_resize_epoch: '2', expect: { status: 'rejected', error_code: C.ERR_ROOT_CLOSED } },
        ],
      },
    ],
  };

  // =========================================================================
  // 9. PURE-BLOOD VECTOR FIXTURES (`pkg/wire/src/vectors_fixture.blood`)
  // =========================================================================
  const bloodLines = [
    '/// Generated from `wire/v1/vectors/` by `scripts/gen-wire-vectors.mjs`.',
    '/// Verified against the committed `.bin` vectors by `scripts/verify-wire-vectors.mjs`.',
    '/// Do not edit manually; run `node scripts/gen-wire-vectors.mjs`.',
    'namespace breact.wire',
    '',
    '/// Compact valid golden vector entry for pure-Blood native and VM test execution.',
    'pub struct ValidVectorFixture {',
    '    pub name: str',
    '    pub hex: str',
    '    pub byte_len: u64',
    '    pub fnv64: u64',
    '    pub frame_kind: u16',
    '}',
    '',
    '/// Compact malformed golden vector entry for pure-Blood native and VM test execution.',
    'pub struct MalformedVectorFixture {',
    '    pub name: str',
    '    pub hex: str',
    '    pub byte_len: u64',
    '    pub fnv64: u64',
    '    pub expected_err: u16',
    '    pub expected_op_index: u32',
    '}',
    '',
    `pub const MULTICHUNK_TEXT_LEN: u32 = ${MULTICHUNK_TEXT_LEN}u32`,
    `pub const MULTICHUNK_PART0_LEN: u64 = ${multiPart0.length}u64`,
    `pub const MULTICHUNK_PART0_FNV64: u64 = ${fnv1a64Hex(multiPart0)}u64`,
    `pub const MULTICHUNK_PART1_LEN: u64 = ${multiPart1.length}u64`,
    `pub const MULTICHUNK_PART1_FNV64: u64 = ${fnv1a64Hex(multiPart1)}u64`,
    `pub const MULTICHUNK_REASSEMBLED_LEN: u64 = ${multiPayload.length}u64`,
    `pub const MULTICHUNK_REASSEMBLED_FNV64: u64 = ${fnv1a64Hex(multiPayload)}u64`,
    '',
    'pub fn valid_vector_fixtures() -> Vec<ValidVectorFixture> {',
    '    let out: Vec<ValidVectorFixture> = []',
  ];

  for (const v of validSpecs) {
    if (v.is_oversized_fixture) continue;
    bloodLines.push(`    out.push(ValidVectorFixture {`);
    bloodLines.push(`        name: ${JSON.stringify(v.name)}`);
    bloodLines.push(`        hex: ${JSON.stringify(bytesToHex(v.bytes))}`);
    bloodLines.push(`        byte_len: ${v.byte_len}u64`);
    bloodLines.push(`        fnv64: ${v.fnv1a64}u64`);
    bloodLines.push(`        frame_kind: ${v.frame_kind}u16`);
    bloodLines.push(`    })`);
  }
  bloodLines.push('    out');
  bloodLines.push('}');
  bloodLines.push('');
  bloodLines.push('pub fn malformed_vector_fixtures() -> Vec<MalformedVectorFixture> {');
  bloodLines.push('    let out: Vec<MalformedVectorFixture> = []');
  for (const m of malformedSpecs) {
    bloodLines.push(`    out.push(MalformedVectorFixture {`);
    bloodLines.push(`        name: ${JSON.stringify(m.name)}`);
    bloodLines.push(`        hex: ${JSON.stringify(bytesToHex(m.bytes))}`);
    bloodLines.push(`        byte_len: ${m.byte_len}u64`);
    bloodLines.push(`        fnv64: ${m.fnv1a64}u64`);
    bloodLines.push(`        expected_err: ${m.expected_error_code}u16`);
    bloodLines.push(`        expected_op_index: ${m.expected_failed_op_index}u32`);
    bloodLines.push(`    })`);
  }
  bloodLines.push('    out');
  bloodLines.push('}');
  bloodLines.push('');

  // =========================================================================
  // 10. COMMITS FOR THE RETAINED TREE (`pkg/core/src/commits_fixture_tests.blood`)
  // =========================================================================
  const golden = validSpecs
    .filter((v) => v.frame_kind === C.FRAME_KIND_COMMIT && !v.is_oversized_fixture)
    .map(({ name, bytes }) => ({ name, ...decodeFrame(bytes) }));
  golden.push({ name: 'commit_multichunk', header: decodeFrame(multiPart0).header, ops: multiOps });

  return {
    validSpecs,
    malformedSpecs,
    manifestJson: JSON.stringify(manifest, null, 2) + '\n',
    tracesJson: JSON.stringify(traces, null, 2) + '\n',
    laneTracesJson: JSON.stringify(laneTraces, null, 2) + '\n',
    bloodFixtureSource: bloodLines.join('\n'),
    treeFixtureSource: treeFixtureSource({ golden, oversized: 'commit_multichunk', schedulerTraces: traces, laneTraces }),
    // The scheduler and the lane, on the same traces (`pkg/tree_check/src/scheduler_fixture_tests.blood`).
    schedulerFixtureSource: schedulerFixtureSource(traces, laneTraces),
  };
}

function main() {
  const { validSpecs, malformedSpecs, manifestJson, tracesJson, laneTracesJson, bloodFixtureSource, treeFixtureSource: treeFixture, schedulerFixtureSource: schedulerFixture } = buildAllArtifacts();

  fs.mkdirSync(VALID_DIR, { recursive: true });
  fs.mkdirSync(MALFORMED_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(TRACES_PATH), { recursive: true });

  for (const dir of [VALID_DIR, MALFORMED_DIR]) {
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith('.bin')) {
        fs.unlinkSync(path.join(dir, file));
      }
    }
  }

  for (const v of validSpecs) {
    fs.writeFileSync(path.join(VECTORS_DIR, v.relPath), v.bytes);
  }
  for (const m of malformedSpecs) {
    fs.writeFileSync(path.join(VECTORS_DIR, m.relPath), m.bytes);
  }
  fs.writeFileSync(MANIFEST_PATH, manifestJson, 'utf8');
  fs.writeFileSync(TRACES_PATH, tracesJson, 'utf8');
  fs.writeFileSync(LANE_TRACES_PATH, laneTracesJson, 'utf8');
  fs.writeFileSync(BLOOD_FIXTURE_PATH, bloodFixtureSource, 'utf8');
  fs.writeFileSync(TREE_FIXTURE_PATH, treeFixture, 'utf8');
  fs.writeFileSync(SCHEDULER_FIXTURE_PATH, schedulerFixture, 'utf8');

  console.log(
    `ok: generated ${validSpecs.length} valid .bin vectors, ${malformedSpecs.length} malformed .bin vectors, manifest.json, scheduler_traces.json, lane_traces.json, pkg/wire/src/vectors_fixture.blood, pkg/core/src/commits_fixture_tests.blood, and pkg/tree_check/src/scheduler_fixture_tests.blood`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
