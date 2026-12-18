/**
 * Ground height before water. The path's height profile is carried outward by a smooth
 * inverse-distance blend, theme relief is added (quiet on the fairway, and zero along the
 * centerline so authored heights hold), then features, then the tees are leveled and the green
 * eased. Every term is smooth, so heightAt has no creases or seams.
 *
 * Authoring notes, plateaus: flat to `radius`, then falling over `edge` meters, with a rim that
 * wobbles up to min(0.35 × edge, 0.12 × radius). The wobble's slope is capped, so widening the edge
 * always softens the rim: neighbor steps on the 1 m grid stay under about 3.2 × height / edge. An
 * edge of at least 1.5 × height keeps them under 2.5 m, so one tall plateau can stand in for
 * stacked benches. Path heights are covered in path.ts.
 */
import { createRng, hashSeed } from '../core/rng';
import { createNoise2D, fbm2D } from '../core/noise';
import { smoothstep } from '../core/math';
import type { TerrainFeature, ThemeId, Vec2 } from '../core/types';
import { softClamp } from './geom';
import type { PathHit, PathModel } from './path';
import { buildPaving, type PavingModel } from './paving';

export interface Relief {
  /** Large shapes: hills, ravines, dunes, mesas, washes (m). Masked down near the fairway. */
  macro(x: number, z: number): number;
  /** Small bumps that also show on the fairway (m). */
  micro(x: number, z: number): number;
  /** 0..1, how far into the floor of a wash a point lies. Zero for themes without washes. */
  wash(x: number, z: number): number;
  /** Fine bumps that show off the fairway only (m), such as peat hags. */
  rough?(x: number, z: number): number;
}

