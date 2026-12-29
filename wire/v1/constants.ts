// Generated from `wire/v1/schema.json` by `scripts/gen-wire-constants.mjs`.
// Do not edit manually; run `node scripts/gen-wire-constants.mjs`.

// --- Outer envelope, identity, and canonical hash constants ---

/** ASCII 'B' — byte 0 of WIRE_MAGIC. */
export const WIRE_MAGIC_B0: number = 0x42;
/** ASCII 'R' — byte 1 of WIRE_MAGIC. */
export const WIRE_MAGIC_B1: number = 0x52;
/** ASCII 'W' — byte 2 of WIRE_MAGIC. */
export const WIRE_MAGIC_B2: number = 0x57;
/** ASCII '1' — byte 3 of WIRE_MAGIC. */
export const WIRE_MAGIC_B3: number = 0x31;
/** Little-endian u32 representation of "BRW1". */
export const WIRE_MAGIC_U32: number = 0x31575242;
/** Frozen Wire Protocol V1 version number. */
export const WIRE_VERSION: number = 1;
/** Lower 4 bits of envelope flags carrying the frame kind discriminator. */
export const FRAME_KIND_MASK: number = 0x000F;
/** Upper 12 bits of envelope flags; MUST be 0 in V1. */
export const FRAME_FLAGS_RESERVED_MASK: number = 0xFFF0;
/** Common prefix bytes across all frames: magic(4) + version(2) + flags(2). */
export const ENVELOPE_PREFIX_BYTES: number = 8;
/** Header bytes for Event, Control, and TextMeasure frames. */
export const ENVELOPE_HEADER_BYTES: number = 16;
/** Exact packed header byte length of a Commit Batch frame. */
export const COMMIT_HEADER_BYTES: number = 60;
/** Encoded byte width of NodeId { index: u32, gen: u32 }. */
export const NODE_ID_BYTES: number = 8;
/** Index component of the sole canonical null NodeId. */
export const NULL_NODE_INDEX: number = 0;
/** Reserved generation 0; valid only when index == 0. */
export const NULL_NODE_GEN: number = 0;
/** Maximum slot generation; slots freed at MAX_NODE_GEN retire permanently until root_incarnation closes. */
export const MAX_NODE_GEN: number = 0xFFFFFFFF;
/** Sentinel failed_op_index for frame/header/root-level errors outside a specific operation. */
export const NO_OP_INDEX: number = 0xFFFFFFFF;
/** Little-endian u32 representation of "BRCT" canonical tree serialization magic. */
export const CANONICAL_TREE_MAGIC_U32: number = 0x54435242;
/** Frozen canonical retained-tree serialization format version. */
export const CANONICAL_TREE_VERSION: number = 1;
/** FNV-1a 64-bit offset basis for canonical tree hashing. */
export const FNV1A_64_OFFSET_BASIS: bigint = 0xCBF29CE484222325n;
/** FNV-1a 64-bit prime for canonical tree hashing. */
export const FNV1A_64_PRIME: bigint = 0x00000100000001B3n;
/** Canonical IEEE-754 quiet NaN bit pattern for canonical tree hashing. */
export const CANONICAL_NAN_BITS: bigint = 0x7FF8000000000000n;
/** Maximum monotonic u64 counter value; incrementing past this fails with ERR_COUNTER_EXHAUSTED. */
export const U64_MAX_SENTINEL: bigint = 0xFFFFFFFFFFFFFFFFn;

// --- Commit batch header byte offsets (60-byte packed header) ---

/** Byte offset of magic (4 bytes) in commit batch header. */
export const COMMIT_OFF_MAGIC: number = 0;
/** Byte offset of version (u16) in commit batch header. */
export const COMMIT_OFF_VERSION: number = 4;
/** Byte offset of flags (u16) in commit batch header. */
export const COMMIT_OFF_FLAGS: number = 6;
/** Byte offset of root_id (u32) in commit batch header. */
export const COMMIT_OFF_ROOT_ID: number = 8;
/** Byte offset of root_incarnation (u64) in commit batch header. */
export const COMMIT_OFF_ROOT_INCARNATION: number = 12;
/** Byte offset of structural_epoch (u64) in commit batch header. */
export const COMMIT_OFF_STRUCTURAL_EPOCH: number = 20;
/** Byte offset of commit_seq (u64) in commit batch header. */
export const COMMIT_OFF_COMMIT_SEQ: number = 28;
/** Byte offset of tx_group_id (u64, must be 0 in V1) in commit batch header. */
export const COMMIT_OFF_TX_GROUP_ID: number = 36;
/** Byte offset of chunk_index (u32) in commit batch header. */
export const COMMIT_OFF_CHUNK_INDEX: number = 44;
/** Byte offset of chunk_count (u32) in commit batch header. */
export const COMMIT_OFF_CHUNK_COUNT: number = 48;
/** Byte offset of op_count (u32) in commit batch header. */
export const COMMIT_OFF_OP_COUNT: number = 52;
/** Byte offset of payload_len (u32) in commit batch header. */
export const COMMIT_OFF_PAYLOAD_LEN: number = 56;

// --- Event, Control, and TextMeasure envelope byte offsets (16-byte packed header) ---

/** Byte offset of magic (4 bytes) in Event/Control/TextMeasure header. */
export const ENV_OFF_MAGIC: number = 0;
/** Byte offset of version (u16) in Event/Control/TextMeasure header. */
export const ENV_OFF_VERSION: number = 4;
/** Byte offset of flags (u16) in Event/Control/TextMeasure header. */
export const ENV_OFF_FLAGS: number = 6;
/** Byte offset of kind discriminator (u8) in Event/Control/TextMeasure header. */
export const ENV_OFF_KIND: number = 8;
/** Byte offset of sub_flags (u8) in Event/Control/TextMeasure header. */
export const ENV_OFF_SUB_FLAGS: number = 9;
/** Byte offset of reserved (u16, must be 0) in Event/Control/TextMeasure header. */
export const ENV_OFF_RESERVED: number = 10;
/** Byte offset of payload_len (u32) in Event/Control/TextMeasure header. */
export const ENV_OFF_PAYLOAD_LEN: number = 12;

// --- Hard protocol size and count limits ---

