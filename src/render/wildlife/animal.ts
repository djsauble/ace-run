/**
 * One animal's state, and the pose slots the renderer reads. Brains (birds.ts, pelican.ts,
 * mammals.ts) mutate these numbers in place every frame; nothing here allocates after spawn.
 */
import type { Rng } from '../../core/rng';
import type { TreeInstance } from '../../core/types';
import type { Perch } from './habitat';
import type { KindDef } from './kinds';

/** Numbers per animal in the pose array: three vec4s for the shader. */
export const POSE = 12;

/* Bird pose slots. */
export const B_FLAP = 0;
export const B_FOLD = 1;
export const B_NECK = 2;
export const B_HEADP = 3;
export const B_HEADY = 4;
export const B_TUCK = 5;
export const B_LEGP = 6;
export const B_TAIL = 7;
export const B_STEP = 8;
export const B_STEPA = 9;
export const B_TIP = 10;
export const B_RETRACT = 11;

/* Mammal and lizard pose slots. */
export const M_GAIT = 0;
export const M_GAITA = 1;
export const M_HEADP = 2;
export const M_HEADY = 3;
export const M_TAIL = 4;
export const M_SPINE = 5;
export const M_EARS = 6;
export const M_SIT = 7;
export const M_SPLAY = 8;
export const M_TAILY = 9;
export const M_FRONT = 10;
export const M_HIND = 11;

/** Reaction strength, from nothing to bolting. */
export const R_NONE = 0;
export const R_LOOK = 1;
export const R_MILD = 2;
export const R_STRONG = 3;
/** The disc will pass within reach in about a second: move now, no freezing first. */
export const R_DANGER = 4;

/** Where a flight ends. */
export const D_GROUND = 0;
export const D_PERCH = 1;
export const D_WATER = 2;

export interface Group {
  members: Animal[];
  /** Shared center or leader state: covey center, flock target, line leader. */
  cx: number;
  cz: number;
  /** Time the leader last switched between beating and gliding, for the wave down a line. */
  changeT: number;
  flapping: boolean;
  /** A flush already sounded for this group; cleared when it calms. */
  sounded: boolean;
  /** Until this time the group steers away from a threat along (vx, vz). */
  veerT: number;
  vx: number;
  vz: number;
  alarm: number;
  /** Where the flock is headed after a flush, and when that was decided. */
  tx: number;
  tz: number;
  tt: number;
}

export interface Animal {
  readonly id: number;
  readonly kind: KindDef;
  readonly rng: Rng;
  /** Offset into the pose array. */
  readonly o: number;
  /** Size relative to the kind's body plan. */
  s: number;
  /** Body center. */
  x: number;
  y: number;
  z: number;
  /** Heading: forward is (sin yaw, 0, cos yaw). Pitch is positive nose down; roll positive lifts the left side. */
  yaw: number;
  pitch: number;
  roll: number;
  /** Horizontal speed along yaw, and vertical speed (m/s). */
  spd: number;
  vy: number;
  /** Extra sideways velocity: a dodge or a veer (m/s, world). */
  dvx: number;
  dvz: number;
  mode: number;
  /** Seconds in this mode, and how long it should last. */
  mt: number;
  md: number;
  /** Small counter and timer inside a mode: pecks left, time to next hop. */
  sub: number;
  st: number;
  /** Where it is going, and where it lives. */
  tx: number;
  ty: number;
  tz: number;
  hx: number;
  hy: number;
  hz: number;
  /** 0 calm .. 1 panicked; decays. */
  alarm: number;
  /** The strongest reaction since it last calmed. */
  react: number;
  /** Seconds since anything stirred it. */
  calm: number;
  /** Unit direction away from the threat's path, on the ground plane. */
  ex: number;
  ez: number;
  /** Something worth watching, and for how long. */
  lx: number;
  ly: number;
  lz: number;
  lookT: number;
  /** Gait or wingbeat phase, and a second slow phase for idle motion. */
  ph: number;
  ph2: number;
  flapping: boolean;
  /** Time left in the current beat or glide spell; for a deer, the sim time it may next search every way out of another (deer.ts part). */
  spell: number;
  tree: TreeInstance | null;
  /** Height on the trunk above its base, and the angle around it. */
  th: number;
  ta: number;
  perch: Perch | null;
  /** Water level while afloat, or -Infinity. */
  lvl: number;
  hidden: boolean;
  /** When set, fx..uz give the body frame directly (on a trunk); otherwise yaw, pitch, and roll do. */
  basis: boolean;
  fx: number;
  fy: number;
  fz: number;
  ux: number;
  uy: number;
  uz: number;
  group: Group | null;
  rank: number;
  /** Kind-specific role: line leader, floater, stander, fisher. */
  role: number;
  callT: number;
  /** In the air: skips ground snapping. */
  air: boolean;
  /** Where the current flight ends (D_GROUND, D_PERCH, D_WATER). */
  dest: number;
  /** A circle to soar or hang on: center, radius, and height above the ground there. */
  cx: number;
  cz: number;
  cr: number;
  ch: number;
  /** The golfer move this animal last checked its clearance against. */
  gs: number;
  /** A spare timer for a mode's inner rhythm (a run of pecks, a push-up). */
  t2: number;
  /** Idle glances: time to the next, and where the head turns. */
  gt: number;
  gyaw: number;
  gpitch: number;
  /** Ground under it and the slope along its heading, cached until it moves or turns. */
  gx0: number;
  gz0: number;
  gyaw0: number;
  gy0: number;
  gsl: number;
  /** Body-center height over the ground at pitch sp0, cached. */
  sy0: number;
  sp0: number;
  /** Head yaw wanted this frame (see WildlifeSim.aimHead). */
  hw: number;
  /** Reach from the body center (m), for the never-touch margin. */
  rch: number;
  /** How far the never-touch net moved it this update (m). */
  nudge: number;
  /** A deer's ways out of another (bits, deer.ts squeezeOut) that failed it where it stands, and the one it is trying. */
  nogo: number;
  sqTry: number;
}

