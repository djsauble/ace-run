/**
 * Deer: a small group grazing at the forest edge or out on the flats. They graze head down, step,
 * lift their heads to look about, flick an ear or the tail, and groom now and then. A golfer within
 * `wary.golfer`, or a disc whose path will pass within `wary.disc`, makes them throw up their heads
 * and stare, ears forward, then walk off; nearer than that, or a disc coming down close, they stot
 * away to cover, tails up, and stop to look back from the trees. They settle when it is quiet and
 * drift back toward where they were. Silent.
 *
 * Pose slots (material.ts, WL_DEER): M_HEADP neck pitch, M_HEADY neck yaw, M_FRONT head nod,
 * M_SIT left ear flick, M_SPLAY walk 0 .. stot 1, M_HIND the body's pitch to the slope.
 */
import {
  clamp, ease, len2, M_EARS, M_FRONT, M_GAIT, M_GAITA, M_HEADP, M_HEADY, M_HIND, M_SIT, M_SPINE, M_SPLAY, M_TAIL, M_TAILY,
  R_DANGER, R_STRONG, setMode, turnToward, wrap,
  type Animal,
} from './animal';
import { F_DRY, F_FAIR, F_OPEN, KEEP_DEER, KEEP_SPARE } from './habitat';
import { standY, type KindDef } from './kinds';
import type { WildlifeSim } from './sim';

export const D_GRAZE = 1;
export const D_LOOK = 2;
export const D_GROOM = 3;
export const D_WALK = 4;
export const D_ALERT = 5;
export const D_FLEE = 6;
export const D_BACK = 7;

/* What stops a walking step (stepBlocked). */
const BLOCK_DEER = 1;
const BLOCK_GROUND = 2;

/** A young buck: wears the antlers. */
export const ROLE_BUCK = 1;

/* Why it walks (a.sub in D_WALK). */
const W_STEP = 0;
const W_OFF = 1;
const W_HOME = 2;
/** Out from another it has come to stand inside (see part); a sure parter's is W_CLEAR + its tier (planClear). */
const W_CLEAR = 3;

/*
 * What a sure parter's walk clear of another may do, in the order they are tried: keep every rule;
 * step into the margin of a wall's keep-out (never nearer the wall than WALL_NEAR); and also cross
 * the rings round the tees and the basket, to stop no deeper in one than it started. Never further
 * into water, out of bounds, a hazard, the brush, or against a trunk.
 */
const T_RULES = 0;
const T_NEAR = 1;
const T_ANY = 2;
/** The nearest a walk clear of another comes to a wall's footprint once it may enter the keep-out (m). */
const WALL_NEAR = 1;
/** Spacing of the checks along a walk clear (m): finer than the corner of a hazard or a shrub's edge. */
const LINE_STEP = 0.1;
/**
 * The same for planClear's lines, which only ever have to go no deeper: a chord this long cuts no
 * more than a few millimeters into a shrub's padding, a ring, or a wall's keep-out.
 */
const PL_STEP = 0.2;
/** The first LINE_STEP of a walk clear is checked this finely (m), near the size of a walker's first steps. */
const FIRST_STEP = 0.01;
/** A walk clear does not pass nearer a trunk or a rock than this (m). */
const TRUNK_PAD = 0.3;

const NECK = M_HEADP;
const YAW = M_HEADY;
const NOD = M_FRONT;
const FLICK = M_SIT;
const STOT = M_SPLAY;

/** Seconds per stot, and the share of it with the feet on the ground. */
const STOT_T = 0.72;
const STOT_DOWN = 0.18;
/** Walk: the share of a stride each foot is planted (as the shader has it), and the leg swing per unit of amplitude. */
const DUTY = 0.62;
const SWING = 0.42;
/** Nothing comes nearer the tee or the basket than this (m). */
const KEEP_OFF = 25;
/** How far ahead (s) the disc's curving path is followed for the bolt, and how soon counts as startling. */
const BOLT_T = 1.8;
const STARTLE_T = 1.2;
/** Re-plan a run when the disc's path will still come this near (m). */
const REPLAN_M = 6;
/** A run that keeps this far from the disc's path (m) is as good as any further. */
const CLEAR_M = 9;
/** a.sub in D_FLEE: startled by a disc nearly on it, so off at once. */
const SPRING = 1;
/**
 * Centers this far apart keep two bodies 1.2 m apart however each is turned: the nose is 0.8 m
 * ahead of the center, the rump 0.5 m behind.
 */
const SPACE = 3.3;
/** SPACE for this deer's kind: a bigger deer needs more room. */
const space = (a: Animal) => SPACE * (a.kind.size ?? 1);
/** The least gap between two standing deer's bodies before one steps away (m). */
const GAP = 1.3;
/** Nearer than this (m), body to body, two deer that are not running part at once, whatever they are doing. */
const MIN_GAP = 1.2;
/** A walk or a run is over this near its mark (m). */
const ARRIVE = 0.35;
/** How long (s) a walk clear has before it is judged stuck and tried again. */
const CLEAR_T = 2.5;

const DRY_OPEN = F_DRY | F_OPEN;
/** How far from the tee no deer stops on or beside the fairway (m). */
const AHEAD_M = 80;
/** A walker stops short of a shrub's crown by this much (m), so its legs stay out of it. */
const BRUSH_PAD = 0.6;

/** Dry ground a deer may stand on: open, not wet, off the tee, the green, and paving. */
function passable(sim: WildlifeSim, x: number, z: number): boolean {
  const h = sim.habitat;
  return (h.at(x, z) & DRY_OPEN) === DRY_OPEN && !sim.wet(x, z) && !(h.paved && h.onPaving(x, z));
}

/** Ground a deer's run out from a wall may cross (runClear): passable, outside the rings, in bounds, and never out of bounds by the stakes either. */
function deerWay(sim: WildlifeSim, x: number, z: number): boolean {
  return passable(sim, x, z) && trespass(sim, x, z) <= 0 && sim.world.obAt(x, z) === 0;
}

/**
 * How far (x, z) is inside the rings round the tees and the basket (unless `rings` is false), or
 * out of the hole's bounds (m); 0 when fine.
 */
function trespass(sim: WildlifeSim, x: number, z: number, rings = true): number {
  const w = sim.world;
  const b = w.bounds;
  let o = Math.max(0, b.minX + 1 - x, x - b.maxX + 1, b.minZ + 1 - z, z - b.maxZ + 1);
  if (!rings) return o;
  o += Math.max(0, KEEP_OFF - len2(x - w.basket.x, z - w.basket.z));
  o += Math.max(0, KEEP_OFF - len2(x - w.tees.pro.x, z - w.tees.pro.z));
  o += Math.max(0, KEEP_OFF - len2(x - w.tees.am.x, z - w.tees.am.z));
  return o;
}

/** Parts from another as `surePart` says (kinds.ts). */
function sure(a: Animal): boolean {
  return a.kind.surePart === true;
}

/**
 * A step from (a.x, a.z) to (x, z): onto passable ground, and never further into a ring, out of
 * bounds, or into its keep-out of a wall. A deer runs wide of walls too: one caught by a wall
 * with a disc coming has nowhere to go.
 */
function canStep(sim: WildlifeSim, a: Animal, x: number, z: number): boolean {
  return stepOk(sim, a.x, a.z, x, z);
}

/** canStep from (px, pz). */
function stepOk(sim: WildlifeSim, px: number, pz: number, x: number, z: number): boolean {
  if (!passable(sim, x, z)) return false;
  const h = sim.habitat;
  if (h.walled) {
    const g = h.wallGap(x, z, KEEP_DEER);
    if (g < KEEP_DEER && g <= h.wallGap(px, pz, KEEP_DEER)) return false;
  }
  const o = trespass(sim, x, z);
  return o <= 0 || o < trespass(sim, px, pz);
}

/** A spot a deer may go to: passable, in bounds, gentle, away from the tee, the basket, the golfer, and a resting disc. */
export function deerGround(sim: WildlifeSim, k: KindDef, x: number, z: number, pad: number): boolean {
  if (!passable(sim, x, z) || trespass(sim, x, z) > 0 || sim.world.obAt(x, z) !== 0) return false;
  // A deer stops within a step of its mark.
  if (!sim.habitat.clearOfWalls(x, z, KEEP_DEER + 2 * KEEP_SPARE)) return false;
  if (sim.golferZone(x, z, k.golferClear)) return false;
  // Not on the fairway the drive is thrown down, however far a run took them.
  const tee = sim.world.tees.pro;
  if (len2(x - tee.x, z - tee.z) < AHEAD_M && nearFairway(sim, x, z)) return false;
  if (sim.restOn && len2(x - sim.restX, z - sim.restZ) < k.wary!.landing) return false;
  const h = sim.habitat;
  const sx = h.groundY(x + 0.8, z) - h.groundY(x - 0.8, z);
  const sz = h.groundY(x, z + 0.8) - h.groundY(x, z - 0.8);
  if (len2(sx, sz) > 0.75) return false;
  return h.clearOfObstacles(x, z, pad) && h.clearOfBrush(x, z, 0.8);
}

/** Moving to its mark rather than standing: its mark is where it will stand. */
function going(b: Animal): boolean {
  return b.mode === D_WALK || b.mode === D_FLEE || (b.mode === D_GRAZE && b.sub === 1);
}

/** Another of the group stands within SPACE of (x, z), or is on its way there. */
function crowded(a: Animal, x: number, z: number): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a) continue;
    if (len2(b.x - x, b.z - z) < space(a)) return true;
    if (going(b) && len2(b.tx - x, b.tz - z) < space(a)) return true;
  }
  return false;
}

