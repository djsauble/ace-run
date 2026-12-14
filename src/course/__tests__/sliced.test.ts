import { describe, expect, it } from 'vitest';
import { courseById } from '../../courses';
import { buildHoleWorldSliced, buildUncached } from '../world';

describe('buildHoleWorldSliced', () => {
  it('builds the same world as buildHoleWorld, however finely it is sliced', () => {
    for (const [id, hole] of [['cedar-hollow', 8], ['saltgrass-links', 4], ['copper-mesa', 17], ['foundry-park', 3]] as const) {
      const course = courseById(id);
      const whole = buildUncached(course, hole);
      // A fresh course object, so the sliced build cannot come from the cache.
      const sliced = buildHoleWorldSliced({ ...course }, hole);
      let world = null;
      let steps = 0;
      while (!(world = sliced.step(0))) steps++;
      expect(steps).toBeGreaterThan(10);
      expect(world.grid.heights).toEqual(whole.grid.heights);
      expect(world.grid.surface).toEqual(whole.grid.surface);
      expect(world.grid.ob).toEqual(whole.grid.ob);
      expect(world.trees).toEqual(whole.trees);
      expect(world.rocks).toEqual(whole.rocks);
      expect(world.walls).toEqual(whole.walls);
      expect(world.surfaceAt(world.basket.x - 4.2, world.basket.z + 2.6)).toBe(whole.surfaceAt(whole.basket.x - 4.2, whole.basket.z + 2.6));
      expect(world.heightAt(world.basket.x + 3.3, world.basket.z - 7.1)).toBe(whole.heightAt(whole.basket.x + 3.3, whole.basket.z - 7.1));
    }
    }, 120_000);
});
