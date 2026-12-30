// Random commits for the comparisons of `pkg/core` with the reference model. Most operations are valid
// for the tree they are written for, and some name wrong nodes on purpose.
import { C, encodeOpsPayload } from './wire-v1-codec.mjs';

export const NULL_ID = { index: 0, gen: 0 };
export const PRESET = [
  { index: 900, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_REUSABLE },
  { index: 901, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_REUSABLE },
  { index: 902, gen: C.MAX_NODE_GEN, state: C.SLOT_STATE_RETIRED },
  { index: 903, gen: C.MAX_NODE_GEN, state: C.SLOT_STATE_REUSABLE },
  // Retired before its last generation, which only a preset can be: the state alone must refuse it.
  { index: 904, gen: C.MAX_NODE_GEN - 1, state: C.SLOT_STATE_RETIRED },
];
const KINDS = [C.NODE_KIND_VIEW, C.NODE_KIND_VIEW, C.NODE_KIND_TEXT, C.NODE_KIND_TEXT_SPAN, C.NODE_KIND_IMAGE,
  C.NODE_KIND_INPUT, C.NODE_KIND_INPUT, C.NODE_KIND_TEXT_AREA, C.NODE_KIND_SCROLL_VIEW, C.NODE_KIND_FRAGMENT_ROOT,
  C.NODE_KIND_SVG, C.NODE_KIND_CANVAS, C.NODE_KIND_PORTAL];
export const TEXTS = ['', 'a', '\ufeffstarts with a mark', 'exactly twenty-three b.', 'more than twenty-three bytes of text',
  'é漢字🙂', '\u0000', 'x'.repeat(300)];
const KEYS = ['a', 'ab', 'b', 'Z', 'é', '漢', '🙂', '\uffee', 'a key that is longer than twenty-three bytes', 'title', 'id'];
// The last three are the bits of a NaN that is not the canonical one.
const FLOATS = [0, -0, 1.5, -1e300, 5e-324, Infinity, -Infinity, NaN, 0x7ff8000000000001n, 0xfff8000000000000n, 0x7ff0000000000001n];
const INT32S = [0, 1, -1, 1000, -1000, 2 ** 31 - 1, -(2 ** 31)];
// Enough for a node to get an index of its properties in Blood.
const MANY_KEYS = Array.from({ length: 90 }, (_, i) => `key ${i}${i % 9 === 0 ? ' with more than twenty-three bytes' : ''}`);
const INTS = [0n, -1n, 9007199254740993n, -(1n << 63n), (1n << 63n) - 1n];
export const EVENT_BITS = [C.EVENT_MASK_POINTER_DOWN, C.EVENT_MASK_KEY_DOWN, C.EVENT_MASK_SCROLL];

// Small, fast and the same everywhere (mulberry32).
export function randomFrom(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, chance: (p) => next() < p, pick: (items) => items[below(items.length)] };
}

/** What the commit being written has done to the tree so far, so that its operations can be valid. */
class Draft {
  constructor(sim) {
    this.sim = sim;
    this.nodes = new Map(); // index -> { id, kind, parent, children }, where a detached node has parent null.
    this.top = { id: NULL_ID, children: [] };
    this.gone = [];
    this.used = new Set();
    for (const n of sim.nodes.values()) this.nodes.set(n.id.index, { id: n.id, kind: n.kind, parent: null, children: [] });
    const adopt = (parent, children) => {
      for (const { index } of children) {
        const child = this.nodes.get(index);
        child.parent = parent;
        parent.children.push(child);
      }
    };
    adopt(this.top, sim.root_children);
    for (const n of sim.nodes.values()) adopt(this.nodes.get(n.id.index), n.children);
  }

  all() {
    return [...this.nodes.values()];
  }