/** The straight way from where it stands to (x, z) passes through another of the group standing there. */
function walksThrough(a: Animal, x: number, z: number): boolean {
  const g = a.group;
  if (!g) return false;
  const ux = x - a.x;
  const uz = z - a.z;
  const l2 = ux * ux + uz * uz;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || going(b)) continue;
    const u = l2 > 1e-6 ? clamp(((b.x - a.x) * ux + (b.z - a.z) * uz) / l2, 0, 1) : 0;
    // Moving off from one it stands beside is fine; walking on through it is not.
    if (u > 0 && len2(a.x + ux * u - b.x, a.z + uz * u - b.z) < space(a) * 0.75) return true;
  }
  return false;
}

/** Turning from yaw y0 to where it faces now swung its body nearer than GAP to another of the group standing by. */
function swungInto(a: Animal, y0: number): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE || len2(b.x - a.x, b.z - a.z) > space(a)) continue;
    const now = bodyGap(a, b);
    if (now >= GAP) continue;
    const y1 = a.yaw;
    a.yaw = y0;
    const was = bodyGap(a, b);
    a.yaw = y1;
    if (now < was) return true;
  }
  return false;
}

/**
 * A walking step to (nx, nz) that brings its body nearer than GAP to another of the group that is
 * not running, a step into a shrub's crown, or off in-bounds ground onto out-of-bounds: it stops
 * instead. Running deer may pass close and cross anything.
 */
function stepBlocked(sim: WildlifeSim, a: Animal, nx: number, nz: number): number {
  const h = sim.habitat;
  if (!h.clearOfBrush(nx, nz, BRUSH_PAD) && h.clearOfBrush(a.x, a.z, BRUSH_PAD)) return BLOCK_GROUND;
  if (sim.world.obAt(nx, nz) !== 0 && sim.world.obAt(a.x, a.z) === 0) return BLOCK_GROUND;
  return bumps(a, nx, nz) ? BLOCK_DEER : 0;
}

/** A walking step to (nx, nz) brings its body nearer than GAP to another of the group that is not running. */
function bumps(a: Animal, nx: number, nz: number): boolean {
  const g = a.group;
  if (!g) return false;
  const ox = a.x;
  const oz = a.z;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    // Bodies this far apart, or a step that takes the centers apart, cannot close to GAP.
    const dn = len2(b.x - nx, b.z - nz);
    if (b === a || b.mode === D_FLEE || dn > space(a) || dn >= len2(b.x - a.x, b.z - a.z)) continue;
    const now = bodyGap(a, b);
    a.x = nx;
    a.z = nz;
    const then = bodyGap(a, b);
    a.x = ox;
    a.z = oz;
    if (then < GAP && then < now) return true;
  }
  return false;
}

/** Gap between two deer's bodies (m), each a rod from rump to nose 0.18 m round, on the ground plane. */
export function bodyGap(a: Animal, b: Animal): number {
  const afx = Math.sin(a.yaw) * a.s;
  const afz = Math.cos(a.yaw) * a.s;
  const bfx = Math.sin(b.yaw) * b.s;
  const bfz = Math.cos(b.yaw) * b.s;
  return segGap(a.x - afx * 0.5, a.z - afz * 0.5, afx * 1.3, afz * 1.3, b.x - bfx * 0.5, b.z - bfz * 0.5, bfx * 1.3, bfz * 1.3) - 0.18 * (a.s + b.s);
}

/** Least distance between segments p + s*u and q + t*v, s and t in 0..1. */
function segGap(px: number, pz: number, ux: number, uz: number, qx: number, qz: number, vx: number, vz: number): number {
  const wx = px - qx;
  const wz = pz - qz;
  const a = ux * ux + uz * uz;
  const b = ux * vx + uz * vz;
  const c = vx * vx + vz * vz;
  const d = ux * wx + uz * wz;
  const e = vx * wx + vz * wz;
  const den = a * c - b * b;
  let s = den > 1e-9 ? clamp((b * e - c * d) / den, 0, 1) : 0;
  let t = (b * s + e) / c;
  if (t < 0) {
    t = 0;
    s = clamp(-d / a, 0, 1);
  } else if (t > 1) {
    t = 1;
    s = clamp((b - d) / a, 0, 1);
  }
  return len2(wx + ux * s - vx * t, wz + uz * s - vz * t);
}

/** Standing too near another that is standing too (the later of the two steps away). */
function tooClose(a: Animal): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || going(b)) continue;
    if (len2(b.x - a.x, b.z - a.z) < space(a) + 1 && bodyGap(a, b) < GAP && b.id < a.id) return true;
  }
  return false;
}

/** On the fairway or within a couple of meters of it (a habitat cell). */
function nearFairway(sim: WildlifeSim, x: number, z: number): boolean {
  const h = sim.habitat;
  return ((h.at(x, z) | h.at(x + 2, z) | h.at(x - 2, z) | h.at(x, z + 2) | h.at(x, z - 2)) & F_FAIR) !== 0;
}

/** Body on the ground under it, pitched to the slope over its length. */
function place(sim: WildlifeSim, a: Animal, bounce: number, extraPitch: number, dt: number): void {
  sim.ground(a, 0.55);
  const slope = -Math.atan(a.gsl) * 0.9;
  a.pitch += (slope + extraPitch - a.pitch) * (1 - Math.exp(-6 * dt));
  // The legs turn back against the slope's share of the pitch, so they stand plumb under a body
  // tilted to the hill instead of leaning with it.
  sim.poses[a.o + M_HIND] = clamp(a.pitch - extraPitch, -0.5, 0.5);
  a.roll *= Math.exp(-8 * dt);
  if (a.sp0 > 1e8) {
    a.sp0 = 0;
    a.sy0 = standY(a.kind.spec);
  }
  a.y = a.gy0 + a.sy0 * a.s + bounce;
  a.basis = false;
  a.air = false;
}

/** Legs and body for this frame of travel at a.spd: a walk, or the stot when `stot`. */
function gait(sim: WildlifeSim, a: Animal, stot: boolean, dt: number): void {
  const P = sim.poses;
  const o = a.o;
  ease(P, o + STOT, stot ? 1 : 0, 10, dt);
  if (stot) {
    a.ph += ((Math.PI * 2) / STOT_T) * dt;
    ease(P, o + M_GAITA, 1, 8, dt);
    const u = (a.ph / (Math.PI * 2)) % 1;
    const air = (u - STOT_DOWN) / (1 - STOT_DOWN);
    const up = u < STOT_DOWN ? -0.05 * Math.sin((Math.PI * u) / STOT_DOWN) : 0.48 * Math.sin(Math.PI * air);
    // Nose up as it rises, level as it comes down.
    place(sim, a, up * a.s, u < STOT_DOWN ? 0.04 : -0.1 * Math.cos(Math.PI * air), dt);
  } else {
    const amp = a.spd > 0.05 ? clamp(0.45 + 0.6 * a.spd, 0, 1.4) : 0;
    ease(P, o + M_GAITA, amp, 8, dt);
    const A = SWING * P[o + M_GAITA];
    // Stride from the swing, so a planted hoof never slides.
    const stride = (2 * a.sy0 * a.s * Math.sin(A)) / DUTY;
    if (stride > 0.05) a.ph += ((Math.PI * 2 * a.spd) / stride) * dt;
    place(sim, a, 0.012 * a.s * P[o + M_GAITA] * Math.sin(2 * a.ph), 0, dt);
  }
  P[o + M_GAIT] = a.ph;
}

/** Heading offset that keeps it off trunks, rocks, water, and the green, and at a walk out of the brush and clear of the others (rad). */
function steer(sim: WildlifeSim, a: Animal, base: number, running: boolean): number {
  const L = 1.3 + 0.3 * a.spd;
  const h = sim.habitat;
  // Straight on if it can, else the way round it was already taking, so it does not dither.
  for (let i = -1; i < 7; i++) {
    const off = i < 0 ? 0 : i === 0 ? a.cr : (i & 1 ? -1 : 1) * Math.ceil(i / 2) * 0.45;
    if (i === 0 && a.cr === 0) continue;
    const ang = base + off;
    const x = a.x + Math.sin(ang) * L;
    const z = a.z + Math.cos(ang) * L;
    if (!canStep(sim, a, x, z) || !h.clearOfObstacles(x, z, 0.45)) continue;
    if (running || (h.clearOfBrush(x, z, BRUSH_PAD) && !inTheWay(a, x, z) && (sim.world.obAt(x, z) === 0 || sim.world.obAt(a.x, a.z) !== 0))) return off;
  }
  return 0;
}

/** Another of the group stands within a body length of (x, z). */
function inTheWay(a: Animal, x: number, z: number): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b !== a && len2(b.x - x, b.z - z) < 2.2) return true;
  }
  return false;
}

/** Travels toward (tx, tz). True on arrival, or when the way is blocked. `quick` is a startled spring: a faster turn and push-off. */
function travel(sim: WildlifeSim, a: Animal, speed: number, stot: boolean, dt: number, quick = false): boolean {
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  if (d < ARRIVE) {
    a.spd = 0;
    gait(sim, a, false, dt);
    return true;
  }
  const base = Math.atan2(dx, dz);
  a.ch -= dt;
  if (a.ch <= 0) {
    a.ch = 0.15;
    // The mark itself is known clear: close to it, head straight for it.
    a.cr = d < 1.6 + 0.3 * a.spd ? 0 : steer(sim, a, base, stot);
  }
  const want = base + a.cr;
  const y0 = a.yaw;
  turnToward(a, want, quick ? 8 : stot ? 4.5 : 2.2, dt);
  // Walking clear of one it stands inside, it turns through it: it cannot get any closer.
  if (!stot && !clearing(a) && swungInto(a, y0)) a.yaw = y0;
  // At a walk it turns mostly where it stands, so a step goes where it was meant to.
  const c = Math.max(0, Math.cos(wrap(want - a.yaw)));
  const facing = stot ? c : c * c * c * c;
  // Out of the run into a walk over the last few meters.
  const v = stot ? Math.min(speed, 1.2 + d * 1.1) : speed;
  a.spd += (v * facing - a.spd) * (1 - Math.exp(-(quick ? 7 : stot ? 3.5 : 4) * dt));
  const step = Math.min(d, a.spd * dt);
  const nx = a.x + Math.sin(a.yaw) * step;
  const nz = a.z + Math.cos(a.yaw) * step;
  const blocked = step > 0 && !stot ? stepBlocked(sim, a, nx, nz) : 0;
  if (blocked === BLOCK_GROUND && (a.gt += dt) < 1.5) {
    // Brush or the stakes ahead: turn to find a way round, and give up only if there is none.
    a.spd = 0;
    a.ch = 0.15;
    a.cr = steer(sim, a, base, false);
    gait(sim, a, false, dt);
    return false;
  }
  if (blocked === BLOCK_DEER && clearing(a)) {
    // Still turning away from the one it is inside: no step toward it, but no giving up either.
    a.spd = 0;
    gait(sim, a, false, dt);
    return false;
  }
  if (blocked) {
    // Another in the way, or no way round: stop here, where it is still clear.
    a.spd = 0;
    a.tx = a.x;
    a.tz = a.z;
    a.gt = 0;
    gait(sim, a, false, dt);
    return true;
  }
  if (!stot) a.gt = 0;
  if (step > 0 && !canStep(sim, a, nx, nz)) {
    a.spd = 0;
    // Still turning toward its mark (its back to a bank or the stakes): turn where it stands.
    if (c < 0.9) {
      gait(sim, a, false, dt);
      return false;
    }
    a.tx = a.x;
    a.tz = a.z;
    gait(sim, a, false, dt);
    return true;
  }
  a.x = nx;
  a.z = nz;
  gait(sim, a, stot && a.spd > 2.2, dt);
  return false;
}

