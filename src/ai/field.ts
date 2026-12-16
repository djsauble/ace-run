/**
 * What the caddie knows about a hole before it throws anything: expected strokes from a spot,
 * whether a line is clear of trunks, canopies, and walls, and where the next clear look is. Cached
 * per HoleWorld, and always computed at cell centers, so a cache never changes an answer.
 */
import { CIRCLE2_M } from '../core/constants';
import { clamp, dist2D } from '../core/math';
import type { HoleWorld, TreeInstance, WallBox } from '../core/types';
import { SPECIES } from '../course/species';
import { TUNING } from '../tuning';
import { type Clip, clipBox, hasWalls, isPillar, loftY, type Pass, passBox } from './walls';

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
  /** The hole has walls. */
  walled: boolean;
  /** Inside circle 2 on a hole with walls: extra effective distance per meter cell, as `extra`. */
  nearExtra: Map<number, number>;
  /** The same for wall boxes, by WallBox.id. */
  wallStamp: Uint32Array;
  wallStampN: number;
  walls: WallBox[];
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
  let maxWall = 0;
  for (const b of world.walls ?? []) maxWall = Math.max(maxWall, b.id);
  info = {
    world,
    length: along.length ? along[along.length - 1] : 0,
    along,
    maxCanopy,
    extra: new Map(),
    stamp: new Uint32Array(maxId + 1),
    stampN: 0,
    trees: [],
    walled: hasWalls(world),
    nearExtra: new Map(),
    wallStamp: new Uint32Array(maxWall + 1),
    wallStampN: 0,
    walls: [],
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

/**
 * Expected strokes from a ground spot, counting the detour when the basket is out of sight. Inside
 * circle 2 only a wall hides it: a putt goes round a trunk, not through a wall.
 */
export function expectedStrokes(info: FieldInfo, x: number, z: number): number {
  const b = info.world.basket;
  const d = dist2D(x, z, b.x, b.z);
  if (d <= CIRCLE2_M) return info.walled ? strokesAt(d + nearExtraDistance(info, x, z)) : strokesAt(d);
  return strokesAt(d + extraDistance(info, x, z));
}

/**
 * extraDistance inside circle 2 on a hole with walls, where only a run of wall in the way counts:
 * a putt goes round a post or a standing stone as it goes round a trunk. Meter cells.
 */
export function nearExtraDistance(info: FieldInfo, x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const key = ix * 100003 + iz;
  const hit = info.nearExtra.get(key);
  if (hit !== undefined) return hit;
  const cx = ix + 0.5;
  const cz = iz + 0.5;
  const w = info.world;
  const b = w.basket;
  const len = dist2D(cx, cz, b.x, b.z);
  const cy = w.heightAt(cx, cz);
  let v = 0;
  if (len >= 1 && wallInWay(info, cx, cy, cz, (b.x - cx) / len, (b.z - cz) / len, len, b.y, clamp(0.06 * len, 1, 9), true) === 2) v = computeExtra(info, cx, cz);
  info.nearExtra.set(key, v);
  return v;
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

/** A fresh stamp for de-duplicating wall boxes found by overlapping queries. */
export function wallStamp(info: FieldInfo): number {
  const s = ++info.wallStampN;
  if (s === 0xffffffff) {
    info.wallStamp.fill(0);
    info.wallStampN = 1;
    return 1;
  }
  return s;
}

const clip: Clip = { s0: 0, s1: 0 };
const pass: Pass = { gap: 0, a: 0, side: 0 };
const footWalls: WallBox[] = [];

/**
 * Strokes a spot costs beyond expectedStrokes for standing at the foot of a run of wall on its way
 * to the basket, too close for any throw to rise over it: the next throw goes back or round. The
 * look cells are too coarse to see a wall a meter or two away, so this checks the spot itself.
 */
export function wallFootLoss(info: FieldInfo, x: number, z: number): number {
  if (!info.walled) return 0;
  const w = info.world;
  const t = TUNING.caddie;
  const B = w.basket;
  const len = dist2D(x, z, B.x, B.z);
  if (len < 1) return 0;
  const ux = (B.x - x) / len, uz = (B.z - z) / len;
  const reach = Math.min(len, t.wallFootM);
  const y = w.heightAt(x, z);
  const rise = Math.tan((t.wallLoftRiseDeg * Math.PI) / 180);
  w.wallsNear(x + (ux * reach) / 2, z + (uz * reach) / 2, reach / 2 + 1, footWalls);
  let loss = 0;
  for (let i = 0; i < footWalls.length; i++) {
    const b = footWalls[i];
    // A lintel lets a throw under; a post or a standing stone is gone round as a trunk is.
    if (b.bottom > 0.3 || b.kind === 'post' || isPillar(w, b)) continue;
    if (clipBox(b, x, z, ux, uz, reach, t.rimM, clip) && y + 1 + clip.s0 * rise < b.y + b.top + t.wallLookClearM) {
      loss = t.wallFootLoss;
      break;
    }
  }
  footWalls.length = 0;
  return loss;
}

/** Height of the typical arc `s` m along its `len` m, from a meter over the lie to a meter over the end. */
function arcY(s: number, len: number, ay: number, by: number, apex: number): number {
  const u = clamp(s / len, 0, 1);
  return ay + 1 + (by - ay) * u + 4 * apex * u * (1 - u);
}

/**
 * Whether a wall stands in the way of the typical arc from a to b: the arc meets a box with less
 * than wallLookClearM to spare over its top or under its bottom, or passes beside one closer than
 * a trunk allows. The arc ends a meter over b, at the chains, so a wall short of the basket counts
 * as it would for a throw. 0 clear, 1 clear only on a lofted throw (walls.ts loftY), 2 in the way.
 */
function wallInWay(
  info: FieldInfo, ax: number, ay: number, az: number, ux: number, uz: number, len: number, by: number, apex: number, runsOnly = false,
): 0 | 1 | 2 {
  const w = info.world;
  const t = TUNING.caddie;
  const clear = t.wallLookClearM;
  const stamp = wallStamp(info);
  const near = info.walls;
  const stepM = 6;
  let lofted: 0 | 1 = 0;
  for (let s = 0; s <= len + stepM / 2; s += stepM) {
    const qs = Math.min(s, len);
    w.wallsNear(ax + ux * qs, az + uz * qs, stepM / 2 + t.trunkClearanceM + 0.5, near);
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      if (info.wallStamp[b.id] === stamp) continue;
      info.wallStamp[b.id] = stamp;
      if (runsOnly && isPillar(w, b)) continue;
      const lo = b.y + b.bottom - clear;
      const hi = b.y + b.top + clear;
      if (clipBox(b, ax, az, ux, uz, len, t.rimM, clip)) {
        const y0 = arcY(clip.s0, len, ay, by, apex), y1 = arcY(clip.s1, len, ay, by, apex);
        const yMin = Math.min(y0, y1);
        const yMax = Math.max(y0, y1, arcY((clip.s0 + clip.s1) / 2, len, ay, by, apex));
        if (yMin < hi && (b.bottom <= 0 || yMax > lo)) {
          // A lofted throw may still clear a wall standing on the ground.
          if (b.bottom <= 0 && Math.min(loftY(ay, clip.s0, len, by + 1), loftY(ay, clip.s1, len, by + 1)) >= hi) {
            lofted = 1;
            continue;
          }
          near.length = 0;
          return 2;
        }
        continue;
      }
      passBox(b, ax, az, ux, uz, len, pass);
      // Nearest right at the lie: the line leaves a wall the lie stands beside.
      if (pass.a < 0.05) continue;
      const y = arcY(pass.a, len, ay, by, apex);
      if (y >= hi || (b.bottom > 0 && y <= lo)) continue;
      // As beside a trunk: less room is needed right at the lie and at the landing.
      const ends = Math.min(pass.a, len - pass.a);
      const room = t.rimM + 0.3 + (t.trunkClearanceM - 0.3) * clamp(ends / 15, 0, 1);
      if (pass.gap >= room) continue;
      if (b.bottom <= 0 && loftY(ay, pass.a, len, by + 1) >= hi) {
        lofted = 1;
        continue;
      }
      near.length = 0;
      return 2;
    }
  }
  near.length = 0;
  return lofted;
}

/** wallInWay for the typical arc between two ground points: 0 clear, 1 only lofted, 2 in the way. */
export function wallLook(info: FieldInfo, ax: number, ay: number, az: number, bx: number, by: number, bz: number): 0 | 1 | 2 {
  if (!info.walled) return 0;
  const len = dist2D(ax, az, bx, bz);
  if (len < 1) return 0;
  return wallInWay(info, ax, ay, az, (bx - ax) / len, (bz - az) / len, len, by, clamp(0.06 * len, 1, 9));
}

/**
 * How blocked a throw from a to b would be, 0 clear .. 1 a trunk or a wall in the way. Canopies
 * count by branch-strike chance along a typical flight arc between the two ground points.
 */
export function lineBlock(info: FieldInfo, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const w = info.world;
  const walled = hasWalls(w);
  if (w.trees.length === 0 && !walled) return 0;
  const len = dist2D(ax, az, bx, bz);
  if (len < 1) return 0;
  const t = TUNING.caddie;
  const ux = (bx - ax) / len;
  const uz = (bz - az) / len;
  const apex = clamp(0.06 * len, 1, 9);
  if (walled && wallInWay(info, ax, ay, az, ux, uz, len, by, apex) === 2) return 1;
  if (w.trees.length === 0) return 0;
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
