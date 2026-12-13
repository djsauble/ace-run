#!/usr/bin/env node
/**
 * Import the MakeHuman base human into a compact runtime asset for src/render/human.
 *
 *   node tools/human-import.mjs            download what is missing, then build
 *   node tools/human-import.mjs --force    download everything again, then build
 *
 * Sources, all CC0 (MakeHuman LICENSE.md, section C; the system-asset pack marks every asset CC0):
 *   - makehuman/data from github.com/makehumancommunity/makehuman at a pinned commit: the base
 *     mesh, the default skeleton and its weights, and the shape targets.
 *   - The MakeHuman system-asset pack (CC0) on the community file server: skin textures, eyes,
 *     eyebrows, eyelashes. Only the entries we use are fetched, with HTTP range reads.
 *
 * This reads data files only. No MakeHuman program code is used or ported.
 *
 * Downloads go to .cache/human/ (git-ignored). Output:
 *   public/assets/human/human.json   manifest: sections, targets, skeleton, proxies, textures
 *   public/assets/human/human.bin    one little-endian buffer, sections 4-byte aligned
 *   public/assets/human/*.jpg|png    textures
 *   public/assets/credits/human.md   credits
 *
 * Morph vertices. Every per-vertex array (positions, targets, weights) is indexed by morph vertex:
 * the body's own vertices first (base.obj indices 0..counts.body-1, unchanged), then the kept
 * helper vertices (human.json `extraVerts` lists their base.obj indices, in order), then joint
 * points. The helper-tights, helper-skirt, and helper-hair groups are kept whole, with MakeHuman's
 * weights, because MakeHuman's clothes, shoes, and hair are fitted to them (shoes01..06 reference
 * helper-tights only); human.json `helpers` gives their faces for shells and looser fits.
 *
 * Fitted meshes (hair, shoes) come from a second script, tools/human-import-proxies.mjs. When that
 * file exists this tool runs it last, passing --force through. It writes proxies.json and
 * proxies.bin next to human.bin, with references in morph-vertex space (see src/render/human/asset.ts).
 *
 * Axes: MakeHuman faces +Z in decimeters. We turn it to face -Z (x and z negate, a rotation, so
 * winding holds) and scale to meters, so its ".L" side lands on our left (-X) like rig.ts.
 *
 * Needs macOS (sips) for image resizing and JPEG encoding.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'human');
const OUT = join(ROOT, 'public', 'assets', 'human');
const CREDITS = join(ROOT, 'public', 'assets', 'credits', 'human.md');
const UA = 'ace-run-asset-import/1.0';

const MH_REPO = 'makehumancommunity/makehuman';
const MH_COMMIT = 'a8bc2d54ff0ac92e78ff71431b1023eda42bf482';
const MH_RAW = `https://raw.githubusercontent.com/${MH_REPO}/${MH_COMMIT}`;
const PACK_URL = 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip';
const PACK_SIZE = 280737770;

const FORCE = process.argv.includes('--force');

/* ───────────────────────────── What we take ───────────────────────────── */

const RACES = ['african', 'asian', 'caucasian'];
const LEVELS = ['min', 'average', 'max'];

