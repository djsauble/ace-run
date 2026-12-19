/**
 * The director (DESIGN §17): runs a round from the first tee to the last putt. It reads the current
 * player's device, runs the round engine, calls physics, and drives the renderer, camera, effects,
 * HUD, and sound. One stage at a time; every scripted beat can be cut short with a press.
 */
import type { PerspectiveCamera } from 'three';
import { musicLevel } from '../audio';
import { registerWildlifeSounds } from '../audio/wildlife';
import { throwTiming } from '../core/constants';
import { angleDiff, clamp, degToRad, dirToHeading, dist2D, headingToDir, wrapAngle } from '../core/math';
import { hashSeed } from '../core/rng';
import type {
  BotPersona, CameraShot, CaddieContext, CourseDef, DeviceId, DeviceState, DifficultyDef, DiscDef, FlightEvent, FlightPrediction, GameRenderer, GolferDef,
  DiscView, LieInfo, MeterTrack, PlayerConfig, Quat, RemoteAim, RemoteThrow, RoundConfig, RoundEngine, RoundLink, ShotSetup, ShotType, Standing, SwingContext,
  SwingInput, SwingResult, SwingState, ThrowOutcome, ThrowResult, ThrowStyle, TurnInfo, Vec2, Vec3, WindField, HoleWorld,
} from '../core/types';
import { buildHoleWorldSliced } from '../course/world';
import { DIFFICULTIES, PERSONAS, discById, golferById } from '../data';
import { createRound, longestCarry } from '../game';
import { createMeterSwingController, holdOffPresses, type MeterKey, type MeterSwingController, type MeterTimeline, type TimedSwingInput } from '../input';
import { createWindField, defaultSetup, predictFlight } from '../physics';
import type { PowerSearch } from '../physics/solvePower';
import { ReactionChooser, reactionMood } from '../render/character/reactions';
import { asAceRenderer, isAceRenderer, type AceRenderer } from '../render/renderer';
import { giveHolePieces, type HolePieces } from '../render/holePieces';
import { farForestBudget } from '../render/props/farForest';
import { giveGround, type GroundData } from '../render/terrain/groundData';
import { giveHorizon, type HorizonData } from '../render/terrain/horizon';
import { meshHeightAt } from '../render/terrain/splat';
import { job, jobEnd, jobMark, jobStart, JOBS_ON } from '../render/jobs';
import { BUILD_BUDGET_MS, setBuildBudget } from '../render/pace';
import { pumpWildlifeSounds } from '../render/wildlife';
import { clearCallouts, deviceName, prepareHudMap, setHudGolferSide, setPlayerStats, takeHudNext } from '../ui';
import type { Director, DirectorDeps, DirectorSnapshot, DirectorStage, RoundOptions } from './api';
import { SwingGuard, heldNext, pressedNext, swingBusy, voidSwingOnResume } from './round/advance';
import type { BotTurn } from './round/bots';
import { loadAi, putterFor, sortedBag, swingContextFor, warmCaddieFor, type Advice } from './round/caddie';
import {
  distanceGain, lieAtDistance, panOf, positionAt, speedAt, throwDuration, throwLieFor, travelAt,
} from './round/geometry';
import { clearHoldHeading, outcomeHoldHeading } from './round/holdView';
import { adviceFor, planTurn, type BotSpec, type TurnPlan } from './round/plan';
import { createHudModel, standingOf, writeLie, writeShot, type HudModel } from './round/hud';
import { puttAfterPlan, puttAsk } from './round/puttPlan';
import { PreviewClient } from './round/preview';
import type { PredictionReply, SolveSpec, ThrowJob, WindSpec } from './round/previewProtocol';
import { simulateThrowJob, tickSearch } from './round/throwJob';
import { REACTION_PACE, chainsHold, reactionHold } from './round/reactionShot';
import { SwingReplay } from './round/replay';
import { RoundScene } from './round/scene';
import { HINTS, announceLine, outcomeBeat } from './round/voice';
import { steadyWind, throwWind } from './round/wind';

export type { Director, DirectorDeps, DirectorSnapshot, DirectorStage, RoundOptions } from './api';

/** Pacing, in seconds of game time (divided by opts.timeScale). */
const PACE = {
  introS: 6,
  botAimS: 0.9,
  outcomeAutoS: 1.5,
  outcomeGraceS: 0.25,
  summaryAutoS: 2.5,
  /** Flight runs this much faster while skip is held. */
  hurry: 4,
  /** After the power locks, the reach-back finishes deepening over this long (s). */
  backFillS: 0.3,
};

/** Aim rates (rad/s) and look-around rates. */
const AIM = {
  turn: degToRad(40),
  fine: degToRad(8),
  lookPadYaw: 1.8,
  lookPadPitch: 1.1,
  lookMouse: 0.004,
  lookYawMax: 1.6,
  lookPitchMax: 0.55,
  /** Minimum real time between preview runs while the setup keeps changing (ms). */
  previewGapMs: 40,
  /** A setup is the caddie's own while its heading is this close to the caddie's. */
  ownHeadingRad: degToRad(0.25),
  /** A solved tick stands until the aim turns this far from where it was solved. */
  resolveTurnRad: degToRad(10),
};
/** A person's aim goes to the other screens of an online round at most this often (ms). */
const AIM_SHARE_MS = 120;
/**
 * Online: a hole summary stays up at least this long before another player's Continue closes it (s),
 * so a screen that reached it late still gets to read it.
 */
const SUMMARY_SHARED_MIN_S = 2;
/** Solves kept for previewStats().solveLog. */
const SOLVE_LOG = 400;

/** A new turn whose lie is farther than this from the camera cuts instead of blending (m). */
const CUT_BEYOND_M = 30;
/** Main-thread time a frame gives to building the next hole's world while the scene shows (ms). */
const BUILD_SLICE_MS = BUILD_BUDGET_MS;
/** The same over the round's first loading screen, where nothing moves but the bar (ms). */
const HOLD_SLICE_MS = 50;
/**
 * Over the loading screen between holes, which a quick dismissal of the summary brings up: still a
 * bigger slice than behind the summary, but no frame there may be long (ms).
 */
const NEXT_HOLD_SLICE_MS = 16;
/** The longest a hole view waits for the preview worker's part of its build (ms). */
const WORKER_WAIT_MS = 2500;
/** The next hole's world builds while a turn is aimed only after its first moments (ms). */
const AIM_QUIET_MS = 300;
/** Main-thread time a flyover frame gives to painting the HUD map's ground ahead (ms). */
const MAP_PREP_SLICE_MS = 1.5;
/** The render resolution holds from the swing through the release and this far into the flight (s). */
const HOLD_RESOLUTION_FLIGHT_S = 0.5;
/** A turning aim redraws the mini map at most this often (ms). */
const MAP_GAP_MS = 100;
/** The turn-start buzz: brief, and lighter than a chain hit. */
const TURN_RUMBLE = { strength: 0.45, ms: 120 };
/** An outcome hold this far round the disc from the camera cuts instead of blending. */
const HOLD_CUT_RAD = degToRad(100);
/** Strokes already taken by a player who starts from a distance (testing aid): the next throw is the second. */
const START_STROKES = 1;
/**
 * Where a dropped pad pauses: a turn is under way and nothing but the HUD (or the held card) is up.
 * Over the loading screen, the hole summary, or the results, the pause menu would replace a screen
 * its Resume cannot bring back, so a drop there is only said.
 */
const PAUSE_ON_DROP: ReadonlySet<DirectorStage> = new Set(['intro', 'aim', 'swing', 'throw', 'flight', 'outcome']);
/** While a turn waits for a controller that is gone, how often it says how to take over (s). Callouts last 2.6 s. */
const ORPHAN_REPEAT_S = 6;
/** Another player's lie marker this close to the thrower's lie sits under their feet (every tee); leave it out (m). */
const LIE_MARKER_CLEAR_M = 3;

const STYLES: ThrowStyle[] = ['backhand', 'forehand', 'tomahawk', 'thumber'];
const SHOTS: ShotType[] = ['drive', 'approach', 'roller', 'putt'];

interface Seat {
  index: number;
  cfg: PlayerConfig;
  golfer: GolferDef;
  difficulty: DifficultyDef;
  bag: DiscDef[];
  persona: BotPersona | null;
  swing: MeterSwingController;
  /** The last setup thrown, for difficulties without caddie auto. */
  last: ShotSetup | null;
  connected: boolean;
  /** The HUD's device line, made once rather than every frame. */
  deviceLabel: string;
}

/** Preview and tick-solve counters, for debug scenes and tests. */
export interface PreviewStats {
  lastMs: number;
  maxMs: number;
  runs: number;
  turnMaxMs: number;
  turnLastMs: number;
  /** Preview and solve simulations flown on the main thread. */
  mainThread: number;
  /** Most simulations flown on the main thread in one frame. */
  frameSimsMax: number;
  /** Main-thread cost of posting a preview request (ms). */
  postLastMs: number;
  postMaxMs: number;
  posts: number;
  solveRequests: number;
  solves: number;
  /** The latest solves: time (ms, worker or main thread), simulations, and what was solved. */
  solveLog: { ms: number; sims: number; mode: 'range' | 'putt'; discId: string; shot: ShotType; power: number; worker: boolean; hinted: boolean }[];
}

/** Extra hooks for debug scenes and tests. Not part of the Director contract. */
export interface DirectorDebug {
  engine(): RoundEngine | null;
  previewStats(): PreviewStats;
  /**
   * The aim as the director holds it. `powerTarget` is the power a swing would use now; `tick` is
   * the meter's tick (null while the first solve of a turn is out); `tickSolved` says it was solved
   * for the setup in hand rather than taken from the caddie.
   */
  aim(): {
    powerTarget: number;
    tick: number | null;
    tickSolved: boolean;
    solvePending: boolean;
    advicePower: number | null;
    adviceTarget: Vec3 | null;
    adviceSetup: ShotSetup | null;
    /** The power the shown preview was flown at. */
    predictionPower: number | null;
    makeChance: number | null;
    prediction: { landing: Vec3; rest: Vec3; carry: number; total: number } | null;
    lie: Vec3 | null;
    note: string;
  };
  /** Forget this lie's solved powers, so the next solve starts without a hint. */
  forgetHints(): void;
  /** The last thrown disc's rest point, or null. */
  lastRest(): Vec3 | null;
  /** The last throw's swing, setup, and release speed. */
  lastThrow(): { swing: SwingResult; setup: ShotSetup; releaseSpeed: number } | null;
  /**
   * When the current or last human swing's presses were judged (performance.now() ms), read off the
   * meter's tracks and the controller's state: the start, the lock (where the forward track begins),
   * and a three-click release (null for a shank, an analog swing, or before it). Null with no human swing.
   */
  judgedPresses(): { device: DeviceId; startAtMs: number; lockAtMs: number | null; releaseAtMs: number | null } | null;
}

export function createDirector(deps: DirectorDeps): Director & { debug: DirectorDebug } {
  return new RoundDirector(deps);
}

class RoundDirector implements Director {
  private readonly deps: DirectorDeps;
  private stage: DirectorStage = 'idle';
  private isActive = false;
  private isPaused = false;
  private error: string | null = null;
  private gen = 0;
  private roundOverCbs: (() => void)[] = [];
  private fps = 60;

  private engine: RoundEngine | null = null;
  private config: RoundConfig | null = null;
  private scene: RoundScene | null = null;
  /** The renderer's own API (adaptive resolution), or null for another renderer. */
  private ace: AceRenderer | null = null;
  private seats: Seat[] = [];
  private timeScale = 1;
  private startDistanceM = 0;
  private retries = 0;
  private stageT = 0;
  private standings: Standing[] = [];
  private windFields = new Map<string, WindField>();

  // Online (see RoundLink). Null on a one-screen round.
  private link: RoundLink | null = null;
  /** Throws resolved this round: the number of the next one, the same on every screen. */
  private throwSeq = 0;
  /** The turn in hand is being played back from another screen's throw. */
  private watching = false;
  private remoteThrow: RemoteThrow | null = null;
  private remoteAim: RemoteAim | null = null;
  /** The seat in hand was on another screen earlier this turn. */
  private wasAway = false;
  private aimSentAt = 0;
  private aimSentKey = '';

  // Turn and aim.
  private turnInfo: TurnInfo | null = null;
  private seat: Seat | null = null;
  private lie: LieInfo | null = null;
  private setup: ShotSetup | null = null;
  private advice: Advice | null = null;
  /** The meter's tick: the caddie's power, or one solved for the setup in hand. Null until the turn's first lands. */
  private tickPower: number | null = null;
  /** The tick was solved for `tickSetup` at `tickHeading`, rather than taken from the caddie. */
  private tickSolved = false;
  private tickSetup: ShotSetup | null = null;
  private tickHeading = 0;
  /** The solve out for the setup in hand: its request (-1 on the main thread), setup, and heading. */
  private pendingId = -1;
  private pendingSetup: ShotSetup | null = null;
  private pendingHeading = 0;
  private pendingHinted = false;
  /** Without the worker: the solve under way here, one simulation a frame. */
  private syncSearch: PowerSearch | null = null;
  private syncSolveMs = 0;
  /** Last solved power per disc, style, and shot on this lie: the next solve's hint. */
  private readonly solveHints = new Map<string, number>();
  /** The power the shown prediction was flown at. */
  private predictionPower: number | null = null;
  private frameSims = 0;
  private solveLog: PreviewStats['solveLog'] = [];
  private caddieNote = '';
  private bot: BotTurn | null = null;
  /** The plan out in the worker for this turn or a new putter (-1 for none); the turn waits on it while `planning`. */
  private planId = -1;
  private planning = false;
  /** The putter a plan out is solving the putt for, or null for a turn's plan. */
  private planPutter: string | null = null;
  /** The player changed the setup this turn; a plan landing late keeps their setup. */
  private setupTouched = false;
  /** The putter picked while the turn's plan was out: its putt is solved when the plan lands. */
  private puttPicked: string | null = null;
  private view: 'aim' | 'target' | 'map' = 'aim';
  private cardHeld = false;
  private look = { yaw: 0, pitch: 0 };
  private prediction: FlightPrediction | null = null;
  private previewDirty = true;
  private poseDirty = true;
  private lastPreviewAt = -Infinity;
  private preview = {
    lastMs: 0, maxMs: 0, runs: 0, turnMaxMs: 0, turnLastMs: 0, mainThread: 0, frameSimsMax: 0, postLastMs: 0, postMaxMs: 0, posts: 0,
    solveRequests: 0, solves: 0,
  };
  private previews: PreviewClient | null = null;
  /** Preview ids below this were asked for an earlier turn. */
  private previewFloor = 0;
  private announced = false;
  private lastSeat = -1;
  private readonly swingGuard = new SwingGuard();
  /** Set by resume(): the round reads no input in the frame the pause menu closed. */
  private resumeHold = false;
  /** Seconds until a turn whose controller is gone says again how to take it over. */
  private orphanS = 0;
  private armedShot: ShotType | null = null;
  private armedPower = -1;

