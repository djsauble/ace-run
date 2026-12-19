/**
 * buildHoleWorld: one HoleDef in, one HoleWorld out (DESIGN §10, Building a world).
 * Deterministic for a given course and hole, cached per course object, and pure: runs in Node.
 */
import { SURFACE_TYPES, surfaceCode } from '../core/constants';
import { dirToHeading, smoothstep } from '../core/math';
import { createNoise2D } from '../core/noise';
import { hashSeed } from '../core/rng';
import type {
  CourseDef, HoleDef, HoleGrid, HoleWorld, MandoGate, ObRegion, RockInstance, SurfaceType, TeeId, TeePlacement, TreeInstance,
  Vec2, Vec3, WallBox,
} from '../core/types';
import { makeLatticeSteps, pointInPolygon, polygonBox } from './geom';
import { ItemHash } from './hash';
import { buildPath, type PathHit, type PathModel } from './path';
import type { PavingModel } from './paving';
import { buildGround, compileFeatures, makeRelief, newGroundSample, TEE_HALF_L, TEE_HALF_W, type GroundModel } from './terrain';
import { THEMES, type ThemeDef } from './themes';
import { growVegetationSteps, type DroppedSingle } from './vegetation';
import { cutWalls, WALL_GROUND_PAD_M, wallBoxCorners, wallBoxDistance, WallIndex, wallOwnsGround, wallSurface } from './walls';
import { buildWater, newWaterRec, waterReliefMask, WET_MARGIN_M, type WaterModel } from './water';

export const TEE_WIDTH_M = TEE_HALF_W * 2;
export const TEE_LENGTH_M = TEE_HALF_L * 2;
export const DEFAULT_GREEN_RADIUS = 9;
export const DEFAULT_AM_TEE_AT = 0.18;
/** Heights near the bounds blend from the raster into the analytic function over this band (m). */
const EDGE_BLEND_M = 2;

/** Build products that tools (validation, maps, debug scenes) need but HoleWorld does not carry. */
export interface WorldInternals {
  hole: HoleDef;
  theme: ThemeDef;
  path: PathModel;
  ground: GroundModel;
  water: WaterModel;
  /** Height function behind the raster; valid everywhere. */
  heightFn(x: number, z: number): number;
  /** Ground slope (degrees) per grid node. */
  slope: Float32Array;
  /** Surface per node ignoring water, tee, and green: what lies under them. */
  under: Uint8Array;
  /** Distance to the fairway centerline per node. */
  pathDist: Float32Array;
  /** Signed distance outside the ragged fairway edge, and the rough edge, per node (negative inside). */
  fairwayMargin: Float32Array;
  roughMargin: Float32Array;
  /** Paved strips, for exact edges; null when the hole has none. */
  paving: PavingModel | null;
  /**
   * Signed distance from the nearest paving edge per node (negative on the paving), capped at 4 m.
   * Null when the hole has no paving.
   */
  pavingMargin: Float32Array | null;
  /** The bucket grid behind wallsNear. */
  wallIndex: WallIndex;
  droppedSingles: DroppedSingle[];
  /** Trees from this index on are hand-placed singles. */
  firstSingle: number;
  amAlong: number;
  buildMs: number;
  /** Milliseconds spent in each build phase. */
  phases: Record<string, number>;
}

const INTERNALS = new WeakMap<HoleWorld, WorldInternals>();
const CACHE = new WeakMap<CourseDef, Map<number, HoleWorld>>();

export function worldInternals(world: HoleWorld): WorldInternals | undefined {
  return INTERNALS.get(world);
}

