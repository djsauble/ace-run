import { degToRad } from '../core/math';
import type { HoleWorld, MandoGate, RockInstance, ThrowResult, TreeInstance, Vec2, Vec3, WallBox } from '../core/types';
import { wallBoxDistance } from '../course/walls';
import { trunkRadiusAt } from '../physics/colliders';
import { TUNING } from '../tuning';
import type { ReliefTuning } from '../tuning/lie';

/** OB relief sits this far inside the line (DESIGN §9). */
export const OB_RELIEF_INSET_M = 1;

/** Free relief from an obstacle reaches at most this far from where the disc lies (m). */
export const RELIEF_MAX_M = TUNING.lie.relief.reachM;
/** A lie within this much of a trunk, rock, or wall, or inside a shrub's spread, is in the obstacle (m). */
export const RELIEF_TOUCH_M = TUNING.lie.relief.touchM;
/** A relief spot keeps this much air to every obstacle, so the release clears it (m). */
export const RELIEF_CLEAR_M = TUNING.lie.relief.clearM;
/** Widest shrub spread or trunk flare the search must find, beyond the hash's own trunk radius (m). */
const OBSTACLE_REACH_M = 3;

export type ReliefObstacle = 'shrub' | 'sage' | 'trunk' | 'rock' | 'wall';

/**
 * The best kind of spot relief found: room to stand and an open line ('playable'), room to stand
 * only ('standable'), or merely clear of the obstacle ('clear').
 */
export type ReliefTier = 'playable' | 'standable' | 'clear';

/** Free relief from an obstacle: where the disc lay, where the lie went, why, and how good the spot is. */
export interface ObstacleRelief {
  from: Vec3;
  to: Vec2;
  movedM: number;
  obstacle: ReliefObstacle;
  tier: ReliefTier;
}

const treeScratch: TreeInstance[] = [];
const rockScratch: RockInstance[] = [];
const wallScratch: WallBox[] = [];

/** Hand-built worlds may predate walls. */
export const hasWalls = (world: HoleWorld): boolean => (world.walls?.length ?? 0) > 0;

/**
 * A wall box crowds a golfer at (x, z) unless it is a lintel clear overhead: a box whose bottom
 * stands at least wallHeadroomM over the ground there.
 */
export function wallCrowds(world: HoleWorld, b: WallBox, x: number, z: number, headroom = TUNING.lie.relief.wallHeadroomM): boolean {
  return b.bottom <= 0 || b.y + b.bottom - world.heightAt(x, z) < headroom;
}

/**
 * The obstacle a lie is in or against, with `margin` of air around each: a shrub or sage whose
 * spread covers the lie, a trunk (at its flared base), a rock's footprint, or a wall box's
 * footprint (a lintel clear overhead aside). Null when clear.
 */
export function obstacleAt(world: HoleWorld, x: number, z: number, margin: number): ReliefObstacle | null {
  let found: ReliefObstacle | null = null;
  for (const t of world.treesNear(x, z, OBSTACLE_REACH_M + margin, treeScratch)) {
    const d = Math.hypot(x - t.x, z - t.z);
    if (t.archetype === 'shrub') {
      if (d < t.canopyRadius + margin) found = t.species === 'sage' ? 'sage' : 'shrub';
    } else if (d < trunkRadiusAt(t, 0) + margin) {
      found = 'trunk';
    }
    if (found) break;
  }
  treeScratch.length = 0;
  if (found) return found;
  for (const r of world.rocksNear(x, z, margin, rockScratch)) {
    if (Math.hypot(x - r.x, z - r.z) < r.radius + margin) {
      found = 'rock';
      break;
    }
  }
  rockScratch.length = 0;
  if (found || !hasWalls(world)) return found;
  for (const b of world.wallsNear(x, z, margin, wallScratch)) {
    if (wallBoxDistance(b, x, z) < margin && wallCrowds(world, b, x, z)) {
      found = 'wall';
      break;
    }
  }
  wallScratch.length = 0;
  return found;
}

