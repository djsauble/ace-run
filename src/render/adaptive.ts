/**
 * Adaptive render resolution (Settings.adaptiveResolution). Full screen on a large display, High's
 * frame is bound by the GPU's pixel work and can run at twice the 60 fps budget, which turns the
 * swing meter into a stutter. The governor lowers the render scale until frames fit and raises it
 * again when there is room.
 *
 * A change reallocates the post chain's targets, a small hitch of its own, so changes are rare:
 * - Each decision reads a whole window of frames measured at one scale, after a settling time.
 * - Nothing changes while the caller holds the scale (the swing and the release); a change decided
 *   then waits for the hold to end.
 * - Raising is a probe. If the next window runs long the scale goes back and the next probe waits
 *   twice as long, so a machine on the edge does not see-saw.
 * - Steps down that buy nothing (the frame is bound by the CPU, or the GPU is busy with others) are
 *   undone, and the governor does not step down again for a while. On a vsync display one step may
 *   not show (30 and 24 ms frames both take two refreshes), so it is judged over about half the pixels.
 *
 * Pure logic on frame intervals, so it can be tested without a GPU.
 */

export const ADAPTIVE = {
  /** The frame budget: 60 fps. A faster display only adds room. */
  budgetMs: 1000 / 60,
  /** A window whose 90th percentile is over budget by this factor steps down. */
  overFactor: 1.15,
  /** A window whose 90th percentile is within budget by this factor counts toward a raise. */
  roomFactor: 1.05,
  /** Below this fraction of budget there is plain room: raise sooner and by more. */
  plentyFactor: 0.7,
  windowMs: 1000,
  minSamples: 20,
  /** After a change, frames are not measured for this long: the resize itself and refilled pipelines. */
  settleMs: 400,
  /** Least time between two changes, apart from undoing a failed probe or a step that bought nothing. */
  minGapMs: 2000,
  /** Time in budget before the first probe up, doubled after each failed probe up to the max. */
  probeWaitMs: 4000,
  probeWaitMaxMs: 120000,
  /** With plain room, the wait before a probe is at most this. */
  plentyWaitMs: 2000,
  /** Steps down scale by sqrt(budget / p90), within these bounds. */
  stepDownMin: 0.75,
  stepDownMax: 0.92,
  stepUp: 1.1,
  stepUpPlenty: 1.2,
  /**
   * Steps down must cut the mean frame by this fraction before they have taken the scale to giveUpAt
   * of where they began, or they are undone.
   */
  minGain: 0.04,
  giveUpAt: 0.72,
  /** After a step down that bought nothing, no step down for this long, doubled each time up to the max. */
  noGainHoldMs: 30000,
  noGainHoldMaxMs: 300000,
  /** Frames longer than this are loading or a stall, not render cost: skipped. */
  outlierMs: 100,
  /** Gaps longer than this (a hidden tab, a pause in rendering) start the window over. */
  gapMs: 250,
};

export interface WindowStats {
  p50: number;
  p90: number;
  mean: number;
  durationMs: number;
  count: number;
}

export class ResolutionGovernor {
  /** Fraction of the largest pixel ratio, floor..1. */
  private current = 1;
  private lowest = 0.5;
  private readonly samples = new Float64Array(512);
  private readonly sorted = new Float64Array(512);
  private n = 0;
  private sumMs = 0;
  private settleLeftMs: number = ADAPTIVE.settleMs;
  private sinceChangeMs = Infinity;
  private goodMs = 0;
  private probeWaitMs: number = ADAPTIVE.probeWaitMs;
  /** The scale before a raise not yet confirmed by a window. */
  private probeFrom: number | null = null;
  /** Where the current run of steps down began (or last made frames faster), and whether the last step awaits judgment. */
  private anchor: { scale: number; mean: number } | null = null;
  private judgeDown = false;
  private noDownLeftMs = 0;
  private noGainHoldMs: number = ADAPTIVE.noGainHoldMs;
  private held = false;
  private pending: number | null = null;
  /** Changes applied so far. */
  changes = 0;
  /** The last window judged, for stats and tests. */
  last: WindowStats | null = null;

  get scale(): number {
    return this.current;
  }

  get floor(): number {
    return this.lowest;
  }

  get holding(): boolean {
    return this.held;
  }

  /** The lowest scale allowed, 0..1. The scale is raised to it at once if below. */
  setFloor(floor: number): void {
    this.lowest = Math.min(1, Math.max(0.05, floor));
    if (this.current < this.lowest) this.current = this.lowest;
    if (this.pending !== null && this.pending < this.lowest) this.pending = this.lowest;
  }

  /** Back to full scale and a clean slate, as after a change of settings. */
  reset(): void {
    this.current = 1;
    this.pending = null;
    this.changes = 0;
    this.restart();
  }

  /**
   * Conditions changed (the canvas was resized, a new scene): forget the window and the history of
   * probes, keep the scale.
   */
  restart(): void {
    this.clearWindow();
    this.settleLeftMs = ADAPTIVE.settleMs;
    this.goodMs = 0;
    this.probeWaitMs = ADAPTIVE.probeWaitMs;
    this.probeFrom = null;
    this.anchor = null;
    this.judgeDown = false;
    this.noDownLeftMs = 0;
    this.noGainHoldMs = ADAPTIVE.noGainHoldMs;
  }

