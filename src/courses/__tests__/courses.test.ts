import { describe, expect, it } from 'vitest';
import { SURVEY_UNMOWN } from '../champoeg-survey';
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
  it('Champoeg: the mowing survey fills its grid, and every hole has deadfall clear of its lane', () => {
    const g = SURVEY_UNMOWN;
    const bin = atob(g.data);
    let nodes = 0;
    let long = 0;
    for (let i = 0; i < bin.length; i++) {
      const b = bin.charCodeAt(i);
      nodes += (b & 127) + 1;
      if (b & 128) long += (b & 127) + 1;
    }
    expect(nodes).toBe(g.cols * g.rows);
    // Meadow and brush, but a good part of the grove is mown.
    expect(long / nodes).toBeGreaterThan(0.3);
    expect(long / nodes).toBeLessThan(0.75);
    const c = courseById('champoeg');
    for (const h of c.holes) {
      const logs = (h.walls ?? []).filter((w) => w.kind === 'log');
      expect(logs.length, `hole ${h.number}`).toBeGreaterThan(0);
      expect(h.unmown, `hole ${h.number}`).toBeDefined();
      for (const w of logs) {
        for (const p of w.path) {
          // No nearer the line of play than the lane's edge.
          let d = Infinity;
          for (let i = 1; i < h.path.length; i++) {
            const a = h.path[i - 1], b = h.path[i];
            const ex = b.x - a.x, ez = b.z - a.z;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez)));
            d = Math.min(d, Math.hypot(p.x - a.x - ex * t, p.z - a.z - ez * t));
          }
          expect(d, `hole ${h.number} log at (${p.x}, ${p.z})`).toBeGreaterThan(h.path[0].w);
        }
      }
    }
  });
});
