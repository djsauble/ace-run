/**
 * Putting (DESIGN §8). solvePutt finds the heading, launch, and power that carry a perfect putt
 * into the heart of the chains, wind and elevation included, by flying trial putts with the real
 * simulator. makeChance is a small seeded Monte Carlo of human-sized misses through the real throw
 * model and the real basket.
 */
import { BASKET } from '../core/constants';
import { clamp, degToRad, dirToHeading, radToDeg } from '../core/math';
import { createRng, hashSeed, type Rng } from '../core/rng';
import type {
  DifficultyDef, DiscDef, GolferDef, HoleWorld, LieInfo, PuttSolution, ShotSetup, SwingQuality, SwingResult, ThrowResult, Vec3,
  WindField,
} from '../core/types';
import { TUNING } from '../tuning';
import { createBasketCollider } from './basket';
import type { BodyCollider, DiscBody, FlightEmitter } from './colliders';
import { PERFECT } from './predict';
import { simulateThrow, simulateThrowWith } from './sim';
import { computeRelease, perfectSwing, powerForSpeed, releasePoint, topSpeed } from './throwModel';

/** Putts are spin putts, thrown with the backhand grip. */
const PUTT_STYLE = 'backhand';
/** Stop solving when the trial putt passes this close to the aim point (m). */
const TOLERANCE = 0.008;
const MAX_TRIALS = 40;
/** Trial putts fly ideal with this seed, so the same lie always solves the same way. */
const TRIAL_SEED = 1;

/* Basket mouth, for choosing an aim height that clears the band and the tray rim. */
const BAND_CLEAR = BASKET.bandBottom - 0.03;
const RIM_CLEAR = BASKET.trayRimHeight + 0.04;
/** Never aim outside the mouth of the basket, whatever the arrival angle. */
const AIM_MIN = 0.72;
const AIM_MAX = 1.25;
/** Into a stiff headwind a putt may have to start below the line of sight (deg). */
const LOFT_FLOOR = -15;
/** A putt climbing steeper than this at the basket (rad) cannot get into the mouth. */
const MAX_RISE = (20 * Math.PI) / 180;
const windTmp: Vec3 = { x: 0, y: 0, z: 0 };

export interface PuttSolveDetail {
  solution: PuttSolution;
  /** Trial putts flown by the solver. */
  trials: number;
  /** Where the final trial crossed the basket plane: height above the basket ground and offset right (m). */
  height: number;
  lateral: number;
  /** Aim height used (m above the basket ground) and the arrival descent angle (deg, positive down). */
  aimHeight: number;
  descentDeg: number;
  /** False when even full power at the most loft falls short. */
  reachable: boolean;
}

export function solvePutt(world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef): PuttSolution {
  return solvePuttDetailed(world, wind, golfer, disc, lie, difficulty).solution;
}

export function solvePuttDetailed(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef,
): PuttSolveDetail {
  const aim = solveAim(world, wind, golfer, disc, lie);
  const makeChance = puttMakeChance(world, wind, golfer, disc, lie, difficulty, aim.setup, aim.power);
  return {
    solution: { setup: aim.setup, power: aim.power, makeChance, distance: lie.distanceToBasket },
    trials: aim.trials,
    height: aim.height,
    lateral: aim.lateral,
    aimHeight: aim.aimHeight,
    descentDeg: aim.descentDeg,
    reachable: aim.reachable,
  };
}

/* ───────────────────────────── Aim ───────────────────────────── */

interface Aim {
  setup: ShotSetup;
  power: number;
  trials: number;
  height: number;
  lateral: number;
  aimHeight: number;
  descentDeg: number;
  reachable: boolean;
}

/** Where a trial putt crossed the vertical plane through the pole, square to the putt. */
class PlaneProbe implements BodyCollider {
  bx = 0; by = 0; bz = 0;
  ux = 0; uz = -1;
  reached = false;
  height = 0;
  lateral = 0;
  descent = 0;
  speed = 0;
  along = 0;
  endHeight = 0;

  reset(): void {
    this.reached = false;
    this.along = -Infinity;
  }

