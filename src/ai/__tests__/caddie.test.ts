import { describe, expect, it } from 'vitest';
import { CIRCLE1_M } from '../../core/constants';
import { dirToHeading, dist2D } from '../../core/math';
import type { CaddieContext, CourseDef, GolferDef, HoleWorld } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { COURSES } from '../../courses';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { makeLie } from '../../game';
import { STILL_AIR } from '../../physics/wind';
import { makeTestWorld } from '../../testing/worlds';
import { planShot, suggestShot } from '../caddie';
import { lineBlock, fieldInfo } from '../field';

const bo = golferById('bo');

function ctxFor(world: HoleWorld, x = world.tees.pro.x, z = world.tees.pro.z, onTee = true, golfer: GolferDef = bo): CaddieContext {
  const lie = makeLie(world, x, z, onTee, golfer);
  return { world, wind: STILL_AIR, golfer, bag: golfer.bag.map((id) => discById(id)), lie, difficulty: DIFFICULTIES.amateur };
}

/** A forest par 4 that turns hard right at 100 m: the straight line to the basket runs through the woods. */
const DOGLEG: CourseDef = {
  id: 'ai-test-dogleg',
  name: 'Dogleg test',
  location: '',
  theme: 'forest',
  blurb: '',
  difficulty: 3,
  seed: 4242,
  defaultWind: 'calm',
  defaultTime: 'midday',
  signatureHole: 1,
  holes: [{
    number: 1,
    name: 'Elbow',
    par: 4,
    seed: 4243,
    path: [
      { x: 0, z: 0, w: 7 },
      { x: 0, z: -60, w: 7 },
      { x: 0, z: -100, w: 8 },
      { x: 40, z: -112, w: 7 },
      { x: 90, z: -112, w: 7 },
    ],
    terrain: { roughness: 0.3 },
    vegetation: { density: 55, margin: 1 },
    tip: 'Turn it at the elbow.',
  }],
};