// Spot grades, best first. Both playable grades report as 'playable'.
const BASKET = 0;
const FAIRWAY = 1;
const STANDABLE = 2;
const CLEAR = 3;
const TIERS: readonly ReliefTier[] = ['playable', 'playable', 'standable', 'clear'];
// What the search still needs to learn about a spot, so it skips checks that cannot change the answer.
const WANT_ALL = 0;
const WANT_PLAYABLE = 1;
const WANT_BASKET = 2;

/**
 * Free relief for a disc at rest in a shrub or sage, or hard against a trunk or rock (DESIGN §9).
 * The lie moves to the nearest spot within reach that is playable: no nearer the basket, in bounds,
 * dry, of the same hazard status, reached by a walk that crosses no OB, water, or hazard edge, clear
 * of every obstacle, with room to stand and an open line toward the basket or the fairway ahead.
 * A spot open toward the basket beats a nearer one open only toward the fairway when it is at most
 * basketLineExtraM farther. With no playable spot in reach it takes the nearest standable one, then
 * the nearest clear one. Rings run outward and each starts straight back from the basket, so the
 * search is deterministic and the line of play wins ties. Null when the lie is clear, or when nothing
 * clear is in reach. `cameFrom` sets "straight back" when the disc rests on the basket itself.
 */
export function obstacleRelief(world: HoleWorld, at: Vec3, cameFrom: Vec2 | null = null): ObstacleRelief | null {
  const t = TUNING.lie.relief;
  const obstacle = obstacleAt(world, at.x, at.z, t.touchM);
  if (!obstacle) return null;
  const b = world.basket;
  const d0 = Math.hypot(at.x - b.x, at.z - b.z);
  let a0: number;
  if (d0 > 1e-6) a0 = Math.atan2(at.z - b.z, at.x - b.x);
  else if (cameFrom && Math.hypot(cameFrom.x - at.x, cameFrom.z - at.z) > 1e-6) a0 = Math.atan2(cameFrom.z - at.z, cameFrom.x - at.x);
  else return null;

  const kind = world.obAt(at.x, at.z);
  const minCosSlope = Math.cos(degToRad(t.maxSlopeDeg));
  const rise = Math.tan(degToRad(t.lineRiseDeg));
  // The nearest fairway-only, standable, and clear spots so far, as ring index and angle; -1 for none.
  let fairRing = -1;
  let fairAng = 0;
  let standRing = -1;
  let standAng = 0;
  let clearRing = -1;
  let clearAng = 0;
  const rings = Math.round(t.reachM / t.ringStepM);
  const extraRings = Math.round(t.basketLineExtraM / t.ringStepM);
  let lastRing = rings;
  for (let i = 1; i <= lastRing; i++) {
    const r = i * t.ringStepM;
    const n = Math.max(t.ringMinPoints, Math.ceil((2 * Math.PI * r) / t.ringArcM));
    for (let k = 0; k < n; k++) {
      // 0, +1, -1, +2, -2, ...: fan out to both sides of straight back.
      const j = k === 0 ? 0 : k % 2 ? (k + 1) / 2 : -k / 2;
      const a = a0 + (j * 2 * Math.PI) / n;
      const x = at.x + Math.cos(a) * r;
      const z = at.z + Math.sin(a) * r;
      // Cheapest first: no nearer, clear, then the bounds and water lookups, which cost the most.
      if (Math.hypot(x - b.x, z - b.z) < d0 - 1e-6) continue;
      if (obstacleAt(world, x, z, t.clearM)) continue;
      if (!sameGround(world, x, z, kind)) continue;
      const want = fairRing >= 0 ? WANT_BASKET : standRing >= 0 ? WANT_PLAYABLE : WANT_ALL;
      const grade = spotTier(world, x, z, t, minCosSlope, rise, want);
      // A spot no better than one already found nearer cannot win.
      if (grade === CLEAR && (clearRing >= 0 || standRing >= 0 || fairRing >= 0)) continue;
      if (grade === STANDABLE && standRing >= 0) continue;
      if (!walkClear(world, at.x, at.z, x, z, kind, t.walkStepM)) continue;
      if (grade === BASKET) return result(at, x, z, r, obstacle, BASKET);
      if (grade === FAIRWAY) {
        if (extraRings <= 0) return result(at, x, z, r, obstacle, FAIRWAY);
        // Look a little farther for a spot open toward the basket before settling for this one.
        fairRing = i;
        fairAng = a;
        lastRing = Math.min(rings, i + extraRings);
      } else if (grade === STANDABLE) {
        standRing = i;
        standAng = a;
      } else {
        clearRing = i;
        clearAng = a;
      }
    }
  }
  if (fairRing >= 0) return ringResult(at, fairRing, fairAng, t.ringStepM, obstacle, FAIRWAY);
  if (standRing >= 0) return ringResult(at, standRing, standAng, t.ringStepM, obstacle, STANDABLE);
  if (clearRing >= 0) return ringResult(at, clearRing, clearAng, t.ringStepM, obstacle, CLEAR);
  return null;
}

