/**
 * The power tick for a setup the caddie did not pick (DESIGN §8): the swing power at which a perfect
 * throw of this disc, style, shot, and angles comes to rest as far from the lie as the target is.
 * Range, not the point: the player may aim anywhere, and the tick should not wander as they turn.
 *
 * Resumable: each step() flies one predictFlight, so a caller without a worker can spread a solve
 * over frames. Guesses come from the speed power law, then secants, then a bracket that is cut
 * until it is narrow. Range is not always monotone in power (trunks, skips, rollers): past the
 * farthest throw it may fall, so the search brackets only below that peak, looks beside the peak
 * when nothing reaches, and answers with the best point it flew. A short full power means out of
 * reach at once only when its flight is clear and a lower look says range is still climbing or the
 * target is far past it; otherwise it looks lower down, then just below a blocked full power, before
 * it settles for full power. Deterministic.
 */
import { dist2D } from '../core/math';
import type { DiscDef, FlightPrediction, GolferDef, HoleWorld, LieInfo, ShotSetup, WindField } from '../core/types';
import { TUNING } from '../tuning';
import { predictFlight } from './predict';

export const SOLVE_MIN_POWER = 0.05;
export const SOLVE_MAX_POWER = 1;
/** Simulations one solve may fly. */
export const SOLVE_MAX_SIMS = 12;
/** Close enough: the rest within this of the target's range (m)... */
export const SOLVE_TOL_M = 0.5;
/** ...or the bracket this narrow in power. */
export const SOLVE_TOL_POWER = 0.005;
/** Full power short: one look at this power before calling the target out of reach. */
const SOLVE_PROBE_POWER = 0.6;
/**
 * Full power short but blocked, or not clearly out of reach after the lower look: fly these too before
 * settling for full power. A trunk or a roller curling off can make a lower power the farthest.
 */
const SOLVE_LOOK_POWERS = [0.85, 0.7];
/** Skip a look this close to a power already flown. */
const SOLVE_LOOK_GAP = 0.03;
/**
 * Clear full power is out of reach when the target lies beyond this many times the farther of its
 * range and the lower look's range scaled to full power. On real holes, the farthest throw below a
 * clear full power came to at most about 1.35 times that.
 */
const SOLVE_REACH_SLACK = 1.5;
/**
 * Clear full power is out of reach, too, when the lower look went less than this share of its range:
 * on real holes, a lower power went more than 3 m farther in about 1 such setup in 20.
 */
const SOLVE_RISING = 0.6;
/** Search just below a clear full power only when the highest look came this close to its range. */
const SOLVE_TOP_NEAR = 0.9;
/** Stop halving the gap below full power at this width: three halvings above 0.85. */
const SOLVE_TOP_GAP = 0.02;

/** A power search that runs one simulation per step. */
export interface PowerSearch {
  readonly done: boolean;
  /** The best power so far; the answer once done. */
  readonly power: number;
  readonly sims: number;
  step(): void;
}

export interface RangeSearchResult {
  power: number;
  sims: number;
  /** Range of the rest at `power` minus the target's range (m): negative is short. */
  error: number;
  /** The flight at `power`, in the search's wind. */
  prediction: FlightPrediction;
  /** Why it stopped: close enough, the bracket too narrow to split, at a power bound, or out of simulations. */
  reason: StopReason;
}

export type StopReason = 'range' | 'power' | 'bound' | 'sims';

interface Point { p: number; f: number; prediction: FlightPrediction }

export class RangeSearch implements PowerSearch {
  private readonly pts: Point[] = [];
  private next: number;
  private finished = false;
  private reason: StopReason = 'sims';
  private lastWidth: number | null = null;
  private stalled = 0;

  constructor(
    private readonly world: HoleWorld,
    private readonly wind: WindField | null,
    private readonly golfer: GolferDef,
    private readonly disc: DiscDef,
    private readonly setup: ShotSetup,
    private readonly lie: LieInfo,
    /** Horizontal distance from the lie to the target (m). */
    private readonly range: number,
    private readonly hint: number | null = null,
  ) {
    // Without a hint, full power first: it says at once whether the target is in reach.
    this.next = clampPower(hint !== null && Number.isFinite(hint) ? hint : SOLVE_MAX_POWER);
  }