/** Packed targets: name -> [repo path, weight][]. Several files sum into one target. */
function targetSpecs() {
  const t = (p) => `makehuman/data/targets/${p}.target`;
  const specs = {};
  for (const g of ['female', 'male']) {
    // Everyone is the default ethnic blend (a third each), so the three race targets fold into one.
    specs[`gender/${g}`] = RACES.map((r) => [t(`macrodetails/${r}-${g}-young`), 1 / 3]);
    for (const m of LEVELS) {
      for (const w of LEVELS) {
        if (m === 'average' && w === 'average') continue; // empty in the source
        specs[`universal/${g}/${m}muscle-${w}weight`] = [[t(`macrodetails/universal-${g}-young-${m}muscle-${w}weight`), 1]];
      }
    }
    for (const h of ['min', 'max']) {
      specs[`height/${g}/${h}`] = [[t(`macrodetails/height/${g}-young-averagemuscle-averageweight-${h}height`), 1]];
    }
  }
  for (const c of ['min', 'max']) {
    specs[`breast/${c}cup`] = [[t(`breast/female-young-averagemuscle-averageweight-${c}cup-averagefirmness`), 1]];
  }
  // Arm lengths: MakeHuman's feminine macro gives an arm span near 0.96 of height, short of a real
  // woman's and of the throw's reach (src/render/human/shape.ts lengthens it).
  for (const m of ['shoulder-dist', 'hips-circ', 'bust-circ', 'waist-circ', 'upperarm-circ', 'thigh-circ', 'upperarm-length', 'lowerarm-length']) {
    for (const d of ['decr', 'incr']) specs[`measure/${m}-${d}`] = [[t(`measure/measure-${m}-${d}`), 1]];
  }
  for (const d of ['decr', 'incr']) specs[`torso/vshape-${d}`] = [[t(`torso/torso-vshape-${d}`), 1]];
  // Face and head detail, so golfers differ in feature as well as color. Left and right fold into one.
  const face = {
    'nose-scale-horiz': ['nose/nose-scale-horiz', 'decr', 'incr'],
    'nose-scale-vert': ['nose/nose-scale-vert', 'decr', 'incr'],
    'nose-scale-depth': ['nose/nose-scale-depth', 'decr', 'incr'],
    'nose-hump': ['nose/nose-hump', 'decr', 'incr'],
    'nose-trans': ['nose/nose-trans', 'down', 'up'],
    'mouth-scale-horiz': ['mouth/mouth-scale-horiz', 'decr', 'incr'],
    'mouth-upperlip-volume': ['mouth/mouth-upperlip-volume', 'decr', 'incr'],
    'mouth-lowerlip-volume': ['mouth/mouth-lowerlip-volume', 'decr', 'incr'],
    'chin-width': ['chin/chin-width', 'decr', 'incr'],
    'chin-prominent': ['chin/chin-prominent', 'decr', 'incr'],
    'chin-height': ['chin/chin-height', 'decr', 'incr'],
    'chin-bones': ['chin/chin-bones', 'decr', 'incr'],
    'cheek-bones': ['cheek/*-cheek-bones', 'decr', 'incr'],
    'cheek-volume': ['cheek/*-cheek-volume', 'decr', 'incr'],
    'forehead-scale-vert': ['forehead/forehead-scale-vert', 'decr', 'incr'],
    'eyebrows-trans': ['eyebrows/eyebrows-trans', 'down', 'up'],
    'eyebrows-angle': ['eyebrows/eyebrows-angle', 'down', 'up'],
    'head-fat': ['head/head-fat', 'decr', 'incr'],
    'neck-scale-horiz': ['neck/neck-scale-horiz', 'decr', 'incr'],
  };
  for (const [name, [path, lo, hi]] of Object.entries(face)) {
    for (const [d, end] of [['decr', lo], ['incr', hi]]) {
      const files = path.includes('*') ? ['l', 'r'].map((x) => path.replace('*', x)) : [path];
      specs[`face/${name}-${d}`] = files.map((f) => [t(`${f}-${end}`), 1]);
    }
  }
  for (const h of ['square', 'oval', 'round', 'triangular']) specs[`face/head-${h}`] = [[t(`head/head-${h}`), 1]];
  // Proportions a photo face needs that the detail targets above cannot reach: eye spacing and eye
  // height (both eyes together), face width and length, and the mouth's height. Only the photo-face
  // fit sets these (parts/face-shape.ts).
  const fit = {
    'eyes-trans-horiz': [['eyes/l-eye-trans', 'eyes/r-eye-trans'], 'in', 'out'],
    'eyes-trans-vert': [['eyes/l-eye-trans', 'eyes/r-eye-trans'], 'down', 'up'],
    'head-scale-horiz': [['head/head-scale-horiz'], 'decr', 'incr'],
    'head-scale-vert': [['head/head-scale-vert'], 'decr', 'incr'],
    'mouth-trans-vert': [['mouth/mouth-trans'], 'down', 'up'],
  };
  for (const [name, [paths, lo, hi]] of Object.entries(fit)) {
    for (const [d, end] of [['decr', lo], ['incr', hi]]) specs[`face/${name}-${d}`] = paths.map((p) => [t(`${p}-${end}`), 1]);
  }
  return specs;
}

const GH_FILES = [
  'LICENSE.md',
  'makehuman/data/3dobjs/base.obj',
  'makehuman/data/rigs/default.mhskel',
  'makehuman/data/rigs/default_weights.mhw',
];

/** Pack entries, by role. */
const SKINS = {
  lightMale: 'skins/young_caucasian_male/young_lightskinned_male_diffuse.png',
  lightFemale: 'skins/young_caucasian_female/young_lightskinned_female_diffuse.png',
  darkMale: 'skins/young_african_male/young_darkskinned_male_diffuse.png',
  darkFemale: 'skins/young_african_female/young_darkskinned_female_diffuse.png',
};
const PROXIES = {
  eyes: { obj: 'eyes/high-poly/high-poly.obj', mhclo: 'eyes/high-poly/high-poly.mhclo', asset: 'high-poly' },
  brows: { obj: 'eyebrows/eyebrow012/eyebrow012.obj', mhclo: 'eyebrows/eyebrow012/eyebrow012.mhclo', asset: 'eyebrow012' },
  lashes: { obj: 'eyelashes/eyelashes01/eyelashes01.obj', mhclo: 'eyelashes/eyelashes01/eyelashes01.mhclo', asset: 'eyelashes01' },
};
const PACK_TEXTURES = {
  eye: { entry: 'eyes/materials/grey_eye.png', asset: 'grey', out: 'eye.png', size: 512 },
  browMasc: { entry: 'eyebrows/eyebrow012/eyebrow012.png', asset: 'eyebrow012', out: 'brow_masc.png', size: 512 },
  browFem: { entry: 'eyebrows/eyebrow010/eyebrow010.png', asset: 'eyebrow010', out: 'brow_fem.png', size: 512 },
  lashMasc: { entry: 'eyelashes/eyelashes01/eyelashes01.png', asset: 'eyelashes01', out: 'lash_masc.png', size: 256 },
  lashFem: { entry: 'eyelashes/eyelashes02/eyelashes02.png', asset: 'eyelashes02', out: 'lash_fem.png', size: 256 },
};
const SKIN_ASSETS = {
  lightMale: 'young_caucasian_male', lightFemale: 'young_caucasian_female',
  darkMale: 'young_african_male', darkFemale: 'young_african_female',
};
const PACK_INDEX = 'packs/makehuman_system_assets.json';
/** base.obj helper groups kept whole: name in human.json -> obj group. */
const HELPER_GROUPS = { tights: 'helper-tights', skirt: 'helper-skirt', hair: 'helper-hair' };
const PROXY_SCRIPT = join(ROOT, 'tools', 'human-import-proxies.mjs');

