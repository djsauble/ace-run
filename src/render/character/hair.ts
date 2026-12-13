/**
 * Hair and facial hair. Volumes are distance fields in canonical head space (meters for an average
 * head, origin at mid-eye level in the skull, -Z forward), meshed like the body. Ponytails and braids
 * are tapered tubes.
 */
import type { FacialHair, GolferAppearance, HairStyle, Headwear } from '../../core/types';
import { createRng, hashSeed } from '../../core/rng';
import { HAT_CUT } from './accessories';
import type { Rig, V3 } from './rig';
import { decimate } from './decimate';
import { hoodInner, hoodOpening } from './hood';
import { FieldPrim, polygonize, type Prim, Shape, smax, smin } from './sdf';

const HC: V3 = [0, 0.012, 0.01];

/** Hairline height on the scalp by |azimuth| (0 = front, PI = back). */
const HAIRLINE: [number, number][] = [
  [0.0, 0.064], [0.5, 0.06], [0.85, 0.046], [1.1, 0.03], [1.2, -0.008], [1.32, -0.006],
  [1.42, 0.03], [1.85, 0.03], [2.05, -0.03], [2.4, -0.068], [Math.PI, -0.078],
];

function table(t: [number, number][], x: number): number {
  if (x <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (x <= t[i][0]) {
      const f = (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
      return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * f;
    }
  }
  return t[t.length - 1][1];
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Signed distance above the hairline (m, on the scalp), from a canonical head-space point. */
export function hairlineSigned(qx: number, qy: number, qz: number, style: HairStyle): number {
  const dx = qx - HC[0], dy = qy - HC[1], dz = qz - HC[2];
  const r = Math.hypot(dx, dy, dz) || 1;
  const ys = HC[1] + dy * (0.095 / r);
  const phi = Math.abs(Math.atan2(dx, -dz));
  let hl = table(HAIRLINE, phi);
  if (style === 'afro' || style === 'curly') hl -= 0.006;
  if (style === 'bun' || style === 'ponytail' || style === 'braids') hl += phi < 1.0 ? 0.004 : 0;
  return ys - hl;
}

/** 0..1 coverage of the scalp by hair, for painting the scalp. */
export function scalpHairMask(qx: number, qy: number, qz: number, style: HairStyle): number {
  if (style === 'bald') return 0;
  // Paint starts below where the hair shell rises, so the shell's edge always lands on painted scalp.
  // The scalp projection flattens out down the neck, so the real height must clear the hairline too.
  const dx = qx - HC[0], dz = qz - HC[2];
  const hl = table(HAIRLINE, Math.abs(Math.atan2(dx, -dz))) - (style === 'afro' || style === 'curly' ? 0.006 : 0);
  return smooth(-0.008, 0.0, hairlineSigned(qx, qy, qz, style)) * smooth(hl - 0.024, hl, qy);
}

/** Default `facialHair.length` by style; these reproduce each style's original look. */
const FACIAL_LENGTH: Record<FacialHair, number> = { none: 0, stubble: 0.3, mustache: 0.4, goatee: 0.4, chinStrap: 0.3, beard: 0.25, longBeard: 0.85 };

export function facialLength(f: GolferAppearance['facialHair']): number {
  return Math.max(0, Math.min(1, f.length ?? FACIAL_LENGTH[f.style]));
}

/** A strap along the jaw from the sideburn to the chin, and the chin itself. */
function jawStrap(qx: number, qy: number, qz: number, width: number): number {
  const ax = Math.abs(qx);
  // The jaw line, sideburn to chin, as a polyline in (|x|, y) with depth z.
  const pts: [number, number, number][] = [[0.069, -0.004, 0.0], [0.066, -0.05, -0.006], [0.054, -0.085, -0.03], [0.034, -0.112, -0.058], [0.0, -0.124, -0.07]];
  let best = 1;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
    const px = ax - a[0], py = qy - a[1], pz = qz - a[2];
    const t = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz)));
    best = Math.min(best, Math.hypot(px - bx * t, py - by * t, pz - bz * t));
  }
  return smooth(width, width * 0.55, best);
}

/**
 * 0..1 coverage of the face by beard growth. `mesh` asks where the beard mesh grows rather than where
 * the skin is painted: a chin strap's chin is paint only from the front (a photo carries its own).
 */
