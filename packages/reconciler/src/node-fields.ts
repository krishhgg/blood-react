import * as wire from '../../../wire/v1/constants.js';
import {
  encodeCommitFrames, utf8Length, type CommitOp, type PropEntry, type StyleOverride,
} from './commit-frames.js';
import { checkU64, type NodeId } from './wire-fields.js';

type ValueOf<Entry, Key extends PropertyKey, Absent> =
  Entry extends { kind: Absent } ? never : Entry extends unknown ? Omit<Entry, Key> : never;

export type PropValue = ValueOf<PropEntry, 'key', 'Remove'>;
export type StyleValue = ValueOf<StyleOverride, 'prop_id', 'Unset'>;

/** Relations hold the `name` of another node in the same root. */
export interface A11yFields {
  readonly role?: number;
  readonly state_flags?: number;
  readonly label?: string;
  readonly value?: string;
  readonly description?: string;
  readonly labelled_by?: string;
  readonly described_by?: string;
  readonly controls?: string;
  readonly active_descendant?: string;
}

/** Everything an update can change. Do not modify it after handing it to the record. */
export interface NodeFields {
  /** Only for Text and TextSpan nodes. */
  readonly text?: string;
  /** The text React gives an Input or TextArea it controls. Without it, the text is the user's. */
  readonly value?: string;
  /** The first text of an Input or TextArea React does not control. Later changes to it do nothing. */
  readonly default_value?: string;
  readonly props?: ReadonlyMap<string, PropValue>;
  /** Overrides by style property ID. */
  readonly style?: ReadonlyMap<number, StyleValue>;
  readonly style_table?: { readonly version: number; readonly id: number };
  readonly events?: {
    readonly capture_mask?: number;
    readonly bubble_mask?: number;
    readonly passive_mask?: number;
    readonly prevent_default_mask?: number;
  };
  /** What relations call this node. If several nodes share a name, the first in tree order wins. */
  readonly name?: string;
  readonly a11y?: A11yFields;
}

export const noFields: NodeFields = {};

const a11yStrings = [
  ['label', wire.A11Y_FIELD_LABEL],
  ['value', wire.A11Y_FIELD_VALUE],
  ['description', wire.A11Y_FIELD_DESCRIPTION],
] as const;
const a11yRelations = [
  ['labelled_by', wire.A11Y_FIELD_LABELLED_BY],
  ['described_by', wire.A11Y_FIELD_DESCRIBED_BY],
  ['controls', wire.A11Y_FIELD_CONTROLS],
  ['active_descendant', wire.A11Y_FIELD_ACTIVE_DESCENDANT],
] as const;

/** Accessibility fields with every default filled in and every name turned into an ID. */
export type ResolvedA11y = {
  readonly role: number;
  readonly state_flags: number;
} & Readonly<Record<typeof a11yStrings[number][0], string>>
  & Readonly<Record<typeof a11yRelations[number][0], NodeId | null>>;

export function hasRelations({ a11y }: NodeFields): boolean {
  return a11y !== undefined && a11yRelations.some(([field]) => a11y[field] !== undefined);
}

export function resolveA11y({ a11y }: NodeFields, find: (name: string) => NodeId | null): ResolvedA11y | null {
  if (!a11y) return null;
  const relation = (name: string | undefined): NodeId | null => name === undefined ? null : find(name);
  return {
    role: a11y.role ?? wire.A11Y_ROLE_NONE,
    state_flags: a11y.state_flags ?? 0,
    label: a11y.label ?? '',
    value: a11y.value ?? '',
    description: a11y.description ?? '',
    labelled_by: relation(a11y.labelled_by),
    described_by: relation(a11y.described_by),
    controls: relation(a11y.controls),
    active_descendant: relation(a11y.active_descendant),
  };
}

const defaultA11y = resolveA11y({ a11y: {} }, () => null)!;

