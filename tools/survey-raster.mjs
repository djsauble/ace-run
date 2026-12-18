/**
 * Raster helpers for the course survey tools: read a float GeoTIFF, sample it, and draw a check map.
 * No dependencies. Used by tools/survey-champoeg.mjs.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

/** Read an uncompressed 32-bit float TIFF (strips or tiles, one band) as { w, h, data }. */
export function readTiffF32(file) {
  const b = fs.readFileSync(file);
  const le = b.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const f32 = (o) => (le ? b.readFloatLE(o) : b.readFloatBE(o));
  const ifd = u32(4);
  const tags = {};
  for (let i = 0; i < u16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    const tag = u16(e);
    const type = u16(e + 2);
    const count = u32(e + 4);
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8 }[type] ?? 1;
    const off = count * size <= 4 ? e + 8 : u32(e + 8);
    const vals = [];
    for (let k = 0; k < Math.min(count, 100000); k++) {
      if (type === 3) vals.push(u16(off + k * 2));
      else if (type === 4) vals.push(u32(off + k * 4));
      else if (type === 1) vals.push(b[off + k]);
    }
    tags[tag] = vals;
  }
  const w = tags[256][0];
  const h = tags[257][0];
  if ((tags[259]?.[0] ?? 1) !== 1) throw new Error(`${file}: compressed TIFFs are not supported`);
  const data = new Float32Array(w * h);
  if (tags[273]) {
    const rowsPerStrip = tags[278]?.[0] ?? h;
    let row = 0;
    for (const o of tags[273]) {
      const rows = Math.min(rowsPerStrip, h - row);
      for (let r = 0; r < rows; r++) for (let c = 0; c < w; c++) data[(row + r) * w + c] = f32(o + (r * w + c) * 4);
      row += rows;
    }
  } else if (tags[324]) {
    const tw = tags[322][0];
    const th = tags[323][0];
    const across = Math.ceil(w / tw);
    tags[324].forEach((o, t) => {
      const tx = (t % across) * tw;
      const ty = Math.floor(t / across) * th;
      for (let r = 0; r < th && ty + r < h; r++) {
        for (let c = 0; c < tw && tx + c < w; c++) data[(ty + r) * w + tx + c] = f32(o + (r * tw + c) * 4);
      }
    });
  } else throw new Error(`${file}: no strips or tiles`);
  return { w, h, data };
}

/**
 * Bilinear sampler over a raster that covers `frame` ({ xmin, xmax, zmin, zmax }, local meters,
 * row 0 at zmin). Clamps at the edges.
 */
export function sampler(r, frame) {
  const sx = r.w / (frame.xmax - frame.xmin);
  const sz = r.h / (frame.zmax - frame.zmin);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  return (lx, lz) => {
    const u = (lx - frame.xmin) * sx - 0.5;
    const v = (lz - frame.zmin) * sz - 0.5;
    const u0 = clamp(Math.floor(u), 0, r.w - 2);
    const v0 = clamp(Math.floor(v), 0, r.h - 2);
    const fu = clamp(u - u0, 0, 1);
    const fv = clamp(v - v0, 0, 1);
    const a = r.data[v0 * r.w + u0];
    const b = r.data[v0 * r.w + u0 + 1];
    const c = r.data[(v0 + 1) * r.w + u0];
    const d = r.data[(v0 + 1) * r.w + u0 + 1];
    return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv;
  };
}

/** Resample a raster that covers `frame` onto a square grid of `cell` meters over the same frame. */
export function resample(r, frame, cell) {
  const s = sampler(r, frame);
  const w = Math.round((frame.xmax - frame.xmin) / cell);
  const h = Math.round((frame.zmax - frame.zmin) / cell);
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data[y * w + x] = s(frame.xmin + (x + 0.5) * cell, frame.zmin + (y + 0.5) * cell);
  }
  return { w, h, data };
}

/* ── Drawing, for check maps ── */

export function makeImage(w, h) {
  return { w, h, rgb: new Uint8Array(w * h * 3) };
}

export function dot(img, x, y, c, a = 1) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return;
  const i = (y * img.w + x) * 3;
  for (let k = 0; k < 3; k++) img.rgb[i + k] = Math.round(img.rgb[i + k] * (1 - a) + c[k] * a);
}

export function line(img, x0, y0, x1, y1, c, thick = 1, a = 1) {
  const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0)) + 1;
  const t = Math.floor(thick / 2);
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const y = y0 + ((y1 - y0) * i) / n;
    for (let dx = -t; dx <= t; dx++) for (let dy = -t; dy <= t; dy++) dot(img, x + dx, y + dy, c, a);
  }
}

export function circle(img, cx, cy, r, c, a = 1, fill = false) {
  if (fill) {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) dot(img, cx + x, cy + y, c, a);
    return;
  }
  const n = Math.max(12, Math.ceil(r * 7));
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    dot(img, cx + Math.cos(t) * r, cy + Math.sin(t) * r, c, a);
  }
}

// prettier-ignore
const DIGITS = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001001001001',
  '8': '111101111101111', '9': '111101111001111', '-': '000000111000000',
};

/** Draw a number in a 3×5 pixel font on a dark plate. */
export function label(img, x, y, n, c, scale = 2) {
  const s = String(n);
  for (let yy = -1; yy < 5 * scale + 1; yy++) for (let xx = -1; xx < s.length * 4 * scale; xx++) dot(img, x + xx, y + yy, [0, 0, 0], 0.7);
  [...s].forEach((ch, i) => {
    const g = DIGITS[ch];
    if (!g) return;
    for (let r = 0; r < 5; r++) {
      for (let q = 0; q < 3; q++) {
        if (g[r * 3 + q] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) dot(img, x + (i * 4 + q) * scale + sx, y + r * scale + sy, c);
      }
    }
  });
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function writePng(file, img) {
  const { w, h, rgb } = img;
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * stride + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 2; // RGB
  fs.writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}