/** Default 64 KiB desktop 3-buffer pool slot capacity. */
export const POOL_BUFFER_DEFAULT_BYTES: number = 65536;
/** Maximum byte size of one Commit Batch chunk frame (header + payload). */
export const MAX_CHUNK_FRAME_BYTES: number = 65536;
/** Maximum payload byte size of one Commit Batch chunk (65536 - 60). */
export const MAX_CHUNK_PAYLOAD_BYTES: number = 65476;
/** Maximum number of chunks allowed in one atomic multi-chunk commit. */
export const MAX_CHUNKS_PER_COMMIT: number = 256;
/** Maximum reassembled payload bytes across all chunks of one commit (256 * 65476). */
export const MAX_COMMIT_PAYLOAD_BYTES: number = 16761856;
/** Maximum payload bytes for Event, Control, or TextMeasure frames (16 MiB). */
export const MAX_FRAME_PAYLOAD_BYTES: number = 16777216;
/** Maximum operations allowed in a single commit batch. */
export const MAX_OPS_PER_COMMIT: number = 65536;
/** Maximum byte length of a single UTF-8 string field (4 MiB). */
export const MAX_STRING_BYTES: number = 4194304;
/** Maximum prop entries in a single OP_SET_PROPS operation. */
export const MAX_PROPS_PER_OP: number = 1024;
/** Maximum dynamic style overrides in a single OP_SET_STYLE operation. */
export const MAX_STYLE_OVERRIDES_PER_OP: number = 512;
/** Maximum outstanding preventable events per root before dispatch backpressure. */
export const MAX_PENDING_EVENT_ACKS: number = 256;
/** Required nonzero capture-time structural_epoch u64 after EV_POINTER through EV_FOCUS bodies. */
export const TREE_EVENT_TRAILER_BYTES: number = 8;
/** Maximum measurement items in one TEXT_MEASURE_BATCH_REQ or RESP frame. */
export const MAX_TEXT_MEASURE_ITEMS: number = 4096;
/** Hard deterministic upper bound on pre-layout JS text measurement rounds per pass. */
export const MAX_TEXT_MEASURE_ROUNDS: number = 6;
/** Maximum unique grapheme probes paged per round for overlong unbroken tokens. */
export const MAX_MID_WORD_GRAPHEMES: number = 256;
/** Maximum grapheme prefix ellipsis probes per overflowing line. */
export const MAX_ELLIPSIS_PROBES: number = 128;
/** Maximum live opaque transfer buffer handles per Wasm instance. */
export const MAX_HANDLES_PER_INSTANCE: number = 65536;

// --- Outer envelope frame kind discriminators ---

/** JS-to-Blood atomic commit batch frame (60-byte header). */
export const FRAME_KIND_COMMIT: number = 0;
/** Host-to-JS input and lifecycle event frame (16-byte header). */
export const FRAME_KIND_EVENT: number = 1;
/** Bidirectional protocol control and reply frame (16-byte header). */
export const FRAME_KIND_CONTROL: number = 2;
/** Pre-layout batched text measurement request/response frame (16-byte header). */
export const FRAME_KIND_TEXT_MEASURE: number = 3;

// --- Commit mutation opcodes ---

/** Create a detached node with JS-allocated NodeId, NodeKind, and initial flags. */
export const OP_CREATE_NODE: number = 1;
/** Attach a detached child under parent before before_sibling (or append if null). */
export const OP_INSERT_BEFORE: number = 2;
/** Reorder or reparent an existing child under parent before before_sibling. */
export const OP_MOVE_BEFORE: number = 3;
/** Unlink child from parent without deleting its subtree. */
export const OP_REMOVE_CHILD: number = 4;
/** Unlink if attached and recursively delete node and descendants on commit. */
export const OP_DELETE_SUBTREE: number = 5;
/** Patch or replace typed node properties (string/int64/float64/bool/null/remove). */
export const OP_SET_PROPS: number = 6;
/** Bind static Tailwind style table entry and/or apply dynamic inline style overrides. */
export const OP_SET_STYLE: number = 7;
/** Update UTF-8 text content of a text-bearing node with optional ack_edit_rev. */
export const OP_SET_TEXT: number = 8;
/** Toggle Suspense hidden flag while preserving full subtree state. */
export const OP_SET_HIDDEN: number = 9;
/** Set capture, bubble, passive, and prevent_default event bitmasks. */
export const OP_SET_EVENT_MASK: number = 10;
/** Set, patch, or clear ARIA role, labels, states, and generation-safe relation refs. */
export const OP_SET_A11Y: number = 11;
/** Reconcile controlled text selection (UTF-8 + UTF-16) and IME composition state. */
export const OP_SET_EDIT_STATE: number = 12;
/** Acknowledge masked event sequence number and preventDefault disposition. */
export const OP_EVENT_ACK: number = 13;

// --- Retained tree node kinds ---

/** Generic layout and visual box container. */
export const NODE_KIND_VIEW: number = 1;
/** Block or inline text container node. */
export const NODE_KIND_TEXT: number = 2;
/** Inline styled text span node. */
export const NODE_KIND_TEXT_SPAN: number = 3;
/** Raster image node. */
export const NODE_KIND_IMAGE: number = 4;
/** Vector SVG graphic node. */
export const NODE_KIND_SVG: number = 5;
/** Immediate-mode custom drawing canvas node. */
export const NODE_KIND_CANVAS: number = 6;
/** Single-line editable text input node. */
export const NODE_KIND_INPUT: number = 7;
/** Multi-line editable text input node. */
export const NODE_KIND_TEXT_AREA: number = 8;
/** Scrollable viewport container node. */
export const NODE_KIND_SCROLL_VIEW: number = 9;
/** Logical overlay/portal subtree root node. */
export const NODE_KIND_PORTAL: number = 10;
/** Non-visual logical grouping container node. */
export const NODE_KIND_FRAGMENT_ROOT: number = 11;

// --- Initial node flags for OP_CREATE_NODE ---

/** Node starts hidden (Suspense). */
export const NODE_FLAG_HIDDEN: number = 0x01;
/** Node can receive keyboard focus. */
export const NODE_FLAG_FOCUSABLE: number = 0x02;
/** Reserved initial_flags bits; MUST be 0. */
export const NODE_FLAG_RESERVED_MASK: number = 0xFC;

// --- Mode flags for OP_SET_PROPS ---

/** Merge prop entries into existing node props. */
export const PROPS_MODE_PATCH: number = 0x00;
/** Clear all existing props before applying entries. */
export const PROPS_MODE_REPLACE_ALL: number = 0x01;
/** Reserved mode_flags bits; MUST be 0. */
export const PROPS_MODE_RESERVED_MASK: number = 0xFE;

// --- Value kind tags for OP_SET_PROPS ---

/** Set key to a strict UTF-8 string. */
export const PROP_VAL_SET_STRING: number = 1;
/** Set key to a signed 64-bit little-endian integer. */
export const PROP_VAL_SET_INT64: number = 2;
/** Set key to an IEEE-754 little-endian f64. */
export const PROP_VAL_SET_FLOAT64: number = 3;
/** Set key to a boolean byte (0 or 1). */
export const PROP_VAL_SET_BOOL: number = 4;
/** Set key explicitly to null (key remains present). */
export const PROP_VAL_SET_NULL: number = 5;
/** Delete key from the node prop map. */
export const PROP_VAL_REMOVE: number = 6;

// --- Style flags for OP_SET_STYLE ---

/** Apply style_table_version and style_table_id. */
export const STYLE_FLAG_APPLY_TABLE: number = 0x01;
/** Clear existing dynamic overrides before applying entries. */
export const STYLE_FLAG_CLEAR_OVERRIDES: number = 0x02;
/** Reserved style_flags bits; MUST be 0. */
export const STYLE_FLAG_RESERVED_MASK: number = 0xFC;

// --- Dynamic override value kinds for OP_SET_STYLE ---

