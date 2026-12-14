/**
 * Bird behavior. One brain serves every bird kind; the kind's numbers and a few switches decide
 * how it forages (run-stop-peck, hop, walk, scuttle), how it flies, and where it goes when a disc
 * or a golfer comes too close. Pelicans add four roles: a line skimming the swells, floaters,
 * standers on the beach, and a fisher that circles and plunges.
 */
import {
  B_FLAP, B_FOLD, B_HEADP, B_HEADY, B_LEGP, B_NECK, B_RETRACT, B_STEP, B_STEPA, B_TAIL, B_TIP, B_TUCK,
  clamp, len2, D_GROUND, D_PERCH, D_WATER, ease, R_DANGER, R_MILD, R_STRONG, setMode, turnToward, wrap,
  type Animal,
} from './animal';
import type { WallBox } from '../../core/types';
import { wallBoxDistance } from '../../course/walls';
import { F_DIRT, F_FAIR, F_FOREST, F_ROUGH, F_SAND, F_SHORE, F_WATER, F_WET } from './habitat';
import { floatY, reach, standY, type KindDef } from './kinds';
import type { WildlifeSim } from './sim';

export const GROUND = 1;
export const WALK = 2;
export const TAKEOFF = 3;
export const FLY = 4;
export const LAND = 5;
export const PERCH = 6;
export const SWIM = 7;
export const SOAR = 8;
export const HANG = 9;
export const ALERT = 10;
export const AWAY = 11;
export const LINE = 12;
export const DIVE = 13;

/** Pelican roles. */
export const P_LEAD = 1;
export const P_LINE = 2;
export const P_FLOAT = 3;
export const P_STAND = 4;
export const P_FISH = 5;

const sw = { x: -0, z: -0 };
const REACH = new Map<KindDef, number>();
const STAND = new Map<KindDef, number>();

function reachOf(k: KindDef): number {
  let r = REACH.get(k);
  if (r === undefined) {
    r = reach(k.spec);
    REACH.set(k, r);
  }
  return r;
}

function standOf(k: KindDef): number {
  let r = STAND.get(k);
  if (r === undefined) {
    r = standY(k.spec, k.standPitch);
    STAND.set(k, r);
  }
  return r;
}

const flying = (m: number) => m === TAKEOFF || m === FLY || m === LAND || m === SOAR || m === HANG || m === LINE || m === DIVE || m === AWAY;

/** Ground a kind likes to forage on (0: any open ground). */
function groundNeed(k: KindDef): number {
  if (k.need !== undefined) return k.need;
  switch (k.base) {
    case 'sanderling': return F_WET;
    case 'pelican': return F_SHORE;
    case 'robin': return F_FAIR | F_ROUGH;
    case 'junco': return F_FOREST | F_ROUGH;
    case 'quail': return F_DIRT | F_SAND | F_ROUGH;
    default: return 0;
  }
}

/** How far from home a kind forages (m). */
function range(k: KindDef): number {
  switch (k.base) {
    case 'junco': return 5;
    case 'quail': return 4;
    case 'robin': return 10;
    case 'sanderling': return 9;
    case 'pelican': return 6;
    default: return 14;
  }
}

/** Cruising height above the ground for a flight of this length. */
function cruiseAlt(k: KindDef, dist: number): number {
  switch (k.base) {
    case 'robin': case 'junco': return clamp(dist * 0.12, 1.5, 6);
    case 'quail': return clamp(dist * 0.06, 1.2, 3);
    case 'sanderling': return 1.4;
    case 'pelican': return 3;
    default: return clamp(dist * 0.15, 4, 16);
  }
}

export function birdBrain(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  let lvl = sim.assess(a, reachOf(k) * a.s, dt);
  const g = a.group;
  // A flock goes together: one bird's alarm reaches the rest a moment later.
  if (g && lvl < R_MILD && a.react < R_MILD && g.alarm > 0.45 && a.calm > 0.15) {
    lvl = g.alarm > 0.65 ? R_STRONG : R_MILD;
    a.ex = g.vx;
    a.ez = g.vz;
    a.calm = 0;
    a.alarm = g.alarm * 0.9;
  } else if (g && lvl >= R_MILD) {
    g.vx = a.ex;
    g.vz = a.ez;
  }
  if (lvl >= R_MILD && (lvl > a.react || lvl === R_DANGER)) respond(sim, a, lvl);
  if (a.st !== a.st) a.st = 0;
  // On arrival, and now and then after (a bird may land in the golfer's space after they came).
  if (sim.golferOn && (a.gs !== sim.golferStamp || (sim.frame + a.id * 7) % 45 === 0)) checkGolfer(sim, a);

  switch (a.mode) {
    case GROUND: return ground(sim, a, dt);
    case WALK: return walk(sim, a, dt);
    case ALERT: return alert(sim, a, dt);
    case TAKEOFF: return takeoff(sim, a, dt);
    case FLY: return fly(sim, a, dt);
    case LAND: return land(sim, a, dt);
    case PERCH: return perch(sim, a, dt);
    case SWIM: return swim(sim, a, dt);
    case SOAR: return soar(sim, a, dt);
    case HANG: return hang(sim, a, dt);
    case AWAY: return away(sim, a, dt);
    case LINE: return line(sim, a, dt);
    case DIVE: return dive(sim, a, dt);
    default: setMode(a, GROUND, 3);
  }
}

/* ───────────────────────────── Reactions ───────────────────────────── */

function respond(sim: WildlifeSim, a: Animal, lvl: number): void {
  a.react = Math.min(lvl, R_STRONG);
  const m = a.mode;
  if (flying(m)) {
    // Already up: swerve away from the disc's line, harder the nearer it is; a line turns together.
    const push = lvl >= R_STRONG ? 6 : 3;
    a.dvx = a.ex * push;
    a.dvz = a.ez * push;
    a.vy += sim.dy > a.y ? -1 : lvl >= R_STRONG ? 2.5 : 1;
    if (a.group && (a.role === P_LEAD || a.role === P_LINE)) {
      a.group.veerT = sim.time + 6;
      a.group.vx = a.ex;
      a.group.vz = a.ez;
    }
    if (m === LAND && lvl >= R_STRONG) {
      // Abort the landing and go elsewhere.
      planFlush(sim, a);
      setMode(a, FLY, 30);
    }
    return;
  }
  if (lvl >= R_STRONG || (m === PERCH && lvl >= R_MILD)) {
    planFlush(sim, a);
    startTakeoff(sim, a, lvl === R_DANGER);
    sound(sim, a);
    return;
  }
  // Mild: get out of the way on foot or on the water.
  if (m === SWIM) {
    if (sim.pickWater(a, a.x, a.z, 4, 9, a.kind.base === 'pelican', a.ex, a.ez)) {
      a.sub = 1;
      a.st = 0;
      a.md = Math.max(a.md, a.mt + 8);
    } else {
      planFlush(sim, a);
      startTakeoff(sim, a, false);
      sound(sim, a);
    }
    return;
  }
  if (sim.pickGround(a, a.x, a.z, 2, 5, groundNeed(a.kind), a.ex, a.ez)) {
    setMode(a, WALK, 6);
  } else {
    planFlush(sim, a);
    startTakeoff(sim, a, false);
    sound(sim, a);
  }
}

