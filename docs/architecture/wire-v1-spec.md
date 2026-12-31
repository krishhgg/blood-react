# Blood React Wire Protocol V1 (`BRW1`) — Canonical Specification

**Status:** Phase 1 pre-release contract (`T1.1a`)

**Machine-Readable Source of Truth:** [`wire/v1/schema.json`](../../wire/v1/schema.json)

**Generated Constants:** [`pkg/wire/src/constants.blood`](../../pkg/wire/src/constants.blood) and [`wire/v1/constants.ts`](../../wire/v1/constants.ts) (`node scripts/gen-wire-constants.mjs --check`)

**Golden Vectors & Traces:** [`wire/v1/vectors/manifest.json`](../../wire/v1/vectors/manifest.json), [`wire/v1/traces/scheduler_traces.json`](../../wire/v1/traces/scheduler_traces.json) and [`wire/v1/traces/lane_traces.json`](../../wire/v1/traces/lane_traces.json)

---

## 1. Scope & Guarantees

This document freezes the binary wire protocol, identity ownership model, multi-chunk transaction framing, pre-layout text measurement ABI, authoritative Blood scheduler state machine, canonical retained-tree serialization, and opaque Wasm handle-table contract shared by:

- **`pkg/wire`** (pure Blood `caps: []` Wire V1 codec and validator — `T1.1b`),
- **`pkg/core`** (retained UI tree, generational allocator, and authoritative scheduler + formal verification — `T1.1b` / `T1.2`),
- **`packages/reconciler`** (dual-version React 18.3 / 19.3 TypeScript encoder & host bridge — `T1.3`), and
- **`pkg/web`** (zero-import `wasm32-unknown-unknown` core & differential native/Wasm parity — `T1.4`).

All numeric IDs, offsets, limits, flags, and error codes referenced in this specification are generated strictly from `wire/v1/schema.json`. Any drift between `schema.json`, Blood constants, TypeScript constants, or golden vectors is a CI error.

---

## 2. Envelope, Versioning, Alignment, Limits & Error Precedence

### 2.1 Endianness, Alignment & Padding Rules

1. **Byte Order:** Every multi-byte integer (`u16`, `u32`, `i32`, `u64`, `i64`) and IEEE-754 float (`f64`) is encoded in **strict little-endian** order.
2. **Packing Rule:** Wire V1 is **strictly packed with zero implicit struct padding**. Every field starts at the exact byte offset tabulated below. Decoders MUST read multi-byte fields via endian-explicit byte reads (`DataView`, `std.bytes.Reader`, or shift/mask) and MUST NEVER cast raw byte buffers to aligned C/Blood struct pointers.
3. **Reserved Bits & Explicit Padding:** Every `reserved` byte/integer and every undefined flag bit in V1 MUST be written as `0` by encoders and MUST be rejected with `ERR_RESERVED_BITS_NON_ZERO (4)` by decoders.
4. **Strict UTF-8 Validation & BOM Preservation:** Every `Utf8Str` (`byte_len: u32` followed by `byte_len` bytes) MUST satisfy strict RFC 3629 UTF-8: no overlong encodings, no UTF-16 surrogates (`U+D800..U+DFFF`), no code points above `U+10FFFF`, and no truncated multi-byte sequences. Violations fail with `ERR_INVALID_UTF8 (22)`. Leading `U+FEFF` (`EF BB BF`) bytes are valid data and MUST be preserved verbatim (JavaScript decoders MUST pass `{ fatal: true, ignoreBOM: true }` to `TextDecoder`).
5. **Exact 64-Bit Counters Across JS & Wasm:** ALL 64-bit identifiers and counters — `root_incarnation`, `structural_epoch`, `resize_epoch`, `commit_seq`, `tx_group_id`, `acked_delete_seq`, `edit_rev`, `ack_edit_rev`, `batch_id`, `request_id`, `font_epoch`, `event_seq`, `timestamp_us`, `scroll_x_milli`, and `scroll_y_milli` — are encoded as explicit **8-byte little-endian `u64`/`i64`**. JavaScript/TypeScript codecs MUST read and write them as paired `(lo: u32, hi: u32)` limbs or `BigInt` (`DataView.getBigUint64` / `getBigInt64`), **NEVER** as lossy IEEE-754 `Number` values exceeding 53 bits.
6. **Trailing Bytes Forbidden:** Every frame MUST terminate at the exact end of its declared payload (`frame.len() == header_bytes + payload_len`), and every body decoder MUST consume the entire declared payload (`cursor == header_bytes + payload_len`). Any unconsumed byte fails with `ERR_TRAILING_BYTES (6)`.

### 2.2 Common 8-Byte Outer Envelope Prefix

Every Wire V1 frame across all channels begins with:

| Offset | Size | Type | Field | Contract |
| --- | ---: | --- | --- | --- |
| `0` | 4 | `[u8; 4]` | `magic` | Exact ASCII `"BRW1"` (`[0x42, 0x52, 0x57, 0x31]`, LE `0x31575242`). |
| `4` | 2 | `u16` | `version` | Must equal `WIRE_VERSION = 1`. |
| `6` | 2 | `u16` | `flags` | Bits `[3:0]` = `frame_kind`; bits `[15:4]` (`0xFFF0`) reserved, MUST be `0`. |

Frame kinds (`flags & FRAME_KIND_MASK`):

| Value | Constant | Header Size | Purpose |
| ---: | --- | ---: | --- |
| `0` | `FRAME_KIND_COMMIT` | 60 bytes | Atomic JS-to-Blood commit batch (single or multi-chunk). |
| `1` | `FRAME_KIND_EVENT` | 16 bytes | Host-to-JS input and root lifecycle event frame. |
| `2` | `FRAME_KIND_CONTROL` | 16 bytes | Protocol control & reply frame. |
| `3` | `FRAME_KIND_TEXT_MEASURE` | 16 bytes | Pre-layout batched text measurement request/response frame. |
| `4..15` | *(reserved)* | — | MUST reject with `ERR_UNKNOWN_FRAME_KIND (5)`. |

### 2.3 Protocol Limits

Decoders MUST enforce all limits BEFORE heap allocation (`ERR_LIMIT_EXCEEDED = 8`):

| Constant | Value | Meaning |
| --- | ---: | --- |
| `POOL_BUFFER_DEFAULT_BYTES` | `65,536` (64 KiB) | Default desktop 3-buffer pool slot size. |
| `MAX_CHUNK_FRAME_BYTES` | `65,536` | Maximum bytes of one commit chunk frame (header + payload). |
| `MAX_CHUNK_PAYLOAD_BYTES` | `65,476` | Maximum `payload_len` of one commit chunk (`65,536 - 60`). |
| `MAX_CHUNKS_PER_COMMIT` | `256` | Maximum chunks per atomic multi-chunk commit. |
| `MAX_COMMIT_PAYLOAD_BYTES` | `16,761,856` (`256 × 65,476`) | Maximum reassembled commit payload bytes across all chunks (exact `MAX_CHUNKS_PER_COMMIT × MAX_CHUNK_PAYLOAD_BYTES`). |
| `MAX_FRAME_PAYLOAD_BYTES` | `16,777,216` (16 MiB) | Maximum `payload_len` for Event, Control, or TextMeasure frames. |
| `MAX_OPS_PER_COMMIT` | `65,536` | Maximum mutation operations in one commit batch. |
| `MAX_STRING_BYTES` | `4,194,304` (4 MiB) | Maximum UTF-8 byte length of a single string field. |
| `MAX_PROPS_PER_OP` | `1,024` | Maximum prop entries in one `OP_SET_PROPS`. |
| `MAX_STYLE_OVERRIDES_PER_OP` | `512` | Maximum dynamic inline style overrides in one `OP_SET_STYLE`. |
| `MAX_TEXT_MEASURE_ITEMS` | `4,096` | Maximum items in one `TEXT_MEASURE_BATCH_REQ` or `RESP`. |
| `MAX_TEXT_MEASURE_ROUNDS` | `6` | Hard cap on pre-layout measurement rounds per layout pass. |
| `MAX_MID_WORD_GRAPHEMES` | `256` | Maximum unique grapheme probes per bounded paging round. |
| `MAX_ELLIPSIS_PROBES` | `128` | Maximum grapheme prefix probes per overflowing ellipsis line. |
| `MAX_HANDLES_PER_INSTANCE` | `65,536` | Maximum live opaque Wasm transfer handles per instance. |

### 2.4 Deterministic Error Precedence Ordering

When a malformed input triggers multiple error conditions simultaneously, EVERY conformant decoder (Blood, TypeScript, Wasm) MUST report the **exact first failing error** in the 22-step ordered cascade below (mirrored 1:1 by `error_precedence` in [`wire/v1/schema.json`](../../wire/v1/schema.json)). Frame-level and header-level failures report `failed_op_index = NO_OP_INDEX (0xFFFF_FFFF)`.

1. `frame.len() < 4` -> `ERR_TRUNCATED (1)`
2. `magic != WIRE_MAGIC_U32 ("BRW1")` -> `ERR_BAD_MAGIC (2)`
3. `frame.len() < 6` -> `ERR_TRUNCATED (1)`
4. `version != WIRE_VERSION (1)` -> `ERR_UNSUPPORTED_VERSION (3)`
5. `frame.len() < 8` -> `ERR_TRUNCATED (1)`
6. `(flags & FRAME_FLAGS_RESERVED_MASK) != 0` (`(flags & 0xFFF0) != 0`) -> `ERR_RESERVED_BITS_NON_ZERO (4)`
7. `(flags & FRAME_KIND_MASK) > 3` (or mismatched expected frame kind on a typed entry point) -> `ERR_UNKNOWN_FRAME_KIND (5)`
8. `frame.len() < header_bytes` (`60` for `COMMIT`, `16` for `EVENT` / `CONTROL` / `TEXT_MEASURE`) -> `ERR_TRUNCATED (1)`
9. **`COMMIT` only:** `tx_group_id != 0` -> `ERR_UNSUPPORTED_TX_GROUP (10)`
10. **`COMMIT` only:** `root_id == 0 || root_incarnation == 0 || structural_epoch == 0 || commit_seq == 0` -> `ERR_INVALID_HEADER_FIELD (9)`
11. **`COMMIT` only:** `chunk_count == 0 || chunk_count > MAX_CHUNKS_PER_COMMIT || chunk_index >= chunk_count` -> `ERR_INVALID_CHUNK_HEADER (11)`
12. **`COMMIT` only:** `op_count > MAX_OPS_PER_COMMIT || payload_len > MAX_CHUNK_PAYLOAD_BYTES` -> `ERR_LIMIT_EXCEEDED (8)`
13. **`COMMIT` only:** `chunk_count > 1 && payload_len == 0` -> `ERR_INVALID_CHUNK_HEADER (11)`
14. **`EVENT` / `CONTROL` / `TEXT_MEASURE` only:** `reserved (u16 at offset 10) != 0` -> `ERR_RESERVED_BITS_NON_ZERO (4)`
15. **`EVENT` / `CONTROL` / `TEXT_MEASURE` only:** `kind (u8 at offset 8)` unrecognized for this frame class -> `ERR_UNKNOWN_OPCODE (20)`
16. **`EVENT` / `CONTROL` / `TEXT_MEASURE` only:** `sub_flags (u8 at offset 9)` has any reserved bit set for this `kind` (`sub_flags != 0`, or `(sub_flags & PRESENT_FLAG_RESERVED_MASK) != 0` for `CTRL_PRESENT_AUTH`) -> `ERR_RESERVED_BITS_NON_ZERO (4)`
17. **`EVENT` / `CONTROL` / `TEXT_MEASURE` only:** `payload_len > MAX_FRAME_PAYLOAD_BYTES` -> `ERR_LIMIT_EXCEEDED (8)`
18. `frame.len() < header_bytes + payload_len` -> `ERR_PAYLOAD_LENGTH_MISMATCH (7)`
19. `frame.len() > header_bytes + payload_len` -> `ERR_TRAILING_BYTES (6)`
20. **Body decode in strict sequential field-by-field wire order** (for `COMMIT`, `op_index = 0 .. op_count - 1`, reported in `failed_op_index`; for non-commit frames, `failed_op_index = NO_OP_INDEX`):
    - Decoders MUST NEVER batch-check remaining bytes across multiple distinct fields before validating earlier already-available fields. For each single field in ascending byte order, check availability for **that field only** (`ERR_TRUNCATED (1)` if insufficient bytes remain — `NodeId` is treated as one indivisible 8-byte primitive; fixed `reserved: u16`/`u32` as one 2-byte/4-byte primitive; `reserved: [u8; N]` byte-by-byte), then immediately validate **that field's** constraints before advancing to the next field:
      - opcode / kind unknown -> `ERR_UNKNOWN_OPCODE (20)`
      - `NodeId` invalid (`gen == 0 && index != 0`, or `{0, 0}` where non-null is required) -> `ERR_BAD_NODE_ID (21)`
      - enum or boolean byte out of range -> `ERR_INVALID_ENUM_VALUE (23)`
      - reserved bits or explicit padding non-zero -> `ERR_RESERVED_BITS_NON_ZERO (4)`
      - conflicting flags or overlapping `present_mask & clear_mask` -> `ERR_CONFLICTING_FLAGS (24)`
      - empty prop key -> `ERR_INVALID_PROP_KEY (25)`
      - field invariant failed (e.g., `new_resize_epoch != old_resize_epoch + 1`, `requires_resync != 1`, `event_seq == 0`, non-zero rect on non-`OK` measure reply, non-empty text on `IME_PHASE_CANCEL`) -> `ERR_INVALID_HEADER_FIELD (9)`
      - count or `byte_len` exceeds limit -> `ERR_LIMIT_EXCEEDED (8)`
      - remaining payload bytes < `byte_len` -> `ERR_TRUNCATED (1)`
      - UTF-8 bytes invalid -> `ERR_INVALID_UTF8 (22)`