/* ───────────────────────────── Download ───────────────────────────── */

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

async function ghFile(path) {
  const local = join(CACHE, 'gh', path);
  if (!FORCE && existsSync(local)) return readFileSync(local);
  const data = await fetchBytes(`${MH_RAW}/${path}`);
  atomicWrite(local, data);
  log(`  downloaded ${path} (${kb(data.length)})`);
  return data;
}

/** The pack's central directory, cached as JSON: name -> { method, csize, usize, crc, offset }. */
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

/** OBJ: positions, texcoords, and faces as { group, v: [...], t: [...] } with 0-based indices. */
function parseObj(text) {
  const v = [], vt = [], faces = [];
  let group = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const s = line.trim().split(/\s+/);
      v.push(+s[1], +s[2], +s[3]);
    } else if (line.startsWith('vt ')) {
      const s = line.trim().split(/\s+/);
      vt.push(+s[1], +s[2]);
    } else if (line.startsWith('g ')) {
      group = line.slice(2).trim();
    } else if (line.startsWith('f ')) {
      const s = line.trim().split(/\s+/).slice(1);
      faces.push({ group, v: s.map((x) => Number(x.split('/')[0]) - 1), t: s.map((x) => Number(x.split('/')[1]) - 1) });
    }
  }
  return { v, vt, faces };
}

function parseTarget(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const p = s.split(/\s+/);
    out.push([Number(p[0]), +p[1], +p[2], +p[3]]);
  }
  return out;
}

/** mhclo: per proxy vertex, up to three base references with weights and an offset; plus scale refs. */
function parseMhclo(text) {
  const refs = [];
  const scale = {};
  let inVerts = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = line.split(/\s+/);
    if (/^[xyz]_scale$/.test(p[0])) scale[p[0][0]] = [Number(p[1]), Number(p[2]), Number(p[3])];
    if (p[0] === 'verts') { inVerts = true; continue; }
    if (!inVerts) continue;
    if (!/^-?\d/.test(p[0])) { inVerts = false; continue; }
    if (p.length === 1) refs.push({ v: [Number(p[0]), Number(p[0]), Number(p[0])], w: [1, 0, 0], d: [0, 0, 0] });
    else refs.push({ v: p.slice(0, 3).map(Number), w: p.slice(3, 6).map(Number), d: p.slice(6, 9).map(Number) });
  }
  return { refs, scale };
}

/** sips writes BMP; read it as RGBA rows from the top. */
function readBmp(buf) {
  if (buf.toString('ascii', 0, 2) !== 'BM') throw new Error('not a BMP');
  const off = buf.readUInt32LE(10), w = buf.readInt32LE(18), h0 = buf.readInt32LE(22), bpp = buf.readUInt16LE(28);
  if (bpp !== 24 && bpp !== 32) throw new Error(`BMP depth ${bpp}`);
  const h = Math.abs(h0);
  const row = Math.ceil((w * bpp) / 32) * 4;
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = h0 > 0 ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const o = off + sy * row + x * (bpp / 8);
      const d = (y * w + x) * 4;
      px[d] = buf[o + 2]; px[d + 1] = buf[o + 1]; px[d + 2] = buf[o]; px[d + 3] = bpp === 32 ? buf[o + 3] : 255;
    }
  }
  return { w, h, px };
}

/* ───────────────────────────── Images ───────────────────────────── */

function sips(args) {
  execFileSync('sips', args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

function writeJpeg(srcPng, out, size, quality) {
  const tmp = `${out}.${process.pid}.tmp.jpg`;
  sips(['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(size), srcPng, '--out', tmp]);
  renameSync(tmp, out);
}

function writePng(srcPng, out, size) {
  const tmp = `${out}.${process.pid}.tmp.png`;
  sips(['-s', 'format', 'png', '-Z', String(size), srcPng, '--out', tmp]);
  renameSync(tmp, out);
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** Mean linear color of a texture over the texels the body's UVs cover. */
function meanSkin(srcPng, uvTris) {
  const N = 256;
  const tmp = join(CACHE, 'tmp', `mean-${process.pid}.bmp`);
  mkdirSync(dirname(tmp), { recursive: true });
  sips(['-s', 'format', 'bmp', '-z', String(N), String(N), srcPng, '--out', tmp]);
  const { w, h, px } = readBmp(readFileSync(tmp));
  rmSync(tmp, { force: true });
  const mask = new Uint8Array(w * h);
  // Rasterize UV triangles (v up) into the mask.
  for (let i = 0; i < uvTris.length; i += 6) {
    const ax = uvTris[i] * w, ay = (1 - uvTris[i + 1]) * h;
    const bx = uvTris[i + 2] * w, by = (1 - uvTris[i + 3]) * h;
    const cx = uvTris[i + 4] * w, cy = (1 - uvTris[i + 5]) * h;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px_ = x + 0.5, py = y + 0.5;
        const e0 = ((bx - px_) * (cy - py) - (by - py) * (cx - px_)) / area;
        const e1 = ((cx - px_) * (ay - py) - (cy - py) * (ax - px_)) / area;
        const e2 = 1 - e0 - e1;
        if (e0 >= 0 && e1 >= 0 && e2 >= 0) mask[y * w + x] = 1;
      }
    }
  }
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    r += toLinear(px[i * 4] / 255); g += toLinear(px[i * 4 + 1] / 255); b += toLinear(px[i * 4 + 2] / 255);
    n++;
  }
  return [r / n, g / n, b / n].map((x) => Math.round(x * 1e5) / 1e5);
}

function writeBmp24(path, w, h, rgb) {
  const row = Math.ceil((w * 24) / 32) * 4;
  const buf = Buffer.alloc(54 + row * h);
  buf.write('BM');
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(-h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = 54 + y * row + x * 3, s = (y * w + x) * 3;
      buf[o] = rgb[s + 2]; buf[o + 1] = rgb[s + 1]; buf[o + 2] = rgb[s];
    }
  }
  writeFileSync(path, buf);
}

function readPngPixels(srcPng, size) {
  const tmp = join(CACHE, 'tmp', `px-${process.pid}.bmp`);
  mkdirSync(dirname(tmp), { recursive: true });
  sips(['-s', 'format', 'bmp', '-z', String(size), String(size), srcPng, '--out', tmp]);
  const img = readBmp(readFileSync(tmp));
  rmSync(tmp, { force: true });
  return img;
}

/**
 * Rasterize UV triangles (corners: u, v, value) into a w x h grid of interpolated values; texels
 * outside every triangle get `empty`.
 */
function rasterUv(w, h, corners, empty) {
  const out = new Float32Array(w * h).fill(empty);
  for (let i = 0; i < corners.length; i += 9) {
    const ax = corners[i] * w, ay = (1 - corners[i + 1]) * h, fa = corners[i + 2];
    const bx = corners[i + 3] * w, by = (1 - corners[i + 4]) * h, fb = corners[i + 5];
    const cx = corners[i + 6] * w, cy = (1 - corners[i + 7]) * h, fc = corners[i + 8];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)) - 1), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)) - 1), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)) + 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const e0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const e1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const e2 = 1 - e0 - e1;
        // A half-texel of slack closes hairline gaps along shared edges.
        const tol = -0.5 / Math.sqrt(Math.abs(area));
        if (e0 >= tol && e1 >= tol && e2 >= tol) out[y * w + x] = e0 * fa + e1 * fb + e2 * fc;
      }
    }
  }
  return out;
}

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