export function makeRelief(theme: ThemeId, seed: number): Relief {
  const nz = (label: string) => createNoise2D(hashSeed(seed, 'relief', label));
  if (theme === 'forest') {
    const roll = nz('roll');
    const rav = nz('ravine');
    const warp = nz('warp');
    const depth = nz('depth');
    const bumps = nz('micro');
    const field = (x: number, z: number) => {
      // Domain warp makes the ravines wander instead of running straight.
      const wx = x + 16 * warp(x / 120, z / 120);
      const wz = z + 16 * warp(x / 120 + 31.7, z / 120 - 12.3);
      return fbm2D(rav, wx / 170, wz / 170, 2);
    };
    return {
      macro(x, z) {
        const r = 3.8 * fbm2D(roll, x / 95, z / 95, 3);
        const g = 1 - smoothstep(0, 16, channelDist(field, x, z));
        const d = 4 + 2 * depth(x / 230, z / 230);
        return r - d * g;
      },
      micro: (x, z) => 0.5 * fbm2D(bumps, x / 13, z / 13, 2),
      wash: () => 0,
    };
  }
  if (theme === 'links') {
    const dune = nz('dune');
    const field = nz('field');
    const swell = nz('swell');
    const hollow = nz('hollow');
    const hum = nz('hummock');
    const bumps = nz('micro');
    const a = createRng(hashSeed(seed, 'wind')).range(0, Math.PI);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    return {
      macro(x, z) {
        // Dune ridges lie loosely across the prevailing wind; hummocks break them up.
        const u = x * ca + z * sa;
        const v = -x * sa + z * ca;
        const n = fbm2D(dune, u / 70, v / 120, 3);
        const sabs = Math.sqrt(n * n + 0.012);
        const crest = (1 - sabs) * (1 - sabs) - 0.4;
        const amp = 0.6 + 0.4 * field(x / 200, z / 200);
        const hm = 1.0 * fbm2D(hum, x / 30, z / 30, 2);
        const sw = 1.8 * fbm2D(swell, x / 150, z / 150, 2);
        const ho = -2.5 * smoothstep(0.35, 0.8, hollow(x / 60, z / 60));
        return amp * (7 * crest + hm) + sw + ho;
      },
      micro: (x, z) => 0.3 * fbm2D(bumps, x / 15, z / 15, 2),
      wash: () => 0,
    };
  }
  if (theme === 'urban' || theme === 'savanna') {
    // Level lawns: one broad, gentle swell. Authored mounds and tilts carry all the shape.
    const swell = nz('swell');
    const roll = nz('roll');
    return {
      macro: (x, z) => 0.32 * swell(x / 120, z / 120) + 0.2 * roll(x / 65, z / 65),
      micro: () => 0,
      wash: () => 0,
    };
  }
  if (theme === 'highlands') {
    const ridge = nz('ridge');
    const knoll = nz('knoll');
    const field = nz('field');
    const hag = nz('hag');
    const bumps = nz('micro');
    const a = createRng(hashSeed(seed, 'grain')).range(0, Math.PI);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    return {
      macro(x, z) {
        // Broad ridges with a grain to them, as glaciers left the moor, and knolls and hollows on top.
        const u = x * ca + z * sa;
        const v = -x * sa + z * ca;
        const n = fbm2D(ridge, u / 170, v / 240, 2);
        const sabs = Math.sqrt(n * n + 0.02);
        const crest = (1 - sabs) * (1 - sabs) - 0.45;
        const k = 0.62 * knoll(x / 52, z / 52) + 0.38 * knoll(x / 31 + 17.3, z / 31 - 8.1);
        const amp = 0.75 + 0.25 * field(x / 220, z / 220);
        return 8.5 * crest + 2.8 * amp * k;
      },
      micro: (x, z) => 0.12 * bumps(x / 14, z / 14),
      wash: () => 0,
      rough: (x, z) => 0.2 * hag(x / 4.2, z / 4.2),
    };
  }
  if (theme !== 'desert') return unknownTheme(theme);
  const big = nz('big');
  const mid = nz('mid');
  const mesa = nz('mesa');
  const wash = nz('wash');
  const warp = nz('warp');
  const bumps = nz('micro');
  const step = createRng(hashSeed(seed, 'ledge')).range(3.2, 4.4);
  const washField = (x: number, z: number) => {
    const wx = x + 22 * warp(x / 90, z / 90);
    const wz = z + 22 * warp(x / 90 - 17.1, z / 90 + 5.3);
    return fbm2D(wash, wx / 210, wz / 210, 2);
  };
  return {
    macro(x, z) {
      const b = 14 * fbm2D(big, x / 260, z / 260, 4);
      // Ledges only in patches, with a slight tread slope so they read as rock benches, not stairs.
      const m = smoothstep(-0.15, 0.3, mesa(x / 150, z / 150));
      let h = b;
      if (m > 0) {
        const k = b / step;
        const f = Math.floor(k);
        const r = k - f;
        const t = step * (f + 0.15 * r + 0.85 * smoothstep(0.72, 0.95, r));
        h = b + (t - b) * m;
      }
      // Flat-bottomed washes about 8 m across with 7 m banks.
      const g = 1 - smoothstep(4, 11, channelDist(washField, x, z));
      return h + 2.2 * fbm2D(mid, x / 70, z / 70, 2) - 2.3 * g;
    },
    micro: (x, z) => 0.3 * fbm2D(bumps, x / 12, z / 12, 2),
    wash: (x, z) => 1 - smoothstep(2.5, 5, channelDist(washField, x, z)),
  };
}

function unknownTheme(theme: never): never {
  throw new Error(`no relief for theme ${String(theme)}`);
}

/**
 * Distance in meters to the zero line of a smooth field, estimated as |v| / |grad v|. Channels cut
 * along that line keep the same width however the field is stretched.
 */
function channelDist(field: (x: number, z: number) => number, x: number, z: number): number {
  const v = field(x, z);
  const e = 1.5;
  const gx = (field(x + e, z) - v) / e;
  const gz = (field(x, z + e) - v) / e;
  // A floor on the gradient keeps saddles on the zero line from blowing up.
  return Math.abs(v) / Math.max(Math.hypot(gx, gz), 0.004);
}

/* ───────────────────────────── Features ───────────────────────────── */

