/**
 * Paved strips (HoleDef.paving). A strip is straight legs drawn with a ruler: square ends, round
 * joins, and no edge noise. The ground across a strip is eased to the strip's own level, so a path
 * climbs and falls along its length but never leans sideways.
 */
import { smoothstep } from '../core/math';
import type { Vec2 } from '../core/types';

/** Beyond a strip's edge the ground eases back to its own shape over this distance (m). */
export const PAVING_SHOULDER_M = 1.5;
/** Spacing of the level samples along a strip (m). */
const SAMPLE_M = 1;
/** Softening of the level blend (m²). */
const SOFT = 1;

export interface PavingModel {
  count: number;
  /**
   * Signed distance from the edge of the nearest strip: negative on the paving, positive off it.
   * Returns `cap` or more where no strip is within `cap` meters.
   */
  margin(x: number, z: number, cap?: number): number;
  /** The height `h` eased toward the level of any strip at the point. */
  ease(x: number, z: number, h: number): number;
}

interface Strip {
  hw: number;
  /** Leg start points and unit directions, and leg lengths. */
  ax: Float64Array;
  az: Float64Array;
  dx: Float64Array;
  dz: Float64Array;
  len: Float64Array;
  legs: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Level samples along the centerline. */
  sx: Float64Array;
  sz: Float64Array;
  sh: Float64Array;
}

export function buildPaving(defs: { path: Vec2[]; width: number }[] | undefined, levelAt: (x: number, z: number) => number): PavingModel | null {
  const strips: Strip[] = [];
  for (const d of defs ?? []) {
    const pts = d.path.filter((p, i) => i === 0 || Math.hypot(p.x - d.path[i - 1].x, p.z - d.path[i - 1].z) > 1e-6);
    if (pts.length < 2 || !(d.width > 0)) continue;
    const legs = pts.length - 1;
    const ax = new Float64Array(legs), az = new Float64Array(legs), dx = new Float64Array(legs), dz = new Float64Array(legs), len = new Float64Array(legs);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const sx: number[] = [], sz: number[] = [], sh: number[] = [];
    for (let i = 0; i < legs; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const l = Math.hypot(b.x - a.x, b.z - a.z);
      ax[i] = a.x; az[i] = a.z; dx[i] = (b.x - a.x) / l; dz[i] = (b.z - a.z) / l; len[i] = l;
      minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
      minZ = Math.min(minZ, a.z, b.z); maxZ = Math.max(maxZ, a.z, b.z);
      const n = Math.max(1, Math.ceil(l / SAMPLE_M));
      for (let k = i === 0 ? 0 : 1; k <= n; k++) {
        const x = a.x + (b.x - a.x) * (k / n);
        const z = a.z + (b.z - a.z) * (k / n);
        sx.push(x); sz.push(z); sh.push(levelAt(x, z));
      }
    }
    const pad = d.width / 2 + PAVING_SHOULDER_M + 1;
    strips.push({
      hw: d.width / 2, ax, az, dx, dz, len, legs,
      minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad,
      sx: Float64Array.from(sx), sz: Float64Array.from(sz), sh: Float64Array.from(sh),
    });
  }
  if (strips.length === 0) return null;

  /** Signed distance to one strip: square at its two ends, round at its joins. */
  const stripMargin = (s: Strip, x: number, z: number): number => {
    let best = Infinity;
    for (let i = 0; i < s.legs; i++) {
      const px = x - s.ax[i];
      const pz = z - s.az[i];
      const a = px * s.dx[i] + pz * s.dz[i];
      const c = Math.abs(-px * s.dz[i] + pz * s.dx[i]) - s.hw;
      let d: number;
      if (a >= 0 && a <= s.len[i]) d = c;
      else {
        const past = a < 0 ? -a : a - s.len[i];
        const end = a < 0 ? i === 0 : i === s.legs - 1;
        // A square end: a box's distance. A join: the round cap of the next leg covers it.
        d = end ? (c > 0 ? Math.hypot(past, c) : past) : Math.hypot(past, c + s.hw) - s.hw;
      }
      if (d < best) best = d;
    }
    return best;
  };

  return {
    count: strips.length,
    margin(x, z, cap = Infinity) {
      let best = cap;
      for (let k = 0; k < strips.length; k++) {
        const s = strips[k];
        if (x < s.minX - cap || x > s.maxX + cap || z < s.minZ - cap || z > s.maxZ + cap) continue;
        const d = stripMargin(s, x, z);
        if (d < best) best = d;
      }
      return best;
    },
    ease(x, z, h) {
      for (let k = 0; k < strips.length; k++) {
        const s = strips[k];
        if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
        const m = stripMargin(s, x, z);
        if (m >= PAVING_SHOULDER_M) continue;
        const wt = 1 - smoothstep(0, PAVING_SHOULDER_M, m);
        // The strip's level here: a soft blend of its centerline heights nearby, which is the same
        // at every point across the strip, so the paving does not lean.
        const reach = s.hw + PAVING_SHOULDER_M + 4;
        const r2 = reach * reach;
        let sw = 0, sy = 0;
        for (let i = 0; i < s.sx.length; i++) {
          const ex = x - s.sx[i];
          const ez = z - s.sz[i];
          const d2 = ex * ex + ez * ez;
          if (d2 > r2) continue;
          let w = 1 / (d2 + SOFT);
          w *= w;
          sw += w;
          sy += w * s.sh[i];
        }
        if (sw > 0) h += (sy / sw - h) * wt;
      }
      return h;
    },
  };
}
