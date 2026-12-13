import { describe, expect, it } from 'vitest';
import type { DifficultyDef, ShotType, SwingContext } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { TUNING } from '../../tuning';
import {
  analogPlanFor, createMeterSwingController, evalKeys, powerAt, powerCurve, powerKeys, releaseRunS, runAnalog, runScale,
  runThreeClick, simulateSwing, tempoFromMs, tempoKeys, tempoMsFor, tempoWindowMs, threeClickPlanFor, timeToPower,
  timingWindowsMs,
} from '..';
import type { TimedSwingInput } from '../swing';

const S = TUNING.swing;

function ctxOf(opts: { difficulty?: DifficultyDef; shot?: ShotType; forgiveness?: number } = {}): SwingContext {
  return {
    difficulty: opts.difficulty ?? DIFFICULTIES.amateur,
    shot: opts.shot ?? 'drive',
    powerTarget: 0.8,
    forgiveness: opts.forgiveness ?? 1,
  };
}

function idle(): TimedSwingInput {
  return { press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0 };
}

/** A typed variable, so the extra pressAgoS field passes where a SwingInput is wanted. */
function inp(o: Partial<TimedSwingInput>): TimedSwingInput {
  return { ...idle(), ...o };
}

describe('three-click', () => {
  it('a press on the line gives timing 0 and a perfect swing', () => {
    const r = runThreeClick(ctxOf(), { power: 0.8, timingMs: 0 });
    expect(r.mechanic).toBe('threeClick');
    expect(r.timing).toBeCloseTo(0, 9);
    expect(r.quality).toBe('perfect');
    expect(r.power).toBeCloseTo(0.8, 9);
    expect(r.path).toBe(0);
    expect(r.tempo).toBe(0);
  });

  it('a press N ms late gives timing N / goodMs, early is negative', () => {
    const ctx = ctxOf();
    for (const n of [10, 25, 40, 79]) {
      expect(runThreeClick(ctx, { power: 0.7, timingMs: n }).timing).toBeCloseTo(n / 80, 6);
      expect(runThreeClick(ctx, { power: 0.7, timingMs: -n }).timing).toBeCloseTo(-n / 80, 6);
    }
    const rookie = ctxOf({ difficulty: DIFFICULTIES.rookie, forgiveness: 0.8 });
    expect(runThreeClick(rookie, { power: 0.7, timingMs: 40 }).timing).toBeCloseTo(40 / (80 * 1.6 * 0.8), 6);
  });

  it('timing clamps to ±1.5', () => {
    expect(runThreeClick(ctxOf(), { power: 0.9, timingMs: -400 }).timing).toBe(-1.5);
  });

  it('quality bands: perfect, good, ok to 1.25, poor beyond', () => {
    const ctx = ctxOf();
    expect(runThreeClick(ctx, { power: 0.8, timingMs: 29 }).quality).toBe('perfect');
    expect(runThreeClick(ctx, { power: 0.8, timingMs: -31 }).quality).toBe('good');
    expect(runThreeClick(ctx, { power: 0.8, timingMs: 79 }).quality).toBe('good');
    expect(runThreeClick(ctx, { power: 0.8, timingMs: 99 }).quality).toBe('ok');
    expect(runThreeClick(ctx, { power: 0.8, timingMs: -101 }).quality).toBe('poor');
  });

  it('zones scale with sweetSpot and forgiveness', () => {
    expect(timingWindowsMs(ctxOf())).toEqual({ goodMs: 80, perfectMs: 30 });
    const rookie = timingWindowsMs(ctxOf({ difficulty: DIFFICULTIES.rookie }));
    expect(rookie.goodMs).toBeCloseTo(128, 9);
    expect(rookie.perfectMs).toBeCloseTo(48, 9);
    const badLie = timingWindowsMs(ctxOf({ forgiveness: 0.5 }));
    expect(badLie.goodMs).toBeCloseTo(40, 9);
    expect(badLie.perfectMs).toBeCloseTo(15, 9);

    // The same 40 ms miss: perfect for a rookie, good on amateur, poor or worse on a bad tour lie.
    const miss = { power: 0.8, timingMs: 40 };
    expect(runThreeClick(ctxOf({ difficulty: DIFFICULTIES.rookie }), miss).quality).toBe('perfect');
    expect(runThreeClick(ctxOf(), miss).quality).toBe('good');
    expect(runThreeClick(ctxOf({ difficulty: DIFFICULTIES.tour, forgiveness: 0.7 }), miss).quality).toBe('poor');
    expect(runThreeClick(ctxOf({ difficulty: DIFFICULTIES.tour, forgiveness: 0.6 }), miss).quality).toBe('shank');
  });

  it('meter speed scales the climb and the forward run', () => {
    for (const d of Object.values(DIFFICULTIES)) {
      const ctx = ctxOf({ difficulty: d });
      expect(timeToPower(ctx, 1)).toBeCloseTo(1.25 / d.meterSpeed, 9);
      expect(powerAt(ctx, 0.5)).toBeCloseTo((0.5 * d.meterSpeed) / 1.25, 9);
      expect(releaseRunS(ctx, 0.6)).toBeCloseTo((0.55 + 0.45 * 0.6) / d.meterSpeed, 9);
    }
    // Live: the marker after 0.5 s of backswing on Pro.
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctxOf({ difficulty: DIFFICULTIES.pro }));
    ctl.update(0, inp({ press: true }));
    for (let i = 0; i < 50; i++) ctl.update(0.01, idle());
    expect(ctl.state.phase).toBe('backswing');
    expect(ctl.state.power).toBeCloseTo((0.5 * 1.2) / 1.25, 9);
  });

  it('overswing reaches 1.10 and locks there', () => {
    const ctx = ctxOf();
    const { climb, over, hold } = powerCurve(ctx);
    expect(powerAt(ctx, climb + over)).toBeCloseTo(1.1, 9);
    expect(powerAt(ctx, climb + over + hold * 0.5)).toBeCloseTo(1.1, 9);
    expect(powerAt(ctx, climb + over / 2)).toBeCloseTo(1.05, 9);
    const r = runThreeClick(ctx, { power: 1.1, timingMs: 0 });
    expect(r.power).toBeCloseTo(1.1, 9);
    expect(r.quality).toBe('perfect');
  });

  it('falling back to zero cancels at no cost', () => {
    const ctx = ctxOf();
    const { end } = powerCurve(ctx);
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(0.016, inp({ press: true, pressAgoS: 0.016 }));
    let t = 0.016;
    let peak = 0;
    let falling = false;
    while (ctl.state.phase === 'backswing' && t < 10) {
      const before = ctl.state.power;
      ctl.update(0.016, idle());
      t += 0.016;
      peak = Math.max(peak, ctl.state.power);
      if (ctl.state.phase === 'backswing' && ctl.state.power < before) falling = true;
    }
    expect(falling).toBe(true);
    expect(peak).toBeCloseTo(1.1, 9);
    expect(ctl.state.phase).toBe('cancelled');
    expect(ctl.state.result).toBeNull();
    expect(t).toBeGreaterThanOrEqual(end);
    expect(t).toBeLessThan(end + 0.033);

    // A single huge frame also cancels instead of locking stale power.
    const big = createMeterSwingController('threeClick');
    big.start(ctx);
    big.update(0, inp({ press: true }));
    big.update(end + 1, idle());
    expect(big.state.phase).toBe('cancelled');
  });

  it('a press while the marker falls locks the falling power', () => {
    const ctx = ctxOf();
    const { climb, over, hold, fall } = powerCurve(ctx);
    const lockAt = climb + over + hold + fall / 2;
    const { result } = simulateSwing('threeClick', ctx, { presses: [0, lockAt, lockAt + releaseRunS(ctx, 0.55)] });
    expect(result!.power).toBeCloseTo(0.55, 6);
  });

  it('no third press is a shank at +1.5', () => {
    const ctx = ctxOf();
    const r = runThreeClick(ctx, { power: 0.8, timingMs: null });
    expect(r.timing).toBe(1.5);
    expect(r.quality).toBe('shank');
    expect(r.power).toBeCloseTo(0.8, 9);

    // It ends exactly 1.5 × goodMs past the line.
    const lockS = timeToPower(ctx, 0.8);
    const lineS = lockS + releaseRunS(ctx, 0.8);
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(0, inp({ press: true }));
    ctl.update(lockS, inp({ press: true, pressAgoS: 0 }));
    ctl.update(lineS - lockS + 0.119, idle());
    expect(ctl.state.phase).toBe('forward');
    expect(ctl.state.marker).toBeCloseTo(119 / 80, 6);
    ctl.update(0.002, idle());
    expect(ctl.state.phase).toBe('done');
    expect(ctl.state.result!.quality).toBe('shank');
  });

  it('the forward marker sweeps power back to zero at the release line', () => {
    const ctx = ctxOf();
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    expect(ctl.state.phase).toBe('ready');
    expect(ctl.state.goodZone).toBe(1);
    expect(ctl.state.perfectZone).toBeCloseTo(30 / 80, 9);
    ctl.update(0, inp({ press: true }));
    ctl.update(timeToPower(ctx, 0.8), inp({ press: true }));
    expect(ctl.state.lockedPower).toBeCloseTo(0.8, 9);
    const run = releaseRunS(ctx, 0.8);
    ctl.update(run / 2, idle());
    expect(ctl.state.power).toBeCloseTo(0.4, 9);
    expect(ctl.state.marker).toBe(-1.5);
    ctl.update(run / 2 - 0.02, idle());
    expect(ctl.state.marker).toBeCloseTo(-20 / 80, 6);
  });

  it('putts use the slower clock', () => {
    const drive = ctxOf();
    const putt = ctxOf({ shot: 'putt' });
    expect(timeToPower(putt, 1)).toBeCloseTo(1.6, 9);
    expect(powerAt(putt, 0.8)).toBeCloseTo(0.5, 9);
    expect(powerAt(drive, 0.8)).toBeCloseTo(0.64, 9);
    expect(runThreeClick(putt, { power: 0.42, timingMs: 0 }).power).toBeCloseTo(0.42, 9);
  });

  it('cancel() stops a swing in progress', () => {
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctxOf());
    ctl.update(0, inp({ press: true }));
    ctl.update(0.3, idle());
    ctl.cancel();
    expect(ctl.state.phase).toBe('cancelled');
    expect(ctl.state.result).toBeNull();
  });

  it('honors the sub-frame press offset', () => {
    const ctx = ctxOf();
    const lockS = timeToPower(ctx, 0.5);
    const dt = 1 / 30;
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(dt, inp({ press: true, pressAgoS: dt }));
    let t = dt;
    while (t + dt < lockS) {
      ctl.update(dt, idle());
      t += dt;
    }
    ctl.update(dt, inp({ press: true, pressAgoS: t + dt - lockS }));
    expect(ctl.state.lockedPower).toBeCloseTo(0.5, 9);
  });

  it('plan helpers invert the result', () => {
    const ctx = ctxOf({ difficulty: DIFFICULTIES.pro, forgiveness: 0.9 });
    const r = runThreeClick(ctx, threeClickPlanFor(ctx, { power: 0.66, timing: -0.4 }));
    expect(r.power).toBeCloseTo(0.66, 9);
    expect(r.timing).toBeCloseTo(-0.4, 6);
  });
});

