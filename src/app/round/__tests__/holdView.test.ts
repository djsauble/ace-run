import { describe, expect, it } from 'vitest';
import { angleDiff, dirToHeading, headingToDir } from '../../../core/math';
import { makeTestWorld } from '../../../testing/worlds';
import { THIRD_DEG, clearHoldHeading, holdCost, outcomeHoldHeading } from '../holdView';

describe('outcome hold framing', () => {
  const DEG = Math.PI / 180;
  const disc = { x: 0, y: 0, z: 0 };
  /** Where the basket stands from the hold camera, in degrees off center (positive is right). */
  const offCenter = (h: number, basket: { x: number; z: number }, distance = 5) => {
    const d = headingToDir(h);
    const cx = disc.x - d.x * distance, cz = disc.z - d.z * distance;
    return angleDiff(dirToHeading(basket.x - cx, basket.z - cz), h) / DEG;
  };

  it('stands a nearby basket a third of the way across, out from under the callouts', () => {
    const world = makeTestWorld({});
    for (const d of [3, 8, 20, 45]) {
      const basket = { x: 0, y: 0, z: -d };
      for (const from of [0.4, -0.4]) {
        const h = outcomeHoldHeading(world, disc, basket, from, 5, 1.7);
        expect(Math.abs(offCenter(h, basket)), `${d} m`).toBeCloseTo(THIRD_DEG, 6);
        // The camera stays on the side of the line it is on.
        expect(Math.sign(angleDiff(h, 0)), `${d} m`).toBe(Math.sign(from));
      }
    }
  });

  it('looks straight at a far basket, and turns no more than 45 degrees for one beside the disc', () => {
    expect(outcomeHoldHeading(null, disc, { x: 0, y: 0, z: -80 }, 0.4, 5, 1.7)).toBeCloseTo(0, 9);
    const h = outcomeHoldHeading(null, disc, { x: 0, y: 0, z: -1 }, 0.4, 5, 1.7);
    expect(angleDiff(h, 0)).toBeLessThanOrEqual(45 * DEG + 1e-9);
    expect(Math.abs(offCenter(h, { x: 0, z: -1 }))).toBeGreaterThan(5);
  });

  // A crown over where the framed camera would stand, on one side of the line or both.
  const crownAt = (h: number) => {
    const d = headingToDir(h);
    return { x: -d.x * 5, z: -d.z * 5, species: 'maple' as const, height: 9, trunkRadius: 0.3, canopyRadius: 1.2, canopyBottom: 1 };
  };
  const basket = { x: 0, y: 0, z: -12 };
  const framed = (from: number) => outcomeHoldHeading(null, disc, basket, from, 5, 1.7);

  it('frames from the other side when the camera\'s own side is in a tree', () => {
    const own = framed(0.4);
    const world = makeTestWorld({ trees: [crownAt(own)] });
    const h = outcomeHoldHeading(world, disc, basket, 0.4, 5, 1.7);
    expect(h).toBeCloseTo(framed(-0.4), 9);
    expect(holdCost(world, disc, h, 5, 1.7)).toBe(0);
  });

  it('will not frame with a trunk across the sight line, even one right beside the disc', () => {
    // A trunk 1.2 m from the disc on the camera's side, the kind the camera's own check lets by.
    const own = framed(0.4);
    const d = headingToDir(own);
    const trunk = { x: -d.x * 1.2, z: -d.z * 1.2, species: 'maple' as const, height: 9, trunkRadius: 0.3, canopyRadius: 1, canopyBottom: 4 };
    const world = makeTestWorld({ trees: [trunk] });
    expect(holdCost(world, disc, own, 5, 1.7)).toBe(0);
    expect(outcomeHoldHeading(world, disc, basket, 0.4, 5, 1.7)).toBeCloseTo(framed(-0.4), 9);
  });

  it('falls back to the plain view along the line, turned clear as before, when both framings are blocked', () => {
    const world = makeTestWorld({ trees: [crownAt(framed(0.4)), crownAt(framed(-0.4))] });
    const h = outcomeHoldHeading(world, disc, basket, 0.4, 5, 1.7);
    expect(h).toBeCloseTo(clearHoldHeading(world, disc, 0, 0.4, 5, 1.7), 9);
  });
});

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
