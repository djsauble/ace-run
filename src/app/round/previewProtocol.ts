/** Messages between the director and the preview worker. Plain data only. */
import type { DifficultyDef, FlightPrediction, LieInfo, ShotSetup, SwingResult, ThrowResult, WindState } from '../../core/types';
import type { HolePieces } from '../../render/holePieces';
import type { GroundData } from '../../render/terrain/groundData';
import type { HorizonData } from '../../render/terrain/horizon';
import type { BotSpec, TurnPlan } from './plan';

/** A wind field to rebuild from its state, seed, and scale. */
export interface WindSpec {
  state: WindState;
  seed: number;
  scale: number;
}

/**
 * A power tick to solve before the preview flies (DESIGN §8). 'range': the power at which a
 * perfect throw rests `range` meters from the lie. 'putt': the power that carries a perfect putt
 * into the chains with the setup's heading and angles held. Solved in the caddie's wind.
 */
export interface SolveSpec {
  mode: 'range' | 'putt';
  /** Horizontal distance from the lie to the caddie's target (m). Unused for putts. */
  range: number;
  wind: WindSpec;
  /** The last solved power for a nearby setup, or null. */
  hint: number | null;
}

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
  wind: WindSpec;
}

export interface PredictJob {
  kind: 'predict';
  id: number;
  courseId: string;
  hole: number;
  golferId: string;
  setup: ShotSetup;
  /** The power to fly at, unless `solve` finds another. */
  power: number;
  lie: LieInfo;
  /** The preview's field, or null for still air. */
  wind: WindSpec | null;
  solve?: SolveSpec | null;
}

export interface PredictionReply {
  kind: 'prediction';
  id: number;
  prediction: FlightPrediction;
  /** Worker time for the whole job (ms). */
  ms: number;
  /** The power the prediction was flown at. */
  power: number;
  /** True when `power` was solved for this request. */
  solved: boolean;
  /** For solved replies: the solve's own time (ms) and simulations. */
  solveMs?: number;
  sims?: number;
}

/** A turn's plan (plan.ts): the caddie's advice, a bot's turn, or a new putter's putt. */
export interface PlanJob {
  kind: 'plan';
  id: number;
  courseId: string;
  hole: number;
  golferId: string;
  /** The bag as the director orders it. */
  bag: string[];
  lie: LieInfo;
  difficulty: DifficultyDef;
  /** The caddie's wind: the hole's steady wind as the difficulty feels it. */
  wind: WindSpec;
  bot: BotSpec | null;
  /** Solve the putt for this putter. */
  putter?: string;
}

/** Fill the caddie's reach table for a golfer and bag, so the first plan is as quick as the rest. */
export interface WarmJob {
  kind: 'warm';
  courseId: string;
  hole: number;
  golferId: string;
  bag: string[];
}

/** The water's horizon map for a hole, made here while the main thread builds the rest. */
export interface HorizonJob {
  kind: 'horizon';
  id: number;
  courseId: string;
  hole: number;
}

/** The ground's grid and skirt geometry for a hole, made here while the main thread builds the rest. */
export interface GroundJob {
  kind: 'ground';
  id: number;
  courseId: string;
  hole: number;
}

/** The view's pieces that are plain data (render/holePieces.ts), made here while the main thread builds the rest. */
export interface PiecesJob {
  kind: 'pieces';
  id: number;
  courseId: string;
  hole: number;
  /** The far wood's budget for the tier the view will build at. */
  farBudget: number;
}

export type PreviewRequest = { kind: 'hole'; courseId: string; hole: number } | PredictJob | ThrowJob | PlanJob | WarmJob | HorizonJob | GroundJob | PiecesJob;

export type PreviewReply =
  | { kind: 'ready'; courseId: string; hole: number }
  | PredictionReply
  | { kind: 'thrown'; id: number; result: ThrowResult; ms: number }
  | { kind: 'plan'; id: number; plan: TurnPlan; ms: number }
  | { kind: 'horizon'; id: number; data: HorizonData; ms: number }
  | { kind: 'ground'; id: number; data: GroundData; ms: number }
  | { kind: 'pieces'; id: number; data: HolePieces; ms: number }
  | { kind: 'error'; id: number; message: string };
