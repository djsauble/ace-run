import type { SurfaceType } from '../core/types';

/**
 * Lie penalties (DESIGN §6 "Lies") and the few other numbers the round engine reads.
 * Per-surface power and error start from SURFACE_PROPS in core/constants.ts; the balance pass
 * may override them here.
 */
export interface LieTuning {
  /** Extra error from slope: up to slopeErrorMax at slopeRefDeg, scaled linearly and capped. */
  slopeErrorMax: number;
  slopeRefDeg: number;
  /** A trunk or wall within trunkRadiusM of the lie costs up to trunkPowerMax of power. */
  trunkRadiusM: number;
  trunkPowerMax: number;
  /** Scramble 99 removes this fraction of the penalty; it scales linearly from scrambleFloor. */
  scrambleRelief: number;
  scrambleFloor: number;
  scrambleCeil: number;
  /** Per-surface overrides of SURFACE_PROPS liePower and lieError. Empty means use the table. */
  surfaceOverrides: Partial<Record<SurfaceType, { liePower?: number; lieError?: number }>>;
  /** Each hole nudges the day's wind (DESIGN §9 "Wind"): one-sigma heading change and speed change. */
  holeWind: {
    headingSdDeg: number;
    /** Fraction of the day's speed. */
    speedSd: number;
  };
  /** Free relief from an obstacle (DESIGN §9 "Free relief"). Distances in meters. */
  relief: ReliefTuning;
  /**
   * A disc at rest this near the pole, measured flat, is tapped in whatever the gimme (DESIGN §9
   * "Tap-ins"): nobody can stand against the basket, and a putt cannot start inside the chains.
   */
  tapInM: number;
}

export interface ReliefTuning {
  /** A lie inside a shrub's spread, or this near a trunk's flared base, a rock, or a wall, gets relief. */
  touchM: number;
  /** Every relief spot keeps this much air to every shrub, trunk, rock, and wall. */
  clearM: number;
  /**
   * A lintel whose bottom stands this high over the ground is overhead, not in the way: it neither
   * crowds a lie or a stance nor blocks the walk to a spot. The open line still meets it.
   */
  wallHeadroomM: number;
  /** The search reaches this far from the lie, in rings ringStepM apart. */
  reachM: number;
  ringStepM: number;
  /** Candidates on a ring sit about ringArcM apart, and never fewer than ringMinPoints. */
  ringArcM: number;
  ringMinPoints: number;
  /** The walk to the spot is checked for OB, water, and hazard edges every walkStepM. */
  walkStepM: number;
  /** Room to stand: a circle of stanceRadiusM, stanceBackM behind the lie, checked at stanceRimPoints. */
  stanceBackM: number;
  stanceRadiusM: number;
  stanceRimPoints: number;
  /** Ground at the lie and the stance no steeper than this (deg). */
  maxSlopeDeg: number;
  /** An open line: lineM of flight from lineStartM over the lie, rising at lineRiseDeg, checked every lineStepM. */
  lineM: number;
  lineStartM: number;
  lineRiseDeg: number;
  lineStepM: number;
  /** What blocks the line: ground within lineGroundM below it, and each obstacle grown by its margin. */
  lineGroundM: number;
  lineTrunkM: number;
  lineShrubM: number;
  lineRockM: number;
  lineWallM: number;
  /** A tree's crown (the physics shape) blocks the line too, grown by this much. */
  lineCrownM: number;
  /**
   * The disc leaves the hand this far to the throwing side (throw.releaseSideM), and relief does not
   * know which hand, so the line is this much wider on both sides.
   */
  lineSideM: number;
  /** The fairway direction aims at the centerline this far ahead of the spot, clamped to the basket. */
  fairwayAheadM: number;
  /**
   * A playable spot with an open line to the basket beats a nearer one playable only toward the
   * fairway, if it is at most this much farther. Zero takes the nearest playable spot of either kind.
   */
  basketLineExtraM: number;
}

export const lieTuning: LieTuning = {
  slopeErrorMax: 0.15,
  slopeRefDeg: 20,
  trunkRadiusM: 1,
  trunkPowerMax: 0.2,
  scrambleRelief: 0.6,
  scrambleFloor: 40,
  scrambleCeil: 99,
  // Desert hardpan and rock: loose footing and a skittish release, so a missed fairway on the
  // mesa costs something and the scramble attribute has work to do.
  surfaceOverrides: {
    dirt: { liePower: 0.92, lieError: 1.25 },
    rock: { liePower: 0.88, lieError: 1.35 },
  },
  holeWind: {
    headingSdDeg: 10,
    speedSd: 0.12,
  },
  relief: {
    touchM: 0.3,
    clearM: 0.6,
    wallHeadroomM: 2,
    reachM: 8,
    ringStepM: 0.25,
    ringArcM: 0.25,
    ringMinPoints: 24,
    walkStepM: 0.1,
    stanceBackM: 0.8,
    stanceRadiusM: 0.5,
    stanceRimPoints: 8,
    maxSlopeDeg: 20,
    lineM: 8,
    lineStartM: 1.0,
    lineRiseDeg: 9,
    lineStepM: 0.25,
    lineGroundM: 0.15,
    lineTrunkM: 0.3,
    lineShrubM: 0.2,
    lineRockM: 0.2,
    lineWallM: 0.2,
    lineCrownM: 0.2,
    lineSideM: 0.25,
    fairwayAheadM: 30,
    basketLineExtraM: 2,
  },
  tapInM: 1,
};