  // Swing, throw, flight, outcome.
  private swingState: SwingState | null = null;
  /** Seconds since the power locked, for the reach-back that finishes after the lock. */
  private sinceLock = 0;
  private replay = new SwingReplay();
  /**
   * A person's swing runs on the wall clock: performance.now() of the last swing input its controller
   * read (ms), or null to start counting again (a new turn, a pause).
   */
  private swingAtMs: number | null = null;
  /** The controller timeline last put on the wall clock, the tracks made from it, and whether to redo them. */
  private readonly stamped: MeterTimeline = { power: null, marker: null };
  private readonly meterTracks: { power: MeterTrack | null; marker: MeterTrack | null } = { power: null, marker: null };
  private restampMeter = false;
  /** For debug.judgedPresses: when the human swing on the meter's tracks began, and its lock (performance.now() ms), or NaN. */
  private swingOriginMs = NaN;
  private swingLockMs = NaN;
  private lockTicked = false;
  private swingResult: SwingResult | null = null;
  private thrownSetup: ShotSetup | null = null;
  private result: ThrowResult | null = null;
  /** The throw simulating in the worker (-1 for none), and its inputs, to run here if the answer is late. */
  private throwJob = -1;
  private throwArgs: Omit<ThrowJob, 'kind' | 'id'> | null = null;
  private golferT = 0;
  private forwardS = 0.42;
  private releaseAtS = 0.26;
  private flightT = 0;
  private flightEnd = 0;
  private eventIdx = 0;
  private lastOutcome: ThrowOutcome | null = null;
  /** Each golfer's own reactions, never the same one twice running. */
  private readonly reactions = new ReactionChooser();
  /** After a make, the reaction waiting for the cut from the chains to the golfer; and when that cut came (stage time, -1 before). */
  private reactionClip: string | null = null;
  private reactionAt = -1;
  private outcomeLie: LieInfo | null = null;
  private summaryDone = false;
  private nextLoading = false;
  private prebuildPending = false;
  /**
   * The next hole's world, built a slice a frame while this hole is aimed and in each outcome, then
   * behind the summary: the index of the hole it is for, the build under way, and the world once
   * built. Its horizon map comes from the worker, asked for behind the summary.
   */
  private nextWorldIndex = -1;
  private nextWorld: { step(budgetMs: number): HoleWorld | null } | null = null;
  private nextBuilt: HoleWorld | null = null;
  private nextViewAsked = false;
  private nextHorizon: Promise<HorizonData | null> | null = null;
  private nextGround: Promise<GroundData | null> | null = null;
  private nextPieces: Promise<HolePieces | null> | null = null;
  /** The loading screen is up between holes: the scene is not drawn and builds take bigger slices. */
  private holding = false;
  /** When this turn's aim began (performance.now). */
  private aimAtMs = 0;
  /** The HUD map's ground for this hole, painted a little each flyover frame so the first aim frame only copies it. */
  private mapPrep: Generator<void, void, void> | null = null;
  private roundOverFired = false;
  /** The stage last marked for tools/hitch.mjs. */
  private markedStage: DirectorStage | null = null;

  // Reused per frame.
  private hud: HudModel | null = null;
  private readonly shotAim: Extract<CameraShot, { kind: 'aim' }> = {
    kind: 'aim', lie: { x: 0, y: 0, z: 0 }, heading: 0, putt: false, look: { yaw: 0, pitch: 0 }, landing: null,
  };
  private readonly shotTarget: Extract<CameraShot, { kind: 'target' }> = {
    kind: 'target', lie: { x: 0, y: 0, z: 0 }, heading: 0, landing: { x: 0, y: 0, z: 0 },
  };
  private readonly shotMap: CameraShot = { kind: 'map' };
  private readonly shotFlyover: Extract<CameraShot, { kind: 'flyover' }> = { kind: 'flyover', progress: 0 };
  private shotFlight: Extract<CameraShot, { kind: 'flight' }> | null = null;
  private readonly shotHold: Extract<CameraShot, { kind: 'hold' }> = {
    kind: 'hold', target: { x: 0, y: 0, z: 0 }, distance: 6, heading: 0, height: 1.6,
  };
  private readonly shotOrbit: Extract<CameraShot, { kind: 'orbit' }> = {
    kind: 'orbit', target: { x: 0, y: 0, z: 0 }, distance: 7, height: 2.4, speed: 0.18,
  };
  private readonly mapAim = { from: { x: 0, y: 0, z: 0 }, heading: 0, landing: null as Vec3 | null };
  /** performance.now() when the mini map last got a new aim. */
  private mapAt = -Infinity;
  private mapLies: { position: Vec3; color: string }[] = [];
  private readonly tmpV: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly handPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly handQuat: Quat = { x: 0, y: 0, z: 0, w: 1 };
  private handDisc: DiscView | null = null;
  private flyDisc: DiscView | null = null;
  private readonly tmpV2: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmp2: Vec2 = { x: 0, z: 0 };

  readonly debug: DirectorDebug = {
    engine: () => this.engine,
    previewStats: () => ({ ...this.preview, solveLog: this.solveLog.slice() }),
    aim: () => ({
      powerTarget: this.swingPower(),
      tick: this.tickPower,
      tickSolved: this.tickSolved,
      solvePending: this.pendingSetup !== null,
      advicePower: this.advice?.power ?? null,
      adviceTarget: this.advice?.target ? { ...this.advice.target } : null,
      adviceSetup: this.advice ? { ...this.advice.setup } : null,
      predictionPower: this.predictionPower,
      makeChance: this.setup ? this.makeChanceFor(this.setup) : null,
      prediction: this.prediction
        ? { landing: { ...this.prediction.landing }, rest: { ...this.prediction.rest }, carry: this.prediction.carry, total: this.prediction.total }
        : null,
      lie: this.lie ? { ...this.lie.position } : null,
      note: this.caddieNote,
    }),
    forgetHints: () => this.solveHints.clear(),
    lastRest: () => (this.result ? { ...this.result.rest.position } : null),
    lastThrow: () =>
      this.result && this.swingResult && this.thrownSetup
        ? { swing: { ...this.swingResult }, setup: { ...this.thrownSetup }, releaseSpeed: this.result.stats.releaseSpeed }
        : null,
    judgedPresses: () => {
      const seat = this.seat;
      const o = this.swingOriginMs;
      if (!seat || seat.persona || !Number.isFinite(o)) return null;
      const st = seat.swing.state;
      // A finished three-click swing's elapsed is its release press (swing.ts, press()).
      const released = st.phase === 'done' && st.result?.mechanic === 'threeClick' && st.result.quality !== 'shank';
      return {
        device: seat.cfg.device,
        startAtMs: o,
        lockAtMs: Number.isFinite(this.swingLockMs) ? this.swingLockMs : null,
        releaseAtMs: released ? o + st.elapsed * 1000 : null,
      };
    },
  };

  constructor(deps: DirectorDeps) {
    this.deps = deps;
    registerWildlifeSounds();
    try {
      deps.input.onDevicesChanged(() => this.onDevicesChanged());
    } catch {
      // An input without device events still drives the round.
    }
    deps.ui.on('dismissed', (id) => {
      if (id !== 'holeSummary' || this.stage !== 'holeSummary') return;
      // Online, Continue is everyone's: the other screens close their summaries too.
      if (!this.summaryDone && this.engine) this.link?.sendNext(`s${this.engine.state.holeIndex}`);
      this.summaryDone = true;
    });
    deps.ui.on('resume', () => this.resume());
  }

  /* ───────────────────────────── Contract ───────────────────────────── */

  get active(): boolean {
    return this.isActive;
  }

  get paused(): boolean {
    return this.isPaused;
  }

  on(event: 'roundOver', cb: () => void): void {
    if (event === 'roundOver') this.roundOverCbs.push(cb);
  }

  pause(): void {
    if (!this.isActive || this.isPaused) return;
    this.isPaused = true;
    this.deps.audio.setFlight(0, 0);
    // Softer, not silent: the soundtrack carries on under the pause menu.
    const s = this.deps.settings;
    this.deps.audio.setVolumes(s.masterVolume, s.sfxVolume, s.ambienceVolume, musicLevel(s, true));
    // The swing waits for the player: its wall clock stops here and starts again on resume, and the
    // meter's tracks stop so the compositor holds it still meanwhile.
    this.swingAtMs = null;
    if (this.stage === 'swing' && this.seat && !this.scripted(this.seat)) {
      this.meterTracks.power = this.meterTracks.marker = null;
      this.restampMeter = true;
      this.writeHud('swing');
    }
  }

  resume(): void {
    if (!this.isPaused) return;
    this.isPaused = false;
    const s = this.deps.settings;
    this.deps.audio.setVolumes(s.masterVolume, s.sfxVolume, s.ambienceVolume, musicLevel(s));
    // Any seat whose pad is back is live again.
    for (const s of this.seats) s.connected = this.deps.input.device(s.cfg.device).connected;
    // The press that closed the menu (A or Enter on Resume, B or Esc for Back) is still down this
    // frame. Read by the round, it would lock a backswing's power, cancel a swing, skip the flyover,
    // or move on, so the round sits this frame out.
    this.resumeHold = true;
    const seat = this.seat;
    if (this.stage === 'swing' && seat && !this.scripted(seat) && voidSwingOnResume(seat.cfg.swing, seat.swing.state.phase)) {
      seat.swing.cancel();
      // tickSwing goes back to aim on the cancel; the stick may still be held back from before.
      this.swingGuard.arm();
    }
    if (this.stage === 'aim') {
      this.swingGuard.arm();
      if (seat && this.orphaned(seat)) this.sayOrphaned(seat);
    }
    if (this.stage === 'outcome') this.stageT = 0;
  }

  applySettings(): void {
    const s = this.deps.settings;
    this.deps.audio.setVolumes(s.masterVolume, s.sfxVolume, s.ambienceVolume, musicLevel(s, this.isPaused));
    if (!this.scene) return;
    this.scene.gr.setQuality(s.graphics, s.resolutionScale);
    this.ace?.setAdaptiveResolution(s.adaptiveResolution !== false);
    this.scene.camera.setSettings(s);
    if (!s.showTrail) this.scene.fx.setTrail(null, 0, '#000');
  }

  snapshot(): DirectorSnapshot {
    const e = this.engine;
    const played = e ? this.holesPlayed() : 0;
    const rows = e ? e.scorecard().rows : [];
    return {
      active: this.isActive,
      paused: this.isPaused,
      stage: this.stage,
      holeNumber: e ? e.config.holes[e.state.holeIndex] ?? 0 : 0,
      holeIndex: e ? e.state.holeIndex : -1,
      playerIndex: this.turnInfo?.playerIndex ?? -1,
      throwNumber: this.turnInfo?.throwNumber ?? 0,
      scores: e ? e.state.players.map((p) => p.scores.slice(0, played)) : [],
      toPar: rows.map((r) => r.toPar),
      lastOutcome: this.lastOutcome ? structuredClone(this.lastOutcome) : null,
      swing: this.stage === 'swing' && this.swingState ? structuredClone(this.swingState) : null,
      setup: (this.stage === 'aim' || this.stage === 'swing') && this.setup ? { ...this.setup } : null,
      fps: Math.round(this.fps * 10) / 10,
      error: this.error,
    };
  }

