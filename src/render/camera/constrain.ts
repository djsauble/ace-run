/** Keeps a camera position above the ground, out of trunks, canopies, and walls, and in sight of its subject. */
import { Vector3 } from 'three';
import type { HoleWorld, TreeInstance } from '../../core/types';
import { pushOutOfClutter, type Blob } from './clutter';
import { CAM } from './config';
import { pushOutOfWalls, wallFloor } from './walls';

const treeScratch: TreeInstance[] = [];
const rockScratch: HoleWorld['rocks'] = [];

/** Ground or water surface, whichever is higher. */
export function surfaceY(world: HoleWorld, x: number, z: number): number {
  const h = world.heightAt(x, z);
  const w = world.waterLevelAt(x, z);
  return w > h ? w : h;
}

/** Highest surface in a small footprint around the point. */
export function floorAt(world: HoleWorld, x: number, z: number): number {
  const r = CAM.limits.groundProbe;
  let m = surfaceY(world, x, z);
  m = Math.max(m, surfaceY(world, x + r, z), surfaceY(world, x - r, z), surfaceY(world, x, z + r), surfaceY(world, x, z - r));
  world.rocksNear(x, z, 0.5, rockScratch);
  for (const k of rockScratch) {
    const dx = x - k.x;
    const dz = z - k.z;
    const d2 = (dx * dx + dz * dz) / (k.radius * k.radius);
    if (d2 < 1) m = Math.max(m, k.y + k.radius * k.squash * Math.sqrt(1 - d2));
  }
  return m;
}

/**
 * Height at least `c` above the floor, with a smooth knee so a camera skimming over a bump
 * rises without a kink: identity above floor + 2c, flat at floor + c below the floor.
 */
export function softFloor(y: number, floor: number, c: number): number {
  const x = y - floor;
  if (x >= 2 * c) return y;
  if (x <= 0) return floor + c;
  return floor + c + (x * x) / (4 * c);
}

export function clampToGround(world: HoleWorld, p: Vector3): void {
  p.y = softFloor(p.y, floorAt(world, p.x, p.z), CAM.limits.groundClearance);
}

/** Pushes the point sideways out of any trunk it is inside. Returns true when it moved. */
export function pushOutOfTrunks(world: HoleWorld, p: Vector3, away: Vector3 | null): boolean {
  const c = CAM.limits.trunkClearance;
  world.treesNear(p.x, p.z, c + 0.5, treeScratch);
  let moved = false;
  for (const t of treeScratch) {
    if (p.y < t.y - 1 || p.y > t.y + t.height) continue;
    const R = t.trunkRadius + c;
    let dx = p.x - t.x;
    let dz = p.z - t.z;
    let d = Math.hypot(dx, dz);
    if (d >= R) continue;
    if (d < 1e-4) {
      // Dead center: leave toward the subject, or any fixed side.
      dx = away ? away.x - t.x : 1;
      dz = away ? away.z - t.z : 0;
      d = Math.hypot(dx, dz) || 1;
    }
    p.x = t.x + (dx / d) * R;
    p.z = t.z + (dz / d) * R;
    moved = true;
  }
  return moved;
}

/** Clear air kept around a crown, so the lens never sits in or right against leaves (m). */
const CROWN_MARGIN = 2;

/**
 * True when the point is inside a trunk or within `m` of a canopy (cones for conifers, ellipsoids
 * for broadleafs). With `shrubs` false, shrubs are left to clutter.ts, which dodges them round the
 * subject instead of pulling in through them.
 */
export function insideTree(world: HoleWorld, x: number, y: number, z: number, m = CROWN_MARGIN, shrubs = true): boolean {
  world.treesNear(x, z, 10, treeScratch);
  for (const t of treeScratch) {
    if (!shrubs && t.archetype === 'shrub') continue;
    const dx = x - t.x;
    const dz = z - t.z;
    const d = Math.hypot(dx, dz);
    const h = y - t.y;
    if (h < -0.5 || h > t.height + m) continue;
    if (d < t.trunkRadius + 0.35) return true;
    if (t.archetype === 'snag' || t.canopyRadius <= 0) continue;
    const bottom = t.canopyBottom;
    const top = t.height;
    if (h < bottom - m || h > top + m) continue;
    if (t.archetype === 'conifer') {
      const f = Math.min(1, Math.max(0, (h - bottom) / Math.max(0.1, top - bottom)));
      if (d < t.canopyRadius * (1 - f) + m) return true;
    } else {
      const cy = (bottom + top) / 2;
      const ry = Math.max(0.1, (top - bottom) / 2) + m;
      const e = (d / (t.canopyRadius + m)) ** 2 + ((h - cy) / ry) ** 2;
      if (e < 1) return true;
    }
  }
  return false;
}

const tmp = new Vector3();

/**
 * How far along the line from the subject to the camera the camera may sit and be clear of trunks
 * and crowns: 1 when it is clear already, down to `minFrac`. Bisected to the edge so it changes
 * smoothly as things move.
 */
