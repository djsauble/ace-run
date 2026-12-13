/**
 * DESIGN §5 behavior bullets under the calibration table: arm speed, hyzer, anhyzer and flex,
 * nose, wind, roller, and skip. Same reference throw and conventions as flight-calibration.
 */
import { describe, expect, it } from 'vitest';
import type { DiscDef, SurfaceType, ThrowResult, Vec3, WindField } from '../../core/types';
import { discById } from '../../data/discs';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import type { BodyCollider } from '../colliders';
import { flightShape, releaseFromAngles, simulateThrowWith, type FlightShape } from '../sim';

/** Constant wind blowing toward world (wx, wz). The throw goes toward −Z, so +Z is a headwind. */
function wind(wx: number, wz: number): WindField {
  return {
    state: { heading: Math.atan2(wx, -wz), speed: Math.hypot(wx, wz), gust: 0 },
    sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
      out.x = wx; out.y = 0; out.z = wz;
      return out;
    },
  };
}
const CALM = wind(0, 0);

const worlds = new Map<SurfaceType, ReturnType<typeof makeTestWorld>>();
function world(surface: SurfaceType) {
  let w = worlds.get(surface);
  if (!w) {
    w = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, surface, cell: 4 });
    worlds.set(surface, w);
  }
  return w;
}

function driveSpeed(disc: DiscDef, power: number): number {
  const t = TUNING.throw;
  return (t.driveBase + t.drivePerPower * power) * (t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed));
}

interface Throw {
  power?: number;
  speed?: number;
  hyzer?: number;
  launch?: number;
  nose?: number;
  wind?: WindField;
  surface?: SurfaceType;
}
function fly(disc: DiscDef, o: Throw = {}): FlightShape & { result: ThrowResult } {
  const rel = releaseFromAngles(disc, {
    position: { x: 0, y: 1, z: 0 },
    speed: o.speed ?? driveSpeed(disc, o.power ?? 75),
    heading: 0,
    hyzerDeg: o.hyzer ?? 0,
    launchDeg: o.launch ?? 9,
    noseDeg: o.nose ?? -1,
    spinRatio: 0.5,
    spinSign: -1,
  });
  const result = simulateThrowWith(world(o.surface ?? 'fairway'), o.wind ?? CALM, disc, rel, { seed: 1 }, []);
  return { ...flightShape(result, 0), result };
}

function within(v: number, lo: number, hi: number, label: string): void {
  expect(v, `${label} = ${v.toFixed(2)}, want ${lo}..${hi}`).toBeGreaterThanOrEqual(lo);
  expect(v, `${label} = ${v.toFixed(2)}, want ${lo}..${hi}`).toBeLessThanOrEqual(hi);
}

const tempest = discById('tempest');
const mirage = discById('mirage');
const talon = discById('talon');
const T = fly(tempest);

describe('arm speed', () => {
  it('Tempest at power 95 (31.7 m/s) goes 145–160 m and turns more', () => {
    expect(driveSpeed(tempest, 95)).toBeCloseTo(31.7, 1);
    const s = fly(tempest, { power: 95 });
    within(s.total, 145, 160, 'total');
    expect(s.peakRight).toBeGreaterThan(T.peakRight + 1);
  });

  it('Tempest at power 55 (25.5 m/s) goes 100–112 m and fades harder, ending 18–28 m left', () => {
    expect(driveSpeed(tempest, 55)).toBeCloseTo(25.5, 1);
    const s = fly(tempest, { power: 55 });
    within(s.total, 100, 112, 'total');
    within(s.finalLeft, 18, 28, 'end left');
    expect(s.finalLeft).toBeGreaterThan(T.finalLeft);
  });
});

describe('hyzer and anhyzer', () => {
  it('+15° of hyzer on Tempest lands 8–15% shorter and ends at least 1.5× as far left', () => {
    const s = fly(tempest, { hyzer: 15 });
    within(1 - s.total / T.total, 0.08, 0.15, 'shortfall');
    expect(s.finalLeft).toBeGreaterThanOrEqual(1.5 * T.finalLeft);
  });

  it('−15° on an overstable disc flexes: right, then back left', () => {
    const s = fly(talon, { hyzer: -15 });
    expect(s.peakRight).toBeGreaterThan(3);
    // Comes back at least 6 m to the left of its farthest right.
    expect(s.peakRight + s.finalLeft).toBeGreaterThan(6);
  });

  it('−15° on an understable disc holds right', () => {
    const s = fly(mirage, { hyzer: -15 });
    expect(s.finalLeft).toBeLessThan(-8);
    // Gives back less than a third of its rightward travel.
    expect(s.peakRight + s.finalLeft).toBeLessThan(s.peakRight / 3);
  });

  it('past −30° an understable disc turns over into the ground', () => {
    const flat = fly(mirage);
    const s = fly(mirage, { hyzer: -35 });
    expect(s.carry).toBeLessThan(0.75 * flat.carry);
    // It lands well right of the line, rolled past its release angle: top facing right.
    const r = s.result;
    const i = r.firstGround * 7;
    expect(r.samples[i]).toBeGreaterThan(5);
    const qx = r.samples[i + 3], qy = r.samples[i + 4], qz = r.samples[i + 5], qw = r.samples[i + 6];
    const nx = 2 * (qx * qy - qw * qz);
    const ny = 1 - 2 * (qx * qx + qz * qz);
    const bankRight = Math.atan2(nx, ny);
    expect(bankRight).toBeGreaterThan((35 * Math.PI) / 180);
  });
});

