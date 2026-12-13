/**
 * Throw model (DESIGN §6): speeds, signs, errors, and the release point.
 */
import { describe, expect, it } from 'vitest';
import { RELEASE_HEIGHT } from '../../core/constants';
import { degToRad, quatRotate } from '../../core/math';
import type {
  DifficultyDef, DiscDef, GolferDef, Handedness, LieInfo, ReleaseInput, ShotSetup, ShotType, SwingResult, ThrowStyle, Vec3, WindField,
} from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { GOLFERS, golferById } from '../../data/golfers';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { flightShape, simulateThrowWith } from '../sim';
import {
  computeRelease, computeReleaseDetail, defaultSetup, measureRelease, normalOf, perfectSwing, spinSignFor, topSpeed,
} from '../throwModel';

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};
const WORLD = makeTestWorld({ size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 }, basket: { x: 0, z: -310 }, cell: 4 });

const T = TUNING.throw;
const P = TUNING.putt;
const bo = golferById('bo');
const tempest = discById('tempest');
const anchor = discById('anchor');
const talon = discById('talon');

/** A golfer with chosen attributes and hand, built from Bo. */
function golfer(attrs: Partial<GolferDef['attributes']> = {}, hand: Handedness = 'right', heightM = 1.8): GolferDef {
  return {
    ...bo,
    handedness: hand,
    attributes: { ...bo.attributes, ...attrs },
    appearance: { ...bo.appearance, heightM },
  };
}

function lie(overrides: Partial<LieInfo> = {}): LieInfo {
  return {
    position: { x: 0, y: 0, z: 0 },
    surface: 'fairway',
    onTee: false,
    distanceToBasket: 100,
    elevationToBasket: 0,
    slopeDeg: 0,
    obstruction: 0,
    powerFactor: 1,
    errorFactor: 1,
    inCircle1: false,
    inCircle2: false,
    ...overrides,
  };
}

function setup(over: Partial<ShotSetup> = {}): ShotSetup {
  return { discId: tempest.id, style: 'backhand', shot: 'drive', heading: 0, hyzerDeg: 0, launchDeg: 9, noseDeg: -1, ...over };
}

function swing(over: Partial<SwingResult> = {}): SwingResult {
  return { mechanic: 'threeClick', power: 1, timing: 0, path: 0, tempo: 0, quality: 'perfect', ...over };
}

const ZERO: DifficultyDef = { ...DIFFICULTIES.amateur, errorScale: 0, noiseScale: 0 };
/** Aimed errors only: the golfer's own spread off. */
const AIMED: DifficultyDef = { ...DIFFICULTIES.amateur, errorScale: 1, noiseScale: 0 };
/** Spread only. */
const NOISE: DifficultyDef = { ...DIFFICULTIES.amateur, errorScale: 0, noiseScale: 1 };

function input(over: Partial<ReleaseInput> = {}): ReleaseInput {
  return { golfer: bo, disc: tempest, setup: setup(), swing: swing(), lie: lie(), difficulty: ZERO, seed: 1, ...over };
}

const f = (t: number) => Math.sign(t) * Math.pow(Math.abs(t), T.timingExponent);

/* ───────────────────────────── Speed ───────────────────────────── */

