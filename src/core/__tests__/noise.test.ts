import { describe, expect, it } from 'vitest';
import { createNoise2D, fbm2D } from '../noise';

describe('noise', () => {
  it('stays in -1..1 and uses most of the range', () => {
    const n = createNoise2D(1);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 200; i++) for (let j = 0; j < 200; j++) {
      const v = n(i * 0.173 - 13, j * 0.191 + 7);
      expect(Number.isFinite(v)).toBe(true);
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    expect(lo).toBeGreaterThanOrEqual(-1);
    expect(hi).toBeLessThanOrEqual(1);
    expect(lo).toBeLessThan(-0.6);
    expect(hi).toBeGreaterThan(0.6);
  });
  it('is deterministic and seed-dependent', () => {
    expect(createNoise2D(4)(3.3, 1.7)).toBe(createNoise2D(4)(3.3, 1.7));
    expect(createNoise2D(4)(3.3, 1.7)).not.toBe(createNoise2D(5)(3.3, 1.7));
  });
  it('is smooth', () => {
    const n = createNoise2D(2);
    for (let i = 0; i < 100; i++) {
      const x = i * 0.37;
      expect(Math.abs(n(x, 1) - n(x + 0.001, 1))).toBeLessThan(0.02);
    }
  });
  it('fbm stays in -1..1', () => {
    const n = createNoise2D(8);
    for (let i = 0; i < 2000; i++) {
      const v = fbm2D(n, i * 0.05, i * 0.031, 5, 2, 0.5);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
