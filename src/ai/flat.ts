/**
 * An endless flat fairway with nothing on it, for the caddie's reach table. Cheaper than a test
 * world: no raster, no trees, and the basket far out of range.
 */
import type { HoleWorld, Vec3 } from '../core/types';

let cached: HoleWorld | null = null;

export function flatWorld(): HoleWorld {
  if (cached) return cached;
  const tee = { x: 0, y: 0, z: 0, heading: 0, width: 1.5, length: 3.5 };
  cached = {
    courseId: 'flat',
    theme: 'links',
    number: 1,
    name: 'Flat',
    par: 3,
    tip: '',
    bounds: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    tees: { pro: tee, am: tee },
    basket: { x: 0, y: 0, z: -5000 },
    path: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -5000 }],
    pathHalfWidth: [20, 20],
    lengthM: { pro: 5000, am: 5000 },
    exposure: 1,
    greenRadius: 0,
    grid: { originX: 0, originZ: 0, cell: 1, cols: 1, rows: 1, heights: new Float32Array(1), surface: new Uint8Array([1]), ob: new Uint8Array(1) },
    trees: [],
    rocks: [],
    walls: [],
    water: [],
    obRegions: [],
    mandos: [],
    dropZone: null,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: Vec3) => {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return out;
    },
    surfaceAt: () => 'fairway',
    obAt: () => 0,
    waterLevelAt: () => -Infinity,
    treesNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    rocksNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    wallsNear: (_x, _z, _r, out) => {
      out.length = 0;
      return out;
    },
    pathInfo: (x: number, z: number) => ({ along: Math.max(0, -z), offset: x, halfWidth: 20 }),
  };
  return cached;
}