function sound(sim: WildlifeSim, a: Animal): void {
  const g = a.group;
  if (g?.sounded) return;
  if (g) g.sounded = true;
  const k = a.kind;
  const big = k.base === 'pelican' || k.base === 'drake' || k.base === 'hen' || k.base === 'crow' || k.base === 'raven' || k.base === 'gull' || k.base === 'hawk';
  sim.emit(k.sound.wings, a.x, a.y, a.z, big ? 0.6 : 0.5);
  if (k.sound.call && a.rng.next() < k.sound.callChance && sim.time - a.callT > 6) {
    a.callT = sim.time;
    sim.emit(k.sound.call, a.x, a.y + 0.5, a.z, 0.55);
  }
}

/** Decides where a flushed bird goes, writing tx/ty/tz and dest. */
function planFlush(sim: WildlifeSim, a: Animal): void {
  const k = a.kind;
  const ex = a.ex;
  const ez = a.ez;
  const g = a.group;
  // A flock that has just chosen where to go: land around the same spot.
  if (g && sim.time - g.tt < 3 && (k.base === 'sanderling' || k.base === 'quail' || k.base === 'junco' || k.base === 'robin')) {
    if (sim.pickGround(a, g.tx, g.tz, 0, 3, groundNeed(k), 0, 0, 0.3, 'air') || sim.pickGround(a, g.tx, g.tz, 0, 6, 0, 0, 0, 0.3, 'air')) return goGround(sim, a);
  }
  const chose = () => {
    if (g) {
      g.tx = a.tx;
      g.tz = a.tz;
      g.tt = sim.time;
    }
  };
  switch (k.base) {
    case 'robin':
    case 'junco': {
      const p = sim.pickPerch(a, a.x, a.z, 6, 30, false, true, true, ex, ez, 11);
      if (p) return goPerch(a, p);
      if (sim.pickGround(a, a.x, a.z, 12, 25, 0, ex, ez, 0.3, 'air')) {
        chose();
        return goGround(sim, a);
      }
      break;
    }
    case 'crow':
    case 'raven': {
      const p = sim.pickPerch(a, a.x, a.z, 25, 90, true, false, false, ex, ez);
      if (p) return goPerch(a, p);
      if (sim.pickGround(a, a.x, a.z, 30, 60, 0, ex, ez, 0.3, 'air')) return goGround(sim, a);
      break;
    }
    case 'gull': {
      // Wheel up over the spot, calling, then come down again somewhere near.
      a.cx = a.x + ex * 8;
      a.cz = a.z + ez * 8;
      a.cr = a.rng.range(10, 16);
      a.ch = a.rng.range(9, 16);
      a.dest = -1;
      return;
    }
    case 'sanderling':
    case 'quail': {
      const need = k.base === 'sanderling' ? F_WET : 0;
      const far = k.base === 'quail' ? 40 : 50;
      if (sim.pickGround(a, a.x, a.z, far * 0.5, far, need, ex, ez, 0.3, 'air') || sim.pickGround(a, a.x, a.z, 15, far * 1.5, need, 0, 0, 0.3, 'air')) {
        chose();
        return goGround(sim, a);
      }
      // Nowhere better: a loop out and back to where they were.
      if (sim.pickGround(a, a.hx, a.hz, 0, 10, need, 0, 0, 0.3, 'air')) return goGround(sim, a);
      break;
    }
    case 'drake':
    case 'hen':
      if (sim.pickWater(a, a.x, a.z, 18, 60, false, ex, ez)) return goWater(a);
      break;
    case 'pelican':
      if (sim.pickWater(a, a.x, a.z, 35, 80, true, ex, ez)) {
        a.role = P_FLOAT;
        return goWater(a);
      }
      break;
    case 'hawk':
      a.cx = a.x + ex * 30;
      a.cz = a.z + ez * 30;
      a.dest = -1;
      return;
  }
  // Nowhere nearby: leave the hole for a while.
  a.tx = a.x + ex * 300;
  a.tz = a.z + ez * 300;
  a.ty = a.y + 30;
  a.dest = -2;
}

/** Feet grip a twig a little below its tip; on stone they stand on top. */
function perchSink(p: NonNullable<Animal['perch']>): number {
  return p.kind === 'wall' ? 1 : 0.85;
}

function goPerch(a: Animal, p: NonNullable<Animal['perch']>): void {
  a.perch = p;
  a.tx = p.x;
  a.ty = p.y;
  a.tz = p.z;
  a.dest = D_PERCH;
}

function goGround(sim: WildlifeSim, a: Animal): void {
  a.ty = sim.habitat.groundY(a.tx, a.tz) + standOf(a.kind) * a.s;
  a.dest = D_GROUND;
}

function goWater(a: Animal): void {
  a.ty += floatY(a.kind.spec) * a.s;
  a.dest = D_WATER;
}

function startTakeoff(_sim: WildlifeSim, a: Animal, urgent: boolean): void {
  const k = a.kind;
  // A perch stays reserved only when it is where the flight ends.
  if (a.dest !== D_PERCH) a.perch = null;
  const heavy = k.base === 'pelican' && !urgent;
  setMode(a, TAKEOFF, heavy ? 1.3 : k.base === 'drake' || k.base === 'hen' ? 0.5 : 0.35);
  a.air = true;
  a.lvl = -Infinity;
  a.spd = Math.max(a.spd, urgent ? 3 : 0.5);
  a.vy = heavy ? 0.4 : (k.fly?.climb ?? 2) * (urgent ? 1.2 : 1.5);
  if (urgent) {
    // A disc on its way: dart sideways at once, not up into its path.
    a.dvx = a.ex * 5;
    a.dvz = a.ez * 5;
    a.yaw = Math.atan2(a.ex, a.ez);
    a.vy = 1.2;
  }
}