/** Remove dynamic override for prop_id. */
export const STYLE_VAL_UNSET: number = 0;
/** Signed i32 pixel length in 1/1000 px. */
export const STYLE_VAL_MILLI_PX: number = 1;
/** Signed i32 percentage in 1/1000 % (100000 = 100%). */
export const STYLE_VAL_PERCENT_MILLI: number = 2;
/** Unsigned u32 CSS keyword enum value. */
export const STYLE_VAL_ENUM: number = 3;
/** Four explicit bytes [r, g, b, a] in sRGB 8-bit channels. */
export const STYLE_VAL_COLOR_RGBA8: number = 4;
/** IEEE-754 little-endian f64 unitless value. */
export const STYLE_VAL_FLOAT64: number = 5;
/** Signed i32 integer value (zIndex, fontWeight, columns). */
export const STYLE_VAL_INT32: number = 6;
/** Strict UTF-8 string value (e.g. fontFamily). */
export const STYLE_VAL_STRING: number = 7;

// --- Static and dynamic style property IDs ---

/** CSS display. */
export const STYLE_PROP_DISPLAY: number = 1;
/** CSS flex-direction. */
export const STYLE_PROP_FLEX_DIRECTION: number = 2;
/** CSS flex-wrap. */
export const STYLE_PROP_FLEX_WRAP: number = 3;
/** CSS justify-content. */
export const STYLE_PROP_JUSTIFY_CONTENT: number = 4;
/** CSS align-items. */
export const STYLE_PROP_ALIGN_ITEMS: number = 5;
/** CSS align-self. */
export const STYLE_PROP_ALIGN_SELF: number = 6;
/** CSS align-content. */
export const STYLE_PROP_ALIGN_CONTENT: number = 7;
/** CSS flex-grow. */
export const STYLE_PROP_FLEX_GROW: number = 8;
/** CSS flex-shrink. */
export const STYLE_PROP_FLEX_SHRINK: number = 9;
/** CSS flex-basis. */
export const STYLE_PROP_FLEX_BASIS: number = 10;
/** CSS row-gap. */
export const STYLE_PROP_GAP_ROW: number = 11;
/** CSS column-gap. */
export const STYLE_PROP_GAP_COL: number = 12;
/** CSS width. */
export const STYLE_PROP_WIDTH: number = 13;
/** CSS height. */
export const STYLE_PROP_HEIGHT: number = 14;
/** CSS min-width. */
export const STYLE_PROP_MIN_WIDTH: number = 15;
/** CSS min-height. */
export const STYLE_PROP_MIN_HEIGHT: number = 16;
/** CSS max-width. */
export const STYLE_PROP_MAX_WIDTH: number = 17;
/** CSS max-height. */
export const STYLE_PROP_MAX_HEIGHT: number = 18;
/** CSS margin-top. */
export const STYLE_PROP_MARGIN_TOP: number = 19;
/** CSS margin-right. */
export const STYLE_PROP_MARGIN_RIGHT: number = 20;
/** CSS margin-bottom. */
export const STYLE_PROP_MARGIN_BOTTOM: number = 21;
/** CSS margin-left. */
export const STYLE_PROP_MARGIN_LEFT: number = 22;
/** CSS padding-top. */
export const STYLE_PROP_PADDING_TOP: number = 23;
/** CSS padding-right. */
export const STYLE_PROP_PADDING_RIGHT: number = 24;
/** CSS padding-bottom. */
export const STYLE_PROP_PADDING_BOTTOM: number = 25;
/** CSS padding-left. */
export const STYLE_PROP_PADDING_LEFT: number = 26;
/** CSS border-top-width. */
export const STYLE_PROP_BORDER_TOP_WIDTH: number = 27;
/** CSS border-right-width. */
export const STYLE_PROP_BORDER_RIGHT_WIDTH: number = 28;
/** CSS border-bottom-width. */
export const STYLE_PROP_BORDER_BOTTOM_WIDTH: number = 29;
/** CSS border-left-width. */
export const STYLE_PROP_BORDER_LEFT_WIDTH: number = 30;
/** CSS border-radius. */
export const STYLE_PROP_BORDER_RADIUS: number = 31;
/** CSS border-color. */
export const STYLE_PROP_BORDER_COLOR: number = 32;
/** CSS background-color. */
export const STYLE_PROP_BACKGROUND_COLOR: number = 33;
/** CSS text color. */
export const STYLE_PROP_COLOR: number = 34;
/** CSS opacity. */
export const STYLE_PROP_OPACITY: number = 35;
/** CSS overflow-x. */
export const STYLE_PROP_OVERFLOW_X: number = 36;
/** CSS overflow-y. */
export const STYLE_PROP_OVERFLOW_Y: number = 37;
/** CSS position. */
export const STYLE_PROP_POSITION: number = 38;
/** CSS top. */
export const STYLE_PROP_TOP: number = 39;
/** CSS right. */
export const STYLE_PROP_RIGHT: number = 40;
/** CSS bottom. */
export const STYLE_PROP_BOTTOM: number = 41;
/** CSS left. */
export const STYLE_PROP_LEFT: number = 42;
/** CSS z-index. */
export const STYLE_PROP_Z_INDEX: number = 43;
/** CSS font-family. */
export const STYLE_PROP_FONT_FAMILY: number = 44;
/** CSS font-size. */
export const STYLE_PROP_FONT_SIZE: number = 45;
/** CSS font-weight. */
export const STYLE_PROP_FONT_WEIGHT: number = 46;
/** CSS line-height. */
export const STYLE_PROP_LINE_HEIGHT: number = 47;
/** CSS letter-spacing. */
export const STYLE_PROP_LETTER_SPACING: number = 48;
/** CSS text-align. */
export const STYLE_PROP_TEXT_ALIGN: number = 49;
/** CSS white-space. */
export const STYLE_PROP_WHITE_SPACE: number = 50;
/** CSS text-overflow. */
export const STYLE_PROP_TEXT_OVERFLOW: number = 51;
/** Maximum clamped text lines. */
export const STYLE_PROP_MAX_LINES: number = 52;
/** CSS grid-template-columns. */
export const STYLE_PROP_GRID_TEMPLATE_COLUMNS: number = 53;
/** CSS grid-template-rows. */
export const STYLE_PROP_GRID_TEMPLATE_ROWS: number = 54;
/** CSS grid-column. */
export const STYLE_PROP_GRID_COLUMN: number = 55;
/** CSS grid-row. */
export const STYLE_PROP_GRID_ROW: number = 56;
/** CSS visibility. */
export const STYLE_PROP_VISIBILITY: number = 57;
/** CSS cursor. */
export const STYLE_PROP_CURSOR: number = 58;
/** CSS pointer-events. */
export const STYLE_PROP_POINTER_EVENTS: number = 59;
/** CSS transform. */
export const STYLE_PROP_TRANSFORM: number = 60;
/** Highest valid StylePropId in Wire V1. */
export const STYLE_PROP_MAX_V1: number = 60;

// --- Flags for OP_SET_TEXT ---

/** OP_SET_TEXT carries an active ack_edit_rev for optimistic-input reconciliation. */
export const SET_TEXT_FLAG_HAS_ACK_EDIT_REV: number = 0x01;
/** Reserved OP_SET_TEXT flags; MUST be 0. */
export const SET_TEXT_FLAG_RESERVED_MASK: number = 0xFE;

