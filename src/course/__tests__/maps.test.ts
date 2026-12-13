import { describe, expect, it } from 'vitest';
import type { SpeciesId } from '../../core/types';
import { makeTestWorld } from '../../testing/worlds';
import { buildHoleWorld, drawHoleMap, drawReliefMap, holeMapFrame, SPECIES, STRESS_COURSE } from '../index';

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
});

describe('species', () => {
  it('has all twelve with real-world sizes', () => {
    const ids: SpeciesId[] = ['fir', 'cedar', 'maple', 'alder', 'pine', 'oak', 'cottonwood', 'juniper', 'pinyon', 'snag', 'shrub', 'sage'];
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
