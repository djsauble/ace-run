import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES } from '../../core/constants';
import { headingToDir } from '../../core/math';
import { createRng } from '../../core/rng';
import type { CourseDef, HoleDef, WallBox, WallDef } from '../../core/types';
import { makeTestWorld } from '../../testing/worlds';
import { buildHoleWorld, worldInternals } from '../index';
import {
  cutWall, cutWalls, rectGap, WALL_BOX_MAX_M, WALL_BOX_MIN_M, WALL_GROUND_PAD_M, WALL_STEP_M, WALL_THICKNESS, wallBoxDistance, WallIndex,
  wallSurface,
} from '../walls';
import { WALL_ROCK_CLEAR_M, WALL_TREE_CLEAR_M } from '../vegetation';
import { COURSE_TIMEOUT_MS, STRESS_HIGHLANDS, STRESS_URBAN } from './groups';

const flat = () => 0;

/** The boxes that stand at a point `s` meters along a straight wall, and their height spans. */
function spansAt(boxes: WallBox[], x: number, z: number): [number, number][] {
  return boxes.filter((b) => wallBoxDistance(b, x, z) < 1e-9).map((b) => [b.bottom, b.top] as [number, number]).sort((a, b) => a[0] - b[0]);
}

function ends(b: WallBox): [number, number, number, number] {
  const d = headingToDir(b.heading);
  return [b.x - d.x * b.halfLength, b.z - d.z * b.halfLength, b.x + d.x * b.halfLength, b.z + d.z * b.halfLength];
}

