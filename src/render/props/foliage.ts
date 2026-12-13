/**
 * Leaf card textures. Photo cards come from ez-tree's own images (see the props credits); cedar,
 * juniper, sage, and fern fronds are painted here. Every card is recolored to its species, its
 * transparent texels are filled with leaf color so filtering never pulls in a halo, and its mip
 * chain keeps the same alpha-tested coverage at every level, so distant trees do not thin out.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType } from 'three';
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { EzModule } from './skeleton';
import type { LeafLook, LeafSource } from './treeSpecies';

export interface MipLevel { data: Uint8Array; width: number; height: number }

const SIZE = 512;
const CUTOFF = 128;
const processed = new Map<string, MipLevel[]>();

/** Mip chain for a leaf look, cached for the page's life. */
export async function leafMips(ez: EzModule | null, look: LeafLook): Promise<MipLevel[]> {
  const key = `${look.source}|${look.color}|${look.recolor}|${look.gain}`;
  const hit = processed.get(key);
  if (hit) return hit;
  const src = await sourceImage(ez, look.source);
  const base = readPixels(src, SIZE);
  recolor(base, look);
  const mips = buildMips(base);
  processed.set(key, mips);
  return mips;
}

/** A fern frond card, for ground cover. */
export function fernMips(): MipLevel[] {
  const key = 'fern';
  const hit = processed.get(key);
  if (hit) return hit;
  const c = makeCanvas(SIZE);
  paintFern(c.getContext('2d')!, createRng(hashSeed('fern')));
  const base = readPixels(c, SIZE);
  const mips = buildMips(base);
  processed.set(key, mips);
  return mips;
}

export function mipTexture(mips: MipLevel[], anisotropy: number): DataTexture {
  const top = mips[0];
  const t = new DataTexture(top.data, top.width, top.height, RGBAFormat, UnsignedByteType);
  t.mipmaps = mips.map((m) => ({ data: m.data, width: m.width, height: m.height }));
  t.colorSpace = SRGBColorSpace;
  t.generateMipmaps = false;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = anisotropy;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/* ─────────────────────────────── Sources ─────────────────────────────── */

async function sourceImage(ez: EzModule | null, source: LeafSource): Promise<CanvasImageSource> {
  if (source.startsWith('ez:')) {
    if (!ez) throw new Error('ez-tree is needed for photo leaf cards');
    return ezLeafImage(ez, source.slice(3));
  }
  const c = makeCanvas(SIZE);
  const ctx = c.getContext('2d')!;
  const rng = createRng(hashSeed('leaf', source));
  if (source === 'paint:cedar') paintCedar(ctx, rng);
  else if (source === 'paint:juniper') paintSpray(ctx, rng, JUNIPER);
  else paintSage(ctx, rng);
  return c;
}

interface EzLeafProbe {
  options: { leaves: { type: string } };
  leaves: { verts: number[]; normals: number[]; indices: number[]; uvs: number[] };
  leavesMesh: { geometry: { dispose(): void }; material: { map: { image: unknown } | null; dispose(): void } };
  createLeavesGeometry(): void;
}

/** ez-tree keeps its leaf images private; build a one-card leaf mesh and borrow its texture's image. */
async function ezLeafImage(ez: EzModule, type: string): Promise<HTMLImageElement> {
  const t = new ez.Tree() as unknown as EzLeafProbe;
  t.options.leaves.type = type;
  t.leaves = { verts: [0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0], normals: [], indices: [0, 1, 2, 0, 2, 3], uvs: [0, 0, 0, 1, 1, 1, 1, 0] };
  t.createLeavesGeometry();
  const mat = t.leavesMesh.material;
  const tex = mat.map;
  t.leavesMesh.geometry.dispose();
  mat.dispose();
  if (!tex) throw new Error(`ez-tree has no leaf texture for ${type}`);
  // ez-tree starts its image loads on import; the texture gets its image when one finishes.
  for (let waited = 0; !tex.image; waited += 20) {
    if (waited > 15000) throw new Error(`ez-tree leaf image ${type} did not load`);
    await new Promise<void>((r) => window.setTimeout(r, 20));
  }
  const img = tex.image as HTMLImageElement;
  if (!img.complete || img.naturalWidth === 0) {
    await new Promise<void>((resolve, reject) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => reject(new Error(`ez-tree leaf image ${type} failed to load`)), { once: true });
    });
  }
  return img;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/** RGBA rows bottom-up, so v = 0 is the bottom of the card where it joins the branch. */
