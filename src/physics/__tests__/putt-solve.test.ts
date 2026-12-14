/**
 * Putting (DESIGN §8): the solved perfect putt is holed, and makeChance behaves.
 */
import { describe, expect, it } from 'vitest';
import type { DifficultyDef, GolferDef, HoleWorld, LieInfo, ShotSetup, Vec3, WindField } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { makeTestWorld } from '../../testing/worlds';
import { PERFECT, predictFlight } from '../predict';
import { PuttPowerSearch, solvePutt, solvePuttDetailed, solvePuttPower } from '../putt';
import { simulateThrow } from '../sim';
import { computeRelease, perfectSwing } from '../throwModel';
import { createWindField, STILL_AIR } from '../wind';

const bo = golferById('bo');
const anchor = discById('anchor');

function uniform(heading: number, speed: number): WindField {
  const wx = Math.sin(heading) * speed;
  const wz = -Math.cos(heading) * speed;
  return {
    state: { heading, speed, gust: 0 },
    sample(_x: number, _y: number, _z: number, _t: number, out: Vec3): Vec3 {
      out.x = wx; out.y = 0; out.z = wz;
      return out;
    },
  };
}

/** A green with the basket `d` meters north and `elev` meters up or down. */
function green(d: number, elev: number): HoleWorld {
  return makeTestWorld({ basket: { x: 0, z: -d }, size: 80, cell: 1, slope: { heading: 0, grade: elev / d }, greenRadius: 25 });
}

function lieAt(world: HoleWorld, x = 0, z = 0, powerFactor = 1, errorFactor = 1): LieInfo {
  const y = world.heightAt(x, z);
  const d = Math.hypot(world.basket.x - x, world.basket.z - z);
  return {
    position: { x, y, z }, surface: 'green', onTee: false, distanceToBasket: d, elevationToBasket: world.basket.y - y,
    slopeDeg: 0, obstruction: 0, powerFactor, errorFactor, inCircle1: d <= 10, inCircle2: d <= 20,
  };
}

/** Share of perfect, ideal runs of the solved putt that are holed. */
function perfectRate(world: HoleWorld, wind: WindField, golfer: GolferDef, lie: LieInfo, runs = 12): number {
  const s = solvePutt(world, wind, golfer, anchor, lie, DIFFICULTIES.amateur);
  let holed = 0;
  for (let k = 0; k < runs; k++) {
    const release = computeRelease({ golfer, disc: anchor, setup: s.setup, swing: perfectSwing(s.power), lie, difficulty: PERFECT, seed: k });
    if (simulateThrow(world, wind, anchor, release, { seed: 1000 + k, ideal: true }).rest.inBasket) holed++;
  }
  return holed / runs;
}

describe('the solved perfect putt', () => {
  const distances = [3, 5, 7.5, 10, 15, 20];
  const elevations = [-3, 0, 3];

  it('is holed at least 95% of the time from 3 to 20 m, 3 m up or down, in still air', () => {
    for (const d of distances) {
      for (const e of elevations) {
        const w = green(d, e);
        expect(perfectRate(w, STILL_AIR, bo, lieAt(w)), `${d} m, ${e} m`).toBeGreaterThanOrEqual(0.95);
      }
    }
  });

  it('allows for a 6 m/s crosswind from either side', () => {
    for (const d of distances) {
      for (const e of elevations) {
        const w = green(d, e);
        for (const side of [-1, 1]) {
          const wind = uniform((side * Math.PI) / 2, 6);
          expect(perfectRate(w, wind, bo, lieAt(w), 8), `${d} m, ${e} m, wind ${side}`).toBeGreaterThanOrEqual(0.95);
        }
      }
    }
  });

  it('allows for a gusty hole wind, and for lefties', () => {
    // A gust can still blow a slow disc off the rim after the chains stop it.
    const kofi = golferById('kofi');
    for (const d of [4, 9, 16]) {
      const w = green(d, 1);
      const wind = createWindField({ heading: 2.2, speed: 6, gust: 0.9 }, w, 3);
      expect(perfectRate(w, wind, bo, lieAt(w), 40), `${d} m`).toBeGreaterThanOrEqual(0.9);
      expect(perfectRate(w, wind, kofi, lieAt(w), 40), `${d} m lefty`).toBeGreaterThanOrEqual(0.9);
    }
  });

  it('allows for a weak lie and an angled approach', () => {
    const w = makeTestWorld({ basket: { x: 5, z: -8 }, size: 80, cell: 1, greenRadius: 25 });
    const lie = lieAt(w, -4, 2, 0.88, 1.25);
    expect(perfectRate(w, STILL_AIR, bo, lie)).toBeGreaterThanOrEqual(0.95);
  });

  it('shows in the preview as holed', () => {
    const w = green(8, 0.5);
    const lie = lieAt(w);
    const s = solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur);
    expect(predictFlight(w, null, bo, anchor, s.setup, s.power, lie).restInBasket).toBe(true);
  });
});

