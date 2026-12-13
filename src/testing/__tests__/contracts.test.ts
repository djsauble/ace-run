/**
 * Module exports from DESIGN §3, pinned two ways.
 *
 * - Types: `npm run typecheck` fails here when a module's export drifts from the design signature.
 *   If you own that module, fix your export, not this file.
 * - Runtime: the pure-logic modules import in plain Node (no DOM, no WebGL) and export every name.
 */
import { describe, expect, it } from 'vitest';
import type * as Ai from '../../ai';
import type * as App from '../../app';
import type * as Audio from '../../audio';
import type * as Constants from '../../core/constants';
import type * as CoreMath from '../../core/math';
import type * as Noise from '../../core/noise';
import type * as RngMod from '../../core/rng';
import type * as Storage from '../../core/storage';
import type {
  Bot, BotPersona, CaddieContext, CaddieSuggestion, CameraDirector, CharacterView, CourseDef, DifficultyDef, DifficultyId,
  DiscDef, DiscView, FlightFx, FlightPrediction, GameRenderer, GolferDef, HoleView, HoleWorld, InputManager, LieInfo,
  PuttSolution, Quat, ReleaseInput, ReleaseState, RoundConfig, RoundEngine, Settings, ShotSetup, ShotType, SimOptions,
  SpeciesDef, SpeciesId, SurfaceType, SwingController, SwingMechanic, ThrowResult, ThrowStyle, UI, UiDeps, AudioEngine,
  Vec3, WindField, WindPresetId, WindState,
} from '../../core/types';
import type * as Units from '../../core/units';
import type * as Course from '../../course';
import type * as Courses from '../../courses';
import type * as Data from '../../data';
import type * as Game from '../../game';
import type * as Input from '../../input';
import type * as Physics from '../../physics';
import type * as Render from '../../render';
import type * as Ui from '../../ui';

/* ── Type-level checks. `Same` is exact: parameter types, optionality, and return types must all match. ── */

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Pin<T extends true> = T;

// core/math.ts
type _headingToDir = Pin<Same<typeof CoreMath.headingToDir, (h: number, out?: Vec3) => Vec3>>;
type _dirToHeading = Pin<Same<typeof CoreMath.dirToHeading, (x: number, z: number) => number>>;
type _wrapAngle = Pin<Same<typeof CoreMath.wrapAngle, (a: number) => number>>;
type _angleDiff = Pin<Same<typeof CoreMath.angleDiff, (a: number, b: number) => number>>;
type _clamp = Pin<Same<typeof CoreMath.clamp, (v: number, lo: number, hi: number) => number>>;
type _lerp = Pin<Same<typeof CoreMath.lerp, (a: number, b: number, t: number) => number>>;
type _smoothstep = Pin<Same<typeof CoreMath.smoothstep, (e0: number, e1: number, x: number) => number>>;
type _dist2D = Pin<Same<typeof CoreMath.dist2D, (ax: number, az: number, bx: number, bz: number) => number>>;
type _degToRad = Pin<Same<typeof CoreMath.degToRad, (d: number) => number>>;
type _radToDeg = Pin<Same<typeof CoreMath.radToDeg, (r: number) => number>>;
type _quatFromAxisAngle = Pin<Same<typeof CoreMath.quatFromAxisAngle, (axis: Vec3, angle: number, out?: Quat) => Quat>>;
type _quatMultiply = Pin<Same<typeof CoreMath.quatMultiply, (a: Quat, b: Quat, out?: Quat) => Quat>>;
type _quatRotate = Pin<Same<typeof CoreMath.quatRotate, (q: Quat, v: Vec3, out?: Vec3) => Vec3>>;
type _quatSlerp = Pin<Same<typeof CoreMath.quatSlerp, (a: Quat, b: Quat, t: number, out?: Quat) => Quat>>;
type _quatNormalize = Pin<Same<typeof CoreMath.quatNormalize, (q: Quat, out?: Quat) => Quat>>;

// core/rng.ts
interface DesignRng {
  next(): number;
  range(a: number, b: number): number;
  gauss(): number;
  int(n: number): number;
  fork(label: string | number): DesignRng;
}
type _Rng = Pin<Same<RngMod.Rng, DesignRng>>;
type _createRng = Pin<Same<typeof RngMod.createRng, (seed: number) => RngMod.Rng>>;
type _hashSeed = Pin<Same<typeof RngMod.hashSeed, (...parts: (string | number)[]) => number>>;

// core/noise.ts
type _createNoise2D = Pin<Same<typeof Noise.createNoise2D, (seed: number) => (x: number, z: number) => number>>;
type _fbm2D = Pin<Same<
  typeof Noise.fbm2D,
  (noise: (x: number, z: number) => number, x: number, z: number, octaves: number, lacunarity?: number, gain?: number) => number
>>;

