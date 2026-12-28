import * as wire from '../../../wire/v1/constants.js';
import { encodeCommitFrames, type CommitOp, type PropEntry, type StyleOverride } from './commit-frames.js';
import type { NodeId } from './wire-fields.js';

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

type Value = PropValue | StyleValue;

function sameValue(a: Value | undefined, b: Value): boolean {
  if (a?.kind !== b.kind) return false;
  if (Array.isArray(a.value) && Array.isArray(b.value)) {
    const channels: readonly number[] = b.value;
    return a.value.every((channel, i) => channel === channels[i]);
  }
  return Object.is(a.value, b.value);
}

function changedEntries<Key, Entry extends Value>(
  previous: ReadonlyMap<Key, Entry> | undefined, next: ReadonlyMap<Key, Entry> | undefined,
): { changed: [Key, Entry][]; removed: Key[] } {
  if (previous === next) return { changed: [], removed: [] };
  return {
    changed: [...next ?? []].filter(([key, value]) => !sameValue(previous?.get(key), value)),
    removed: [...previous?.keys() ?? []].filter(key => !next?.has(key)),
  };
}

/** More bytes than the operation can take on the wire. A UTF-16 unit needs at most three in UTF-8. */
export function maxBytes(value: unknown): number {
  if (typeof value === 'string') return 4 + 3 * value.length;
  if (typeof value !== 'object' || value === null) return 8;
  let bytes = 0;
  for (const field of Object.values(value)) bytes += maxBytes(field);
  return bytes;
}

const tooBig = (op: CommitOp): boolean => maxBytes(op) > wire.MAX_COMMIT_PAYLOAD_BYTES;

/** The operations that turn one set of fields into another, apart from accessibility. */
export function fieldOps(node_id: NodeId, previous: NodeFields, next: NodeFields): CommitOp[] {
  const ops: CommitOp[] = [];
  const text = next.text ?? '';
  if (text !== (previous.text ?? '')) {
    ops.push({ kind: 'SetText', node_id, text_flags: 0, ack_edit_rev: 0n, text });
  }

  const props = changedEntries(previous.props, next.props);
  const changes = props.changed.length + props.removed.length;
  if (changes > 0) {
    const entry = ([key, value]: [string, PropValue]) => ({ key, ...value }) as PropEntry;
    const patch: CommitOp = {
      kind: 'SetProps', node_id, mode_flags: wire.PROPS_MODE_PATCH,
      entries: [...props.changed.map(entry), ...props.removed.map(key => ({ key, kind: 'Remove' }) as const)],
    };
    // Removing old keys counts towards both limits, so a patch can be too big when the result is not.
    ops.push(changes > wire.MAX_PROPS_PER_OP || tooBig(patch)
      ? { ...patch, mode_flags: wire.PROPS_MODE_REPLACE_ALL, entries: [...next.props ?? []].map(entry) }
      : patch);
  }

  const style = changedEntries(previous.style, next.style);
  const { version = 0, id = 0 } = next.style_table ?? {};
  const tableChanged = version !== (previous.style_table?.version ?? 0) || id !== (previous.style_table?.id ?? 0);
  if (tableChanged || style.changed.length + style.removed.length > 0) {
    const entry = ([prop_id, value]: [number, StyleValue]) => ({ prop_id, ...value }) as StyleOverride;
    const patch: CommitOp = {
      kind: 'SetStyle',
      node_id,
      style_flags: tableChanged ? wire.STYLE_FLAG_APPLY_TABLE : 0,
      style_table_version: tableChanged ? version : 0,
      style_table_id: tableChanged ? id : 0,
      overrides: [
        ...style.changed.map(entry),
        ...style.removed.map(prop_id => ({ prop_id, kind: 'Unset' }) as const),
      ],
    };
    ops.push(tooBig(patch)
      ? { ...patch, style_flags: patch.style_flags | wire.STYLE_FLAG_CLEAR_OVERRIDES, overrides: [...next.style ?? []].map(entry) }
      : patch);
  }

  const masks = ({ events }: NodeFields) => ({
    capture_mask: events?.capture_mask ?? 0,
    bubble_mask: events?.bubble_mask ?? 0,
    passive_mask: events?.passive_mask ?? 0,
    prevent_default_mask: events?.prevent_default_mask ?? 0,
  });
  const before = masks(previous);
  const after = masks(next);
  if (before.capture_mask !== after.capture_mask || before.bubble_mask !== after.bubble_mask ||
      before.passive_mask !== after.passive_mask || before.prevent_default_mask !== after.prevent_default_mask) {
    ops.push({ kind: 'SetEventMask', node_id, ...after });
  }
  return ops;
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
  const node_id = { index: 1, gen: 1 };
  encodeCommitFrames({
    root_id: 1, root_incarnation: 1n, structural_epoch: 1n, commit_seq: 1n,
    ops: [
      { kind: 'CreateNode', node_id, node_kind, initial_flags: focusable ? wire.NODE_FLAG_FOCUSABLE : 0 },
      ...fieldOps(node_id, noFields, fields),
      ...a11yOps(node_id, null, resolveA11y(fields, () => node_id)),
    ],
  });
}