describe('topSpeed', () => {
  const formula = (g: GolferDef, d: DiscDef, style: ThrowStyle, shot: ShotType): number => {
    if (shot === 'putt') return 16;
    const vDrive = 17 + 0.155 * g.attributes.power;
    const discF = 0.86 + 0.14 * Math.min(1, d.speed / 12);
    const over = style === 'tomahawk' || style === 'thumber';
    const table = { drive: 1, roller: 0.95, approach: 0.72 };
    const shotF = over ? Math.min(table[shot], 0.85) : table[shot];
    const fhF = style === 'forehand' ? 0.7 + 0.3 * (g.attributes.forehand / 100) : 1;
    return vDrive * discF * shotF * fhF;
  };

  it('matches the DESIGN §6 reference speeds', () => {
    const g = golfer({ power: 75 });
    expect(topSpeed(g, anchor, 'backhand', 'drive')).toBeCloseTo(25.3, 1);
    expect(topSpeed(g, tempest, 'backhand', 'drive')).toBeCloseTo(28.6, 1);
    expect(topSpeed(golfer({ power: 55 }), tempest, 'backhand', 'drive')).toBeCloseTo(25.5, 1);
    expect(topSpeed(golfer({ power: 95 }), tempest, 'backhand', 'drive')).toBeCloseTo(31.7, 1);
  });

  it('follows the formulas for every golfer, several discs, styles, and shots', () => {
    const discs = ['anchor', 'compass', 'ridgeline', 'talon', 'tempest', 'zephyr'].map(discById);
    const styles: ThrowStyle[] = ['backhand', 'forehand', 'tomahawk', 'thumber'];
    const shots: ShotType[] = ['drive', 'approach', 'roller', 'putt'];
    for (const g of GOLFERS) {
      for (const d of discs) {
        for (const s of styles) {
          for (const sh of shots) {
            expect(topSpeed(g, d, s, sh), `${g.id} ${d.id} ${s} ${sh}`).toBeCloseTo(formula(g, d, s, sh), 10);
          }
        }
      }
    }
  });

  it('putts ignore the arm and top out at 16 m/s', () => {
    expect(topSpeed(golfer({ power: 40 }), anchor, 'backhand', 'putt')).toBe(16);
    expect(topSpeed(golfer({ power: 99 }), tempest, 'forehand', 'putt')).toBe(16);
  });

  it('a strong forehand is nearly as fast as a backhand; a weak one is much slower', () => {
    const strong = topSpeed(golfer({ forehand: 95 }), tempest, 'forehand', 'drive');
    const weak = topSpeed(golfer({ forehand: 40 }), tempest, 'forehand', 'drive');
    const bh = topSpeed(bo, tempest, 'backhand', 'drive');
    expect(strong / bh).toBeCloseTo(0.985, 3);
    expect(weak / bh).toBeCloseTo(0.82, 3);
  });
});

describe('release speed', () => {
  const top = topSpeed(bo, tempest, 'backhand', 'drive');
  const speedOf = (over: Partial<ReleaseInput>) => measureRelease(computeRelease(input(over)), tempest).speed;

  it('scales with swing power from a quarter to full', () => {
    expect(speedOf({ swing: swing({ power: 1 }) })).toBeCloseTo(top, 6);
    expect(speedOf({ swing: swing({ power: 0 }) })).toBeCloseTo(top * 0.25, 6);
    expect(speedOf({ swing: swing({ power: 0.6 }) })).toBeCloseTo(top * (0.25 + 0.75 * 0.6), 6);
  });

  it('scales with the lie', () => {
    expect(speedOf({ lie: lie({ powerFactor: 0.86 }) })).toBeCloseTo(top * 0.86, 6);
  });

  it('overswing adds speed along the same line and magnifies every error', () => {
    expect(speedOf({ swing: swing({ power: 1.1 }) })).toBeCloseTo(top * (0.25 + 0.75 * 1.1), 6);
    const at = (power: number) => computeReleaseDetail(input({ swing: swing({ power, timing: 0.5 }), difficulty: AIMED })).errors;
    const base = at(1);
    const over = at(1.1);
    // 1 + 4 × 0.1 = 1.4.
    expect(over.headingDeg / base.headingDeg).toBeCloseTo(1.4, 10);
    expect(over.hyzerDeg / base.hyzerDeg).toBeCloseTo(1.4, 10);
    const n1 = computeReleaseDetail(input({ swing: swing({ power: 1 }), difficulty: NOISE, seed: 5 })).errors;
    const n2 = computeReleaseDetail(input({ swing: swing({ power: 1.15 }), difficulty: NOISE, seed: 5 })).errors;
    expect(n2.launchDeg / n1.launchDeg).toBeCloseTo(1.6, 10);
    expect(n2.speed / n1.speed).toBeCloseTo(1.6, 10);
  });

  it('a shank loses a quarter of its speed', () => {
    expect(speedOf({ swing: swing({ quality: 'shank', timing: 0 }) })).toBeCloseTo(top * 0.75, 6);
  });

  it('a rushed or lazy tempo costs up to 6%', () => {
    expect(speedOf({ swing: swing({ mechanic: 'analog', tempo: 1, quality: 'poor' }) })).toBeCloseTo(top * 0.94, 6);
    expect(speedOf({ swing: swing({ mechanic: 'analog', tempo: -0.5, quality: 'ok' }) })).toBeCloseTo(top * 0.97, 6);
  });

  it('putts run from 4 to 16 m/s', () => {
    const put = (power: number) =>
      measureRelease(computeRelease(input({ disc: anchor, setup: setup({ shot: 'putt', discId: 'anchor' }), swing: swing({ power }) })), anchor).speed;
    expect(put(0)).toBeCloseTo(4, 6);
    expect(put(1)).toBeCloseTo(16, 6);
  });
});

