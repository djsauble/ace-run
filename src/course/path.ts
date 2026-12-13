/**
 * The fairway centerline: a smooth spline through HoleDef.path, sampled every 2 m.
 *
 * Authoring notes, heights:
 * - PathPoint.y is the ground height before terrain features, relative to the pro tee. path[0].y
 *   defaults to 0. A missing y is interpolated by distance between known points.
 * - Features (mound, ridge, plateau, tilt) add on top of the profile everywhere, the centerline
 *   included. The ground at an authored point is y plus the features there, to within about 0.3 m
 *   of theme relief and bank; the validator warns past 0.75 m.
 * - The tees and the basket hold the rule exactly. The pro tee pad sits at path[0].y plus the
 *   features under it, and the basket at the last point's y plus the features under the basket.
 *   For a raised green, put a plateau under the basket and leave y at the approach height. (Water
 *   within greenRadius + 6 m of the basket bends the green toward its bank.)
 */
import type { HoleDef } from '../core/types';
import { newNearest, pchip, SegField, splineResample, type Nearest } from './geom';

export const PATH_STEP_M = 2;

export interface PathHit {
  /** Arc length of the nearest centerline point. */
  along: number;
  /** Perpendicular offset from the nearest segment's line. Right of travel is positive. */
  offset: number;
  halfWidth: number;
  /** Straight-line distance to the centerline (round caps at the tee and basket). */
  dist: number;
}

export interface PathModel {
  n: number;
  x: Float64Array;
  z: Float64Array;
  s: Float64Array;
  /** Authored height profile (before features and noise). */
  y: Float64Array;
  w: Float64Array;
  bank: Float64Array;
  /** Unit tangent. */
  tx: Float64Array;
  tz: Float64Array;
  length: number;
  /** Arc length at each control point. */
  knotS: number[];
  /** Height at each control point after filling the gaps. */
  knotY: number[];
  profileY(s: number): number;
  bankAt(s: number): number;
  halfWidthAt(s: number): number;
  /** Point on the centerline at arc length s. */
  pointAt(s: number): { x: number; z: number };
  info(x: number, z: number, out: PathHit): PathHit;
  /** Like info, but searches only the segments within a few samples of sample k. */
  infoNear(x: number, z: number, k: number, out: PathHit): PathHit;
}

export function buildPath(hole: HoleDef): PathModel {
  const pts = hole.path;
  const { line, knotS } = splineResample(pts.map((p) => ({ x: p.x, z: p.z })), PATH_STEP_M);
  const n = line.x.length;

  // Fill missing heights by arc length between known ones; hold the last known value past the end.
  const known: number[] = [];
  const ys: (number | undefined)[] = pts.map((p, i) => (i === 0 ? (p.y ?? 0) : p.y));
  ys.forEach((y, i) => { if (y !== undefined) known.push(i); });
  const knotY = ys.map((y, i) => {
    if (y !== undefined) return y;
    let a = -1;
    let b = -1;
    for (const k of known) {
      if (k < i) a = k;
      if (k > i && b < 0) b = k;
    }
    if (b < 0) return ys[a] as number;
    const t = (knotS[i] - knotS[a]) / Math.max(1e-6, knotS[b] - knotS[a]);
    return (ys[a] as number) + ((ys[b] as number) - (ys[a] as number)) * t;
  });
  const profileY = pchip(knotS, knotY);
  const bankAt = pchip(knotS, pts.map((p) => p.bank ?? 0));
  const halfWidthAt = pchip(knotS, pts.map((p) => Math.max(0.5, p.w)));

  const y = new Float64Array(n);
  const w = new Float64Array(n);
  const bank = new Float64Array(n);
  const tx = new Float64Array(n);
  const tz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    y[i] = profileY(line.s[i]);
    w[i] = halfWidthAt(line.s[i]);
    bank[i] = bankAt(line.s[i]);
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = line.x[b] - line.x[a];
    const dz = line.z[b] - line.z[a];
    const len = Math.hypot(dx, dz) || 1;
    tx[i] = dx / len;
    tz[i] = dz / len;
  }

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, line.x[i]); maxX = Math.max(maxX, line.x[i]);
    minZ = Math.min(minZ, line.z[i]); maxZ = Math.max(maxZ, line.z[i]);
  }
  const field = new SegField({ x: line.x, z: line.z }, false, { minX: minX - 220, maxX: maxX + 220, minZ: minZ - 220, maxZ: maxZ + 220 }, 8);
  const near: Nearest = newNearest();

  const info = (px: number, pz: number, out: PathHit): PathHit => {
    field.nearest(px, pz, 1e6, near);
    const i = near.i;
    const ex = line.x[i + 1] - line.x[i];
    const ez = line.z[i + 1] - line.z[i];
    const len = Math.hypot(ex, ez) || 1;
    out.along = line.s[i] + near.t * (line.s[i + 1] - line.s[i]);
    out.offset = ((px - line.x[i]) * -ez + (pz - line.z[i]) * ex) / len;
    out.halfWidth = w[i] + (w[i + 1] - w[i]) * near.t;
    out.dist = near.d;
    return out;
  };

  const infoNear = (px: number, pz: number, k: number, out: PathHit): PathHit => {
    const s0 = Math.max(0, k - 4);
    const s1 = Math.min(n - 2, k + 4);
    let best = Infinity;
    let bi = s0;
    let bt = 0;
    for (let i = s0; i <= s1; i++) {
      const ax = line.x[i], az = line.z[i];
      const ex = line.x[i + 1] - ax, ez = line.z[i + 1] - az;
      const len2 = ex * ex + ez * ez;
      let t = len2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - (ax + ex * t);
      const dz = pz - (az + ez * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bi = i; bt = t; }
    }
    const ex = line.x[bi + 1] - line.x[bi];
    const ez = line.z[bi + 1] - line.z[bi];
    const len = Math.hypot(ex, ez) || 1;
    out.along = line.s[bi] + bt * (line.s[bi + 1] - line.s[bi]);
    out.offset = ((px - line.x[bi]) * -ez + (pz - line.z[bi]) * ex) / len;
    out.halfWidth = w[bi] + (w[bi + 1] - w[bi]) * bt;
    out.dist = Math.sqrt(best);
    return out;
  };

  const pointAt = (s: number) => {
    const t = Math.max(0, Math.min(line.length, s));
    let i = Math.min(n - 2, Math.max(0, Math.floor((t / line.length) * (n - 1))));
    while (i > 0 && line.s[i] > t) i--;
    while (i < n - 2 && line.s[i + 1] < t) i++;
    const span = line.s[i + 1] - line.s[i] || 1;
    const u = (t - line.s[i]) / span;
    return { x: line.x[i] + (line.x[i + 1] - line.x[i]) * u, z: line.z[i] + (line.z[i + 1] - line.z[i]) * u };
  };

  return {
    n, x: line.x, z: line.z, s: line.s, y, w, bank, tx, tz, length: line.length, knotS, knotY,
    profileY, bankAt, halfWidthAt, pointAt, info, infoNear,
  };
}