  freshId(random) {
    const free = [...this.sim.slots.values()].filter((slot) => slot.state === C.SLOT_STATE_REUSABLE &&
      slot.gen !== C.MAX_NODE_GEN && slot.state !== C.SLOT_STATE_RETIRED && !this.nodes.has(slot.index) && !this.gone.some(({ index }) => index === slot.index));
    if (free.length > 0 && random.chance(0.6)) {
      const { index, gen } = random.pick(free);
      return { index, gen: gen + 1 };
    }
    let index = 1 + random.below(120);
    while (this.sim.slots.has(index) || this.used.has(index)) index += 1;
    return { index, gen: 1 };
  }

  create(id, kind) {
    this.used.add(id.index);
    this.nodes.set(id.index, { id, kind, parent: null, children: [] });
  }

  detach(node) {
    if (!node.parent) return;
    node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  }

  attach(parent, node, before) {
    this.detach(node);
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, node);
    node.parent = parent;
  }

  delete(node) {
    this.detach(node);
    const below = [node];
    while (below.length > 0) {
      const n = below.pop();
      below.push(...n.children);
      this.nodes.delete(n.id.index);
      this.gone.push(n.id);
    }
  }

  isUnder(node, ancestor) {
    for (let at = node; at; at = at.parent) if (at === ancestor) return true;
    return false;
  }
}

function changeProps(random) {
  const isMany = random.chance(0.1);
  return Array.from({ length: isMany ? random.below(150) : random.below(5) }, () => changeProp(random, isMany ? MANY_KEYS : KEYS));
}

function changeProp(random, keys) {
  const key = random.pick(keys);
  const val_kind = 1 + random.below(6);
  const value = { [C.PROP_VAL_SET_STRING]: random.pick(TEXTS), [C.PROP_VAL_SET_INT64]: random.pick(INTS),
    [C.PROP_VAL_SET_FLOAT64]: random.pick(FLOATS), [C.PROP_VAL_SET_BOOL]: random.chance(0.5) }[val_kind];
  return { key, val_kind, value };
}

const changeStyle = (random) => Array.from({ length: random.below(5) }, () => {
  const val_kind = random.below(8);
  const value = { [C.STYLE_VAL_COLOR_RGBA8]: [1, 2, 3, random.below(256)], [C.STYLE_VAL_FLOAT64]: random.pick(FLOATS),
    [C.STYLE_VAL_STRING]: random.pick(TEXTS), [C.STYLE_VAL_ENUM]: 0xffffffff }[val_kind] ?? random.pick(INT32S);
  // Mostly a few IDs, so that many overrides replace or remove one.
  const prop_id = 1 + random.below(random.chance(0.6) ? 12 : C.STYLE_PROP_MAX_V1);
  return { prop_id, val_kind, value };
});

function changeA11y(random, node_id, anyId) {
  const role = random.below(C.A11Y_ROLE_MAX_V1 + 1);
  if (random.chance(0.2)) {
    return { opcode: C.OP_SET_A11Y, node_id, a11y_flags: C.A11Y_OP_CLEAR_ALL, role: 0, present_mask: 0, clear_mask: 0, state_flags: 0 };
  }
  const present_mask = random.below(0x200);
  const clear_mask = random.below(0x200) & ~present_mask;
  return { opcode: C.OP_SET_A11Y, node_id, a11y_flags: 0, role, present_mask, clear_mask, state_flags: random.below(0x10000),
    label: random.pick(TEXTS), value: random.pick(TEXTS), description: random.pick(TEXTS),
    labelled_by: anyId(), described_by: anyId(), controls: anyId(), active_descendant: anyId() };
}

