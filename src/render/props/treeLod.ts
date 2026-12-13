/**
 * The tree system's sorting rules, apart from any GPU state so tests can run them in Node: which
 * display level a tree gets and how far it is through a cross-fade, which shadow cascades its
 * shadow can fall in, and whether a water mirror can show it.
 */
import type { Frustum, Sphere } from 'three';
import type { HoleWorld, TreeInstance, Vec3 } from '../../core/types';

/** Display level k + 1 starts at LOD_START[k] times the tier's full-detail range. */
export const LOD_START = [1, 2, 3];
/** A cross-fade runs from a boundary out this fraction farther. */
export const FADE_BAND = 0.1;
/** Young trees shorter than this (m) cover fewer pixels, so they leave full detail sooner, by up to LOD_SMALL_MAX times. */
const LOD_SMALL_M = 15;
const LOD_SMALL_MAX = 2;

/** How much farther than it is a tree counts when picking its level. */
export function lodScaleFor(t: Pick<TreeInstance, 'height' | 'archetype'>): number {
  // Shrubs are cheap at every level and too sparse to thin early.
  if (t.archetype === 'shrub') return 1;
  return Math.min(LOD_SMALL_MAX, Math.max(1, Math.sqrt(LOD_SMALL_M / Math.max(0.5, t.height))));
}

export interface LodPick {
  /** The finer of the two levels in a cross-fade, or the only one. */
  level: number;
  /** 0 is all `level`; toward 1 the next level takes over. */
  fade: number;
}

/** Level and cross-fade for a tree at distance `d` (already scaled) with full detail out to `r0`. */
export function pickLod(d: number, r0: number, levels: number, out: LodPick): LodPick {
  out.level = levels - 1;
  out.fade = 0;
  for (let k = 0; k < levels - 1; k++) {
    const b = r0 * LOD_START[k];
    if (d < b) {
      out.level = k;
      return out;
    }
    if (d < b * (1 + FADE_BAND)) {
      out.level = k;
      out.fade = (d - b) / (b * FADE_BAND);
      return out;
    }
  }
  return out;
}

/* ─────────────────────────────── Shadows ─────────────────────────────── */

export const MAX_CASCADES = 4;
/** Shadow geometry by cascade texel size (m): the near-shadow level up to the first, then display levels 1, 2, and 3. */
const TEXEL_STEPS = [0.045, 0.06, 0.22];
/** A caster must stand at least this many texels tall in a cascade to draw there: far shrubs only make a speck. */
const MIN_CASTER_TEXELS = 8;

export interface Cascades {
  count: number;
  /** View depths each cascade serves, its blend into the next included. */
  lo: Float64Array;
  hi: Float64Array;
  /** Geometry each cascade casts with: a display level, or `shadowLevel` for the near-shadow one. */
  level: Int32Array;
  /** Shadows shorter than this (m) cover too few of the cascade's texels to be worth drawing. */
  minHeight: Float64Array;
}

export function createCascades(): Cascades {
  return { count: 0, lo: new Float64Array(MAX_CASCADES), hi: new Float64Array(MAX_CASCADES), level: new Int32Array(MAX_CASCADES), minHeight: new Float64Array(MAX_CASCADES) };
}

export interface CascadeSetup {
  near: number;
  far: number;
  /** Vertical field of view (degrees) and aspect of the view camera. */
  fov: number;
  aspect: number;
  cascades: number;
  /** Shadow distance and texels per cascade side, from the tier. */
  distance: number;
  mapSize: number;
  /** CascadedSunShadow's split weight and blend fraction. */
  lambda: number;
  fade: number;
}

/** Splits as render-core's CascadedSunShadow makes them, and the geometry each cascade can afford. */
export function fitCascades(s: CascadeSetup, shadowLevel: number, out: Cascades): Cascades {
  const n = Math.max(1, Math.min(MAX_CASCADES, Math.round(s.cascades)));
  const near = s.near;
  const far = Math.max(near + 1e-3, Math.min(s.distance, s.far));
  const split = (i: number) => {
    if (i <= 0) return near;
    if (i >= n) return far;
    const a = i / n;
    return s.lambda * near * Math.pow(far / near, a) + (1 - s.lambda) * (near + (far - near) * a);
  };
  const tanH = Math.tan((s.fov * Math.PI) / 360);
  const tanW = tanH * s.aspect;
  out.count = n;
  for (let k = 0; k < n; k++) {
    const lo = k === 0 ? 0 : split(k) - s.fade * (split(k) - split(k - 1));
    const hi = split(k + 1);
    out.lo[k] = lo;
    out.hi[k] = hi;
    // Texel size from the slice's bounding sphere, as the cascade fits it.
    const r = 0.5 * Math.hypot(2 * hi * tanW, 2 * hi * tanH, hi - lo);
    const texel = (2 * r) / s.mapSize;
    let level = shadowLevel;
    for (let j = 0; j < TEXEL_STEPS.length; j++) if (texel > TEXEL_STEPS[j]) level = j + 1;
    out.level[k] = level;
    out.minHeight[k] = MIN_CASTER_TEXELS * texel;
  }
  return out;
}

/** Slack (m) around a shadow streak for ground that rises or falls under it. */
const STREAK_PAD = 2;

/**
 * A tree's shadow on flat ground at its base height `by`: a streak from under the crown's bottom
 * (a) out to the tip (e), with its view depths, and the crown's half-width `ext`.
 */
export interface Streak {
  ax: number;
  az: number;
  ex: number;
  ez: number;
  by: number;
  za: number;
  ze: number;
  ext: number;
}

/**
 * Does a cascade serving view depths [lo, hi] need this tree? Yes when the tree is in view at those
 * depths (`z` is its center's depth), or when the part of its shadow streak at those depths is in
 * view. `sphere` is scratch.
 */