export function beardMask(qx: number, qy: number, qz: number, style: FacialHair, length?: number, mesh = false): number {
  if (style === 'none') return 0;
  const ax = Math.abs(qx);
  const lips = smooth(0.95, 1.2, Math.hypot(qx / 0.029, (qy + 0.067) / 0.015));
  if (style === 'chinStrap') {
    const L = length ?? FACIAL_LENGTH.chinStrap;
    const strap = jawStrap(qx, qy, qz, 0.008 + 0.006 * L);
    // The chin patch wraps the point of the chin and runs under it.
    const chin = smooth(1.12, 0.86, Math.hypot(qx / (0.026 + 0.008 * L), (qy + 0.106) / 0.026));
    const front = smooth(-0.005, -0.025, qz) * (mesh ? smooth(-0.072, -0.056, qz) : 1);
    return Math.max(strap, chin * front) * lips * smooth(-0.165, -0.145, qy);
  }
  if (style === 'mustache') {
    const m = smooth(0.006, 0.0, Math.abs(qy + 0.054 + 0.006 * smooth(0.01, 0.028, ax))) * smooth(0.034, 0.026, ax);
    return m * smooth(-0.09, -0.098, qz) * lips;
  }
  if (style === 'goatee') {
    const chin = smooth(1.15, 0.85, Math.hypot(qx / 0.03, (qy + 0.085) / 0.04));
    const mus = smooth(0.006, 0.0, Math.abs(qy + 0.054 + 0.006 * smooth(0.01, 0.028, ax))) * smooth(0.034, 0.026, ax);
    return Math.max(chin, mus) * smooth(-0.05, -0.07, qz) * lips;
  }
  // The cheek line: from the corners of the mustache up to the sideburns.
  const yc = -0.047 + 0.05 * smooth(0.03, 0.074, ax);
  const below = smooth(0.004, -0.004, qy - yc);
  // A longer beard ends higher at the sides under the jaw, so its lower edge reads as a U, not a hem.
  const u = style === 'beard' || style === 'longBeard' ? 0.045 * smooth(0.3, 0.45, length ?? FACIAL_LENGTH[style]) * smooth(0.015, 0.055, ax) : 0;
  const neck = style === 'stubble' ? smooth(-0.135, -0.118, qy) * smooth(0.02, -0.03, qz + 0.0) : smooth(-0.168 + u, -0.14 + u, qy);
  const front = smooth(0.032, 0.006, qz);
  return below * neck * front * lips;
}

/** Distance to a capsule whose radius tapers from r0 at a to r1 at b. */
function taperedCapsule(x: number, y: number, z: number, a: [number, number, number], b: [number, number, number], r0: number, r1: number): number {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const px = x - a[0], py = y - a[1], pz = z - a[2];
  const t = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz)));
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - (r0 + (r1 - r0) * t);
}

/* ───────────────────────────── Noise ───────────────────────────── */

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function noise3(x: number, y: number, z: number, seed = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let fx = x - xi, fy = y - yi, fz = z - zi;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
  const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
  const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
  const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
  const a = c000 + (c100 - c000) * fx;
  const b = c010 + (c110 - c010) * fx;
  const d = c001 + (c101 - c001) * fx;
  const e = c011 + (c111 - c011) * fx;
  const f = a + (b - a) * fy, g = d + (e - d) * fy;
  return (f + (g - f) * fz) * 2 - 1;
}

/* ───────────────────────────── Hat clip ───────────────────────────── */