describe('nose angle', () => {
  it('+6° of nose raises the apex by half or more, cuts distance 15% or more, and fades harder', () => {
    const s = fly(tempest, { nose: -1 + 6 });
    expect(s.apex).toBeGreaterThanOrEqual(1.5 * T.apex);
    expect(s.total).toBeLessThanOrEqual(0.85 * T.total);
    expect(s.finalLeft).toBeGreaterThan(T.finalLeft);
  });
});

describe('wind', () => {
  const head = wind(0, 5);
  const tail = wind(0, -5);

  it('a 5 m/s headwind adds lift and turn', () => {
    const s = fly(tempest, { wind: head });
    expect(s.apex).toBeGreaterThan(T.apex);
    expect(s.peakRight).toBeGreaterThan(T.peakRight);
  });

  it('in a headwind understable discs flip and overstable ones hold', () => {
    const calm = fly(mirage);
    const m = fly(mirage, { wind: head });
    expect(m.peakRight).toBeGreaterThan(calm.peakRight + 3);
    expect(m.finalLeft).toBeLessThan(calm.finalLeft - 8);
    const t = fly(talon, { wind: head });
    expect(t.finalLeft).toBeGreaterThan(10);
  });

  it('a tailwind takes away lift and turn, and the disc drops sooner', () => {
    const s = fly(tempest, { wind: tail });
    expect(s.peakRight).toBeLessThanOrEqual(T.peakRight);
    expect(s.apex).toBeLessThan(T.apex);
    expect(s.airTime).toBeLessThan(T.airTime);
  });

  it('a crosswind pushes the disc, and lifts it when it gets under the flight plate', () => {
    // A right-hand backhand banks left as it fades, so wind blowing left gets under it.
    const left = fly(tempest, { wind: wind(-5, 0) });
    const right = fly(tempest, { wind: wind(5, 0) });
    expect(left.finalLeft).toBeGreaterThan(T.finalLeft + 2);
    expect(right.finalLeft).toBeLessThan(T.finalLeft - 2);
    expect(left.airTime).toBeGreaterThan(right.airTime);
  });
});

describe('wobble', () => {
  /** Throw Tempest with extra off-axis angular velocity and watch the nutation angle (L vs n). */
  function wobbly(off: number): { angleAt: (t: number) => number; shape: FlightShape } {
    const base = releaseFromAngles(tempest, {
      position: { x: 0, y: 1, z: 0 },
      speed: driveSpeed(tempest, 75),
      heading: 0,
      hyzerDeg: 0,
      launchDeg: 9,
      noseDeg: -1,
      spinRatio: 0.5,
      spinSign: -1,
      // About the disc's chord: a pure off-axis knock.
      wobble: { x: off, y: 0, z: 0 },
    });
    const angles: number[] = [];
    const probe: BodyCollider = {
      step(body) {
        const L = body.L;
        const n = body.n;
        const c = Math.abs(L.x * n.x + L.y * n.y + L.z * n.z) / Math.hypot(L.x, L.y, L.z);
        angles.push(Math.acos(Math.min(1, c)));
        return false;
      },
    };
    const r = simulateThrowWith(world('fairway'), CALM, tempest, base, { seed: 1 }, [probe]);
    // Peak angle over a 50 ms window, so the reading does not depend on where in the cone it is.
    const angleAt = (t: number) => {
      const i = Math.round(t * 1000);
      let m = 0;
      for (let k = Math.max(0, i - 25); k < Math.min(angles.length, i + 25); k++) m = Math.max(m, angles[k]);
      return m;
    };
    return { angleAt, shape: flightShape(r, 0) };
  }

  it('an off-axis release nutates, then damps out over about a second', () => {
    const w = wobbly(25);
    const start = w.angleAt(0.03);
    expect(start).toBeGreaterThan((3 * Math.PI) / 180);
    expect(w.angleAt(0.3)).toBeGreaterThan(0.2 * start);
    expect(w.angleAt(1.2)).toBeLessThan(0.15 * start);
  });

  it('wobble costs distance while it lasts', () => {
    const clean = wobbly(0).shape;
    const w = wobbly(25).shape;
    expect(w.total).toBeLessThan(clean.total - 1);
  });
});

describe('ground play', () => {
  it('roller: Switchback at −70°, launch 5°, 26 m/s lands on edge within 50 m and rolls 40 m more', () => {
    const s = fly(discById('switchback'), { hyzer: -70, launch: 5, speed: 26 });
    expect(s.carry).toBeLessThanOrEqual(50);
    expect(s.total - s.carry).toBeGreaterThanOrEqual(40);
    const roll = s.result.events.find((e) => e.type === 'roll');
    expect(roll).toBeDefined();
    expect(roll!.t).toBeGreaterThan(s.airTime + 0.5 - 1e-6);
    expect(s.result.rest.surface).toBe('fairway');
  });

  it('skip: Talon on a low 20° hyzer onto dirt skips 5–15 m', () => {
    const s = fly(talon, { hyzer: 20, launch: 3, nose: 0, surface: 'dirt' });
    expect(s.result.events.some((e) => e.type === 'skip')).toBe(true);
    within(s.total - s.carry, 5, 15, 'skip distance');
  });

  it('sand and deep rough stop a disc sooner than fairway', () => {
    const shot = { launch: 2, nose: 0 };
    const fw = fly(tempest, shot);
    for (const surface of ['sand', 'deepRough'] as const) {
      const s = fly(tempest, { ...shot, surface });
      expect(s.total - s.carry, surface).toBeLessThan(fw.total - fw.carry);
    }
  });
});