/** When the golfer arrives, anything in their space or on the aim line moves off, calmly. */
function checkGolfer(sim: WildlifeSim, a: Animal): void {
  a.gs = sim.golferStamp;
  if (flying(a.mode) || a.hidden) return;
  const k = a.kind;
  if (!sim.golferZone(a.x, a.z, k.golferClear)) return;
  sim.awayFromGolfer(a);
  if (a.mode === SWIM) {
    if (sim.pickWater(a, a.x, a.z, 6, 25, k.base === 'pelican', a.ex, a.ez)) {
      a.sub = 1;
      return;
    }
  }
  if (a.mode !== PERCH && sim.pickGround(a, a.x, a.z, k.golferClear * 0.6, k.golferClear * 1.6, groundNeed(k), a.ex, a.ez, 0.3, 'air')) {
    const d = len2(a.tx - a.x, a.tz - a.z);
    // Near, and a walk there that keeps off the walls: on foot.
    if (d < 7 && (!sim.habitat.walled || sim.wayOk(a, a.tx, a.tz, false))) {
      setMode(a, WALK, 10);
      return;
    }
    goGround(sim, a);
    startTakeoff(sim, a, false);
    return;
  }
  planFlush(sim, a);
  startTakeoff(sim, a, false);
}

/* ─────────────────────────────── Ground ─────────────────────────────── */

/** Stands the bird on the ground at its spot with its kind's posture. */
function placeOnGround(sim: WildlifeSim, a: Animal, bounce: number, dt: number): void {
  const k = a.kind;
  sim.ground(a, 0.25);
  const pitch = k.standPitch - Math.atan(a.gsl) * 0.6;
  a.pitch += (pitch - a.pitch) * (1 - Math.exp(-6 * dt));
  a.roll *= Math.exp(-8 * dt);
  if (Math.abs(a.pitch - a.sp0) > 0.005) {
    a.sp0 = a.pitch;
    a.sy0 = standY(k.spec, a.pitch);
  }
  a.y = a.gy0 + a.sy0 * a.s + bounce;
  a.air = false;
  const P = sim.poses;
  const o = a.o;
  ease(P, o + B_FOLD, 1, 6, dt);
  ease(P, o + B_FLAP, 0, 8, dt);
  ease(P, o + B_TUCK, 0, 8, dt);
  P[o + B_LEGP] = -a.pitch;
  ease(P, o + B_TIP, 0, 6, dt);
  // A pelican at rest folds its neck down so the head sits on its shoulders; it stretches up to look.
  const rest = k.base === 'pelican' && a.mode === GROUND && a.sub === 0 && a.lookT <= 0;
  ease(P, o + B_RETRACT, k.base === 'pelican' ? (rest ? 0.6 : 0.2) : 0, rest ? 2 : 4, dt);
}

/** Walks, runs, or hops toward (tx, tz). True on arrival. */
function stepToward(sim: WildlifeSim, a: Animal, speed: number, dt: number): boolean {
  const k = a.kind;
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  const P = sim.poses;
  const o = a.o;
  if (d < 0.05) {
    ease(P, o + B_STEPA, 0, 10, dt);
    placeOnGround(sim, a, 0, dt);
    return true;
  }
  const want = Math.atan2(dx, dz);
  turnToward(a, want, k.base === 'pelican' ? 2 : 7, dt);
  const facing = Math.cos(wrap(want - a.yaw));
  let v = speed * Math.max(0, facing);
  let bounce = 0;
  if (k.ground.style === 'hop') {
    // Juncos and sparrows hop with both feet: a quick arc, then a beat on the ground.
    a.t2 += dt / 0.16;
    const f = a.t2 % 1;
    v = f < 0.6 ? v * 1.8 : 0;
    bounce = f < 0.6 ? Math.sin((f / 0.6) * Math.PI) * 0.03 * a.s : 0;
  }
  const step = Math.min(d, v * dt);
  const nx = a.x + Math.sin(a.yaw) * step;
  const nz = a.z + Math.cos(a.yaw) * step;
  if (step > 0 && (sim.wet(nx, nz) || !sim.stepOk(a, nx, nz, false))) {
    // The water's edge, a wall, or paving: stop here and pick another spot next time.
    a.tx = a.x;
    a.tz = a.z;
    return true;
  }
  a.x = nx;
  a.z = nz;
  a.ph += (v / Math.max(0.02, k.ground.stride * a.s)) * Math.PI * dt;
  P[o + B_STEP] = a.ph;
  ease(P, o + B_STEPA, v > 0.05 && k.ground.style !== 'hop' ? clamp(0.25 + v * 0.25, 0.3, 0.7) : 0, 12, dt);
  // Walkers bob the head with each step.
  if (k.ground.style === 'walk' || k.ground.style === 'scuttle') P[o + B_NECK] = 0.12 * Math.sin(a.ph * 2) * clamp(v * 3, 0, 1);
  placeOnGround(sim, a, bounce, dt);
  return false;
}

function idleHead(sim: WildlifeSim, a: Animal, dt: number, rate = 14): void {
  const P = sim.poses;
  const o = a.o;
  a.gt -= dt;
  if (a.gt <= 0) {
    // Birds look about in quick glances, not smooth sweeps.
    a.gt = a.rng.range(0.35, 1.6);
    a.gyaw = a.rng.range(-0.9, 0.9);
    a.gpitch = a.rng.range(-0.25, 0.2);
  }
  sim.aimHead(a, a.gyaw);
  ease(P, o + B_HEADY, a.hw, rate, dt);
  ease(P, o + B_HEADP, a.lookT > 0 ? -0.1 : a.gpitch, rate * 0.7, dt);
}