const toSrgb8 = (c) => {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
};

/**
 * The dark-skin sources have hair painted on the scalp. Replace the scalp with the light source's,
 * scaled to match the dark skin just below the hairline, through a feathered mask.
 * `field` per corner: meters above the hairline (negative on the face, -1 off the head).
 */
function scalpSwap(darkPng, lightPng, outJpg, corners) {
  const S = 2048;
  const dark = readPngPixels(darkPng, S), light = readPngPixels(lightPng, S);
  const f = rasterUv(S, S, corners, NaN);
  // Grow the field into the padding around UV islands, where the source also painted hair.
  for (let pass = 0; pass < 12; pass++) {
    const prev = f.slice();
    for (let y = 1; y < S - 1; y++) {
      for (let x = 1; x < S - 1; x++) {
        const i = y * S + x;
        if (!Number.isNaN(prev[i])) continue;
        let best = -Infinity;
        for (const j of [i - 1, i + 1, i - S, i + S]) if (prev[j] > best) best = prev[j];
        if (best > -Infinity) f[i] = best;
      }
    }
  }
  const hard = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    // The source's painted hairline sits lower than ours; clear a band below it too.
    const t = Number.isNaN(f[i]) ? 0 : Math.max(0, Math.min(1, (f[i] + 0.032) / 0.012));
    hard[i] = t * t * (3 - 2 * t);
  }
  const m = boxBlur(boxBlur(hard, S, S, 5), S, S, 5);
  // Match colors on a band of skin just below the hairline.
  const sd = [0, 0, 0], sl = [0, 0, 0];
  for (let i = 0; i < S * S; i++) {
    if (!(f[i] >= -0.07 && f[i] <= -0.045)) continue;
    for (let c = 0; c < 3; c++) {
      sd[c] += toLinear(dark.px[i * 4 + c] / 255);
      sl[c] += toLinear(light.px[i * 4 + c] / 255);
    }
  }
  const gain = sd.map((d, c) => d / sl[c]);
  const rgb = new Uint8Array(S * S * 3);
  for (let i = 0; i < S * S; i++) {
    for (let c = 0; c < 3; c++) {
      const d = toLinear(dark.px[i * 4 + c] / 255);
      const l = toLinear(light.px[i * 4 + c] / 255) * gain[c];
      rgb[i * 3 + c] = toSrgb8(d + (l - d) * m[i]);
    }
  }
  const bmp = join(CACHE, 'tmp', `swap-${process.pid}.bmp`);
  writeBmp24(bmp, S, S, rgb);
  const tmp = `${outJpg}.${process.pid}.tmp.jpg`;
  sips(['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', bmp, '--out', tmp]);
  renameSync(tmp, outJpg);
  rmSync(bmp, { force: true });
  return gain;
}

/**
 * Height above a hairline, in meters, for a point near the head (our axes). Mirrors the painted
 * scalp in src/render/human/parts/hair.ts; `nape` lowers it at the back.
 */
