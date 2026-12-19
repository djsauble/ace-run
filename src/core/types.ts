/**
 * ACE RUN — shared contracts.
 *
 * This file is the frozen interface between modules. It holds types only.
 * Do not edit it. If a contract is wrong or missing something, say so in your
 * final report and work around it inside your own module.
 *
 * Conventions (docs/DESIGN.md §2):
 * - SI units inside the game: meters, seconds, kilograms, radians.
 *   A field that is not SI says so in its name (hyzerDeg, timingSdMs).
 * - World space is right-handed with +Y up.
 * - Heading h (radians): direction = (sin h, 0, -cos h). h = 0 faces -Z ("north").
 *   Positive heading turns clockwise seen from above (toward +X, "east").
 * - A disc's local +Y axis is its top (the flight plate normal).
 * - Spin sign: +1 is counter-clockwise seen from above. -1 is clockwise.
 *   Right-hand backhand and left-hand forehand are -1. The other two are +1.
 * - Hyzer is positive when the disc is banked toward its fade side.
 *   For spin -1 the fade side is the thrower's left. For +1 it is the right.
 * - Data contracts are plain serializable objects. Only the Render section
 *   mentions three.js types.
 */
import type { Object3D, PerspectiveCamera, Scene, WebGLRenderer } from 'three';

/* ───────────────────────────── Primitives ───────────────────────────── */

/** A point on the ground plane. */
export interface Vec2 { x: number; z: number }
export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }
export type Handedness = 'right' | 'left';

/* ─────────────────────────────── Discs ──────────────────────────────── */

export type DiscClass = 'putter' | 'midrange' | 'fairway' | 'distance';

export interface DiscDef {
  id: string;
  name: string;
  maker: string;
  class: DiscClass;
  /** Flight numbers, as printed on a real disc. */
  speed: number;
  glide: number;
  turn: number;
  fade: number;
  massKg: number;
  diameterM: number;
  heightM: number;
  rimWidthM: number;
  plastic: 'premium' | 'baseline';
  /** CSS hex colors. */
  color: string;
  rimColor: string;
  stampColor: string;
  blurb: string;
}

/* ────────────────────────────── Golfers ─────────────────────────────── */

/** Each attribute runs 40..99. Every roster golfer sums to the same budget. */
export interface GolferAttributes {
  /** Arm speed. Sets the top release speed. */
  power: number;
  /** Release direction. Shrinks left/right misses. */
  accuracy: number;
  /** Angle and touch. Shrinks hyzer, nose, and distance-control misses. */
  control: number;
  /** Shrinks every putting miss. */
  putting: number;
  /** Forehand skill. Backhand is the baseline; this scales forehand speed and misses. */
  forehand: number;
  /** Recovery. Shrinks the penalty from bad lies. */
  scramble: number;
}

export type HairStyle = 'bald' | 'buzz' | 'short' | 'medium' | 'long' | 'ponytail' | 'bun' | 'curly' | 'afro' | 'braids';
export type FacialHair = 'none' | 'stubble' | 'mustache' | 'goatee' | 'chinStrap' | 'beard' | 'longBeard';
export type Headwear =
  | 'none' | 'cap' | 'capBackward' | 'flatCap' | 'beanie' | 'visor'
  | 'bucket' | 'sunHat' | 'fedora' | 'headband';
export type Eyewear = 'none' | 'sunglasses' | 'glasses';
export type FrameStyle = 'full' | 'thin' | 'halfRim';
export type TopStyle = 'tee' | 'polo' | 'longSleeve' | 'buttonUp' | 'hoodie' | 'tank' | 'jersey';
export type TopPattern = 'solid' | 'plaid' | 'stripe';
export type BottomStyle = 'shorts' | 'pants' | 'joggers';
export type ShoeStyle = 'runner' | 'trail' | 'canvas' | 'boot';

/**
 * A photo-derived face. The image is a front-on face crop. Landmarks are in
 * normalized image space (0..1, origin top-left) so the head mesh can fit the
 * photo to its own eye line and chin. "Left" and "right" are sides of the
 * image, not of the person: leftEye is the eye nearer the image's left edge.
 * The photo's colors are not trusted: the renderer tints the face toward
 * appearance.skinTone, which is the truth for face and body alike.
 */
export interface FaceTextureDef {
  url: string;
  leftEye: [number, number];
  rightEye: [number, number];
  mouth: [number, number];
  chin: [number, number];
  /** Jaw outline, ear to ear under the chin, in the same space. Masks the photo to the face. */
  contour?: [number, number][];
}

export interface GolferAppearance {
  heightM: number;
  /** 0 slim .. 1 heavy. */
  build: number;
  /** 0 soft .. 1 athletic. */
  muscle: number;
  /** 0 narrow .. 1 broad. */
  shoulders: number;
  /** 0 narrow .. 1 wide. */
  hips: number;
  /** 0 flat .. 1 full. */
  chest: number;
  /** Skeletal frame. Inferred from chest, hips, and shoulders when omitted. */
  frame?: 'masc' | 'fem';
  skinTone: string;
  hair: { style: HairStyle; color: string };
  /** `length` runs 0 short .. 1 long within the style. Defaults by style. */
  facialHair: { style: FacialHair; color: string; length?: number };
  eyebrowColor: string;
  eyeColor: string;
  /** `under` colors the underside of a brim. Defaults to `color`. */
  headwear: { style: Headwear; color: string; accent: string; under?: string };
  eyewear: { style: Eyewear; color: string; frame?: FrameStyle };
  top: {
    style: TopStyle;
    color: string;
    accent: string;
    /** Defaults to solid. */
    pattern?: TopPattern;
    /** Second color of a plaid or stripe. */
    patternColor?: string;
    /** Color of a shirt showing at an open collar. */
    under?: string;
    /** Hoodie only: the hood is worn up. */
    hoodUp?: boolean;
  };
  bottom: { style: BottomStyle; color: string };
  shoes: { color: string; accent: string; style?: ShoeStyle; sole?: string };
  /** Optional photo face. Without it the head uses painted features. */
  face?: FaceTextureDef;
}

export interface GolferDef {
  id: string;
  name: string;
  nickname: string;
  hometown: string;
  bio: string;
  handedness: Handedness;
  preferredStyle: 'backhand' | 'forehand';
  attributes: GolferAttributes;
  appearance: GolferAppearance;
  /** Disc ids. 8..12 discs. */
  bag: string[];
  /** The disc used for putts by default. Must be in the bag. */
  putterId: string;
  /**
   * This golfer's own reactions: clip ids from the character module's library by mood, the most
   * characteristic first. Moods left out use the library's defaults.
   */
  reactions?: Partial<Record<ReactionMood, string[]>>;
  /** True for golfers added from photos. */
  custom?: boolean;
  /** Optional head-and-shoulders photo for menus. Without it menus use a rendered portrait. */
  portrait?: string;
}

