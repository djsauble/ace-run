/**
 * Putting numbers (DESIGN §6 and §8). Read by physics/throwModel and physics/putt.
 * put = attrBase − attrSlope × putting, and f(t), E, and N, are shared with throwTuning.
 */
export interface PuttTuning {
  /** Putts ignore vDrive and top out here (m/s). */
  maxSpeed: number;
  /** Spin ratio for putts, before the seeded spread in throwTuning.spinSpread. */
  spinRatio: number;
  /** Heading error (deg): E × put × headingTimingDeg × f(swing.timing) × −spinSign, plus N × put × gauss × headingNoiseDeg. */
  headingTimingDeg: number;
  headingNoiseDeg: number;
  /** Hyzer, launch, and nose spreads (deg): N × put × gauss × these. Putts take no timing term on these. */
  hyzerNoiseDeg: number;
  launchNoiseDeg: number;
  noseNoiseDeg: number;
  /** Speed spread (fraction): N × put × gauss × this. */
  speedNoise: number;
  /** Off-axis wobble on a putt is small (rad/s per unit of |timing|). */
  wobblePerTiming: number;
  /** Monte Carlo samples for makeChance. Small, because the caddie calls this often. */
  makeChanceSamples: number;
  /**
   * The human behind makeChance: one sigma of the release press (ms) and of the power press
   * (fraction of full power). The casual bot persona's numbers.
   */
  chanceTimingSdMs: number;
  chancePowerSd: number;
  /** Where solvePutt aims: height above the basket ground point (m), the heart of the chains. */
  aimHeightM: number;
  /**
   * Loft above the line of sight to the target (deg): loftBaseDeg + loftPerM × distance. More loft
   * is a softer, slower putt that arrives steeper. The solver adds loft when a putt needs more than
   * full power and takes it away below zero power.
   */
  loftBaseDeg: number;
  loftPerM: number;
  /** Loft taken off per m/s of headwind along the putt (deg); a tailwind adds it. */
  loftPerHeadwind: number;
  loftMinDeg: number;
  loftMaxDeg: number;
  /** A solved putt slower than this at the basket (m/s) is flattened by firmStepDeg and solved again. */
  minArriveSpeed: number;
  firmStepDeg: number;
}

export const puttTuning: PuttTuning = {
  maxSpeed: 16,
  spinRatio: 0.42,
  // Balance pass: a little less from the press and a little more from the golfer, so a shaky
  // first-timer is not punished twice while casual putting stays in its 65-80% band in circle 1.
  // Pass 2 takes a little more off the press, so a first-timer's late release misses by less.
  headingTimingDeg: 1.4,
  headingNoiseDeg: 1.4,
  hyzerNoiseDeg: 1.5,
  launchNoiseDeg: 0.6,
  noseNoiseDeg: 0.5,
  speedNoise: 0.02,
  wobblePerTiming: 1,
  makeChanceSamples: 48,
  chanceTimingSdMs: 45,
  // A casual 45 ms power-press miss on the slower putt meter (1.25 s / 1.6 s of 0.045), as the bots press it.
  chancePowerSd: 0.035,
  aimHeightM: 1.12,
  // Balance pass 2: flatter putts. A lofted putt drops so far that a small power miss lands in
  // the cage or over the band: circle 2 fell under 18%, and a firm 3 m putt sailed the chains.
  loftBaseDeg: 8,
  loftPerM: 0.15,
  loftPerHeadwind: 1.2,
  loftMinDeg: 3,
  loftMaxDeg: 35,
  minArriveSpeed: 5.5,
  firmStepDeg: 3,
};