  step(body: DiscBody): boolean {
    const p = body.pos;
    const s = (p.x - this.bx) * this.ux + (p.z - this.bz) * this.uz;
    this.along = s;
    this.endHeight = p.y - this.by;
    if (s < 0) return false;
    // Back up to the plane along this step's motion.
    const v = body.vel;
    const vs = v.x * this.ux + v.z * this.uz;
    const back = vs > 1e-6 ? s / vs : 0;
    const x = p.x - v.x * back, y = p.y - v.y * back, z = p.z - v.z * back;
    this.reached = true;
    this.height = y - this.by;
    this.lateral = (x - this.bx) * -this.uz + (z - this.bz) * this.ux;
    this.descent = Math.atan2(-v.y, Math.max(1e-6, vs));
    this.speed = body.speed();
    return true;
  }
}

const probe = new PlaneProbe();
const probeList: readonly BodyCollider[] = [probe];

function solveAim(world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo): Aim {
  const pt = TUNING.putt;
  const B = world.basket;
  const top = topSpeed(golfer, disc, PUTT_STYLE, 'putt');
  const pf = lie.powerFactor;

  // Aim from the release point, which itself moves a little with the heading.
  const pos: Vec3 = { x: 0, y: 0, z: 0 };
  let heading = dirToHeading(B.x - lie.position.x, B.z - lie.position.z);
  for (let i = 0; i < 2; i++) {
    releasePoint(golfer, PUTT_STYLE, 'putt', lie.position, heading, pos);
    heading = dirToHeading(B.x - pos.x, B.z - pos.z);
  }
  releasePoint(golfer, PUTT_STYLE, 'putt', lie.position, heading, pos);
  const D = Math.max(0.3, Math.hypot(B.x - pos.x, B.z - pos.z));

  let aimHeight = pt.aimHeightM;
  // A headwind balloons a lofted putt and a tailwind drops it: aim flatter into the wind.
  const ux = Math.sin(heading), uz = -Math.cos(heading);
  const w = wind.sample((pos.x + B.x) / 2, (pos.y + B.y + aimHeight) / 2, (pos.z + B.z) / 2, 0, windTmp);
  const headwind = -(w.x * ux + w.z * uz);
  let loft = clamp(pt.loftBaseDeg + pt.loftPerM * D - pt.loftPerHeadwind * headwind, pt.loftMinDeg, pt.loftMaxDeg);
  const launchFor = (aimH: number) => radToDeg(Math.atan2(B.y + aimH - pos.y, D)) + loft;
  let launch = launchFor(aimHeight);
  let power = initialPower(top, pf, D, B.y + aimHeight - pos.y, launch);

  probe.bx = B.x; probe.by = B.y; probe.bz = B.z;
  const setup: ShotSetup = { discId: disc.id, style: PUTT_STYLE, shot: 'putt', heading, hyzerDeg: 0, launchDeg: launch, noseDeg: 0 };

  // Secant on power for height; heading steps straight off the lateral miss. When power cannot
  // fix the height (pinned at a limit, or the wind turns the slope around), the launch moves.
  let pPrev = NaN, ePrev = NaN;
  let lo = -Infinity, hi = Infinity;
  let eLo = 0, eHi = 0;
  let trials = 0;
  let reachable = true;
  let firmed = 0;
  let lofted = 0;
  let loftLo = -Infinity, loftHi = Infinity;
  let last = { height: 0, lateral: 0, descent: 0, reached: false };
  const restart = () => {
    pPrev = NaN; ePrev = NaN; lo = -Infinity; hi = Infinity;
  };
  while (trials < MAX_TRIALS) {
    setup.heading = heading;
    setup.launchDeg = launch;
    const r = fly(world, wind, golfer, disc, lie, setup, power, heading, D);
    trials++;
    last = r;
    if (r.reached) {
      // Steep arrivals aim lower to clear the band; rising ones aim higher to clear the rim.
      // Damped, so the aim and the power search do not chase each other.
      aimHeight = 0.5 * aimHeight + 0.5 * aimFor(r.descent, pt.aimHeightM);
    }
    const eH = r.reached ? r.height - aimHeight : r.short;
    const eL = r.reached ? r.lateral : 0;
    if (r.reached && Math.abs(eH) < TOLERANCE && Math.abs(eL) < TOLERANCE) {
      // Still climbing hard at the basket: it would meet the cage from below. Lob it instead.
      if (-r.descent > MAX_RISE && loft < pt.loftMaxDeg && lofted < 4) {
        lofted++;
        loft = Math.min(pt.loftMaxDeg, loft + 6);
      } else if (r.speed < pt.minArriveSpeed && loft > LOFT_FLOOR && firmed < 4 && lofted === 0) {
        // A putt that dies into the chains can hang at the front and fall out: firm it up.
        firmed++;
        loft = Math.max(LOFT_FLOOR, loft - pt.firmStepDeg);
      } else {
        break;
      }
      launch = launchFor(aimHeight);
      restart();
      loftLo = -Infinity;
      loftHi = Infinity;
      continue;
    }
    if (r.reached) heading -= Math.atan2(eL, D);

    const slope = Number.isFinite(pPrev) && Math.abs(power - pPrev) > 1e-6 ? (eH - ePrev) / (power - pPrev) : NaN;
    if (!(slope < 0)) {
      if (eH < 0) {
        if (power >= lo) { lo = power; eLo = eH; }
      } else if (power <= hi) {
        hi = power; eHi = eH;
      }
    }
    let next = Number.isFinite(slope) && Math.abs(slope) > 1e-6 ? power - eH / slope : power + (eH < 0 ? 0.12 : -0.08);
    if (Number.isFinite(lo) && Number.isFinite(hi) && !(next > lo && next < hi)) next = (lo + hi) / 2;

    const pinnedHigh = next > 1 && power >= 1 - 1e-9;
    const pinnedLow = next < 0 && power <= 1e-9;
    // A bracket that closes on a jump from short to high is a putt ballooning in the wind.
    const jump = hi - lo < 0.004 && eHi - eLo > 0.3;
    if (pinnedHigh || pinnedLow || jump) {
      // Bracket the loft too, so a big correction cannot swing back and forth.
      if (!jump) {
        if (eH > 0) loftHi = Math.min(loftHi, loft);
        else loftLo = Math.max(loftLo, loft);
      }
      const dl = jump ? -3 : -0.9 * radToDeg(Math.atan2(eH, D));
      let nextLoft = clamp(loft + dl, LOFT_FLOOR, pt.loftMaxDeg);
      if (!(nextLoft > loftLo && nextLoft < loftHi)) nextLoft = (Math.max(loftLo, LOFT_FLOOR) + Math.min(loftHi, pt.loftMaxDeg)) / 2;
      if (Math.abs(nextLoft - loft) < 0.05) {
        if (pinnedHigh && eH < 0) reachable = false;
        break;
      }
      loft = nextLoft;
      launch = launchFor(aimHeight);
      restart();
      continue;
    }
    pPrev = power;
    ePrev = eH;
    power = clamp(next, 0, 1);
    launch = launchFor(aimHeight);
  }
  setup.heading = heading;
  setup.launchDeg = launch;
  return {
    setup,
    power: clamp(power, 0, 1),
    trials,
    height: last.height,
    lateral: last.lateral,
    aimHeight,
    descentDeg: radToDeg(last.descent),
    reachable,
  };
}