function ringResult(at: Vec3, ring: number, ang: number, step: number, obstacle: ReliefObstacle, grade: number): ObstacleRelief {
  const r = ring * step;
  return result(at, at.x + Math.cos(ang) * r, at.z + Math.sin(ang) * r, r, obstacle, grade);
}

function result(at: Vec3, x: number, z: number, r: number, obstacle: ReliefObstacle, grade: number): ObstacleRelief {
  return { from: { x: at.x, y: at.y, z: at.z }, to: { x, z }, movedM: r, obstacle, tier: TIERS[grade] };
}

/**
 * The straight walk from the lie to a spot stays in bounds, dry, and on the same side of every
 * hazard edge, and crosses no wall: relief never carries a lie to the far side of one. A gateway,
 * or a doorway under a lintel with headroom, is open.
 */
function walkClear(world: HoleWorld, x0: number, z0: number, x1: number, z1: number, kind: number, step: number): boolean {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (hasWalls(world)) {
    const near = world.wallsNear((x0 + x1) / 2, (z0 + z1) / 2, len / 2 + 0.01, wallScratch);
    let crosses = false;
    for (let i = 0; i < near.length && !crosses; i++) {
      const b = near[i];
      // A walk starting on a footprint is getting off it, not crossing it.
      if (wallBoxDistance(b, x0, z0) <= 0 || !wallCrowds(world, b, b.x, b.z)) continue;
      crosses = segmentHitsBox(b, x0, z0, x1, z1);
    }
    wallScratch.length = 0;
    if (crosses) return false;
  }
  const steps = Math.max(1, Math.ceil(len / step));
  for (let s = 1; s <= steps; s++) {
    const u = s / steps;
    if (!sameGround(world, x0 + (x1 - x0) * u, z0 + (z1 - z0) * u, kind)) return false;
  }
  return true;
}

/** True when the segment touches a box's footprint. */
export function segmentHitsBox(b: WallBox, x0: number, z0: number, x1: number, z1: number): boolean {
  const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
  const ax = x0 - b.x, az = z0 - b.z;
  const dx = x1 - x0, dz = z1 - z0;
  // In the box's frame: along the run, then across it.
  const ua = ax * ux + az * uz, ud = dx * ux + dz * uz;
  const wa = -ax * uz + az * ux, wd = -dx * uz + dz * ux;
  const lo = slabClip(ua, ud, b.halfLength, 0, 1, true);
  const hi = slabClip(ua, ud, b.halfLength, 0, 1, false);
  if (lo > hi) return false;
  return slabClip(wa, wd, b.halfThickness, lo, hi, true) <= slabClip(wa, wd, b.halfThickness, lo, hi, false);
}

/** Clips [lo, hi] of a + t·d to |a + t·d| ≤ h; returns the new low end, or the high end when `low` is false. */
function slabClip(a: number, d: number, h: number, lo: number, hi: number, low: boolean): number {
  if (Math.abs(d) < 1e-12) {
    if (a < -h || a > h) return low ? 1 : 0;
    return low ? lo : hi;
  }
  const t0 = (-h - a) / d;
  const t1 = (h - a) / d;
  return low ? Math.max(lo, Math.min(t0, t1)) : Math.min(hi, Math.max(t0, t1));
}

