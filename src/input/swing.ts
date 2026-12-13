/**
 * Swing mechanics (DESIGN §7). Pure state machines: no DOM, numbers from TUNING.swing.
 *
 * Frame-rate independence: the power meter is a closed-form function of time, presses can
 * carry a sub-frame offset (`pressAgoS`), and stick and drag crossings are interpolated inside
 * the frame. The same physical input gives the same SwingResult at any frame rate.
 */
import type {
  SwingContext, SwingController, SwingInput, SwingMechanic, SwingQuality, SwingResult, SwingState,
} from '../core/types';
import { TUNING } from '../tuning';

/** A SwingInput that may say how long before the end of the frame the press happened. */
export interface TimedSwingInput extends SwingInput {
  /** Seconds before the end of this frame that `press` happened. Clamped to 0..dt. Default 0. */
  pressAgoS?: number;
}

const T = () => TUNING.swing;
/** A stick reading this far out is against the rim. */
const RIM = 0.98;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** sweetSpot × forgiveness, kept away from zero. */
export function windowScale(ctx: SwingContext): number {
  return Math.max(0.05, ctx.difficulty.sweetSpot * ctx.forgiveness);
}

function meterSpeed(ctx: SwingContext): number {
  return Math.max(0.05, ctx.difficulty.meterSpeed);
}

/** Phase lengths of the power meter in seconds, already divided by meterSpeed. */
export function powerCurve(ctx: SwingContext): { climb: number; over: number; hold: number; fall: number; end: number } {
  const t = T();
  const k = meterSpeed(ctx);
  const climb = (ctx.shot === 'putt' ? t.climbPuttS : t.climbS) / k;
  const over = t.overClimbS / k;
  const hold = t.holdS / k;
  const fall = t.fallS / k;
  return { climb, over, hold, fall, end: climb + over + hold + fall };
}

/** Power marker `s` seconds after the backswing began. Zero at and after the end of the fall. */
export function powerAt(ctx: SwingContext, s: number): number {
  const { climb, over, hold, fall, end } = powerCurve(ctx);
  const max = T().maxPower;
  if (s <= 0) return 0;
  if (s <= climb) return s / climb;
  if (s <= climb + over) return 1 + (max - 1) * ((s - climb) / over);
  if (s <= climb + over + hold) return max;
  if (s < end) return max * (1 - (s - climb - over - hold) / fall);
  return 0;
}

/** Seconds into the backswing at which the climbing marker reaches `power`. */
export function timeToPower(ctx: SwingContext, power: number): number {
  const { climb, over } = powerCurve(ctx);
  const max = T().maxPower;
  const p = clamp(power, 0, max);
  if (p <= 1) return p * climb;
  return climb + ((p - 1) / (max - 1)) * over;
}

/** Three-click: seconds from the power lock to the release line. */
export function releaseRunS(ctx: SwingContext, lockedPower: number): number {
  const t = T();
  return (t.forwardBaseS + t.forwardPerPowerS * lockedPower) / meterSpeed(ctx);
}

/** Three-click windows (ms) after scaling by sweetSpot × forgiveness. */
export function timingWindowsMs(ctx: SwingContext): { goodMs: number; perfectMs: number } {
  const w = windowScale(ctx);
  return { goodMs: T().goodMs * w, perfectMs: T().perfectMs * w };
}

/** Three-click quality from the miss in ms. */
export function threeClickQuality(ctx: SwingContext, missMs: number): SwingQuality {
  const { goodMs, perfectMs } = timingWindowsMs(ctx);
  const a = Math.abs(missMs);
  if (a <= perfectMs) return 'perfect';
  if (a <= goodMs) return 'good';
  if (a / goodMs <= T().okLimit) return 'ok';
  return 'poor';
}

/** Miss in ms that produces a given timing value. Bots use this to aim their third press. */
export function timingMsFor(ctx: SwingContext, timing: number): number {
  return timing * timingWindowsMs(ctx).goodMs;
}