function ground(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const P = sim.poses;
  const o = a.o;
  a.mt += dt;
  a.st -= dt;
  if (a.sub === 1) {
    const fast = k.ground.style === 'run' || k.ground.style === 'scuttle';
    if (stepToward(sim, a, fast ? k.ground.run * 0.7 : k.ground.walk, dt)) {
      // Pelicans do not feed on the beach: they arrive and stand. Gulls and crows mostly look about.
      const stander = k.base === 'pelican' || ((k.base === 'gull' || k.base === 'crow' || k.base === 'raven') && a.rng.next() < 0.6);
      a.sub = stander ? 0 : 2;
      a.st = stander ? a.rng.range(k.base === 'pelican' ? 8 : 1.5, k.base === 'pelican' ? 25 : 5) : a.rng.range(0.25, 0.4) * (1 + a.rng.int(3));
      a.t2 = a.st;
    }
    ease(P, o + B_HEADP, k.base === 'pelican' ? 1.1 : 0.05, 10, dt);
    ease(P, o + B_HEADY, 0, 10, dt);
    if (k.ground.style !== 'walk' && k.ground.style !== 'scuttle') ease(P, o + B_NECK, 0, 10, dt);
    return;
  }
  if (a.sub === 2) {
    // Pecking: quick dips of the head to the ground.
    const t = a.t2 - a.st;
    const v = Math.max(0, Math.sin(t * Math.PI * 2 / 0.32));
    // Big birds stoop less to pick something up than a thrush does.
    const deep = k.base === 'pelican' ? 0.5 : k.base === 'gull' || k.base === 'raven' ? 0.65 : 1;
    P[o + B_NECK] = (0.75 + 0.35 * v) * deep;
    P[o + B_HEADP] = (0.45 + 0.45 * v) * deep;
    ease(P, o + B_HEADY, 0, 10, dt);
    placeOnGround(sim, a, 0, dt);
    if (a.st <= 0) {
      a.sub = 0;
      a.st = a.rng.range(0.4, k.ground.style === 'run' ? 1.8 : 3);
    }
    return;
  }
  // Standing: look about, preen now and then.
  ease(P, o + B_NECK, k.base === 'pelican' ? (a.lookT > 0 ? -0.15 : -0.1) : 0, 6, dt);
  ease(P, o + B_STEPA, 0, 10, dt);
  if (k.base === 'pelican') {
    // At rest the long bill lies on the chest, turning only a little; it lifts to watch something.
    sim.aimHead(a, 0.25 * Math.sin(sim.time * 0.13 + a.id * 2.3));
    ease(P, o + B_HEADY, a.hw * 0.6, 3, dt);
    ease(P, o + B_HEADP, a.lookT > 0 ? 0.35 : 1.3, 2.5, dt);
  } else idleHead(sim, a, dt);
  placeOnGround(sim, a, 0, dt);
  if (a.st > 0) return;
  if (a.mt > a.md && k.fly && a.alarm < 0.1) {
    // Time to go somewhere else: a perch, another patch, or the water.
    if (relocate(sim, a)) return;
  }
  const g = a.group;
  const cx = g ? g.cx : a.hx;
  const cz = g ? g.cz : a.hz;
  const r = range(k);
  if (sim.pickGround(a, cx, cz, 0.3, r, groundNeed(k)) || sim.pickGround(a, a.x, a.z, 0.3, 2.5, 0)) {
    a.sub = 1;
  } else {
    a.st = 1;
  }
}

/** A calm bird moves on: up to a perch, to another patch, or back home. */
function relocate(sim: WildlifeSim, a: Animal): boolean {
  const k = a.kind;
  a.md = a.rng.range(15, 45);
  a.mt = 0;
  const roll = a.rng.next();
  if ((k.base === 'robin' || k.base === 'junco') && roll < 0.5) {
    const p = sim.pickPerch(a, a.hx, a.hz, 2, 18, false, true, true, 0, 0, 11);
    if (p) {
      goPerch(a, p);
      startTakeoff(sim, a, false);
      return true;
    }
  }
  if ((k.base === 'crow' || k.base === 'raven') && roll < 0.35) {
    const p = sim.pickPerch(a, a.hx, a.hz, 5, 50, true, false, false);
    if (p) {
      goPerch(a, p);
      startTakeoff(sim, a, false);
      return true;
    }
  }
  if (k.base === 'gull' && roll < 0.4) {
    a.cx = a.x;
    a.cz = a.z;
    a.ch = a.rng.range(6, 14);
    startTakeoff(sim, a, false);
    a.dest = sim.windSpeed > 3 ? -3 : -1;
    a.cr = a.rng.range(14, 26);
    return true;
  }
  // Drift back toward home if a flush carried it away.
  const far = len2(a.x - a.hx, a.z - a.hz);
  if (far > range(k) * 2.5 && sim.pickGround(a, a.hx, a.hz, 0, range(k), groundNeed(k), 0, 0, 0.3, 'air')) {
    goGround(sim, a);
    startTakeoff(sim, a, false);
    return true;
  }
  return false;
}

function walk(sim: WildlifeSim, a: Animal, dt: number): void {
  a.mt += dt;
  const P = sim.poses;
  const o = a.o;
  sim.aimHead(a, 0);
  ease(P, o + B_HEADY, a.hw, 10, dt);
  ease(P, o + B_NECK, -0.15, 8, dt);
  const k = a.kind;
  if (stepToward(sim, a, k.ground.run, dt) || a.mt > a.md) setMode(a, ALERT, a.rng.range(1.5, 4));
}

function alert(sim: WildlifeSim, a: Animal, dt: number): void {
  a.mt += dt;
  const P = sim.poses;
  const o = a.o;
  // Neck up, still, watching.
  const pel = a.kind.base === 'pelican';
  ease(P, o + B_NECK, pel ? -0.15 : -0.25, 8, dt);
  sim.aimHead(a, 0);
  ease(P, o + B_HEADY, a.hw, pel ? 5 : 12, dt);
  ease(P, o + B_HEADP, pel ? 0.3 : -0.15, 8, dt);
  ease(P, o + B_STEPA, 0, 10, dt);
  placeOnGround(sim, a, 0, dt);
  if (a.mt > a.md && a.lookT <= 0) {
    setMode(a, GROUND, a.rng.range(8, 30));
    a.st = a.rng.range(0.5, 2);
  }
}

/* ─────────────────────────────── Flight ─────────────────────────────── */

function takeoff(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const F = k.fly!;
  a.mt += dt;
  const t = a.mt / a.md;
  const P = sim.poses;
  const o = a.o;
  a.air = true;
  const want = a.dest === -1 || a.dest === -3 ? Math.atan2(a.cx - a.x, a.cz - a.z) : Math.atan2(a.tx - a.x, a.tz - a.z);
  turnToward(a, want, 5, dt);
  const heavy = k.base === 'pelican' && a.md > 1;
  a.spd += ((heavy ? F.speed * 0.75 : F.speed * 0.6) - a.spd) * (1 - Math.exp(-(heavy ? 2 : 4) * dt));
  if (heavy) {
    // A pelican runs a few heavy strides along the beach or the water before it lifts.
    a.vy = t < 0.7 ? 0 : F.climb * 1.2;
    a.ph += Math.PI * 2 * 3.2 * dt;
    P[o + B_STEP] = a.ph * 1.6;
    P[o + B_STEPA] = t < 0.8 ? 0.6 : 0;
    P[o + B_TUCK] = t < 0.8 ? 0 : P[o + B_TUCK] + dt * 3;
  }
  const x0 = a.x;
  const y0 = a.y;
  const z0 = a.z;
  a.x += (Math.sin(a.yaw) * a.spd + a.dvx) * dt;
  a.z += (Math.cos(a.yaw) * a.spd + a.dvz) * dt;
  a.y += a.vy * dt;
  a.vy += (F.climb - a.vy) * (1 - Math.exp(-2 * dt));
  a.dvx *= Math.exp(-1.2 * dt);
  a.dvz *= Math.exp(-1.2 * dt);
  const floor = sim.floorAt(a.x, a.z);
  if (a.y < floor + (heavy ? floatY(k.spec) * a.s : 0.1)) a.y = floor + (heavy ? floatY(k.spec) * a.s : 0.1);
  sim.wallStop(a, x0, y0, z0);
  a.pitch += (-0.35 - a.pitch) * (1 - Math.exp(-6 * dt));
  sim.wings(a, 1, dt);
  if (!heavy) {
    ease(P, o + B_TUCK, t > 0.4 ? 1 : 0, 8, dt);
  }
  ease(P, o + B_NECK, k.base === 'pelican' ? -0.55 : 0, 6, dt);
  ease(P, o + B_HEADP, k.base === 'pelican' ? 0.55 : 0, 6, dt);
  ease(P, o + B_RETRACT, k.base === 'pelican' ? 1 : 0, 3, dt);
  ease(P, o + B_HEADY, 0, 8, dt);
  if (a.mt >= a.md) {
    if (a.dest === -1) {
      setMode(a, SOAR, a.rng.range(10, 22));
      a.sub = a.rng.next() < 0.5 ? 1 : -1;
    } else if (a.dest === -3) {
      setMode(a, HANG, a.rng.range(12, 30));
    } else setMode(a, FLY, 40);
  }
}