// --- Event listener and preventDefault bitmask bits ---

/** Pointer down listener bit. */
export const EVENT_MASK_POINTER_DOWN: number = 0x00000001;
/** Pointer up listener bit. */
export const EVENT_MASK_POINTER_UP: number = 0x00000002;
/** Pointer move listener bit. */
export const EVENT_MASK_POINTER_MOVE: number = 0x00000004;
/** Pointer cancel listener bit. */
export const EVENT_MASK_POINTER_CANCEL: number = 0x00000008;
/** Pointer enter/leave listener bit. */
export const EVENT_MASK_POINTER_ENTER_LEAVE: number = 0x00000010;
/** Context menu / secondary click listener bit. */
export const EVENT_MASK_CONTEXT_MENU: number = 0x00000020;
/** Key down listener bit. */
export const EVENT_MASK_KEY_DOWN: number = 0x00000040;
/** Key up listener bit. */
export const EVENT_MASK_KEY_UP: number = 0x00000080;
/** Text input listener bit. */
export const EVENT_MASK_TEXT_INPUT: number = 0x00000100;
/** IME composition listener bit. */
export const EVENT_MASK_IME: number = 0x00000200;
/** Scroll offset change listener bit. */
export const EVENT_MASK_SCROLL: number = 0x00000400;
/** Mouse/trackpad wheel listener bit. */
export const EVENT_MASK_WHEEL: number = 0x00000800;
/** Focus gained listener bit. */
export const EVENT_MASK_FOCUS: number = 0x00001000;
/** Focus lost listener bit. */
export const EVENT_MASK_BLUR: number = 0x00002000;
/** Text selection change listener bit. */
export const EVENT_MASK_SELECTION_CHANGE: number = 0x00004000;
/** Assistive technology action listener bit. */
export const EVENT_MASK_A11Y_ACTION: number = 0x00008000;
/** Reserved upper event mask bits; MUST be 0. */
export const EVENT_MASK_RESERVED_BITS: number = 0xFFFF0000;

// --- Flags for OP_SET_A11Y ---

/** Remove all accessibility metadata from the target node. */
export const A11Y_OP_CLEAR_ALL: number = 0x01;
/** Reserved a11y_flags bits; MUST be 0. */
export const A11Y_OP_RESERVED_MASK: number = 0xFE;

// --- Present and clear field mask bits for OP_SET_A11Y ---

/** ARIA role field bit. */
export const A11Y_FIELD_ROLE: number = 0x0001;
/** ARIA state_flags field bit. */
export const A11Y_FIELD_STATE_FLAGS: number = 0x0002;
/** ARIA label string bit. */
export const A11Y_FIELD_LABEL: number = 0x0004;
/** ARIA value string bit. */
export const A11Y_FIELD_VALUE: number = 0x0008;
/** ARIA description string bit. */
export const A11Y_FIELD_DESCRIPTION: number = 0x0010;
/** Generation-safe labelled_by NodeId relation bit. */
export const A11Y_FIELD_LABELLED_BY: number = 0x0020;
/** Generation-safe described_by NodeId relation bit. */
export const A11Y_FIELD_DESCRIBED_BY: number = 0x0040;
/** Generation-safe controls NodeId relation bit. */
export const A11Y_FIELD_CONTROLS: number = 0x0080;
/** Generation-safe active_descendant NodeId relation bit. */
export const A11Y_FIELD_ACTIVE_DESCENDANT: number = 0x0100;
/** Reserved present_mask / clear_mask bits; MUST be 0. */
export const A11Y_FIELD_RESERVED_MASK: number = 0xFE00;

// --- ARIA role enum values ---

/** No explicit ARIA role. */
export const A11Y_ROLE_NONE: number = 0;
/** ARIA group. */
export const A11Y_ROLE_GROUP: number = 1;
/** ARIA region. */
export const A11Y_ROLE_REGION: number = 2;
/** ARIA main landmark. */
export const A11Y_ROLE_MAIN: number = 3;
/** ARIA navigation landmark. */
export const A11Y_ROLE_NAVIGATION: number = 4;
/** ARIA dialog. */
export const A11Y_ROLE_DIALOG: number = 5;
/** ARIA alertdialog. */
export const A11Y_ROLE_ALERT_DIALOG: number = 6;
/** ARIA button. */
export const A11Y_ROLE_BUTTON: number = 7;
/** ARIA link. */
export const A11Y_ROLE_LINK: number = 8;
/** ARIA checkbox. */
export const A11Y_ROLE_CHECKBOX: number = 9;
/** ARIA radio. */
export const A11Y_ROLE_RADIO: number = 10;
/** ARIA switch. */
export const A11Y_ROLE_SWITCH: number = 11;
/** ARIA textbox. */
export const A11Y_ROLE_TEXTBOX: number = 12;
/** ARIA searchbox. */
export const A11Y_ROLE_SEARCHBOX: number = 13;
/** ARIA combobox. */
export const A11Y_ROLE_COMBOBOX: number = 14;
/** ARIA listbox. */
export const A11Y_ROLE_LISTBOX: number = 15;
/** ARIA option. */
export const A11Y_ROLE_OPTION: number = 16;
/** ARIA list. */
export const A11Y_ROLE_LIST: number = 17;
/** ARIA listitem. */
export const A11Y_ROLE_LIST_ITEM: number = 18;
/** ARIA menu. */
export const A11Y_ROLE_MENU: number = 19;
/** ARIA menuitem. */
export const A11Y_ROLE_MENU_ITEM: number = 20;
/** ARIA tablist. */
export const A11Y_ROLE_TAB_LIST: number = 21;
/** ARIA tab. */
export const A11Y_ROLE_TAB: number = 22;
/** ARIA tabpanel. */
export const A11Y_ROLE_TAB_PANEL: number = 23;
/** ARIA tree. */
export const A11Y_ROLE_TREE: number = 24;
/** ARIA treeitem. */
export const A11Y_ROLE_TREE_ITEM: number = 25;
/** ARIA grid. */
export const A11Y_ROLE_GRID: number = 26;
/** ARIA gridcell. */
export const A11Y_ROLE_GRID_CELL: number = 27;
/** ARIA heading. */
export const A11Y_ROLE_HEADING: number = 28;
/** ARIA img. */
export const A11Y_ROLE_IMG: number = 29;
/** ARIA slider. */
export const A11Y_ROLE_SLIDER: number = 30;
/** ARIA progressbar. */
export const A11Y_ROLE_PROGRESSBAR: number = 31;
/** ARIA status. */
export const A11Y_ROLE_STATUS: number = 32;
/** ARIA alert. */
export const A11Y_ROLE_ALERT: number = 33;
/** ARIA tooltip. */
export const A11Y_ROLE_TOOLTIP: number = 34;
/** ARIA separator. */
export const A11Y_ROLE_SEPARATOR: number = 35;
/** ARIA scrollbar. */
export const A11Y_ROLE_SCROLLBAR: number = 36;
/** ARIA static text. */
export const A11Y_ROLE_TEXT: number = 37;
/** Highest valid A11yRole in Wire V1. */
export const A11Y_ROLE_MAX_V1: number = 37;

// --- ARIA state flag bits ---