  async startRound(config: RoundConfig, opts: RoundOptions = {}): Promise<void> {
    this.endRound();
    const gen = ++this.gen;
    const { ui, settings, audio } = this.deps;
    this.isActive = true;
    this.isPaused = false;
    this.error = null;
    this.stage = 'loading';
    this.config = config;
    this.reactions.reseed(config.seed);
    this.timeScale = clamp(Number.isFinite(opts.timeScale) ? opts.timeScale! : 1, 0.05, 100);
    this.startDistanceM = opts.startDistanceM && opts.startDistanceM > 0 ? opts.startDistanceM : 0;
    this.roundOverFired = false;
    this.lastOutcome = null;
    this.retries = 0;
    this.link = opts.net ?? null;
    this.throwSeq = 0;
    this.nextWorldIndex = -1;
    this.nextWorld = null;
    this.nextBuilt = null;
    this.setHolding(true);
    try {
      if (ui.current() !== 'loading') ui.show('loading');
      ui.hud.setVisible(false);
      ui.holeCard(null);
      ui.setLoading(0.02, 'Walking to the first tee.');

      const [gr] = await Promise.all([this.deps.renderer(), loadAi()]);
      if (gen !== this.gen) return;
      gr.setQuality(settings.graphics, settings.resolutionScale);
      this.ace = isAceRenderer(gr) ? gr : null;
      this.ace?.setAdaptiveResolution(settings.adaptiveResolution !== false);
      ui.setLoading(0.08, 'Reading the course.');
      await nextFrame();
      if (gen !== this.gen) return;

      const engine = createRound(config);
      this.engine = engine;
      const previews = new PreviewClient();
      previews.onResult = (r) => this.onPreview(r);
      previews.onFail = () => {
        // A solve that was out is asked again here, a simulation a frame; a plan that was out is made here.
        this.cancelPending();
        this.previewDirty = true;
        if (this.planning) this.planHere();
      };
      previews.onThrow = (id, r) => this.onThrown(id, r);
      previews.onPlan = (id, plan) => this.onPlan(id, plan);
      previews.onError = (id) => this.onPreviewError(id);
      this.previews = previews;
      this.seats = config.players.map((cfg, index) => {
        const golfer = golferById(cfg.golferId);
        const persona = opts.autoplay?.[index] ? PERSONAS[opts.autoplay[index]!] ?? null : null;
        return {
          index,
          cfg,
          golfer,
          difficulty: DIFFICULTIES[cfg.difficulty] ?? DIFFICULTIES.amateur,
          bag: sortedBag(golfer),
          persona,
          swing: createMeterSwingController(cfg.swing),
          last: null,
          connected: this.deps.input.device(cfg.device).connected,
          deviceLabel: persona ? '' : deviceName(cfg.device),
        };
      });
      // The first hole's world, a slice a frame so the bar keeps moving; the worker makes its water's
      // horizon map meanwhile.
      const horizon = this.askHorizon(engine.course, engine.config.holes[engine.state.holeIndex]);
      const ground = this.askGround(engine.course, engine.config.holes[engine.state.holeIndex]);
      const pieces = this.askPieces(engine.course, engine.config.holes[engine.state.holeIndex], gr);
      const sliced = buildHoleWorldSliced(engine.course, engine.config.holes[engine.state.holeIndex]);
      while (!job('world build', () => sliced.step(HOLD_SLICE_MS))) {
        await nextFrame();
        if (gen !== this.gen) return;
      }
      const world = engine.world();
      const scene = new RoundScene(gr, settings, this.seats.length);
      this.scene = scene;
      scene.holdShared(config.holes.some((n) => (engine.course.holes.find((h) => h.number === n)?.water?.length ?? 0) > 0));
      this.hud = createHudModel(this.seats[0].bag[0]);

      ui.setLoading(0.12, `Laying out hole ${world.number}.`);
      const ace = isAceRenderer(gr) ? asAceRenderer(gr) : null;
      ace?.assets.resetProgress();
      scene.prebuild(world, this.handOver(world, horizon, ground, pieces));
      const stopBar = this.trackAssets(gen, 0.12, 0.6, `Building hole ${world.number}.`);
      try {
        await Promise.all([gr.setEnvironment(engine.course.theme, config.timeOfDay), scene.takeHole(world).then((v) => scene.showHole(world, v))]);
      } finally {
        stopBar();
      }
      if (gen !== this.gen) return;

      // Golfers are slow to build the first time; yield between them so the bar moves.
      const unique = [...new Map(this.seats.map((s) => [s.golfer.id, s.golfer])).values()];
      for (let i = 0; i < unique.length; i++) {
        ui.setLoading(0.6 + (0.35 * i) / unique.length, `${unique[i].name} laces up.`);
        await nextFrame();
        if (gen !== this.gen) return;
        await scene.addGolfer(unique[i]);
        if (gen !== this.gen) return;
      }
      ui.setLoading(0.96, 'The caddie walks the course.');
      await nextFrame();
      if (gen !== this.gen) return;
      for (const s of this.seats) {
        warmCaddieFor(s.golfer, s.bag);
        // Each golfer's reach (a simulated drive, cached for the session) is asked for by their
        // first turn; under the loading screen it costs no turn a frame.
        job('reach', () => longestCarry(s.golfer));
        previews.warm({ courseId: engine.course.id, hole: world.number, golferId: s.golfer.id, bag: s.bag.map((d) => d.id) });
      }
      // Every disc a player can pick is made now, and everything in the scene compiled and uploaded,
      // so neither the flyover nor a first throw of a disc waits on it.
      for (const s of this.seats) for (const d of s.bag) scene.disc(s.index, d);
      await scene.prepareAll();
      if (gen !== this.gen) return;

      if (this.startDistanceM > 0) {
        engine.state.players.forEach((p, i) => {
          p.lie = lieAtDistance(world, this.startDistanceM, this.seats[i].golfer);
          // A start from a distance is a later throw: the tee shot was one stroke, so holing out is no ace.
          p.holeStrokes = START_STROKES;
        });
      }
      audio.setVolumes(settings.masterVolume, settings.sfxVolume, settings.ambienceVolume, musicLevel(settings));
      audio.setAmbience(engine.course.theme, engine.windState().speed);
      this.refreshStandings();
      ui.setLoading(1, 'On the tee.');
      this.setHolding(false);
      // The caddie's first read is the slowest; let it run while the loading screen is still up.
      this.beginHole();
      // A round paused while it loaded keeps its pause menu: without it nothing could resume it.
      ui.show(this.isPaused ? 'pause' : 'none');
    } catch (err) {
      if (gen !== this.gen) return;
      this.setHolding(false);
      this.fail(err);
      this.stage = 'idle';
      ui.setLoading(1, `The round could not start. ${this.error ?? ''}`);
      throw err;
    }
  }

  update(dt: number): void {
    this.frameSims = 0;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (dt > 0 && Number.isFinite(dt)) this.fps += (1 / Math.max(1e-3, dt) - this.fps) * Math.min(1, dt * 2);
    if (!this.isActive || !this.scene || this.stage === 'loading' || this.stage === 'idle') return;
    try {
      if (!this.isPaused) {
        if (this.resumeHold) this.resumeHold = false;
        else this.tick(step);
      }
    } catch (err) {
      this.fail(err);
    }
    try {
      this.frame(this.isPaused ? 0 : step);
    } catch (err) {
      this.fail(err);
    }
    if (JOBS_ON && this.stage !== this.markedStage) {
      this.markedStage = this.stage;
      jobMark(`stage:${this.stage}`);
    }
  }

  endRound(): void {
    this.gen++;
    this.setHolding(false);
    this.nextWorld = null;
    this.nextBuilt = null;
    this.nextWorldIndex = -1;
    const { ui, audio } = this.deps;
    if (this.scene) {
      this.scene.dispose();
      this.scene = null;
    }
    this.previews?.dispose();
    this.previews = null;
    if (this.isActive) {
      audio.setFlight(0, 0);
      audio.setAmbience(null, 0);
      ui.hud.setVisible(false);
      ui.holeCard(null);
    }
    // Quitting from the pause menu: the menus get the music back at full level.
    if (this.isPaused) {
      const s = this.deps.settings;
      audio.setVolumes(s.masterVolume, s.sfxVolume, s.ambienceVolume, musicLevel(s));
    }
    this.isActive = false;
    this.isPaused = false;
    this.stage = 'idle';
    this.engine = null;
    // The shell leaves the room; a round that only ended here leaves the link to whoever holds it.
    this.link = null;
    this.watching = false;
    this.remoteThrow = null;
    this.remoteAim = null;
    this.seats = [];
    this.turnInfo = null;
    this.seat = null;
    this.result = null;
    this.handDisc = null;
    this.flyDisc = null;
    this.lastSeat = -1;
    this.throwJob = -1;
    this.throwArgs = null;
    this.mapPrep = null;
    this.windFields.clear();
  }

  /* ───────────────────────────── Frame ───────────────────────────── */

  private tick(dt: number): void {
    const st = this.stage;
    const notice = this.link?.takeNotice();
    if (notice) this.deps.ui.callout(notice, 'neutral');
    if (st === 'outcome' || (st === 'aim' && performance.now() - this.aimAtMs > AIM_QUIET_MS)) this.stepNextWorld(BUILD_SLICE_MS);
    switch (st) {
      case 'intro': return this.tickIntro(dt);
      case 'aim': return this.tickAim(dt);
      case 'swing': return this.tickSwing(dt);
      case 'throw': return this.tickThrow(dt);
      case 'flight': return this.tickFlight(dt);
      case 'outcome': return this.tickOutcome(dt);
      case 'holeSummary': return this.tickSummary(dt);
      case 'results': return this.tickResults();
      default: return;
    }
  }

  private frame(dt: number): void {
    const scene = this.scene!;
    const e = this.engine;
    this.deps.audio.update(dt);
    // Under the loading screen the scene would be drawn for nobody.
    if (this.holding) return;
    // Resizing render targets is a hitch of its own: none from the first press to just after the release.
    const st = this.stage;
    this.ace?.holdResolution(st === 'swing' || st === 'throw' || (st === 'flight' && this.flightT < HOLD_RESOLUTION_FLIGHT_S));
    // A person timing the needle comes before the scene when the GPU cannot give both every frame.
    this.ace?.meterFirst(st === 'swing' && !!this.seat && !this.scripted(this.seat));
    scene.frame(dt, e ? e.windState() : CALM);
    // Wildlife calls and wingbeats; dropped while the golfer swings.
    pumpWildlifeSounds(scene.hole, this.deps.audio, scene.threeCamera, st === 'swing' || st === 'throw');
  }

  /* ───────────────────────────── Hole ───────────────────────────── */

  private beginHole(): void {
    const e = this.engine!;
    const scene = this.scene!;
    const world = e.world();
    this.windFields.clear();
    // The last hole's lines would sit over this hole's card.
    clearCallouts(this.deps.ui);
    this.previews?.setHole(e.course.id, world.number);
    this.deps.audio.setAmbience(e.course.theme, e.windState().speed);
    // The round playlist takes over at the first hole's intro; later holes leave it playing.
    this.deps.audio.setMusic?.('round');
    e.startHole();
    // The card's current hole moves on here.
    this.pushCard();
    this.prepareTurn();
    const { ui, settings } = this.deps;
    ui.hud.setVisible(false);
    this.mapPrep = job('hud map', () => prepareHudMap(ui, world, this.mapLies));
    if (settings.fastPlay) {
      this.enterAim();
      this.setAimCamera();
      scene.camera.cut();
      return;
    }
    ui.holeCard({
      courseName: e.course.name,
      number: world.number,
      name: world.name,
      par: world.par,
      lengthM: world.lengthM[this.seats[0]?.cfg.tee ?? 'pro'],
      tip: world.tip,
      units: settings.units,
    });
    this.stage = 'intro';
    this.stageT = 0;
    this.shotFlyover.progress = 0;
    scene.camera.set(this.shotFlyover);
    scene.camera.cut();
  }

  private tickIntro(dt: number): void {
    this.stageT += dt * this.timeScale;
    const p = clamp(this.stageT / PACE.introS, 0, 1);
    this.shotFlyover.progress = p;
    this.scene!.camera.set(this.shotFlyover);
    this.stepMapPrep(MAP_PREP_SLICE_MS);
    // Ask for the first preview behind the flyover; it is drawn when aim begins.
    this.updatePreview();
    // Online, a skip on any screen skips the flyover on all of them.
    const beat = `i${this.engine!.state.holeIndex}`;
    const pressed = pressedNext(this.deps.input.any());
    if (pressed) this.link?.sendNext(beat);
    const skipped = pressed || !!this.link?.hasNext(beat);
    if (p >= 1 || skipped) {
      this.deps.ui.holeCard(null);
      this.enterAim();
      if (skipped) {
        this.setAimCamera();
        this.scene!.camera.cut();
      }
    }
  }

  /* ───────────────────────────── Turn ───────────────────────────── */

  /** Who is up, from where, and with what shot. The caddie runs here, once per lie. */
  private prepareTurn(): void {
    const t0 = performance.now();
    const j = jobStart();
    this.prepareTurnInner();
    jobEnd('caddie plan', j);
    const ms = performance.now() - t0;
    this.preview.turnLastMs = ms;
    this.preview.turnMaxMs = Math.max(this.preview.turnMaxMs, ms);
  }

  private prepareTurnInner(): void {
    const e = this.engine!;
    const scene = this.scene!;
    const world = e.world();
    const t = e.turn();
    if (!t) throw new Error(`no turn in phase ${e.state.phase}`);
    const seat = this.seats[t.playerIndex];
    this.turnInfo = t;
    this.seat = seat;
    this.lie = throwLieFor(t.lie, world.tees[seat.cfg.tee] ?? null);
    this.prediction = null;
    this.predictionPower = null;
    this.previewFloor = this.previews?.peekId ?? 0;
    this.cancelPending();
    this.solveHints.clear();
    this.tickPower = null;
    this.tickSolved = false;
    this.tickSetup = null;
    scene.fx.setPrediction(null, seat.cfg.color, seat.difficulty.preview);
    scene.fx.setPuttLine(null, null, seat.cfg.color);
    this.previewDirty = true;
    this.poseDirty = true;
    this.view = 'aim';
    this.look.yaw = 0;
    this.look.pitch = 0;
    this.announced = false;
    this.bot = null;
    this.watching = false;
    this.remoteThrow = null;
    this.remoteAim = null;
    this.wasAway = false;
    this.aimSentKey = '';
    this.swingState = null;
    this.swingGuard.arm();

    scene.showOnlyGolfer(seat.golfer.id);
    scene.setResting(seat.index, null);
    job('turn: lie markers', () => this.updateLieMarkers());

    this.planId = -1;
    this.planning = false;
    this.planPutter = null;
    this.setupTouched = false;
    this.puttPicked = null;
    this.advice = null;
    this.caddieNote = '';
    const client = this.previews;
    const id = client?.async ? client.plan(this.planJob(seat, this.botSpec(seat))) : -1;
    if (id >= 0) {
      // The turn shows at once; the caddie's shot, or the bot's turn, lands when the worker has it.
      this.planId = id;
      this.planning = true;
      this.setup = this.provisionalSetup(seat);
    } else {
      this.applyPlan(seat, this.planNow(seat, this.botSpec(seat)));
    }
    job('turn: golfer', () => this.placeGolfer(true));
  }

  private botSpec(seat: Seat): BotSpec | null {
    if (!seat.persona) return null;
    const t = this.turnInfo!;
    const seed = hashSeed(this.config!.seed, 'bot', this.engine!.world().number, seat.index, t.throwNumber, this.retries);
    return { persona: seat.persona, seed, mechanic: seat.cfg.swing };
  }

  private planJob(seat: Seat, bot: BotSpec | null, putter?: string) {
    const e = this.engine!;
    return {
      courseId: e.course.id, hole: e.world().number, golferId: seat.golfer.id, bag: seat.bag.map((d) => d.id), lie: this.lie!,
      difficulty: seat.difficulty, wind: this.caddieWindSpec(seat.difficulty), bot, putter,
    };
  }

  /** The plan on this thread: without the worker, or when it failed the one that was out. */
  private planNow(seat: Seat, bot: BotSpec | null, putter?: DiscDef): TurnPlan {
    return planTurn(this.engine!.world(), this.windFor(seat.difficulty), seat.golfer, seat.bag, this.lie!, seat.difficulty, bot, putter);
  }

  /** The caddie's shot, or the bot's turn, becomes the turn's setup, note, and tick. */
  private applyPlan(seat: Seat, plan: TurnPlan): void {
    if (plan.bot) {
      this.bot = plan.bot;
      this.setup = { ...plan.bot.setup };
      this.tickPower = clamp(plan.bot.powerTarget, 0.05, 1);
      this.advice = null;
      this.caddieNote = plan.bot.note;
      return;
    }
    const a = plan.advice!;
    this.advice = a;
    this.caddieNote = a.note;
    let setup = { ...a.setup };
    if (!seat.difficulty.caddieAuto && seat.last && !a.putt) {
      // Without caddie auto the player keeps their disc and style; the caddie only aims.
      const disc = seat.bag.find((d) => d.id === seat.last!.discId) ?? discById(a.setup.discId);
      const shot = seat.last.shot === 'putt' ? 'drive' : seat.last.shot;
      setup = defaultSetup(seat.golfer, disc, seat.last.style, shot, a.setup.heading);
      this.caddieNote = '';
    }
    this.setup = setup;
    // The caddie's own shot keeps the caddie's power; any other is solved behind the intro or the first aim frames.
    if (this.caddieOwn(setup)) this.tickPower = a.power;
  }

