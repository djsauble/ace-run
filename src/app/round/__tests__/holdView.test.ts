import { describe, expect, it } from 'vitest';
import { angleDiff } from '../../../core/math';
import { makeTestWorld } from '../../../testing/worlds';
import { clearHoldHeading, holdCost } from '../holdView';

const rest = { x: 0, y: 0, z: -50 };
// Heading 0 looks toward -Z, so the wanted hold camera sits at (0, 1.7, -45).
const wanted = 0;

describe('outcome hold bearing', () => {
  it('keeps the wanted bearing on open ground', () => {
    const world = makeTestWorld({});
    expect(holdCost(world, rest, wanted, 5, 1.7)).toBe(0);
    expect(clearHoldHeading(world, rest, wanted, 0, 5, 1.7)).toBe(wanted);
  });

  it('turns to the nearest clear bearing when a crown fills the wanted spot', () => {
    const world = makeTestWorld({ trees: [{ x: 0, z: -44, species: 'maple', height: 9, trunkRadius: 0.3, canopyRadius: 3, canopyBottom: 1 }] });
    expect(holdCost(world, rest, wanted, 5, 1.7)).toBeGreaterThan(0);
    const h = clearHoldHeading(world, rest, wanted, 0.5, 5, 1.7);
    expect(holdCost(world, rest, h, 5, 1.7)).toBe(0);
    const turn = Math.abs(angleDiff(h, wanted));
    expect(turn).toBeGreaterThan(0.3);
    expect(turn).toBeLessThan(Math.PI * 0.75);
    // The camera was right of the line (positive turn), so the clear spot is found on that side first.
    expect(angleDiff(h, wanted)).toBeGreaterThan(0);
  });

  it('falls back to the wanted bearing when every side is blocked', () => {
    const ring = Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return { x: Math.sin(a) * 5, z: -50 - Math.cos(a) * 5, species: 'maple' as const, height: 9, trunkRadius: 0.3, canopyRadius: 3, canopyBottom: 1 };
    });
    const world = makeTestWorld({ trees: ring });
    expect(clearHoldHeading(world, rest, wanted, 0, 5, 1.7)).toBe(wanted);
  });
});
