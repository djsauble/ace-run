/**
 * Shrubs and rocks, the low clutter the tree rules (constrain.ts) do not cover. Both are ellipsoids:
 * a shrub as physics sees it, a little fatter for the leaf cards; a rock half buried. A camera in or
 * just behind one fills the frame with leaves or stone, so each shot looks for a nearby spot round
 * its subject that is clear, and the blended camera is pushed out of them as a last resort.
 */
import { Vector3 } from 'three';
import type { HoleWorld, RockInstance, TreeInstance } from '../../core/types';
import { CAM } from './config';

export interface Blob {
  x: number;
  y: number;
  z: number;
  /** Horizontal and vertical semi-axes (m). */
  rx: number;
  ry: number;
}

/** The drawn dome's reach as fractions of the shrub's canopy radius and height. */
const C_DOME_R = 0.9;
const C_DOME_H = 0.95;

const treeScratch: TreeInstance[] = [];
const rockScratch: RockInstance[] = [];
const pool: Blob[] = [];

/** Shrubs and rocks whose footprint reaches within `r` of (x, z), into `out` (reused objects). */
export function gatherClutter(world: HoleWorld, x: number, z: number, r: number, out: Blob[]): Blob[] {
  out.length = 0;
  const pad = CAM.clutter.shrubPad;
  // treesNear pads by trunk radius only; a shrub's crown reaches further.
  world.treesNear(x, z, r + 2.5, treeScratch);
  for (const t of treeScratch) {
    if (t.archetype !== 'shrub' || t.height <= 0) continue;
    const rx = t.canopyRadius * C_DOME_R + pad;
    if (Math.hypot(t.x - x, t.z - z) > r + rx) continue;
    // Drawn as a dome of leaf cards from the ground up (render/props skeleton.ts growCluster), not
    // the full ellipsoid physics uses, so the top is narrower: an ellipsoid centered on the ground.
    const cb = Math.min(t.canopyBottom, t.height * 0.9);
    push(out, t.x, t.y + cb, t.z, rx, (t.height - cb) * C_DOME_H + pad);
  }
  world.rocksNear(x, z, r, rockScratch);
  for (const k of rockScratch) push(out, k.x, k.y, k.z, k.radius, k.radius * k.squash);
  return out;
}

function push(out: Blob[], x: number, y: number, z: number, rx: number, ry: number): void {
  const i = out.length;
  const b = pool[i] ?? (pool[i] = { x: 0, y: 0, z: 0, rx: 0, ry: 0 });
  b.x = x;
  b.y = y;
  b.z = z;
  b.rx = Math.max(0.05, rx);
  b.ry = Math.max(0.05, ry);
  out.push(b);
}

/**
 * Signed distance from the point to the blob's surface along the line from its center: negative
 * inside. Close to the true distance for the near-round shapes here.
 */
export function blobGap(b: Blob, x: number, y: number, z: number): number {
  const dx = x - b.x, dy = y - b.y, dz = z - b.z;
  const len = Math.hypot(dx, dy, dz);
  const q = Math.sqrt((dx * dx + dz * dz) / (b.rx * b.rx) + (dy * dy) / (b.ry * b.ry));
  if (q < 1e-6) return -Math.min(b.rx, b.ry);
  return len * (1 - 1 / q);
}

/** Distance along a unit ray to where it enters the blob: 0 when it starts inside, Infinity when it misses within maxT. */
export function rayBlob(b: Blob, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): number {
  const px = (ox - b.x) / b.rx, py = (oy - b.y) / b.ry, pz = (oz - b.z) / b.rx;
  const vx = dx / b.rx, vy = dy / b.ry, vz = dz / b.rx;
  const c = px * px + py * py + pz * pz - 1;
  if (c <= 0) return 0;
  const a = vx * vx + vy * vy + vz * vz;
  const hb = px * vx + py * vy + pz * vz;
  if (hb >= 0) return Infinity;
  const disc = hb * hb - a * c;
  if (disc < 0) return Infinity;
  const t = (-hb - Math.sqrt(disc)) / a;
  return t <= maxT ? t : Infinity;
}