/** Writes operations that are valid when they come after those already in the draft. */
function validOp(random, draft, shape) {
  const all = draft.all();
  const roll = random.below(100);
  if (all.length === 0 || (roll < 22 && all.length < 70)) {
    const id = draft.freshId(random);
    const node_kind = random.pick(KINDS);
    draft.create(id, node_kind);
    return { opcode: C.OP_CREATE_NODE, node_id: id, node_kind, initial_flags: random.below(4) };
  }
  const anyId = () => (random.chance(0.3) ? NULL_ID : random.pick(all).id);
  // A deep tree keeps growing below its newest nodes, and a wide one beside them.
  const parentFor = (node) => {
    const allowed = [draft.top, ...all].filter((parent) => !draft.isUnder(parent, node));
    if (shape === 'deep') return allowed[allowed.length - 1 - random.below(Math.min(2, allowed.length))];
    return shape === 'wide' && random.chance(0.8) ? draft.top : random.pick(allowed);
  };
  if (roll < 60) {
    const loose = all.filter((node) => !node.parent);
    const child = loose.length > 0 && random.chance(0.7) ? random.pick(loose) : random.pick(all);
    if (child.parent && random.chance(0.15)) {
      const parent = child.parent.id;
      draft.detach(child);
      return { opcode: C.OP_REMOVE_CHILD, parent, child: child.id };
    }
    const opcode = child.parent || random.chance(0.3) ? C.OP_MOVE_BEFORE : C.OP_INSERT_BEFORE;
    const parent = parentFor(child);
    const siblings = parent.children.filter((node) => node !== child);
    const before = siblings.length > 0 && random.chance(0.6) ? random.pick(siblings) : null;
    draft.attach(parent, child, before);
    return { opcode, parent: parent.id, child: child.id, before_sibling: before?.id ?? NULL_ID };
  }
  const node = random.pick(all);
  const node_id = node.id;
  if (roll < 66 || all.length >= 70) {
    draft.delete(node);
    return { opcode: C.OP_DELETE_SUBTREE, node_id };
  }
  if (roll < 74) return { opcode: C.OP_SET_PROPS, node_id, mode_flags: random.below(4) === 0 ? 1 : 0, entries: changeProps(random) };
  if (roll < 80) {
    const style_flags = random.below(4);
    const tableField = () => (style_flags & C.STYLE_FLAG_APPLY_TABLE ? random.below(5) : 0);
    return { opcode: C.OP_SET_STYLE, node_id, style_flags, style_table_version: tableField(), style_table_id: tableField(), overrides: changeStyle(random) };
  }
  if (roll < 84) return changeA11y(random, node_id, anyId);
  if (roll < 87) return { opcode: C.OP_SET_HIDDEN, node_id, hidden: random.chance(0.5) };
  if (roll < 90) {
    const mask = () => random.below(0x10000);
    return { opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: mask(), bubble_mask: mask(), passive_mask: mask(), prevent_default_mask: mask() };
  }
  const acks = [...draft.sim.pending_event_acks].filter(([seq, ack]) => !draft.used.has(seq) &&
    draft.nodes.get(ack.node_id.index)?.id.gen === ack.node_id.gen);
  if (acks.length > 0 && roll < 94) {
    const [event_seq, ack] = random.pick(acks);
    draft.used.add(event_seq);
    return { opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: random.chance(0.5) };
  }
  const editable = all.filter(({ kind }) => kind === C.NODE_KIND_INPUT || kind === C.NODE_KIND_TEXT_AREA);
  const ack_edit_rev = random.below(6);
  if (editable.length > 0 && roll < 97) {
    return { opcode: C.OP_SET_EDIT_STATE, node_id: random.pick(editable).id, ack_edit_rev, sel_start_utf8: random.below(9),
      sel_end_utf8: random.below(9), sel_start_utf16: random.below(9), sel_end_utf16: random.below(9),
      ime_behavior: random.below(3), edit_flags: random.below(4) };
  }
  const texts = [...editable, ...all.filter(({ kind }) => kind === C.NODE_KIND_TEXT || kind === C.NODE_KIND_TEXT_SPAN)];
  if (texts.length === 0) return { opcode: C.OP_SET_HIDDEN, node_id, hidden: true };
  const text_flags = random.below(2);
  return { opcode: C.OP_SET_TEXT, node_id: random.pick(texts).id, text_flags, ack_edit_rev: text_flags ? ack_edit_rev : 0, text: random.pick(TEXTS) };
}

