/**
 * What stops a disc is what shows (DESIGN §11, Walls). Every drawn wall vertex is checked against
 * the box it belongs to: not past either end of the box along the run (so an opening looks exactly
 * as wide as it plays), not over its top or under a lintel's bottom (exactly as high), and no more
 * than 5 cm proud of its sides.
 */
import { describe, expect, it } from 'vitest';
import type { HoleWorld, WallBox, WallDef } from '../../../core/types';
import { buildHoleWorld, cutWalls, stressCourse } from '../../../course';
import { buildWalls, placeStone, STONE_TOP_SLACK_M, standingStoneGeometry, WALL_MAT, type WallBuild } from '../wallGeometry';

const SIDE_TOL = 0.05;
const EXACT = 0.001;

interface Worst { along: number; side: number; over: number; under: number }

/** A one-point wall has no run and no opening: both of its axes are sides. */
const pillar = (b: WallBox) => Math.abs(b.halfLength - b.halfThickness) < 1e-9;

function local(b: WallBox, x: number, y: number, z: number): { s: number; t: number; h: number } {
  const ax = Math.sin(b.heading), az = -Math.cos(b.heading);
  const dx = x - b.x, dz = z - b.z;
  return { s: dx * ax + dz * az, t: dx * -az + dz * ax, h: y - b.y };
}

/** How far the drawn solid of each box stands outside it, worst over all boxes. */
/**
 * A full-height run of dry-stone wall may draw its top as a smooth line through the steps of its
 * boxes, up to STONE_TOP_SLACK_M above or below each box's own top.
 */
function slack(boxes: WallBox[]): number[] {
  const wallTop = new Map<number, number>();
  for (const b of boxes) wallTop.set(b.wall, Math.max(wallTop.get(b.wall) ?? 0, b.top));
  return boxes.map((b) => (b.kind === 'stone' && !pillar(b) && b.bottom === 0 && b.top >= wallTop.get(b.wall)! - 1e-9 ? STONE_TOP_SLACK_M : 0));
}

