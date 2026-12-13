import { describe, expect, it } from 'vitest';
import type { DiscDef, HoleWorld, ReleaseState, ThrowResult, Vec3, WindField } from '../../core/types';
import { DISCS, discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import type { BodyCollider } from '../colliders';
import { releaseFromAngles, simulateThrow, simulateThrowWith } from '../sim';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

/** Basket far away so it never takes part. */
const WORLD = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, cell: 4 });

/** Full-drive release speed, DESIGN §6. */
function driveSpeed(disc: DiscDef, power: number): number {
  const t = TUNING.throw;
  return (t.driveBase + t.drivePerPower * power) * (t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed));
}

interface Opts { power?: number; speed?: number; hyzer?: number; launch?: number; nose?: number; spinSign?: 1 | -1; height?: number }
function release(disc: DiscDef, o: Opts = {}): ReleaseState {
  return releaseFromAngles(disc, {
    position: { x: 0, y: o.height ?? 1, z: 0 },
    speed: o.speed ?? driveSpeed(disc, o.power ?? 75),
    heading: 0,
    hyzerDeg: o.hyzer ?? 0,
    launchDeg: o.launch ?? 9,
    noseDeg: o.nose ?? -1,
    spinRatio: 0.5,
    spinSign: o.spinSign ?? -1,
  });
}

const tempest = discById('tempest');

describe('result shape', () => {
  const r = simulateThrow(WORLD, CALM, tempest, release(tempest), { seed: 3 });

  it('samples are count × 7 floats, sample 0 is the release', () => {
    expect(r.sampleHz).toBe(120);
    expect(r.samples.length).toBe(r.count * 7);
    expect(r.samples[0]).toBeCloseTo(0, 5);
    expect(r.samples[1]).toBeCloseTo(1, 5);
    expect(r.samples[2]).toBeCloseTo(0, 5);
    const q = Array.from(r.samples.slice(3, 7));
    expect(Math.hypot(...q)).toBeCloseTo(1, 5);
  });

  it('samples run at sampleHz until rest', () => {
    expect(r.count).toBeGreaterThan(Math.floor(r.stats.totalTime * r.sampleHz));
    expect(r.count).toBeLessThanOrEqual(Math.ceil(r.stats.totalTime * r.sampleHz) + 2);
    // Consecutive samples are 1/120 s apart, so steps are short and smooth.
    for (let i = 1; i < 120; i++) {
      const d = Math.hypot(r.samples[i * 7] - r.samples[(i - 1) * 7], r.samples[i * 7 + 1] - r.samples[(i - 1) * 7 + 1], r.samples[i * 7 + 2] - r.samples[(i - 1) * 7 + 2]);
      expect(d).toBeLessThan(0.3);
    }
  });

  it('events run from release to rest, in time order', () => {
    expect(r.events[0].type).toBe('release');
    expect(r.events[r.events.length - 1].type).toBe('rest');
    for (let i = 1; i < r.events.length; i++) expect(r.events[i].t).toBeGreaterThanOrEqual(r.events[i - 1].t);
    for (const e of r.events) {
      expect(e.intensity).toBeGreaterThanOrEqual(0);
      expect(e.intensity).toBeLessThanOrEqual(1);
    }
    expect(r.events.filter((e) => e.type === 'apex')).toHaveLength(1);
    const ground = r.events.find((e) => e.type === 'ground')!;
    expect(ground.surface).toBe('fairway');
    expect(ground.t).toBeCloseTo(r.stats.airTime, 3);
  });

  it('stats agree with the samples', () => {
    expect(r.stats.releaseSpeed).toBeCloseTo(28.6, 1);
    expect(r.stats.spinRpm).toBeGreaterThan(1100);
    expect(r.stats.spinRpm).toBeLessThan(1400);
    expect(r.firstGround).toBeGreaterThan(0);
    const fg = r.firstGround;
    const carry = Math.hypot(r.samples[fg * 7], r.samples[fg * 7 + 2]);
    expect(Math.abs(carry - r.stats.carry)).toBeLessThan(0.5);
    expect(r.stats.total).toBeCloseTo(Math.hypot(r.rest.position.x, r.rest.position.z), 5);
    let maxY = -Infinity;
    for (let i = 0; i < r.count; i++) maxY = Math.max(maxY, r.samples[i * 7 + 1]);
    expect(r.stats.apex).toBeCloseTo(maxY - 1, 1);
    expect(r.rest.inBasket).toBe(false);
    expect(r.rest.inWater).toBe(false);
  });

  it('stopAtGround ends at first contact', () => {
    const s = simulateThrow(WORLD, CALM, tempest, release(tempest), { seed: 3, stopAtGround: true });
    expect(s.stats.totalTime).toBeCloseTo(r.stats.airTime, 3);
    expect(s.stats.carry).toBeCloseTo(r.stats.carry, 3);
    expect(s.events[s.events.length - 1].type).toBe('ground');
  });

  it('honors sampleHz', () => {
    const s = simulateThrow(WORLD, CALM, tempest, release(tempest), { seed: 3, sampleHz: 30 });
    expect(s.sampleHz).toBe(30);
    expect(s.count).toBeLessThan(r.count / 3);
    expect(s.rest.position.x).toBeCloseTo(r.rest.position.x, 6);
  });
});

