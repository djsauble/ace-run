/** Messages between the director and the preview worker. Plain data only. */
import type { DifficultyDef, FlightPrediction, LieInfo, ShotSetup, SwingResult, ThrowResult, WindState } from '../../core/types';

/**
 * A real throw: computeRelease and simulateThrow as the director would run them, sent at the
 * release press so the simulation is ready by the time the disc leaves the hand.
 */
export interface ThrowJob {
  kind: 'throw';
  id: number;
  courseId: string;
  hole: number;
  golferId: string;
  discId: string;
  setup: ShotSetup;
  swing: SwingResult;
  lie: LieInfo;
  difficulty: DifficultyDef;
  seed: number;
  /** The throw's own field: its state with this throw's gust, seed, and scale. */
  wind: { state: WindState; seed: number; scale: number };
}

export type PreviewRequest =
  | { kind: 'hole'; courseId: string; hole: number }
  | {
      kind: 'predict';
      id: number;
      courseId: string;
      hole: number;
      golferId: string;
      setup: ShotSetup;
      power: number;
      lie: LieInfo;
      /** The scaled field to rebuild, or null for still air. */
      wind: { state: WindState; seed: number; scale: number } | null;
    }
  | ThrowJob;

export type PreviewReply =
  | { kind: 'ready'; courseId: string; hole: number }
  | { kind: 'prediction'; id: number; prediction: FlightPrediction; ms: number }
  | { kind: 'thrown'; id: number; result: ThrowResult; ms: number }
  | { kind: 'error'; id: number; message: string };