/** In bounds, dry, and of hazard status `kind`. */
function sameGround(world: HoleWorld, x: number, z: number, kind: number): boolean {
  const o = world.obAt(x, z);
  return o !== 1 && o === kind && !wet(world, x, z);
}

const normalScratch: Vec3 = { x: 0, y: 1, z: 0 };
const aim: Vec2 = { x: 0, z: 0 };

/**
 * How good a clear spot is: BASKET when the line and stance toward the basket are good, FAIRWAY when
 * only those toward the fairway ahead are. `want` says what the caller can still use: past WANT_ALL a
 * spot that is not playable reports CLEAR without paying for stance checks, and at WANT_BASKET the
 * fairway is not checked at all.
 */
function spotTier(world: HoleWorld, x: number, z: number, t: ReliefTuning, minCosSlope: number, rise: number, want: number): number {
  if (world.normalAt(x, z, normalScratch).y < minCosSlope) return CLEAR;
  const b = world.basket;
  const db = Math.hypot(b.x - x, b.z - z);
  let bx = 0;
  let bz = 0;
  // -1 unknown, 0 no, 1 yes: the stance toward the basket, then toward the fairway ahead.
  let standB = -1;
  let standF = -1;
  if (db > 1e-6) {
    bx = (b.x - x) / db;
    bz = (b.z - z) / db;
    if (lineOpen(world, x, z, bx, bz, Math.max(t.lineStepM, Math.min(t.lineM, db)), t, rise)) {
      standB = stanceClear(world, x, z, bx, bz, t, minCosSlope) ? 1 : 0;
      if (standB === 1) return BASKET;
    }
  } else {
    standB = 0;
  }
  if (want === WANT_BASKET) return CLEAR;
  fairwayAhead(world, x, z, t.fairwayAheadM, aim);
  let fx = aim.x - x;
  let fz = aim.z - z;
  const len = Math.hypot(fx, fz);
  fx /= len || 1;
  fz /= len || 1;
  // The fairway ahead may be the basket, or on its bearing: then it is the same line.
  if (len <= 1e-6 || (db > 1e-6 && fx * bx + fz * bz >= 0.9999)) {
    standF = 0;
  } else if (lineOpen(world, x, z, fx, fz, t.lineM, t, rise)) {
    standF = stanceClear(world, x, z, fx, fz, t, minCosSlope) ? 1 : 0;
    if (standF === 1) return FAIRWAY;
  }
  if (want !== WANT_ALL) return CLEAR;
  if (standB < 0) standB = stanceClear(world, x, z, bx, bz, t, minCosSlope) ? 1 : 0;
  if (standB === 1) return STANDABLE;
  if (standF < 0) standF = stanceClear(world, x, z, fx, fz, t, minCosSlope) ? 1 : 0;
  return standF === 1 ? STANDABLE : CLEAR;
}

/**
 * Room to stand for a throw along (ux, uz): a circle behind the lie that touches no obstacle, sits
 * in bounds and dry, and is no steeper than the limit.
 */
function stanceClear(world: HoleWorld, x: number, z: number, ux: number, uz: number, t: ReliefTuning, minCosSlope: number): boolean {
  const cx = x - ux * t.stanceBackM;
  const cz = z - uz * t.stanceBackM;
  if (obstacleAt(world, cx, cz, t.stanceRadiusM)) return false;
  if (world.normalAt(cx, cz, normalScratch).y < minCosSlope) return false;
  if (isOut(world, cx, cz)) return false;
  for (let k = 0; k < t.stanceRimPoints; k++) {
    const a = (k * 2 * Math.PI) / t.stanceRimPoints;
    if (isOut(world, cx + Math.cos(a) * t.stanceRadiusM, cz + Math.sin(a) * t.stanceRadiusM)) return false;
  }
  return true;
}

const lineTrees: TreeInstance[] = [];
const lineRocks: RockInstance[] = [];
const lineWalls: WallBox[] = [];

/**
 * An open line along (ux, uz): a flight from lineStartM over the lie, rising at lineRiseDeg, that
 * meets no rising ground, trunk, low crown, shrub, rock, or wall in its first `len` meters, with
 * every obstacle's margin widened by lineSideM.
 */