describe('analog', () => {
  it('power locks at the push', () => {
    const ctx = ctxOf();
    for (const p of [0.3, 0.75, 1.0, 1.1]) expect(runAnalog(ctx, { power: p, drift: 0, followMs: 125 }).power).toBeCloseTo(p, 6);

    // Hand-driven: hold back 0.5 s, push past −0.2, then idle in the middle. The lock does not move.
    const ctl = createMeterSwingController('analog');
    ctl.start(ctx);
    const back = inp({ stickY: -1 });
    ctl.update(0.01, back);
    const startedAt = 0.01 * (0.5 / 1);
    for (let i = 0; i < 50; i++) ctl.update(0.01, back);
    expect(ctl.state.phase).toBe('backswing');
    ctl.update(0.01, inp({ stickY: 0.6 }));
    expect(ctl.state.phase).toBe('forward');
    // −1 → 0.6 crosses −0.2 halfway through the frame.
    const lockT = 0.51 + 0.005;
    expect(ctl.state.lockedPower).toBeCloseTo(powerAt(ctx, lockT - startedAt), 9);
    const locked = ctl.state.lockedPower;
    ctl.update(0.05, inp({ stickY: 0.6 }));
    expect(ctl.state.lockedPower).toBe(locked);
  });

  it('tempo is the time from −0.2 to +0.8, ideal 90–160 ms', () => {
    const ctx = ctxOf();
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 90 }).tempo).toBe(0);
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 125 }).tempo).toBe(0);
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 160 }).tempo).toBe(0);
    // Rushed is positive, lazy is negative.
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 60 }).tempo).toBeCloseTo(30 / S.tempoRushSpanMs, 6);
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 220 }).tempo).toBeCloseTo(-60 / 240, 6);
    expect(runAnalog(ctx, { power: 0.8, drift: 0, followMs: 10 }).tempo).toBe(1);
  });

  it('the tempo window widens with sweetSpot × forgiveness', () => {
    const rookie = ctxOf({ difficulty: DIFFICULTIES.rookie });
    expect(tempoFromMs(rookie, 75)).toBe(0);
    expect(tempoFromMs(ctxOf(), 75)).toBeGreaterThan(0);
    const tight = ctxOf({ difficulty: DIFFICULTIES.tour, forgiveness: 0.8 });
    expect(tempoFromMs(tight, 100)).toBeGreaterThan(0);
    expect(tempoFromMs(tight, 125)).toBe(0);
    for (const v of [-0.9, -0.3, 0, 0.2, 0.8]) expect(tempoFromMs(tight, tempoMsFor(tight, v))).toBeCloseTo(v, 9);
  });

  it('path is the mean sideways drift of the push over 0.5', () => {
    const ctx = ctxOf();
    expect(runAnalog(ctx, { power: 0.8, drift: 0.1, followMs: 125 }).path).toBeCloseTo(0.2, 6);
    expect(runAnalog(ctx, { power: 0.8, drift: -0.25, followMs: 125 }).path).toBeCloseTo(-0.5, 6);
    expect(runAnalog(ctx, { power: 0.8, drift: 0.8, followMs: 125 }).path).toBe(1);

    // Drift ramping 0 → 0.3 across the push has a mean of 0.15.
    const tLock = 0.6;
    const F = 0.12;
    const { result } = simulateSwing('analog', ctx, {
      stick: (t) => {
        const y = t < 0.05 ? -t / 0.05 : Math.min(1, Math.max(-1, -0.2 + (t - tLock) / F));
        const x = t < tLock ? 0 : Math.min(0.3, (0.3 * (t - tLock)) / F);
        return { x, y };
      },
    });
    expect(result!.path).toBeCloseTo(0.15 / 0.5, 6);
    expect(result!.tempo).toBe(0);
  });

  it('quality comes from the larger of |path| and |tempo|; timing is 0', () => {
    const ctx = ctxOf();
    const q = (drift: number, followMs: number) => runAnalog(ctx, { power: 0.8, drift, followMs });
    expect(q(0, 125).quality).toBe('perfect');
    expect(q(0.05, 125).quality).toBe('perfect');
    expect(q(0.15, 125).quality).toBe('good');
    expect(q(0.3, 125).quality).toBe('ok');
    expect(q(0.45, 125).quality).toBe('poor');
    expect(q(0, 60).quality).toBe('ok');
    expect(q(0.3, 60).timing).toBe(0);
  });

  it('a weak follow-through is punished', () => {
    const ctx = ctxOf();
    const full = runAnalog(ctx, { power: 0.8, drift: 0, followMs: 125 });
    const never = runAnalog(ctx, { power: 0.8, drift: 0, followMs: null });
    expect(never.tempo).toBe(-1);
    expect(never.quality).toBe('poor');
    expect(never.power).toBeCloseTo(full.power * S.analogWeakPowerFactor, 6);
    const tooSlow = runAnalog(ctx, { power: 0.8, drift: 0, followMs: 450 });
    expect(tooSlow.tempo).toBe(-1);
    expect(tooSlow.power).toBeLessThan(full.power);
  });

  it('holding the stick back until the meter empties cancels', () => {
    const ctl = createMeterSwingController('analog');
    const ctx = ctxOf();
    ctl.start(ctx);
    const back = inp({ stickY: -1 });
    for (let t = 0; t < powerCurve(ctx).end + 0.1; t += 0.016) ctl.update(0.016, back);
    expect(ctl.state.phase).toBe('cancelled');
    expect(ctl.state.result).toBeNull();
  });

  it('putts climb on the slower clock', () => {
    const putt = ctxOf({ shot: 'putt' });
    expect(runAnalog(putt, { power: 0.35, drift: 0, followMs: 125 }).power).toBeCloseTo(0.35, 6);
    const ctl = createMeterSwingController('analog');
    ctl.start(putt);
    ctl.update(0.01, inp({ stickY: -1 }));
    ctl.update(0.8, inp({ stickY: -1 }));
    expect(ctl.state.power).toBeCloseTo(powerAt(putt, 0.805), 9);
    expect(ctl.state.power).toBeCloseTo(0.805 / 1.6, 9);
  });

  it('plan helpers invert the result', () => {
    const ctx = ctxOf({ difficulty: DIFFICULTIES.pro, forgiveness: 0.9 });
    const r = runAnalog(ctx, analogPlanFor(ctx, { power: 0.7, path: -0.3, tempo: 0.4 }));
    expect(r.power).toBeCloseTo(0.7, 6);
    expect(r.path).toBeCloseTo(-0.3, 6);
    expect(r.tempo).toBeCloseTo(0.4, 6);
    const lazy = runAnalog(ctx, analogPlanFor(ctx, { power: 0.7, path: 0, tempo: -0.6 }));
    expect(lazy.tempo).toBeCloseTo(-0.6, 6);
  });
});

