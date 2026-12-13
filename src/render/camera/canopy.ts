/**
 * How much of a view tree crowns fill: rays across the frame tested against each crown's shape
 * (cones for conifers, ellipsoids for broadleafs), as constrain.ts's insideTree sees them. For
 * picking a view once, not for every frame.
 */
import { Vector3 } from 'three';
import type { HoleWorld, TreeInstance } from '../../core/types';

const fwd = new Vector3();
const right = new Vector3();
const up = new Vector3();
const ray = new Vector3();
const WORLD_UP = new Vector3(0, 1, 0);

/** True when the point is inside the crown (no margin). */
function inCrown(t: TreeInstance, x: number, y: number, z: number): boolean {
  const h = y - t.y;
  const bottom = t.canopyBottom;
  const top = t.height;
  if (h < bottom || h > top) return false;
  const d = Math.hypot(x - t.x, z - t.z);
  if (t.archetype === 'conifer') {
    const f = (h - bottom) / Math.max(0.1, top - bottom);
    return d < t.canopyRadius * (1 - f);
  }
  const cy = (bottom + top) / 2;
  const ry = Math.max(0.1, (top - bottom) / 2);
  return (d / t.canopyRadius) ** 2 + ((h - cy) / ry) ** 2 < 1;
}

/** Distance along the unit ray to the first crown it meets, or Infinity within maxT. Sampled inside each crown's footprint. */
export function rayCrowns(trees: readonly TreeInstance[], o: Vector3, d: Vector3, maxT: number): number {
  let best = Infinity;
  const hx = d.x, hz = d.z;
  const a = hx * hx + hz * hz;
  for (const t of trees) {
    if (t.canopyRadius <= 0 || t.archetype === 'snag' || t.archetype === 'shrub') continue;
    // Where the ray crosses the crown's footprint circle.
    const ox = o.x - t.x, oz = o.z - t.z;
    const R = t.canopyRadius;
    let t0: number, t1: number;
    if (a < 1e-9) {
      if (ox * ox + oz * oz > R * R) continue;
      t0 = 0;
      t1 = maxT;
    } else {
      const b = ox * hx + oz * hz;
      const c = ox * ox + oz * oz - R * R;
      const disc = b * b - a * c;
      if (disc <= 0) continue;
      const sq = Math.sqrt(disc);
      t0 = Math.max(0, (-b - sq) / a);
      t1 = Math.min(maxT, best, (-b + sq) / a);
    }
    if (t1 <= t0) continue;
    const n = 6;
    for (let i = 0; i <= n; i++) {
      const s = t0 + ((t1 - t0) * i) / n;
      if (inCrown(t, o.x + d.x * s, o.y + d.y * s, o.z + d.z * s)) {
        best = Math.min(best, s);
        break;
      }
    }
  }
  return best;
}

/**
 * Fraction of a nx-by-ny ray grid across the view that meets a crown before it meets the ground
 * (taken as flat at `groundY`) or `maxT`.
 */
export function crownCover(
  trees: readonly TreeInstance[], pos: Vector3, look: Vector3, fovDeg: number, aspect: number,
  groundY: number, maxT: number, nx = 7, ny = 4,
): number {
  fwd.subVectors(look, pos).normalize();
  right.crossVectors(fwd, WORLD_UP);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  up.crossVectors(right, fwd);
  const ty = Math.tan((fovDeg * Math.PI) / 360);
  const tx = ty * aspect;
  let hits = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      ray.copy(fwd)
        .addScaledVector(right, (((i + 0.5) / nx) * 2 - 1) * tx)
        .addScaledVector(up, (((j + 0.5) / ny) * 2 - 1) * ty)
        .normalize();
      let lim = maxT;
      if (ray.y < -1e-4) lim = Math.min(lim, (pos.y - groundY) / -ray.y);
      if (rayCrowns(trees, pos, ray, lim) < lim) hits++;
    }
  }
  return hits / (nx * ny);
}

/** Trees whose crowns could reach a view of the circle at (x, z) with radius r. */
export function treesAround(world: HoleWorld, x: number, z: number, r: number, out: TreeInstance[]): TreeInstance[] {
  // treesNear pads by trunk radius; crowns reach further.
  return world.treesNear(x, z, r + 9, out);
}
