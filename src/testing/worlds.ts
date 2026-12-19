/**
 * A hand-built HoleWorld for tests and debug scenes. No course generator: the ground is a plane
 * (flat or uniformly sloped) with optional trees, rocks, walls, a rectangular pond, and OB
 * rectangles. Every HoleWorld method is exact, so physics, rules, and AI tests can reason about it.
 * Walls are cut into boxes by the same function the course builder uses, with the same wallsNear.
 */
import { SURFACE_TYPES } from '../core/constants';
import { dirToHeading, headingToDir } from '../core/math';
import type {
  HoleGrid, HoleWorld, ObRegion, RockInstance, SpeciesId, SurfaceType, TeeId, TeePlacement, ThemeId, TreeInstance,
  Vec2, Vec3, WallDef,
} from '../core/types';
import { SPECIES } from '../course/species';
import { cutWalls, WALL_GROUND_PAD_M, WallIndex, wallOwnsGround, wallSurface } from '../course/walls';

export interface Rect { minX: number; maxX: number; minZ: number; maxZ: number }

export interface TestTree {
  x: number;
  z: number;
  /** Default 'fir'. Sizes default to the middle of the species ranges. */
  species?: SpeciesId;
  height?: number;
  trunkRadius?: number;
  canopyRadius?: number;
  /** Height above the base where the canopy starts (m). */
  canopyBottom?: number;
}

export interface TestRock { x: number; z: number; radius: number; squash?: number }

export interface TestWorldOptions {
  /** Hole bounds. A number makes a square centered between tee and basket. Default: tee and basket plus 60 m. */
  size?: number | Rect;
  /** The ground rises toward `heading` by `grade` meters per meter. Height is 0 at the tee. */
  slope?: { heading: number; grade: number };
  /** Surface everywhere not covered by something else. Default 'fairway'. */
  surface?: SurfaceType;
  /** Circles of another surface, painted in order over the base. */
  patches?: { x: number; z: number; radius: number; surface: SurfaceType }[];
  trees?: TestTree[];
  rocks?: TestRock[];
  /**
   * Walls, railings, and posts, in hole meters. Cut into boxes as a real hole's are (`cutWalls`), so
   * `world.walls[k].wall` is the index here. The ground under each reads `rock` (stone) or `path`.
   */
  walls?: WallDef[];
  /** A rectangular pond. `level` is the world height of the water surface. The bed sits `depth` (default 0.6) below it. */
  pond?: Rect & { level: number; depth?: number };
  ob?: (Rect & { kind?: 'ob' | 'hazard'; label?: string })[];
  /** Default (0, 0). */
  tee?: Vec2;
  /** Default 100 m straight down -Z from the tee. */
  basket?: Vec2;
  par?: number;
  /** Fairway half-width along the straight tee-to-basket path. Default 10. */
  halfWidth?: number;
  /** Radius of green around the basket. Default 0: no green surface. */
  greenRadius?: number;
  /** Default 1: fully open. */
  exposure?: number;
  theme?: ThemeId;
  /** Grid cell size (m). Default 1. */
  cell?: number;
}

const TEE_W = 1.5;
const TEE_L = 3.5;
const BUCKET = 8;
/** Pond banks ease down over this distance so the ground has no vertical wall. */
const BANK_M = 1.5;