/** Ear flicks, tail flicks, and idle glances: the small life of a calm deer. */
function fidget(sim: WildlifeSim, a: Animal, dt: number, earsBack: number): void {
  const P = sim.poses;
  const o = a.o;
  const fe = (sim.time * 0.29 + a.id * 0.37) % 1;
  P[o + FLICK] = fe < 0.06 ? 0.9 * Math.sin((Math.PI * fe) / 0.06) : 0;
  const ft = (sim.time * 0.17 + a.id * 0.61) % 1;
  P[o + M_TAILY] = ft < 0.05 ? 0.5 * Math.sin((Math.PI * 4 * ft) / 0.05) : 0;
  ease(P, o + M_EARS, earsBack + 0.15 * Math.sin(sim.time * 0.7 + a.id * 2), 5, dt);
}

/** Neck, head, and ears toward the thing being watched (lx, lz), body turning to it when it is far round. */
function stare(sim: WildlifeSim, a: Animal, dt: number): void {
  const P = sim.poses;
  const o = a.o;
  const rel = wrap(Math.atan2(a.lx - a.x, a.lz - a.z) - a.yaw);
  const y0 = a.yaw;
  if (Math.abs(rel) > 1.1) turnToward(a, a.yaw + rel, 1.6, dt);
  // Not round into another standing beside it: then the head turns as far as it goes, and no more.
  if (a.yaw !== y0 && swungInto(a, y0)) a.yaw = y0;
  if (a.yaw !== y0) {
    ease(P, o + M_GAITA, 0.45, 6, dt);
    a.ph += 5 * dt;
    P[o + M_GAIT] = a.ph;
  } else ease(P, o + M_GAITA, 0, 6, dt);
  const yw = clamp(rel, -1.4, 1.4);
  ease(P, o + YAW, yw, 6, dt);
  // Head up facing the trouble; turned round over the shoulder, the neck comes down and forward
  // with it, as a deer's does, not straight up.
  const round = Math.min(1, Math.abs(yw) / 1.4);
  ease(P, o + NECK, -0.45 + 0.45 * round * round, 5, dt);
  ease(P, o + NOD, 0.35 - 0.1 * round, 5, dt);
  ease(P, o + M_EARS, -0.5, 8, dt);
  P[o + FLICK] = 0;
}

/**
 * The nearest the disc's curving path comes to this deer in the next BOLT_T seconds, and the way
 * out written to a.ex, a.ez: away from that point, or across the line to the side it is curving
 * away from when it is coming dead on.
 */
function discEscape(sim: WildlifeSim, a: Animal): number {
  const miss = sim.discMiss(a.x, a.z, BOLT_T);
  if (miss === Infinity) return miss;
  let hx = a.x - sim.missX;
  let hz = a.z - sim.missZ;
  let hl = len2(hx, hz);
  if (hl < 0.5) {
    const t = sim.missT;
    const vx = sim.dvx + sim.dax * t;
    const vz = sim.dvz + sim.daz * t;
    const bend = -vz * sim.dax + vx * sim.daz;
    // With no curve to go by, the side it is already facing, so it need not turn round first.
    const facing = -vz * Math.sin(a.yaw) + vx * Math.cos(a.yaw);
    const side = Math.abs(bend) > 0.5 ? (bend > 0 ? -1 : 1) : facing >= 0 ? 1 : -1;
    hx = -vz * side;
    hz = vx * side;
    hl = len2(hx, hz) || 1;
  }
  a.ex = hx / hl;
  a.ez = hz / hl;
  return miss;
}