describe('cutting a wall into boxes', () => {
  it('cuts a straight run into equal boxes no longer than 3 m, end to end, on the ground', () => {
    const boxes = cutWall({ kind: 'brick', path: [{ x: 0, z: 0 }, { x: 10, z: 0 }], height: 2 }, 4, flat, 7);
    expect(boxes).toHaveLength(4);
    boxes.forEach((b, i) => {
      expect(b.id).toBe(7 + i);
      expect(b.wall).toBe(4);
      expect(b.kind).toBe('brick');
      expect(b.halfLength * 2).toBeCloseTo(2.5, 9);
      expect(b.halfThickness).toBeCloseTo(WALL_THICKNESS.brick / 2, 12);
      expect(b.bottom).toBe(0);
      expect(b.top).toBe(2);
      expect(b.heading).toBeCloseTo(Math.PI / 2, 12);
      expect(b.x).toBeCloseTo(1.25 + 2.5 * i, 9);
    });
    for (let i = 1; i < boxes.length; i++) expect(ends(boxes[i])[0]).toBeCloseTo(ends(boxes[i - 1])[2], 9);
    expect(ends(boxes[0])[0]).toBeCloseTo(0, 9);
    expect(ends(boxes[3])[2]).toBeCloseTo(10, 9);
  });
  it('uses each kind\'s default thickness, and the given one', () => {
    for (const kind of ['brick', 'stone', 'railing', 'post', 'log'] as const) {
      const [b] = cutWall({ kind, path: [{ x: 0, z: 0 }, { x: 2, z: 0 }], height: 1 }, 0, flat);
      expect(b.halfThickness * 2).toBeCloseTo(WALL_THICKNESS[kind], 12);
    }
    expect(WALL_THICKNESS).toEqual({ brick: 0.35, stone: 0.6, railing: 0.06, post: 0.14, log: 0.45 });
    const [b] = cutWall({ kind: 'stone', path: [{ x: 0, z: 0 }, { x: 2, z: 0 }], height: 1, thickness: 0.9 }, 0, flat);
    expect(b.halfThickness).toBeCloseTo(0.45, 12);
  });
  it('stands each box on the ground under its middle, and steps shorter on a slope', () => {
    for (const grade of [0.05, 0.15, 0.3, 0.6, 1.2]) {
      const ground = (x: number) => grade * x + 0.3 * Math.sin(x / 3);
      const boxes = cutWall({ kind: 'stone', path: [{ x: 0, z: 0 }, { x: 30, z: 0 }], height: 1.2 }, 0, ground);
      let total = 0;
      for (const b of boxes) {
        const [x0, , x1] = ends(b);
        const len = 2 * b.halfLength;
        total += len;
        expect(len).toBeLessThanOrEqual(WALL_BOX_MAX_M + 1e-9);
        expect(len).toBeGreaterThanOrEqual(WALL_BOX_MIN_M - 1e-9);
        expect(b.y).toBeCloseTo(ground(b.x), 12);
        // A box steps more than the limit end to end only when it is already as short as it gets.
        if (Math.abs(ground(x1) - ground(x0)) > WALL_STEP_M) expect(len).toBeLessThan(2 * WALL_BOX_MIN_M);
      }
      expect(total).toBeCloseTo(30, 9);
      if (grade >= 0.3) expect(boxes.length).toBeGreaterThan(10);
    }
    expect(cutWall({ kind: 'stone', path: [{ x: 0, z: 0 }, { x: 30, z: 0 }], height: 1.2 }, 0, flat)).toHaveLength(10);
  });
  it('leaves a plain gap open to the sky, keeps a lintel over a doorway, the wall under a sill, and both round a window', () => {
    const def: WallDef = {
      kind: 'brick', path: [{ x: 0, z: 0 }, { x: 0, z: -20 }], height: 3,
      openings: [{ from: 2, to: 5 }, { from: 8, to: 9.5, head: 2.2 }, { from: 12, to: 13, sill: 0.9 }, { from: 15, to: 16.5, sill: 1, head: 2 }],
    };
    const boxes = cutWall(def, 0, flat);
    const at = (s: number) => spansAt(boxes, 0, -s);
    expect(at(1)).toEqual([[0, 3]]);
    expect(at(3.5)).toEqual([]);
    expect(at(8.7)).toEqual([[2.2, 3]]);
    expect(at(12.5)).toEqual([[0, 0.9]]);
    expect(at(15.7)).toEqual([[0, 1], [2, 3]]);
    expect(at(19.9)).toEqual([[0, 3]]);
    for (const b of boxes) expect(b.halfLength * 2).toBeLessThanOrEqual(WALL_BOX_MAX_M + 1e-9);
    // Ids follow the run.
    const along = boxes.map((b) => -b.z);
    for (let i = 1; i < along.length; i++) expect(along[i]).toBeGreaterThanOrEqual(along[i - 1] - 1e-9);
    // Openings past the ends are clipped to the wall.
    const clipped = cutWall({ kind: 'stone', path: [{ x: 0, z: 0 }, { x: 10, z: 0 }], height: 1, openings: [{ from: -3, to: 2 }, { from: 8, to: 14 }] }, 0, flat);
    expect(spansAt(clipped, 1, 0)).toEqual([]);
    expect(spansAt(clipped, 4, 0)).toEqual([[0, 1]]);
    expect(spansAt(clipped, 9, 0)).toEqual([]);
  });
  it('makes one square pillar of a one-point wall', () => {
    for (const kind of ['post', 'stone', 'brick'] as const) {
      const boxes = cutWall({ kind, path: [{ x: 4, z: -7 }], height: 3.5 }, 2, (x, z) => x + z, 11);
      expect(boxes).toHaveLength(1);
      const b = boxes[0];
      expect(b).toMatchObject({ id: 11, wall: 2, kind, x: 4, z: -7, y: -3, bottom: 0, top: 3.5 });
      expect(b.halfLength).toBe(b.halfThickness);
      expect(b.halfThickness * 2).toBeCloseTo(WALL_THICKNESS[kind], 12);
    }
  });
  it('closes the outside of a bend', () => {
    const def: WallDef = { kind: 'stone', path: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: -10 }], height: 1 };
    const boxes = cutWall(def, 0, flat);
    // The outer corner of the right-angle bend, a hair inside.
    expect(spansAt(boxes, 10.29, 0.29).length).toBeGreaterThan(0);
    expect(spansAt(boxes, 10.31, 0.31)).toEqual([]);
    expect(Math.max(...boxes.map((b) => 2 * b.halfLength))).toBeLessThanOrEqual(WALL_BOX_MAX_M + 1e-9);
  });
  it('is deterministic, ids run on from wall to wall, and nothing is cut from nothing', () => {
    const defs: WallDef[] = [
      { kind: 'railing', path: [{ x: 0, z: 0 }, { x: 0, z: -12 }, { x: 5, z: -20 }], height: 1.1 },
      { kind: 'post', path: [{ x: 3, z: 3 }], height: 4 },
      { kind: 'stone', path: [{ x: -5, z: 0 }, { x: -5, z: 0 }, { x: -15, z: 4 }], height: 1.3, openings: [{ from: 3, to: 5 }] },
    ];
    const ground = (x: number, z: number) => 0.2 * x - 0.1 * z + Math.sin(x) * 0.4;
    const a = cutWalls(defs, ground);
    const b = cutWalls(structuredClone(defs), ground);
    expect(a).toEqual(b);
    expect(a.map((w) => w.id)).toEqual(a.map((_, i) => i));
    expect(new Set(a.map((w) => w.wall))).toEqual(new Set([0, 1, 2]));
    expect(a.filter((w) => w.wall === 1)).toHaveLength(1);
    expect(cutWalls(undefined, ground)).toEqual([]);
    expect(cutWall({ kind: 'brick', path: [], height: 2 }, 0, ground)).toEqual([]);
    expect(cutWall({ kind: 'brick', path: [{ x: 0, z: 0 }, { x: 3, z: 0 }], height: 0 }, 0, ground)).toEqual([]);
  });
  it('rectGap: zero when rectangles touch, else the gap', () => {
    const r = (x: number, z: number, heading = 0) => ({ x, z, heading, halfLength: 1, halfThickness: 0.5 });
    expect(rectGap(r(0, 0), r(0.5, 0.5))).toBe(0);
    expect(rectGap(r(0, 0), r(3, 0))).toBeCloseTo(2, 9);
    expect(rectGap(r(0, 0, Math.PI / 2), r(0, 4, Math.PI / 2))).toBeCloseTo(3, 9);
  });
});

