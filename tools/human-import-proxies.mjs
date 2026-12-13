#!/usr/bin/env node
/**
 * Fitted meshes for the MakeHuman golfer: scalp hair and shoes from the MakeHuman system-asset pack
 * (CC0), made ready for src/render/human/parts/fit.ts.
 *
 *   node tools/human-import-proxies.mjs            download what is missing, then build
 *   node tools/human-import-proxies.mjs --force    download again, then build
 *
 * Run after tools/human-import.mjs (which runs this last when it exists): it reads human.json for the
 * body vertex count and the kept helper vertices (`extraVerts`), because every reference is written
 * in morph-vertex space. A base.obj vertex v is morph vertex v when v < counts.body, else
 * counts.body + extraVerts.indexOf(v). A reference to anything not kept (teeth, tongue, genitals)
 * fails loudly.
 *
 * Reads data files only (obj, mhclo, png, the pack's license index). No MakeHuman program code is
 * used or ported.
 *
 * Output:
 *   public/assets/human/proxies.json   manifest (format in src/render/human/asset.ts, FittedProxy)
 *   public/assets/human/proxies.bin    per key: .ref .w .off .rIdx .uv .index, and .delete for shoes
 *   public/assets/human/hair_<name>.png   gray + alpha: gray is the strand shade (linear, 128 = the
 *                                        asset's mean), alpha the coverage; tinted at runtime
 *   public/assets/human/shoe_<name>.png   gray: surface detail (linear, 128 = local mean), with
 *                                        the source's color blocks, logos, and dirt filtered out
 *   public/assets/credits/human-proxies.md
 *
 * PNGs are encoded here with fixed filters and zlib settings, so the same sources give the same
 * bytes. Needs macOS (sips) to decode and resize the pack's PNGs.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'human');
const OUT = join(ROOT, 'public', 'assets', 'human');
const CREDITS = join(ROOT, 'public', 'assets', 'credits', 'human-proxies.md');
const UA = 'ace-run-asset-import/1.0';
const PACK_URL = 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip';
const PACK_SIZE = 280737770;
const PACK_INDEX = 'packs/makehuman_system_assets.json';
const FORCE = process.argv.includes('--force');
const DM = 0.1;

/* ───────────────────────────── What we take ───────────────────────────── */

/**
 * Hairs by pack asset: the folder, the diffuse map, and the output texture edge. Every one fits the
 * body (hm08) and references body vertices only.
 */
const HAIRS = {
  short02: { dir: 'hair/short02', tex: 'short02_diffuse.png', size: 512 },
  bob02: { dir: 'hair/bob02', tex: 'bob02_diffuse.png', size: 1024 },
  long01: { dir: 'hair/long01', tex: 'long01_diffuse.png', size: 1024 },
  ponytail01: { dir: 'hair/ponytail01', tex: 'ponytail01_diffuse.png', size: 1024 },
  afro01: { dir: 'hair/afro01', tex: 'afro_diffuse.png', size: 512 },
};

/**
 * Shoes: the pack's sneaker (shoes02; shoes05 and 06 share its mesh) and its low derby (shoes01;
 * shoes04 shares it). Both reference the tights helper only and come with a crew sock modeled up the
 * shin. One texture per mesh is kept, for surface detail; colors come from the golfer.
 */
const SHOES = {
  shoes02: { dir: 'clothes/shoes02', tex: 'shoes02_diffuse.png', size: 512 },
  shoes01: { dir: 'clothes/shoes01', tex: 'shoes01_diffuse.png', size: 512 },
};

/* ───────────────────────────── Download ───────────────────────────── */

const log = (s) => console.log(s);
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

function atomicWrite(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

async function fetchBytes(url, range) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const headers = { 'User-Agent': UA };
      if (range) headers.Range = `bytes=${range[0]}-${range[1]}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      if (range && res.status !== 206) throw new Error(`no range support at ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw last;
}