export function foliageFraction(world: HoleWorld, p: Vector3, subject: Vector3, minFrac = 0.3, margin = CROWN_MARGIN, shrubs = true): number {
  if (!insideTree(world, p.x, p.y, p.z, margin, shrubs)) return 1;
  let inside = 1;
  let clear = -1;
  for (let s = 0.9; s >= minFrac - 1e-6; s -= 0.1) {
    tmp.copy(subject).lerp(p, s);
    if (!insideTree(world, tmp.x, tmp.y, tmp.z, margin, shrubs)) {
      clear = s;
      break;
    }
    inside = s;
  }
  if (clear < 0) return minFrac;
  for (let i = 0; i < 10; i++) {
    const mid = (inside + clear) / 2;
    tmp.copy(subject).lerp(p, mid);
    if (insideTree(world, tmp.x, tmp.y, tmp.z, margin, shrubs)) inside = mid;
    else clear = mid;
  }
  return clear;
}

/**
 * True when the sight line from the camera to the subject passes through no crown or trunk, and
 * the camera itself is in clear air. The last `skipEnd` meters are not checked: the subject may
 * sit under a tree. Sampled about every meter.
 */
export function leafSightClear(world: HoleWorld, cam: Vector3, subject: Vector3, skipEnd = 1.5): boolean {
  const len = cam.distanceTo(subject);
  if (insideTree(world, cam.x, cam.y, cam.z, 0.5)) return false;
  if (len <= skipEnd) return true;
  const n = Math.min(60, Math.max(4, Math.ceil(len)));
  const stop = 1 - skipEnd / len;
  for (let i = 1; i < n; i++) {
    const f = i / n;
    if (f > stop) break;
    tmp.copy(cam).lerp(subject, f);
    if (insideTree(world, tmp.x, tmp.y, tmp.z, 0)) return false;
  }
  return true;
}

/** Raises the camera until the ground no longer hides the subject. */
export function raiseForSight(world: HoleWorld, p: Vector3, subject: Vector3): void {
  const dx = p.x - subject.x;
  const dz = p.z - subject.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1) return;
  const margin = 0.35;
  let need = p.y;
  const n = Math.min(24, Math.max(6, Math.ceil(dist / 2)));
  for (let i = 1; i < n; i++) {
    const f = i / n;
    // Points near the subject cannot be fixed by raising the camera; skip them.
    if (f < 0.12) continue;
    const g = surfaceY(world, subject.x + dx * f, subject.z + dz * f) + margin;
    const lineY = subject.y + (p.y - subject.y) * f;
    if (g > lineY) need = Math.max(need, subject.y + (g - subject.y) / f);
  }
  p.y = Math.min(need, p.y + CAM.limits.maxSightRaise);
}

/** Everything a wanted pose needs before blending. */
export function constrainDesired(world: HoleWorld, p: Vector3, subject: Vector3 | null): void {
  if (subject) raiseForSight(world, p, subject);
  pushOutOfTrunks(world, p, subject);
  clampToGround(world, p);
  if (world.walls.length) {
    // A scenic move with nothing to keep in sight, such as the flyover, rides up over a wall.
    if (!subject) {
      const W = CAM.walls;
      const f = wallFloor(world, p.x, p.z, W.flyClear, W.flySlope, W.flyReach);
      p.y = softFloor(p.y, f - 1, 1);
    }
    clearOfWalls(world, p);
  }
}

/** Out of every wall box by the hard margin, and back on or over the ground after. */
function clearOfWalls(world: HoleWorld, p: Vector3): void {
  if (pushOutOfWalls(world, p, CAM.walls.hardMargin)) clampToGround(world, p);
}

const blobScratch: Blob[] = [];

/** The hard limits on the blended camera. A blend across a shrub goes over or round it. */
export function constrainFinal(world: HoleWorld, p: Vector3, subject: Vector3 | null): void {
  pushOutOfTrunks(world, p, subject);
  pushOutOfClutter(world, p, CAM.clutter.hardMargin, blobScratch);
  clampToGround(world, p);
  if (world.walls.length) clearOfWalls(world, p);
}

/**
 * Fraction of the way from the subject to the camera where the first trunk crosses the line of
 * sight, or 1 when the view is clear. Trunks right at the subject do not count: the subject may
 * be resting against one.
 */
export function trunkSightFraction(world: HoleWorld, cam: Vector3, subject: Vector3, shrubs = true): number {
  const dx = cam.x - subject.x;
  const dz = cam.z - subject.z;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1) return 1;
  const len = Math.sqrt(len2);
  world.treesNear(subject.x + dx / 2, subject.z + dz / 2, len / 2 + 1, treeScratch);
  let best = 1;
  for (const t of treeScratch) {
    if (!shrubs && t.archetype === 'shrub') continue;
    const tx = t.x - subject.x;
    const tz = t.z - subject.z;
    const u = (tx * dx + tz * dz) / len2;
    if (u <= 0 || u >= 1) continue;
    const d = Math.hypot(tx - dx * u, tz - dz * u);
    const r = t.trunkRadius + 0.25;
    if (d >= r) continue;
    // Height of the sight line where it passes the trunk.
    const y = subject.y + (cam.y - subject.y) * u;
    if (y < t.y - 0.5 || y > t.y + Math.min(t.height, Math.max(t.canopyBottom, 2.5))) continue;
    const enter = u - Math.sqrt(r * r - d * d) / len;
    if (enter * len < 1.5) continue;
    best = Math.min(best, enter);
  }
  return best;
}