function hairlineField(p, eye, k, nape = 0) {
  const ux = Math.abs(p[0] - eye[0]) / k, uy = (p[1] - eye[1]) / k, uz = (p[2] - eye[2]) / k;
  const sm = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const back = sm(0, 0.17, uz);
  const temple = sm(0.03, 0.06, ux) * (1 - back);
  let line = 0.062 * (1 - back) - (0.085 + nape) * back - 0.02 * temple;
  line -= 0.03 * sm(0.062, 0.07, ux) * sm(0.035, 0.055, uz) * (1 - sm(0.065, 0.085, uz));
  let fld = uy - line;
  const ear = Math.min(ux - 0.064, 0.034 - Math.abs(uy + 0.021), 0.026 - Math.abs(uz - 0.072));
  fld = Math.min(fld, -ear * 1.5);
  return fld * k;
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

const log = (s) => console.log(s);
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const DM = 0.1;

async function main() {
  const t0 = Date.now();
  mkdirSync(CACHE, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  log(`Cache ${CACHE}`);

  log('Sources');
  const gh = {};
  for (const f of GH_FILES) gh[f] = await ghFile(f);
  const specs = targetSpecs();
  const targetFiles = [...new Set(Object.values(specs).flatMap((s) => s.map((x) => x[0])))];
  for (const f of targetFiles) gh[f] = await ghFile(f);
  const index = await packIndex();
  const pack = {};
  const packNames = [PACK_INDEX, ...Object.values(SKINS), ...Object.values(PROXIES).flatMap((p) => [p.obj, p.mhclo]), ...Object.values(PACK_TEXTURES).map((t) => t.entry)];
  for (const n of packNames) pack[n] = await packFile(index, n);

  log('Licenses');
  const license = gh['LICENSE.md'].toString('utf8');
  if (!/assets have been released under CC0/i.test(license)) throw new Error('MakeHuman LICENSE.md no longer states the assets are CC0');
  const skelJson = JSON.parse(gh['makehuman/data/rigs/default.mhskel'].toString('utf8'));
  const weightsJson = JSON.parse(gh['makehuman/data/rigs/default_weights.mhw'].toString('utf8'));
  if (!/CC0/i.test(String(skelJson.license))) throw new Error('skeleton license is not CC0');
  if (!/CC0/i.test(String(weightsJson.license))) throw new Error('weights license is not CC0');
  const baseText = gh['makehuman/data/3dobjs/base.obj'].toString('utf8');
  if (!/released as CC0/i.test(baseText.slice(0, 2000))) throw new Error('base.obj header does not state CC0');
  const packMeta = JSON.parse(pack[PACK_INDEX].toString('utf8'));
  const packAssets = [...Object.values(SKIN_ASSETS), ...Object.values(PROXIES).map((p) => p.asset), ...Object.values(PACK_TEXTURES).map((t) => t.asset)];
  for (const a of new Set(packAssets)) {
    if (packMeta[a]?.license !== 'CC0') throw new Error(`pack asset ${a} is not marked CC0`);
  }
  log('  base mesh, skeleton, weights, targets, and every pack asset used are CC0');

  log('Mesh');
  const base = parseObj(baseText);
  const nAll = base.v.length / 3;
  const bodyFaces = base.faces.filter((f) => f.group === 'body');
  let bodyMax = 0;
  for (const f of bodyFaces) for (const v of f.v) bodyMax = Math.max(bodyMax, v);
  const nBody = bodyMax + 1;
  for (const f of bodyFaces) for (const v of f.v) if (v < 0 || v >= nBody) throw new Error('body faces are not a prefix of the vertex list');
  log(`  ${nAll} vertices in the file, ${nBody} on the body, ${bodyFaces.length} body faces (helpers and joint cubes dropped)`);

  // Proxies, so we know which helper vertices to keep.
  const proxies = {};
  for (const [key, p] of Object.entries(PROXIES)) {
    proxies[key] = { obj: parseObj(pack[p.obj].toString('utf8')), clo: parseMhclo(pack[p.mhclo].toString('utf8')) };
    if (proxies[key].clo.refs.length !== proxies[key].obj.v.length / 3) throw new Error(`${key}: mhclo and obj disagree on vertex count`);
  }
  const extra = new Set();
  for (const p of Object.values(proxies)) {
    for (const r of p.clo.refs) for (const v of r.v) if (v >= nBody) extra.add(v);
    for (const s of Object.values(p.clo.scale)) for (const v of s.slice(0, 2)) if (v >= nBody) extra.add(v);
  }
  const helperFaces = {};
  for (const [key, group] of Object.entries(HELPER_GROUPS)) {
    helperFaces[key] = base.faces.filter((f) => f.group === group);
    if (!helperFaces[key].length) throw new Error(`base.obj has no group ${group}`);
    for (const f of helperFaces[key]) for (const v of f.v) extra.add(v);
  }
  const extraList = [...extra].sort((a, b) => a - b);
  const morphOf = new Int32Array(nAll).fill(-1);
  for (let i = 0; i < nBody; i++) morphOf[i] = i;
  extraList.forEach((v, i) => (morphOf[v] = nBody + i));
  const nSkinned = nBody + extraList.length;

  // Joints: each is the mean of a set of vertices. Dedupe identical sets.
  const jointKeyToIdx = {};
  const jointSets = [];
  const setIndex = new Map();
  for (const [key, verts] of Object.entries(skelJson.joints)) {
    const id = [...verts].sort((a, b) => a - b).join(',');
    let j = setIndex.get(id);
    if (j === undefined) {
      j = jointSets.length;
      setIndex.set(id, j);
      jointSets.push(verts);
    }
    jointKeyToIdx[key] = j;
  }
  const nJoint = jointSets.length;
  const nMorph = nBody + extraList.length + nJoint;
  log(`  ${extraList.length} helper vertices kept (eyes, lashes, ${Object.values(HELPER_GROUPS).join(', ')}), ${nJoint} joint points`);

  const conv = (x, y, z, out, o) => {
    out[o] = -x * DM; out[o + 1] = y * DM; out[o + 2] = -z * DM;
  };
  const pos = new Float32Array(nMorph * 3);
  for (let i = 0; i < nAll; i++) {
    const m = morphOf[i];
    if (m >= 0) conv(base.v[i * 3], base.v[i * 3 + 1], base.v[i * 3 + 2], pos, m * 3);
  }
  for (let j = 0; j < nJoint; j++) {
    let x = 0, y = 0, z = 0;
    for (const v of jointSets[j]) { x += base.v[v * 3]; y += base.v[v * 3 + 1]; z += base.v[v * 3 + 2]; }
    const n = jointSets[j].length;
    conv(x / n, y / n, z / n, pos, (nBody + extraList.length + j) * 3);
  }

  // Render vertices: one per (position, texcoord) pair.
  const renderKey = new Map();
  const rIdx = [], uvs = [], tris = [];
  const uvTris = [];
  const triVerts = [];
  const renderVert = (v, t) => {
    const k = v * 65536 + t;
    let r = renderKey.get(k);
    if (r === undefined) {
      r = rIdx.length;
      renderKey.set(k, r);
      rIdx.push(v);
      uvs.push(base.vt[t * 2], base.vt[t * 2 + 1]);
    }
    return r;
  };
  for (const f of bodyFaces) {
    const r = f.v.map((v, i) => renderVert(v, f.t[i]));
    for (let k = 1; k + 1 < r.length; k++) {
      tris.push(r[0], r[k], r[k + 1]);
      for (const q of [0, k, k + 1]) {
        uvTris.push(base.vt[f.t[q] * 2], base.vt[f.t[q] * 2 + 1]);
        triVerts.push(f.v[q]);
      }
    }
  }
  if (rIdx.length > 65535) throw new Error('too many render vertices for 16-bit indices');
  log(`  ${rIdx.length} render vertices after UV seams, ${tris.length / 3} triangles`);

  log('Targets');
  const bin = new BinWriter();
  const targets = [];
  const tIdxAll = [], tDelAll = [];
  let tCount = 0;
  for (const [name, parts] of Object.entries(specs)) {
    const dense = new Float64Array(nAll * 3);
    for (const [file, w] of parts) {
      for (const [i, dx, dy, dz] of parseTarget(gh[file].toString('utf8'))) {
        dense[i * 3] += dx * w; dense[i * 3 + 1] += dy * w; dense[i * 3 + 2] += dz * w;
      }
    }
    const entries = [];
    const push = (m, dx, dy, dz) => {
      const d = [-dx * DM, dy * DM, -dz * DM];
      if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) < 2e-6) return;
      entries.push([m, d]);
    };
    for (let i = 0; i < nAll; i++) {
      const m = morphOf[i];
      if (m >= 0) push(m, dense[i * 3], dense[i * 3 + 1], dense[i * 3 + 2]);
    }
    for (let j = 0; j < nJoint; j++) {
      let x = 0, y = 0, z = 0;
      for (const v of jointSets[j]) { x += dense[v * 3]; y += dense[v * 3 + 1]; z += dense[v * 3 + 2]; }
      const n = jointSets[j].length;
      push(nBody + extraList.length + j, x / n, y / n, z / n);
    }
    let maxAbs = 0;
    for (const [, d] of entries) for (const c of d) maxAbs = Math.max(maxAbs, Math.abs(c));
    const scale = maxAbs / 32767 || 1;
    targets.push({ name, start: tCount, count: entries.length, scale });
    for (const [m, d] of entries) {
      tIdxAll.push(m);
      for (const c of d) tDelAll.push(Math.round(c / scale));
    }
    tCount += entries.length;
  }
  log(`  ${targets.length} targets, ${tCount} sparse deltas`);

  log('Weights');
  const boneNames = Object.keys(skelJson.bones);
  const boneIndex = new Map(boneNames.map((n, i) => [n, i]));
  // Per morph vertex, body and kept helpers alike: helpers move with the body when it is re-posed.
  const perVert = Array.from({ length: nSkinned }, () => []);
  for (const [bone, list] of Object.entries(weightsJson.weights)) {
    const b = boneIndex.get(bone);
    if (b === undefined) throw new Error(`weights name unknown bone ${bone}`);
    for (const [v, w] of list) {
      const m = v < nAll ? morphOf[v] : -1;
      if (m >= 0 && m < nSkinned) perVert[m].push([b, w]);
    }
  }
  const skinIdx = new Uint8Array(nSkinned * 4);
  const skinW = new Uint8Array(nSkinned * 4);
  let dropped = 0, unweighted = 0;
  for (let v = 0; v < nSkinned; v++) {
    const l = perVert[v].sort((a, b) => b[1] - a[1]);
    if (!l.length) { unweighted++; l.push([boneIndex.get('root'), 1]); }
    let total = 0;
    for (const [, w] of l) total += w;
    const top = l.slice(0, 4);
    let kept = 0;
    for (const [, w] of top) kept += w;
    dropped = Math.max(dropped, 1 - kept / total);
    // Quantize to bytes that sum to exactly 255.
    const q = top.map(([, w]) => Math.floor((w / kept) * 255));
    let rem = 255 - q.reduce((a, b) => a + b, 0);
    for (let k = 0; rem > 0; k = (k + 1) % q.length, rem--) q[k]++;
    top.forEach(([b], k) => { skinIdx[v * 4 + k] = b; skinW[v * 4 + k] = q[k]; });
  }
  log(`  4 influences per vertex; the most weight any vertex lost to the cut is ${(dropped * 100).toFixed(1)}%; ${unweighted} unweighted`);

  log('Proxies');
  const proxyOut = {};
  for (const [key, p] of Object.entries(proxies)) {
    const n = p.clo.refs.length;
    const ref = new Uint16Array(n * 3), w = new Float32Array(n * 3), off = new Float32Array(n * 3);
    p.clo.refs.forEach((r, i) => {
      for (let k = 0; k < 3; k++) {
        const m = morphOf[r.v[k]];
        if (m < 0) throw new Error(`${key}: reference to a dropped vertex ${r.v[k]}`);
        ref[i * 3 + k] = m;
        w[i * 3 + k] = r.w[k];
      }
      off[i * 3] = -r.d[0] * DM; off[i * 3 + 1] = r.d[1] * DM; off[i * 3 + 2] = -r.d[2] * DM;
    });
    const scale = {};
    for (const [ax, s] of Object.entries(p.clo.scale)) scale[ax] = [morphOf[s[0]], morphOf[s[1]], s[2] * DM];
    const keyMap = new Map(), pr = [], puv = [], ptri = [];
    for (const f of p.obj.faces) {
      const r = f.v.map((v, i) => {
        const k = v * 65536 + f.t[i];
        let x = keyMap.get(k);
        if (x === undefined) {
          x = pr.length;
          keyMap.set(k, x);
          pr.push(v);
          puv.push(p.obj.vt[f.t[i] * 2], p.obj.vt[f.t[i] * 2 + 1]);
        }
        return x;
      });
      for (let k = 1; k + 1 < r.length; k++) ptri.push(r[0], r[k], r[k + 1]);
    }
    bin.add(`${key}.ref`, ref);
    bin.add(`${key}.w`, w);
    bin.add(`${key}.off`, off);
    bin.add(`${key}.rIdx`, Uint16Array.from(pr));
    bin.add(`${key}.uv`, Float32Array.from(puv));
    bin.add(`${key}.index`, Uint16Array.from(ptri));
    proxyOut[key] = { vertices: n, renderVertices: pr.length, triangles: ptri.length / 3, scale };
    log(`  ${key}: ${n} vertices, ${ptri.length / 3} triangles`);
  }

  // Helper surfaces, laid out like a proxy: render vertex -> morph vertex, texcoords, triangles.
  const helpersOut = {};
  for (const [key, faces] of Object.entries(helperFaces)) {
    const keyMap = new Map(), hr = [], huv = [], htri = [];
    for (const f of faces) {
      const r = f.v.map((v, i) => {
        const k = v * 65536 + f.t[i];
        let x = keyMap.get(k);
        if (x === undefined) {
          x = hr.length;
          keyMap.set(k, x);
          hr.push(morphOf[v]);
          huv.push(base.vt[f.t[i] * 2], base.vt[f.t[i] * 2 + 1]);
        }
        return x;
      });
      for (let k = 1; k + 1 < r.length; k++) htri.push(r[0], r[k], r[k + 1]);
    }
    bin.add(`helper.${key}.rIdx`, Uint16Array.from(hr));
    bin.add(`helper.${key}.uv`, Float32Array.from(huv));
    bin.add(`helper.${key}.index`, Uint16Array.from(htri));
    helpersOut[key] = { group: HELPER_GROUPS[key], renderVertices: hr.length, triangles: htri.length / 3 };
    log(`  helper ${key}: ${hr.length} render vertices, ${htri.length / 3} triangles`);
  }

  bin.add('pos', pos);
  bin.add('skinIdx', skinIdx);
  bin.add('skinW', skinW);
  bin.add('rIdx', Uint16Array.from(rIdx));
  bin.add('uv', Float32Array.from(uvs));
  bin.add('index', Uint16Array.from(tris));
  bin.add('tIdx', Uint16Array.from(tIdxAll));
  bin.add('tDelta', Int16Array.from(tDelAll));

  log('Textures');
  // Scalp field per body vertex, for clearing painted hair out of the dark skin sources.
  const jointPos = (key) => {
    const j = nBody + extraList.length + jointKeyToIdx[key];
    return [pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]];
  };
  const eL = jointPos(skelJson.bones['eye.L'].head), eR = jointPos(skelJson.bones['eye.R'].head);
  const eye = [0, (eL[1] + eR[1]) / 2, (eL[2] + eR[2]) / 2];
  let crown = -Infinity;
  for (let v = 0; v < nBody; v++) crown = Math.max(crown, pos[v * 3 + 1]);
  const headK = (crown - eye[1]) / 0.115;
  const headBones = new Set(boneNames.map((n, i) => [n, i]).filter(([n]) => {
    for (let b = n; b; b = skelJson.bones[b].parent) if (b === 'head') return true;
    return false;
  }).map(([, i]) => i));
  const field = new Float32Array(nBody);
  for (let v = 0; v < nBody; v++) {
    let hw = 0, tw = 0;
    for (const [b, w] of perVert[v]) { tw += w; if (headBones.has(b)) hw += w; }
    // Generous at the back: the sources' painted nape hairline sits low behind the ears.
    field[v] = hw / (tw || 1) > 0.3 ? hairlineField([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], eye, headK, 0.05) : -1;
  }
  const corners = new Float32Array(triVerts.length * 3);
  triVerts.forEach((v, i) => {
    corners[i * 3] = uvTris[i * 2]; corners[i * 3 + 1] = uvTris[i * 2 + 1]; corners[i * 3 + 2] = field[v];
  });
  const textures = {};
  for (const [key, entry] of Object.entries(SKINS)) {
    const src = join(CACHE, 'pack', entry);
    const out = `skin_${key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())}.jpg`;
    const dest = join(OUT, out);
    let note = '';
    if (key.startsWith('dark')) {
      const light = join(CACHE, 'pack', key === 'darkMale' ? SKINS.lightMale : SKINS.lightFemale);
      const gain = scalpSwap(src, light, dest, corners);
      note = `, scalp from the light source x ${gain.map((g) => g.toFixed(3)).join(' ')}`;
    } else {
      writeJpeg(src, dest, 2048, 82);
    }
    textures[key] = { file: out, mean: meanSkin(dest, uvTris) };
    log(`  ${out} ${kb(statSync(dest).size)}, mean linear ${textures[key].mean.join(' ')}${note}`);
  }
  for (const [key, t] of Object.entries(PACK_TEXTURES)) {
    const src = join(CACHE, 'pack', t.entry);
    if (t.out.endsWith('.png')) writePng(src, join(OUT, t.out), t.size);
    else writeJpeg(src, join(OUT, t.out), t.size, 85);
    textures[key] = { file: t.out };
    log(`  ${t.out} ${kb(statSync(join(OUT, t.out)).size)}`);
  }

  const buf = bin.buffer();
  const manifest = {
    format: 1,
    note: 'Generated by tools/human-import.mjs from MakeHuman CC0 assets. Meters, +Y up, facing -Z.',
    source: { repo: MH_REPO, commit: MH_COMMIT, pack: PACK_URL },
    counts: { body: nBody, extra: extraList.length, joints: nJoint, morph: nMorph, render: rIdx.length, triangles: tris.length / 3 },
    jointBase: nBody + extraList.length,
    // base.obj index of each kept helper vertex; morph index = counts.body + position in this list.
    extraVerts: extraList,
    helpers: helpersOut,
    sections: bin.sections,
    targets,
    bones: boneNames.map((n) => {
      const b = skelJson.bones[n];
      return { name: n, parent: b.parent ?? null, head: jointKeyToIdx[b.head], tail: jointKeyToIdx[b.tail] };
    }),
    proxies: proxyOut,
    textures,
    bytes: buf.length,
  };
  atomicWrite(join(OUT, 'human.bin'), buf);
  atomicWrite(join(OUT, 'human.json'), JSON.stringify(manifest));
  log(`Wrote human.bin ${kb(buf.length)}, human.json ${kb(statSync(join(OUT, 'human.json')).size)}`);

  writeCredits(textures);
  log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  if (existsSync(PROXY_SCRIPT)) {
    log('Fitted meshes (tools/human-import-proxies.mjs)');
    execFileSync(process.execPath, [PROXY_SCRIPT, ...(FORCE ? ['--force'] : [])], { stdio: 'inherit' });
  } else {
    log('No tools/human-import-proxies.mjs yet; hair and shoe meshes skipped.');
  }
}