  /**
   * What the golfer holds while the caddie thinks: a putt inside circle 2, else their last disc and
   * style (or their longest disc and their own style), aimed at the basket. No tick and no arc yet.
   */
  private provisionalSetup(seat: Seat): ShotSetup {
    const lie = this.lie!;
    const b = this.engine!.world().basket;
    const heading = dirToHeading(b.x - lie.position.x, b.z - lie.position.z);
    if (lie.inCircle2 && !lie.onTee) return defaultSetup(seat.golfer, putterFor(seat.golfer, seat.bag), 'backhand', 'putt', heading);
    const last = seat.last;
    const disc = (last && seat.bag.find((d) => d.id === last.discId)) || seat.bag[seat.bag.length - 1];
    const shot = last && last.shot !== 'putt' ? last.shot : 'drive';
    return defaultSetup(seat.golfer, disc, last?.style ?? seat.golfer.preferredStyle, shot, heading);
  }

  private onPlan(id: number, plan: TurnPlan): void {
    if (id !== this.planId || !this.seat) return;
    job('plan lands', () => this.landPlan(plan));
  }

  /** `here`: made on this thread (a swing waiting on it, or the worker failed), so a putt it brings is solved here too. */
  private landPlan(plan: TurnPlan, here = false): void {
    const seat = this.seat!;
    this.planId = -1;
    this.planning = false;
    const putter = this.planPutter;
    this.planPutter = null;
    this.previewDirty = true;
    this.poseDirty = true;
    if (putter) {
      // A new putter flies a new line, unless the player has moved on from it.
      if (plan.advice && this.setup?.discId === putter && this.setup.shot === 'putt') {
        this.advice = plan.advice;
        this.setup = { ...plan.advice.setup };
      }
      return;
    }
    const picked = this.puttPicked;
    this.puttPicked = null;
    if (this.stage !== 'intro' && this.stage !== 'aim') {
      // Swung before the caddie answered: the throw keeps what was in hand.
      if (plan.advice) this.advice = plan.advice;
      return;
    }
    const own = this.setupTouched ? this.setup : null;
    this.applyPlan(seat, plan);
    // The player already shaped their own shot: it stands, and its tick is solved as any other.
    if (own) this.setup = own;
    // A putter picked meanwhile flies its own line, as a putter picked after the plan would.
    const putt = puttAfterPlan(picked, this.setup, this.puttLie());
    if (putt) this.askPutt(seat, discById(putt), here);
    this.placeGolfer(true);
  }

  private puttLie(): boolean {
    const lie = this.lie;
    return !!lie && lie.inCircle2 && !lie.onTee;
  }

  /** Solve the putt for a new putter: in the worker (the tick and the arc wait), or here at once. */
  private askPutt(seat: Seat, disc: DiscDef, here: boolean): void {
    const client = this.previews;
    const id = !here && client?.async ? client.plan(this.planJob(seat, null, disc.id)) : -1;
    if (id >= 0) {
      this.planId = id;
      this.planning = true;
      this.planPutter = disc.id;
      return;
    }
    this.planId = -1;
    this.planning = false;
    this.planPutter = null;
    const a = job('putt advice', () => adviceFor(this.caddieContext(seat), disc));
    this.advice = a;
    this.setup = { ...a.setup };
    // The caddie's own putt: its power now, so a swing begun this very frame takes it.
    this.useCaddieTick();
  }

  /** Make the plan that is out here instead (the worker failed it). */
  private planHere(): void {
    const seat = this.seat;
    if (!seat || !this.planning) return;
    const putter = this.planPutter ? discById(this.planPutter) : undefined;
    this.landPlan(job('caddie plan', () => this.planNow(seat, putter ? null : this.botSpec(seat), putter)), true);
  }

  private caddieContext(seat: Seat): CaddieContext {
    return {
      world: this.engine!.world(),
      wind: this.windFor(seat.difficulty),
      golfer: seat.golfer,
      bag: seat.bag,
      lie: this.lie!,
      difficulty: seat.difficulty,
    };
  }

  /**
   * The hole's steady wind as this difficulty feels it, for the caddie, previews, and the HUD.
   * Gusts are off: a player can read the wind but not the next gust. Throws fly their own gusts (see launch).
   */
  private windFor(d: DifficultyDef): WindField {
    let w = this.windFields.get(d.id);
    if (!w) {
      const e = this.engine!;
      w = createWindField(steadyWind(e.windState()), e.world(), this.windSeed(), d.windScale);
      this.windFields.set(d.id, w);
    }
    return w;
  }

  /** The engine's own seed for the hole's field, so scaled fields gust the same way. */
  private windSeed(): number {
    const e = this.engine!;
    return hashSeed(e.config.seed, 'windField', e.config.holes[e.state.holeIndex]);
  }

  private swingContext(seat: Seat, shot: ShotType, power: number): SwingContext {
    return swingContextFor(this.lie, seat.difficulty, shot, power);
  }

  private placeGolfer(pose: boolean): void {
    const seat = this.seat!;
    const setup = this.setup!;
    const lie = this.lie!;
    const scene = this.scene!;
    const g = scene.golfer(seat.golfer.id);
    if (!g) return;
    const p = lie.position;
    const y = lie.onTee ? p.y : meshHeightAt(scene.world!, p.x, p.z);
    this.tmpV.x = p.x;
    this.tmpV.y = y;
    this.tmpV.z = p.z;
    if (pose) {
      g.setThrowPose(setup.style, setup.shot, 'address', 0);
      // The catalog disc rides the hand socket and is the same object that flies.
      g.setHeldDisc(null);
      const dv = scene.disc(seat.index, discById(setup.discId));
      if (this.handDisc && this.handDisc !== dv) this.handDisc.setVisible(false);
      this.handDisc = dv;
      dv.setVisible(true);
      const side = aimSide(seat.golfer, setup.style, setup.shot);
      scene.camera.setAimSide(side);
      // The camera stands on the far side of the line from the golfer, so they show on the other half.
      setHudGolferSide(this.deps.ui, side > 0 ? 'left' : 'right');
    }
    g.setPlacement(this.tmpV, setup.heading);
    if (!lie.onTee) {
      // The feet stand behind the lie. On a slope the ground there is not the ground under the lie,
      // so the golfer would hover or sink; seat them on it. The hand moves with them a little.
      const f = g.object.position;
      const fy = meshHeightAt(scene.world!, f.x, f.z);
      if (Math.abs(fy - this.tmpV.y) > 0.01) {
        this.tmpV.y = fy;
        g.setPlacement(this.tmpV, setup.heading);
      }
    }
    scene.hole?.setGolfer?.(g.object.position);
    this.holdDisc();
  }

  /** Put the disc in the golfer's hand for this frame's pose. */
  private holdDisc(): void {
    const dv = this.handDisc;
    const g = this.seat ? this.scene?.golfer(this.seat.golfer.id) : null;
    if (!dv || !g) return;
    g.handSocket(this.handPos, this.handQuat);
    dv.setPose(this.handPos, this.handQuat);
  }

  private updateLieMarkers(): void {
    const e = this.engine!;
    const fx = this.scene!.fx;
    const me = this.seat?.index ?? -1;
    const at = e.state.players[me]?.lie?.position ?? null;
    const throwAt = this.lie?.position ?? null;
    const near = (a: Vec3 | null, b: Vec3) => !!a && dist2D(a.x, a.z, b.x, b.z) <= LIE_MARKER_CLEAR_M;
    const markers: { position: Vec3; color: string }[] = [];
    e.state.players.forEach((p, i) => {
      if (i === me || !p.lie || p.holedOut || p.pickedUp) return;
      // On a tee every lie is the same spot: the oval would sit under the thrower's feet all swing.
      if (near(at, p.lie.position) || near(throwAt, p.lie.position)) return;
      markers.push({ position: p.lie.position, color: this.seats[i].cfg.color });
    });
    fx.setLieMarkers(markers);
    this.mapLies = this.mapLiesNow();
  }

  /** Every lie still in play for the mini map, the current player's last so their dot is drawn on top (on a tee they all coincide). */
  private mapLiesNow(): { position: Vec3; color: string }[] {
    const me = this.seat?.index ?? -1;
    const players = this.engine!.state.players;
    const lies: { position: Vec3; color: string }[] = [];
    const add = (i: number) => {
      const p = players[i];
      if (p?.lie && !p.holedOut && !p.pickedUp) lies.push({ position: p.lie.position, color: this.seats[i].cfg.color });
    };
    for (let i = 0; i < players.length; i++) if (i !== me) add(i);
    if (me >= 0) add(me);
    return lies;
  }

  private enterAim(): void {
    const seat = this.seat!;
    this.stage = 'aim';
    this.stageT = 0;
    this.view = 'aim';
    this.cardHeld = false;
    this.deps.ui.hud.setVisible(true);
    if (!this.announced && this.seats.length > 1) {
      this.announced = true;
      if (this.lastSeat !== seat.index) clearCallouts(this.deps.ui);
      this.deps.ui.callout(announceLine(seat.cfg.name, this.turnInfo!.forScore), 'neutral');
      // A buzz in the hands of whoever is up, so nobody on the couch has to read the screen to know.
      this.rumble(seat, TURN_RUMBLE.strength, TURN_RUMBLE.ms);
    }
    this.lastSeat = seat.index;
    this.swingAtMs = null;
    this.aimAtMs = performance.now();
    if (this.orphaned(seat)) this.sayOrphaned(seat);
    if (!seat.persona && !this.away(seat) && seat.cfg.swing === 'analog') this.armAnalog(seat);
    if (this.prediction) this.applyPrediction(this.prediction);
    this.placeGolfer(true);
    // The flyover was cut short: the rest of the map's ground now, as its first draw would have.
    this.stepMapPrep(Infinity);
    // The turn's HUD in the turn's first frame, not the last turn's for one frame.
    job('turn: hud', () => this.writeHud('aim'));
  }

  /** Paint more of the HUD map's ground ahead, for up to `budgetMs`. */
  private stepMapPrep(budgetMs: number): void {
    const g = this.mapPrep;
    if (!g) return;
    const t0 = performance.now();
    const j = jobStart();
    let done = false;
    try {
      do done = !!g.next().done;
      while (!done && performance.now() - t0 < budgetMs);
    } catch (err) {
      // The map paints its own ground when it draws.
      console.warn('The HUD map could not be painted ahead.', err);
      done = true;
    }
    jobEnd('hud map', j);
    if (done) this.mapPrep = null;
  }

  /* ───────────────────────────── Aim ───────────────────────────── */

  private tickAim(dt: number): void {
    const seat = this.seat!;
    if (seat.persona) {
      this.stageT += dt * this.timeScale;
      if (this.bot && (this.stageT >= PACE.botAimS || pressedNext(this.deps.input.any()))) this.startBotSwing();
    } else if (this.watchAway(seat)) {
      // Played on another screen: the swing started from its throw, or the turn waits for it.
      if (this.stage !== 'aim') return;
    } else {
      if (this.orphaned(seat) && !this.takeOver(seat)) {
        this.orphanS -= dt;
        if (this.orphanS <= 0 && this.deps.ui.current() === 'none') this.sayOrphaned(seat);
      }
      const dev = this.deps.input.device(seat.cfg.device);
      this.readAim(dev, seat, dt);
      if (this.stage !== 'aim') return;
      this.shareAim(seat);
    }
    this.updatePreview();
    if (this.poseDirty) {
      this.poseDirty = false;
      this.placeGolfer(true);
    }
    this.holdDisc();
    this.setAimCamera();
    this.writeHud('aim');
  }

  /* ───────────────────────────── Online ───────────────────────────── */

  /** A person's seat that another screen plays right now. */
  private away(seat: Seat): boolean {
    return !seat.persona && !!this.link?.remote(seat.index);
  }

  /** The swing and flight in hand are played back, not read from a device: a bot's, or another screen's throw. */
  private scripted(seat: Seat): boolean {
    return !!seat.persona || this.watching;
  }

  /**
   * One aim frame of a seat on an online round. True while the turn is another screen's: its throw
   * has come and the swing is under way, or the turn waits for it and follows the aim sent ahead.
   * False when this screen plays the seat. A throw that has arrived always wins, even for a seat just
   * inherited: its owner threw before they left.
   */
  private watchAway(seat: Seat): boolean {
    const link = this.link;
    if (!link) return false;
    const t = link.takeThrow(this.throwSeq);
    if (t) {
      if (t.seat !== seat.index) throw new Error('This screen fell out of step with the other players.');
      this.remoteThrow = t;
      this.watching = true;
      // The plan, should it still be out, must not replace what was thrown.
      this.planId = -1;
      this.planning = false;
      this.cancelPending();
      this.setup = { ...t.setup };
      this.tickPower = clamp(t.swing.power, 0.05, 1);
      this.bot = { setup: { ...t.setup }, swing: { ...t.swing }, powerTarget: this.tickPower, note: '' };
      this.caddieNote = '';
      this.placeGolfer(true);
      this.startBotSwing();
      return true;
    }
    if (!link.remote(seat.index)) {
      if (this.wasAway) {
        // Inherited from a player who left: this screen's device plays it from here, as a takeover does.
        this.wasAway = false;
        this.swingGuard.arm();
        this.swingAtMs = null;
        if (seat.cfg.swing === 'analog') this.armAnalog(seat);
      }
      return false;
    }
    this.wasAway = true;
    const a = link.aim(this.throwSeq);
    if (a && a !== this.remoteAim) {
      this.remoteAim = a;
      this.setup = { ...a.setup };
      if (a.power !== null && Number.isFinite(a.power)) this.tickPower = clamp(a.power, 0.05, 1);
      // Theirs now: the caddie's plan, should it land later, must not turn the golfer back.
      this.setupTouched = true;
      this.caddieNote = '';
      this.previewDirty = true;
      this.poseDirty = true;
    }
    return true;
  }

  /** Send this screen's aim to the others when it has changed, so they see the golfer turn and the line move. */
  private shareAim(seat: Seat): void {
    const link = this.link;
    const s = this.setup;
    if (!link || !s) return;
    const now = performance.now();
    if (now - this.aimSentAt < AIM_SHARE_MS) return;
    const power = this.tickPower;
    const key = `${s.discId}|${s.style}|${s.shot}|${s.heading.toFixed(4)}|${s.hyzerDeg}|${s.launchDeg}|${s.noseDeg}|${power === null ? '' : power.toFixed(3)}`;
    if (key === this.aimSentKey) return;
    this.aimSentKey = key;
    this.aimSentAt = now;
    link.sendAim(this.throwSeq, seat.index, { setup: { ...s }, power });
  }

