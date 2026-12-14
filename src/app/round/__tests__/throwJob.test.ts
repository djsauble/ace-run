import { describe, expect, it } from 'vitest';
import { hashSeed } from '../../../core/rng';
import type { RoundConfig } from '../../../core/types';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { DIFFICULTIES, discById, golferById } from '../../../data';
import { createRound, defaultRoundConfig, makeLie } from '../../../game';
import { computeRelease, createWindField, defaultSetup, simulateThrow } from '../../../physics';
import { solvePuttPower } from '../../../physics/putt';
import { solvePower } from '../../../physics/solvePower';
import { STILL_AIR } from '../../../physics/wind';
import { lieAtDistance } from '../geometry';
import { simulateThrowJob, tickSearch } from '../throwJob';
import { steadyWind } from '../wind';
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

describe('tickSearch', () => {
  it('solves the same tick from the worker’s own world as from the round’s', () => {
    const config: RoundConfig = { ...defaultRoundConfig(), courseId: 'cedar-hollow', holes: [2], wind: 'breezy' };
    const engine = createRound(config);
    const world = engine.world();
    const workerWorld = buildHoleWorld(courseById('cedar-hollow'), world.number);
    const golfer = golferById('bo');
    const tee = world.tees.pro;
    const lie = makeLie(world, tee.x, tee.z, true, golfer);
    const d = DIFFICULTIES.amateur;
    const seed = hashSeed(config.seed, 'windField', world.number);
    const spec = { state: steadyWind(engine.windState()), seed, scale: d.windScale };
    const field = createWindField(spec.state, world, spec.seed, spec.scale);
    const workerField = createWindField(spec.state, workerWorld, spec.seed, spec.scale);
    for (const [id, shot, range] of [['wisp', 'approach', 40], ['compass', 'drive', 70], ['ridgeline', 'roller', 80]] as const) {
      const disc = discById(id);
      const setup = defaultSetup(golfer, disc, 'backhand', shot, tee.heading);
      const solve = { mode: 'range' as const, range, hint: null };
      const s = tickSearch(workerWorld, workerField, golfer, disc, structuredClone(setup), structuredClone(lie), solve);
      while (!s.done) s.step();
      const direct = solvePower(world, field, golfer, disc, setup, lie, range);
      expect(s.power, id).toBe(direct.power);
      expect(s.sims, id).toBe(direct.sims);
      expect(s.sims, id).toBeLessThanOrEqual(12);
    }
  });

  it('solves a putt with the player’s angles the putt solver’s way', () => {
    const golfer = golferById('bo');
    const world = buildHoleWorld(courseById('cedar-hollow'), 1);
    const lie = lieAtDistance(world, 7, golfer);
    const disc = discById(golfer.putterId);
    const setup = { ...defaultSetup(golfer, disc, 'backhand', 'putt', 0), launchDeg: 9 };
    const s = tickSearch(world, STILL_AIR, golfer, disc, setup, lie, { mode: 'putt', range: 0, hint: 0.4 });
    while (!s.done) s.step();
    expect(s.power).toBe(solvePuttPower(world, STILL_AIR, golfer, disc, lie, setup, 0.4).power);
  });
});
