/**
 * Plays a finished SwingResult back as SwingState frames, so a bot's swing fills the meter and
 * drives the golfer the way a person's would. Display only; the result is already decided.
 */
import type { SwingContext, SwingResult, SwingState } from '../../core/types';
import { powerAt, releaseRunS, tempoFromMs, tempoMsFor, timeToPower, timingWindowsMs } from '../../input';
import { TUNING } from '../../tuning';

/** Beat after the release press, so the result reads on the meter. */
const HOLD_S = 0.3;

export class SwingReplay {
  readonly state: SwingState = {
    phase: 'ready', power: 0, lockedPower: null, marker: null, perfectZone: 0, goodZone: 0, elapsed: 0, result: null,
  };
  private ctx: SwingContext | null = null;
  private result: SwingResult | null = null;
  private t = 0;
  private lockS = 0;
  private runS = 0;
  private endS = 0;
  private goodMs = 80;

  start(ctx: SwingContext, result: SwingResult): void {
    this.ctx = ctx;
    this.result = result;
    this.t = 0;
    const s = this.state;
    s.phase = 'backswing';
    s.power = 0;
    s.lockedPower = null;
    s.marker = null;
    s.elapsed = 0;
    s.result = null;
    const lockPower = Math.max(0.02, Math.min(TUNING.swing.maxPower, result.power));
    this.lockS = timeToPower(ctx, lockPower);
    if (result.mechanic === 'analog') {
      s.goodZone = TUNING.swing.analogGood;
      s.perfectZone = TUNING.swing.analogPerfect;
      this.runS = tempoMsFor(ctx, result.tempo) / 1000;
    } else {
      this.goodMs = timingWindowsMs(ctx).goodMs;
      s.goodZone = 1;
      s.perfectZone = TUNING.swing.perfectMs / TUNING.swing.goodMs;
      this.runS = releaseRunS(ctx, lockPower) + (result.timing * this.goodMs) / 1000;
    }
    this.endS = this.lockS + Math.max(0.05, this.runS);
  }

  get finished(): boolean {
    return this.t >= this.endS + HOLD_S;
  }

  update(dt: number): SwingState {
    const ctx = this.ctx;
    const r = this.result;
    const s = this.state;
    if (!ctx || !r) return s;
    this.t += Math.max(0, dt);
    const t = this.t;
    s.elapsed = t;
    if (t < this.lockS) {
      s.phase = 'backswing';
      s.power = powerAt(ctx, t);
      return s;
    }
    s.lockedPower = Math.max(0, Math.min(TUNING.swing.maxPower, r.power));
    if (t < this.endS) {
      s.phase = 'forward';
      const f = t - this.lockS;
      if (r.mechanic === 'analog') {
        s.power = s.lockedPower;
        s.marker = tempoFromMs(ctx, f * 1000);
      } else {
        const run = releaseRunS(ctx, s.lockedPower);
        s.marker = Math.max(-1.5, Math.min(1.5, ((f - run) * 1000) / this.goodMs));
        s.power = s.lockedPower * Math.max(0, 1 - f / Math.max(1e-3, run));
      }
      return s;
    }
    s.phase = 'done';
    s.power = s.lockedPower;
    s.marker = r.mechanic === 'analog' ? r.tempo : r.timing;
    s.result = r;
    return s;
  }
}