/* ──────────────────────── Course authoring format ───────────────────── */

export type ThemeId = 'forest' | 'links' | 'desert' | 'urban' | 'highlands' | 'savanna';
export type TimeOfDayId = 'morning' | 'midday' | 'golden' | 'overcast';
export type WindPresetId = 'calm' | 'breezy' | 'windy' | 'gusty';
export type TeeId = 'pro' | 'am';

export type SpeciesId =
  | 'fir' | 'cedar' | 'maple' | 'alder'      // forest
  | 'pine' | 'oak' | 'cottonwood'            // links and park edges
  | 'juniper' | 'pinyon'                     // desert
  | 'birch'                                  // parks and the moor
  | 'garry'                                  // oak savanna
  | 'snag'                                   // dead trunk, no canopy
  | 'shrub' | 'sage'                         // low bushes
  | 'bramble' | 'thicket';                   // wild brush: low mounds, and over head height

export type SurfaceType =
  | 'tee' | 'fairway' | 'green' | 'rough' | 'deepRough' | 'forestFloor'
  | 'dirt' | 'sand' | 'rock' | 'path' | 'water';

/** A fairway centerline control point, in hole-local meters. */
export interface PathPoint {
  x: number;
  z: number;
  /** Fairway half-width here (m). */
  w: number;
  /** Ground height relative to the tee (m). Interpolated when omitted. */
  y?: number;
  /** Cross slope: rise in meters per meter toward the right of travel. */
  bank?: number;
}

export type TerrainFeature =
  /** Round hill. Negative height makes a hollow. */
  | { kind: 'mound'; x: number; z: number; radius: number; height: number }
  /** Long ridge between two points. Negative height makes a ravine. */
  | { kind: 'ridge'; x1: number; z1: number; x2: number; z2: number; width: number; height: number }
  /** Flat-topped rise with a soft edge. */
  | { kind: 'plateau'; x: number; z: number; radius: number; height: number; edge: number }
  /** A steady slope across the whole hole. Ground rises toward `heading`. */
  | { kind: 'tilt'; heading: number; grade: number }
  /**
   * Surveyed ground: a grid of heights (m), read bilinearly and zero at the pro tee. Node (col, row)
   * stands at (x, z) + cell * (col * U + row * V), where U is the unit vector at `angle` radians
   * from +X toward +Z and V is U turned a quarter turn the same way. Past its edge the grid holds
   * its edge value.
   */
  | { kind: 'heightfield'; x: number; z: number; angle: number; cell: number; cols: number; rows: number; heights: ArrayLike<number> };

export interface WaterDef {
  kind: 'pond' | 'creek' | 'sea';
  /** Outline for ponds and the sea. */
  polygon?: Vec2[];
  /** Centerline for creeks. */
  path?: Vec2[];
  /** Creek width (m). */
  width?: number;
  /** How far the water surface sits below the banks (m). Default 0.6. */
  depth?: number;
}

export interface ObDef {
  polygon: Vec2[];
  /** 'ob': one stroke, relief at the last in-bounds point. 'hazard': one stroke, play it where it lies. */
  kind: 'ob' | 'hazard';
  label?: string;
}

export interface MandoDef {
  x: number;
  z: number;
  /** The disc must pass on this side of the post, as seen from the tee. */
  pass: 'left' | 'right';
  /** Length of the restricted line on the wrong side (m). Default 40. */
  reach?: number;
  dropZone?: Vec2;
}

/** `log` is deadfall: a run is a fallen trunk or limb lying on the ground, a single point a stump. */
export type WallKind = 'brick' | 'stone' | 'railing' | 'post' | 'log';

/** A wall, a railing, a single post, or a log. A disc cannot pass through it (DESIGN §5, §10). */
export interface WallDef {
  kind: WallKind;
  /**
   * Centerline on the ground, in hole-local meters. One point makes a square pillar
   * `thickness` wide: a lamp post, a gate pier, a standing stone.
   */
  path: Vec2[];
  /** Top of the wall above the ground (m). */
  height: number;
  /** Full thickness (m). Default: brick 0.35, stone 0.6, railing 0.06, post 0.14, log 0.45. */
  thickness?: number;
  /**
   * Gaps, in meters along the path from its first point. A plain gap is a gateway, open to the
   * sky. With `head` the wall carries on above that height (a doorway, a window); with `sill` it
   * stands below that height.
   */
  openings?: { from: number; to: number; sill?: number; head?: number }[];
}

export interface VegetationDef {
  /** Trees per 1000 m² outside the fairway. Forest 25..60, park 5..12, links 0..2. */
  density: number;
  /** Species weights. Defaults to the theme mix. */
  mix?: Partial<Record<SpeciesId, number>>;
  /** Extra clear ground beyond the fairway edge (m). Default 1.5. */
  margin?: number;
  /** Shrubs per 1000 m² in the rough. */
  shrubs?: number;
  /** Dense pockets. */
  groves?: { x: number; z: number; radius: number; density: number; mix?: Partial<Record<SpeciesId, number>> }[];
  /** No-tree circles. */
  clearings?: { x: number; z: number; radius: number }[];
  /**
   * Hand-placed trees. These may stand in the fairway. `height` and `canopy` (crown radius), in
   * meters, set a surveyed tree's size outright; the trunk follows the height. `scale` sizes the rest.
   */
  singles?: { x: number; z: number; species: SpeciesId; scale?: number; height?: number; canopy?: number }[];
}

export interface HoleDef {
  number: number;
  name: string;
  par: 3 | 4 | 5;
  seed: number;
  /**
   * Fairway centerline, tee to basket. path[0] is the pro tee. The last point
   * is the basket. Put the tee near (0, 0) and aim the first leg toward -Z.
   */
  path: PathPoint[];
  /** Where the short tee sits along the path, 0..0.5. */
  amTeeAt?: number;
  terrain?: { roughness?: number; features?: TerrainFeature[] };
  vegetation: VegetationDef;
  water?: WaterDef[];
  ob?: ObDef[];
  sand?: { x: number; z: number; radius: number }[];
  rocks?: { x: number; z: number; radius: number }[];
  /** Paved strips: surface `path`. Hard and fast; a disc skips and slides on them. */
  paving?: { path: Vec2[]; width: number }[];
  walls?: WallDef[];
  mandos?: MandoDef[];
  dropZone?: Vec2;
  /**
   * Where the grass is left long, for a course that knows: a grid laid out as a heightfield's, one
   * value a node, read at the nearest node, nonzero where the ground is unmown. Off the fairway an
   * unmown node is `deepRough` and a mown one is `rough`, however far from the fairway. Without it
   * the theme decides.
   */
  unmown?: { x: number; z: number; angle: number; cell: number; cols: number; rows: number; mask: ArrayLike<number> };
  /** Radius of the mown apron around the basket (m). Default 9. */
  greenRadius?: number;
  /** Wind exposure, 0 sheltered .. 1 open. Defaults to the theme value. */
  exposure?: number;
  /** One short line from the caddie, shown on the hole card. */
  tip: string;
}

