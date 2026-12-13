/**
 * Monotonic sweeps over the flight numbers. A synthetic disc changes one number at a time and is
 * thrown on the reference throw (RHBH, hyzer 0, launch 9°, nose −1°, spin 0.5, no wind, fairway).
 */
import { describe, expect, it } from 'vitest';
import type { DiscDef, Vec3, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { flightShape, releaseFromAngles, simulateThrowWith, type FlightShape } from '../sim';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};
const WORLD = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, cell: 4 });

/** A fairway-driver body with the given flight numbers. */
function disc(speed: number, glide: number, turn: number, fade: number): DiscDef {
  return { ...discById('talon'), id: `s${speed}g${glide}t${turn}f${fade}`, speed, glide, turn, fade };
}

function fly(d: DiscDef, speed: number): FlightShape {
  const rel = releaseFromAngles(d, {
    position: { x: 0, y: 1, z: 0 },
    speed,
    heading: 0,
    hyzerDeg: 0,
    launchDeg: 9,
    noseDeg: -1,
    spinRatio: 0.5,
    spinSign: -1,
  });
  return flightShape(simulateThrowWith(WORLD, CALM, d, rel, { seed: 1 }, []), 0);
}

/** Full-power release for a speed-9 disc at power 75 (DESIGN §6). */
const V = 27.6;

describe('monotonic sweeps', () => {
  it('more turn drifts farther right at speed', () => {
    let prev = -Infinity;
    for (const turn of [1, 0, -1, -2, -3, -4, -5]) {
      const s = fly(disc(9, 5, turn, 2), V);
      expect(s.peakRight, `turn ${turn}`).toBeGreaterThan(prev);
      prev = s.peakRight;
    }
  });

  it('more turn drifts farther right at full power too', () => {
    let prev = -Infinity;
    for (const turn of [1, 0, -1, -2, -3, -4, -5]) {
      const s = fly(disc(12, 5, turn, 2), 31.7);
      expect(s.peakRight, `turn ${turn}`).toBeGreaterThan(prev);
      prev = s.peakRight;
    }
  });

  it('more fade ends farther left', () => {
    let prev = -Infinity;
    for (const fade of [0, 1, 2, 3, 4, 5]) {
      const s = fly(disc(9, 5, -1, fade), V);
      expect(s.finalLeft, `fade ${fade}`).toBeGreaterThan(prev);
      prev = s.finalLeft;
    }
  });

  it('more glide flies farther', () => {
    let prev = -Infinity;
    for (const glide of [1, 2, 3, 4, 5, 6, 7]) {
      const s = fly(disc(9, glide, -1, 2), V);
      expect(s.total, `glide ${glide}`).toBeGreaterThan(prev);
      prev = s.total;
    }
  });

  it('a higher speed rating flies farther at full power and gains less, or loses, at low power', () => {
    // Power 95 drive speed, and a slow arm.
    const full = 31.7;
    const low = 21;
    const ratings = [5, 7, 9, 11, 13];
    const f = ratings.map((s) => fly(disc(s, 5, -1, 2), full).total);
    const l = ratings.map((s) => fly(disc(s, 5, -1, 2), low).total);
    for (let i = 1; i < ratings.length; i++) {
      const gainFull = f[i] - f[i - 1];
      const gainLow = l[i] - l[i - 1];
      expect(gainFull, `speed ${ratings[i]} vs ${ratings[i - 1]} at full power`).toBeGreaterThan(0);
      expect(gainLow, `speed ${ratings[i]} vs ${ratings[i - 1]} at low power`).toBeLessThan(gainFull);
    }
  });
});