/** The pack's central directory, shared with tools/human-import.mjs's cache. */
async function packIndex() {
  const local = join(CACHE, 'pack', 'central-directory.json');
  if (!FORCE && existsSync(local)) return JSON.parse(readFileSync(local, 'utf8'));
  const tailLen = 65536;
  const tail = await fetchBytes(PACK_URL, [PACK_SIZE - tailLen, PACK_SIZE - 1]);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('pack: no end of central directory (did the file change?)');
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOff = tail.readUInt32LE(eocd + 16);
  const cd = await fetchBytes(PACK_URL, [cdOff, cdOff + cdSize - 1]);
  const index = {};
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('pack: bad central directory entry');
    const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    index[name] = {
      method: cd.readUInt16LE(p + 10),
      crc: cd.readUInt32LE(p + 16),
      csize: cd.readUInt32LE(p + 20),
      usize: cd.readUInt32LE(p + 24),
      offset: cd.readUInt32LE(p + 42),
    };
    p += 46 + nameLen + extraLen + commentLen;
  }
  atomicWrite(local, JSON.stringify(index));
  log(`  read pack directory (${count} entries)`);
  return index;
}

async function packFile(index, name) {
  const local = join(CACHE, 'pack', name);
  if (!FORCE && existsSync(local)) return readFileSync(local);
  const e = index[name];
  if (!e) throw new Error(`pack: no entry ${name}`);
  // Local header is 30 bytes plus a name and extra field we have not seen yet; over-read a little.
  const head = await fetchBytes(PACK_URL, [e.offset, e.offset + 30 + 1024 + e.csize - 1]);
  if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`pack: bad local header for ${name}`);
  const start = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const raw = head.subarray(start, start + e.csize);
  const data = e.method === 8 ? inflateRawSync(raw) : e.method === 0 ? Buffer.from(raw) : null;
  if (!data) throw new Error(`pack: unsupported compression ${e.method} for ${name}`);
  if (data.length !== e.usize || crc32(data) !== e.crc) throw new Error(`pack: checksum mismatch for ${name}`);
  atomicWrite(local, data);
  log(`  downloaded ${name} (${kb(data.length)})`);
  return data;
}

/* ───────────────────────────── Parsers ───────────────────────────── */

/** OBJ: positions, texcoords, and faces as { v: [...], t: [...] } with 0-based indices. */
function parseObj(text) {
  const v = [], vt = [], faces = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const s = line.trim().split(/\s+/);
      v.push(+s[1], +s[2], +s[3]);
    } else if (line.startsWith('vt ')) {
      const s = line.trim().split(/\s+/);
      vt.push(+s[1], +s[2]);
    } else if (line.startsWith('f ')) {
      const s = line.trim().split(/\s+/).slice(1);
      faces.push({ v: s.map((x) => Number(x.split('/')[0]) - 1), t: s.map((x) => Number(x.split('/')[1]) - 1) });
    }
  }
  return { v, vt, faces };
}

/**
 * mhclo: scale references, then numeric sections. `verts` lines hold three references, three weights,
 * and an offset (or one reference); `delete_verts` lines hold vertex numbers and "a - b" ranges.
 * Keyword lines may sit inside a numeric section (some files put `material` after `verts 0`); they
 * do not end it.
 */
function parseMhclo(text) {
  const refs = [];
  const scale = {};
  const del = [];
  let mode = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = line.split(/\s+/);
    if (/^[a-z_]/i.test(p[0])) {
      if (/^[xyz]_scale$/.test(p[0])) scale[p[0][0]] = [Number(p[1]), Number(p[2]), Number(p[3])];
      if (p[0] === 'verts') mode = 'verts';
      else if (p[0] === 'delete_verts') mode = 'delete';
      else if (p[0] === 'weights' || p[0] === 'faces') mode = '';
      continue;
    }
    if (mode === 'verts') {
      if (p.length === 1) refs.push({ v: [+p[0], +p[0], +p[0]], w: [1, 0, 0], d: [0, 0, 0] });
      else refs.push({ v: p.slice(0, 3).map(Number), w: p.slice(3, 6).map(Number), d: p.slice(6, 9).map(Number) });
    } else if (mode === 'delete') {
      for (let i = 0; i < p.length; i++) {
        if (p[i + 1] === '-') {
          for (let x = +p[i]; x <= +p[i + 2]; x++) del.push(x);
          i += 2;
        } else del.push(+p[i]);
      }
    }
  }
  return { refs, scale, del };
}