describe('determinism', () => {
  it('the same inputs and seed give identical samples and events', () => {
    const w = makeTestWorld({
      size: { minX: -100, maxX: 100, minZ: -200, maxZ: 40 },
      basket: { x: 0, z: -190 },
      trees: [
        { x: 2, z: -40, species: 'maple', height: 12, canopyRadius: 5 },
        { x: -6, z: -70, species: 'fir' },
        { x: 4, z: -90, species: 'shrub' },
      ],
      rocks: [{ x: -3, z: -100, radius: 1.2 }],
      cell: 2,
    });
    const rel = release(tempest, { hyzer: 10 });
    const a = simulateThrow(w, CALM, tempest, rel, { seed: 42 });
    const b = simulateThrow(w, CALM, tempest, rel, { seed: 42 });
    expect(b.count).toBe(a.count);
    expect(Array.from(b.samples)).toEqual(Array.from(a.samples));
    expect(b.events).toEqual(a.events);
    expect(b.stats).toEqual(a.stats);
  });
});

describe('extra colliders', () => {
  it('a collider that holds the disc ends the throw in the basket', () => {
    let resets = 0;
    let steps = 0;
    const catcher: BodyCollider = {
      reset: () => {
        resets++;
      },
      step(body, dt, t, rng, emit) {
        steps++;
        expect(dt).toBe(0.001);
        expect(typeof rng.next()).toBe('number');
        if (body.pos.z < -40) {
          emit('holed', 1);
          return true;
        }
        return false;
      },
    };
    const r = simulateThrowWith(WORLD, CALM, tempest, release(tempest), { seed: 1 }, [catcher]);
    expect(resets).toBe(1);
    expect(steps).toBeGreaterThan(1000);
    expect(r.rest.inBasket).toBe(true);
    expect(r.rest.position.z).toBeLessThan(-40);
    expect(r.rest.position.z).toBeGreaterThan(-41);
    expect(r.firstGround).toBe(-1);
    expect(r.stats.carry).toBeCloseTo(r.stats.total, 6);
    expect(r.events.map((e) => e.type).slice(-2)).toEqual(['holed', 'rest']);
  });

  it('a disc resting on a collider above the ground comes to rest without being holed', () => {
    // A flat shelf 1.4 m up, like the top of a basket band.
    const top = 1.4;
    const shelf: BodyCollider = {
      step(body) {
        const p = body.pos;
        if (p.z < -2 || p.z > 2 || Math.abs(p.x) > 2) return false;
        const s = body.support(0, -1, 0, { x: 0, y: 0, z: 0 });
        if (s.y < top) {
          p.y += top - s.y;
          body.collide(s.x, top, s.z, 0, 1, 0, 0.2, 0.8);
        }
        return false;
      },
    };
    const putter = discById('anchor');
    const rel = releaseFromAngles(putter, {
      position: { x: 0, y: 1.6, z: 0 },
      speed: 0.5,
      heading: 0,
      hyzerDeg: 0,
      launchDeg: 0,
      noseDeg: 0,
      spinRatio: 0.2,
      spinSign: -1,
    });
    const r = simulateThrowWith(WORLD, CALM, putter, rel, { seed: 1 }, [shelf]);
    expect(r.stats.totalTime).toBeLessThan(3);
    expect(r.rest.inBasket).toBe(false);
    expect(r.rest.position.y).toBeGreaterThan(top);
    expect(r.firstGround).toBe(-1);
  });

  it('a collider can push the disc with impulses', () => {
    // A soft wall at z = −20 that stops the disc dead.
    const wall: BodyCollider = {
      step(body) {
        if (body.pos.z < -20 && body.vel.z < 0) {
          const p = body.pos;
          body.applyImpulse(p.x, p.y, p.z, 0, 0, -body.vel.z * body.mass);
        }
        return false;
      },
    };
    const r = simulateThrowWith(WORLD, CALM, tempest, release(tempest), { seed: 1 }, [wall]);
    expect(r.rest.position.z).toBeGreaterThan(-21);
    expect(r.rest.inBasket).toBe(false);
  });
});