describe('caddie', () => {
  it('rests inside circle 1 on an open 90 m hole with a perfect swing', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -90 } });
    const s = suggestShot(ctxFor(world));
    const r = s.prediction.rest;
    expect(dist2D(r.x, r.z, world.basket.x, world.basket.z)).toBeLessThan(CIRCLE1_M);
    expect(s.prediction.restOb).toBe(false);
    expect(s.setup.shot).not.toBe('putt');
    expect(s.power).toBeGreaterThan(0);
    expect(s.power).toBeLessThanOrEqual(1);
    expect(s.note.length).toBeGreaterThan(5);
    expect(s.note).not.toMatch(/!/);
  });

  it('lays up dry short of a pond it cannot carry', () => {
    // The pond runs from 95 m to 185 m out; nobody carries 185 m.
    const world = makeTestWorld({
      basket: { x: 0, z: -200 }, par: 4, size: { minX: -80, maxX: 80, minZ: -260, maxZ: 40 },
      pond: { minX: -80, maxX: 80, minZ: -185, maxZ: -95, level: -0.4 },
    });
    const s = suggestShot(ctxFor(world));
    const r = s.prediction.rest;
    expect(s.prediction.restOb).toBe(false);
    expect(world.surfaceAt(r.x, r.z)).not.toBe('water');
    expect(r.z).toBeGreaterThan(-95);
    // A layup, not a dribble: it still uses most of the dry ground.
    expect(r.z).toBeLessThan(-50);
  });

  it('aims away from OB down the left', () => {
    const open = makeTestWorld({ basket: { x: 0, z: -110 } });
    const obLeft = makeTestWorld({ basket: { x: 0, z: -110 }, ob: [{ minX: -200, maxX: -8, minZ: -300, maxZ: 100 }] });
    const a = suggestShot(ctxFor(open));
    const b = suggestShot(ctxFor(obLeft));
    expect(b.prediction.restOb).toBe(false);
    // The planned rest moves right, away from the line.
    expect(b.prediction.rest.x).toBeGreaterThan(a.prediction.rest.x + 2);
    expect(b.prediction.rest.x).toBeGreaterThan(2);
  });

  it('does not aim through the trees on a hard dogleg', () => {
    const world = buildHoleWorld(DOGLEG, 1);
    const ctx = ctxFor(world);
    const info = fieldInfo(world);
    const tee = ctx.lie.position;
    const B = world.basket;
    // The test only means something if the direct line is blocked.
    expect(lineBlock(info, tee.x, tee.y, tee.z, B.x, B.y, B.z)).toBeGreaterThan(0.5);
    const p = planShot(ctx);
    expect(p.prediction.blocked).toBeNull();
    expect(p.canopy).toBeLessThan(0.5);
    expect(p.prediction.restOb).toBe(false);
    // It plays toward the elbow, not across the corner.
    const pi = world.pathInfo(p.prediction.rest.x, p.prediction.rest.z);
    expect(Math.abs(pi.offset)).toBeLessThan(pi.halfWidth + 6);
    const aim = dirToHeading(p.target.x - tee.x, p.target.z - tee.z);
    expect(Math.abs(aim - dirToHeading(B.x - tee.x, B.z - tee.z))).toBeGreaterThan(0.15);
  });

  it('putts from inside circle 2', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -90 } });
    for (const d of [5, 9, 15, 19]) {
      const s = suggestShot(ctxFor(world, 0, -90 + d, false));
      expect(s.setup.shot).toBe('putt');
      expect(s.prediction.restInBasket).toBe(true);
      expect(s.note).toMatch(/chains/i);
    }
  });

  it('says where it means the disc to rest, and nothing else changes', () => {
    const world = makeTestWorld({ basket: { x: 10, z: -160 }, trees: [{ x: 2, z: -60, height: 12, canopyBottom: 4, canopyRadius: 3 }] });
    for (const ctx of [ctxFor(world), ctxFor(world, 6, -150, false)]) {
      const plan = planShot(ctx);
      const s = suggestShot(ctx);
      expect(s.target).toEqual(plan.target);
      expect(s.setup).toEqual(plan.setup);
      expect(s.power).toBe(plan.power);
      expect(s.note).toBe(plan.note);
      expect(s.prediction.rest).toEqual(plan.prediction.rest);
    }
    // A putt aims at the basket.
    const putt = suggestShot(ctxFor(world, 10, -150, false));
    expect(putt.setup.shot).toBe('putt');
    expect(putt.target).toEqual(world.basket);
  });

  it('gives the same answer for the same lie', () => {
    const world = makeTestWorld({ basket: { x: 10, z: -120 }, trees: [{ x: 2, z: -60, height: 12, canopyBottom: 4, canopyRadius: 3 }] });
    const a = suggestShot(ctxFor(world));
    const b = suggestShot(ctxFor(world));
    expect(b.setup).toEqual(a.setup);
    expect(b.power).toBe(a.power);
    expect(b.note).toBe(a.note);
  });

  it('does not say to lay up short of water the layup carries (Cedar Hollow 8 and 16)', () => {
    const cedar = COURSES.find((c) => c.id === 'cedar-hollow')!;
    // Where water first shows on the ground from a toward b (m), or null.
    const wetAt = (w: HoleWorld, a: { x: number; z: number }, b: { x: number; z: number }) => {
      const D = dist2D(a.x, a.z, b.x, b.z);
      for (let d = 1; d < D; d += 1) {
        const x = a.x + ((b.x - a.x) * d) / D;
        const z = a.z + ((b.z - a.z) * d) / D;
        if (w.obAt(x, z) === 1 && w.waterLevelAt(x, z) > -Infinity) return d;
      }
      return null;
    };
    let carried = 0;
    for (const n of [8, 16]) {
      const world = buildHoleWorld(cedar, n);
      const p = planShot(ctxFor(world));
      const tee = world.tees.pro;
      const rest = p.prediction.rest;
      const over = wetAt(world, tee, rest) !== null;
      const ahead = wetAt(world, rest, world.basket) !== null;
      if (over && !ahead) {
        carried++;
        expect(p.note, `hole ${n}`).not.toMatch(/short of the water/);
      }
      if (/short of the water/.test(p.note)) expect(ahead, `hole ${n}: ${p.note}`).toBe(true);
    }
    // Both tees fly over their creek or pond today; at least one must, or this test checks nothing.
    expect(carried).toBeGreaterThan(0);
  });

  it('prefers a slower disc at fuller power for an approach', () => {
    const world = makeTestWorld({ basket: { x: 0, z: -55 } });
    const s = suggestShot(ctxFor(world, 0, 0, false));
    const disc = discById(s.setup.discId);
    expect(s.power).toBeGreaterThan(0.6);
    expect(disc.speed).toBeLessThanOrEqual(7);
  });

  it('runs inside the time budget on real holes', () => {
    const times: number[] = [];
    for (const course of COURSES) {
      for (const hole of course.holes) {
        const world = buildHoleWorld(course, hole.number);
        // The tee, and a lie a third of the way down the path.
        const k = Math.floor(world.path.length / 3);
        for (const [x, z, tee] of [[world.tees.pro.x, world.tees.pro.z, true], [world.path[k].x, world.path[k].z, false]] as const) {
          const ctx = ctxFor(world, x, z, tee);
          suggestShot(ctx); // warm the caches and the JIT for this lie's kind
          const t0 = performance.now();
          suggestShot(ctx);
          times.push(performance.now() - t0);
        }
      }
    }
    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const worst = times[times.length - 1];
    console.log(`caddie: ${times.length} lies, mean ${mean.toFixed(1)} ms, median ${times[times.length >> 1].toFixed(1)} ms, worst ${worst.toFixed(1)} ms`);
    expect(mean).toBeLessThan(60);
    expect(worst).toBeLessThan(150);
  }, 300_000);
});