describe('wallsNear', () => {
  const brute = (boxes: WallBox[], x: number, z: number, r: number) => boxes.filter((b) => wallBoxDistance(b, x, z) <= r).map((b) => b.id).sort((p, q) => p - q);
  for (const course of [STRESS_URBAN, STRESS_HIGHLANDS]) {
    it(`matches a brute-force search on 10,000 queries: ${course.theme}`, () => {
      const w = buildHoleWorld(course, 1);
      expect(w.walls.length).toBeGreaterThan(40);
      const rng = createRng(4242);
      const b = w.bounds;
      const out: WallBox[] = [];
      let hits = 0;
      for (let k = 0; k < 10_000; k++) {
        // Most queries near a wall, some anywhere, a few far outside.
        let x: number, z: number;
        if (k % 10 < 7) {
          const box = w.walls[rng.int(w.walls.length)];
          x = box.x + rng.range(-4, 4);
          z = box.z + rng.range(-4, 4);
        } else if (k % 10 < 9) {
          x = rng.range(b.minX, b.maxX);
          z = rng.range(b.minZ, b.maxZ);
        } else {
          x = rng.range(-2000, 2000);
          z = rng.range(-2000, 2000);
        }
        const r = k % 13 === 0 ? 0 : rng.range(0, k % 50 === 0 ? 300 : 6);
        const got = w.wallsNear(x, z, r, out);
        expect(got).toBe(out);
        const ids = got.map((q) => q.id).sort((p, q) => p - q);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toEqual(brute(w.walls, x, z, r));
        hits += ids.length;
      }
      expect(hits).toBeGreaterThan(5000);
    }, COURSE_TIMEOUT_MS);
  }
  it('finds nothing on a hole without walls, and the index copes with one box', () => {
    const plain = makeTestWorld();
    expect(plain.walls).toEqual([]);
    expect(plain.wallsNear(0, 0, 100, [])).toEqual([]);
    const one = new WallIndex(cutWall({ kind: 'post', path: [{ x: 1e4, z: -1e4 }], height: 4 }, 0, flat));
    expect(one.near(1e4 + 0.07, -1e4, 0, [])).toHaveLength(1);
    expect(one.near(1e4 + 0.2, -1e4, 0.1, [])).toHaveLength(0);
    expect(one.near(0, 0, 1e5, [])).toHaveLength(1);
  });
});