21. After decoding all `op_count` ops (or the complete single body record): if `cursor < header_bytes + payload_len` -> `ERR_TRAILING_BYTES (6)` (`failed_op_index = NO_OP_INDEX`).
22. **Stateful validation (only after full wire decode succeeds):** chunk staging (`ERR_CHUNK_HEADER_MISMATCH`, `ERR_CHUNK_OUT_OF_ORDER`, `ERR_DUPLICATE_CHUNK`, `ERR_LIMIT_EXCEEDED`), root/epoch/resync checks (`ERR_UNKNOWN_ROOT`, `ERR_ROOT_CLOSED`, `ERR_STALE_INCARNATION`, `ERR_RESYNC_REQUIRED`, `ERR_STALE_STRUCTURAL_EPOCH`), commit sequence monotonicity (`ERR_DUPLICATE_COMMIT_SEQ`, `ERR_COMMIT_SEQ_GAP`), and atomic tree/allocator semantics (`ERR_SLOT_RETIRED`, `ERR_REUSE_BEFORE_ACK`, `ERR_GENERATION_MISMATCH`, `ERR_NODE_ALREADY_EXISTS`, `ERR_NODE_NOT_FOUND`, `ERR_ALREADY_ATTACHED`, `ERR_CYCLE_DETECTED`, `ERR_INVALID_SIBLING`, `ERR_NOT_CHILD_OF_PARENT`, `ERR_NODE_KIND_MISMATCH`, `ERR_UNMATCHED_EVENT_ACK`).

The tree errors in step 22 are listed, not ranked. Operations apply in order, and the first check that fails rejects the commit with the index of that operation. A named node is *live* if its slot exists and is `Live`, else `ERR_NODE_NOT_FOUND`, and has the same generation, else `ERR_GENERATION_MISMATCH`. Each operation checks in this order:

- **Create:** for an index never used, the generation is 1 (`ERR_GENERATION_MISMATCH`). For a used index, the slot is not live (`ERR_NODE_ALREADY_EXISTS`), not retired (`ERR_SLOT_RETIRED`), not deleted earlier in this commit (`ERR_REUSE_BEFORE_ACK`) and not at its last generation (`ERR_SLOT_RETIRED`), and the generation is the next one (`ERR_GENERATION_MISMATCH`).
- **Insert:** `child` is live, then detached (`ERR_ALREADY_ATTACHED`). `parent` is live or null, then neither `child` nor below it (`ERR_CYCLE_DETECTED`). `before_sibling`, if given, is not `child` (`ERR_INVALID_SIBLING`), then live, then a child of `parent` (`ERR_INVALID_SIBLING`).
- **Move:** the same as insert, without the check that `child` is detached.
- **Remove:** `child` is live, then `parent` is live or null, then `child` is a child of `parent` (`ERR_NOT_CHILD_OF_PARENT`).
- **Operations on one node** (delete, props, style, text, hidden, event mask, accessibility, edit state): the node is live. Text and edit state then check its kind (`ERR_NODE_KIND_MISMATCH`).
- **Event answer:** the node is live or null, then an unanswered event has the same sequence, node and bit (`ERR_UNMATCHED_EVENT_ACK`).

---

## 3. Identity Ownership, Generation Exhaustion & Epoch Separation

### 3.1 `NodeId` Encoding & Validity

A `NodeId` is an 8-byte little-endian pair:

| Offset | Size | Type | Field |
| --- | ---: | --- | --- |
| `0` | 4 | `u32` | `index` |
| `4` | 4 | `u32` | `gen` |

- `gen == 0` is **strictly reserved**.
- `{ index: 0, gen: 0 }` is the **sole canonical null `NodeId`** (`OptNodeId = null`).
- Any `NodeId` with `index != 0 && gen == 0` is ALWAYS invalid (`ERR_BAD_NODE_ID`).
- Any `{ index: 0, gen: 0 }` appearing in a non-nullable position (`OP_CREATE_NODE.node_id`, `OP_INSERT_BEFORE.child`, `OP_MOVE_BEFORE.child`, `OP_REMOVE_CHILD.child`, `OP_DELETE_SUBTREE.node_id`, `OP_SET_*.node_id`, `EV_INPUT.target_node`, `EV_IME.target_node`, `CTRL_MEASURE_*.node_id`) is invalid (`ERR_BAD_NODE_ID`).
- Slot indices for live nodes start at `1` (`index >= 1`, `gen >= 1`). `{ index: 0, gen != 0 }` is reserved and rejected with `ERR_BAD_NODE_ID`.

### 3.2 JS-Owned Issuance & Blood Independent Validation

- **Issuance:** The JS reconciler owns a synchronized per-root slot allocator that assigns `{ index, gen }` for every `OP_CREATE_NODE`.
- **Reuse Barrier:** After emitting `OP_DELETE_SUBTREE` in commit `C`, the JS allocator MUST hold deleted slots in a quarantine queue and MAY ONLY move a slot to its free list AFTER receiving `CTRL_COMMIT_ACCEPTED` with `acked_delete_seq >= C`.
- **Independent Blood Verification:** Blood maintains its own authoritative per-root slot table recording `(index, gen, state, delete_commit_seq)` for every slot `1 ..= high_water_index`:
  - First allocation of a fresh slot `index` MUST use `gen == 1`.
  - Reuse of a `Reusable` slot MUST use `gen == prev_gen + 1` and is permitted ONLY after `delete_commit_seq <= acked_delete_seq`.
  - Attempting to reuse a slot in `PendingDeleteAck` fails with `ERR_REUSE_BEFORE_ACK (64)`.
  - Attempting to allocate a `Live` slot fails with `ERR_NODE_ALREADY_EXISTS (60)`.
  - Supplying the wrong generation fails with `ERR_GENERATION_MISMATCH (62)`.

### 3.3 Permanent Retirement on Generation Exhaustion (No Wraparound)

When a slot at **`gen == MAX_NODE_GEN (0xFFFF_FFFF)`** is deleted and committed:

- Its state transitions to `SLOT_STATE_RETIRED (4)`.
- Generation numbers **NEVER wrap** (`0xFFFF_FFFF -> 1` is strictly forbidden).
- Any subsequent `OP_CREATE_NODE` attempting to reuse a `Retired` slot index fails with `ERR_SLOT_RETIRED (63)`.
- Retired slots remain permanently unavailable for the entire lifetime of `root_incarnation`, **including across structural resyncs (`structural_epoch += 1`)**. They are cleared ONLY when `EV_CLOSE` closes the `root_incarnation`, after which a newly mounted incarnation starts with a fresh empty allocator table.

### 3.4 Strict Separation of `root_incarnation`, `structural_epoch`, and `resize_epoch`

| Counter | Type | Scope & Lifetime | Advances When | Fences |
| --- | --- | --- | --- | --- |
| `root_incarnation` | `u64` (`>= 1`) | Globally unique per mounted root instance | On every root mount; never reused after `EV_CLOSE` | All frames (`Apply`, `Event`, `Control`); prevents closed/recreated root aliasing. |
| `structural_epoch` | `u64` (`>= 1`) | Structural tree snapshot epoch within one `root_incarnation` | Starts at `1`; increments ONLY on explicit full-tree resync after `CTRL_COMMIT_REJECTED (requires_resync = 1)` | Tree events (§6), `Apply` commit batches, `CTRL_MEASURE_REQ`, `CTRL_MEASURE_REPLY`, and `CTRL_PRESENT_AUTH`; **survives viewport resizes untouched** while cleanly fencing restarted `commit_seq = 1` across resyncs. |
| `resize_epoch` | `u64` (`>= 1`) | Monotonic viewport geometry epoch within one `root_incarnation` | Starts at `1`; increments by `+1` on every `EV_RESIZE` | `EV_RESIZE`, `CTRL_MEASURE_REQ`, `CTRL_MEASURE_REPLY`, `CTRL_PRESENT_AUTH`; **never drops structural `Apply` commits**. |

**Last values.** A root's 64-bit counters never wrap. Each may use every value up to `U64_MAX_SENTINEL`, except that the last `event_seq` is kept for `EV_CLOSE`. When the root needs a value it does not have, it closes with `ERR_COUNTER_EXHAUSTED` and completes unfinished measures with `MEASURE_STATUS_CLOSED`. The host closes the root itself and sends `EV_CLOSE`.

| Counter | Across a resync | The root closes when |
| --- | --- | --- |
| `structural_epoch` | Advances by one | A needed resync finds it at its last value |
| `resize_epoch` | Continues | The size or the font changes again |
| `event_seq` | Continues | Another event would be delivered and only the last value is left |
| Bound and applied `commit_seq` | Restart at `0` | Another commit is to be bound |

A commit, resize or tree event that would be refused anyway does not close the root. Node generations are different: they retire their slot (§3.3). Measure request IDs may be reused after they complete (§7), so they do not run out.

---

## 4. Transaction Framing, Multi-Chunk Assembly & `tx_group_id`

### 4.1 Commit Batch Header (60 Bytes)

