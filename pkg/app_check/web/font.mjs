// A font for browsers with the measures of `Shaper.Fixed`: each letter is half as wide as the font size, and a
// line reaches 1 above and 1/4 below its baseline. All letters look the same, a block.

const u16 = (...values) => values.flatMap(value => [value >> 8 & 255, value & 255]);
const u32 = (...values) => values.flatMap(value => [value >>> 24, value >> 16 & 255, value >> 8 & 255, value & 255]);
const padded = bytes => [...bytes, ...Array((4 - bytes.length % 4) % 4).fill(0)];

const [EM, ASCENT, DESCENT, WIDTH] = [1000, 1000, 250, 500];
/** Left, bottom, right and top of the block. `block_mask` in app_check draws the same. */
export const BLOCK = [50, 0, 450, 700];
const RANGES = [[0x20, 0x17f], [0x2010, 0x2027], [0x2212, 0x2212]];

/** The bytes of a TrueType font. Glyph 0 is for all that is missing, 1 is the block, 2 is the space. */
export function testFont() {
  const [left, bottom, right, top] = BLOCK;
  // One contour with four points on it, clockwise.
  const block = padded([...u16(1, left, bottom, right, top, 3, 0), ...[1, 1, 1, 1], ...u16(left, 0, right - left, 0, bottom, top - bottom, 0, bottom - top & 0xffff)]);
  const groups = [[0x20, 2]];
  for (const [from, to] of RANGES) for (let code = Math.max(from, 0x21); code <= to; code++) groups.push([code, code === 0xa0 ? 2 : 1]);
  const names = ['Test', 'Regular', 'Test', 'Test', 'Version 1', 'Test'].map((text, i) => [i + 1, [...text].flatMap(char => u16(char.charCodeAt(0)))]);
  let nameAt = 0;
  const records = names.flatMap(([id, bytes]) => {
    const record = u16(3, 1, 0x409, id, bytes.length, nameAt);
    nameAt += bytes.length;
    return record;
  });
  const tables = {
    'OS/2': [...u16(4, WIDTH, 400, 5, 0), ...Array(20).fill(0), ...u16(0), ...Array(10).fill(0), ...u32(1, 0, 0, 0), ...[32, 32, 32, 32],
      ...u16(0x40, 0x20, 0x2212, ASCENT, -DESCENT & 0xffff, 0, ASCENT, DESCENT), ...u32(1, 0), ...u16(500, 700, 0, 32, 1)],
    cmap: [...u16(0, 1, 3, 10), ...u32(12), ...u16(12, 0), ...u32(16 + 12 * groups.length, 0, groups.length), ...groups.flatMap(([code, glyph]) => u32(code, code, glyph))],
    glyf: [...block, ...block],
    head: [...u32(0x10000, 0x10000, 0, 0x5f0f3cf5), ...u16(0x3, EM), ...Array(16).fill(0), ...u16(left, bottom, right, top, 0, 8, 2, 0, 0)],
    hhea: [...u32(0x10000), ...u16(ASCENT, -DESCENT & 0xffff, 0, WIDTH, 0, 0, right, 1, 0, 0, 0, 0, 0, 0, 0, 3)],
    hmtx: u16(WIDTH, left, WIDTH, left, WIDTH, 0),
    loca: u16(0, block.length / 2, block.length, block.length),
    maxp: [...u32(0x10000), ...u16(3, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)],
    name: [...u16(0, names.length, 6 + 12 * names.length), ...records, ...names.flatMap(([, bytes]) => bytes)],
    post: [...u32(0x30000, 0), ...u16(0, 50), ...u32(1, 0, 0, 0, 0)],
  };
  const tags = Object.keys(tables);
  let at = 12 + 16 * tags.length;
  const sum = bytes => { let total = 0; for (let i = 0; i < bytes.length; i += 4) total = total + (bytes[i] * 2 ** 24 + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3]) >>> 0; return total; };
  const directory = tags.flatMap(tag => {
    const bytes = padded(tables[tag]);
    const entry = [...[...tag].map(char => char.charCodeAt(0)), ...u32(sum(bytes), at, tables[tag].length)];
    at += bytes.length;
    return entry;
  });
  return Uint8Array.from([...u32(0x10000), ...u16(tags.length, 128, 3, tags.length * 16 - 128), ...directory, ...tags.flatMap(tag => padded(tables[tag]))]);
}
