/**
 * A hole's wildlife built a piece at a time (wildlifeViewSteps), with or without the habitat data
 * the worker makes, must be the wildlife createWildlifeView makes: the same animals in the same
 * places, doing the same things a few seconds on.
 */
import { describe, expect, it } from 'vitest';
import type { GraphicsQuality, HoleWorld } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { Habitat } from '../habitat';
import { createWildlifeView, wildlifeViewSteps, type WildlifeView } from '../view';

function state(world: HoleWorld, v: WildlifeView): unknown {
  const sim = v.sim;
  const wind = { heading: 0.7, speed: 5, gust: 0.3 };
  const tee = world.tees.pro;
  sim.setViewer(tee.x, tee.y + 1.7, tee.z);
  const spawned = sim.animals.map((a) => [a.kind.id, a.x, a.y, a.z, a.yaw, a.s]);
  for (let i = 0; i < 240; i++) sim.update(1 / 60, wind);
  const later = sim.animals.map((a) => [a.kind.id, a.x, a.y, a.z, a.yaw, a.pitch, a.mode, a.hidden]);
  v.dispose();
  return { spawned, later, poses: Array.from(sim.poses), n: v.object.children.length };
}

describe('wildlife built in steps', () => {
  for (const [id, hole] of [['cedar-hollow', 8], ['saltgrass-links', 5], ['copper-mesa', 17]] as const) {
    for (const quality of ['high', 'low'] as GraphicsQuality[]) {
      it(`${id} ${hole} (${quality}) is the same wildlife`, () => {
        const world = buildHoleWorld(courseById(id), hole);
        const once = state(world, createWildlifeView(world, { quality }));
        const steps = wildlifeViewSteps(world, { quality });
        let r = steps.next();
        let n = 0;
        while (!r.done) {
          n++;
          r = steps.next();
        }
        expect(n).toBeGreaterThan(5);
        expect(state(world, r.value)).toEqual(once);
        const given = structuredClone(new Habitat(world).data());
        const g = wildlifeViewSteps(world, { quality }, given);
        let rg = g.next();
        while (!rg.done) rg = g.next();
        expect(state(world, rg.value)).toEqual(once);
      }, 120_000);
    }
  }

  it('can be dropped part way', () => {
    const world = buildHoleWorld(courseById('cedar-hollow'), 8);
    const steps = wildlifeViewSteps(world, { quality: 'high' });
    for (let i = 0; i < 40; i++) steps.next();
    expect(steps.return(undefined as never).done).toBe(true);
  }, 60_000);
});
