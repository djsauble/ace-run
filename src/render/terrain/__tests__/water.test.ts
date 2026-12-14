import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { meshHeightAt } from '../splat';
import { CREEK_FULL, creekJoins, creekRise } from '../water';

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

describe('a creek drawn fuller than it lies', () => {
  it('rises no higher than its banks and meets them, the same on both sides of a join', () => {
    const w = buildHoleWorld(courseById('cedar-hollow'), 17);
    const h = (x: number, z: number) => meshHeightAt(w, x, z);
    const joins = creekJoins(w.water);
    const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
    const at = new Map<string, string>();
    let lifted = 0;
    for (const b of w.water.filter((c) => c.kind === 'creek')) {
      const y = (i: number) => Math.min(b.level, joins.get(key(b.polygon[i].x, b.polygon[i].z)) ?? Infinity);
      const r = creekRise(b.polygon, y, h);
      expect(r).not.toBeNull();
      b.polygon.forEach((p, i) => {
        const top = y(i) + r!.lift[i];
        // Never above the bank's own height near the water's edge.
        expect(r!.lift[i]).toBeLessThanOrEqual(0.8 + 1e-9);
        expect(r!.lift[i]).toBeGreaterThanOrEqual(0);
        if (r!.lift[i] > 0.05) {
          lifted++;
          // The moved outline ends on ground at or over the raised surface: no floating edge.
          expect(h(r!.x[i], r!.z[i])).toBeGreaterThanOrEqual(top - 0.02);
          expect(r!.lift[i]).toBeLessThanOrEqual(CREEK_FULL * 2);
        }
        const k = key(p.x, p.z);
        const v = `${r!.x[i].toFixed(4)},${r!.z[i].toFixed(4)},${r!.lift[i].toFixed(4)}`;
        if (joins.has(k)) {
          if (at.has(k)) expect(v).toBe(at.get(k));
          else at.set(k, v);
        }
      });
    }
    expect(lifted).toBeGreaterThan(50);
  });

  it('leaves outlines that are not a strip across a channel alone', () => {
    const square = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }, { x: -3, z: 5 }];
    expect(creekRise(square, () => 0, () => 1)).toBeNull();
  });
});
