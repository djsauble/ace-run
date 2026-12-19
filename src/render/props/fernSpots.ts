/**
 * Where a forest hole's ferns grow (ferns.ts): six numbers a fern (x, y, z, turn, size, variant).
 * Plain data, so the preview worker can find them from its own copy of the world while the main
 * thread builds the rest; a fern layer then takes them instead of finding its own. Node-safe.
 */
import { SURFACE_TYPES } from '../../core/constants';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, TreeInstance } from '../../core/types';

export const FERN_VARIANTS = 3;
const FOREST_FLOOR = SURFACE_TYPES.indexOf('forestFloor');
const ROUGH = SURFACE_TYPES.indexOf('rough');
const DEEP_ROUGH = SURFACE_TYPES.indexOf('deepRough');
/** Grid rows scanned between the steps of fernSpotsSteps. */
const ROWS_PER_STEP = 24;

export function fernSpots(world: HoleWorld): number[] {
  const steps = fernSpotsSteps(world);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same spots as fernSpots, found a piece per next(). */
export function* fernSpotsSteps(world: HoleWorld): Generator<void, number[], void> {
  const rng = createRng(hashSeed('ferns', world.courseId, world.number));
  const g = world.grid;
  const spots: number[] = [];
  const near: TreeInstance[] = [];
  const STEP = 2;
  if (world.theme === 'forest') {
    for (let r = 0; r < g.rows; r += STEP) {
      if (r > 0 && r % ROWS_PER_STEP === 0) yield;
      for (let c = 0; c < g.cols; c += STEP) {
        const surf = g.surface[r * g.cols + c];
        if (surf !== FOREST_FLOOR && surf !== ROUGH) continue;
        // The rough under the trees' edge gets ferns too, thinner, and never on the fairway's lip.
        if (rng.next() > (surf === ROUGH ? 0.3 : 0.45)) continue;
        const x = g.originX + (c + rng.range(-0.9, 0.9)) * g.cell;
        const z = g.originZ + (r + rng.range(-0.9, 0.9)) * g.cell;
        const at = world.surfaceAt(x, z);
        if (at !== 'forestFloor' && at !== 'rough') continue;
        if (at === 'rough') {
          const p = world.pathInfo(x, z);
          if (Math.abs(p.offset) - p.halfWidth < 1.2) continue;
        }
        if (Math.hypot(x - world.basket.x, z - world.basket.z) < 4) continue;
        // Not on a trunk.
        world.treesNear(x, z, 0.6, near);
        if (near.some((t) => t.archetype !== 'shrub' && Math.hypot(t.x - x, t.z - z) < t.trunkRadius + 0.5)) continue;
        spots.push(x, world.heightAt(x, z), z, rng.range(0, Math.PI * 2), rng.range(0.7, 1.4), rng.int(FERN_VARIANTS));
      }
    }
  }
  if (world.theme === 'savanna') {
    // Sword fern in the long grass and brush wherever an oak or a maple shades it, never in the open
    // meadow and never on mown ground.
    for (let r = 0; r < g.rows; r += STEP) {
      if (r > 0 && r % ROWS_PER_STEP === 0) yield;
      for (let c = 0; c < g.cols; c += STEP) {
        if (g.surface[r * g.cols + c] !== DEEP_ROUGH || rng.next() > 0.3) continue;
        const x = g.originX + (c + rng.range(-0.9, 0.9)) * g.cell;
        const z = g.originZ + (r + rng.range(-0.9, 0.9)) * g.cell;
        if (world.surfaceAt(x, z) !== 'deepRough') continue;
        world.treesNear(x, z, 9, near);
        let shaded = false;
        let onTrunk = false;
        for (const t of near) {
          if (t.archetype === 'shrub') continue;
          const d = Math.hypot(t.x - x, t.z - z);
          if (d < t.trunkRadius + 0.4) onTrunk = true;
          if (d < t.canopyRadius * 0.85) shaded = true;
        }
        if (!shaded || onTrunk) continue;
        spots.push(x, world.heightAt(x, z), z, rng.range(0, Math.PI * 2), rng.range(0.8, 1.5), rng.int(FERN_VARIANTS));
      }
    }
  }
  return spots;
}

const GIVEN = new WeakMap<HoleWorld, Float64Array>();

/** Spots found elsewhere for this world (the worker's), for its fern layer to take when it builds. */
export function giveFernSpots(world: HoleWorld, spots: Float64Array): void {
  GIVEN.set(world, spots);
}

/** The spots given for this world, once; undefined when none were given. */
export function takeFernSpots(world: HoleWorld): number[] | undefined {
  const s = GIVEN.get(world);
  if (!s) return undefined;
  GIVEN.delete(world);
  return Array.from(s);
}