| Offset | Size | Type | Field | Validation |
| --- | ---: | --- | --- | --- |
| `0` | 4 | `[u8; 4]` | `magic` | `"BRW1"` (`ERR_BAD_MAGIC`) |
| `4` | 2 | `u16` | `version` | `1` (`ERR_UNSUPPORTED_VERSION`) |
| `6` | 2 | `u16` | `flags` | `0x0000` (`FRAME_KIND_COMMIT`; upper bits `0` -> `ERR_RESERVED_BITS_NON_ZERO`) |
| `8` | 4 | `u32` | `root_id` | `> 0` (`ERR_INVALID_HEADER_FIELD`) |
| `12` | 8 | `u64` | `root_incarnation` | `> 0` (`ERR_INVALID_HEADER_FIELD`) |
| `20` | 8 | `u64` | `structural_epoch` | `> 0` (`ERR_INVALID_HEADER_FIELD`) |
| `28` | 8 | `u64` | `commit_seq` | `> 0` (`ERR_INVALID_HEADER_FIELD`), monotonic `+1` per structural epoch |
| `36` | 8 | `u64` | `tx_group_id` | **MUST be `0` in V1**; non-zero -> `ERR_UNSUPPORTED_TX_GROUP (10)` |
| `44` | 4 | `u32` | `chunk_index` | `0 <= chunk_index < chunk_count` (`ERR_INVALID_CHUNK_HEADER`) |
| `48` | 4 | `u32` | `chunk_count` | `1 <= chunk_count <= MAX_CHUNKS_PER_COMMIT` (`ERR_INVALID_CHUNK_HEADER`) |
| `52` | 4 | `u32` | `op_count` | `0 <= op_count <= MAX_OPS_PER_COMMIT` (`ERR_LIMIT_EXCEEDED`) |
| `56` | 4 | `u32` | `payload_len` | `<= MAX_CHUNK_PAYLOAD_BYTES (65476)`; exact remaining frame length |

### 4.2 `tx_group_id` Rule (V1)

`tx_group_id` is reserved for future multi-root atomic transactions. In Wire V1, **every encoder MUST write `tx_group_id = 0`**, and **every decoder MUST reject any `tx_group_id != 0` with `ERR_UNSUPPORTED_TX_GROUP (10)`** before inspecting payload operations.

### 4.3 Oversized (`> 64 KiB`) Atomic Multi-Chunk Framing

Because desktop commit pool buffers default to `65,536` bytes (`60`-byte header + up to `65,476`-byte chunk payload), any commit whose serialized op stream exceeds `65,476` bytes MUST be segmented into `chunk_count >= 2` sequential chunks (`chunk_index = 0, 1, ..., chunk_count - 1`):

1. **Byte-Stream Segmentation:** The encoder serializes all `op_count` operations into one contiguous op payload byte stream and splits it into `chunk_count` slices of `1 ..= 65,476` bytes each. Individual operations (e.g., large `OP_SET_TEXT` strings) MAY span chunk boundaries.
2. **Repeated Commit Metadata & Active-Staging Lock:** Every chunk `0 .. chunk_count - 1` carries identical `(root_id, root_incarnation, structural_epoch, commit_seq, tx_group_id = 0, chunk_count, op_count)`. First check the frame's binding (§9.2). A frame from an unbound, stale or settled attempt fails locally and leaves the staged chunks alone. While a multi-chunk commit is staged for a root, **every** other incoming commit frame (including a `chunk_count == 1` frame!) is validated against the active staging metadata BEFORE branching on `chunk_count`:
   - Wrong `root_id` -> `ERR_ROOT_MISMATCH (50)` (and discard staging / latch `requires_resync`).
   - A frame bound to a different `commit_seq` than the staged attempt, or any disagreement in `(root_incarnation, structural_epoch, commit_seq, chunk_count, op_count)` (including sending `chunk_count == 1` while `chunk_count > 1` is staged) -> `ERR_CHUNK_HEADER_MISMATCH (40)` (and discard staging / latch `requires_resync`).
3. **Strict Sequential Staging:** Chunks are staged under `(root_id, root_incarnation, structural_epoch, commit_seq)`.
   - Duplicate `chunk_index` -> `ERR_DUPLICATE_CHUNK (42)`.
   - `chunk_index != next_expected_chunk_index` -> `ERR_CHUNK_OUT_OF_ORDER (41)`.
   - Cumulative staged bytes `> MAX_COMMIT_PAYLOAD_BYTES (16,761,856)` -> `ERR_LIMIT_EXCEEDED (8)`.
   - Empty chunk (`payload_len == 0`) when `chunk_count > 1` -> `ERR_INVALID_CHUNK_HEADER (11)`.
4. **Atomic Final-Chunk Execution:** No tree mutation occurs while chunks `0 .. chunk_count - 2` are staged. ONLY upon receiving the final chunk (`chunk_index == chunk_count - 1`) does Blood concatenate all staged bytes, decode all `op_count` ops, validate atomically, and either commit everything (`CTRL_COMMIT_ACCEPTED`) or roll back everything (`CTRL_COMMIT_REJECTED`, `requires_resync = 1`).
5. **Cleanup on Failure or Close:** Any chunk error, `CTRL_COMMIT_REJECTED`, or `EV_CLOSE` immediately frees and discards all staged chunks for that root.

---

## 5. Complete V1 Commit Mutation Opcodes

All operations appear sequentially inside the commit payload (reassembled across chunks if `chunk_count > 1`). Each operation starts with `opcode: u8`.

Common helper encoding:
- `Utf8Str`: `byte_len: u32` (`<= MAX_STRING_BYTES`) followed by `byte_len` strict UTF-8 bytes.
- `OptNodeId`: 8-byte `NodeId` where `{0, 0}` means null/none.

### 5.1 `OP_CREATE_NODE (1)` — 13 Bytes Total (`1 + 12`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `1` |
| `node_id` | `NodeId` (8B) | Non-null (`index >= 1`, `gen >= 1`) |
| `node_kind` | `u8` | `1..=11` (`View`, `Text`, `TextSpan`, `Image`, `Svg`, `Canvas`, `Input`, `TextArea`, `ScrollView`, `Portal`, `FragmentRoot`) |
| `initial_flags` | `u8` | Bit 0: `NODE_FLAG_HIDDEN (0x01)`, Bit 1: `NODE_FLAG_FOCUSABLE (0x02)`; bits `[7:2]` MUST be `0` |
| `reserved` | `u16` | MUST be `0` |

Creates a detached node with empty props, empty style overrides, empty text, zero event masks, and no a11y record.

### 5.2 `OP_INSERT_BEFORE (2)` — 25 Bytes Total (`1 + 24`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `2` |
| `parent` | `OptNodeId` (8B) | `{0, 0}` = root container; else live node |
| `child` | `NodeId` (8B) | Non-null, live, and currently **detached** |
| `before_sibling` | `OptNodeId` (8B) | `{0, 0}` = append at end; else live direct child of `parent` (`!= child`) |

Rejects: already attached `child` (`ERR_ALREADY_ATTACHED`), self-parenting or ancestor cycle (`ERR_CYCLE_DETECTED`), missing `parent`/`child`/`before_sibling` (`ERR_NODE_NOT_FOUND` / `ERR_GENERATION_MISMATCH`), `before_sibling` not direct child of `parent` or `before_sibling == child` (`ERR_INVALID_SIBLING`).

### 5.3 `OP_MOVE_BEFORE (3)` — 25 Bytes Total (`1 + 24`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `3` |
| `parent` | `OptNodeId` (8B) | `{0, 0}` = root container; else live node |
| `child` | `NodeId` (8B) | Non-null, live (attached or detached) |
| `before_sibling` | `OptNodeId` (8B) | `{0, 0}` = move to end; else live direct child of `parent` (`!= child`) |

Unlinks `child` from its previous parent (if attached) and inserts it under `parent` immediately before `before_sibling` (or at the end). Rejects self-parenting and ancestor cycles (`ERR_CYCLE_DETECTED`), missing nodes, and invalid `before_sibling` (`ERR_INVALID_SIBLING`).

### 5.4 `OP_REMOVE_CHILD (4)` — 17 Bytes Total (`1 + 16`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `4` |
| `parent` | `OptNodeId` (8B) | `{0, 0}` = root container; else live node |
| `child` | `NodeId` (8B) | Non-null, live direct child of `parent` |

Unlinks `child` from `parent` without deleting `child` or its descendants (enables within-commit reparenting or staging). Fails with `ERR_NOT_CHILD_OF_PARENT (68)` if `child` is not currently a direct child of `parent`.

### 5.5 `OP_DELETE_SUBTREE (5)` — 9 Bytes Total (`1 + 8`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `5` |
| `node_id` | `NodeId` (8B) | Non-null, live node |

Unlinks `node_id` if attached and recursively deletes `node_id` and all descendants in deterministic post-order (children left-to-right, then node). The number of released nodes and of released images is reported **ONLY upon atomic commit** (never if the transaction rolls back). Lists of their IDs come with the host that needs them. Deleted slots become `PendingDeleteAck` (or `Retired` if `gen == 0xFFFF_FFFF`), becoming `Reusable` once `CTRL_COMMIT_ACCEPTED` commits.

### 5.6 `OP_SET_PROPS (6)` — `13 + entries` Bytes

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `6` |
| `node_id` | `NodeId` (8B) | Non-null, live node |
| `mode_flags` | `u8` | `0x00` = `PatchProps`, `0x01` = `ReplaceAllProps`; bits `[7:1]` MUST be `0` |
| `reserved` | `u8` | MUST be `0` |
| `entry_count` | `u16` | `<= MAX_PROPS_PER_OP (1024)` |

Each of the `entry_count` entries:
- `key: Utf8Str` (non-empty `byte_len > 0`, else `ERR_INVALID_PROP_KEY`)
- `val_kind: u8` followed by typed value:
  - `PROP_VAL_SET_STRING (1)`: `Utf8Str`
  - `PROP_VAL_SET_INT64 (2)`: `i64` (8B LE)
  - `PROP_VAL_SET_FLOAT64 (3)`: `f64` (8B IEEE-754 LE)
  - `PROP_VAL_SET_BOOL (4)`: `u8` (`0` = false, `1` = true; `> 1` -> `ERR_INVALID_ENUM_VALUE`)
  - `PROP_VAL_SET_NULL (5)`: 0 bytes (explicitly stores `null` under `key`)
  - `PROP_VAL_REMOVE (6)`: 0 bytes (deletes `key` from prop map)

### 5.7 `OP_SET_STYLE (7)` — `21 + overrides` Bytes

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `7` |
| `node_id` | `NodeId` (8B) | Non-null, live node |
| `style_flags` | `u8` | Bit 0: `STYLE_FLAG_APPLY_TABLE (0x01)`, Bit 1: `STYLE_FLAG_CLEAR_OVERRIDES (0x02)`; bits `[7:2]` MUST be `0` |
| `reserved` | `u8` | MUST be `0` |
| `override_count` | `u16` | `<= MAX_STYLE_OVERRIDES_PER_OP (512)` |
| `style_table_version` | `u32` | Static build-time Tailwind table version; MUST be `0` when `STYLE_FLAG_APPLY_TABLE` is unset |
| `style_table_id` | `u32` | Static Tailwind style table entry ID (`0` clears table binding); MUST be `0` when `STYLE_FLAG_APPLY_TABLE` is unset |

Each of the `override_count` dynamic inline style entries:
- `prop_id: u16` (`1 ..= STYLE_PROP_MAX_V1 (60)`, else `ERR_INVALID_ENUM_VALUE`)
- `val_kind: u8` (`0 ..= 7`, else `ERR_INVALID_ENUM_VALUE`)
- `val_reserved: u8` (MUST be `0`)
- Typed payload:
  - `STYLE_VAL_UNSET (0)`: 0 bytes
  - `STYLE_VAL_MILLI_PX (1)`: `i32` (4B LE)
  - `STYLE_VAL_PERCENT_MILLI (2)`: `i32` (4B LE, `100000 = 100%`)
  - `STYLE_VAL_ENUM (3)`: `u32` (4B LE)
  - `STYLE_VAL_COLOR_RGBA8 (4)`: `[u8; 4]` (`[r, g, b, a]`)
  - `STYLE_VAL_FLOAT64 (5)`: `f64` (8B LE)
  - `STYLE_VAL_INT32 (6)`: `i32` (4B LE)
  - `STYLE_VAL_STRING (7)`: `Utf8Str`

What each value means is in the [style value contract](./style-contract.md). A value that breaks the contract is ignored by the style layer and does not reject the commit.