/** aria-disabled. */
export const A11Y_STATE_DISABLED: number = 0x00000001;
/** aria-checked=true. */
export const A11Y_STATE_CHECKED: number = 0x00000002;
/** aria-expanded=true. */
export const A11Y_STATE_EXPANDED: number = 0x00000004;
/** aria-selected=true. */
export const A11Y_STATE_SELECTED: number = 0x00000008;
/** aria-pressed=true. */
export const A11Y_STATE_PRESSED: number = 0x00000010;
/** aria-readonly=true. */
export const A11Y_STATE_READONLY: number = 0x00000020;
/** aria-required=true. */
export const A11Y_STATE_REQUIRED: number = 0x00000040;
/** aria-invalid=true. */
export const A11Y_STATE_INVALID: number = 0x00000080;
/** aria-busy=true. */
export const A11Y_STATE_BUSY: number = 0x00000100;
/** aria-modal=true. */
export const A11Y_STATE_MODAL: number = 0x00000200;
/** aria-live=polite. */
export const A11Y_STATE_LIVE_POLITE: number = 0x00000400;
/** aria-live=assertive. */
export const A11Y_STATE_LIVE_ASSERTIVE: number = 0x00000800;
/** aria-hidden=true. */
export const A11Y_STATE_HIDDEN: number = 0x00001000;
/** aria-multiline=true. */
export const A11Y_STATE_MULTILINE: number = 0x00002000;
/** Node holds accessibility focus. */
export const A11Y_STATE_FOCUSED: number = 0x00004000;
/** aria-checked=mixed / aria-pressed=mixed. */
export const A11Y_STATE_MIXED: number = 0x00008000;
/** Reserved upper a11y state_flags bits; MUST be 0. */
export const A11Y_STATE_RESERVED_BITS: number = 0xFFFF0000;

// --- IME composition reconciliation behaviors for OP_SET_EDIT_STATE ---

/** Preserve active OS IME composition. */
export const IME_BEHAVIOR_PRESERVE: number = 0;
/** Commit active OS IME preedit before applying edit state. */
export const IME_BEHAVIOR_COMMIT_COMPOSITION: number = 1;
/** Cancel active OS IME preedit before applying edit state. */
export const IME_BEHAVIOR_CANCEL_COMPOSITION: number = 2;

// --- Flags for OP_SET_EDIT_STATE ---

/** Apply UTF-8 and UTF-16 selection offsets. */
export const EDIT_FLAG_HAS_SELECTION: number = 0x01;
/** Force controlled selection overwrite when ack_edit_rev >= node.edit_rev. */
export const EDIT_FLAG_FORCE_OVERWRITE: number = 0x02;
/** Reserved edit_flags bits; MUST be 0. */
export const EDIT_FLAG_RESERVED_MASK: number = 0xFC;

// --- Host-to-JS event kind discriminators ---

/** Pointer down/up/move/cancel/enter/leave event. */
export const EV_POINTER: number = 1;
/** Keyboard key down/up event. */
export const EV_KEY: number = 2;
/** Text input or optimistic edit revision event. */
export const EV_INPUT: number = 3;
/** IME preedit/commit/cancel event. */
export const EV_IME: number = 4;
/** 2D scroll event with 64-bit milli-px offsets. */
export const EV_SCROLL: number = 5;
/** Node or window focus transition event. */
export const EV_FOCUS: number = 6;
/** Viewport resize advancing resize_epoch within root_incarnation. A font change also sends one to every open root, with an unchanged size if no new one was held. */
export const EV_RESIZE: number = 7;
/** Root close terminating root_incarnation. */
export const EV_CLOSE: number = 8;

// --- Pointer event phases ---

/** Pointer button pressed. */
export const POINTER_PHASE_DOWN: number = 1;
/** Pointer button released. */
export const POINTER_PHASE_UP: number = 2;
/** Pointer moved. */
export const POINTER_PHASE_MOVE: number = 3;
/** Pointer stream cancelled. */
export const POINTER_PHASE_CANCEL: number = 4;
/** Pointer entered target. */
export const POINTER_PHASE_ENTER: number = 5;
/** Pointer left target. */
export const POINTER_PHASE_LEAVE: number = 6;

// --- Pointer button identifiers (Left, Right, Middle, Aux) ---

/** No button transition (e.g. move/enter/leave). */
export const POINTER_BUTTON_NONE: number = 0;
/** Primary (left) mouse button. */
export const POINTER_BUTTON_LEFT: number = 1;
/** Secondary (right) mouse button. */
export const POINTER_BUTTON_RIGHT: number = 2;
/** Auxiliary (middle) mouse button. */
export const POINTER_BUTTON_MIDDLE: number = 3;
/** Back / extra mouse button 1. */
export const POINTER_BUTTON_AUX1: number = 4;
/** Forward / extra mouse button 2. */
export const POINTER_BUTTON_AUX2: number = 5;

// --- Pointer device types ---

/** Mouse pointer. */
export const POINTER_TYPE_MOUSE: number = 1;
/** Touch contact. */
export const POINTER_TYPE_TOUCH: number = 2;
/** Stylus / pen. */
export const POINTER_TYPE_PEN: number = 3;

// --- Keyboard and pointer modifier bits ---

/** Shift modifier held. */
export const MOD_SHIFT: number = 0x00000001;
/** Control modifier held. */
export const MOD_CTRL: number = 0x00000002;
/** Alt / Option modifier held. */
export const MOD_ALT: number = 0x00000004;
/** Meta / Command / Super modifier held. */
export const MOD_META: number = 0x00000008;
/** Primary button currently depressed. */
export const MOD_BUTTON_LEFT: number = 0x00000010;
/** Secondary button currently depressed. */
export const MOD_BUTTON_RIGHT: number = 0x00000020;
/** Middle button currently depressed. */
export const MOD_BUTTON_MIDDLE: number = 0x00000040;
/** Reserved upper modifier bits; MUST be 0. */
export const MOD_RESERVED_BITS: number = 0xFFFFFF80;

// --- Keyboard event phases ---

/** Key pressed. */
export const KEY_PHASE_DOWN: number = 1;
/** Key released. */
export const KEY_PHASE_UP: number = 2;

// --- Keyboard event flags ---

/** Auto-repeat key press. */
export const KEY_FLAG_REPEAT: number = 0x01;
/** Key occurred during active IME composition. */
export const KEY_FLAG_IS_COMPOSING: number = 0x02;
/** Reserved key_flags bits; MUST be 0. */
export const KEY_FLAG_RESERVED_MASK: number = 0xFC;

// --- Input event routing kinds ---

/** Unmasked edit already applied locally on UI thread with incremented edit_rev. */
export const INPUT_KIND_OPTIMISTIC: number = 1;
/** Masked event queued asynchronously awaiting JS OP_EVENT_ACK. */
export const INPUT_KIND_PREVENTABLE: number = 2;

// --- IME event phases ---

/** Active IME composition preedit text update. */
export const IME_PHASE_PREEDIT: number = 1;
/** Finalized IME committed text. */
export const IME_PHASE_COMMIT: number = 2;
/** IME composition cancelled (text MUST be empty). */
export const IME_PHASE_CANCEL: number = 3;