  get done(): boolean {
    return this.finished;
  }

  get sims(): number {
    return this.pts.length;
  }

  get power(): number {
    return this.best()?.p ?? this.next;
  }

  /** The answer, with the flight at that power. Null before the first step. */
  result(): RangeSearchResult | null {
    const b = this.best();
    return b ? { power: b.p, sims: this.pts.length, error: b.f, prediction: b.prediction, reason: this.reason } : null;
  }

  step(): void {
    if (this.finished) return;
    const p = this.next;
    const prediction = predictFlight(this.world, this.wind, this.golfer, this.disc, this.setup, p, this.lie);
    const lp = this.lie.position;
    const f = dist2D(lp.x, lp.z, prediction.rest.x, prediction.rest.z) - this.range;
    this.pts.push({ p, f, prediction });
    if (Math.abs(f) <= SOLVE_TOL_M || this.pts.length >= SOLVE_MAX_SIMS) {
      this.reason = Math.abs(f) <= SOLVE_TOL_M ? 'range' : 'sims';
      this.finished = true;
      return;
    }
    const n = this.guess();
    if (n === null) this.finished = true;
    else this.next = n;
  }

  /** The next power to fly, or null when nothing more can be learned. */
  private guess(): number | null {
    const sorted = [...this.pts].sort((a, b) => a.p - b.p);
    // The farthest throw so far. Past it range falls with power (a roller curling off, a trunk), so
    // brackets are looked for on the rising side only.
    let peak = sorted[0];
    for (const q of sorted) if (q.f > peak.f) peak = q;
    const top = sorted.indexOf(peak);
    const best = this.best()!;
    let pair: [Point, Point] | null = null;
    for (let i = 0; i < top; i++) {
      const a = sorted[i], b = sorted[i + 1];
      if (!(a.f < 0 && b.f >= 0)) continue;
      if (!pair || a === best || b === best) pair = [a, b];
    }
    if (pair) {
      const [a, b] = pair;
      const w = b.p - a.p;
      if (w < SOLVE_TOL_POWER) return this.stop('power');
      // Range bends with power, so a chord across a wide bracket guesses badly. Guess from the two
      // nearest points instead, and halve the bracket when that lands outside it or stops shrinking it.
      let p = this.localGuess(best);
      const halving = this.lastWidth === null || w <= 0.5 * this.lastWidth;
      if (!(p > a.p && p < b.p) || (!halving && this.stalled++ > 0)) {
        p = (a.p + b.p) / 2;
        this.stalled = 0;
      }
      this.lastWidth = w;
      return p;
    }
    if (peak.f >= 0) {
      // Long all the way up the rising side: come down from its lowest point.
      const low = sorted[0];
      if (low.p <= SOLVE_MIN_POWER) return this.stop('bound');
      return this.toward(low, clampPower(this.localGuess(low)));
    }
    // Nothing reaches yet.
    const right = sorted[top + 1];
    if (!right) {
      if (peak.p < SOLVE_MAX_POWER) return this.toward(peak, clampPower(this.localGuess(peak)));
      // Full power is the farthest yet and short. It is not always the farthest there is: look lower
      // down, unless a clear flight says the target is well beyond any power.
      let low: Point | null = null;
      for (const q of sorted) if (q.p <= SOLVE_PROBE_POWER) low = q;
      if (!low) return SOLVE_PROBE_POWER;
      if (!peak.prediction.blocked && !low.prediction.blocked && this.clearlyOutOfReach(peak, low)) return this.stop('bound');
      for (const p of SOLVE_LOOK_POWERS) if (!sorted.some((q) => Math.abs(q.p - p) < SOLVE_LOOK_GAP)) return p;
      // Still the farthest. A better power often sits just below a blocked full power, or below a full
      // power that the highest look nearly matched: halve the gap above that look.
      const below = sorted[top - 1];
      const near = below.f + this.range >= SOLVE_TOP_NEAR * (peak.f + this.range);
      if (!(peak.prediction.blocked || near) || peak.p - below.p < SOLVE_TOP_GAP) return this.stop('bound');
      return (below.p + peak.p) / 2;
    }
    // Range falls off past the peak: look for more beside it, on the side of the farther neighbour.
    // Below a peak nobody has flown, step down once the gap above it is small.
    const left = top > 0 ? sorted[top - 1] : null;
    const rightGap = right.p - peak.p;
    if (!left) {
      if (rightGap > 0.2) return (peak.p + right.p) / 2;
      if (peak.p <= SOLVE_MIN_POWER) return this.stop('bound');
      return this.toward(peak, clampPower(peak.p - Math.max(rightGap, 0.1)));
    }
    if (left.f > right.f || rightGap < SOLVE_TOL_POWER) return this.toward(peak, (left.p + peak.p) / 2);
    return (peak.p + right.p) / 2;
  }

