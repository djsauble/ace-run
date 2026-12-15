/**
 * The wood beyond the hole (DESIGN §11, Trees and props). A hole's world holds trees only inside
 * its bounds, so from a green or from above a forest hole would sit in a ribbon of trees on bare
 * ground. This fills the out-of-bounds ground of wooded themes with drawn-only trees: copies of
 * the hole's own trees near its edge (species, sizes, spacing, density), thinning with distance
 * while their crowns grow, so the canopy stays closed from above and fades into the fog from the
 * ground. Nothing here is ever hit: no disc is played from out of bounds. Node-safe.
 */
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, ThemeId, TreeInstance } from '../../core/types';
import { skirtRings } from '../terrain/layers';

interface FarLook {
  /** Density at the bounds, as a share of the hole's own wood near its edge. */
  density: number;
  /** Least reach past the bounds (m). */
  reach: number;
  /** Fill the top-down map's frame, not just a band around the bounds. */
  fillMap: boolean;
  /** Share of the hole's density left at the far end of the reach, and how much a crown grows there. */
  farDensity: number;
  farGrow: number;
}

const LOOKS: Partial<Record<ThemeId, FarLook>> = {
  forest: { density: 0.75, reach: 120, fillMap: true, farDensity: 0.3, farGrow: 2.4 },
  // A park's edge: a light belt of trees, thinning out before the streets.
  urban: { density: 0.35, reach: 45, fillMap: false, farDensity: 0.1, farGrow: 1.1 },
};

/** Trees within this far inside the bounds' edge stand for the hole's wood (m). */
const EDGE_BAND_M = 30;
/** Map frame (see camera/holePlan.ts): margin past the path, and the screen's width over its height. */
const MAP_MARGIN_M = 14;
const MAP_SIDE_PER_ALONG = 1.12 * (16 / 9) * 1.08;
const SPECIES_KEPT = 1;
/** Darts thrown per tree wanted where the wood is thickest. */
const OVERSAMPLE = 2.2;

export interface FarForestOptions {
  /** 0..1: fewer and nearer trees on cheaper tiers. */
  budget?: number;
}

/** The budget a quality tier builds the wood with. */
export function farForestBudget(q: { treeFullDetailM: number }): number {
  return q.treeFullDetailM / 80;
}

/** The wood as plain data the worker can hand over: 12 numbers a tree and the names they index. */
export interface FarForestData {
  budget: number;
  names: string[];
  nums: Float64Array;
}

const PER_TREE = 12;

export function packFarForest(trees: TreeInstance[], budget: number): FarForestData {
  const names: string[] = [];
  const index = (n: string) => {
    let i = names.indexOf(n);
    if (i < 0) i = names.push(n) - 1;
    return i;
  };
  const nums = new Float64Array(trees.length * PER_TREE);
  trees.forEach((t, k) => {
    nums.set([t.id, index(t.species), index(t.archetype), t.x, t.y, t.z, t.height, t.trunkRadius, t.canopyRadius, t.canopyBottom, t.variant, t.rotation], k * PER_TREE);
  });
  return { budget, names, nums };
}

export function unpackFarForest(d: FarForestData): TreeInstance[] {
  const out: TreeInstance[] = [];
  const n = d.nums;
  for (let o = 0; o < n.length; o += PER_TREE) {
    out.push({
      id: n[o], species: d.names[n[o + 1]] as TreeInstance['species'], archetype: d.names[n[o + 2]] as TreeInstance['archetype'],
      x: n[o + 3], y: n[o + 4], z: n[o + 5], height: n[o + 6], trunkRadius: n[o + 7], canopyRadius: n[o + 8], canopyBottom: n[o + 9],
      variant: n[o + 10], rotation: n[o + 11],
    });
  }
  return out;
}

const GIVEN = new WeakMap<HoleWorld, FarForestData>();

/** The wood made elsewhere for this world (the worker's), for the props to take when they build. */
export function giveFarForest(world: HoleWorld, data: FarForestData): void {
  GIVEN.set(world, data);
}

/** The wood given for this world at this budget, once; undefined when none was given. */
export function takeFarForest(world: HoleWorld, budget: number): TreeInstance[] | undefined {
  const d = GIVEN.get(world);
  if (!d || d.budget !== budget) return undefined;
  GIVEN.delete(world);
  return unpackFarForest(d);
}