export function makeAnimal(id: number, kind: KindDef, rng: Rng, o: number): Animal {
  // Every float field starts as -0, a heap double, so its representation is a double from the
  // first store and never changes under optimized code (which would deoptimize and box).
  const f = -0;
  return {
    id, kind, rng, o, s: 1.5,
    x: f, y: f, z: f, yaw: f, pitch: f, roll: f, spd: f, vy: f, dvx: f, dvz: f,
    mode: 0, mt: f, md: 1.5, sub: 0, st: f,
    tx: f, ty: f, tz: f, hx: f, hy: f, hz: f,
    alarm: f, react: R_NONE, calm: 999.5, ex: 1.5, ez: f,
    lx: f, ly: f, lz: f, lookT: f,
    ph: rng.range(0, Math.PI * 2), ph2: rng.range(0, Math.PI * 2), flapping: true, spell: f,
    tree: null, th: f, ta: f, perch: null, lvl: -Infinity, hidden: false,
    basis: false, fx: f, fy: f, fz: 1.5, ux: f, uy: 1.5, uz: f,
    group: null, rank: 0, role: 0, callT: -999.5, air: false, dest: 0,
    cx: f, cz: f, cr: 20.5, ch: 10.5, gs: -1, t2: f, gt: f, gyaw: f, gpitch: f,
    gx0: 1e9, gz0: 1e9, gyaw0: f, gy0: f, gsl: f, sy0: f, sp0: 1e9, hw: f, rch: 0.5, nudge: f,
    nogo: 0, sqTry: 0,
  };
}

export function makeGroup(): Group {
  const f = -0;
  return { members: [], cx: f, cz: f, changeT: f, flapping: true, sounded: false, veerT: f, vx: f, vz: f, alarm: f, tx: f, tz: f, tt: -99.5 };
}

export function setMode(a: Animal, mode: number, duration: number): void {
  a.mode = mode;
  a.mt = 0;
  a.md = duration;
  a.sub = 0;
  a.st = 0;
}

/** Eases a pose slot toward a target with a time constant of 1/rate seconds. */
export function ease(p: Float32Array, i: number, target: number, rate: number, dt: number): void {
  p[i] += (target - p[i]) * (1 - Math.exp(-rate * dt));
}

export function wrap(a: number): number {
  a %= Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  else if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Turns `a.yaw` toward `want` by at most `rate` rad/s. */
export function turnToward(a: Animal, want: number, rate: number, dt: number): void {
  const d = wrap(want - a.yaw);
  const max = rate * dt;
  a.yaw = wrap(a.yaw + (d > max ? max : d < -max ? -max : d));
}

/** Length of (x, z); Math.hypot is not inlined and boxes its result. */
export function len2(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

export function len3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smooth01(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}