/** Trials one fixed-angle power search may fly. */
const POWER_MAX_TRIALS = 12;
const POWER_MIN = 0.05;
/** A power bracket this narrow is as good as the meter can show. */
const POWER_TOL = 0.002;

/**
 * The power that carries a perfect putt into the heart of the chains, wind included, with the
 * setup's own heading and angles held: the solver's power search alone, for a player who changed
 * the launch, hyzer, or nose (DESIGN §8). Resumable, one trial putt per step, deterministic.
 */
export class PuttPowerSearch {
  done = false;
  trials = 0;
  /** False once full power is known to come up short. */
  reachable = true;
  private p: number;
  private bestP: number;
  private bestE = Infinity;
  private aimHeight = TUNING.putt.aimHeightM;
  private pPrev = NaN;
  private ePrev = NaN;
  private lo = -Infinity;
  private hi = Infinity;
  private readonly D: number;

  constructor(
    private readonly world: HoleWorld,
    private readonly wind: WindField,
    private readonly golfer: GolferDef,
    private readonly disc: DiscDef,
    private readonly lie: LieInfo,
    private readonly setup: ShotSetup,
    hint: number | null = null,
  ) {
    const B = world.basket;
    const pos = releasePoint(golfer, setup.style, setup.shot, lie.position, setup.heading, { x: 0, y: 0, z: 0 });
    this.D = Math.max(0.3, Math.hypot(B.x - pos.x, B.z - pos.z));
    const first = hint !== null && Number.isFinite(hint)
      ? hint
      : initialPower(topSpeed(golfer, disc, setup.style, setup.shot), lie.powerFactor, this.D, B.y + this.aimHeight - pos.y, setup.launchDeg);
    this.p = clamp(first, POWER_MIN, 1);
    this.bestP = this.p;
  }

  /** The best power so far; the answer once done. */
  get power(): number {
    return this.bestP;
  }