export function deerBrain(sim: WildlifeSim, a: Animal, dt: number): void {
  stepDt = dt;
  const k = a.kind;
  const W = k.wary!;
  const P = sim.poses;
  const o = a.o;
  const lvl = sim.assess(a, a.rch, dt);
  const eff = sim.lastEff;
  a.mt += dt;
  a.st -= dt;
  // What it makes of things this frame: 0 nothing, 1 stare and walk off, 2 run.
  let threat = 0;
  let ex = a.ex;
  let ez = a.ez;
  let miss = Infinity;
  let startled = false;
  if (sim.discOn && eff < W.disc) {
    threat = lvl === R_DANGER || eff < W.discFlee ? 2 : 1;
    a.lx = sim.dx;
    a.lz = sim.dz;
    a.lookT = 1.5;
  }
  if (sim.discOn) {
    // The straight-line guess above misses a disc that is turning or dropping toward them; follow
    // its path as it is bending, and bolt early, away from where it will come nearest.
    miss = discEscape(sim, a);
    if (miss < W.discFlee + a.rch) {
      threat = 2;
      startled = sim.missT < STARTLE_T;
      ex = a.ex;
      ez = a.ez;
      a.lx = sim.dx;
      a.lz = sim.dz;
      a.lookT = 1.5;
    }
  }
  if (sim.restOn && a.rank !== sim.restStamp) {
    // A disc just came down: near enough, and they are off.
    a.rank = sim.restStamp;
    const rx = a.x - sim.restX;
    const rz = a.z - sim.restZ;
    const rd = len2(rx, rz);
    if (rd < W.landing) {
      threat = 2;
      ex = rx / (rd || 1);
      ez = rz / (rd || 1);
      a.lx = sim.restX;
      a.lz = sim.restZ;
    }
  }
  if (sim.golferOn && threat < 2) {
    const gd = len2(a.x - sim.gx, a.z - sim.gz);
    const near = gd < W.golferFlee;
    if (near || gd < W.golfer || sim.golferZone(a.x, a.z, 0)) {
      if (threat === 0 || near) {
        sim.awayFromGolfer(a);
        ex = a.ex;
        ez = a.ez;
        a.lx = sim.gx;
        a.lz = sim.gz;
      }
      threat = near ? 2 : Math.max(threat, 1);
    }
  }
  const m = a.mode;
  if (threat === 2 && m !== D_FLEE) {
    flee(sim, a, ex, ez, startled);
  } else if (threat === 2 && m === D_FLEE && (lvl === R_DANGER || miss < REPLAN_M + a.rch) && a.t2 <= 0 && clearance(sim, a, a.tx, a.tz, a.sub === SPRING) < REPLAN_M + a.rch) {
    // Running, and the disc is coming its way anyway: break off across its path.
    // Mid-run it holds its line unless another is much better, so a few tries are enough.
    if (fleeTo(sim, a, ex, ez, 10, 25, startled ? 0.5 : 1.1, false, 16) || fleeTo(sim, a, ex, ez, 5, 12, 1.6, false, 16)) a.cr = a.ch = 0;
    if (startled) a.sub = SPRING;
    a.t2 = 0.2;
  } else if (threat === 1 && (m === D_GRAZE || m === D_LOOK || m === D_GROOM || m === D_BACK || (m === D_WALK && a.sub !== W_OFF))) {
    alertGroup(a);
  }
  a.t2 -= dt;
  // It never stays by a wall: found inside its keep-out, not running (pushed there, say), it bounds
  // off out of it; once it has stepped clear of another, if that took it in.
  if (a.mode !== D_FLEE && sim.habitat.walled && (sim.frame + a.id) % 6 === 0 && !(clearing(a) && a.sub > W_CLEAR) && sim.inKeep(a) && runOut(sim, a)) setMode(a, D_FLEE, 14);
  if (a.mode !== D_FLEE) part(sim, a);
  // Come to stand too close to another (a run cut short, a step into its way) or in the brush:
  // step off. Alarmed, walk off from the trouble instead.
  const ms = a.mode;
  if ((ms === D_LOOK || ms === D_GROOM || ms === D_BACK || ms === D_ALERT || (ms === D_GRAZE && a.sub === 0)) && (ms === D_ALERT || (sim.frame + a.id) % 6 === 0) && (tooClose(a) || !sim.habitat.clearOfBrush(a.x, a.z, 0.45))) {
    if (ms === D_ALERT) walkOff(sim, a);
    else if (pickNear(sim, a, a.x, a.z, 1.5, 5, 1e9)) {
      setMode(a, D_WALK, 10);
      a.sub = W_STEP;
    }
  }

  switch (a.mode) {
    case D_GRAZE:
      if (a.sub === 1) {
        // A step or two to the next mouthful, head still low.
        ease(P, o + NECK, 1.2, 4, dt);
        ease(P, o + NOD, -0.25, 4, dt);
        ease(P, o + YAW, 0, 4, dt);
        if (travel(sim, a, 0.35, false, dt) || a.mt > 6) {
          a.sub = 0;
          a.st = a.rng.range(3, 9);
          a.mt = 0;
        }
      } else {
        place(sim, a, 0, 0.02, dt);
        a.spd = 0;
        ease(P, o + M_GAITA, 0, 6, dt);
        // Neck down from the shoulders and the face near upright, so the muzzle is in the grass
        // (checked against the rig: 1.36 / -0.33 puts it on the ground).
        ease(P, o + NECK, 1.36 + 0.03 * Math.sin(sim.time * 0.6 + a.id), 3, dt);
        ease(P, o + NOD, -0.33 + 0.05 * Math.sin(sim.time * 7 + a.id), 6, dt);
        ease(P, o + YAW, 0.18 * Math.sin(sim.time * 0.35 + a.id * 1.7), 2, dt);
        if (a.st <= 0) {
          const r = a.rng.next();
          if (r < 0.5 && pickNear(sim, a, a.cx, a.cz, 0.5, 2, 7)) {
            a.sub = 1;
            a.mt = 0;
          } else if (r < 0.88) setMode(a, D_LOOK, a.rng.range(2, 6));
          else setMode(a, D_GROOM, a.rng.range(2, 4));
          a.st = a.rng.range(3, 9);
        }
      }
      fidget(sim, a, dt, 0.1);
      ease(P, o + M_TAIL, 0, 4, dt);
      break;
    case D_LOOK:
      place(sim, a, 0, 0, dt);
      a.spd = 0;
      ease(P, o + M_GAITA, 0, 6, dt);
      a.gt -= dt;
      if (a.gt <= 0) {
        a.gt = a.rng.range(0.8, 2.4);
        a.gyaw = a.rng.range(-0.9, 0.9);
      }
      if (a.lookT > 0) stare(sim, a, dt);
      else {
        ease(P, o + YAW, a.gyaw, 4, dt);
        ease(P, o + NECK, 0, 4, dt);
        ease(P, o + NOD, 0.2, 4, dt);
        fidget(sim, a, dt, 0);
      }
      ease(P, o + M_TAIL, 0, 4, dt);
      if (a.mt > a.md && a.lookT <= 0) settle(sim, a);
      break;
    case D_GROOM: {
      // Head round to the flank, nibbling: the neck arched up and back, so the head shows over the
      // back from either side.
      place(sim, a, 0, 0, dt);
      a.spd = 0;
      ease(P, o + M_GAITA, 0, 6, dt);
      ease(P, o + YAW, (a.id & 1 ? 1 : -1) * 2.4, 3, dt);
      ease(P, o + NECK, 0.1, 3, dt);
      ease(P, o + NOD, 1.1 + 0.12 * Math.sin(sim.time * 6), 6, dt);
      fidget(sim, a, dt, 0.2);
      if (a.mt > a.md) setMode(a, D_GRAZE, 1e9);
      break;
    }
    case D_WALK: {
      const off = a.sub === W_OFF;
      // Neck carried forward on the walk, a little higher when walking off from trouble.
      ease(P, o + NECK, off ? 0.1 : 0.25, 4, dt);
      ease(P, o + NOD, off ? -0.05 : -0.1, 4, dt);
      ease(P, o + YAW, 0, 4, dt);
      ease(P, o + M_TAIL, off ? 0.25 : 0, 4, dt);
      fidget(sim, a, dt, off ? -0.2 : 0);
      // Out of another's body it steps smartly, as from a nudge; a bigger deer's stride covers more.
      const clear = a.sub >= W_CLEAR && sure(a);
      if ((clear ? clearStep(sim, a, dt) : travel(sim, a, off ? 1.4 : a.sub >= W_CLEAR ? 1.6 * (k.size ?? 1) : 0.8, false, dt, a.sub >= W_CLEAR)) || a.mt > a.md) {
        // A walk clear that ended still inside another is not tried that way again from here.
        if (clear) a.nogo = groupGap(a) < MIN_GAP ? a.nogo | a.sqTry : 0;
        a.cx = a.x;
        a.cz = a.z;
        if (off) {
          // A look back at what moved it on.
          setMode(a, D_LOOK, a.rng.range(2.5, 5));
          a.lookT = 2.5;
        } else setMode(a, D_GRAZE, 1e9);
        a.st = a.rng.range(2, 6);
      }
      break;
    }
    case D_ALERT:
      place(sim, a, 0, -0.03, dt);
      a.spd = 0;
      stare(sim, a, dt);
      ease(P, o + M_TAIL, 0.3, 4, dt);
      a.lookT = Math.max(a.lookT, 0.2);
      if (a.mt > a.md) walkOff(sim, a);
      break;
    case D_FLEE: {
      ease(P, o + NECK, -0.2, 6, dt);
      ease(P, o + NOD, 0.25, 6, dt);
      ease(P, o + YAW, 0, 8, dt);
      ease(P, o + M_EARS, 0.35, 8, dt);
      // The white flag: tail straight up.
      ease(P, o + M_TAIL, 2.0, 8, dt);
      P[o + FLICK] = 0;
      if (a.sub === SPRING && !startled) a.sub = 0;
      if (travel(sim, a, k.ground.run, true, dt, a.sub === SPRING) || a.mt > a.md) {
        // Stopped by a wall, it runs on clear of it: it stands nowhere near one.
        if (sim.inKeep(a) && runOut(sim, a)) break;
        a.cx = a.x;
        a.cz = a.z;
        setMode(a, D_BACK, a.rng.range(4, 8));
      }
      break;
    }
    case D_BACK:
      // Stopped at cover, looking back at the trouble.
      place(sim, a, 0, 0, dt);
      a.spd = 0;
      stare(sim, a, dt);
      ease(P, o + M_TAIL, 0.4, 2, dt);
      ease(P, o + STOT, 0, 8, dt);
      if (a.mt > a.md && a.calm > 3) setMode(a, D_LOOK, a.rng.range(2, 5));
      break;
    default:
      setMode(a, D_GRAZE, 1e9);
  }
  ease(P, o + M_SPINE, 0, 6, dt);
}

/** On its way out from another it stood inside, and not yet given up; a sure parter keeps on to its mark. */
function clearing(a: Animal): boolean {
  return a.mode === D_WALK && a.sub >= W_CLEAR && (a.mt < CLEAR_T || sure(a));
}

/**
 * Two deer that are not running never stay inside MIN_GAP of each other: the later of the two
 * walks clear at once, or the earlier when the later has nowhere to go. The same at every pace,
 * after a run, a nudge from the net, or a step that went wrong. A sure parter (kinds.ts) takes the
 * walk, by either of the two, that gets them apart soonest keeping every rule, and bends the rules
 * (as little as will do) only when no walk keeps them all.
 */
function part(sim: WildlifeSim, a: Animal): void {
  const g = a.group;
  if (!g || clearing(a)) return;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b.id >= a.id || b.mode === D_FLEE || b.hidden || len2(b.x - a.x, b.z - a.z) > space(a) + 1) continue;
    if (clearing(b) || bodyGap(a, b) >= MIN_GAP) continue;
    if (!sure(a)) {
      if (!walkClear(sim, a, b)) walkClear(sim, b, a);
      return;
    }
    if (sim.time < a.spell) return;
    if (!planClear(sim, a, b)) {
      // Nowhere at all: a while, then every way afresh.
      a.nogo = 0;
      b.nogo = 0;
      a.spell = sim.time + SQ_WAIT;
      return;
    }
    hold(a, b);
    // The other walked off: on to the next it stands inside, the same frame.
    if (clearing(a)) return;
  }
}

/**
 * The one of a and b not walking clear stops where it is if it was stepping to the next mouthful or
 * a new patch: turning after its mark, it would swing its body along after the other.
 */
function hold(a: Animal, b: Animal): void {
  const s = clearing(a) ? b : a;
  if ((s.mode === D_GRAZE && s.sub === 1) || (s.mode === D_WALK && (s.sub === W_STEP || s.sub === W_HOME))) {
    s.tx = s.x;
    s.tz = s.z;
  }
}

/** A short walk for `a` straight out from `b`, turning as little as it can. False when there is none. */
function walkClear(sim: WildlifeSim, a: Animal, b: Animal): boolean {
  let ux = a.x - b.x;
  let uz = a.z - b.z;
  const ul = len2(ux, uz);
  const fx = Math.sin(a.yaw);
  const fz = Math.cos(a.yaw);
  if (ul < 0.05) {
    ux = fx;
    uz = fz;
  } else {
    ux /= ul;
    uz /= ul;
  }
  const h = sim.habitat;
  let best = -Infinity;
  let bx = 0;
  let bz = 0;
  for (let i = 0; i < 20; i++) {
    const ang = a.rng.range(0, Math.PI * 2);
    const dx = Math.sin(ang);
    const dz = Math.cos(ang);
    const away = dx * ux + dz * uz;
    if (away < 0.1) continue;
    const r = a.rng.range(2.5, 4.5);
    const x = a.x + dx * r;
    const z = a.z + dz * r;
    if (!canStep(sim, a, x, z) || !h.clearOfObstacles(x, z, 0.5) || !h.clearOfBrush(x, z, BRUSH_PAD) || !dryLine(sim, a.x, a.z, x, z) || !clearWalk(sim, a.x, a.z, x, z)) continue;
    const score = away + 1.5 * (dx * fx + dz * fz) - (crowded(a, x, z) ? 2 : 0) - (deerGround(sim, a.kind, x, z, 0.6) ? 0 : 1) + a.rng.next() * 0.2;
    if (score > best) {
      best = score;
      bx = x;
      bz = z;
    }
  }
  if (best === -Infinity) return false;
  setMode(a, D_WALK, 10);
  a.sub = W_CLEAR;
  a.tx = bx;
  a.tz = bz;
  a.cr = 0;
  a.ch = 0;
  return true;
}