function worst(boxes: WallBox[], build: WallBuild): Worst {
  const w: Worst = { along: 0, side: 0, over: 0, under: 0 };
  const p = build.solid.position;
  const free = slack(boxes);
  for (let i = 0; i < build.solid.owner.length; i++) {
    const b = boxes[build.solid.owner[i]];
    const { s, t, h } = local(b, p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    if (pillar(b)) w.side = Math.max(w.side, Math.abs(s) - b.halfLength);
    else w.along = Math.max(w.along, Math.abs(s) - b.halfLength);
    w.side = Math.max(w.side, Math.abs(t) - b.halfThickness);
    w.over = Math.max(w.over, h - b.top - free[build.solid.owner[i]]);
    if (b.bottom > 0) w.under = Math.max(w.under, b.bottom - h);
  }
  // Standing stones, placed as the renderer places them.
  const variants = [0, 1, 2].map(standingStoneGeometry);
  for (const st of build.stones) {
    const g = variants[st.variant];
    const pos = new Float32Array(g.position.length);
    placeStone(g, st, pos, new Float32Array(g.position.length), 0);
    const b = boxes[st.box];
    for (let i = 0; i < pos.length; i += 3) {
      const { s, t, h } = local(b, pos[i], pos[i + 1], pos[i + 2]);
      w.along = Math.max(w.along, Math.abs(s) - b.halfLength);
      w.side = Math.max(w.side, Math.abs(t) - b.halfThickness);
      w.over = Math.max(w.over, h - b.top);
    }
  }
  // Cairns: every stone inside its square box.
  const hp = build.heap.position;
  for (let i = 0; i < build.heap.owner.length; i++) {
    const b = boxes[build.heap.owner[i]];
    const { s, t, h } = local(b, hp[i * 3], hp[i * 3 + 1], hp[i * 3 + 2]);
    w.side = Math.max(w.side, Math.abs(s) - b.halfLength, Math.abs(t) - b.halfThickness);
    w.over = Math.max(w.over, h - b.top);
  }
  // Railing cards lie on the centerline, inside the box.
  const c = build.card.position;
  for (let i = 0; i < c.length; i += 3) {
    let best = Infinity;
    for (const b of boxes) {
      if (b.kind !== 'railing') continue;
      const { s, t, h } = local(b, c[i], c[i + 1], c[i + 2]);
      best = Math.min(best, Math.max(Math.abs(s) - b.halfLength, Math.abs(t) - b.halfThickness, h - b.top));
    }
    w.along = Math.max(w.along, best);
  }
  return w;
}

function check(boxes: WallBox[], build: WallBuild): void {
  const w = worst(boxes, build);
  expect(w.along).toBeLessThanOrEqual(EXACT);
  expect(w.over).toBeLessThanOrEqual(EXACT);
  expect(w.under).toBeLessThanOrEqual(EXACT);
  expect(w.side).toBeLessThanOrEqual(SIDE_TOL);
}

const slope = (x: number, z: number) => 0.08 * x - 0.05 * z + 0.4 * Math.sin(x * 0.3) * Math.cos(z * 0.2);

/** Every kind and opening, on rolling ground. */
const DEFS: WallDef[] = [
  { kind: 'brick', path: [{ x: 0, z: 0 }, { x: 14, z: -3 }, { x: 18, z: -12 }], height: 2.6, openings: [{ from: 3, to: 4.2, sill: 0.9, head: 1.9 }, { from: 6, to: 7.1, head: 2.1 }, { from: 9, to: 12 }] },
  { kind: 'brick', path: [{ x: -10, z: 4 }], height: 1.8, thickness: 0.5 },
  { kind: 'stone', path: [{ x: -20, z: -20 }, { x: 10, z: -24 }, { x: 25, z: -40 }], height: 1.3, openings: [{ from: 8, to: 12 }] },
  { kind: 'stone', path: [{ x: 30, z: 0 }], height: 2.4, thickness: 0.8 },
  { kind: 'stone', path: [{ x: 33, z: 3 }], height: 1.9, thickness: 0.7 },
  // A cairn: a stone pillar not much taller than it is wide.
  { kind: 'stone', path: [{ x: 38, z: -6 }], height: 2.2, thickness: 1.4 },
  // A works chimney.
  { kind: 'brick', path: [{ x: -40, z: -40 }], height: 14, thickness: 2 },
  { kind: 'railing', path: [{ x: -30, z: 10 }, { x: -30, z: -30 }], height: 1.1, openings: [{ from: 15, to: 18.5 }] },
  { kind: 'post', path: [{ x: -26, z: -5 }], height: 4.4 },
  { kind: 'post', path: [{ x: -26, z: -15 }], height: 3.6, thickness: 0.18 },
];

describe('wall geometry', () => {
  it('stays inside its boxes on rolling ground, every kind and opening', () => {
    const boxes = cutWalls(DEFS, slope);
    const build = buildWalls(boxes, { heightAt: slope });
    expect(build.solid.index.length).toBeGreaterThan(0);
    expect(build.stones.length).toBe(2);
    expect(build.heap.count).toBe(1);
    expect(build.lamps.length / 3).toBe(2);
    check(boxes, build);
    // Every box draws something (a standing stone or a cairn is drawn by its own mesh).
    const drawn = new Set(build.solid.owner);
    for (const st of build.stones) drawn.add(st.box);
    for (const o of build.heap.owner) drawn.add(o);
    boxes.forEach((_, i) => expect(drawn.has(i)).toBe(true));
  });

  it('breaks only the free ends of a brick run, never an opening or a corner', () => {
    const boxes = cutWalls(DEFS, slope);
    const build = buildWalls(boxes, { heightAt: slope });
    const ends = build.ragged.map((r) => boxes[r.box]);
    // The ruin's two ends; the gateway's jambs and the window and doorway stay square.
    expect(ends.length).toBe(2);
    for (const b of ends) expect(b.kind).toBe('brick');
  });

  it('runs a dry-stone top down a slope as one line, with no steps where its boxes step', () => {
    const steep = (x: number, z: number) => 0.09 * x + 0.3 * Math.sin(z * 0.2);
    const boxes = cutWalls([{ kind: 'stone', path: [{ x: -30, z: 0 }, { x: 30, z: 2 }], height: 1.3 }], steep);
    const build = buildWalls(boxes, { heightAt: steep });
    const p = build.solid.position;
    // The body's top at a point along the run, as drawn by one box: its highest rubble there.
    const topAt = (box: number, x: number, z: number) => {
      let y = -Infinity;
      for (let i = 0; i < build.solid.owner.length; i++) {
        if (build.solid.owner[i] !== box || build.solid.mat[i] !== WALL_MAT.rubble) continue;
        if (Math.hypot(p[i * 3] - x, p[i * 3 + 2] - z) < 0.25) y = Math.max(y, p[i * 3 + 1]);
      }
      return y;
    };
    let steps = 0, joints = 0;
    for (let i = 1; i < boxes.length; i++) {
      const a = boxes[i - 1], b = boxes[i];
      if (Math.abs(b.y + b.top - (a.y + a.top)) < 0.05) continue;
      steps++;
      const ax = Math.sin(a.heading), az = -Math.cos(a.heading);
      const x = a.x + ax * a.halfLength, z = a.z + az * a.halfLength;
      expect(Math.abs(topAt(i - 1, x, z) - topAt(i, x, z))).toBeLessThan(0.01);
      joints++;
    }
    // The boxes do step: the line is drawn through real stairs.
    expect(steps).toBeGreaterThan(5);
    expect(joints).toBe(steps);
    check(boxes, build);
  });

  it('keeps the stress holes inside their boxes', () => {
    for (const theme of ['urban', 'highlands'] as const) {
      const world: HoleWorld = buildHoleWorld(stressCourse(theme), 1);
      expect(world.walls.length).toBeGreaterThan(0);
      const build = buildWalls(world.walls, { heightAt: world.heightAt });
      check(world.walls, build);
    }
    // Building two worlds is the slow part, not the check.
  }, 60_000);

  it('marks railing iron near-only and lantern glass as glass', () => {
    const boxes = cutWalls(DEFS, slope);
    const b = buildWalls(boxes, { heightAt: slope }).solid;
    let near = 0, glass = 0;
    for (let i = 0; i < b.mat.length; i++) {
      if (b.anchor[i * 4 + 3] > 0.5) {
        near++;
        expect(b.mat[i]).toBe(WALL_MAT.iron);
      }
      if (b.mat[i] === WALL_MAT.glass) glass++;
    }
    expect(near).toBeGreaterThan(0);
    expect(glass).toBeGreaterThan(0);
  });

  it('stands a hole of 400 boxes in a modest mesh', () => {
    const defs: WallDef[] = [];
    for (let k = 0; k < 10; k++) {
      defs.push({ kind: 'brick', path: [{ x: k * 12, z: 0 }, { x: k * 12, z: -30 }], height: 2, openings: [{ from: 10, to: 11.2, head: 2 }] });
      defs.push({ kind: 'stone', path: [{ x: k * 12 + 4, z: 0 }, { x: k * 12 + 4, z: -30 }], height: 1.2 });
      defs.push({ kind: 'railing', path: [{ x: k * 12 + 8, z: 0 }, { x: k * 12 + 8, z: -30 }], height: 1.1 });
      defs.push({ kind: 'post', path: [{ x: k * 12 + 10, z: 2 }], height: 4.4 });
    }
    const boxes = cutWalls(defs, slope);
    expect(boxes.length).toBeGreaterThanOrEqual(300);
    const build = buildWalls(boxes, { heightAt: slope });
    const tris = build.solid.index.length / 3;
    // Railing bars dominate; at about 300 triangles a metre of railing this stays under 0.5 M.
    expect(tris).toBeLessThan(500_000);
    check(boxes, build);
  });
});