function lineOpen(world: HoleWorld, x0: number, z0: number, ux: number, uz: number, len: number, t: ReliefTuning, rise: number): boolean {
  const y0 = world.heightAt(x0, z0) + t.lineStartM;
  const yTop = y0 + len * rise;
  // One hash query per line: keep only what the segment passes within reach of.
  const mx = x0 + (ux * len) / 2;
  const mz = z0 + (uz * len) / 2;
  const side = t.lineSideM;
  const widest = Math.max(OBSTACLE_REACH_M, maxCrownOf(world)) + Math.max(t.lineShrubM, t.lineTrunkM, t.lineCrownM) + side;
  lineTrees.length = 0;
  for (const tr of world.treesNear(mx, mz, len / 2 + widest, treeScratch)) {
    let reach: number;
    if (tr.archetype === 'shrub') reach = tr.canopyRadius + t.lineShrubM;
    else {
      reach = trunkRadiusAt(tr, 0) + t.lineTrunkM;
      // Only a crown that hangs below the line's top can block it.
      if (hasCrown(tr) && tr.y + tr.canopyBottom - t.lineCrownM < yTop) reach = Math.max(reach, tr.canopyRadius + t.lineCrownM);
    }
    if (segmentDist(tr.x, tr.z, x0, z0, ux, uz, len) < reach + side) lineTrees.push(tr);
  }
  treeScratch.length = 0;
  lineRocks.length = 0;
  for (const r of world.rocksNear(mx, mz, len / 2 + t.lineRockM + side, rockScratch)) {
    if (segmentDist(r.x, r.z, x0, z0, ux, uz, len) < r.radius + t.lineRockM + side) lineRocks.push(r);
  }
  rockScratch.length = 0;
  lineWalls.length = 0;
  if (hasWalls(world)) {
    for (const b of world.wallsNear(mx, mz, len / 2 + t.lineWallM + side, wallScratch)) lineWalls.push(b);
    wallScratch.length = 0;
  }

  // From the lie itself: a release inside a low crown is not an open line.
  for (let s = 0; s <= len + 1e-9; s += t.lineStepM) {
    const x = x0 + ux * s;
    const z = z0 + uz * s;
    const y = y0 + s * rise;
    if (world.heightAt(x, z) > y - t.lineGroundM) return false;
    for (let i = 0; i < lineTrees.length; i++) {
      const tr = lineTrees[i];
      const above = y - tr.y;
      if (above >= tr.height) continue;
      // The disc leaves the hand off to one side, so every obstacle sits that much nearer.
      const d = Math.max(0, Math.hypot(x - tr.x, z - tr.z) - side);
      if (tr.archetype === 'shrub') {
        if (d < tr.canopyRadius + t.lineShrubM) return false;
      } else if (d < trunkRadiusAt(tr, Math.max(0, above)) + t.lineTrunkM || inCrown(tr, d, above, t.lineCrownM)) {
        return false;
      }
    }
    for (let i = 0; i < lineRocks.length; i++) {
      const r = lineRocks[i];
      const ra = r.radius + t.lineRockM;
      const rb = r.radius * r.squash + t.lineRockM;
      const h = Math.max(0, Math.hypot(x - r.x, z - r.z) - side);
      if ((h * h) / (ra * ra) + ((y - r.y) ** 2) / (rb * rb) < 1) return false;
    }
    // A wall box, by its bottom and top: the line may pass over a low wall or under a lintel.
    for (let i = 0; i < lineWalls.length; i++) {
      const b = lineWalls[i];
      if (y > b.y + b.top + t.lineWallM) continue;
      if (b.bottom > 0 && y < b.y + b.bottom - t.lineWallM) continue;
      if (wallBoxDistance(b, x, z) - side < t.lineWallM) return false;
    }
  }
  return true;
}

const hasCrown = (tr: TreeInstance) => tr.archetype !== 'snag' && tr.canopyRadius > 0;

/**
 * Inside a tree's crown grown by `m`, `above` m over its base and `d` m from its axis. The shapes
 * are the physics': a cone from canopyBottom to the top for conifers, an ellipsoid for broadleaves.
 */
