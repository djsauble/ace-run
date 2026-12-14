import { describe, expect, it } from 'vitest';
import { dist2D } from '../../core/math';
import type { CaddieContext, HoleWorld, TreeInstance, WindPresetId } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { createRng } from '../../core/rng';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { steadyWind } from '../../app/round/wind';
import { PLAYER_COLORS } from '../../core/constants';
import { hashSeed } from '../../core/rng';
import { createRound, makeLie } from '../../game';
import { PERFECT } from '../../physics/predict';
import { simulateThrow } from '../../physics/sim';
import { computeRelease, defaultSetup, perfectSwing } from '../../physics/throwModel';
import { createWindField, STILL_AIR } from '../../physics/wind';
import { makeTestWorld, type TestTree } from '../../testing/worlds';
import { type CaddiePlan, planShot } from '../caddie';
import { TUNING } from '../../tuning';
import { canopyRadiusAt, expectedStrokes, fieldInfo } from '../field';

const bo = golferById('bo');

/** The caddie's own expected strokes from a spot, its lie included. */
const here = (w: HoleWorld, x: number, z: number) => expectedStrokes(fieldInfo(w), x, z) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0);

function ctxAt(world: HoleWorld, x: number, z: number, golfer = bo): CaddieContext {
  return { world, wind: STILL_AIR, golfer, bag: golfer.bag.map((id) => discById(id)), lie: makeLie(world, x, z, false, golfer), difficulty: DIFFICULTIES.amateur };
}

/** A note that says to keep it low goes with a low or default launch, never a lofted one or an overhand. */
function noteMatchesShot(p: CaddiePlan, ctx: CaddieContext): boolean {
  if (!/Keep it low/.test(p.note)) return true;
  const st = p.setup.style;
  if (st === 'tomahawk' || st === 'thumber') return false;
  const disc = ctx.bag.find((d) => d.id === p.setup.discId)!;
  return p.setup.launchDeg <= defaultSetup(ctx.golfer, disc, st, p.setup.shot, 0).launchDeg + 0.5;
}

/** A fairway 9 m either side of x = 0, forest floor everywhere else. */
function corridor(): { x: number; z: number; radius: number; surface: 'fairway' }[] {
  const out: { x: number; z: number; radius: number; surface: 'fairway' }[] = [];
  for (let z = -6; z >= -210; z -= 6) out.push({ x: 0, z, radius: 9, surface: 'fairway' });
  return out;
}

/**
 * A seeded stand of firs left of the fairway, trunks about 3 m apart with crowns well overhead,
 * none within `half` m of the straight line from `from` to `to` (no lane when half is 0).
 */
function stand(from: { x: number; z: number }, to: { x: number; z: number }, half: number): TestTree[] {
  const rng = createRng(7);
  const out: TestTree[] = [];
  const L = dist2D(from.x, from.z, to.x, to.z);
  const ux = (to.x - from.x) / L;
  const uz = (to.z - from.z) / L;
  for (let x = -75; x <= -12; x += 3.2) {
    for (let z = -150; z <= -20; z += 3.2) {
      const tx = x + (rng.next() - 0.5) * 2.56;
      const tz = z + (rng.next() - 0.5) * 2.56;
      if (dist2D(tx, tz, from.x, from.z) < 2.2) continue;
      const a = (tx - from.x) * ux + (tz - from.z) * uz;
      const perp = Math.abs((tx - from.x) * uz - (tz - from.z) * ux);
      if (half > 0 && a > -1 && a < L + 2 && perp < half) continue;
      out.push({ x: tx, z: tz, species: 'fir', height: 28, trunkRadius: 0.3, canopyRadius: 3, canopyBottom: 9 });
    }
  }
  return out;
}

const LIE = { x: -45, z: -60 };

