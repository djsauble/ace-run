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
 * - Steps down that buy nothing (the frame is bound by the CPU, or the GPU is busy with others) are
 *   undone, and the governor does not step down again for a while. On a vsync display one step may
 *   not show (30 and 24 ms frames both take two refreshes), so it is judged over about half the pixels.
 *
 * Raising needs to know how much room there is, and on a 60 Hz display with vsync the interval
 * between frames cannot say: a 5 ms frame and a 15 ms frame both arrive every 16.7 ms, and the
 * jitter of when render() is called puts a window's 90th percentile at 17.5-18 ms either way. So:
 * - A window fits by what the player sees: its median frame is on time and at most one frame in
 *   fifty missed a refresh. Jitter does not move either; a scale that drops frames fails it.
 * - The room is judged from the frame's own cost, the least of three upper bounds: the GPU time of
 *   its work where the browser can time it and the timing is believable; a probe that waits for one
 *   frame's work to finish and times it, where there is no such timer; and the mean interval, which
 *   shows the room whenever frames are not held to the display's rate. With a known cost the scale
 *   goes straight to where the frame is predicted to take 3/4 of the budget; two measured windows
 *   at different scales split the cost into its fixed and per-pixel parts for a closer prediction.
 * - With no measure of the room a raise is a blind probe of one step.
 * - Every raise is a probe judged on the next window. One that holds lets the next follow at once;
 *   one that fails goes back, and the next waits twice as long, so a machine on the edge does not
 *   see-saw, until a measure shows the frame has got much cheaper (another job let go of the GPU).
 * - A timed probe stalls the main thread, so ProbePacer keeps probes rare and out of the flight.
 *
 * Pure logic on frame intervals and GPU times, so it can be tested without a GPU.
 */

export const ADAPTIVE = {
  /** The frame budget: 60 fps. A faster display only adds room. */
  budgetMs: 1000 / 60,
  /** A window whose 90th percentile is over budget by this factor steps down. */
  overFactor: 1.15,
  /** A window fits when its median frame is within budget by this factor... */
  roomFactor: 1.05,
  /** ...and at most this share of its frames took longer than dropFactor budgets (a missed refresh at 60 Hz). */
  maxDropShare: 0.02,
  dropFactor: 1.5,
  /** A raise aims for a frame that costs this fraction of budget, by the measured cost. */
  targetFactor: 0.75,
  /** The last step to full scale is taken when the frame is predicted to cost at most this fraction of budget there. */
  fullFactor: 0.9,
  /** A GPU time is believed only while its median is at most this times the mean interval (a frame cannot cost more than it takes). */
  trustFactor: 1.1,
  /** GPU times in a window needed to use them. */
  minWorkSamples: 10,
  /** Timed probes in a window needed to use them. A probe overstates the cost, so one will do. */
  minProbeSamples: 1,
  windowMs: 1000,
  minSamples: 20,
  /** After a change, frames are not measured for this long: the change itself and refilled pipelines. */
  settleMs: 400,
  /** Least time between two changes, apart from probes up and undoing a failed probe or a step that bought nothing. */
  minGapMs: 2000,
  /** Time in budget before a raise. Doubled after each failed or regretted raise, up to the max. */
  probeWaitMs: 4000,
  /** The wait after the first failed raise. */
  failWaitMs: 8000,
  probeWaitMaxMs: 120000,
  /** A step down this soon after a raise counts as the raise failing: the next probe waits twice as long. */
  raiseRegretMs: 20000,
  /** Steps down scale by sqrt(budget / p90), within these bounds. */
  stepDownMin: 0.75,
  stepDownMax: 0.92,
  /** A blind probe's first step; each failed raise halves what it adds, down to stepUpMin. */
  stepUp: 1.2,
  /** Raises from a measured cost: at least this step (or not worth a change), at most this one. */
  stepUpMin: 1.04,
  stepUpMax: 1.5,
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
  /** Frames longer than dropFactor budgets. */
  drops: number;
  /** Intervals left out as stalls (over outlierMs). Frames that run ahead of the GPU and then wait show as these. */
  skipped: number;
  /** GPU time of the frames' own work, when measured and believable. */
  work: { p50: number; p90: number; count: number } | null;
  /** Wall time of probed frames, render start to their work done, when probed. */
  probe: { p50: number; count: number } | null;
}

