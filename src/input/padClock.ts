/**
 * When a pad's press happened, and what moment each read of the pad describes, from our reads and
 * the pad's Gamepad.timestamp.
 *
 * The spec says the timestamp is when the data last changed, on the performance.now() clock. Real
 * browsers differ: some stamp every backend poll or every HID report whether or not anything moved,
 * and a pad may report 0 or a clock from another origin.
 *
 * Presses: a press is dated at the pad's stamp when the stamp moved in the read that showed it and
 * lies between that read and the one before. The first time the stamp is seen to move in a read where
 * nothing the game reads changed, the pad's stamp is taken not to be a record of changes, for as long
 * as the pad stays connected: from then on its presses are dated at the middle of the two reads around
 * them. A pad's first read dates a press at the read.
 *
 * Stick readings are placed by what the stamp has done over its last moves (mode()):
 *
 * - 'stamp': the stamp moves only with new data, so a reading is placed at its stamp.
 * - 'poll': the stamp moves with nothing new, so it marks when the data was read; a reading whose
 *   stamp did not move repeats the one before.
 * - 'sample': no usable stamp. A reading is placed at our read.
 */

/** How a press was dated: at the pad's stamp, or at the middle of our two reads around it. */
export type PadDating = 'stamp' | 'reads';
/** What the stamp has done over its recent moves, for placing stick readings and for reports. */
export type StampMode = 'stamp' | 'poll' | 'sample';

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
  /** When a press first seen in the last read happened (performance.now() ms). */
  edgeAt = NaN;
  /** Half the width of the window that press lies in (ms): how sure edgeAt is. */
  edgeSpread = NaN;
  /** How edgeAt was found. */
  edgeBy: PadDating = 'reads';
  /**
   * The stamp has moved in a read where nothing the game reads changed: it is not a record of changes,
   * so presses are dated between reads. Never cleared while the pad stays connected.
   */
  stampMovesAlone = false;
  /** The moment the last read's data describes, or NaN if it held nothing new. */
  dataAt = NaN;

  private prevAt = -1;
  private prevStamp = NaN;
  /** The last read's stamp as read, valid or not. */
  private lastStamp = NaN;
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
   * One read of the pad at `at`, carrying the pad's `stamp`. `changed` is whether anything in the raw
   * read differs from the one before; `shown` whether anything the game reads does (its buttons and
   * its two sticks). Sets edgeAt, edgeSpread, edgeBy, and dataAt for this read.
   */
  read(at: number, stamp: number, changed: boolean, shown: boolean): void {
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
    if (prevAt < 0) this.dataAt = at;
    else if (mode !== 'sample' && forward && on) this.dataAt = upper;
    // A stamp that marks changes and did not move: the data still holds now. A poll stamp that did
    // not move: this is the same data as before.
    else this.dataAt = mode === 'poll' && valid && !forward ? NaN : at;

    if (prevAt < 0) {
      this.edgeAt = at;
      this.edgeSpread = 0;
      this.edgeBy = 'reads';
    } else if (!this.stampMovesAlone && Number.isFinite(stamp) && stamp !== this.lastStamp && stamp > prevAt && stamp <= at) {
      this.edgeAt = stamp;
      this.edgeSpread = 0;
      this.edgeBy = 'stamp';
    } else {
      this.edgeAt = (prevAt + at) / 2;
      this.edgeSpread = (at - prevAt) / 2;
      this.edgeBy = 'reads';
    }
    // Only a forward move counts: a clock that restarts (a reconnect) says nothing about polls.
    if (!shown && Number.isFinite(stamp) && Number.isFinite(this.lastStamp) && stamp > this.lastStamp) this.stampMovesAlone = true;
    this.lastStamp = stamp;

    this.prevAt = at;
    if (valid) this.prevStamp = stamp;
  }

  mode(): StampMode {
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
    this.lastStamp = NaN;
    this.stampMovesAlone = false;
    this.everValid = false;
    this.edgeAt = this.edgeSpread = this.dataAt = NaN;
    this.edgeBy = 'reads';
    for (const r of [this.idle, this.off, this.stuck, this.steps, this.gaps, this.lags, this.runs]) r.clear();
    this.runStep = NaN;
  }
}
