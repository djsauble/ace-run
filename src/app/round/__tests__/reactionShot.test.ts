import { describe, expect, it } from 'vitest';
import { headingToDir } from '../../../core/math';
import type { CameraShot } from '../../../core/types';
import { chainsHold, reactionHold } from '../reactionShot';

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
    // The camera sits about chest high, and with the hold's look above its target lands on the golfer's middle.
    const camY = tall.target.y + tall.height;
    expect(camY).toBeCloseTo(2 + 1.96 * 0.68, 5);
    const look = Math.atan2(tall.height, tall.distance) - (9 * Math.PI) / 180;
    expect(camY - Math.tan(look) * tall.distance).toBeCloseTo(2 + 1.96 * 0.6, 2);
  });

  it('stands the golfer a third of the way across, facing into the frame', () => {
    const r = reactionHold(null, { x: 0, y: 0, z: 0 }, 0, 1.8, 1, { x: 0, y: 0, z: -8 }, shot());
    const c = camAt(r);
    const toGolfer = Math.atan2(-c.x, c.z);
    const off = ((toGolfer - r.heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    expect(Math.abs(off)).toBeGreaterThan((8 * Math.PI) / 180);
    expect(Math.abs(off)).toBeLessThan((16 * Math.PI) / 180);
  });

  describe('the sun', () => {
    // Facing -Z: the camera stands at -Z and looks back toward +Z. A sun low over +Z backlights any front shot.
    const sunToward = (heading: number, elevDeg: number) => {
      const d = headingToDir(heading);
      const c = Math.cos((elevDeg * Math.PI) / 180);
      return { x: d.x * c, y: Math.sin((elevDeg * Math.PI) / 180), z: d.z * c };
    };
    const feet = { x: 0, y: 0, z: 0 };
    const far = { x: 0, y: 0, z: 40 };

    it('turns a backlit left-hander round to the lit side', () => {
      // Saltgrass 2 at midday, as measured: the sun 48° up, ahead of the left-hander's own camera.
      const leftOwn = Math.PI - (38 * Math.PI) / 180;
      const sun = sunToward(leftOwn - 0.2, 48);
      const plain = camAt(reactionHold(null, feet, 0, 1.88, -1, far, shot()));
      const lit = camAt(reactionHold(null, feet, 0, 1.88, -1, far, shot(), sun));
      expect(plain.x).toBeLessThan(0);
      expect(lit.x).toBeGreaterThan(0);
    });

    it('leaves the pick alone when the sun is off to one side or behind the camera', () => {
      for (const side of [1, -1] as const) {
        const plain = reactionHold(null, feet, 0, 1.8, side, far, shot()).heading;
        // 49° off the right-hander's look (as on Saltgrass 2), and straight behind the camera.
        for (const sun of [sunToward(Math.PI + (side * 38 - side * 49) * (Math.PI / 180), 48), sunToward(0, 20)]) {
          expect(reactionHold(null, feet, 0, 1.8, side, far, shot(), sun).heading).toBeCloseTo(plain, 9);
        }
      }
    });

    it('never puts the basket in front of the golfer to get out of the sun', () => {
      // A tap-in with the basket a metre ahead and a low sun straight ahead of every front shot.
      const r = reactionHold(null, feet, 0, 1.8, 1, { x: 0, y: 0, z: -1 }, shot(), sunToward(Math.PI, 5));
      const c = camAt(r);
      const toGolfer = Math.atan2(-c.x, c.z);
      const toBasket = Math.atan2(0 - c.x, -(-1 - c.z));
      expect(Math.abs(toGolfer - toBasket)).toBeGreaterThan((12 * Math.PI) / 180);
    });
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

describe('chains shot', () => {
  it('holds on the basket from beside the putt line, on the throwing side, with the golfer out of the way', () => {
    const basket = { x: 0, y: 0, z: -6 };
    for (const [side, sign] of [[1, 1], [-1, -1]] as const) {
      const r = chainsHold(null, basket, { x: 0, y: 0, z: 0 }, side, shot());
      const c = camAt(r);
      // Off to the throwing side of the line, and not between the golfer and the chains.
      expect(Math.sign(c.x), `side ${side}`).toBe(sign);
      expect(Math.abs(c.x)).toBeGreaterThan(2.5);
      expect(c.z).toBeLessThan(basket.z + 0.5);
      // Looking just past the basket, so it stands left of center, clear of the callouts.
      const d = headingToDir(r.heading);
      const toB = Math.atan2(basket.x - c.x, -(basket.z - c.z));
      const off = ((toB - r.heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      expect(off).toBeLessThan((-8 * Math.PI) / 180);
      expect(off).toBeGreaterThan((-16 * Math.PI) / 180);
      expect(d.x * d.x + d.z * d.z).toBeCloseTo(1, 5);
    }
  });

  it('never has the golfer between the camera and the chains, even on a tap-in', () => {
    for (const dist of [1.2, 3, 6, 10]) {
      const basket = { x: 0, y: 0, z: -dist };
      const r = chainsHold(null, basket, { x: 0, y: 0, z: 0 }, 1, shot());
      const c = camAt(r);
      const toB = Math.atan2(basket.x - c.x, -(basket.z - c.z));
      const toG = Math.atan2(0 - c.x, -(0 - c.z));
      const apart = Math.abs(((toG - toB + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      const golferNearer = Math.hypot(c.x, c.z) < Math.hypot(basket.x - c.x, basket.z - c.z);
      expect(apart > (12 * Math.PI) / 180 || !golferNearer, `${dist} m`).toBe(true);
    }
  });
});