export class ResolutionGovernor {
  /** Fraction of the largest pixel ratio, floor..1. */
  private current = 1;
  private lowest = 0.5;
  private readonly samples = new Float64Array(512);
  private readonly sorted = new Float64Array(512);
  private n = 0;
  private sumMs = 0;
  private skipped = 0;
  private windowDrops = 0;
  private readonly work = new Float64Array(512);
  private readonly sortedWork = new Float64Array(512);
  private nWork = 0;
  private readonly probes = new Float64Array(64);
  private nProbe = 0;
  private settleLeftMs: number = ADAPTIVE.settleMs;
  private sinceChangeMs = Infinity;
  private sinceRaiseMs = Infinity;
  private goodMs = 0;
  private probeWaitMs: number = ADAPTIVE.probeWaitMs;
  /** The scale before a raise not yet confirmed by a window. */
  private probeFrom: number | null = null;
  /** The last raise held: the next may follow without waiting. */
  private momentum = false;
  private blindStep: number = ADAPTIVE.stepUp;
  /** Measured cost per full-scale frame (cost / scale²) when the last raise failed, if known. */
  private failNorm: number | null = null;
  /** The latest measured cost per full-scale frame, from any one sample. */
  private lastNorm: number | null = null;
  /** The scale whose raise failed last, until a raise reaches it or things change for the better. */
  private failedScale: number | null = null;
  /** The last window's measured cost and its scale, for a two-point fit of fixed and per-pixel cost. */
  private point: { scale: number; cost: number; ageMs: number } | null = null;
  /** Where the current run of steps down began (or last made frames faster), and whether the last step awaits judgment. */
  private anchor: { scale: number; mean: number } | null = null;
  private judgeDown = false;
  private noDownLeftMs = 0;
  private noGainHoldMs: number = ADAPTIVE.noGainHoldMs;
  private held = false;
  private pending: number | null = null;
  private era = 0;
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