function readPixels(src: CanvasImageSource, size: number): MipLevel {
  const c = makeCanvas(size);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, size, size);
  const img = ctx.getImageData(0, 0, size, size).data;
  const data = new Uint8Array(size * size * 4);
  const row = size * 4;
  for (let y = 0; y < size; y++) data.set(img.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  return { data, width: size, height: size };
}

/* ─────────────────────────────── Processing ──────────────────────────── */

function srgbToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Map brightness onto the species color, keeping the card's own detail. */
function recolor(m: MipLevel, look: LeafLook): void {
  const d = m.data;
  const [tr, tg, tb] = srgbToRgb(look.color);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < CUTOFF) continue;
    sum += (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    count++;
  }
  const avg = Math.max(0.05, count ? sum / count : 0.5);
  const k = look.recolor;
  const g = look.gain;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i] / 255;
    const gg = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const l = (0.299 * r + 0.587 * gg + 0.114 * b) / avg;
    d[i] = clamp255((r + (tr * l - r) * k) * g * 255);
    d[i + 1] = clamp255((gg + (tg * l - gg) * k) * g * 255);
    d[i + 2] = clamp255((b + (tb * l - b) * k) * g * 255);
  }
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** Transparent texels take the mean leaf color, so filtering at edges stays leaf-colored. */
function fillTransparent(m: MipLevel): void {
  const d = m.data;
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a < CUTOFF) continue;
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
    w++;
  }
  if (w === 0) return;
  r /= w;
  g /= w;
  b /= w;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (a >= 0.5) continue;
    // Blend toward the mean as alpha falls, so faint edge texels do not keep a stray background.
    const t = a * 2;
    d[i] = Math.round(r + (d[i] - r) * t);
    d[i + 1] = Math.round(g + (d[i + 1] - g) * t);
    d[i + 2] = Math.round(b + (d[i + 2] - b) * t);
  }
}

function coverage(d: Uint8Array, scale: number): number {
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] * scale >= CUTOFF) n++;
  return n / (d.length / 4);
}

function buildMips(base: MipLevel): MipLevel[] {
  fillTransparent(base);
  const target = coverage(base.data, 1);
  const out: MipLevel[] = [base];
  let prev = base;
  while (prev.width > 4) {
    const w = prev.width >> 1;
    const h = prev.height >> 1;
    const data = new Uint8Array(w * h * 4);
    const s = prev.data;
    const sw = prev.width;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let wsum = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const i = ((y * 2 + dy) * sw + (x * 2 + dx)) * 4;
            // Color weighted by alpha, with a floor so fully clear blocks keep the fill color.
            const wa = s[i + 3] + 1;
            r += s[i] * wa;
            g += s[i + 1] * wa;
            b += s[i + 2] * wa;
            a += s[i + 3];
            wsum += wa;
          }
        }
        const o = (y * w + x) * 4;
        data[o] = Math.round(r / wsum);
        data[o + 1] = Math.round(g / wsum);
        data[o + 2] = Math.round(b / wsum);
        data[o + 3] = Math.round(a / 4);
      }
    }
    // Scale alpha so this level passes the alpha test over the same share of the card.
    let lo = 1;
    let hi = 8;
    for (let it = 0; it < 14; it++) {
      const mid = (lo + hi) / 2;
      if (coverage(data, mid) < target) lo = mid;
      else hi = mid;
    }
    const k = (lo + hi) / 2;
    for (let i = 3; i < data.length; i += 4) data[i] = Math.min(255, Math.round(data[i] * k));
    const level = { data, width: w, height: h };
    out.push(level);
    prev = level;
  }
  return out;
}

/* ─────────────────────────────── Painters ────────────────────────────── */

interface SprayStyle {
  /** Main axis length as a fraction of the card. */
  length: number;
  depth: number;
  /** Side shoots: spacing along the parent (fraction of its length), angle (rad), length ratio. */
  spacing: number;
  angle: number;
  ratio: number;
  /** Foliage on the finest twigs. */
  leaf: 'needle' | 'scale';
  leafLen: number;
  leafWidth: number;
  stem: string;
  dark: string;
  mid: string;
  light: string;
  /** Berries (juniper). */
  berries: number;
  /** Shoots on both sides (true) or alternating. */
  opposite: boolean;
  /** Sprays from the card's base. */
  shoots: number;
  /** Foliage elements per twig segment and pass. */
  perTwig: number;
}

const JUNIPER: SprayStyle = {
  length: 0.8, depth: 2, spacing: 0.12, angle: 0.6, ratio: 0.55, leaf: 'scale', leafLen: 4.5, leafWidth: 2.8,
  stem: '#6a5c50', dark: '#3c4c3e', mid: '#5a6e56', light: '#86987c', berries: 30, opposite: false, shoots: 4, perTwig: 4,
};

