/**
 * Per-hole camera data, built once in setHole: the flyover rail along the fairway and the frame
 * for the top-down map.
 */
import { dirToHeading, headingToDir } from '../../core/math';
import type { HoleWorld } from '../../core/types';
import { CAM } from './config';
import { surfaceY } from './constrain';

export interface HolePlan {
  world: HoleWorld;
  /** Arc length at each path sample, from the pro tee. */
  arc: Float64Array;
  length: number;
  /** Smoothed ground envelope under the rail at each path sample. */
  envelope: Float64Array;
  teeHeading: number;
  /** Map: the hole runs up the screen along this heading. */
  mapHeading: number;
  mapCenter: { x: number; z: number };
  mapHalfAlong: number;
  mapHalfSide: number;
  mapTopY: number;
}

export function buildHolePlan(world: HoleWorld): HolePlan {
  const path = world.path.length > 1 ? world.path : [
    { x: world.tees.pro.x, y: world.tees.pro.y, z: world.tees.pro.z },
    world.basket,
  ];
  const n = path.length;
  const arc = new Float64Array(n);
  for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
  const length = arc[n - 1];

  // Highest ground across the fairway, then a running max and a running mean along it, so the
  // rail clears local bumps without copying them.
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = path[i];
    const a = i < n - 1 ? i : i - 1;
    const tx = path[a + 1].x - path[a].x;
    const tz = path[a + 1].z - path[a].z;
    const tl = Math.hypot(tx, tz) || 1;
    const rx = -tz / tl;
    const rz = tx / tl;
    const w = Math.min(12, (world.pathHalfWidth[i] ?? 8) * 0.8);
    raw[i] = Math.max(surfaceY(world, p.x, p.z), surfaceY(world, p.x + rx * w, p.z + rz * w), surfaceY(world, p.x - rx * w, p.z - rz * w));
  }
  const maxed = windowed(raw, arc, 10, (acc, v) => Math.max(acc, v), -Infinity, false);
  const envelope = windowed(maxed, arc, 18, (acc, v) => acc + v, 0, true);

  const tee = world.tees.pro;
  const mapHeading = dirToHeading(world.basket.x - tee.x, world.basket.z - tee.z);
  const f = headingToDir(mapHeading);
  const rx = -f.z;
  const rz = f.x;
  let aMin = Infinity, aMax = -Infinity, sMin = Infinity, sMax = -Infinity, topY = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = path[i];
    const w = (world.pathHalfWidth[i] ?? 8) + CAM.map.margin;
    const a = p.x * f.x + p.z * f.z;
    const s = p.x * rx + p.z * rz;
    aMin = Math.min(aMin, a - CAM.map.margin);
    aMax = Math.max(aMax, a + CAM.map.margin);
    sMin = Math.min(sMin, s - w);
    sMax = Math.max(sMax, s + w);
    topY = Math.max(topY, p.y);
  }
  const am = (aMin + aMax) / 2;
  const sm = (sMin + sMax) / 2;
  return {
    world,
    arc,
    length,
    envelope,
    teeHeading: tee.heading,
    mapHeading,
    mapCenter: { x: f.x * am + rx * sm, z: f.z * am + rz * sm },
    mapHalfAlong: (aMax - aMin) / 2,
    mapHalfSide: (sMax - sMin) / 2,
    mapTopY: topY,
  };
}

function windowed(
  src: Float64Array, arc: Float64Array, half: number,
  fold: (acc: number, v: number) => number, init: number, mean: boolean,
): Float64Array {
  const n = src.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = init;
    let cnt = 0;
    for (let j = i; j >= 0 && arc[i] - arc[j] <= half; j--) {
      acc = fold(acc, src[j]);
      cnt++;
    }
    for (let j = i + 1; j < n && arc[j] - arc[i] <= half; j++) {
      acc = fold(acc, src[j]);
      cnt++;
    }
    out[i] = mean ? acc / cnt : acc;
  }
  return out;
}

/** Point on the fairway centerline at arc length s; beyond the tee it runs straight back. */
export function railPoint(plan: HolePlan, s: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const path = plan.world.path;
  const n = path.length;
  if (n < 2 || s <= 0) {
    const tee = plan.world.tees.pro;
    const d = headingToDir(plan.teeHeading);
    const p0 = n > 0 ? path[0] : tee;
    out.x = p0.x + d.x * s;
    out.z = p0.z + d.z * s;
    out.y = n > 0 ? plan.envelope[0] : tee.y;
    return out;
  }
  if (s >= plan.length) {
    const p = path[n - 1];
    out.x = p.x;
    out.z = p.z;
    out.y = plan.envelope[n - 1];
    return out;
  }
  // Binary search for the segment.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (plan.arc[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = plan.arc[hi] - plan.arc[lo] || 1;
  const w = (s - plan.arc[lo]) / span;
  out.x = path[lo].x + (path[hi].x - path[lo].x) * w;
  out.z = path[lo].z + (path[hi].z - path[lo].z) * w;
  out.y = plan.envelope[lo] + (plan.envelope[hi] - plan.envelope[lo]) * w;
  return out;
}