  /**
   * True when a clear full power is out of reach without more looks: range still climbs steeply from
   * the lower look, or the target lies well past full power's range and the lower look's range scaled
   * up to full power.
   */
  private clearlyOutOfReach(full: Point, low: Point): boolean {
    const fullRange = full.f + this.range, lowRange = low.f + this.range;
    if (lowRange < SOLVE_RISING * fullRange) return true;
    const scaled = rangeAt(low.p, lowRange, full.p);
    return this.range > SOLVE_REACH_SLACK * Math.max(fullRange, scaled);
  }

  /** Fly `p` next, unless it is too close to `from` to learn anything. */
  private toward(from: Point, p: number): number | null {
    return Math.abs(p - from.p) < SOLVE_TOL_POWER ? this.stop('power') : p;
  }

  private stop(reason: StopReason): null {
    this.reason = reason;
    return null;
  }

  /** A secant through `from` and the next nearest point when range rises with power there, else the power law from `from`. */
  private localGuess(from: Point): number {
    let other: Point | null = null;
    for (const q of this.pts) {
      if (q === from || Math.abs(q.p - from.p) < 1e-6) continue;
      if (!other || Math.abs(q.f) < Math.abs(other.f)) other = q;
    }
    if (other) {
      const slope = (from.f - other.f) / (from.p - other.p);
      if (slope > 1) return from.p - from.f / slope;
    }
    return powerLaw(from.p, from.f + this.range, this.range);
  }

  /** Least miss; among points inside the tolerance, the one nearest the hint. */
  private best(): Point | null {
    let b: Point | null = null;
    for (const q of this.pts) if (!b || Math.abs(q.f) < Math.abs(b.f)) b = q;
    if (!b || this.hint === null || Math.abs(b.f) > SOLVE_TOL_M) return b;
    const h = this.hint;
    for (const q of this.pts) if (Math.abs(q.f) <= SOLVE_TOL_M && Math.abs(q.p - h) < Math.abs(b.p - h)) b = q;
    return b;
  }
}

/** Run a range search to the end. */
export function solvePower(
  world: HoleWorld, wind: WindField | null, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, lie: LieInfo, range: number,
  hint: number | null = null,
): RangeSearchResult {
  const s = new RangeSearch(world, wind, golfer, disc, setup, lie, range, hint);
  while (!s.done) s.step();
  return s.result()!;
}

/** Distance grows as release speed to the caddie's exponent; release speed is floor + span × power. */
function powerLaw(p: number, got: number, want: number): number {
  const th = TUNING.throw;
  const frac = (th.swingFloor + th.swingSpan * p) * Math.pow(Math.max(0.5, want) / Math.max(0.5, got), 1 / TUNING.caddie.speedExponent);
  return (frac - th.swingFloor) / th.swingSpan;
}

/** The power law the other way: the range at power `to`, given range `got` at power `from`. */
function rangeAt(from: number, got: number, to: number): number {
  const th = TUNING.throw;
  return got * Math.pow((th.swingFloor + th.swingSpan * to) / (th.swingFloor + th.swingSpan * from), TUNING.caddie.speedExponent);
}

function clampPower(p: number): number {
  return Math.max(SOLVE_MIN_POWER, Math.min(SOLVE_MAX_POWER, p));
}