describe('analog with the mouse', () => {
  it('the same plan on the mouse reads the same as on the stick', () => {
    const ctx = ctxOf();
    for (const plan of [
      { power: 0.8, drift: 0.1, followMs: 125 },
      { power: 0.55, drift: -0.2, followMs: 70 },
      { power: 1.05, drift: 0, followMs: 240 },
    ]) {
      const stick = runAnalog(ctx, plan);
      const mouse = runAnalog(ctx, { ...plan, device: 'mouse' });
      expect(mouse.power).toBeCloseTo(stick.power, 6);
      expect(mouse.path).toBeCloseTo(stick.path, 6);
      expect(mouse.tempo).toBeCloseTo(stick.tempo, 6);
      expect(mouse.quality).toBe(stick.quality);
    }
  });

  it('works from raw drag deltas', () => {
    const ctx = ctxOf();
    const ctl = createMeterSwingController('analog');
    ctl.start(ctx);
    const drag = (dt: number, dx: number, dy: number, held = true) => ctl.update(dt, inp({ held, dragX: dx, dragY: dy }));
    drag(0.01, 0, -10);
    expect(ctl.state.phase).toBe('ready');
    drag(0.01, 0, -20); // crosses 20 px down halfway through this frame
    expect(ctl.state.phase).toBe('backswing');
    for (let i = 0; i < 40; i++) drag(0.01, 0, 0);
    // Flick up at 2500 px/s with 30 px of drift over the 100 px flick.
    for (let i = 0; i < 6; i++) drag(0.01, 7.5, 25);
    expect(ctl.state.phase).toBe('done');
    const r = ctl.state.result!;
    expect(r.tempo).toBe(0);
    expect(r.path).toBeCloseTo(30 / S.mousePathPx, 6);
    // Started at 0.015 s; locked 15 px into a 25 px frame that began at 0.42 s.
    expect(r.power).toBeCloseTo(powerAt(ctx, 0.42 + 0.006 - 0.015), 6);
  });

  it('letting go during the backswing cancels', () => {
    const ctl = createMeterSwingController('analog');
    ctl.start(ctxOf());
    ctl.update(0.016, inp({ held: true, dragY: -40 }));
    expect(ctl.state.phase).toBe('backswing');
    ctl.update(0.016, idle());
    expect(ctl.state.phase).toBe('cancelled');
  });

  it('a slow drag up is lazy, a stalled one is weak', () => {
    const ctx = ctxOf();
    const lazy = runAnalog(ctx, { power: 0.8, drift: 0, followMs: 300, device: 'mouse' });
    expect(lazy.tempo).toBeLessThan(0);
    expect(lazy.tempo).toBeGreaterThan(-1);
    const weak = runAnalog(ctx, { power: 0.8, drift: 0, followMs: null, device: 'mouse' });
    expect(weak.tempo).toBe(-1);
    expect(weak.quality).toBe('poor');
  });
});