// --- Scroll event phases ---

/** Discrete wheel or programmatic scroll. */
export const SCROLL_PHASE_NONE: number = 0;
/** Gesture scroll began. */
export const SCROLL_PHASE_BEGAN: number = 1;
/** Gesture scroll updated. */
export const SCROLL_PHASE_CHANGED: number = 2;
/** Gesture scroll ended. */
export const SCROLL_PHASE_ENDED: number = 3;
/** Inertial momentum scroll phase. */
export const SCROLL_PHASE_MOMENTUM: number = 4;

// --- Focus transition kinds ---

/** Target node gained focus. */
export const FOCUS_GAINED: number = 1;
/** Target node lost focus. */
export const FOCUS_LOST: number = 2;
/** Host window gained OS focus. */
export const FOCUS_WINDOW_GAINED: number = 3;
/** Host window lost OS focus. */
export const FOCUS_WINDOW_LOST: number = 4;

// --- Root close reasons ---

/** User closed the window. */
export const CLOSE_REASON_USER: number = 1;
/** Application requested root unmount/close. */
export const CLOSE_REASON_PROGRAMMATIC: number = 2;
/** OS or runtime shutdown, or the host closed the root because a rebuild failed or a counter ran out. */
export const CLOSE_REASON_SYSTEM_SHUTDOWN: number = 3;

// --- Protocol control and reply frame kinds ---

/** Host acknowledges atomic commit and deletion reuse watermark. */
export const CTRL_COMMIT_ACCEPTED: number = 1;
/** Host rejects commit with typed ErrorCode and requires_resync=1. If the commit was part of a rebuild with no frame yet, the root also closes. */
export const CTRL_COMMIT_REJECTED: number = 2;
/** JS requests synchronous layout measurement for (root_incarnation, structural_epoch, resize_epoch, commit_seq, node_id). Each outstanding request_id must be unique within the live root. After epoch checks, reject duplicates locally with ERR_INVALID_HEADER_FIELD. Then reply MEASURE_STATUS_CLOSED if the root needs a resync or commit_seq was never submitted. */
export const CTRL_MEASURE_REQ: number = 3;
/** Host replies with milli-px rect or Closed/Cancelled/InvalidNode fenced by structural_epoch and resize_epoch. */
export const CTRL_MEASURE_REPLY: number = 4;
/** JS authorizes frame presentation for (root_incarnation, structural_epoch, resize_epoch, commit_seq). */
export const CTRL_PRESENT_AUTH: number = 5;
/** Host notifies a font_epoch update. Do not use its dpi_scale_milli for layout. Each root's EV_RESIZE carries the scale that applies to it. Sent once per JavaScript thread, before the EV_RESIZE that each open root gets in the same step. */
export const CTRL_FONT_EPOCH: number = 6;

// --- CTRL_MEASURE_REPLY status codes ---

/** Measurement succeeded with valid milli-px rect. */
export const MEASURE_STATUS_OK: number = 0;
/** Root closed or structural_epoch/resize_epoch invalidated waiting measurement. */
export const MEASURE_STATUS_CLOSED: number = 1;
/** Measurement explicitly cancelled. */
export const MEASURE_STATUS_CANCELLED: number = 2;
/** Requested NodeId missing or generation mismatched. */
export const MEASURE_STATUS_INVALID_NODE: number = 3;

// --- CTRL_PRESENT_AUTH sub_flags bits ---

/** Valid only on CTRL_PRESENT_AUTH sub_flags. Every visible registered component has run against the epochs in this request, and all synchronous React work is finished. Also true when no component is registered. */
export const PRESENT_FLAG_NO_CORRECTION_NEEDED: number = 0x01;
/** Reserved CTRL_PRESENT_AUTH sub_flags bits; MUST be 0. */
export const PRESENT_FLAG_RESERVED_MASK: number = 0xFE;

// --- Pre-layout text measurement frame kinds ---

/** Blood/Wasm -> JS batched pre-layout text measurement request. */
export const TEXT_MEASURE_BATCH_REQ: number = 1;
/** JS -> Blood/Wasm batched text metrics response in milli-pixels. */
export const TEXT_MEASURE_BATCH_RESP: number = 2;

// --- Pre-layout text measurement pull-supply status codes ---

/** Prepare or layout pass completed without requiring more text metrics. */
export const TEXT_STATUS_OK: number = 0;
/** Pending TEXT_MEASURE_BATCH_REQ written to destination handle. */
export const TEXT_STATUS_NEED_TEXT: number = 1;
/** Destination handle capacity insufficient; grow to required_bytes and call copy_requests. */
export const TEXT_STATUS_BUF_TOO_SMALL: number = 2;
/** Invalid handle, malformed input, or counter exhaustion. */
export const TEXT_STATUS_ERR: number = 3;

// --- TEXT_MEASURE_BATCH_REQ batch flags ---

/** Batch is a bounded paging continuation (>256 unique graphemes). */
export const TEXT_BATCH_FLAG_PAGED_CONTINUATION: number = 0x00000001;
/** Reserved req_batch_flags bits; MUST be 0. */
export const TEXT_BATCH_FLAG_RESERVED_BITS: number = 0xFFFFFFFE;

// --- TEXT_MEASURE_BATCH_REQ per-item flags ---

/** Right-to-left base direction. */
export const TEXT_REQ_FLAG_RTL: number = 0x0001;
/** Round-2 whole-line shaping verification probe. */
export const TEXT_REQ_FLAG_WHOLE_LINE: number = 0x0002;
/** Full prefix + ellipsis candidate measurement. */
export const TEXT_REQ_FLAG_ELLIPSIS_CANDIDATE: number = 0x0004;
/** Cumulative caret prefix measurement (with Arabic ZWJ preservation). */
export const TEXT_REQ_FLAG_CARET_PREFIX: number = 0x0008;
/** Single extended grapheme cluster measurement. */
export const TEXT_REQ_FLAG_GRAPHEME: number = 0x0010;
/** Reserved text req_flags bits; MUST be 0. */
export const TEXT_REQ_FLAG_RESERVED_MASK: number = 0xFFE0;

// --- Laid-out text line result flags ---

/** Line was truncated with ellipsis. */
export const TEXT_LINE_FLAG_ELLIPSIS: number = 0x00000001;
/** Line ended with a grapheme-safe mid-word break. */
export const TEXT_LINE_FLAG_MID_WORD_BREAK: number = 0x00000002;
/** Line width was verified by whole-line shaping measurement. */
export const TEXT_LINE_FLAG_WHOLE_LINE_MEASURED: number = 0x00000004;
/** Trailing empty line emitted after terminal LF/CR/CRLF. */
export const TEXT_LINE_FLAG_TERMINAL_EMPTY: number = 0x00000008;

// --- Laid-out text node output flags ---