function writeCredits(textures) {
  const rows = [
    ['Base mesh hm08 (`3dobjs/base.obj`): body, the tights, skirt, and hair helpers, and the eye and lash helper vertices; other helpers and joint cubes dropped',`https://github.com/${MH_REPO}/blob/${MH_COMMIT}/makehuman/data/3dobjs/base.obj`, '`human.bin`'],
    ['Default skeleton (`rigs/default.mhskel`) and weights (`rigs/default_weights.mhw`)', `https://github.com/${MH_REPO}/tree/${MH_COMMIT}/makehuman/data/rigs`, '`human.bin`, `human.json`'],
    ['Shape targets: macro (gender, muscle, weight, height), breast, measure, torso, and face and head detail (nose, mouth, chin, cheek, forehead, eyebrows, head, neck)', `https://github.com/${MH_REPO}/tree/${MH_COMMIT}/makehuman/data/targets`, '`human.bin`'],
    ['Skins: young caucasian male and female, young african male and female', PACK_URL, Object.keys(SKINS).map((k) => `\`${textures[k].file}\``).join(', ')],
    ['Eyes (high-poly) with the grey eye material', PACK_URL, '`human.bin`, `eye.png`'],
    ['Eyebrows 012 (mesh and texture) and 010 (texture)', PACK_URL, '`human.bin`, `brow_masc.png`, `brow_fem.png`'],
    ['Eyelashes 01 (mesh and texture) and 02 (texture)', PACK_URL, '`human.bin`, `lash_masc.png`, `lash_fem.png`'],
  ];
  const text = [
    '# Asset credits: human',
    '',
    'Every asset below comes from the MakeHuman project and is CC0 1.0 (public domain). The MakeHuman',
    'license (LICENSE.md, section C) releases its bundled assets under CC0, and the MakeHuman system-asset',
    'pack marks each asset CC0. No attribution is required; we credit the source anyway. No MakeHuman',
    'program code is used.',
    '',
    `Written by tools/human-import.mjs. Repository files are pinned to commit \`${MH_COMMIT}\`.`,
    '',
    '| Asset | Source | License | Files |',
    '| --- | --- | --- | --- |',
    ...rows.map(([a, s, f]) => `| ${a} | ${s} | CC0 1.0 | ${f} |`),
    '',
  ].join('\n');
  atomicWrite(CREDITS, text);
}

main().catch((err) => {
  console.error(err?.stack ?? String(err));
  process.exit(1);
});
