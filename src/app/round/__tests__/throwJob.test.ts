import { describe, expect, it } from 'vitest';
import { hashSeed } from '../../../core/rng';
import type { RoundConfig } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { DIFFICULTIES, discById, golferById } from '../../../data';
import { createRound, defaultRoundConfig, makeLie } from '../../../game';
import { computeRelease, createWindField, defaultSetup, simulateThrow } from '../../../physics';
import { simulateThrowJob } from '../throwJob';
import { throwWind } from '../wind';

describe('simulateThrowJob', () => {
  it('flies the same throw from the worker’s own world as from the round’s', () => {
    // The worker rebuilds the hole from ids; the director's fallback uses the engine's world.
    const config: RoundConfig = { ...defaultRoundConfig(), courseId: 'cedar-hollow', holes: [1], wind: 'breezy' };
    const engine = createRound(config);
    const world = engine.world();
    const workerWorld = buildHoleWorld(courseById('cedar-hollow'), world.number);
    const golfer = golferById('bo');
    const disc = discById(golfer.bag[0]);
    const tee = world.tees.pro;
    const lie = makeLie(world, tee.x, tee.z, true, golfer);
    const setup = defaultSetup(golfer, disc, 'backhand', 'drive', tee.heading);
    const swing = { mechanic: 'threeClick' as const, power: 0.93, timing: 0.2, path: 0, tempo: 0, quality: 'good' as const };
    const difficulty = DIFFICULTIES.amateur;
    const seed = hashSeed(config.seed, 'throw', world.number, 0, 1, 0);
    const tw = hashSeed(seed, 'wind');
    const job = {
      courseId: 'cedar-hollow', hole: world.number, golferId: golfer.id, discId: disc.id, setup, swing, lie, difficulty, seed,
      wind: { state: throwWind(engine.windState(), tw), seed: tw, scale: difficulty.windScale },
    };
    // Structured clone, as postMessage would.
    const fromWorker = simulateThrowJob(workerWorld, structuredClone(job));
    const fromEngine = simulateThrowJob(world, job);
    // What launch() ran before the worker took the throw.
    const release = computeRelease({ golfer, disc, setup, swing, lie, difficulty, seed });
    const wind = createWindField(throwWind(engine.windState(), tw), world, tw, difficulty.windScale);
    const before = simulateThrow(world, wind, disc, release, { seed });
    for (const r of [fromWorker, fromEngine]) {
      expect(r.count).toBe(before.count);
      expect(Array.from(r.samples)).toEqual(Array.from(before.samples));
      expect(r.events).toEqual(before.events);
      expect(r.rest).toEqual(before.rest);
    }
  });
});