describe('frame-rate independence', () => {
  const rates = [30, 60, 144];
  const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(0.01 * Math.max(1, Math.abs(b)));

  it('three-click gives the same result at 30, 60, and 144 Hz', () => {
    for (const d of [DIFFICULTIES.rookie, DIFFICULTIES.amateur, DIFFICULTIES.tour]) {
      for (const shot of ['drive', 'putt'] as const) {
        const ctx = ctxOf({ difficulty: d, shot, forgiveness: 0.9 });
        for (const plan of [{ power: 0.82, timingMs: 0 }, { power: 0.4, timingMs: -37 }, { power: 1.07, timingMs: 55 }, { power: 0.6, timingMs: null }]) {
          const ref = runThreeClick(ctx, plan, 1000);
          for (const hz of rates) {
            const r = runThreeClick(ctx, plan, hz);
            close(r.power, ref.power);
            close(r.timing, ref.timing);
            expect(r.quality).toBe(ref.quality);
          }
        }
      }
    }
  });

  it('analog gives the same result at 30, 60, and 144 Hz on stick and mouse', () => {
    for (const d of [DIFFICULTIES.rookie, DIFFICULTIES.amateur, DIFFICULTIES.tour]) {
      for (const shot of ['drive', 'putt'] as const) {
        const ctx = ctxOf({ difficulty: d, shot, forgiveness: 0.9 });
        for (const device of ['stick', 'mouse'] as const) {
          for (const plan of [
            { power: 0.82, drift: 0.05, followMs: 125 },
            { power: 0.45, drift: -0.2, followMs: 60 },
            { power: 1.0, drift: 0.15, followMs: 260 },
            { power: 0.7, drift: 0, followMs: null },
          ]) {
            const ref = runAnalog(ctx, { ...plan, device }, 1000);
            for (const hz of rates) {
              const r = runAnalog(ctx, { ...plan, device }, hz);
              close(r.power, ref.power);
              close(r.tempo, ref.tempo);
              close(r.path, ref.path);
            }
          }
        }
      }
    }
  });
});