  /**
   * Bumped whenever the scale or the conditions change. Tag a GPU timing with it when the frame is
   * drawn and pass it back with the result, so a late result from another scale is not counted.
   */
  get epoch(): number {
    return this.era;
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
    this.era++;
    this.settleLeftMs = ADAPTIVE.settleMs;
    this.goodMs = 0;
    this.probeWaitMs = ADAPTIVE.probeWaitMs;
    this.probeFrom = null;
    this.momentum = false;
    this.blindStep = ADAPTIVE.stepUp;
    this.failNorm = null;
    this.lastNorm = null;
    this.failedScale = null;
    this.point = null;
    this.sinceRaiseMs = Infinity;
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
      this.failedRaise(null);
      return this.apply(back);
    }
    const p = this.pending;
    this.pending = null;
    return p === null || p === this.current ? null : this.apply(p);
  }

  /**
   * The GPU time of one frame's own work (ms), as it arrives, with the epoch read when that frame
   * was drawn. Ignored if the scale or conditions changed since, or while settling.
   */
  frameWork(ms: number, epoch: number): void {
    if (epoch !== this.era || this.settleLeftMs > 0 || !(ms > 0) || ms > ADAPTIVE.outlierMs) return;
    if (this.nWork < this.work.length) this.work[this.nWork++] = ms;
  }

  /**
   * True when a timed probe would help: below full scale, not held, not settling, and no frame of
   * the window so far missed a refresh (then no raise is coming anyway). Probing costs the frame its
   * overlap of CPU and GPU, so callers do it a few times a second at most.
   */
  get wantsProbe(): boolean {
    return this.current < 1 && !this.held && this.settleLeftMs <= 0 && this.windowDrops === 0;
  }

  /** A probed frame's wall time (ms) from the start of its render to its GPU work done, with the epoch read when it was drawn. */
  frameProbe(ms: number, epoch: number): void {
    if (epoch !== this.era || this.settleLeftMs > 0 || !(ms > 0) || ms > ADAPTIVE.outlierMs) return;
    if (this.nProbe < this.probes.length) this.probes[this.nProbe++] = ms;
    this.lastNorm = ms / (this.current * this.current);
  }

  /** Feed one frame interval (ms). Returns a scale to apply now, or null. */
  frame(intervalMs: number): number | null {
    if (!(intervalMs > 0) || intervalMs > ADAPTIVE.gapMs) {
      this.clearWindow();
      return null;
    }
    this.sinceChangeMs += intervalMs;
    this.sinceRaiseMs += intervalMs;
    if (this.point) this.point.ageMs += intervalMs;
    this.noDownLeftMs = Math.max(0, this.noDownLeftMs - intervalMs);
    if (this.settleLeftMs > 0) {
      this.settleLeftMs -= intervalMs;
      if (this.settleLeftMs <= 0) {
        this.nWork = 0;
        this.nProbe = 0;
      }
      return null;
    }
    if (intervalMs > ADAPTIVE.outlierMs) {
      this.skipped++;
      return null;
    }
    if (this.n < this.samples.length) this.samples[this.n++] = intervalMs;
    this.sumMs += intervalMs;
    if (intervalMs > ADAPTIVE.budgetMs * ADAPTIVE.dropFactor) this.windowDrops++;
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

  private fits(s: WindowStats): boolean {
    return s.p50 <= ADAPTIVE.budgetMs * ADAPTIVE.roomFactor && s.drops <= ADAPTIVE.maxDropShare * s.count;
  }

  /** The frame's cost as measured (GPU timer or probe), if it was. */
  private measured(s: WindowStats): number | null {
    const w = s.work !== null ? s.work.p90 : Infinity;
    const p = s.probe !== null ? s.probe.p50 : Infinity;
    const m = Math.min(w, p);
    return m < Infinity ? m : null;
  }

  private failedRaise(s: WindowStats | null): void {
    const m = s ? this.measured(s) : null;
    this.failNorm = m !== null ? m / (this.current * this.current) : this.lastNorm;
    this.failedScale = this.current;
    this.probeWaitMs = Math.min(ADAPTIVE.probeWaitMaxMs, Math.max(ADAPTIVE.failWaitMs, this.probeWaitMs * 2));
    // Smaller steps from here: the edge is between this scale and the one that failed.
    this.blindStep = Math.max(ADAPTIVE.stepUpMin, 1 + (this.blindStep - 1) / 2);
    this.goodMs = 0;
    this.momentum = false;
  }

  private decide(s: WindowStats): number | null {
    const B = ADAPTIVE.budgetMs;
    const over = s.p90 > B * ADAPTIVE.overFactor;
    const fits = this.fits(s);

    if (this.probeFrom !== null) {
      const from = this.probeFrom;
      this.probeFrom = null;
      // A raise must keep every refresh, not merely stay short of the step-down line, or the two would see-saw.
      if (!fits || (s.work !== null && s.work.p90 > B * ADAPTIVE.fullFactor)) {
        this.failedRaise(s);
        return from;
      }
      // The probe held: the next one need not wait as long.
      this.probeWaitMs = Math.max(ADAPTIVE.probeWaitMs, this.probeWaitMs / 2);
      this.momentum = true;
      if (this.failedScale !== null && this.current >= this.failedScale) this.failedScale = null;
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
        this.momentum = false;
        return a.scale;
      }
    }

    if (over) {
      this.goodMs = 0;
      this.momentum = false;
      if (this.noDownLeftMs > 0 || this.current <= this.lowest + 1e-6 || this.sinceChangeMs < ADAPTIVE.minGapMs) return null;
      // As if every millisecond were pixel work; the fixed part makes this an underestimate, so it never overshoots.
      const f = Math.min(ADAPTIVE.stepDownMax, Math.max(ADAPTIVE.stepDownMin, Math.sqrt((B * 0.9) / s.p90)));
      const next = Math.max(this.lowest, round2(this.current * f));
      if (next >= this.current) return null;
      if (this.sinceRaiseMs < ADAPTIVE.raiseRegretMs) this.probeWaitMs = Math.min(ADAPTIVE.probeWaitMaxMs, Math.max(ADAPTIVE.failWaitMs, this.probeWaitMs * 2));
      this.anchor ??= { scale: this.current, mean: s.mean };
      this.judgeDown = true;
      return next;
    }
    // In budget: the descent is over.
    this.anchor = null;

    if (!fits) {
      this.goodMs = 0;
      this.momentum = false;
      return null;
    }
    this.goodMs += s.durationMs;
    if (this.current >= 1) return null;
    if (!this.momentum && this.sinceChangeMs < ADAPTIVE.minGapMs) return null;

    // The GPU now does far less per pixel than when the last raise failed (another job let go of
    // it, a lighter view): that failure says nothing about now.
    const cur2 = this.current * this.current;
    const measured = this.measured(s);
    if (measured !== null && this.failNorm !== null && measured / cur2 <= 0.75 * this.failNorm) {
      this.probeWaitMs = ADAPTIVE.probeWaitMs;
      this.blindStep = ADAPTIVE.stepUp;
      this.failNorm = null;
      this.failedScale = null;
    }
    // The frame's cost, from above: the mean interval bounds it while frames wait for the GPU (not
    // when they run ahead and then stall); a believable GPU time or a probe is closer.
    let cost = s.skipped === 0 ? s.mean : Infinity;
    if (measured !== null) cost = Math.min(cost, measured);
    const target = B * ADAPTIVE.targetFactor;
    // As if all of it were pixel work, which overstates what more pixels cost, so the raise never overshoots.
    let room = Math.sqrt(target / cost);
    // Two measured windows at different scales split the cost into a fixed part (the CPU's issue
    // time a probe also pays, shadows, capped post passes) and a per-pixel part, a closer prediction.
    const pt = this.point;
    if (measured !== null && pt && pt.ageMs <= 15000 && Math.abs(cur2 - pt.scale * pt.scale) >= 0.1) {
      const perPixel = (measured - pt.cost) / (cur2 - pt.scale * pt.scale);
      if (perPixel > 0) {
        const fixed = Math.min(measured, Math.max(0, measured - perPixel * cur2));
        if (target > fixed) room = Math.max(room, Math.sqrt((target - fixed) / perPixel) / this.current);
      }
    }
    if (measured !== null) this.point = { scale: this.current, cost: measured, ageMs: 0 };
    let next: number;
    let wait: number;
    if (room >= ADAPTIVE.stepUpMin) {
      next = this.current * Math.min(room, ADAPTIVE.stepUpMax);
      if (next >= 0.95 && cost / cur2 <= B * ADAPTIVE.fullFactor) next = 1;
      // A measured room needs no wait, unless a raise failed since (the measure missed something)
      // and nothing has changed for the better.
      wait = this.failedScale !== null ? this.probeWaitMs : 0;
    } else {
      next = this.current * this.blindStep;
      wait = this.probeWaitMs;
    }
    if (!this.momentum && this.goodMs < wait) return null;
    this.goodMs = 0;
    this.momentum = false;
    this.probeFrom = this.current;
    this.sinceRaiseMs = 0;
    return Math.min(1, round2(next));
  }

  private apply(next: number): number {
    this.current = Math.min(1, Math.max(this.lowest, next));
    this.changes++;
    this.era++;
    this.sinceChangeMs = 0;
    this.settleLeftMs = ADAPTIVE.settleMs;
    this.clearWindow();
    return this.current;
  }

  private clearWindow(): void {
    this.n = 0;
    this.sumMs = 0;
    this.nWork = 0;
    this.nProbe = 0;
    this.skipped = 0;
    this.windowDrops = 0;
  }

  private stats(): WindowStats {
    const n = this.n;
    const a = this.sorted.subarray(0, n);
    a.set(this.samples.subarray(0, n));
    a.sort();
    let sum = 0;
    let drops = 0;
    const dropMs = ADAPTIVE.budgetMs * ADAPTIVE.dropFactor;
    for (let i = 0; i < n; i++) {
      sum += a[i];
      if (a[i] > dropMs) drops++;
    }
    const mean = sum / Math.max(1, n);
    let work: WindowStats['work'] = null;
    const m = this.nWork;
    if (m >= ADAPTIVE.minWorkSamples) {
      const w = this.sortedWork.subarray(0, m);
      w.set(this.work.subarray(0, m));
      w.sort();
      const p50 = w[Math.floor(0.5 * (m - 1))];
      // A timer that reports more than the frames take measures something else (queueing, other work).
      if (p50 <= mean * ADAPTIVE.trustFactor) work = { p50, p90: w[Math.floor(0.9 * (m - 1))], count: m };
    }
    let probe: WindowStats['probe'] = null;
    const k = this.nProbe;
    if (k >= ADAPTIVE.minProbeSamples) {
      const w = this.sortedWork.subarray(0, k);
      w.set(this.probes.subarray(0, k));
      w.sort();
      probe = { p50: w[Math.floor(0.5 * (k - 1))], count: k };
    }
    return {
      p50: a[Math.floor(0.5 * (n - 1))],
      p90: a[Math.floor(0.9 * (n - 1))],
      mean,
      durationMs: this.sumMs,
      count: n,
      drops,
      skipped: this.skipped,
      work,
      probe,
    };
  }
}