export function a11yOps(node_id: NodeId, previous: ResolvedA11y | null, next: ResolvedA11y | null): CommitOp[] {
  const op = { kind: 'SetA11y', node_id, a11y_flags: 0, role: 0, present_mask: 0, clear_mask: 0, state_flags: 0 } as const;
  if (!next) return previous ? [{ ...op, a11y_flags: wire.A11Y_OP_CLEAR_ALL }] : [];
  const from = previous ?? defaultA11y;
  const present: { -readonly [Field in keyof ResolvedA11y]?: ResolvedA11y[Field] } = {};
  let present_mask = 0;
  if (from.role !== next.role) present_mask |= wire.A11Y_FIELD_ROLE;
  if (from.state_flags !== next.state_flags) present_mask |= wire.A11Y_FIELD_STATE_FLAGS;
  for (const [field, bit] of a11yStrings) {
    if (from[field] === next[field]) continue;
    present[field] = next[field];
    present_mask |= bit;
  }
  // Every node gets its own ID object, so comparing objects also compares generations.
  for (const [field, bit] of a11yRelations) {
    if (from[field] === next[field]) continue;
    present[field] = next[field];
    present_mask |= bit;
  }
  // An operation with nothing in it still gives the node an accessibility record.
  if (previous && !present_mask) return [];
  return [{ ...op, ...present, role: next.role, state_flags: next.state_flags, present_mask }];
}

/** The text and selection of one Input or TextArea, from the latest event or React's answer to it. */
export interface InputState {
  text: string;
  /** UTF-16 offsets of the anchor and the focus. The anchor can come after the focus. */
  selection: readonly [number, number];
  /** The last edit the host reported. The revision means nothing in another epoch. */
  structural_epoch: bigint;
  edit_rev: bigint;
}

/** An input event from the host, whose text is the whole text after the edit. */
export interface InputEdit {
  readonly structural_epoch: bigint;
  readonly edit_rev: bigint;
  readonly text: string;
  readonly sel_start_utf8: number;
  readonly sel_end_utf8: number;
  readonly sel_start_utf16: number;
  readonly sel_end_utf16: number;
}

function holdsInput(node_kind: number): boolean {
  return node_kind === wire.NODE_KIND_INPUT || node_kind === wire.NODE_KIND_TEXT_AREA;
}

export function newInput(node_kind: number, { value, default_value }: NodeFields): InputState | null {
  if (!holdsInput(node_kind)) return null;
  return { text: value ?? default_value ?? '', selection: [0, 0], structural_epoch: 0n, edit_rev: 0n };
}

function splitsPair(text: string, offset: number): boolean {
  return offset > 0 && text.codePointAt(offset - 1)! > 0xffff;
}

/** Counts bytes up to a UTF-16 offset that does not split a pair. Each half of a pair counts as two. */
function utf8Offset(text: string, offset: number): number {
  let bytes = 0;
  for (let i = 0; i < offset; i++) {
    const unit = text.charCodeAt(i);
    bytes += unit <= 0x7f ? 1 : unit <= 0x7ff || (unit >= 0xd800 && unit <= 0xdfff) ? 2 : 3;
  }
  return bytes;
}

/**
 * Fits a selection to another text, so that typing goes on in the right place after React
 * reformats the text or refuses a letter. An offset at the end stays at the end. Others stay
 * beside what is the same in both: what is before the change, or else what is after it.
 */
export function moveSelection(selection: InputState['selection'], from: string, to: string): InputState['selection'] {
  if (from === to) return selection;
  const shorter = Math.min(from.length, to.length);
  let before = 0;
  while (before < shorter && from[before] === to[before]) before++;
  let after = 0;
  while (after < shorter - before && from[from.length - 1 - after] === to[to.length - 1 - after]) after++;
  const move = (offset: number): number => {
    const isKept = offset < from.length && (offset <= before || from.length === to.length);
    const moved = isKept ? offset : to.length - Math.min(after, from.length - offset);
    return splitsPair(to, moved) ? moved - 1 : moved;
  };
  return [move(selection[0]), move(selection[1])];
}

/**
 * Replaces an input's text. Blood ignores both operations if the user has typed since
 * `ack_edit_rev`. SetText leaves the old selection in place, so a new one goes with it.
 * An unfinished IME composition is not part of the text, and is left alone.
 */