/* ───────────────────────────── A perfect swing ───────────────────────────── */

describe('a perfect swing with noiseScale 0', () => {
  it('gives exactly the intended release', () => {
    const cases: [Handedness, ThrowStyle, ShotType, Partial<ShotSetup>][] = [
      ['right', 'backhand', 'drive', { heading: 0.3, hyzerDeg: 12, launchDeg: 11, noseDeg: -2 }],
      ['left', 'backhand', 'approach', { heading: -1.2, hyzerDeg: -8, launchDeg: 7, noseDeg: 1 }],
      ['right', 'forehand', 'drive', { heading: 2.5, hyzerDeg: 20, launchDeg: 5, noseDeg: -3 }],
      ['left', 'forehand', 'roller', { heading: -2.9, hyzerDeg: -65, launchDeg: 6, noseDeg: 0 }],
      ['right', 'tomahawk', 'drive', { heading: 0.1, hyzerDeg: -80, launchDeg: 30, noseDeg: 0 }],
      ['right', 'backhand', 'putt', { heading: 0.7, hyzerDeg: 0, launchDeg: 9, noseDeg: 0 }],
    ];
    for (const [hand, style, shot, s] of cases) {
      const g = golfer({}, hand);
      const su = setup({ style, shot, ...s });
      const rel = computeRelease(input({ golfer: g, setup: su, swing: swing({ power: 0.8 }), seed: 99 }));
      const m = measureRelease(rel, tempest);
      const label = `${hand} ${style} ${shot}`;
      expect(m.heading, label).toBeCloseTo(su.heading, 9);
      expect(m.hyzerDeg, label).toBeCloseTo(su.hyzerDeg, 7);
      expect(m.launchDeg, label).toBeCloseTo(su.launchDeg, 7);
      expect(m.noseDeg, label).toBeCloseTo(su.noseDeg, 7);
      expect(m.spinSign, label).toBe(spinSignFor(hand, style));
      const ratio = shot === 'putt' ? P.spinRatio : style === 'backhand' ? 0.5 : style === 'forehand' ? 0.42 : 0.4;
      expect(m.spinRatio, label).toBeCloseTo(ratio, 9);
      expect(m.speed, label).toBeCloseTo(topSpeed(g, tempest, style, shot) * (0.25 + 0.75 * 0.8), 9);
      // No wobble: the angular velocity is pure spin about the normal.
      const n = normalOf(rel.orientation);
      const w = rel.angularVelocity;
      const wn = w.x * n.x + w.y * n.y + w.z * n.z;
      expect(Math.hypot(w.x - wn * n.x, w.y - wn * n.y, w.z - wn * n.z), label).toBeLessThan(1e-9);
    }
  });

  it('perfectSwing is that swing', () => {
    expect(perfectSwing(0.7)).toEqual({ mechanic: 'threeClick', power: 0.7, timing: 0, path: 0, tempo: 0, quality: 'perfect' });
  });
});

/* ───────────────────────────── Signs ───────────────────────────── */

