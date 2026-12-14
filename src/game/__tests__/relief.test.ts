import { describe, expect, it } from 'vitest';
import { dist2D } from '../../core/math';
import { createRng } from '../../core/rng';
import type { HoleWorld, RoundConfig, TreeInstance, Vec2, Vec3 } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { COURSES } from '../../courses';
import { trunkRadiusAt } from '../../physics/colliders';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { createRoundWith, reliefOf } from '../round';
import { RELIEF_CLEAR_M, RELIEF_MAX_M, RELIEF_TOUCH_M, obstacleAt, obstacleRelief, type ReliefTier } from '../relief';
import { roundConfig, testCourse, testDeps, throwTo } from './helpers';

const RT = TUNING.lie.relief;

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
const at3 = (w: HoleWorld, x: number, z: number): Vec3 => ({ x, y: w.heightAt(x, z), z });

/* ── Independent checks of the rule's definitions (DESIGN §9), written apart from relief.ts ── */

const out = (w: HoleWorld, x: number, z: number) => w.obAt(x, z) === 1 || w.waterLevelAt(x, z) > w.heightAt(x, z);
const near = (w: HoleWorld, x: number, z: number, r: number): TreeInstance[] => w.treesNear(x, z, r, []);
const slopeDeg = (w: HoleWorld, x: number, z: number) => (Math.acos(Math.min(1, w.normalAt(x, z, { x: 0, y: 1, z: 0 }).y)) * 180) / Math.PI;

/** True when nothing (shrub spread, flared trunk, rock) lies within `m` of the point. */
function clearBy(w: HoleWorld, x: number, z: number, m: number): boolean {
  for (const t of near(w, x, z, 4 + m)) {
    const d = Math.hypot(x - t.x, z - t.z);
    if (t.archetype === 'shrub' ? d < t.canopyRadius + m : d < trunkRadiusAt(t, 0) + m) return false;
  }
  return !w.rocksNear(x, z, m, []).some((r) => Math.hypot(x - r.x, z - r.z) < r.radius + m);
}

function walkOk(w: HoleWorld, a: Vec2, b: Vec2): boolean {
  const kind = w.obAt(a.x, a.z);
  const n = Math.ceil(dist2D(a.x, a.z, b.x, b.z) / 0.02);
  for (let i = 1; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const z = a.z + ((b.z - a.z) * i) / n;
    if (out(w, x, z) || w.obAt(x, z) !== kind) return false;
  }
  return true;
}

function stanceOk(w: HoleWorld, x: number, z: number, ux: number, uz: number): boolean {
  const cx = x - ux * RT.stanceBackM;
  const cz = z - uz * RT.stanceBackM;
  if (out(w, cx, cz)) return false;
  for (let k = 0; k < RT.stanceRimPoints; k++) {
    const a = (k * 2 * Math.PI) / RT.stanceRimPoints;
    if (out(w, cx + Math.cos(a) * RT.stanceRadiusM, cz + Math.sin(a) * RT.stanceRadiusM)) return false;
  }
  if (slopeDeg(w, x, z) > RT.maxSlopeDeg + 1e-9 || slopeDeg(w, cx, cz) > RT.maxSlopeDeg + 1e-9) return false;
  return clearBy(w, cx, cz, RT.stanceRadiusM);
}

/**
 * What the first `len` m of a flight along (ux, uz) meets, or null when open. The disc may leave the
 * hand up to lineSideM to either side, so each obstacle is measured from the nearest such point.
 */
function lineBlock(w: HoleWorld, x0: number, z0: number, ux: number, uz: number, len: number): string | null {
  const y0 = w.heightAt(x0, z0) + RT.lineStartM;
  const rise = Math.tan((RT.lineRiseDeg * Math.PI) / 180);
  for (let s = 0; s <= len + 1e-9; s += RT.lineStepM) {
    const x = x0 + ux * s;
    const z = z0 + uz * s;
    const y = y0 + s * rise;
    if (w.heightAt(x, z) > y - RT.lineGroundM) return 'ground';
    for (const t of near(w, x, z, 12)) {
      const above = y - t.y;
      if (above >= t.height) continue;
      const d = Math.max(0, Math.hypot(x - t.x, z - t.z) - RT.lineSideM);
      if (t.archetype === 'shrub' ? d < t.canopyRadius + RT.lineShrubM : d < trunkRadiusAt(t, Math.max(0, above)) + RT.lineTrunkM) return `t${t.id}`;
      if (t.archetype === 'shrub' || t.archetype === 'snag' || t.canopyRadius <= 0 || above < t.canopyBottom - RT.lineCrownM) continue;
      // The crown, as the physics shapes it: a cone for conifers, an ellipsoid for broadleaves.
      if (t.archetype === 'conifer') {
        const r = (t.canopyRadius * Math.min(1, (t.height - above) / (t.height - t.canopyBottom))) + RT.lineCrownM;
        if (d < r) return `crown${t.id}`;
      } else {
        const half = (t.height - t.canopyBottom) / 2;
        const ey = (above - t.canopyBottom - half) / (half + RT.lineCrownM);
        if ((d / (t.canopyRadius + RT.lineCrownM)) ** 2 + ey ** 2 < 1) return `crown${t.id}`;
      }
    }
    for (const r of w.rocksNear(x, z, 3, [])) {
      const a = r.radius + RT.lineRockM;
      const b = r.radius * r.squash + RT.lineRockM;
      const h = Math.max(0, Math.hypot(x - r.x, z - r.z) - RT.lineSideM);
      if (h ** 2 / (a * a) + ((y - r.y) ** 2) / (b * b) < 1) return `r${r.x},${r.z}`;
    }
  }
  return null;
}

