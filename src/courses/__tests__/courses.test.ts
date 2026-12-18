import { describe, expect, it } from 'vitest';
import { COURSES, courseById } from '../index';

const LENGTH: Record<number, [number, number]> = { 3: [65, 140], 4: [145, 250], 5: [255, 370] };

function polyLength(path: { x: number; z: number }[]): number {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
  return s;
}

describe('courses', () => {
  it('has six with ids that match their files', () => {
    expect(COURSES.map((c) => c.id).sort()).toEqual(['cedar-hollow', 'champoeg', 'copper-mesa', 'foundry-park', 'saltgrass-links', 'stag-moor']);
    expect(courseById('foundry-park').theme).toBe('urban');
    expect(courseById('cedar-hollow').theme).toBe('forest');
    expect(courseById('saltgrass-links').theme).toBe('links');
    expect(courseById('copper-mesa').theme).toBe('desert');
    expect(courseById('stag-moor').theme).toBe('highlands');
    expect(courseById('champoeg').theme).toBe('savanna');
    expect(() => courseById('nope')).toThrow();
  });
  it('holes are numbered, start near the origin heading -Z, and fit the length rules', () => {
    for (const c of COURSES) {
      expect(c.holes.some((h) => h.number === c.signatureHole)).toBe(true);
      c.holes.forEach((h, i) => {
        expect(h.number).toBe(i + 1);
        expect(h.path.length).toBeGreaterThanOrEqual(2);
        expect(Math.hypot(h.path[0].x, h.path[0].z)).toBeLessThan(1);
        expect(h.path[1].z).toBeLessThan(h.path[0].z);
        const len = polyLength(h.path);
        const [lo, hi] = LENGTH[h.par];
        expect(len, `${c.id} ${h.number}`).toBeGreaterThanOrEqual(lo);
        expect(len, `${c.id} ${h.number}`).toBeLessThanOrEqual(hi);
        expect(h.tip).not.toContain('!');
      });
    }
  });
});
