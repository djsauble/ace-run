/**
 * The wood past the bounds: drawn-only scenery that must never stand where a disc plays, never in
 * water, and stay within a budget a frame can afford.
 */
import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { farForestTrees } from '../farForest';

describe('farForestTrees', () => {
  const holes: [string, number][] = [['cedar-hollow', 1], ['cedar-hollow', 8], ['cedar-hollow', 11], ['cedar-hollow', 18], ['foundry-park', 1], ['saltgrass-links', 1]];
  for (const [id, n] of holes) {
    it(`${id} ${n}: outside the bounds, dry, deterministic, and affordable`, () => {
      const world = buildHoleWorld(courseById(id), n);
      const far = farForestTrees(world);
      const again = farForestTrees(world);
      expect(again.length).toBe(far.length);
      if (far.length) expect(again[far.length - 1]).toEqual(far[far.length - 1]);
      const b = world.bounds;
      const species = new Set(world.trees.map((t) => t.species));
      for (const t of far) {
        expect(t.x < b.minX || t.x > b.maxX || t.z < b.minZ || t.z > b.maxZ).toBe(true);
        expect(world.waterLevelAt(t.x, t.z)).toBeLessThan(t.y);
        // Only species the hole already draws, so no new meshes or materials.
        expect(species.has(t.species)).toBe(true);
        expect(Number.isFinite(t.y)).toBe(true);
      }
      if (world.theme === 'forest') expect(far.length).toBeGreaterThan(300);
      if (world.theme === 'links') expect(far.length).toBe(0);
      expect(far.length).toBeLessThan(6000);
      expect(farForestTrees(world, { budget: 0.4 }).length).toBeLessThan(far.length + 1);
    }, 60_000);
  }
});
