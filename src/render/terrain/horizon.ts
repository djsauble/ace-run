/**
 * The water's horizon map as the texture wants it (half floats, layer-major), from a world. Pure, so
 * the preview worker can make it while the main thread builds the rest of the hole; the water then
 * takes the worker's copy instead of making its own (createWater, horizonTexture).
 */
import { DataUtils } from 'three';
import type { HoleWorld } from '../../core/types';
import { THEME_GROUND } from './layers';
import { horizonMap } from './reflectField';

export interface HorizonData {
  cols: number;
  rows: number;
  dirs: number;
  originX: number;
  originZ: number;
  cell: number;
  /** False when the hole has no pond or creek: an empty map. */
  present: boolean;
  /** RGBA half floats, cols × rows × dirs × 4. */
  half: Uint16Array;
}

/** The far skyline's height the water's map uses for this world's theme. */
export function horizonWall(world: HoleWorld): number {
  return THEME_GROUND[world.theme].water.mirror.wall;
}

export function horizonData(world: HoleWorld, wall = horizonWall(world)): HorizonData {
  const m = horizonMap(world, wall);
  const cols = m?.cols ?? 1;
  const rows = m?.rows ?? 1;
  const dirs = m?.dirs ?? 1;
  const half = new Uint16Array(cols * rows * dirs * 4);
  if (m) for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(m.data[i]);
  return { cols, rows, dirs, originX: m?.originX ?? 0, originZ: m?.originZ ?? 0, cell: m?.cell ?? 1, present: !!m, half };
}

const GIVEN = new WeakMap<HoleWorld, { wall: number; data: HorizonData }>();

/** A map made elsewhere for this world (the worker's), for the water to take when it builds. */
export function giveHorizon(world: HoleWorld, data: HorizonData, wall = horizonWall(world)): void {
  GIVEN.set(world, { wall, data });
}

/** The map given for this world and wall, once; undefined when none was given. */
export function takeHorizon(world: HoleWorld, wall: number): HorizonData | undefined {
  const g = GIVEN.get(world);
  if (!g || g.wall !== wall) return undefined;
  GIVEN.delete(world);
  return g.data;
}
