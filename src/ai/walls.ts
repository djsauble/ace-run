/**
 * Walls for the caddie's geometric checks (DESIGN §8). A wall box is solid from its bottom to its
 * top over its footprint, so a line may pass over a low wall, under a lintel, or through an
 * opening, which is simply no box. These helpers find where a straight ground line runs over a
 * box's footprint and how close it passes when it does not. They allocate nothing.
 */
import type { HoleWorld, WallBox } from '../core/types';
import { TUNING } from '../tuning';

/** Hand-built worlds may predate walls. */
export const hasWalls = (w: HoleWorld): boolean => (w.walls?.length ?? 0) > 0;

/**
 * Height of a lofted throw `s` m out, on its way from a lie at `ly` to a stop `d` m out at `ey`:
 * the highest a planned throw goes over a wall (wallLoft* in the caddie tuning).
 */
export function loftY(ly: number, s: number, d: number, ey: number): number {
  const t = TUNING.caddie;
  const up = ly + 1 + s * Math.tan((t.wallLoftRiseDeg * Math.PI) / 180);
  const top = ly + Math.max(1, Math.min(t.wallLoftCapM, t.wallLoftApexFrac * d));
  const down = ey + Math.max(0, d - s) * Math.tan((t.wallLoftDescentDeg * Math.PI) / 180);
  return Math.min(up, top, down);
}

/** Entry and exit distances of a line over a footprint, filled by clipBox. */
export interface Clip { s0: number; s1: number }

/**
 * Whether the segment from (ax, az) along the unit (ux, uz) for `len` m runs over the footprint of
 * `b` grown by `pad` on every side. When it does, `out` gets the entry and exit distances.
 */
export function clipBox(b: WallBox, ax: number, az: number, ux: number, uz: number, len: number, pad: number, out: Clip): boolean {
  const sx = Math.sin(b.heading);
  const sz = -Math.cos(b.heading);
  const dx = ax - b.x;
  const dz = az - b.z;
  // The box's frame: along its run, and across it.
  const p0 = dx * sx + dz * sz;
  const q0 = -dx * sz + dz * sx;
  const dp = ux * sx + uz * sz;
  const dq = -ux * sz + uz * sx;
  let t0 = 0;
  let t1 = len;
  const hl = b.halfLength + pad;
  const ht = b.halfThickness + pad;
  if (Math.abs(dp) < 1e-12) {
    if (Math.abs(p0) > hl) return false;
  } else {
    let ta = (-hl - p0) / dp;
    let tb = (hl - p0) / dp;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  if (Math.abs(dq) < 1e-12) {
    if (Math.abs(q0) > ht) return false;
  } else {
    let ta = (-ht - q0) / dq;
    let tb = (ht - q0) / dq;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  out.s0 = t0;
  out.s1 = t1;
  return true;
}

/** Nearest approach of a line to a footprint it does not cross, filled by passBox. */
export interface Pass {
  /** Room between the line and the footprint (m). */
  gap: number;
  /** Distance along the line of the nearest approach (m). */
  a: number;
  /** Side of the line the box stands on: negative left, positive right. */
  side: number;
}

/**
 * How close the segment from (ax, az) along (ux, uz) for `len` m comes to the footprint of `b`,
 * for a segment that does not cross it. Apart convex shapes are nearest at a corner of the
 * rectangle or at an end of the segment.
 */
export function passBox(b: WallBox, ax: number, az: number, ux: number, uz: number, len: number, out: Pass): Pass {
  const sx = Math.sin(b.heading);
  const sz = -Math.cos(b.heading);
  const rx = -sz;
  const rz = sx;
  let best = Infinity;
  let at = 0;
  for (let k = 0; k < 4; k++) {
    const fa = k === 0 || k === 3 ? -b.halfLength : b.halfLength;
    const fc = k < 2 ? -b.halfThickness : b.halfThickness;
    const cx = b.x + sx * fa + rx * fc - ax;
    const cz = b.z + sz * fa + rz * fc - az;
    let s = cx * ux + cz * uz;
    s = s < 0 ? 0 : s > len ? len : s;
    const d = Math.hypot(cx - ux * s, cz - uz * s);
    if (d < best) { best = d; at = s; }
  }
  const e0 = boxDistance(b, ax, az);
  if (e0 < best) { best = e0; at = 0; }
  const e1 = boxDistance(b, ax + ux * len, az + uz * len);
  if (e1 < best) { best = e1; at = len; }
  out.gap = best;
  out.a = at;
  out.side = (b.x - ax) * uz - (b.z - az) * ux;
  return out;
}

/** Distance from a ground point to a box's footprint; 0 inside it. */
export function boxDistance(b: WallBox, x: number, z: number): number {
  const sx = Math.sin(b.heading);
  const sz = -Math.cos(b.heading);
  const dx = x - b.x;
  const dz = z - b.z;
  const a = Math.abs(dx * sx + dz * sz) - b.halfLength;
  const c = Math.abs(-dx * sz + dz * sx) - b.halfThickness;
  const qa = a > 0 ? a : 0;
  const qc = c > 0 ? c : 0;
  return Math.sqrt(qa * qa + qc * qc);
}

/**
 * A box on its own: a lamp post, a gate pier, a standing stone. No run of wall goes on from it, and
 * it is about as long as it is thick; a short wall cut into one box is still a wall.
 */
export function isPillar(w: HoleWorld, b: WallBox): boolean {
  const prev = w.walls[b.id - 1];
  const next = w.walls[b.id + 1];
  return !(prev && prev.wall === b.wall) && !(next && next.wall === b.wall) && b.halfLength <= 2 * b.halfThickness + 0.05;
}
