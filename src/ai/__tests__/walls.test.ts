import { describe, expect, it } from 'vitest';
import { dirToHeading, dist2D } from '../../core/math';
import type { CaddieContext, GolferDef, HoleWorld, WallDef } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { makeLie } from '../../game';
import { predictFlightDetailed } from '../../physics/predict';
import { STILL_AIR } from '../../physics/wind';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { planShot } from '../caddie';
import { fieldInfo, lineBlock, wallFootLoss, wallLook } from '../field';
import { type LineStop, lineModel, walkLine, wallChance } from '../lines';
import { wallOpenings } from '../openings';
import { type Probe, startOpen } from '../probe';
import { wallPlay } from '../wallPlay';
import { clipBox, passBox } from '../walls';

const bo = golferById('bo');

function ctxFor(world: HoleWorld, x: number, z: number, onTee = false, golfer: GolferDef = bo): CaddieContext {
  const lie = makeLie(world, x, z, onTee, golfer);
  return { world, wind: STILL_AIR, golfer, bag: golfer.bag.map((id) => discById(id)), lie, difficulty: DIFFICULTIES.amateur };
}

/** A wall straight across the line from the tee to a basket 90 m out, `at` meters from the tee. */
function across(at: number, height: number, extra: Partial<WallDef> = {}, halfLen = 40): WallDef {
  return { kind: 'brick', path: [{ x: -halfLen, z: -at }, { x: halfLen, z: -at }], height, ...extra };
}

const world = (walls: WallDef[], basketZ = -90) => makeTestWorld({ basket: { x: 0, z: basketZ }, walls, size: { minX: -80, maxX: 80, minZ: -140, maxZ: 30 } });

/** Whether the perfect throw the caddie plans meets any wall, in the air or after landing. */
function meetsWall(ctx: CaddieContext): { wall: boolean; note: string } {
  const p = planShot(ctx);
  const disc = ctx.bag.find((d) => d.id === p.setup.discId)!;
  const { result } = predictFlightDetailed(ctx.world, ctx.wind, ctx.golfer, disc, p.setup, p.power, ctx.lie);
  return { wall: result.events.some((e) => e.type === 'wall'), note: p.note };
}

describe('wall geometry', () => {
  const w = world([across(40, 2)]);
  const box = w.walls.find((b) => Math.abs(b.x) < 2)!;

  it('finds where a line runs over a box and how close it passes one it misses', () => {
    const clip = { s0: 0, s1: 0 };
    expect(clipBox(box, box.x, 0, 0, -1, 90, 0, clip)).toBe(true);
    expect(clip.s0).toBeCloseTo(40 - box.halfThickness, 5);
    expect(clip.s1).toBeCloseTo(40 + box.halfThickness, 5);
    // Parallel to the wall and 3 m short of it: no crossing, 3 m of room less the half-thickness.
    expect(clipBox(box, -20, -37, 1, 0, 40, 0, clip)).toBe(false);
    const pass = passBox(box, -20, -37, 1, 0, 40, { gap: 0, a: 0, side: 0 });
    expect(pass.gap).toBeCloseTo(3 - box.halfThickness, 5);
  });
});