export function makeTestWorld(opts: TestWorldOptions = {}): HoleWorld {
  const tee = opts.tee ?? { x: 0, z: 0 };
  const basketXZ = opts.basket ?? { x: tee.x, z: tee.z - 100 };
  const base = opts.surface ?? 'fairway';
  const halfWidth = opts.halfWidth ?? 10;
  const greenRadius = opts.greenRadius ?? 0;
  const cell = opts.cell ?? 1;

  const bounds = resolveBounds(opts.size, tee, basketXZ);

  const slopeDir = headingToDir(opts.slope?.heading ?? 0);
  const grade = opts.slope?.grade ?? 0;
  const plane = (x: number, z: number) => grade * ((x - tee.x) * slopeDir.x + (z - tee.z) * slopeDir.z);

  const pond = opts.pond;
  const pondDepth = pond?.depth ?? 0.6;
  const inRect = (r: Rect, x: number, z: number) => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;

  const heightAt = (x: number, z: number): number => {
    const h = plane(x, z);
    if (!pond) return h;
    // Distance inside the pond edge; negative outside.
    const inside = Math.min(x - pond.minX, pond.maxX - x, z - pond.minZ, pond.maxZ - z);
    if (inside <= 0) return h;
    const bed = pond.level - pondDepth;
    if (bed >= h) return h;
    const t = Math.min(1, inside / BANK_M);
    return h + (bed - h) * t;
  };

  const EPS = 0.25;
  const normalAt = (x: number, z: number, out: Vec3): Vec3 => {
    const dx = (heightAt(x + EPS, z) - heightAt(x - EPS, z)) / (2 * EPS);
    const dz = (heightAt(x, z + EPS) - heightAt(x, z - EPS)) / (2 * EPS);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    out.x = -dx * inv;
    out.y = inv;
    out.z = -dz * inv;
    return out;
  };

  const teeHeading = dirToHeading(basketXZ.x - tee.x, basketXZ.z - tee.z);
  const teeDir = headingToDir(teeHeading);
  const inTeePad = (x: number, z: number) => {
    const dx = x - tee.x;
    const dz = z - tee.z;
    const along = dx * teeDir.x + dz * teeDir.z;
    const side = -dx * teeDir.z + dz * teeDir.x;
    return Math.abs(along) <= TEE_L / 2 && Math.abs(side) <= TEE_W / 2;
  };

  const walls = cutWalls(opts.walls, heightAt);
  const wallIndex = new WallIndex(walls);
  const wallScratch: typeof walls = [];

  const surfaceAt = (x: number, z: number): SurfaceType => {
    if (pond && inRect(pond, x, z)) return 'water';
    if (inTeePad(x, z)) return 'tee';
    if (walls.length) {
      for (const b of wallIndex.near(x, z, WALL_GROUND_PAD_M, wallScratch)) if (wallOwnsGround(b.kind)) return wallSurface(b.kind);
    }
    let s: SurfaceType = base;
    if (greenRadius > 0 && Math.hypot(x - basketXZ.x, z - basketXZ.z) <= greenRadius) s = 'green';
    for (const p of opts.patches ?? []) {
      if (Math.hypot(x - p.x, z - p.z) <= p.radius) s = p.surface;
    }
    return s;
  };

  const obRects = (opts.ob ?? []).map((r) => ({ ...r, code: r.kind === 'hazard' ? 2 : 1 }));
  const obAt = (x: number, z: number): 0 | 1 | 2 => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return 1;
    if (pond && inRect(pond, x, z)) return 1;
    let code: 0 | 1 | 2 = 0;
    for (const r of obRects) {
      if (inRect(r, x, z)) {
        if (r.code === 1) return 1;
        code = 2;
      }
    }
    return code;
  };

  const waterLevelAt = (x: number, z: number): number => (pond && inRect(pond, x, z) ? pond.level : -Infinity);

  const trees: TreeInstance[] = (opts.trees ?? []).map((t, i) => {
    const sp = SPECIES[t.species ?? 'fir'];
    const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
    const height = t.height ?? mid(sp.height);
    return {
      id: i,
      species: sp.id,
      archetype: sp.archetype,
      x: t.x,
      y: heightAt(t.x, t.z),
      z: t.z,
      height,
      trunkRadius: t.trunkRadius ?? mid(sp.trunkRadius),
      canopyRadius: t.canopyRadius ?? mid(sp.canopyRadius),
      canopyBottom: t.canopyBottom ?? height * mid(sp.canopyBottom),
      variant: i % 8,
      rotation: 0,
    };
  });

  const rocks: RockInstance[] = (opts.rocks ?? []).map((r, i) => ({
    x: r.x,
    y: heightAt(r.x, r.z),
    z: r.z,
    radius: r.radius,
    squash: r.squash ?? 0.6,
    rotation: 0,
    variant: i % 8,
  }));

  const treeHash = buildHash(trees, (t) => t.trunkRadius);
  const rockHash = buildHash(rocks, (r) => r.radius);

  // Straight centerline sampled about every 2 m.
  const lenM = Math.hypot(basketXZ.x - tee.x, basketXZ.z - tee.z);
  const steps = Math.max(1, Math.ceil(lenM / 2));
  const path: Vec3[] = [];
  const pathHalfWidth: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = tee.x + (basketXZ.x - tee.x) * t;
    const z = tee.z + (basketXZ.z - tee.z) * t;
    path.push({ x, y: heightAt(x, z), z });
    pathHalfWidth.push(halfWidth);
  }

  const pathInfo = (x: number, z: number) => {
    if (lenM === 0) return { along: 0, offset: 0, halfWidth };
    const dx = x - tee.x;
    const dz = z - tee.z;
    const along = Math.max(0, Math.min(lenM, dx * teeDir.x + dz * teeDir.z));
    // Right of travel is (-dir.z, dir.x); positive offset is to the right.
    const offset = -dx * teeDir.z + dz * teeDir.x;
    return { along, offset, halfWidth };
  };

  const teePlacement = (): TeePlacement => ({
    x: tee.x, y: heightAt(tee.x, tee.z), z: tee.z, heading: teeHeading, width: TEE_W, length: TEE_L,
  });
  const tees: Record<TeeId, TeePlacement> = { pro: teePlacement(), am: teePlacement() };

  const obRegions: ObRegion[] = obRects.map((r) => ({
    polygon: rectPolygon(r),
    kind: r.code === 2 ? 'hazard' : 'ob',
    label: r.label ?? (r.code === 2 ? 'Hazard' : 'Out of bounds'),
  }));

  const grid = rasterize(bounds, cell, heightAt, surfaceAt, obAt);

  return {
    courseId: 'test',
    theme: opts.theme ?? 'links',
    number: 1,
    name: 'Test hole',
    par: opts.par ?? 3,
    tip: 'A test hole. Nothing here is real.',
    bounds,
    tees,
    basket: { x: basketXZ.x, y: heightAt(basketXZ.x, basketXZ.z), z: basketXZ.z },
    path,
    pathHalfWidth,
    lengthM: { pro: lenM, am: lenM },
    exposure: opts.exposure ?? 1,
    greenRadius,
    grid,
    trees,
    rocks,
    walls,
    water: pond ? [{ kind: 'pond', level: pond.level, polygon: rectPolygon(pond) }] : [],
    obRegions,
    mandos: [],
    dropZone: null,
    heightAt,
    normalAt,
    surfaceAt,
    obAt,
    waterLevelAt,
    treesNear: (x, z, radius, out) => treeHash.near(x, z, radius, out),
    rocksNear: (x, z, radius, out) => rockHash.near(x, z, radius, out),
    wallsNear: (x, z, radius, out) => wallIndex.near(x, z, radius, out),
    pathInfo,
  };
}