export function inputOps(node_id: NodeId, { text, selection: [start, end] }: InputState, ack_edit_rev: bigint): CommitOp[] {
  return [
    { kind: 'SetText', node_id, text_flags: wire.SET_TEXT_FLAG_HAS_ACK_EDIT_REV, ack_edit_rev, text },
    {
      kind: 'SetEditState', node_id, ack_edit_rev,
      sel_start_utf8: utf8Offset(text, start), sel_end_utf8: utf8Offset(text, end),
      sel_start_utf16: start, sel_end_utf16: end,
      ime_behavior: wire.IME_BEHAVIOR_PRESERVE, edit_flags: wire.EDIT_FLAG_HAS_SELECTION,
    },
  ];
}

type Value = PropValue | StyleValue;

function sameValue(a: Value | undefined, b: Value): boolean {
  if (a?.kind !== b.kind) return false;
  if (Object.is(a.value, b.value)) return true;
  if (!Array.isArray(a.value) || !Array.isArray(b.value)) return false;
  const channels: readonly number[] = b.value;
  return a.value.every((channel, i) => channel === channels[i]);
}

/** An operation's entries for what changed between two maps. A null value stands for a key that is gone. */
function changedEntries<Key, Item extends Value, Entry>(
  previous: ReadonlyMap<Key, Item> | undefined, next: ReadonlyMap<Key, Item> | undefined,
  entry: (key: Key, value: Item | null) => Entry,
): Entry[] {
  const entries: Entry[] = [];
  if (previous === next) return entries;
  next?.forEach((value, key) => { if (!sameValue(previous?.get(key), value)) entries.push(entry(key, value)); });
  previous?.forEach((_, key) => { if (!next?.has(key)) entries.push(entry(key, null)); });
  return entries;
}

// A Map's own entries would cost QuickJS an array and a spread for each.
const propEntry = (key: string, item: PropValue | null) =>
  (item ? { key, kind: item.kind, value: item.value } : { key, kind: 'Remove' }) as PropEntry;
const styleOverride = (prop_id: number, item: StyleValue | null) =>
  (item ? { prop_id, kind: item.kind, value: item.value } : { prop_id, kind: 'Unset' }) as StyleOverride;

// A UTF-16 unit needs at most three bytes in UTF-8.
const stringBytes = (value: unknown): number => typeof value === 'string' ? 4 + 3 * value.length : 0;

/** At least the bytes the operation takes on the wire. */
export function maxBytes(op: CommitOp): number {
  let bytes = 64; // The longest fixed part is shorter than this, and so are a key's or value's other bytes below.
  switch (op.kind) {
    case 'SetText':
      return bytes + stringBytes(op.text);
    case 'SetProps':
      for (const { key, value } of op.entries) bytes += 16 + stringBytes(key) + stringBytes(value);
      return bytes;
    case 'SetStyle':
      for (const { value } of op.overrides) bytes += 16 + stringBytes(value);
      return bytes;
    case 'SetA11y':
      for (const [field] of a11yStrings) bytes += stringBytes(op[field]);
      return bytes;
    default:
      return bytes;
  }
}

const tooBig = (op: CommitOp): boolean => maxBytes(op) > wire.MAX_COMMIT_PAYLOAD_BYTES;

const eventMasks = ({ events }: NodeFields) => ({
  capture_mask: events?.capture_mask ?? 0,
  bubble_mask: events?.bubble_mask ?? 0,
  passive_mask: events?.passive_mask ?? 0,
  prevent_default_mask: events?.prevent_default_mask ?? 0,
});