/** True when the segment from the camera to the point passes through a blob that does not hold the point itself. */
export function segmentBlocked(blobs: readonly Blob[], cam: Vector3, x: number, y: number, z: number): boolean {
  const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-3) return false;
  for (const b of blobs) {
    // A disc resting in a shrub, or a golfer's feet in one: what holds the subject does not hide it.
    if (blobGap(b, x, y, z) < 0.3) continue;
    if (rayBlob(b, cam.x, cam.y, cam.z, dx / len, dy / len, dz / len, len) < len) return true;
  }
  return false;
}

/** Nearest any blob comes to the point (m); Infinity with none. */
export function clutterGap(blobs: readonly Blob[], x: number, y: number, z: number): number {
  let g = Infinity;
  for (const b of blobs) g = Math.min(g, blobGap(b, x, y, z));
  return g;
}

/**
 * Moves the point out of any blob it is in or within `margin` of, straight away from the blob's
 * center, so a camera crossing one slides over or round it. Returns true when it moved.
 */
export function pushOutOfClutter(world: HoleWorld, p: Vector3, margin: number, scratch: Blob[]): boolean {
  gatherClutter(world, p.x, p.z, margin + 0.5, scratch);
  let moved = false;
  for (let pass = 0; pass < 2; pass++) {
    for (const b of scratch) {
      const g = blobGap(b, p.x, p.y, p.z);
      if (g >= margin) continue;
      let dx = p.x - b.x, dy = p.y - b.y, dz = p.z - b.z;
      const h = Math.hypot(dx, dz);
      if (dy < 0) {
        // Below the middle, out sideways: down would only meet the ground clamp and come back up.
        if (h < 1e-4) {
          dx = 1;
          dz = 0;
        } else {
          dx /= h;
          dz /= h;
        }
        const k = dy / b.ry;
        const to = b.rx * Math.sqrt(Math.max(0, 1 - k * k)) + margin;
        if (h < to) {
          p.x = b.x + dx * to;
          p.z = b.z + dz * to;
          moved = true;
        }
        continue;
      }
      let len = Math.hypot(dx, dy, dz);
      if (len < 1e-4) {
        dx = 0;
        dy = 1;
        dz = 0;
        len = 1;
      }
      // Along the same ray, the surface sits at len / q; put the point margin past it.
      const q = Math.sqrt((dx * dx + dz * dz) / (b.rx * b.rx) + (dy * dy) / (b.ry * b.ry)) / len;
      const to = 1 / Math.max(1e-6, q) + margin;
      p.set(b.x + (dx / len) * to, b.y + (dy / len) * to, b.z + (dz / len) * to);
      moved = true;
    }
  }
  return moved;
}

/* ─────────────────────────── Scoring a camera ─────────────────────────── */

const fwd = new Vector3();
const right = new Vector3();
const up = new Vector3();
const ray = new Vector3();
const WORLD_UP = new Vector3(0, 1, 0);

export interface ClutterView {
  pos: Vector3;
  look: Vector3;
  /** Vertical field of view (deg) and aspect. */
  fov: number;
  aspect: number;
  /** Points that must stay in sight: the golfer, the disc. */
  points: readonly Vector3[];
  /** How far out the frame is checked (m): clutter beyond this is scenery. */
  reach: number;
}

const rel = new Vector3();

/**
 * 0 for a clear view. Rises with how close the lens is to clutter, how much of the frame clutter
 * covers within `reach`, and how many subject points it hides.
 */
export function clutterCost(blobs: readonly Blob[], v: ClutterView): number {
  if (blobs.length === 0) return 0;
  return lensCost(blobs, v.pos) + hiddenCost(blobs, v.pos, v.points) + coverCost(blobs, v);
}