export function farForestTrees(world: HoleWorld, opts: FarForestOptions = {}): TreeInstance[] {
  const steps = farForestSteps(world, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Darts thrown between the steps of farForestSteps. */
const DARTS_PER_STEP = 2048;

/** The same trees as farForestTrees, made a piece per next(), so a build can spread them over frames. */
export function* farForestSteps(world: HoleWorld, opts: FarForestOptions = {}): Generator<void, TreeInstance[], void> {
  const look = LOOKS[world.theme];
  if (!look) return [];
  const budget = Math.max(0.2, Math.min(1, opts.budget ?? 1));
  const b = world.bounds;
  const inner = (t: TreeInstance) => Math.min(t.x - b.minX, b.maxX - t.x, t.z - b.minZ, b.maxZ - t.z);
  const woody = world.trees.filter((t) => t.archetype !== 'shrub');
  let templates = woody.filter((t) => inner(t) < EDGE_BAND_M);
  if (templates.length < 8) templates = woody;
  if (templates.length === 0) return [];
  const w = b.maxX - b.minX;
  const h = b.maxZ - b.minZ;
  const band = w * h - Math.max(0, w - 2 * EDGE_BAND_M) * Math.max(0, h - 2 * EDGE_BAND_M);
  const edgeDensity = Math.min(0.06, (templates === woody ? woody.length / (w * h) : templates.length / band)) * look.density;
  if (edgeDensity <= 0) return [];
  // Only the wood's commonest species, as one grown variant, so the scenery adds few
  // meshes to draw; past the bounds, in the fog, nobody counts species.
  const tally = new Map<string, number>();
  for (const t of templates) if (t.archetype !== 'snag') tally.set(t.species, (tally.get(t.species) ?? 0) + 1);
  const common = new Set([...tally].sort((p, q) => q[1] - p[1]).slice(0, SPECIES_KEPT).map(([s]) => s));
  templates = templates.filter((t) => common.has(t.species));
  if (templates.length === 0) return [];

  // Where to fill: a band around the bounds, and on wooded themes the map's frame as well.
  const reach = look.reach * (0.6 + 0.4 * budget);
  const frame = look.fillMap ? mapFrame(world) : null;
  let x0 = b.minX - reach, x1 = b.maxX + reach, z0 = b.minZ - reach, z1 = b.maxZ + reach;
  if (frame) {
    for (const [cx, cz] of frame.corners) {
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx);
      z0 = Math.min(z0, cz); z1 = Math.max(z1, cz);
    }
  }
  const farthest = Math.max(reach, frame ? Math.max(b.minX - x0, x1 - b.maxX, b.minZ - z0, z1 - b.maxZ) : reach);

  const rng = createRng(hashSeed('far-forest', world.courseId, world.number));
  const rings = skirtRings(world.theme);
  const out: TreeInstance[] = [];
  // A coarse hash for spacing, as the world's own scatter keeps it.
  const CELL = 8;
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
  const near: TreeInstance[] = [];
  const clear = (x: number, z: number, trunk: number, canopy: number): boolean => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const list = grid.get(key(cx + i, cz + j));
        if (!list) continue;
        for (const k of list) {
          const o = out[k];
          const d = Math.hypot(o.x - x, o.z - z);
          if (d < Math.max(1.2 + o.trunkRadius + trunk, 0.36 * (o.canopyRadius + canopy))) return false;
        }
      }
    }
    return true;
  };

  const area = (x1 - x0) * (z1 - z0);
  const darts = Math.min(80000, Math.ceil(area * edgeDensity * OVERSAMPLE));
  for (let n = 0; n < darts; n++) {
    if (n > 0 && n % DARTS_PER_STEP === 0) yield;
    const x = rng.range(x0, x1);
    const z = rng.range(z0, z1);
    const roll = rng.next();
    const pick = rng.int(templates.length);
    const jitter = rng.range(0.85, 1.15);
    const rot = rng.range(0, Math.PI * 2);
    const dx = Math.max(b.minX - x, 0, x - b.maxX);
    const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
    if (dx === 0 && dz === 0) continue;
    const past = Math.hypot(dx, dz);
    if (past > reach && !(frame && frame.contains(x, z))) continue;
    // Thinning with distance, to half where the fog closes in from the ground, then on out to the
    // map's edge, patchy so the wood has glades and thickets rather than rows. The trees left are
    // older and broader (t), so the canopy stays closed from above.
    const t = smooth01((past - 10) / 90);
    const thinNear = 1 - 0.5 * smooth01((past - 15) / 55);
    const thinFar = 1 + (look.farDensity / 0.5 - 1) * smooth01((past - 70) / Math.max(1, farthest - 70));
    const clump = 0.45 + 1.1 * smooth01((noise2(x / 38, z / 38, world.number) - 0.3) / 0.45);
    const p = thinNear * thinFar * clump * (budget < 1 ? 0.6 + 0.4 * budget : 1);
    // Spacing rejects some darts; the 1.3 brings the count back near the asked-for density.
    if (roll >= (p * 1.3) / OVERSAMPLE) continue;
    if (inWater(world, x, z, 4)) continue;
    const src = templates[pick];
    const grow = 1 + (look.farGrow - 1) * t;
    const canopy = src.canopyRadius * jitter * grow;
    const trunk = src.trunkRadius * jitter * Math.sqrt(grow);
    const height = src.height * jitter * (1 + 0.25 * (grow - 1));
    if (!clear(x, z, trunk, canopy)) continue;
    // Keep the hole's own spacing across the bounds, so there is no seam of crowded trunks.
    if (past < 12) {
      world.treesNear(Math.min(b.maxX, Math.max(b.minX, x)), Math.min(b.maxZ, Math.max(b.minZ, z)), 14, near);
      if (near.some((o) => Math.hypot(o.x - x, o.z - z) < Math.max(1.2 + o.trunkRadius + trunk, 0.36 * (o.canopyRadius + canopy)))) continue;
    }
    const k = out.length;
    out.push({
      id: -1 - k, species: src.species, archetype: src.archetype, x, y: skirtY(world, rings, x, z), z,
      height, trunkRadius: trunk, canopyRadius: canopy,
      canopyBottom: src.archetype === 'snag' ? height : Math.min(src.canopyBottom * jitter, height * 0.6),
      // One grown variant per species (see SPECIES_KEPT); the turn and fit vary it.
      variant: 0, rotation: rot,
    });
    const ck = key(Math.floor(x / CELL), Math.floor(z / CELL));
    const list = grid.get(ck);
    if (list) list.push(k);
    else grid.set(ck, [k]);
  }
  return out;
}