/** Analog ideal tempo window (ms), widened about its middle by sweetSpot × forgiveness. */
export function tempoWindowMs(ctx: SwingContext): { lo: number; hi: number; mid: number } {
  const t = T();
  const mid = (t.tempoIdealMinMs + t.tempoIdealMaxMs) / 2;
  const half = ((t.tempoIdealMaxMs - t.tempoIdealMinMs) / 2) * windowScale(ctx);
  return { lo: mid - half, hi: mid + half, mid };
}

/** Tempo from the follow-through time: +1 rushed .. 0 ideal .. −1 lazy at the timeout. */
export function tempoFromMs(ctx: SwingContext, ms: number): number {
  const t = T();
  const { lo, hi } = tempoWindowMs(ctx);
  if (ms < lo) return Math.min(1, (lo - ms) / (t.tempoRushSpanMs * windowScale(ctx)));
  if (ms > hi) return -Math.min(1, (ms - hi) / Math.max(1, t.tempoTimeoutMs - hi));
  return 0;
}

/** Follow-through time (ms) that produces a given tempo. The inverse of tempoFromMs. */
export function tempoMsFor(ctx: SwingContext, tempo: number): number {
  const t = T();
  const { lo, hi, mid } = tempoWindowMs(ctx);
  const v = clamp(tempo, -1, 1);
  if (v > 0) return Math.max(1, lo - v * t.tempoRushSpanMs * windowScale(ctx));
  if (v < 0) return Math.min(t.tempoTimeoutMs - 0.5, hi - v * Math.max(1, t.tempoTimeoutMs - hi));
  return mid;
}

export function analogQuality(path: number, tempo: number): SwingQuality {
  const t = T();
  const m = Math.max(Math.abs(path), Math.abs(tempo));
  if (m <= t.analogPerfect) return 'perfect';
  if (m <= t.analogGood) return 'good';
  if (m <= t.analogOk) return 'ok';
  return 'poor';
}

/** Mouse flick speed (px/s) that reads as a follow-through of `ms`. */
export function flickSpeedForMs(ms: number): number {
  const t = T();
  return (t.mouseIdealFlickPxPerS * ((t.tempoIdealMinMs + t.tempoIdealMaxMs) / 2)) / Math.max(1, ms);
}

/** Follow-through time (ms) that a mouse flick speed (px/s) reads as. */
export function msForFlickSpeed(pxPerS: number): number {
  const t = T();
  return (t.mouseIdealFlickPxPerS * ((t.tempoIdealMinMs + t.tempoIdealMaxMs) / 2)) / Math.max(1e-6, pxPerS);
}

function freshState(): SwingState {
  return {
    phase: 'ready', power: 0, lockedPower: null, marker: null,
    perfectZone: 0, goodZone: 0, elapsed: 0, result: null,
  };
}

/* ───────────────────────────── Three-click ───────────────────────────── */

class ThreeClickController implements SwingController {
  readonly mechanic: SwingMechanic = 'threeClick';
  readonly state: SwingState = freshState();
  private ctx: SwingContext | null = null;
  private back = 0;
  private fwd = 0;
  private runS = 0;

  start(ctx: SwingContext): void {
    this.ctx = ctx;
    Object.assign(this.state, freshState());
    // The marker is in timing units, so the good zone is always ±1 and the perfect zone a fixed
    // fraction of it. Harder settings make the marker cross the zone faster instead.
    this.state.goodZone = 1;
    this.state.perfectZone = T().perfectMs / T().goodMs;
    this.back = this.fwd = this.runS = 0;
  }

  update(dt: number, input: SwingInput): SwingState {
    if (!this.ctx) return this.state;
    const step = Math.max(0, dt);
    if (input.press) {
      const ago = clamp((input as TimedSwingInput).pressAgoS ?? 0, 0, step);
      this.advance(step - ago);
      this.press();
      this.advance(ago);
    } else {
      this.advance(step);
    }
    return this.state;
  }