/**
 * A timed probe (the renderer reads a pixel back) blocks the main thread until the frame's GPU work
 * is done. With the GPU to itself that is about one frame. On a GPU shared with other work, frames
 * queue and a probe waits 30-125 ms, a hitch anyone sees. So:
 * - None for a while after a hold ends. The hold ends half a second into the flight, and the flight
 *   is what everyone is watching.
 * - A probe over budget says there is no room now, and one probe later rarely says more. Each
 *   over-budget probe doubles the wait, up to a minute. Only a run of in-budget probes, or new
 *   conditions (a resize, a new tier: reset()), start the backoff over. A scale change does not: a
 *   busy GPU changes scale several times a minute, and a step down means the frame was over budget.
 */
export const PROBE = {
  /** Least time between two probes. */
  everyMs: 333,
  /**
   * No probe for this long after a hold ends. In bot rounds most flights take 5-11 s; the longest
   * seen took 15 s, and at 12 s its tail still drew probes. A longer flight (a long roll) can still
   * draw one in its tail, where the backoff keeps it rare.
   */
  quietAfterHoldMs: 16000,
  /** The wait after the first over-budget probe, doubled by each one after, up to the max. */
  backoffMs: 1000,
  backoffMaxMs: 60000,
  /** In-budget probes in a row that start the backoff over. One alone can fall between bursts of other work. */
  resetAfter: 3,
  /**
   * A probe that waits for several frames while frames come quickly measures a queue of frames run
   * ahead of the GPU (headless Chrome with the frame-rate limit off), not the frame: none for this long.
   */
  queuedHoldMs: 60000,
};