export type FeatureFn = (x: number, z: number) => number;

/** Plateau rim wobble wavelength (m), kept for wobbles up to PLATEAU_WOBBLE_MAX. */
const PLATEAU_WOBBLE_WL = 14;
/** Largest wobble (m) on the base wavelength; past it the wavelength stretches in proportion. */
const PLATEAU_WOBBLE_MAX = 2.4;

/** Sum of authored features. Tilts are zero at the pro tee. */
export function compileFeatures(features: TerrainFeature[], tee: { x: number; z: number }, seed: number): FeatureFn {
  const edgeNoise = createNoise2D(hashSeed(seed, 'plateau'));
  const fns: FeatureFn[] = features.map((f) => {
    switch (f.kind) {
      case 'mound': {
        const r2 = f.radius * f.radius;
        return (x, z) => {
          const d2 = (x - f.x) * (x - f.x) + (z - f.z) * (z - f.z);
          if (d2 >= r2) return 0;
          const t = 1 - d2 / r2;
          return f.height * t * t;
        };
      }
      case 'ridge': {
        const hw = Math.max(0.5, f.width / 2);
        const ex = f.x2 - f.x1;
        const ez = f.z2 - f.z1;
        const len2 = ex * ex + ez * ez;
        return (x, z) => {
          let t = len2 > 0 ? ((x - f.x1) * ex + (z - f.z1) * ez) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = x - (f.x1 + ex * t);
          const dz = z - (f.z1 + ez * t);
          const d2 = (dx * dx + dz * dz) / (hw * hw);
          if (d2 >= 1) return 0;
          const k = 1 - d2;
          return f.height * k * k;
        };
      }
      case 'plateau': {
        const edge = Math.max(0.5, f.edge);
        const wob = Math.min(edge * 0.35, f.radius * 0.12);
        // The wobble's slope is wob / wavelength. Holding that ratio fixed means a wider edge
        // always softens the rim instead of the wobble growing with it.
        const wl = wob > PLATEAU_WOBBLE_MAX ? (PLATEAU_WOBBLE_WL * wob) / PLATEAU_WOBBLE_MAX : PLATEAU_WOBBLE_WL;
        return (x, z) => {
          const d = Math.hypot(x - f.x, z - f.z);
          if (d > f.radius + edge + wob) return 0;
          // A ragged rim so a mesa does not look turned on a lathe.
          const dd = d + wob * edgeNoise(x / wl, z / wl);
          return f.height * (1 - smoothstep(f.radius, f.radius + edge, dd));
        };
      }
      case 'tilt': {
        const sx = Math.sin(f.heading);
        const sz = -Math.cos(f.heading);
        return (x, z) => f.grade * ((x - tee.x) * sx + (z - tee.z) * sz);
      }
      case 'heightfield': {
        const ux = Math.cos(f.angle);
        const uz = Math.sin(f.angle);
        const { cols, rows, heights } = f;
        const sample = (x: number, z: number): number => {
          const dx = x - f.x;
          const dz = z - f.z;
          const c = Math.min(cols - 1, Math.max(0, (dx * ux + dz * uz) / f.cell));
          const r = Math.min(rows - 1, Math.max(0, (-dx * uz + dz * ux) / f.cell));
          const c0 = Math.min(cols - 2, Math.floor(c));
          const r0 = Math.min(rows - 2, Math.floor(r));
          const tc = c - c0;
          const tr = r - r0;
          const i = r0 * cols + c0;
          const a = heights[i] + (heights[i + 1] - heights[i]) * tc;
          const b = heights[i + cols] + (heights[i + cols + 1] - heights[i + cols]) * tc;
          return a + (b - a) * tr;
        };
        const base = sample(tee.x, tee.z);
        return (x, z) => sample(x, z) - base;
      }
    }
  });
  if (fns.length === 0) return () => 0;
  return (x, z) => {
    let h = 0;
    for (let i = 0; i < fns.length; i++) h += fns[i](x, z);
    return h;
  };
}