export interface CourseDef {
  id: string;
  name: string;
  location: string;
  theme: ThemeId;
  blurb: string;
  /** 1 gentle .. 5 brutal. */
  difficulty: 1 | 2 | 3 | 4 | 5;
  seed: number;
  defaultWind: WindPresetId;
  defaultTime: TimeOfDayId;
  signatureHole: number;
  holes: HoleDef[];
}

/* ───────────────────────── Generated hole world ─────────────────────── */

export interface SurfaceProps {
  label: string;
  /** Sliding friction coefficient. */
  friction: number;
  /** Bounce, 0..1. */
  restitution: number;
  /** Speed lost per meter while sliding or rolling through it (1/m). */
  drag: number;
  /** 1 = full power from this lie. */
  liePower: number;
  /** 1 = no extra miss from this lie. Higher is worse. */
  lieError: number;
}

export interface SpeciesDef {
  id: SpeciesId;
  label: string;
  archetype: 'conifer' | 'broadleaf' | 'shrub' | 'snag';
  /** Ranges are [min, max] in meters. */
  height: [number, number];
  trunkRadius: [number, number];
  canopyRadius: [number, number];
  /** Canopy start as a fraction of height. */
  canopyBottom: [number, number];
  /** Chance per meter that a disc inside the canopy strikes a branch. */
  branchiness: number;
}

export interface TreeInstance {
  id: number;
  species: SpeciesId;
  archetype: 'conifer' | 'broadleaf' | 'shrub' | 'snag';
  x: number;
  /** Ground height at the base. */
  y: number;
  z: number;
  height: number;
  trunkRadius: number;
  canopyRadius: number;
  /** Height above the base where the canopy starts (m). */
  canopyBottom: number;
  /** Visual variant index, 0..7. */
  variant: number;
  rotation: number;
}

export interface RockInstance {
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Height as a fraction of radius. */
  squash: number;
  rotation: number;
  variant: number;
}

/**
 * One solid box of a wall, standing on the ground. Walls are cut into boxes short enough to
 * follow the ground; an opening is the absence of a box.
 */
export interface WallBox {
  id: number;
  /** Index into HoleDef.walls of the wall it belongs to, so a run can be drawn as one thing. */
  wall: number;
  kind: WallKind;
  /** Center of the footprint, and the ground height there. */
  x: number;
  y: number;
  z: number;
  /** Direction of the run (the heading convention at the top of this file). */
  heading: number;
  /** Half the length along the run, and half the thickness across it (m). */
  halfLength: number;
  halfThickness: number;
  /**
   * Solid from `bottom` to `top`, in meters above `y`. A box that stands on the ground has
   * bottom 0 and is solid on down into the ground, so no gap opens under it on a slope. Only a
   * box over an opening (a lintel) has bottom above 0.
   */
  bottom: number;
  top: number;
}

export interface TeePlacement {
  x: number;
  y: number;
  z: number;
  /** Direction of the first fairway leg. */
  heading: number;
  width: number;
  length: number;
}

export interface WaterBody {
  kind: 'pond' | 'creek' | 'sea';
  /** World height of the surface. */
  level: number;
  /** Outline, for rendering. */
  polygon: Vec2[];
}

export interface ObRegion {
  polygon: Vec2[];
  kind: 'ob' | 'hazard';
  label: string;
}

export interface MandoGate {
  post: Vec3;
  pass: 'left' | 'right';
  /** A throw whose ground track crosses this segment has missed the mando. */
  missLine: [Vec2, Vec2];
  dropZone: Vec3 | null;
}

/** Rasters over the hole bounds. Row-major, index = row * cols + col. */
export interface HoleGrid {
  originX: number;
  originZ: number;
  /** Cell size (m). */
  cell: number;
  cols: number;
  rows: number;
  heights: Float32Array;
  /** Index into SURFACE_TYPES (core/constants.ts). */
  surface: Uint8Array;
  /** 0 in bounds, 1 OB, 2 hazard. */
  ob: Uint8Array;
}

/**
 * Everything physics, rules, AI, and rendering need to know about one hole.
 * Built by course/buildHoleWorld. Deterministic for a given course and hole.
 * No three.js inside, so it runs in Node.
 */
export interface HoleWorld {
  courseId: string;
  theme: ThemeId;
  number: number;
  name: string;
  par: number;
  tip: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  tees: Record<TeeId, TeePlacement>;
  /** Ground point under the basket pole. */
  basket: Vec3;
  /** Centerline samples about every 2 m, pro tee to basket, on the ground. */
  path: Vec3[];
  /** Fairway half-width at each path sample. */
  pathHalfWidth: number[];
  /** Path length from each tee to the basket (m). */
  lengthM: Record<TeeId, number>;
  exposure: number;
  greenRadius: number;
  grid: HoleGrid;
  trees: TreeInstance[];
  rocks: RockInstance[];
  /** Every wall box on the hole. Empty on most holes. */
  walls: WallBox[];
  water: WaterBody[];
  obRegions: ObRegion[];
  mandos: MandoGate[];
  dropZone: Vec3 | null;
  /** Valid anywhere, also outside the bounds. */
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3): Vec3;
  surfaceAt(x: number, z: number): SurfaceType;
  /** 0 in bounds, 1 OB (water and out-of-bounds ground), 2 hazard. Outside the hole bounds is OB. */
  obAt(x: number, z: number): 0 | 1 | 2;
  /** World height of the water surface here, or -Infinity. */
  waterLevelAt(x: number, z: number): number;
  /** Fills and returns `out` with trees whose trunk is within `radius` of the point. */
  treesNear(x: number, z: number, radius: number, out: TreeInstance[]): TreeInstance[];
  rocksNear(x: number, z: number, radius: number, out: RockInstance[]): RockInstance[];
  /** Fills and returns `out` with wall boxes whose footprint comes within `radius` of the point. */
  wallsNear(x: number, z: number, radius: number, out: WallBox[]): WallBox[];
  /** Distance along the path of the closest centerline point, and the signed side offset. */
  pathInfo(x: number, z: number): { along: number; offset: number; halfWidth: number };
}

