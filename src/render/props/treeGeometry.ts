/**
 * Meshes from skeletons: bark tubes and leaf cards as plain typed arrays, at several levels of
 * detail. Node-safe, so tests can measure exactly what the GPU will draw.
 */
import { Quaternion, Vector3 } from 'three';
import { KIND_BRANCH, KIND_TRUNK, measureVariant, type TreeMetrics } from './treeFit';
import type { Skeleton } from './skeleton';

export interface WoodArrays {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  center: Float32Array;
  /** Per vertex: trunk flag, thickness weight. */
  wood: Float32Array;
  index: Uint32Array;
}

export interface LeafArrays {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  center: Float32Array;
  /** Per-vertex ambient shade: cards deep inside the crown see less sky. */
  shade: Float32Array;
  index: Uint32Array;
}

export interface LodSpec {
  /** Radial segments by branch level (index clamped to the last entry). */
  segments: number[];
  /** Keep every n-th ring by level. */
  ringStep: number[];
  /** Deepest branch level drawn. */
  maxLevel: number;
  /** Drop branches whose base is thinner than this fraction of the trunk base. */
  minRadiusFrac: number;
  /** Fraction of leaf cards kept, and how much each kept card grows to cover for the rest. */
  leafKeep: number;
  leafGrow: number;
  /** 2 for crossed cards, 1 for single. */
  leafCross: number;
  /** Small crowns (shrubs) keep at least this many cards, to hold their shape. */
  minCards: number;
  /**
   * Branch rings are dropped where the limb runs straight: while every skipped ring's center stays
   * within this many of its own radii of the straight tube, and its radius within a fifth. 0 keeps
   * every ring the step allows. Trunks keep theirs: they carry the flare and the collider's taper.
   */
  straightTol: number;
}

/**
 * Display levels, near to far. A farther crown has fewer, larger cards, each kept where the middle
 * of its original was; its limbs shrink to the trunk and the thickest branches.
 */
export const LOD_SPECS: LodSpec[] = [
  // Full detail: every limb but the finest twigs, which the leaf cards already show.
  { segments: [10, 5, 3], ringStep: [1, 1, 2], maxLevel: 2, minRadiusFrac: 0, leafKeep: 1, leafGrow: 1, leafCross: 1, minCards: 24, straightTol: 0.25 },
  { segments: [6, 3], ringStep: [2, 6], maxLevel: 1, minRadiusFrac: 0.12, leafKeep: 0.22, leafGrow: 1.95, leafCross: 1, minCards: 24, straightTol: 0.6 },
  { segments: [5, 3], ringStep: [3, 6], maxLevel: 1, minRadiusFrac: 0.3, leafKeep: 0.1, leafGrow: 3.0, leafCross: 1, minCards: 24, straightTol: 1 },
  { segments: [4], ringStep: [5], maxLevel: 0, minRadiusFrac: 1, leafKeep: 0.05, leafGrow: 4.0, leafCross: 1, minCards: 24, straightTol: 0 },
];

/** Shadow casters in the fine, near cascades: denser than the mid display level, since near shadows show every gap. */
export const SHADOW_SPEC: LodSpec = { segments: [6, 3], ringStep: [2, 6], maxLevel: 1, minRadiusFrac: 0.12, leafKeep: 0.36, leafGrow: 1.6, leafCross: 1, minCards: 24, straightTol: 0.6 };

export interface BuildLook {
  /** Meters per variant unit at the species' typical size: sets bark tiling and the buried base. */
  metersPerUnit: number;
  /** Extra trunk radius at the ground, as a fraction, and how high it reaches (m). */
  flare: number;
  flareHeightM: number;
  /** Bark texture tile size (m). */
  barkTileM: number;
  /** Card width over height. */
  cardAspect: number;
  /** Card size multiplier. */
  cardScale: number;
  /** How much leaf normals bend toward the crown's outward direction (0..1). */
  leafRound: number;
}

export interface LodGeometry { wood: WoodArrays | null; leaves: LeafArrays | null }

export interface VariantGeometry {
  /** Display levels, as LOD_SPECS. */
  lods: LodGeometry[];
  /** Shadow casters for the near cascades, as SHADOW_SPEC. */
  shadow: LodGeometry;
  metrics: TreeMetrics;
}