  /**
   * Hold the scale (true) while timing matters, release it (false) after. Returns a scale to apply
   * now, or null. Starting a hold undoes a probe whose window so far runs long, so a swing never
   * plays at a scale that has not proved itself; ending one applies what was decided meanwhile.
   */
  setHold(on: boolean): number | null {
    if (on === this.held) return null;
    this.held = on;
    if (on) {
      if (this.probeFrom === null || this.n < 8) return null;
      const s = this.stats();
      if (s.p90 <= ADAPTIVE.budgetMs * ADAPTIVE.overFactor) return null;
      const back = this.probeFrom;
      this.probeFrom = null;
      this.probeWaitMs = Math.min(ADAPTIVE.probeWaitMaxMs, this.probeWaitMs * 2);
      return this.apply(back);
    }
    const p = this.pending;
    this.pending = null;
    return p === null || p === this.current ? null : this.apply(p);
  }

  /** Feed one frame interval (ms). Returns a scale to apply now, or null. */
  frame(intervalMs: number): number | null {
    if (!(intervalMs > 0) || intervalMs > ADAPTIVE.gapMs) {
      this.clearWindow();
      return null;
    }
    this.sinceChangeMs += intervalMs;
    this.noDownLeftMs = Math.max(0, this.noDownLeftMs - intervalMs);
    if (this.settleLeftMs > 0) {
      this.settleLeftMs -= intervalMs;
      return null;
    }
    if (intervalMs > ADAPTIVE.outlierMs) return null;
    if (this.n < this.samples.length) this.samples[this.n++] = intervalMs;
    this.sumMs += intervalMs;
    if (this.sumMs < ADAPTIVE.windowMs || this.n < ADAPTIVE.minSamples) return null;
    const s = this.stats();
    this.last = s;
    this.clearWindow();
    const next = this.decide(s);
    if (next === null || next === this.current) return null;
    if (this.held) {
      this.pending = next;
      return null;
    }
    return this.apply(next);
  }

  private decide(s: WindowStats): number | null {
    const B = ADAPTIVE.budgetMs;
    const over = s.p90 > B * ADAPTIVE.overFactor;

    if (this.probeFrom !== null) {
      const from = this.probeFrom;
      this.probeFrom = null;
      // A raise must stay in budget, not merely short of the step-down line, or the two would see-saw.
      if (s.p90 > B * ADAPTIVE.roomFactor) {
        this.probeWaitMs = Math.min(ADAPTIVE.probeWaitMaxMs, this.probeWaitMs * 2);
        this.goodMs = 0;
        return from;
      }
      // The probe held: the next one need not wait as long.
      this.probeWaitMs = Math.max(ADAPTIVE.probeWaitMs, this.probeWaitMs / 2);
    }

    if (this.judgeDown && this.anchor) {
      this.judgeDown = false;
      const a = this.anchor;
      if (s.mean <= a.mean * (1 - ADAPTIVE.minGain)) {
        this.anchor = { scale: this.current, mean: s.mean };
      } else if (this.current <= a.scale * ADAPTIVE.giveUpAt) {
        // Far fewer pixels and no faster: the time goes elsewhere, and full detail costs nothing.
        this.anchor = null;
        this.noDownLeftMs = this.noGainHoldMs;
        this.noGainHoldMs = Math.min(ADAPTIVE.noGainHoldMaxMs, this.noGainHoldMs * 2);
        this.goodMs = 0;
        return a.scale;
      }
    }

    if (over) {
      this.goodMs = 0;
      if (this.noDownLeftMs > 0 || this.current <= this.lowest + 1e-6 || this.sinceChangeMs < ADAPTIVE.minGapMs) return null;
      // As if every millisecond were pixel work; the fixed part makes this an underestimate, so it never overshoots.
      const f = Math.min(ADAPTIVE.stepDownMax, Math.max(ADAPTIVE.stepDownMin, Math.sqrt((B * 0.9) / s.p90)));
      const next = Math.max(this.lowest, round2(this.current * f));
      if (next >= this.current) return null;
      this.anchor ??= { scale: this.current, mean: s.mean };
      this.judgeDown = true;
      return next;
    }
    // In budget: the descent is over.
    this.anchor = null;

    if (s.p90 <= B * ADAPTIVE.roomFactor) this.goodMs += s.durationMs;
    else this.goodMs = 0;
    if (this.current >= 1 || this.sinceChangeMs < ADAPTIVE.minGapMs) return null;
    const plenty = s.p90 <= B * ADAPTIVE.plentyFactor;
    const wait = plenty ? Math.min(this.probeWaitMs, ADAPTIVE.plentyWaitMs) : this.probeWaitMs;
    if (this.goodMs < wait) return null;
    this.goodMs = 0;
    this.probeFrom = this.current;
    return Math.min(1, round2(this.current * (plenty ? ADAPTIVE.stepUpPlenty : ADAPTIVE.stepUp)));
  }

  private apply(next: number): number {
    this.current = Math.min(1, Math.max(this.lowest, next));
    this.changes++;
    this.sinceChangeMs = 0;
    this.settleLeftMs = ADAPTIVE.settleMs;
    this.clearWindow();
    return this.current;
  }

  private clearWindow(): void {
    this.n = 0;
    this.sumMs = 0;
  }

  private stats(): WindowStats {
    const n = this.n;
    const a = this.sorted.subarray(0, n);
    a.set(this.samples.subarray(0, n));
    a.sort();
    let sum = 0;
    for (let i = 0; i < n; i++) sum += a[i];
    return {
      p50: a[Math.floor(0.5 * (n - 1))],
      p90: a[Math.floor(0.9 * (n - 1))],
      mean: sum / Math.max(1, n),
      durationMs: this.sumMs,
      count: n,
    };
  }
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