/* ──────────────────────────────── Wind ──────────────────────────────── */

export interface WindState {
  /** Direction the wind blows toward. */
  heading: number;
  /** Speed at 10 m over open ground (m/s). */
  speed: number;
  /** 0 steady .. 1 very gusty. */
  gust: number;
}

export interface WindField {
  readonly state: WindState;
  /** Wind velocity at a point and time (m/s). Slower near the ground and in shelter. */
  sample(x: number, y: number, z: number, t: number, out: Vec3): Vec3;
}

/* ─────────────────────────────── Throws ─────────────────────────────── */

export type ThrowStyle = 'backhand' | 'forehand' | 'tomahawk' | 'thumber';
export type ShotType = 'drive' | 'approach' | 'roller' | 'putt';
export type SwingMechanic = 'threeClick' | 'analog';
export type SwingQuality = 'perfect' | 'good' | 'ok' | 'poor' | 'shank';

/** What the player means to throw. */
export interface ShotSetup {
  discId: string;
  style: ThrowStyle;
  shot: ShotType;
  /** Aim direction. */
  heading: number;
  /** Positive hyzer, negative anhyzer. */
  hyzerDeg: number;
  /** Launch angle of the velocity above level ground. */
  launchDeg: number;
  /** Disc pitch relative to its velocity. Negative is nose down. */
  noseDeg: number;
}

/** What the swing mechanic measured. */
export interface SwingResult {
  mechanic: SwingMechanic;
  /** 0..1.15 of the shot's top power. Above 1 is overswing. */
  power: number;
  /** -1.5..1.5. Negative is an early release, positive is late. 0 is perfect. */
  timing: number;
  /** -1..1 sideways drift of the swing path. Analog only, else 0. */
  path: number;
  /** -1..1. Negative is slow, positive is rushed. Analog only, else 0. */
  tempo: number;
  quality: SwingQuality;
}

/** Where and how the next throw starts. */
export interface LieInfo {
  /** Ground point of the lie, or the tee center. */
  position: Vec3;
  surface: SurfaceType;
  onTee: boolean;
  /** Horizontal distance to the basket (m). */
  distanceToBasket: number;
  /** Basket ground height minus lie height (m). */
  elevationToBasket: number;
  slopeDeg: number;
  /** 0 clear .. 1 jammed against a trunk. */
  obstruction: number;
  /** Combined multipliers from surface, slope, and obstruction, after scramble. */
  powerFactor: number;
  errorFactor: number;
  inCircle1: boolean;
  inCircle2: boolean;
}

/** Physical state at the instant of release. */
export interface ReleaseState {
  position: Vec3;
  /**
   * Where the hand set out from: over the lie, at the release height. When given, the disc's path
   * from here to `position` is swept against walls before the flight starts, so a throw can never
   * begin on the far side of a wall or inside one. computeRelease fills it.
   */
  from?: Vec3;
  velocity: Vec3;
  /** Disc body to world. Local +Y is the disc top. */
  orientation: Quat;
  /** World frame, rad/s. Spin plus any wobble. */
  angularVelocity: Vec3;
  spinSign: 1 | -1;
}

export interface ReleaseInput {
  golfer: GolferDef;
  disc: DiscDef;
  setup: ShotSetup;
  swing: SwingResult;
  lie: LieInfo;
  difficulty: DifficultyDef;
  /** Ground height lookup is not needed here; the lie carries the origin. */
  seed: number;
}

export type FlightEventType =
  | 'release' | 'apex'
  | 'trunk' | 'foliage' | 'rock' | 'wall'
  | 'ground' | 'skip' | 'roll' | 'water'
  | 'chains' | 'cage' | 'pole' | 'band'
  | 'holed' | 'rest';

export interface FlightEvent {
  type: FlightEventType;
  /** Seconds since release. */
  t: number;
  position: Vec3;
  /** Disc speed just before the event (m/s). */
  speed: number;
  /** 0..1 loudness and shake. */
  intensity: number;
  surface?: SurfaceType;
  treeId?: number;
  /** The wall box a `wall` event struck (WallBox.id). */
  wallId?: number;
}

export interface ThrowStats {
  releaseSpeed: number;
  spinRpm: number;
  /** Horizontal distance from release to first ground contact (m). */
  carry: number;
  /** Horizontal distance from release to rest (m). */
  total: number;
  /** Highest point above the release height (m). */
  apex: number;
  /** Seconds in the air before first ground contact. */
  airTime: number;
  /** Seconds from release to rest. */
  totalTime: number;
}

export interface ThrowResult {
  /** Samples per second. */
  sampleHz: number;
  count: number;
  /** count * 7 floats: x, y, z, qx, qy, qz, qw. Sample 0 is the release. */
  samples: Float32Array;
  events: FlightEvent[];
  /** Sample index of the first ground contact, or -1. */
  firstGround: number;
  rest: {
    position: Vec3;
    orientation: Quat;
    surface: SurfaceType;
    /** At rest in the basket or held by the chains. */
    inBasket: boolean;
    inWater: boolean;
  };
  stats: ThrowStats;
}

export interface SimOptions {
  seed?: number;
  /** Give up after this many seconds. Default 30. */
  maxTime?: number;
  /** No random branch strikes. Used for previews. */
  ideal?: boolean;
  /** Stop at the first ground contact. */
  stopAtGround?: boolean;
  sampleHz?: number;
}

/** A preview of a shot thrown perfectly. */
export interface FlightPrediction {
  /** count * 3 floats: x, y, z along the air path, release to first ground contact. */
  points: Float32Array;
  count: number;
  /** First ground contact. */
  landing: Vec3;
  rest: Vec3;
  restSurface: SurfaceType;
  restOb: boolean;
  restInBasket: boolean;
  /** Where the path first meets a trunk or rock, or null. */
  blocked: Vec3 | null;
  apex: number;
  carry: number;
  total: number;
  airTime: number;
}

export interface PuttSolution {
  setup: ShotSetup;
  /** Swing power that carries a perfect putt into the chains, 0..1. */
  power: number;
  /** Chance this golfer makes it at this difficulty, 0..1. */
  makeChance: number;
  distance: number;
}

