// Usage: node infrastructure/scripts/generate-icons.mjs apps/web/public/icons
// Generates the PWA icons: a dark rounded square with a white price tag and a green
// downward arrow (price drop). Pure Node (zlib); run once, outputs are committed.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      // 4x supersampling for smooth edges
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < 2; sy++)
        for (let sx = 0; sx < 2; sx++) {
          const p = pixel((x + (sx + 0.5) / 2) / size, (y + (sy + 0.5) / 2) / size);
          for (let i = 0; i < 4; i++) acc[i] += p[i] / 4;
        }
      raw.set(acc.map(Math.round), y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const BG = [15, 23, 42, 255],
  WHITE = [255, 255, 255, 255],
  GREEN = [34, 197, 94, 255],
  CLEAR = [0, 0, 0, 0];
const roundedSquare = (x, y, r, inset = 0) => {
  const lo = inset,
    hi = 1 - inset;
  if (x < lo || x > hi || y < lo || y > hi) return false;
  const cx = Math.min(Math.max(x, lo + r), hi - r),
    cy = Math.min(Math.max(y, lo + r), hi - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
// Price tag: rectangle with a pointed left side and a hole, scaled into [s0, s1].
function tag(x, y) {
  const inRect = x >= 0.36 && x <= 0.74 && y >= 0.3 && y <= 0.62;
  const inPoint = x >= 0.22 && x < 0.36 && Math.abs(y - 0.46) <= (x - 0.22) * (0.16 / 0.14);
  const hole = (x - 0.34) ** 2 + (y - 0.46) ** 2 <= 0.035 ** 2;
  return (inRect || inPoint) && !hole;
}
function arrow(x, y) {
  const shaft = x >= 0.6 && x <= 0.68 && y >= 0.56 && y <= 0.72;
  const head = y >= 0.7 && y <= 0.82 && Math.abs(x - 0.64) <= (0.82 - y) * 0.9;
  return shaft || head;
}
const icon = (maskable) => (x, y) => {
  // Maskable icons keep the motif inside the 80% safe zone and fill the whole square.
  const s = maskable ? 0.8 : 1,
    o = (1 - s) / 2;
  const u = (x - o) / s,
    v = (y - o) / s;
  if (!maskable && !roundedSquare(x, y, 0.2)) return CLEAR;
  if (arrow(u, v)) return GREEN;
  if (tag(u, v)) return WHITE;
  return BG;
};
// Monochrome badge (Android status bar): white glyph on transparent.
const badge = (x, y) => (tag(x, y) || arrow(x, y) ? WHITE : CLEAR);
const out = process.argv[2];
writeFileSync(`${out}/icon-192.png`, png(192, icon(false)));
writeFileSync(`${out}/icon-512.png`, png(512, icon(false)));
writeFileSync(`${out}/icon-maskable-512.png`, png(512, icon(true)));
writeFileSync(`${out}/apple-touch-icon.png`, png(180, icon(true)));
writeFileSync(`${out}/badge-96.png`, png(96, badge));