### 5.8 `OP_SET_TEXT (8)` — `21 + Utf8Str` Bytes

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `8` |
| `node_id` | `NodeId` (8B) | Non-null, live `Text`, `TextSpan`, `Input`, or `TextArea` (`ERR_NODE_KIND_MISMATCH` otherwise) |
| `text_flags` | `u8` | Bit 0: `SET_TEXT_FLAG_HAS_ACK_EDIT_REV (0x01)`; bits `[7:1]` MUST be `0` |
| `reserved` | `[u8; 3]` | MUST be `[0, 0, 0]` |
| `ack_edit_rev` | `u64` | Optimistic edit revision acknowledged by JS; MUST be `0` when `SET_TEXT_FLAG_HAS_ACK_EDIT_REV` is unset |
| `text` | `Utf8Str` | Strict UTF-8 text content |

Text node content is stored independently from `OP_SET_PROPS` string properties so text-node identity is preserved. With `SET_TEXT_FLAG_HAS_ACK_EDIT_REV`, `synced_edit_rev` becomes `max(synced_edit_rev, ack_edit_rev)`, and if `ack_edit_rev < node.edit_rev`, Blood keeps the newer local text. This holds for all four kinds. A `Text` or `TextSpan` has `edit_rev` 0, so its text is always replaced.

### 5.9 `OP_SET_HIDDEN (9)` — 13 Bytes Total (`1 + 12`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `9` |
| `node_id` | `NodeId` (8B) | Non-null, live node |
| `hidden` | `u8` | `0` = visible, `1` = hidden (`> 1` -> `ERR_INVALID_ENUM_VALUE`) |
| `reserved` | `[u8; 3]` | MUST be `[0, 0, 0]` |

Supports React `<Suspense>` hide/unhide: preserves full subtree state while suppressing layout, paint, hit-test, and accessibility emission.

### 5.10 `OP_SET_EVENT_MASK (10)` — 25 Bytes Total (`1 + 24`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `10` |
| `node_id` | `NodeId` (8B) | Non-null, live node |
| `capture_mask` | `u32` | `EVENT_MASK_*` bits `[15:0]`; bits `[31:16]` MUST be `0` |
| `bubble_mask` | `u32` | `EVENT_MASK_*` bits `[15:0]`; bits `[31:16]` MUST be `0` |
| `passive_mask` | `u32` | `EVENT_MASK_*` bits `[15:0]`; bits `[31:16]` MUST be `0` |
| `prevent_default_mask` | `u32` | `EVENT_MASK_*` bits `[15:0]`; bits `[31:16]` MUST be `0` |

### 5.11 `OP_SET_A11Y (11)` — `21 + optional fields` Bytes

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `11` |
| `node_id` | `NodeId` (8B) | Non-null, live node |
| `a11y_flags` | `u8` | Bit 0: `A11Y_OP_CLEAR_ALL (0x01)`; bits `[7:1]` MUST be `0` |
| `role` | `u8` | `0 ..= A11Y_ROLE_MAX_V1 (37)` |
| `present_mask` | `u16` | `A11Y_FIELD_*` bits `[8:0]`; bits `[15:9]` MUST be `0` |
| `clear_mask` | `u16` | `A11Y_FIELD_*` bits `[8:0]`; bits `[15:9]` MUST be `0`; `(present_mask & clear_mask)` MUST be `0` (`ERR_CONFLICTING_FLAGS`) |
| `reserved` | `u16` | MUST be `0` |
| `state_flags` | `u32` | `A11Y_STATE_*` bits `[15:0]`; bits `[31:16]` MUST be `0` |

When `A11Y_OP_CLEAR_ALL` is set, `role`, `present_mask`, `clear_mask`, and `state_flags` MUST all be `0` (`ERR_CONFLICTING_FLAGS`), and zero variable fields follow. Otherwise, variable fields follow in strict ascending bit order of `present_mask`:
1. `A11Y_FIELD_LABEL`: `label: Utf8Str`
2. `A11Y_FIELD_VALUE`: `value: Utf8Str`
3. `A11Y_FIELD_DESCRIPTION`: `description: Utf8Str`
4. `A11Y_FIELD_LABELLED_BY`: `labelled_by: OptNodeId` (8B)
5. `A11Y_FIELD_DESCRIBED_BY`: `described_by: OptNodeId` (8B)
6. `A11Y_FIELD_CONTROLS`: `controls: OptNodeId` (8B)
7. `A11Y_FIELD_ACTIVE_DESCENDANT`: `active_descendant: OptNodeId` (8B)

A `role` or `state_flags` sent without its `present_mask` bit is ignored.

All four relation references carry full 8-byte generational `NodeId`s so stale references to deleted nodes never alias newly allocated nodes.

### 5.12 `OP_SET_EDIT_STATE (12)` — 37 Bytes Total (`1 + 36`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `12` |
| `node_id` | `NodeId` (8B) | Non-null, live `Input` or `TextArea` (`ERR_NODE_KIND_MISMATCH` otherwise) |
| `ack_edit_rev` | `u64` | Controlled edit revision watermark |
| `sel_start_utf8` | `u32` | Selection anchor UTF-8 byte offset |
| `sel_end_utf8` | `u32` | Selection focus UTF-8 byte offset |
| `sel_start_utf16` | `u32` | Selection anchor UTF-16 code unit offset |
| `sel_end_utf16` | `u32` | Selection focus UTF-16 code unit offset |
| `ime_behavior` | `u8` | `0 = Preserve`, `1 = CommitComposition`, `2 = CancelComposition` |
| `edit_flags` | `u8` | Bit 0: `EDIT_FLAG_HAS_SELECTION`, Bit 1: `EDIT_FLAG_FORCE_OVERWRITE`; bits `[7:2]` MUST be `0` |
| `reserved` | `u16` | MUST be `0` |

Selection offsets are not checked against the text.

The host stores what the user types or selects, with its `edit_rev`, only on a live `Input` or `TextArea`. For any other node it refuses the edit and changes nothing.

**Open until native text editing is built:** `ime_behavior` and `EDIT_FLAG_FORCE_OVERWRITE` are carried and checked, but nothing acts on them yet.

### 5.13 `OP_EVENT_ACK (13)` — 25 Bytes Total (`1 + 24`)

| Field | Type | Constraints |
| --- | --- | --- |
| `opcode` | `u8` | `13` |
| `node_id` | `OptNodeId` (8B) | Target node or `{0, 0}` for root event |
| `event_seq` | `u64` | `> 0` (`ERR_INVALID_HEADER_FIELD`) |
| `event_bit` | `u32` | Valid `EVENT_MASK_*` bitmask; bits `[31:16]` MUST be `0` |
| `prevented` | `u8` | `0` = default allowed, `1` = prevented (`> 1` -> `ERR_INVALID_ENUM_VALUE`) |
| `reserved` | `[u8; 3]` | MUST be `[0, 0, 0]` |

---

## 6. Host-to-JS Events (`FRAME_KIND_EVENT = 1`)

All Event frames use the 16-byte envelope (`magic="BRW1"`, `version=1`, `flags=0x0001`, `event_kind: u8`, `event_flags: u8 = 0`, `reserved: u16 = 0`, `payload_len: u32`), followed by a 28-byte common routing prefix:

| Payload Offset | Size | Type | Field | Constraints |
| --- | ---: | --- | --- | --- |
| `0` | 4 | `u32` | `root_id` | `> 0` |
| `4` | 8 | `u64` | `root_incarnation` | `> 0` |
| `12` | 8 | `u64` | `event_seq` | `> 0`, strictly monotonic |
| `20` | 8 | `u64` | `timestamp_us` | Monotonic host timestamp in microseconds |

### 6.1 Event bodies and capture epoch

**Pre-release V1 amendment.** Event kinds 1–6 end in a mandatory little-endian `structural_epoch: u64` captured with the target, including when the target is null. It follows the last body field, including any variable-length strings. The body starts at offset 28. The lengths below include the eight-byte trailer. Resize and close keep their original layout.

Decode the body in field order first. An absent or partial trailer within a correctly framed payload fails with `ERR_TRUNCATED`, zero with `ERR_INVALID_HEADER_FIELD`, and extra bytes with `ERR_TRAILING_BYTES`. Reject older tree-event frames without the trailer. Never infer an epoch at delivery.

1. **`EV_POINTER (1)` (64 B total payload):**
   `target_node: OptNodeId` (28..36), `phase: u8` (`1..=6`, 36), `button: u8` (`0=None, 1=Left, 2=Right, 3=Middle, 4=Aux1, 5=Aux2`, 37), `pointer_type: u8` (`1..=3`, 38), `reserved: u8 = 0` (39), `pointer_id: u32` (40..44), `mods: u32` (44..48; bits `[31:7]` MUST be `0`), `x_milli: i32` (48..52), `y_milli: i32` (52..56).
2. **`EV_KEY (2)` (56 B fixed + `key: Utf8Str` + `code: Utf8Str`):**
   `target_node: OptNodeId` (28..36), `phase: u8` (`1=Down, 2=Up`, 36), `key_flags: u8` (`Repeat=1, IsComposing=2`, 37), `reserved: u16 = 0` (38..40), `mods: u32` (40..44), `key_code: u32` (44..48), `key: Utf8Str`, `code: Utf8Str`.
3. **`EV_INPUT (3)` (72 B fixed + `text: Utf8Str`):**
   `target_node: NodeId` (non-null, 28..36), `edit_rev: u64` (36..44), `sel_start_utf8: u32` (44..48), `sel_end_utf8: u32` (48..52), `sel_start_utf16: u32` (52..56), `sel_end_utf16: u32` (56..60), `input_kind: u8` (`1=Optimistic, 2=Preventable`, 60), `reserved: [u8; 3] = 0` (61..64), `text: Utf8Str`.
4. **`EV_IME (4)` (64 B fixed + `text: Utf8Str`):**
   `target_node: NodeId` (non-null, 28..36), `ime_phase: u8` (`1=Preedit, 2=Commit, 3=Cancel`, 36), `reserved: [u8; 3] = 0` (37..40), `cursor_start_utf8: u32` (40..44), `cursor_end_utf8: u32` (44..48), `cursor_start_utf16: u32` (48..52), `cursor_end_utf16: u32` (52..56), `text: Utf8Str` (MUST be empty on `IME_PHASE_CANCEL`).
5. **`EV_SCROLL (5)` (80 B total payload):**
   `target_node: OptNodeId` (28..36), `scroll_x_milli: i64` (36..44), `scroll_y_milli: i64` (44..52), `delta_x_milli: i32` (52..56), `delta_y_milli: i32` (56..60), `scroll_phase: u8` (`0..=4`, 60), `reserved: [u8; 3] = 0` (61..64), `viewport_w_milli: i32` (64..68), `viewport_h_milli: i32` (68..72).
6. **`EV_FOCUS (6)` (56 B total payload):**
   `target_node: OptNodeId` (28..36), `related_node: OptNodeId` (36..44), `focus_kind: u8` (`1..=4`, 44), `reserved: [u8; 3] = 0` (45..48).
7. **`EV_RESIZE (7)` (56 B total payload):**
   `old_resize_epoch: u64` (`>= 1`, 28..36), `new_resize_epoch: u64` (MUST equal `old_resize_epoch + 1`, 36..44), `width_milli: i32` (`>= 0`, 44..48), `height_milli: i32` (`>= 0`, 48..52), `dpi_scale_milli: u32` (`> 0`, 52..56).
8. **`EV_CLOSE (8)` (32 B total payload):**
   `close_reason: u8` (`1=User, 2=Programmatic, 3=SystemShutdown`, 28), `reserved: [u8; 3] = 0` (29..32). The host uses `3` when it closes the root itself, because a rebuild failed or a counter ran out.

### 6.2 Dispatch and acknowledgment