describe('the solution', () => {
  it('is a putt, with power in 0..1, distance from the lie, and a sane launch', () => {
    for (const d of [2, 6, 12, 19]) {
      const w = green(d, 0);
      const lie = lieAt(w);
      const s = solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur);
      expect(s.setup.shot).toBe('putt');
      expect(s.setup.discId).toBe('anchor');
      expect(s.power).toBeGreaterThanOrEqual(0);
      expect(s.power).toBeLessThanOrEqual(1);
      expect(s.distance).toBe(lie.distanceToBasket);
      expect(s.setup.launchDeg).toBeGreaterThan(0);
      expect(s.setup.launchDeg).toBeLessThan(30);
      expect(s.makeChance).toBeGreaterThanOrEqual(0);
      expect(s.makeChance).toBeLessThanOrEqual(1);
    }
  });

  it('needs more power from farther out and uphill', () => {
    const p = (d: number, e: number) => solvePutt(green(d, e), STILL_AIR, bo, anchor, lieAt(green(d, e)), DIFFICULTIES.amateur).power;
    expect(p(12, 0)).toBeGreaterThan(p(6, 0));
    expect(p(8, 2)).toBeGreaterThan(p(8, -2));
  });

  it('aims into a crosswind', () => {
    const w = green(10, 0);
    const lie = lieAt(w);
    const still = solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur).setup.heading;
    // Wind blowing toward +x (right): aim left of the still-air line.
    const right = solvePutt(w, uniform(Math.PI / 2, 5), bo, anchor, lie, DIFFICULTIES.amateur).setup.heading;
    expect(right).toBeLessThan(still - 0.01);
  });

  it('is deterministic', () => {
    const w = green(9, 1);
    const wind = createWindField({ heading: 1, speed: 4, gust: 0.4 }, w, 2);
    const a = solvePuttDetailed(w, wind, bo, anchor, lieAt(w), DIFFICULTIES.pro);
    const b = solvePuttDetailed(w, wind, bo, anchor, lieAt(w), DIFFICULTIES.pro);
    expect(b).toEqual(a);
  });
});

describe('makeChance', () => {
  const chance = (d: number, golfer: GolferDef = bo, diff: DifficultyDef = DIFFICULTIES.amateur) => {
    const w = green(d, 0);
    return solvePutt(w, STILL_AIR, golfer, anchor, lieAt(w), diff).makeChance;
  };

  it('falls with distance', () => {
    const c = [3, 5, 7.5, 10, 15, 20].map((d) => chance(d));
    for (let i = 1; i < c.length; i++) expect(c[i], `step ${i}: ${c.join(', ')}`).toBeLessThanOrEqual(c[i - 1]);
    expect(c[0]).toBeGreaterThanOrEqual(0.95);
    expect(c[5]).toBeLessThan(0.3);
  });

  it('rises with the putting attribute', () => {
    const g = (putting: number): GolferDef => ({ ...bo, attributes: { ...bo.attributes, putting } });
    for (const d of [6, 10, 15]) {
      const lo = chance(d, g(45));
      const mid = chance(d, g(75));
      const hi = chance(d, g(99));
      expect(mid, `${d} m`).toBeGreaterThanOrEqual(lo);
      expect(hi, `${d} m`).toBeGreaterThanOrEqual(mid);
      expect(hi, `${d} m`).toBeGreaterThan(lo);
    }
  });

  it('falls with difficulty', () => {
    const at = (id: keyof typeof DIFFICULTIES) => chance(9, bo, DIFFICULTIES[id]);
    expect(at('rookie')).toBeGreaterThanOrEqual(at('amateur'));
    expect(at('amateur')).toBeGreaterThanOrEqual(at('pro'));
    expect(at('pro')).toBeGreaterThanOrEqual(at('tour'));
    expect(at('rookie')).toBeGreaterThan(at('tour'));
  });
});