/** The operations that turn one set of fields into another, apart from accessibility. */
export function fieldOps(node_id: NodeId, previous: NodeFields, next: NodeFields): CommitOp[] {
  const ops: CommitOp[] = [];
  const text = next.text ?? '';
  if (text !== (previous.text ?? '')) {
    ops.push({ kind: 'SetText', node_id, text_flags: 0, ack_edit_rev: 0n, text });
  }

  const entries = changedEntries(previous.props, next.props, propEntry);
  if (entries.length > 0) {
    const patch: CommitOp = { kind: 'SetProps', node_id, mode_flags: wire.PROPS_MODE_PATCH, entries };
    // Removing old keys counts towards both limits, so a patch can be too big when the result is not.
    ops.push(entries.length > wire.MAX_PROPS_PER_OP || tooBig(patch)
      ? { ...patch, mode_flags: wire.PROPS_MODE_REPLACE_ALL, entries: changedEntries(undefined, next.props, propEntry) }
      : patch);
  }

  const overrides = changedEntries(previous.style, next.style, styleOverride);
  const { version = 0, id = 0 } = next.style_table ?? {};
  const tableChanged = version !== (previous.style_table?.version ?? 0) || id !== (previous.style_table?.id ?? 0);
  if (tableChanged || overrides.length > 0) {
    const patch: CommitOp = {
      kind: 'SetStyle',
      node_id,
      style_flags: tableChanged ? wire.STYLE_FLAG_APPLY_TABLE : 0,
      style_table_version: tableChanged ? version : 0,
      style_table_id: tableChanged ? id : 0,
      overrides,
    };
    ops.push(tooBig(patch)
      ? {
        ...patch, style_flags: patch.style_flags | wire.STYLE_FLAG_CLEAR_OVERRIDES,
        overrides: changedEntries(undefined, next.style, styleOverride),
      }
      : patch);
  }

  if (previous.events !== next.events) {
    const before = eventMasks(previous);
    const after = eventMasks(next);
    if (before.capture_mask !== after.capture_mask || before.bubble_mask !== after.bubble_mask ||
        before.passive_mask !== after.passive_mask || before.prevent_default_mask !== after.prevent_default_mask) {
      ops.push({ kind: 'SetEventMask', node_id, ...after });
    }
  }
  return ops;
}

function checkOps(ops: readonly CommitOp[]): void {
  encodeCommitFrames({ root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n, ops });
}

/**
 * Throws if a rebuild could not send this edit back to the host. It runs for every key
 * the user types, so it encodes nothing.
 */