// core/units.ts
type _formatDistance = Pin<Same<typeof Units.formatDistance, (m: number, units: 'ft' | 'm') => string>>;
type _formatSpeed = Pin<Same<typeof Units.formatSpeed, (ms: number, units: 'ft' | 'm') => string>>;
type _formatToPar = Pin<Same<typeof Units.formatToPar, (toPar: number) => string>>;

// core/storage.ts
type _loadJSON = Pin<Same<typeof Storage.loadJSON, <T>(key: string, fallback: T) => T>>;
type _saveJSON = Pin<Same<typeof Storage.saveJSON, (key: string, value: unknown) => void>>;
type _defaultSettings = Pin<Same<typeof Storage.defaultSettings, () => Settings>>;

// core/constants.ts: every SurfaceType has a raster code.
type _surfaceCodes = Pin<Same<(typeof Constants.SURFACE_TYPES)[number], SurfaceType>>;

// data
type _DISCS = Pin<Same<typeof Data.DISCS, DiscDef[]>>;
type _discById = Pin<Same<typeof Data.discById, (id: string) => DiscDef>>;
type _GOLFERS = Pin<Same<typeof Data.GOLFERS, GolferDef[]>>;
type _golferById = Pin<Same<typeof Data.golferById, (id: string) => GolferDef>>;
type _DIFFICULTIES = Pin<Same<typeof Data.DIFFICULTIES, Record<DifficultyId, DifficultyDef>>>;
type _PERSONAS = Pin<Same<typeof Data.PERSONAS, Record<BotPersona['id'], BotPersona>>>;
type _WIND_PRESETS = Pin<Same<typeof Data.WIND_PRESETS, Record<WindPresetId, Data.WindPreset>>>;

// physics
type _simulateThrow = Pin<Same<
  typeof Physics.simulateThrow,
  (world: HoleWorld, wind: WindField, disc: DiscDef, release: ReleaseState, opts?: SimOptions) => ThrowResult
>>;
type _computeRelease = Pin<Same<typeof Physics.computeRelease, (input: ReleaseInput) => ReleaseState>>;
type _topSpeed = Pin<Same<typeof Physics.topSpeed, (golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType) => number>>;
type _defaultSetup = Pin<Same<
  typeof Physics.defaultSetup,
  (golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType, heading: number) => ShotSetup
>>;
type _predictFlight = Pin<Same<
  typeof Physics.predictFlight,
  (world: HoleWorld, wind: WindField | null, golfer: GolferDef, disc: DiscDef, setup: ShotSetup, power: number, lie: LieInfo) => FlightPrediction
>>;
type _solvePutt = Pin<Same<
  typeof Physics.solvePutt,
  (world: HoleWorld, wind: WindField, golfer: GolferDef, disc: DiscDef, lie: LieInfo, difficulty: DifficultyDef) => PuttSolution
>>;
type _createWindField = Pin<Same<
  typeof Physics.createWindField,
  (state: WindState, world: HoleWorld, seed: number, scale?: number) => WindField
>>;
type _rollWind = Pin<Same<typeof Physics.rollWind, (preset: WindPresetId, seed: number) => WindState>>;

// course
type _buildHoleWorld = Pin<Same<typeof Course.buildHoleWorld, (course: CourseDef, holeNumber: number) => HoleWorld>>;
type _drawHoleMap = Pin<Same<
  typeof Course.drawHoleMap,
  (ctx: CanvasRenderingContext2D, world: HoleWorld, opts: Course.HoleMapOptions) => void
>>;
type _validateCourse = Pin<Same<typeof Course.validateCourse, (course: CourseDef) => Course.CourseValidation>>;
type _SPECIES = Pin<Same<typeof Course.SPECIES, Record<SpeciesId, SpeciesDef>>>;

// courses
type _COURSES = Pin<Same<typeof Courses.COURSES, CourseDef[]>>;
type _courseById = Pin<Same<typeof Courses.courseById, (id: string) => CourseDef>>;

// game
type _createRound = Pin<Same<typeof Game.createRound, (config: RoundConfig) => RoundEngine>>;
type _makeLie = Pin<Same<
  typeof Game.makeLie,
  (world: HoleWorld, x: number, z: number, onTee: boolean, golfer: GolferDef) => LieInfo
>>;
type _scoreName = Pin<Same<typeof Game.scoreName, (strokes: number, par: number) => string>>;
type _defaultRoundConfig = Pin<Same<typeof Game.defaultRoundConfig, () => RoundConfig>>;

// ai
type _suggestShot = Pin<Same<typeof Ai.suggestShot, (ctx: CaddieContext) => CaddieSuggestion>>;
type _createBot = Pin<Same<typeof Ai.createBot, (persona: BotPersona, seed: number) => Bot>>;
type _simulateRound = Pin<Same<
  typeof Ai.simulateRound,
  (config: RoundConfig, personas: BotPersona['id'][], seed: number) => Ai.RoundReport
