// Compares pictures of the boxes of a page, px by px. The px of texts are left out, because each system draws them in
// its own way.

/** Pixels may differ this much in a channel, of 255. */
const TOLERANCE = 1;
/**
 * Renderers give each px on a curve another part of a thin border. So in rounded corners the mean of 2 x 2 px counts,
 * as a part of the contrast near it. In `started.png` Chromium is up to 0.16 away from the slow painter, and at least
 * 0.21 with a radius that is 1 px larger or smaller.
 */
const TOLERANCE_OF_CURVES = 0.18;
/** How many px around a curve have its contrast. */
const NEAR = 7;

/** Marks the px of a rectangle of 1/1000 CSS px, and some around it. */
function mark(marks, { width, height }, [x, y, w, h], scale, around) {
  const [left, top] = [x, y].map((each) => Math.max(Math.floor(each / 1000 * scale) - around, 0));
  const [right, bottom] = [Math.min(Math.ceil((x + w) / 1000 * scale) + around, width), Math.min(Math.ceil((y + h) / 1000 * scale) + around, height)];
  for (let row = top; row < bottom; row++) if (left < right) marks.fill(1, row * width + left, row * width + right);
}

const isInside = ([x, y, w, h], outer) => !outer || (x < outer[0] + outer[2] && x + w > outer[0] && y < outer[1] + outer[3] && y + h > outer[1]);

/**
 * `found` and `expected` have `width`, `height` and `rgb`. `nodes` are those of the record of Chromium, with the box
 * that scrolls them. Returns what was compared, and what is wrong or `null`. `scale` is px for each CSS px, and
 * `leftOut` are more rectangles to leave out.
 */
export function comparePictures(found, expected, nodes, { scale = 1, leftOut = [] } = {}) {
  const { width, height } = expected;
  if (found.width !== width || found.height !== height) return { summary: 'not compared', wrong: `it has ${found.width} x ${found.height} px, in Chromium ${width} x ${height}` };
  const isOut = new Uint8Array(width * height);
  const isCurved = new Uint8Array(width * height);
  for (const rect of leftOut) mark(isOut, expected, rect, scale, 0);
  for (const node of nodes) {
    if (!isInside(node.rect, node.window)) continue;
    // Chromium only tells how wide the whole of a text is that `truncate` cuts off.
    const [left, top, length, high] = node.text === undefined ? node.text_rect ?? [0, 0, 0, 0] : node.rect;
    const line = node.line?.[2] ?? length;
    if (length > 0) mark(isOut, expected, [left, top, Math.min(length, line), high], scale, scale);
    const [x, y, w, h] = node.rect;
    const radius = node.radius * 1000;
    if (!radius) continue;
    for (const left of [x, x + w - radius]) for (const top of [y, y + h - radius]) mark(isCurved, expected, [left, top, radius, radius], scale, 0);
  }
  const differenceAt = (i, channel) => found.rgb[i * 3 + channel] - expected.rgb[i * 3 + channel];
  const contrastAt = (x, y, channel) => {
    let [least, most] = [255, 0];
    for (let row = Math.max(y - NEAR, 0); row <= Math.min(y + NEAR, height - 1); row++) {
      for (let column = Math.max(x - NEAR, 0); column <= Math.min(x + NEAR, width - 1); column++) {
        const i = row * width + column;
        if (isOut[i]) continue;
        least = Math.min(least, expected.rgb[i * 3 + channel]);
        most = Math.max(most, expected.rgb[i * 3 + channel]);
      }
    }
    return most - least;
  };
  /** The mean difference of the 2 x 2 px from here, or 0 if texts are among them. */
  const meanAt = (i, channel) => {
    const square = [i, i + 1, i + width, i + width + 1];
    return square.some((each) => each >= isOut.length || isOut[each]) ? 0 : Math.abs(square.reduce((sum, each) => sum + differenceAt(each, channel), 0)) / 4;
  };
  const wrong = [];
  let [compared, curved, worst] = [0, 0, 0];
  for (let i = 0; i < isOut.length; i++) {
    if (isOut[i]) continue;
    compared++;
    curved += isCurved[i];
    const [x, y] = [i % width, Math.floor(i / width)];
    for (let channel = 0; channel < 3; channel++) {
      const difference = Math.abs(differenceAt(i, channel));
      const mean = isCurved[i] ? meanAt(i, channel) : 0;
      const share = mean > TOLERANCE ? mean / contrastAt(x, y, channel) : 0;
      worst = Math.max(worst, share);
      if (share > TOLERANCE_OF_CURVES || (!isCurved[i] && difference > TOLERANCE)) {
        wrong.push([x, y, difference]);
        break;
      }
    }
  }
  const summary = `${compared} px compared, ${curved} of them in rounded corners, and ${isOut.length - compared} left out under texts; in corners the mean of 2 x 2 px differs by ${worst.toFixed(2)} of the contrast at most`;
  if (wrong.length === 0) return { summary, wrong: null };
  const [xs, ys] = [wrong.map(([x]) => x), wrong.map(([, y]) => y)];
  return { summary, wrong: `${wrong.length} px differ, by ${Math.max(...wrong.map(([, , by]) => by))} of 255 at most, between ${Math.min(...xs)},${Math.min(...ys)} and ${Math.max(...xs)},${Math.max(...ys)}` };
}

/** Adds the box that scrolls a node, and for a text the line that it is in. The record has each node after its parent. */
export function addSurroundings(nodes) {
  const windows = [];
  return nodes.map((node, i) => {
    const around = nodes[node.parent];
    windows[i] = around?.scrolls ? around.rect : windows[node.parent] ?? null;
    return { ...node, window: windows[i], ...(node.text === undefined ? {} : { line: around.rect }) };
  });
}