Assign `event_seq` in increasing order per incarnation, without wrapping or resetting on resync. On exhaustion close and remount before issuing another event (§3.4). Capture the epoch and references together. At final dispatch, including after dequeue, serialize admission with resync. Check the live root, root ID, incarnation, recovery barrier, structural epoch, increasing tree event sequence, then the liveness and generation of each non-null target and related node. Reject a mismatch locally with the corresponding root error, `ERR_RESYNC_REQUIRED`, `ERR_STALE_STRUCTURAL_EPOCH`, `ERR_STALE_EVENT`, `ERR_NODE_NOT_FOUND` or `ERR_GENERATION_MISMATCH`. A rejected event cannot invoke handlers, mutate edits, advance the sequence watermark or issue an acknowledgment.

The recovery barrier refuses every tree event with `ERR_RESYNC_REQUIRED` from a rejected commit until the first presented frame of the new epoch. It stays up after the resync, because the old frame is still on screen. The host captures the epoch of the frame an event was aimed at. If a new frame is authorized but not yet drawn, an event on the old one is therefore refused with `ERR_STALE_STRUCTURAL_EPOCH`. A new mount that has not failed takes events before its first frame.

Admitted callbacks retain the original handler and epoch. Never rebase deferred edits or acknowledgments onto a later tree. A rejected commit raises the recovery barrier and then wakes every waiting measure (§9.2). Outstanding acknowledgments stay until resync, which cancels them before exposing replacement nodes. Do not hold the scheduler lock while calling JS. Resize and close remain independent of the tree epoch and use §9.2 even during recovery.

For a delivered event whose bit is set in the target's `prevent_default_mask`, reserve one outstanding entry before invoking its handler. Use pointer phase (enter and leave share a bit), key direction, preventable text input, IME, scroll, or focus/blur respectively. Optimistic text uses `ack_edit_rev`. The table takes an entry only for a live node, so null targets, resize and close issue none. The per-root limit is `MAX_PENDING_EVENT_ACKS` (256). When an event needs an entry and the table is full, return `ERR_LIMIT_EXCEEDED` and retain that immutable event at the head of the ordered tree queue. Until that head is retried, later tree events also receive `ERR_LIMIT_EXCEEDED`, even when they need no acknowledgment or capacity has returned. Only an identical event can retry. Revalidate its target and related node before dispatch. A deleted or superseded target ends the retry with the corresponding node error. Resync and close discard the blocked head. Resize and close remain serviceable throughout.

The commit header fences `OP_EVENT_ACK` by root, incarnation and structural epoch. Validate a non-null node first, then require an exact outstanding match on sequence, target including generation, and bit, even for a null target. A missing, duplicate or mismatched entry fails the operation with `ERR_UNMATCHED_EVENT_ACK`. Stage consumption and publish each disposition once on commit success. Rollback preserves outstanding entries and emits no dispositions. Committed deletion cancels the target's entries and suppresses dispositions even for an earlier ACK in that commit. Resync and close cancel all entries without applying defaults. Resize preserves them.

---

## 7. Protocol Control & Reply Frames (`FRAME_KIND_CONTROL = 2`)

All Control frames use the 16-byte envelope (`magic="BRW1"`, `version=1`, `flags=0x0002`, `ctrl_kind: u8`, `ctrl_flags: u8`, `reserved: u16 = 0`, `payload_len: u32`). `ctrl_flags` MUST be `0` on all kinds EXCEPT `CTRL_PRESENT_AUTH`, where bit 0 is `PRESENT_FLAG_NO_CORRECTION_NEEDED (0x01)` and bits `[7:1]` MUST be `0`. JavaScript sends only `CTRL_MEASURE_REQ` and `CTRL_PRESENT_AUTH`, so a host that reads a valid frame of any other kind from it reports `ERR_UNKNOWN_OPCODE (20)`.

1. **`CTRL_COMMIT_ACCEPTED (1)` (44 B payload):**
   `root_id: u32` (`> 0`, 0..4), `root_incarnation: u64` (`> 0`, 4..12), `structural_epoch: u64` (`> 0`, 12..20), `commit_seq: u64` (`> 0`, 20..28), `acked_delete_seq: u64` (28..36), `released_node_count: u32` (36..40), `released_image_count: u32` (40..44).
2. **`CTRL_COMMIT_REJECTED (2)` (36 B payload):**
   `root_id: u32` (0..4), `root_incarnation: u64` (4..12), `structural_epoch: u64` (12..20), `commit_seq: u64` (20..28), `error_code: u16` (`!= 0`, 28..30), `requires_resync: u8` (MUST be `1`, 30), `reserved: u8 = 0` (31), `failed_op_index: u32` (32..36).
   The byte is also `1` when the rejection closes the root. `EV_CLOSE` then follows (§9.2), and a resync does nothing.
3. **`CTRL_MEASURE_REQ (3)` (52 B payload):**
   `root_id: u32` (`> 0`, 0..4), `root_incarnation: u64` (`> 0`, 4..12), `structural_epoch: u64` (`> 0`, 12..20), `resize_epoch: u64` (`> 0`, 20..28), `commit_seq: u64` (`> 0`, 28..36), `request_id: u64` (`> 0`, 36..44), `node_id: NodeId` (non-null, 44..52).
   The sender MUST reserve a unique `request_id` per live root until it consumes the reply or cancellation. After checking root identity and both epochs, the receiver MUST reject a still-pending ID locally with `ERR_INVALID_HEADER_FIELD`, even if the new request could complete immediately. Emit no reply for the duplicate, preserve the original waiter and leave recovery and resync state unchanged. Resolution or cancellation releases the receiver's reservation. This stateful check is independent of the text batch IDs in §8.
4. **`CTRL_MEASURE_REPLY (4)` (72 B payload):**
   `root_id: u32` (`> 0`, 0..4), `root_incarnation: u64` (`> 0`, 4..12), `structural_epoch: u64` (`> 0`, 12..20), `resize_epoch: u64` (`> 0`, 20..28), `commit_seq: u64` (`> 0`, 28..36), `request_id: u64` (`> 0`, 36..44), `node_id: NodeId` (non-null, 44..52), `status: u8` (`0=Ok, 1=Closed, 2=Cancelled, 3=InvalidNode`, 52), `reserved: [u8; 3] = 0` (53..56), `x_milli: i32` (56..60), `y_milli: i32` (60..64), `width_milli: i32` (64..68), `height_milli: i32` (68..72). When `status != MEASURE_STATUS_OK`, all four rect fields MUST be `0` (`ERR_INVALID_HEADER_FIELD`).
5. **`CTRL_PRESENT_AUTH (5)` (36 B payload):**
   `root_id: u32` (`> 0`, 0..4), `root_incarnation: u64` (`> 0`, 4..12), `structural_epoch: u64` (`> 0`, 12..20), `resize_epoch: u64` (`> 0`, 20..28), `commit_seq: u64` (`> 0`, 28..36).
   `PRESENT_FLAG_NO_CORRECTION_NEEDED` says that every visible registered component has run against the epochs in this request, and that all synchronous React work is finished. It is also true when no component is registered. The sender sets it on every request for which it is true, including after a corrective commit, and sends no request while it is false. Blood cannot check it.
6. **`CTRL_FONT_EPOCH (6)` (16 B payload):**
   `font_epoch: u64` (`> 0`, 0..8), `dpi_scale_milli: u32` (`> 0`, 8..12), `reserved: u32 = 0` (12..16).
   It is for the whole JavaScript thread. The `EV_RESIZE` of each open root follows it (§9.6). That event carries the `dpi_scale_milli` that applies to its root. Roots can have different scales, so the bridge MUST NOT use the value in this frame for layout.

---

## 8. Pre-Layout Batched Text Measurement ABI (`FRAME_KIND_TEXT_MEASURE = 3`)

Incorporates all 6 Phase 0 contracts proven in [`docs/architecture/phase0-wasm-text-spike.md`](./phase0-wasm-text-spike.md) §8, upgraded to 64-bit monotonic replay fencing and opaque handle-table memory safety.

### 8.1 Contract 1 — Integer Milli-Pixels & Pull-Supply State Machine

- All text metrics and dimensions use **signed integer milli-pixels (`i32`, `1/1000 px`)** for cross-platform determinism and `0.001 px` subpixel precision.
- Zero-import Wasm pull-supply loop: `prepare` -> `TEXT_STATUS_NEED_TEXT` -> JS `CanvasRenderingContext2D.measureText` -> `supply_metrics` -> `layout` -> `read_layout`.

### 8.2 Contract 2 — Monotonic 64-Bit Replay Fencing, Stateless vs Stateful Boundary & Exhaustion Contract

- `batch_id: u64`, `request_id: u64`, and `font_epoch: u64` are strictly monotonic (`>= 1`) and encoded as 8-byte little-endian `u64` (paired `(lo, hi)` `u32` limbs or `BigInt` on JS/Wasm).
- **Stateless Wire Decoding Boundary:** `validate_frame` / `decodeFrame` checks structural wire validity only (`batch_id > 0`, `font_epoch > 0`, `item_count <= MAX_TEXT_MEASURE_ITEMS`, per-item `request_id > 0`, per-item `font_epoch > 0`, reserved zero fields, strict UTF-8, exact frame length).
- **Stateful Session Replay-Fencing Boundary:** The text measurement session enforces all cross-item and cross-batch replay checks atomically BEFORE mutating the metric cache:
  1. `resp.batch_id == active_pending_batch_id` and `resp.font_epoch == active_font_epoch`;
  2. Every item's `item.font_epoch == active_font_epoch` (mismatched per-item `font_epoch` rejects the entire response batch with `ERR_STALE_MEASURE_BATCH (84)` and zero cache mutation);
  3. Every `item.request_id` exists in the active unconsumed pending request set AND does NOT appear more than once within the same response batch (duplicate `request_id` within a batch, unknown `request_id`, or previously consumed `request_id` rejects the entire batch with `ERR_STALE_MEASURE_BATCH (84)` and zero cache mutation);
  4. `request_id` NEVER resets to `0` across batches and is permanently consumed upon batch acceptance.
- A partial response leaves the batch active while requests remain. Once an accepted response leaves no pending requests, retire the batch ID. Any further response for that ID, including an empty response, fails with `ERR_STALE_MEASURE_BATCH`. An initially empty batch accepts one empty response.
- **Exhaustion & Reset Contract:** Counters NEVER wrap from `0xFFFF_FFFF_FFFF_FFFF` back to `0` or `1`. If advancing `batch_id`, `request_id`, or `font_epoch` would exceed `U64_MAX_SENTINEL`, the call fails explicitly with `ERR_COUNTER_EXHAUSTED (83)` / `TEXT_STATUS_ERR`, requiring a clean instance reset (fresh state and empty cache).

### 8.3 Wire Layouts

Both frames use the 16-byte envelope (`magic="BRW1"`, `version=1`, `flags=0x0003`, `measure_kind: u8`, `measure_flags: u8 = 0`, `reserved: u16 = 0`, `payload_len: u32`).

#### `TEXT_MEASURE_BATCH_REQ (1)`

Header (32 bytes):
- `[0..8]` `batch_id: u64` (`> 0`)
- `[8..16]` `font_epoch: u64` (`> 0`)
- `[16..20]` `dpi_scale_milli: u32` (`> 0`)
- `[20..24]` `item_count: u32` (`<= MAX_TEXT_MEASURE_ITEMS = 4096`)
- `[24..28]` `round_index: u32` (`1 <= round_index <= MAX_TEXT_MEASURE_ROUNDS = 6`)
- `[28..32]` `req_batch_flags: u32` (bit 0: `TEXT_BATCH_FLAG_PAGED_CONTINUATION`; bits `[31:1]` MUST be `0`)