/** After planClear finds nothing at all, how long (s) before that pair is looked at again (it costs). */
const SQ_WAIT = 0.5;
/**
 * planClear's ways round (every 7.5 degrees: along a strip of ground that curves with a ring's edge,
 * a coarser way would cut into the ring or run off the strip), the longest walk clear (m), and the
 * longest it may take to part (s).
 */
const PL_DIRS = 48;
const PL_FAR = 9;
const PL_CAP = 4;
/** The shortest walk clear (m): a stride or two past what parting needs, so it steps off rather than shuffles. */
const PL_MIN = 2.5;
/**
 * What a walker in a bog, the water, or out of bounds is charged (s): the other walks if it can,
 * and it goes out by about the nearest way.
 */
const PL_OFF = 1;
/** Per way, the later deer's and then the earlier's: seconds to part, and how far before a third is in the way (m). */
const plT = new Float64Array(2 * PL_DIRS);
const plR = new Float64Array(2 * PL_DIRS);
/** plT as weighed, for each tier afresh. */
const plT0 = new Float64Array(2 * PL_DIRS);
/** How far out of a bog or the water each way is (m), for a walker standing in one. */
const plE = new Float64Array(PL_DIRS);
/** How far a walker clear has gone at the end of each frame of walking: from a stand, and from the later's and the earlier's speed. */
const PL_FRAMES = 1024;
const cum0 = new Float64Array(PL_FRAMES);
const cumA = new Float64Array(PL_FRAMES);
const cumB = new Float64Array(PL_FRAMES);
/** The others of the group as rods (rump end, rump to nose), and their radius and the walker's together. */
const O_MAX = 16;
const oX = new Float64Array(O_MAX);
const oZ = new Float64Array(O_MAX);
const oUx = new Float64Array(O_MAX);
const oUz = new Float64Array(O_MAX);
const oR = new Float64Array(O_MAX);
let oN = 0;

/**
 * A sure parter's pace walking clear (m/s): a brisk step, so even two on the very same spot facing
 * the same way, with room only straight ahead, are apart well inside the 1.8 s the tests allow.
 */
const clearSpeed = (a: Animal) => 2 * (a.kind.size ?? 1);

/** How far a walker has gone after each frame of clearStep's walking, from speed s0, into `cum` (n frames of dt). */
function profile(cum: Float64Array, s0: number, v: number, dt: number, n: number): void {
  const k = 1 - Math.exp(-7 * dt);
  let spd = s0;
  let d = 0;
  for (let j = 0; j < n; j++) {
    spd += (v - spd) * k;
    d += spd * dt;
    cum[j] = d;
  }
}

/** The others of w's group that are not running, as rods, into oX..oR. */
function rods(w: Animal): void {
  oN = 0;
  const g = w.group;
  if (!g) return;
  for (let i = 0; i < g.members.length && oN < O_MAX; i++) {
    const b = g.members[i];
    if (b === w || b.mode === D_FLEE || b.hidden || len2(b.x - w.x, b.z - w.z) > space(w) + 1 + PL_FAR) continue;
    const fx = Math.sin(b.yaw) * b.s;
    const fz = Math.cos(b.yaw) * b.s;
    oX[oN] = b.x - fx * 0.5;
    oZ[oN] = b.z - fz * 0.5;
    oUx[oN] = fx * 1.3;
    oUz[oN] = fz * 1.3;
    oR[oN] = 0.18 * (w.s + b.s);
    oN++;
  }
}

/** bodyGap of a walker standing at (x, z), its body along (fx, fz) (a unit times its size), to rod o. */
function rodGap(x: number, z: number, fx: number, fz: number, o: number): number {
  return segGap(x - fx * 0.5, z - fz * 0.5, fx * 1.3, fz * 1.3, oX[o], oZ[o], oUx[o], oUz[o]) - oR[o];
}

/**
 * How far along (ux, uz) from (x, z) a walker turned that way first stands `gap` clear of rod o, the
 * gap never shrinking on the way (two convex bodies, one moving straight); Infinity past PL_FAR.
 */
function gapAt(x: number, z: number, ux: number, uz: number, fx: number, fz: number, o: number, gap: number): number {
  if (rodGap(x + ux * PL_FAR, z + uz * PL_FAR, fx, fz, o) < gap) return Infinity;
  let lo = 0;
  let hi = PL_FAR;
  for (let i = 0; i < 11; i++) {
    const m = (lo + hi) / 2;
    if (rodGap(x + ux * m, z + uz * m, fx, fz, o) >= gap) hi = m;
    else lo = m;
  }
  return hi;
}

/** Walking along (ux, uz) from (x, z) past rod o, closing on it at first: how far before it comes within GAP of it (m, PL_FAR if never). */
function passBy(x: number, z: number, ux: number, uz: number, fx: number, fz: number, o: number): number {
  let lo = 0;
  let hi = PL_FAR;
  for (let i = 0; i < 24; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (rodGap(x + ux * m1, z + uz * m1, fx, fz, o) < rodGap(x + ux * m2, z + uz * m2, fx, fz, o)) hi = m2;
    else lo = m1;
  }
  const near = (lo + hi) / 2;
  if (rodGap(x + ux * near, z + uz * near, fx, fz, o) >= GAP) return PL_FAR;
  lo = 0;
  hi = near;
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    if (rodGap(x + ux * m, z + uz * m, fx, fz, o) >= GAP) lo = m;
    else hi = m;
  }
  return lo;
}

/**
 * For walker w, every way round, into plT and plR from `base`: how soon (s) it would stand MIN_GAP
 * clear of the others, turning where it stands and then walking straight as clearStep does, the
 * others standing as they are; Infinity when it would close on one first, or not in PL_CAP.
 */
function weigh(sim: WildlifeSim, w: Animal, base: number, cum: Float64Array, n: number, dt: number): void {
  rods(w);
  const turn = 8 * dt;
  const off = mired(sim, w.x, w.z) ? PL_OFF : 0;
  for (let i = 0; i < PL_DIRS; i++) {
    const k = base + i;
    plT[k] = Infinity;
    if ((w.nogo & (1 << (i >> 1))) !== 0) continue;
    const ang = (i / PL_DIRS) * Math.PI * 2;
    const ux = Math.sin(ang);
    const uz = Math.cos(ang);
    const fx = ux * w.s;
    const fz = uz * w.s;
    let part = 0;
    let reach = PL_FAR;
    let ok = true;
    for (let o = 0; o < oN && ok; o++) {
      const f0 = rodGap(w.x, w.z, fx, fz, o);
      if (rodGap(w.x + ux * 0.02, w.z + uz * 0.02, fx, fz, o) < f0 - 1e-6) {
        // Closing on it: only past one it is clear of, and only so far.
        if (f0 < GAP) ok = false;
        else reach = Math.min(reach, passBy(w.x, w.z, ux, uz, fx, fz, o));
        continue;
      }
      if (f0 < MIN_GAP) part = Math.max(part, gapAt(w.x, w.z, ux, uz, fx, fz, o, MIN_GAP));
    }
    if (!ok || !(part < reach)) continue;
    // Frames turning (the last of them a step too), then frames walking until it is clear.
    const f1 = Math.max(1, Math.ceil((Math.abs(wrap(ang - w.yaw)) - 1e-6) / turn));
    const c = f1 > 1 ? cum0 : cum;
    if (c[n - 1] < part) continue;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (c[m] >= part) hi = m;
      else lo = m + 1;
    }
    plT[k] = (f1 + (part > 0 ? lo : 0)) * dt + off;
    plR[k] = reach;
  }
}

/** In water, out of bounds, or in a hazard (a bog). */
function mired(sim: WildlifeSim, x: number, z: number): boolean {
  return sim.world.obAt(x, z) !== 0 || sim.wet(x, z);
}

/** How far along (ux, uz) from (x, z) it is out of what mires it (m; Infinity past 1.5). */
function exitAt(sim: WildlifeSim, x: number, z: number, ux: number, uz: number): number {
  for (let s = 0.05; s <= 1.5; s += 0.05) if (!mired(sim, x + ux * s, z + uz * s)) return s;
  return Infinity;
}

/**
 * A sure parter's walk clear: of every way either of a and b could walk, the one that gets them
 * apart soonest whose line keeps the rules (lineLen) to a spot to stand at, GAP clear of the
 * others; under T_RULES, else T_NEAR, else T_ANY. A walker in a bog or the water goes out by about
 * the nearest way. The ground is only walked for the ways worth it. False when there is
 * none at all.
 */
function planClear(sim: WildlifeSim, a: Animal, b: Animal): boolean {
  const dt = stepDt;
  const n = Math.min(PL_FRAMES, Math.ceil(PL_CAP / dt));
  const v = clearSpeed(a);
  profile(cum0, 0, v, dt, n);
  profile(cumA, a.spd, v, dt, n);
  profile(cumB, b.spd, v, dt, n);
  weigh(sim, a, 0, cumA, n, dt);
  weigh(sim, b, PL_DIRS, cumB, n, dt);
  plT0.set(plT);
  let exitW: Animal | null = null;
  let exitMax = Infinity;
  for (let t = T_RULES; t <= T_ANY; t++) {
    if (t > T_RULES) plT.set(plT0);
    for (;;) {
      let k = -1;
      let best = Infinity;
      for (let i = 0; i < 2 * PL_DIRS; i++) {
        if (plT[i] < best) {
          best = plT[i];
          k = i;
        }
      }
      if (k < 0) break;
      plT[k] = Infinity;
      const w = k < PL_DIRS ? a : b;
      const i = k % PL_DIRS;
      const ang = (i / PL_DIRS) * Math.PI * 2;
      const ux = Math.sin(ang);
      const uz = Math.cos(ang);
      if (mired(sim, w.x, w.z)) {
        if (exitW !== w) {
          exitW = w;
          let m = Infinity;
          for (let j = 0; j < PL_DIRS; j++) {
            const q = (j / PL_DIRS) * Math.PI * 2;
            plE[j] = exitAt(sim, w.x, w.z, Math.sin(q), Math.cos(q));
            if (plE[j] < m) m = plE[j];
          }
          exitMax = m * 1.1 + 0.05;
        }
        if (plE[i] > exitMax) continue;
      }
      // How far it walks to stand GAP clear of every other; then the nearest spot to stand at, and
      // the line to it: a line short of one is short of all past it.
      rods(w);
      const fx = ux * w.s;
      const fz = uz * w.s;
      let gap = 0;
      for (let o = 0; o < oN; o++) if (rodGap(w.x, w.z, fx, fz, o) < GAP + 0.05) gap = Math.max(gap, gapAt(w.x, w.z, ux, uz, fx, fz, o, GAP + 0.05));
      const need = Math.max(PL_MIN, gap + ARRIVE + 0.1);
      for (let l = need; l <= Math.min(plR[k], need + 3) + 1e-9; l += 0.5) {
        if (!standOk(sim, w, ux, uz, l, t) || !apart(w, w.x + ux * l, w.z + uz * l)) continue;
        if (lineLen(sim, w.x, w.z, ux, uz, l, t) < l) break;
        setMode(w, D_WALK, 10);
        w.sub = W_CLEAR + t;
        w.sqTry = 1 << (i >> 1);
        w.tx = w.x + ux * l;
        w.tz = w.z + uz * l;
        w.cr = 0;
        w.ch = 0;
        w.gt = 0;
        return true;
      }
    }
  }
  return false;
}