describe('sanity', () => {
  it('no NaN, and every throw rests on the ground within 30 s', () => {
    const discs = [discById('anchor'), discById('switchback'), discById('talon'), tempest, discById('feather'), discById('monolith')];
    let n = 0;
    for (const disc of discs) {
      for (const hyzer of [-90, -45, 0, 45, 80]) {
        for (const [launch, nose] of [[-10, 0], [9, -1], [30, 10], [60, -15]]) {
          for (const speed of [4, 18, 34]) {
            const r = simulateThrowWith(WORLD, CALM, disc, release(disc, { hyzer, launch, nose, speed }), { seed: n++ }, []);
            for (let i = 0; i < r.samples.length; i++) expect(Number.isFinite(r.samples[i])).toBe(true);
            expect(r.stats.totalTime).toBeLessThan(30);
            const p = r.rest.position;
            const g = WORLD.heightAt(p.x, p.z);
            expect(p.y).toBeGreaterThanOrEqual(g - 1e-3);
            expect(p.y).toBeLessThan(g + disc.diameterM / 2 + 0.02);
            expect(r.events[r.events.length - 1].type).toBe('rest');
          }
        }
      }
    }
    // 360 full throws: a few seconds alone, more while the whole suite runs in parallel.
  }, 30_000);

  it('spin decays by no more than a quarter over six seconds of flight', () => {
    // Spin is read from consecutive orientation samples about the disc normal.
    const r = simulateThrowWith(WORLD, CALM, tempest, release(tempest, { launch: 12 }), { seed: 1, maxTime: 6.2 }, []);
    const spinAt = (i: number) => {
      const a = r.samples.slice(i * 7 + 3, i * 7 + 7);
      const b = r.samples.slice((i + 1) * 7 + 3, (i + 1) * 7 + 7);
      // Relative rotation b · a⁻¹; its angle over 1/120 s.
      const dw = b[3] * a[3] + b[0] * a[0] + b[1] * a[1] + b[2] * a[2];
      return (2 * Math.acos(Math.min(1, Math.abs(dw)))) * r.sampleHz;
    };
    const air = Math.min(r.firstGround > 0 ? r.firstGround : r.count, 6 * r.sampleHz) - 2;
    expect(air).toBeGreaterThan(4.5 * r.sampleHz);
    const ratio = spinAt(air) / spinAt(1);
    expect(ratio).toBeGreaterThan(0.75 - (6 - air / r.sampleHz) * 0.05);
    expect(ratio).toBeLessThan(1);
  });
});

describe('mirror', () => {
  /** Mirror about x = 0: x flips; the quaternion (x, y, z, w) becomes (x, −y, −z, w). Exact, not approximate. */
  function expectMirror(a: ThrowResult, b: ThrowResult): void {
    expect(b.count).toBe(a.count);
    let worst = 0;
    for (let i = 0; i < a.count; i++) {
      const o = i * 7;
      worst = Math.max(
        worst,
        Math.abs(b.samples[o] + a.samples[o]),
        Math.abs(b.samples[o + 1] - a.samples[o + 1]),
        Math.abs(b.samples[o + 2] - a.samples[o + 2]),
        Math.abs(b.samples[o + 3] - a.samples[o + 3]),
        Math.abs(b.samples[o + 4] + a.samples[o + 4]),
        Math.abs(b.samples[o + 5] + a.samples[o + 5]),
        Math.abs(b.samples[o + 6] - a.samples[o + 6]),
      );
    }
    expect(worst).toBeLessThan(1e-6);
    expect(b.events.map((e) => e.type)).toEqual(a.events.map((e) => e.type));
    expect(b.rest.position.x).toBe(-a.rest.position.x);
  }

  it('left-hand and forehand spin mirror right-hand backhand exactly', () => {
    for (const disc of [tempest, discById('mirage'), discById('anchor')]) {
      for (const hyzer of [-20, 0, 25]) {
        const rh = simulateThrowWith(WORLD, CALM, disc, release(disc, { hyzer, spinSign: -1 }), { seed: 5 }, []);
        const lh = simulateThrowWith(WORLD, CALM, disc, release(disc, { hyzer, spinSign: 1 }), { seed: 5 }, []);
        expectMirror(rh, lh);
      }
    }
  });

  it('a roller mirrors too', () => {
    const sw = discById('switchback');
    const a = simulateThrowWith(WORLD, CALM, sw, release(sw, { hyzer: -70, launch: 5, speed: 26, spinSign: -1 }), { seed: 5 }, []);
    const b = simulateThrowWith(WORLD, CALM, sw, release(sw, { hyzer: -70, launch: 5, speed: 26, spinSign: 1 }), { seed: 5 }, []);
    expectMirror(a, b);
  });
});

describe('speed', () => {
  it('a full drive simulates in a few milliseconds', () => {
    // Warm up the JIT, then time 200 drives across the catalog.
    for (let i = 0; i < 20; i++) simulateThrowWith(WORLD, CALM, DISCS[i % DISCS.length], release(DISCS[i % DISCS.length]), { seed: i }, []);
    const n = 200;
    let ms = 0;
    for (let i = 0; i < n; i++) {
      const disc = DISCS[i % DISCS.length];
      const rel = release(disc, { hyzer: (i % 5) * 8 - 16 });
      const t0 = performance.now();
      simulateThrowWith(WORLD, CALM, disc, rel, { seed: i }, []);
      ms += performance.now() - t0;
    }
    const mean = ms / n;
    console.log(`flight sim: ${mean.toFixed(2)} ms per full drive (mean of ${n})`);
    // Generous bound so a busy machine does not fail the suite; the target is about 3 ms.
    expect(mean).toBeLessThan(8);
  });
});
