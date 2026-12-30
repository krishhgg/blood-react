// Compares the canonical bytes of a tree in Blood (spec §9.4) with the bridge's record of it.
import * as wire from '../../../../wire/v1/constants.js';
import { decodeUtf8 } from './shims.mjs';

/** Reads the parts that the random runs use, except for the revisions of an edit. */
function readTree(hex) {
  const bytes = Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));
  const view = new DataView(bytes.buffer);
  let at = 0;
  const skip = size => (at += size) - size;
  const u8 = () => view.getUint8(skip(1));
  const u32 = () => view.getUint32(skip(4), true);
  const u64 = () => view.getBigUint64(skip(8), true);
  const list = read => Array.from({ length: u32() }, read);
  const id = () => `${u32()}:${u32()}`;
  const text = () => { const size = u32(); return decodeUtf8(bytes.subarray(skip(size), at)); };
  const value = () => {
    const kind = u8();
    if (kind === wire.PROP_VAL_SET_STRING) return text();
    if (kind === wire.PROP_VAL_SET_FLOAT64) return view.getFloat64(skip(8), true);
    if (kind === wire.PROP_VAL_SET_BOOL) return u8() === 1;
    throw new Error(`a property has the kind ${kind}`);
  };
  const style = () => {
    const prop_id = view.getUint16(skip(2), true);
    const kind = u8();
    if (kind === wire.STYLE_VAL_STRING) return `${prop_id}=${text()}`;
    if (kind === wire.STYLE_VAL_FLOAT64) return `${prop_id}=${view.getFloat64(skip(8), true)}`;
    if (kind === wire.STYLE_VAL_COLOR_RGBA8) return `${prop_id}=${bytes.subarray(skip(4), at)}`;
    return `${prop_id}=${view.getInt32(skip(4), true)}`;
  };
  skip(4 + 4 + 4 + 8);
  const tree = { structural_epoch: u64(), commit_seq: u64(), children: list(id), detached: list(id) };
  tree.nodes = list(() => {
    const node = { id: id(), parent: id(), kind: u8(), flags: u8() };
    skip(2);
    Object.assign(node, { children: list(id), text: text() });
    skip(8 + 8 + 4 + 4);
    node.selection = [u32(), u32()];
    skip(4 + 4);
    node.style = list(style).sort();
    node.props = list(() => `${text()}=${value()}`).sort();
    node.masks = Array.from({ length: 4 }, u32);
    skip(1 + 1 + 2 + 4);
    for (let i = 0; i < 3; i++) text();
    for (let i = 0; i < 4; i++) id();
    return node;
  });
  if (at !== bytes.length) throw new Error('the bytes of the tree were read wrong');
  return tree;
}

/** The same of a record. */
function describeRecord(bridge) {
  const { record } = bridge;
  const nodes = [];
  const idOf = node => { const { index, gen } = record.nodeId(node) ?? { index: 0, gen: 0 }; return `${index}:${gen}`; };
  const childrenOf = parent => {
    const children = [];
    for (let child = parent.first; child; child = child.next) children.push(child);
    return children;
  };
  const visit = (node, parent) => {
    const { props = new Map(), style = new Map(), events = {}, text = '' } = node.fields;
    nodes.push({
      id: idOf(node), parent, kind: node.kind,
      flags: (node.hidden ? wire.NODE_FLAG_HIDDEN : 0) | (node.focusable ? wire.NODE_FLAG_FOCUSABLE : 0), children: childrenOf(node).map(idOf),
      text: node.input?.text ?? text, selection: node.input?.selection ?? [0, 0],
      style: [...style].map(([id, { value }]) => `${id}=${value}`).sort(),
      props: [...props].map(([key, { value }]) => `${key}=${value}`).sort(),
      masks: ['capture', 'bubble', 'passive', 'prevent_default'].map(name => events[`${name}_mask`] ?? 0),
    });
    for (const child of childrenOf(node)) visit(child, idOf(node));
  };
  for (const child of childrenOf(record.root)) visit(child, '0:0');
  return { structural_epoch: bridge.structural_epoch, commit_seq: record.commit_seq, children: childrenOf(record.root).map(idOf), detached: [], nodes };
}

/** Returns the first difference in words, or an empty string. */
export function sameTree(hex, bridge) {
  const lines = tree => JSON.stringify(tree, (_key, value) => (typeof value === 'bigint' ? String(value) : value), 1).split('\n');
  const [blood, ours] = [readTree(hex), describeRecord(bridge)].map(lines);
  const at = Array.from({ length: Math.max(blood.length, ours.length) }, (_, i) => i).find(i => blood[i] !== ours[i]);
  if (at !== undefined) return `Blood has ${blood[at]?.slice(0, 200)} and JavaScript ${ours[at]?.slice(0, 200)}`;
  const layout = `${bridge.structural_epoch}/${bridge.resize_epoch}`;
  for (const line of blood) {
    const size = /^ *"size=(.*?)",?$/.exec(line)?.[1];
    if (size !== undefined && size !== layout) return `a component has the size of ${size} at ${layout}`;
  }
  return '';
}