/* ───────────────────────────── Images ───────────────────────────── */

function sips(args) {
  execFileSync('sips', args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** sips writes 24- or 32-bit BMP (with channel masks in the V4/V5 header); read RGBA rows from the top. */
function readBmp(buf) {
  if (buf.toString('ascii', 0, 2) !== 'BM') throw new Error('not a BMP');
  const off = buf.readUInt32LE(10), hdr = buf.readUInt32LE(14), w = buf.readInt32LE(18), h0 = buf.readInt32LE(22), bpp = buf.readUInt16LE(28);
  const comp = buf.readUInt32LE(30);
  if (bpp !== 24 && bpp !== 32) throw new Error(`BMP depth ${bpp}`);
  let masks = [0xff0000, 0xff00, 0xff, 0xff000000];
  if (bpp === 32 && comp === 3 && hdr >= 56) masks = [buf.readUInt32LE(54), buf.readUInt32LE(58), buf.readUInt32LE(62), buf.readUInt32LE(66)];
  const shift = (m) => (m ? Math.log2(m & -m) : 0);
  const sh = masks.map(shift);
  const h = Math.abs(h0);
  const row = Math.ceil((w * bpp) / 32) * 4;
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = h0 > 0 ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const o = off + sy * row + x * (bpp / 8);
      const d = (y * w + x) * 4;
      if (bpp === 24) {
        px[d] = buf[o + 2]; px[d + 1] = buf[o + 1]; px[d + 2] = buf[o]; px[d + 3] = 255;
      } else {
        const v = buf.readUInt32LE(o);
        for (let c = 0; c < 4; c++) px[d + c] = masks[c] ? ((v & masks[c]) >>> sh[c]) & 255 : 255;
      }
    }
  }
  return { w, h, px };
}

function readPixels(srcPng, size) {
  const tmp = join(CACHE, 'tmp', `proxy-${process.pid}.bmp`);
  mkdirSync(dirname(tmp), { recursive: true });
  sips(['-s', 'format', 'bmp', '-z', String(size), String(size), srcPng, '--out', tmp]);
  const img = readBmp(readFileSync(tmp));
  rmSync(tmp, { force: true });
  return img;
}