/** Node text was truncated to max_lines. */
export const TEXT_OUT_FLAG_TRUNCATED: number = 0x00000001;
/** Layout recomputed due to available width change. */
export const TEXT_OUT_FLAG_INVALIDATED_BY_WIDTH: number = 0x00000002;
/** All required whole-line verifications completed; MUST be omitted when ROUND_CAP_EXHAUSTED. */
export const TEXT_OUT_FLAG_WHOLE_LINE_VERIFIED: number = 0x00000004;
/** Bounded fallback sizing used on unmeasured segments. */
export const TEXT_OUT_FLAG_FALLBACK_USED: number = 0x00000008;
/** Layout completed in 0 JS rounds from cache. */
export const TEXT_OUT_FLAG_CACHE_REUSED: number = 0x00000010;
/** MAX_TEXT_MEASURE_ROUNDS (6) reached; node stays dirty and WHOLE_LINE_VERIFIED is omitted. */
export const TEXT_OUT_FLAG_ROUND_CAP_EXHAUSTED: number = 0x00000020;

// --- Opaque Wasm handle-table ownership states ---

/** Handle slot is free or retired. */
export const HANDLE_OWNER_RELEASED: number = 0;
/** Host/JS may write into [offset .. offset + capacity). */
export const HANDLE_OWNER_HOST_WRITABLE: number = 1;
/** Wasm core owns buffer during active call. */
export const HANDLE_OWNER_WASM_OWNED: number = 2;
/** Host/JS may read [offset .. offset + init_len). */
export const HANDLE_OWNER_HOST_READABLE: number = 3;

// --- Authoritative Blood node-slot allocator states ---

/** Slot currently owns a live node in the retained tree. */
export const SLOT_STATE_LIVE: number = 1;
/** Node deleted locally, awaiting committed ack before JS reuse. */
export const SLOT_STATE_PENDING_DELETE_ACK: number = 2;
/** Deletion acknowledged; slot may be reallocated with gen + 1. */
export const SLOT_STATE_REUSABLE: number = 3;
/** Slot freed at MAX_NODE_GEN (0xFFFFFFFF); permanently retired for this root_incarnation. */
export const SLOT_STATE_RETIRED: number = 4;

// --- Typed Wire V1 and scheduler error codes ---

/** No error. */
export const ERR_OK: number = 0;
/** Frame or operation ended before required bytes were available. */
export const ERR_TRUNCATED: number = 1;
/** Frame magic bytes did not match "BRW1". */
export const ERR_BAD_MAGIC: number = 2;
/** Envelope version was not WIRE_VERSION (1). */
export const ERR_UNSUPPORTED_VERSION: number = 3;
/** A reserved flag bit or reserved padding byte was non-zero. */
export const ERR_RESERVED_BITS_NON_ZERO: number = 4;
/** Envelope frame_kind bits were unrecognized or did not match expected channel. */
export const ERR_UNKNOWN_FRAME_KIND: number = 5;
/** Unconsumed trailing bytes existed after declared frame or op payload. */
export const ERR_TRAILING_BYTES: number = 6;
/** Header payload_len exceeded actual remaining frame bytes. */
export const ERR_PAYLOAD_LENGTH_MISMATCH: number = 7;
/** Frame, chunk, op, prop, style, string, or measure batch limit exceeded. */
export const ERR_LIMIT_EXCEEDED: number = 8;
/** Header or fixed record field violated a required invariant (e.g. zero id/seq, non-monotonic resize_epoch, requires_resync != 1). */
export const ERR_INVALID_HEADER_FIELD: number = 9;
/** Non-zero tx_group_id rejected in Wire V1. */
export const ERR_UNSUPPORTED_TX_GROUP: number = 10;
/** Invalid chunk_count (0 or > max), chunk_index >= chunk_count, or empty multi-chunk payload. */
export const ERR_INVALID_CHUNK_HEADER: number = 11;
/** Unrecognized mutation opcode, event_kind, ctrl_kind, or text_measure_kind. */
export const ERR_UNKNOWN_OPCODE: number = 20;
/** Invalid NodeId (non-zero index with gen == 0, or null NodeId where non-null is required). */
export const ERR_BAD_NODE_ID: number = 21;
/** Byte sequence violated strict RFC 3629 UTF-8 encoding. */
export const ERR_INVALID_UTF8: number = 22;
/** Enum discriminant or boolean byte outside defined Wire V1 range. */
export const ERR_INVALID_ENUM_VALUE: number = 23;
/** Mutually exclusive flags or overlapping present_mask/clear_mask bits. */
export const ERR_CONFLICTING_FLAGS: number = 24;
/** Empty prop key in OP_SET_PROPS. */
export const ERR_INVALID_PROP_KEY: number = 25;
/** A later chunk's header disagreed with chunk 0, or the chunk came from another attempt. */
export const ERR_CHUNK_HEADER_MISMATCH: number = 40;
/** Chunk index did not match expected next sequential chunk. */
export const ERR_CHUNK_OUT_OF_ORDER: number = 41;
/** Chunk index was already staged for this commit. */
export const ERR_DUPLICATE_CHUNK: number = 42;
/** commit_seq <= latest_applied_commit for this root, or the sequence is already bound. */
export const ERR_DUPLICATE_COMMIT_SEQ: number = 43;
/** commit_seq is not the next one: past latest_applied_commit + 1, past the last bound sequence, or not the one bound to this attempt. */
export const ERR_COMMIT_SEQ_GAP: number = 44;
/** Root needs a resync after a rejected commit. A later commit in that epoch fails locally and is not reported again. Tree events get this error until the first frame after the resync. */
export const ERR_RESYNC_REQUIRED: number = 45;
/** root_incarnation did not match active mounted incarnation. */
export const ERR_STALE_INCARNATION: number = 46;
/** structural_epoch did not match active root structural_epoch. */
export const ERR_STALE_STRUCTURAL_EPOCH: number = 47;
/** root_id is not registered. */
export const ERR_UNKNOWN_ROOT: number = 48;
/** Root incarnation has closed. */
export const ERR_ROOT_CLOSED: number = 49;
/** Incoming frame or chunk root_id did not match the target or staged root. */
export const ERR_ROOT_MISMATCH: number = 50;
/** Tree event sequence was already admitted or superseded. */
export const ERR_STALE_EVENT: number = 51;
/** No outstanding delivery matches the event sequence, node and bit. */
export const ERR_UNMATCHED_EVENT_ACK: number = 52;
/** OP_CREATE_NODE targeted a currently live slot. */
export const ERR_NODE_ALREADY_EXISTS: number = 60;
/** Operation referenced a non-existent or deleted node. */
export const ERR_NODE_NOT_FOUND: number = 61;
/** NodeId generation did not match live or expected next slot generation. */
export const ERR_GENERATION_MISMATCH: number = 62;
/** Attempted to allocate or reuse a slot permanently retired at MAX_NODE_GEN. */
export const ERR_SLOT_RETIRED: number = 63;
/** Attempted to reuse a deleted slot before its committed deletion acknowledgment. */
export const ERR_REUSE_BEFORE_ACK: number = 64;
/** OP_INSERT_BEFORE targeted a node already attached to a parent or root. */
export const ERR_ALREADY_ATTACHED: number = 65;
/** Insert or move would create a self-parent or ancestor cycle. */
export const ERR_CYCLE_DETECTED: number = 66;
/** before_sibling was not a direct child of parent or equaled child. */
export const ERR_INVALID_SIBLING: number = 67;
/** OP_REMOVE_CHILD child was not a direct child of parent. */
export const ERR_NOT_CHILD_OF_PARENT: number = 68;
/** Operation targeted an incompatible NodeKind (e.g. OP_SET_TEXT on View). */
export const ERR_NODE_KIND_MISMATCH: number = 69;
/** PresentAuth targeted a superseded commit_seq, an already-presented frame, a resize_epoch that does not exist yet, or an old one on a root that has measured. */
export const ERR_STALE_PRESENT_AUTH: number = 80;
/** The root must settle after a resize, a resync or showing a hidden node, and CTRL_PRESENT_AUTH lacks PRESENT_FLAG_NO_CORRECTION_NEEDED. */
export const ERR_PRESENT_SUPPRESSED: number = 81;
/** CTRL_PRESENT_AUTH references a commit_seq ahead of latest_applied_commit. A valid CTRL_MEASURE_REQ for a submitted commit waits until it applies or the request closes. */
export const ERR_COMMIT_NOT_APPLIED: number = 82;
/** Monotonic 64-bit counter reached U64_MAX_SENTINEL and cannot wrap. A root that needs the next value closes. */
export const ERR_COUNTER_EXHAUSTED: number = 83;
/** TEXT_MEASURE_BATCH_RESP batch_id, request_id, or font_epoch was stale or already consumed. */
export const ERR_STALE_MEASURE_BATCH: number = 84;
/** Opaque Wasm handle index out of range or released. */
export const ERR_HANDLE_INVALID: number = 85;
/** Opaque Wasm handle generation mismatch. */
export const ERR_HANDLE_GEN_MISMATCH: number = 86;
/** Opaque Wasm handle was not in the required ownership state. */
export const ERR_HANDLE_OWNER_MISMATCH: number = 87;

