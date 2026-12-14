/**
 * The power tick's range search (DESIGN §8): a perfect throw at the solved power rests as far from
 * the lie as the target, within half a metre or at a bound, in at most twelve simulations.
 */
import { describe, expect, it, vi } from 'vitest';
import { throwLieFor } from '../../app/round/geometry';
import type { DiscDef, HoleWorld, LieInfo, ShotSetup, ShotType, ThrowStyle } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { makeLie } from '../../game';
import { makeTestWorld, type TestTree } from '../../testing/worlds';
import { defaultSetup } from '../throwModel';
import { createWindField } from '../wind';
import * as predict from '../predict';
import { RangeSearch, SOLVE_MAX_POWER, SOLVE_MAX_SIMS, SOLVE_MIN_POWER, SOLVE_TOL_M, solvePower } from '../solvePower';

vi.mock('../predict', async (importOriginal) => {
  const real = await importOriginal<typeof import('../predict')>();
  return { ...real, predictFlight: vi.fn(real.predictFlight) };
});

const bo = golferById('bo');

function flat(trees: TestTree[] = []): HoleWorld {
  return makeTestWorld({ basket: { x: 0, z: -300 }, size: { minX: -150, maxX: 150, minZ: -420, maxZ: 40 }, halfWidth: 150, trees });
}

function teeLie(world: HoleWorld): LieInfo {
  const B = world.basket;
  const d = Math.hypot(B.x, B.z);
  return {
    position: { x: 0, y: world.heightAt(0, 0), z: 0 }, surface: 'fairway', onTee: false, distanceToBasket: d, elevationToBasket: B.y,
    slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: false, inCircle2: false,
  };
}

function setupFor(disc: DiscDef, shot: ShotType, hyzer = 0): ShotSetup {
  const s = defaultSetup(bo, disc, 'backhand', shot, 0);
  return { ...s, hyzerDeg: s.hyzerDeg + hyzer };
}

/** The rest's distance from the lie for a perfect throw at `power`, flown outside the search. */
function restRange(world: HoleWorld, disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo): number {
  const p = predict.predictFlight(world, null, bo, disc, setup, power, lie);
  return Math.hypot(p.rest.x - lie.position.x, p.rest.z - lie.position.z);
}

const atBound = (p: number) => p <= SOLVE_MIN_POWER + 1e-9 || p >= SOLVE_MAX_POWER - 1e-9;

