/**
 * What the caddie knows about a hole before it throws anything: expected strokes from a spot,
 * whether a line is clear of trunks and canopies, and where the next clear look is. Cached per
 * HoleWorld, and always computed at cell centers, so a cache never changes an answer.
 */
import { CIRCLE2_M } from '../core/constants';
import { clamp, dist2D } from '../core/math';
import type { HoleWorld, TreeInstance } from '../core/types';
import { SPECIES } from '../course/species';
import { TUNING } from '../tuning';

export interface FieldInfo {
  world: HoleWorld;
  /** Path length tee to basket, and the distance along it of each path sample. */
  length: number;
  along: Float64Array;
  maxCanopy: number;
  /** Extra effective distance (m) per look cell, NaN until computed. */
  extra: Map<number, number>;
  /** Per-tree visit stamps for de-duplicating trees found by overlapping queries. */
  stamp: Uint32Array;
  stampN: number;
  trees: TreeInstance[];
}

const infos = new WeakMap<HoleWorld, FieldInfo>();

export function fieldInfo(world: HoleWorld): FieldInfo {
  let info = infos.get(world);
  if (info) return info;
  const along = new Float64Array(world.path.length);
  for (let i = 1; i < world.path.length; i++) {
    const a = world.path[i - 1];
    const b = world.path[i];
    along[i] = along[i - 1] + Math.hypot(b.x - a.x, b.z - a.z);
  }
  let maxCanopy = 0;
  let maxId = 0;
  for (const t of world.trees) {
    maxCanopy = Math.max(maxCanopy, t.canopyRadius, t.trunkRadius);
    maxId = Math.max(maxId, t.id);
  }
  info = {
    world,
    length: along.length ? along[along.length - 1] : 0,
    along,
    maxCanopy,
    extra: new Map(),
    stamp: new Uint32Array(maxId + 1),
    stampN: 0,
    trees: [],
  };
  infos.set(world, info);
  return info;
}

/** Expected strokes to hole out from a table of distances. */
export function strokesAt(d: number): number {
  const rows = TUNING.caddie.strokes;
  if (d <= rows[0][0]) return rows[0][1];
  for (let i = 1; i < rows.length; i++) {
    if (d <= rows[i][0]) {
      const [d0, s0] = rows[i - 1];
      const [d1, s1] = rows[i];
      return s0 + ((s1 - s0) * (d - d0)) / (d1 - d0);
    }
  }
  const [dl, sl] = rows[rows.length - 1];
  return sl + (d - dl) * TUNING.caddie.strokesPerMBeyond;
}

/** Expected strokes from a ground spot, counting the detour when the basket is out of sight. */
export function expectedStrokes(info: FieldInfo, x: number, z: number): number {
  const b = info.world.basket;
  const d = dist2D(x, z, b.x, b.z);
  if (d <= CIRCLE2_M) return strokesAt(d);
  return strokesAt(d + extraDistance(info, x, z));
}

/**
 * Effective distance added by having no clear look at the basket: the walk to the farthest path
 * point that is in sight, then along the path. Cached per look cell.
 */
export function extraDistance(info: FieldInfo, x: number, z: number): number {
  const cell = TUNING.caddie.lookCellM;
  const ix = Math.floor(x / cell);
  const iz = Math.floor(z / cell);
  const key = ix * 100003 + iz;
  const hit = info.extra.get(key);
  if (hit !== undefined) return hit;
  const cx = (ix + 0.5) * cell;
  const cz = (iz + 0.5) * cell;
  const v = computeExtra(info, cx, cz);
  info.extra.set(key, v);
  return v;
}