export function buildVariant(sk: Skeleton, look: BuildLook, lods: LodSpec[] = LOD_SPECS, shadowSpec: LodSpec = SHADOW_SPEC): VariantGeometry {
  const trunk = sk.branches.find((b) => b.level === 0) ?? null;
  const flareR = (y: number) => 1 + look.flare * Math.exp(-Math.max(0, y * look.metersPerUnit) / Math.max(0.05, look.flareHeightM));
  const out: LodGeometry[] = [];
  const full: { leaves: LeafArrays | null } = { leaves: null };
  const level = (spec: LodSpec, li: number): LodGeometry => {
    const wood = buildWood(sk, spec, look, flareR);
    const leaves = sk.leafCount > 0 ? buildLeaves(sk, spec, look, li) : null;
    if (li === 0) full.leaves = leaves;
    else if (leaves && full.leaves) matchExtent(leaves, full.leaves);
    return { wood, leaves };
  };
  for (let li = 0; li < lods.length; li++) out.push(level(lods[li], li));
  const shadow = level(shadowSpec, 1);
  const leafLod0 = full.leaves;
  const ty: number[] = [];
  const tr: number[] = [];
  if (trunk) {
    for (let i = 0; i < trunk.n; i++) {
      const y = trunk.c[i * 3 + 1];
      ty.push(y);
      tr.push(trunk.r[i] * flareR(y));
    }
  }
  // Branch tips that poke above the leaves still count toward the tree's height.
  let woodTop = -Infinity;
  for (const b of sk.branches) if (b.level > 0) for (let i = 0; i < b.n; i++) woodTop = Math.max(woodTop, b.c[i * 3 + 1]);
  const metrics = measureVariant(new Float32Array(ty), new Float32Array(tr), leafLod0 ? leafLod0.position : null, leafLod0 ? leafLod0.center : null);
  if (metrics.hasCrown) for (let j = 0; j < metrics.crownTop.length; j++) metrics.crownTop[j] = Math.max(metrics.crownTop[j], woodTop);
  return { lods: out, shadow, metrics };
}

const _d = new Vector3();
const _e1 = new Vector3();
const _e3 = new Vector3();
const _dir = new Vector3();