export class ProbePacer {
  private lastAt = -Infinity;
  private quietUntil = -Infinity;
  private backoffUntil = -Infinity;
  private backoffMs = 0;
  private inBudget = 0;
  private held = false;

  /** The wait the next over-budget probe will double from (0 when in budget). */
  get backoff(): number {
    return this.backoffMs;
  }

  /** New conditions (a resize, a new tier or setting): probe afresh. */
  reset(): void {
    this.backoffUntil = -Infinity;
    this.backoffMs = 0;
    this.inBudget = 0;
  }

  /** The governor's hold changed (or not) at `now`. The end of a hold starts the quiet. */
  setHold(on: boolean, now: number): void {
    if (this.held && !on) this.quietUntil = Math.max(this.quietUntil, now + PROBE.quietAfterHoldMs);
    this.held = on;
  }

  /** True when a probe may run at `now`, as far as pacing goes. The governor's wantsProbe must agree too. */
  due(now: number): boolean {
    return !this.held && now - this.lastAt >= PROBE.everyMs && now >= this.quietUntil && now >= this.backoffUntil;
  }

  /** A probe ran at `now` and took `ms`; `recentMs` is the median of recent frame intervals. */
  probed(now: number, ms: number, recentMs: number): void {
    this.lastAt = now;
    const B = ADAPTIVE.budgetMs;
    if (ms > 3 * B && recentMs < 0.5 * B) {
      this.inBudget = 0;
      this.backoffUntil = Math.max(this.backoffUntil, now + PROBE.queuedHoldMs);
    } else if (ms > B) {
      this.inBudget = 0;
      this.backoffMs = Math.min(PROBE.backoffMaxMs, Math.max(PROBE.backoffMs, this.backoffMs * 2));
      this.backoffUntil = now + this.backoffMs;
    } else if (++this.inBudget >= PROBE.resetAfter) {
      this.backoffMs = 0;
    }
  }
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