export function buildHoleWorld(course: CourseDef, holeNumber: number): HoleWorld {
  let byHole = CACHE.get(course);
  if (!byHole) CACHE.set(course, (byHole = new Map()));
  const hit = byHole.get(holeNumber);
  if (hit) return hit;
  const world = buildUncached(course, holeNumber);
  byHole.set(holeNumber, world);
  return world;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function buildUncached(course: CourseDef, holeNumber: number): HoleWorld {
  const it = buildSteps(course, holeNumber, never);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

const never = () => false;

/**
 * A hole's world built a slice at a time, for a frame that has a few milliseconds to spare: `step`
 * runs the build until `budgetMs` is spent and returns the world once it is done (and cached, so
 * buildHoleWorld returns it from then on). The world is the one buildHoleWorld makes.
 */
export function buildHoleWorldSliced(course: CourseDef, holeNumber: number): { step(budgetMs: number): HoleWorld | null } {
  const cached = CACHE.get(course)?.get(holeNumber);
  if (cached) return { step: () => cached };
  let deadline = 0;
  const it = buildSteps(course, holeNumber, () => now() >= deadline);
  let world: HoleWorld | null = null;
  return {
    step(budgetMs) {
      if (world) return world;
      deadline = now() + budgetMs;
      const r = it.next();
      if (!r.done) return null;
      let byHole = CACHE.get(course);
      if (!byHole) CACHE.set(course, (byHole = new Map()));
      // Built meanwhile by another caller: theirs is the cached one.
      world = byHole.get(holeNumber) ?? r.value;
      byHole.set(holeNumber, world);
      return world;
    },
  };
}

function* buildSteps(course: CourseDef, holeNumber: number, due: () => boolean): Generator<void, HoleWorld> {
  const t0 = now();
  const phases: Record<string, number> = {};
  let tp = t0;
  const lap = (name: string) => {
    const t = now();
    phases[name] = t - tp;
    tp = t;
  };
  const hole = course.holes.find((h) => h.number === holeNumber);
  if (!hole) throw new Error(`${course.id} has no hole ${holeNumber}`);
  if (hole.path.length < 2) throw new Error(`${course.id} hole ${holeNumber}: the path needs a tee and a basket`);
  const theme = THEMES[course.theme];
  const seed = hashSeed(course.seed, hole.seed, hole.number);

  /* 1. Path. */
  const path = buildPath(hole);
  const L = path.length;
  if (due()) yield;

  /* 2. Bounds: the fairway box plus the theme margin, on whole meters. */
  let fx0 = Infinity, fx1 = -Infinity, fz0 = Infinity, fz1 = -Infinity;
  for (let i = 0; i < path.n; i++) {
    const w = path.w[i];
    fx0 = Math.min(fx0, path.x[i] - w); fx1 = Math.max(fx1, path.x[i] + w);
    fz0 = Math.min(fz0, path.z[i] - w); fz1 = Math.max(fz1, path.z[i] + w);
  }
  const m = theme.boundsMargin;
  const bounds = { minX: Math.floor(fx0 - m), maxX: Math.ceil(fx1 + m), minZ: Math.floor(fz0 - m), maxZ: Math.ceil(fz1 + m) };

  /* 3. Height. */
  const tee0 = { x: path.x[0], z: path.z[0] };
  const features = compileFeatures(hole.terrain?.features ?? [], tee0, seed);
  if (due()) yield;
  const relief = makeRelief(course.theme, seed);
  if (due()) yield;
  const ground = buildGround({
    path, relief, features, roughness: hole.terrain?.roughness ?? 1, fairwayRelief: theme.fairwayRelief,
    reliefMask: hole.water?.length ? waterReliefMask(hole.water, bounds) : undefined,
    paving: hole.paving,
  });
  if (due()) yield;

  const proHeading = dirToHeading(hole.path[1].x - hole.path[0].x, hole.path[1].z - hole.path[0].z);
  const amAt = Math.min(0.5, Math.max(0, hole.amTeeAt ?? DEFAULT_AM_TEE_AT));
  const amAlong = amAt * L;
  const amP = path.pointAt(amAlong);
  const ahead = path.pointAt(Math.min(L, amAlong + 40));
  const amHeading = amAlong > 0 ? dirToHeading(ahead.x - amP.x, ahead.z - amP.z) : proHeading;
  ground.setTees([
    { x: tee0.x, z: tee0.z, heading: proHeading, target: path.profileY(0) + features(tee0.x, tee0.z) },
    { x: amP.x, z: amP.z, heading: amHeading, target: path.profileY(amAlong) + features(amP.x, amP.z) },
  ]);

  if (due()) yield;
  const basketXZ = { x: path.x[path.n - 1], z: path.z[path.n - 1] };
  const greenRadius = Math.max(3, hole.greenRadius ?? DEFAULT_GREEN_RADIUS);
  const gs = newGroundSample();
  if (due()) yield;
  {
    // The green keeps a hint of the slope it sits on, at most 4%.
    const target = path.profileY(L) + features(basketXZ.x, basketXZ.z);
    let sxx = 0, sxz = 0, szz = 0, sxh = 0, szh = 0, mh = 0, mx = 0, mz = 0, cnt = 0;
    const pts: [number, number, number][] = [];
    for (const rr of [0.35, 0.7, 1.0]) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const dx = Math.cos(a) * rr * greenRadius;
        const dz = Math.sin(a) * rr * greenRadius;
        const h = ground.ground(basketXZ.x + dx, basketXZ.z + dz, gs).h;
        pts.push([dx, dz, h]);
        mx += dx; mz += dz; mh += h; cnt++;
      }
    }
    mx /= cnt; mz /= cnt; mh /= cnt;
    for (const [dx, dz, h] of pts) {
      const a = dx - mx, b = dz - mz, c = h - mh;
      sxx += a * a; sxz += a * b; szz += b * b; sxh += a * c; szh += b * c;
    }
    const det = sxx * szz - sxz * sxz;
    let gx = det > 0 ? (sxh * szz - szh * sxz) / det : 0;
    let gz = det > 0 ? (szh * sxx - sxh * sxz) / det : 0;
    const g = Math.hypot(gx, gz);
    if (g > 0.04) { gx *= 0.04 / g; gz *= 0.04 / g; }
    ground.setGreen({ x: basketXZ.x, z: basketXZ.z, radius: greenRadius, target, gx, gz });
  }

  /* Water carving, with levels taken from the ground it cuts into. The green goes on last and gives
     way to a bank within a few meters of the water, so a pond by the green keeps a real edge. */
  if (due()) yield;
  const water = buildWater(hole.water ?? [], bounds, seed, (x, z) => ground.green(x, z, ground.ground(x, z, gs).h, 1));
  const rec = newWaterRec();
  const fnSample = newGroundSample();
  const dryness = (r: typeof rec) => (r.wet ? 0 : smoothstep(1.5, 5, Math.min(r.shore, r.beach)));
  const heightFn = (x: number, z: number): number => {
    const h = water.carve(x, z, ground.ground(x, z, fnSample).h, rec);
    return ground.green(x, z, h, dryness(rec));
  };

  lap('setup');
  /* Raster at grid nodes, both edges included. */
  const cell = 1;
  const cols = Math.floor((bounds.maxX - bounds.minX) / cell) + 1;
  const rows = Math.floor((bounds.maxZ - bounds.minZ) / cell) + 1;
  const N = cols * rows;
  const heights = new Float32Array(N);
  const pathDist = new Float32Array(N);
  const pathHW = new Float32Array(N);
  const shore = new Float32Array(N);
  const beach = new Float32Array(N);
  const wet = new Uint8Array(N);
  const level = new Float64Array(N);
  const rs = newGroundSample();
  // Relief is smooth at this scale, so the raster reads it from a 2 m lattice.
  if (due()) yield;
  const macroLat = yield* makeLatticeSteps(bounds, 2, relief.macro, due);
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    const z = bounds.minZ + r * cell;
    for (let c = 0; c < cols; c++) {
      const x = bounds.minX + c * cell;
      const i = r * cols + c;
      const g = ground.ground(x, z, rs, macroLat.sample(x, z));
      heights[i] = ground.green(x, z, water.carve(x, z, g.h, rec), dryness(rec));
      pathDist[i] = g.hit.dist;
      pathHW[i] = g.hit.halfWidth;
      shore[i] = rec.shore;
      beach[i] = rec.beach;
      wet[i] = rec.wet ? 1 : 0;
      if (rec.wet) level[i] = rec.level;
    }
  }
  lap('heights');
  const slope = new Float32Array(N);
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cl = Math.max(0, c - 1), cr = Math.min(cols - 1, c + 1);
      const ru = Math.max(0, r - 1), rd = Math.min(rows - 1, r + 1);
      const gx = (heights[r * cols + cr] - heights[r * cols + cl]) / ((cr - cl) * cell || 1);
      const gz = (heights[rd * cols + c] - heights[ru * cols + c]) / ((rd - ru) * cell || 1);
      slope[i] = (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
    }
  }

  const sampleRaster = (x: number, z: number): number => {
    const fx = (x - bounds.minX) / cell;
    const fz = (z - bounds.minZ) / cell;
    let c = Math.floor(fx);
    let r = Math.floor(fz);
    if (c > cols - 2) c = cols - 2;
    if (r > rows - 2) r = rows - 2;
    if (c < 0) c = 0;
    if (r < 0) r = 0;
    const tx = fx - c;
    const tz = fz - r;
    const i = r * cols + c;
    const a = heights[i] + (heights[i + 1] - heights[i]) * tx;
    const b = heights[i + cols] + (heights[i + cols + 1] - heights[i + cols]) * tx;
    return a + (b - a) * tz;
  };
  const heightAt = (x: number, z: number): number => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return heightFn(x, z);
    const inner = Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z);
    const hr = sampleRaster(x, z);
    if (inner >= EDGE_BLEND_M) return hr;
    // Ease from the raster into the function so there is no step at the bounds.
    const hf = heightFn(x, z);
    return hf + (hr - hf) * smoothstep(0, EDGE_BLEND_M, inner);
  };

  /** The water level where the ground really lies under it, else -Infinity. See water.ts. */
  const wetLevel = (x: number, z: number): number => {
    const l = water.levelAt(x, z);
    return l > -Infinity && heightAt(x, z) < l - WET_MARGIN_M ? l : -Infinity;
  };
  // `wet` is the outline, which keeps trees and shrubs off the whole bed. `inWater` is the rule.
  const inWater = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (wet[i] && heightAt(bounds.minX + c * cell, bounds.minZ + r * cell) < level[i] - WET_MARGIN_M) inWater[i] = 1;
    }
  }

  /* 7. Walls, on the finished ground. */
  if (due()) yield;
  const walls: WallBox[] = cutWalls(hole.walls, heightAt);
  const wallIndex = new WallIndex(walls);
  if (due()) yield;
  const wallScratch: WallBox[] = [];
  const nearWall = (x: number, z: number, r: number) => wallIndex.near(x, z, r, wallScratch).length > 0;

  /* Tees. */
  const teeAt =(x: number, z: number, heading: number): TeePlacement => ({
    x, y: heightAt(x, z), z, heading, width: TEE_WIDTH_M, length: TEE_LENGTH_M,
  });
  const tees: Record<TeeId, TeePlacement> = { pro: teeAt(tee0.x, tee0.z, proHeading), am: teeAt(amP.x, amP.z, amHeading) };
  const inTeePad = (x: number, z: number): boolean => {
    for (const t of [tees.pro, tees.am]) {
      const dx = x - t.x;
      const dz = z - t.z;
      const sx = Math.sin(t.heading);
      const sz = -Math.cos(t.heading);
      if (Math.abs(dx * sx + dz * sz) <= TEE_HALF_L && Math.abs(-dx * sz + dz * sx) <= TEE_HALF_W) return true;
    }
    return false;
  };

  /* Ragged edges. */
  const edgeA = createNoise2D(hashSeed(seed, 'edgeA'));
  const edgeB = createNoise2D(hashSeed(seed, 'edgeB'));
  const edgeC = createNoise2D(hashSeed(seed, 'edgeC'));
  const greenN = createNoise2D(hashSeed(seed, 'green'));
  const patchN = createNoise2D(hashSeed(seed, 'groundPatch'));
  const fairwayEdge = (x: number, z: number, hw: number) => (0.25 + 0.07 * hw) * edgeA(x / 11, z / 11) + 0.4 * edgeB(x / 3.3, z / 3.3);
  const inGreen = (x: number, z: number) => {
    const r = Math.hypot(x - basketXZ.x, z - basketXZ.z);
    if (r > greenRadius) return false;
    return r <= greenRadius - 0.45 - 0.45 * greenN(x / 4.5, z / 4.5);
  };

  lap('slope');
  /* 6. Trees, shrubs, rocks. */
  const veg = yield* growVegetationSteps({
    hole, theme, seed, bounds,
    grid: { ox: bounds.minX, oz: bounds.minZ, cols, rows, shore, wet, slope },
    path, tees: [tees.pro, tees.am], basket: basketXZ, greenRadius,
    heightAt, inWater: (x, z) => water.contains(x, z), fairwayEdge,
    nearWall: walls.length ? nearWall : undefined, paving: ground.paving,
  }, due);
  const trees: TreeInstance[] = veg.trees;
  const rocks: RockInstance[] = veg.rocks;
  if (due()) yield;
  const rockHash = new ItemHash(rocks, (r) => r.radius, bounds);
  if (due()) yield;

  lap('vegetation');
  /* 4. Surfaces. */
  const surface = new Uint8Array(N);
  const under = new Uint8Array(N);
  const fairwayMargin = new Float32Array(N);
  const roughMargin = new Float32Array(N);
  const S = (s: SurfaceType) => surfaceCode(s);
  const offCode = S(theme.offFairway);
  const clearings = hole.vegetation.clearings ?? [];
  const sand = hole.sand ?? [];
  const washLat = theme.id === 'desert' ? yield* makeLatticeSteps(bounds, 2, relief.wash, due) : null;
  if (due()) yield;
  const rockScratch: RockInstance[] = [];
  const codes = {
    rock: S('rock'), sand: S('sand'), bank: S(theme.bank), fairway: S('fairway'), rough: S('rough'),
    water: S('water'), tee: S('tee'), green: S('green'), path: S('path'), deepRough: S('deepRough'),
  };
  // A course that knows where its grass is left long says so; else the theme decides below.
  const um = hole.unmown;
  const umU = um ? { x: Math.cos(um.angle), z: Math.sin(um.angle) } : null;
  const unmownAt = (x: number, z: number): boolean => {
    const dx = x - um!.x;
    const dz = z - um!.z;
    const c = Math.round((dx * umU!.x + dz * umU!.z) / um!.cell);
    const r = Math.round((-dx * umU!.z + dz * umU!.x) / um!.cell);
    return c >= 0 && r >= 0 && c < um!.cols && r < um!.rows && um!.mask[r * um!.cols + c] !== 0;
  };
  const maxRock = rocks.reduce((mx, k) => Math.max(mx, k.radius), 0);
  // On the moor, bare granite rings each boulder.
  const boulderBeds = theme.id === 'highlands';
  const nearBoulder = (x: number, z: number): boolean => {
    for (const k of rockHash.near(x, z, 1.2 + 0.6 * maxRock, rockScratch)) {
      if (Math.hypot(k.x - x, k.z - z) < k.radius * 1.6 + 0.5 + 0.5 * edgeB(x / 3, z / 3)) return true;
    }
    return false;
  };
  const paving = ground.paving;
  const pavingMargin = paving ? new Float32Array(N) : null;
  // What lies under paving and wall footprints, for exact edges in surfaceAt.
  const builtWalls = walls.some((b) => wallOwnsGround(b.kind));
  const bare = paving || builtWalls ? new Uint8Array(N) : null;
  // Sand circles paint only the nodes inside their own box; a long wash can hold dozens of circles.
  const onSand = new Uint8Array(N);
  for (const sd of sand) {
    if (due()) yield;
    const reach = sd.radius * 1.15;
    const c0 = Math.max(0, Math.ceil((sd.x - reach - bounds.minX) / cell));
    const c1 = Math.min(cols - 1, Math.floor((sd.x + reach - bounds.minX) / cell));
    const r0 = Math.max(0, Math.ceil((sd.z - reach - bounds.minZ) / cell));
    const r1 = Math.min(rows - 1, Math.floor((sd.z + reach - bounds.minZ) / cell));
    for (let r = r0; r <= r1; r++) {
      const z = bounds.minZ + r * cell;
      for (let c = c0; c <= c1; c++) {
        const i = r * cols + c;
        if (onSand[i]) continue;
        const x = bounds.minX + c * cell;
        const dd = Math.hypot(x - sd.x, z - sd.z);
        if (dd < reach && dd < sd.radius * (1 + 0.12 * edgeC(x / 4, z / 4))) onSand[i] = 1;
      }
    }
  }
  const teeReach = TEE_HALF_L + 1;
  // Noise is only read where an edge could be, which keeps this pass cheap.
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    const z = bounds.minZ + r * cell;
    for (let c = 0; c < cols; c++) {
      const x = bounds.minX + c * cell;
      const i = r * cols + c;
      const d = pathDist[i];
      const hw = pathHW[i];
      const nearPath = d < hw + theme.roughBand + 3;
      const fm = nearPath ? d - hw - fairwayEdge(x, z, hw) : d - hw;
      const rm = nearPath ? d - hw - theme.roughBand - 1.3 * edgeC(x / 6, z / 6) : d - hw - theme.roughBand;
      fairwayMargin[i] = fm;
      roughMargin[i] = rm;
      const onFairway = fm <= 0;
      let u = offCode;
      let onRock = false;
      if (maxRock > 0) {
        for (const k of rockHash.near(x, z, 0, rockScratch)) if (Math.hypot(k.x - x, k.z - z) < k.radius * 0.85) onRock = true;
      }
      if (onRock) u = codes.rock;
      else if (onSand[i]) u = codes.sand;
      else if (wet[i] || shore[i] < (onFairway ? 1.0 : shore[i] < 3 ? 2.2 + 0.8 * edgeB(x / 5, z / 5) : 0)) u = codes.bank;
      else if (beach[i] < 17 && beach[i] < 14 + 2.5 * edgeA(x / 8, z / 8)) u = codes.sand;
      else if (slope[i] > theme.rockSlopeDeg - 4 && slope[i] > theme.rockSlopeDeg + 4 * edgeC(x / 9, z / 9)) u = codes.rock;
      else if (onFairway) u = codes.fairway;
      else if (boulderBeds && maxRock > 0 && nearBoulder(x, z)) u = codes.rock;
      else if (um) u = unmownAt(x, z) ? codes.deepRough : codes.rough;
      else if (rm <= 0) u = codes.rough;
      else {
        switch (theme.id) {
          case 'forest': {
            let open = false;
            for (const cl of clearings) {
              const dd = Math.hypot(x - cl.x, z - cl.z);
              if (dd < cl.radius + 1.5 && dd < cl.radius + 1.5 * edgeB(x / 6, z / 6)) open = true;
            }
            u = open ? codes.rough : offCode;
            break;
          }
          case 'links':
            // Blowouts: bare sand on exposed dune faces.
            u = slope[i] > 11 && patchN(x / 48, z / 48) > 0.5 ? codes.sand : offCode;
            break;
          case 'desert':
            if (washLat && washLat.sample(x, z) > 0.5) u = codes.sand;
            else u = slope[i] > 6 && patchN(x / 26, z / 26) > 0.55 ? codes.rock : offCode;
            break;
          case 'urban':
            // Park grass all the way out: no rock patches and no sand of its own.
            u = offCode;
            break;
          case 'savanna':
            // Meadow beyond the mown band: long grass all the way out.
            u = offCode;
            break;
          case 'highlands':
            // Heather. Its rock is on steep ground and in beds round the boulders, painted above.
            u = offCode;
            break;
          default:
            u = unknownTheme(theme.id);
        }
      }
      if (bare) bare[i] = u;
      if (pavingMargin) {
        const pm = paving!.margin(x, z, 4);
        pavingMargin[i] = pm;
        if (pm <= 0) u = codes.path;
      }
      under[i] = u;
      const nearTee = Math.abs(x - tees.pro.x) + Math.abs(z - tees.pro.z) < teeReach * 1.5 || Math.abs(x - tees.am.x) + Math.abs(z - tees.am.z) < teeReach * 1.5;
      const nearGreen = Math.abs(x - basketXZ.x) <= greenRadius && Math.abs(z - basketXZ.z) <= greenRadius;
      surface[i] = inWater[i] ? codes.water : nearTee && inTeePad(x, z) ? codes.tee : nearGreen && inGreen(x, z) ? codes.green : u;
    }
  }

  /* In an oak grove the mower leaves a collar of long grass round each trunk. */
  if (theme.id === 'savanna') {
    for (const t of trees) {
      if (t.archetype === 'shrub') continue;
      if (due()) yield;
      const reach = t.trunkRadius + 1.1;
      const c0 = Math.max(0, Math.ceil((t.x - reach - bounds.minX) / cell)), c1 = Math.min(cols - 1, Math.floor((t.x + reach - bounds.minX) / cell));
      const r0 = Math.max(0, Math.ceil((t.z - reach - bounds.minZ) / cell)), r1 = Math.min(rows - 1, Math.floor((t.z + reach - bounds.minZ) / cell));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * cols + c;
          if (Math.hypot(bounds.minX + c * cell - t.x, bounds.minZ + r * cell - t.z) > reach) continue;
          if (under[i] !== codes.rough && under[i] !== codes.fairway) continue;
          under[i] = codes.deepRough;
          if (bare) bare[i] = codes.deepRough;
          if (surface[i] === codes.rough || surface[i] === codes.fairway) surface[i] = codes.deepRough;
        }
      }
    }
  }

  /* The ground under each wall: its footprint plus a margin, widened past half a cell's diagonal
     so the node nearest any point of a wall is painted and a thin railing leaves an unbroken line. */
  const wallReach = WALL_GROUND_PAD_M + 0.6;
  for (const b of walls) {
    if (!wallOwnsGround(b.kind)) continue;
    if (due()) yield;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [cx, cz] of wallBoxCorners(b, wallReach)) {
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); z0 = Math.min(z0, cz); z1 = Math.max(z1, cz);
    }
    const c0 = Math.max(0, Math.ceil((x0 - bounds.minX) / cell)), c1 = Math.min(cols - 1, Math.floor((x1 - bounds.minX) / cell));
    const r0 = Math.max(0, Math.ceil((z0 - bounds.minZ) / cell)), r1 = Math.min(rows - 1, Math.floor((z1 - bounds.minZ) / cell));
    const wc = S(wallSurface(b.kind));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (wallBoxDistance(b, bounds.minX + c * cell, bounds.minZ + r * cell) > wallReach) continue;
        const i = r * cols + c;
        under[i] = wc;
        if (surface[i] !== codes.water && surface[i] !== codes.tee && surface[i] !== codes.green) surface[i] = wc;
      }
    }
  }

  lap('surfaces');
  /* 5. OB. */
  const obRegions: ObRegion[] = (hole.ob ?? []).map((o) => ({
    polygon: o.polygon.map((p) => ({ x: p.x, z: p.z })),
    kind: o.kind,
    label: o.label ?? (o.kind === 'hazard' ? 'Hazard' : 'Out of bounds'),
  }));
  const obBoxes = obRegions.map((o) => polygonBox(o.polygon));
  const obAt = (x: number, z: number): 0 | 1 | 2 => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return 1;
    if (wetLevel(x, z) > -Infinity) return 1;
    let code: 0 | 1 | 2 = 0;
    for (let k = 0; k < obRegions.length; k++) {
      const b = obBoxes[k];
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (!pointInPolygon(x, z, obRegions[k].polygon)) continue;
      if (obRegions[k].kind === 'ob') return 1;
      code = 2;
    }
    return code;
  };
  const ob = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    const z = bounds.minZ + r * cell;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (inWater[i]) { ob[i] = 1; continue; }
      if (obRegions.length) ob[i] = obAt(bounds.minX + c * cell, z);
    }
  }

  const grid: HoleGrid = { originX: bounds.minX, originZ: bounds.minZ, cell, cols, rows, heights, surface, ob };

  /* 7. Mandos and drop zones. */
  const v3 = (p: Vec2): Vec3 => ({ x: p.x, y: heightAt(p.x, p.z), z: p.z });
  const ph: PathHit = { along: 0, offset: 0, halfWidth: 0, dist: 0 };
  const mandos: MandoGate[] = (hole.mandos ?? []).map((md) => {
    path.info(md.x, md.z, ph);
    const a = path.pointAt(ph.along - 8);
    const b = path.pointAt(ph.along + 8);
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const dx = (b.x - a.x) / len;
    const dz = (b.z - a.z) / len;
    // Right of travel is (-dz, dx). The restricted line runs out on the side the disc must not pass.
    const sign = md.pass === 'left' ? 1 : -1;
    const reach = md.reach ?? 40;
    const end = { x: md.x + -dz * sign * reach, z: md.z + dx * sign * reach };
    return { post: v3(md), pass: md.pass, missLine: [{ x: md.x, z: md.z }, end], dropZone: md.dropZone ? v3(md.dropZone) : null };
  });

  lap('ob');
  if (due()) yield;
  const treeHash = new ItemHash(trees, (t) => t.trunkRadius, bounds);
  if (due()) yield;
  const pathOut: Vec3[] = [];
  const pathHalfWidth: number[] = [];
  for (let i = 0; i < path.n; i++) {
    pathOut.push({ x: path.x[i], y: heightAt(path.x[i], path.z[i]), z: path.z[i] });
    pathHalfWidth.push(path.w[i]);
  }

  const offSurface = theme.offFairway;
  const world: HoleWorld = {
    courseId: course.id,
    theme: course.theme,
    number: hole.number,
    name: hole.name,
    par: hole.par,
    tip: hole.tip,
    bounds,
    tees,
    basket: v3(basketXZ),
    path: pathOut,
    pathHalfWidth,
    lengthM: { pro: L, am: L - amAlong },
    exposure: hole.exposure ?? theme.exposure,
    greenRadius,
    grid,
    trees,
    rocks,
    walls,
    water: water.bodies,
    obRegions,
    mandos,
    dropZone: hole.dropZone ? v3(hole.dropZone) : null,
    heightAt,
    normalAt(x, z, out) {
      const e = 0.5;
      const dx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
      const dz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      out.x = -dx * inv;
      out.y = inv;
      out.z = -dz * inv;
      return out;
    },
    surfaceAt(x, z) {
      if (wetLevel(x, z) > -Infinity) return 'water';
      if (inTeePad(x, z)) return 'tee';
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return offSurface;
      if (inGreen(x, z)) return 'green';
      const c = Math.round((x - bounds.minX) / cell);
      const r = Math.round((z - bounds.minZ) / cell);
      if (!bare) return SURFACE_TYPES[under[r * cols + c]];
      // Walls and paving have exact edges; under them the raster is widened to whole nodes.
      if (builtWalls) {
        for (const b of wallIndex.near(x, z, WALL_GROUND_PAD_M, wallScratch)) if (wallOwnsGround(b.kind)) return wallSurface(b.kind);
      }
      if (paving && paving.margin(x, z, 1) <= 0) return 'path';
      return SURFACE_TYPES[bare[r * cols + c]];
    },
    obAt,
    waterLevelAt: wetLevel,
    treesNear: (x, z, radius, out) => treeHash.near(x, z, radius, out),
    rocksNear: (x, z, radius, out) => rockHash.near(x, z, radius, out),
    wallsNear: (x, z, radius, out) => wallIndex.near(x, z, radius, out),
    pathInfo(x, z) {
      const h = path.info(x, z, { along: 0, offset: 0, halfWidth: 0, dist: 0 });
      return { along: h.along, offset: h.offset, halfWidth: h.halfWidth };
    },
  };

  INTERNALS.set(world, {
    hole, theme, path, ground, water, heightFn, slope, under, pathDist, fairwayMargin, roughMargin, paving, pavingMargin, wallIndex,
    droppedSingles: veg.droppedSingles, firstSingle: veg.firstSingle, amAlong, buildMs: now() - t0, phases,
  });
  lap('finish');
  return world;
}

function unknownTheme(theme: never): never {
  throw new Error(`no ground painting for theme ${String(theme)}`);
}
