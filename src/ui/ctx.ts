/** What every screen gets from the UI core. */
import type { InputAction, PlayerStats, ScreenId, Scorecard, Settings, Standing, UiDeps, UiEvents } from '../core/types';
import type { Nav } from './nav';
import type { PerfOverlay } from './perf';

export interface HintSpec {
  action: InputAction | InputAction[];
  label: string;
}

export interface UiCtx {
  deps: UiDeps;
  /** The UI's live copy. Screens change it through `changeSettings`. */
  settings: Settings;
  changeSettings(next: Settings): void;
  emit<K extends keyof UiEvents>(event: K, payload: UiEvents[K]): void;
  show(id: ScreenId): void;
  /** Where Settings, Controls, and Scorecard return to. */
  returnTo(): ScreenId;
  round: { card: Scorecard | null; standings: Standing[]; stats: PlayerStats[] | null };
  /** `round` is true while the round in play is an online one: no Restart, and Results lead back to the room. */
  online: { round: boolean };
  portrait(golferId: string): Promise<string>;
  /** Ignore confirm and back until both are up. Use after native text entry ends. */
  waitForRelease(): void;
  /** The current screen's hints changed. */
  hintsChanged(): void;
  setLoading(progress: number, label: string): void;
  /** The performance overlay, for its Settings row. */
  perf: PerfOverlay;
}

export interface Screen {
  readonly id: ScreenId;
  readonly el: HTMLElement;
  readonly nav: Nav;
  /** Rebuild or refresh on show. */
  enter(from: ScreenId): void;
  back(): void;
  /** LB and RB, Q and E. */
  tab?(dir: -1 | 1): void;
  hints(): HintSpec[];
  update?(dt: number): void;
  /** True while a native text field owns the keyboard. */
  editing?(): boolean;
  /** Redraw values without moving focus, say after a gamepad connects. */
  refresh?(): void;
}
