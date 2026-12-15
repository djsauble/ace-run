/**
 * The water's surface geometry made off the main thread: the preview worker builds it from its own
 * copy of the world with the same function the water uses (waterBodySteps), and hands the arrays
 * over; the terrain then gives it to the water instead of building its own.
 */
import type { HoleWorld } from '../../core/types';
import { geometryFrom, toData, type GeometryData } from './groundData';
import { waterBodySteps } from './water';

/** The surface geometry as data, or null when the hole has no water. */
export function waterBodyData(world: HoleWorld): GeometryData | null {
  const steps = waterBodySteps(world);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value ? toData(r.value) : null;
  }
}

const GIVEN = new WeakMap<HoleWorld, GeometryData>();

export function giveWaterBody(world: HoleWorld, data: GeometryData): void {
  GIVEN.set(world, data);
}

/** The geometry given for this world, once; undefined when none was given. */
export function takeWaterBody(world: HoleWorld): ReturnType<typeof geometryFrom> | undefined {
  const d = GIVEN.get(world);
  if (!d) return undefined;
  GIVEN.delete(world);
  return geometryFrom(d);
}