  private readAim(dev: DeviceState, seat: Seat, dt: number): void {
    const s = this.setup!;
    const ui = this.deps.ui;

    // Scorecard while held. Nothing else reads input while it is up.
    if (dev.held('scorecard')) {
      if (!this.cardHeld) {
        this.cardHeld = true;
        ui.setScorecard(this.engine!.scorecard(), this.standings);
        ui.show('scorecard');
      }
      return;
    }
    if (this.cardHeld) {
      this.cardHeld = false;
      if (ui.current() === 'scorecard') ui.show('none');
    }
    if (ui.current() !== 'none') return;

    const ax = dev.axis('aimX');
    if (ax !== 0) {
      this.setupTouched = true;
      s.heading = wrapAngle(s.heading + ax * (dev.held('fine') ? AIM.fine : AIM.turn) * dt);
      this.previewDirty = true;
      this.placeGolfer(false);
    }
    if (dev.pressed('discNext')) this.cycleDisc(1);
    if (dev.pressed('discPrev')) this.cycleDisc(-1);
    if (dev.pressed('styleCycle')) {
      const style = STYLES[(STYLES.indexOf(s.style) + 1) % STYLES.length];
      this.reseed(style, s.shot);
    }
    if (dev.pressed('shotCycle')) {
      const shot = SHOTS[(SHOTS.indexOf(s.shot) + 1) % SHOTS.length];
      this.reseed(s.style, shot);
    }
    if (dev.repeat('hyzerMore')) this.nudge('hyzerDeg', 1, -90, 90);
    if (dev.repeat('hyzerLess')) this.nudge('hyzerDeg', -1, -90, 90);
    if (dev.repeat('launchUp')) this.nudge('launchDeg', 1, -10, 50);
    if (dev.repeat('launchDown')) this.nudge('launchDeg', -1, -10, 50);
    if (dev.repeat('noseUp')) this.nudge('noseDeg', 0.5, -15, 15);
    if (dev.repeat('noseDown')) this.nudge('noseDeg', -0.5, -15, 15);
    if (dev.pressed('resetAim') && this.advice) {
      this.setup = { ...this.advice.setup };
      this.caddieNote = this.advice.note;
      this.useCaddieTick();
      this.poseDirty = true;
    }
    if (dev.pressed('mapView')) this.view = this.view === 'map' ? 'aim' : 'map';
    if (this.view !== 'map') this.view = dev.held('targetView') ? 'target' : 'aim';

    // Look around: raw pixels for the mouse, the right stick with LB on a pad.
    if (dev.kind === 'kbm') {
      const p = dev.pointer;
      if (p && p.right) {
        this.look.yaw += p.dx * AIM.lookMouse;
        this.look.pitch -= p.dy * AIM.lookMouse;
      }
    } else {
      this.look.yaw += dev.axis('lookX') * AIM.lookPadYaw * dt;
      this.look.pitch += dev.axis('lookY') * AIM.lookPadPitch * dt;
    }
    this.look.yaw = clamp(this.look.yaw, -AIM.lookYawMax, AIM.lookYawMax);
    this.look.pitch = clamp(this.look.pitch, -AIM.lookPitchMax, AIM.lookPitchMax);

    // The swing: three-click starts on the press; analog when the stick or drag pulls back.
    const ctl = seat.swing;
    const shot = this.setup!.shot;
    const analog = seat.cfg.swing === 'analog';
    const inp = dev.swingInput();
    const step = this.swingStep(inp);
    // A press still held or bouncing from the last screen, or a shared device's last player's, must not throw.
    const shut = this.swingGuard.blocks(dt, swingBusy(inp, analog));
    // A swing begun before the worker's plan lands is planned here first: it swings with the
    // caddie's power, as it would have had the plan been made at the turn's start.
    if (!shut && this.planning && this.planPutter === null && (analog ? swingBusy(inp, true) : dev.pressed('swing'))) {
      this.planHere();
      if (this.stage !== 'aim' || !this.setup) return;
    }
    if (analog) {
      // Re-arm only when the meter's context changes, so a slow pull is not reset mid-way.
      if (ctl.state.phase !== 'ready' || shot !== this.armedShot || this.swingPower() !== this.armedPower) this.armAnalog(seat);
      if (!shut) {
        const st = ctl.update(step, inp);
        if (st.phase === 'backswing') this.enterSwing(st);
      }
    } else if (!shut && dev.pressed('swing')) {
      ctl.start(this.swingContext(seat, shot, this.swingPower()));
      this.enterSwing(ctl.update(step, inp));
    }

    // A glance, not a new aim: the view drifts back when nothing is looking.
    const looking = dev.kind === 'kbm' ? !!dev.pointer?.right : dev.axis('lookX') !== 0 || dev.axis('lookY') !== 0;
    if (!looking && (this.look.yaw !== 0 || this.look.pitch !== 0)) {
      const k = Math.exp(-dt * 4);
      this.look.yaw = Math.abs(this.look.yaw) < 1e-3 ? 0 : this.look.yaw * k;
      this.look.pitch = Math.abs(this.look.pitch) < 1e-3 ? 0 : this.look.pitch * k;
    }
  }

  private armAnalog(seat: Seat): void {
    this.armedShot = this.setup!.shot;
    this.armedPower = this.swingPower();
    seat.swing.start(this.swingContext(seat, this.armedShot, this.armedPower));
  }

  private cycleDisc(dir: number): void {
    const seat = this.seat!;
    const s = this.setup!;
    const bag = seat.bag;
    const i = indexOfDisc(bag, s.discId);
    const disc = bag[(i + dir + bag.length) % bag.length];
    s.discId = disc.id;
    this.setupTouched = true;
    if (s.shot === 'putt' && this.puttLie()) {
      // A new putter flies a new line: solve it again, keeping the player's choice of disc. The
      // worker solves it; meanwhile the tick and the arc keep what they had. While the turn's own
      // plan is out, the putter is solved when it lands; a putter's plan out is replaced.
      const ask = puttAsk(this.planning && this.planPutter === null, !!this.previews?.async);
      if (ask === 'after-plan') this.puttPicked = disc.id;
      else this.askPutt(seat, disc, ask === 'here');
    }
    this.previewDirty = true;
    this.poseDirty = true;
  }

  /** New style or shot: fresh angles from defaultSetup, same heading. */
  private reseed(style: ThrowStyle, shot: ShotType): void {
    const seat = this.seat!;
    this.setupTouched = true;
    const s = this.setup!;
    const disc = discById(s.discId);
    this.setup = defaultSetup(seat.golfer, disc, style, shot, s.heading);
    const a = this.advice;
    if (shot === 'putt' && a?.putt) this.setup.launchDeg = a.setup.launchDeg;
    this.previewDirty = true;
    this.poseDirty = true;
  }

  private nudge(key: 'hyzerDeg' | 'launchDeg' | 'noseDeg', by: number, lo: number, hi: number): void {
    const s = this.setup!;
    this.setupTouched = true;
    s[key] = clamp(Math.round((s[key] + by) * 2) / 2, lo, hi);
    this.previewDirty = true;
  }

  /* ───────────────────────────── Tick ───────────────────────────── */

  /** The power a swing started now would use: the tick on screen, else the caddie's. */
  private swingPower(): number {
    return this.tickPower ?? this.advice?.power ?? 1;
  }

  /** The caddie's own shot: its disc, style, shot, and angles, and its heading to a quarter degree. */
  private caddieOwn(s: ShotSetup): boolean {
    const a = this.advice;
    return !!a && sameShape(a.setup, s) && Math.abs(angleDiff(s.heading, a.setup.heading)) <= AIM.ownHeadingRad;
  }

  /** Make chance shows only while the putt in hand is the solved one: same disc and angles. */
  private makeChanceFor(s: ShotSetup): number | null {
    const a = this.advice;
    return s.shot === 'putt' && a?.putt && sameShape(a.setup, s) ? a.putt.makeChance : null;
  }

  private useCaddieTick(): void {
    this.tickPower = this.advice ? this.advice.power : this.tickPower;
    this.tickSolved = false;
    this.tickSetup = null;
    this.cancelPending();
    this.previewDirty = true;
  }

  /** Forget the solve that is out: its answer, if it comes, is dropped. */
  private cancelPending(): void {
    this.pendingId = -1;
    this.pendingSetup = null;
    this.syncSearch = null;
  }

  /**
   * Keep the tick true to the setup in hand (DESIGN §8): the caddie's power for the caddie's own
   * shot, else a power solved for this disc, style, shot, and angles. Turning alone keeps a solved
   * tick until the aim has moved resolveTurnRad. Returns the solve to ask for, or null when the
   * tick stands or a solve for this setup is already out.
   */
  private tickWanted(s: ShotSetup): SolveSpec | null {
    const a = this.advice;
    if (!a || !this.seat || this.seat.persona || this.away(this.seat)) return null;
    if (this.caddieOwn(s)) {
      if (this.tickSolved || this.tickPower !== a.power || this.pendingSetup) this.useCaddieTick();
      return null;
    }
    if (this.pendingSetup) {
      if (sameShape(this.pendingSetup, s)) return null;
      this.cancelPending();
    }
    if (this.tickSolved && this.tickSetup && sameShape(this.tickSetup, s) && Math.abs(angleDiff(s.heading, this.tickHeading)) <= AIM.resolveTurnRad) return null;
    const spec = this.solveSpec(s, a);
    // The caddie named no target: nothing to solve against, so the tick stays at its power.
    if (!spec && this.tickPower === null) this.tickPower = a.power;
    return spec;
  }

  private solveSpec(s: ShotSetup, a: Advice): SolveSpec | null {
    const putt = !!a.putt && s.shot === 'putt';
    if (!putt && !a.target) return null;
    const lp = this.lie!.position;
    const range = putt || !a.target ? 0 : dist2D(lp.x, lp.z, a.target.x, a.target.z);
    const sameKind = a.setup.discId === s.discId && a.setup.style === s.style && a.setup.shot === s.shot;
    const hint = this.solveHints.get(hintKey(s)) ?? (sameKind ? a.power : null);
    return { mode: putt ? 'putt' : 'range', range, wind: this.caddieWindSpec(this.seat!.difficulty), hint };
  }

  /** The caddie's wind: the hole's steady wind as the difficulty feels it, whatever the preview shows. */
  private caddieWindSpec(d: DifficultyDef): WindSpec {
    return { state: steadyWind(this.engine!.windState()), seed: this.windSeed(), scale: d.windScale };
  }

  private markPending(id: number, s: ShotSetup, spec: SolveSpec): void {
    this.pendingId = id;
    this.pendingHinted = spec.hint !== null;
    this.pendingSetup = { ...s };
    this.pendingHeading = s.heading;
    this.preview.solveRequests++;
  }

  /** A solve came back for the setup that is out. */
  private landTick(power: number, sims: number, ms: number, worker: boolean, mode: 'range' | 'putt'): void {
    const ps = this.pendingSetup!;
    this.tickPower = clamp(power, 0.05, 1);
    this.tickSolved = true;
    this.tickSetup = ps;
    this.tickHeading = this.pendingHeading;
    this.solveHints.set(hintKey(ps), this.tickPower);
    this.pendingId = -1;
    this.pendingSetup = null;
    this.preview.solves++;
    this.solveLog.push({ ms, sims, mode, discId: ps.discId, shot: ps.shot, power: this.tickPower, worker, hinted: this.pendingHinted });
    if (this.solveLog.length > SOLVE_LOG) this.solveLog.splice(0, this.solveLog.length - SOLVE_LOG);
    // The aim turned while the solve was out: fly the preview again from here.
    if (this.setup && this.setup.heading !== this.tickHeading) this.previewDirty = true;
  }

  private noteSim(): void {
    this.preview.mainThread++;
    this.frameSims++;
    if (this.frameSims > this.preview.frameSimsMax) this.preview.frameSimsMax = this.frameSims;
  }

  /**
   * Previews run in a worker: the newest setup goes out as soon as it changes, carrying a tick
   * solve when the setup in hand needs one. Without the worker, at most one simulation runs per
   * frame (a solve's step or a preview), and previews not more often than previewGapMs while the
   * aim keeps moving.
   */
  private updatePreview(): void {
    // No arc and no tick until the caddie has spoken.
    if (this.planning) return;
    const client = this.previews;
    const sync = !client?.async;
    if (!this.previewDirty && !(sync && this.syncSearch)) return;
    const seat = this.seat!;
    const s = this.setup!;
    const d = seat.difficulty;
    const e = this.engine!;
    const world = e.world();
    const solve = this.tickWanted(s);
    if (!sync) {
      // While a solve is out the arc waits for its answer, which brings the arc too.
      if (!solve && this.pendingSetup) return;
      this.previewDirty = false;
      const t0 = performance.now();
      const id = client!.request({
        courseId: e.course.id,
        hole: world.number,
        golferId: seat.golfer.id,
        setup: s,
        power: this.swingPower(),
        lie: this.lie!,
        wind: d.preview === 'full' ? this.caddieWindSpec(d) : null,
        solve,
      });
      const ms = performance.now() - t0;
      this.preview.postLastMs = ms;
      this.preview.postMaxMs = Math.max(this.preview.postMaxMs, ms);
      this.preview.posts++;
      if (solve) this.markPending(id, s, solve);
      return;
    }
    if (solve) {
      this.syncSearch = tickSearch(world, this.windFor(d), seat.golfer, discById(s.discId), { ...s }, this.lie!, solve);
      this.syncSolveMs = 0;
      this.markPending(-1, s, solve);
    }
    const search = this.syncSearch;
    if (search) {
      const t0 = performance.now();
      search.step();
      this.noteSim();
      this.syncSolveMs += performance.now() - t0;
      if (search.done) {
        this.syncSearch = null;
        this.landTick(search.power, search.sims, this.syncSolveMs, false, solveMode(this.pendingSetup!, this.advice));
        this.previewDirty = true;
      }
      return;
    }
    const now = performance.now();
    if (now - this.lastPreviewAt < AIM.previewGapMs) return;
    this.previewDirty = false;
    this.lastPreviewAt = now;
    const wind = d.preview === 'full' ? this.windFor(d) : null;
    const power = this.swingPower();
    const p = predictFlight(world, wind, seat.golfer, discById(s.discId), s, power, this.lie!);
    this.noteSim();
    this.notePreviewMs(performance.now() - now);
    this.predictionPower = power;
    this.applyPrediction(p);
  }

  private onPreview(r: PredictionReply): void {
    // A late answer for an earlier turn, or for a shot already thrown.
    if (r.id < this.previewFloor || (this.stage !== 'aim' && this.stage !== 'swing' && this.stage !== 'intro')) return;
    if (!this.seat || !this.setup) return;
    this.notePreviewMs(r.ms);
    if (r.solved) {
      // Superseded by a newer setup, or the caddie's own shot came back.
      if (r.id !== this.pendingId) return;
      if (this.stage === 'swing') {
        // The meter keeps what the player saw when they pressed; aim asks again if the swing is cancelled.
        this.cancelPending();
        this.previewDirty = true;
        return;
      }
      this.landTick(r.power, r.sims ?? 0, r.solveMs ?? r.ms, true, solveMode(this.pendingSetup!, this.advice));
    } else if (this.pendingSetup) {
      return;
    }
    this.predictionPower = r.power;
    if (this.stage === 'intro') this.prediction = r.prediction;
    else this.applyPrediction(r.prediction);
  }