// --- Convenience Views ---

export const WIRE_MAGIC_BYTES: Uint8Array = new Uint8Array([
  WIRE_MAGIC_B0,
  WIRE_MAGIC_B1,
  WIRE_MAGIC_B2,
  WIRE_MAGIC_B3,
]);

export const ERROR_CODE_NAMES: Readonly<Record<number, string>> = Object.freeze({
  [ERR_OK]: "ERR_OK",
  [ERR_TRUNCATED]: "ERR_TRUNCATED",
  [ERR_BAD_MAGIC]: "ERR_BAD_MAGIC",
  [ERR_UNSUPPORTED_VERSION]: "ERR_UNSUPPORTED_VERSION",
  [ERR_RESERVED_BITS_NON_ZERO]: "ERR_RESERVED_BITS_NON_ZERO",
  [ERR_UNKNOWN_FRAME_KIND]: "ERR_UNKNOWN_FRAME_KIND",
  [ERR_TRAILING_BYTES]: "ERR_TRAILING_BYTES",
  [ERR_PAYLOAD_LENGTH_MISMATCH]: "ERR_PAYLOAD_LENGTH_MISMATCH",
  [ERR_LIMIT_EXCEEDED]: "ERR_LIMIT_EXCEEDED",
  [ERR_INVALID_HEADER_FIELD]: "ERR_INVALID_HEADER_FIELD",
  [ERR_UNSUPPORTED_TX_GROUP]: "ERR_UNSUPPORTED_TX_GROUP",
  [ERR_INVALID_CHUNK_HEADER]: "ERR_INVALID_CHUNK_HEADER",
  [ERR_UNKNOWN_OPCODE]: "ERR_UNKNOWN_OPCODE",
  [ERR_BAD_NODE_ID]: "ERR_BAD_NODE_ID",
  [ERR_INVALID_UTF8]: "ERR_INVALID_UTF8",
  [ERR_INVALID_ENUM_VALUE]: "ERR_INVALID_ENUM_VALUE",
  [ERR_CONFLICTING_FLAGS]: "ERR_CONFLICTING_FLAGS",
  [ERR_INVALID_PROP_KEY]: "ERR_INVALID_PROP_KEY",
  [ERR_CHUNK_HEADER_MISMATCH]: "ERR_CHUNK_HEADER_MISMATCH",
  [ERR_CHUNK_OUT_OF_ORDER]: "ERR_CHUNK_OUT_OF_ORDER",
  [ERR_DUPLICATE_CHUNK]: "ERR_DUPLICATE_CHUNK",
  [ERR_DUPLICATE_COMMIT_SEQ]: "ERR_DUPLICATE_COMMIT_SEQ",
  [ERR_COMMIT_SEQ_GAP]: "ERR_COMMIT_SEQ_GAP",
  [ERR_RESYNC_REQUIRED]: "ERR_RESYNC_REQUIRED",
  [ERR_STALE_INCARNATION]: "ERR_STALE_INCARNATION",
  [ERR_STALE_STRUCTURAL_EPOCH]: "ERR_STALE_STRUCTURAL_EPOCH",
  [ERR_UNKNOWN_ROOT]: "ERR_UNKNOWN_ROOT",
  [ERR_ROOT_CLOSED]: "ERR_ROOT_CLOSED",
  [ERR_ROOT_MISMATCH]: "ERR_ROOT_MISMATCH",
  [ERR_STALE_EVENT]: "ERR_STALE_EVENT",
  [ERR_UNMATCHED_EVENT_ACK]: "ERR_UNMATCHED_EVENT_ACK",
  [ERR_NODE_ALREADY_EXISTS]: "ERR_NODE_ALREADY_EXISTS",
  [ERR_NODE_NOT_FOUND]: "ERR_NODE_NOT_FOUND",
  [ERR_GENERATION_MISMATCH]: "ERR_GENERATION_MISMATCH",
  [ERR_SLOT_RETIRED]: "ERR_SLOT_RETIRED",
  [ERR_REUSE_BEFORE_ACK]: "ERR_REUSE_BEFORE_ACK",
  [ERR_ALREADY_ATTACHED]: "ERR_ALREADY_ATTACHED",
  [ERR_CYCLE_DETECTED]: "ERR_CYCLE_DETECTED",
  [ERR_INVALID_SIBLING]: "ERR_INVALID_SIBLING",
  [ERR_NOT_CHILD_OF_PARENT]: "ERR_NOT_CHILD_OF_PARENT",
  [ERR_NODE_KIND_MISMATCH]: "ERR_NODE_KIND_MISMATCH",
  [ERR_STALE_PRESENT_AUTH]: "ERR_STALE_PRESENT_AUTH",
  [ERR_PRESENT_SUPPRESSED]: "ERR_PRESENT_SUPPRESSED",
  [ERR_COMMIT_NOT_APPLIED]: "ERR_COMMIT_NOT_APPLIED",
  [ERR_COUNTER_EXHAUSTED]: "ERR_COUNTER_EXHAUSTED",
  [ERR_STALE_MEASURE_BATCH]: "ERR_STALE_MEASURE_BATCH",
  [ERR_HANDLE_INVALID]: "ERR_HANDLE_INVALID",
  [ERR_HANDLE_GEN_MISMATCH]: "ERR_HANDLE_GEN_MISMATCH",
  [ERR_HANDLE_OWNER_MISMATCH]: "ERR_HANDLE_OWNER_MISMATCH",
});
