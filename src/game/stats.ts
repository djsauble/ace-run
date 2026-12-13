import type { PlayerStats } from '../core/types';

/** DESIGN §9 "Stats" and "Callouts" thresholds. These define the stats, so they are not tunable. */
export const C1X_MIN_M = 3.3;
export const PARKED_M = 3;
export const BIG_DRIVE_M = 130;

export function emptyStats(): PlayerStats {
  return {
    throws: 0,
    fairwayHits: 0,
    fairwayTries: 0,
    c1InReg: 0,
    c1xMakes: 0,
    c1xTries: 0,
    c2Makes: 0,
    c2Tries: 0,
    obCount: 0,
    treeHits: 0,
    longestThrowM: 0,
    longestPuttM: 0,
    aces: 0,
    birdiesOrBetter: 0,
    scrambles: 0,
    scrambleTries: 0,
  };
}