function buildWood(sk: Skeleton, spec: LodSpec, look: BuildLook, flareR: (y: number) => number): WoodArrays | null {
  const trunk = sk.branches.find((b) => b.level === 0);
  const r0 = trunk ? trunk.r[0] : 1;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const cen: number[] = [];
  const wood: number[] = [];
  const idx: number[] = [];
  const mpu = look.metersPerUnit;
  for (const br of sk.branches) {
    if (br.level > spec.maxLevel) continue;
    if (br.level > 0 && br.r[0] < r0 * spec.minRadiusFrac) continue;
    const lvl = Math.min(br.level, spec.segments.length - 1);
    // Thin limbs are thin on screen too: fewer sides and rings.
    const thin = br.level > 0 && br.r[0] < r0 * 0.15;
    const N = thin ? Math.min(3, spec.segments[lvl]) : spec.segments[lvl];
    const step = Math.max(thin ? 2 : 1, spec.ringStep[Math.min(br.level, spec.ringStep.length - 1)]);
    let rings: number[] = [];
    for (let i = 0; i < br.n; i += step) rings.push(i);
    if (rings[rings.length - 1] !== br.n - 1) rings.push(br.n - 1);
    const isTrunk = br.level === 0;
    if (!isTrunk && spec.straightTol > 0) rings = straighten(br, rings, spec.straightTol);
    // Bury the trunk base so slopes never show daylight under it, nor the tube's end on the
    // downhill side of a thick trunk on a steep bank.
    const bury = isTrunk ? 1.6 / mpu : 0;
    const uRep = Math.max(1, Math.round((2 * Math.PI * br.r[0] * mpu) / look.barkTileM));
    let along = 0;
    let prevX = 0;
    let prevY = 0;
    let prevZ = 0;
    const startVert = pos.length / 3;
    const ringList = bury > 0 ? [-1, ...rings] : rings;
    for (let k = 0; k < ringList.length; k++) {
      const i = Math.max(0, ringList[k]);
      const a = Math.max(0, i - 1);
      const b = Math.min(br.n - 1, i + 1);
      _d.set(br.c[b * 3] - br.c[a * 3], br.c[b * 3 + 1] - br.c[a * 3 + 1], br.c[b * 3 + 2] - br.c[a * 3 + 2]);
      if (_d.lengthSq() < 1e-12) _d.set(0, 1, 0);
      _d.normalize();
      _e1.set(br.ref[i * 3], br.ref[i * 3 + 1], br.ref[i * 3 + 2]);
      _e1.addScaledVector(_d, -_e1.dot(_d));
      if (_e1.lengthSq() < 1e-10) _e1.set(1, 0, 0).addScaledVector(_d, -_d.x);
      _e1.normalize();
      _e3.crossVectors(_d, _e1);
      let cx = br.c[i * 3];
      let cy = br.c[i * 3 + 1];
      let cz = br.c[i * 3 + 2];
      if (ringList[k] < 0) cy -= bury;
      let R = br.r[i];
      if (isTrunk) R *= flareR(cy);
      if (k > 0) along += Math.hypot(cx - prevX, cy - prevY, cz - prevZ);
      prevX = cx;
      prevY = cy;
      prevZ = cz;
      const weight = isTrunk ? 1 : smooth01((R / Math.max(1e-6, r0) - 0.12) / 0.45);
      for (let j = 0; j <= N; j++) {
        const ang = (2 * Math.PI * j) / N;
        _dir.copy(_e1).multiplyScalar(Math.cos(ang)).addScaledVector(_e3, Math.sin(ang));
        pos.push(cx + _dir.x * R, cy + _dir.y * R, cz + _dir.z * R);
        nor.push(_dir.x, _dir.y, _dir.z);
        uv.push((j / N) * uRep, (along * mpu) / look.barkTileM);
        cen.push(cx, cy, cz);
        wood.push(isTrunk ? KIND_TRUNK : KIND_BRANCH, weight);
      }
    }
    const nr = ringList.length;
    for (let k = 0; k < nr - 1; k++) {
      for (let j = 0; j < N; j++) {
        const a = startVert + k * (N + 1) + j;
        const b = a + 1;
        const c = a + (N + 1);
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
  }
  if (idx.length === 0) return null;
  return {
    position: new Float32Array(pos),
    normal: new Float32Array(nor),
    uv: new Float32Array(uv),
    center: new Float32Array(cen),
    wood: new Float32Array(wood),
    index: new Uint32Array(idx),
  };
}

/** Drop rings where the tube between their neighbors stays straight and evenly tapered. */
function straighten(br: Skeleton['branches'][number], rings: number[], tol: number): number[] {
  const out = [rings[0]];
  let a = 0;
  while (a < rings.length - 1) {
    let b = a + 1;
    while (b + 1 < rings.length && fits(br, rings, a, b + 1, tol)) b++;
    out.push(rings[b]);
    a = b;
  }
  return out;
}

/** Do rings strictly between list positions a and b sit on the straight, linearly tapered tube from a to b? */
function fits(br: Skeleton['branches'][number], rings: number[], a: number, b: number, tol: number): boolean {
  const ia = rings[a];
  const ib = rings[b];
  const ax = br.c[ia * 3];
  const ay = br.c[ia * 3 + 1];
  const az = br.c[ia * 3 + 2];
  const dx = br.c[ib * 3] - ax;
  const dy = br.c[ib * 3 + 1] - ay;
  const dz = br.c[ib * 3 + 2] - az;
  const len2 = Math.max(1e-12, dx * dx + dy * dy + dz * dz);
  for (let k = a + 1; k < b; k++) {
    const i = rings[k];
    const px = br.c[i * 3] - ax;
    const py = br.c[i * 3 + 1] - ay;
    const pz = br.c[i * 3 + 2] - az;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / len2));
    const ex = px - dx * t;
    const ey = py - dy * t;
    const ez = pz - dz * t;
    const r = br.r[i];
    if (Math.sqrt(ex * ex + ey * ey + ez * ez) > tol * r) return false;
    const lr = br.r[ia] + (br.r[ib] - br.r[ia]) * t;
    if (Math.abs(lr - r) > 0.2 * r) return false;
  }
  return true;
}

/** Scale a coarser crown so its reach and height span match the full-detail one. */
function matchExtent(lod: LeafArrays, ref: LeafArrays): void {
  const a = extent(lod.position);
  const b = extent(ref.position);
  const kr = b.r / Math.max(1e-6, a.r);
  const ky = (b.top - b.bottom) / Math.max(1e-6, a.top - a.bottom);
  for (const arr of [lod.position, lod.center]) {
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] *= kr;
      arr[i + 1] = b.bottom + (arr[i + 1] - a.bottom) * ky;
      arr[i + 2] *= kr;
    }
  }
}

function extent(pos: Float32Array): { r: number; bottom: number; top: number } {
  const n = pos.length / 3;
  const ys = new Float32Array(n);
  const rs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ys[i] = pos[i * 3 + 1];
    rs[i] = Math.hypot(pos[i * 3], pos[i * 3 + 2]);
  }
  ys.sort();
  rs.sort();
  const at = (s: Float32Array, p: number) => s[Math.min(n - 1, Math.round((n - 1) * p))];
  return { r: at(rs, 0.95), bottom: at(ys, 0.01), top: at(ys, 0.995) };
}