Followed by `item_count` variable-length entries (`36 + text_byte_len` bytes each):
- `[0..8]` `request_id: u64` (`> 0`)
- `[8..12]` `font_id: u32`
- `[12..16]` `size_milli: u32` (`> 0`)
- `[16..18]` `weight: u16`
- `[18..20]` `req_flags: u16` (`RTL=1, WHOLE_LINE=2, ELLIPSIS_CANDIDATE=4, CARET_PREFIX=8, GRAPHEME=16`; bits `[15:5]` MUST be `0`)
- `[20..24]` `features: u32`
- `[24..28]` `letter_spacing_milli: i32`
- `[28..32]` `reserved: u32 = 0`
- `[32..36]` `text_byte_len: u32` (`<= MAX_STRING_BYTES`)
- `[36 .. 36 + text_byte_len]` strict UTF-8 bytes

#### `TEXT_MEASURE_BATCH_RESP (2)`

Header (24 bytes):
- `[0..8]` `batch_id: u64` (`> 0`)
- `[8..16]` `font_epoch: u64` (`> 0`)
- `[16..20]` `item_count: u32` (`<= MAX_TEXT_MEASURE_ITEMS = 4096`)
- `[20..24]` `reserved: u32 = 0`

Followed by `item_count` fixed 40-byte entries:
- `[0..8]` `request_id: u64` (`> 0`)
- `[8..16]` `font_epoch: u64` (`> 0`)
- `[16..20]` `advance_milli: i32`
- `[20..24]` `ascent_milli: i32`
- `[24..28]` `descent_milli: i32`
- `[28..32]` `bbox_left_milli: i32`
- `[32..36]` `bbox_right_milli: i32`
- `[36..40]` `reserved: u32 = 0`

### 8.4 Contract 3 — Collision-Safe Exact UTF-8 Cache Key Excluding `avail_width`

`MeasureKey` = `(text_hash: u64, text_len: u32, font_id: u32, size_milli: u32, weight: u16, features: u32, letter_spacing_milli: i32, font_epoch: u64, rtl: bool)`.

- `avail_width` is **explicitly excluded** from `MeasureKey` so ancestor-width resizes reuse cached shaping metrics in **0 JS rounds** while invalidating node layout via `last_avail_width_milli != avail_width_milli`.
- Cache buckets store `Vec<CacheEntry { text_utf8: str, metrics: TextMetrics }>` and require exact UTF-8 byte equality on lookup so 64-bit hash collisions can NEVER cross-contaminate measurements.

### 8.5 Contract 4 — Opaque Generation-Safe Handle-Table Buffer Negotiation

See §10 for the full Wasm handle-table contract. When a serialized `TEXT_MEASURE_BATCH_REQ` or layout snapshot exceeds the destination handle's `capacity`:
1. The export returns `TEXT_STATUS_BUF_TOO_SMALL (2)` and records `required_bytes` (readable via `req_buf_size`).
2. JS allocates/grows an opaque handle with capacity `>= required_bytes`, reacquires `memory.buffer` views, and calls `copy_requests(instance, dst_handle)` without re-running layout.

### 8.6 Contract 5 — Dual `(byte_offset, utf16_offset)` & Terminal Newlines

- Every laid-out `LineResult` carries `(byte_start: u32, byte_end: u32, utf16_start: u32, utf16_end: u32, summed_width_milli: i32, shaped_width_milli: i32, line_height_milli: i32, flags: u32)`.
- Every `CaretPosition` carries `(byte_offset: u32, utf16_offset: u32, line_index: u32, x_milli: i32)`.
- Interior Arabic-joining caret prefix probes MUST append `U+200D` ZWJ to preserve medial contextual shaping and strictly monotonic caret coordinates.
- Terminal `\n`, `\r`, and `\r\n` MUST emit a trailing empty line (`TEXT_LINE_FLAG_TERMINAL_EMPTY`) and final end caret at `(byte_len, utf16_len, last_line_index, x_milli = 0)`.

### 8.7 Contract 6 — Lossless Bounded Paging & Round-Cap Honesty

- Overlong unbroken words containing `> MAX_MID_WORD_GRAPHEMES (256)` unique grapheme clusters MUST page uncached grapheme requests across consecutive bounded rounds (`TEXT_BATCH_FLAG_PAGED_CONTINUATION`) with zero dropped characters.
- If `MAX_TEXT_MEASURE_ROUNDS (6)` is reached before all measurements finish, layout commits a bounded fallback setting `TEXT_OUT_FLAG_FALLBACK_USED | TEXT_OUT_FLAG_ROUND_CAP_EXHAUSTED`, **MUST OMIT `TEXT_OUT_FLAG_WHOLE_LINE_VERIFIED`** (and omit `TEXT_LINE_FLAG_WHOLE_LINE_MEASURED` on unverified lines), and **MUST keep `node.dirty = true`**.

---

## 9. Authoritative Blood Scheduler & Canonical Tree Serialization

### 9.1 Per-Root Scheduler State

Each registered root tracks:

```text
RootSchedulerState {
    root_id: u32
    root_incarnation: u64
    structural_epoch: u64
    resize_epoch: u64
    alive: bool
    requires_resync: bool
    rebuilding: bool        // set by a resync, cleared by the next presented frame
    latest_applied_commit: u64
    last_bound_commit: u64  // host bookkeeping, not a wire field (§9.2)
    latest_presented_structural_epoch: u64
    latest_presented_resize_epoch: u64
    latest_presented_commit: u64
    viewport: (width_milli, height_milli, dpi_scale_milli)
    measured: bool          // set by the first measure of this mount, until the root closes
    settle_required: bool   // measuring components must run again before the next frame
    last_tree_event_seq: u64
    blocked_tree_event: Option<TreeEvent>
    pending_event_acks: Map<u64, (NodeId, u32)>
    active_measures: Map<u64, PendingMeasure> // request_id -> { structural_epoch, resize_epoch, commit_seq, node_id }
    staged_chunks: Option<ChunkStaging>
}
```

### 9.2 Authoritative Transition Preconditions

**Order.** Each JS thread submits commits, measures, presentation requests and transport aborts through one ordered lane. A root handles them in that order. An attempt is therefore settled before the next attempt, or a measure submitted after it, is handled. A measure waits only if the host has bound a commit and not yet delivered all of it. A root has no limit of its own on open measures, because the lane allows each JavaScript thread only one at a time (§9.7).

**Binding.** Before sending a commit, the host binds the attempt to `(root_id, root_incarnation, structural_epoch, commit_seq)`. Sequences are bound in order, and each gets one attempt that is never retried. All chunks of a commit share its binding. The binding is host state, separate from the frame bytes, and is not a wire field. The root remembers the last sequence it bound, and resync resets it to `0`.

**Who owns a failure.** Check the binding before the bytes:

- If the root is live, the binding matches its current mount and epoch, `requires_resync` is not set, and the sequence is bound but not yet applied, the attempt is *current*. Any failure rejects the bound sequence. This includes an unreadable header, a wrong root or incarnation in the bytes, a bad chunk or body, and a sequence or tree error. `CTRL_COMMIT_REJECTED` carries the bound `commit_seq` and the first error in §2.4 order, even when the bytes name another sequence.
- Otherwise the attempt fails locally. It sends no control and changes no root state, including staged chunks. A late frame from an earlier mount is one example. The next commit for the live mount can proceed normally.

For a current attempt, check the decoded `root_id`, then any active staging lock (§4.3). If no chunks are staged, check `root_incarnation` and `structural_epoch` next.

**Transport abort.** If all of an attempt cannot be delivered, the sender submits an abort with its binding. An abort of a current attempt rejects it as above with `ERR_TRUNCATED`. Any other abort does nothing.

**Rejection.** In one step, discard staged chunks, set `requires_resync`, and complete every unfinished measure once with `MEASURE_STATUS_CLOSED` and a zero rectangle. This ends the epoch: every other attempt bound in it now fails locally, so an epoch reports at most one rejection. Never replace a result that was already delivered, and ignore layout results that arrive later. Pending event acknowledgments stay until resync.

If the root is `rebuilding`, the rejection also closes it. `CTRL_COMMIT_REJECTED` still carries the original error. The same values would fail again, so the host does not retry. It sends `EV_CLOSE` after the rejection, because the rejection frame alone does not say that the root closed. A rejection on a new mount, or after the first frame of a rebuilt epoch, starts an ordinary recovery.

**Settling.** `measured` is set by the first `CTRL_MEASURE_REQ` that names the live root and mount, even one answered with `MEASURE_STATUS_CLOSED`. A root with `measured` gets `settle_required` from:

- a resize;
- a resync;
- a commit in which `OP_SET_HIDDEN` changes a node from hidden to visible;
- a measure that carries the current `structural_epoch` and an older `resize_epoch`, unless a frame for the current pair of epochs was already presented.

While it is set, a presentation needs `PRESENT_FLAG_NO_CORRECTION_NEEDED`. Presenting clears it. A measure or a commit does not, because neither shows that every component has run.

A root that never measured has nothing on screen that depends on the size. It may present with an older `resize_epoch` of the current structural epoch, and the frame is drawn at the current size. It counts for the epoch the request names, so JavaScript can still present the newer epoch once it has read that event, even if the size inside was replaced in between. Without this, a drag could make every request stale before it arrives. The first measure ends this. The later request may draw the same frame again, at most once per resize event read. Two such frames can follow each other when two requests wait in the lane (§9.7).