  cancel(): void {
    if (this.state.phase === 'done') return;
    this.state.phase = 'cancelled';
    this.state.power = 0;
    this.state.marker = null;
  }

  private advance(dt: number): void {
    const ctx = this.ctx!;
    const s = this.state;
    if (s.phase === 'backswing') {
      this.back += dt;
      s.elapsed += dt;
      if (this.back >= powerCurve(ctx).end) {
        this.cancel();
        return;
      }
      s.power = powerAt(ctx, this.back);
    } else if (s.phase === 'forward') {
      this.fwd += dt;
      s.elapsed += dt;
      const { goodMs } = timingWindowsMs(ctx);
      const clampT = T().timingClamp;
      const missMs = (this.fwd - this.runS) * 1000;
      if (missMs >= clampT * goodMs) {
        this.finish(clampT, 'shank');
        return;
      }
      s.marker = clamp(missMs / goodMs, -clampT, clampT);
      // The power marker sweeps back from the lock to zero, which is the release line.
      s.power = s.lockedPower! * Math.max(0, 1 - this.fwd / this.runS);
    }
  }

  private press(): void {
    const ctx = this.ctx!;
    const s = this.state;
    if (s.phase === 'ready') {
      s.phase = 'backswing';
      this.back = 0;
      s.elapsed = 0;
      s.power = 0;
    } else if (s.phase === 'backswing') {
      s.lockedPower = powerAt(ctx, this.back);
      this.runS = releaseRunS(ctx, s.lockedPower);
      this.fwd = 0;
      s.phase = 'forward';
      const { goodMs } = timingWindowsMs(ctx);
      s.marker = clamp((-this.runS * 1000) / goodMs, -T().timingClamp, T().timingClamp);
    } else if (s.phase === 'forward') {
      const missMs = (this.fwd - this.runS) * 1000;
      const { goodMs } = timingWindowsMs(ctx);
      const clampT = T().timingClamp;
      this.finish(clamp(missMs / goodMs, -clampT, clampT), threeClickQuality(ctx, missMs));
    }
  }

  private finish(timing: number, quality: SwingQuality): void {
    const s = this.state;
    s.phase = 'done';
    s.marker = timing;
    s.power = s.lockedPower ?? 0;
    s.result = { mechanic: 'threeClick', power: s.lockedPower ?? 0, timing, path: 0, tempo: 0, quality };
  }
}

/* ─────────────────────────────── Analog ──────────────────────────────── */

interface MouseLockFrame { t0: number; t1: number; y0: number; y1: number; x0: number; x1: number }

class AnalogController implements SwingController {
  readonly mechanic: SwingMechanic = 'analog';
  readonly state: SwingState = freshState();
  private ctx: SwingContext | null = null;
  private mode: 'none' | 'stick' | 'mouse' = 'none';
  /** Seconds since start(). */
  private clock = 0;
  private tStart = 0;
  private tLock = 0;
  // Stick.
  private prevX = 0;
  private prevY = 0;
  private sumX = 0;
  /** Stick speed (units/s) over the last full frame, and the best known speed of the push. */
  private lastVel = 0;
  private rampV = 0;
  /** The lock frame began at the rim, so the push started somewhere inside it. Refined next frame. */
  private lockRefine: { t0: number; t1: number; y1: number; x0: number; x1: number; vLin: number } | null = null;
  // Mouse: cumulative drag position since the button went down, +y up.
  private mx = 0;
  private my = 0;
  private yLow = 0;
  private yLock = 0;
  private lockFrame: MouseLockFrame = { t0: 0, t1: 0, y0: 0, y1: 0, x0: 0, x1: 0 };
  private postTravel = 0;
  private postTime = 0;
  private driftX = 0;
  /** The flick finished inside the lock frame; wait one frame to learn its speed. */
  private pendingFinish = false;