/* ───────────────────────────── Ground ───────────────────────────── */

export interface TeePad {
  x: number;
  z: number;
  heading: number;
  /** Height of the leveled pad. */
  target: number;
}

export interface GreenPlane {
  x: number;
  z: number;
  radius: number;
  target: number;
  gx: number;
  gz: number;
}

/** Half-sizes of a tee pad (m), and the leveled apron around it. */
export const TEE_HALF_W = 0.75;
export const TEE_HALF_L = 1.75;
const TEE_FLAT_M = 1.5;
const TEE_BLEND_M = 5;
/** Softening of the path blend (m²). Small keeps the centerline faithful. */
const BLEND_SOFT = 9;

export interface GroundSample {
  /** Ground height before water. */
  h: number;
  hit: PathHit;
}

export interface GroundModel {
  /** Height before tees, green, and water. `macro` may pass a precomputed relief.macro(x, z). */
  raw(x: number, z: number, out: GroundSample, macro?: number): GroundSample;
  /** Height with the tees leveled, before water and the green. */
  ground(x: number, z: number, out: GroundSample, macro?: number): GroundSample;
  /** Ease the green into `h`. `weight` below 1 lets a nearby bank win. */
  green(x: number, z: number, h: number, weight: number): number;
  features: FeatureFn;
  relief: Relief;
  /** Paved strips, or null when the hole has none. */
  paving: PavingModel | null;
  setTees(tees: TeePad[]): void;
  setGreen(g: GreenPlane | null): void;
}