describe('signs', () => {
  it('spin sign: RHBH and LHFH −1, RHFH and LHBH +1, tomahawk like forehand, thumber like backhand', () => {
    expect(spinSignFor('right', 'backhand')).toBe(-1);
    expect(spinSignFor('left', 'forehand')).toBe(-1);
    expect(spinSignFor('right', 'forehand')).toBe(1);
    expect(spinSignFor('left', 'backhand')).toBe(1);
    expect(spinSignFor('right', 'tomahawk')).toBe(1);
    expect(spinSignFor('right', 'thumber')).toBe(-1);
    expect(spinSignFor('left', 'tomahawk')).toBe(-1);
    expect(spinSignFor('left', 'thumber')).toBe(1);
  });

  /** Final offset left of the aim line (m) for a flat full drive with a stable disc. */
  function fadeLeft(hand: Handedness, style: ThrowStyle): number {
    const g = golfer({}, hand);
    const rel = computeRelease(input({ golfer: g, disc: talon, setup: setup({ discId: 'talon', style }) }));
    return flightShape(simulateThrowWith(WORLD, CALM, talon, rel, { seed: 1 }, []), 0).finalLeft;
  }

  it('a flat RHBH release with a stable disc fades left', () => {
    expect(fadeLeft('right', 'backhand')).toBeGreaterThan(8);
  });

  it('LHBH fades right', () => {
    expect(fadeLeft('left', 'backhand')).toBeLessThan(-8);
  });

  it('RHFH fades right and LHFH left', () => {
    expect(fadeLeft('right', 'forehand')).toBeLessThan(-8);
    expect(fadeLeft('left', 'forehand')).toBeGreaterThan(8);
  });

  it('mirrored throws mirror exactly', () => {
    expect(fadeLeft('left', 'backhand')).toBeCloseTo(-fadeLeft('right', 'backhand'), 6);
  });

  it('positive hyzer banks toward the fade side for all four hand and style pairs', () => {
    const right = { x: 1, y: 0, z: 0 }; // right of travel for heading 0
    for (const hand of ['right', 'left'] as Handedness[]) {
      for (const style of ['backhand', 'forehand'] as ThrowStyle[]) {
        const g = golfer({}, hand);
        const sign = spinSignFor(hand, style);
        const rel = computeRelease(input({ golfer: g, setup: setup({ style, hyzerDeg: 20 }) }));
        const n = normalOf(rel.orientation);
        // The top tilts toward the fade side: left (−x) for spin −1, right (+x) for +1.
        const tilt = n.x * right.x + n.y * right.y + n.z * right.z;
        expect(Math.sign(tilt), `${hand} ${style}`).toBe(sign);
        expect(Math.abs(tilt), `${hand} ${style}`).toBeCloseTo(Math.sin(degToRad(20)), 6);
        // Anhyzer is the other way.
        const an = normalOf(computeRelease(input({ golfer: g, setup: setup({ style, hyzerDeg: -20 }) })).orientation);
        expect(Math.sign(an.x), `${hand} ${style} anhyzer`).toBe(-sign);
      }
    }
  });

  it('a late swing sends RHBH right and RHFH left; early does the reverse', () => {
    const heading = (style: ThrowStyle, timing: number) =>
      measureRelease(computeRelease(input({ setup: setup({ style }), swing: swing({ timing, quality: 'poor' }), difficulty: AIMED })), tempest).heading;
    expect(heading('backhand', 0.8)).toBeGreaterThan(0.02);
    expect(heading('forehand', 0.8)).toBeLessThan(-0.02);
    expect(heading('backhand', -0.8)).toBeLessThan(-0.02);
    expect(heading('forehand', -0.8)).toBeGreaterThan(0.02);
    // Lefties mirror.
    const lefty = measureRelease(
      computeRelease(input({ golfer: golfer({}, 'left'), swing: swing({ timing: 0.8, quality: 'poor' }), difficulty: AIMED })), tempest,
    ).heading;
    expect(lefty).toBeLessThan(-0.02);
  });

  it('a late RHBH drive lands right of the line', () => {
    const rel = computeRelease(input({ disc: talon, setup: setup({ discId: 'talon' }), swing: swing({ timing: 1, quality: 'poor' }), difficulty: AIMED }));
    const straight = computeRelease(input({ disc: talon, setup: setup({ discId: 'talon' }) }));
    const a = flightShape(simulateThrowWith(WORLD, CALM, talon, rel, { seed: 1 }, []), 0);
    const b = flightShape(simulateThrowWith(WORLD, CALM, talon, straight, { seed: 1 }, []), 0);
    expect(a.finalLeft).toBeLessThan(b.finalLeft - 5);
  });

  it('negative nose points the leading edge down', () => {
    for (const nose of [-4, 0, 4]) {
      const rel = computeRelease(input({ setup: setup({ noseDeg: nose, launchDeg: 9 }) }));
      // The leading edge is local −Z, the forward chord.
      const lead = quatRotate(rel.orientation, { x: 0, y: 0, z: -1 });
      const pitchDeg = (Math.asin(lead.y) * 180) / Math.PI;
      expect(pitchDeg).toBeCloseTo(9 + nose, 6);
      // Angle of attack: sin α = −(û · n). Nose down is negative α.
      const v = rel.velocity;
      const s = Math.hypot(v.x, v.y, v.z);
      const n = normalOf(rel.orientation);
      const alpha = (Math.asin(-(v.x * n.x + v.y * n.y + v.z * n.z) / s) * 180) / Math.PI;
      expect(alpha).toBeCloseTo(nose, 6);
    }
  });

  it('positive launch points the velocity up, along the heading', () => {
    const rel = computeRelease(input({ setup: setup({ heading: Math.PI / 2, launchDeg: 10 }) }));
    const v = rel.velocity;
    expect(v.x).toBeGreaterThan(0);
    expect(Math.abs(v.z)).toBeLessThan(1e-9);
    expect(Math.atan2(v.y, v.x)).toBeCloseTo(degToRad(10), 9);
  });
});

