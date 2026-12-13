/**
 * Fitting a grown tree variant to a TreeInstance, so the drawn tree has the trunk, height, and
 * crown that physics collides with. Node-safe.
 *
 * A variant vertex carries its skeleton point (`center`: the ring center for bark, the attach
 * point for a leaf card) and its offset from it. The skeleton is mapped per instance:
 *   - sideways by kC, so the crown radius matches;
 *   - crown points vertically by cA·y + cB, so the crown spans canopyBottom..height;
 *   - trunk points vertically by tA·y, ending where the crown expects the trunk top.
 * Offsets are scaled uniformly: bark by kT (trunk-thick rings) blending to kB (twigs), leaf cards
 * by kL. Joints stay joined because every branch starts on the trunk axis, which both maps keep.
 *
 * TREE_FIT_GLSL is the same transform for the vertex shader. Keep the two in step.
 */
import type { TreeInstance } from '../../core/types';

export interface TreeMetrics {
  /** Trunk ring heights (ascending) and radii, in variant units. */
  trunkY: Float32Array;
  trunkR: Float32Array;
  trunkTop: number;
  hasCrown: boolean;
  /**
   * Crown extent as tables over RATIOS. A leaf vertex is its attach point plus an offset, and
   * offsets scale differently from attach points, so the extent depends on the ratio:
   * crownBottom/Top[i] are the 1st percentile and the top of (cy + oy·r) with r = kL / cA;
   * crownRadius[i] is the 95th percentile of |c.xz + o.xz·r| with r = kL / kC.
   */
  crownBottom: Float32Array;
  crownTop: Float32Array;
  crownRadius: Float32Array;
}

/** Offset-to-center scale ratios the crown tables are sampled at. */
export const RATIOS = [0.25, 0.4, 0.6, 0.8, 1, 1.25, 1.6, 2, 2.5, 3.2, 4];

function atRatio(table: Float32Array, r: number): number {
  const n = RATIOS.length;
  if (r <= RATIOS[0]) return table[0];
  if (r >= RATIOS[n - 1]) return table[n - 1];
  for (let i = 1; i < n; i++) {
    if (r <= RATIOS[i]) {
      const t = Math.log(r / RATIOS[i - 1]) / Math.log(RATIOS[i] / RATIOS[i - 1]);
      return table[i - 1] + (table[i] - table[i - 1]) * t;
    }
  }
  return table[n - 1];
}

export interface TreeFit {
  kC: number;
  cA: number;
  cB: number;
  tA: number;
  kT: number;
  kB: number;
  kL: number;
  /** Instance height (m), for wind. */
  H: number;
}

/** Height (m) where trunk radius is measured, as foresters do. */
export const CHEST_HEIGHT_M = 1.3;

export function trunkRadiusAt(m: TreeMetrics, y: number): number {
  const ys = m.trunkY;
  const rs = m.trunkR;
  const n = ys.length;
  if (n === 0) return 0;
  if (y <= ys[0]) return rs[0];
  for (let i = 1; i < n; i++) {
    if (y <= ys[i]) {
      const t = (y - ys[i - 1]) / Math.max(1e-9, ys[i] - ys[i - 1]);
      return rs[i - 1] + (rs[i] - rs[i - 1]) * t;
    }
  }
  return rs[n - 1];
}

type Size = Pick<TreeInstance, 'height' | 'trunkRadius' | 'canopyRadius' | 'canopyBottom' | 'archetype'>;

export function fitTree(m: TreeMetrics, inst: Size, out: TreeFit = { kC: 1, cA: 1, cB: 0, tA: 1, kT: 1, kB: 1, kL: 1, H: 1 }): TreeFit {
  const H = Math.max(0.2, inst.height);
  out.H = H;
  if (!m.hasCrown || inst.canopyRadius <= 0) {
    // Snag: one uniform vertical map for everything.
    const tA = H / Math.max(1e-6, m.trunkTop);
    out.tA = tA;
    out.cA = tA;
    out.cB = 0;
    const chestY = Math.min(m.trunkTop, CHEST_HEIGHT_M / tA);
    out.kT = inst.trunkRadius / Math.max(1e-6, trunkRadiusAt(m, chestY));
    out.kC = Math.sqrt(out.kT * tA);
    out.kB = out.kT;
    out.kL = tA;
    return out;
  }
  const B = Math.min(Math.max(0, inst.canopyBottom), H * 0.92);
  // Cards scale with the crown's overall size (kS), which depends on kC and cA, which depend on
  // how far the cards reach. A few rounds settle it.
  let lambda = 1;
  let mu = 1;
  let cA = 1;
  let cB = 0;
  let kC = 1;
  let kS = 1;
  for (let it = 0; it < 5; it++) {
    const bottom = atRatio(m.crownBottom, lambda);
    const top = atRatio(m.crownTop, lambda);
    cA = (H - B) / Math.max(1e-6, top - bottom);
    cB = B - bottom * cA;
    kC = inst.canopyRadius / Math.max(1e-6, atRatio(m.crownRadius, mu));
    kS = Math.cbrt(kC * kC * cA);
    lambda = kS / cA;
    mu = kS / kC;
  }
  // The trunk ends where the crown map puts its top, kept inside the tree.
  const topMapped = Math.min(H, Math.max(H * 0.15, cA * m.trunkTop + cB));
  const tA = topMapped / Math.max(1e-6, m.trunkTop);
  // Shrubs shorter than chest height are measured at their base.
  const chestY = Math.min(m.trunkTop * 0.5, CHEST_HEIGHT_M / tA);
  const kT = inst.trunkRadius / Math.max(1e-6, trunkRadiusAt(m, chestY));
  out.kC = kC;
  out.cA = cA;
  out.cB = cB;
  out.tA = tA;
  out.kT = kT;
  out.kB = Math.sqrt(kT * kS);
  out.kL = kS;
  return out;
}

