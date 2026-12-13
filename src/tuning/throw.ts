/**
 * Full-throw release numbers (DESIGN §6). Read by physics/throwModel.
 * Putting lives in ./putt.ts.
 */
export interface ThrowTuning {
  /** vDrive = driveBase + drivePerPower × power (m/s). Power 75 gives 28.6. */
  driveBase: number;
  drivePerPower: number;
  /** Disc factor = discFactorBase + discFactorSpan × min(1, disc.speed / discFactorRefSpeed). Putters leave the hand slower. */
  discFactorBase: number;
  discFactorSpan: number;
  discFactorRefSpeed: number;
  /** Shot speed factors. Tomahawk and thumber use `overhand` in place of drive. */
  shotFactor: { drive: number; roller: number; approach: number; overhand: number };
  /** Forehand factor = forehandBase + forehandSpan × forehand / 100. */
  forehandBase: number;
  forehandSpan: number;
  /** Release speed = topSpeed × (swingFloor + swingSpan × swing.power) × lie.powerFactor. */
  swingFloor: number;
  swingSpan: number;
  /** Swing power above 1 multiplies every error by 1 + overswingErrorGain × (power − 1). */
  overswingErrorGain: number;
  /** Spin ratio: rim speed over forward speed. */
  spinRatio: { backhand: number; forehand: number; overhand: number };
  /** Seeded ± spread on spin ratio, as a fraction. */
  spinSpread: number;
  /** Error curve f(t) = sign(t) × |t|^timingExponent. */
  timingExponent: number;
  /** Attribute scale = attrBase − attrSlope × attribute. 75 gives 1.0. */
  attrBase: number;
  attrSlope: number;
  /** Forehand error multiplier = forehandErrBase − forehandErrSpan × forehand / 100. */
  forehandErrBase: number;
  forehandErrSpan: number;
  /**
   * Heading error (deg): E × acc × (headingTimingDeg × f(swing.timing) + headingPathDeg × swing.path) × −spinSign,
   * plus N × acc × gauss × headingNoiseDeg.
   */
  headingTimingDeg: number;
  headingPathDeg: number;
  headingNoiseDeg: number;
  /** Hyzer error (deg): E × ctl × hyzerTimingDeg × f(swing.timing), plus N × ctl × gauss × hyzerNoiseDeg. */
  hyzerTimingDeg: number;
  hyzerNoiseDeg: number;
  /** Launch error (deg): N × ctl × gauss × launchNoiseDeg. */
  launchNoiseDeg: number;
  /** Nose error (deg): E × ctl × noseTempoDeg × swing.tempo, plus N × ctl × gauss × noseNoiseDeg. */
  noseTempoDeg: number;
  noseNoiseDeg: number;
  /** Speed error (fraction): N × ctl × gauss × speedNoise. */
  speedNoise: number;
  /** Most speed a rushed or lazy tempo can cost, as a fraction. */
  tempoSpeedLoss: number;
  /** Off-axis wobble (rad/s) per unit of |timing| and |tempo|. */
  wobblePerTiming: number;
  wobblePerTempo: number;
  /** A shank keeps this fraction of its speed. */
  shankSpeedKeep: number;
  /** Release point: forward of the lie and toward the throwing side (m), for a 1.8 m golfer. */
  releaseForwardM: number;
  releaseSideM: number;
  /** defaultSetup angles (deg) by shot. Tomahawks and thumbers use `overhand` for drives and approaches. */
  defaults: Record<'drive' | 'approach' | 'roller' | 'putt' | 'overhand', { hyzerDeg: number; launchDeg: number; noseDeg: number }>;
}

export const throwTuning: ThrowTuning = {
  driveBase: 17,
  drivePerPower: 0.155,
  discFactorBase: 0.86,
  discFactorSpan: 0.14,
  discFactorRefSpeed: 12,
  shotFactor: { drive: 1.0, roller: 0.95, approach: 0.72, overhand: 0.85 },
  forehandBase: 0.7,
  forehandSpan: 0.3,
  swingFloor: 0.25,
  swingSpan: 0.75,
  overswingErrorGain: 4,
  spinRatio: { backhand: 0.5, forehand: 0.42, overhand: 0.4 },
  spinSpread: 0.05,
  timingExponent: 1.6,
  attrBase: 1.9,
  attrSlope: 0.012,
  // Balance pass: a forehand of 95 now throws straighter than an ordinary backhand (0.93), so a
  // forehand specialist's points buy something. At 1.6 the roster's forehand golfer trailed by 1.7.
  forehandErrBase: 1.5,
  forehandErrSpan: 0.6,
  headingTimingDeg: 7,
  headingPathDeg: 7,
  // Balance pass. The golfer's own spread was 8 m at 100 m on Amateur, mostly from hyzer, and a
  // 45 ms miss moved a drive half a meter: the late heading and the late hyzer cancelled. Now the
  // spread is 5 m and the same miss puts it 4 m offline, so the swing decides the shot.
  headingNoiseDeg: 1.1,
  hyzerTimingDeg: 1.0,
  hyzerNoiseDeg: 1.1,
  launchNoiseDeg: 0.55,
  noseTempoDeg: 2.0,
  noseNoiseDeg: 0.55,
  speedNoise: 0.013,
  tempoSpeedLoss: 0.06,
  // Design gives no magnitude for wobble; these are starting guesses for the physics owner.
  wobblePerTiming: 4,
  wobblePerTempo: 4,
  shankSpeedKeep: 0.75,
  // "A little forward and to the throwing side." Starting guesses.
  releaseForwardM: 0.4,
  releaseSideM: 0.25,
  defaults: {
    drive: { hyzerDeg: 0, launchDeg: 9, noseDeg: -1 },
    approach: { hyzerDeg: 0, launchDeg: 10, noseDeg: -1 },
    roller: { hyzerDeg: -65, launchDeg: 6, noseDeg: 0 },
    putt: { hyzerDeg: 0, launchDeg: 4, noseDeg: 0 },
    // Near vertical and banked toward the turn side, thrown high: it turns over and curves away.
    overhand: { hyzerDeg: -80, launchDeg: 30, noseDeg: 0 },
  },
};
