import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { creekJoins } from '../water';

describe('creek reaches', () => {
  it('meet without a ledge: each shared cross-section takes the lower reach level', () => {
    const w = buildHoleWorld(courseById('cedar-hollow'), 17);
    const creeks = w.water.filter((b) => b.kind === 'creek');
    expect(creeks.length).toBeGreaterThan(2);
    const joins = creekJoins(w.water);
    expect(joins.size).toBeGreaterThan(0);
    const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
    let lowered = 0;
    for (const [k, level] of joins) {
      const owners = creeks.filter((b) => b.polygon.some((p) => key(p.x, p.z) === k));
      // Only vertices two reaches share, and never above either of them.
      expect(owners.length).toBeGreaterThanOrEqual(2);
      expect(level).toBe(Math.min(...owners.map((b) => b.level)));
      if (owners.some((b) => b.level > level)) lowered++;
    }
    expect(lowered).toBeGreaterThan(0);
  });

  it('leaves ponds and the sea alone', () => {
    const w = buildHoleWorld(courseById('cedar-hollow'), 16);
    expect(w.water.some((b) => b.kind === 'pond')).toBe(true);
    expect(creekJoins(w.water).size).toBe(0);
  });
});