export function castsInto(frustum: Frustum, sphere: Sphere, seen: boolean, z: number, st: Streak, lo: number, hi: number): boolean {
  if (seen && z + st.ext >= lo && z - st.ext <= hi) return true;
  const pad = st.ext + STREAK_PAD;
  let u0 = 0;
  let u1 = 1;
  const dz = st.ze - st.za;
  if (Math.abs(dz) > 1e-6) {
    const ua = (lo - pad - st.za) / dz;
    const ub = (hi + pad - st.za) / dz;
    u0 = Math.max(0, Math.min(ua, ub));
    u1 = Math.min(1, Math.max(ua, ub));
  } else if (st.za + pad < lo || st.za - pad > hi) {
    return false;
  }
  if (u0 > u1) return false;
  const um = (u0 + u1) * 0.5;
  sphere.center.set(st.ax + (st.ex - st.ax) * um, st.by, st.az + (st.ez - st.az) * um);
  sphere.radius = (u1 - u0) * 0.5 * Math.hypot(st.ex - st.ax, st.ez - st.az) + pad;
  return frustum.intersectsSphere(sphere);
}

/* ─────────────────────────────── Water ──────────────────────────────── */

/** What the tree system needs of a hole beyond its trees: the water, to know which trees a mirror can show. */
export type TreeWorld = Pick<HoleWorld, 'bounds' | 'water' | 'waterLevelAt'>;

export interface WaterMap {
  /** Pick the mirror plane for this camera, before asking `reflects`. */
  prepare(cam: Vec3): void;
  /** The mirror plane's height, or null when no mirror draws for this camera. */
  level(): number | null;
  /** Can the mirror show this tree (base height `by`, height `h`, crown radius `r`) to the camera? */
  reflects(cam: Vec3, x: number, by: number, z: number, h: number, r: number): boolean;
}

/** Without a world there is no water to mirror anything. */
export const NO_WATER: WaterMap = { prepare() {}, level: () => null, reflects: () => false };

const WATER_CELL = 3;
/** The water mirror reflects about the body nearest the camera within this range (m), as render-terrain does. */
const MIRROR_REACH = 400;

/**
 * Where the hole has water, on a coarse grid grown by a few cells. The planar mirror reflects about
 * one level, the nearest body's, and shows wherever there is water. A tree shows in it only where
 * the camera's view of its mirror image lands on water: the ray from the camera to the image
 * crosses the mirror plane between the reflected base and top.
 */
export function waterMap(world: TreeWorld): WaterMap {
  if (world.water.length === 0) return NO_WATER;
  const b = world.bounds;
  const cols = Math.max(1, Math.ceil((b.maxX - b.minX) / WATER_CELL));
  const rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / WATER_CELL));
  const wet = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (world.waterLevelAt(b.minX + (c + 0.5) * WATER_CELL, b.minZ + (r + 0.5) * WATER_CELL) > -Infinity) wet[r * cols + c] = 1;
    }
  }
  // Grow by two cells: crowns are wide, the surface ripples, and the grid is coarse.
  for (let pass = 0; pass < 2; pass++) {
    const src = wet.slice();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (src[i]) continue;
        if ((c > 0 && src[i - 1]) || (c < cols - 1 && src[i + 1]) || (r > 0 && src[i - cols]) || (r < rows - 1 && src[i + cols])) wet[i] = 1;
      }
    }
  }
  const sea = world.water.some((w) => w.kind === 'sea');
  const at = (x: number, z: number): boolean => {
    const c = Math.floor((x - b.minX) / WATER_CELL);
    const r = Math.floor((z - b.minZ) / WATER_CELL);
    // Past the bounds only the sea goes on.
    if (c < 0 || r < 0 || c >= cols || r >= rows) return sea;
    return wet[r * cols + c] === 1;
  };
  let level: number | null = null;
  return {
    level: () => level,
    prepare(cam) {
      level = null;
      let best = MIRROR_REACH;
      for (const body of world.water) {
        if (cam.y < body.level) continue;
        const step = Math.max(1, Math.floor(body.polygon.length / 64));
        let d = Infinity;
        for (let i = 0; i < body.polygon.length; i += step) d = Math.min(d, Math.hypot(body.polygon[i].x - cam.x, body.polygon[i].z - cam.z));
        if (d < best) {
          best = d;
          level = body.level;
        }
      }
    },
    reflects(cam, x, by, z, h, rad) {
      if (level === null || cam.y <= level) return false;
      const L = level;
      const top = by + h;
      if (top <= L) return false;
      // Where the rays to the reflected base and top cross the mirror plane; walk between them.
      const yb = Math.max(by, L + 0.01);
      const s0 = (cam.y - L) / (cam.y - (2 * L - yb));
      const s1 = (cam.y - L) / (cam.y - (2 * L - top));
      const x0 = cam.x + (x - cam.x) * s0;
      const z0 = cam.z + (z - cam.z) * s0;
      const x1 = cam.x + (x - cam.x) * s1;
      const z1 = cam.z + (z - cam.z) * s1;
      const steps = Math.min(64, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / WATER_CELL) + 1);
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const wx = x0 + (x1 - x0) * t;
        const wz = z0 + (z1 - z0) * t;
        if (at(wx, wz)) return true;
        // The crown is wide: try its sides too, shrunk onto the plane as its middle is.
        const rs = rad * (s0 + (s1 - s0) * t);
        if (rs > WATER_CELL && (at(wx + rs, wz) || at(wx - rs, wz) || at(wx, wz + rs) || at(wx, wz - rs))) return true;
      }
      return false;
    },
  };
}