describe('lineBlock with walls', () => {
  const look = (w: HoleWorld, x: number, z: number) => lineBlock(fieldInfo(w), x, w.heightAt(x, z), z, w.basket.x, w.basket.y, w.basket.z);

  it('passes over a low wall and is stopped by a tall one', () => {
    expect(look(world([across(40, 1.2)]), 0, 0)).toBeLessThan(TUNING.caddie.canopyClear);
    expect(look(world([across(40, 20)]), 0, 0)).toBe(1);
  });

  it('clears a wall only a lofted throw goes over, and from far enough back', () => {
    // A 6 m wall 15 m short of the basket: over it on a lofted throw from 60 m, not from 25 m.
    const w = world([across(45, 6)], -60);
    const info = fieldInfo(w);
    const from = (z: number) => wallLook(info, 0, w.heightAt(0, z), z, w.basket.x, w.basket.y, w.basket.z);
    expect(from(0)).toBe(1);
    expect(from(-35)).toBe(2);
    expect(wallLook(fieldInfo(world([across(45, 1)], -60)), 0, 0, 0, 0, 0, -60)).toBe(0);
  });

  it('passes under a lintel high enough, and not under a low one', () => {
    // A doorway 4 m wide in a 9 m wall, its lintel 5 m up, 10 m out on a 20 m line.
    const high = world([across(10, 9, { openings: [{ from: 38, to: 42, head: 5 }] })], -20);
    const low = world([across(10, 9, { openings: [{ from: 38, to: 42, head: 1.8 }] })], -20);
    expect(look(high, 0, 0)).toBeLessThan(TUNING.caddie.canopyClear);
    expect(look(low, 0, 0)).toBe(1);
  });

  it('goes through an opening wide enough and not through a slot', () => {
    const wide = world([across(40, 20, { openings: [{ from: 34, to: 46 }] })]);
    const slot = world([across(40, 20, { openings: [{ from: 39.4, to: 40.6 }] })]);
    expect(look(wide, 0, 0)).toBeLessThan(TUNING.caddie.canopyClear);
    expect(look(slot, 0, 0)).toBe(1);
  });

  it('leaves a wall the lie stands beside, and is stopped by one in front of it', () => {
    // The lie 0.3 m in front of a tall wall across the field 40 m out.
    const w = world([across(40, 20)]);
    const info = fieldInfo(w);
    const z = -40 + w.walls[0].halfThickness + 0.3;
    expect(wallLook(info, 0, w.heightAt(0, z), z, 0, w.heightAt(0, 0), 0)).toBe(0);
    expect(wallLook(info, 0, w.heightAt(0, z), z, 15, w.heightAt(15, z + 5), z + 5)).toBe(0);
    expect(wallLook(info, 0, w.heightAt(0, z), z, w.basket.x, w.basket.y, w.basket.z)).toBe(2);
  });

  it('prices the foot of a low wall across the way, and not a few meters back or beside a stone', () => {
    // A 1.3 m dyke 40 m out: from a meter in front of it no throw rises over it.
    const w = world([across(40, 1.3), { kind: 'stone', path: [{ x: 20, z: -60 }], height: 2.4, thickness: 0.9 }]);
    const info = fieldInfo(w);
    const face = -40 + w.walls[0].halfThickness;
    expect(wallFootLoss(info, 0, face + 1)).toBe(TUNING.caddie.wallFootLoss);
    expect(wallFootLoss(info, 0, face + 5)).toBe(0);
    // Behind a lone standing stone: round it, as round a trunk.
    expect(wallFootLoss(info, 20, -59)).toBe(0);
    expect(wallFootLoss(fieldInfo(world([])), 0, face + 1)).toBe(0);
  });

  it('goes round the end of a wall', () => {
    // The wall stops 6 m left of the line.
    const w = world([{ kind: 'brick', path: [{ x: -40, z: -40 }, { x: -6, z: -40 }], height: 20 }]);
    expect(look(w, 0, 0)).toBeLessThan(TUNING.caddie.canopyClear);
    expect(look(w, -20, 0)).toBe(1);
  });
});

describe('priced lines with walls', () => {
  const stops = (w: HoleWorld, heading = 0) => {
    const ctx = ctxFor(w, 0, 0);
    const out: LineStop[] = [];
    const open = walkLine(lineModel(ctx, fieldInfo(w)), heading, [20, 42, 56, 72, 90], out);
    return { open, out };
  };

  it('price a stop past a tall wall as a strike, and one past a low wall as nearly clear', () => {
    const tall = stops(world([across(30, 20)])).out;
    const low = stops(world([across(30, 1)])).out;
    // Past the tall wall a throw only gets as far as the wall.
    expect(tall.filter((s) => s.d > 30).every((s) => s.clear === 0)).toBe(true);
    const past = low.filter((s) => s.d > 40);
    expect(past.length).toBeGreaterThan(0);
    expect(past.every((s) => s.clear > 0.9)).toBe(true);
    // A stop just past a low wall: a throw that comes down there may clip it and drop at its foot,
    // so the stop is less clear, or no gain at all.
    const rightBehind = stops(world([across(37, 1)])).out.find((s) => s.d === 42);
    expect(rightBehind === undefined || rightBehind.clear < past[0].clear).toBe(true);
  });

  it('see a wall in the first meters of the throw', () => {
    expect(stops(world([across(5, 2.5)])).open).toBe(false);
    expect(stops(world([across(30, 2.5)])).open).toBe(true);
  });

  it("price an opening by the golfer's spread at that distance", () => {
    const ctxW = (w: HoleWorld) => lineModel(ctxFor(w, 0, 0), fieldInfo(w));
    const wide = world([across(30, 6, { openings: [{ from: 34, to: 46 }] })]);
    const narrow = world([across(30, 6, { openings: [{ from: 38.5, to: 41.5 }] })]);
    const t = TUNING.caddie;
    expect(wallChance(ctxW(wide), 0, 90)).toBeLessThan(t.wallBlockChance);
    expect(wallChance(ctxW(narrow), 0, 90)).toBeGreaterThan(t.wallBlockChance);
  });
});

