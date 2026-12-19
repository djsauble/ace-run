/**
 * Tree skeletons: branch rings and leaf placements, before any mesh is built. ez-tree grows most
 * species; snags, shrubs, sage, and ferns come from small generators here. Node-safe: three math
 * only, so tests can grow every variant without a browser.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import type { Rng } from '../../core/rng';

export interface SkBranch {
  level: number;
  /** Ring count. */
  n: number;
  /** Ring centers, n × xyz. */
  c: Float32Array;
  /** Ring radii. */
  r: Float32Array;
  /** Unit vector from each center toward the ring's first vertex, n × xyz. Keeps bark from twisting. */
  ref: Float32Array;
}

export interface Skeleton {
  branches: SkBranch[];
  /** Per leaf: x, y, z, qx, qy, qz, qw, size. The card grows from (x, y, z) along its local +Y. */
  leaves: Float32Array;
  leafCount: number;
}

/** The parts of ez-tree's options a preset sets. Units are ez-tree's own, not meters. */
export interface EzPreset {
  type: 'deciduous' | 'evergreen';
  branch: {
    levels: number;
    angle: Record<number, number>;
    children: Record<number, number>;
    force: { direction: { x: number; y: number; z: number }; strength: number };
    gnarliness: Record<number, number>;
    length: Record<number, number>;
    radius: Record<number, number>;
    sections: Record<number, number>;
    segments: Record<number, number>;
    start: Record<number, number>;
    taper: Record<number, number>;
    twist: Record<number, number>;
  };
  leaves: { billboard: 'single' | 'double'; angle: number; count: number; start: number; size: number; sizeVariance: number };
}

export type EzModule = typeof import('@dgreenheck/ez-tree');

interface EzBranch { sectionCount: number; segmentCount: number; level: number }

interface EzInternals {
  options: { seed: number; copy(source: unknown): void; leaves: { size: number; sizeVariance: number } };
  rng: { random(max?: number, min?: number): number };
  branches: { verts: number[] };
  generate(): void;
  generateBranch(b: EzBranch): void;
  generateLeaf(origin: Vector3, orientation: Euler): void;
  createBranchesGeometry(): void;
  createLeavesGeometry(): void;
  createTrellis(): void;
}

/**
 * Grow one ez-tree and keep only its structure. Rings are read back from the vertices ez-tree
 * writes; leaves are recorded where ez-tree would place them. Its own meshes are never built.
 */
export function growEz(ez: EzModule, preset: EzPreset, seed: number): Skeleton {
  const tree = new ez.Tree() as unknown as EzInternals;
  tree.options.copy(preset);
  tree.options.seed = seed;
  tree.createBranchesGeometry = () => {};
  tree.createLeavesGeometry = () => {};
  tree.createTrellis = () => {};

  const branches: SkBranch[] = [];
  const leaves: number[] = [];
  const growBranch = tree.generateBranch.bind(tree);
  tree.generateBranch = (b: EzBranch) => {
    const start = tree.branches.verts.length;
    growBranch(b);
    branches.push(readRings(tree.branches.verts, start, b.sectionCount + 1, b.segmentCount, b.level));
  };
  const q = new Quaternion();
  tree.generateLeaf = (origin: Vector3, orientation: Euler) => {
    const lv = tree.options.leaves;
    // Same draw ez-tree makes, so the rest of its random stream is unchanged.
    const size = lv.size * (1 + tree.rng.random(lv.sizeVariance, -lv.sizeVariance));
    q.setFromEuler(orientation);
    leaves.push(origin.x, origin.y, origin.z, q.x, q.y, q.z, q.w, size);
  };
  tree.generate();
  return { branches, leaves: new Float32Array(leaves), leafCount: leaves.length / 8 };
}