/**
 * Where a walk clear of l m along (ux, uz) stops (ARRIVE short of its mark): ground it may stand on,
 * in bounds, off the green, clear of trunks; under T_ANY, which may cross a ring, no deeper in one
 * there or at its mark than it started.
 */
function standOk(sim: WildlifeSim, w: Animal, ux: number, uz: number, l: number, t: number): boolean {
  const x = w.x + ux * (l - ARRIVE);
  const z = w.z + uz * (l - ARRIVE);
  if (!passable(sim, x, z) || sim.world.obAt(x, z) !== 0 || sim.world.surfaceAt(x, z) === 'green' || !sim.habitat.clearOfObstacles(x, z, 0.5)) return false;
  if (t !== T_ANY) return true;
  const o = trespass(sim, w.x, w.z);
  return trespass(sim, x, z) <= o && trespass(sim, w.x + ux * l, w.z + uz * l) <= o;
}

/**
 * How far (m, up to l) the straight walk from (x0, z0) along the unit (ux, uz) keeps a walk clear's
 * rules under tier t, checked every PL_STEP (half that for water and the stakes): never onto ground it may not stand on, out of
 * bounds, a hazard, or against a trunk from off them, and never deeper into a ring, the bounds'
 * margin, a wall's keep-out, or the brush (by BRUSH_PAD) than it already is. Past T_RULES a wall's
 * keep-out shrinks to WALL_NEAR; at T_ANY the rings go, and the green counts.
 */
function lineLen(sim: WildlifeSim, x0: number, z0: number, ux: number, uz: number, l: number, t: number): number {
  const h = sim.habitat;
  const w = sim.world;
  const km = t >= T_NEAR ? WALL_NEAR : KEEP_DEER;
  const rings = t !== T_ANY;
  let pas = passable(sim, x0, z0);
  let ob = w.obAt(x0, z0);
  let tr = trespass(sim, x0, z0, rings);
  let wl = h.walled ? km - h.wallGap(x0, z0, km) : 0;
  let br = h.brushIn(x0, z0, BRUSH_PAD);
  let open = h.clearOfObstacles(x0, z0, TRUNK_PAD);
  const green = !rings && w.surfaceAt(x0, z0) === 'green';
  // Water's and a bog's edges are ragged, so they are looked at twice as often as the rest.
  const n = 2 * Math.ceil(l / PL_STEP);
  let u0 = 0;
  for (let i = 1; i <= n; i++) {
    const u = (l * i) / n;
    const x = x0 + ux * u;
    const z = z0 + uz * u;
    const p = passable(sim, x, z);
    const o = w.obAt(x, z);
    if ((pas && !p) || (o !== 0 && o !== ob)) return u0;
    pas = p;
    ob = o;
    if (i & 1 && i < n) continue;
    const r = trespass(sim, x, z, rings);
    if (r > 0 && r > tr) return u0;
    const g = h.walled ? km - h.wallGap(x, z, km) : 0;
    if (g > 0 && g > wl) return u0;
    const bi = h.brushIn(x, z, BRUSH_PAD);
    if (bi > 0 && bi > br) return u0;
    const c = h.clearOfObstacles(x, z, TRUNK_PAD);
    if (open && !c) return u0;
    if (!rings && !green && w.surfaceAt(x, z) === 'green') return u0;
    tr = r;
    wl = g;
    br = bi;
    open = c;
    u0 = u;
  }
  return l;
}

/**
 * A frame of a sure parter's walk clear, down the line planClear checked: it turns where it stands
 * until it faces straight along it, then walks, stopping short only if a third comes into its way
 * (it parts afresh from there). True when it is there, or stopped.
 */
function clearStep(sim: WildlifeSim, a: Animal, dt: number): boolean {
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  if (d < ARRIVE) {
    a.spd = 0;
    gait(sim, a, false, dt);
    return true;
  }
  const want = Math.atan2(dx, dz);
  turnToward(a, want, 8, dt);
  if (Math.abs(wrap(want - a.yaw)) > 1e-6) {
    // Stepping round where it stands.
    a.spd = 0;
    gait(sim, a, false, dt);
    ease(sim.poses, a.o + M_GAITA, 0.45, 6, dt);
    a.ph += 5 * dt;
    sim.poses[a.o + M_GAIT] = a.ph;
    return false;
  }
  a.spd += (clearSpeed(a) - a.spd) * (1 - Math.exp(-7 * dt));
  const step = Math.min(d, a.spd * dt);
  const nx = a.x + Math.sin(a.yaw) * step;
  const nz = a.z + Math.cos(a.yaw) * step;
  if (closes(a, nx, nz)) {
    a.spd = 0;
    a.tx = a.x;
    a.tz = a.z;
    gait(sim, a, false, dt);
    return true;
  }
  a.x = nx;
  a.z = nz;
  gait(sim, a, false, dt);
  return false;
}

/** A step to (nx, nz) brings its body nearer than GAP to another of the group that is not running, and nearer than it is (as planClear judges a way). */
function closes(a: Animal, nx: number, nz: number): boolean {
  const g = a.group;
  if (!g) return false;
  const ox = a.x;
  const oz = a.z;
  let hit = false;
  for (let i = 0; i < g.members.length && !hit; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE || b.hidden || len2(b.x - nx, b.z - nz) > space(a) + 1) continue;
    const now = bodyGap(a, b);
    a.x = nx;
    a.z = nz;
    const then = bodyGap(a, b);
    a.x = ox;
    a.z = oz;
    hit = then < GAP && then < now - 1e-4;
  }
  return hit;
}

/** The least gap between its body and any other of the group that is not running (m). */
function groupGap(a: Animal): number {
  const g = a.group;
  let m = Infinity;
  if (!g) return m;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE || b.hidden || len2(b.x - a.x, b.z - a.z) > space(a) + 1) continue;
    const gp = bodyGap(a, b);
    if (gp < m) m = gp;
  }
  return m;
}

/** A spot to stand at the end of a walk clear: in bounds, out of a hazard, the green, and the brush, clear of trunks. */
function clearSpot(sim: WildlifeSim, x: number, z: number): boolean {
  const w = sim.world;
  return w.obAt(x, z) === 0 && w.surfaceAt(x, z) !== 'green' && sim.habitat.clearOfObstacles(x, z, 0.5) && sim.habitat.clearOfBrush(x, z, BRUSH_PAD);
}

/**
 * Stopped where a walk to (x, z) ends (travel calls it there ARRIVE short of the mark), turned the
 * way it walked, its body is GAP clear of every other of the group that is not running.
 */
function apart(a: Animal, x: number, z: number): boolean {
  const g = a.group;
  if (!g) return true;
  const ox = a.x;
  const oz = a.z;
  const oy = a.yaw;
  const l = len2(x - ox, z - oz);
  const u = l > ARRIVE ? (l - ARRIVE) / l : 0;
  a.yaw = Math.atan2(x - ox, z - oz);
  a.x = ox + (x - ox) * u;
  a.z = oz + (z - oz) * u;
  x = a.x;
  z = a.z;
  let ok = true;
  for (let i = 0; i < g.members.length && ok; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE || b.hidden) continue;
    if (len2(b.x - x, b.z - z) <= space(a) + 1) ok = bodyGap(a, b) >= GAP;
    // And where one on its way somewhere will stand.
    if (ok && going(b) && len2(b.tx - x, b.tz - z) <= space(a) + 1) {
      const bx = b.x;
      const bz = b.z;
      b.x = b.tx;
      b.z = b.tz;
      ok = bodyGap(a, b) >= GAP;
      b.x = bx;
      b.z = bz;
    }
  }
  a.x = ox;
  a.z = oz;
  a.yaw = oy;
  return ok;
}

/**
 * The straight walk from (x0, z0) to (x1, z1), checked as a walker's steps are: every LINE_STEP,
 * and every FIRST_STEP over the first, each step one stepOk takes, and none from clear ground into
 * the brush, a hazard, out of bounds, or against a trunk or a rock.
 */
function wayOut(sim: WildlifeSim, x0: number, z0: number, x1: number, z1: number): boolean {
  const l = len2(x1 - x0, z1 - z0);
  return l < 1e-6 || wayLen(sim, x0, z0, (x1 - x0) / l, (z1 - z0) / l, l) >= l;
}