/** The top-down map's frame on the ground, a little generous (see camera/holePlan.ts). */
function mapFrame(world: HoleWorld): { corners: [number, number][]; contains(x: number, z: number): boolean } | null {
  const path = world.path;
  if (path.length < 2) return null;
  const tee = world.tees.pro;
  let fx = world.basket.x - tee.x;
  let fz = world.basket.z - tee.z;
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl;
  fz /= fl;
  const rx = -fz;
  const rz = fx;
  let aMin = Infinity, aMax = -Infinity, sMin = Infinity, sMax = -Infinity;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    const hw = (world.pathHalfWidth[i] ?? 8) + MAP_MARGIN_M;
    const a = p.x * fx + p.z * fz;
    const s = p.x * rx + p.z * rz;
    aMin = Math.min(aMin, a - MAP_MARGIN_M);
    aMax = Math.max(aMax, a + MAP_MARGIN_M);
    sMin = Math.min(sMin, s - hw);
    sMax = Math.max(sMax, s + hw);
  }
  const am = (aMin + aMax) / 2;
  const sm = (sMin + sMax) / 2;
  const halfA = (aMax - aMin) / 2 * 1.12 + 10;
  const halfS = Math.max((sMax - sMin) / 2, halfA * MAP_SIDE_PER_ALONG) + 10;
  const cx = fx * am + rx * sm;
  const cz = fz * am + rz * sm;
  const corners: [number, number][] = [];
  for (const [a, s] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) corners.push([cx + fx * a * halfA + rx * s * halfS, cz + fz * a * halfA + rz * s * halfS]);
  return {
    corners,
    contains(x, z) {
      const dx = x - cx;
      const dz = z - cz;
      return Math.abs(dx * fx + dz * fz) <= halfA && Math.abs(dx * rx + dz * rz) <= halfS;
    },
  };
}

/**
 * Ground height as the terrain's skirt draws it: rings pushed straight out from the bounds, so
 * between two rings the mesh is a straight line, not the world's curved height.
 */
export function skirtY(world: HoleWorld, rings: number[], x: number, z: number): number {
  const b = world.bounds;
  const bx = Math.min(b.maxX, Math.max(b.minX, x));
  const bz = Math.min(b.maxZ, Math.max(b.minZ, z));
  const d = Math.hypot(x - bx, z - bz);
  if (d < 1e-6) return world.heightAt(x, z);
  const ux = (x - bx) / d;
  const uz = (z - bz) / d;
  let k = 0;
  while (k < rings.length - 2 && rings[k + 1] <= d) k++;
  const d0 = rings[k];
  const d1 = rings[k + 1] ?? d0 + 1;
  const t = Math.max(0, Math.min(1, (d - d0) / Math.max(1e-6, d1 - d0)));
  const h0 = world.heightAt(bx + ux * d0, bz + uz * d0);
  const h1 = world.heightAt(bx + ux * d1, bz + uz * d1);
  return h0 + (h1 - h0) * t;
}

function inWater(world: HoleWorld, x: number, z: number, margin: number): boolean {
  for (const wb of world.water) {
    const poly = wb.polygon;
    let inside = false;
    let near = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const c = poly[j];
      if ((a.z > z) !== (c.z > z) && x < ((c.x - a.x) * (z - a.z)) / (c.z - a.z || 1e-9) + a.x) inside = !inside;
      near = Math.min(near, segDist(x, z, a.x, a.z, c.x, c.z));
    }
    if (inside || near < margin) return true;
  }
  return false;
}

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}

function smooth01(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function hash2(ix: number, iz: number, s: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ Math.imul(s, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in 0..1. */
function noise2(x: number, z: number, s: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s);
  const b = hash2(ix + 1, iz, s);
  const c = hash2(ix, iz + 1, s);
  const d = hash2(ix + 1, iz + 1, s);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
