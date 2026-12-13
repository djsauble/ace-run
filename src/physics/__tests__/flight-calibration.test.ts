/**
 * DESIGN §5 calibration table. Reference throw: RHBH, hyzer 0, launch 9°, nose −1°, spin ratio 0.5,
 * no wind, flat fairway, release height 1 m, release speed = topSpeed for power 75.
 * "Drift" is the largest offset right of the aim line before landing; "end" is the rest offset
 * left of the line (negative is right).
 */
import { describe, expect, it } from 'vitest';
import type { DiscDef, Vec3, WindField } from '../../core/types';
import { DISCS, discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { flightShape, releaseFromAngles, simulateThrowWith, type FlightShape } from '../sim';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};
const WORLD = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, cell: 4 });

/** topSpeed for a full backhand drive, DESIGN §6. */
function driveSpeed(disc: DiscDef, power: number): number {
  const t = TUNING.throw;
  return (t.driveBase + t.drivePerPower * power) * (t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed));
}

function reference(disc: DiscDef): FlightShape {
  const rel = releaseFromAngles(disc, {
    position: { x: 0, y: 1, z: 0 },
    speed: driveSpeed(disc, 75),
    heading: 0,
    hyzerDeg: 0,
    launchDeg: 9,
    noseDeg: -1,
    spinRatio: 0.5,
    spinSign: -1,
  });
  return flightShape(simulateThrowWith(WORLD, CALM, disc, rel, { seed: 1 }, []), 0);
}

const REF = new Map(DISCS.map((d) => [d.id, reference(d)]));
const ref = (id: string) => REF.get(id)!;

function within(v: number, lo: number, hi: number, label: string): void {
  expect(v, `${label} = ${v.toFixed(2)}, want ${lo}..${hi}`).toBeGreaterThanOrEqual(lo);
  expect(v, `${label} = ${v.toFixed(2)}, want ${lo}..${hi}`).toBeLessThanOrEqual(hi);
}

describe('reference release speeds', () => {
  it('runs 25.3 m/s for a speed-2 putter to 28.6 m/s for a speed-12 driver', () => {
    expect(driveSpeed(discById('anchor'), 75)).toBeCloseTo(25.3, 1);
    expect(driveSpeed(discById('tempest'), 75)).toBeCloseTo(28.6, 1);
  });
});

describe('calibration table', () => {
  it('Anchor 2/3/0/1: 80–92 m, straight, ends 3–8 m left', () => {
    const s = ref('anchor');
    within(s.total, 80, 92, 'total');
    within(s.peakRight, -99, 2, 'drift right');
    within(s.finalLeft, 3, 8, 'end left');
  });

  it('Compass 5/5/−1/1: 98–110 m, drifts 2–6 m right, comes back near the line', () => {
    const s = ref('compass');
    within(s.total, 98, 110, 'total');
    within(s.peakRight, 2, 6, 'drift right');
    within(s.finalLeft, -4, 4, 'end left');
  });

  it('Keystone 5/4/0/3: 88–100 m, ends 10–18 m left', () => {
    const s = ref('keystone');
    within(s.total, 88, 100, 'total');
    within(s.finalLeft, 10, 18, 'end left');
  });

  it('Ridgeline 7/5/−1/2: 108–120 m, ends 6–14 m left', () => {
    const s = ref('ridgeline');
    within(s.total, 108, 120, 'total');
    within(s.finalLeft, 6, 14, 'end left');
  });

  it('Switchback 7/6/−3/1: 110–124 m, drifts 8–16 m right, ends on or right of the line', () => {
    const s = ref('switchback');
    within(s.total, 110, 124, 'total');
    within(s.peakRight, 8, 16, 'drift right');
    within(s.finalLeft, -99, 0.5, 'end left');
  });

  it('Talon 9/3/0/4: 100–112 m, ends 18–28 m left', () => {
    const s = ref('talon');
    within(s.total, 100, 112, 'total');
    within(s.finalLeft, 18, 28, 'end left');
  });

  it('Tempest 12/5/−1/3: 125–138 m, drifts 1–5 m right, ends 12–22 m left', () => {
    const s = ref('tempest');
    within(s.total, 125, 138, 'total');
    within(s.peakRight, 1, 5, 'drift right');
    within(s.finalLeft, 12, 22, 'end left');
  });

  it('Mirage 11/5/−3/1: 125–140 m, drifts 10–20 m right, ends near the line', () => {
    const s = ref('mirage');
    within(s.total, 125, 140, 'total');
    within(s.peakRight, 10, 20, 'drift right');
    within(s.finalLeft, -4, 4, 'end left');
  });

  it('Zephyr 13/6/−2/2: 132–146 m, the longest disc in the catalog', () => {
    const s = ref('zephyr');
    within(s.total, 132, 146, 'total');
    for (const d of DISCS) if (d.id !== 'zephyr') expect(ref(d.id).total, d.id).toBeLessThan(s.total);
  });

  it('a full drive flies 5–8 s with an apex of 6–12 m', () => {
    for (const id of ['anchor', 'compass', 'keystone', 'ridgeline', 'switchback', 'talon', 'tempest', 'mirage', 'zephyr']) {
      const s = ref(id);
      within(s.airTime, 5, 8, `${id} air time`);
      within(s.apex, 6, 12, `${id} apex`);
    }
  });
});