/** How far (m, up to `l`) the straight walk from (x0, z0) along the unit (dx, dz) goes as wayOut checks it. */
function wayLen(sim: WildlifeSim, x0: number, z0: number, dx: number, dz: number, l: number): number {
  const h = sim.habitat;
  const w = sim.world;
  // A step at a ring's or a wall's edge can go in at first and out after: judged as a walker's
  // first few centimeters are, not only a whole LINE_STEP on.
  const fine = Math.round(LINE_STEP / FIRST_STEP);
  const n = Math.ceil(l / LINE_STEP);
  let px = x0;
  let pz = z0;
  let u0 = 0;
  let brush = h.clearOfBrush(x0, z0, BRUSH_PAD);
  let inb = w.obAt(x0, z0) === 0;
  let open = h.clearOfObstacles(x0, z0, TRUNK_PAD);
  for (let i = 1 - fine; i <= n; i++) {
    const u = i <= 0 ? Math.min(l, ((fine + i) * FIRST_STEP * l) / (n * LINE_STEP)) : (l * i) / n;
    if (u <= u0) continue;
    const x = x0 + dx * u;
    const z = z0 + dz * u;
    if (!stepOk(sim, px, pz, x, z)) return u0;
    const b = h.clearOfBrush(x, z, BRUSH_PAD);
    const o = w.obAt(x, z) === 0;
    const c = h.clearOfObstacles(x, z, TRUNK_PAD);
    if ((brush && !b) || (inb && !o) || (open && !c)) return u0;
    brush = b;
    inb = o;
    open = c;
    px = x;
    pz = z;
    u0 = u;
  }
  return l;
}

/** Ways round a spot roomFor weighs, and the share of a turn either side of straight away that will do. */
const ROOM_DIRS = 16;
const ROOM_AWAY = 0.25;

/**
 * Room at (x, z) for a deer of kind k to walk clear of another that came to stand inside it, from
 * whichever side, keeping every rule: some way out straight away from every side, far enough that
 * no two bodies can touch, walkable all the way.
 */
export function roomFor(sim: WildlifeSim, k: KindDef, x: number, z: number): boolean {
  const s = SPACE * (k.size ?? 1);
  let ways = 0;
  for (let i = 0; i < ROOM_DIRS; i++) {
    const ang = (i / ROOM_DIRS) * Math.PI * 2;
    for (let r = s + 0.3; r < s + 1.5; r += 1) {
      const tx = x + Math.sin(ang) * r;
      const tz = z + Math.cos(ang) * r;
      if (clearSpot(sim, tx, tz) && wayOut(sim, x, z, tx, tz)) {
        ways |= 1 << i;
        break;
      }
    }
  }
  // From every side, some way out turned within ROOM_AWAY of straight away.
  for (let j = 0; j < ROOM_DIRS; j++) {
    const from = (j / ROOM_DIRS) * Math.PI * 2;
    let any = false;
    for (let i = 0; i < ROOM_DIRS && !any; i++) any = (ways & (1 << i)) !== 0 && Math.cos((i / ROOM_DIRS) * Math.PI * 2 - from) >= ROOM_AWAY;
    if (!any) return false;
  }
  return true;
}

/** After a look about: back to grazing, a new patch, or home if it has been quiet a while. */
function settle(sim: WildlifeSim, a: Animal): void {
  const r = a.rng.next();
  if (a.calm > 40 && len2(a.x - a.hx, a.z - a.hz) > 8 && pickNear(sim, a, a.hx, a.hz, 0, 3, 1e9)) {
    setMode(a, D_WALK, 60);
    a.sub = W_HOME;
    return;
  }
  if (r < 0.3 && pickNear(sim, a, a.cx, a.cz, 2, 7, 9)) {
    setMode(a, D_WALK, 12);
    a.sub = W_STEP;
    return;
  }
  setMode(a, D_GRAZE, 1e9);
  a.st = a.rng.range(3, 9);
}

/** A spot between rMin and rMax from (cx, cz), and within `home` of the deer's grazing center. Writes tx, tz. */
function pickNear(sim: WildlifeSim, a: Animal, cx: number, cz: number, rMin: number, rMax: number, home: number): boolean {
  for (let i = 0; i < 10; i++) {
    const ang = a.rng.range(0, Math.PI * 2);
    const r = a.rng.range(rMin, rMax);
    const x = cx + Math.cos(ang) * r;
    const z = cz + Math.sin(ang) * r;
    if (len2(x - a.cx, z - a.cz) > home) continue;
    // A step to the next mouthful goes straight; a long walk steers round the brush on its way.
    if (nearFairway(sim, x, z) || !deerGround(sim, a.kind, x, z, 0.6) || crowded(a, x, z) || walksThrough(a, x, z) || !clearWalk(sim, a.x, a.z, x, z)) continue;
    a.tx = x;
    a.tz = z;
    // A new walk steers afresh, not by the way round the last one took.
    a.cr = 0;
    a.ch = 0;
    return true;
  }
  return false;
}

/**
 * Open dry ground all the way from (x0, z0) to (x1, z1): a run that does not end at a creek bank.
 * With `inb`, in bounds all the way too (from in bounds).
 */
function dryLine(sim: WildlifeSim, x0: number, z0: number, x1: number, z1: number, inb = false): boolean {
  const n = Math.ceil(len2(x1 - x0, z1 - z0) / 1.5);
  const ob = inb && sim.world.obAt(x0, z0) === 0;
  for (let i = 1; i < n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const z = z0 + ((z1 - z0) * i) / n;
    if ((sim.habitat.at(x, z) & DRY_OPEN) !== DRY_OPEN || (ob && sim.world.obAt(x, z) !== 0)) return false;
  }
  // Not through a wall: it would stop there, short of where it meant to go.
  return !sim.habitat.wallAcross(x0, z0, x1, z1, 0.5);
}

/**
 * A walk from (x0, z0) to (x1, z1) that keeps out of the brush and in bounds for its first 8 m;
 * past that it steers round what it meets, and stops short of what it cannot.
 */
function clearWalk(sim: WildlifeSim, x0: number, z0: number, x1: number, z1: number): boolean {
  // And the whole of it outside a deer's keep-out of every wall.
  if (sim.habitat.walled && !sim.habitat.wayClear(x0, z0, x1, z1, KEEP_DEER)) return false;
  const l = len2(x1 - x0, z1 - z0);
  const n = Math.ceil(Math.min(l, 8) / 1.2);
  for (let i = 1; i <= n; i++) {
    const u = Math.min(l, i * 1.2) / (l || 1);
    const x = x0 + (x1 - x0) * u;
    const z = z0 + (z1 - z0) * u;
    if (!sim.habitat.clearOfBrush(x, z, BRUSH_PAD) || sim.world.obAt(x, z) !== 0) return false;
  }
  return true;
}

/** The best spot along (ex, ez) between r0 and r1 away, near cover when it can. Writes tx, tz. */
function fleeTo(sim: WildlifeSim, a: Animal, ex: number, ez: number, r0: number, r1: number, spread = 1.1, walk = false, tries = 24): boolean {
  const esc = Math.atan2(ez, ex);
  const quick = a.sub === SPRING;
  let best = -Infinity;
  let bx = 0;
  let bz = 0;
  for (let i = 0; i < tries; i++) {
    const ang = esc + a.rng.range(-spread, spread);
    const r = a.rng.range(r0, r1);
    const x = a.x + Math.cos(ang) * r;
    const z = a.z + Math.sin(ang) * r;
    if (!deerGround(sim, a.kind, x, z, 0.6) || !dryLine(sim, a.x, a.z, x, z, walk)) continue;
    // At a walk or a run, out of the walls' keep-out all the way.
    if (sim.habitat.walled && !sim.habitat.wayClear(a.x, a.z, x, z, KEEP_DEER)) continue;
    // Cover, not the open fairway where the next throw goes; and not where another will stand,
    // nor, at a walk, through one standing.
    const fair = (nearFairway(sim, x, z) ? 5 : 0) + (crowded(a, x, z) ? 4 : 0) + (walk && (walksThrough(a, x, z) || !clearWalk(sim, a.x, a.z, x, z)) ? 3 : 0);
    // And the way it is already facing, as a turn costs time; most of all mid-run, where turning
    // back across costs all its speed.
    const ahead = Math.cos(wrap(Math.atan2(x - a.x, z - a.z) - a.yaw)) * (a.mode === D_FLEE && a.spd > 3 ? 2 : 0.5);
    let score = Math.cos(ang - esc) * 1.5 + Math.min(1, sim.habitat.shadeAt(x, z) * 2.5) * 1.5 - fair + ahead + a.rng.next() * 0.3;
    // With a disc in the air, above all the run that keeps furthest from its path.
    if (sim.discOn) score += Math.min(CLEAR_M, clearance(sim, a, x, z, quick)) * 0.8;
    if (score > best) {
      best = score;
      bx = x;
      bz = z;
    }
  }
  if (best === -Infinity) return false;
  a.tx = bx;
  a.tz = bz;
  return true;
}

/**
 * How near the disc's curving path comes to a deer that runs from here toward (x, z): it turns
 * first, then speeds up as travel has it. Ground-plane meters, over the next BOLT_T seconds.
 */
function clearance(sim: WildlifeSim, a: Animal, x: number, z: number, quick: boolean): number {
  const dx = x - a.x;
  const dz = z - a.z;
  const d = len2(dx, dz) || 1;
  const turn = Math.abs(wrap(Math.atan2(dx, dz) - a.yaw)) / (quick ? 8 : 4.5);
  const k = quick ? 7 : 3.5;
  const v0 = a.spd;
  const v1 = a.kind.ground.run;
  let best = Infinity;
  let qx = 0;
  let qz = 0;
  for (let t = 0; t <= BOLT_T + 1e-6; t += 0.08) {
    const tm = Math.max(0, t - turn);
    const s = Math.min(d, v0 * tm + (v1 - v0) * (tm - (1 - Math.exp(-k * tm)) / k));
    const px = sim.dx + sim.dvx * t + 0.5 * sim.dax * t * t;
    const pz = sim.dz + sim.dvz * t + 0.5 * sim.daz * t * t;
    // Deer relative to the disc; nearest on each stretch, as a fast disc moves meters between samples.
    const rx = a.x + (dx / d) * s - px;
    const rz = a.z + (dz / d) * s - pz;
    if (t === 0) {
      best = len2(rx, rz);
    } else {
      const sx = rx - qx;
      const sz = rz - qz;
      const s2 = sx * sx + sz * sz;
      const u = s2 > 1e-9 ? Math.min(1, Math.max(0, -(qx * sx + qz * sz) / s2)) : 1;
      const c = len2(qx + sx * u, qz + sz * u);
      if (c < best) best = c;
    }
    qx = rx;
    qz = rz;
  }
  return best;
}