function smooth01(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

const _q = new Quaternion();
const _qc = new Quaternion();
const _v = new Vector3();
const _n = new Vector3();
const _out = new Vector3();
const UP = new Vector3(0, 1, 0);

function buildLeaves(sk: Skeleton, spec: LodSpec, look: BuildLook, lod: number): LeafArrays | null {
  const L = sk.leaves;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxR = 1e-6;
  for (let i = 0; i < sk.leafCount; i++) {
    minY = Math.min(minY, L[i * 8 + 1]);
    maxY = Math.max(maxY, L[i * 8 + 1]);
    maxR = Math.max(maxR, Math.hypot(L[i * 8], L[i * 8 + 2]));
  }
  const midY = (minY + maxY) / 2;
  const halfH = Math.max(1e-6, (maxY - minY) / 2);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const cen: number[] = [];
  const shade: number[] = [];
  const idx: number[] = [];
  const keepEvery = spec.leafKeep >= 1 ? 1 : Math.max(1, Math.min(1 / spec.leafKeep, sk.leafCount / Math.max(1, spec.minCards)));
  let acc = 0;
  for (let i = 0; i < sk.leafCount; i++) {
    // A stable, evenly spread subset: keep a card whenever the running total crosses a whole step.
    if (keepEvery > 1) {
      acc += 1;
      const phase = hash01(i * 7 + lod * 131);
      if (acc + phase * 0.999 < keepEvery) continue;
      acc -= keepEvery;
    }
    const ox = L[i * 8];
    const oy = L[i * 8 + 1];
    const oz = L[i * 8 + 2];
    _q.set(L[i * 8 + 3], L[i * 8 + 4], L[i * 8 + 5], L[i * 8 + 6]);
    const size0 = L[i * 8 + 7] * look.cardScale;
    const size = size0 * spec.leafGrow;
    const W = size * look.cardAspect;
    // A grown card keeps the original card's middle, so thinned crowns stay full instead of trailing.
    const y0 = 0.5 * size0 * (1 - spec.leafGrow);
    const Hh = y0 + size;
    for (let cross = 0; cross < spec.leafCross; cross++) {
      _qc.setFromAxisAngle(UP, (cross * Math.PI) / 2);
      _qc.premultiply(_q);
      const base = pos.length / 3;
      const corners = [
        [-W / 2, Hh, 0, 0, 1],
        [-W / 2, y0, 0, 0, 0],
        [W / 2, y0, 0, 1, 0],
        [W / 2, Hh, 0, 1, 1],
      ];
      // The card's face normal, bent toward the crown's outward direction for soft, round shading.
      _n.set(0, 0, 1).applyQuaternion(_qc);
      const sh = shadeAt(ox, oy, oz, maxR, minY, maxY);
      for (const [lx, ly, lz, u, v] of corners) {
        _v.set(lx, ly, lz).applyQuaternion(_qc);
        const px = ox + _v.x;
        const py = oy + _v.y;
        const pz = oz + _v.z;
        pos.push(px, py, pz);
        uv.push(u, v);
        cen.push(ox, oy, oz);
        shade.push(sh);
        _out.set(px / maxR, ((py - midY) / halfH) * 0.75 + 0.35, pz / maxR);
        if (_out.lengthSq() < 1e-6) _out.set(0, 1, 0);
        _out.normalize();
        // Face normals point either way; use the side that agrees with the outward direction.
        const s = _n.dot(_out) >= 0 ? 1 : -1;
        _out.multiplyScalar(look.leafRound).addScaledVector(_n, s * (1 - look.leafRound)).normalize();
        nor.push(_out.x, _out.y, _out.z);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  if (idx.length === 0) return null;
  return {
    position: new Float32Array(pos),
    normal: new Float32Array(nor),
    uv: new Float32Array(uv),
    center: new Float32Array(cen),
    shade: new Float32Array(shade),
    index: new Uint32Array(idx),
  };
}

/** Ambient shade of a card: those deep inside the crown and low in it see less sky. */
function shadeAt(x: number, y: number, z: number, maxR: number, minY: number, maxY: number): number {
  const rr = Math.hypot(x, z) / maxR;
  const yy = (y - minY) / Math.max(1e-6, maxY - minY);
  return Math.min(1, 0.42 + 0.48 * smooth01((rr - 0.1) / 0.7) + 0.18 * yy);
}

function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