function readRings(verts: number[], start: number, rings: number, segments: number, level: number): SkBranch {
  const c = new Float32Array(rings * 3);
  const r = new Float32Array(rings);
  const ref = new Float32Array(rings * 3);
  const stride = (segments + 1) * 3;
  for (let i = 0; i < rings; i++) {
    const base = start + i * stride;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let j = 0; j < segments; j++) {
      cx += verts[base + j * 3];
      cy += verts[base + j * 3 + 1];
      cz += verts[base + j * 3 + 2];
    }
    cx /= segments;
    cy /= segments;
    cz /= segments;
    const dx = verts[base] - cx;
    const dy = verts[base + 1] - cy;
    const dz = verts[base + 2] - cz;
    const len = Math.hypot(dx, dy, dz);
    c[i * 3] = cx;
    c[i * 3 + 1] = cy;
    c[i * 3 + 2] = cz;
    r[i] = len;
    if (len > 1e-6) {
      ref[i * 3] = dx / len;
      ref[i * 3 + 1] = dy / len;
      ref[i * 3 + 2] = dz / len;
    } else if (i > 0) {
      ref[i * 3] = ref[i * 3 - 3];
      ref[i * 3 + 1] = ref[i * 3 - 2];
      ref[i * 3 + 2] = ref[i * 3 - 1];
    } else {
      ref[0] = 1;
    }
  }
  return { level, n: rings, c, r, ref };
}

/* ───────────────────────────── Own generators ─────────────────────────── */

/** Builds a branch from a polyline of centers and radii. */
export function branchFromPolyline(level: number, pts: number[], radii: number[]): SkBranch {
  const n = radii.length;
  const c = new Float32Array(pts);
  const r = new Float32Array(radii);
  const ref = new Float32Array(n * 3);
  const d = new Vector3();
  const e = new Vector3();
  const up = new Vector3();
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    d.set(c[b * 3] - c[a * 3], c[b * 3 + 1] - c[a * 3 + 1], c[b * 3 + 2] - c[a * 3 + 2]).normalize();
    // A fixed world hint, carried along so the bark seam does not spin.
    if (i === 0) up.set(Math.abs(d.y) < 0.9 ? 0 : 1, Math.abs(d.y) < 0.9 ? 1 : 0, 0);
    else up.set(ref[i * 3 - 3], ref[i * 3 - 2], ref[i * 3 - 1]);
    e.copy(up).addScaledVector(d, -up.dot(d));
    if (e.lengthSq() < 1e-8) e.set(1, 0, 0).addScaledVector(d, -d.x);
    e.normalize();
    ref[i * 3] = e.x;
    ref[i * 3 + 1] = e.y;
    ref[i * 3 + 2] = e.z;
  }
  return { level, n, c, r, ref };
}

/**
 * A dead standing trunk: tapered, leaning a little, with a broken top and a few broken limb stubs.
 * Units are meters for a 15 m snag.
 */
export function growSnag(rng: Rng): Skeleton {
  const branches: SkBranch[] = [];
  const H = 15;
  const R0 = 0.42;
  const rings = 16;
  const pts: number[] = [];
  const radii: number[] = [];
  const leanX = rng.range(-0.035, 0.035);
  const leanZ = rng.range(-0.035, 0.035);
  // The top broke off: the last ring is a jagged stump, not a point.
  const topR = R0 * rng.range(0.35, 0.5);
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 1);
    const y = t * H;
    const wob = 0.1 * Math.sin(t * 7 + rng.next() * 0.3);
    pts.push(leanX * y + wob * t, y, leanZ * y + wob * 0.5 * t);
    const r = R0 + (topR - R0) * Math.pow(t, 0.8);
    radii.push(i === rings - 1 ? r * 0.55 : r * (1 + 0.06 * Math.sin(i * 2.3)));
  }
  branches.push(branchFromPolyline(0, pts, radii));
  // Broken limbs: short, a few long, most pointing down and out.
  const stubs = 7 + rng.int(6);
  for (let k = 0; k < stubs; k++) {
    const t = rng.range(0.3, 0.95);
    const y = t * H;
    const ang = rng.range(0, Math.PI * 2);
    const long = rng.next() < 0.3;
    const len = (long ? rng.range(1.6, 3.2) : rng.range(0.3, 1.1)) * (1.1 - t * 0.4);
    const droop = rng.range(-0.5, 0.15);
    const bx = leanX * y;
    const bz = leanZ * y;
    const rr = (R0 + (topR - R0) * t) * rng.range(0.18, 0.32);
    const sp: number[] = [];
    const sr: number[] = [];
    for (let i = 0; i < 4; i++) {
      const s = i / 3;
      sp.push(bx + Math.cos(ang) * len * s, y + (droop + 0.15) * len * s, bz + Math.sin(ang) * len * s);
      sr.push(rr * (1 - 0.55 * s));
    }
    branches.push(branchFromPolyline(1, sp, sr));
  }
  return { branches, leaves: new Float32Array(0), leafCount: 0 };
}

