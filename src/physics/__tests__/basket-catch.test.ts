/**
 * Basket (DESIGN §5). Putts are fired at the basket from 2 m out with a putt's spin and a little
 * seeded wobble in hyzer and nose. Each reaches the front of the chains at an exact height in the
 * heart (1.02–1.22 m) and an exact sideways offset from the pole. Every case runs 300 seeded putts.
 */
import { describe, expect, it } from 'vitest';
import { BASKET } from '../../core/constants';
import { createRng } from '../../core/rng';
import type { DiscDef, ThrowResult, Vec3, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { createBasketCollider } from '../basket';
import { DiscBody, type BodyCollider } from '../colliders';
import { releaseFromAngles, simulateThrow, simulateThrowWith, type ReleaseAngles } from '../sim';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

const BASKET_Z = -10;
const WORLD = makeTestWorld({ basket: { x: 0, z: BASKET_Z }, size: 60, cell: 1 });
const putter = discById('anchor');
const RUN = 2;
/** Where "arrives at" is measured: the front of the chains. */
const FRONT = 0.25;

/**
 * A putt from RUN meters out that meets the front of the chains at `height`, `offset` meters right
 * of the pole. A first flight with no basket measures the arrival; the release then shifts by the miss.
 */
function putt(speed: number, offset: number, height: number, seed: number, disc: DiscDef = putter, run = RUN): ThrowResult {
  const r = createRng(seed * 7919 + 13);
  const g = 9.81 * 0.75;
  const angles: ReleaseAngles = {
    position: { x: offset, y: height, z: BASKET_Z + run },
    speed,
    heading: 0,
    hyzerDeg: r.gauss() * 3,
    launchDeg: (Math.atan((g * run) / (2 * speed * speed)) * 180) / Math.PI,
    noseDeg: r.gauss(),
    spinRatio: 0.42,
    spinSign: r.next() < 0.5 ? -1 : 1,
  };
  let arrive = height;
  const probe: BodyCollider = {
    step(body) {
      if (body.pos.z > BASKET_Z + FRONT) return false;
      arrive = body.pos.y;
      return true;
    },
  };
  simulateThrowWith(WORLD, CALM, disc, releaseFromAngles(disc, angles), { seed, maxTime: 3 }, [probe]);
  angles.position.y += height - arrive;
  return simulateThrow(WORLD, CALM, disc, releaseFromAngles(disc, angles), { seed, maxTime: 6 });
}

function catchRate(v0: number, v1: number, o0: number, o1: number, n = 300, seed0 = 1): number {
  const r = createRng(seed0 * 31 + 5);
  let held = 0;
  for (let i = 0; i < n; i++) {
    const v = r.range(v0, v1);
    const off = r.range(o0, o1) * (r.next() < 0.5 ? -1 : 1);
    const h = r.range(1.02, 1.22);
    if (putt(v, off, h, seed0 * 100000 + i + 1).rest.inBasket) held++;
  }
  return held / n;
}

/** Drop a disc from rest at a point relative to the pole base. */
function drop(x: number, y: number, z: number, seed = 1): ThrowResult {
  const release = releaseFromAngles(putter, {
    position: { x, y, z: BASKET_Z + z },
    speed: 0.05,
    heading: 0,
    hyzerDeg: 0,
    launchDeg: -80,
    noseDeg: 80,
    spinRatio: 2,
    spinSign: -1,
  });
  return simulateThrow(WORLD, CALM, putter, release, { seed, maxTime: 6 });
}

const types = (r: ThrowResult) => r.events.map((e) => e.type);

describe('catch targets', () => {
  it('center hits at 6–11 m/s are caught at least 97% of the time', () => {
    expect(catchRate(6, 11, 0, 0.05)).toBeGreaterThanOrEqual(0.97);
  });

  it('hits 0.20–0.27 m off center at 6–11 m/s are caught 60–85% of the time', () => {
    const k = catchRate(6, 11, 0.2, 0.27);
    expect(k).toBeGreaterThanOrEqual(0.6);
    expect(k).toBeLessThanOrEqual(0.85);
  });

  it('center hits above 15 m/s are caught 85–95% of the time', () => {
    const k = catchRate(15, 20, 0, 0.05);
    expect(k).toBeGreaterThanOrEqual(0.85);
    expect(k).toBeLessThanOrEqual(0.95);
  });

  it('catches fall away past the edge of the chains', () => {
    const edge = catchRate(6, 11, 0.27, 0.33, 150);
    expect(edge).toBeLessThan(0.4);
    expect(catchRate(6, 11, 0.36, 0.45, 100)).toBe(0);
  });
});

describe('what a catch looks like', () => {
  it('a caught putt rings the chains, then is holed and rests in the tray', () => {
    const r = putt(8, 0.02, 1.12, 3);
    expect(r.rest.inBasket).toBe(true);
    const t = types(r);
    expect(t).toContain('chains');
    expect(t.slice(-2)).toEqual(['holed', 'rest']);
    expect(r.firstGround).toBe(-1);
    const p = r.rest.position;
    expect(Math.hypot(p.x, p.z - BASKET_Z)).toBeLessThan(BASKET.trayRadius);
    expect(p.y).toBeGreaterThan(BASKET.trayRimHeight - BASKET.trayDepth - 0.01);
    expect(p.y).toBeLessThan(BASKET.trayRimHeight + 0.15);
  });

  it('chain events scale with speed', () => {
    const slow = putt(6, 0.02, 1.12, 4).events.find((e) => e.type === 'chains')!;
    const fast = putt(14, 0.02, 1.12, 4).events.find((e) => e.type === 'chains')!;
    expect(fast.intensity).toBeGreaterThan(slow.intensity);
  });

  it('a putt that misses wide passes untouched', () => {
    const r = putt(8, 0.6, 1.12, 5);
    expect(r.rest.inBasket).toBe(false);
    expect(types(r)).not.toContain('chains');
  });
});

describe('rigid parts', () => {
  it('a disc dropped into the tray is holed', () => {
    for (const [x, z] of [[0.15, 0], [-0.12, 0.1], [0, -0.18]]) {
      const r = drop(x, 0.78, z);
      expect(r.rest.inBasket, `drop at ${x}, ${z}`).toBe(true);
      expect(types(r)).toContain('holed');
    }
    // From higher up it falls through the chains first.
    expect(drop(0.16, 1.1, 0).rest.inBasket).toBe(true);
  });

  it('a disc landing on top of the band is not holed', () => {
    for (const [x, z] of [[0, 0], [0.08, -0.05]]) {
      const r = drop(x, 1.8, z);
      expect(r.rest.inBasket, `drop at ${x}, ${z}`).toBe(false);
      expect(r.rest.position.y).toBeGreaterThan(BASKET.bandTop);
      expect(types(r)).toContain('band');
      expect(types(r)).not.toContain('holed');
      expect(r.stats.totalTime).toBeLessThan(6);
    }
  });

  it('a putt that hits the cage from outside, below the rim, bounces off and is not holed', () => {
    for (const v of [5, 8, 12]) {
      const r = putt(v, 0.03, 0.7, 6);
      expect(r.rest.inBasket, `${v} m/s`).toBe(false);
      expect(types(r)).toContain('cage');
      const p = r.rest.position;
      expect(Math.hypot(p.x, p.z - BASKET_Z)).toBeGreaterThan(BASKET.trayRadius);
    }
  });

  it('a putt over the top clangs off the band', () => {
    const r = putt(9, 0.0, 1.4, 7);
    expect(types(r)).toContain('band');
  });

  it('a disc sliding along the ground stops at the pole', () => {
    const release = releaseFromAngles(putter, {
      position: { x: 0.01, y: 0.02, z: BASKET_Z + 0.8 },
      speed: 3,
      heading: 0,
      hyzerDeg: 0,
      launchDeg: 0,
      noseDeg: 0,
      spinRatio: 0.3,
      spinSign: -1,
    });
    const r = simulateThrow(WORLD, CALM, putter, release, { seed: 1 });
    expect(types(r)).toContain('pole');
    expect(r.rest.inBasket).toBe(false);
    expect(r.rest.position.z).toBeGreaterThan(BASKET_Z);
  });
});

describe('determinism and reuse', () => {
  it('the same putt and seed give the same result; scatter is seeded', () => {
    const a = putt(10, 0.22, 1.12, 11);
    const b = putt(10, 0.22, 1.12, 11);
    expect(Array.from(b.samples)).toEqual(Array.from(a.samples));
    expect(b.events).toEqual(a.events);
    let differs = false;
    for (let s = 12; s < 20 && !differs; s++) {
      const c = putt(10, 0.22, 1.12, s);
      differs = c.rest.position.x !== a.rest.position.x;
    }
    expect(differs).toBe(true);
  });

  it('one collider per world, reset between throws', () => {
    expect(createBasketCollider(WORLD)).toBe(createBasketCollider(WORLD));
    const first = putt(12, 0.05, 1.12, 21);
    putt(16, -0.1, 1.1, 22);
    const again = putt(12, 0.05, 1.12, 21);
    expect(again.rest.position).toEqual(first.rest.position);
  });

  it('costs little when the disc is far from the basket', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -300 }, size: { minX: -150, maxX: 150, minZ: -320, maxZ: 40 }, cell: 4 });
    const disc = discById('tempest');
    const rel = releaseFromAngles(disc, {
      position: { x: 0, y: 1, z: 0 }, speed: 28.6, heading: 0, hyzerDeg: 0, launchDeg: 9, noseDeg: -1, spinRatio: 0.5, spinSign: -1,
    });
    const collider = createBasketCollider(world);
    const body = DiscBody.fromDisc(disc);
    body.pos.y = 1;
    const rng = createRng(1);
    const t0 = performance.now();
    for (let i = 0; i < 200000; i++) collider.step(body, 0.001, 0, rng, noEmit);
    const perStep = (performance.now() - t0) / 200000;
    expect(perStep).toBeLessThan(0.0005);
    expect(simulateThrow(world, CALM, disc, rel, { seed: 1 }).rest.inBasket).toBe(false);
  });
});

const noEmit = () => {};
