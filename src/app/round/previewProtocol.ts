/** Messages between the director and the preview worker. Plain data only. */
import type { FlightPrediction, LieInfo, ShotSetup, WindState } from '../../core/types';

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
    };

export type PreviewReply =
  | { kind: 'ready'; courseId: string; hole: number }
  | { kind: 'prediction'; id: number; prediction: FlightPrediction; ms: number }
  | { kind: 'error'; id: number; message: string };