export function checkEdit({ structural_epoch, edit_rev, text, ...selection }: InputEdit): void {
  checkU64('structural_epoch', structural_epoch);
  if (edit_rev !== 0n) checkU64('edit_rev', edit_rev);
  utf8Length(text);
  for (const [utf16, utf8] of [
    [selection.sel_start_utf16, selection.sel_start_utf8], [selection.sel_end_utf16, selection.sel_end_utf8],
  ] as const) {
    if (!Number.isInteger(utf16) || utf16 < 0 || utf16 > text.length || splitsPair(text, utf16) ||
        utf8Offset(text, utf16) !== utf8) {
      throw new RangeError('The selection does not fit the text');
    }
  }
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && value as number >= min && value as number <= max;
const isU32 = (value: unknown): boolean => isInt(value, 0, 0xffffffff);
const isEventMask = (mask: unknown): boolean => isU32(mask) && ((mask as number) & wire.EVENT_MASK_RESERVED_BITS) === 0;

const isColor = (value: unknown): boolean => Array.isArray(value) && value.length === 4 &&
  isInt(value[0], 0, 0xff) && isInt(value[1], 0, 0xff) && isInt(value[2], 0, 0xff) && isInt(value[3], 0, 0xff);

/**
 * True only if `encodeNode` would take the node, which it finds out without building any bytes. It gives up on
 * some nodes that are fine too, such as one whose strings together could be over the limit of a single string.
 */
export function fitsWire(node_kind: number, fields: NodeFields): boolean {
  let units = 0;
  // With the strings so short, no other limit on bytes can be reached.
  const isText = (value: unknown): boolean => typeof value === 'string' && value.isWellFormed() &&
    3 * (units += value.length) <= wire.MAX_STRING_BYTES;

  const { props, style, style_table, events, a11y } = fields;
  if (!isInt(node_kind, wire.NODE_KIND_VIEW, wire.NODE_KIND_FRAGMENT_ROOT)) return false;
  for (const text of [fields.text, fields.value, fields.default_value]) {
    if (text !== undefined && !isText(text)) return false;
  }

  let fits = true;
  if (props != null) {
    if (!(props instanceof Map) || props.size > wire.MAX_PROPS_PER_OP) return false;
    props.forEach((item, key) => {
      const kind = item?.kind; // Nothing says that JavaScript keeps to the types.
      fits &&= key !== '' && isText(key) && (
        kind === 'String' ? isText(item.value) :
        kind === 'Float64' ? typeof item.value === 'number' :
        kind === 'Bool' ? typeof item.value === 'boolean' :
        kind === 'Int64' ? typeof item.value === 'bigint' && BigInt.asIntN(64, item.value) === item.value :
        kind === 'Null' && item.value === undefined);
    });
  }
  if (style != null) {
    if (!(style instanceof Map)) return false; // There are fewer style properties than one operation can hold.
    style.forEach((item, prop_id) => {
      const kind = item?.kind;
      fits &&= isInt(prop_id, 1, wire.STYLE_PROP_MAX_V1) && (
        kind === 'MilliPx' || kind === 'PercentMilli' || kind === 'Int32' ? isInt(item.value, -0x80000000, 0x7fffffff) :
        kind === 'Enum' ? isU32(item.value) :
        kind === 'ColorRGBA8' ? isColor(item.value) :
        kind === 'Float64' ? typeof item.value === 'number' :
        kind === 'String' && isText(item.value));
    });
  }
  if (style_table) {
    const { version = 0, id = 0 } = style_table;
    fits &&= isU32(version) && isU32(id);
  }
  if (events) {
    const { capture_mask, bubble_mask, passive_mask, prevent_default_mask } = eventMasks(fields);
    fits &&= isEventMask(capture_mask) && isEventMask(bubble_mask) && isEventMask(passive_mask) && isEventMask(prevent_default_mask);
  }
  if (a11y) {
    const { role = 0, state_flags = 0, label = '', value = '', description = '' } = a11y;
    fits &&= isInt(role, wire.A11Y_ROLE_NONE, wire.A11Y_ROLE_MAX_V1) &&
      isU32(state_flags) && (state_flags & wire.A11Y_STATE_RESERVED_BITS) === 0 &&
      isText(label) && isText(value) && isText(description);
  }
  return fits;
}

/** Encodes the node as if it were new, to throw what the encoder would. */
export function encodeNode(node_kind: number, focusable: boolean, fields: NodeFields): void {
  const node_id = { index: 1, gen: 1 };
  checkOps([
    { kind: 'CreateNode', node_id, node_kind, initial_flags: focusable ? wire.NODE_FLAG_FOCUSABLE : 0 },
    ...fieldOps(node_id, noFields, fields),
    ...a11yOps(node_id, null, resolveA11y(fields, () => node_id)),
  ]);
  // On their own, so that together they are not over a limit that each of them keeps.
  for (const text of [fields.value, fields.default_value]) {
    if (text !== undefined) checkOps([{ kind: 'SetText', node_id, text_flags: 0, ack_edit_rev: 0n, text }]);
  }
}

/**
 * Throws if Wire V1 cannot carry this node. Checking while React waits for the
 * callback lets an error boundary handle a bad value. Found any later, the value
 * would fail the whole commit and then the rebuild.
 */
export function checkNode(node_kind: number, focusable: boolean, fields: NodeFields): void {
  if (fields.text !== undefined && node_kind !== wire.NODE_KIND_TEXT && node_kind !== wire.NODE_KIND_TEXT_SPAN) {
    throw new TypeError('Only Text and TextSpan nodes hold text');
  }
  if ((fields.value !== undefined || fields.default_value !== undefined) && !holdsInput(node_kind)) {
    throw new TypeError('Only Input and TextArea nodes hold a value');
  }
  if (!fitsWire(node_kind, fields)) encodeNode(node_kind, focusable, fields);
}