describe('solvePower', () => {
  const world = flat();
  const lie = teeLie(world);
  const cases: [string, string, ShotType, number][] = [
    ['putter', 'anchor', 'approach', 35],
    ['midrange', 'compass', 'approach', 45],
    ['driver', 'tempest', 'drive', 95],
  ];

  for (const [label, id, shot, range] of cases) {
    it(`reaches ${range} m with a ${label}`, () => {
      const disc = discById(id);
      const setup = setupFor(disc, shot);
      const r = solvePower(world, null, bo, disc, setup, lie, range);
      const got = restRange(world, disc, setup, r.power, lie);
      expect(r.sims).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
      expect(r.reason).toBe('range');
      expect(Math.abs(got - range)).toBeLessThanOrEqual(SOLVE_TOL_M);
      expect(Math.abs(r.error - (got - range))).toBeLessThan(1e-9);
      expect(atBound(r.power)).toBe(false);
    });
  }

  it('says full power when the target is out of reach', () => {
    const disc = discById('tempest');
    const r = solvePower(world, null, bo, disc, setupFor(disc, 'drive'), lie, 400);
    expect(r.power).toBe(1);
    expect(r.error).toBeLessThan(0);
    // Full power, and one look lower down to be sure it is the farthest.
    expect(r.sims).toBe(2);
    expect(r.reason).toBe('bound');
  });

  it('says out of reach in two simulations when range still climbs steeply to a clear full power', () => {
    const disc = discById('tempest');
    const setup = setupFor(disc, 'drive');
    // Just past full power's range, where the reach slack alone would not call it.
    const target = restRange(world, disc, setup, 1, lie) + 10;
    expect(restRange(world, disc, setup, 0.6, lie)).toBeLessThan(0.6 * (target - 10));
    const r = solvePower(world, null, bo, disc, setup, lie, target);
    expect(r.power).toBe(1);
    expect(r.reason).toBe('bound');
    expect(r.sims).toBe(2);
  });

  it('settles for full power only after looking lower, then just below, when full power is blocked', () => {
    const spy = vi.mocked(predict.predictFlight);
    const w = flat([{ x: 0, z: -6, trunkRadius: 0.6, height: 14, canopyBottom: 5, canopyRadius: 3 }]);
    const l = teeLie(w);
    const disc = discById('tempest');
    const setup = setupFor(disc, 'drive');
    expect(predict.predictFlight(w, null, bo, disc, setup, 1, l).blocked).not.toBeNull();
    spy.mockClear();
    const r = solvePower(w, null, bo, disc, setup, l, 80);
    // Everything hits the trunk: full power, 0.6, the two looks between, and three halvings below 1.
    const flown = spy.mock.calls.map((c) => c[5]);
    const want = [1, 0.6, 0.85, 0.7, 0.925, 0.9625, 0.98125];
    expect(flown).toHaveLength(want.length);
    want.forEach((p, i) => expect(flown[i]).toBeCloseTo(p, 9));
    expect(r.power).toBe(1);
    expect(r.reason).toBe('bound');
  });

  it('says the least power when even that runs long', () => {
    const disc = discById('tempest');
    const r = solvePower(world, null, bo, disc, setupFor(disc, 'drive'), lie, 2);
    expect(r.power).toBe(SOLVE_MIN_POWER);
    expect(r.error).toBeGreaterThan(0);
    expect(r.reason).toBe('bound');
  });

  it('never flies more than twelve simulations, whatever the target', () => {
    const spy = vi.mocked(predict.predictFlight);
    let worst = 0;
    for (const id of ['anchor', 'compass', 'ridgeline', 'tempest']) {
      const disc = discById(id);
      for (const shot of ['drive', 'approach', 'roller'] as const) {
        for (const range of [5, 20, 45, 70, 100, 140, 180, 260]) {
          spy.mockClear();
          const r = solvePower(world, null, bo, disc, setupFor(disc, shot), lie, range);
          expect(spy.mock.calls.length).toBe(r.sims);
          worst = Math.max(worst, spy.mock.calls.length);
          // Inside the tolerance, or stopped at a bound, or on a bracket too narrow to split (rollers jump).
          if (r.reason === 'range') expect(Math.abs(r.error)).toBeLessThanOrEqual(SOLVE_TOL_M);
          if (r.reason === 'bound') expect(atBound(r.power)).toBe(true);
          if (r.reason === 'power' && shot !== 'roller') expect(Math.abs(r.error)).toBeLessThanOrEqual(2);
        }
      }
    }
    expect(worst).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
  }, 120_000);

  it('gives the same answer for the same inputs', () => {
    const disc = discById('compass');
    const setup = setupFor(disc, 'drive', 7);
    const a = solvePower(world, null, bo, disc, setup, lie, 82, 0.7);
    const b = solvePower(world, null, bo, disc, setup, lie, 82, 0.7);
    expect(b.power).toBe(a.power);
    expect(b.sims).toBe(a.sims);
    expect(b.error).toBe(a.error);
  });

  it('needs fewer simulations from a nearby setup\'s power', () => {
    const disc = discById('ridgeline');
    const cold = solvePower(world, null, bo, disc, setupFor(disc, 'drive', 0), lie, 90);
    const warm = solvePower(world, null, bo, disc, setupFor(disc, 'drive', 3), lie, 90, cold.power);
    expect(warm.sims).toBeLessThan(cold.sims);
  });

  it('does not hang or throw with a trunk in the way', () => {
    for (const z of [-6, -15, -40]) {
      const w = flat([{ x: 0, z, trunkRadius: 0.6, height: 14, canopyBottom: 5, canopyRadius: 3 }]);
      const l = teeLie(w);
      for (const id of ['anchor', 'tempest']) {
        const disc = discById(id);
        const r = solvePower(w, null, bo, disc, setupFor(disc, 'drive'), l, 80);
        expect(r.sims).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
        expect(r.power).toBeGreaterThanOrEqual(SOLVE_MIN_POWER);
        expect(r.power).toBeLessThanOrEqual(SOLVE_MAX_POWER);
        expect(Number.isFinite(r.error)).toBe(true);
      }
    }
  });

  it('finds the power below a peak when full power runs shorter (a roller curling off)', async () => {
    const spy = vi.mocked(predict.predictFlight);
    const real = (await vi.importActual<typeof import('../predict')>('../predict')).predictFlight;
    const disc = discById('tempest');
    const setup = setupFor(disc, 'roller');
    // Range climbs to 85 m at 0.7, then falls to 57 m at full power.
    const range = (p: number) => (p <= 0.7 ? 20 + (65 * (p - 0.05)) / 0.65 : 85 - (28 * (p - 0.7)) / 0.3);
    const fake = (...args: Parameters<typeof real>) => {
      const pred = real(...args);
      const r = range(args[5]);
      return { ...pred, rest: { x: 0, y: 0, z: -r } };
    };
    spy.mockImplementation(fake);
    try {
      for (const hint of [null, 0.9]) {
        const r = solvePower(world, null, bo, disc, setup, lie, 80, hint);
        expect(r.reason, `hint ${hint}`).toBe('range');
        expect(Math.abs(range(r.power) - 80), `hint ${hint}`).toBeLessThanOrEqual(SOLVE_TOL_M);
        expect(r.power, `hint ${hint}`).toBeLessThan(0.7);
        expect(r.sims).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
      }
      // Out of reach even at the peak: the best it found, near the peak.
      const far = solvePower(world, null, bo, disc, setup, lie, 120);
      expect(far.sims).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
      expect(range(far.power)).toBeGreaterThan(80);
    } finally {
      spy.mockImplementation(real);
    }
  });

  it('steps one simulation at a time', () => {
    const disc = discById('compass');
    const s = new RangeSearch(world, null, bo, disc, setupFor(disc, 'approach'), lie, 55);
    let steps = 0;
    while (!s.done) {
      const before = s.sims;
      s.step();
      steps++;
      expect(s.sims).toBe(before + 1);
    }
    expect(steps).toBe(s.sims);
    s.step();
    expect(s.sims).toBe(steps);
  });
});