/** A PNG from 8-bit rows: color type 0 (gray), 4 (gray + alpha), or 2 (RGB). Paeth on every row. */
function encodePng(w, h, channels, data) {
  const type = { 1: 0, 2: 4, 3: 2 }[channels];
  const stride = w * channels;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 4;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[y * stride + x - channels] : 0;
      const b = y > 0 ? data[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[y * (stride + 1) + 1 + x] = (data[y * stride + x] - pred) & 255;
    }
  }
  const chunk = (tag, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(tag, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = type; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9, memLevel: 9, strategy: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const LIN = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Fill texels where `known` is 0 from their known neighbors, ring by ring, then with `rest`. */
function dilate(val, known, w, h, passes, rest) {
  const k = known.slice();
  for (let pass = 0; pass < passes; pass++) {
    const prev = k.slice();
    let changed = false;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (prev[i]) continue;
        let s = 0, n = 0;
        if (x > 0 && prev[i - 1]) { s += val[i - 1]; n++; }
        if (x < w - 1 && prev[i + 1]) { s += val[i + 1]; n++; }
        if (y > 0 && prev[i - w]) { s += val[i - w]; n++; }
        if (y < h - 1 && prev[i + w]) { s += val[i + w]; n++; }
        if (n) { val[i] = s / n; k[i] = 1; changed = true; }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < w * h; i++) if (!k[i]) val[i] = rest;
}

/**
 * Hair: strand shade relative to the asset's mean (so any hair.color tints it) and coverage.
 * Shade under transparent texels is grown from the strands around them, so mipmaps and filtering
 * never pull a dark or white fringe into the edges.
 */
function hairTexture(srcPng, size) {
  const { w, h, px } = readPixels(srcPng, size);
  const n = w * h;
  const lum = new Float32Array(n), alpha = new Float32Array(n);
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    lum[i] = 0.2126 * LIN[px[i * 4]] + 0.7152 * LIN[px[i * 4 + 1]] + 0.0722 * LIN[px[i * 4 + 2]];
    alpha[i] = px[i * 4 + 3] / 255;
    if (alpha[i] > 0.5) { sum += lum[i] * alpha[i]; wsum += alpha[i]; }
  }
  const mean = sum / Math.max(wsum, 1e-6);
  const shade = new Float32Array(n), known = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    shade[i] = Math.log(Math.max(1e-4, lum[i] / mean));
    known[i] = alpha[i] > 0.7 ? 1 : 0;
  }
  const own = shade.slice();
  dilate(shade, known, w, h, 32, 0);
  // Half-covered texels (wisps, tips) keep the shade of the strands around them: sources often
  // paint them white or black, which shows as a pale or dark fringe once tinted.
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(1, (alpha[i] - 0.3) / 0.4));
    if (!known[i]) shade[i] = shade[i] + (own[i] - shade[i]) * t * t;
  }
  // Halve the slow gradients (painted roots, dark tips, baked light) and keep the strands: those
  // are the golfer's color to decide, these the hair's texture.
  const r = Math.round(size / 24);
  const slow = boxBlur(boxBlur(shade, w, h, r), w, h, r);
  for (let i = 0; i < n; i++) shade[i] = Math.exp(shade[i] - 0.5 * slow[i]);
  const out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[i * 2] = Math.max(0, Math.min(255, Math.round(shade[i] * 128)));
    out[i * 2 + 1] = px[i * 4 + 3];
  }
  return { png: encodePng(w, h, 2, out), mean, coverage: wsum / n };
}

/**
 * Shoes: the leather grain, stitching, and creases, without the source's colors. Luminance over a
 * wide local mean keeps detail at the scale of a seam and drops color blocks, logos, and grime.
 */
function shoeTexture(srcPng, size) {
  const { w, h, px } = readPixels(srcPng, size);
  const n = w * h;
  const lum = new Float32Array(n), known = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    lum[i] = Math.log(1e-3 + 0.2126 * LIN[px[i * 4]] + 0.7152 * LIN[px[i * 4 + 1]] + 0.0722 * LIN[px[i * 4 + 2]]);
    // The sources leave the space between UV islands black.
    known[i] = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 6 ? 1 : 0;
  }
  const base = lum.slice();
  dilate(base, known, w, h, 32, 0);
  const local = boxBlur(boxBlur(base, w, h, Math.round(size / 64)), w, h, Math.round(size / 64));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    // Half the source's contrast: enough to read as material, not as dirt.
    const d = known[i] ? Math.max(-0.7, Math.min(0.7, base[i] - local[i])) * 0.5 : 0;
    out[i] = Math.max(0, Math.min(255, Math.round(Math.exp(d) * 128)));
  }
  return { png: encodePng(w, h, 1, out) };
}

/* ───────────────────────────── Binary writer ───────────────────────────── */

class BinWriter {
  constructor() {
    this.parts = [];
    this.length = 0;
    this.sections = {};
  }
  add(name, arr) {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.parts.push(Buffer.alloc(pad)); this.length += pad; }
    const type = arr.constructor.name.replace('Array', '');
    this.sections[name] = { type, offset: this.length, length: arr.length };
    const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    this.parts.push(b);
    this.length += b.length;
  }
  buffer() {
    return Buffer.concat(this.parts);
  }
}

/* ───────────────────────────── Build ───────────────────────────── */