  start(ctx: SwingContext): void {
    this.ctx = ctx;
    Object.assign(this.state, freshState());
    this.state.perfectZone = T().analogPerfect;
    this.state.goodZone = T().analogGood;
    this.mode = 'none';
    this.clock = this.tStart = this.tLock = 0;
    this.prevX = this.prevY = this.sumX = 0;
    this.lastVel = this.rampV = 0;
    this.lockRefine = null;
    this.mx = this.my = this.yLow = this.yLock = 0;
    this.postTravel = this.postTime = this.driftX = 0;
    this.pendingFinish = false;
  }

  update(dt: number, input: SwingInput): SwingState {
    const s = this.state;
    if (!this.ctx || s.phase === 'done' || s.phase === 'cancelled') return s;
    const step = Math.max(0, dt);
    const t0 = this.clock;
    const t1 = t0 + step;
    this.clock = t1;

    const x1 = clamp(input.stickX, -1, 1);
    const y1 = clamp(input.stickY, -1, 1);
    if (this.mode !== 'mouse') this.stickFrame(t0, this.prevX, this.prevY, t1, x1, y1);
    this.prevX = x1;
    this.prevY = y1;

    if (this.mode !== 'stick' && this.live()) {
      this.mouseFrame(t0, t1, input.held, input.dragX, input.dragY);
    }

    if (s.phase === 'backswing') {
      s.elapsed = t1 - this.tStart;
      s.power = powerAt(this.ctx, s.elapsed);
    } else if (s.phase === 'forward') {
      s.elapsed = t1 - this.tStart;
      s.marker = tempoFromMs(this.ctx, (t1 - this.tLock) * 1000);
    }
    return s;
  }

  cancel(): void {
    if (this.state.phase === 'done') return;
    this.state.phase = 'cancelled';
    this.state.power = 0;
    this.state.marker = null;
  }

  private live(): boolean {
    return this.state.phase !== 'done' && this.state.phase !== 'cancelled';
  }

  private begin(mode: 'stick' | 'mouse', t: number): void {
    this.mode = mode;
    this.tStart = t;
    this.state.phase = 'backswing';
    this.state.power = 0;
  }

  /** True when the meter ran out (fell back to zero) before time t. */
  private expired(t: number): boolean {
    return t - this.tStart >= powerCurve(this.ctx!).end;
  }

  private lock(t: number): void {
    const s = this.state;
    this.tLock = t;
    s.lockedPower = powerAt(this.ctx!, t - this.tStart);
    s.power = s.lockedPower;
    s.phase = 'forward';
  }

  /*
   * Stick: one straight segment per frame between the last sample and this one. A stick that
   * hits the rim inside a frame bends that line, so crossings next to the rim use the push
   * speed from a neighboring frame instead. That keeps tempo the same at 30 Hz and 144 Hz.
   */
  private stickFrame(t0: number, x0: number, y0: number, t1: number, x1: number, y1: number): void {
    const vel = t1 > t0 ? (y1 - y0) / (t1 - t0) : 0;
    this.rampV = this.lastVel;
    const lr = this.lockRefine;
    if (lr && this.state.phase === 'forward') {
      this.lockRefine = null;
      const v = Math.max(vel, lr.vLin);
      const yl = T().analogLockY;
      const tl = clamp(lr.t1 - (lr.y1 - yl) / v, lr.t0, lr.t1);
      if (!this.expired(tl)) {
        const xl = lr.x0 + ((tl - lr.t0) / Math.max(1e-9, lr.t1 - lr.t0)) * (lr.x1 - lr.x0);
        this.lock(tl);
        this.sumX = 0.5 * (xl + lr.x1) * (lr.t1 - tl);
      }
      this.rampV = v;
    }
    this.stickSegment(t0, x0, y0, t1, x1, y1);
    this.lastVel = vel;
  }

