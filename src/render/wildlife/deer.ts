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
import { F_DRY, F_FAIR, F_OPEN } from './habitat';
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
/** Out from another it has come to stand inside (see part). */
const W_CLEAR = 3;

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
/** The least gap between two standing deer's bodies before one steps away (m). */
const GAP = 1.3;
/** Nearer than this (m), body to body, two deer that are not running part at once, whatever they are doing. */
const MIN_GAP = 1.2;
/** How long (s) a walk clear has before it is judged stuck and tried again. */
const CLEAR_T = 2.5;

const DRY_OPEN = F_DRY | F_OPEN;
/** How far from the tee no deer stops on or beside the fairway (m). */
const AHEAD_M = 80;
/** A walker stops short of a shrub's crown by this much (m), so its legs stay out of it. */
const BRUSH_PAD = 0.6;

/** Dry ground a deer may stand on: open, not wet, off the tee and the green, clear of trunks and rocks. */
function passable(sim: WildlifeSim, x: number, z: number): boolean {
  return (sim.habitat.at(x, z) & DRY_OPEN) === DRY_OPEN && !sim.wet(x, z);
}

/** How far (x, z) is inside the rings round the tees and the basket, or out of the hole's bounds (m); 0 when fine. */
function trespass(sim: WildlifeSim, x: number, z: number): number {
  const w = sim.world;
  const b = w.bounds;
  let o = Math.max(0, b.minX + 1 - x, x - b.maxX + 1, b.minZ + 1 - z, z - b.maxZ + 1);
  o += Math.max(0, KEEP_OFF - len2(x - w.basket.x, z - w.basket.z));
  o += Math.max(0, KEEP_OFF - len2(x - w.tees.pro.x, z - w.tees.pro.z));
  o += Math.max(0, KEEP_OFF - len2(x - w.tees.am.x, z - w.tees.am.z));
  return o;
}

/** A step from (a.x, a.z) to (x, z): onto passable ground, and never further into a ring or out of bounds. */
function canStep(sim: WildlifeSim, a: Animal, x: number, z: number): boolean {
  if (!passable(sim, x, z)) return false;
  const t = trespass(sim, x, z);
  return t <= 0 || t < trespass(sim, a.x, a.z);
}

/** A spot a deer may go to: passable, in bounds, gentle, away from the tee, the basket, the golfer, and a resting disc. */
export function deerGround(sim: WildlifeSim, k: KindDef, x: number, z: number, pad: number): boolean {
  if (!passable(sim, x, z) || trespass(sim, x, z) > 0 || sim.world.obAt(x, z) !== 0) return false;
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
    if (len2(b.x - x, b.z - z) < SPACE) return true;
    if (going(b) && len2(b.tx - x, b.tz - z) < SPACE) return true;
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
    if (u > 0 && len2(a.x + ux * u - b.x, a.z + uz * u - b.z) < SPACE * 0.75) return true;
  }
  return false;
}

/** Turning from yaw y0 to where it faces now swung its body nearer than GAP to another of the group standing by. */
function swungInto(a: Animal, y0: number): boolean {
  const g = a.group;
  if (!g) return false;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b === a || b.mode === D_FLEE || len2(b.x - a.x, b.z - a.z) > SPACE) continue;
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
  const g = a.group;
  if (!g) return 0;
  const ox = a.x;
  const oz = a.z;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    // Bodies this far apart, or a step that takes the centers apart, cannot close to GAP.
    const dn = len2(b.x - nx, b.z - nz);
    if (b === a || b.mode === D_FLEE || dn > SPACE || dn >= len2(b.x - a.x, b.z - a.z)) continue;
    const now = bodyGap(a, b);
    a.x = nx;
    a.z = nz;
    const then = bodyGap(a, b);
    a.x = ox;
    a.z = oz;
    if (then < GAP && then < now) return BLOCK_DEER;
  }
  return 0;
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
    if (len2(b.x - a.x, b.z - a.z) < SPACE + 1 && bodyGap(a, b) < GAP && b.id < a.id) return true;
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
  if (d < 0.35) {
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
      // Out of another's body it steps smartly, as from a nudge.
      if (travel(sim, a, off ? 1.4 : a.sub === W_CLEAR ? 1.6 : 0.8, false, dt, a.sub === W_CLEAR) || a.mt > a.md) {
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

/** On its way out from another it stood inside, and not yet given up. */
function clearing(a: Animal): boolean {
  return a.mode === D_WALK && a.sub === W_CLEAR && a.mt < CLEAR_T;
}

/**
 * Two deer that are not running never stay inside MIN_GAP of each other: the later of the two
 * walks clear at once, or the earlier when the later has nowhere to go. The same at every pace,
 * after a run, a nudge from the net, or a step that went wrong.
 */
function part(sim: WildlifeSim, a: Animal): void {
  const g = a.group;
  if (!g || clearing(a)) return;
  for (let i = 0; i < g.members.length; i++) {
    const b = g.members[i];
    if (b.id >= a.id || b.mode === D_FLEE || b.hidden || len2(b.x - a.x, b.z - a.z) > SPACE + 1) continue;
    if (clearing(b) || bodyGap(a, b) >= MIN_GAP) continue;
    if (!walkClear(sim, a, b)) walkClear(sim, b, a);
    return;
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
  return true;
}

/**
 * A walk from (x0, z0) to (x1, z1) that keeps out of the brush and in bounds for its first 8 m;
 * past that it steers round what it meets, and stops short of what it cannot.
 */
function clearWalk(sim: WildlifeSim, x0: number, z0: number, x1: number, z1: number): boolean {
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
    const x = a.tx - ez * side * (SPACE + 0.3);
    const z = a.tz + ex * side * (SPACE + 0.3);
    if (deerGround(sim, b.kind, x, z, 0.6) && !crowded(b, x, z)) {
      b.tx = x;
      b.tz = z;
    } else if (!fleeTo(sim, b, ex, ez, 15, 40) && !fleeTo(sim, b, ex, ez, 5, 20, Math.PI)) anyWay(sim, b, ex, ez);
    b.ex = ex;
    b.ez = ez;
    startFlee(b);
  }
}

/** One deer off to cover along (ex, ez); startled, it goes nearly straight out across the disc's line. */
function run(sim: WildlifeSim, a: Animal, ex: number, ez: number, startled: boolean): void {
  const sp = startled ? 0.5 : 1.1;
  if (!fleeTo(sim, a, ex, ez, 22, 45, sp) && !fleeTo(sim, a, ex, ez, 8, 22, sp) && !fleeTo(sim, a, ex, ez, 4, 15, Math.PI)) anyWay(sim, a, ex, ez);
  startFlee(a);
  if (startled) a.sub = SPRING;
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
      if (!passable(sim, x, z) || trespass(sim, x, z) > 0 || !h.clearOfObstacles(x, z, 0.5) || !dryLine(sim, a.x, a.z, x, z)) continue;
      a.tx = x;
      a.tz = z;
      return;
    }
  }
  a.tx = a.x;
  a.tz = a.z;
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
