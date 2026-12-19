import { describe, expect, it } from 'vitest';
import type { WallDef } from '../../../core/types';
import { cutWalls } from '../../../course/walls';
import { buildDeadfall } from '../deadfall';

/** Rolling ground, so a log has something to follow. */
const ground = (x: number, z: number) => 0.4 * Math.sin(x * 0.2) + 0.3 * Math.cos(z * 0.15);

const DEFS: WallDef[] = [
  { kind: 'log', path: [{ x: 4, z: -10 }], height: 0.6, thickness: 0.8 },
  { kind: 'log', path: [{ x: -6, z: -20 }, { x: 1, z: -24 }], height: 0.5, thickness: 0.5 },
  { kind: 'brick', path: [{ x: 10, z: -30 }, { x: 16, z: -30 }], height: 1.2 },
  { kind: 'log', path: [{ x: 12, z: -40 }, { x: 14, z: -41 }], height: 0.3, thickness: 0.3 },
];

describe('deadfall', () => {
  const boxes = cutWalls(DEFS, ground);
  const d = buildDeadfall(boxes, ground);

  it('draws one piece for each stump and log, and nothing for other walls', () => {
    expect(d.count).toBe(3);
    const owners = new Set(d.owner);
    for (const o of owners) expect(boxes[o].kind).toBe('log');
    expect(d.index.length % 3).toBe(0);
    expect(Math.max(...d.index)).toBeLessThan(d.position.length / 3);
  });

  it('keeps every vertex inside the box that stops a disc', () => {
    for (let i = 0; i < d.owner.length; i++) {
      const b = boxes[d.owner[i]];
      const x = d.position[i * 3] - b.x;
      const y = d.position[i * 3 + 1];
      const z = d.position[i * 3 + 2] - b.z;
      const sx = Math.sin(b.heading);
      const sz = -Math.cos(b.heading);
      const along = Math.abs(x * sx + z * sz);
      const across = Math.abs(-x * sz + z * sx);
      expect(along, `vertex ${i} along`).toBeLessThanOrEqual(b.halfLength + 0.02);
      expect(across, `vertex ${i} across`).toBeLessThanOrEqual(b.halfThickness + 0.02);
      // A log follows the ground to its ends; a box stands on the ground under its middle.
      const slack = Math.abs(ground(d.position[i * 3], d.position[i * 3 + 2]) - b.y);
      expect(y, `vertex ${i} top`).toBeLessThanOrEqual(b.y + b.top + slack + 0.02);
    }
  });

  it('has unit normals and a tint on every vertex', () => {
    for (let i = 0; i < d.position.length / 3; i++) {
      const l = Math.hypot(d.normal[i * 3], d.normal[i * 3 + 1], d.normal[i * 3 + 2]);
      expect(l).toBeGreaterThan(0.9);
      expect(l).toBeLessThan(1.1);
      expect(d.color[i * 3]).toBeGreaterThan(0);
    }
  });
});
