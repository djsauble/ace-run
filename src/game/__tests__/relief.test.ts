import { describe, expect, it } from 'vitest';
import { dist2D } from '../../core/math';
import { createRng } from '../../core/rng';
import type { HoleWorld, RoundConfig, Vec2 } from '../../core/types';
import { trunkRadiusAt } from '../../physics/colliders';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';
import { createRoundWith, reliefOf } from '../round';
import { RELIEF_CLEAR_M, RELIEF_MAX_M, obstacleAt, obstacleRelief } from '../relief';
import { roundConfig, testCourse, testDeps, throwTo } from './helpers';

/** A 100 m hole straight down -Z: tee at the origin, basket at (0, -100). */
function world(opts: TestWorldOptions): HoleWorld {
  return makeTestWorld({ basket: { x: 0, z: -100 }, surface: 'rough', ...opts });
}

function engineWith(opts: TestWorldOptions, over: Partial<RoundConfig> = {}) {
  const course = testCourse([3]);
  const engine = createRoundWith(roundConfig(course, { gimmeM: 0, ...over }), testDeps(course, { world: () => opts }));
  engine.startHole();
  return engine;
}

const toBasket = (w: HoleWorld, p: Vec2) => dist2D(p.x, p.z, w.basket.x, w.basket.z);