function flightPose(sim: WildlifeSim, a: Animal, dt: number): void {
  const P = sim.poses;
  const o = a.o;
  const pel = a.kind.base === 'pelican';
  // A pelican flies with its neck drawn back and its bill along it; others hold the head out.
  ease(P, o + B_NECK, pel ? -0.55 : 0, 4, dt);
  ease(P, o + B_HEADP, pel ? 0.55 : -0.05, 4, dt);
  ease(P, o + B_RETRACT, pel ? 1 : 0, 3, dt);
  sim.aimHead(a, 0);
  ease(P, o + B_HEADY, a.hw * 0.6, 6, dt);
}

function fly(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const F = k.fly!;
  a.mt += dt;
  a.air = true;
  if (a.dest === -2) return flyAway(sim, a, dt);
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  const floor = sim.airFloor(a.x, a.z);
  const alt = cruiseAlt(k, d);
  const yAim = d > 12 ? Math.max(a.ty + 1, floor + alt) : a.ty + d * 0.25;
  sim.flyToward(a, a.tx, yAim, a.tz, F.speed, dt);
  const effort = clamp(a.vy / F.climb, 0, 1) * 0.8;
  sim.wings(a, effort, dt, k.base === 'gull' ? 0.18 : 0.1);
  flightPose(sim, a, dt);
  if (d < Math.max(4, F.speed * 0.9) || a.mt > a.md) setMode(a, LAND, 8);
}

function flyAway(sim: WildlifeSim, a: Animal, dt: number): void {
  const F = a.kind.fly!;
  sim.flyToward(a, a.tx, a.ty, a.tz, F.speed, dt);
  sim.wings(a, 0.3, dt);
  flightPose(sim, a, dt);
  // Gone for a while once it is out of drawing range of the camera, never in plain sight.
  if (len2(a.x - a.hx, a.z - a.hz) > Math.min(260, a.kind.drawM * 1.1) && sim.unseen(a.x, a.y, a.z, a.kind.drawM)) {
    a.hidden = true;
    setMode(a, AWAY, a.rng.range(25, 70));
  }
}

function away(sim: WildlifeSim, a: Animal, dt: number): void {
  a.mt += dt;
  a.hidden = true;
  if (a.mt < a.md) return;
  // Come back the way it went, from beyond drawing range, to somewhere near home; not while the
  // camera has come close enough to see it appear.
  const k = a.kind;
  if (!sim.unseen(a.x, a.y, a.z, k.drawM)) {
    a.md += 3;
    return;
  }
  let ok = false;
  if (k.base === 'drake' || k.base === 'hen') {
    ok = sim.pickWater(a, a.hx, a.hz, 0, 12, false);
    if (ok) goWater(a);
  } else {
    ok = sim.pickGround(a, a.hx, a.hz, 0, range(k) * 1.5, groundNeed(k), 0, 0, 0.3, 'air');
    if (ok) goGround(sim, a);
  }
  if (!ok) {
    a.md += 10;
    return;
  }
  a.hidden = false;
  a.air = true;
  a.spd = k.fly!.speed;
  a.vy = 0;
  setMode(a, FLY, 60);
}

function land(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const F = k.fly!;
  a.mt += dt;
  a.air = true;
  const P = sim.poses;
  const o = a.o;
  let tx = a.tx;
  let ty = a.ty;
  let tz = a.tz;
  if (a.dest === D_PERCH && a.perch) {
    sim.perchSway(a.perch, sw);
    tx = a.perch.x + sw.x;
    tz = a.perch.z + sw.z;
    ty = a.perch.y + standOf(k) * a.s * perchSink(a.perch);
  }
  const dx = tx - a.x;
  const dz = tz - a.z;
  const d = len2(dx, dz);
  if (d > 4.5) {
    sim.flyToward(a, tx, ty + d * 0.2, tz, Math.min(F.speed, 2 + d * 0.8), dt);
    sim.wings(a, 0.3, dt);
    flightPose(sim, a, dt);
    if (a.mt > a.md) a.mt = 0;
    return;
  }
  // Final approach: straight in, slowing, wings beating hard, legs down, body up.
  const v = Math.max(0.6, Math.min(F.speed * 0.6, d * 1.5));
  const step = Math.min(d, v * dt);
  const x0 = a.x;
  const y0 = a.y;
  const z0 = a.z;
  if (d > 0.01) {
    a.x += (dx / d) * step;
    a.z += (dz / d) * step;
    if (d > 0.3) turnToward(a, Math.atan2(dx, dz), 4, dt);
  }
  // A wall between here and the spot (not the one it is landing on) is flown over, not through.
  const over = sim.habitat.walled ? wallBetween(sim, a.x, a.z, tx, tz) : -Infinity;
  const yt = over + 0.3 * a.s > ty ? over + 0.3 * a.s : ty;
  // Rise or drop to the spot no faster than a bird can hover up or parachute down.
  a.y += clamp((yt - a.y) * (d < 1.2 ? 8 : 3), -3, 2.2) * dt;
  sim.wallStop(a, x0, y0, z0);
  a.spd = v;
  a.vy = 0;
  a.dvx = a.dvz = 0;
  a.roll *= Math.exp(-6 * dt);
  a.pitch += (-0.55 - a.pitch) * (1 - Math.exp(-5 * dt));
  sim.wings(a, 1, dt);
  ease(P, o + B_TUCK, 0, 6, dt);
  P[o + B_LEGP] = -a.pitch + 0.25;
  ease(P, o + B_TAIL, -0.35, 6, dt);
  ease(P, o + B_NECK, k.base === 'pelican' ? -0.3 : 0, 5, dt);
  ease(P, o + B_RETRACT, k.base === 'pelican' ? 0.5 : 0, 4, dt);
  // Right on the spot where paving is near: a spot beside a path must not end on it.
  const settle = a.dest === D_GROUND && sim.habitat.paved ? 0.02 : 0.12;
  if (d < settle && Math.abs(a.y - ty) < 0.12) {
    if (a.dest === D_PERCH && a.perch) {
      setMode(a, PERCH, a.rng.range(8, 35));
    } else if (a.dest === D_WATER) {
      a.lvl = sim.world.waterLevelAt(a.x, a.z);
      if (!(a.lvl > -Infinity)) a.lvl = a.ty - floatY(k.spec) * a.s;
      setMode(a, SWIM, a.rng.range(15, 50));
    } else {
      setMode(a, a.alarm > 0.2 ? ALERT : GROUND, a.rng.range(10, 40));
      a.st = a.rng.range(0.6, 1.5);
    }
    a.spd = 0;
    a.air = false;
  } else if (a.mt > a.md) {
    // Could not settle (the spot was taken or moved): go round again.
    planFlush(sim, a);
    setMode(a, FLY, 30);
  }
}