  private stickSegment(t0: number, x0: number, y0: number, t1: number, x1: number, y1: number): void {
    const t = T();
    const s = this.state;
    if (s.phase === 'ready') {
      if (y0 >= t.analogStartY && y1 < t.analogStartY) {
        const f = (t.analogStartY - y0) / (y1 - y0);
        const tc = t0 + f * (t1 - t0);
        this.begin('stick', tc);
        this.stickSegment(tc, x0 + f * (x1 - x0), t.analogStartY, t1, x1, y1);
      }
      return;
    }
    if (s.phase === 'backswing') {
      if (y0 < t.analogLockY && y1 >= t.analogLockY) {
        const f = (t.analogLockY - y0) / (y1 - y0);
        const tc = t0 + f * (t1 - t0);
        if (!this.expired(tc)) {
          this.lock(tc);
          if (y0 <= -RIM) this.lockRefine = { t0, t1, y1, x0, x1, vLin: (y1 - y0) / Math.max(1e-9, t1 - t0) };
          this.stickSegment(tc, x0 + f * (x1 - x0), t.analogLockY, t1, x1, y1);
          return;
        }
      }
      if (this.expired(t1)) this.cancel();
      return;
    }
    if (s.phase === 'forward') {
      if (y0 < t.analogFinishY && y1 >= t.analogFinishY) {
        let f = (t.analogFinishY - y0) / (y1 - y0);
        const segV = (y1 - y0) / Math.max(1e-9, t1 - t0);
        // Hit the rim inside this frame: it got to the line at the push speed, not the averaged one.
        if (y1 >= RIM && this.rampV > segV) f = clamp((t.analogFinishY - y0) / this.rampV / Math.max(1e-9, t1 - t0), 0, f);
        const tc = t0 + f * (t1 - t0);
        const xc = x0 + f * (x1 - x0);
        this.sumX += 0.5 * (x0 + xc) * (tc - t0);
        this.lockRefine = null;
        const dur = tc - this.tLock;
        const meanX = dur > 1e-9 ? this.sumX / dur : xc;
        this.finishAnalog(dur * 1000, clamp(meanX / t.pathScale, -1, 1));
        return;
      }
      this.sumX += 0.5 * (x0 + x1) * (t1 - t0);
      if ((t1 - this.tLock) * 1000 > t.tempoTimeoutMs) {
        const dur = t1 - this.tLock;
        this.weak(clamp(this.sumX / dur / t.pathScale, -1, 1));
      }
    }
  }