describe('free relief from obstacles', () => {
  it('moves a disc out of a shrub, straight back along the line of play', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2, height: 1.6 };
    const engine = engineWith({ trees: [shrub] });
    const o = throwTo(engine, { x: 0.3, z: -50 });
    const r = reliefOf(o)!;
    expect(r).not.toBeNull();
    expect(r.obstacle).toBe('shrub');
    const lie = o.newLie!;
    // Back along the line from the basket through the rest point: x stays put, z grows toward the tee.
    expect(lie.position.x).toBeCloseTo(0.3 + (0.3 / 50) * r.movedM, 1);
    expect(lie.position.z).toBeGreaterThan(-50);
    expect(Math.hypot(lie.position.x - shrub.x, lie.position.z - shrub.z)).toBeGreaterThanOrEqual(shrub.canopyRadius + RELIEF_CLEAR_M - 1e-6);
    // The first clear spot: a step less would still be in the shrub's reach.
    expect(r.movedM).toBeLessThan(shrub.canopyRadius + RELIEF_CLEAR_M + 0.15);
    expect(lie.distanceToBasket).toBeGreaterThan(50);
    expect(o.distanceLeftM).toBeCloseTo(lie.distanceToBasket, 6);
    expect(engine.state.players[0].lie).toBe(lie);
    expect(o.penalty).toBe(0);
  });

  it('names sage as sage', () => {
    const engine = engineWith({ trees: [{ x: 0, z: -50, species: 'sage', canopyRadius: 0.8, height: 0.9 }] });
    const o = throwTo(engine, { x: -0.2, z: -50.1 });
    expect(reliefOf(o)?.obstacle).toBe('sage');
  });

  it('moves a disc off a trunk it rests against', () => {
    const fir = { x: 0, z: -60, species: 'fir' as const, trunkRadius: 0.35, height: 22 };
    const w = world({ trees: [fir] });
    const base = trunkRadiusAt(w.trees[0], 0);
    const engine = engineWith({ trees: [fir] });
    const o = throwTo(engine, { x: 0, z: -60 + base + 0.12 });
    const r = reliefOf(o)!;
    expect(r.obstacle).toBe('trunk');
    const p = o.newLie!.position;
    expect(Math.hypot(p.x - fir.x, p.z - fir.z) - base).toBeGreaterThanOrEqual(RELIEF_CLEAR_M - 1e-6);
    expect(o.newLie!.distanceToBasket).toBeGreaterThan(40);
  });

  it('moves a disc off a rock', () => {
    const rock = { x: 1, z: -40, radius: 1.1, squash: 0.6 };
    const engine = engineWith({ rocks: [rock] });
    const o = throwTo(engine, { x: 1.3, z: -40.2 });
    const r = reliefOf(o)!;
    expect(r.obstacle).toBe('rock');
    const p = o.newLie!.position;
    expect(Math.hypot(p.x - rock.x, p.z - rock.z)).toBeGreaterThanOrEqual(rock.radius + RELIEF_CLEAR_M - 1e-6);
  });

  it('leaves a clear lie alone', () => {
    const engine = engineWith({ trees: [{ x: 0, z: -50, species: 'shrub', canopyRadius: 1.2 }], rocks: [{ x: 6, z: -50, radius: 1 }] });
    const o = throwTo(engine, { x: 3, z: -50 });
    expect(reliefOf(o)).toBeNull();
    expect(o.newLie!.position.x).toBe(3);
    expect(o.newLie!.position.z).toBe(-50);
  });

  it('gives no relief past five meters', () => {
    // A hedge of shrubs runs back up the line for more than five meters.
    const trees = [0, 1.5, 3, 4.5, 6, 7.5].map((d) => ({ x: 0, z: -50 + d, species: 'shrub' as const, canopyRadius: 1.2 }));
    const w = world({ trees });
    expect(obstacleRelief(w, { x: 0, y: 0, z: -50 })).toBeNull();
    const engine = engineWith({ trees });
    const o = throwTo(engine, { x: 0, z: -50 });
    expect(reliefOf(o)).toBeNull();
    expect(o.newLie!.position.z).toBe(-50);
    // The same hedge cut short leaves a clear spot inside the limit.
    const short = world({ trees: trees.slice(0, 3) });
    const r = obstacleRelief(short, { x: 0, y: 0, z: -50 })!;
    expect(r).not.toBeNull();
    expect(r.movedM).toBeLessThanOrEqual(RELIEF_MAX_M + 1e-9);
  });

  it('never moves a lie nearer the basket, and always to a clear spot within the limit', () => {
    const rng = createRng(11);
    const trees: TestWorldOptions['trees'] = [];
    const rocks: TestWorldOptions['rocks'] = [];
    for (let i = 0; i < 40; i++) {
      const x = rng.range(-25, 25);
      const z = rng.range(-90, -10);
      if (i % 3 === 0) rocks.push({ x, z, radius: rng.range(0.4, 1.6) });
      else trees.push({ x, z, species: i % 3 === 1 ? 'shrub' : 'alder', canopyRadius: rng.range(0.6, 1.8), trunkRadius: rng.range(0.1, 0.4) });
    }
    const w = world({ trees, rocks, size: { minX: -60, maxX: 60, minZ: -130, maxZ: 30 } });
    let moved = 0;
    for (let i = 0; i < 4000; i++) {
      const at = { x: rng.range(-30, 30), y: 0, z: rng.range(-95, -5) };
      const r = obstacleRelief(w, at);
      if (!r) continue;
      moved++;
      expect(toBasket(w, r.to)).toBeGreaterThan(toBasket(w, at));
      expect(r.movedM).toBeLessThanOrEqual(RELIEF_MAX_M + 1e-9);
      expect(obstacleAt(w, r.to.x, r.to.z, RELIEF_CLEAR_M)).toBeNull();
      // Straight back: the relief spot is on the ray from the basket through the rest point.
      const ax = at.x - w.basket.x, az = at.z - w.basket.z;
      const bx = r.to.x - w.basket.x, bz = r.to.z - w.basket.z;
      expect(Math.abs(ax * bz - az * bx) / Math.hypot(ax, az)).toBeLessThan(1e-6);
    }
    expect(moved).toBeGreaterThan(50);
  });

  it('never moves a lie into OB', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    // OB starts a meter behind the shrub's edge, before any clear spot.
    const tight = world({ trees: [shrub], ob: [{ minX: -20, maxX: 20, minZ: -48.6, maxZ: -40 }] });
    expect(obstacleRelief(tight, { x: 0, y: 0, z: -50.5 })).toBeNull();
    // With room before the line, relief stops short of it.
    const roomy = world({ trees: [shrub], ob: [{ minX: -20, maxX: 20, minZ: -46, maxZ: -40 }] });
    const r = obstacleRelief(roomy, { x: 0, y: 0, z: -50.5 })!;
    expect(r).not.toBeNull();
    expect(roomy.obAt(r.to.x, r.to.z)).toBe(0);
    // Through the engine: no relief, and the lie stays where the disc came to rest.
    const engine = engineWith({ trees: [shrub], ob: [{ minX: -20, maxX: 20, minZ: -48.6, maxZ: -40 }] });
    const o = throwTo(engine, { x: 0, z: -50.5 }, { via: [{ x: 25, z: -45 }] });
    expect(reliefOf(o)).toBeNull();
    expect(o.newLie!.position.z).toBe(-50.5);
  });

  it('never moves a lie into water', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    const wet = world({ trees: [shrub], pond: { minX: -20, maxX: 20, minZ: -48.5, maxZ: -42, level: -0.2 } });
    expect(obstacleRelief(wet, { x: 0, y: 0, z: -50.5 })).toBeNull();
    const dry = world({ trees: [shrub], pond: { minX: -20, maxX: 20, minZ: -44, maxZ: -38, level: -0.2 } });
    const r = obstacleRelief(dry, { x: 0, y: 0, z: -50.5 })!;
    expect(r).not.toBeNull();
    expect(dry.waterLevelAt(r.to.x, r.to.z)).toBeLessThan(dry.heightAt(r.to.x, r.to.z));
  });

  it('keeps a hazard lie in the hazard, penalty and all', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    const hz = { minX: -20, maxX: 20, minZ: -60, maxZ: -40, kind: 'hazard' as const };
    const engine = engineWith({ trees: [shrub], ob: [hz] });
    const o = throwTo(engine, { x: 0, z: -50.3 });
    expect(o.reason).toBe('hazard');
    expect(o.penalty).toBe(1);
    const r = reliefOf(o)!;
    expect(r).not.toBeNull();
    expect(engine.world().obAt(r.to.x, r.to.z)).toBe(2);
    // A hazard edge right behind the shrub stops relief rather than carrying the lie out.
    const edge = world({ trees: [shrub], ob: [{ ...hz, maxZ: -49 }] });
    expect(obstacleRelief(edge, { x: 0, y: 0, z: -50.3 })).toBeNull();
  });

  it('leaves a disc in gimme range to the gimme', () => {
    const shrub = { x: 0, z: -97.6, species: 'shrub' as const, canopyRadius: 1.2 };
    const engine = engineWith({ trees: [shrub] }, { gimmeM: 3 });
    const o = throwTo(engine, { x: 0, z: -97.4 });
    expect(reliefOf(o)).toBeNull();
    expect(o.gimme).toBe(true);
    expect(o.holed).toBe(true);
  });

  it('gives relief on an OB relief point that lands in a shrub', () => {
    // OB to the right; the track crosses the line beside a shrub.
    const shrub = { x: 19.5, z: -60, species: 'shrub' as const, canopyRadius: 1.4 };
    const engine = engineWith({ trees: [shrub], ob: [{ minX: 20, maxX: 60, minZ: -120, maxZ: -20 }] });
    const o = throwTo(engine, { x: 40, z: -60 }, { via: [{ x: 10, z: -60 }] });
    expect(o.reason).toBe('ob');
    const r = reliefOf(o)!;
    expect(r).not.toBeNull();
    const p = o.newLie!.position;
    expect(engine.world().obAt(p.x, p.z)).toBe(0);
    expect(obstacleAt(engine.world(), p.x, p.z, RELIEF_CLEAR_M)).toBeNull();
  });
});