const between: WallBox[] = [];

/** The highest top of the walls the line from (x, z) to (tx, tz) crosses, leaving out any under (tx, tz). */
function wallBetween(sim: WildlifeSim, x: number, z: number, tx: number, tz: number): number {
  const list = sim.habitat.wallsAlong(x, z, tx, tz, 0.15, between);
  let top = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (wallBoxDistance(b, tx, tz) < 0.05) continue;
    if (b.y + b.top > top) top = b.y + b.top;
  }
  return top;
}

function perch(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const p = a.perch;
  if (!p) {
    setMode(a, GROUND, 5);
    return;
  }
  a.mt += dt;
  a.air = false;
  sim.perchSway(p, sw);
  a.x = p.x + sw.x;
  a.z = p.z + sw.z;
  a.pitch += (k.standPitch * 1.15 - a.pitch) * (1 - Math.exp(-5 * dt));
  a.roll *= Math.exp(-6 * dt);
  a.y = p.y + standY(k.spec, a.pitch) * a.s * perchSink(p);
  const P = sim.poses;
  const o = a.o;
  ease(P, o + B_FOLD, 1, 6, dt);
  ease(P, o + B_FLAP, 0, 8, dt);
  ease(P, o + B_TUCK, 0.25, 6, dt);
  P[o + B_LEGP] = -a.pitch;
  ease(P, o + B_STEPA, 0, 8, dt);
  ease(P, o + B_NECK, 0, 6, dt);
  ease(P, o + B_TAIL, -0.1, 4, dt);
  ease(P, o + B_RETRACT, 0, 4, dt);
  idleHead(sim, a, dt, 12);
  // Now and then shuffle round on the perch.
  if (a.rng.next() < dt * 0.15) a.yaw = wrap(a.yaw + a.rng.range(-1.2, 1.2));
  if (a.mt < a.md || a.alarm > 0.1) return;
  a.perch = null;
  const roll = a.rng.next();
  if ((k.base === 'robin' || k.base === 'junco' || k.base === 'crow' || k.base === 'raven') && roll < 0.7) {
    const g = a.group;
    if (sim.pickGround(a, g ? g.cx : a.hx, g ? g.cz : a.hz, 0, range(k), groundNeed(k), 0, 0, 0.3, 'air')) {
      goGround(sim, a);
      startTakeoff(sim, a, false);
      return;
    }
  }
  const small = k.base === 'robin' || k.base === 'junco';
  const np = sim.pickPerch(a, a.hx, a.hz, 2, 30, !small, small, small, 0, 0, small ? 11 : 60);
  if (np) {
    goPerch(a, np);
    startTakeoff(sim, a, false);
    return;
  }
  a.perch = p;
  a.md = a.mt + a.rng.range(10, 30);
}

/* ─────────────────────────────── Water ─────────────────────────────── */

function swim(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  a.mt += dt;
  a.air = false;
  const P = sim.poses;
  const o = a.o;
  const pel = k.base === 'pelican';
  if (!(a.lvl > -Infinity)) a.lvl = sim.world.waterLevelAt(a.x, a.z);
  a.st -= dt;
  let v = 0;
  if (a.sub === 1) {
    const dx = a.tx - a.x;
    const dz = a.tz - a.z;
    const d = len2(dx, dz);
    if (d < 0.3) {
      a.sub = 0;
      a.st = a.rng.range(2, 8);
    } else {
      turnToward(a, Math.atan2(dx, dz), 1.2, dt);
      v = (a.alarm > 0.2 ? 0.9 : 0.3) * Math.max(0, Math.cos(wrap(Math.atan2(dx, dz) - a.yaw)));
      // Stay on the water: stop at the bank.
      const nx = a.x + Math.sin(a.yaw) * 0.6;
      const nz = a.z + Math.cos(a.yaw) * 0.6;
      if (!(sim.habitat.at(nx, nz) & F_WATER)) {
        v = 0;
        a.sub = 0;
        a.st = 1;
      }
    }
  } else if (a.sub === 2) {
    // A duck dabbling: tail up, head under.
    if (a.st <= 0) {
      a.sub = 0;
      a.st = a.rng.range(2, 6);
    }
  } else if (a.st <= 0) {
    const r = a.rng.next();
    if ((k.base === 'drake' || k.base === 'hen') && r < 0.35) {
      a.sub = 2;
      a.st = a.rng.range(1.5, 3);
    } else if (sim.pickWater(a, a.hx, a.hz, 0.5, pel ? 25 : 10, pel)) {
      a.sub = 1;
    } else a.st = 2;
  }
  a.spd += (v - a.spd) * (1 - Math.exp(-2 * dt));
  a.x += Math.sin(a.yaw) * a.spd * dt + sim.windX * 0.01 * dt;
  a.z += Math.cos(a.yaw) * a.spd * dt + sim.windZ * 0.01 * dt;
  const dabble = a.sub === 2;
  a.pitch += ((dabble ? 1.25 : 0) - a.pitch) * (1 - Math.exp(-4 * dt));
  a.roll = 0.03 * Math.sin(sim.time * 1.3 + a.id);
  // A fisher comes back up from its plunge: under at first, then bobbing up to float.
  const under = pel && a.role === P_FISH && a.react === 0 && a.mt < 0.9 ? -0.5 * a.s * (1 - a.mt / 0.9) ** 2 : 0;
  a.y = a.lvl + floatY(k.spec) * a.s * (dabble ? 0.3 : 1) + 0.012 * Math.sin(sim.time * 1.7 + a.id * 0.7) + under;
  ease(P, o + B_FOLD, 1, 6, dt);
  ease(P, o + B_FLAP, 0, 8, dt);
  ease(P, o + B_TUCK, 0.7, 6, dt);
  P[o + B_LEGP] = 0;
  ease(P, o + B_TAIL, dabble ? 0.8 : 0.1, 5, dt);
  ease(P, o + B_NECK, dabble ? 1.2 : pel ? -0.2 : 0, 4, dt);
  if (pel) {
    // Afloat with the neck folded and the bill down on the foreneck; a fisher just up from a plunge
    // holds its bill skyward to swallow, and anything watching a disc lifts its head.
    const swallow = a.mt < 4 && a.react === 0 && a.role === P_FISH;
    const up = swallow || a.lookT > 0;
    ease(P, o + B_RETRACT, up ? 0.25 : 0.6, 2.5, dt);
    ease(P, o + B_HEADP, swallow ? -0.5 : a.lookT > 0 ? 0.35 : 1.1, 3, dt);
    sim.aimHead(a, 0.3 * Math.sin(sim.time * 0.11 + a.id * 1.7));
    ease(P, o + B_HEADY, a.hw * 0.6, 3, dt);
  } else {
    ease(P, o + B_RETRACT, 0, 3, dt);
    idleHead(sim, a, dt, 8);
  }
  if (a.mt > a.md && a.alarm < 0.1) waterNext(sim, a);
}

