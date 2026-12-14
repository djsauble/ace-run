import { describe, expect, it } from 'vitest';
import { dist2D } from '../../core/math';
import type { HoleWorld, Vec2, WallBox } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { cutWalls, footprintDist, makeWallWorld, type TestWall } from '../../physics/__tests__/wallWorld';
import type { TestWorldOptions } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { makeLie } from '../lie';
import { obstacleAt, obstacleRelief, segmentHitsBox } from '../relief';
import { createRoundWith, reliefOf } from '../round';
import { roundConfig, testCourse, testDeps, throwTo } from './helpers';

const RT = TUNING.lie.relief;

/** A 100 m hole straight down -Z: tee at the origin, basket at (0, -100). */
function world(walls: TestWall[], opts: Omit<TestWorldOptions, 'walls'> = {}): HoleWorld {
  return makeWallWorld({ basket: { x: 0, z: -100 }, surface: 'rough', ...opts }, walls);
}
const at3 = (w: HoleWorld, x: number, z: number) => ({ x, y: w.heightAt(x, z), z });
const gapToWalls = (w: HoleWorld, p: Vec2) => Math.min(...w.walls.map((b) => footprintDist(b, p.x, p.z)));
const crossesWall = (w: HoleWorld, a: Vec2, b: Vec2) =>
  w.walls.some((box) => footprintDist(box, a.x, a.z) > 0 && segmentHitsBox(box, a.x, a.z, b.x, b.z));

/** A brick wall along z at x = 0, from z = -30 to -10: too long to walk round inside the reach. */
const SPINE: TestWall = { kind: 'brick', from: { x: 0, z: -30 }, to: { x: 0, z: -10 }, height: 1.2 };
const HALF = 0.35 / 2;

describe('obstacleAt and walls', () => {
  const w = world([SPINE, { kind: 'brick', from: { x: 10, z: -30 }, to: { x: 10, z: -26 }, height: 3, openings: [{ from: 1, to: 3, head: 2.4 }] },
    { kind: 'brick', from: { x: 20, z: -30 }, to: { x: 20, z: -26 }, height: 2, openings: [{ from: 1, to: 3, head: 1.2 }] }]);

  it('a lie within touchM of a wall is against it', () => {
    expect(obstacleAt(w, HALF + RT.touchM - 0.01, -20, RT.touchM)).toBe('wall');
    expect(obstacleAt(w, -(HALF + RT.touchM - 0.01), -20, RT.touchM)).toBe('wall');
    expect(obstacleAt(w, HALF + RT.touchM + 0.01, -20, RT.touchM)).toBeNull();
    // Past the end of the run.
    expect(obstacleAt(w, 0, -9.75, RT.touchM)).toBe('wall');
    expect(obstacleAt(w, 0, -9.65, RT.touchM)).toBeNull();
  });

  it('a lintel with headroom is overhead, a low one is in the way', () => {
    expect(obstacleAt(w, 10, -28, RT.touchM)).toBeNull();
    expect(obstacleAt(w, 20, -28, RT.touchM)).toBe('wall');
  });

  it('the lie counts a wall as it counts a trunk', () => {
    const golfer = GOLFERS[0];
    const touching = makeLie(w, HALF + 0.01, -20, false, golfer);
    const half = makeLie(w, HALF + TUNING.lie.trunkRadiusM / 2, -20, false, golfer);
    const clear = makeLie(w, HALF + TUNING.lie.trunkRadiusM + 0.1, -20, false, golfer);
    expect(touching.obstruction).toBeGreaterThan(0.95);
    expect(half.obstruction).toBeCloseTo(0.5, 2);
    expect(clear.obstruction).toBe(0);
    expect(touching.powerFactor).toBeLessThan(clear.powerFactor);
    // The lintel overhead does not crowd the swing.
    expect(makeLie(w, 10, -28, false, golfer).obstruction).toBe(0);
  });
});

