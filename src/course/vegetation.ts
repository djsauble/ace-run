/**
 * Trees, shrubs, and rocks. Trees come from a jittered grid thinned by a clumpy density field, so
 * stands have gaps and thickets instead of an even lattice. Species grow in patches, and riparian
 * species gather by water. Sizes mix young and mature trees.
 */
import { smoothstep } from '../core/math';
import { createNoise2D, fbm2D } from '../core/noise';
import { createRng, hashSeed, type Rng } from '../core/rng';
import type { HoleDef, RockInstance, SpeciesId, TeePlacement, ThemeId, TreeInstance, Vec2 } from '../core/types';
import type { PathHit, PathModel } from './path';
import type { PavingModel } from './paving';
import { SPECIES } from './species';
import { TEE_HALF_L, TEE_HALF_W } from './terrain';
import type { ThemeDef } from './themes';

export interface VegGrid {
  ox: number;
  oz: number;
  cols: number;
  rows: number;
  /** Distance outside the nearest pond or creek, per node. */
  shore: Float32Array;
  /** 1 where the node is in water. */
  wet: Uint8Array;
  /** Ground slope in degrees, per node. */
  slope: Float32Array;
}

export interface VegInput {
  hole: HoleDef;
  theme: ThemeDef;
  seed: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  grid: VegGrid;
  path: PathModel;
  tees: TeePlacement[];
  basket: Vec2;
  greenRadius: number;
  heightAt(x: number, z: number): number;
  inWater(x: number, z: number): boolean;
  /** Ragged offset of the fairway edge (m), shared with the surface painter. */
  fairwayEdge(x: number, z: number, halfWidth: number): number;
  /** True when a wall's footprint comes within `r` of the point. Absent on holes without walls. */
  nearWall?(x: number, z: number, r: number): boolean;
  /** Paved strips, kept clear of the scatter. */
  paving?: PavingModel | null;
}

export interface DroppedSingle {
  index: number;
  reason: string;
}

export interface VegOutput {
  trees: TreeInstance[];
  rocks: RockInstance[];
  droppedSingles: DroppedSingle[];
  /** Index of the first single in `trees`; singles run to the end. */
  firstSingle: number;
}

/** Hard limits from DESIGN §10. */
export const TEE_CLEAR_M = 3;
export const BASKET_CLEAR_M = 2.5;
/** No scattered trunk this close to a wall, and no scattered boulder this close (m). */
export const WALL_TREE_CLEAR_M = 1.5;
export const WALL_ROCK_CLEAR_M = 1;

/** Loose boulders run larger in some country. */
const BOULDER_SCALE: Record<ThemeId, number> = { forest: 1, links: 1, desert: 1.2, urban: 1, highlands: 1.15, savanna: 1 };

interface Placed {
  x: number;
  z: number;
  trunk: number;
  canopy: number;
  shrub: boolean;
}

/** Bucketed list of placed stems for spacing checks. */
class Spacing {
  private readonly buckets = new Map<number, Placed[]>();
  private readonly cell = 6;
  add(p: Placed): void {
    const k = this.key(Math.floor(p.x / this.cell), Math.floor(p.z / this.cell));
    let list = this.buckets.get(k);
    if (!list) this.buckets.set(k, (list = []));
    list.push(p);
  }
  /** True when no placed stem is closer than `gap(other)`. */
  clear(x: number, z: number, reach: number, gap: (o: Placed, d: number) => boolean): boolean {
    const c0 = Math.floor((x - reach) / this.cell), c1 = Math.floor((x + reach) / this.cell);
    const r0 = Math.floor((z - reach) / this.cell), r1 = Math.floor((z + reach) / this.cell);
    for (let c = c0; c <= c1; c++) {
      for (let r = r0; r <= r1; r++) {
        const list = this.buckets.get(this.key(c, r));
        if (!list) continue;
        for (const o of list) {
          const d = Math.hypot(o.x - x, o.z - z);
          if (!gap(o, d)) return false;
        }
      }
    }
    return true;
  }
  private key(c: number, r: number): number {
    return (c + 4096) * 8192 + (r + 4096);
  }
}