function paintSpray(ctx: CanvasRenderingContext2D, rng: Rng, st: SprayStyle): void {
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.lineCap = 'round';
  const twigs: { x: number; y: number; a: number; len: number; w: number }[] = [];
  const shoots = st.shoots;
  for (let s = 0; s < shoots; s++) {
    const a = -Math.PI / 2 + (s - (shoots - 1) / 2) * 0.35 + rng.range(-0.08, 0.08);
    const main = Math.abs(s - (shoots - 1) / 2) < 0.6;
    branch(ctx, rng, st, SIZE / 2 + rng.range(-12, 12), SIZE - 6, a, SIZE * st.length * (main ? 1 : 0.78), st.depth, 5, twigs);
  }
  // Foliage last, darkest first, so lit tips sit on top.
  for (const pass of [st.dark, st.mid, st.light]) {
    for (const t of twigs) foliage(ctx, rng, st, t, pass);
  }
  for (let i = 0; i < st.berries; i++) {
    const t = twigs[rng.int(twigs.length)];
    const f = rng.next();
    ctx.fillStyle = rng.next() < 0.5 ? '#5d6f86' : '#7b8aa0';
    ctx.beginPath();
    ctx.arc(t.x + Math.cos(t.a) * t.len * f + rng.range(-6, 6), t.y + Math.sin(t.a) * t.len * f + rng.range(-6, 6), rng.range(3.5, 5), 0, Math.PI * 2);
    ctx.fill();
  }
}

function branch(
  ctx: CanvasRenderingContext2D, rng: Rng, st: SprayStyle,
  x: number, y: number, a: number, len: number, depth: number, width: number,
  twigs: { x: number; y: number; a: number; len: number; w: number }[],
): void {
  const steps = 10;
  const seg = len / steps;
  let px = x;
  let py = y;
  let ang = a;
  const bend = rng.range(-0.025, 0.025);
  let side = rng.next() < 0.5 ? 1 : -1;
  for (let i = 0; i < steps; i++) {
    const nx = px + Math.cos(ang) * seg;
    const ny = py + Math.sin(ang) * seg;
    if (depth > 0) {
      ctx.strokeStyle = st.stem;
      ctx.lineWidth = Math.max(1, width * (1 - i / steps));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(nx, ny);
      ctx.stroke();
    }
    const t = i / steps;
    if (depth > 0 && t > 0.08 && (i % Math.max(1, Math.round(st.spacing * steps))) === 0) {
      const childLen = len * st.ratio * (1 - t * 0.6) * rng.range(0.8, 1.1);
      const sides = st.opposite ? [1, -1] : [side];
      for (const sd of sides) branch(ctx, rng, st, nx, ny, ang + sd * st.angle * rng.range(0.85, 1.15), childLen, depth - 1, width * 0.55, twigs);
      side = -side;
    }
    if (depth === 0) twigs.push({ x: px, y: py, a: ang, len: seg, w: width });
    px = nx;
    py = ny;
    ang += bend;
  }
}