/** The centerline sample `fairwayAheadM` past the spot, or the basket. */
function fairwayPoint(w: HoleWorld, x: number, z: number): Vec2 {
  const target = w.pathInfo(x, z).along + RT.fairwayAheadM;
  let s = 0;
  for (let i = 1; i < w.path.length; i++) {
    s += dist2D(w.path[i - 1].x, w.path[i - 1].z, w.path[i].x, w.path[i].z);
    if (s >= target && i < w.path.length - 1) {
      const p = w.path[i];
      return dist2D(p.x, p.z, x, z) < 1 ? w.basket : p;
    }
  }
  return w.basket;
}

/** The directions of play from a spot: toward the basket, and toward the fairway ahead. */
function directions(w: HoleWorld, x: number, z: number): { ux: number; uz: number; len: number }[] {
  const dirs: { ux: number; uz: number; len: number }[] = [];
  const db = dist2D(x, z, w.basket.x, w.basket.z);
  if (db > 1e-6) dirs.push({ ux: (w.basket.x - x) / db, uz: (w.basket.z - z) / db, len: Math.max(RT.lineStepM, Math.min(RT.lineM, db)) });
  const f = fairwayPoint(w, x, z);
  const df = dist2D(x, z, f.x, f.z);
  if (df > 1e-6) dirs.push({ ux: (f.x - x) / df, uz: (f.z - z) / df, len: RT.lineM });
  return dirs;
}

function quality(w: HoleWorld, p: Vec2): ReliefTier {
  let stand = false;
  for (const d of directions(w, p.x, p.z)) {
    if (!stanceOk(w, p.x, p.z, d.ux, d.uz)) continue;
    stand = true;
    if (!lineBlock(w, p.x, p.z, d.ux, d.uz, d.len)) return 'playable';
  }
  return stand ? 'standable' : 'clear';
}

const RANK: Record<ReliefTier, number> = { playable: 0, standable: 1, clear: 2 };

/** Today's rule before this change: straight back from the basket, 0.1 m steps, 5 m at most. */
function legacyRelief(w: HoleWorld, at: Vec3): Vec2 | null {
  if (!obstacleAt(w, at.x, at.z, RELIEF_TOUCH_M)) return null;
  const len = dist2D(at.x, at.z, w.basket.x, w.basket.z);
  if (len < 1e-6) return null;
  const dx = (at.x - w.basket.x) / len;
  const dz = (at.z - w.basket.z) / len;
  const kind = w.obAt(at.x, at.z);
  for (let k = 1; k <= 50; k++) {
    const x = at.x + dx * k * 0.1;
    const z = at.z + dz * k * 0.1;
    if (out(w, x, z) || w.obAt(x, z) !== kind) return null;
    if (!obstacleAt(w, x, z, RELIEF_CLEAR_M)) return { x, z };
  }
  return null;
}

/** Every hard rule, checked on one relief result. */
function expectHardRules(w: HoleWorld, at: Vec3, r: NonNullable<ReturnType<typeof obstacleRelief>>): void {
  expect(toBasket(w, r.to)).toBeGreaterThanOrEqual(toBasket(w, at) - 1e-6);
  expect(r.movedM).toBeLessThanOrEqual(RELIEF_MAX_M + 1e-9);
  expect(r.movedM).toBeCloseTo(dist2D(at.x, at.z, r.to.x, r.to.z), 9);
  expect(clearBy(w, r.to.x, r.to.z, RELIEF_CLEAR_M)).toBe(true);
  expect(out(w, r.to.x, r.to.z)).toBe(false);
  expect(w.obAt(r.to.x, r.to.z)).toBe(w.obAt(at.x, at.z));
  expect(walkOk(w, at, r.to)).toBe(true);
}

/** OB everywhere but a box. */
function boxOb(b: { minX: number; maxX: number; minZ: number; maxZ: number }): TestWorldOptions['ob'] {
  return [
    { minX: -500, maxX: b.minX, minZ: -500, maxZ: 500 },
    { minX: b.maxX, maxX: 500, minZ: -500, maxZ: 500 },
    { minX: b.minX, maxX: b.maxX, minZ: -500, maxZ: b.minZ },
    { minX: b.minX, maxX: b.maxX, minZ: b.maxZ, maxZ: 500 },
  ];
}

/** A row of tall firs across the hole at z, blocking every line down the hole between x0 and x1. */
const wall = (z: number, x0: number, x1: number): NonNullable<TestWorldOptions['trees']> =>
  Array.from({ length: Math.round(x1 - x0) + 1 }, (_, i) => ({ x: x0 + i, z, species: 'fir' as const, trunkRadius: 0.35, height: 30 }));

/** The same, of tall narrow rocks: no crowns to reason about. */
const rockWall = (z: number, x0: number, x1: number): NonNullable<TestWorldOptions['rocks']> =>
  Array.from({ length: Math.round(x1 - x0) + 1 }, (_, i) => ({ x: x0 + i, z, radius: 0.6, squash: 5 }));

