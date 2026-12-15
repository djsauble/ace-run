/**
 * The hole map drawn over a ground raster made ahead, a few rows at a time (holeMapGroundSteps) or
 * by the preview worker (holeMapGround), must draw exactly what drawHoleMap draws on its own.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { courseById } from '../../courses';
import { SIGN_H, SIGN_MAP, SIGN_W } from '../../render/props/signMap';
import { drawHoleMap, giveHoleMapGround, hasHoleMapGround, holeMapGround, holeMapGroundSteps, type HoleMapOptions } from '../holemap';
import { buildUncached } from '../world';

const hash = (a: Uint8ClampedArray) => createHash('sha256').update(a).digest('hex').slice(0, 16);

/** A 2D context double that records every call and property set, with its arguments. */
function recorder(width: number, height: number) {
  const log: string[] = [];
  const fmt = (v: unknown): string => (v instanceof Uint8ClampedArray ? hash(v) : v && typeof v === 'object' ? ('data' in v ? `img:${hash((v as { data: Uint8ClampedArray }).data)}` : 'obj') : String(v));
  const target: Record<string, unknown> = {
    canvas: { width, height },
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: (s: string) => ({ width: s.length * 7 }),
  };
  const ctx = new Proxy(target, {
    get(t, k: string) {
      if (k === 'createImageData' || k === 'measureText' || k === 'canvas') return t[k];
      return (...args: unknown[]) => {
        log.push(`${k}(${args.map(fmt).join(',')})`);
      };
    },
    set(t, k: string, v) {
      log.push(`${k}=${fmt(v)}`);
      t[k] = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}

const HUD: HoleMapOptions = { width: 260, height: 340, padding: 12, units: 'ft', lies: [{ position: { x: 0, y: 0, z: 0 }, color: '#fff' }] };

describe('hole map over a raster made ahead', () => {
  for (const [id, hole] of [['cedar-hollow', 8], ['saltgrass-links', 12], ['foundry-park', 11]] as const) {
    it(`draws ${id} ${hole}'s tee sign the same in one go, in steps, and over the worker's ground`, () => {
      const course = courseById(id);
      const once = recorder(SIGN_W, SIGN_H);
      const w1 = buildUncached(course, hole);
      drawHoleMap(once.ctx, w1, SIGN_MAP);

      const stepped = recorder(SIGN_W, SIGN_H);
      const w2 = buildUncached(course, hole);
      const steps = holeMapGroundSteps(w2, SIGN_MAP, SIGN_W, SIGN_H);
      let n = 0;
      let r = steps.next();
      while (!r.done) {
        n++;
        r = steps.next();
      }
      expect(n).toBeGreaterThan(10);
      giveHoleMapGround(w2, r.value);
      expect(hasHoleMapGround(w2, SIGN_MAP, SIGN_W, SIGN_H)).toBe(true);
      drawHoleMap(stepped.ctx, w2, SIGN_MAP);
      expect(hasHoleMapGround(w2, SIGN_MAP, SIGN_W, SIGN_H)).toBe(false);
      expect(stepped.log).toEqual(once.log);

      // The worker builds its own world and sends the raster through postMessage.
      const given = recorder(SIGN_W, SIGN_H);
      const w3 = buildUncached(course, hole);
      giveHoleMapGround(w3, structuredClone(holeMapGround(buildUncached(course, hole), SIGN_MAP, SIGN_W, SIGN_H)));
      drawHoleMap(given.ctx, w3, SIGN_MAP);
      expect(given.log).toEqual(once.log);

      // A HUD map drawn after it (another framing) finds the same hillshade either way.
      const hud1 = recorder(300, 400);
      drawHoleMap(hud1.ctx, w1, HUD);
      for (const w of [w2, w3]) {
        const hud = recorder(300, 400);
        drawHoleMap(hud.ctx, w, HUD);
        expect(hud.log).toEqual(hud1.log);
      }
    }, 120_000);
  }

  it('ignores a raster made for another framing', () => {
    const course = courseById('copper-mesa');
    const a = recorder(SIGN_W, SIGN_H);
    drawHoleMap(a.ctx, buildUncached(course, 17), SIGN_MAP);
    const b = recorder(SIGN_W, SIGN_H);
    const w = buildUncached(course, 17);
    giveHoleMapGround(w, holeMapGround(buildUncached(course, 17), { ...SIGN_MAP, width: 300 }, SIGN_W, SIGN_H));
    drawHoleMap(b.ctx, w, SIGN_MAP);
    expect(b.log).toEqual(a.log);
  }, 120_000);
});