>>;

// input
type _createInput = Pin<Same<typeof Input.createInput, (target: Window) => InputManager>>;
type _createSwingController = Pin<Same<typeof Input.createSwingController, (mechanic: SwingMechanic) => SwingController>>;

// render
type _createGameRenderer = Pin<Same<
  typeof Render.createGameRenderer,
  (canvas: HTMLCanvasElement, settings: Settings) => Promise<GameRenderer>
>>;
type _buildHoleView = Pin<Same<typeof Render.buildHoleView, (gr: GameRenderer, world: HoleWorld) => Promise<HoleView>>>;
type _createDiscView = Pin<Same<typeof Render.createDiscView, (disc: DiscDef) => DiscView>>;
type _createCharacter = Pin<Same<typeof Render.createCharacter, (def: GolferDef) => CharacterView>>;
type _renderPortrait = Pin<Same<
  typeof Render.renderPortrait,
  (gr: GameRenderer, def: GolferDef, size: number) => Promise<string>
>>;
type _createCameraDirector = Pin<Same<typeof Render.createCameraDirector, (gr: GameRenderer, settings: Settings) => CameraDirector>>;
type _createFlightFx = Pin<Same<typeof Render.createFlightFx, (gr: GameRenderer) => FlightFx>>;

// ui · audio · app
type _createUI = Pin<Same<typeof Ui.createUI, (root: HTMLElement, deps: UiDeps) => UI>>;
type _createAudio = Pin<Same<typeof Audio.createAudio, () => AudioEngine>>;
type _startApp = Pin<Same<typeof App.startApp, (root: HTMLElement) => void>>;

/* ── Runtime checks, in Node. ── */

const NODE_MODULES: Record<string, { load: () => Promise<Record<string, unknown>>; names: string[] }> = {
  'core/math': {
    load: () => import('../../core/math'),
    names: [
      'headingToDir', 'dirToHeading', 'wrapAngle', 'angleDiff', 'clamp', 'lerp', 'smoothstep', 'dist2D', 'degToRad', 'radToDeg',
      'quatFromAxisAngle', 'quatMultiply', 'quatRotate', 'quatSlerp', 'quatNormalize',
    ],
  },
  'core/rng': { load: () => import('../../core/rng'), names: ['createRng', 'hashSeed'] },
  'core/noise': { load: () => import('../../core/noise'), names: ['createNoise2D', 'fbm2D'] },
  'core/units': { load: () => import('../../core/units'), names: ['formatDistance', 'formatSpeed', 'formatToPar'] },
  'core/storage': { load: () => import('../../core/storage'), names: ['loadJSON', 'saveJSON', 'defaultSettings'] },
  'core/events': { load: () => import('../../core/events'), names: ['createEmitter'] },
  'core/constants': {
    load: () => import('../../core/constants'),
    names: [
      'TITLE', 'GRAVITY', 'AIR_DENSITY', 'CIRCLE1_M', 'CIRCLE2_M', 'SURFACE_TYPES', 'BASKET', 'RELEASE_HEIGHT', 'THROW_TIMING',
      'PLAYER_COLORS', 'SURFACE_PROPS',
    ],
  },
  data: {
    load: () => import('../../data'),
    names: ['DISCS', 'discById', 'GOLFERS', 'golferById', 'DIFFICULTIES', 'PERSONAS', 'WIND_PRESETS'],
  },
  tuning: { load: () => import('../../tuning'), names: ['TUNING'] },
  testing: { load: () => import('../worlds'), names: ['makeTestWorld'] },
  physics: {
    load: () => import('../../physics'),
    names: ['simulateThrow', 'computeRelease', 'topSpeed', 'defaultSetup', 'predictFlight', 'solvePutt', 'createWindField', 'rollWind'],
  },
  course: { load: () => import('../../course'), names: ['buildHoleWorld', 'drawHoleMap', 'validateCourse', 'SPECIES'] },
  courses: { load: () => import('../../courses'), names: ['COURSES', 'courseById'] },
  game: { load: () => import('../../game'), names: ['createRound', 'makeLie', 'scoreName', 'defaultRoundConfig'] },
  ai: { load: () => import('../../ai'), names: ['suggestShot', 'createBot', 'simulateRound'] },
};

describe('pure-logic modules load in Node and export the design names', () => {
  it('runs without a DOM', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
  });
  for (const [name, { load, names }] of Object.entries(NODE_MODULES)) {
    it(name, async () => {
      const mod = await load();
      for (const n of names) expect(mod[n], `${name}.${n}`).toBeDefined();
      expect(typeof (globalThis as { document?: unknown }).document, `${name} defined document`).toBe('undefined');
    });
  }
});