export function buildGround(opts: {
  path: PathModel;
  relief: Relief;
  features: FeatureFn;
  roughness: number;
  fairwayRelief: number;
  /** Extra relief damping, 0..1, such as near water. */
  reliefMask?: (x: number, z: number) => number;
  paving?: { path: Vec2[]; width: number }[];
}): GroundModel {
  const { path, relief, features } = opts;
  const rough = Math.max(0, opts.roughness);
  const fq = opts.fairwayRelief;

  // Blend samples: every other path sample plus straight runs past both ends, so the profile does
  // not lean toward the middle of the hole near the tee and basket.
  const bx: number[] = [];
  const bz: number[] = [];
  const by: number[] = [];
  const bb: number[] = [];
  const brx: number[] = [];
  const brz: number[] = [];
  const blim: number[] = [];
  /** Path sample nearest each blend sample, to seed the centerline search. */
  const bpi: number[] = [];
  const push = (x: number, z: number, y: number, bank: number, tx: number, tz: number, w: number, pi: number) => {
    bx.push(x); bz.push(z); by.push(y); bb.push(bank); brx.push(-tz); brz.push(tx); blim.push(w + 15); bpi.push(pi);
  };
  const n = path.n;
  for (let k = 9; k >= 1; k--) {
    const d = k * 7;
    push(path.x[0] - path.tx[0] * d, path.z[0] - path.tz[0] * d, path.y[0], 0, path.tx[0], path.tz[0], path.w[0], 0);
  }
  for (let i = 0; i < n; i += 2) push(path.x[i], path.z[i], path.y[i], path.bank[i], path.tx[i], path.tz[i], path.w[i], i);
  if ((n - 1) % 2 !== 0) {
    const i = n - 1;
    push(path.x[i], path.z[i], path.y[i], path.bank[i], path.tx[i], path.tz[i], path.w[i], i);
  }
  for (let k = 1; k <= 9; k++) {
    const d = k * 7;
    const i = n - 1;
    push(path.x[i] + path.tx[i] * d, path.z[i] + path.tz[i] * d, path.y[i], 0, path.tx[i], path.tz[i], path.w[i], i);
  }
  const BPI = Int32Array.from(bpi);
  const m = bx.length;
  const BX = Float64Array.from(bx), BZ = Float64Array.from(bz), BY = Float64Array.from(by), BB = Float64Array.from(bb);
  const BRX = Float64Array.from(brx), BRZ = Float64Array.from(brz), BL = Float64Array.from(blim);
  // Relief along the centerline, so it can be subtracted there and authored heights hold.
  const BR = new Float64Array(m);
  for (let i = 0; i < m; i++) BR[i] = relief.macro(BX[i], BZ[i]) * rough;

  let tees: TeePad[] = [];
  let green: GreenPlane | null = null;

  const raw = (x: number, z: number, out: GroundSample, macro?: number): GroundSample => {
    let sw = 0, sy = 0, sb = 0, sr = 0;
    let near = Infinity;
    let ni = 0;
    for (let i = 0; i < m; i++) {
      const dx = x - BX[i];
      const dz = z - BZ[i];
      const d2 = dx * dx + dz * dz;
      if (d2 < near) { near = d2; ni = i; }
      let w = 1 / (d2 + BLEND_SOFT);
      w *= w;
      sw += w;
      sy += w * BY[i];
      sr += w * BR[i];
      const b = BB[i];
      if (b !== 0) sb += w * b * softClamp(dx * BRX[i] + dz * BRZ[i], BL[i]);
    }
    const Y = sy / sw;
    const B = sb / sw;
    const Rp = sr / sw;
    const hit = path.infoNear(x, z, BPI[ni], out.hit);
    const d = hit.dist;
    const hw = hit.halfWidth;
    let mask = fq + (1 - fq) * smoothstep(0.5 * hw, hw + 35, d);
    if (opts.reliefMask) mask = Math.min(mask, opts.reliefMask(x, z));
    const mmask = 0.3 + 0.7 * smoothstep(0.5 * hw, hw + 12, d);
    const R = (macro ?? relief.macro(x, z)) * rough;
    const mu = relief.micro(x, z) * rough;
    out.h = Y + B + mask * (R - Rp) + mmask * mu + features(x, z);
    if (relief.rough && d > hw) out.h += relief.rough(x, z) * rough * smoothstep(hw, hw + 6, d);
    return out;
  };

  // A strip's level comes from the ground before it was paved.
  const levelSample: GroundSample = { h: 0, hit: { along: 0, offset: 0, halfWidth: 0, dist: 0 } };
  const pave = opts.paving?.length ? buildPaving(opts.paving, (x, z) => raw(x, z, levelSample).h) : null;

  const ground = (x: number, z: number, out: GroundSample, macro?: number): GroundSample => {
    raw(x, z, out, macro);
    let h = out.h;
    if (pave) h = pave.ease(x, z, h);
    for (let i = 0; i < tees.length; i++) {
      const t = tees[i];
      const dx = x - t.x;
      const dz = z - t.z;
      if (dx * dx + dz * dz > 100) continue;
      const sx = Math.sin(t.heading);
      const sz = -Math.cos(t.heading);
      const a = Math.abs(dx * sx + dz * sz) - TEE_HALF_L;
      const c = Math.abs(-dx * sz + dz * sx) - TEE_HALF_W;
      const e = Math.hypot(Math.max(a, 0), Math.max(c, 0)) + Math.min(Math.max(a, c), 0);
      const wt = 1 - smoothstep(TEE_FLAT_M, TEE_BLEND_M, e);
      if (wt > 0) h += (t.target - h) * wt;
    }
    out.h = h;
    return out;
  };

  const easeGreen = (x: number, z: number, h: number, weight: number): number => {
    if (!green || weight <= 0) return h;
    const dx = x - green.x;
    const dz = z - green.z;
    const r = Math.hypot(dx, dz);
    const wt = (1 - smoothstep(0.8 * green.radius, green.radius + 6, r)) * weight;
    return wt > 0 ? h + (green.target + green.gx * dx + green.gz * dz - h) * wt : h;
  };

  return {
    raw,
    ground,
    green: easeGreen,
    features,
    relief,
    paving: pave,
    setTees(t) { tees = t; },
    setGreen(g) { green = g; },
  };
}

export function newGroundSample(): GroundSample {
  return { h: 0, hit: { along: 0, offset: 0, halfWidth: 0, dist: 0 } };
}