  get sims(): number {
    return this.trials;
  }

  step(): void {
    if (this.done) return;
    const B = this.world.basket;
    probe.bx = B.x; probe.by = B.y; probe.bz = B.z;
    const power = this.p;
    const r = fly(this.world, this.wind, this.golfer, this.disc, this.lie, this.setup, power, this.setup.heading, this.D);
    this.trials++;
    if (r.reached) this.aimHeight = 0.5 * this.aimHeight + 0.5 * aimFor(r.descent, TUNING.putt.aimHeightM);
    const eH = r.reached ? r.height - this.aimHeight : r.short;
    if (Math.abs(eH) < Math.abs(this.bestE)) {
      this.bestE = eH;
      this.bestP = power;
    }
    if (Math.abs(eH) < TOLERANCE || this.trials >= POWER_MAX_TRIALS) {
      this.done = true;
      return;
    }
    // As in solveAim: a secant on height, kept inside the bracket once there is one.
    const slope = Number.isFinite(this.pPrev) && Math.abs(power - this.pPrev) > 1e-6 ? (eH - this.ePrev) / (power - this.pPrev) : NaN;
    if (!(slope < 0)) {
      if (eH < 0) this.lo = Math.max(this.lo, power);
      else this.hi = Math.min(this.hi, power);
    }
    let next = Number.isFinite(slope) && Math.abs(slope) > 1e-6 ? power - eH / slope : power + (eH < 0 ? 0.12 : -0.08);
    if (Number.isFinite(this.lo) && Number.isFinite(this.hi) && !(next > this.lo && next < this.hi)) next = (this.lo + this.hi) / 2;
    if (next >= 1 && power >= 1 - 1e-9 && eH < 0) {
      this.reachable = false;
      this.done = true;
      return;
    }
    if ((next <= POWER_MIN && power <= POWER_MIN + 1e-9) || this.hi - this.lo < POWER_TOL) {
      this.done = true;
      return;
    }
    this.pPrev = power;
    this.ePrev = eH;
    this.p = clamp(next, POWER_MIN, 1);
  }
}

/** Run a fixed-angle putt power search to the end. */
export function solvePuttPower(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, setup: ShotSetup, hint: number | null = null,
): { power: number; trials: number; reachable: boolean } {
  const s = new PuttPowerSearch(world, wind, golfer, disc, lie, setup, hint);
  while (!s.done) s.step();
  return { power: s.power, trials: s.trials, reachable: s.reachable };
}

/** Ballistic first guess, with lift carrying about 40% of the weight. */
function initialPower(top: number, pf: number, D: number, rise: number, launchDeg: number): number {
  const th = degToRad(launchDeg);
  const g = 9.81 * 0.6;
  const den = 2 * Math.cos(th) * Math.cos(th) * (D * Math.tan(th) - rise);
  const v = den > 1e-3 ? Math.sqrt((g * D * D) / den) : top;
  return clamp(powerForSpeed(top, v, pf), 0.02, 1);
}

/** Aim height for an arrival angle: the heart, unless the band or the tray rim is in the way. */
function aimFor(descent: number, heart: number): number {
  // Lead: how far ahead of the pole the disc's leading edge meets the band. Near: the near rim.
  const lead = BASKET.bandRadius + 0.13;
  const near = BASKET.trayRadius + 0.11;
  const tan = Math.tan(descent);
  const top = BAND_CLEAR - lead * Math.max(0, tan);
  const bottom = RIM_CLEAR - near * tan;
  const h = top < bottom ? (top + bottom) / 2 : clamp(heart, bottom, top);
  return clamp(h, AIM_MIN, AIM_MAX);
}

interface Trial { reached: boolean; height: number; lateral: number; descent: number; speed: number; short: number }

function fly(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, setup: ShotSetup, power: number,
  heading: number, D: number,
): Trial {
  probe.ux = Math.sin(heading);
  probe.uz = -Math.cos(heading);
  const release = computeRelease({ golfer, disc, setup, swing: perfectSwing(Math.max(0, power)), lie, difficulty: PERFECT, seed: TRIAL_SEED });
  simulateThrowWith(world, wind, disc, release, { seed: TRIAL_SEED, ideal: true, stopAtGround: true, maxTime: 2 + D / 4, sampleHz: 10 }, probeList);
  // Short: how far it fell short (m) and how low it ended, as one negative number.
  const short = Math.min(-0.05, probe.endHeight - TUNING.putt.aimHeightM - 1.5 * Math.max(0, -probe.along));
  return { reached: probe.reached, height: probe.height, lateral: probe.lateral, descent: probe.descent, speed: probe.speed, short };
}