function inCrown(tr: TreeInstance, d: number, above: number, m: number): boolean {
  if (!hasCrown(tr)) return false;
  const cb = tr.canopyBottom;
  if (above < cb - m || above > tr.height) return false;
  if (tr.archetype === 'conifer') {
    const frac = Math.min(1, (tr.height - above) / Math.max(1e-6, tr.height - cb));
    return d < tr.canopyRadius * frac + m;
  }
  const av = Math.max(1e-6, (tr.height - cb) / 2);
  const ey = (above - (cb + av)) / (av + m);
  const r = tr.canopyRadius + m;
  return (d * d) / (r * r) + ey * ey < 1;
}

/** Widest crown on a hole, so a line's one hash query reaches every crown it could pass through. */
const maxCrown = new WeakMap<HoleWorld, number>();

function maxCrownOf(world: HoleWorld): number {
  let m = maxCrown.get(world);
  if (m !== undefined) return m;
  m = 0;
  for (const tr of world.trees) if (tr.archetype !== 'shrub' && hasCrown(tr) && tr.canopyRadius > m) m = tr.canopyRadius;
  maxCrown.set(world, m);
  return m;
}

/** Distance from a point to the segment from (x0, z0) running `len` along the unit (ux, uz). */
function segmentDist(px: number, pz: number, x0: number, z0: number, ux: number, uz: number, len: number): number {
  let s = (px - x0) * ux + (pz - z0) * uz;
  s = s < 0 ? 0 : s > len ? len : s;
  return Math.hypot(px - (x0 + ux * s), pz - (z0 + uz * s));
}

/** Cumulative centerline length at each path sample, per world. */
const pathAlong = new WeakMap<HoleWorld, Float64Array>();

function alongOf(world: HoleWorld): Float64Array {
  let a = pathAlong.get(world);
  if (a) return a;
  const p = world.path;
  a = new Float64Array(p.length);
  for (let i = 1; i < p.length; i++) a[i] = a[i - 1] + Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z);
  pathAlong.set(world, a);
  return a;
}

/**
 * The fairway ahead of a spot: the first centerline sample `ahead` m farther along than the spot's
 * nearest centerline point, or the basket when that runs past the end or lands on the spot.
 */
function fairwayAhead(world: HoleWorld, x: number, z: number, ahead: number, out: Vec2): Vec2 {
  const p = world.path;
  const b = world.basket;
  out.x = b.x;
  out.z = b.z;
  if (p.length < 2) return out;
  const cum = alongOf(world);
  let best = Infinity;
  let along = 0;
  for (let i = 0; i + 1 < p.length; i++) {
    const ax = p[i].x;
    const az = p[i].z;
    const ex = p[i + 1].x - ax;
    const ez = p[i + 1].z - az;
    const l2 = ex * ex + ez * ez;
    let u = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const dx = x - (ax + ex * u);
    const dz = z - (az + ez * u);
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      along = cum[i] + u * (cum[i + 1] - cum[i]);
    }
  }
  const target = along + ahead;
  const n = cum.length;
  if (target >= cum[n - 1]) return out;
  // First sample at or past the target.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const q = p[lo];
  if (Math.hypot(q.x - x, q.z - z) >= 1) {
    out.x = q.x;
    out.z = q.z;
  }
  return out;
}

const PROBES = 24;
const BISECT_STEPS = 24;

/** Water counts even where a world's OB raster forgot it, so relief never lands in a pond. */
const isOut = (world: HoleWorld, x: number, z: number) => world.obAt(x, z) === 1 || wet(world, x, z);

function wet(world: HoleWorld, x: number, z: number): boolean {
  const level = world.waterLevelAt(x, z);
  return level !== -Infinity && level > world.heightAt(x, z);
}

/** The ground track: every sample, then the rest point, so the last leg is never skipped. */
function trackPoint(result: ThrowResult, i: number, out: Vec2): Vec2 {
  if (i >= result.count) {
    out.x = result.rest.position.x;
    out.z = result.rest.position.z;
  } else {
    out.x = result.samples[i * 7];
    out.z = result.samples[i * 7 + 2];
  }
  return out;
}