  /* Mouse: cumulative drag, so a fast flick between two frames still counts. */
  private mouseFrame(t0: number, t1: number, held: boolean, dragX: number, dragY: number): void {
    const t = T();
    const s = this.state;
    const x0 = this.mx;
    const y0 = this.my;
    if (held) {
      this.mx += dragX;
      this.my += dragY;
    }
    const x1 = this.mx;
    const y1 = this.my;

    if (s.phase === 'ready') {
      if (!held) {
        this.mx = this.my = 0;
        return;
      }
      const start = -t.analogStartDragPx;
      if (y0 > start && y1 <= start) {
        const f = (start - y0) / (y1 - y0);
        this.begin('mouse', t0 + f * (t1 - t0));
        this.yLow = start;
        // The rest of this frame's drag is still downward, so it cannot also lock.
        this.yLow = Math.min(this.yLow, y1);
      }
      return;
    }

    if (s.phase === 'backswing') {
      if (!held) {
        this.cancel();
        return;
      }
      this.yLow = Math.min(this.yLow, y0);
      const c = this.yLow + t.analogLockDragPx;
      if (y1 >= c && y1 > y0) {
        const f = (c - y0) / (y1 - y0);
        const tc = t0 + f * (t1 - t0);
        if (this.expired(tc)) {
          this.cancel();
          return;
        }
        this.lock(tc);
        this.yLock = c;
        this.lockFrame = { t0, t1, y0, y1, x0, x1 };
        this.postTravel = this.postTime = 0;
        this.driftX = (x1 - x0) * ((y1 - c) / (y1 - y0));
        if (y1 >= c + t.mouseFlickPx) {
          // Whole flick inside one frame. Take only the part of its sideways drift that belongs to it.
          this.driftX = (x1 - x0) * (t.mouseFlickPx / (y1 - y0));
          this.pendingFinish = true;
        }
        return;
      }
      this.yLow = Math.min(this.yLow, y1);
      if (this.expired(t1)) this.cancel();
      return;
    }

    if (s.phase !== 'forward') return;
    const lf = this.lockFrame;
    const lockFrameSpeed = (lf.y1 - lf.y0) / Math.max(1e-6, lf.t1 - lf.t0);

    if (this.pendingFinish) {
      const v = held && y1 > y0 ? Math.max((y1 - y0) / Math.max(1e-6, t1 - t0), lockFrameSpeed) : lockFrameSpeed;
      this.finishMouse(v, this.driftX);
      return;
    }

    const target = this.yLock + t.mouseFlickPx;
    if (y1 >= target && y1 > y0) {
      const f = (target - y0) / (y1 - y0);
      this.postTravel += y1 - y0;
      this.postTime += t1 - t0;
      this.finishMouse(this.postTravel / this.postTime, this.driftX + f * (x1 - x0));
      return;
    }
    this.postTravel += y1 - y0;
    this.postTime += t1 - t0;
    this.driftX += x1 - x0;

    const traveled = y1 - this.yLock;
    if (!held) {
      // Let go mid-flick: judge what was there if it was most of a flick.
      if (traveled >= t.mouseFlickPx / 2 && this.postTravel > 0) {
        this.finishMouse(this.postTravel / this.postTime, this.driftX * (t.mouseFlickPx / traveled));
      } else {
        this.weak(clamp(this.driftX / t.mousePathPx, -1, 1));
      }
      return;
    }
    if ((t1 - this.tLock) * 1000 > t.tempoTimeoutMs) this.weak(clamp(this.driftX / t.mousePathPx, -1, 1));
  }

  private finishMouse(speed: number, driftPx: number): void {
    const t = T();
    const lf = this.lockFrame;
    // Assume the lock frame's motion ran at the flick speed up to its end. That is exact when the
    // hand sat still at the bottom for part of the frame, and matches interpolation when it did not.
    if (speed > 0) {
      const tl = clamp(lf.t1 - (lf.y1 - this.yLock) / speed, lf.t0, lf.t1);
      if (!this.expired(tl)) this.lock(tl);
    }
    const ms = msForFlickSpeed(speed);
    const path = clamp(driftPx / t.mousePathPx, -1, 1);
    if (ms > t.tempoTimeoutMs) this.weak(path);
    else this.finishAnalog(ms, path);
  }

  private finishAnalog(ms: number, path: number): void {
    if (ms > T().tempoTimeoutMs) {
      this.weak(path);
      return;
    }
    const tempo = tempoFromMs(this.ctx!, ms);
    this.done(this.state.lockedPower ?? 0, path, tempo, analogQuality(path, tempo));
  }

  /** No follow-through in time. */
  private weak(path: number): void {
    this.done((this.state.lockedPower ?? 0) * T().analogWeakPowerFactor, path, -1, 'poor');
  }

  private done(power: number, path: number, tempo: number, quality: SwingQuality): void {
    const s = this.state;
    s.phase = 'done';
    s.marker = tempo;
    s.power = s.lockedPower ?? 0;
    s.result = { mechanic: 'analog', power, timing: 0, path, tempo, quality };
  }
}

export function createSwingController(mechanic: SwingMechanic): SwingController {
  return mechanic === 'analog' ? new AnalogController() : new ThreeClickController();
}

export type { SwingResult };