describe('wall clock', () => {
  it('a long frame neither slows the meter nor moves the judged press', () => {
    // Whatever the frames, the swing is a function of the press times alone.
    const ctx = ctxOf({ difficulty: DIFFICULTIES.tour });
    const lockS = timeToPower(ctx, 0.92);
    const lineS = lockS + releaseRunS(ctx, 0.92);
    const presses = [0, lockS, lineS + 0.007];
    const smooth = simulateSwing('threeClick', ctx, { presses }, 240).result!;
    for (const frames of [[0.016, 0.25, 0.016, 0.3, 0.12], [0.2], [0.05, 0.11, 0.33]]) {
      const ctl = createMeterSwingController('threeClick');
      ctl.start(ctx);
      let t = 0;
      let next = 0;
      for (let i = 0; ctl.state.phase !== 'done' && i < 500; i++) {
        const dt = frames[i % frames.length];
        t += dt;
        const p = presses[next];
        const input = next < presses.length && p <= t ? inp({ press: true, pressAgoS: t - p }) : idle();
        if (input.press) next++;
        ctl.update(dt, input);
      }
      expect(ctl.state.result!.power).toBeCloseTo(smooth.power, 9);
      expect(ctl.state.result!.timing).toBeCloseTo(smooth.timing, 9);
      expect(ctl.state.result!.timing).toBeCloseTo(7 / timingWindowsMs(ctx).goodMs, 9);
    }
  });

  it('a press delivered a frame late still lands at its own time', () => {
    const ctx = ctxOf();
    const lockS = timeToPower(ctx, 0.6);
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(0, inp({ press: true }));
    // The lock happened 30 ms before the last update ended, and was only read 16 ms after it.
    ctl.update(lockS + 0.03, idle());
    ctl.update(0.016, inp({ press: true, pressAgoS: 0.046 }));
    expect(ctl.state.lockedPower).toBeCloseTo(0.6, 9);
    expect(ctl.state.elapsed).toBeCloseTo(lockS + 0.046, 9);
  });

  it('a press delivered after the meter ran out does not bring the swing back', () => {
    const ctx = ctxOf();
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(0, inp({ press: true }));
    ctl.update(powerCurve(ctx).end + 0.01, idle());
    expect(ctl.state.phase).toBe('cancelled');
    ctl.update(0.01, inp({ press: true, pressAgoS: 0.5 }));
    expect(ctl.state.phase).toBe('cancelled');
  });

  it('a mouse flick timed by its pointer events reads the same through a long frame', () => {
    // One hand: press, drag 40 px down, hold, flick 160 px up at 1600 px/s (lazy, so a misread
    // shows), then stop.
    const ctx = ctxOf();
    const downAt = 100;
    const flickAt = 1000;
    const v = 1.6; // px per ms
    const y = (t: number) => (t < downAt ? 0 : t < downAt + 100 ? -0.4 * (t - downAt) : t < flickAt ? -40 : -40 + Math.min(160, v * (t - flickAt)));
    const eventMs = 4;
    /** Frames end at these times (ms); each carries the pointer events since the last one, or only their sum. */
    const play = (frameEnds: number[], withEvents: boolean, lateMs = 0) => {
      const ctl = createMeterSwingController('analog');
      ctl.start(ctx);
      let prev = 0;
      let nextEvent = 1;
      let got = NaN;
      const c = ctl as unknown as { finishAnalog: (ms: number, path: number) => void };
      const fa = c.finishAnalog;
      c.finishAnalog = function (this: unknown, ms: number, path: number) {
        got = ms;
        fa.call(this, ms, path);
      };
      for (const end of frameEnds) {
        const drags: { atMs: number; dx: number; dy: number }[] = [];
        // Events from the last `lateMs` of an update are delivered with the next one, still dated.
        for (; nextEvent * eventMs <= end - lateMs; nextEvent++) {
          const t = nextEvent * eventMs;
          const dy = y(t) - y(t - eventMs);
          if (t >= downAt && dy !== 0) drags.push({ atMs: t, dx: 0, dy });
        }
        const sum = y(end - lateMs) - y(prev - lateMs);
        ctl.update((end - prev) / 1000, inp({ held: end >= downAt, dragY: sum, atMs: end, drags: withEvents ? drags : undefined }));
        prev = end;
        if (ctl.state.phase === 'done') break;
      }
      return { ms: got, r: ctl.state.result! };
    };
    const ticks = (step: number, until: number, stall?: [number, number]) => {
      const out: number[] = [];
      for (let t = step; t <= until; t += step) {
        if (stall && t > stall[0] && t < stall[0] + stall[1]) continue;
        out.push(t);
      }
      return out;
    };
    const ref = play(ticks(1, 1600), false);
    const flickMs = (S.mouseIdealFlickPxPerS * ((S.tempoIdealMinMs + S.tempoIdealMaxMs) / 2)) / (v * 1000);
    expect(ref.ms).toBeCloseTo(flickMs, 0);
    // A 70 ms stall over the flick: the frame that ends it holds the flick and the rest after it.
    // Spread over that frame, the flick at 1050 read 273 ms (ok) before drags carried event times.
    for (const stallAt of [985, 1000, 1010, 1030, 1050]) {
      const frames = ticks(1000 / 60, 1600, [stallAt, 70]);
      const timed = play(frames, true);
      expect(Math.abs(timed.ms - ref.ms)).toBeLessThan(eventMs);
      expect(Math.abs(timed.r.power - ref.r.power)).toBeLessThan(0.005);
      expect(timed.r.quality).toBe(ref.r.quality);
      const late = play(frames, true, 10);
      expect(Math.abs(late.ms - ref.ms)).toBeLessThan(eventMs);
      expect(late.r.quality).toBe(ref.r.quality);
    }
  });

  it('a stick push timed by its readings reads the same through a stall', () => {
    // A hand pulls the stick to the rim, holds, then pushes across. `raw` is the pad's own units,
    // +y forward; the game reads it through the radial dead zone, as devices.ts does.
    const ctx = ctxOf();
    const dz = S.deadZone;
    const game = (r: number) => (Math.abs(r) <= dz ? 0 : Math.sign(r) * Math.min(1, (Math.abs(r) - dz) / (1 - dz)));
    const pushAt = 900;
    const profiles = {
      // As the e2e fake pad: one speed across.
      steady: (pushMs: number) => (t: number) =>
        t < 100 ? 0 : t < 160 ? -(t - 100) / 60 : t < pushAt ? -1 : t < pushAt + pushMs ? -1 + (2 * (t - pushAt)) / pushMs : 1,
      // Eased in and out, like a thumb.
      smooth: (pushMs: number) => (t: number) =>
        t < 100 ? 0 : t < 160 ? -(t - 100) / 60 : t < pushAt ? -1 : t < pushAt + pushMs ? -Math.cos((Math.PI * (t - pushAt)) / pushMs) : 1,
    };
    // The true tempo: when the game value crosses the lock and finish lines, found to 1 µs.
    const crossing = (raw: (t: number) => number, Y: number) => {
      let lo = pushAt;
      let hi = pushAt + 1000;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (game(raw(mid)) < Y) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    /** Frames end at `frameEnds`; readings every 4 ms except in the stall, each delivered `lateMs` late. */
    const play = (raw: (t: number) => number, frameEnds: number[], withReadings: boolean, stall: [number, number], lateMs = 0) => {
      const ctl = createMeterSwingController('analog');
      ctl.start(ctx);
      let got = NaN;
      const c = ctl as unknown as { finishAnalog: (ms: number, path: number) => void };
      const fa = c.finishAnalog;
      c.finishAnalog = function (this: unknown, ms: number, path: number) {
        got = ms;
        fa.call(this, ms, path);
      };
      let prev = 0;
      let next = 4;
      for (const end of frameEnds) {
        const sticks: { atMs: number; x: number; y: number; rx: number; ry: number }[] = [];
        const reading = (t: number) => sticks.push({ atMs: t, x: 0, y: game(raw(t)), rx: 0, ry: raw(t) });
        for (; next <= end - lateMs; next += 4) if (!(next > stall[0] && next < stall[0] + stall[1])) reading(next);
        // The frame's own read, unless it is one of the late ones.
        if (lateMs === 0) reading(end);
        ctl.update((end - prev) / 1000, inp({ stickY: game(raw(end)), atMs: end, sticks: withReadings ? sticks : undefined }));
        prev = end;
        if (ctl.state.phase === 'done') break;
      }
      return { ms: got, r: ctl.state.result! };
    };
    const frames = (stall: [number, number]) => {
      const out: number[] = [];
      for (let t = 1000 / 60; t <= 1800; t += 1000 / 60) if (!(t > stall[0] && t < stall[0] + stall[1])) out.push(t);
      out.push(stall[0] + stall[1]);
      return out.sort((a, b) => a - b);
    };
    for (const [name, make] of Object.entries(profiles)) {
      for (const pushMs of [104, 217, 435]) {
        const raw = make(pushMs);
        const want = crossing(raw, S.analogFinishY) - crossing(raw, S.analogLockY);
        let worstFrame = 0;
        let worstRead = 0;
        let worstLate = 0;
        // A 50 ms stall anywhere from before the push begins to past the finish.
        for (let off = -100; off <= 40; off += 4) {
          const stall: [number, number] = [crossing(raw, S.analogLockY) + off, 50];
          const f = frames(stall);
          worstFrame = Math.max(worstFrame, Math.abs(play(raw, f, false, stall).ms - want));
          worstRead = Math.max(worstRead, Math.abs(play(raw, f, true, stall).ms - want));
          worstLate = Math.max(worstLate, Math.abs(play(raw, f, true, stall, 6).ms - want));
        }
        // Read once a frame, the same stalls misread the tempo by up to 15.6, 12.1, and 4.3 ms
        // (steady, 104 / 217 / 435 ms pushes) and 10.1, 10.5, and 7.8 ms (smooth). By reading: 0 for a
        // steady push, and 5.7, 2.0, and 0.9 ms for a smooth one, whose curve inside the stall is unseen.
        if (name === 'steady') {
          expect(worstRead, `${name} ${pushMs}`).toBeLessThan(0.01);
          expect(worstLate, `${name} ${pushMs} late`).toBeLessThan(0.01);
        } else {
          expect(worstRead, `${name} ${pushMs}`).toBeLessThan(Math.min(6, 0.6 * worstFrame));
          expect(worstLate, `${name} ${pushMs} late`).toBeLessThan(Math.min(6, 0.6 * worstFrame));
        }
        expect(worstRead).toBeLessThanOrEqual(worstFrame + 1e-9);
      }
    }
  });

  it('stick readings without their raw values join as frames do, and a reading dated early moves at once', () => {
    const ctx = ctxOf();
    const ctl = createMeterSwingController('analog');
    ctl.start(ctx);
    ctl.update(0.1, inp({ atMs: 1100, sticks: [{ atMs: 1050, x: 0, y: -1 }, { atMs: 1100, x: 0, y: -1 }] }));
    expect(ctl.state.phase).toBe('backswing');
    // Pushed past the lock, dated before the last update ended: it lands at once.
    ctl.update(0.5, inp({ atMs: 1600, sticks: [{ atMs: 1600, x: 0, y: -1 }] }));
    ctl.update(0.01, inp({ atMs: 1610, sticks: [{ atMs: 1590, x: 0, y: 0 }, { atMs: 1610, x: 0, y: 1 }] }));
    expect(ctl.state.phase).toBe('done');
  });
});

describe('timeline', () => {
  it('the power keys are the meter: climb, overswing, hold, fall', () => {
    for (const d of Object.values(DIFFICULTIES)) {
      for (const shot of ['drive', 'putt'] as const) {
        const ctx = ctxOf({ difficulty: d, shot });
        const keys = powerKeys(ctx);
        const { climb, over, hold, end } = powerCurve(ctx);
        expect(keys.map((k) => k.s)).toEqual([0, climb, climb + over, climb + over + hold, end]);
        expect(keys.map((k) => k.value)).toEqual([0, 1, S.maxPower, S.maxPower, 0]);
        for (let s = 0; s < end + 0.2; s += 0.013) expect(evalKeys(keys, s)).toBe(powerAt(ctx, s));
      }
    }
  });

  it('the three-click controller follows its own timeline, which changes only with the phase', () => {
    const ctx = ctxOf({ difficulty: DIFFICULTIES.pro, forgiveness: 0.8 });
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctx);
    ctl.update(0, inp({ press: true }));
    const back = ctl.timeline().power!;
    expect(ctl.timeline().marker).toBeNull();
    for (let i = 0; i < 20; i++) {
      ctl.update(0.021, idle());
      expect(ctl.timeline().power).toBe(back);
      expect(ctl.state.power).toBeCloseTo(evalKeys(back, ctl.state.elapsed), 12);
    }
    ctl.update(0.01, inp({ press: true, pressAgoS: 0.004 }));
    const tl = ctl.timeline();
    expect(tl.power).toBeNull();
    const marker = tl.marker!;
    expect(marker[0].value).toBeCloseTo(ctl.state.lockedPower!, 12);
    expect(marker[0].s).toBeCloseTo(0.42 + 0.006, 12);
    const k = ctl.state.markerScale!;
    expect(k).toBeCloseTo(runScale(ctx, ctl.state.lockedPower!), 12);
    expect(marker[marker.length - 1].value).toBeCloseTo(-S.timingClamp * k, 12);
    while (ctl.state.phase === 'forward') {
      ctl.update(0.017, idle());
      if (ctl.state.phase !== 'forward') break;
      expect(ctl.timeline().marker).toBe(marker);
      const v = evalKeys(marker, ctl.state.elapsed);
      expect(ctl.state.power).toBeCloseTo(Math.max(0, v), 12);
      if (ctl.state.marker! > -S.timingClamp) expect(-ctl.state.marker! * k).toBeCloseTo(v, 9);
    }
    expect(ctl.timeline().marker).toBeNull();
  });

  it('the analog tempo keys are tempoFromMs, and the follow-through gauge is on the power scale', () => {
    for (const d of Object.values(DIFFICULTIES)) {
      for (const f of [1, 0.6]) {
        const ctx = ctxOf({ difficulty: d, forgiveness: f });
        const keys = tempoKeys(ctx);
        const { lo, hi } = tempoWindowMs(ctx);
        expect(evalKeys(keys, lo / 1000)).toBe(0);
        expect(evalKeys(keys, hi / 1000)).toBe(0);
        expect(evalKeys(keys, 0.5)).toBe(-1);
        for (let ms = 0; ms < 500; ms += 7) expect(tempoFromMs(ctx, ms)).toBe(evalKeys(keys, ms / 1000));
      }
    }
    const ctx = ctxOf();
    const ctl = createMeterSwingController('analog');
    ctl.start(ctx);
    ctl.update(0.01, inp({ stickY: -1 }));
    for (let i = 0; i < 40; i++) ctl.update(0.01, inp({ stickY: -1 }));
    expect(ctl.timeline().power).not.toBeNull();
    ctl.update(0.01, inp({ stickY: 0 }));
    const m = ctl.timeline().marker!;
    expect(ctl.state.markerScale).toBe(S.analogMeterScale);
    expect(m[0].value).toBeCloseTo(-S.analogMeterScale, 12);
  });
});
