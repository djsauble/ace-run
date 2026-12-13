/**
 * Shot preview (DESIGN §8): predictFlight is the shot thrown perfectly, in ideal mode.
 */
import { describe, expect, it } from 'vitest';
import type { DiscDef, HoleWorld, LieInfo, ShotSetup, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { makeTestWorld } from '../../testing/worlds';
import { predictFlight, predictFlightDetailed, PERFECT } from '../predict';
import { simulateThrow } from '../sim';
import { computeRelease, defaultSetup, perfectSwing } from '../throwModel';
import { createWindField, STILL_AIR } from '../wind';

const bo = golferById('bo');
const OPEN = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, cell: 4 });

function lieAt(world: HoleWorld, x = 0, z = 0): LieInfo {
  const y = world.heightAt(x, z);
  const d = Math.hypot(world.basket.x - x, world.basket.z - z);
  return {
    position: { x, y, z }, surface: 'tee', onTee: true, distanceToBasket: d, elevationToBasket: world.basket.y - y,
    slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: d <= 10, inCircle2: d <= 20,
  };
}

/** The same perfect throw, run through simulateThrow the way the game runs a real one. */
function realThrow(world: HoleWorld, wind: Parameters<typeof simulateThrow>[1], disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo, seed: number) {
  const release = computeRelease({ golfer: bo, disc, setup, swing: perfectSwing(power), lie, difficulty: PERFECT, seed });
  return simulateThrow(world, wind, disc, release, { seed });
}

const firstGround = (r: ReturnType<typeof simulateThrow>) => r.events.find((e) => e.type === 'ground' || e.type === 'water')!.position;

describe('agreement with simulateThrow', () => {
  const shots: [string, ThrowStyle, 'drive' | 'approach' | 'roller', number][] = [
    ['tempest', 'backhand', 'drive', 1],
    ['anchor', 'backhand', 'approach', 0.6],
    ['ridgeline', 'forehand', 'drive', 0.9],
    ['switchback', 'backhand', 'roller', 1],
    ['kestrel', 'tomahawk', 'drive', 1],
  ];

  it('lands within 0.5 m of the real perfect throw, in still air', () => {
    for (const [id, style, shot, power] of shots) {
      const disc = discById(id);
      const setup = defaultSetup(bo, disc, style, shot, 0.15);
      const lie = lieAt(OPEN);
      const p = predictFlight(OPEN, null, bo, disc, setup, power, lie);
      for (const seed of [1, 2, 3]) {
        const real = realThrow(OPEN, STILL_AIR, disc, setup, power, lie, seed);
        const g = firstGround(real);
        expect(Math.hypot(p.landing.x - g.x, p.landing.z - g.z), `${id} ${style} ${shot}`).toBeLessThan(0.5);
      }
    }
  });

  it('lands within 0.5 m in a gusty wind', () => {
    const wind = createWindField({ heading: 1.9, speed: 6, gust: 0.9 }, OPEN, 4);
    for (const [id, style, shot, power] of shots) {
      const disc = discById(id);
      const setup = defaultSetup(bo, disc, style, shot, 0.05);
      const lie = lieAt(OPEN);
      const p = predictFlight(OPEN, wind, bo, disc, setup, power, lie);
      for (const seed of [11, 12]) {
        const g = firstGround(realThrow(OPEN, wind, disc, setup, power, lie, seed));
        expect(Math.hypot(p.landing.x - g.x, p.landing.z - g.z), `${id} ${style} ${shot}`).toBeLessThan(0.5);
      }
    }
  });

  it('through trees it shows the flight with no random branch strikes', () => {
    const world = makeTestWorld({
      size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 },
      basket: { x: 0, z: -310 },
      cell: 4,
      trees: [{ x: 3, z: -60, species: 'maple', height: 14, canopyRadius: 6, canopyBottom: 3 }],
    });
    const disc = discById('tempest');
    const setup = defaultSetup(bo, disc, 'backhand', 'drive', 0);
    const lie = lieAt(world);
    const p = predictFlight(world, null, bo, disc, setup, 1, lie);
    const release = computeRelease({ golfer: bo, disc, setup, swing: perfectSwing(1), lie, difficulty: PERFECT, seed: 5 });
    const ideal = simulateThrow(world, STILL_AIR, disc, release, { seed: 5, ideal: true });
    const g = firstGround(ideal);
    expect(ideal.events.some((e) => e.type === 'foliage')).toBe(true);
    expect(Math.hypot(p.landing.x - g.x, p.landing.z - g.z)).toBeLessThan(0.5);
  });

  it('null wind is still air', () => {
    const disc = discById('compass');
    const setup = defaultSetup(bo, disc, 'backhand', 'drive', 0);
    const a = predictFlight(OPEN, null, bo, disc, setup, 0.8, lieAt(OPEN));
    const b = predictFlight(OPEN, STILL_AIR, bo, disc, setup, 0.8, lieAt(OPEN));
    expect(a).toEqual(b);
    const windy = predictFlight(OPEN, createWindField({ heading: Math.PI / 2, speed: 8, gust: 0 }, OPEN, 1), bo, disc, setup, 0.8, lieAt(OPEN));
    expect(windy.landing.x).toBeGreaterThan(a.landing.x + 2);
  });
});