describe('caddie progress', () => {
  it('threads a gap through the trees rather than pitching a few meters', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -200 }, surface: 'forestFloor', patches: corridor(), trees: stand(LIE, { x: -8, z: -118 }, 1.5) });
    const ctx = ctxAt(world, LIE.x, LIE.z);
    const p = planShot(ctx);
    const r = p.prediction.rest;
    const B = world.basket;
    expect(p.prediction.blocked).toBeNull();
    // Well down the hole, not a sideways pitch.
    expect(ctx.lie.distanceToBasket - dist2D(r.x, r.z, B.x, B.z)).toBeGreaterThan(40);
    expect(p.cost).toBeLessThan(here(world, LIE.x, LIE.z) - 0.5);
  });

  it('pitches out to the fairway in one throw when the woods ahead are solid', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -200 }, surface: 'forestFloor', patches: corridor(), trees: stand(LIE, { x: -9, z: -60 }, 2) });
    const p = planShot(ctxAt(world, LIE.x, LIE.z));
    const r = p.prediction.rest;
    expect(p.prediction.blocked).toBeNull();
    expect(world.surfaceAt(r.x, r.z)).toBe('fairway');
    expect(p.note).toMatch(/fairway/);
  });

  it('starts every throw clear of a shrub when an open line exists beside it', () => {
    // The shrub sits 2.4 m out on the line to the basket. On the short grass the probes' own risk
    // pricing decides; off it the clear start is a rule.
    const shrub: TestTree = { x: 0, z: -62.4, species: 'shrub', height: 1.6, canopyRadius: 1.3, trunkRadius: 0.08, canopyBottom: 0 };
    for (const surface of ['rough', 'forestFloor'] as const) {
      const world = makeTestWorld({ basket: { x: 0, z: -160 }, surface, trees: [shrub] });
      const p = planShot(ctxAt(world, 0, -60));
      const t = world.trees[0] as TreeInstance;
      const pts = p.prediction.points;
      for (let i = 0; i < p.prediction.count; i++) {
        const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
        if (dist2D(x, z, 0, -60) > 8) break;
        // Clear of the shrub's spread at the disc's height, with room for the rim and a real release.
        expect(dist2D(x, z, t.x, t.z), `${surface}: ${p.note}`).toBeGreaterThan(canopyRadiusAt(t, y) + 0.3);
      }
      expect(dist2D(p.prediction.rest.x, p.prediction.rest.z, 0, -60)).toBeGreaterThan(15);
    }
  });

  it('makes progress from forest lies where it used to loop (Cedar Hollow)', () => {
    // Relief spots on holes 2, 4, 9, 10, 11, and 18 where three perfect caddie throws once gained under 5 m.
    const lies: [number, number, number][] = [
      [2, -46.27, -11.76], [4, -33.59, -136.91], [9, -48.8, -20.04], [10, -51.58, 0.49],
      [11, -46.14, -113.04], [11, -36.48, -143.86], [18, -51.83, -65.94], [18, -40, -30],
    ];
    const course = courseById('cedar-hollow');
    const worlds = new Map<number, HoleWorld>();
    let advanced = 0;
    let better = 0;
    for (const [hole, x, z] of lies) {
      const world = worlds.get(hole) ?? buildHoleWorld(course, hole);
      worlds.set(hole, world);
      const ctx = ctxAt(world, x, z);
      const p = planShot(ctx);
      const r = p.prediction.rest;
      // Fewer expected strokes after the throw than before it, by the caddie's own reckoning.
      if (p.cost < here(world, x, z)) better++;
      expect(noteMatchesShot(p, ctx), p.note).toBe(true);
      if (ctx.lie.distanceToBasket - dist2D(r.x, r.z, world.basket.x, world.basket.z) >= 10) advanced++;
    }
    // Two hole 11 lies, one ringed by shrubs with the creek behind, find nothing that helps in still air.
    expect(better).toBeGreaterThanOrEqual(6);
    expect(advanced).toBeGreaterThanOrEqual(6);
  }, 120_000);

  it('finds another way when the preview of the shot the air probes liked goes nowhere', () => {
    // Lies where a lofted throw into a bank or a line past a mando once won on air probes alone.
    const cases: [string, number, string, WindPresetId | 'default', number, number, number][] = [
      ['copper-mesa', 9, 'priya', 'default', 5152, 8.4, -89.4],
      ['cedar-hollow', 2, 'kofi', 'windy', 5151, -23.4, -168.6],
      ['cedar-hollow', 11, 'tomas', 'windy', 5153, 64.38, -282.53],
      ['cedar-hollow', 13, 'kofi', 'windy', 5151, 16.44, -92.36],
      // A bank right in front of a rough lie with the basket in reach and no crown in the way.
      ['copper-mesa', 7, 'priya', 'windy', 4242, 33.3, -84.9],
    ];
    for (const [courseId, hole, golferId, wind, seed, x, z] of cases) {
      const c = courseById(courseId);
      const engine = createRound({
        courseId, holes: [hole], mode: 'stroke', wind: wind === 'default' ? c.defaultWind : wind, timeOfDay: c.defaultTime, gimmeM: 3, maxOverPar: 0, seed,
        players: [{ name: 'B', golferId, device: 'kbm', swing: 'threeClick', difficulty: 'amateur', tee: 'pro', color: PLAYER_COLORS[0] }],
      });
      engine.startHole();
      const world = engine.world();
      const steady = createWindField(steadyWind(engine.windState()), world, hashSeed(seed, 'windField', hole), DIFFICULTIES.amateur.windScale);
      const golfer = golferById(golferId);
      const player = engine.state.players[0];
      player.lie = makeLie(world, x, z, false, golfer);
      const start = player.lie.distanceToBasket;
      const tag = `${courseId} ${hole} (${x}, ${z})`;
      let left = start;
      for (let k = 0; k < 3 && player.lie; k++) {
        const ctx = { ...ctxAt(world, 0, 0, golfer), wind: steady, lie: player.lie };
        const p = planShot(ctx);
        if (k === 0) expect(p.cost, tag).toBeLessThan(here(world, x, z) - TUNING.caddie.stallMargin);
        const disc = discById(p.setup.discId);
        const release = computeRelease({ golfer, disc, setup: p.setup, swing: perfectSwing(p.power), lie: player.lie, difficulty: PERFECT, seed: k + 1 });
        const result = simulateThrow(world, steady, disc, release, { seed: k + 1 });
        // The first meters stay clear of trunks and branches.
        const hit = result.events.find((e) => e.type === 'trunk' || e.type === 'foliage' || e.type === 'rock');
        if (k === 0 && hit) expect(dist2D(hit.position.x, hit.position.z, x, z), tag).toBeGreaterThan(3);
        const out = engine.resolveThrow(p.setup, perfectSwing(p.power), result);
        left = out.holed || !player.lie ? 0 : player.lie.distanceToBasket;
      }
      expect(start - left, tag).toBeGreaterThan(5);
    }
  }, 120_000);

  it('keeps a strong short-grass plan when the clear start would cost far more', () => {
    // A fairway lie with a pinyon crown just off the line to the basket: a clip there is priced, not refused.
    const tomas = golferById('tomas');
    const world = buildHoleWorld(courseById('copper-mesa'), 4);
    const ctx = ctxAt(world, 6.45, -64.84, tomas);
    const p = planShot(ctx);
    expect(p.kind).toBe('basket');
    expect(p.cost).toBeLessThan(here(world, 6.45, -64.84) - 0.6);
  }, 60_000);

  it('steers a rough-lie shot past a mando rather than giving the line up', () => {
    const kofi = golferById('kofi');
    const world = buildHoleWorld(courseById('saltgrass-links'), 11);
    // A steady 3.9 m/s breeze, as a round on this hole once read it.
    const ctx = { ...ctxAt(world, -22.5, -22.5, kofi), wind: createWindField({ heading: -0.162, speed: 3.92, gust: 0 }, world, 593509070) };
    const p = planShot(ctx);
    expect(p.cost).toBeLessThan(here(world, -22.5, -22.5));
    expect(p.candidates[0].mando).toBeNull();
  }, 60_000);
});