/** The lens in or near a blob. */
export function lensCost(blobs: readonly Blob[], p: Vector3): number {
  const C = CAM.clutter;
  const g = clutterGap(blobs, p.x, p.y, p.z);
  return g < C.lensMargin ? C.lensWeight * Math.min(2, (C.lensMargin - g) / C.lensMargin) : 0;
}

/** Subject points hidden behind blobs. */
export function hiddenCost(blobs: readonly Blob[], p: Vector3, points: readonly Vector3[]): number {
  if (points.length === 0) return 0;
  let hid = 0;
  for (const q of points) if (segmentBlocked(blobs, p, q.x, q.y, q.z)) hid++;
  return CAM.clutter.hiddenWeight * (hid / points.length);
}

const inReach: Blob[] = [];

/** How much of the frame blobs fill within `reach`. */
export function coverCost(blobs: readonly Blob[], v: ClutterView): number {
  const C = CAM.clutter;
  const p = v.pos;
  inReach.length = 0;
  for (const b of blobs) if (blobGap(b, p.x, p.y, p.z) < v.reach) inReach.push(b);
  if (inReach.length === 0) return 0;
  basis(p, v.look);
  const ty = Math.tan(((v.fov * Math.PI) / 180) / 2);
  const tx = ty * (v.aspect > 0 ? v.aspect : 16 / 9);
  const NX = C.raysX, NY = C.raysY;
  let hits = 0;
  for (let j = 0; j < NY; j++) {
    const sy = (((j + 0.5) / NY) * 2 - 1) * ty;
    for (let i = 0; i < NX; i++) {
      const sx = (((i + 0.5) / NX) * 2 - 1) * tx;
      ray.copy(fwd).addScaledVector(right, sx).addScaledVector(up, sy).normalize();
      for (const b of inReach) {
        if (rayBlob(b, p.x, p.y, p.z, ray.x, ray.y, ray.z, v.reach) < v.reach) {
          hits++;
          break;
        }
      }
    }
  }
  return C.coverWeight * (hits / (NX * NY));
}

/** Camera axes for a view from p toward look, into fwd, right, up. */
function basis(p: Vector3, look: Vector3): void {
  fwd.subVectors(look, p);
  if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1);
  fwd.normalize();
  right.crossVectors(fwd, WORLD_UP);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  up.crossVectors(right, fwd);
}

function offFrame(pts: readonly Vector3[], p: Vector3, tx: number, ty: number, meterSide: number): number {
  if (pts.length === 0) return 0;
  const F = CAM.clutter.frame;
  let out = 0;
  for (const q of pts) {
    rel.subVectors(q, p);
    const z = rel.dot(fwd);
    if (z < 0.2) {
      out++;
      continue;
    }
    const x = rel.dot(right) / (z * tx);
    const y = rel.dot(up) / (z * ty);
    if (Math.abs(x) > F.edge || Math.abs(y) > F.edge || (meterSide !== 0 && x * meterSide > F.meterX && y < F.meterY)) out++;
  }
  return out / pts.length;
}

/** Height of a point on screen for a pose, -1 at the bottom edge to 1 at the top. */
export function screenY(q: Vector3, pos: Vector3, look: Vector3, fov: number): number {
  basis(pos, look);
  rel.subVectors(q, pos);
  const z = rel.dot(fwd);
  if (z < 0.2) return 2;
  return rel.dot(up) / (z * Math.tan(((fov * Math.PI) / 180) / 2));
}

/**
 * Fraction of `pts` outside the frame's safe area for a pose, or behind the swing meter's bottom
 * corner on side `meterSide` (+1 right, -1 left, 0 none).
 */
export function framedOut(pts: readonly Vector3[], pos: Vector3, look: Vector3, fov: number, aspect: number, meterSide: number): number {
  basis(pos, look);
  const ty = Math.tan(((fov * Math.PI) / 180) / 2);
  return offFrame(pts, pos, ty * aspect, ty, meterSide);
}