describe('walls in a built hole', () => {
  it('cuts HoleDef.walls with the exported cutter, on the built ground', () => {
    for (const course of [STRESS_URBAN, STRESS_HIGHLANDS]) {
      const w = buildHoleWorld(course, 1);
      expect(w.walls).toEqual(cutWalls(course.holes[0].walls, w.heightAt));
    }
  }, COURSE_TIMEOUT_MS);
  it('paints the ground under each wall: rock under stone, paving under the rest', () => {
    for (const course of [STRESS_URBAN, STRESS_HIGHLANDS]) {
      const w = buildHoleWorld(course, 1);
      for (const b of w.walls) {
        const want = wallSurface(b.kind);
        const d = headingToDir(b.heading);
        for (const u of [-0.95, 0, 0.95]) {
          for (const v of [-1, 0, 1]) {
            const x = b.x + d.x * u * b.halfLength - d.z * v * (b.halfThickness + WALL_GROUND_PAD_M * 0.9);
            const z = b.z + d.z * u * b.halfLength + d.x * v * (b.halfThickness + WALL_GROUND_PAD_M * 0.9);
            expect(w.surfaceAt(x, z), `${b.kind} ${b.id}`).toBe(want);
          }
        }
      }
      // A meter clear of a wall the ground is its own again: exact, not the widened raster.
      const out: WallBox[] = [];
      let off = 0;
      let all = 0;
      for (const b of w.walls) {
        const d = headingToDir(b.heading);
        const x = b.x - d.z * (b.halfThickness + 1.2);
        const z = b.z + d.x * (b.halfThickness + 1.2);
        if (w.wallsNear(x, z, 1, out).length) continue;
        all++;
        if (w.surfaceAt(x, z) !== wallSurface(b.kind)) off++;
      }
      expect(off).toBeGreaterThan(0.8 * all);
    }
  }, COURSE_TIMEOUT_MS);
  it('the raster carries the wall ground as an unbroken line, however thin the wall', () => {
    for (const course of [STRESS_URBAN, STRESS_HIGHLANDS]) {
      const w = buildHoleWorld(course, 1);
      const g = w.grid;
      const under = worldInternals(w)!.under;
      let checked = 0;
      for (const b of w.walls) {
        const want = SURFACE_TYPES.indexOf(wallSurface(b.kind));
        const d = headingToDir(b.heading);
        for (let u = -b.halfLength; u <= b.halfLength + 1e-9; u += 0.25) {
          // The node nearest any point on the wall's line is painted.
          const c = Math.round((b.x + d.x * u - g.originX) / g.cell);
          const r = Math.round((b.z + d.z * u - g.originZ) / g.cell);
          expect(under[r * g.cols + c], `${b.kind} ${b.id}`).toBe(want);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(400);
    }
  }, COURSE_TIMEOUT_MS);
});

describe('scatter keeps clear of walls', () => {
  /** A wooded park and a bouldered moor, each crossed by long walls through the scatter. */
  function walled(theme: 'urban' | 'highlands', walls: boolean): CourseDef {
    const hole: HoleDef = {
      number: 1, name: 'Walled', par: 4, seed: 21, path: [{ x: 0, z: 0, w: 10 }, { x: 0, z: -180, w: 10 }],
      vegetation: { density: theme === 'urban' ? 40 : 6, shrubs: 10 },
      tip: 'Walls.',
      walls: walls ? [
        { kind: 'brick', path: [{ x: -45, z: -20 }, { x: -20, z: -60 }, { x: -40, z: -150 }], height: 2 },
        { kind: 'stone', path: [{ x: 20, z: -10 }, { x: 45, z: -170 }], height: 1.2 },
        { kind: 'railing', path: [{ x: -55, z: -100 }, { x: -18, z: -110 }], height: 1.1 },
      ] : undefined,
    };
    return { id: `walled-${theme}-${walls}`, name: 'W', location: 'Here', theme, blurb: '', difficulty: 1, seed: 8, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1, holes: [hole] };
  }
  const near = (w: ReturnType<typeof buildHoleWorld>, x: number, z: number, r: number) => w.walls.some((b) => wallBoxDistance(b, x, z) < r);
  for (const theme of ['urban', 'highlands'] as const) {
    it(`no scattered trunk within ${WALL_TREE_CLEAR_M} m and no scattered boulder within ${WALL_ROCK_CLEAR_M} m: ${theme}`, () => {
      const w = buildHoleWorld(walled(theme, true), 1);
      const bare = buildHoleWorld(walled(theme, false), 1);
      const lines = w.walls;
      const crowd = (ww: typeof w) => ({
        trees: ww.trees.filter((t) => lines.some((b) => wallBoxDistance(b, t.x, t.z) < WALL_TREE_CLEAR_M + t.trunkRadius)).length,
        rocks: ww.rocks.filter((r) => lines.some((b) => wallBoxDistance(b, r.x, r.z) < WALL_ROCK_CLEAR_M + r.radius)).length,
      });
      // Without the walls the scatter would stand there, so the rule has work to do.
      const before = crowd(bare);
      expect(before.trees + before.rocks).toBeGreaterThan(theme === 'urban' ? 20 : 3);
      for (const t of w.trees) expect(near(w, t.x, t.z, WALL_TREE_CLEAR_M + t.trunkRadius), `${t.species} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)})`).toBe(false);
      for (const r of w.rocks) expect(near(w, r.x, r.z, WALL_ROCK_CLEAR_M + r.radius), `rock at (${r.x.toFixed(1)}, ${r.z.toFixed(1)})`).toBe(false);
      expect(w.trees.length).toBeGreaterThan(0);
      if (theme === 'highlands') expect(w.rocks.length).toBeGreaterThan(0);
    }, COURSE_TIMEOUT_MS);
  }
  it('the stress holes keep their scatter clear too', () => {
    for (const course of [STRESS_URBAN, STRESS_HIGHLANDS]) {
      const w = buildHoleWorld(course, 1);
      const first = worldInternals(w)!.firstSingle;
      const authored = course.holes[0].rocks?.length ?? 0;
      for (let i = 0; i < first; i++) {
        const t = w.trees[i];
        expect(near(w, t.x, t.z, WALL_TREE_CLEAR_M + t.trunkRadius)).toBe(false);
      }
      for (let i = authored; i < w.rocks.length; i++) expect(near(w, w.rocks[i].x, w.rocks[i].z, WALL_ROCK_CLEAR_M + w.rocks[i].radius)).toBe(false);
    }
  }, COURSE_TIMEOUT_MS);
});

describe('test worlds with walls', () => {
  it('cut walls as a real hole does, with a real wallsNear and the ground under them', () => {
    const walls: WallDef[] = [
      { kind: 'brick', path: [{ x: -10, z: -40 }, { x: 10, z: -40 }], height: 2.5, openings: [{ from: 8, to: 12 }] },
      { kind: 'post', path: [{ x: 6, z: -20 }], height: 4 },
    ];
    const w = makeTestWorld({ walls, slope: { heading: Math.PI / 2, grade: 0.1 } });
    expect(w.walls).toEqual(cutWalls(walls, w.heightAt));
    expect(w.walls.every((b) => Math.abs(b.y - w.heightAt(b.x, b.z)) < 1e-12)).toBe(true);
    const out: WallBox[] = [];
    expect(w.wallsNear(0, -40, 1, out)).toHaveLength(0);
    expect(w.wallsNear(-5, -40, 0, out).map((b) => b.wall)).toEqual([0]);
    expect(w.wallsNear(6, -20.5, 0.5, out).map((b) => b.kind)).toEqual(['post']);
    expect(w.surfaceAt(-5, -40.2)).toBe('path');
    expect(w.surfaceAt(-5, -41)).toBe('fairway');
    expect(makeTestWorld({ walls: [{ kind: 'stone', path: [{ x: 3, z: -30 }, { x: 3, z: -50 }], height: 1 }] }).surfaceAt(3, -33)).toBe('rock');
  });
});