/** An operation that names IDs of every sort in any place, so several checks can fail at once. */
function wildOp(random, draft) {
  const slots = [...draft.sim.slots.values()];
  const ids = [
    () => NULL_ID,
    ...Array.from({ length: 4 }, () => () => random.pick(draft.all())?.id ?? NULL_ID),
    () => random.pick(draft.gone) ?? NULL_ID,
    () => { const s = random.pick(slots); return s ? { index: s.index, gen: s.gen } : NULL_ID; },
    () => { const s = random.pick(slots); return s ? { index: s.index, gen: s.gen === C.MAX_NODE_GEN ? 1 : s.gen + 1 } : NULL_ID; },
    () => ({ index: 2000 + random.below(3), gen: 1 + random.below(2) }),
  ];
  const any = () => random.pick(ids)();
  const some = () => {
    const id = any();
    return id.index === 0 ? { index: 2000, gen: 1 } : id;
  };
  const node_id = some();
  return random.pick([
    () => ({ opcode: C.OP_CREATE_NODE, node_id, node_kind: random.pick(KINDS), initial_flags: 0 }),
    () => ({ opcode: C.OP_CREATE_NODE, node_id: random.pick(PRESET.map(({ index }) => ({ index, gen: C.MAX_NODE_GEN }))), node_kind: 1, initial_flags: 0 }),
    () => ({ opcode: C.OP_CREATE_NODE, node_id: random.pick(draft.gone) ?? node_id, node_kind: 1, initial_flags: 0 }),
    () => ({ opcode: C.OP_INSERT_BEFORE, parent: any(), child: some(), before_sibling: any() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: NULL_ID, child: some(), before_sibling: some() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: any(), child: some(), before_sibling: any() }),
    () => ({ opcode: C.OP_MOVE_BEFORE, parent: any(), child: some(), before_sibling: NULL_ID }),
    () => ({ opcode: C.OP_REMOVE_CHILD, parent: any(), child: some() }),
    () => ({ opcode: C.OP_DELETE_SUBTREE, node_id }),
    () => ({ opcode: C.OP_SET_HIDDEN, node_id, hidden: true }),
    () => ({ opcode: C.OP_SET_TEXT, node_id, text_flags: 0, ack_edit_rev: 0, text: 'wild' }),
    () => ({ opcode: C.OP_SET_EDIT_STATE, node_id, ack_edit_rev: 9, sel_start_utf8: 0, sel_end_utf8: 0, sel_start_utf16: 0, sel_end_utf16: 0, ime_behavior: 0, edit_flags: 0 }),
    () => ({ opcode: C.OP_SET_PROPS, node_id, mode_flags: 1, entries: [] }),
    () => ({ opcode: C.OP_SET_STYLE, node_id, style_flags: 2, style_table_version: 0, style_table_id: 0, overrides: [] }),
    () => ({ opcode: C.OP_SET_A11Y, node_id, a11y_flags: 0, role: 1, present_mask: 1, clear_mask: 0, state_flags: 0 }),
    () => ({ opcode: C.OP_SET_EVENT_MASK, node_id, capture_mask: 1, bubble_mask: 0, passive_mask: 0, prevent_default_mask: 0 }),
    () => {
      const [event_seq, ack] = random.pick([...draft.sim.pending_event_acks]) ?? [1n, { node_id: NULL_ID, event_bit: 1 }];
      const wrong = random.pick([{ event_seq: event_seq > 1000n ? event_seq - 1000n : event_seq + 1000n }, { event_bit: ack.event_bit << 1 }, { node_id: any() }, {}]);
      return { opcode: C.OP_EVENT_ACK, ...ack, event_seq, prevented: true, ...wrong };
    },
  ])();
}

export function randomCommit(random, sim, shape) {
  const draft = new Draft(sim);
  const ops = Array.from({ length: random.below(12) }, () => validOp(random, draft, shape));
  if (random.chance(0.35)) {
    const wild = Array.from({ length: 1 + random.below(2) }, () => wildOp(random, draft));
    ops.splice(random.chance(0.7) ? ops.length : random.below(ops.length + 1), 0, ...wild);
  }
  const payload = encodeOpsPayload(ops);
  if (payload.length > 0 && random.chance(0.04)) payload[random.below(payload.length)] ^= 1 << random.below(8);
  return { ops, op_count: ops.length + (random.chance(0.02) ? 1 : 0), payload };
}
