/**
 * What a pad's Gamepad.timestamp means, learned from the pad itself.
 *
 * The spec says the timestamp is when the data last changed, on the performance.now() clock. Real
 * browsers differ: some stamp every backend poll or every HID report whether or not anything moved,
 * and a pad may report 0 or a clock from another origin. Each read of the pad is fed here, and the
 * pad is dated by what its stamp has been seen to do:
 *
 * - 'stamp': the stamp moves only with new data. An edge happened at the stamp.
 * - 'poll': the stamp moves with nothing new, so it marks when the data was read. An edge happened
 *   after the last data that did not show it and before the first that did: the middle of the two
 *   stamps.
 * - 'sample': no usable stamp. An edge happened between our two reads: their middle.
 *
 * Until a pad shows otherwise its stamp is trusted to mark changes, but each edge is still checked
 * against our own reads, so a stamp that cannot be right falls back to the read times.
 */

export type PadDating = 'stamp' | 'poll' | 'sample';

/** How many recent stamp moves the mode is decided from. */
const WINDOW = 64;
/** A stamp this far past our read is rounding between the two clocks. */
const SLACK_MS = 1;
/** New data older than this before our previous read is not on our clock. */
const MAX_LAG_MS = 50;
/** Stamp steps longer than this are pauses in the data, not a run of polls. */
const RUN_MAX_MS = 25;
/** Run steps needed before the polling interval is trusted. */
const RUN_MIN = 8;
/**
 * The smallest steady run step: a reader that misses a poll now and then makes some steps two polls
 * long, so a low quantile rather than the median.
 */
const RUN_QUANTILE = 0.2;

/** Fixed-size ring of numbers, for medians and counts over the recent past. */
class Ring {
  private buf: Float64Array;
  private n = 0;
  private i = 0;
  constructor(size: number) {
    this.buf = new Float64Array(size);
  }
  push(v: number): void {
    this.buf[this.i] = v;
    this.i = (this.i + 1) % this.buf.length;
    if (this.n < this.buf.length) this.n++;
  }
  get length(): number {
    return this.n;
  }
  sum(): number {
    let s = 0;
    for (let k = 0; k < this.n; k++) s += this.buf[k];
    return s;
  }
  median(): number {
    if (this.n === 0) return NaN;
    const a = Array.from(this.buf.subarray(0, this.n)).sort((x, y) => x - y);
    return a[(this.n - 1) >> 1];
  }
  /** The q quantile, sorted in `scratch` (at least as long as the ring), so it allocates nothing. */
  quantile(q: number, scratch: Float64Array): number {
    const n = this.n;
    if (n === 0) return NaN;
    for (let k = 0; k < n; k++) {
      const v = this.buf[k];
      let j = k;
      while (j > 0 && scratch[j - 1] > v) {
        scratch[j] = scratch[j - 1];
        j--;
      }
      scratch[j] = v;
    }
    return scratch[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];
  }
  clear(): void {
    this.n = this.i = 0;
  }
}

export class PadClock {
  /** When the edge first seen in the last read happened (performance.now() ms). */
  edgeAt = NaN;
  /** Half the width of the window that edge lies in (ms): how sure edgeAt is. */
  edgeSpread = NaN;
  /** The moment the last read's data describes, or NaN if it held nothing new. */
  dataAt = NaN;

  private prevAt = -1;
  private prevStamp = NaN;
  private everValid = false;
  /** Per forward stamp move: 1 if nothing we can see changed. */
  private idle = new Ring(WINDOW);
  /** Per forward stamp move: 1 if it could not be on our clock. */
  private off = new Ring(WINDOW);
  /** Per read that showed a change: 1 if the stamp did not move with it. */
  private stuck = new Ring(16);
  private steps = new Ring(WINDOW);
  private gaps = new Ring(WINDOW);
  private lags = new Ring(WINDOW);
  /** Stamp steps between new data seen in a run, as a moving stick gives them. For reports only. */
  private runs = new Ring(WINDOW);
  private readonly scratch = new Float64Array(WINDOW);
  /** The stamp-mode interval as of the last change to `runs`; NaN to work it out again. */
  private runStep = NaN;