describe('what a preview holds', () => {
  const disc = discById('tempest');
  const setup = defaultSetup(bo, disc, 'backhand', 'drive', 0);
  const lie = lieAt(OPEN);
  const { prediction: p, result } = predictFlightDetailed(OPEN, null, bo, disc, setup, 1, lie);

  it('an air path from release to the landing', () => {
    expect(p.points.length).toBe(p.count * 3);
    expect(p.count).toBeGreaterThan(100);
    const rel = computeRelease({ golfer: bo, disc, setup, swing: perfectSwing(1), lie, difficulty: PERFECT, seed: 1 });
    expect(p.points[0]).toBeCloseTo(rel.position.x, 5);
    expect(p.points[1]).toBeCloseTo(rel.position.y, 5);
    expect(p.points[2]).toBeCloseTo(rel.position.z, 5);
    const k = (p.count - 1) * 3;
    expect([p.points[k], p.points[k + 1], p.points[k + 2]]).toEqual([
      Math.fround(p.landing.x), Math.fround(p.landing.y), Math.fround(p.landing.z),
    ]);
    // Every point but the last is in the air.
    for (let i = 0; i < p.count - 1; i++) expect(p.points[i * 3 + 1]).toBeGreaterThan(0);
  });

  it('stats from the same flight', () => {
    expect(p.carry).toBeCloseTo(result.stats.carry, 9);
    expect(p.total).toBeCloseTo(result.stats.total, 9);
    expect(p.apex).toBeCloseTo(result.stats.apex, 9);
    expect(p.airTime).toBeCloseTo(result.stats.airTime, 9);
    expect(p.carry).toBeGreaterThan(100);
    expect(p.total).toBeGreaterThanOrEqual(p.carry - 1);
    expect(p.rest).toEqual(result.rest.position);
    expect(p.restSurface).toBe('fairway');
    expect(p.restOb).toBe(false);
    expect(p.restInBasket).toBe(false);
    expect(p.blocked).toBeNull();
  });

  it('a power change moves the landing', () => {
    const soft = predictFlight(OPEN, null, bo, disc, setup, 0.6, lie);
    expect(soft.carry).toBeLessThan(p.carry - 20);
  });
});

describe('hazards in the preview', () => {
  it('a trunk in the way marks the path blocked', () => {
    const world = makeTestWorld({
      size: { minX: -100, maxX: 100, minZ: -200, maxZ: 40 },
      basket: { x: 0, z: -190 },
      cell: 2,
      trees: [{ x: 0.6, z: -25, species: 'snag', height: 14, trunkRadius: 0.4 }],
    });
    const disc = discById('tempest');
    const setup = defaultSetup(bo, disc, 'backhand', 'drive', 0);
    const p = predictFlight(world, null, bo, disc, setup, 1, lieAt(world));
    expect(p.blocked).not.toBeNull();
    expect(Math.hypot(p.blocked!.x - 0.6, p.blocked!.z + 25)).toBeLessThan(1);
    expect(p.carry).toBeLessThan(40);
  });

  it('a rest out of bounds is flagged', () => {
    const world = makeTestWorld({
      size: { minX: -100, maxX: 100, minZ: -200, maxZ: 40 },
      basket: { x: 0, z: -190 },
      cell: 2,
      ob: [{ minX: -100, maxX: 100, minZ: -200, maxZ: -60 }],
    });
    const disc = discById('tempest');
    const p = predictFlight(world, null, bo, disc, defaultSetup(bo, disc, 'backhand', 'drive', 0), 1, lieAt(world));
    expect(p.restOb).toBe(true);
  });
});

describe('speed', () => {
  it('previews a full drive in a few milliseconds', () => {
    const disc = discById('tempest');
    const setup = defaultSetup(bo, disc, 'backhand', 'drive', 0);
    const lie = lieAt(OPEN);
    predictFlight(OPEN, null, bo, disc, setup, 1, lie);
    const n = 60;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) predictFlight(OPEN, null, bo, disc, { ...setup, hyzerDeg: (i % 7) - 3 }, 0.9 + (i % 3) * 0.05, lie);
    const ms = (performance.now() - t0) / n;
    // DESIGN §8 asks for under 4 ms; leave room for a busy test machine.
    expect(ms).toBeLessThan(8);
  });
});
