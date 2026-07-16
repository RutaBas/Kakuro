/*
 * gen-icons.js — generate PWA icons with no image dependency, using Node's
 * built-in zlib to encode real PNGs. Draws Kakuro's signature diagonal-split
 * clue cell with an adjacent across + down run on a dark background.
 * Writes icons/icon-{180,192,512}.png. Run: node scripts/gen-icons.js
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// ── minimal PNG (RGBA) encoder ──
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

// ── draw one icon ──
function draw(N) {
  const buf = Buffer.alloc(N * N * 4);
  const set = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= N || y >= N) return;
    const i = (y * N + x) * 4;
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
  };
  const rect = (x0, y0, x1, y1, col) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y, col[0], col[1], col[2]);
  };
  const BG = [15, 18, 32], A = [92, 200, 255], B = [183, 139, 255],
        LINE = [75, 86, 128], WHITE = [244, 246, 255];
  rect(0, 0, N, N, BG);

  // layout: a clue cell top-left, an across run cell to its right, a down run below.
  const u = Math.round(N * 0.14);       // unit / padding
  const cell = Math.round(N * 0.34);    // clue cell size
  const cx = u, cy = u;                 // clue cell top-left

  // clue cell: diagonal split (top-right = across accent, bottom-left = down accent)
  for (let y = 0; y < cell; y++)
    for (let x = 0; x < cell; x++) {
      const upperRight = x / cell > y / cell;
      const col = Math.abs(x / cell - y / cell) < 0.045 ? LINE : upperRight ? A : B;
      set(cx + x, cy + y, col[0], col[1], col[2]);
    }

  // white "run" cells: one to the right (across), one below (down)
  const gap = Math.round(N * 0.02);
  rect(cx + cell + gap, cy, cx + cell + gap + cell, cy + cell, WHITE);
  rect(cx, cy + cell + gap, cx + cell, cy + cell + gap + cell, WHITE);
  // a filled solved cell diagonally (accent tint) to complete the crossword look
  rect(cx + cell + gap, cy + cell + gap, cx + cell + gap + cell, cy + cell + gap + cell, [36, 44, 74]);

  return buf;
}

const outDir = path.join(__dirname, "..", "icons");
fs.mkdirSync(outDir, { recursive: true });
[180, 192, 512].forEach((n) => {
  fs.writeFileSync(path.join(outDir, "icon-" + n + ".png"), encodePNG(n, n, draw(n)));
  console.log("wrote icons/icon-" + n + ".png");
});