/* ───────────────────────────── Errors ───────────────────────────── */

describe('errors', () => {
  const err = (over: Partial<ReleaseInput>) => computeReleaseDetail(input(over)).errors;

  it('timing errors follow the formulas exactly', () => {
    for (const timing of [-1.2, -0.4, 0.3, 1]) {
      const e = err({ swing: swing({ timing, quality: 'poor' }), difficulty: AIMED });
      // RHBH: −spinSign = +1. Bo's accuracy and control are 75: scale 1.
      expect(e.headingDeg).toBeCloseTo(T.headingTimingDeg * f(timing), 10);
      expect(e.hyzerDeg).toBeCloseTo(T.hyzerTimingDeg * f(timing), 10);
      expect(e.launchDeg).toBeCloseTo(0, 12);
      expect(e.noseDeg).toBeCloseTo(0, 12);
    }
    const p = err({ swing: swing({ path: 0.5, quality: 'ok' }), difficulty: AIMED });
    expect(p.headingDeg).toBeCloseTo(T.headingPathDeg * 0.5, 10);
    const tempo = err({ swing: swing({ mechanic: 'analog', tempo: 0.5, quality: 'ok' }), difficulty: AIMED });
    expect(tempo.noseDeg).toBeCloseTo(T.noseTempoDeg * 0.5, 10);
  });

  it('heading scales with accuracy; hyzer, launch, nose, and speed with control', () => {
    const t = swing({ timing: 0.7, quality: 'poor' });
    const acc = (a: number) => err({ golfer: golfer({ accuracy: a }), swing: t, difficulty: AIMED }).headingDeg;
    expect(acc(99) / acc(75)).toBeCloseTo((1.9 - 0.012 * 99) / 1, 10);
    expect(acc(40) / acc(75)).toBeCloseTo(1.9 - 0.012 * 40, 10);
    const ctl = (c: number) => err({ golfer: golfer({ control: c }), swing: t, difficulty: AIMED }).hyzerDeg;
    expect(ctl(95) / ctl(75)).toBeCloseTo(1.9 - 0.012 * 95, 10);
    // The golfer's own spread, same seed, so the gauss draws match.
    const noise = (c: number, a = 75) => err({ golfer: golfer({ control: c, accuracy: a }), difficulty: NOISE, seed: 3 });
    const n75 = noise(75);
    const n40 = noise(40);
    const k = 1.9 - 0.012 * 40;
    expect(n40.hyzerDeg / n75.hyzerDeg).toBeCloseTo(k, 10);
    expect(n40.launchDeg / n75.launchDeg).toBeCloseTo(k, 10);
    expect(n40.noseDeg / n75.noseDeg).toBeCloseTo(k, 10);
    expect(n40.speed / n75.speed).toBeCloseTo(k, 10);
    expect(n40.headingDeg).toBeCloseTo(n75.headingDeg, 10);
    expect(noise(75, 99).headingDeg / n75.headingDeg).toBeCloseTo(1.9 - 0.012 * 99, 10);
  });

  it('spreads have the sizes in the table', () => {
    const n = 4000;
    const sums = { heading: 0, hyzer: 0, launch: 0, nose: 0, speed: 0 };
    for (let s = 0; s < n; s++) {
      const e = err({ difficulty: NOISE, seed: s });
      sums.heading += e.headingDeg ** 2;
      sums.hyzer += e.hyzerDeg ** 2;
      sums.launch += e.launchDeg ** 2;
      sums.nose += e.noseDeg ** 2;
      sums.speed += e.speed ** 2;
    }
    const sd = (v: number) => Math.sqrt(v / n);
    // The table's sizes are tuning (TUNING.throw); the balance pass owns them.
    expect(sd(sums.heading)).toBeCloseTo(T.headingNoiseDeg, 1);
    expect(sd(sums.hyzer)).toBeCloseTo(T.hyzerNoiseDeg, 1);
    expect(sd(sums.launch)).toBeCloseTo(T.launchNoiseDeg, 1);
    expect(sd(sums.nose)).toBeCloseTo(T.noseNoiseDeg, 1);
    expect(sd(sums.speed)).toBeCloseTo(T.speedNoise, 3);
  });

  it('putts use the putting attribute and their own table', () => {
    const putt = (putting: number, over: Partial<ReleaseInput>) =>
      err({ golfer: golfer({ putting }), disc: anchor, setup: setup({ shot: 'putt', discId: 'anchor' }), ...over });
    const timed = putt(75, { swing: swing({ timing: 0.8, quality: 'poor' }), difficulty: AIMED });
    expect(timed.headingDeg).toBeCloseTo(P.headingTimingDeg * f(0.8), 10);
    expect(timed.hyzerDeg).toBeCloseTo(0, 12);
    expect(timed.noseDeg).toBeCloseTo(0, 12);
    const good = putt(95, { swing: swing({ timing: 0.8, quality: 'poor' }), difficulty: AIMED });
    expect(good.headingDeg / timed.headingDeg).toBeCloseTo(1.9 - 0.012 * 95, 10);
    // Accuracy and control do not touch putts.
    const other = err({ golfer: golfer({ putting: 75, accuracy: 40, control: 40 }), disc: anchor, setup: setup({ shot: 'putt', discId: 'anchor' }), swing: swing({ timing: 0.8, quality: 'poor' }), difficulty: AIMED });
    expect(other.headingDeg).toBeCloseTo(timed.headingDeg, 10);
    const n = 4000;
    let h = 0, hy = 0, l = 0, no = 0, sp = 0;
    for (let s = 0; s < n; s++) {
      const e = putt(75, { difficulty: NOISE, seed: s });
      h += e.headingDeg ** 2; hy += e.hyzerDeg ** 2; l += e.launchDeg ** 2; no += e.noseDeg ** 2; sp += e.speed ** 2;
    }
    expect(Math.sqrt(h / n)).toBeCloseTo(P.headingNoiseDeg, 1);
    expect(Math.sqrt(hy / n)).toBeCloseTo(P.hyzerNoiseDeg, 1);
    expect(Math.sqrt(l / n)).toBeCloseTo(P.launchNoiseDeg, 1);
    expect(Math.sqrt(no / n)).toBeCloseTo(P.noseNoiseDeg, 1);
    expect(Math.sqrt(sp / n)).toBeCloseTo(P.speedNoise, 2);
  });

  it('difficulty scales aimed errors by errorScale and spread by noiseScale', () => {
    const t = swing({ timing: 0.6, quality: 'poor' });
    const base = err({ swing: t, difficulty: DIFFICULTIES.amateur, seed: 4 });
    const tour = err({ swing: t, difficulty: DIFFICULTIES.tour, seed: 4 });
    const rookie = err({ swing: t, difficulty: DIFFICULTIES.rookie, seed: 4 });
    // Heading = E·7f(t) + N·1.3g: check each part separately.
    const aimed = (d: DifficultyDef) => err({ swing: t, difficulty: { ...d, noiseScale: 0 } }).headingDeg;
    const spread = (d: DifficultyDef) => err({ difficulty: { ...d, errorScale: 0 }, seed: 4 }).launchDeg;
    const { rookie: R, amateur: A, tour: X } = DIFFICULTIES;
    expect(aimed(X) / aimed(A)).toBeCloseTo(X.errorScale / A.errorScale, 10);
    expect(aimed(R) / aimed(A)).toBeCloseTo(R.errorScale / A.errorScale, 10);
    expect(spread(X) / spread(A)).toBeCloseTo(X.noiseScale / A.noiseScale, 10);
    expect(spread(R) / spread(A)).toBeCloseTo(R.noiseScale / A.noiseScale, 10);
    expect(Math.abs(tour.headingDeg)).toBeGreaterThan(Math.abs(base.headingDeg));
    expect(Math.abs(rookie.headingDeg)).toBeLessThan(Math.abs(base.headingDeg));
  });

  it('a bad lie scales every error by its errorFactor', () => {
    const t = swing({ timing: 0.6, quality: 'poor' });
    const clean = err({ swing: t, difficulty: DIFFICULTIES.amateur, seed: 8 });
    const rough = err({ swing: t, difficulty: DIFFICULTIES.amateur, lie: lie({ errorFactor: 1.35 }), seed: 8 });
    expect(rough.headingDeg / clean.headingDeg).toBeCloseTo(1.35, 10);
    expect(rough.hyzerDeg / clean.hyzerDeg).toBeCloseTo(1.35, 10);
    expect(rough.launchDeg / clean.launchDeg).toBeCloseTo(1.35, 10);
    expect(rough.speed / clean.speed).toBeCloseTo(1.35, 10);
  });

  it('forehands multiply errors by forehandErrBase − forehandErrSpan × forehand / 100', () => {
    const t = swing({ timing: 0.6, quality: 'poor' });
    const bh = err({ swing: t, difficulty: AIMED });
    const fh = err({ golfer: golfer({ forehand: 50 }), setup: setup({ style: 'forehand' }), swing: t, difficulty: AIMED });
    // Forehand spin +1 flips the heading sign.
    const k = T.forehandErrBase - T.forehandErrSpan * 0.5;
    expect(fh.headingDeg / bh.headingDeg).toBeCloseTo(-k, 10);
    expect(fh.hyzerDeg / bh.hyzerDeg).toBeCloseTo(k, 10);
  });

  it('wobble grows with timing and tempo, and is off for a perfect swing', () => {
    const wob = (s: SwingResult) => {
      const w = computeReleaseDetail(input({ swing: s, difficulty: DIFFICULTIES.amateur })).wobble;
      return Math.hypot(w.x, w.y, w.z);
    };
    expect(wob(swing())).toBe(0);
    expect(wob(swing({ timing: 0.5, quality: 'ok' }))).toBeCloseTo(T.wobblePerTiming * 0.5, 10);
    expect(wob(swing({ timing: 1, quality: 'poor' }))).toBeGreaterThan(wob(swing({ timing: 0.5, quality: 'ok' })));
    expect(wob(swing({ mechanic: 'analog', tempo: -0.8, quality: 'poor' }))).toBeCloseTo(T.wobblePerTempo * 0.8, 10);
    // Off-axis: perpendicular to the disc normal.
    const d = computeReleaseDetail(input({ swing: swing({ timing: 1, quality: 'poor' }), difficulty: DIFFICULTIES.amateur }));
    const rel = computeRelease(input({ swing: swing({ timing: 1, quality: 'poor' }), difficulty: DIFFICULTIES.amateur }));
    const n = normalOf(rel.orientation);
    expect(Math.abs(d.wobble.x * n.x + d.wobble.y * n.y + d.wobble.z * n.z)).toBeLessThan(1e-9);
  });

  it('spin ratio carries a ±5% seeded spread', () => {
    let lo = Infinity, hi = -Infinity;
    for (let s = 0; s < 400; s++) {
      const r = computeReleaseDetail(input({ difficulty: DIFFICULTIES.amateur, seed: s })).spinRatio;
      lo = Math.min(lo, r);
      hi = Math.max(hi, r);
    }
    expect(lo).toBeGreaterThanOrEqual(0.5 * 0.95 - 1e-12);
    expect(hi).toBeLessThanOrEqual(0.5 * 1.05 + 1e-12);
    expect(hi - lo).toBeGreaterThan(0.04);
  });

  it('is deterministic per seed', () => {
    const a = computeRelease(input({ difficulty: DIFFICULTIES.tour, swing: swing({ timing: 0.3, quality: 'good' }), seed: 77 }));
    const b = computeRelease(input({ difficulty: DIFFICULTIES.tour, swing: swing({ timing: 0.3, quality: 'good' }), seed: 77 }));
    const c = computeRelease(input({ difficulty: DIFFICULTIES.tour, swing: swing({ timing: 0.3, quality: 'good' }), seed: 78 }));
    expect(b).toEqual(a);
    expect(c).not.toEqual(a);
  });
});