function resolveBounds(size: TestWorldOptions['size'], tee: Vec2, basket: Vec2): Rect {
  if (typeof size === 'object') return { ...size };
  const cx = (tee.x + basket.x) / 2;
  const cz = (tee.z + basket.z) / 2;
  if (typeof size === 'number') {
    const h = size / 2;
    return { minX: cx - h, maxX: cx + h, minZ: cz - h, maxZ: cz + h };
  }
  const m = 60;
  return {
    minX: Math.min(tee.x, basket.x) - m,
    maxX: Math.max(tee.x, basket.x) + m,
    minZ: Math.min(tee.z, basket.z) - m,
    maxZ: Math.max(tee.z, basket.z) + m,
  };
}

function rectPolygon(r: Rect): Vec2[] {
  return [
    { x: r.minX, z: r.minZ },
    { x: r.maxX, z: r.minZ },
    { x: r.maxX, z: r.maxZ },
    { x: r.minX, z: r.maxZ },
  ];
}

/** Samples sit on grid nodes: column c is at originX + c × cell, and both bound edges are included. */
function rasterize(
  b: Rect,
  cell: number,
  heightAt: (x: number, z: number) => number,
  surfaceAt: (x: number, z: number) => SurfaceType,
  obAt: (x: number, z: number) => 0 | 1 | 2,
): HoleGrid {
  const cols = Math.floor((b.maxX - b.minX) / cell) + 1;
  const rows = Math.floor((b.maxZ - b.minZ) / cell) + 1;
  const heights = new Float32Array(cols * rows);
  const surface = new Uint8Array(cols * rows);
  const ob = new Uint8Array(cols * rows);
  const code = new Map(SURFACE_TYPES.map((s, i) => [s, i]));
  for (let r = 0; r < rows; r++) {
    const z = b.minZ + r * cell;
    for (let c = 0; c < cols; c++) {
      const x = b.minX + c * cell;
      const i = r * cols + c;
      heights[i] = heightAt(x, z);
      surface[i] = code.get(surfaceAt(x, z))!;
      ob[i] = obAt(x, z);
    }
  }
  return { originX: b.minX, originZ: b.minZ, cell, cols, rows, heights, surface, ob };
}

interface Hash<T> {
  near(x: number, z: number, radius: number, out: T[]): T[];
}

/** Uniform bucket grid. Items are found when their own radius reaches within `radius` of the point. */
function buildHash<T extends { x: number; z: number }>(items: T[], radiusOf: (t: T) => number): Hash<T> {
  const buckets = new Map<number, T[]>();
  const key = (bx: number, bz: number) => bx * 73856093 ^ bz * 19349663;
  let maxR = 0;
  for (const it of items) {
    maxR = Math.max(maxR, radiusOf(it));
    const k = key(Math.floor(it.x / BUCKET), Math.floor(it.z / BUCKET));
    let list = buckets.get(k);
    if (!list) buckets.set(k, (list = []));
    list.push(it);
  }
  return {
    near(x, z, radius, out) {
      out.length = 0;
      if (items.length === 0) return out;
      const reach = radius + maxR;
      const bx0 = Math.floor((x - reach) / BUCKET);
      const bx1 = Math.floor((x + reach) / BUCKET);
      const bz0 = Math.floor((z - reach) / BUCKET);
      const bz1 = Math.floor((z + reach) / BUCKET);
      for (let bx = bx0; bx <= bx1; bx++) {
        for (let bz = bz0; bz <= bz1; bz++) {
          const list = buckets.get(key(bx, bz));
          if (!list) continue;
          for (const it of list) {
            const lim = radius + radiusOf(it);
            const dx = it.x - x;
            const dz = it.z - z;
            if (dx * dx + dz * dz <= lim * lim && !out.includes(it)) out.push(it);
          }
        }
      }
      return out;
    },
  };
}
