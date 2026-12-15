/**
 * Where a hole's reeds and marsh tussocks stand, found off the main thread: the preview worker
 * places them from its own copy of the world with the same functions the terrain uses, and the
 * terrain takes them instead of placing its own. Node-safe.
 */
import type { HoleWorld } from '../../core/types';
import { THEME_GROUND } from './layers';
import { marshField, placeMarshTufts } from './marsh';
import { placeReeds } from './reeds';

export interface ReedData {
  reeds: Float32Array;
  /** Null without a marsh. */
  tufts: Float32Array | null;
}

export function reedData(world: HoleWorld): ReedData {
  const field = marshField(world);
  return { reeds: placeReeds(world), tufts: field ? placeMarshTufts(world, field, THEME_GROUND[world.theme].marsh.tufts) : null };
}

const GIVEN = new WeakMap<HoleWorld, ReedData>();

export function giveReeds(world: HoleWorld, data: ReedData): void {
  GIVEN.set(world, data);
}

/** The placements given for this world, once; undefined when none were given. */
export function takeReeds(world: HoleWorld): ReedData | undefined {
  const d = GIVEN.get(world);
  GIVEN.delete(world);
  return d;
}
