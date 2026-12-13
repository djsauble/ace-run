import type { HoleWorld, MandoGate, ThrowResult, Vec2 } from '../core/types';

/** OB relief sits this far inside the line (DESIGN §9). */
export const OB_RELIEF_INSET_M = 1;

const PROBES = 24;
const BISECT_STEPS = 24;

/** Water counts even where a world's OB raster forgot it, so relief never lands in a pond. */
const isOut = (world: HoleWorld, x: number, z: number) =>
  world.obAt(x, z) === 1 || world.waterLevelAt(x, z) > world.heightAt(x, z);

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
