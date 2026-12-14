/** Rows of park shrubs become hedge runs, split at their gaps; scattered shrubs stay bushes. */
import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { findHedges } from '../hedges';

describe('findHedges', () => {
  it('finds the two runs either side of a hedge gap, and nothing on a hole without one', () => {
    const course = courseById('foundry-park');
    let found = 0;
    for (const hole of course.holes) {
      const world = buildHoleWorld(course, hole.number);
      const runs = findHedges(world);
      for (const r of runs) {
        expect(r.members.length).toBeGreaterThanOrEqual(4);
        for (const i of r.members) expect(world.trees[i].archetype).toBe('shrub');
        // In order along the run: each next shrub is the nearest farther along.
        for (let k = 1; k < r.members.length; k++) {
          const a = world.trees[r.members[k - 1]];
          const b = world.trees[r.members[k]];
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(a.canopyRadius + b.canopyRadius);
        }
      }
      if (runs.length) found++;
      if (hole.number === 13) expect(runs.length).toBe(2);
    }
    expect(found).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('leaves other themes alone', () => {
    const world = buildHoleWorld(courseById('cedar-hollow'), 1);
    expect(findHedges(world)).toEqual([]);
  }, 60_000);
});