describe('solvePower on real holes, full power short', () => {
  /** A pro-tee throw toward the basket, a little right of it, in a steady wind. */
  function proTee(courseId: string, hole: number, discId: string, style: ThrowStyle, shot: ShotType) {
    const world = buildHoleWorld(courseById(courseId), hole);
    const wind = createWindField({ heading: 1.1 * hole, speed: 4 + (hole % 3) * 2, gust: 0 }, world, 1000 + hole, 1);
    const tee = world.tees.pro;
    const lie = throwLieFor(makeLie(world, tee.x, tee.z, true, bo), tee);
    const B = world.basket;
    const heading = Math.atan2(B.x - lie.position.x, -(B.z - lie.position.z));
    const disc = discById(discId);
    const setup = defaultSetup(bo, disc, style, shot, heading + 0.05);
    const rangeAt = (power: number) => {
      const p = predict.predictFlight(world, wind, bo, disc, setup, power, lie);
      return { range: Math.hypot(p.rest.x - lie.position.x, p.rest.z - lie.position.z), blocked: p.blocked !== null };
    };
    return { solve: (range: number) => solvePower(world, wind, bo, disc, setup, lie, range), rangeAt };
  }

  // Each answered full power with a 6 to 17 m miss before the search looked below a short full power.
  const cases: [string, string, number, string, ShotType, number, string, number][] = [
    ['a trunk blocks full power and 0.95', 'cedar-hollow', 3, 'halcyon', 'drive', 104.3, 'blocked', 0.95],
    ['a roller curls off past 0.75', 'cedar-hollow', 1, 'tempest', 'roller', 84.6, 'clear', 0.95],
    ['trunks block 0.6 and full power, not 0.7 to 0.85', 'cedar-hollow', 2, 'compass', 'drive', 56, 'blocked', 0.95],
    // Here every look from 0.7 to 0.85 is blocked too; the answer is just below full power.
    ['a trunk blocks full power, not 0.95 to 0.975', 'cedar-hollow', 9, 'switchback', 'drive', 78, 'blocked', 0.99],
    ['trunks block every power, least just below full', 'cedar-hollow', 2, 'javelin', 'drive', 56, 'blocked', 0.99],
  ];
  for (const [why, courseId, hole, discId, shot, range, full, below] of cases) {
    it(`finds a lower power that reaches when ${why}`, () => {
      const h = proTee(courseId, hole, discId, 'backhand', shot);
      // The shape that fooled the old search: full power short, 0.6 shorter still.
      const top = h.rangeAt(1);
      expect(top.range).toBeLessThan(range - 5);
      expect(top.blocked).toBe(full === 'blocked');
      expect(h.rangeAt(0.6).range).toBeLessThan(top.range);
      const r = h.solve(range);
      expect(r.sims).toBeLessThanOrEqual(SOLVE_MAX_SIMS);
      expect(r.power).toBeLessThan(below);
      expect(Math.abs(r.error)).toBeLessThanOrEqual(2.5);
      expect(Math.abs(h.rangeAt(r.power).range - range - r.error)).toBeLessThan(1e-9);
    });
  }

  it('still answers full power in at most three simulations when a clear full power is far short', () => {
    const h = proTee('cedar-hollow', 1, 'tempest', 'backhand', 'roller');
    const r = h.solve(260);
    expect(r.power).toBe(1);
    expect(r.reason).toBe('bound');
    expect(r.sims).toBeLessThanOrEqual(3);
  });
});