describe('a clear start with walls', () => {
  const w = world([]);
  const path = (n: number, y: number) => {
    const pts = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pts[i * 3] = 0;
      pts[i * 3 + 1] = y;
      pts[i * 3 + 2] = -i * 1.25;
    }
    return pts;
  };
  const lie = { x: 0, y: 0, z: 0 };

  it('is not open through a wall in the first 8 m, and is over a low one with room', () => {
    const wallAt4 = world([across(4, 1.2)]);
    expect(startOpen(fieldInfo(w), lie, path(12, 1.5), 12)).toBe(true);
    expect(startOpen(fieldInfo(wallAt4), lie, path(12, 1.5), 12)).toBe(false);
    expect(startOpen(fieldInfo(wallAt4), lie, path(12, 2.5), 12)).toBe(true);
    // Past 8 m a wall is the rest of the throw's business.
    expect(startOpen(fieldInfo(world([across(10, 1.2)])), lie, path(12, 1.5), 12)).toBe(true);
  });

  it('counts a thin railing between two samples', () => {
    const rail = world([{ kind: 'railing', path: [{ x: -10, z: -3.1 }, { x: 10, z: -3.1 }], height: 1.1 }]);
    expect(startOpen(fieldInfo(rail), lie, path(12, 1.0), 12)).toBe(false);
  });
});

describe('the caddie and walls', () => {
  it('throws over a low wall, and says so', () => {
    const w = world([across(45, 1.2, {}, 60)]);
    const r = meetsWall(ctxFor(w, 0, 0, true));
    expect(r.wall).toBe(false);
    expect(r.note).toMatch(/Over the wall\./);
  }, 60_000);

  it('throws through a gate in a tall wall, and says so', () => {
    // The gate is close enough that no throw clears the wall there.
    const w = world([across(12, 8, { openings: [{ from: 56, to: 64 }] }, 60)], -50);
    const r = meetsWall(ctxFor(w, 0, 0, true));
    expect(r.wall).toBe(false);
    expect(r.note).toMatch(/Through the gate\./);
  }, 60_000);

  it('goes round the end of a tall wall in the way', () => {
    // The wall runs from far left to 8 m right of the line, 50 m out: the basket is 25 m behind it.
    const w = makeTestWorld({
      basket: { x: 0, z: -75 }, size: { minX: -80, maxX: 80, minZ: -130, maxZ: 30 },
      walls: [{ kind: 'brick', path: [{ x: -70, z: -50 }, { x: 8, z: -50 }], height: 6 }],
    });
    const ctx = ctxFor(w, 0, 0, true);
    const r = meetsWall(ctx);
    expect(r.wall).toBe(false);
    const p = planShot(ctx);
    // It plays past the right end, or lays up short with a look round it; never into the wall.
    const rest = p.prediction.rest;
    expect(rest.z > -49 || rest.x > 8).toBe(true);
  }, 60_000);

  it('never plans a throw into a wall right in front of a lie in the rough', () => {
    // 1 m behind a tall wall, the basket 30 m beyond it: the throw goes along it and round.
    const w = makeTestWorld({
      basket: { x: 0, z: -90 }, surface: 'rough', halfWidth: 4, size: { minX: -80, maxX: 80, minZ: -140, maxZ: 30 },
      walls: [{ kind: 'brick', path: [{ x: -30, z: -60 }, { x: 30, z: -60 }], height: 4 }],
    });
    const ctx = ctxFor(w, 2, -58.5);
    const p = planShot(ctx);
    expect(meetsWall(ctx).wall).toBe(false);
    expect(dist2D(p.prediction.rest.x, p.prediction.rest.z, 2, -58.5)).toBeGreaterThan(5);
  }, 60_000);

  it('lays up short of a wall no throw clears, and says why', () => {
    // A 20 m wall right across a wide-open field, 60 m out, with the basket 50 m past it.
    const w = makeTestWorld({
      basket: { x: 0, z: -110 }, size: { minX: -60, maxX: 60, minZ: -150, maxZ: 30 },
      walls: [{ kind: 'brick', path: [{ x: -60, z: -60 }, { x: 60, z: -60 }], height: 20 }],
    });
    const ctx = ctxFor(w, 0, 0, true);
    const p = planShot(ctx);
    expect(meetsWall(ctx).wall).toBe(false);
    expect(p.prediction.rest.z).toBeGreaterThan(-60);
    expect(p.note).toMatch(/Lay up short of the wall\./);
  }, 60_000);

  it('aims at the basket straight through a wide gateway it is lined up with', () => {
    const w = world([across(30, 4, { openings: [{ from: 32, to: 48 }] })], -60);
    const ctx = ctxFor(w, 0, 0, true);
    const p = planShot(ctx);
    expect(p.kind).toBe('basket');
    expect(meetsWall(ctx).wall).toBe(false);
    expect(Math.abs(dirToHeading(p.target.x, p.target.z))).toBeLessThan(0.05);
  }, 60_000);
});