/** Vertex kinds. Trunk rings use the trunk's vertical map; branches and leaves use the crown's. */
export const KIND_TRUNK = 1;
export const KIND_BRANCH = 0;

/**
 * CPU twin of TREE_FIT_GLSL. `weight` is the bark thickness blend (1 trunk-thick, 0 twig);
 * leaves pass `leaf = true`.
 */
export function fitPoint(
  f: TreeFit,
  px: number, py: number, pz: number,
  cx: number, cy: number, cz: number,
  trunk: number, weight: number, leaf: boolean,
  out: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  let yc = f.cA * cy + f.cB;
  yc = yc + (f.tA * cy - yc) * trunk;
  const os = leaf ? f.kL : f.kB + (f.kT - f.kB) * weight;
  out.x = cx * f.kC + (px - cx) * os;
  out.y = Math.max(yc, MIN_CENTER_Y) + (py - cy) * os;
  out.z = cz * f.kC + (pz - cz) * os;
  return out;
}

/** Keeps a stretched crown from mapping branch bases underground. */
const MIN_CENTER_Y = -0.6;

/**
 * Vertex shader code. Expects attributes `aCenter` (vec3), and for bark `aWood` (vec2: trunk flag,
 * thickness weight); instanced `iFitA` = (kC, cA, cB, tA) and `iFitB` = (kT, kB, kL, H).
 * Define ACE_LEAF for leaf cards.
 */
export const TREE_FIT_GLSL = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 iFitA;
attribute vec4 iFitB;
#ifndef ACE_LEAF
attribute vec2 aWood;
#endif
vec3 aceTreeFit( vec3 p ) {
  vec3 c = aCenter;
  float yc = iFitA.y * c.y + iFitA.z;
  #ifdef ACE_LEAF
    float os = iFitB.z;
  #else
    yc = mix( yc, iFitA.w * c.y, aWood.x );
    float os = mix( iFitB.y, iFitB.x, aWood.y );
  #endif
  return vec3( c.x * iFitA.x, max( yc, ${MIN_CENTER_Y.toFixed(2)} ), c.z * iFitA.x ) + ( p - c ) * os;
}
`;

/* ─────────────────────────────── Measuring ───────────────────────────── */

/** Metrics from built geometry: trunk rings and LOD0 leaf vertices with their attach points. */
export function measureVariant(trunkY: Float32Array, trunkR: Float32Array, leafPos: Float32Array | null, leafCenter: Float32Array | null): TreeMetrics {
  const trunkTop = trunkY.length ? trunkY[trunkY.length - 1] : 0;
  const k = RATIOS.length;
  const crownBottom = new Float32Array(k);
  const crownTop = new Float32Array(k).fill(trunkTop);
  const crownRadius = new Float32Array(k);
  if (!leafPos || !leafCenter || leafPos.length === 0) {
    return { trunkY, trunkR, trunkTop, hasCrown: false, crownBottom, crownTop, crownRadius };
  }
  const n = leafPos.length / 3;
  const ys = new Float32Array(n);
  const rs = new Float32Array(n);
  for (let j = 0; j < k; j++) {
    const r = RATIOS[j];
    for (let i = 0; i < n; i++) {
      const cx = leafCenter[i * 3];
      const cy = leafCenter[i * 3 + 1];
      const cz = leafCenter[i * 3 + 2];
      ys[i] = cy + (leafPos[i * 3 + 1] - cy) * r;
      rs[i] = Math.hypot(cx + (leafPos[i * 3] - cx) * r, cz + (leafPos[i * 3 + 2] - cz) * r);
    }
    ys.sort();
    rs.sort();
    crownBottom[j] = percentile(ys, 0.01);
    crownTop[j] = ys[n - 1];
    crownRadius[j] = percentile(rs, 0.95);
  }
  return { trunkY, trunkR, trunkTop, hasCrown: true, crownBottom, crownTop, crownRadius };
}

export function percentile(sorted: Float32Array | number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const i = Math.min(n - 1, Math.max(0, Math.round((n - 1) * p)));
  return sorted[i];
}