export interface CaddieSuggestion {
  setup: ShotSetup;
  /** Suggested swing power, 0..1. */
  power: number;
  prediction: FlightPrediction;
  /** A short reason, in the game's voice. */
  note: string;
  /**
   * Where the caddie means the disc to come to rest: the basket, or a spot on the way. The power
   * tick for any other disc or shape is solved against this point (DESIGN §8). Missing means the
   * caddie could not say, and the tick stays at `power`.
   */
  target?: Vec3;
}

/* ─────────────────────── Difficulty and settings ────────────────────── */

export type DifficultyId = 'rookie' | 'amateur' | 'pro' | 'tour';

export interface DifficultyDef {
  id: DifficultyId;
  label: string;
  blurb: string;
  /** Swing meter speed multiplier. */
  meterSpeed: number;
  /** Sweet-spot width multiplier. */
  sweetSpot: number;
  /** Scales how much a mistimed swing bends the throw. */
  errorScale: number;
  /** Scales the golfer's own random spread. */
  noiseScale: number;
  /** Scales wind strength. */
  windScale: number;
  /** What the aim preview shows. */
  preview: 'full' | 'noWind' | 'landing' | 'none';
  puttAssist: 'aimAndLine' | 'line' | 'none';
  /** The caddie sets disc, shape, and aim on every new lie. */
  caddieAuto: boolean;
}

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';

export interface Settings {
  units: 'ft' | 'm';
  graphics: GraphicsQuality;
  /** 0.5..1 of device pixels. */
  resolutionScale: number;
  /** Lower the render resolution when frames run long and raise it when there is room. Missing means on. */
  adaptiveResolution?: boolean;
  masterVolume: number;
  sfxVolume: number;
  ambienceVolume: number;
  /** 0..1. Zero turns the soundtrack off. Treat a missing value as 0.5 (older saved settings lack it). */
  musicVolume?: number;
  rumble: boolean;
  cameraShake: boolean;
  showTrail: boolean;
  /** Skip flyovers and celebrations. */
  fastPlay: boolean;
}

/* ───────────────────────────── Round rules ──────────────────────────── */

export type GameMode = 'stroke' | 'match' | 'skins' | 'practice';
export type DeviceId = 'kbm' | 'pad0' | 'pad1' | 'pad2' | 'pad3';

export interface PlayerConfig {
  name: string;
  golferId: string;
  device: DeviceId;
  swing: SwingMechanic;
  difficulty: DifficultyId;
  tee: TeeId;
  /** CSS hex used for this player's trail, markers, and HUD chip. */
  color: string;
}

export interface RoundConfig {
  courseId: string;
  /** Hole numbers in play order. */
  holes: number[];
  mode: GameMode;
  players: PlayerConfig[];
  wind: WindPresetId;
  timeOfDay: TimeOfDayId;
  /** Putts inside this distance are given (m). 0 turns gimmes off. */
  gimmeM: number;
  /** Pick up after par plus this many strokes. 0 means no limit. */
  maxOverPar: number;
  seed: number;
}

export interface PlayerStats {
  throws: number;
  fairwayHits: number;
  fairwayTries: number;
  /** Reached circle 1 in par minus two throws or fewer. */
  c1InReg: number;
  c1xMakes: number;
  c1xTries: number;
  c2Makes: number;
  c2Tries: number;
  obCount: number;
  treeHits: number;
  longestThrowM: number;
  longestPuttM: number;
  aces: number;
  birdiesOrBetter: number;
  scrambles: number;
  scrambleTries: number;
}

export interface PlayerRoundState {
  /** Strokes per hole in play order. 0 until the hole is finished. */
  scores: number[];
  /** Penalty strokes per hole. */
  penalties: number[];
  holeStrokes: number;
  holedOut: boolean;
  pickedUp: boolean;
  lie: LieInfo | null;
  /** The lie before the last throw, for practice retries and replays. */
  prevLie: LieInfo | null;
  stats: PlayerStats;
}

export type RoundPhase = 'intro' | 'turn' | 'holeDone' | 'roundDone';

export interface RoundState {
  phase: RoundPhase;
  /** Index into config.holes. */
  holeIndex: number;
  players: PlayerRoundState[];
  /** Tee order for this hole, as player indices. */
  teeOrder: number[];
  /** Player index whose turn it is, or -1. */
  current: number;
  /** Skins: value riding on the current hole. Match: holes won per player. */
  skinsPot: number;
  skinsWon: number[];
  holesWon: number[];
}

export interface TurnInfo {
  playerIndex: number;
  lie: LieInfo;
  /** 1 for the tee shot. */
  throwNumber: number;
  /** "for birdie", "for par", "to save bogey". */
  forScore: string;
  /** Within circle 2 of the basket. */
  isPutt: boolean;
}

export type Callout =
  | 'ace' | 'albatross' | 'eagle' | 'birdie' | 'par' | 'bogey' | 'doubleBogey' | 'worse'
  | 'parked' | 'chains' | 'longPutt' | 'throwIn' | 'spitOut'
  | 'ob' | 'water' | 'hazard' | 'mando' | 'treeHit' | 'brickHit' | 'stoneHit' | 'ironHit' | 'logHit' | 'skip' | 'roller' | 'bigDrive' | 'fairway' | 'gimme' | 'tapIn' | 'pickup';

export interface ThrowOutcome {
  holed: boolean;
  /** Penalty strokes added by this throw. */
  penalty: number;
  reason: 'ob' | 'water' | 'hazard' | 'mando' | null;
  /** The next lie, or null when holed or picked up. */
  newLie: LieInfo | null;
  /**
   * True when the leftover putt was given, or tapped in from against the basket (the `tapIn`
   * callout then stands in for `gimme`). The stroke is already counted.
   */
  gimme: boolean;
  pickedUp: boolean;
  distanceThrownM: number;
  distanceLeftM: number;
  callouts: Callout[];
  /** Final strokes for the hole when it ended on this throw. */
  holeScore: number | null;
}

export interface ScorecardRow {
  name: string;
  golferId: string;
  color: string;
  /** Strokes per hole in play order. 0 for holes not finished. */
  scores: number[];
  total: number;
  toPar: number;
  thru: number;
}

export interface Scorecard {
  courseName: string;
  mode: GameMode;
  holeNumbers: number[];
  pars: number[];
  /** Length per hole (m): from the am tee when every player plays it, otherwise from the pro tee. */
  lengths: number[];
  rows: ScorecardRow[];
  /** Index into holeNumbers of the hole in play. */
  currentHole: number;
}

export interface Standing {
  playerIndex: number;
  name: string;
  color: string;
  toPar: number;
  total: number;
  thru: number;
  /** Rank, 1-based. Ties share a rank. */
  rank: number;
  /** Mode-specific line: "2 UP", "3 skins". Empty for stroke play. */
  detail: string;
}