export function growVegetation(inp: VegInput): VegOutput {
  const it = growVegetationSteps(inp, never);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

const never = () => false;

/**
 * growVegetation in pieces: it pauses (yields) wherever `due()` says the caller's time is up, and
 * resumes where it stopped. The result does not depend on where it paused.
 */
export function* growVegetationSteps(inp: VegInput, due: () => boolean): Generator<void, VegOutput> {
  const { hole, theme, path, bounds, grid } = inp;
  const veg = hole.vegetation;
  const root = createRng(hashSeed(inp.seed, 'veg'));
  const margin = veg.margin ?? 1.5;
  const sand = hole.sand ?? [];
  const hit: PathHit = { along: 0, offset: 0, halfWidth: 0, dist: 0 };
  const spacing = new Spacing();
  const rockSpots: { x: number; z: number; r: number }[] = [];
  const dropped: DroppedSingle[] = [];

  const node = (x: number, z: number): number => {
    const c = Math.min(grid.cols - 1, Math.max(0, Math.round((x - grid.ox))));
    const r = Math.min(grid.rows - 1, Math.max(0, Math.round((z - grid.oz))));
    return r * grid.cols + c;
  };
  const teeDist = (x: number, z: number): number => {
    let best = Infinity;
    for (const t of inp.tees) {
      const dx = x - t.x;
      const dz = z - t.z;
      const sx = Math.sin(t.heading);
      const sz = -Math.cos(t.heading);
      const a = Math.abs(dx * sx + dz * sz) - TEE_HALF_L;
      const c = Math.abs(-dx * sz + dz * sx) - TEE_HALF_W;
      best = Math.min(best, Math.hypot(Math.max(a, 0), Math.max(c, 0)));
    }
    return best;
  };
  const teeCenterDist = (x: number, z: number): number => Math.min(...inp.tees.map((t) => Math.hypot(x - t.x, z - t.z)));
  const basketDist = (x: number, z: number) => Math.hypot(x - inp.basket.x, z - inp.basket.z);
  const inSand = (x: number, z: number, pad: number) => sand.some((s) => Math.hypot(x - s.x, z - s.z) < s.radius + pad);
  const nearRock = (x: number, z: number, pad: number) => rockSpots.some((r) => Math.hypot(x - r.x, z - r.z) < r.r + pad);
  const inBounds = (x: number, z: number, pad: number) =>
    x >= bounds.minX + pad && x <= bounds.maxX - pad && z >= bounds.minZ + pad && z <= bounds.maxZ - pad;
  /** True when something of radius `r` at the point would crowd a wall or stand on paving. */
  const clutters = (x: number, z: number, r: number, wallClear: number, pavingClear: number): boolean =>
    (inp.nearWall !== undefined && inp.nearWall(x, z, wallClear + r)) ||
    (inp.paving != null && inp.paving.margin(x, z, pavingClear + r + 1) < pavingClear + r);

  /* ── Author rocks, with a few satellites so an outcrop is not a lone ball. ── */
  const rocks: RockInstance[] = [];
  const rockRng = root.fork('rocks');
  for (const r of hole.rocks ?? []) {
    rockSpots.push({ x: r.x, z: r.z, r: r.radius });
    rocks.push({ x: r.x, y: inp.heightAt(r.x, r.z), z: r.z, radius: r.radius, squash: rockRng.range(0.55, 0.75), rotation: rockRng.range(0, Math.PI * 2), variant: rockRng.int(8) });
  }
  for (const r of hole.rocks ?? []) {
    if (r.radius < 1.2) continue;
    const count = 2 + rockRng.int(3);
    for (let k = 0; k < count; k++) {
      const a = rockRng.range(0, Math.PI * 2);
      const d = r.radius * rockRng.range(0.85, 1.5);
      const rad = r.radius * rockRng.range(0.18, 0.42);
      const x = r.x + Math.cos(a) * d;
      const z = r.z + Math.sin(a) * d;
      path.info(x, z, hit);
      if (!inBounds(x, z, 1) || inp.inWater(x, z) || hit.dist < hit.halfWidth + rad + 0.5) continue;
      if (clutters(x, z, rad, WALL_ROCK_CLEAR_M, 0.5)) continue;
      if (teeDist(x, z) < TEE_CLEAR_M + rad || basketDist(x, z) < inp.greenRadius + rad) continue;
      if (rockSpots.some((o) => o !== undefined && Math.hypot(x - o.x, z - o.z) < o.r + rad + 0.1 && !(o.x === r.x && o.z === r.z))) continue;
      rockSpots.push({ x, z, r: rad });
      rocks.push({ x, y: inp.heightAt(x, z), z, radius: rad, squash: rockRng.range(0.45, 0.75), rotation: rockRng.range(0, Math.PI * 2), variant: rockRng.int(8) });
    }
  }

  /* ── Singles first, so the scatter keeps its distance from them. ── */
  const singles: TreeInstance[] = [];
  const singleRng = root.fork('singles');
  (veg.singles ?? []).forEach((s, index) => {
    const sp = SPECIES[s.species];
    const mid = (r: [number, number], t = 0.55) => r[0] + (r[1] - r[0]) * t;
    // A surveyed height sets the scale, so the trunk is as stout as a tree that tall would be.
    const scale = s.height !== undefined ? s.height / mid(sp.height) : s.scale ?? 1;
    const variant = singleRng.int(8);
    const rotation = singleRng.range(0, Math.PI * 2);
    const trunk = mid(sp.trunkRadius) * scale;
    if (teeCenterDist(s.x, s.z) < TEE_CLEAR_M || teeDist(s.x, s.z) < trunk) {
      dropped.push({ index, reason: `single ${index} (${s.species}) is within ${TEE_CLEAR_M} m of a tee` });
      return;
    }
    if (basketDist(s.x, s.z) < BASKET_CLEAR_M) {
      dropped.push({ index, reason: `single ${index} (${s.species}) is within ${BASKET_CLEAR_M} m of the basket` });
      return;
    }
    if (inp.inWater(s.x, s.z)) {
      dropped.push({ index, reason: `single ${index} (${s.species}) stands in water` });
      return;
    }
    const height = s.height ?? mid(sp.height) * scale;
    const canopy = sp.archetype === 'snag' ? 0 : s.canopy ?? mid(sp.canopyRadius) * scale;
    singles.push({
      id: 0, species: sp.id, archetype: sp.archetype, x: s.x, y: inp.heightAt(s.x, s.z), z: s.z, height,
      trunkRadius: trunk, canopyRadius: canopy, canopyBottom: height * mid(sp.canopyBottom, 0.5),
      variant, rotation,
    });
    spacing.add({ x: s.x, z: s.z, trunk, canopy, shrub: sp.archetype === 'shrub' });
  });

  /* ── The scatter. ── */
  const clumpN = createNoise2D(hashSeed(inp.seed, 'clump'));
  const clump2N = createNoise2D(hashSeed(inp.seed, 'clump2'));
  const ragN = createNoise2D(hashSeed(inp.seed, 'rag'));
  const authorMix = veg.mix && Object.keys(veg.mix).length > 0 ? veg.mix : null;
  const baseMix = authorMix ?? theme.treeMix;
  const patchNoise = new Map<SpeciesId, ReturnType<typeof createNoise2D>>();
  const patch = (sp: SpeciesId, x: number, z: number) => {
    let nz = patchNoise.get(sp);
    if (!nz) patchNoise.set(sp, (nz = createNoise2D(hashSeed(inp.seed, 'patch', sp))));
    return 0.3 + 1.4 * smoothstep(-0.55, 0.55, nz(x / 55, z / 55));
  };
  const species = Object.keys(SPECIES) as SpeciesId[];
  const weights = new Float64Array(species.length);

  const pickSpecies = (x: number, z: number, mix: Partial<Record<SpeciesId, number>>, shore: number, rng: Rng): SpeciesId | null => {
    const close = 1 - smoothstep(0, theme.riparianM, shore);
    let sum = 0;
    for (let k = 0; k < species.length; k++) {
      const sp = species[k];
      let w = mix[sp] ?? 0;
      const rip = theme.riparian[sp];
      const explicit = authorMix !== null && (authorMix[sp] ?? 0) > 0;
      if (theme.waterOnly.includes(sp) && !explicit) w = 0;
      if (rip !== undefined) {
        if (w > 0) w *= 1 + (rip - 1) * close;
        else if (mix === baseMix && !explicit) w = rip * 0.5 * close;
      }
      if (w > 0) w *= patch(sp, x, z);
      weights[k] = w;
      sum += w;
    }
    if (sum <= 0) return null;
    let u = rng.next() * sum;
    for (let k = 0; k < species.length; k++) {
      u -= weights[k];
      if (u <= 0 && weights[k] > 0) return species[k];
    }
    return species[species.length - 1];
  };

  const sizeFor = (sp: SpeciesId, rng: Rng, young: boolean) => {
    const def = SPECIES[sp];
    const [h0, h1] = def.height;
    const [t0, t1] = def.trunkRadius;
    const [c0, c1] = def.canopyRadius;
    const g = () => Math.max(0, Math.min(1, rng.gauss() * 0.15));
    let height: number;
    let trunk: number;
    let canopy: number;
    if (young) {
      const f = rng.range(0.45, 0.95);
      height = h0 * f;
      trunk = t0 * (0.45 + 0.55 * f);
      canopy = c0 * (0.55 + 0.45 * f);
    } else {
      const t = (rng.next() + rng.next() + rng.next()) / 3;
      height = h0 + (h1 - h0) * t;
      trunk = t0 + (t1 - t0) * Math.max(0, Math.min(1, t + g() - 0.075));
      canopy = c0 + (c1 - c0) * Math.max(0, Math.min(1, t + rng.gauss() * 0.2));
    }
    const cb = height * rng.range(def.canopyBottom[0], def.canopyBottom[1]);
    return { height, trunk, canopy, canopyBottom: def.archetype === 'snag' ? height : cb };
  };

  const scattered: TreeInstance[] = [];
  const treeRng = root.fork('trees');
  const baseDensity = Math.max(0, veg.density) / 1000;
  const groves = veg.groves ?? [];
  const clearings = veg.clearings ?? [];
  const maxGrove = groves.reduce((m, g) => Math.max(m, g.density / 1000), 0);
  const peak = Math.max(baseDensity * 1.8, maxGrove * 1.4);
  // Spacing rejects some darts; this brings the realized count back near the asked-for density.
  const CALIB = 1.3;
  const cs = 2;
  if (peak > 0) {
    const cols = Math.floor((bounds.maxX - bounds.minX) / cs);
    const rows = Math.floor((bounds.maxZ - bounds.minZ) / cs);
    const order = new Int32Array(cols * rows);
    for (let i = 0; i < order.length; i++) order[i] = i;
    for (let i = order.length - 1; i > 0; i--) {
      const j = treeRng.int(i + 1);
      const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    for (let q = 0; q < order.length; q++) {
      if ((q & 63) === 0 && due()) yield;
      const cell = order[q];
      const cx = cell % cols;
      const cz = (cell - cx) / cols;
      const x = bounds.minX + (cx + treeRng.next()) * cs;
      const z = bounds.minZ + (cz + treeRng.next()) * cs;
      const roll = treeRng.next();
      if (roll >= peak * cs * cs * CALIB) continue;
      const ni = node(x, z);
      if (grid.wet[ni] || grid.shore[ni] < 2.2) continue;
      let density = baseDensity * (0.2 + 1.6 * smoothstep(-0.5, 0.5, fbm2D(clumpN, x / 34, z / 34, 2)));
      let mix: Partial<Record<SpeciesId, number>> = baseMix;
      for (const gr of groves) {
        const d = Math.hypot(x - gr.x, z - gr.z) + 2 * ragN(x / 9, z / 9);
        const g = 1 - smoothstep(0.65 * gr.radius, gr.radius, d);
        if (g <= 0) continue;
        const gd = (gr.density / 1000) * (0.6 + 0.8 * smoothstep(-0.5, 0.5, clump2N(x / 20, z / 20)));
        density += (gd - density) * g;
        if (gr.mix && g > 0.5) mix = gr.mix;
      }
      for (const cl of clearings) {
        const d = Math.hypot(x - cl.x, z - cl.z) + 1.5 * ragN(x / 7 + 40, z / 7);
        density *= smoothstep(cl.radius, cl.radius + 3, d);
      }
      if (roll >= density * cs * cs * CALIB) continue;
      if (!inBounds(x, z, 0.5)) continue;
      path.info(x, z, hit);
      const fairwayEdge = hit.halfWidth + inp.fairwayEdge(x, z, hit.halfWidth);
      if (hit.dist < fairwayEdge + margin) continue;
      if (teeDist(x, z) < TEE_CLEAR_M + 0.5 || teeCenterDist(x, z) < TEE_CLEAR_M + 1) continue;
      if (basketDist(x, z) < Math.max(BASKET_CLEAR_M, inp.greenRadius + 1.5)) continue;
      if (inSand(x, z, 1) || nearRock(x, z, 0.6)) continue;
      if (inp.inWater(x, z)) continue;
      const sp = pickSpecies(x, z, mix, grid.shore[ni], treeRng);
      if (!sp) continue;
      const def = SPECIES[sp];
      const young = def.archetype !== 'shrub' && treeRng.next() < theme.youngShare;
      const size = sizeFor(sp, treeRng, young);
      // Edge trees keep low limbs, but their crowns may only lean so far over the fairway.
      const out = hit.dist - hit.halfWidth;
      if (out < 10 && def.archetype !== 'snag' && def.archetype !== 'shrub') {
        size.canopyBottom *= 0.8;
        const limit = Math.max(1.2, 0.35 * hit.halfWidth);
        if (size.canopyBottom < 7 && size.canopy - out > limit) {
          size.canopy = out + limit;
          if (size.canopy < def.canopyRadius[0] * 0.55) continue;
        }
      }
      const shrub = def.archetype === 'shrub';
      const ok = spacing.clear(x, z, 9, (o, d) => {
        if (shrub || o.shrub) return d >= 0.9 + o.trunk + size.trunk;
        return d >= Math.max(1.2 + o.trunk + size.trunk, 0.36 * (o.canopy + size.canopy));
      });
      if (!ok) continue;
      if (Math.hypot(x - inp.basket.x, z - inp.basket.z) < BASKET_CLEAR_M + size.trunk) continue;
      if (clutters(x, z, size.trunk, WALL_TREE_CLEAR_M, shrub ? 0.3 + 0.6 * size.canopy : 0.5)) continue;
      spacing.add({ x, z, trunk: size.trunk, canopy: size.canopy, shrub });
      scattered.push({
        id: 0, species: sp, archetype: def.archetype, x, y: inp.heightAt(x, z), z,
        height: size.height, trunkRadius: size.trunk, canopyRadius: size.canopy, canopyBottom: size.canopyBottom,
        variant: treeRng.int(8), rotation: treeRng.range(0, Math.PI * 2),
      });
    }
  }

  /* ── Shrubs in the rough and along the woods' edge. ── */
  const shrubRng = root.fork('shrubs');
  const shrubDensity = Math.max(0, veg.shrubs ?? theme.shrubDensity) / 1000;
  if (shrubDensity > 0) {
    const scs = 2.5;
    const cols = Math.floor((bounds.maxX - bounds.minX) / scs);
    const rows = Math.floor((bounds.maxZ - bounds.minZ) / scs);
    const spDef = SPECIES[theme.shrubSpecies];
    for (let cz = 0; cz < rows; cz++) {
      if (due()) yield;
      for (let cx = 0; cx < cols; cx++) {
        const x = bounds.minX + (cx + shrubRng.next()) * scs;
        const z = bounds.minZ + (cz + shrubRng.next()) * scs;
        const roll = shrubRng.next();
        if (roll >= shrubDensity * scs * scs * 2.6) continue;
        const ni = node(x, z);
        if (grid.wet[ni] || grid.shore[ni] < 1.8) continue;
        path.info(x, z, hit);
        const out = hit.dist - hit.halfWidth - inp.fairwayEdge(x, z, hit.halfWidth);
        if (out < 0.4) continue;
        const zoneW = out < theme.roughBand + 6 ? 1.5 : 0.8;
        const cl = 0.15 + 1.7 * smoothstep(-0.45, 0.55, fbm2D(clump2N, x / 16 + 9, z / 16, 2));
        let p = shrubDensity * zoneW * cl;
        for (const c of clearings) if (Math.hypot(x - c.x, z - c.z) < c.radius) p *= 0.4;
        if (roll >= p * scs * scs) continue;
        if (!inBounds(x, z, 0.5)) continue;
        if (teeDist(x, z) < 2.5 || basketDist(x, z) < inp.greenRadius + 1) continue;
        if (inSand(x, z, 0.8) || nearRock(x, z, 0.5) || inp.inWater(x, z)) continue;
        const young = shrubRng.next() < 0.3;
        const size = sizeFor(spDef.id, shrubRng, young);
        if (!spacing.clear(x, z, 9, (o, d) => d >= (o.shrub ? 0.8 + 0.4 * (o.canopy + size.canopy) : 0.7 + o.trunk + size.trunk))) continue;
        if (clutters(x, z, size.trunk, WALL_TREE_CLEAR_M, 0.3 + 0.6 * size.canopy)) continue;
        spacing.add({ x, z, trunk: size.trunk, canopy: size.canopy, shrub: true });
        scattered.push({
          id: 0, species: spDef.id, archetype: 'shrub', x, y: inp.heightAt(x, z), z,
          height: size.height, trunkRadius: size.trunk, canopyRadius: size.canopy, canopyBottom: size.canopyBottom,
          variant: shrubRng.int(8), rotation: shrubRng.range(0, Math.PI * 2),
        });
      }
    }
  }

  /* ── Loose boulders, more on steep ground. ── */
  const looseRng = root.fork('loose');
  const rockDensity = theme.rockDensity / 1000;
  if (rockDensity > 0) {
    const rcs = 4;
    const cols = Math.floor((bounds.maxX - bounds.minX) / rcs);
    const rows = Math.floor((bounds.maxZ - bounds.minZ) / rcs);
    for (let cz = 0; cz < rows; cz++) {
      if (due()) yield;
      for (let cx = 0; cx < cols; cx++) {
        const x = bounds.minX + (cx + looseRng.next()) * rcs;
        const z = bounds.minZ + (cz + looseRng.next()) * rcs;
        const roll = looseRng.next();
        const ni = node(x, z);
        const steep = smoothstep(14, 34, grid.slope[ni]);
        if (roll >= rockDensity * (1 + 4 * steep) * rcs * rcs) continue;
        if (grid.wet[ni] || grid.shore[ni] < 2) continue;
        const u = looseRng.next();
        const rad = (0.3 + 1.1 * u * u * u) * BOULDER_SCALE[theme.id];
        if (!inBounds(x, z, rad + 0.5)) continue;
        path.info(x, z, hit);
        if (hit.dist < hit.halfWidth + 3 + rad) continue;
        if (teeDist(x, z) < 4 + rad || basketDist(x, z) < inp.greenRadius + 2 + rad) continue;
        if (inSand(x, z, rad + 0.5) || nearRock(x, z, rad + 0.3) || inp.inWater(x, z)) continue;
        if (!spacing.clear(x, z, 9, (o, d) => d >= o.trunk + rad + 0.3)) continue;
        if (clutters(x, z, rad, WALL_ROCK_CLEAR_M, 0.5)) continue;
        rockSpots.push({ x, z, r: rad });
        rocks.push({ x, y: inp.heightAt(x, z), z, radius: rad, squash: looseRng.range(0.45, 0.8), rotation: looseRng.range(0, Math.PI * 2), variant: looseRng.int(8) });
      }
    }
  }

  const trees = scattered.concat(singles);
  trees.forEach((t, i) => { t.id = i; });
  return { trees, rocks, droppedSingles: dropped, firstSingle: scattered.length };
}