function computeExtra(info: FieldInfo, x: number, z: number): number {
  const w = info.world;
  const t = TUNING.caddie;
  const b = w.basket;
  const y = w.heightAt(x, z);
  const d = dist2D(x, z, b.x, b.z);
  if (lineBlock(info, x, y, z, b.x, b.y, b.z) < t.canopyClear) return 0;
  // Walk forward along the path from here while the path stays in sight.
  const pi = w.pathInfo(x, z);
  const n = w.path.length;
  let k = firstIndexAfter(info, pi.along + 6);
  let best = -1;
  const step = Math.max(1, Math.round(10 / Math.max(0.5, info.length / Math.max(1, n - 1))));
  for (; k < n; k += step) {
    const p = w.path[k];
    if (lineBlock(info, x, y, z, p.x, p.y, p.z) < t.canopyClear) best = k;
    else if (best >= 0) break;
  }
  if (best >= 0) {
    const p = w.path[best];
    return Math.max(0, dist2D(x, z, p.x, p.z) + (info.length - info.along[best]) - d);
  }
  const off = Math.max(0, Math.abs(pi.offset) - pi.halfWidth);
  return Math.max(0, info.length - pi.along + off + t.jailedM - d);
}

/** Index of the first path sample at or past `along`. */
export function firstIndexAfter(info: FieldInfo, along: number): number {
  const a = info.along;
  let lo = 0, hi = a.length - 1;
  if (along <= 0) return 0;
  if (along >= a[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < along) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Canopy radius of a tree at world height y, or 0 outside its crown. */
export function canopyRadiusAt(t: TreeInstance, y: number): number {
  if (t.canopyRadius <= 0) return 0;
  const lo = t.y + t.canopyBottom;
  const hi = t.y + t.height;
  if (y < lo || y > hi || hi <= lo) return 0;
  if (t.archetype === 'conifer') return (t.canopyRadius * (hi - y)) / (hi - lo);
  const c = (lo + hi) / 2;
  const h = (hi - lo) / 2;
  const u = (y - c) / h;
  return t.canopyRadius * Math.sqrt(Math.max(0, 1 - u * u));
}

export function branchiness(t: TreeInstance): number {
  return SPECIES[t.species]?.branchiness ?? 0.3;
}

/**
 * How blocked a throw from a to b would be, 0 clear .. 1 a trunk in the way. Canopies count by
 * branch-strike chance along a typical flight arc between the two ground points.
 */
export function lineBlock(info: FieldInfo, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const w = info.world;
  if (w.trees.length === 0) return 0;
  const len = dist2D(ax, az, bx, bz);
  if (len < 1) return 0;
  const t = TUNING.caddie;
  const ux = (bx - ax) / len;
  const uz = (bz - az) / len;
  const apex = clamp(0.06 * len, 1, 9);
  const stamp = ++info.stampN;
  if (stamp === 0xffffffff) {
    info.stamp.fill(0);
    info.stampN = 1;
  }
  const near = info.trees;
  const stepM = 6;
  const radius = stepM / 2 + info.maxCanopy + t.trunkClearanceM;
  let strike = 0;
  for (let s = 0; s <= len + stepM / 2; s += stepM) {
    const qs = Math.min(s, len);
    w.treesNear(ax + ux * qs, az + uz * qs, radius, near);
    for (let i = 0; i < near.length; i++) {
      const tr = near[i];
      if (info.stamp[tr.id] === stamp) continue;
      info.stamp[tr.id] = stamp;
      const dx = tr.x - ax;
      const dz = tr.z - az;
      const along = dx * ux + dz * uz;
      if (along < -0.5 || along > len + 0.5) continue;
      const perp = Math.abs(dx * uz - dz * ux);
      // Room beside a trunk matters less right at the lie and at the landing.
      const ends = Math.min(along, len - along);
      const clear = 0.3 + (t.trunkClearanceM - 0.3) * clamp(ends / 15, 0, 1);
      if (tr.archetype !== 'shrub' && perp < tr.trunkRadius + clear) {
        near.length = 0;
        return 1;
      }
      if (tr.canopyRadius <= 0) continue;
      const u = clamp(along / len, 0, 1);
      const fy = ay + 1 + (by - ay - 1) * u + 4 * apex * u * (1 - u);
      const r = canopyRadiusAt(tr, fy);
      if (perp < r) strike += branchiness(tr) * 2 * Math.sqrt(r * r - perp * perp);
    }
  }
  near.length = 0;
  return 1 - Math.exp(-strike);
}