/** The world with its centerline bent right after 60 m, so the fairway ahead of midfield is not the basket's bearing. */
function dogleg(base: HoleWorld): HoleWorld {
  const corners = [{ x: 0, z: 0 }, { x: 0, z: -60 }, { x: 30, z: -80 }, base.basket];
  const path: Vec3[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const a = corners[i];
    const b = corners[i + 1];
    const n = Math.ceil(dist2D(a.x, a.z, b.x, b.z) / 2);
    for (let k = 0; k < n; k++) path.push({ x: a.x + ((b.x - a.x) * k) / n, y: 0, z: a.z + ((b.z - a.z) * k) / n });
  }
  path.push({ x: base.basket.x, y: 0, z: base.basket.z });
  const pathInfo = (x: number, z: number) => {
    let best = Infinity;
    let along = 0;
    let s = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i];
      const ex = path[i + 1].x - a.x;
      const ez = path[i + 1].z - a.z;
      const l = Math.hypot(ex, ez);
      const u = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (l * l)));
      const d = dist2D(x, z, a.x + ex * u, a.z + ez * u);
      if (d < best) {
        best = d;
        along = s + u * l;
      }
      s += l;
    }
    return { along, offset: best, halfWidth: 10 };
  };
  return { ...base, path, pathInfo };
}