/** Distance to the volume a hat's crown or band occupies (negative inside), canonical space. */
export function hatVolume(style: Headwear, qx: number, qy: number, qz: number): number {
  if (style === 'none') return 1;
  const cut = HAT_CUT[style];
  const yf = cut[0], yb = cut[1];
  const y0 = yf + ((qz + 0.1) / 0.21) * (yb - yf);
  const above = (qy - y0) * 0.97;
  // Hair inside the crown's footprint and above its lower edge is under the hat.
  const column = (rx: number, rz: number) => (Math.hypot(qx / rx, (qz - 0.01) / rz) - 1) * Math.min(rx, rz);
  // Big hair outside the crown but above the hat's edge would poke through it, so clip it all.
  switch (style) {
    case 'cap':
    case 'capBackward':
      return smax(column(0.16, 0.18), -above - 0.004, 0.004);
    case 'beanie':
      return smax(column(0.16, 0.18), -above - 0.004, 0.004);
    case 'bucket':
      // The crown sits a little under the cut line; clip below its base.
      return smax(column(0.16, 0.18), -above - 0.01, 0.004);
    case 'visor': {
      const re = (Math.hypot(qx / 0.093, (qz - 0.01) / 0.113) - 1) * 0.093;
      return Math.max(re, y0 - 0.004 - qy, qy - (y0 + 0.032));
    }
    case 'headband': {
      const re = (Math.hypot(qx / 0.091, (qz - 0.01) / 0.111) - 1) * 0.091;
      return Math.max(re, y0 - 0.018 - qy, qy - (y0 + 0.016));
    }
    case 'flatCap':
    case 'fedora':
    case 'sunHat':
      return smax(column(0.17, 0.19), -above - 0.004, 0.004);
  }
}

/* ───────────────────────────── Hair shapes ───────────────────────────── */

export interface HairBuild {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  colors: Float32Array;
  /** Pattern code and the along-strand coordinate for braids. */
  hair: Float32Array;
  /** 0 = rides the head, 1 = rides the upper back. */
  bodyFollow: Float32Array;
}

function ellD(qx: number, qy: number, qz: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const ax = (qx - cx) / rx, ay = (qy - cy) / ry, az = (qz - cz) / rz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const bx = ax / rx, by = ay / ry, bz = az / rz;
  const k1 = Math.sqrt(bx * bx + by * by + bz * bz) || 1;
  return (k0 * (k0 - 1)) / k1;
}

/** Distance (canonical) to a smooth scalp: skull plus forehead. */
function scalp(qx: number, qy: number, qz: number): number {
  return smin(ellD(qx, qy, qz, 0, 0.026, 0.01, 0.075, 0.093, 0.097), ellD(qx, qy, qz, 0, 0.042, -0.044, 0.062, 0.052, 0.05), 0.03);
}

function hairField(style: HairStyle, seed: number, qx: number, qy: number, qz: number): number {
  const hl = hairlineSigned(qx, qy, qz, style);
  const mask = smooth(0.0, 0.009, hl);
  const s = scalp(qx, qy, qz);
  const top = smooth(0.02, 0.1, qy);
  const sink = 0.004 * (1 - mask);
  switch (style) {
    case 'short': {
      const t = 0.009 + 0.006 * top + 0.0035 * noise3(qx * 70, qy * 70, qz * 70, seed) + 0.0015 * noise3(qx * 160 + 5, qy * 160, qz * 160, seed) + 0.004 * smooth(0.0, -0.06, qz) * top;
      return (s - ((t) * mask - sink));
    }
    case 'medium':
    case 'long': {
      const long = style === 'long';
      const t = 0.012 + 0.004 * top + 0.002 * noise3(qx * 60, qy * 60, qz * 60, seed);
      let d = (s - ((t) * mask - sink));
      const phi = Math.abs(Math.atan2(qx, -(qz - 0.01)));
      const depth = smooth(-0.02, long ? -0.28 : -0.15, qy);
      const ax = 0.088 + 0.012 * depth + 0.006 * noise3(qx * 40 + 9, qy * 40, qz * 40, seed), az = 0.104 + 0.012 * depth;
      const re = Math.hypot(qx / ax, (qz - 0.008) / az);
      let c = (re - 1) * 0.095;
      c = Math.max(c, -(c + 0.016));
      const bottom = (long ? -0.25 : -0.13) - 0.03 * smooth(1.6, Math.PI, phi) + 0.008 * noise3(qx * 30 + 3, qy * 30, qz * 30, seed);
      c = smax(c, Math.max(bottom - qy, qy - 0.03), 0.01);
      c = smax(c, (1.12 - phi) * 0.09, 0.012);
      d = smin(d, c, 0.02);
      return d;
    }
    case 'ponytail':
    case 'braids': {
      let t = 0.0055 + 0.001 * noise3(qx * 90, qy * 90, qz * 90, seed);
      if (style === 'braids') {
        const az = Math.atan2(qx, -qz);
        t += 0.0028 * (0.5 + 0.5 * Math.cos(az * 22));
      }
      let d = (s - ((t) * mask - sink));
      if (style === 'ponytail') {
        const tie = Math.hypot(qx / 0.019, (qy - 0.02) / 0.019, (qz - 0.1) / 0.016) - 1;
        d = smin(d, tie * 0.016, 0.006);
      }
      return d;
    }
    case 'bun': {
      let d = (s - ((0.006 + 0.001 * noise3(qx * 90, qy * 90, qz * 90, seed)) * mask - sink));
      const b = Math.hypot(qx, qy - 0.068, qz - 0.083) - (0.033 + 0.003 * noise3(qx * 70 + 2, qy * 70, qz * 70, seed));
      d = smin(d, b, 0.012);
      return d;
    }
    case 'curly': {
      const t = 0.022 + 0.01 * top + 0.008 * noise3(qx * 55, qy * 55, qz * 55, seed) + 0.004 * noise3(qx * 120 + 7, qy * 120, qz * 120, seed);
      return (s - ((t) * mask - sink));
    }
    case 'afro': {
      const ax = (qx) / 0.128, ay = (qy - 0.045) / 0.128, az = (qz - 0.014) / 0.133;
      const k0 = Math.hypot(ax, ay, az);
      const k1 = Math.hypot(ax / 0.128, ay / 0.128, az / 0.133) || 1;
      let d = (k0 * (k0 - 1)) / k1 - 0.007 * noise3(qx * 45, qy * 45, qz * 45, seed) - 0.004 * noise3(qx * 110 + 4, qy * 110, qz * 110, seed);
      d = smax(d, -(hl + 0.002) * 1.2, 0.012);
      return smin(d, (s - ((0.008) * mask - sink)), 0.01);
    }
    default:
      return 1;
  }
}