describe('speed', () => {
  it('solves a putt, make chance included, in well under 40 ms', () => {
    const cases = [3, 6, 9, 12, 15, 18].map((d) => {
      const w = green(d, d % 2 ? 1 : -1);
      return { w, lie: lieAt(w), wind: createWindField({ heading: 2, speed: 5, gust: 0.4 }, w, 1) };
    });
    solvePutt(cases[0].w, cases[0].wind, bo, anchor, cases[0].lie, DIFFICULTIES.amateur);
    const t0 = performance.now();
    for (const c of cases) solvePutt(c.w, c.wind, bo, anchor, c.lie, DIFFICULTIES.amateur);
    const ms = (performance.now() - t0) / cases.length;
    expect(ms).toBeLessThan(40);
  });
});

describe('the fixed-angle putt power', () => {
  /** A perfect putt of `setup` at `power`, flown ideal: is it holed? */
  const holed = (world: HoleWorld, wind: WindField, lie: LieInfo, setup: ShotSetup, power: number) => {
    const release = computeRelease({ golfer: bo, disc: anchor, setup, swing: perfectSwing(power), lie, difficulty: PERFECT, seed: 1 });
    return simulateThrow(world, wind, anchor, release, { seed: 1, ideal: true }).rest.inBasket;
  };

  it('agrees with solvePutt for the solver\'s own angles', () => {
    for (const d of [4, 8, 14]) {
      const w = green(d, 0);
      const lie = lieAt(w);
      const sol = solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur);
      const r = solvePuttPower(w, STILL_AIR, bo, anchor, lie, sol.setup);
      expect(Math.abs(r.power - sol.power), `${d} m`).toBeLessThan(0.02);
      expect(r.trials).toBeLessThanOrEqual(12);
      expect(r.reachable).toBe(true);
    }
  });

  it('holes the putt with the player\'s own launch, hyzer, or nose', () => {
    const wind = uniform(Math.PI / 2, 3);
    for (const d of [5, 9]) {
      const w = green(d, 0);
      const lie = lieAt(w);
      const sol = solvePutt(w, wind, bo, anchor, lie, DIFFICULTIES.amateur);
      for (const change of [{ launchDeg: sol.setup.launchDeg + 3 }, { launchDeg: sol.setup.launchDeg - 2 }, { hyzerDeg: 4 }, { noseDeg: -1 }]) {
        const setup = { ...sol.setup, ...change };
        const r = solvePuttPower(w, wind, bo, anchor, lie, setup, sol.power);
        expect(r.trials, JSON.stringify(change)).toBeLessThanOrEqual(12);
        expect(holed(w, wind, lie, setup, r.power), `${d} m ${JSON.stringify(change)}`).toBe(true);
      }
    }
  });

  it('says full power when the angles cannot reach', () => {
    const w = green(18, 0);
    const lie = lieAt(w);
    const sol = solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur);
    const r = solvePuttPower(w, STILL_AIR, bo, anchor, lie, { ...sol.setup, launchDeg: -12 });
    expect(r.power).toBe(1);
    expect(r.reachable).toBe(false);
  });

  it('is deterministic and runs a trial a step', () => {
    const w = green(7, 1);
    const lie = lieAt(w);
    const setup = { ...solvePutt(w, STILL_AIR, bo, anchor, lie, DIFFICULTIES.amateur).setup, launchDeg: 12 };
    const a = solvePuttPower(w, STILL_AIR, bo, anchor, lie, setup, 0.4);
    const s = new PuttPowerSearch(w, STILL_AIR, bo, anchor, lie, setup, 0.4);
    while (!s.done) {
      const n = s.trials;
      s.step();
      expect(s.trials).toBe(n + 1);
    }
    expect(s.power).toBe(a.power);
    expect(s.trials).toBe(a.trials);
  });
});
