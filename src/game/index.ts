/** Round engine, rules, lies, and stats (DESIGN §9 and §6 "Lies"). Pure logic: no DOM, no timers. */
export { createRound, createRoundWith, defaultRoundDeps, type RoundDeps } from './round';
export { makeLie, makeLieWith, scrambleRelief, surfaceLieFactors } from './lie';
export { scoreName, scoreCallout, forScore } from './scoring';
export { defaultRoundConfig } from './config';
export { obReliefPoint, findMandoMiss, OB_RELIEF_INSET_M } from './relief';
export { emptyStats, C1X_MIN_M, PARKED_M, BIG_DRIVE_M } from './stats';