export interface RoundEngine {
  readonly config: RoundConfig;
  readonly course: CourseDef;
  readonly state: RoundState;
  /** The hole in play. Cached. */
  world(): HoleWorld;
  /** Wind for the hole in play, already scaled for nobody; apply difficulty.windScale at throw time. */
  wind(): WindField;
  windState(): WindState;
  /** Leave the hole intro and start the first turn. */
  startHole(): void;
  /** Whose turn and from where. Null when the hole or round is over. */
  turn(): TurnInfo | null;
  /** Score a finished throw for the current player. */
  resolveThrow(setup: ShotSetup, swing: SwingResult, result: ThrowResult): ThrowOutcome;
  /** Practice mode: put the current player back on the previous lie. */
  retry(): void;
  /** Move to the next turn, hole, or the end. Returns the new phase. */
  advance(): RoundPhase;
  scorecard(): Scorecard;
  standings(): Standing[];
}

/* ──────────────────────────────── Online ─────────────────────────────── */

/** A throw made on another screen: what was thrown and the flight it flew there. */
export interface RemoteThrow {
  seat: number;
  setup: ShotSetup;
  swing: SwingResult;
  result: ThrowResult;
}

/** Where a player on another screen is aiming right now, and the power their meter's tick shows. */
export interface RemoteAim {
  setup: ShotSetup;
  power: number | null;
}

/**
 * An online round's line to the other players (src/net). Every screen runs the whole round itself;
 * the only things that cross are each throw, from the screen that made it, and the aim before it.
 * `n` counts the round's throws from zero, so every screen plays them in the same order.
 */
export interface RoundLink {
  /** True while this seat is played on another screen. */
  remote(seat: number): boolean;
  /** Throw `n`, once it has arrived. Earlier throws are forgotten. */
  takeThrow(n: number): RemoteThrow | null;
  /** The latest aim for throw `n` from the screen that plays it, or null. */
  aim(n: number): RemoteAim | null;
  sendAim(n: number, seat: number, aim: RemoteAim): void;
  sendThrow(n: number, t: RemoteThrow): void;
  /** True once throw `n` has arrived and not been taken. */
  hasThrow(n: number): boolean;
  /**
   * A player pressed Next on a beat everyone shares, so every screen moves on together as one screen
   * does for any controller. `beat` names it: "o3" the outcome before throw 3, "i0" the first hole's
   * flyover, "s0" its summary.
   */
  sendNext(beat: string): void;
  hasNext(beat: string): boolean;
  /** One line to say (a player left, who plays for them), or null. */
  takeNotice(): string | null;
  /** Leave the room for good. */
  leave(): void;
}

/* ──────────────────────────────── Input ─────────────────────────────── */

export type InputAction =
  | 'confirm' | 'back' | 'pause'
  | 'menuUp' | 'menuDown' | 'menuLeft' | 'menuRight' | 'tabPrev' | 'tabNext'
  | 'swing'
  | 'discNext' | 'discPrev' | 'styleCycle' | 'shotCycle'
  | 'hyzerMore' | 'hyzerLess' | 'launchUp' | 'launchDown' | 'noseUp' | 'noseDown'
  | 'targetView' | 'mapView' | 'scorecard' | 'resetAim' | 'skip' | 'retry' | 'fine';

export type InputAxis = 'aimX' | 'aimY' | 'lookX' | 'lookY' | 'swingX' | 'swingY';

export interface PointerState {
  x: number;
  y: number;
  /** Movement since the last frame (px). */
  dx: number;
  dy: number;
  left: boolean;
  right: boolean;
  /** Wheel steps since the last frame. */
  wheel: number;
}

/** One frame of raw swing input. */
export interface SwingInput {
  /** The swing button went down this frame. */
  press: boolean;
  held: boolean;
  /** Swing stick, -1..1. +Y is pushed forward (away from the player). */
  stickX: number;
  stickY: number;
  /** Mouse drag since the last frame while the swing button is held (px). +Y is toward the top of the screen. */
  dragX: number;
  dragY: number;
}

export interface DeviceState {
  readonly id: DeviceId;
  readonly kind: 'kbm' | 'gamepad';
  readonly label: string;
  readonly connected: boolean;
  /** Went down this frame. */
  pressed(a: InputAction): boolean;
  held(a: InputAction): boolean;
  released(a: InputAction): boolean;
  /** True on press, then at a steady rate while held. For menus and fine adjusts. */
  repeat(a: InputAction): boolean;
  /** -1..1 after dead zone. */
  axis(a: InputAxis): number;
  pointer: PointerState | null;
  swingInput(): SwingInput;
}

export interface InputManager {
  /** Poll devices. Call once at the top of each frame. */
  update(dt: number): void;
  devices(): DeviceState[];
  device(id: DeviceId): DeviceState;
  /** All devices merged. For menus. */
  any(): DeviceState;
  /** The device that was touched most recently. */
  lastActive(): DeviceId;
  onDevicesChanged(cb: () => void): void;
  rumble(id: DeviceId, strength: number, ms: number): void;
  /** Short label for an action on a device: "Space", "LMB", "A", "RB". */
  glyph(action: InputAction, id: DeviceId): string;
  dispose(): void;
}

export interface SwingContext {
  difficulty: DifficultyDef;
  shot: ShotType;
  /** Where the caddie wants the power, 0..1. Shown as a tick. */
  powerTarget: number;
  /** Lie and golfer effects on sweet-spot size. 1 is neutral, smaller is harder. */
  forgiveness: number;
}

export interface SwingState {
  phase: 'ready' | 'backswing' | 'forward' | 'done' | 'cancelled';
  /**
   * The needle's place on the meter's power scale, 0..1.15. In the backswing it is the live power.
   * In the forward phase it runs from the locked power down to 0 at the release line, at one speed,
   * and on below zero for a late press. When done it shows where the needle stopped.
   */
  power: number;
  /** Power once locked in, or null. */
  lockedPower: number | null;
  /** Live timing marker, -1.5..1.5. 0 is the sweet spot. Null until the forward phase. */
  marker: number | null;
  /** Half-width of the perfect and good zones, in marker units. */
  perfectZone: number;
  goodZone: number;
  /** Seconds since the swing began. */
  elapsed: number;
  result: SwingResult | null;
}

export interface SwingController {
  readonly mechanic: SwingMechanic;
  readonly state: SwingState;
  start(ctx: SwingContext): void;
  update(dt: number, input: SwingInput): SwingState;
  cancel(): void;
}

/* ─────────────────────────────── Render ─────────────────────────────── */

