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
  /** A trunk within trunkRadiusM of the lie costs up to trunkPowerMax of power. */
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
};
