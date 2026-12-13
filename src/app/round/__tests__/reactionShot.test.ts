import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import type { CameraShot } from '../../../core/types';
import { reactionHold } from '../reactionShot';

const shot = (): Extract<CameraShot, { kind: 'hold' }> => ({ kind: 'hold', target: { x: 0, y: 0, z: 0 }, distance: 0, heading: 0, height: 0 });
const camAt = (s: Extract<CameraShot, { kind: 'hold' }>) => {
  const d = headingToDir(s.heading);
  return { x: s.target.x - d.x * s.distance, z: s.target.z - d.z * s.distance };
};

describe('reaction shot', () => {
  it('stands in front of the golfer, three-quarter, on the throwing hand side', () => {
    // Facing -Z (heading 0): the golfer's right is +X.
    const r = reactionHold(null, { x: 0, y: 0, z: 0 }, 0, 1.8, 1, { x: 0, y: 0, z: -8 }, shot());
    const c = camAt(r);
    expect(c.z).toBeLessThan(0);
    expect(c.x).toBeGreaterThan(0);
    const l = camAt(reactionHold(null, { x: 0, y: 0, z: 0 }, 0, 1.8, -1, { x: 0, y: 0, z: -8 }, shot()));
    expect(l.x).toBeLessThan(0);
  });

  it('frames a whole golfer with arms up, taller golfers from further away', () => {
    const tall = reactionHold(null, { x: 0, y: 2, z: 0 }, 0, 1.96, 1, { x: 0, y: 0, z: -8 }, shot());
    const short = reactionHold(null, { x: 0, y: 2, z: 0 }, 0, 1.6, 1, { x: 0, y: 0, z: -8 }, shot());
    expect(tall.distance).toBeGreaterThan(short.distance);
    // 40 degree vertical field: 1.35 heights must fit.
    const fits = (s: Extract<CameraShot, { kind: 'hold' }>, h: number) => 2 * s.distance * Math.tan((20 * Math.PI) / 180) > 1.35 * h;
    expect(fits(tall, 1.96)).toBe(true);
    expect(fits(short, 1.6)).toBe(true);
    expect(tall.target.y).toBeCloseTo(2 + 1.96 * 0.6, 5);
  });

  it('turns wider rather than put the basket in front of the golfer', () => {
    // A tap-in: the basket a metre ahead.
    const r = reactionHold(null, { x: 0, y: 0, z: 0 }, 0, 1.8, 1, { x: 0, y: 0, z: -1 }, shot());
    const c = camAt(r);
    const toGolfer = Math.atan2(-c.x, c.z);
    const toBasket = Math.atan2(0 - c.x, -(-1 - c.z));
    expect(Math.abs(toGolfer - toBasket)).toBeGreaterThan((12 * Math.PI) / 180);
  });
});
