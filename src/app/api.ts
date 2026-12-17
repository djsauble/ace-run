import type { AudioEngine, BotPersona, GameRenderer, InputManager, RoundConfig, RoundLink, Settings, UI } from '../core/types';

export interface DirectorDeps {
  canvas: HTMLCanvasElement;
  ui: UI;
  input: InputManager;
  audio: AudioEngine;
  /** Live settings object. The shell changes it in place, then calls applySettings. */
  settings: Settings;
  /** Creates the one GameRenderer on first use and returns the same one after. */
  renderer(): Promise<GameRenderer>;
}

export interface RoundOptions {
  /** One persona per player to let a bot play that seat, or null for a human. */
  autoplay?: (BotPersona['id'] | null)[] | null;
  /** Speeds up flights and waits. 1 is real time. */
  timeScale?: number;
  /** Testing aid: start the first hole with every player lying this far from the basket, on the fairway path. */
  startDistanceM?: number;
  /** An online round: the line to the other screens. Seats it calls remote are played there. */
  net?: RoundLink | null;
}

export type DirectorStage =
  | 'idle' | 'loading' | 'intro' | 'aim' | 'swing' | 'throw' | 'flight' | 'outcome' | 'holeSummary' | 'results';

export interface DirectorSnapshot {
  active: boolean;
  paused: boolean;
  stage: DirectorStage;
  holeNumber: number;
  holeIndex: number;
  playerIndex: number;
  throwNumber: number;
  /** Strokes per player per hole played. */
  scores: number[][];
  toPar: number[];
  /** The last ThrowOutcome, or null. */
  lastOutcome: unknown;
  /** The live SwingState during a swing, or null. */
  swing: unknown;
  /** The current ShotSetup during aim, or null. */
  setup: unknown;
  fps: number;
  error: string | null;
}

export interface Director {
  /** Build the round and its first hole, then run the hole intro. Reports progress through ui.setLoading. */
  startRound(config: RoundConfig, opts?: RoundOptions): Promise<void>;
  /** Advance one frame and render it. The shell calls input.update and ui.update first. */
  update(dt: number): void;
  readonly active: boolean;
  readonly paused: boolean;
  pause(): void;
  resume(): void;
  /** Tear the round down and free GPU resources. */
  endRound(): void;
  /** Re-read deps.settings: graphics quality, camera shake, trail, fast play, units. */
  applySettings(): void;
  snapshot(): DirectorSnapshot;
  /** 'roundOver' fires once the results screen is up. */
  on(event: 'roundOver', cb: () => void): void;
}

export declare function createDirector(deps: DirectorDeps): Director;
