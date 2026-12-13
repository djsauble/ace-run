/**
 * Wind (DESIGN §5, §9, §18): rolled days and the field over a hole.
 */
import { describe, expect, it } from 'vitest';
import type { HoleWorld, Vec3, WindPresetId, WindState } from '../../core/types';
import { WIND_PRESETS } from '../../data/wind';
import { makeTestWorld } from '../../testing/worlds';
import { createWindField, rollWind, STILL_AIR, WIND_PARAMS } from '../wind';

const OPEN = makeTestWorld({ exposure: 1, size: 400, cell: 4 });
const FOREST = makeTestWorld({ exposure: 0.25, size: 400, cell: 4, theme: 'forest' });
const HILL = makeTestWorld({ exposure: 1, size: 400, cell: 4, slope: { heading: 0, grade: 0.2 } });

const out: Vec3 = { x: 0, y: 0, z: 0 };
const speedAt = (field: ReturnType<typeof createWindField>, x: number, y: number, z: number, t: number) => {
  field.sample(x, y, z, t, out);
  return Math.hypot(out.x, out.y, out.z);
};

/** Mean speed over a spread of places and times at a height above the ground. */
function meanSpeed(state: WindState, world: HoleWorld, height: number, seed = 1, scale = 1): number {
  const field = createWindField(state, world, seed, scale);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 20; j++) {
      const x = -150 + i * 15.7;
      const z = -150 + j * 14.3;
      for (let k = 0; k < 40; k++) {
        sum += speedAt(field, x, world.heightAt(x, z) + height, z, k * 7.3);
        n++;
      }
    }
  }
  return sum / n;
}

describe('rollWind', () => {
  it('rolls a speed inside the preset range, any direction, with the preset gust', () => {
    for (const id of Object.keys(WIND_PRESETS) as WindPresetId[]) {
      const p = WIND_PRESETS[id];
      let lo = Infinity, hi = -Infinity;
      const quadrants = new Set<number>();
      for (let s = 0; s < 200; s++) {
        const w = rollWind(id, s);
        expect(w.speed).toBeGreaterThanOrEqual(p.speed[0]);
        expect(w.speed).toBeLessThanOrEqual(p.speed[1]);
        expect(w.gust).toBe(p.gust);
        expect(w.heading).toBeGreaterThanOrEqual(-Math.PI);
        expect(w.heading).toBeLessThanOrEqual(Math.PI);
        lo = Math.min(lo, w.speed);
        hi = Math.max(hi, w.speed);
        quadrants.add(Math.floor(((w.heading + Math.PI) / (2 * Math.PI)) * 4));
      }
      expect(hi - lo).toBeGreaterThan((p.speed[1] - p.speed[0]) * 0.8);
      expect(quadrants.size).toBe(4);
    }
  });

  it('is deterministic per seed', () => {
    expect(rollWind('windy', 5)).toEqual(rollWind('windy', 5));
    expect(rollWind('windy', 5)).not.toEqual(rollWind('windy', 6));
  });
});