  /**
   * The worker failed a request. Nothing else will answer it, so a solve waiting on it would hold
   * the tick and the arc for good: drop it and ask again next frame (three failures in a row move
   * the work to this thread). Until an answer lands, a turn with no tick takes the caddie's power.
   */
  private onPreviewError(id: number): void {
    if (id === this.planId && this.planning) {
      this.planHere();
      return;
    }
    if (id < this.previewFloor || (this.stage !== 'aim' && this.stage !== 'swing' && this.stage !== 'intro')) return;
    if (!this.seat || !this.setup) return;
    if (id === this.pendingId) {
      this.cancelPending();
      // The meter keeps what the player saw once the swing has started.
      if (this.tickPower === null && this.advice && this.stage !== 'swing') this.tickPower = this.advice.power;
    }
    this.previewDirty = true;
  }

  private notePreviewMs(ms: number): void {
    this.preview.lastMs = ms;
    this.preview.maxMs = Math.max(this.preview.maxMs, ms);
    this.preview.runs++;
  }

  private applyPrediction(p: FlightPrediction): void {
    const seat = this.seat!;
    const s = this.setup!;
    const scene = this.scene!;
    const d = seat.difficulty;
    this.prediction = p;
    scene.fx.setPrediction(p, seat.cfg.color, d.preview);
    if (s.shot === 'putt' && d.puttAssist !== 'none') {
      const lp = this.lie!.position;
      const dir = headingToDir(s.heading, this.tmpV2);
      const len = Math.max(1, this.lie!.distanceToBasket);
      const from = { x: lp.x, y: lp.y, z: lp.z };
      const to = { x: lp.x + dir.x * len, y: lp.y, z: lp.z + dir.z * len };
      scene.fx.setPuttLine(from, to, seat.cfg.color);
    } else {
      scene.fx.setPuttLine(null, null, seat.cfg.color);
    }
  }

  private setAimCamera(): void {
    const scene = this.scene!;
    const s = this.setup!;
    const lie = this.lie!;
    const landing = this.prediction ? this.prediction.landing : null;
    if (this.view === 'map') {
      scene.camera.set(this.shotMap);
    } else if (this.view === 'target') {
      const t = this.shotTarget;
      copyVec(lie.position, t.lie);
      t.heading = s.heading;
      if (landing) copyVec(landing, t.landing);
      else {
        const dir = headingToDir(s.heading, this.tmpV2);
        t.landing.x = lie.position.x + dir.x * 60;
        t.landing.y = lie.position.y;
        t.landing.z = lie.position.z + dir.z * 60;
      }
      scene.camera.set(t);
    } else {
      const a = this.shotAim;
      copyVec(lie.position, a.lie);
      a.heading = s.heading;
      a.putt = s.shot === 'putt' || (lie.inCircle2 && !lie.onTee);
      a.look.yaw = this.look.yaw;
      a.look.pitch = this.look.pitch;
      a.landing = landing;
      scene.camera.set(a);
    }
  }

  /* ───────────────────────────── Swing ───────────────────────────── */

  private enterSwing(st: SwingState): void {
    this.stage = 'swing';
    this.stageT = 0;
    this.swingState = st;
    this.lockTicked = false;
    this.sinceLock = 0;
    this.view = 'aim';
    this.stamped.power = this.stamped.marker = null;
    this.meterTracks.power = this.meterTracks.marker = null;
    this.swingOriginMs = this.swingLockMs = NaN;
    const seat = this.seat;
    if (seat && !this.scripted(seat)) this.stampMeter(seat.swing, st);
  }

  /**
   * Seconds of real time since the last swing input was read, from the input's own sample times.
   * Not the frame's dt, which is clamped: a long frame must neither slow the meter nor move a press.
   */
  private swingStep(inp: SwingInput): number {
    const at = (inp as TimedSwingInput).atMs;
    const now = typeof at === 'number' && at > 0 ? at : performance.now();
    const prev = this.swingAtMs;
    this.swingAtMs = now;
    return prev === null ? 0 : Math.max(0, (now - prev) / 1000);
  }

  /**
   * Put the controller's timeline on the wall clock when it changes (a new phase, a refined lock),
   * so the HUD can move the meter on the compositor between and through frames.
   */
  private stampMeter(ctl: MeterSwingController, st: SwingState): void {
    const tl = ctl.timeline();
    if (tl.power === this.stamped.power && tl.marker === this.stamped.marker && !this.restampMeter) return;
    this.restampMeter = false;
    this.stamped.power = tl.power;
    this.stamped.marker = tl.marker;
    // The controller's clock has advanced by exactly the wall time it was fed, so this is when it began.
    const origin = (this.swingAtMs ?? performance.now()) - st.elapsed * 1000;
    // A finished swing's elapsed is its last press, not the clock: keep the origin the tracks had.
    if (tl.power || tl.marker) this.swingOriginMs = origin;
    this.meterTracks.power = tl.power ? wallTrack(tl.power, origin) : null;
    this.meterTracks.marker = tl.marker ? wallTrack(tl.marker, origin) : null;
    // The forward track starts at the judged lock.
    if (this.meterTracks.marker) this.swingLockMs = this.meterTracks.marker.keys[0].atMs;
  }

  private startBotSwing(): void {
    const seat = this.seat!;
    const b = this.bot!;
    this.replay.start(this.swingContext(seat, b.setup.shot, this.swingPower()), b.swing);
    this.enterSwing(this.replay.state);
  }

  private tickSwing(dt: number): void {
    const seat = this.seat!;
    const s = this.setup!;
    const scene = this.scene!;
    let st: SwingState;
    const scripted = this.scripted(seat);
    if (scripted) {
      const hurry = heldNext(this.deps.input.any()) ? PACE.hurry : 1;
      st = this.replay.update(dt * this.timeScale * hurry);
    } else {
      const dev = this.deps.input.device(seat.cfg.device);
      const inp = dev.swingInput();
      st = seat.swing.update(this.swingStep(inp), inp);
      if (dev.pressed('back') && st.phase !== 'done') {
        seat.swing.cancel();
        st = seat.swing.state;
      }
      this.stampMeter(seat.swing, st);
    }
    this.swingState = st;
    const g = scene.golfer(seat.golfer.id);
    if (st.phase === 'backswing') {
      g?.setThrowPose(s.style, s.shot, 'backswing', clamp(st.power, 0, 1));
    } else if ((st.phase === 'forward' || st.phase === 'done') && st.lockedPower !== null) {
      // The reach-back follows the meter up to the lock, then finishes on its own while the marker
      // runs to the line. The character's forward motion only meets the release point from a full
      // reach-back: from a short one it holds the stopped pose and the disc leaves from thin air.
      this.sinceLock += scripted ? dt * this.timeScale : dt;
      const from = clamp(st.lockedPower, 0, 1);
      const k = clamp(this.sinceLock / PACE.backFillS, 0, 1);
      g?.setThrowPose(s.style, s.shot, 'backswing', from + (1 - from) * k * k * (3 - 2 * k));
    }
    this.holdDisc();
    if (st.lockedPower !== null && !this.lockTicked) {
      this.lockTicked = true;
      this.deps.audio.play('meterLock', { intensity: 0.6 });
    }
    this.setAimCamera();
    this.writeHud('swing');

    if (st.phase === 'cancelled') {
      g?.setThrowPose(s.style, s.shot, 'address', 0);
      this.enterAim();
      return;
    }
    if (st.phase === 'done' && st.result && (!scripted || this.replay.finished)) {
      if (st.result.quality === 'perfect') {
        this.deps.audio.play('meterPerfect', { intensity: 0.8 });
        this.rumble(seat, 0.35, 70);
      }
      this.launch(scripted ? this.bot!.swing : st.result);
    }
  }

  /* ───────────────────────────── Throw ───────────────────────────── */

  private launch(swing: SwingResult): void {
    const seat = this.seat!;
    const s = { ...this.setup! };
    const e = this.engine!;
    const world = e.world();
    const scene = this.scene!;
    const t = this.turnInfo!;
    const seed = hashSeed(e.config.seed, 'throw', world.number, seat.index, t.throwNumber, this.retries);
    // A fresh field per throw: gust time starts at zero on every throw, so a new seed varies them.
    // throwWind adds this throw's own gust; the bot harness flies the same.
    const tw = hashSeed(seed, 'wind');
    const job: Omit<ThrowJob, 'kind' | 'id'> = {
      courseId: e.course.id,
      hole: world.number,
      golferId: seat.golfer.id,
      discId: s.discId,
      setup: s,
      swing,
      lie: this.lie!,
      difficulty: seat.difficulty,
      seed,
      wind: { state: throwWind(e.windState(), tw), seed: tw, scale: seat.difficulty.windScale },
    };
    // The flight simulates in the worker while the forward motion plays, so the release frame stays
    // light; startFlight runs it here instead if the answer is not back in time.
    this.result = null;
    this.throwArgs = job;
    if (this.watching && this.remoteThrow) {
      // Thrown on another screen: the flight it flew there is the flight, so every screen agrees on the lie.
      this.result = this.remoteThrow.result;
      this.throwJob = -1;
    } else {
      this.throwJob = this.previews?.simulate(job) ?? -1;
    }
    this.swingResult = swing;
    this.thrownSetup = s;
    seat.last = { ...s };
    const timing = throwTiming(s.style, s.shot);
    this.forwardS = timing.forwardS;
    this.releaseAtS = timing.forwardS * timing.releaseT;
    this.golferT = 0;
    // Start the forward motion from a full reach-back (see tickSwing), so the hand is on the release point at releaseT.
    scene.golfer(seat.golfer.id)?.setThrowPose(s.style, s.shot, 'backswing', 1);
    scene.fx.setPrediction(null, seat.cfg.color, seat.difficulty.preview);
    scene.fx.setPuttLine(null, null, seat.cfg.color);
    this.stage = 'throw';
    this.stageT = 0;
  }

  private tickThrow(dt: number): void {
    this.golferT += dt * this.timeScale;
    this.poseForward();
    this.holdDisc();
    this.setAimCamera();
    this.writeHud('swing');
    if (this.golferT >= this.releaseAtS) this.startFlight();
  }

  private poseForward(): void {
    const s = this.thrownSetup!;
    const g = this.scene!.golfer(this.seat!.golfer.id);
    if (g && this.golferT <= this.forwardS + 0.1) g.setThrowPose(s.style, s.shot, 'forward', clamp(this.golferT / this.forwardS, 0, 1));
  }

  /** The worker's flight for the throw in progress. A late or stale answer is dropped. */
  private onThrown(id: number, r: ThrowResult): void {
    if (id !== this.throwJob || this.stage !== 'throw') return;
    this.throwJob = -1;
    this.result = r;
  }

  /** The thrown flight: the worker's, or simulated here when it has not come back (no worker, a fast bot). */
  private takeResult(): ThrowResult {
    if (this.result) return this.result;
    this.result = simulateThrowJob(this.engine!.world(), this.throwArgs!);
    this.throwJob = -1;
    return this.result;
  }

  private startFlight(): void {
    const seat = this.seat!;
    const scene = this.scene!;
    const r = this.takeResult();
    const s = this.thrownSetup!;
    // Thrown here: the other screens of an online round replay the swing and fly this same flight.
    if (this.link && !this.scripted(seat)) this.link.sendThrow(this.throwSeq, { seat: seat.index, setup: s, swing: this.swingResult!, result: r });
    this.stage = 'flight';
    this.flightT = 0;
    this.flightEnd = throwDuration(r);
    this.eventIdx = 0;
    const dv = this.handDisc ?? scene.disc(seat.index, discById(s.discId));
    this.handDisc = null;
    this.flyDisc = dv;
    dv.setFromThrow(r, 0);
    dv.setVisible(true);
    const cam = scene.threeCamera;
    const p0 = positionAt(r, 0, this.tmpV);
    this.deps.audio.play('release', { intensity: clamp(r.stats.releaseSpeed / 30, 0.2, 1), pan: panOf(cam, p0.x, p0.y, p0.z) });
    this.shotFlight = { kind: 'flight', result: r, t: 0, putt: s.shot === 'putt' };
    scene.camera.set(this.shotFlight);
  }

  /* ───────────────────────────── Flight ───────────────────────────── */

  private tickFlight(dt: number): void {
    const seat = this.seat!;
    const scene = this.scene!;
    const r = this.result!;
    const hurry = heldNext(this.deps.input.any()) ? PACE.hurry : 1;
    scene.hole?.setPace?.(this.timeScale * hurry);
    const step = dt * this.timeScale * hurry;
    this.golferT += step;
    this.poseForward();
    this.flightT = Math.min(this.flightEnd, this.flightT + step);
    const t = this.flightT;
    this.flyDisc?.setFromThrow(r, t);
    scene.fx.setTrail(this.deps.settings.showTrail ? r : null, t, seat.cfg.color);
    const shot = this.shotFlight!;
    shot.t = t;
    scene.camera.set(shot);

    const cam = scene.threeCamera;
    const events = r.events;
    while (this.eventIdx < events.length && events[this.eventIdx].t <= t) {
      this.playEvent(events[this.eventIdx], seat, cam);
      this.eventIdx++;
    }

    const p = positionAt(r, t, this.tmpV);
    scene.hole?.setDisc?.(p);
    const speed = t >= this.flightEnd ? 0 : speedAt(r, t);
    this.deps.audio.setFlight(speed, panOf(cam, p.x, p.y, p.z));
    const hud = this.hud!;
    // Measured from the engine's lie, as distanceThrownM is, so the readout ends on the callout's number.
    const from = this.turnInfo!.lie.position;
    hud.flight.distanceM = dist2D(from.x, from.z, p.x, p.z);
    hud.flight.heightM = Math.max(0, p.y - this.engine!.world().heightAt(p.x, p.z));
    hud.flight.speed = speed;
    this.writeHud('flight');

    if (t >= this.flightEnd) this.resolve();
  }