export interface ClusterSpec {
  /** Stems from the base. */
  stems: [number, number];
  /** Leaf cards. */
  cards: number;
  /** Card size (m) for a 1 m tall, 1 m radius plant. */
  cardSize: number;
  /** How far the cards hang from upright (0 upright .. 1 flat out). */
  spread: number;
  /** Stem radius (m). */
  stemRadius: number;
}

/**
 * A low leafy dome: a few woody stems and cards scattered through a half-ellipsoid of radius 1
 * and height 1, facing outward. Used for shrubs and sage.
 */
export function growCluster(rng: Rng, spec: ClusterSpec): Skeleton {
  const branches: SkBranch[] = [];
  const stems = spec.stems[0] + rng.int(spec.stems[1] - spec.stems[0] + 1);
  // The first stem is the plant's main stem, used for its trunk radius.
  for (let s = 0; s < stems; s++) {
    const ang = rng.range(0, Math.PI * 2);
    const tilt = s === 0 ? rng.range(0, 0.15) : rng.range(0.35, 0.9);
    // Stems stay inside the leaf dome.
    const len = s === 0 ? 0.55 : rng.range(0.35, 0.6);
    const pts: number[] = [];
    const radii: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const out = Math.sin(tilt) * len * t * (1 + 0.3 * t);
      pts.push(Math.cos(ang) * out, Math.cos(tilt) * len * t - 0.05, Math.sin(ang) * out);
      radii.push(spec.stemRadius * (s === 0 ? 1 : 0.7) * (1 - 0.75 * t));
    }
    branches.push(branchFromPolyline(s === 0 ? 0 : 1, pts, radii));
  }
  const leaves = new Float32Array(spec.cards * 8);
  const q = new Quaternion();
  const e = new Euler();
  for (let i = 0; i < spec.cards; i++) {
    // Uniform in a half-ellipsoid, biased toward the shell where leaves catch light.
    const u = rng.next();
    const az = rng.range(0, Math.PI * 2);
    const el = Math.acos(1 - u) * 0.95;
    const shell = Math.pow(rng.next(), 0.35);
    const rad = shell * Math.sin(el);
    const x = Math.cos(az) * rad * 0.82;
    const z = Math.sin(az) * rad * 0.82;
    const y = Math.max(0.02, Math.cos(el) * shell * 0.8);
    const size = spec.cardSize * rng.range(0.75, 1.2);
    // Lean outward from the center so the card's top points away from the core.
    e.set(rng.range(-0.3, 0.3) + spec.spread * (0.5 + 0.5 * Math.sin(el)) * 1.2, az + Math.PI / 2 + rng.range(-0.4, 0.4), 0, 'YXZ');
    q.setFromEuler(e);
    // Rotate so local +Y leans toward the outward direction.
    const lean = new Quaternion().setFromAxisAngle(new Vector3(-Math.sin(az), 0, Math.cos(az)), -spec.spread * Math.sin(el) * 1.1);
    q.premultiply(lean);
    leaves.set([x, y, z, q.x, q.y, q.z, q.w, size], i * 8);
  }
  return { branches, leaves, leafCount: spec.cards };
}