| Action | Required Preconditions | State Transition & Output | Rejection Behavior |
| --- | --- | --- | --- |
| **`Apply`** (Commit Batch) | The attempt is current; `root_id` and `root_incarnation` match; `requires_resync == false`; `structural_epoch` matches; if staging is active, binding and header match staged `(root_id, root_incarnation, structural_epoch, commit_seq, chunk_count, op_count)` BEFORE branching on `chunk_count`; chunks sequential; `commit_seq == latest_applied_commit + 1` and equals the bound sequence; wire decode + atomic tree/allocator validation pass. *(Does NOT check `resize_epoch`.)* | Commit tree + allocator atomically; `latest_applied_commit = commit_seq`; wake & resolve any pending future-commit `Measure` requests waiting on `<= commit_seq`; if the commit shows a hidden node and `measured` is set, set `settle_required = true`; emit `CTRL_COMMIT_ACCEPTED(acked_delete_seq = commit_seq, released_node_count, released_image_count)`. | An attempt that is not current fails locally. Otherwise roll back tree + allocator state; discard `staged_chunks`; latch `requires_resync = true`; close every pending `Measure`; emit `CTRL_COMMIT_REJECTED(bound commit_seq, error_code, failed_op_index, requires_resync = 1)`; if `rebuilding`, close the root. |
| **`Measure`** (`CTRL_MEASURE_REQ`) | `alive == true`; `root_id` and `root_incarnation` match; `structural_epoch == root.structural_epoch`; `resize_epoch == root.resize_epoch`; `request_id` absent from `active_measures` (§7); `requires_resync == false`; `commit_seq` at most the last bound sequence. Check in this order. A request that no frame can carry (§7), such as one with `commit_seq` 0, is refused before all else. | Set `measured = true` once the root and mount match. If `commit_seq > latest_applied_commit`, enqueue in `active_measures` waiting until `Apply(commit_seq)` completes (or until closed by a rejected commit, `Resize`, or `Close`). Once `commit_seq <= latest_applied_commit`, verify `node_id` is live with matching generation, compute layout rect, and reply `CTRL_MEASURE_REPLY(MEASURE_STATUS_OK, rect)`. | Closed/incarnation/stale `structural_epoch`/stale `resize_epoch` -> `MEASURE_STATUS_CLOSED`, and a stale `resize_epoch` may set `settle_required` as above; a request that no frame can carry, or a duplicate outstanding ID -> local `ERR_INVALID_HEADER_FIELD` with no reply or state change; `requires_resync` -> `MEASURE_STATUS_CLOSED`; `commit_seq` above the last bound sequence -> `MEASURE_STATUS_CLOSED`, because no submitted commit can satisfy it; missing/stale `node_id` once applied -> `MEASURE_STATUS_INVALID_NODE`. |
| **`Present`** (`CTRL_PRESENT_AUTH`) | `alive == true`; `root_id` and `root_incarnation` match; `requires_resync == false`; `structural_epoch == root.structural_epoch`; `resize_epoch == root.resize_epoch`, or `0 < resize_epoch < root.resize_epoch` if `measured == false`; `commit_seq == latest_applied_commit` (`> 0`); `(structural_epoch, resize_epoch, commit_seq) > (latest_presented_structural_epoch, latest_presented_resize_epoch, latest_presented_commit)` lexicographically; AND either `settle_required == false` OR `PRESENT_FLAG_NO_CORRECTION_NEEDED` is set. | Advance `(latest_presented_structural_epoch, latest_presented_resize_epoch, latest_presented_commit) = (structural_epoch, resize_epoch, commit_seq)`, as the request names them; clear `settle_required = false` and `rebuilding = false`; authorize frame presentation. The frame is drawn at the viewport of this moment, even if a held size (§9.6) is admitted before the next entry. | Stale `structural_epoch` -> `ERR_STALE_STRUCTURAL_EPOCH`; `commit_seq > latest_applied_commit` -> `ERR_COMMIT_NOT_APPLIED`; `resize_epoch` 0 or above the root's, or below it if `measured`, or `commit_seq < latest_applied_commit` or already presented -> `ERR_STALE_PRESENT_AUTH`; `settle_required` without the flag -> `ERR_PRESENT_SUPPRESSED`. |
| **`Resize`** (`EV_RESIZE`) | `alive == true`; `root_id` and `root_incarnation` match; `old_resize_epoch == root.resize_epoch`; `new_resize_epoch == old_resize_epoch + 1`. | `resize_epoch = new_resize_epoch`; update viewport geometry; cancel every active `Measure` on `old_resize_epoch` with `MEASURE_STATUS_CLOSED`; if `measured`, set `settle_required = true`. A root that never measured can present at once. The host decides when to submit a resize (§9.6). | Closed, wrong root ID or incarnation mismatch -> `ERR_ROOT_CLOSED` / `ERR_ROOT_MISMATCH` / `ERR_STALE_INCARNATION`; invalid epoch jump -> `ERR_INVALID_HEADER_FIELD`; no next epoch or event sequence -> close the root (§3.4). |
| **`Replace size`** (host call, no frame) | `alive == true`, and JavaScript has not read the event for the current `resize_epoch` (§9.6). | Update viewport geometry only. No measure or presentation has named this epoch yet. | The host does not call it otherwise. |
| **`Resync`** (host call, no frame) | It names a `root_id`, `root_incarnation` and `structural_epoch`. `alive == true`; `requires_resync == true`; all three match the root. | Atomically: increment `structural_epoch += 1`; clear `requires_resync = false`; set `rebuilding = true`; reset `latest_applied_commit`, `acked_delete_seq` and the last bound sequence to `0`; if `measured`, set `settle_required = true`; clear retained tree nodes/children/props/styles/a11y, the blocked event and pending acknowledgments; clear non-retired allocator slots while **strictly preserving every `SLOT_STATE_RETIRED` (`0xFFFF_FFFF`) slot record** for the remainder of `root_incarnation`. Keep `measured`, `resize_epoch`, the event sequence and the last presented frame. The rejection already closed every measure and discarded staged chunks. | Any precondition fails -> local no-op that changes nothing. `structural_epoch == U64_MAX_SENTINEL` -> close the root with `ERR_COUNTER_EXHAUSTED` (§3.4). |
| **`Close`** (`EV_CLOSE`) | Root is live and both `root_id` and `root_incarnation` match. | Set `alive = false`; discard `staged_chunks`; cancel all active `Measure` requests with `MEASURE_STATUS_CLOSED`; release retained tree, images, a11y nodes, and retired slot table for this `root_incarnation`. | Reject a closed root, wrong root ID or old incarnation with `ERR_ROOT_CLOSED`, `ERR_ROOT_MISMATCH` or `ERR_STALE_INCARNATION` respectively. Preserve all state on rejection. |

### 9.3 Resync Recovery Contract

Once `CTRL_COMMIT_REJECTED (requires_resync = 1)` fires, `root.requires_resync` stays `true` and tree and allocator state stay unchanged. Every other attempt in the old `structural_epoch` fails locally with `ERR_RESYNC_REQUIRED (45)` and sends no control. New measures close at once. Recovery requires either:
1. One resync that names the failed epoch (`structural_epoch += 1`), which resets `commit_seq` to restart at `1`, clears tree state, **preserves permanently retired `0xFFFF_FFFF` slot indices**, and allows fresh `(structural_epoch, resize_epoch, commit_seq = 1)` presentation because presentation ordering is lexicographic over `(structural_epoch, resize_epoch, commit_seq)`, OR
2. Closing the root (`EV_CLOSE`) and remounting with a strictly greater `root_incarnation`.

A repeated or late resync does nothing, so it cannot disturb a rebuilt tree. The rebuild sends the whole tree from `commit_seq = 1`. An empty tree sends one commit with no operations, which can then be presented. Until that first presentation, tree events are refused (§6.2) and another rejection closes the root.

On a root that has measured, the first frame of the new epoch also needs `PRESENT_FLAG_NO_CORRECTION_NEEDED`, because the rebuilt tree may hold a layout measured at an older size.

### 9.4 Canonical Retained-Tree Serialization (`CANONICAL_TREE_VERSION = 1`) & 64-Bit Hash

To prove differential parity (native Blood vs Blood VM vs Wasm vs JS) and bit-exact rollback independent of internal `Map` bucket ordering, memory addresses, or `Vec` capacities, the canonical tree byte stream is strictly defined as:

1. **Header:**
   `magic("BRCT", 4B)`, `canonical_version(u32 = 1)`, `root_id(u32)`, `root_incarnation(u64)`, `structural_epoch(u64)`, `latest_applied_commit(u64)`, `root_child_count(u32)`, `root_children[0..root_child_count]` (`NodeId` in visual order), `detached_root_count(u32)`, `detached_roots[0..detached_root_count]` (`NodeId` sorted strictly ascending by `(index, gen)`), `total_live_nodes(u32)`.
2. **Canonical Node Order:**
   - First, depth-first pre-order traversal of `root_children` (left-to-right at every parent);
   - Next, depth-first pre-order traversal of each detached live root in ascending `(index, gen)` order.
   Every live node appears exactly once.
3. **Per-Node Canonical Bytes:**
   - `node_id: NodeId`, `parent_id: OptNodeId`, `kind: u8`, `flags: u8`, `reserved: u16 = 0`
   - `child_count: u32` + `children[0..child_count]` (`NodeId` in visual order)
   - `text: Utf8Str`
   - `edit_rev: u64`, `synced_edit_rev: u64`, `sel_start_utf8: u32`, `sel_end_utf8: u32`, `sel_start_utf16: u32`, `sel_end_utf16: u32`
   - `style_table_version: u32`, `style_table_id: u32`
   - `style_override_count: u32` + overrides sorted strictly ascending by `prop_id: u16` (each encoded as `(prop_id, val_kind, canonical_val_bytes)`)
   - `prop_count: u32` + props sorted strictly ascending by raw UTF-8 byte lexicographic order of `key` (each encoded as `(key: Utf8Str, val_kind: u8, canonical_val_bytes)`). Any IEEE-754 `f64` NaN MUST be normalized to `CANONICAL_NAN_BITS (0x7FF8_0000_0000_0000)` before serialization.
   - `capture_mask: u32`, `bubble_mask: u32`, `passive_mask: u32`, `prevent_default_mask: u32`
   - `a11y_present: u8`, `role: u8`, `reserved: u16 = 0`, `state_flags: u32`, `label: Utf8Str`, `value: Utf8Str`, `description: Utf8Str`, `labelled_by: OptNodeId`, `described_by: OptNodeId`, `controls: OptNodeId`, `active_descendant: OptNodeId`.
4. **64-Bit Canonical Hash:**
   **FNV-1a 64-bit** (`offset_basis = 0xCBF29CE484222325`, `prime = 0x00000100000001B3`) computed byte-by-byte over the entire canonical stream.

### 9.5 Separate Allocator / Debug Snapshot Requirement for Rollback Proofs

Because the canonical tree hash serializes live tree semantics rather than free lists or retired slots, rollback verification MUST assert equality of BOTH:
1. `canonical_tree_hash(tree)` (64-bit FNV-1a over §9.4), AND
2. `allocator_snapshot(allocator)`: `(high_water_index: u32, slots)` with one entry per index ever used, in ascending order. An index that was skipped has none, and a resync keeps only the retired ones (§3.3). Each entry is `(index: u32, gen: u32, state: u8 { Live=1, PendingDeleteAck=2, Reusable=3, Retired=4 }, delete_commit_seq: u64)`.

### 9.6 Sizes and Fonts on One JavaScript Thread

The host decides when a new size or font reaches Blood, and holds what has to wait. Blood takes each one it is given in a single step and never waits. In the reference model, `RootSim` is Blood's part and `ThreadSim` is the host's.

| Part | Keeps | Does |
| --- | --- | --- |
| Blood, per root | `resize_epoch`, `viewport`, `measured`, `settle_required` | `Resize`, `Replace size`, and the checks on measures and presentations (§9.2) |
| Host, per root | One unread `EV_RESIZE`, and one held size | Admits, replaces, holds and discards sizes |
| Host, per thread | `font_epoch`, one waiting font, and one unread `CTRL_FONT_EPOCH` | Changes the font for all roots at once |

**Sizes.** A new size, including a DPI change, does one of these:

1. If JavaScript has not read the root's last `EV_RESIZE`, the new size replaces the one inside it. The event keeps its epoch, `event_seq`, timestamp and place in the queue. The host also passes the size to Blood with `Replace size`.
2. Otherwise, if a font is waiting or the root cannot take a new layout, the host holds it. It replaces a size that is already held.
3. Otherwise the host admits it: Blood runs `Resize`, and the new `EV_RESIZE` is unread. Its `timestamp_us` is the time when the size came, also if the host held it first. Its `event_seq` is above every one the root has given out, including that of a tree event that still waits for space (§6.2). JavaScript may therefore read a retried tree event after a resize event with a higher sequence.

A root **can take a new layout** when it has no unread `EV_RESIZE`, and either `settle_required` is clear or the root needs a resync. After a rejection nothing from the epoch can be presented, and the rebuild measures again. The resync then sets `settle_required` on a root that has measured, so it cannot take one again until it presents.

The host admits a held size before the next lane entry once the root can take it. If a font is waiting, the size goes with the font instead. Closing the root discards the held size and the unread event. That includes a rebuild that fails.

**Fonts.** A new font or a fallback change is a resize of every open root on the thread, at an unchanged size unless one is held. If the font cannot change at once, it waits. A newer font replaces it and keeps the notes below.

When a font starts waiting, and then after every lane entry, read and close, the host notes each open root that can take a new layout. A noted root stays noted, even if it must settle again. The notes are cleared when the font changes. A root mounted during the wait can take a new layout at once, so it is noted too.

The font changes at the first point between two lane entries where:

- every open root is noted;
- no root has an unfinished measure, so a measure always finishes with the font it started with;
- JavaScript has read the last `CTRL_FONT_EPOCH`.

The change is one step. The host advances `font_epoch` by one, sends `CTRL_FONT_EPOCH`, and then admits a size for every open root in the order they were mounted: the held one if there is one, or else the current one, with the time when the font came. Every root gets a new `resize_epoch`. A root without one left closes (§3.4), and the others still change. Until this step, all layout and measuring uses the old font.

JavaScript reads `CTRL_FONT_EPOCH` before any `EV_RESIZE` from the same step. It may read the resize events of different roots in any order. A root whose event it has not read cannot measure with the new font, because its measures still name the old `resize_epoch`.