  private playEvent(ev: FlightEvent, seat: Seat, cam: PerspectiveCamera): void {
    const { audio } = this.deps;
    const scene = this.scene!;
    const p = ev.position;
    const pan = panOf(cam, p.x, p.y, p.z);
    const k = distanceGain(cam, p.x, p.y, p.z);
    const intensity = clamp(ev.intensity * k, 0.05, 1);
    switch (ev.type) {
      case 'trunk':
        audio.play('trunk', { intensity, pan });
        scene.camera.shake(ev.intensity * 0.8);
        this.rumble(seat, 0.3 + 0.6 * ev.intensity, 140);
        break;
      case 'wall': {
        // Brick and stone clack; a railing or a lamp post rings.
        const box = ev.wallId === undefined ? undefined : this.engine!.world().walls.find((w) => w.id === ev.wallId);
        const iron = box?.kind === 'railing' || box?.kind === 'post';
        // A log or a stump is a trunk lying down, and thumps like one.
        audio.play(iron ? 'iron' : box?.kind === 'log' ? 'trunk' : 'wall', { intensity, pan });
        scene.camera.shake(ev.intensity * 0.8);
        this.rumble(seat, 0.3 + 0.6 * ev.intensity, 140);
        break;
      }
      case 'foliage':
        audio.play('foliage', { intensity, pan });
        break;
      case 'rock':
        audio.play('rock', { intensity, pan });
        scene.camera.shake(ev.intensity * 0.4);
        break;
      case 'ground':
        audio.play('ground', { intensity, pan, surface: ev.surface });
        break;
      case 'skip':
        audio.play('skip', { intensity, pan, surface: ev.surface });
        break;
      case 'water':
        audio.play('splash', { intensity, pan });
        break;
      case 'chains':
      case 'cage':
      case 'pole':
      case 'band': {
        audio.play(ev.type, { intensity, pan });
        travelAt(this.result!, ev.t, this.tmp2);
        scene.hole?.basket.hit(ev.type, clamp(ev.intensity, 0, 1.5), this.tmp2);
        if (ev.type === 'chains') {
          if (ev.intensity > 0.45) scene.camera.shake(ev.intensity * 0.5);
          this.rumble(seat, 0.25 + 0.5 * ev.intensity, 120);
        }
        break;
      }
      default:
        break;
    }
  }

  private rumble(seat: Seat, strength: number, ms: number): void {
    if (!this.deps.settings.rumble || seat.persona || seat.cfg.device === 'kbm' || this.watching || this.away(seat)) return;
    this.deps.input.rumble(seat.cfg.device, strength, ms);
  }

  /* ───────────────────────────── Outcome ───────────────────────────── */

  private resolve(): void {
    const seat = this.seat!;
    const scene = this.scene!;
    const e = this.engine!;
    const r = this.result!;
    const { audio, ui, settings } = this.deps;
    audio.setFlight(0, 0);
    scene.hole?.setDisc?.(null);
    scene.hole?.setPace?.(1);
    const o = e.resolveThrow(this.thrownSetup!, this.swingResult!, r);
    this.throwSeq++;
    this.lastOutcome = o;
    this.outcomeLie = o.newLie;
    this.refreshStandings();
    // A bot's swing is its own (launch keeps it here too), so a bot's shank is named as well.
    const beat = outcomeBeat(o, settings.units, this.swingResult);
    for (const line of beat.lines) ui.callout(line.text, line.tone);
    if (beat.sfx) audio.play(beat.sfx.id, { intensity: beat.sfx.intensity });
    const g = scene.golfer(seat.golfer.id);
    // The golfer's own reaction. After a make it waits for the cut from the chains (tickOutcome).
    const mood = reactionMood(o, { startLeftM: this.lie?.distanceToBasket, putt: this.thrownSetup?.shot === 'putt' });
    const clip = mood ? this.reactions.next(seat.golfer, mood) : null;
    const made = o.holed && r.rest.inBasket;
    this.reactionClip = made ? clip : null;
    this.reactionAt = -1;
    g?.play(clip && !made ? clip : 'idle');
    scene.setResting(seat.index, this.flyDisc);
    this.flyDisc = null;
    scene.fx.setTrail(null, 0, seat.cfg.color);

    // Hold on the disc from the side the camera is already on, or circle the basket after a make.
    const rest = r.rest.position;
    if (made && this.reactionClip && g) {
      // The chains from the side for a beat, then the golfer (tickOutcome): from along the putt's
      // line the golfer stands in front of them.
      const world = e.world();
      chainsHold(world, world.basket, g.object.position, seat.golfer.handedness === 'left' ? -1 : 1, this.shotHold);
      scene.camera.set(this.shotHold);
      scene.camera.cut();
    } else if (o.holed && r.rest.inBasket) {
      const b = e.world().basket;
      this.shotOrbit.target.x = b.x;
      this.shotOrbit.target.y = b.y + 1.0;
      this.shotOrbit.target.z = b.z;
      this.shotOrbit.distance = 5;
      this.shotOrbit.height = 1.2;
      scene.camera.set(this.shotOrbit);
    } else {
      // Behind the disc on its line to the basket, so the shot left reads at a glance; turned to
      // the nearest clear bearing when that spot is in the trees.
      const world = e.world();
      const b = world.basket;
      const far = dist2D(rest.x, rest.z, b.x, b.z) > 0.5;
      const cam = scene.threeCamera.position;
      const camH = dirToHeading(rest.x - cam.x, rest.z - cam.z);
      copyVec(rest, this.shotHold.target);
      const hold = this.shotHold;
      hold.distance = 5;
      hold.height = 1.7;
      if (far) {
        // A nearby basket stands off center, out from under the callouts.
        hold.heading = outcomeHoldHeading(world, rest, b, camH, hold.distance, hold.height);
      } else {
        const h = Number.isFinite(camH) ? camH : this.thrownSetup!.heading;
        hold.heading = clearHoldHeading(world, rest, h, h, hold.distance, hold.height);
      }
      scene.camera.set(this.shotHold);
      // From the far side of the disc a blend sweeps right over it, looking straight down; cut instead.
      if (Number.isFinite(camH) && Math.abs(angleDiff(this.shotHold.heading, camH)) > HOLD_CUT_RAD) scene.camera.cut();
    }
    this.hud!.flight.distanceM = o.distanceThrownM;
    this.hud!.flight.heightM = 0;
    this.hud!.flight.speed = 0;
    this.stage = 'outcome';
    this.stageT = 0;
    // A click on an earlier Next that landed after its outcome ended must not end this one.
    takeHudNext(this.deps.ui);
    this.updateLieMarkersAfterThrow();
  }

  private updateLieMarkersAfterThrow(): void {
    this.mapLies = this.mapLiesNow();
  }

  private tickOutcome(dt: number): void {
    const seat = this.seat!;
    this.stageT += dt;
    const any = this.deps.input.any();
    const practice = this.config!.mode === 'practice';
    if (practice && !this.scripted(seat) && this.deps.input.device(seat.cfg.device).pressed('retry')) {
      this.retry();
      return;
    }
    this.writeHud('result');
    if (this.reactionClip && this.stageT >= this.chainsBeatS(seat)) this.cutToReaction(seat);
    // A throw watched from another screen is a person's: it holds for Next like any other, and Next
    // on any screen moves every screen on, as any controller's does on one screen.
    const scripted = !!seat.persona;
    const auto = scripted || this.deps.settings.fastPlay;
    const autoAfter = this.reactionAt >= 0
      ? this.reactionAt + (scripted ? REACTION_PACE.holdBotS / this.timeScale : REACTION_PACE.holdFastS)
      : PACE.outcomeAutoS / (scripted ? this.timeScale : 1);
    // A click on Next during the grace is kept until the grace is over.
    const next = this.stageT >= PACE.outcomeGraceS && (pressedNext(any) || takeHudNext(this.deps.ui));
    const link = this.link;
    const beat = `o${this.throwSeq}`;
    if (next) link?.sendNext(beat);
    // A screen that watched the throw reaches its outcome a beat after the thrower's: another player's
    // Next waits until this one has shown the result, and the celebration after a make. A next throw
    // already here (its thrower plays on fast play) moves on the same way.
    const shownS = this.reactionClip ? Infinity : this.reactionAt >= 0 ? this.reactionAt + REACTION_PACE.holdFastS : PACE.outcomeAutoS;
    const shared = !!link && this.stageT >= shownS && (link.hasNext(beat) || link.hasThrow(this.throwSeq));
    if (next || shared || (auto && this.stageT >= autoAfter)) this.advance();
  }

  /** How long a make stays on the chains before the cut to the golfer. */
  private chainsBeatS(seat: Seat): number {
    if (seat.persona) return REACTION_PACE.chainsBotS / this.timeScale;
    return this.deps.settings.fastPlay ? REACTION_PACE.chainsFastS : REACTION_PACE.chainsS;
  }

  /** From the chains to the golfer, front three-quarter and head to toe, as their reaction starts. */
  private cutToReaction(seat: Seat): void {
    const clip = this.reactionClip!;
    this.reactionClip = null;
    this.reactionAt = this.stageT;
    const scene = this.scene!;
    // A waiting player's oval would sit under the celebration; the next turn puts them back.
    scene.fx.setLieMarkers([]);
    const g = scene.golfer(seat.golfer.id);
    if (!g) return;
    const world = this.engine!.world();
    copyVec(g.object.position, this.tmpV);
    const side = seat.golfer.handedness === 'left' ? -1 : 1;
    reactionHold(world, this.tmpV, -g.object.rotation.y, seat.golfer.appearance.heightM, side, world.basket, this.shotHold, scene.gr.sunDirection());
    scene.camera.set(this.shotHold);
    scene.camera.cut();
    g.play(clip);
  }

  private retry(): void {
    const seat = this.seat!;
    this.engine!.retry();
    this.retries++;
    this.scene!.setResting(seat.index, null);
    this.refreshStandings();
    // The erased throw's lines (an OB, its distances) would sit over the retried tee.
    clearCallouts(this.deps.ui);
    this.prepareTurn();
    this.enterAim();
  }

  private advance(): void {
    const e = this.engine!;
    const phase = e.advance();
    if (phase === 'turn') {
      this.prepareTurn();
      this.enterAim();
      // A new player across the hole: cut to them rather than fly the camera over.
      const cam = this.scene!.threeCamera.position;
      const p = this.lie!.position;
      if (Math.hypot(cam.x - p.x, cam.z - p.z) > CUT_BEYOND_M) {
        this.setAimCamera();
        this.scene!.camera.cut();
      }
    } else if (phase === 'holeDone') {
      this.enterSummary();
    } else if (phase === 'roundDone') {
      this.enterResults();
    }
  }

  /* ───────────────────────────── Between holes ───────────────────────────── */

  private enterSummary(): void {
    const e = this.engine!;
    const { ui } = this.deps;
    const last = e.state.holeIndex >= e.config.holes.length - 1;
    this.refreshStandings();
    if (last) {
      e.advance();
      this.enterResults();
      return;
    }
    ui.setScorecard(e.scorecard(), this.standings);
    ui.hud.setVisible(false);
    clearCallouts(ui);
    ui.show('holeSummary');
    // Players still mashing Next from the last outcome must not close it unread (B is Back there).
    holdOffPresses(this.deps.input);
    this.stage = 'holeSummary';
    this.stageT = 0;
    this.summaryDone = false;
    this.nextLoading = false;
    this.turnInfo = null;
    this.orbitBasket();
    this.prebuildPending = true;
  }

  private tickSummary(dt: number): void {
    const e = this.engine!;
    const { ui } = this.deps;
    this.stageT += dt;
    this.scene!.camera.set(this.shotOrbit);
    if (this.prebuildPending && this.stageT > 0) {
      // A frame after the summary shows, so it paints first.
      this.prebuildPending = false;
      this.nextViewAsked = false;
      this.nextHorizon = this.askHorizon(e.course, e.config.holes[e.state.holeIndex + 1]);
      this.nextGround = this.askGround(e.course, e.config.holes[e.state.holeIndex + 1]);
      this.nextPieces = this.askPieces(e.course, e.config.holes[e.state.holeIndex + 1], this.scene!.gr);
    }
    if (!this.prebuildPending && !this.nextViewAsked) {
      const next = this.stepNextWorld(this.holding ? NEXT_HOLD_SLICE_MS : BUILD_SLICE_MS);
      if (next) {
        this.nextViewAsked = true;
        const handed = this.handOver(next, this.nextHorizon, this.nextGround, this.nextPieces);
        this.nextHorizon = null;
        this.nextGround = null;
        this.nextPieces = null;
        job('hole view build', () => this.scene!.prebuild(next, handed));
      }
    }
    const people = this.seats.some((s) => !s.persona);
    if (!this.summaryDone && !people && this.stageT >= PACE.summaryAutoS / this.timeScale) {
      if (ui.current() === 'holeSummary') ui.show('none');
      this.summaryDone = true;
    }
    if (!this.summaryDone && this.stageT >= SUMMARY_SHARED_MIN_S && this.link?.hasNext(`s${e.state.holeIndex}`)) {
      // Another player pressed Continue: this screen's summary (or the scorecard opened from it) closes too.
      const cur = ui.current();
      if (cur === 'holeSummary' || cur === 'scorecard') ui.show('none');
      this.summaryDone = true;
    }
    if (!this.summaryDone && people && ui.current() === 'none') {
      // Only its Continue moves on. Should anything have closed it (a menu's Resume shows 'none'),
      // the round would sit here for good; bring it back.
      ui.show('holeSummary');
      holdOffPresses(this.deps.input);
    }
    if (!this.summaryDone || this.nextLoading) return;
    if (!this.nextViewAsked) {
      // Dismissed before the next world is built: hold on the loading screen while it finishes.
      if (ui.current() !== 'loading') {
        ui.show('loading');
        ui.setLoading(0.3, `Walking to hole ${e.config.holes[e.state.holeIndex + 1]}.`);
      }
      this.setHolding(true, NEXT_HOLD_SLICE_MS);
      return;
    }
    this.nextLoading = true;
    if (e.advance() !== 'intro') {
      this.enterResults();
      return;
    }
    const world = e.world();
    const scene = this.scene!;
    if (!scene.isReady(world)) {
      ui.show('loading');
      ui.setLoading(0.5, `Walking to hole ${world.number}.`);
      this.setHolding(true, NEXT_HOLD_SLICE_MS);
    }
    const gen = this.gen;
    scene
      .takeHole(world)
      .then((view) => {
        if (gen !== this.gen) {
          view.dispose();
          return;
        }
        this.setHolding(false);
        job('show hole', () => scene.showHole(world, view));
        job('begin hole', () => this.beginHole());
        if (ui.current() === 'loading') ui.show('none');
      })
      .catch((err: unknown) => {
        if (gen === this.gen) this.fail(err);
      });
  }

