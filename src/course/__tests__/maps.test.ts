import { describe, expect, it } from 'vitest';
import type { SpeciesId, WallDef } from '../../core/types';
import { makeTestWorld } from '../../testing/worlds';
import { buildHoleWorld, drawHoleMap, drawReliefMap, holeMapFrame, SPECIES, STRESS_COURSE } from '../index';
import { isMarshHazard, marshMarks } from '../holemap';
import { STRESS_URBAN } from './groups';

/** A 2D context double: records calls, supports the few methods that return values. */
function fakeContext(width: number, height: number) {
  const calls: string[] = [];
  const target = {
    canvas: { width, height },
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img: { data: Uint8ClampedArray }) => { calls.push('putImageData'); last = img; },
  } as Record<string, unknown>;
  let last: { data: Uint8ClampedArray } | null = null;
  const ctx = new Proxy(target, {
    get(t, k: string) {
      if (k in t) return t[k];
      return (..._args: unknown[]) => { calls.push(k); };
    },
    set(t, k: string, v) { t[k] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, image: () => last };
}

describe('hole map', () => {
  const world = buildHoleWorld(STRESS_COURSE, 1);
  it('turns the hole so the tee is at the bottom and the basket at the top', () => {
    const f = holeMapFrame(world, { width: 300, height: 400 }, 300, 400);
    const tee = f.toScreen(world.tees.pro.x, world.tees.pro.z);
    const basket = f.toScreen(world.basket.x, world.basket.z);
    expect(basket.y).toBeLessThan(tee.y - 200);
    expect(Math.abs(basket.x - tee.x)).toBeLessThan(40);
    for (const p of [tee, basket]) {
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(300);
      expect(p.y).toBeGreaterThan(0);
      expect(p.y).toBeLessThan(400);
    }
    const back = f.toWorld(basket.x, basket.y);
    expect(back.x).toBeCloseTo(world.basket.x, 6);
    expect(back.z).toBeCloseTo(world.basket.z, 6);
  });
  it('keeps north up when asked', () => {
    const f = holeMapFrame(world, { width: 300, height: 300, teeUp: false }, 300, 300);
    expect(f.rot).toBe(0);
    const a = f.toScreen(0, 0);
    const b = f.toScreen(0, -10);
    expect(b.y).toBeLessThan(a.y);
  });
  it('draws at HUD and authoring sizes with any 2D context', () => {
    for (const size of [200, 900]) {
      const { ctx, calls, image } = fakeContext(size, size);
      drawHoleMap(ctx, world, {
        width: size, height: size, units: 'ft', tee: 'am',
        lies: [{ position: world.path[40], color: '#F2A541' }],
        aim: { from: world.tees.am, heading: world.tees.am.heading, landing: world.path[60] },
      });
      expect(calls).toContain('putImageData');
      expect(calls).toContain('arc');
      expect(calls).toContain('fillText');
      // The ground fills the canvas.
      const data = image()!.data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] === 255) opaque++;
      expect(opaque).toBe(size * size);
    }
  });
  it('draws vector layers even without createImageData', () => {
    const calls: string[] = [];
    const ctx = new Proxy({ canvas: { width: 120, height: 120 }, createImageData: undefined } as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : () => { calls.push(k); }),
      set: (t, k: string, v) => { t[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    drawHoleMap(ctx, world, {});
    expect(calls).toContain('arc');
  });
  it('draws worlds that did not come from buildHoleWorld', () => {
    const tw = makeTestWorld({ pond: { minX: -10, maxX: 10, minZ: -60, maxZ: -40, level: -0.2 }, trees: [{ x: 15, z: -30 }], ob: [{ minX: 20, maxX: 40, minZ: -80, maxZ: -20 }] });
    const { ctx, calls } = fakeContext(240, 240);
    drawHoleMap(ctx, tw, { width: 240, height: 240 });
    expect(calls).toContain('putImageData');
    drawReliefMap(fakeContext(200, 200).ctx, tw, {});
  });
  it('draws a relief map and reports its contour interval', () => {
    const { ctx, calls } = fakeContext(300, 300);
    const info = drawReliefMap(ctx, world, { width: 300, height: 300, mode: 'relief' });
    expect(info.max).toBeGreaterThan(info.min);
    expect(info.interval).toBeGreaterThan(0);
    expect(calls).toContain('putImageData');
    const slope = drawReliefMap(fakeContext(200, 200).ctx, world, { mode: 'slope' });
    expect(slope.interval).toBeGreaterThan(0);
  });
  it('draws a marsh hazard as marsh: the symbol inside its outline, other hazards hatched', () => {
    const marsh = world.obRegions.find((o) => o.kind === 'hazard')!;
    expect(isMarshHazard(marsh)).toBe(true);
    expect(isMarshHazard({ kind: 'hazard', label: 'Arroyo', polygon: [] })).toBe(false);
    expect(isMarshHazard({ kind: 'ob', label: 'Marsh', polygon: [] })).toBe(false);
    for (const size of [200, 900]) {
      const f = holeMapFrame(world, { width: size, height: size }, size, size);
      const poly = marsh.polygon.map((p) => f.toScreen(p.x, p.z));
      const gap = Math.max(5, 6.5 * Math.max(0.75, Math.min(2.2, size / 320)));
      const marks = marshMarks(poly, gap);
      expect(marks.length).toBeGreaterThan(0);
      const inside = (x: number, y: number) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          if (poly[i].y > y !== poly[j].y > y && x < ((poly[j].x - poly[i].x) * (y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
        }
        return c;
      };
      for (const m of marks) expect(inside(m.x - gap * 0.55, m.y) && inside(m.x + gap * 0.55, m.y)).toBe(true);
    }
    expect(marshMarks([], 6)).toEqual([]);
  });
});

/** A 2D context that keeps what was stroked and filled, with the style it was drawn in. */
function penContext(width: number, height: number) {
  const strokes: { style: string; segs: [number, number, number, number][] }[] = [];
  const fills: { style: string; shape: 'rect' | 'arc'; x: number; y: number }[] = [];
  let segs: [number, number, number, number][] = [];
  let shapes: { shape: 'rect' | 'arc'; x: number; y: number }[] = [];
  let at = [0, 0];
  const t: Record<string, unknown> = {
    canvas: { width, height },
    // No raster: only the vector layers are of interest here.
    createImageData: undefined,
    beginPath: () => { segs = []; shapes = []; },
    moveTo: (x: number, y: number) => { at = [x, y]; },
    lineTo: (x: number, y: number) => { segs.push([at[0], at[1], x, y]); at = [x, y]; },
    rect: (x: number, y: number, w: number, h: number) => { shapes.push({ shape: 'rect', x: x + w / 2, y: y + h / 2 }); },
    arc: (x: number, y: number) => { shapes.push({ shape: 'arc', x, y }); },
    stroke: () => { strokes.push({ style: String(t.strokeStyle), segs: segs.slice() }); },
    fill: () => { for (const sh of shapes) fills.push({ style: String(t.fillStyle), ...sh }); },
  };
  const ctx = new Proxy(t, {
    get: (o, k: string) => (k in o ? o[k] : () => undefined),
    set: (o, k: string, v) => { o[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, strokes, fills };
}

describe('walls on the map', () => {
  const near = (segs: [number, number, number, number][], x: number, y: number, tol: number) => segs.some(([ax, ay, bx, by]) => {
    const ex = bx - ax, ey = by - ay;
    const l2 = ex * ex + ey * ey;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2)) : 0;
    return Math.hypot(x - (ax + ex * u), y - (ay + ey * u)) <= tol;
  });
  it('draws runs as dark lines with their openings left as gaps, posts as dots, standing stones as squares', () => {
    const w = buildHoleWorld(STRESS_URBAN, 1);
    const defs = STRESS_URBAN.holes[0].walls!;
    const size = 900;
    const { ctx, strokes, fills } = penContext(size, size);
    drawHoleMap(ctx, w, { width: size, height: size });
    const f = holeMapFrame(w, { width: size, height: size }, size, size);
    const ink: Record<string, string> = { brick: '#5B3328', stone: '#46433F', railing: '#222426', post: '#222426' };
    const lines = (kind: keyof typeof ink) => strokes.filter((k) => k.style === ink[kind]).flatMap((k) => k.segs);
    const pointAt = (d: WallDef, s: number) => {
      let left = s;
      for (let i = 1; i < d.path.length; i++) {
        const a = d.path[i - 1], b = d.path[i];
        const l = Math.hypot(b.x - a.x, b.z - a.z);
        if (left <= l) return f.toScreen(a.x + ((b.x - a.x) * left) / l, a.z + ((b.z - a.z) * left) / l);
        left -= l;
      }
      throw new Error('past the end');
    };
    // The brick ruin: solid between its openings, a gap at each of them, sill and lintel or not.
    const brick = defs.find((d) => d.kind === 'brick')!;
    for (const s of [3, 16, 37.5, 50]) expect(near(lines('brick'), pointAt(brick, s).x, pointAt(brick, s).y, 0.6), `solid at ${s} m`).toBe(true);
    for (const o of brick.openings!) {
      const m = pointAt(brick, (o.from + o.to) / 2);
      expect(near(lines('brick'), m.x, m.y, 0.6), `gap at ${o.from}–${o.to} m`).toBe(false);
    }
    // The dry-stone wall's gap, and the railing.
    const stone = defs.find((d) => d.kind === 'stone' && d.path.length > 1)!;
    const g = pointAt(stone, 40.5);
    expect(near(lines('stone'), g.x, g.y, 0.6)).toBe(false);
    expect(near(lines('stone'), pointAt(stone, 20).x, pointAt(stone, 20).y, 0.6)).toBe(true);
    const rail = defs.find((d) => d.kind === 'railing')!;
    expect(near(lines('railing'), pointAt(rail, 50).x, pointAt(rail, 50).y, 0.6)).toBe(true);
    // Lamp posts are dots and the standing stone a square, each where it stands.
    for (const d of defs.filter((k) => k.path.length === 1)) {
      const p = f.toScreen(d.path[0].x, d.path[0].z);
      const shape = d.kind === 'post' ? 'arc' : 'rect';
      expect(fills.some((k) => k.shape === shape && k.style === ink[d.kind] && Math.hypot(k.x - p.x, k.y - p.y) < 0.01), `${d.kind} at (${d.path[0].x}, ${d.path[0].z})`).toBe(true);
    }
  });
  it('draws walls on a test world, and none on a hole without them', () => {
    const tw = makeTestWorld({ walls: [{ kind: 'brick', path: [{ x: -10, z: -50 }, { x: 10, z: -50 }], height: 2 }] });
    const pen = penContext(300, 300);
    drawHoleMap(pen.ctx, tw, { width: 300, height: 300 });
    expect(pen.strokes.some((k) => k.style === '#5B3328')).toBe(true);
    const bare = penContext(300, 300);
    drawHoleMap(bare.ctx, buildHoleWorld(STRESS_COURSE, 1), { width: 300, height: 300 });
    expect(bare.strokes.some((k) => ['#5B3328', '#46433F', '#222426'].includes(k.style))).toBe(false);
  });
  it('a hazard labelled as a bog is drawn as marsh', () => {
    for (const label of ['Bog', 'Peat bog', 'Peatbog', 'The Bogs', 'Moss and mire']) expect(isMarshHazard({ kind: 'hazard', label, polygon: [] }), label).toBe(true);
    for (const label of ['Boggart Rock', 'Heather', 'Burn']) expect(isMarshHazard({ kind: 'hazard', label, polygon: [] }), label).toBe(false);
    const w = buildHoleWorld(STRESS_URBAN, 1);
    expect(w.obRegions.some((o) => o.label === 'Bog' && isMarshHazard(o))).toBe(true);
  });
});

describe('the bounds on the map', () => {
  const VEIL = 'rgba(52, 50, 49, 0.55)';
  const near = (segs: [number, number, number, number][], x: number, y: number, tol: number) => segs.some(([ax, ay, bx, by]) => {
    const ex = bx - ax, ey = by - ay;
    const l2 = ex * ex + ey * ey;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2)) : 0;
    return Math.hypot(x - (ax + ex * u), y - (ay + ey * u)) <= tol;
  });
  it('fences dry ground but leaves the edge out where water runs on past it', () => {
    const b = makeTestWorld().bounds;
    const zm = (b.minZ + b.maxZ) / 2;
    // A pond across the left edge, as the sea or a creek runs on past the bounds.
    const wet = makeTestWorld({ pond: { minX: b.minX - 20, maxX: b.minX + 20, minZ: zm - 15, maxZ: zm + 15, level: -0.2 } });
    const size = 600;
    const f = holeMapFrame(wet, { width: size, height: size, fit: 'bounds' }, size, size);
    const pen = penContext(size, size);
    drawHoleMap(pen.ctx, wet, { width: size, height: size, fit: 'bounds' });
    const veil = pen.strokes.filter((k) => k.style === VEIL).flatMap((k) => k.segs);
    const at = (x: number, z: number) => f.toScreen(x, z);
    expect(near(veil, at(b.minX, zm).x, at(b.minX, zm).y, 1)).toBe(false);
    expect(near(veil, at(b.minX, zm + 30).x, at(b.minX, zm + 30).y, 1)).toBe(true);
    expect(near(veil, at(b.maxX, zm).x, at(b.maxX, zm).y, 1)).toBe(true);
    expect(near(veil, at((b.minX + b.maxX) / 2, b.minZ).x, at((b.minX + b.maxX) / 2, b.minZ).y, 1)).toBe(true);
    // Dry all round: the whole rectangle (the pen double skips closePath, so test the edges it draws).
    const dry = makeTestWorld();
    const pd = penContext(size, size);
    drawHoleMap(pd.ctx, dry, { width: size, height: size, fit: 'bounds' });
    const fd = holeMapFrame(dry, { width: size, height: size, fit: 'bounds' }, size, size);
    const dv = pd.strokes.filter((k) => k.style === VEIL).flatMap((k) => k.segs);
    expect(near(dv, fd.toScreen(b.maxX, zm).x, fd.toScreen(b.maxX, zm).y, 1)).toBe(true);
    expect(near(dv, fd.toScreen(b.maxX, b.minZ + 1).x, fd.toScreen(b.maxX, b.minZ + 1).y, 1)).toBe(true);
  });
  it('carries the ground on past the bounds instead of a flat fill', () => {
    const world = buildHoleWorld(STRESS_COURSE, 1);
    const size = 400;
    const { ctx, image } = fakeContext(size, size);
    // North up and framed to the whole world plus margin, so there is ground past the bounds.
    drawHoleMap(ctx, world, { width: size, height: size, teeUp: false, fit: 'bounds', padding: 60 });
    const f = holeMapFrame(world, { width: size, height: size, teeUp: false, fit: 'bounds', padding: 60 }, size, size);
    const data = image()!.data;
    const b = world.bounds;
    const lum = (x: number, z: number) => {
      const p = f.toScreen(x, z);
      const o = (Math.round(p.y) * size + Math.round(p.x)) * 4;
      return data[o] + data[o + 1] + data[o + 2];
    };
    // Outside the left edge, down its length: not one flat value.
    const vals = new Set<number>();
    for (let z = b.minZ + 10; z < b.maxZ - 10; z += 7) {
      const x = b.minX - 25;
      if (world.waterLevelAt(x, z) > -Infinity) continue;
      vals.add(lum(x, z));
    }
    expect(vals.size).toBeGreaterThan(3);
  });
});

describe('species', () => {
  it('has all sixteen with real-world sizes', () => {
    const ids: SpeciesId[] = ['fir', 'cedar', 'maple', 'alder', 'pine', 'oak', 'cottonwood', 'juniper', 'pinyon', 'birch', 'garry', 'snag', 'shrub', 'sage', 'bramble', 'thicket'];
    expect(Object.keys(SPECIES).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const s = SPECIES[id];
      expect(s.id).toBe(id);
      for (const r of [s.height, s.trunkRadius, s.canopyRadius, s.canopyBottom]) expect(r[0]).toBeLessThanOrEqual(r[1]);
      expect(s.branchiness).toBeGreaterThanOrEqual(0);
      expect(s.branchiness).toBeLessThanOrEqual(1);
    }
    expect(SPECIES.fir.height).toEqual([30, 45]);
    expect(SPECIES.juniper.height[0]).toBeGreaterThanOrEqual(3);
    expect(SPECIES.juniper.height[1]).toBeLessThanOrEqual(6);
    expect(SPECIES.sage.height[1]).toBeLessThanOrEqual(1.2);
    expect(SPECIES.snag.canopyRadius).toEqual([0, 0]);
    expect(SPECIES.cedar.trunkRadius[1]).toBeGreaterThan(SPECIES.alder.trunkRadius[1]);
  });
});