function startFlee(a: Animal): void {
  setMode(a, D_FLEE, 14);
  a.react = R_STRONG;
  a.calm = 0;
  a.cr = 0;
  a.ch = 0;
}

/** The group bounds away to cover together, the first to go choosing the way. */
function flee(sim: WildlifeSim, a: Animal, ex: number, ez: number, startled: boolean): void {
  run(sim, a, ex, ez, startled);
  const g = a.group;
  if (!g) return;
  const W = a.kind.wary!;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE) continue;
    b.lx = a.lx;
    b.lz = a.lz;
    // One the disc will pass near goes its own way: following the leader could take it across the line.
    if (discEscape(sim, b) < W.discFlee + b.rch) {
      run(sim, b, b.ex, b.ez, sim.missT < STARTLE_T);
      continue;
    }
    // Beside the leader's mark, a few meters apart; else a mark of its own the same way.
    const side = i - (g.members.length - 1) / 2;
    const x = a.tx - ez * side * (space(a) + 0.3);
    const z = a.tz + ex * side * (space(a) + 0.3);
    if (deerGround(sim, b.kind, x, z, 0.6) && !crowded(b, x, z)) {
      b.tx = x;
      b.tz = z;
    } else if (!fleeTo(sim, b, ex, ez, 15, 40) && !fleeTo(sim, b, ex, ez, 5, 20, Math.PI)) anyWay(sim, b, ex, ez);
    b.ex = ex;
    b.ez = ez;
    startFlee(b);
    headway(sim, b, ex, ez);
  }
}

/** One deer off to cover along (ex, ez); startled, it goes nearly straight out across the disc's line. */
function run(sim: WildlifeSim, a: Animal, ex: number, ez: number, startled: boolean): void {
  const sp = startled ? 0.5 : 1.1;
  if (!fleeTo(sim, a, ex, ez, 22, 45, sp) && !fleeTo(sim, a, ex, ez, 8, 22, sp) && !fleeTo(sim, a, ex, ez, 4, 15, Math.PI)) anyWay(sim, a, ex, ez);
  startFlee(a);
  if (startled) a.sub = SPRING;
  headway(sim, a, ex, ez);
}

/** Ways round headway weighs, the shortest run it takes, and the longest it looks along (m). */
const FREE_DIRS = 16;
const FREE_MIN = 4;
const FREE_MAX = 15;
const freeS = new Float64Array(FREE_DIRS);
const freeR = new Float64Array(FREE_DIRS);
/** The brain's step this frame (s), for stalls. */
let stepDt = 1 / 60;

/**
 * A run from inside another that its own rules would stop before its first step (from the edge of
 * a ring, its line cutting back in) takes instead the way most nearly along (ex, ez) it can run
 * FREE_MIN m or more by every rule and get going on. Left to stall, it would start the same run
 * every frame while the trouble lasts, never moving, and never part from the other.
 */
function headway(sim: WildlifeSim, a: Animal, ex: number, ez: number): void {
  if (!sure(a) || !inside(a) || !stalls(sim, a)) return;
  const ox = a.tx;
  const oz = a.tz;
  const el = len2(ex, ez) || 1;
  for (let i = 0; i < FREE_DIRS; i++) {
    const ang = (i / FREE_DIRS) * Math.PI * 2;
    const ux = Math.sin(ang);
    const uz = Math.cos(ang);
    freeR[i] = wayLen(sim, a.x, a.z, ux, uz, FREE_MAX);
    freeS[i] = freeR[i] < FREE_MIN ? -Infinity : (2 * (ux * ex + uz * ez)) / el + freeR[i] / FREE_MAX;
  }
  for (;;) {
    let k = -1;
    let best = -Infinity;
    for (let i = 0; i < FREE_DIRS; i++) {
      if (freeS[i] > best) {
        best = freeS[i];
        k = i;
      }
    }
    if (k < 0) break;
    freeS[k] = -Infinity;
    const ang = (k / FREE_DIRS) * Math.PI * 2;
    a.tx = a.x + Math.sin(ang) * (freeR[k] - 0.5);
    a.tz = a.z + Math.cos(ang) * (freeR[k] - 0.5);
    if (!stalls(sim, a)) return;
  }
  a.tx = ox;
  a.tz = oz;
}

/** Its body is within MIN_GAP of another of the group's, running or not. */
function inside(a: Animal): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b !== a && !b.hidden && len2(b.x - a.x, b.z - a.z) <= space(a) + 1 && bodyGap(a, b) < MIN_GAP) return true;
  }
  return false;
}

/**
 * The run just begun toward (tx, tz) has its step refused, facing near enough its way, before it
 * has taken one: travel's turn and push-off played through, frame by frame, from where it stands.
 */
function stalls(sim: WildlifeSim, a: Animal): boolean {
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  if (d < ARRIVE) return false;
  const oy = a.yaw;
  const os = a.spd;
  const ocr = a.cr;
  const och = a.ch;
  const quick = a.sub === SPRING;
  const v = Math.min(a.kind.ground.run, 1.2 + d * 1.1);
  const dt = stepDt;
  const base = Math.atan2(dx, dz);
  let res = false;
  for (let f = 0; f < 90; f++) {
    a.ch -= dt;
    if (a.ch <= 0) {
      a.ch = 0.15;
      a.cr = d < 1.6 + 0.3 * a.spd ? 0 : steer(sim, a, base, true);
    }
    const want = base + a.cr;
    turnToward(a, want, quick ? 8 : 4.5, dt);
    const c = Math.max(0, Math.cos(wrap(want - a.yaw)));
    a.spd += (v * c - a.spd) * (1 - Math.exp(-(quick ? 7 : 3.5) * dt));
    const step = Math.min(d, a.spd * dt);
    if (step <= 0) continue;
    if (canStep(sim, a, a.x + Math.sin(a.yaw) * step, a.z + Math.cos(a.yaw) * step)) break;
    a.spd = 0;
    if (c >= 0.9) {
      res = true;
      break;
    }
  }
  a.yaw = oy;
  a.spd = os;
  a.cr = ocr;
  a.ch = och;
  return res;
}

/**
 * Nowhere it would choose to stop (all of it near the golfer, say): then any open ground away from
 * the disc, as near straight away as it can be. Standing still is the one wrong answer.
 */
function anyWay(sim: WildlifeSim, a: Animal, ex: number, ez: number): void {
  const base = Math.atan2(ex, ez);
  const h = sim.habitat;
  for (let i = 0; i < 11; i++) {
    const ang = base + (i & 1 ? -1 : 1) * Math.ceil(i / 2) * 0.4;
    for (let r = 15; r > 3; r *= 0.6) {
      const x = a.x + Math.sin(ang) * r;
      const z = a.z + Math.cos(ang) * r;
      if (!passable(sim, x, z) || trespass(sim, x, z) > 0 || !h.clearOfObstacles(x, z, 0.5) || !h.clearOfWalls(x, z, KEEP_DEER + 2 * KEEP_SPARE) || !dryLine(sim, a.x, a.z, x, z)) continue;
      a.tx = x;
      a.tz = z;
      return;
    }
  }
  a.tx = a.x;
  a.tz = a.z;
}

/**
 * Run on from inside its keep-out of a wall to a spot clear of it, away from the wall; else the
 * nearest clear spot it can reach at all. False only when walls close it in.
 */
function runOut(sim: WildlifeSim, a: Animal): boolean {
  if (!sim.pickOutWay(a)) return false;
  if (!fleeTo(sim, a, sim.outX, sim.outZ, KEEP_DEER, 30, 1.2) && !fleeTo(sim, a, sim.outX, sim.outZ, KEEP_DEER * 0.5, 30, Math.PI) && !sim.runClear(a, 0, 0, 0, KEEP_DEER, deerWay)) return false;
  a.cr = 0;
  a.ch = 0;
  a.mt = 0;
  return true;
}

/** Heads up and ears forward for the whole group, staring at the same thing. */
function alertGroup(a: Animal): void {
  const g = a.group;
  const n = g ? g.members.length : 1;
  for (let i = 0; i < n; i++) {
    const b = g ? g.members[i] : a;
    const m = b.mode;
    if (m === D_ALERT || m === D_FLEE || (m === D_WALK && b.sub === W_OFF) || clearing(b)) continue;
    b.lx = a.lx;
    b.lz = a.lz;
    b.ex = a.ex;
    b.ez = a.ez;
    b.lookT = 2;
    setMode(b, D_ALERT, b.rng.range(1, 2.2) + (b === a ? 0 : 0.3));
  }
}

/** Done staring: walk off away from it, or bound off if there is nowhere to walk to. */
function walkOff(sim: WildlifeSim, a: Animal): void {
  const still = sim.golferOn && (len2(a.x - sim.gx, a.z - sim.gz) < a.kind.wary!.golfer || sim.golferZone(a.x, a.z, 0));
  if (!still && !(sim.discOn && sim.lastEff < a.kind.wary!.disc)) {
    setMode(a, D_LOOK, a.rng.range(2, 4));
    return;
  }
  if (still) sim.awayFromGolfer(a);
  if (fleeTo(sim, a, a.ex, a.ez, 12, 32, 1.1, true) || fleeTo(sim, a, a.ex, a.ez, 10, 45, 2.2, true) || fleeTo(sim, a, a.ex, a.ez, 10, 45, 2.2)) {
    setMode(a, D_WALK, 40);
    a.sub = W_OFF;
    a.cr = 0;
    a.ch = 0;
  } else flee(sim, a, a.ex, a.ez, false);
}