  private enterResults(): void {
    const e = this.engine!;
    const { ui } = this.deps;
    this.setHolding(false);
    this.refreshStandings();
    ui.setScorecard(e.scorecard(), this.standings);
    setPlayerStats(ui, e.state.players.map((p) => ({ ...p.stats })));
    ui.hud.setVisible(false);
    clearCallouts(ui);
    ui.show('results');
    // The same for the results, where A would start the round again.
    holdOffPresses(this.deps.input);
    this.stage = 'results';
    this.turnInfo = null;
    this.orbitBasket();
    this.deps.audio.setFlight(0, 0);
    this.deps.audio.setMusic?.('menu');
    if (!this.roundOverFired) {
      this.roundOverFired = true;
      for (const cb of this.roundOverCbs) {
        try {
          cb();
        } catch (err) {
          this.fail(err);
        }
      }
    }
  }

  private tickResults(): void {
    this.scene!.camera.set(this.shotOrbit);
    // The results carry the only ways on (again, or the menu); nothing should leave the orbit bare.
    if (this.deps.ui.current() === 'none') this.deps.ui.show('results');
  }

  private orbitBasket(): void {
    const b = this.engine!.world().basket;
    const o = this.shotOrbit;
    o.target.x = b.x;
    o.target.y = b.y + 1;
    o.target.z = b.z;
    o.distance = 9;
    o.height = 3.5;
    o.speed = 0.12;
    this.scene!.camera.set(o);
    // A putter stands about the orbit's radius from the basket, and the camera would pass through them.
    this.scene!.showOnlyGolfer(null);
  }

  /* ───────────────────────────── HUD ───────────────────────────── */

  private refreshStandings(): void {
    this.standings = this.engine ? this.engine.standings() : [];
    this.pushCard();
  }

  /**
   * The UI keeps the last card it was given, and the pause menu's Scorecard shows it: without this it
   * would be the last round's card at a new round's start, or a hole behind mid-round.
   */
  private pushCard(): void {
    if (this.engine) this.deps.ui.setScorecard(this.engine.scorecard(), this.standings);
  }

  private writeHud(phase: 'aim' | 'swing' | 'flight' | 'result'): void {
    const hud = this.hud;
    const seat = this.seat;
    const t = this.turnInfo;
    const e = this.engine;
    if (!hud || !seat || !t || !e) return;
    const { ui, settings } = this.deps;
    const vm = hud.vm;
    const world = e.world();
    const s = phase === 'aim' || phase === 'swing' ? this.setup! : this.thrownSetup ?? this.setup!;
    vm.units = settings.units;
    vm.phase = phase;
    vm.device = seat.cfg.device;
    vm.hole.number = world.number;
    vm.hole.par = world.par;
    vm.hole.lengthM = world.lengthM[seat.cfg.tee];
    vm.hole.name = world.name;
    vm.player.name = seat.cfg.name;
    vm.player.color = seat.cfg.color;
    vm.player.toPar = standingOf(this.standings, seat.index)?.toPar ?? 0;
    vm.player.throwNumber = t.throwNumber;
    vm.player.forScore = t.forScore;
    const away = this.watching || this.away(seat);
    vm.player.deviceLabel = away ? 'Online' : seat.deviceLabel;
    // After a throw the lie panel shows what is left.
    writeLie(vm, phase === 'result' ? this.outcomeLie ?? t.lie : this.lie!, t.isPutt);
    if (phase === 'result' && this.lastOutcome) vm.lie.distanceM = this.lastOutcome.distanceLeftM;
    const ws = this.windFor(seat.difficulty).state;
    vm.wind.speed = ws.speed;
    vm.wind.rel = wrapAngle(ws.heading - s.heading);
    const bag = seat.bag;
    const di = indexOfDisc(bag, s.discId);
    writeShot(vm, s, bag[di] ?? discById(s.discId), di, bag.length);
    const p = this.prediction;
    if ((phase === 'aim' || phase === 'swing') && p && seat.difficulty.preview !== 'none') {
      hud.prediction.carryM = p.carry;
      hud.prediction.totalM = p.total;
      vm.prediction = hud.prediction;
    } else {
      vm.prediction = null;
    }
    vm.makeChance = phase === 'aim' || phase === 'swing' ? this.makeChanceFor(s) : null;
    vm.swing = phase === 'swing' ? this.swingState : null;
    // A bot's replay runs on the game clock, which fast-forward changes, so the HUD draws it as it comes.
    vm.meterTracks = phase === 'swing' && !this.scripted(seat) ? this.meterTracks : null;
    vm.powerTarget = phase === 'swing' || phase === 'aim' ? this.tickPower : null;
    vm.flight = phase === 'flight' || phase === 'result' ? hud.flight : null;
    vm.standings = this.standings;
    vm.caddieNote = phase === 'aim' && !away ? this.caddieNote : '';
    const mech = seat.cfg.swing;
    if (away && phase === 'aim') vm.hints = HINTS.none;
    else if (seat.persona || away) vm.hints = phase === 'result' ? HINTS.result(false) : HINTS.watch;
    else if (phase === 'aim') vm.hints = HINTS.aim(mech, seat.cfg.device !== 'kbm');
    else if (phase === 'swing') vm.hints = HINTS.swing(mech, this.swingState?.phase ?? 'ready', seat.cfg.device !== 'kbm');
    else if (phase === 'flight') vm.hints = HINTS.flight;
    else vm.hints = HINTS.result(this.config!.mode === 'practice');
    ui.hud.update(vm);

    // Mini map: every lie, and the aim line while aiming. Each new aim redraws it, so a turning aim
    // sends one at most every MAP_GAP_MS; the last one always goes out.
    if (phase === 'aim' || phase === 'swing') {
      const a = this.mapAim;
      const lp = this.lie!.position;
      const landing = p ? p.landing : null;
      const moved = a.heading !== s.heading || a.landing !== landing || a.from.x !== lp.x || a.from.z !== lp.z;
      const now = moved ? performance.now() : 0;
      if (!moved || now - this.mapAt >= MAP_GAP_MS) {
        if (moved) this.mapAt = now;
        copyVec(lp, a.from);
        a.heading = s.heading;
        a.landing = landing;
        ui.hud.setMap(world, this.mapLies, a);
      }
    } else {
      ui.hud.setMap(world, this.mapLies, null);
    }
  }

  /* ───────────────────────────── Misc ───────────────────────────── */

  private holesPlayed(): number {
    const e = this.engine!;
    const ph = e.state.phase;
    return e.state.holeIndex + (ph === 'holeDone' || ph === 'roundDone' ? 1 : 0);
  }

  private onDevicesChanged(): void {
    if (!this.isActive) return;
    const { input, ui } = this.deps;
    const dropped: DeviceId[] = [];
    for (const s of this.seats) {
      if (s.persona || s.cfg.device === 'kbm' || this.away(s)) continue;
      const now = input.device(s.cfg.device).connected;
      if (s.connected && !now && !dropped.includes(s.cfg.device)) dropped.push(s.cfg.device);
      s.connected = now;
    }
    if (!dropped.length) return;
    const names = listOf(dropped.map(deviceName));
    const screen = ui.current();
    if (!this.isPaused && PAUSE_ON_DROP.has(this.stage) && (screen === 'none' || screen === 'scorecard')) {
      this.pause();
      ui.callout(`${names} dropped. Paused.`, 'bad');
      ui.show('pause');
    } else {
      // Already paused, or no turn under way (loading, the summary, the results): only say it. The
      // seat's own turn then says how to take it over.
      ui.callout(`${names} dropped.`, 'bad');
    }
  }

  /** A person's seat whose controller is gone: nothing can play the turn until it comes back or another device takes it. */
  private orphaned(seat: Seat): boolean {
    return !seat.persona && !this.away(seat) && seat.cfg.device !== 'kbm' && !this.deps.input.device(seat.cfg.device).connected;
  }

  private sayOrphaned(seat: Seat): void {
    const { input, ui } = this.deps;
    const pad = input.devices().find((d) => d.kind === 'gamepad' && d.connected);
    const how = pad ? `Press ${input.glyph('confirm', pad.id) || 'A'} on any controller` : `Press ${input.glyph('confirm', 'kbm') || 'Enter'}`;
    ui.callout(`${deviceName(seat.cfg.device)} is not connected. ${how} to play ${seat.cfg.name}.`, 'bad');
    this.orphanS = ORPHAN_REPEAT_S;
  }

  /**
   * While a seat's controller is gone, the first confirm from any device still here takes the seat
   * over, as a spare controller reclaims a dropped slot in the lobby. That press must not also swing.
   * A seat whose own device is connected never gets here, so hot-seat turns stay with their owners.
   */
  private takeOver(seat: Seat): boolean {
    const { input, ui } = this.deps;
    if (ui.current() !== 'none') return false;
    const by = input.devices().find((d) => d.connected && d.id !== seat.cfg.device && d.pressed('confirm'));
    if (!by) return false;
    // A copy: the round's config (kept for Restart) still names the seat's own device.
    seat.cfg = { ...seat.cfg, device: by.id };
    seat.deviceLabel = deviceName(by.id);
    seat.connected = true;
    this.swingGuard.arm();
    this.swingAtMs = null;
    ui.callout(`${seat.deviceLabel} plays for ${seat.cfg.name}.`, 'neutral');
    this.rumble(seat, TURN_RUMBLE.strength, TURN_RUMBLE.ms);
    return true;
  }

  /**
   * Build the next hole's world a slice at a time; the world once it is built, else null (and null
   * on the last hole).
   */
  private stepNextWorld(budgetMs: number): HoleWorld | null {
    const e = this.engine;
    if (!e) return null;
    const i = e.state.holeIndex + 1;
    if (i >= e.config.holes.length) return null;
    if (this.nextWorldIndex !== i) {
      this.nextWorldIndex = i;
      this.nextBuilt = null;
      this.nextWorld = buildHoleWorldSliced(e.course, e.config.holes[i]);
    }
    if (!this.nextBuilt && this.nextWorld) {
      const w = job('world build', () => this.nextWorld!.step(budgetMs));
      if (w) {
        this.nextBuilt = w;
        this.nextWorld = null;
      }
    }
    return this.nextBuilt;
  }

  /** Over the loading screen between holes (or before the first), builds take bigger slices. */
  private setHolding(on: boolean, ms = HOLD_SLICE_MS): void {
    this.holding = on;
    setBuildBudget(on ? ms : BUILD_BUDGET_MS);
  }

  /** The ground's geometry from the worker, or null without one. */
  private askGround(course: CourseDef, hole: number): Promise<GroundData | null> | null {
    return this.previews?.async ? this.previews.ground(course.id, hole) : null;
  }

  /** What the worker made for a hole, given to its world once it all arrives, before the view builds. */
  private handOver(
    world: HoleWorld, horizon: Promise<HorizonData | null> | null, ground: Promise<GroundData | null> | null, pieces: Promise<HolePieces | null> | null,
  ): Promise<unknown> {
    const all = Promise.all([
      horizon?.then((d) => d && giveHorizon(world, d)),
      ground?.then((d) => d && giveGround(world, d)),
      pieces?.then((d) => d && giveHolePieces(world, d)),
    ]);
    if (!horizon && !ground && !pieces) return all;
    // A worker that has not answered by then is not waited for: the view makes what it lacks itself,
    // a piece at a time, and an answer that comes later is the same data, taken or not.
    return Promise.race([all, new Promise<void>((resolve) => setTimeout(resolve, WORKER_WAIT_MS))]);
  }

  /** The view's plain-data pieces from the worker (render/holePieces.ts), or null without one. */
  private askPieces(course: CourseDef, hole: number, gr: GameRenderer): Promise<HolePieces | null> | null {
    if (!this.previews?.async) return null;
    return this.previews.pieces(course.id, hole, farForestBudget(isAceRenderer(gr) ? gr.quality() : { treeFullDetailM: 80 }));
  }

  /** The worker's horizon map for a hole with a pond or creek, or null. */
  private askHorizon(course: CourseDef, hole: number): Promise<HorizonData | null> | null {
    const def = course.holes.find((h) => h.number === hole);
    if (!this.previews?.async || !def?.water?.some((w) => w.kind !== 'sea')) return null;
    return this.previews.horizon(course.id, hole);
  }

  /** Feed the asset loader's progress into the loading bar while a hole builds. */
  private trackAssets(gen: number, from: number, to: number, label: string): () => void {
    const gr = this.scene?.gr;
    const ace = gr && isAceRenderer(gr) ? asAceRenderer(gr) : null;
    if (!ace) return () => {};
    const id = setInterval(() => {
      if (gen !== this.gen) return;
      const p = ace.assets.progress();
      this.deps.ui.setLoading(from + (to - from) * p.fraction, p.current ? `${label} ${p.current}.` : label);
    }, 100);
    return () => clearInterval(id);
  }

  private fail(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(err);
    if (typeof window !== 'undefined' && window.__ERROR__ === undefined) window.__ERROR__ = msg;
    if (msg !== this.error) {
      this.error = msg;
      try {
        this.deps.ui.callout(`Something broke. ${msg}`, 'bad');
      } catch {
        // The UI is the last place to report from; if it throws too, the snapshot still has it.
      }
    }
  }
}

const CALM = { heading: 0, speed: 0, gust: 0 };

/**
 * The aim camera sits right of the line by default, which suits a right-handed backhand. Golfers
 * whose body sits right of the release need it on the left, or they hide the basket.
 */
function aimSide(golfer: GolferDef, style: ThrowStyle, shot: ShotType): 1 | -1 {
  const right = golfer.handedness === 'right';
  const forehandLike = shot !== 'putt' && (style === 'forehand' || style === 'tomahawk');
  return right !== forehandLike ? 1 : -1;
}

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Same disc, style, shot, and angles. */
function sameShape(a: ShotSetup, b: ShotSetup): boolean {
  return a.discId === b.discId && a.style === b.style && a.shot === b.shot && a.hyzerDeg === b.hyzerDeg && a.launchDeg === b.launchDeg
    && a.noseDeg === b.noseDeg;
}

/** Solves for the same disc, style, and shot hint each other. */
function hintKey(s: ShotSetup): string {
  return `${s.discId}|${s.style}|${s.shot}`;
}

function solveMode(s: ShotSetup, a: Advice | null): 'range' | 'putt' {
  return a?.putt && s.shot === 'putt' ? 'putt' : 'range';
}

function indexOfDisc(bag: DiscDef[], id: string): number {
  for (let i = 0; i < bag.length; i++) if (bag[i].id === id) return i;
  return 0;
}

function copyVec(a: Vec3, out: Vec3): Vec3 {
  out.x = a.x;
  out.y = a.y;
  out.z = a.z;
  return out;
}

/** Timeline keys (seconds since the swing began) on the performance.now() clock. */
function wallTrack(keys: MeterKey[], originMs: number): MeterTrack {
  return { keys: keys.map((k) => ({ atMs: originMs + k.s * 1000, value: k.value })) };
}

/** Let the loading bar paint. A hidden tab never fires rAF, so a timer backs it up. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    setTimeout(go, 50);
  });
}