describe('createWindField', () => {
  const steady: WindState = { heading: 0.7, speed: 6, gust: 0 };
  const gusty: WindState = { heading: -2.1, speed: 6, gust: 0.9 };

  it('blows toward its heading', () => {
    const f = createWindField({ heading: Math.PI / 2, speed: 5, gust: 0 }, OPEN, 1);
    f.sample(0, 10, 0, 0, out);
    expect(out.x).toBeCloseTo(5, 6);
    expect(out.z).toBeCloseTo(0, 6);
    expect(out.y).toBe(0);
  });

  it('matches the state at 10 m over open ground, steady or gusty', () => {
    expect(meanSpeed(steady, OPEN, 10)).toBeCloseTo(6, 6);
    const m = meanSpeed(gusty, OPEN, 10);
    expect(Math.abs(m - 6) / 6).toBeLessThan(0.03);
    // Over sloped ground, height is measured from the ground.
    expect(meanSpeed(steady, HILL, 10)).toBeCloseTo(6, 6);
  });

  it('is slower near the ground', () => {
    const at10 = meanSpeed(steady, OPEN, 10);
    const at2 = meanSpeed(steady, OPEN, 2);
    const at1 = meanSpeed(steady, OPEN, 1);
    expect(at2).toBeLessThan(at10);
    expect(at1).toBeLessThan(at2);
    expect(at1 / at10).toBeCloseTo(Math.pow(0.1, WIND_PARAMS.alphaOpen), 6);
    // Never zero at the ground itself.
    expect(meanSpeed(steady, OPEN, 0)).toBeGreaterThan(0.5 * at10);
  });

  it('is slower in shelter', () => {
    for (const h of [1, 5, 10]) {
      const open = meanSpeed(steady, OPEN, h);
      const forest = meanSpeed(steady, FOREST, h);
      expect(forest, `at ${h} m`).toBeLessThan(open * 0.6);
      expect(forest, `at ${h} m`).toBeGreaterThan(open * 0.2);
    }
  });

  it('is deterministic per seed, and seeds differ', () => {
    const a = createWindField(gusty, OPEN, 3);
    const b = createWindField(gusty, OPEN, 3);
    const c = createWindField(gusty, OPEN, 4);
    const pa: number[] = [], pb: number[] = [], pc: number[] = [];
    for (let i = 0; i < 50; i++) {
      pa.push(speedAt(a, i * 3, 2, -i * 2, i * 0.2));
      pb.push(speedAt(b, i * 3, 2, -i * 2, i * 0.2));
      pc.push(speedAt(c, i * 3, 2, -i * 2, i * 0.2));
    }
    expect(pb).toEqual(pa);
    expect(pc).not.toEqual(pa);
  });

  it('gusts vary smoothly in time and space', () => {
    const f = createWindField(gusty, OPEN, 9);
    const v: Vec3 = { x: 0, y: 0, z: 0 };
    let lo = Infinity, hi = -Infinity, maxStep = 0, prev = -1;
    let dirLo = Infinity, dirHi = -Infinity;
    for (let i = 0; i < 5000; i++) {
      const t = i * 0.004;
      f.sample(10, 3, -20, t, v);
      const s = Math.hypot(v.x, v.z);
      if (prev >= 0) maxStep = Math.max(maxStep, Math.abs(s - prev));
      prev = s;
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
      const d = Math.atan2(v.x, -v.z);
      dirLo = Math.min(dirLo, d);
      dirHi = Math.max(dirHi, d);
    }
    // 20 s at one spot: real swings in speed and direction, no jumps between 4 ms samples.
    expect(hi - lo).toBeGreaterThan(1.5);
    expect(dirHi - dirLo).toBeGreaterThan(0.2);
    expect(maxStep).toBeLessThan(0.05);
    // Across the hole at one instant.
    let slo = Infinity, shi = -Infinity;
    for (let i = 0; i < 200; i++) {
      const s = speedAt(f, -100 + i, 3, 40, 0);
      slo = Math.min(slo, s);
      shi = Math.max(shi, s);
    }
    expect(shi - slo).toBeGreaterThan(1);
  });

  it('a steady wind does not gust', () => {
    const f = createWindField(steady, OPEN, 9);
    expect(speedAt(f, 0, 3, 0, 0)).toBe(speedAt(f, 50, 3, -80, 12.5));
  });

  it('scale multiplies everything, and the state reports the scaled speed', () => {
    expect(meanSpeed(gusty, OPEN, 3, 2, 0.6) / meanSpeed(gusty, OPEN, 3, 2, 1)).toBeCloseTo(0.6, 10);
    const f = createWindField(gusty, OPEN, 2, 0.6);
    expect(f.state.speed).toBeCloseTo(3.6, 10);
    expect(f.state.heading).toBe(gusty.heading);
    expect(meanSpeed(gusty, OPEN, 3, 2, 0)).toBe(0);
  });

  it('calm air is still', () => {
    const f = createWindField({ heading: 1, speed: 0, gust: 0.5 }, OPEN, 1);
    expect(speedAt(f, 1, 2, 3, 4)).toBe(0);
    expect(speedAt(STILL_AIR, 1, 2, 3, 4)).toBe(0);
  });

  it('samples cheaply into the given vector', () => {
    const f = createWindField(gusty, OPEN, 1);
    const v: Vec3 = { x: 0, y: 0, z: 0 };
    expect(f.sample(1, 2, 3, 4, v)).toBe(v);
    const n = 200000;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) f.sample(i * 0.01, 2, -i * 0.02, i * 0.004, v);
    const us = ((performance.now() - t0) / n) * 1000;
    // A drive samples about 2000 times; this keeps that well under a tenth of a millisecond.
    expect(us).toBeLessThan(1);
  });
});