export interface GameRenderer {
  readonly three: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  setQuality(quality: GraphicsQuality, resolutionScale: number): void;
  resize(): void;
  /** Load sky, sun, fog, and image-based light for a theme and time. */
  setEnvironment(theme: ThemeId, time: TimeOfDayId): Promise<void>;
  /** Unit vector toward the sun. */
  sunDirection(): Vec3;
  render(dt: number): void;
  /** Render another scene to a PNG data URL. For portraits. */
  snapshot(scene: Scene, camera: PerspectiveCamera, width: number, height: number): string;
  info(): { fps: number; drawCalls: number; triangles: number };
  dispose(): void;
}

export interface BasketView {
  readonly object: Object3D;
  /** Shake the chains. `from` is the disc's travel direction on the ground plane. */
  hit(kind: 'chains' | 'cage' | 'pole' | 'band', intensity: number, from: Vec2): void;
  update(dt: number): void;
}

export interface HoleView {
  readonly object: Object3D;
  readonly basket: BasketView;
  update(dt: number, camera: PerspectiveCamera, wind: WindState): void;
  /** Where the flying disc is, so wildlife can react to it. Null when no disc is in the air. */
  setDisc?(position: Vec3 | null): void;
  /** Where the golfer stands, so wildlife keeps its distance. Null when nobody is on the hole. */
  setGolfer?(position: Vec3 | null): void;
  /**
   * How fast the game clock runs against real time: 1 in normal play, more while a flight is
   * hurried along. Wildlife keeps to the game clock, so an animal flees a hurried disc exactly as
   * it would the same disc at normal speed. The director sets it; nothing guesses it.
   */
  setPace?(k: number): void;
  dispose(): void;
}

export interface DiscView {
  readonly object: Object3D;
  setPose(position: Vec3, orientation: Quat): void;
  /** Pose from a throw result at a time since release. Interpolates samples. */
  setFromThrow(result: ThrowResult, t: number): void;
  setVisible(v: boolean): void;
  dispose(): void;
}

/**
 * The six clips every golfer has, plus any id from the character module's reaction library
 * (see GolferDef.reactions). An unknown id falls back to a clip of the same mood.
 */
export type CharacterClip = 'idle' | 'celebrate' | 'fistPump' | 'dejected' | 'shrug' | 'wave' | (string & {});

/** How a golfer feels about what just happened, from an ace down to a disaster. */
export type ReactionMood = 'ace' | 'great' | 'good' | 'ok' | 'bad' | 'awful';
export type ThrowPhase = 'address' | 'backswing' | 'forward';

export interface CharacterView {
  /** Feet at the origin. Faces heading 0 (-Z) before placement. */
  readonly object: Object3D;
  /** Stand behind a lie and face a heading. The character offsets its own feet so the release lands over the lie. */
  setPlacement(lie: Vec3, heading: number): void;
  /**
   * Scrub the throw. 'address': ready stance, t ignored. 'backswing': t 0..1 is
   * the reach-back. 'forward': t 0..1 is the pull-through; the disc leaves the
   * hand at THROW_TIMING[...].releaseT.
   */
  setThrowPose(style: ThrowStyle, shot: ShotType, phase: ThrowPhase, t: number): void;
  play(clip: CharacterClip, loop?: boolean): void;
  /** World pose of the disc-in-hand socket. */
  handSocket(outPosition: Vec3, outOrientation: Quat): void;
  /** Show a disc in the throwing hand, or null to empty the hand. */
  setHeldDisc(disc: DiscDef | null): void;
  update(dt: number): void;
  dispose(): void;
}

export type CameraShot =
  /** Sweep the hole from basket to tee, then settle behind the tee. `progress` 0..1 is driven by the caller. */
  | { kind: 'flyover'; progress: number }
  /** Behind the golfer, looking down the aim line. */
  | { kind: 'aim'; lie: Vec3; heading: number; putt: boolean; look: { yaw: number; pitch: number }; landing: Vec3 | null }
  /** High over the landing zone, looking down the aim line. */
  | { kind: 'target'; lie: Vec3; heading: number; landing: Vec3 }
  /** Straight down on the whole hole. */
  | { kind: 'map' }
  /** Chase the disc. `t` is seconds since release. */
  | { kind: 'flight'; result: ThrowResult; t: number; putt: boolean }
  /** Hold on a spot: the resting disc, the basket, a golfer. */
  | { kind: 'hold'; target: Vec3; distance: number; heading: number; height: number }
  /** Slow orbit. For celebrations and menus. */
  | { kind: 'orbit'; target: Vec3; distance: number; height: number; speed: number };

export interface CameraDirector {
  setHole(world: HoleWorld): void;
  /** Set the wanted shot every frame. The director blends between shots and keeps the camera out of the ground. */
  set(shot: CameraShot): void;
  /** Jump to the wanted shot with no blend. */
  cut(): void;
  /** Add a short shake. Honors settings.cameraShake. */
  shake(intensity: number): void;
  update(dt: number): void;
}

export interface FlightFx {
  readonly object: Object3D;
  /** Preview arc, landing ring, and rest marker. Null hides them. */
  setPrediction(p: FlightPrediction | null, color: string, mode: DifficultyDef['preview']): void;
  /** Ribbon behind the disc in flight, up to time t. */
  setTrail(result: ThrowResult | null, t: number, color: string): void;
  /** Small marker discs on the ground: lies of waiting players. */
  setLieMarkers(markers: { position: Vec3; color: string }[]): void;
  /** Aim line on the ground for putts. */
  setPuttLine(from: Vec3 | null, to: Vec3 | null, color: string): void;
  update(dt: number, camera: PerspectiveCamera): void;
  dispose(): void;
}

/* ───────────────────────────────── UI ───────────────────────────────── */

/** 'setup' picks the course and rules. 'players' is the lobby where each device joins and picks its golfer. */
export type ScreenId =
  | 'none' | 'title' | 'main' | 'setup' | 'players' | 'online' | 'settings' | 'controls' | 'loading'
  | 'pause' | 'scorecard' | 'holeSummary' | 'results';