export interface BrushSpec {
  /** Canes from the ground. */
  canes: [number, number];
  /** Leaf cards. */
  cards: number;
  /** Card size (m) for a 1 m tall, 1 m radius plant. */
  cardSize: number;
  /** How far the canes bow over: 0 stand up, 1 arch right over to their tips. */
  arch: number;
  /** Cane radius at the ground (m). */
  stemRadius: number;
}

/**
 * Wild brush: many thin canes rooted across a patch of ground, bowing outward, in leaf from knee
 * height to their tips, with more leaf filling the mass between them. No trunk to speak of and no
 * tidy dome. Fits a half-ellipsoid of radius 1 and height 1, as growCluster does.
 */
export function growBrush(rng: Rng, spec: BrushSpec): Skeleton {
  const branches: SkBranch[] = [];
  // A stub at the middle stands in for a trunk: the instance's trunk radius scales from it.
  branches.push(branchFromPolyline(0, [0, -0.05, 0, 0, 0.02, 0, 0, 0.06, 0], [spec.stemRadius, spec.stemRadius * 0.8, spec.stemRadius * 0.4]));
  const count = spec.canes[0] + rng.int(spec.canes[1] - spec.canes[0] + 1);
  const STEPS = 6;
  const canes: number[][] = [];
  for (let s = 0; s < count; s++) {
    const rootA = rng.range(0, Math.PI * 2);
    const rootR = Math.sqrt(rng.next()) * 0.42;
    // Leaning outward, more or less.
    const out = rootA + rng.range(-1, 1);
    const top = rng.range(0.55, 1);
    const reach = rng.range(0.2, 0.5) * (0.5 + spec.arch);
    const droop = spec.arch * rng.range(0.15, 0.45);
    const pts: number[] = [];
    const radii: number[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const side = reach * t * t;
      // Up fast, then over: the tip hangs below the cane's crest when it arches.
      const y = top * (1 - Math.pow(1 - t, 1.7)) - top * droop * Math.pow(t, 4) - 0.04;
      pts.push(Math.cos(rootA) * rootR + Math.cos(out) * side, y, Math.sin(rootA) * rootR + Math.sin(out) * side);
      radii.push(spec.stemRadius * 0.32 * (1 - 0.75 * t));
    }
    canes.push(pts);
    branches.push(branchFromPolyline(1, pts, radii));
  }
  const leaves = new Float32Array(spec.cards * 8);
  const q = new Quaternion();
  const e = new Euler();
  const lean = new Quaternion();
  const axis = new Vector3();
  for (let i = 0; i < spec.cards; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (rng.next() < 0.58) {
      // Along a cane, thickest toward its tip.
      const pts = canes[rng.int(canes.length)];
      const f = (0.12 + 0.88 * Math.sqrt(rng.next())) * STEPS;
      const k = Math.min(STEPS - 1, Math.floor(f));
      const u = f - k;
      x = pts[k * 3] + (pts[k * 3 + 3] - pts[k * 3]) * u + rng.range(-0.1, 0.1);
      y = pts[k * 3 + 1] + (pts[k * 3 + 4] - pts[k * 3 + 1]) * u + rng.range(-0.06, 0.08);
      z = pts[k * 3 + 2] + (pts[k * 3 + 5] - pts[k * 3 + 2]) * u + rng.range(-0.1, 0.1);
    } else {
      // Filling the mass, down to the ground at its skirt.
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * 0.9;
      x = Math.cos(a) * r;
      z = Math.sin(a) * r;
      y = rng.range(0, 0.7) * Math.sqrt(Math.max(0.05, 1 - r * r));
    }
    y = Math.max(0.02, y);
    const az = Math.atan2(z, x) + rng.range(-0.8, 0.8);
    const tilt = rng.range(0.2, 1.1);
    e.set(rng.range(-0.4, 0.4), az + Math.PI / 2 + rng.range(-0.5, 0.5), 0, 'YXZ');
    q.setFromEuler(e);
    lean.setFromAxisAngle(axis.set(-Math.sin(az), 0, Math.cos(az)), -tilt);
    q.premultiply(lean);
    leaves.set([x, y, z, q.x, q.y, q.z, q.w, spec.cardSize * rng.range(0.7, 1.25)], i * 8);
  }
  return { branches, leaves, leafCount: spec.cards };
}