describe('free relief from walls', () => {
  function check(w: HoleWorld, from: Vec2) {
    const r = obstacleRelief(w, at3(w, from.x, from.z));
    expect(r).not.toBeNull();
    expect(r!.movedM).toBeLessThanOrEqual(RT.reachM + 1e-9);
    expect(gapToWalls(w, r!.to)).toBeGreaterThanOrEqual(RT.clearM - 1e-9);
    expect(crossesWall(w, from, r!.to)).toBe(false);
    expect(dist2D(r!.to.x, r!.to.z, w.basket.x, w.basket.z)).toBeGreaterThanOrEqual(dist2D(from.x, from.z, w.basket.x, w.basket.z) - 1e-6);
    return r!;
  }

  it('moves a lie off a wall and keeps it on its own side, from either side', () => {
    const w = world([SPINE]);
    for (const side of [1, -1]) {
      const from = { x: side * (HALF + 0.15), z: -20 };
      const r = check(w, from);
      expect(r.obstacle).toBe('wall');
      expect(Math.sign(r.to.x)).toBe(side);
      expect(r.tier).toBe('playable');
      expect(r.movedM).toBeLessThan(1.5);
    }
  });

  it('in a gateway, finds clear ground through it or back from it, never over the wall', () => {
    // A 1.4 m gateway from z = -20.7 to -19.3.
    const w = world([{ ...SPINE, openings: [{ from: 9.3, to: 10.7 }] }]);
    for (const from of [{ x: 0, z: -20.55 }, { x: 0.1, z: -19.45 }]) {
      const r = check(w, from);
      expect(r.obstacle).toBe('wall');
    }
  });

  it('works out of the corner of two walls into the open side', () => {
    const w = world([
      { kind: 'brick', from: { x: 0, z: -20 }, to: { x: 8, z: -20 }, height: 1.2 },
      { kind: 'brick', from: { x: 0, z: -20 }, to: { x: 0, z: -12 }, height: 1.2 },
    ]);
    const r = check(w, { x: HALF + 0.2, z: -20 + HALF + 0.2 });
    expect(r.obstacle).toBe('wall');
    expect(r.to.x).toBeGreaterThan(HALF);
    expect(r.to.z).toBeGreaterThan(-20 + HALF);
  });

  it('stays inside a small walled enclosure', () => {
    // A 4 m square of dry stone, 0.6 m thick: 3.4 m clear inside.
    const c = [{ x: -2, z: -22 }, { x: 2, z: -22 }, { x: 2, z: -18 }, { x: -2, z: -18 }];
    const w = world(c.map((p, i) => ({ kind: 'stone' as const, from: p, to: c[(i + 1) % 4], height: 1.2 })));
    const r = check(w, { x: 0.5, z: -21.55 });
    expect(r.obstacle).toBe('wall');
    expect(Math.abs(r.to.x)).toBeLessThan(1.7);
    expect(r.to.z).toBeGreaterThan(-21.7);
    expect(r.to.z).toBeLessThan(-18.3);
  });

  it('does not cross a wall to reach the nearest clear ground', () => {
    // A gorse bush fills the east side of the wall; the clear ground just over the wall is out of reach.
    const w = world([SPINE], { trees: [{ x: 2.3, z: -20, species: 'shrub', canopyRadius: 2.2, height: 1.2 }] });
    const from = { x: 0.45, z: -20 };
    expect(obstacleAt(w, from.x, from.z, RT.touchM)).toBe('shrub');
    const r = check(w, from);
    expect(r.obstacle).toBe('shrub');
    expect(r.to.x).toBeGreaterThan(HALF);
  });

  it('meets a wall on the open line by its height', () => {
    // A short wall square across the line to the basket, and the lie hard behind it.
    const across = (height: number): TestWall => ({ kind: 'brick', from: { x: -1.5, z: -20 }, to: { x: 1.5, z: -20 }, height });
    const from = { x: 0, z: -20 + HALF + 0.15 };
    const tall = check(world([across(2.5)]), from);
    expect(tall.tier).toBe('playable');
    // Out past the wall's end, so the line clears it.
    expect(Math.abs(tall.to.x)).toBeGreaterThan(1.5 + RT.lineWallM);
    const low = check(world([across(0.5)]), from);
    expect(low.tier).toBe('playable');
    // Straight back: the line goes over it.
    expect(Math.abs(low.to.x)).toBeLessThan(0.5);
  });
});

describe('the round and walls', () => {
  const course = testCourse([3]);
  const walls: TestWall[] = [
    { kind: 'brick', from: { x: -5, z: -40 }, to: { x: 5, z: -40 }, height: 1 },
    { kind: 'stone', from: { x: -5, z: -50 }, to: { x: 5, z: -50 }, height: 1 },
    { kind: 'railing', from: { x: -5, z: -60 }, to: { x: 5, z: -60 }, height: 1 },
    { kind: 'post', from: { x: 20, z: -60 }, height: 4 },
  ];
  let boxes: WallBox[] = [];
  const engine = () => {
    const e = createRoundWith(roundConfig(course, { gimmeM: 0 }), testDeps(course, {
      patch: (w) => {
        boxes = cutWalls(walls, w.heightAt);
        return { ...w, walls: boxes, wallsNear: (x, z, r, out) => {
          out.length = 0;
          for (const b of boxes) if (footprintDist(b, x, z) <= r) out.push(b);
          return out;
        } };
      },
    }));
    e.startHole();
    return e;
  };
  const idOf = (kind: TestWall['kind']) => boxes.find((b) => b.kind === kind)!.id;

  it('calls a wall hit by its kind, and never a tree hit', () => {
    for (const [kind, callout] of [['brick', 'brickHit'], ['stone', 'stoneHit'], ['railing', 'ironHit'], ['post', 'ironHit']] as const) {
      const e = engine();
      const o = throwTo(e, { x: 8, z: -30 }, { events: [{ type: 'wall', wallId: idOf(kind) }, 'ground'] });
      expect(o.callouts).toContain(callout);
      expect(o.callouts).not.toContain('treeHit');
      expect(e.state.players[0].stats.treeHits).toBe(0);
    }
  });

  it('one callout per kind struck, in order, beside a tree hit when there is one', () => {
    const e = engine();
    const o = throwTo(e, { x: 8, z: -30 }, {
      events: ['trunk', { type: 'wall', wallId: idOf('railing') }, { type: 'wall', wallId: idOf('brick') }, { type: 'wall', wallId: idOf('post') }],
    });
    const hits = o.callouts.filter((c) => c === 'treeHit' || c.endsWith('Hit'));
    expect(hits).toEqual(['treeHit', 'ironHit', 'brickHit']);
    expect(e.state.players[0].stats.treeHits).toBe(1);
  });

  it('a disc at rest against a wall gets free relief', () => {
    const e = engine();
    const o = throwTo(e, { x: 0, z: -40 + HALF + 0.1 });
    const relief = reliefOf(o);
    expect(relief?.obstacle).toBe('wall');
    expect(o.newLie!.position.z).toBeGreaterThan(-40 + HALF + RT.clearM - 1e-6);
  });
});
