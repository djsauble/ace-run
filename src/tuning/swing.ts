/** Swing meter numbers (DESIGN §7). Read by input/ swing controllers. All times are before dividing by meterSpeed. */
export interface SwingTuning {
  /** Seconds for the power marker to climb 0 → 100%. */
  climbS: number;
  climbPuttS: number;
  /** Highest power the marker reaches, and the extra seconds it takes to get there from 100%. */
  maxPower: number;
  overClimbS: number;
  /** Seconds the marker holds at the top before it falls back. */
  holdS: number;
  /** Seconds to fall from the top to zero. Reaching zero cancels the swing. */
  fallS: number;
  /** Forward run to the release line = forwardBaseS + forwardPerPowerS × lockedPower. */
  forwardBaseS: number;
  forwardPerPowerS: number;
  /** Timing windows (ms) before scaling by sweetSpot × forgiveness. */
  goodMs: number;
  perfectMs: number;
  /** timing is clamped to ±timingClamp. No press by then is a shank at +timingClamp. */
  timingClamp: number;
  /** |timing| up to this is 'ok'; beyond is 'poor'. */
  okLimit: number;

  /** Analog: stick Y that starts the backswing, and the mouse drag that does the same (px). */
  analogStartY: number;
  analogStartDragPx: number;
  /** Analog: stick Y crossed going up that locks power, and the mouse reversal that does the same (px). */
  analogLockY: number;
  analogLockDragPx: number;
  /** Analog: stick Y that ends the follow-through. */
  analogFinishY: number;
  /** Ideal tempo window (ms) from lock to finish, before widening by sweetSpot × forgiveness. */
  tempoIdealMinMs: number;
  tempoIdealMaxMs: number;
  /** No follow-through within this many ms is a weak throw. */
  tempoTimeoutMs: number;
  /** Rushed tempo reaches +1 this many ms (times sweetSpot × forgiveness) before the ideal window opens. */
  tempoRushSpanMs: number;
  /** A weak follow-through keeps this fraction of the locked power. */
  analogWeakPowerFactor: number;
  /** path = clamp(meanX / pathScale, −1, 1). */
  pathScale: number;
  /** Quality bands for max(|path|, |tempo|) on analog swings. Starting guesses. */
  analogPerfect: number;
  analogGood: number;
  analogOk: number;
  /** Analog: power units on the meter per tempo unit, for the follow-through gauge around the release line. */
  analogMeterScale: number;
  /** Mouse flick speed (px/s) that maps to ideal tempo. Starting guess. */
  mouseIdealFlickPxPerS: number;
  /** Mouse sideways drift (px) over the flick that maps to path ±1. Starting guess. */
  mousePathPx: number;
  /** Mouse: upward travel (px) past the lock point that completes the flick. */
  mouseFlickPx: number;
  /** Gamepad dead zone. */
  deadZone: number;
}

export const swingTuning: SwingTuning = {
  climbS: 1.25,
  climbPuttS: 1.6,
  maxPower: 1.1,
  overClimbS: 0.2,
  // "Holds a beat and falls back": the beat and the fall are starting guesses.
  holdS: 0.15,
  fallS: 1.0,
  forwardBaseS: 0.55,
  forwardPerPowerS: 0.45,
  goodMs: 80,
  perfectMs: 30,
  timingClamp: 1.5,
  okLimit: 1.25,
  analogStartY: -0.5,
  analogStartDragPx: 20,
  analogLockY: -0.2,
  analogLockDragPx: 15,
  analogFinishY: 0.8,
  tempoIdealMinMs: 90,
  tempoIdealMaxMs: 160,
  tempoTimeoutMs: 400,
  tempoRushSpanMs: 60,
  analogWeakPowerFactor: 0.7,
  pathScale: 0.5,
  analogPerfect: 0.15,
  analogGood: 0.4,
  analogOk: 0.75,
  analogMeterScale: 0.14,
  mouseIdealFlickPxPerS: 2500,
  mousePathPx: 120,
  mouseFlickPx: 100,
  deadZone: 0.15,
};