/** After a spell on the water: stay, fly to land, or (a fisher) go back up. */
function waterNext(sim: WildlifeSim, a: Animal): void {
  const k = a.kind;
  if (k.base === 'pelican') {
    if (a.role === P_FISH) {
      a.dest = -1;
      a.cx = a.x;
      a.cz = a.z;
      a.cr = a.rng.range(14, 22);
      a.ch = a.rng.range(9, 15);
      startTakeoff(sim, a, false);
      return;
    }
    if (a.role === P_FLOAT && a.hy > a.lvl + 0.1 && a.rng.next() < 0.5) {
      // A beach pelican that fled to the water goes back to its beach.
      if (sim.pickGround(a, a.hx, a.hz, 0, 6, F_SHORE, 0, 0, 0.3, 'air')) {
        a.role = P_STAND;
        goGround(sim, a);
        startTakeoff(sim, a, false);
        return;
      }
    }
  }
  a.md = a.mt + a.rng.range(20, 60);
}

/* ────────────────────────── Soaring, hanging ───────────────────────── */

function soar(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const F = k.fly!;
  a.mt += dt;
  a.air = true;
  // The circle rides the wind, so a soaring bird's track drifts downwind.
  a.cx += sim.windX * 0.5 * dt;
  a.cz += sim.windZ * 0.5 * dt;
  // Wander so the circles never retrace one another.
  a.cx += Math.sin(sim.time * 0.05 + a.id) * 0.4 * dt;
  a.cz += Math.cos(sim.time * 0.043 + a.id * 1.7) * 0.4 * dt;
  const coast = sim.habitat.coast;
  if (a.role === P_FISH && coast) {
    // A fisher's circle stays over the sea, and on the water off the hole rather than drifting off with the wind.
    if (!sim.habitat.seaAt(a.cx, a.cz)) {
      a.cx += coast.nx * 4 * dt;
      a.cz += coast.nz * 4 * dt;
    }
    const hx = a.hx - a.cx;
    const hz = a.hz - a.cz;
    const hd = len2(hx, hz);
    if (hd > 70) {
      a.cx += (hx / hd) * 3.5 * dt;
      a.cz += (hz / hd) * 3.5 * dt;
    }
  }
  const ang = Math.atan2(a.z - a.cz, a.x - a.cx) + 0.55 * (a.sub || 1);
  const tx = a.cx + Math.cos(ang) * a.cr;
  const tz = a.cz + Math.sin(ang) * a.cr;
  const ty = sim.airFloor(a.cx, a.cz) + a.ch + Math.sin(sim.time * 0.11 + a.id) * 1.5;
  sim.flyToward(a, tx, ty, tz, F.speed * 0.85, dt, k.base === 'hawk' ? 0.45 : 0.6);
  sim.wings(a, clamp(a.vy / F.climb, 0, 1) * 0.6, dt, k.base === 'gull' ? 0.16 : 0.03);
  flightPose(sim, a, dt);
  const P = sim.poses;
  const o = a.o;
  // A soaring hawk fans its tail.
  if (k.base === 'hawk') ease(P, o + B_TAIL, 0.05, 3, dt);
  if (a.mt < a.md || k.base === 'hawk') {
    if (k.base === 'hawk' && a.mt > a.md) {
      // Move the circle somewhere else over the hole and keep going.
      const w = sim.world;
      const i = a.rng.int(w.path.length);
      a.cx = w.path[i].x + a.rng.range(-40, 40);
      a.cz = w.path[i].z + a.rng.range(-40, 40);
      a.mt = 0;
      a.md = a.rng.range(25, 60);
    }
    return;
  }
  if (a.kind.base === 'pelican') {
    if (a.role === P_FISH) {
      // Plunge only where the dive will end in the sea, well out from the beach.
      const ix = a.x + Math.sin(a.yaw) * 6;
      const iz = a.z + Math.cos(a.yaw) * 6;
      const h = sim.habitat;
      if (h.seaAt(ix, iz) && h.seaAt(ix + 4, iz) && h.seaAt(ix - 4, iz) && h.seaAt(ix, iz + 4) && h.seaAt(ix, iz - 4)) {
        setMode(a, DIVE, 3);
        return;
      }
      a.md = a.mt + 3;
      return;
    }
    if (sim.pickWater(a, a.x, a.z, 10, 60, true)) {
      goWater(a);
      setMode(a, FLY, 40);
      return;
    }
  }
  // Come down near home.
  const need = groundNeed(k);
  if (sim.pickGround(a, a.hx, a.hz, 0, range(k) * 1.5, need, 0, 0, 0.3, 'air') || sim.pickGround(a, a.x, a.z, 5, 40, need, 0, 0, 0.3, 'air')) {
    goGround(sim, a);
    setMode(a, FLY, 40);
  } else {
    a.md = a.mt + 10;
  }
}