describe('openings in a wall', () => {
  it('finds a gateway and a window toward the basket, and their width', () => {
    // An 18 m wall 10 m out, a 4 m gateway 6 m right of the line, a 3 m window 6 m left of it.
    const w = world([across(10, 18, { openings: [{ from: 44, to: 48 }, { from: 32.5, to: 35.5, sill: 1.2, head: 3.5 }] })], -30);
    const list = wallOpenings(w, { x: 0, y: 0, z: 0 }, w.basket, 30);
    expect(list.length).toBe(2);
    const at = list.map((o) => Math.tan(o.heading) * 10).sort((a, b) => a - b);
    expect(at[0]).toBeCloseTo(-6, 0);
    expect(at[1]).toBeCloseTo(6, 0);
    for (const o of list) {
      expect(o.at).toBeGreaterThan(9);
      // Seen at a slant, less the disc's rim each side.
      expect(o.width).toBeGreaterThan(1.5);
      expect(o.width).toBeLessThan(4.5);
    }
    // A wall with no gap is no opening.
    expect(wallOpenings(world([across(10, 18)], -30), { x: 0, y: 0, z: 0 }, w.basket, 30).length).toBe(0);
  });
});

describe('the note on a wall play', () => {
  /** A straight flight from (x0, z0) to (x1, z1), level at height y. */
  const flight = (x0: number, z0: number, x1: number, z1: number, y: number, wall = false): Probe => {
    const n = 40;
    const points = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      points[i * 3] = x0 + (x1 - x0) * u;
      points[i * 3 + 1] = y;
      points[i * 3 + 2] = z0 + (z1 - z0) * u;
    }
    return { points, count: n, rest: { x: x1, y: 0, z: z1 }, wall: wall ? { x: 0, y: y, z: -10 } : null, blocked: null } as unknown as Probe;
  };
  const lie = { x: 0, y: 0, z: 0 };

  it('says over, through the gate, or nothing when the flight meets the wall', () => {
    const low = world([across(10, 1.2)], -30);
    expect(wallPlay(fieldInfo(low), lie, flight(0, 0, 0, -30, 2.5), false)?.play).toBe('overWall');
    expect(wallPlay(fieldInfo(low), lie, flight(0, 0, 0, -30, 2.5, true), false)).toBeNull();
    const gate = world([across(10, 4, { openings: [{ from: 38, to: 42 }] })], -30);
    expect(wallPlay(fieldInfo(gate), lie, flight(0, 0, 0, -30, 1.5), false)?.play).toBe('gate');
  });

  it('calls two piers, or the ends of two walls, either side of the flight a gate, and a lane between two walls or two standing stones nothing', () => {
    const stones = [
      { kind: 'stone', path: [{ x: -2, z: -10 }], height: 2, thickness: 0.8 },
      { kind: 'stone', path: [{ x: 2, z: -10 }], height: 2, thickness: 0.8 },
    ] satisfies WallDef[];
    const piers = world([
      ...stones,
      { kind: 'railing', path: [{ x: -30, z: -10 }, { x: -2.6, z: -10 }], height: 1.1 },
      { kind: 'railing', path: [{ x: 2.6, z: -10 }, { x: 30, z: -10 }], height: 1.1 },
    ], -30);
    expect(wallPlay(fieldInfo(piers), lie, flight(0, 0, 0, -30, 1), false)?.play).toBe('gate');
    expect(wallPlay(fieldInfo(world(stones, -30)), lie, flight(0, 0, 0, -30, 1), false)).toBeNull();
    const twoRuns = world([
      { kind: 'brick', path: [{ x: -30, z: -10 }, { x: -2.5, z: -10 }], height: 3 },
      { kind: 'brick', path: [{ x: 2.5, z: -10 }, { x: 30, z: -10 }], height: 3 },
    ], -30);
    expect(wallPlay(fieldInfo(twoRuns), lie, flight(0, 0, 0, -30, 1), false)?.play).toBe('gate');
    const lane = world([
      { kind: 'brick', path: [{ x: -3, z: 10 }, { x: -3, z: -45 }], height: 3 },
      { kind: 'brick', path: [{ x: 3, z: 10 }, { x: 3, z: -45 }], height: 3 },
    ], -30);
    expect(wallPlay(fieldInfo(lane), lie, flight(0, 0, 0, -30, 1), false)?.play).not.toBe('gate');
  });
});