/** One proxy into the writer: references in morph space, render vertices split on UV seams. */
function addProxy(bin, key, obj, clo, morphOf, nBody) {
  const n = clo.refs.length;
  if (n !== obj.v.length / 3) throw new Error(`${key}: mhclo has ${n} vertices, obj ${obj.v.length / 3}`);
  const ref = new Uint16Array(n * 3), w = new Float32Array(n * 3), off = new Float32Array(n * 3);
  clo.refs.forEach((r, i) => {
    for (let k = 0; k < 3; k++) {
      const m = morphOf(r.v[k]);
      if (m < 0) throw new Error(`${key}: vertex ${i} references base.obj vertex ${r.v[k]}, which human.json does not keep`);
      ref[i * 3 + k] = m;
      w[i * 3 + k] = r.w[k];
    }
    // MakeHuman faces +Z in decimeters; we face -Z in meters (x and z negate).
    off[i * 3] = -r.d[0] * DM; off[i * 3 + 1] = r.d[1] * DM; off[i * 3 + 2] = -r.d[2] * DM;
  });
  const scale = {};
  for (const ax of ['x', 'y', 'z']) {
    const s = clo.scale[ax];
    if (!s) continue;
    const a = morphOf(s[0]), b = morphOf(s[1]);
    if (a < 0 || b < 0) throw new Error(`${key}: ${ax}_scale references a vertex human.json does not keep`);
    scale[ax] = [a, b, s[2] * DM];
  }
  const keyMap = new Map(), pr = [], puv = [], ptri = [];
  for (const f of obj.faces) {
    const r = f.v.map((v, i) => {
      const k = v * 65536 + f.t[i];
      let x = keyMap.get(k);
      if (x === undefined) {
        x = pr.length;
        keyMap.set(k, x);
        pr.push(v);
        puv.push(obj.vt[f.t[i] * 2], obj.vt[f.t[i] * 2 + 1]);
      }
      return x;
    });
    for (let k = 1; k + 1 < r.length; k++) ptri.push(r[0], r[k], r[k + 1]);
  }
  if (pr.length > 65535) throw new Error(`${key}: too many render vertices for 16-bit indices`);
  bin.add(`${key}.ref`, ref);
  bin.add(`${key}.w`, w);
  bin.add(`${key}.off`, off);
  bin.add(`${key}.rIdx`, Uint16Array.from(pr));
  bin.add(`${key}.uv`, Float32Array.from(puv));
  bin.add(`${key}.index`, Uint16Array.from(ptri));
  // MakeHuman lists helper vertices too; only body vertices are drawn, so only they are kept.
  const del = [...new Set(clo.del)].filter((v) => v < nBody).sort((a, b) => a - b);
  if (del.length) bin.add(`${key}.delete`, Uint16Array.from(del));
  return { scale, vertices: n, renderVertices: pr.length, triangles: ptri.length / 3, deleted: del.length };
}