describe('free relief from obstacles', () => {
  it('moves a disc out of a shrub to a playable spot, no nearer the basket', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2, height: 1.6 };
    const engine = engineWith({ trees: [shrub] });
    const o = throwTo(engine, { x: 0.3, z: -50 });
    const r = reliefOf(o)!;
    expect(r).not.toBeNull();
    expect(r.obstacle).toBe('shrub');
    expect(r.tier).toBe('playable');
    const lie = o.newLie!;
    expect(lie.position.x).toBeCloseTo(r.to.x, 9);
    expect(lie.position.z).toBeCloseTo(r.to.z, 9);
    expectHardRules(engine.world(), r.from, r);
    expect(quality(engine.world(), r.to)).toBe('playable');
    expect(o.distanceLeftM).toBeCloseTo(lie.distanceToBasket, 6);
    expect(engine.state.players[0].lie).toBe(lie);
    expect(o.penalty).toBe(0);
  });

  it('names sage as sage', () => {
    const engine = engineWith({ trees: [{ x: 0, z: -50, species: 'sage', canopyRadius: 0.8, height: 0.9 }] });
    const o = throwTo(engine, { x: -0.2, z: -50.1 });
    expect(reliefOf(o)?.obstacle).toBe('sage');
    expect(reliefOf(o)?.tier).toBe('playable');
  });

  it('moves a disc off a trunk it rests against', () => {
    const fir = { x: 0, z: -60, species: 'fir' as const, trunkRadius: 0.35, height: 22 };
    const w = world({ trees: [fir] });
    const base = trunkRadiusAt(w.trees[0], 0);
    const engine = engineWith({ trees: [fir] });
    const o = throwTo(engine, { x: 0, z: -60 + base + 0.12 });
    const r = reliefOf(o)!;
    expect(r.obstacle).toBe('trunk');
    expect(r.tier).toBe('playable');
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

  it('leaves a clear lie alone, even one right behind a tree', () => {
    const fir = { x: 0, z: -52, species: 'fir' as const, trunkRadius: 0.4, height: 22 };
    const engine = engineWith({ trees: [{ x: 0, z: -50, species: 'shrub', canopyRadius: 1.2 }, fir], rocks: [{ x: 6, z: -50, radius: 1 }] });
    const o = throwTo(engine, { x: 3, z: -50 });
    expect(reliefOf(o)).toBeNull();
    expect(o.newLie!.position.x).toBe(3);
    expect(o.newLie!.position.z).toBe(-50);
    // Stymied a meter and a half behind a trunk is still a lie to play.
    const w = world({ trees: [fir] });
    expect(obstacleRelief(w, at3(w, 0, -50))).toBeNull();
  });

  it('leaves a disc in gimme range to the gimme', () => {
    const shrub = { x: 0, z: -97.6, species: 'shrub' as const, canopyRadius: 1.2 };
    const engine = engineWith({ trees: [shrub] }, { gimmeM: 3 });
    const o = throwTo(engine, { x: 0, z: -97.4 });
    expect(reliefOf(o)).toBeNull();
    expect(o.gimme).toBe(true);
    expect(o.holed).toBe(true);
  });

  it('gives relief on an OB relief point that lands in a shrub, and keeps it in bounds', () => {
    // OB to the right; the track crosses the line beside a shrub.
    const shrub = { x: 19.5, z: -60, species: 'shrub' as const, canopyRadius: 1.4 };
    const engine = engineWith({ trees: [shrub], ob: [{ minX: 20, maxX: 60, minZ: -120, maxZ: -20 }] });
    const o = throwTo(engine, { x: 40, z: -60 }, { via: [{ x: 10, z: -60 }] });
    expect(o.reason).toBe('ob');
    expect(o.penalty).toBe(1);
    const r = reliefOf(o)!;
    expect(r).not.toBeNull();
    const p = o.newLie!.position;
    expect(engine.world().obAt(p.x, p.z)).toBe(0);
    expect(obstacleAt(engine.world(), p.x, p.z, RELIEF_CLEAR_M)).toBeNull();
    expectHardRules(engine.world(), r.from, r);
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
    expectHardRules(engine.world(), r.from, r);
  });

  it('never moves a clean lie into a hazard', () => {
    // The hazard starts just behind the shrub, where straight-back relief would land.
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    const w = world({ trees: [shrub], ob: [{ minX: -20, maxX: 20, minZ: -49.2, maxZ: -30, kind: 'hazard' }] });
    const at = at3(w, 0, -50.3);
    expect(w.obAt(at.x, at.z)).toBe(0);
    const r = obstacleRelief(w, at)!;
    expect(r).not.toBeNull();
    expect(w.obAt(r.to.x, r.to.z)).toBe(0);
    expectHardRules(w, at, r);
  });

  it('never moves a lie into OB or water', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    const obBehind = world({ trees: [shrub], ob: [{ minX: -20, maxX: 20, minZ: -48.6, maxZ: -40 }] });
    const wetBehind = world({ trees: [shrub], pond: { minX: -20, maxX: 20, minZ: -48.6, maxZ: -42, level: 0.2 } });
    for (const w of [obBehind, wetBehind]) {
      const at = at3(w, 0, -50.5);
      const r = obstacleRelief(w, at)!;
      expect(r).not.toBeNull();
      expectHardRules(w, at, r);
    }
  });

  describe('never across an edge, even when a clear spot lies just beyond it', () => {
    // A shrub fills a small box, so no spot inside it is clear. A half-meter strip rings the box,
    // and clean, clear ground lies just past the strip on every side.
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 1.2 };
    const inner = { minX: -1.2, maxX: 1.2, minZ: -51.2, maxZ: -48.8 };
    const strip = (kind: 'ob' | 'hazard') => [
      { minX: -1.7, maxX: -1.2, minZ: -51.7, maxZ: -48.3, kind },
      { minX: 1.2, maxX: 1.7, minZ: -51.7, maxZ: -48.3, kind },
      { minX: -1.2, maxX: 1.2, minZ: -51.7, maxZ: -51.2, kind },
      { minX: -1.2, maxX: 1.2, minZ: -48.8, maxZ: -48.3, kind },
    ];
    const beyond = { x: 0, z: -47.9 };

    it('an OB strip', () => {
      const w = world({ trees: [shrub], ob: strip('ob') });
      expect(w.obAt(beyond.x, beyond.z)).toBe(0);
      expect(clearBy(w, beyond.x, beyond.z, RELIEF_CLEAR_M)).toBe(true);
      expect(obstacleRelief(w, at3(w, 0, -50.5))).toBeNull();
      // Through the engine: no relief, and the disc is played where it lies.
      const engine = engineWith({ trees: [shrub], ob: strip('ob') });
      const o = throwTo(engine, { x: 0, z: -50.5 }, { via: [{ x: 0, z: -50.6 }] });
      expect(reliefOf(o)).toBeNull();
      expect(o.newLie!.position.z).toBe(-50.5);
    });

    it('a creek the OB raster leaves out', () => {
      // A pond on the near side and OB on the rest; water is found by its level alone.
      const base = world({
        trees: [shrub],
        ob: [...strip('ob').slice(0, 3)],
        pond: { minX: -1.7, maxX: 1.7, minZ: -48.8, maxZ: -48.3, level: 0.3 },
      });
      const w: HoleWorld = { ...base, obAt: (x, z) => (base.waterLevelAt(x, z) > -Infinity ? 0 : base.obAt(x, z)) };
      expect(w.obAt(0, -48.5)).toBe(0);
      expect(out(w, 0, -48.5)).toBe(true);
      expect(obstacleRelief(w, at3(w, 0, -50.5))).toBeNull();
    });

    it('a hazard edge', () => {
      const w = world({ trees: [shrub], ob: strip('hazard') });
      expect(w.obAt(beyond.x, beyond.z)).toBe(0);
      expect(obstacleRelief(w, at3(w, 0, -50.5))).toBeNull();
      expect(inner.maxZ).toBeLessThan(beyond.z);
    });
  });

  describe('is not carried through the obstacle', () => {
    // The disc rests on the basket side of each obstacle. Straight back would put the obstacle dead ahead.
    const cases: [string, TestWorldOptions, Vec2, string][] = [
      ['shrub', { trees: [{ x: 0, z: -50, species: 'shrub', canopyRadius: 1.2, height: 1.6 }] }, { x: 0, z: -51 }, 't0'],
      ['trunk', { trees: [{ x: 0, z: -60, species: 'fir', trunkRadius: 0.35, height: 22 }] }, { x: 0, z: -60.7 }, 't0'],
      ['rock', { rocks: [{ x: 1, z: -40, radius: 1.4, squash: 1 }] }, { x: 1, z: -41.5 }, 'r1,-40'],
    ];
    for (const [name, opts, p, id] of cases) {
      it(`a ${name}`, () => {
        const w = world(opts);
        const at = at3(w, p.x, p.z);
        expect(obstacleAt(w, at.x, at.z, RELIEF_TOUCH_M)).toBe(name);
        // Today's rule: the lie lands behind the obstacle, which then blocks the line to the basket.
        const old = legacyRelief(w, at)!;
        const db = (q: Vec2) => toBasket(w, q);
        const lineFrom = (q: Vec2) => lineBlock(w, q.x, q.z, (w.basket.x - q.x) / db(q), (w.basket.z - q.z) / db(q), RT.lineM);
        expect(lineFrom(old)).toBe(id);
        const r = obstacleRelief(w, at)!;
        expect(r.tier).toBe('playable');
        expectHardRules(w, at, r);
        expect(lineFrom(r.to)).toBeNull();
        expect(quality(w, r.to)).toBe('playable');
      });
    }
  });

  it('treats a low crown across the line as a blocked line', () => {
    // A juniper whose crown starts at knee height stands just ahead of a sage the disc rests in.
    const sage = { x: 0, z: -50, species: 'sage' as const, canopyRadius: 0.6, height: 0.8 };
    const juniper = { x: 0, z: -53, species: 'juniper' as const, trunkRadius: 0.15, canopyRadius: 2.2, canopyBottom: 0.4, height: 4.5 };
    const w = world({ trees: [sage, juniper] });
    const at = at3(w, 0.2, -50.2);
    const r = obstacleRelief(w, at)!;
    expect(r.tier).toBe('playable');
    // Straight back, clear of the sage, the line to the basket runs into the crown, not the trunk.
    const back = { x: 0, z: -48.7 };
    expect(lineBlock(w, back.x, back.z, 0, -1, RT.lineM)).toBe('crown1');
    for (const d of directions(w, r.to.x, r.to.z)) {
      if (stanceOk(w, r.to.x, r.to.z, d.ux, d.uz) && !lineBlock(w, r.to.x, r.to.z, d.ux, d.uz, d.len)) return;
    }
    throw new Error('relief spot has no open line past the crown');
  });

  describe('tiers', () => {
    // A small shrub at (0, -50) holds the disc; a box of in-bounds ground surrounds it.
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 0.6, height: 1.2 };

    it('takes the nearest spot with room to stand when every line in reach is blocked', () => {
      const w = world({ trees: [shrub, ...wall(-53.5, -12, 12)], ob: boxOb({ minX: -3, maxX: 3, minZ: -51, maxZ: -47 }) });
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('standable');
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('standable');
      // The first ring clear of the shrub has room to stand straight back; farther ones do too, and lose.
      expect(r.movedM).toBe(1.25);
      expect(r.to.x).toBeCloseTo(0, 9);
      expect(quality(w, { x: 0, z: -48.5 })).toBe('standable');
    });

    it('takes the nearest merely clear spot when there is no room to stand anywhere in reach', () => {
      // The box is too shallow behind any clear spot for the stance circle.
      const w = world({ trees: [shrub, ...wall(-53.5, -12, 12)], ob: boxOb({ minX: -3, maxX: 3, minZ: -51, maxZ: -48.9 }) });
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('clear');
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('clear');
      // Straight back is out of bounds at 1.25 m, but the same ring has clear spots off to the sides.
      expect(r.movedM).toBe(1.25);
      expect(quality(w, { x: 2.5, z: -49.5 })).toBe('clear');
    });

    it('gives no relief when nothing in reach is clear', () => {
      // A thicket: shrubs every 2 m leave no point 0.6 m clear of them.
      const thicket: NonNullable<TestWorldOptions['trees']> = [];
      for (let x = -12; x <= 12; x += 2) for (let z = -62; z <= -38; z += 2) thicket.push({ x, z, species: 'shrub', canopyRadius: 1.2 });
      const w = world({ trees: thicket });
      expect(obstacleRelief(w, at3(w, 0.4, -50))).toBeNull();
      const engine = engineWith({ trees: thicket });
      const o = throwTo(engine, { x: 0.4, z: -50 });
      expect(reliefOf(o)).toBeNull();
      expect(o.newLie!.position.x).toBe(0.4);
    });

    it('prefers a playable spot farther away to a nearer clear one', () => {
      // Near the shrub the box is shallow (no stance) and walled ahead; out past |x| = 4 it is deep and open.
      const ob = [
        ...boxOb({ minX: -10, maxX: 10, minZ: -51, maxZ: -47 })!,
        { minX: -4, maxX: 4, minZ: -48.9, maxZ: -47 },
      ];
      const w = world({ trees: [shrub, ...wall(-53.5, -3, 3)], ob });
      const at = at3(w, 0, -50);
      // A clear spot a little over a meter away exists.
      const nearer = { x: 1.25, z: -49.9 };
      expect(clearBy(w, nearer.x, nearer.z, RELIEF_CLEAR_M) && !out(w, nearer.x, nearer.z)).toBe(true);
      expect(toBasket(w, nearer)).toBeGreaterThanOrEqual(toBasket(w, at));
      expect(quality(w, nearer)).toBe('clear');
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(r.movedM).toBeGreaterThan(3.5);
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('playable');
    });

    it('does not take a spot on ground steeper than the limit when gentler ground is in reach', () => {
      // A steep mound rises right behind the shrub, where the nearest clear spot is.
      const base = world({ trees: [{ ...shrub, canopyRadius: 1 }] });
      const mound = (x: number, z: number) => 2 * Math.exp(-(x * x + (z + 47.5) ** 2) / (2 * 1.2 * 1.2));
      const heightAt = (x: number, z: number) => base.heightAt(x, z) + mound(x, z);
      const e = 0.05;
      const w: HoleWorld = {
        ...base,
        heightAt,
        normalAt: (x, z, o) => {
          const dx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
          const dz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
          const inv = 1 / Math.hypot(dx, 1, dz);
          o.x = -dx * inv;
          o.y = inv;
          o.z = -dz * inv;
          return o;
        },
      };
      const at = at3(w, 0, -50);
      expect(slopeDeg(w, 0, -48.35)).toBeGreaterThan(RT.maxSlopeDeg);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(slopeDeg(w, r.to.x, r.to.z)).toBeLessThanOrEqual(RT.maxSlopeDeg);
      expect(quality(w, r.to)).toBe('playable');
      expectHardRules(w, at, r);
    });

    it('reaches past five meters for the nearest playable spot', () => {
      // Shallow and walled for six meters either side of the shrub; deep and open beyond.
      const ob = [...boxOb({ minX: -10, maxX: 10, minZ: -51, maxZ: -47 })!, { minX: -6, maxX: 6, minZ: -48.9, maxZ: -47 }];
      const w = world({ trees: [shrub], rocks: rockWall(-53.5, -5, 5), ob });
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(r.movedM).toBeGreaterThan(5.5);
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('playable');
    });
  });

  describe('directions of play', () => {
    const shrub = { x: 0, z: -50, species: 'shrub' as const, canopyRadius: 0.6, height: 1.2 };
    // Rocks wall off every line to the basket from the box; on a dogleg the fairway ahead bends right, past the wall.
    const walled = (extra: TestWorldOptions['trees'] = []) =>
      world({ trees: [shrub, ...extra!], rocks: rockWall(-53.5, -12, 3), ob: boxOb({ minX: -3, maxX: 2, minZ: -51, maxZ: -45 }) });
    const lineToBasket = (w: HoleWorld, p: Vec2) =>
      lineBlock(w, p.x, p.z, (w.basket.x - p.x) / toBasket(w, p), (w.basket.z - p.z) / toBasket(w, p), RT.lineM);

    it('counts an open line toward the fairway ahead as playable', () => {
      const w = dogleg(walled());
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expectHardRules(w, at, r);
      expect(lineToBasket(w, r.to)).not.toBeNull();
      expect(quality(w, r.to)).toBe('playable');
      // On a straight hole the fairway ahead is the basket's line, so the same box only has room to stand.
      expect(obstacleRelief(walled(), at)!.tier).toBe('standable');
    });

    it('takes the stance for the fairway behind the fairway line, not the basket line', () => {
      const w0 = dogleg(walled());
      const at = at3(w0, 0, -50);
      const s = obstacleRelief(w0, at)!.to;
      // A sage just right of straight behind the spot fills the stance for a throw at the basket only.
      const w = dogleg(walled([{ x: s.x + 0.6, z: s.z + 1, species: 'sage', canopyRadius: 0.3, height: 0.5 }]));
      expect(clearBy(w, s.x, s.z + RT.stanceBackM, RT.stanceRadiusM)).toBe(false);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(r.to.x).toBeCloseTo(s.x, 9);
      expect(r.to.z).toBeCloseTo(s.z, 9);
      expect(quality(w, r.to)).toBe('playable');
    });

    // The wall stops at x = stop, so lines to the basket open up a little past it.
    const STOP_NEAR = 2;
    const STOP_FAR = 3;
    const openRight = (stop: number) =>
      dogleg(world({ trees: [shrub], rocks: rockWall(-53.5, -12, stop), ob: boxOb({ minX: -3, maxX: 8, minZ: -51, maxZ: -45 }) }));

    /** Relief with no preference for the basket line: the nearest playable spot of either kind. */
    function nearestPlayable(w: HoleWorld, at: Vec3) {
      const saved = RT.basketLineExtraM;
      try {
        RT.basketLineExtraM = 0;
        return obstacleRelief(w, at)!;
      } finally {
        RT.basketLineExtraM = saved;
      }
    }

    it('walks a little farther for an open line to the basket than to the fairway', () => {
      const w = openRight(STOP_NEAR);
      const at = at3(w, 0, -50);
      const nearest = nearestPlayable(w, at);
      expect(nearest.tier).toBe('playable');
      expect(lineToBasket(w, nearest.to)).not.toBeNull();
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(lineToBasket(w, r.to)).toBeNull();
      expect(quality(w, r.to)).toBe('playable');
      // Over half the allowance past the nearest fairway spot, and within it.
      expect(r.movedM).toBeGreaterThan(nearest.movedM + RT.basketLineExtraM / 2);
      expect(r.movedM).toBeLessThanOrEqual(nearest.movedM + RT.basketLineExtraM);
    });

    it('settles for the fairway when the basket line opens only beyond the allowance', () => {
      const w = openRight(STOP_FAR);
      const at = at3(w, 0, -50);
      const nearest = nearestPlayable(w, at);
      const r = obstacleRelief(w, at)!;
      expect(r).toEqual(nearest);
      expect(lineToBasket(w, r.to)).not.toBeNull();
      expect(quality(w, r.to)).toBe('playable');
      // A spot open to the basket is in reach, just too far to be worth the walk.
      const open = { x: STOP_FAR + 2, z: -49.5 };
      expect(lineToBasket(w, open)).toBeNull();
      expect(quality(w, open)).toBe('playable');
      expect(dist2D(0, -50, open.x, open.z)).toBeLessThan(RT.reachM);
      expect(dist2D(0, -50, open.x, open.z)).toBeGreaterThan(r.movedM + RT.basketLineExtraM);
    });
  });

  describe('the line', () => {
    // A low flat rock under the disc: the line passes over it, so straight back at 1.25 m is playable
    // unless something else blocks the line from there.
    const flat = { x: 0, z: -50, radius: 0.5, squash: 0.2 };
    const back = { x: 0, z: -48.75 };

    it('measures a trunk at the height the line passes it, not at its flared base', () => {
      const snag = { x: 0, z: -53, species: 'snag' as const, trunkRadius: 0.8, height: 12 };
      const probe = world({ trees: [snag] }).trees[0];
      // The line is about 1.7 m up where it passes the snag.
      const y = RT.lineStartM + (back.z - snag.z) * Math.tan((RT.lineRiseDeg * Math.PI) / 180);
      const base = trunkRadiusAt(probe, 0);
      const high = trunkRadiusAt(probe, y);
      expect(base - high).toBeGreaterThan(0.3);
      // Beside the line: inside the margin of the flared base, outside it of the trunk at line height.
      const x = (base + high) / 2 + RT.lineTrunkM + RT.lineSideM;
      const w = world({ rocks: [flat], trees: [{ ...snag, x }] });
      expect(lineBlock(w, back.x, back.z, 0, -1, RT.lineM)).toBeNull();
      const r = obstacleRelief(w, at3(w, 0, -50))!;
      expect(r.tier).toBe('playable');
      expect(r.to.x).toBeCloseTo(back.x, 9);
      expect(r.to.z).toBeCloseTo(back.z, 9);
      // Closer in, the trunk at line height blocks it.
      const w2 = world({ rocks: [flat], trees: [{ ...snag, x: high + RT.lineTrunkM + RT.lineSideM - 0.1 }] });
      expect(lineBlock(w2, back.x, back.z, 0, -1, RT.lineM)).toBe('t0');
      expect(obstacleRelief(w2, at3(w2, 0, -50))!.to.x).not.toBeCloseTo(0, 3);
    });

    it('does not release from inside a low crown, even when the line leaves it', () => {
      // A juniper whose crown starts at knee height spreads over straight back from behind.
      const juniper = { x: 0, z: -46.6, species: 'juniper' as const, trunkRadius: 0.15, canopyRadius: 2.2, canopyBottom: 0.4, height: 4.5 };
      const w = world({ rocks: [flat], trees: [juniper] });
      expect(clearBy(w, back.x, back.z, RELIEF_CLEAR_M)).toBe(true);
      expect(lineBlock(w, back.x, back.z, 0, -1, RT.lineM)).toBe('crown0');
      // A quarter meter on, the line is already out of the crown: only the release point is in it.
      expect(lineBlock(w, back.x, back.z - RT.lineStepM, 0, -1, RT.lineM - RT.lineStepM)).toBeNull();
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(dist2D(r.to.x, r.to.z, back.x, back.z)).toBeGreaterThan(0.1);
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('playable');
    });

    it('checks the line to a near basket only as far as the basket', () => {
      // A wall two to three meters past the basket: a full 8 m line would reach it.
      const near = { x: 0, z: -96, radius: 0.5, squash: 0.2 };
      const w = world({ rocks: [near, ...rockWall(-103, -12, 12)] });
      const at = at3(w, 0, -96);
      expect(lineBlock(w, 0, -94.75, 0, -1, RT.lineM)).not.toBeNull();
      expect(lineBlock(w, 0, -94.75, 0, -1, 5.25)).toBeNull();
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(r.to.x).toBeCloseTo(0, 9);
      expect(r.to.z).toBeCloseTo(-94.75, 9);
    });
  });

  describe('search order', () => {
    // A low flat rock under the disc: the line passes over it, so straight back is playable.
    const flat = { x: 0, z: -50, radius: 0.5, squash: 0.2 };

    it('takes straight back from the basket when the nearest ring ties', () => {
      const w = world({ rocks: [flat] });
      const r = obstacleRelief(w, at3(w, 0, -50))!;
      expect(r.tier).toBe('playable');
      expect(r.to.x).toBeCloseTo(0, 9);
      expect(r.to.z).toBeCloseTo(-48.75, 9);
    });

    it('wants the whole stance in bounds, not just its rim', () => {
      // A patch of OB smaller than the stance circle, right where a player would stand behind straight back.
      const w = world({ rocks: [flat], ob: [{ minX: -0.2, maxX: 0.2, minZ: -48.15, maxZ: -47.75 }] });
      const at = at3(w, 0, -50);
      const r = obstacleRelief(w, at)!;
      expect(r.tier).toBe('playable');
      expect(Math.abs(r.to.x)).toBeGreaterThan(0.1);
      expectHardRules(w, at, r);
      expect(quality(w, r.to)).toBe('playable');
    });

    it('fans out to both sides of straight back', () => {
      // A second flat rock fouls straight back and one side; the nearest spot is just off the other side.
      for (const side of [-1, 1]) {
        const w = world({ rocks: [flat, { x: side, z: -48.6, radius: 0.5, squash: 0.2 }] });
        const r = obstacleRelief(w, at3(w, 0, -50))!;
        expect(r.tier).toBe('playable');
        expect(r.movedM).toBe(1.25);
        expect(Math.sign(r.to.x)).toBe(-side);
        expect(Math.abs(r.to.x)).toBeLessThan(0.5);
      }
    });

    it('takes straight back from where the throw came from when the disc lies on the basket', () => {
      // A low shrub around the pole: lines pass over it.
      const w = world({ trees: [{ x: 0, z: -100, species: 'shrub', canopyRadius: 1.2, height: 0.6 }] });
      const at = at3(w, 0, -100);
      expect(obstacleRelief(w, at)).toBeNull();
      for (const side of [-1, 1]) {
        const r = obstacleRelief(w, at, { x: 10 * side, z: -100 })!;
        expect(r.tier).toBe('playable');
        expect(r.to.x).toBeCloseTo(2 * side, 9);
        expect(r.to.z).toBeCloseTo(-100, 9);
      }
    });
  });

  it('keeps every hard rule over random worlds, and every playable spot really is', () => {
    const tiers: Record<ReliefTier, number> = { playable: 0, standable: 0, clear: 0 };
    let nulls = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const rng = createRng(1000 + seed);
      const trees: NonNullable<TestWorldOptions['trees']> = [];
      const rocks: NonNullable<TestWorldOptions['rocks']> = [];
      for (let i = 0; i < 70; i++) {
        const x = rng.range(-25, 25);
        const z = rng.range(-90, -10);
        const k = i % 7;
        if (k === 0) rocks.push({ x, z, radius: rng.range(0.4, 1.6), squash: rng.range(0.4, 1) });
        else if (k <= 2) trees.push({ x, z, species: k === 1 ? 'fir' : 'alder', trunkRadius: rng.range(0.15, 0.6), height: rng.range(8, 30) });
        else if (k <= 4) trees.push({ x, z, species: 'shrub', canopyRadius: rng.range(0.7, 1.8), height: rng.range(0.8, 2.5) });
        else trees.push({ x, z, species: 'sage', canopyRadius: rng.range(0.4, 1), height: rng.range(0.4, 1.2) });
      }
      const ox = rng.range(-30, 10);
      const pz = rng.range(-80, -30);
      const hz = rng.range(-80, -30);
      const w = world({
        trees, rocks, size: { minX: -40, maxX: 40, minZ: -130, maxZ: 30 },
        // Up to 0.33 (18 degrees): standable ground, steep enough that rising ground blocks a line uphill.
        slope: { heading: rng.range(0, 6.28), grade: rng.range(0, 0.33) },
        ob: [
          { minX: ox + 18, maxX: 40, minZ: -130, maxZ: 30 },
          { minX: -25, maxX: 0, minZ: hz, maxZ: hz + 8, kind: 'hazard' },
        ],
        pond: { minX: -5, maxX: 12, minZ: pz, maxZ: pz + 6, level: 2 },
      });
      for (let i = 0; i < 260; i++) {
        // Lies in or against a random obstacle, plus some anywhere.
        let x: number;
        let z: number;
        if (i % 5 === 4) {
          x = rng.range(-30, 30);
          z = rng.range(-95, -5);
        } else {
          const t = w.trees[rng.int(w.trees.length)];
          const reach = t.archetype === 'shrub' ? t.canopyRadius : trunkRadiusAt(t, 0) + RELIEF_TOUCH_M;
          const a = rng.range(0, Math.PI * 2);
          const d = rng.range(0, reach * 0.98);
          x = t.x + Math.cos(a) * d;
          z = t.z + Math.sin(a) * d;
        }
        if (out(w, x, z)) continue;
        const at = at3(w, x, z);
        const r = obstacleRelief(w, at);
        // Deterministic: the same lie gives the same answer.
        expect(obstacleRelief(w, at)).toEqual(r);
        if (!obstacleAt(w, x, z, RELIEF_TOUCH_M)) {
          expect(r).toBeNull();
          continue;
        }
        if (!r) {
          nulls++;
          continue;
        }
        tiers[r.tier]++;
        expectHardRules(w, at, r);
        expect(quality(w, r.to)).toBe(r.tier);
      }
    }
    expect(tiers.playable).toBeGreaterThan(500);
    expect(tiers.playable / (tiers.playable + tiers.standable + tiers.clear + nulls)).toBeGreaterThan(0.9);
  });

  it('leaves a playable lie at real obstacle lies on every course, never worse than straight-back relief', () => {
    for (const course of COURSES) {
      let n = 0;
      let playable = 0;
      // Every third hole keeps the world builds affordable.
      for (const hole of course.holes.filter((h) => h.number % 3 === 1)) {
        const w = buildHoleWorld(course, hole.number);
        const rng = createRng(hole.number * 7919);
        let taken = 0;
        for (const t of w.trees) {
          if (taken >= 30 || rng.next() > 0.3) continue;
          // Inside a shrub's spread, or against a trunk on a random side.
          const a = rng.range(0, Math.PI * 2);
          const d = t.archetype === 'shrub' ? rng.range(0, t.canopyRadius * 0.9) : trunkRadiusAt(t, 0) + 0.1;
          const x = t.x + Math.cos(a) * d;
          const z = t.z + Math.sin(a) * d;
          if (out(w, x, z) || w.pathInfo(x, z).offset ** 2 > 40 * 40) continue;
          if (dist2D(x, z, w.basket.x, w.basket.z) <= 3) continue;
          const at = at3(w, x, z);
          if (!obstacleAt(w, x, z, RELIEF_TOUCH_M)) continue;
          taken++;
          n++;
          const r = obstacleRelief(w, at);
          const old = legacyRelief(w, at);
          if (old) {
            expect(r, `${course.id} ${hole.number} ${x.toFixed(2)},${z.toFixed(2)}`).not.toBeNull();
            expect(RANK[r!.tier]).toBeLessThanOrEqual(RANK[quality(w, old)]);
          }
          if (r?.tier === 'playable') {
            playable++;
            expect(quality(w, r.to), `${course.id} ${hole.number} ${x.toFixed(2)},${z.toFixed(2)}`).toBe('playable');
          }
        }
      }
      expect(n, course.id).toBeGreaterThan(80);
      expect(playable / n, course.id).toBeGreaterThanOrEqual(0.95);
    }
  }, 60_000);
});