Each root delays the font only until its first point without an unread event and without a need to settle. New sizes are held during the wait, so a noted root cannot get another unread event. A root that must settle again when the font changes has at most two queued presentations (§9.7). They name the old `resize_epoch` and are refused. The root then reads its resize event, measures and presents again. No frame measured with the old font is presented after the change.

If `font_epoch` is already `U64_MAX_SENTINEL`, the change fails with `ERR_COUNTER_EXHAUSTED` (§8.2) and the old font stays.

### 9.7 The Lane and Its Reserved Space

Everything that a JavaScript thread sends for its roots goes through one ordered lane. The host handles its entries one at a time, in the order they were sent. In the reference model, `LaneSim` is this part of the host. It uses `ThreadSim` (§9.6) for sizes and fonts.

The host reserves all the space below in advance. If it cannot, the mount fails. Afterwards, only a commit in parts needs more memory.

| Space | For | When it is taken |
| --- | --- | --- |
| Transfer slots, at least one | Thread | `sendChunk` waits until the host frees one |
| One buffer for a commit in parts | Thread | There is only one such commit at a time |
| One measure and its reply | Thread | JavaScript waits for the reply, so there is no second one |
| One unread `CTRL_FONT_EPOCH` and one waiting font | Thread | §9.6 |
| Tree events that JavaScript has not read | Thread | The next event is refused |
| Two presentation requests | Root | The second is replaced |
| One abort | Root | It is replaced |
| One resync and one close | Root | JavaScript sends no second one before the first is handled |
| One acceptance, one rejection and one `EV_CLOSE` | Root | Acceptances merge. There is only one of each of the others |
| One unread `EV_RESIZE` and one held size | Root | §9.6 |

A root is one mount here. The same `root_id` can be mounted again while the lane still has entries of its last mount, and the new mount has space of its own. The space of a mount is free when the mount is closed, JavaScript has closed it or read its `EV_CLOSE`, and the lane has no entry for it.

**What JavaScript sends.** Only `sendChunk` can wait for the host to free space, and handling any chunk frees some without JavaScript. A call for a root that is closed changes nothing in the lane, not even an entry that it would replace, and a measure for one returns `CLOSED`. A measure that no frame can carry (§7) also returns `CLOSED`, because JavaScript waits for its answer.

- **Chunk.** It travels with the binding of its attempt (§9.2). JavaScript sends all chunks of a commit without another entry in between, or stops and aborts it. If the next entry is not a chunk with the binding of the unfinished commit, the host first aborts that commit with `ERR_TRUNCATED`. This also holds when the entry is for another root. The abort and the entry are one step. Only after it does the host free the space of a root that the abort closed, and change a font that waited for that root. If the entry is a measure, the space is free while it runs, but the font waits until it is done. A chunk with the right binding always goes to Blood, which finds repeated and missing ones (§4.3).
- **Abort.** JavaScript aborts at most once per epoch. An abort that still waits when the next one is sent belongs to an ended epoch, so the host removes it.
- **Presentation.** The first request that waits keeps its place. If two wait, a newer one removes the second and goes to the end of the lane. If it replaced the first, JavaScript could keep sending commits and no frame would ever be presented. It cannot take the place of the second, because it would then run before the commit it names. As JavaScript asks after every commit, two presented frames are at most one more commit apart than there are slots.
- **Close.** JavaScript is done with the root at once and reads nothing more from it. The host handles the entries before the close, then closes the root and sends no `EV_CLOSE`. In the meantime it refuses events for the root with `ERR_ROOT_CLOSED` and does not close it for a reason of its own. It still applies sizes and fonts, which nobody hears of.

**The buffer.** Blood sees a chunk only when the host can keep it. A commit in one chunk needs no buffer. A frame belongs to a longer commit if it has room for a header and its `chunk_count` field is above 1, whatever else is wrong with it. For such a frame, the buffer must fit the payload bytes it holds plus this whole frame, so the largest commit needs `MAX_COMMIT_PAYLOAD_BYTES + COMMIT_HEADER_BYTES`. If it cannot grow that far, the host aborts the commit instead, which rejects it with `ERR_TRUNCATED`. The host then frees the slot in either case.

**What JavaScript reads.** For each root, the host gives the first of these that it has:

1. `CTRL_FONT_EPOCH`, which any root of the thread may read that JavaScript has not closed;
2. the acceptance;
3. the rejection;
4. `EV_CLOSE`;
5. the tree event or `EV_RESIZE` with the lower `event_seq`.

An unread acceptance takes the newer `commit_seq` and `acked_delete_seq` of the next one, and adds its release counts. A count stops at `0xFFFF_FFFF`. JavaScript reads the acceptance before the rejection, and sends a resync only after it has read the rejection. So an acceptance never covers two epochs, and JavaScript knows which deletes were applied before it rebuilds.

**Tree events.** The host takes space for an event before Blood sees it. Without space it refuses the event with `ERR_LIMIT_EXCEEDED`, and Blood records neither the event nor an acknowledgment for it. An event that Blood holds until there is room for its acknowledgment (§6.2) uses no space while it waits, and needs some when it is offered again. The space is free again when JavaScript reads the event, a commit replaces what it says (see Typed text), or the root closes. A full event pool never delays the lane.

**Typed text.** The host sends what the user typed as an optimistic `EV_INPUT` (§6.1), in a dispatch that names the new text, the new selection and the next `edit_rev`. If only the selection is new, `edit_rev` stays the same. If the dispatch was delivered, the host stores exactly these with `recordLocalEdit`, once for each such event and also when only the selection is new. It does so in the same turn, and holds the same lock if JavaScript has a thread of its own, so that no commit comes in between. Text and selection of a commit with an older `ack_edit_rev` then change nothing (§5.8, §5.12). If the event was refused, the host stores nothing. A root that is closed for JavaScript or the host, or a node that is not live, makes the call do nothing.

JavaScript reads an acceptance before the events that came before it, so the host has to say which carets the commit replaced. When it accepts a commit, it drops each unread optimistic `EV_INPUT` of that root that has the `edit_rev` of its live node, but another text or selection than the node has now. Either the commit replaced them, or a later unread event names the ones of now. An event with an older `edit_rev` stays, so JavaScript hears of every revision. The room of a dropped event is free again, and its `event_seq` is not used again. JavaScript therefore takes text and selection of an event with a newer `edit_rev` than it knows. With the same `edit_rev`, it takes the selection only if it has read the acceptance of the last commit in which it sent a selection for this node and revision. Otherwise that commit will still replace the selection.

**Closing.** However a root closes, any wait for it ends at once: a waiting measure returns `CLOSED`, and `sendChunk` returns. Its unread tree events and its sizes are dropped. Its acceptance and rejection stay until JavaScript has read them, followed by `EV_CLOSE`. Entries that are still in the lane do nothing. If Blood closed the root, its `close_reason` is `CLOSE_REASON_SYSTEM_SHUTDOWN`. If the host did, it gives the reason. The `timestamp_us` of `EV_CLOSE` is 0 either way.

**Browser.** The host shares its thread with JavaScript and can never wait. Each call handles its entry before it returns, so one slot is enough.

---

## 10. Opaque Generation-Safe Wasm Handle-Table Contract

To replace raw linear-memory pointer passing across the JS/Wasm ABI boundary in Phase 1 (`T1.4`), all Wasm transfer buffers are managed through a Blood-owned handle table:

```text
HandleId {
    handle_index: u32   // 1 ..= MAX_HANDLES_PER_INSTANCE (0 reserved for null)
    handle_gen: u32     // 1 ..= 0xFFFF_FFFF (0 reserved; retired at 0xFFFF_FFFF, never wraps)
}

HandleEntry {
    handle_index: u32
    handle_gen: u32
    owner: u8           // 0=Released, 1=HostWritable, 2=WasmOwned, 3=HostReadable
    offset: u32         // linear memory byte offset (16-byte aligned)
    capacity: u32       // allocated capacity in bytes
    init_len: u32       // initialized readable byte count (0 <= init_len <= capacity)
}
```

### Rules & Export Surface

1. **No Raw Host Pointer Parameters:** Wasm exports accept `(handle_index: u32, handle_gen: u32)` pairs (never arbitrary raw pointers to free or write).
2. **Handle Allocation & Metadata Query:**
   - `breact_web_buf_alloc(instance, capacity: u32) -> (handle_index, handle_gen)` allocates a Blood-owned 16-byte-aligned backing slice (`capacity > 0`, table count `<= MAX_HANDLES_PER_INSTANCE`) in `HANDLE_OWNER_HOST_WRITABLE (1)` with `init_len = 0`.
   - `breact_web_buf_info(instance, handle_index, handle_gen)` returns `(offset, capacity, init_len, owner)` so JS MUST reacquire a fresh `Uint8Array(memory.buffer, offset, capacity)` after every allocating Wasm call (safe across `memory.grow`).
3. **Publishing Host-Written `init_len` & Ownership Transitions:**
   - After JS writes `written_len` bytes into `[offset .. offset + written_len)`, JS commits the initialized length via `breact_web_buf_commit_write(instance, handle_index, handle_gen, written_len)` (or passes `written_len` directly to a consuming export). Blood validates `owner == HANDLE_OWNER_HOST_WRITABLE` and `written_len <= capacity` (else `ERR_LIMIT_EXCEEDED`), sets `init_len = written_len`, transitions `owner -> HANDLE_OWNER_WASM_OWNED (2)` for the duration of the consuming call (`commit_apply`, `text_supply`), and restores `HANDLE_OWNER_HOST_WRITABLE (1)` on return.
   - Producing exports validate `owner == HANDLE_OWNER_HOST_WRITABLE`, write up to `capacity` bytes, set `init_len = bytes_written`, and transition `owner -> HANDLE_OWNER_HOST_READABLE (3)`. Calling `breact_web_buf_reset_writable(instance, handle_index, handle_gen)` resets `init_len = 0` and returns a `HostReadable` handle to `HostWritable` for reuse.
4. **Separate Oversized Buffer Negotiation Paths (Text Request Batches vs Layout Snapshots):**
   - **Pre-layout text request batch (`TEXT_MEASURE_BATCH_REQ`):** When `prepare` or `layout` needs text measurements and `dst_handle.capacity < required_bytes`, it returns `TEXT_STATUS_BUF_TOO_SMALL (2)` without mutating `dst_handle`. JS queries `breact_web_text_req_buf_size(instance)` -> allocates a new handle `>= required_bytes` -> calls `breact_web_text_copy_requests(instance, dst_idx, dst_gen)` to copy the already-serialized request batch without re-running layout.
   - **Oversized layout snapshots (`read_layout`):** When `breact_web_read_layout(instance, node_id, dst_idx, dst_gen)` encounters `dst_handle.capacity < required_bytes`, it returns `TEXT_STATUS_BUF_TOO_SMALL (2)` and exposes exact `required_bytes` via `breact_web_layout_buf_size(instance, node_id)`. JS allocates an independent layout destination handle `>= required_bytes` and retries `breact_web_read_layout`, keeping text-request and layout-snapshot buffers strictly decoupled.
5. **Handle Release & Typed Rejection Codes:**
   - `breact_web_buf_free(instance, handle_index, handle_gen)` validates index + generation + non-`WasmOwned` state, frees linear memory once, increments `handle_gen` (permanently retiring the slot at `0xFFFF_FFFF` without wraparound), and sets `owner = HANDLE_OWNER_RELEASED (0)`, `offset = 0`, `capacity = 0`, `init_len = 0`.
   - Out-of-range or released handle index -> `ERR_HANDLE_INVALID (85)`.
   - Stale or mismatched `handle_gen` (including `handle_gen == 0`) -> `ERR_HANDLE_GEN_MISMATCH (86)`.
   - Wrong handle `owner` state (e.g., passing `HostReadable` to `commit_write`, or freeing `WasmOwned`) -> `ERR_HANDLE_OWNER_MISMATCH (87)`.