/* ──────────────────────────────── Shaping ────────────────────────────── */

export type CrownShape = 'cone' | 'ellipsoid' | 'dome';

/**
 * Pull the crown toward the shape physics uses: a cone for conifers, an ellipsoid for broadleafs.
 * Each height band is scaled sideways toward the target outline by `strength` (0 none, 1 full),
 * so the tree keeps its own ragged edge but does not reach far outside what a disc collides with.
 * The trunk is left alone.
 */
export function conformCrown(sk: Skeleton, shape: CrownShape, strength: number): void {
  if (sk.leafCount === 0 || strength <= 0) return;
  const L = sk.leaves;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sk.leafCount; i++) {
    const y = L[i * 8 + 1];
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const span = Math.max(1e-6, maxY - minY);
  const BANDS = 10;
  const ext: number[][] = Array.from({ length: BANDS }, () => []);
  for (let i = 0; i < sk.leafCount; i++) {
    const u = (L[i * 8 + 1] - minY) / span;
    const b = Math.min(BANDS - 1, Math.floor(u * BANDS));
    ext[b].push(Math.hypot(L[i * 8], L[i * 8 + 2]) + L[i * 8 + 7] * 0.5);
  }
  const env = ext.map((list) => {
    if (list.length === 0) return 0;
    list.sort((a, b) => a - b);
    return list[Math.floor((list.length - 1) * 0.9)];
  });
  const peak = Math.max(...env);
  const target = (u: number) => {
    if (shape === 'cone') return peak * Math.max(0.03, Math.pow(1 - u, 1.15));
    const t = 2 * u - 1;
    const e = Math.sqrt(Math.max(0, 1 - t * t));
    return peak * Math.max(0.15, shape === 'dome' ? Math.sqrt(e) : e);
  };
  const factor = new Float32Array(BANDS);
  for (let b = 0; b < BANDS; b++) {
    const u = (b + 0.5) / BANDS;
    const want = env[b] > 1e-6 ? target(u) / env[b] : 1;
    factor[b] = Math.min(1.5, Math.max(0.35, 1 + (want - 1) * strength));
  }
  const f = (y: number) => {
    const u = ((y - minY) / span) * BANDS - 0.5;
    const b0 = Math.max(0, Math.min(BANDS - 1, Math.floor(u)));
    const b1 = Math.min(BANDS - 1, b0 + 1);
    const t = Math.max(0, Math.min(1, u - b0));
    return factor[b0] + (factor[b1] - factor[b0]) * t;
  };
  for (let i = 0; i < sk.leafCount; i++) {
    const k = f(L[i * 8 + 1]);
    L[i * 8] *= k;
    L[i * 8 + 2] *= k;
    if (shape === 'cone') {
      // Smaller shoots toward the leader, so cards do not stick out of the narrow top.
      const u = (L[i * 8 + 1] - minY) / span;
      const t = Math.max(0, Math.min(1, (u - 0.45) / 0.55));
      L[i * 8 + 7] *= 1 - strength * 0.6 * t * t * (3 - 2 * t);
    }
  }
  for (const br of sk.branches) {
    if (br.level === 0) continue;
    for (let i = 0; i < br.n; i++) {
      const k = f(br.c[i * 3 + 1]);
      br.c[i * 3] *= k;
      br.c[i * 3 + 2] *= k;
    }
  }
}