/**
 * Facial hair as a shell over the face where the beard mask grows, plus a mustache tube. `L` is
 * facialHair.length: a mustache grows thicker, a goatee or strap fuller, and a beard both thicker and
 * longer below the chin (about 7 cm at full length).
 */
function facialField(style: FacialHair, L: number, seed: number, headDist: number, qx: number, qy: number, qz: number): number {
  const mask = beardMask(qx, qy, qz, style, L, true);
  const n = noise3(qx * 120, qy * 120, qz * 120, seed + 11);
  const ax = Math.abs(qx);
  const k = L / FACIAL_LENGTH[style];
  switch (style) {
    case 'mustache': {
      const y0 = -0.0535 - 0.006 * smooth(0.008, 0.028, ax);
      const z0 = -0.1015 + 0.01 * smooth(0.0, 0.028, ax);
      const r = (0.0058 - 0.0018 * smooth(0.012, 0.028, ax)) * (0.7 + 0.3 * k);
      const d = Math.hypot(Math.max(ax - 0.024, 0), (qy - y0) * 1.1, qz - z0) - r;
      return d - 0.0007 * n;
    }
    case 'goatee': {
      const y0 = -0.0535 - 0.008 * smooth(0.008, 0.03, ax);
      const z0 = -0.1015 + 0.012 * smooth(0.0, 0.03, ax);
      const mus = Math.hypot(Math.max(ax - 0.028, 0), (qy - y0) * 1.1, qz - z0) - 0.0055;
      const shellD = headDist - (0.0075 * k * mask - 0.003 * (1 - mask));
      return smin(mus, shellD, 0.004) - 0.0006 * n;
    }
    case 'chinStrap': {
      // Thin along the jaw, fuller on the chin, and a little longer under it as it grows.
      const chin = smooth(1.2, 0.7, Math.hypot(qx / 0.03, (qy + 0.11) / 0.03));
      const t = (0.0012 + 0.003 * L) * (1 + 0.6 * chin);
      return headDist - ((t + 0.0007 * n) * mask - 0.003 * (1 - mask));
    }
    case 'beard':
    case 'longBeard': {
      // Thicker over the chin and jaw than on the cheeks, as beards grow.
      const jaw = smooth(-0.04, -0.1, qy);
      const t = 0.009 * Math.min(1, k) + Math.max(0, L - 0.25) * (0.008 + 0.018 * jaw);
      const nb = L > 0.3 ? noise3(qx * 80, qy * 80, qz * 80, seed + 5) * 0.0016 : 0.0025 * n;
      let d = headDist - ((t + nb) * mask - 0.003 * (1 - mask));
      const y0 = -0.0535 - 0.008 * smooth(0.008, 0.03, ax);
      const z0 = -0.1015 + 0.012 * smooth(0.0, 0.03, ax);
      const mus = Math.hypot(Math.max(ax - 0.03, 0), (qy - y0) * 1.1, qz - z0) - 0.006 * (1 + 0.4 * Math.max(0, L - 0.25));
      d = smin(d, mus, 0.005);
      if (style === 'longBeard') {
        const s = L / FACIAL_LENGTH.longBeard;
        const e = Math.hypot(qx / 0.042, (qy + 0.145 * s + 0.01) / (0.07 * s), (qz + 0.062) / 0.034) - 1;
        d = smin(d, e * 0.034 - 0.002 * n, 0.02);
      } else if (L > 0.3) {
        // Length hangs below the chin as a rounded wedge that narrows to its tip, a little ragged.
        const drop = 0.075 * (L - 0.25);
        const tip: [number, number, number] = [0, -0.118 - drop, -0.07 - 0.3 * drop];
        const top: [number, number, number] = [0, -0.105, -0.055];
        const wedge = taperedCapsule(qx * 0.8, qy, qz, top, tip, 0.038 + 0.01 * L, 0.014);
        const rag = 0.0025 * noise3(qx * 70, qy * 40, qz * 70, seed + 9) * smooth(-0.11, -0.14, qy);
        d = smin(d, wedge + rag, 0.02);
      }
      return d;
    }
    default:
      return 1;
  }
}

