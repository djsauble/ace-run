/**
 * Walls for physics and rules tests, cut by hand so each test knows its boxes exactly: straight
 * runs cut into boxes no longer than 3 m, and a brute-force wallsNear.
 */
import type { HoleWorld, Vec2, WallBox, WallKind } from '../../core/types';
import { makeTestWorld, type TestWorldOptions } from '../../testing/worlds';

export const THICKNESS: Record<WallKind, number> = { brick: 0.35, stone: 0.6, railing: 0.06, post: 0.14, log: 0.45 };

export interface TestWall {
  kind: WallKind;
  from: Vec2;
  /** Omit for a one-point pillar. */
  to?: Vec2;
  height: number;
  thickness?: number;
  /** Gaps along the run from `from` (m). `head` keeps the wall above it, `sill` below it. */
  openings?: { from: number; to: number; sill?: number; head?: number }[];
}

/** Distance in plan from a point to a box's footprint (0 inside). */
export function footprintDist(b: WallBox, x: number, z: number): number {
  const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
  const rx = x - b.x, rz = z - b.z;
  const u = Math.abs(rx * ux + rz * uz) - b.halfLength;
  const w = Math.abs(-rx * uz + rz * ux) - b.halfThickness;
  return Math.hypot(Math.max(0, u), Math.max(0, w));
}

/** Plan coordinates of a point in a box's frame: along the run, and across it. */
export function boxLocal(b: WallBox, x: number, z: number): { u: number; w: number } {
  const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
  const rx = x - b.x, rz = z - b.z;
  return { u: rx * ux + rz * uz, w: -rx * uz + rz * ux };
}

/** Cut walls into boxes on the given ground. */
export function cutWalls(walls: TestWall[], heightAt: (x: number, z: number) => number): WallBox[] {
  const boxes: WallBox[] = [];
  walls.forEach((wd, wi) => {
    const t = wd.thickness ?? THICKNESS[wd.kind];
    const push = (x: number, z: number, heading: number, halfLength: number, bottom: number, top: number) => {
      boxes.push({
        id: boxes.length, wall: wi, kind: wd.kind, x, y: heightAt(x, z), z, heading,
        halfLength, halfThickness: t / 2, bottom, top,
      });
    };
    if (!wd.to) {
      push(wd.from.x, wd.from.z, 0, t / 2, 0, wd.height);
      return;
    }
    const dx = wd.to.x - wd.from.x, dz = wd.to.z - wd.from.z;
    const len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    // Heading: direction = (sin h, 0, −cos h).
    const heading = Math.atan2(ux, -uz);
    // Solid spans, with what stands in each opening.
    const spans: { a: number; b: number; bottom: number; top: number }[] = [];
    const ops = [...(wd.openings ?? [])].sort((p, q) => p.from - q.from);
    let s = 0;
    for (const op of ops) {
      if (op.from > s) spans.push({ a: s, b: op.from, bottom: 0, top: wd.height });
      if (op.sill !== undefined) spans.push({ a: op.from, b: op.to, bottom: 0, top: op.sill });
      if (op.head !== undefined) spans.push({ a: op.from, b: op.to, bottom: op.head, top: wd.height });
      s = op.to;
    }
    if (s < len) spans.push({ a: s, b: len, bottom: 0, top: wd.height });
    for (const sp of spans) {
      const n = Math.max(1, Math.ceil((sp.b - sp.a) / 3));
      const step = (sp.b - sp.a) / n;
      for (let k = 0; k < n; k++) {
        const m = sp.a + step * (k + 0.5);
        push(wd.from.x + ux * m, wd.from.z + uz * m, heading, step / 2, sp.bottom, sp.top);
      }
    }
  });
  return boxes;
}

/** A test world with these walls (hand-cut boxes, or boxes given outright) and a brute-force wallsNear. */
export function makeWallWorld(opts: Omit<TestWorldOptions, 'walls'>, wallsOrBoxes: TestWall[] | WallBox[]): HoleWorld {
  const base = makeTestWorld(opts);
  const walls = wallsOrBoxes.length && 'halfLength' in wallsOrBoxes[0]
    ? (wallsOrBoxes as WallBox[])
    : cutWalls(wallsOrBoxes as TestWall[], base.heightAt);
  return {
    ...base,
    walls,
    wallsNear: (x, z, radius, out) => {
      out.length = 0;
      for (const b of walls) if (footprintDist(b, x, z) <= radius) out.push(b);
      return out;
    },
  };
}