/* ───────────────────────────── Make chance ───────────────────────────── */

/** The basket, watched: did it hold the disc? Also ends a putt early once it has clearly missed. */
class Watch implements BodyCollider {
  basket: BodyCollider | null = null;
  held = false;
  missed = false;
  bx = 0; bz = 0; by = 0;
  ux = 0; uz = -1;

  reset(): void {
    this.held = false;
    this.missed = false;
    this.basket?.reset?.();
  }

  step(body: DiscBody, dt: number, t: number, rng: Rng, emit: FlightEmitter): boolean {
    if (this.basket!.step(body, dt, t, rng, emit)) {
      this.held = true;
      return true;
    }
    const p = body.pos;
    const s = (p.x - this.bx) * this.ux + (p.z - this.bz) * this.uz;
    // Well past the basket, or wide of it and still going: a miss.
    if (s > 0.8 || (s > -0.6 && Math.abs((p.x - this.bx) * -this.uz + (p.z - this.bz) * this.ux) > 1.2)) {
      this.missed = true;
      return true;
    }
    return false;
  }
}

const watch = new Watch();
const watchList: readonly BodyCollider[] = [watch];

/**
 * Chance this golfer holes the putt at this difficulty: a seeded Monte Carlo of human-sized
 * timing and power misses through computeRelease and the real basket. The same draws serve every
 * call, so the number moves smoothly with distance, attributes, and difficulty.
 */
export function puttMakeChance(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef,
  setup: ShotSetup, power: number, samples = TUNING.putt.makeChanceSamples,
): number {
  const B = world.basket;
  watch.basket = createBasketCollider(world);
  watch.bx = B.x; watch.by = B.y; watch.bz = B.z;
  watch.ux = Math.sin(setup.heading);
  watch.uz = -Math.cos(setup.heading);
  const D = lie.distanceToBasket;
  let made = 0;
  for (let i = 0; i < samples; i++) {
    const release = computeRelease({ golfer, disc, setup, swing: chanceSwing(i, power, difficulty), lie, difficulty, seed: hashSeed('puttRelease', i) });
    simulateThrowWith(world, wind, disc, release, { seed: hashSeed('puttSim', i), stopAtGround: true, maxTime: 3 + D / 4, sampleHz: 10 }, watchList);
    if (watch.held) made++;
  }
  watch.basket = null;
  return made / samples;
}

/**
 * The human swing behind makeChance sample `i`: a press off by a casual player's timing spread
 * and a power press off by their power spread.
 */
export function chanceSwing(i: number, power: number, difficulty: DifficultyDef): SwingResult {
  const pt = TUNING.putt;
  const sw = TUNING.swing;
  const goodMs = sw.goodMs * difficulty.sweetSpot;
  const perfectMs = sw.perfectMs * difficulty.sweetSpot;
  const rng = createRng(hashSeed('puttChance', i));
  const ms = rng.gauss() * pt.chanceTimingSdMs;
  return {
    mechanic: 'threeClick',
    power: clamp(power + rng.gauss() * pt.chancePowerSd, 0, sw.maxPower),
    timing: clamp(ms / goodMs, -sw.timingClamp, sw.timingClamp),
    path: 0,
    tempo: 0,
    quality: quality(Math.abs(ms), perfectMs, goodMs, sw.okLimit),
  };
}

/** The putts behind makeChance, flown in full with the basket. For tools and debug views. */
export function puttSpread(
  world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef,
  setup: ShotSetup, power: number, samples = TUNING.putt.makeChanceSamples,
): ThrowResult[] {
  const out: ThrowResult[] = [];
  for (let i = 0; i < samples; i++) {
    const release = computeRelease({ golfer, disc, setup, swing: chanceSwing(i, power, difficulty), lie, difficulty, seed: hashSeed('puttRelease', i) });
    out.push(simulateThrow(world, wind, disc, release, { seed: hashSeed('puttSim', i), maxTime: 8 }));
  }
  return out;
}

function quality(absMs: number, perfectMs: number, goodMs: number, okLimit: number): SwingQuality {
  if (absMs <= perfectMs) return 'perfect';
  if (absMs <= goodMs) return 'good';
  return absMs / goodMs <= okLimit ? 'ok' : 'poor';
}