export function buildHair(rig: Rig, app: GolferAppearance, headPrims: Prim[], id: string, budget = 9000): HairBuild | null {
  const style = app.hair.style;
  const fstyle = app.facialHair.style;
  const hat = app.headwear.style;
  const hood = app.top.style === 'hoodie' && !!app.top.hoodUp;
  const hasHair = style !== 'bald' && style !== 'buzz';
  const hasFacial = fstyle !== 'none' && fstyle !== 'stubble';
  if (!hasHair && !hasFacial) return null;
  const hs = rig.headScale;
  const ho = rig.headOrigin;
  const seed = hashSeed('hair', id);
  const flen = facialLength(app.facialHair);
  // Only the parts of the head the beard can reach.
  const bc: V3 = [ho[0], ho[1] - 0.08 * hs, ho[2] - 0.04 * hs];
  const headShape = new Shape(headPrims.filter((p) => Math.hypot(p.cx - bc[0], p.cy - bc[1], p.cz - bc[2]) < p.br + 0.13 * hs));

  const prims: Prim[] = [];
  const C = (x: number, y: number, z: number): V3 => [ho[0] + x * hs, ho[1] + y * hs, ho[2] + z * hs];
  if (hasHair) {
    const p = new FieldPrim(C(0, 0.0, 0.01), 0.32 * hs, (x, y, z) => {
      const qx = (x - ho[0]) / hs, qy = (y - ho[1]) / hs, qz = (z - ho[2]) / hs;
      let d = hairField(style, seed, qx, qy, qz);
      if (hat !== 'none') d = smax(d, -(hatVolume(hat, qx, qy, qz) - 0.002), 0.004);
      // Under a raised hood, hair stays inside it or in the face opening.
      if (hood) d = smax(d, Math.min(hoodInner(qx, qy, qz) + 0.004, hoodOpening(qx, qy, qz)), 0.004);
      return d * hs;
    });
    p.k = 0;
    p.tag = 0;
    prims.push(p);
  }
  if (hasFacial) {
    const p = new FieldPrim(C(0, -0.09, -0.05), 0.16 * hs, (x, y, z) => {
      const qx = (x - ho[0]) / hs, qy = (y - ho[1]) / hs, qz = (z - ho[2]) / hs;
      const hd = headShape.eval(x, y, z) / hs;
      return facialField(fstyle, flen, seed, hd, qx, qy, qz) * hs;
    });
    p.k = 0.004;
    p.tag = 1;
    prims.push(p);
  }
  const shape = new Shape(prims);
  const lo = C(-0.16, -0.32, -0.16), hi = C(0.16, 0.2, 0.17);
  const h = (style === 'afro' || style === 'long' ? 0.0055 : 0.0045) * hs;
  const raw = polygonize({ min: lo, max: hi, h, shape, lipschitz: 2.5, project: 2 });
  const mesh = decimate(raw.positions, raw.normals, raw.indices, budget);

  const n = mesh.positions.length / 3;
  const colors = new Float32Array(n * 3);
  const hair = new Float32Array(n * 2);
  const follow = new Float32Array(n);
  const hc = hexToLinear(app.hair.color), fc = hexToLinear(app.facialHair.color);
  const pattern = style === 'curly' || style === 'afro' ? 1 : 0;
  for (let v = 0; v < n; v++) {
    const x = mesh.positions[v * 3], y = mesh.positions[v * 3 + 1], z = mesh.positions[v * 3 + 2];
    let facial = false;
    if (hasFacial && hasHair) {
      const dh = prims[0].d(x, y, z), df = prims[1].d(x, y, z);
      facial = df < dh;
    } else facial = hasFacial;
    const c = facial ? fc : hc;
    colors.set(c, v * 3);
    hair[v * 2] = facial ? 3 : pattern;
    const qy = (y - ho[1]) / hs;
    follow[v] = facial ? 0 : smooth(-0.13, -0.26, qy);
  }

  // Tubes for ponytails and braids.
  const tubes: TubeOut[] = [];
  if (style === 'ponytail') {
    const pts: V3[] = [[0, 0.02, 0.112], [0, -0.03, 0.13], [0, -0.09, 0.134], [0, -0.15, 0.122], [0, -0.2, 0.106]];
    tubes.push(tube(pts.map((p) => C(...p)), [0.016, 0.019, 0.017, 0.012, 0.004].map((r) => r * hs), 10, 28, 0));
  }
  if (style === 'braids') {
    const rng = createRng(seed);
    const count = 12;
    for (let i = 0; i < count; i++) {
      const az = (Math.PI * (0.58 + 0.42 * (i / (count - 1)))) * (i % 2 === 0 ? 1 : -1);
      const phi = az + (rng.next() - 0.5) * 0.08;
      const rootY = 0.02 - 0.06 * (Math.abs(phi) - 1.8) / 1.3 + (rng.next() - 0.5) * 0.01;
      const root = scalpPoint(phi, rootY, 0.006);
      const out: V3 = [root[0] * 1.08, root[1] - 0.03, (root[2] - 0.01) * 1.12 + 0.01];
      const len = 0.26 + rng.next() * 0.05;
      const sway = (rng.next() - 0.5) * 0.02;
      const pts: V3[] = [
        root,
        out,
        [out[0] * 1.05 + sway, -0.1, out[2] * 1.03 + 0.012],
        [out[0] * 1.08 + sway, -0.1 - len * 0.5, out[2] * 1.02 + 0.03],
        [out[0] * 1.1 + sway * 1.5, -0.08 - len, out[2] + 0.04],
      ];
      tubes.push(tube(pts.map((p) => C(...p)), [0.006, 0.0065, 0.0065, 0.006, 0.004].map((r) => r * hs), 7, 30, 2));
    }
  }

  // Merge.
  let total = n, tri = mesh.indices.length;
  for (const t of tubes) { total += t.positions.length / 3; tri += t.indices.length; }
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const allColors = new Float32Array(total * 3);
  const allHair = new Float32Array(total * 2);
  const allFollow = new Float32Array(total);
  const indices = new Uint32Array(tri);
  positions.set(mesh.positions); normals.set(mesh.normals); allColors.set(colors); allHair.set(hair); allFollow.set(follow);
  indices.set(mesh.indices);
  let vo = n, io = mesh.indices.length;
  for (const t of tubes) {
    const tn = t.positions.length / 3;
    positions.set(t.positions, vo * 3);
    normals.set(t.normals, vo * 3);
    for (let i = 0; i < tn; i++) {
      allColors.set(hc, (vo + i) * 3);
      allHair[(vo + i) * 2] = t.pattern;
      allHair[(vo + i) * 2 + 1] = t.along[i];
      const qy = (positions[(vo + i) * 3 + 1] - ho[1]) / hs;
      allFollow[vo + i] = style === 'ponytail' ? 0.25 * smooth(-0.08, -0.2, qy) : smooth(-0.1, -0.26, qy);
    }
    for (let i = 0; i < t.indices.length; i++) indices[io + i] = t.indices[i] + vo;
    vo += tn;
    io += t.indices.length;
  }
  return { positions, normals, indices, colors: allColors, hair: allHair, bodyFollow: allFollow };

  function scalpPoint(phi: number, yq: number, lift: number): V3 {
    // March out from inside the skull along the horizontal azimuth at height yq.
    const dx = Math.sin(phi), dz = -Math.cos(phi);
    let r = 0.02;
    for (let i = 0; i < 60; i++) {
      const d = scalp(dx * r, yq, 0.01 + dz * r);
      if (d > 0) break;
      r += 0.0025;
    }
    return [dx * (r + lift), yq, 0.01 + dz * (r + lift)];
  }
}