/* ───────────────────────────── Release point and setup ───────────────────────────── */

describe('release point', () => {
  it('sits over the lie at the style height scaled by golfer height, forward and to the throwing side', () => {
    const at = { x: 10, y: 3, z: -20 };
    for (const [hand, side] of [['right', 1], ['left', -1]] as const) {
      for (const h of [1.6, 1.96]) {
        const g = golfer({}, hand, h);
        const s = h / 1.8;
        const rel = computeRelease(input({ golfer: g, lie: lie({ position: at }), setup: setup({ heading: Math.PI / 2 }) }));
        // Heading east: forward is +x, the right side is +z.
        expect(rel.position.x).toBeCloseTo(at.x + T.releaseForwardM * s, 9);
        expect(rel.position.z).toBeCloseTo(at.z + T.releaseSideM * s * side, 9);
        expect(rel.position.y).toBeCloseTo(at.y + RELEASE_HEIGHT.backhand * s, 9);
      }
    }
    const putt = computeRelease(input({ lie: lie({ position: at }), setup: setup({ shot: 'putt' }) }));
    expect(putt.position.y).toBeCloseTo(at.y + RELEASE_HEIGHT.putt, 9);
    const tom = computeRelease(input({ lie: lie({ position: at }), setup: setup({ style: 'tomahawk' }) }));
    expect(tom.position.y).toBeCloseTo(at.y + RELEASE_HEIGHT.tomahawk, 9);
  });

  it('heading errors do not move the release point', () => {
    const a = computeRelease(input({ swing: swing({ timing: 1, quality: 'poor' }), difficulty: AIMED }));
    const b = computeRelease(input());
    expect(a.position).toEqual(b.position);
  });
});