export interface HudViewModel {
  units: 'ft' | 'm';
  phase: 'aim' | 'swing' | 'flight' | 'result';
  device: DeviceId;
  hole: { number: number; par: number; lengthM: number; name: string };
  /** `deviceLabel` names the device that plays this turn: "Keyboard", "Controller 2". */
  player: { name: string; color: string; toPar: number; throwNumber: number; forScore: string; deviceLabel?: string };
  lie: { label: string; distanceM: number; elevationM: number; isPutt: boolean };
  /** `rel` is the wind's heading minus the aim heading. 0 is a tailwind. */
  wind: { speed: number; rel: number };
  disc: { def: DiscDef; index: number; count: number };
  shot: { style: ThrowStyle; shot: ShotType; hyzerDeg: number; launchDeg: number; noseDeg: number };
  prediction: { carryM: number; totalM: number } | null;
  /** Putt make chance 0..1, or null. */
  makeChance: number | null;
  swing: SwingState | null;
  /**
   * Where the meter will be over the next moments, on the wall clock, so the HUD can move it
   * smoothly between frames and through long ones. Both tracks are on the meter's power scale
   * (see SwingState.power). A null part is not moving. Without this the HUD draws `swing` as it
   * arrives.
   */
  meterTracks?: { power: MeterTrack | null; marker: MeterTrack | null } | null;
  /**
   * The meter's power tick, 0..1: the caddie's power, or one solved for the setup in hand
   * (DESIGN §8). Null outside aim and swing, and while a turn's first solve is still out.
   */
  powerTarget: number | null;
  flight: { distanceM: number; heightM: number; speed: number } | null;
  standings: Standing[];
  /** `glyph`, when set, is shown instead of the action's own glyph ("RS" or "Drag" for the analog swing). */
  hints: { action: InputAction; label: string; glyph?: string }[];
  caddieNote: string;
}

/** A value that moves in straight lines between keys. Times are performance.now() milliseconds. */
export interface MeterTrack {
  keys: { atMs: number; value: number }[];
}

export interface HoleCardViewModel {
  courseName: string;
  number: number;
  name: string;
  par: number;
  lengthM: number;
  tip: string;
  units: 'ft' | 'm';
}

export interface UiEvents {
  startRound: RoundConfig;
  /** An online round: the host's config with this screen's device on every seat, and the link to the other players. */
  startOnline: { config: RoundConfig; link: RoundLink };
  /** Results of an online round: end it here and go back to the room's lobby, keeping the room. */
  toLobby: undefined;
  resume: undefined;
  quitToMenu: undefined;
  restartRound: undefined;
  settingsChanged: Settings;
  /** A screen that stands in the way of play was closed (hole summary, scorecard). */
  dismissed: ScreenId;
}

export interface UiDeps {
  input: InputManager;
  settings: Settings;
  courses: CourseDef[];
  golfers: GolferDef[];
  discs: DiscDef[];
  /** PNG data URL of a golfer portrait. */
  portrait(golferId: string): Promise<string>;
  /** Draw a top-down hole map into a 2D canvas. */
  drawHoleMap(canvas: HTMLCanvasElement, courseId: string, holeNumber: number): void;
}

export interface UI {
  show(screen: ScreenId): void;
  current(): ScreenId;
  /** Menu navigation with any device. Call every frame. */
  update(dt: number): void;
  setLoading(progress: number, label: string): void;
  hud: {
    setVisible(v: boolean): void;
    update(vm: HudViewModel): void;
    /** Redraw the mini map with the hole, lies, and aim line. */
    setMap(world: HoleWorld | null, lies: { position: Vec3; color: string }[], aim: { from: Vec3; heading: number; landing: Vec3 | null } | null): void;
  };
  holeCard(vm: HoleCardViewModel | null): void;
  callout(text: string, tone: 'good' | 'bad' | 'neutral' | 'epic'): void;
  setScorecard(card: Scorecard, standings: Standing[]): void;
  on<K extends keyof UiEvents>(event: K, cb: (payload: UiEvents[K]) => void): void;
}

/* ──────────────────────────────── Audio ─────────────────────────────── */

export type SfxId =
  | 'uiMove' | 'uiSelect' | 'uiBack'
  | 'meterLock' | 'meterPerfect'
  | 'release' | 'trunk' | 'foliage' | 'rock' | 'wall' | 'ground' | 'skip' | 'splash'
  | 'chains' | 'cage' | 'pole' | 'band'
  | 'clap' | 'cheer' | 'groan';

/** Which soundtrack plays: the menu theme, or the playlist for a round. */
export type MusicScene = 'menu' | 'round';

export interface AudioEngine {
  /** Browsers need a user gesture before sound. Safe to call many times. */
  unlock(): void;
  setVolumes(master: number, sfx: number, ambience: number, music?: number): void;
  /** Start, switch, or (with null) fade out the soundtrack. Tracks stream; nothing loads until asked. */
  setMusic?(scene: MusicScene | null): void;
  /** Besides the SfxId set, modules may register and play their own ids (wildlife calls). Unknown ids are silent. */
  play(id: SfxId | (string & {}), opts?: { intensity?: number; pan?: number; surface?: SurfaceType }): void;
  /** Bed of wind and wildlife for a theme. Null stops it. */
  setAmbience(theme: ThemeId | null, windSpeed: number): void;
  /** The disc's own whir while it flies. Speed 0 stops it. */
  setFlight(speed: number, pan: number): void;
  update(dt: number): void;
}

/* ───────────────────────────── AI and bots ──────────────────────────── */

export interface CaddieContext {
  world: HoleWorld;
  wind: WindField;
  golfer: GolferDef;
  bag: DiscDef[];
  lie: LieInfo;
  difficulty: DifficultyDef;
}

/** A model of a human at the controls. Used for automated playtests. */
export interface BotPersona {
  id: 'novice' | 'casual' | 'skilled' | 'expert';
  label: string;
  /** Spread of 3-click timing presses (ms). */
  timingSdMs: number;
  /** Spread of the power press around the target, as a fraction of full power. */
  powerSd: number;
  /** Spread of analog swing path and tempo, in SwingResult units. */
  pathSd: number;
  tempoSd: number;
  /** Chance to ignore the caddie and aim a little wrong (0..1), and by how much (deg). */
  aimSlipChance: number;
  aimSlipDeg: number;
}

export interface BotDecision {
  setup: ShotSetup;
  swing: SwingResult;
}

export interface Bot {
  readonly persona: BotPersona;
  /** Pick a shot with the caddie, then run the real swing controller with human-like input. */
  play(ctx: CaddieContext, mechanic: SwingMechanic): BotDecision;
}

/* ───────────────────────────── Debug scenes ─────────────────────────── */

export interface DebugContext {
  /** Full-window canvas for WebGL or 2D drawing. */
  canvas: HTMLCanvasElement;
  /** Overlay element for DOM output. */
  root: HTMLElement;
  /** URL query parameters. */
  params: URLSearchParams;
  /** Call once the scene has drawn what a screenshot should show. */
  ready(): void;
}

export type DebugScene = (ctx: DebugContext) => Promise<void> | void;
