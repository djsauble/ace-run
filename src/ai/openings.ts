/**
 * Openings in the walls between a lie and the basket: gateways, gaps between walls, and windows a
 * throw can pass through where the wall is too tall to go over (DESIGN §8). Found by a fan of rays
 * from the lie: a run of rays that get through, with a wall on both sides of it, is an opening.
 * Pooled and allocation-free per call.
 */
import { dirToHeading, dist2D } from '../core/math';
import type { HoleWorld, Vec3, WallBox } from '../core/types';
import { TUNING } from '../tuning';
import { type Clip, clipBox } from './walls';

export interface Opening {
  /** Heading through the middle of the opening. */
  heading: number;
  /** Distance from the lie to the wall there (m). */
  at: number;
  /** Width across the throw (m). */
  width: number;
}

/** Half the fan, and the step between rays (deg). */
const FAN_DEG = 80;
const STEP_DEG = 0.5;
/** A free band this tall (m) in a wall is a window or a doorway. */
const BAND_M = 1;
/** Boxes this far past the first one a ray meets (m) are the same wall. */
const DEPTH_M = 1.2;
/** Wider than this (m), a gap is open country, left to the fan of lines. */
const MAX_WIDTH_M = 24;

const rays = new Int8Array(Math.round((2 * FAN_DEG) / STEP_DEG) + 1);
const rayAt = new Float32Array(rays.length);
const near: WallBox[] = [];
const clip: Clip = { s0: 0, s1: 0 };
const pool: Opening[] = [];
const found: Opening[] = [];
let rayHit = Infinity;

/** 0 a ray reaches `len` clear of walls, 1 it passes through a wall's free band, 2 a wall stops it. */
function castRay(lp: Vec3, ux: number, uz: number, len: number): number {
  const rim = TUNING.caddie.rimM;
  let first = Infinity;
  for (let i = 0; i < near.length; i++) {
    if (clipBox(near[i], lp.x, lp.z, ux, uz, len, rim, clip) && clip.s0 < first) first = clip.s0;
  }
  rayHit = first;
  if (first === Infinity) return 0;
  // The wall there, from the ground up: the top of what stands on the ground, the bottom of any lintel.
  let sill = 0, head = Infinity;
  for (let i = 0; i < near.length; i++) {
    const b = near[i];
    if (!clipBox(b, lp.x, lp.z, ux, uz, len, rim, clip) || clip.s0 > first + DEPTH_M) continue;
    if (b.bottom > 0.3) head = Math.min(head, b.bottom);
    else sill = Math.max(sill, b.top);
  }
  return head - sill >= BAND_M && head < Infinity ? 1 : 2;
}

/**
 * Openings toward `B` within `maxD` m of the lie, nearest the straight line first. The returned
 * array is reused by the next call.
 */
export function wallOpenings(w: HoleWorld, lp: Vec3, B: Vec3, maxD: number): Opening[] {
  const len = Math.min(maxD, dist2D(lp.x, lp.z, B.x, B.z));
  let n = 0;
  found.length = 0;
  if (len < 2) return found;
  w.wallsNear(lp.x, lp.z, len + 1, near);
  const bearing = dirToHeading(B.x - lp.x, B.z - lp.z);
  const step = (STEP_DEG * Math.PI) / 180;
  const h0 = bearing - (FAN_DEG * Math.PI) / 180;
  for (let i = 0; i < rays.length; i++) {
    const h = h0 + i * step;
    rays[i] = castRay(lp, Math.sin(h), -Math.cos(h), len);
    rayAt[i] = rayHit;
  }
  near.length = 0;
  for (let i = 1; i < rays.length - 1; i++) {
    if (rays[i] === 2 || rays[i - 1] !== 2) continue;
    // A run of rays that get through, from i to j - 1, with a wall on both sides.
    let j = i;
    while (j < rays.length && rays[j] !== 2) j++;
    if (j >= rays.length) break;
    const at = Math.min(rayAt[i - 1], rayAt[j]);
    const width = (j - i) * step * at;
    if (width <= MAX_WIDTH_M && width >= 2 * TUNING.caddie.rimM + 0.2) {
      let o = pool[n];
      if (!o) {
        o = { heading: 0, at: 0, width: 0 };
        pool.push(o);
      }
      n++;
      o.heading = h0 + ((i + j - 1) / 2) * step;
      o.at = at;
      o.width = width;
      found.push(o);
    }
    i = j;
  }
  found.sort((a, b) => Math.abs(a.heading - bearing) - Math.abs(b.heading - bearing));
  return found;
}