describe('defaultSetup', () => {
  it('gives the DESIGN §8 angles', () => {
    const d = (style: ThrowStyle, shot: ShotType) => defaultSetup(bo, tempest, style, shot, 0.4);
    expect(d('backhand', 'drive')).toEqual({ discId: 'tempest', style: 'backhand', shot: 'drive', heading: 0.4, hyzerDeg: 0, launchDeg: 9, noseDeg: -1 });
    expect(d('forehand', 'approach').launchDeg).toBe(10);
    expect(d('backhand', 'roller')).toMatchObject({ hyzerDeg: -65, launchDeg: 6 });
    expect(Math.abs(d('tomahawk', 'drive').hyzerDeg)).toBeGreaterThanOrEqual(75);
    expect(Math.abs(d('thumber', 'drive').hyzerDeg)).toBeGreaterThanOrEqual(75);
    expect(d('backhand', 'putt')).toMatchObject({ shot: 'putt', hyzerDeg: 0, noseDeg: 0 });
  });

  it('a default drive flies a sane distance for every style', () => {
    for (const style of ['backhand', 'forehand', 'tomahawk', 'thumber'] as ThrowStyle[]) {
      const su = defaultSetup(bo, tempest, style, 'drive', 0);
      const rel = computeRelease(input({ setup: su }));
      const r = simulateThrowWith(WORLD, CALM, tempest, rel, { seed: 1 }, []);
      expect(r.stats.carry, style).toBeGreaterThan(30);
      expect(r.stats.total, style).toBeLessThan(160);
    }
  });
});
