// A font for tests, made here so that every machine has the same one. Each character from the space to
// the tilde is empty and half an em wide. The baseline is at 0.8 em of a line of 1 em.

const EM = 1000;
const ASCENT = 800;
const DESCENT = 200;
const [FIRST, LAST] = [0x20, 0x7e];

const u16 = (...values) => Buffer.concat(values.map((value) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value & 0xffff);
  return bytes;
}));
const u32 = (...values) => Buffer.concat(values.map((value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0);
  return bytes;
}));

function cmap() {
  // Format 4 with one range, which starts at glyph 1, and the end mark.
  const table = u16(4, 32, 0, 4, 4, 1, 0, LAST, 0xffff, 0, FIRST, 0xffff, 1 - FIRST, 1, 0, 0);
  return Buffer.concat([u16(0, 1, 3, 1), u32(12), table]);
}

function name() {
  const texts = [[1, 'Test'], [2, 'Regular'], [3, 'Test'], [4, 'Test'], [6, 'Test']];
  const encoded = texts.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  let offset = 0;
  const records = texts.map(([id], i) => {
    const record = u16(3, 1, 0x409, id, encoded[i].length, offset);
    offset += encoded[i].length;
    return record;
  });
  return Buffer.concat([u16(0, texts.length, 6 + 12 * texts.length), ...records, ...encoded]);
}

function os2() {
  return Buffer.concat([
    u16(4, EM / 2, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0), Buffer.alloc(10), u32(1, 0, 0, 0),
    Buffer.from('TEST'), u16(0x40, FIRST, LAST, ASCENT, -DESCENT, 0, ASCENT, DESCENT), u32(1, 0), u16(500, 700, 0, FIRST, 1),
  ]);
}

export function testFont() {
  const glyphs = LAST - FIRST + 2;
  const tables = {
    'OS/2': os2(),
    'cmap': cmap(),
    'glyf': Buffer.alloc(4),
    'head': Buffer.concat([u32(0x10000, 0x10000, 0, 0x5f0f3cf5), u16(3, EM), Buffer.alloc(16), u16(0, 0, 0, 0, 0, 8, 2, 0, 0)]),
    'hhea': Buffer.concat([u32(0x10000), u16(ASCENT, -DESCENT, 0, EM / 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1)]),
    'hmtx': u16(EM / 2, 0, ...Array(glyphs - 1).fill(0)),
    'loca': u16(...Array(glyphs + 1).fill(0)),
    'maxp': Buffer.concat([u32(0x10000), u16(glyphs, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    'name': name(),
    'post': Buffer.concat([u32(0x30000, 0), u16(-100, 50), u32(1, 0, 0, 0, 0)]),
  };
  const names = Object.keys(tables);
  const header = [u32(0x10000), u16(names.length, 128, 3, names.length * 16 - 128)];
  let offset = 12 + 16 * names.length;
  const bodies = [];
  for (const tag of names) {
    const body = Buffer.concat([tables[tag], Buffer.alloc(-tables[tag].length & 3)]);
    let sum = 0;
    for (let i = 0; i < body.length; i += 4) sum = (sum + body.readUInt32BE(i)) >>> 0;
    header.push(Buffer.from(tag), u32(sum, offset, tables[tag].length));
    bodies.push(body);
    offset += body.length;
  }
  const font = Buffer.concat([...header, ...bodies]);
  let sum = 0;
  for (let i = 0; i < font.length; i += 4) sum = (sum + font.readUInt32BE(i)) >>> 0;
  font.writeUInt32BE((0xb1b0afba - sum) >>> 0, 12 + 16 * names.length + Object.values(tables).slice(0, 3)
    .reduce((size, table) => size + table.length + (-table.length & 3), 0) + 8);
  return font;
}
