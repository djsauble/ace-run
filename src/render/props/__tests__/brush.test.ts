import { describe, expect, it } from 'vitest';
import { createRng } from '../../../core/rng';
import { growBrush } from '../skeleton';

describe('wild brush', () => {
  const spec = { canes: [8, 12] as [number, number], cards: 200, cardSize: 0.4, arch: 0.6, stemRadius: 0.03 };

  it('grows canes across the ground and leaf from the ground up, inside its dome', () => {
    for (const seed of [1, 2, 3, 4]) {
      const sk = growBrush(createRng(seed), spec);
      const canes = sk.branches.filter((b) => b.level === 1);
      expect(canes.length).toBeGreaterThanOrEqual(8);
      expect(canes.length).toBeLessThanOrEqual(12);
      // Exactly one stub stands in for the trunk, on the axis.
      const trunk = sk.branches.filter((b) => b.level === 0);
      expect(trunk.length).toBe(1);
      expect(Math.hypot(trunk[0].c[0], trunk[0].c[2])).toBe(0);
      // Roots are spread out, not one stem.
      const roots = canes.map((b) => Math.hypot(b.c[0], b.c[2]));
      expect(Math.max(...roots)).toBeGreaterThan(0.2);
      expect(sk.leafCount).toBe(spec.cards);
      let low = 0;
      for (let i = 0; i < sk.leafCount; i++) {
        const x = sk.leaves[i * 8], y = sk.leaves[i * 8 + 1], z = sk.leaves[i * 8 + 2];
        expect(y).toBeGreaterThan(0.019);
        expect(y).toBeLessThan(1.15);
        expect(Math.hypot(x, z)).toBeLessThan(1.6);
        if (y < 0.25) low++;
        const q = Math.hypot(sk.leaves[i * 8 + 3], sk.leaves[i * 8 + 4], sk.leaves[i * 8 + 5], sk.leaves[i * 8 + 6]);
        expect(q).toBeCloseTo(1, 5);
      }
      // No bare legs: a good share of the leaf is in the bottom quarter.
      expect(low / sk.leafCount).toBeGreaterThan(0.15);
    }
  });

  it('is the same plant for the same seed', () => {
    const a = growBrush(createRng(9), spec);
    const b = growBrush(createRng(9), spec);
    expect(Array.from(a.leaves)).toEqual(Array.from(b.leaves));
  });
});
