// Compares the last frame of the host with the bridge's record of what React rendered. The rules of the
// stand-in for layout are in pkg/js_check/src/rows.blood: a node is as wide as the window, and has 20 px
// for each line of 8 px per byte.
import { decodeUtf8, encodeUtf8 } from './shims.mjs';

const line = 20_000;

/** What the window shows of the record, from the top, as `[id, y, height, text]`. */
function boxesOf(bridge, width, height) {
  const { record } = bridge;
  const inLine = Math.max(1, Math.floor(width / 8000));
  const boxes = [];
  let y = 0;
  const visit = node => {
    if (node.hidden) return;
    const text = node.input?.text ?? node.fields.text ?? '';
    const { index, gen } = record.nodeId(node);
    const box = [`${index}:${gen}`, y, 0, text];
    boxes.push(box);
    y += Math.ceil(encodeUtf8(text).length / inLine) * line;
    for (let child = node.first; child; child = child.next) visit(child);
    box[2] = y - box[1];
  };
  for (let child = record.root.first; child; child = child.next) visit(child);
  return boxes.filter(([, top, size]) => top < height && size > 0);
}

/** Returns the first difference in words, or an empty string. */
export function sameFrame({ texts, boxes }, bridge, width, height) {
  const bytes = Uint8Array.from({ length: texts.length / 2 }, (_, i) => parseInt(texts.slice(2 * i, 2 * i + 2), 16));
  const drawn = boxes.map(([id, y, size, start, length]) => [id, y, size, decodeUtf8(bytes.subarray(start, start + length))]);
  const expected = boxesOf(bridge, width, height);
  const lines = list => list.map(box => JSON.stringify(box).slice(0, 200));
  const [ours, theirs] = [lines(expected), lines(drawn)];
  const at = Array.from({ length: Math.max(ours.length, theirs.length) }, (_, i) => i).find(i => ours[i] !== theirs[i]);
  return at === undefined ? '' : `the host drew ${theirs[at]} and React rendered ${ours[at]}`;
}