function foliage(ctx: CanvasRenderingContext2D, rng: Rng, st: SprayStyle, t: { x: number; y: number; a: number; len: number }, color: string): void {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  const shift = color === st.light ? 0.6 : color === st.mid ? 0.3 : 0;
  if (st.leaf === 'needle') {
    ctx.lineWidth = st.leafWidth;
    for (let k = 0; k < 2; k++) {
      const f = rng.next();
      const bx = t.x + Math.cos(t.a) * t.len * f;
      const by = t.y + Math.sin(t.a) * t.len * f;
      for (const sd of [1, -1]) {
        if (rng.next() < shift * 0.6) continue;
        const na = t.a + sd * rng.range(0.7, 1.1);
        const l = st.leafLen * rng.range(0.8, 1.15);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(na) * l, by + Math.sin(na) * l);
        ctx.stroke();
      }
    }
  } else {
    for (let k = 0; k < st.perTwig; k++) {
      if (rng.next() < shift * 0.7) continue;
      const f = rng.next();
      const bx = t.x + Math.cos(t.a) * t.len * f;
      const by = t.y + Math.sin(t.a) * t.len * f;
      ctx.beginPath();
      ctx.ellipse(bx, by, st.leafLen * rng.range(0.8, 1.1), st.leafWidth * rng.range(0.8, 1.15), t.a + rng.range(-0.3, 0.3), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** A flat, fern-like western red cedar spray: twigs are ropes of tiny scale leaves. */
function paintCedar(ctx: CanvasRenderingContext2D, rng: Rng): void {
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const colors = ['#3a5a20', '#4f7428', '#668c34', '#7fa040'];
  const twig = (x: number, y: number, a: number, len: number, w: number, depth: number, bend: number) => {
    const steps = depth === 2 ? 14 : 9;
    let px = x;
    let py = y;
    let ang = a;
    let side = rng.next() < 0.5 ? 1 : -1;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const nx = px + Math.cos(ang) * (len / steps);
      const ny = py + Math.sin(ang) * (len / steps);
      ctx.strokeStyle = colors[Math.min(colors.length - 1, Math.floor(t * 2.2 + rng.next() * 1.6))];
      ctx.lineWidth = w * (1 - t * 0.45);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      if (depth > 0 && i >= 1 && i < steps - 1) {
        const cl = len * (depth === 2 ? 0.5 : 0.36) * (1 - t * 0.55) * rng.range(0.85, 1.1);
        twig(nx, ny, ang + side * rng.range(0.75, 1.0), cl, w * 0.78, depth - 1, -side * 0.05);
        side = -side;
      }
      px = nx;
      py = ny;
      ang += bend;
    }
  };
  twig(SIZE / 2, SIZE - 4, -Math.PI / 2 + rng.range(-0.06, 0.06), SIZE * 0.95, 11, 2, rng.range(-0.02, 0.02));
}

function paintSage(ctx: CanvasRenderingContext2D, rng: Rng): void {
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.lineCap = 'round';
  const tips: { x: number; y: number }[] = [];
  for (let s = 0; s < 11; s++) {
    let x = SIZE / 2 + rng.range(-40, 40);
    let y = SIZE - 4;
    let a = -Math.PI / 2 + rng.range(-0.7, 0.7);
    const len = rng.range(0.6, 0.95) * SIZE;
    ctx.strokeStyle = '#6f6556';
    for (let i = 0; i < 12; i++) {
      const nx = x + Math.cos(a) * (len / 12);
      const ny = y + Math.sin(a) * (len / 12);
      ctx.lineWidth = 4.5 * (1 - i / 12) + 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      if (i > 3) tips.push({ x: nx, y: ny });
      x = nx;
      y = ny;
      a += rng.range(-0.15, 0.15);
    }
  }
  // Small silvery three-toothed leaves, clustered toward the tips.
  const colors = ['#56614c', '#727f63', '#8e9a7c', '#a6b092'];
  for (const c of colors) {
    ctx.fillStyle = c;
    for (const t of tips) {
      for (let k = 0; k < 6; k++) {
        if (rng.next() < 0.3) continue;
        const a = -Math.PI / 2 + rng.range(-1.2, 1.2);
        const r = rng.range(8, 20);
        ctx.beginPath();
        ctx.ellipse(t.x + Math.cos(a) * r, t.y + Math.sin(a) * r, rng.range(9, 13), rng.range(3.5, 5), a, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

function paintFern(ctx: CanvasRenderingContext2D, rng: Rng): void {
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.lineCap = 'round';
  const cx = SIZE / 2;
  const base = SIZE - 4;
  const top = 10;
  ctx.strokeStyle = '#55602c';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx, base);
  ctx.lineTo(cx, top);
  ctx.stroke();
  const pinnae = 15;
  const colors = ['#2f4f1c', '#44702a', '#5e8c34'];
  const up = 0.5;
  for (let i = 0; i < pinnae; i++) {
    const t = (i + 0.6) / pinnae;
    // A bare stipe at the bottom, the longest pinnae a third of the way up, tapering to the tip.
    if (t < 0.12) continue;
    const y = base - (base - top) * t;
    const len = SIZE * 0.4 * Math.sin(Math.min(1, (t - 0.12) * 1.4 + 0.12) * Math.PI) * (1 - t * 0.35);
    for (const sd of [1, -1]) {
      const dx = sd * Math.cos(up);
      const dy = -Math.sin(up);
      ctx.strokeStyle = '#4a5e26';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.lineTo(cx + dx * len, y + dy * len);
      ctx.stroke();
      const lobes = Math.max(3, Math.round(len / 10));
      for (let k = 0; k < lobes; k++) {
        const f = (k + 0.5) / lobes;
        const px = cx + dx * len * f;
        const py = y + dy * len * f;
        const w = 3.2 * (1 - f * 0.6) + 1;
        ctx.fillStyle = colors[rng.int(colors.length)];
        for (const side of [1, -1]) {
          // Pinnules sit either side of the pinna's axis, leaning toward its tip.
          const ox = -dy * side * w * 1.1;
          const oy = dx * side * w * 1.1;
          ctx.beginPath();
          ctx.ellipse(px + ox, py + oy, w * 1.25, w * 0.7, Math.atan2(oy, ox) + sd * 0.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
}