function hang(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  a.mt += dt;
  a.air = true;
  if (sim.windSpeed < 3) {
    setMode(a, SOAR, a.rng.range(10, 25));
    a.sub = a.rng.next() < 0.5 ? 1 : -1;
    return;
  }
  // Facing into the wind, holding station over a dune: the gull's air speed matches the wind.
  const into = Math.atan2(-sim.windX, -sim.windZ);
  turnToward(a, into, 0.8, dt);
  const floor = sim.airFloor(a.cx, a.cz);
  const ty = floor + a.ch + Math.sin(sim.time * 0.3 + a.id) * 1.2;
  const wob = Math.sin(sim.time * 0.7 + a.id * 2.1);
  a.x += ((a.cx - a.x) * 0.25 + wob * 0.4) * dt;
  a.z += ((a.cz - a.z) * 0.25 + Math.cos(sim.time * 0.5 + a.id) * 0.4) * dt;
  a.vy += ((ty - a.y) * 0.5 - a.vy) * (1 - Math.exp(-1.5 * dt));
  a.y += a.vy * dt;
  a.roll += (0.18 * wob - a.roll) * (1 - Math.exp(-2 * dt));
  a.pitch += (-0.08 - a.pitch) * (1 - Math.exp(-2 * dt));
  a.spd = 0;
  sim.wings(a, 0, dt, 0.2);
  flightPose(sim, a, dt);
  if (a.mt > a.md) {
    if (a.rng.next() < 0.5) {
      // Slide along the dunes to a new station.
      a.cx += a.rng.range(-18, 18);
      a.cz += a.rng.range(-18, 18);
      a.mt = 0;
      a.md = a.rng.range(10, 25);
    } else {
      a.dest = -1;
      setMode(a, SOAR, 8);
      a.md = 0;
    }
  }
}

/* ────────────────────────────── Pelicans ────────────────────────────── */

/**
 * The line: the leader flies passes along the shore past the hole, just beyond the surf and low
 * over the swells, and turns far out of the way to come back; the rest follow in its wake.
 */
function line(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const F = k.fly!;
  const g = a.group!;
  a.mt += dt;
  a.air = true;
  const c = sim.habitat.coast!;
  if (a.role === P_LEAD) {
    const s = sim.habitat.coastAlong(a.x, a.z);
    if ((a.sub || 1) * (s - a.t2) > 0) {
      nextLeg(sim, a);
      a.st = sim.time + 5;
    }
    // Steer for a point a little ahead along the waterline, so the line follows the beach's curve.
    // Turning back at the end of a pass, swing out to sea rather than over the dunes.
    const turning = a.st > sim.time;
    sim.habitat.shorePoint(s + (a.sub || 1) * (turning ? 12 : 25), a.cr + (turning ? 45 : 0), sw);
    let tx = sw.x;
    let tz = sw.z;
    if (g.veerT > sim.time) {
      tx = a.x + g.vx * 60 + Math.sin(a.yaw) * 30;
      tz = a.z + g.vz * 60 + Math.cos(a.yaw) * 30;
    }
    // Skimming: wave-height above the sea, rising and settling slowly; higher over any land in the way.
    const f = sim.airFloor(tx, tz);
    const ty = (f > c.level + 0.05 ? f + 2 : c.level) + a.ch + Math.sin(sim.time * 0.23 + a.id) * 0.6;
    sim.flyToward(a, tx, ty, tz, F.speed, dt, 0.5);
    const was = a.flapping;
    sim.wings(a, 0, dt, 0.06);
    if (a.flapping !== was) {
      g.changeT = sim.time;
      g.flapping = a.flapping;
    }
  } else {
    const L = g.members[0];
    const fx = Math.sin(L.yaw);
    const fz = Math.cos(L.yaw);
    // Each bird a little behind and to one side of the one ahead.
    const back = a.rank * 3.2;
    const side = a.rank * 0.7 * (g.members.length % 2 === 0 ? 1 : -1);
    const sx = L.x - fx * back + fz * side;
    const sz = L.z - fz * back - fx * side;
    // Aim well ahead of the slot so small errors do not become constant small turns.
    const ahead = 16;
    const err = (L.x - fx * back - a.x) * fx + (L.z - fz * back - a.z) * fz;
    a.flapping = sim.time - g.changeT > a.rank * 0.35 ? g.flapping : !g.flapping;
    a.spell = 1;
    sim.flyToward(a, sx + fx * ahead, L.y + Math.sin(sim.time * 0.4 + a.rank) * 0.25, sz + fz * ahead, clamp(L.spd + err * 0.5, F.speed * 0.6, F.speed * 1.4), dt, 0.5);
    const ph = L.ph - a.rank * 0.9;
    a.ph = ph;
    sim.wings(a, 0, dt, 0.06);
    a.ph = ph;
  }
  flightPose(sim, a, dt);
}

/**
 * The next pass: back the other way along the shore, past the stretch nearest the play and on to a
 * turn well beyond it, at a new distance out from the surf and a new height.
 */
export function nextLeg(sim: WildlifeSim, a: Animal): void {
  const c = sim.habitat.coast!;
  a.sub = -(a.sub || 1);
  // Turn well beyond the hole, but before the beach runs out of open sea to fly along.
  a.t2 = clamp(c.play + a.sub * a.rng.range(240, 420), c.sMin + 20, c.sMax - 20);
  a.cr = a.rng.range(12, 40);
  // Mostly skimming low; now and then the line travels higher.
  a.ch = a.rng.next() < 0.78 ? a.rng.range(1.2, 3.5) : a.rng.range(8, 16);
}

/** A fisher's plunge: wings back, bill first, a steep dive into the sea. */
function dive(sim: WildlifeSim, a: Animal, dt: number): void {
  a.mt += dt;
  a.air = true;
  const P = sim.poses;
  const o = a.o;
  const lvl = sim.world.waterLevelAt(a.x, a.z);
  const water = lvl > -Infinity ? lvl : sim.habitat.coast?.level ?? 0;
  if (a.sub === 0) {
    // Tip over: a half roll and the nose goes down.
    a.pitch += (1.25 - a.pitch) * (1 - Math.exp(-4 * dt));
    a.roll += (0.6 - a.roll) * (1 - Math.exp(-3 * dt));
    a.spd += (6 - a.spd) * (1 - Math.exp(-2 * dt));
    a.vy += (-11 - a.vy) * (1 - Math.exp(-2.2 * dt));
    a.x += Math.sin(a.yaw) * a.spd * dt;
    a.z += Math.cos(a.yaw) * a.spd * dt;
    a.y += a.vy * dt;
    ease(P, o + B_FOLD, 0.75, 5, dt);
    ease(P, o + B_FLAP, 0.3, 5, dt);
    ease(P, o + B_RETRACT, 0, 5, dt);
    ease(P, o + B_NECK, 0.2, 5, dt);
    ease(P, o + B_HEADP, 0.1, 5, dt);
    ease(P, o + B_TUCK, 1, 6, dt);
    if (a.y <= water + 0.2) {
      sim.emit('splash', a.x, water, a.z, 0.35);
      a.lvl = water;
      a.spd = 0;
      a.vy = 0;
      a.roll = 0;
      setMode(a, SWIM, a.rng.range(5, 10));
      a.pitch = 0.4;
    }
  }
}