async function main() {
  const t0 = Date.now();
  const humanJson = join(OUT, 'human.json');
  if (!existsSync(humanJson)) throw new Error('public/assets/human/human.json is missing. Run node tools/human-import.mjs first.');
  const man = JSON.parse(readFileSync(humanJson, 'utf8'));
  const nBody = man.counts.body;
  if (!Array.isArray(man.extraVerts)) throw new Error('human.json has no extraVerts. Run node tools/human-import.mjs.');
  const extraAt = new Map(man.extraVerts.map((v, i) => [v, i]));
  const morphOf = (v) => (v < nBody ? v : extraAt.has(v) ? nBody + extraAt.get(v) : -1);

  log('Fitted meshes: sources');
  const index = await packIndex();
  const pack = {};
  const all = { ...HAIRS, ...SHOES };
  const want = [PACK_INDEX];
  for (const [name, h] of Object.entries(all)) want.push(`${h.dir}/${name}.obj`, `${h.dir}/${name}.mhclo`, `${h.dir}/${h.tex}`);
  for (const n of want) pack[n] = await packFile(index, n);

  log('Fitted meshes: licenses');
  const packMeta = JSON.parse(pack[PACK_INDEX].toString('utf8'));
  for (const name of Object.keys(all)) {
    if (packMeta[name]?.license !== 'CC0') throw new Error(`pack asset ${name} is not marked CC0`);
    const clo = pack[`${all[name].dir}/${name}.mhclo`].toString('utf8');
    if (!/released as CC0/i.test(clo.slice(0, 2000))) throw new Error(`${name}.mhclo header does not state CC0`);
  }
  log(`  ${Object.keys(all).length} assets, each marked CC0 in the pack index and in its own header`);

  log('Fitted meshes: geometry and textures');
  const bin = new BinWriter();
  const proxies = {};
  const files = [];
  for (const [kind, table] of [['hair', HAIRS], ['shoes', SHOES]]) {
    for (const [name, h] of Object.entries(table)) {
      const key = `${kind}/${name}`;
      const obj = parseObj(pack[`${h.dir}/${name}.obj`].toString('utf8'));
      const clo = parseMhclo(pack[`${h.dir}/${name}.mhclo`].toString('utf8'));
      const info = addProxy(bin, key, obj, clo, morphOf, nBody);
      const src = join(CACHE, 'pack', h.dir, h.tex);
      const file = `${kind === 'hair' ? 'hair' : 'shoe'}_${name}.png`;
      const meta = { source: `${h.dir}/${name}`, vertices: info.vertices, triangles: info.triangles };
      if (kind === 'hair') {
        const t = hairTexture(src, h.size);
        atomicWrite(join(OUT, file), t.png);
        meta.coverage = Math.round(t.coverage * 1000) / 1000;
      } else {
        atomicWrite(join(OUT, file), shoeTexture(src, h.size).png);
      }
      files.push(file);
      proxies[key] = { kind, scale: info.scale, textures: { [kind === 'hair' ? 'strands' : 'detail']: file }, meta };
      log(`  ${key}: ${info.vertices} vertices, ${info.triangles} triangles${info.deleted ? `, hides ${info.deleted} body vertices` : ''}; ${file} ${kb(statSync(join(OUT, file)).size)}`);
    }
  }

  const buf = bin.buffer();
  const manifest = {
    format: 1,
    note: 'Generated by tools/human-import-proxies.mjs from MakeHuman CC0 assets. References are morph vertices of human.json.',
    source: { pack: PACK_URL },
    bytes: buf.length,
    sections: bin.sections,
    proxies,
  };
  atomicWrite(join(OUT, 'proxies.bin'), buf);
  atomicWrite(join(OUT, 'proxies.json'), JSON.stringify(manifest));
  log(`Wrote proxies.bin ${kb(buf.length)}, proxies.json ${kb(statSync(join(OUT, 'proxies.json')).size)}`);
  // Maps this script wrote for assets it no longer takes.
  for (const f of readdirSync(OUT)) {
    if (/^(hair|shoe)_[a-z0-9]+\.png$/.test(f) && !files.includes(f)) {
      rmSync(join(OUT, f));
      log(`  removed stale ${f}`);
    }
  }
  writeCredits(all, files);
  log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

function writeCredits(all, files) {
  const hairs = Object.keys(HAIRS).join(', ');
  const shoes = Object.keys(SHOES).join(', ');
  const text = [
    '# Asset credits: human hair and shoes',
    '',
    'Every asset below comes from the MakeHuman system-asset pack and is CC0 1.0 (public domain): the',
    'pack index marks each one CC0, and each mhclo file states its release as CC0. No attribution is',
    'required; we credit the source anyway. Only data files are read (obj, mhclo, png). No MakeHuman',
    'program code is used.',
    '',
    'Written by tools/human-import-proxies.mjs. Textures are reduced to tint-ready gray maps there.',
    '',
    '| Asset | Source | License | Files |',
    '| --- | --- | --- | --- |',
    `| Hair meshes and textures: ${hairs} | ${PACK_URL} | CC0 1.0 | \`proxies.bin\`, ${files.filter((f) => f.startsWith('hair_')).map((f) => `\`${f}\``).join(', ')} |`,
    `| Shoe meshes and textures: ${shoes} | ${PACK_URL} | CC0 1.0 | \`proxies.bin\`, ${files.filter((f) => f.startsWith('shoe_')).map((f) => `\`${f}\``).join(', ')} |`,
    '',
  ].join('\n');
  void all;
  atomicWrite(CREDITS, text);
}

main().catch((err) => {
  console.error(err?.stack ?? String(err));
  process.exit(1);
});
