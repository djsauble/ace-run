import { describe, expect, it } from 'vitest';
import { createRng, hashSeed } from '../rng';

const draw = (seed: number, n = 50) => { const r = createRng(seed); return Array.from({ length: n }, () => r.next()); };

describe('rng', () => {
  it('is deterministic for a seed', () => {
    expect(draw(42)).toEqual(draw(42));
  });
  it('differs between nearby seeds', () => {
    expect(draw(1)).not.toEqual(draw(2));
    expect(draw(0)[0]).not.toBe(draw(1)[0]);
  });
  it('next stays in [0, 1) and looks uniform', () => {
    const r = createRng(7);
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      sum += v;
    }
    expect(Math.abs(sum / 20000 - 0.5)).toBeLessThan(0.01);
  });
  it('range and int stay in bounds', () => {
    const r = createRng(3);
    for (let i = 0; i < 2000; i++) {
      const a = r.range(-2, 5);
      expect(a).toBeGreaterThanOrEqual(-2);
      expect(a).toBeLessThan(5);
      const k = r.int(6);
      expect(Number.isInteger(k)).toBe(true);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(6);
    }
  });
  it('gauss has mean 0 and sd 1', () => {
    const r = createRng(11);
    let s = 0, s2 = 0;
    const n = 40000;
    for (let i = 0; i < n; i++) { const g = r.gauss(); s += g; s2 += g * g; }
    expect(Math.abs(s / n)).toBeLessThan(0.03);
    expect(Math.abs(Math.sqrt(s2 / n) - 1)).toBeLessThan(0.03);
  });
  it('fork is deterministic and independent of parent progress', () => {
    const a = createRng(99);
    const b = createRng(99);
    for (let i = 0; i < 17; i++) b.next();
    const fa = a.fork('wind');
    const fb = b.fork('wind');
    expect(fa.next()).toBe(fb.next());
  });
  it('forking does not disturb the parent', () => {
    const a = createRng(5);
    const b = createRng(5);
    a.fork('x').next();
    a.fork(3).next();
    expect(a.next()).toBe(b.next());
  });
  it('forks with different labels differ, and from the parent', () => {
    const r = createRng(5);
    const x = r.fork('x').next();
    expect(r.fork('y').next()).not.toBe(x);
    expect(r.fork(1).next()).not.toBe(r.fork('1').next());
    expect(createRng(5).next()).not.toBe(x);
  });
  it('hashSeed is stable and order-sensitive', () => {
    expect(hashSeed('cedar', 3)).toBe(hashSeed('cedar', 3));
    expect(hashSeed('cedar', 3)).not.toBe(hashSeed(3, 'cedar'));
    expect(hashSeed('ab', 'c')).not.toBe(hashSeed('a', 'bc'));
    expect(Number.isInteger(hashSeed('x'))).toBe(true);
    expect(hashSeed('x')).toBeGreaterThanOrEqual(0);
  });
});