describe('the caddie close to a wall', () => {
  it('throws through a window close in front, not into the wall beside it', () => {
    // 3 m in front of a 5 m wall; the basket 9 m behind it, the window 3 m right of the line.
    const w = makeTestWorld({
      basket: { x: 0, z: -12 }, size: { minX: -40, maxX: 40, minZ: -60, maxZ: 30 },
      walls: [{ kind: 'brick', path: [{ x: -30, z: -3 }, { x: 30, z: -3 }], height: 5, openings: [{ from: 31.5, to: 35.5, sill: 1.5, head: 3.8 }] }],
    });
    for (const g of ['bo', 'priya', 'kofi']) {
      const ctx = ctxFor(w, 0, 0, false, golferById(g));
      const r = meetsWall(ctx);
      expect(r.wall).toBe(false);
      const p = planShot(ctx);
      expect(p.prediction.rest.z).toBeLessThan(-3.5);
    }
  }, 60_000);

  it('lays up far enough back to throw over the wall next time', () => {
    // A 4 m wall across the field 140 m out, the basket 20 m past it: out of reach from the tee.
    const w = makeTestWorld({
      basket: { x: 0, z: -160 }, size: { minX: -60, maxX: 60, minZ: -200, maxZ: 30 },
      walls: [{ kind: 'brick', path: [{ x: -60, z: -140 }, { x: 60, z: -140 }], height: 4 }],
    });
    const first = planShot(ctxFor(w, 0, 0, true));
    const r0 = first.prediction.rest;
    expect(r0.z).toBeGreaterThan(-140);
    const ctx = ctxFor(w, r0.x, r0.z);
    const r = meetsWall(ctx);
    expect(r.wall).toBe(false);
    expect(planShot(ctx).prediction.rest.z).toBeLessThan(-141);
  }, 60_000);
});

describe('a plan near walls', () => {
  // The look from a spot is cached per hole on first use. A plan must not depend on which spots
  // earlier plans (this turn's, another player's, an earlier round's) have already looked from.
  it('is the same planned fresh, planned again, and planned after another lie on the hole', () => {
    const key = (p: ReturnType<typeof planShot>) => ({ setup: p.setup, power: p.power, cost: p.cost, kind: p.kind });
    // A low wall 13.5 m short of the basket, thrown over from the tee.
    const fresh = key(planShot(ctxFor(world([across(76.5, 1.5)]), 0, 0, true)));
    const w = world([across(76.5, 1.5)]);
    planShot(ctxFor(w, 0, -15));
    const after = key(planShot(ctxFor(w, 0, 0, true)));
    const again = key(planShot(ctxFor(w, 0, 0, true)));
    expect(after).toEqual(fresh);
    expect(again).toEqual(fresh);
  }, 60_000);
});