/**
 * Where an OB throw gets relief: the point where the track last crossed into OB, moved
 * OB_RELIEF_INSET_M inside the line. Walks the samples back from rest. Null when the track was
 * never in bounds (the caller falls back to the previous lie).
 */
export function obReliefPoint(world: HoleWorld, result: ThrowResult): Vec2 | null {
  const n = result.count + 1;
  const a: Vec2 = { x: 0, z: 0 };
  const b: Vec2 = { x: 0, z: 0 };
  let inIdx = -1;
  for (let i = n - 1; i >= 0; i--) {
    trackPoint(result, i, a);
    if (!isOut(world, a.x, a.z)) {
      inIdx = i;
      break;
    }
  }
  if (inIdx < 0) return null;
  trackPoint(result, inIdx, a);
  if (inIdx === n - 1) return { x: a.x, z: a.z };
  trackPoint(result, inIdx + 1, b);

  // Bisect the leg for the crossing; keep the in-bounds end.
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < BISECT_STEPS; k++) {
    const mid = (lo + hi) / 2;
    if (isOut(world, a.x + (b.x - a.x) * mid, a.z + (b.z - a.z) * mid)) hi = mid;
    else lo = mid;
  }
  const cx = a.x + (b.x - a.x) * lo;
  const cz = a.z + (b.z - a.z) * lo;

  // The line's inward normal: the mean direction of in-bounds probes on a circle round the crossing.
  // On a straight line this is exactly perpendicular, so relief lands the full inset inside.
  let nx = 0;
  let nz = 0;
  const r = OB_RELIEF_INSET_M;
  for (let k = 0; k < PROBES; k++) {
    const ang = (k / PROBES) * Math.PI * 2;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    if (!isOut(world, cx + dx * r, cz + dz * r)) {
      nx += dx;
      nz += dz;
    }
  }
  let len = Math.hypot(nx, nz);
  if (len < 1e-6) {
    // No clear side: step back along the track instead.
    nx = a.x - b.x;
    nz = a.z - b.z;
    len = Math.hypot(nx, nz);
  }
  if (len > 1e-9) {
    const px = cx + (nx / len) * r;
    const pz = cz + (nz / len) * r;
    if (!isOut(world, px, pz)) return { x: px, z: pz };
  }
  // A narrow neck of in-bounds ground: fall back along the track, then to the last in-bounds sample.
  const back = Math.hypot(a.x - b.x, a.z - b.z);
  if (back > 1e-9) {
    const t = Math.min(1, r / back);
    const px = cx + (a.x - b.x) * t;
    const pz = cz + (a.z - b.z) * t;
    if (!isOut(world, px, pz)) return { x: px, z: pz };
  }
  return { x: a.x, z: a.z };
}

/** True when segments p1-p2 and q1-q2 cross or touch. */
function segmentsCross(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): boolean {
  const d1 = cross(q1, q2, p1);
  const d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1);
  const d4 = cross(p1, p2, q2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSeg(q1, q2, p1)) || (d2 === 0 && onSeg(q1, q2, p2))
    || (d3 === 0 && onSeg(p1, p2, q1)) || (d4 === 0 && onSeg(p1, p2, q2));
}

function cross(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function onSeg(a: Vec2, b: Vec2, c: Vec2): boolean {
  return Math.min(a.x, b.x) <= c.x && c.x <= Math.max(a.x, b.x) && Math.min(a.z, b.z) <= c.z && c.z <= Math.max(a.z, b.z);
}

/** The first mando whose miss line the throw's ground track crosses, or null. */
export function findMandoMiss(world: HoleWorld, result: ThrowResult): MandoGate | null {
  if (world.mandos.length === 0) return null;
  const a: Vec2 = { x: 0, z: 0 };
  const b: Vec2 = { x: 0, z: 0 };
  const n = result.count + 1;
  for (let i = 0; i + 1 < n; i++) {
    trackPoint(result, i, a);
    trackPoint(result, i + 1, b);
    for (const m of world.mandos) {
      if (segmentsCross(a, b, m.missLine[0], m.missLine[1])) return m;
    }
  }
  return null;
}
