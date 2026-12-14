/** Round engine, rules, lies, and stats (DESIGN §9 and §6 "Lies"). Pure logic: no DOM, no timers. */
export { createRound, createRoundWith, defaultRoundDeps, reliefOf, type RoundDeps, type RuledOutcome } from './round';
export { makeLie, makeLieWith, scrambleRelief, surfaceLieFactors } from './lie';
export { scoreName, scoreCallout, forScore, type ForScoreReach } from './scoring';
export { defaultRoundConfig } from './config';
export {
  obReliefPoint, findMandoMiss, obstacleAt, obstacleRelief, OB_RELIEF_INSET_M, RELIEF_CLEAR_M, RELIEF_MAX_M,
  RELIEF_TOUCH_M, type ObstacleRelief, type ReliefObstacle, type ReliefTier,
} from './relief';
export { holeOutReach, longestCarry } from './reach';
export { emptyStats, C1X_MIN_M, PARKED_M, BIG_DRIVE_M } from './stats';