  /**
   * One read of the pad at `at`, carrying the pad's `stamp`. `changed` is whether anything in the
   * read differs from the one before. Sets edgeAt, edgeSpread, and dataAt for this read.
   */
  read(at: number, stamp: number, changed: boolean): void {
    const prevAt = this.prevAt;
    const prevStamp = this.prevStamp;
    const valid = Number.isFinite(stamp) && stamp > 0;
    if (valid) this.everValid = true;
    // A stamp's first valid value counts as a move: a pad listed before its first input reports 0.
    const forward = valid && (!Number.isFinite(prevStamp) || stamp > prevStamp);
    let on = false;
    if (forward) {
      on = stamp <= at + SLACK_MS && (prevAt < 0 || stamp >= prevAt - MAX_LAG_MS);
      this.off.push(on ? 0 : 1);
      if (on) {
        this.idle.push(changed ? 0 : 1);
        this.lags.push(at - stamp);
        if (!changed && Number.isFinite(prevStamp)) this.steps.push(stamp - prevStamp);
        if (changed && Number.isFinite(prevStamp) && stamp - prevStamp <= RUN_MAX_MS) {
          this.runs.push(stamp - prevStamp);
          this.runStep = NaN;
        }
      }
    }
    if (changed && prevAt >= 0) this.stuck.push(forward ? 0 : 1);
    if (prevAt >= 0) this.gaps.push(at - prevAt);

    const mode = this.mode();
    const upper = Math.min(stamp, at);
    if (prevAt < 0) {
      // The first read: a pad that appears with a button down was revealed by that press.
      const near = valid && stamp <= at + SLACK_MS && stamp >= at - MAX_LAG_MS;
      this.edgeAt = mode !== 'sample' && near ? upper : at;
      this.edgeSpread = 0;
      this.dataAt = at;
    } else if (mode === 'stamp' && forward && on) {
      this.edgeAt = upper;
      this.edgeSpread = 0;
      this.dataAt = upper;
    } else if (mode === 'poll' && forward && on) {
      // The data before showed nothing, and it was at most one poll old when we read it.
      const poll = this.pollMs();
      const before = Number.isFinite(prevStamp) ? prevStamp : prevAt;
      const lo = Math.min(upper, Math.max(before, Number.isFinite(poll) ? prevAt - poll : before));
      this.edgeAt = (lo + upper) / 2;
      this.edgeSpread = (upper - lo) / 2;
      this.dataAt = upper;
    } else {
      this.edgeAt = (prevAt + at) / 2;
      this.edgeSpread = (at - prevAt) / 2;
      // A stamp that marks changes and did not move: the data still holds now. A poll stamp that
      // did not move: this is the same data as before.
      this.dataAt = mode === 'poll' && valid && !forward ? NaN : at;
    }

    this.prevAt = at;
    if (valid) this.prevStamp = stamp;
  }

  mode(): PadDating {
    if (!this.everValid) return 'sample';
    const moves = this.off.length;
    const off = this.off.sum();
    if (off >= 2 && off * 2 >= moves) return 'sample';
    if (this.stuck.sum() >= 2) return 'sample';
    const idle = this.idle.sum();
    if (idle >= 2 && idle * 4 >= this.idle.length) return 'poll';
    return 'stamp';
  }

  /** Median step of the stamp when it moved with nothing new: the pad's own polling interval (ms). */
  pollMs(): number {
    return this.steps.median();
  }

  /**
   * The browser's polling interval for this pad (ms), as its stamps show it: the steady smallest step
   * between new data in a run ('stamp'), or between stamps with nothing new ('poll'). NaN until known.
   * Reported only: no press is dated by it.
   */
  intervalMs(): number {
    const m = this.mode();
    if (m === 'poll') return this.pollMs();
    if (m !== 'stamp' || this.runs.length < RUN_MIN) return NaN;
    if (Number.isNaN(this.runStep)) this.runStep = this.runs.quantile(RUN_QUANTILE, this.scratch);
    return this.runStep;
  }

  /** Median gap between our reads (ms). */
  readGapMs(): number {
    return this.gaps.median();
  }

  /** Median of our read time minus the stamp, at reads where the stamp moved (ms). */
  lagMs(): number {
    return this.lags.median();
  }

  reset(): void {
    this.prevAt = -1;
    this.prevStamp = NaN;
    this.everValid = false;
    this.edgeAt = this.edgeSpread = this.dataAt = NaN;
    for (const r of [this.idle, this.off, this.stuck, this.steps, this.gaps, this.lags, this.runs]) r.clear();
    this.runStep = NaN;
  }
}