interface TubeOut {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  along: Float32Array;
  pattern: number;
}

/** A tube through points (Catmull-Rom), radius interpolated along it, capped at the end. */
function tube(pts: V3[], radii: number[], radial: number, segs: number, pattern: number): TubeOut {
  const P = (t: number): V3 => {
    const n = pts.length - 1;
    const f = Math.min(n - 1e-6, Math.max(0, t * n));
    const i = Math.floor(f), u = f - i;
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n, i + 2)];
    const out: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      out[k] = 0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u * u + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u * u * u);
    }
    return out;
  };
  const R = (t: number) => {
    const n = radii.length - 1;
    const f = Math.min(n - 1e-6, Math.max(0, t * n));
    const i = Math.floor(f), u = f - i;
    return radii[i] + (radii[i + 1] - radii[i]) * u;
  };
  const rows = segs + 1;
  const positions = new Float32Array((rows * radial + 1) * 3);
  const normals = new Float32Array((rows * radial + 1) * 3);
  const along = new Float32Array(rows * radial + 1);
  let prevN: V3 = [1, 0, 0];
  let length = 0;
  let last = P(0);
  for (let r = 0; r < rows; r++) {
    const t = r / segs;
    const p = P(t);
    length += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]);
    last = p;
    const a = P(Math.max(0, t - 0.01)), b = P(Math.min(1, t + 0.01));
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    // Parallel-transport a normal so the tube does not twist.
    const dp = prevN[0] * tx + prevN[1] * ty + prevN[2] * tz;
    let nx = prevN[0] - dp * tx, ny = prevN[1] - dp * ty, nz = prevN[2] - dp * tz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    prevN = [nx, ny, nz];
    const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
    const rad = R(t);
    for (let k = 0; k < radial; k++) {
      const ang = (k / radial) * Math.PI * 2;
      const c = Math.cos(ang), s = Math.sin(ang);
      const ox = nx * c + bx * s, oy = ny * c + by * s, oz = nz * c + bz * s;
      const i = r * radial + k;
      positions[i * 3] = p[0] + ox * rad;
      positions[i * 3 + 1] = p[1] + oy * rad;
      positions[i * 3 + 2] = p[2] + oz * rad;
      normals[i * 3] = ox; normals[i * 3 + 1] = oy; normals[i * 3 + 2] = oz;
      along[i] = length / (rad * 4 + 1e-4) * 0.5;
    }
  }
  const tip = rows * radial;
  const pe = P(1);
  positions.set(pe, tip * 3);
  const pb = P(0.98);
  const el = Math.hypot(pe[0] - pb[0], pe[1] - pb[1], pe[2] - pb[2]) || 1;
  normals.set([(pe[0] - pb[0]) / el, (pe[1] - pb[1]) / el, (pe[2] - pb[2]) / el], tip * 3);
  along[tip] = along[tip - 1];
  const idx: number[] = [];
  for (let r = 0; r < segs; r++) {
    for (let k = 0; k < radial; k++) {
      const a = r * radial + k, b = r * radial + ((k + 1) % radial);
      const c = (r + 1) * radial + k, d = (r + 1) * radial + ((k + 1) % radial);
      idx.push(a, b, c, b, d, c);
    }
  }
  for (let k = 0; k < radial; k++) {
    idx.push(segs * radial + k, segs * radial + ((k + 1) % radial), tip);
  }
  return { positions, normals, indices: new Uint32Array(idx), along, pattern };
}

export function hexToLinear(hex: string): [number, number, number] {
  const v = parseInt(hex.replace('#', ''), 16);
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [f((v >> 16) & 255), f((v >> 8) & 255), f(v & 255)];
}

