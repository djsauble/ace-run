/**
 * Squirrels, rabbits, jackrabbits, and lizards. A squirrel forages near its tree and, when a disc
 * comes, freezes for a beat, runs for the nearest trunk, and spirals up it; it comes down head
 * first when things are quiet. Rabbits graze, sit up to look, freeze, then bolt in zigzags for
 * cover. A lizard basks on warm slickrock, bobs, and darts into the crack under a boulder.
 */
import type { TreeInstance } from '../../core/types';
import {
  clamp, ease, len2, M_EARS, M_FRONT, M_GAIT, M_GAITA, M_HEADP, M_HEADY, M_HIND, M_SIT, M_SPINE, M_SPLAY, M_TAIL, M_TAILY,
  R_DANGER, R_LOOK, R_MILD, R_STRONG, setMode, turnToward, wrap,
  type Animal,
} from './animal';
import { F_DEEP, F_DIRT, F_FOREST, F_ROCK, F_ROUGH, WALL_PAD } from './habitat';
import { reach, standY } from './kinds';
import type { WildlifeSim } from './sim';

/* Squirrel modes. */
export const S_FORAGE = 1;
export const S_FREEZE = 2;
export const S_RUN = 3;
export const S_CLIMB = 4;
export const S_CLING = 5;
export const S_DOWN = 6;
export const S_MOVE = 7;
/* Rabbit modes. */
export const R_GRAZE = 1;
export const R_SITUP = 2;
export const R_FREEZE = 3;
export const R_BOLT = 4;
export const R_HIDE = 5;
export const R_MOVE = 6;
/* Lizard modes. */
export const L_BASK = 1;
export const L_SCURRY = 2;
export const L_DART = 3;
export const L_HIDDEN = 4;
export const L_EMERGE = 5;

const sw = { x: -0, z: -0 };

/** Ground pitch along the heading, and the body set on it. */
export function placeOnGround(sim: WildlifeSim, a: Animal, bounce: number, extraPitch: number, dt: number): void {
  sim.ground(a, 0.2);
  const want = -Math.atan(a.gsl) * 0.85 + extraPitch;
  a.pitch += (want - a.pitch) * (1 - Math.exp(-8 * dt));
  a.roll *= Math.exp(-8 * dt);
  if (a.sp0 > 1e8) {
    a.sp0 = 0;
    a.sy0 = standY(a.kind.spec);
  }
  a.y = a.gy0 + a.sy0 * a.s + bounce;
  a.basis = false;
  a.air = false;
}

/** Runs or hops toward (tx, tz) with the kind's bounding gait; `run` from trouble. True on arrival. */
function bound(sim: WildlifeSim, a: Animal, speed: number, dt: number, turn = 8, run = false): boolean {
  const k = a.kind;
  const P = sim.poses;
  const o = a.o;
  const dx = a.tx - a.x;
  const dz = a.tz - a.z;
  const d = len2(dx, dz);
  if (d < 0.06) {
    a.spd = 0;
    ease(P, o + M_GAITA, 0, 10, dt);
    placeOnGround(sim, a, 0, 0, dt);
    return true;
  }
  const want = Math.atan2(dx, dz);
  turnToward(a, want, turn, dt);
  const facing = Math.max(0, Math.cos(wrap(want - a.yaw)));
  a.spd += (speed * facing - a.spd) * (1 - Math.exp(-10 * dt));
  const step = Math.min(d, a.spd * dt);
  const nx = a.x + Math.sin(a.yaw) * step;
  const nz = a.z + Math.cos(a.yaw) * step;
  if (step > 0 && (sim.wet(nx, nz) || !sim.stepOk(a, nx, nz, run))) {
    a.spd = 0;
    // By a wall and still turning toward a mark it can reach: turn where it stands first.
    if (sim.habitat.walled && Math.cos(wrap(want - a.yaw)) < 0.9) {
      placeOnGround(sim, a, 0, 0, dt);
      return false;
    }
    a.tx = a.x;
    a.tz = a.z;
    a.spd = 0;
    return true;
  }
  a.x = nx;
  a.z = nz;
  // Longer bounds at speed, quicker ones slow: cadence rises slower than speed.
  const stride = k.ground.stride * a.s * (0.6 + 0.4 * clamp(a.spd / k.ground.run, 0, 1) * 2.2);
  a.ph += ((a.spd / Math.max(0.05, stride)) * Math.PI * 2) * dt * 0.5;
  P[o + M_GAIT] = a.ph;
  const amp = clamp(a.spd / Math.max(0.3, k.ground.run * 0.35), 0, 1);
  ease(P, o + M_GAITA, 0.25 + 0.55 * amp, 12, dt);
  P[o + M_SPINE] = (k.spec.rig === 'lizard' ? 0.35 : 0.14) * amp * Math.sin(a.ph + 1.3);
  const lift = k.spec.rig === 'lizard' ? 0 : Math.max(0, Math.sin(a.ph + 0.6)) * 0.35 * reach(k.spec) * a.s * amp;
  placeOnGround(sim, a, lift, k.spec.rig === 'lizard' ? 0 : -0.06 * amp * Math.cos(a.ph + 0.6), dt);
  return false;
}

/**
 * Inside its keep-out of a wall (pushed there, or a run cut short): a spot clear of it to run on to,
 * the nearest first. False when it is not, or walls close it in. Writes a.tx/tz.
 */
function getOut(sim: WildlifeSim, a: Animal): boolean {
  return sim.inKeep(a) && (sim.runClear(a, 0, 0, 0, WALL_PAD + a.rch, null) || sim.pickOut(a));
}

/** Now and then (on a walled hole) for one at rest or at a walk: inside its keep-out, and off out of it. */
function outNow(sim: WildlifeSim, a: Animal): boolean {
  return sim.habitat.walled && (sim.frame + a.id) % 10 === 0 && getOut(sim, a);
}

/** A sideways dodge at (dvx, dvz) for one frame, short of a wall or paving. */
function dodge(sim: WildlifeSim, a: Animal, dt: number): void {
  const nx = a.x + a.dvx * dt;
  const nz = a.z + a.dvz * dt;
  if (!sim.stepOk(a, nx, nz, true)) return;
  a.x = nx;
  a.z = nz;
}

/** Head toward something being watched, or idle glances. */
function head(sim: WildlifeSim, a: Animal, dt: number, pitch: number): void {
  const P = sim.poses;
  const o = a.o;
  a.gt -= dt;
  if (a.gt <= 0) {
    a.gt = a.rng.range(0.6, 2.5);
    a.gyaw = a.rng.range(-0.7, 0.7);
  }
  sim.aimHead(a, a.gyaw);
  ease(P, o + M_HEADY, clamp(a.hw, -1.1, 1.1), 10, dt);
  ease(P, o + M_HEADP, a.lookT > 0 ? -0.15 : pitch, 8, dt);
}

/* ───────────────────────────── Squirrels ───────────────────────────── */

export function squirrelBrain(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const lvl = sim.assess(a, reach(k.spec) * a.s, dt);
  if (lvl >= R_LOOK) squirrelReact(sim, a, lvl);
  if (sim.golferOn && (a.gs !== sim.golferStamp || (sim.frame + a.id * 7) % 45 === 0)) {
    a.gs = sim.golferStamp;
    if (a.mode !== S_CLIMB && a.mode !== S_CLING && a.mode !== S_DOWN && a.mode !== S_MOVE && sim.golferZone(a.x, a.z, k.golferClear) && a.mode !== S_RUN) {
      sim.awayFromGolfer(a);
      if (sim.pickGround(a, a.x, a.z, k.golferClear * 0.7, k.golferClear * 1.5, 0, a.ex, a.ez)) setMode(a, S_MOVE, 12);
      else toTrunk(sim, a, false);
    }
  }
  // It never stays by a wall: found inside its keep-out on the ground, not running, it runs out of it.
  if ((a.mode === S_FORAGE || a.mode === S_MOVE) && outNow(sim, a)) setMode(a, S_RUN, 20);
  const P = sim.poses;
  const o = a.o;
  a.mt += dt;
  switch (a.mode) {
    case S_FORAGE: {
      a.st -= dt;
      ease(P, o + M_SPLAY, 0, 8, dt);
      if (a.sub === 1) {
        if (bound(sim, a, k.ground.walk, dt)) {
          a.sub = a.rng.next() < 0.3 ? 2 : 0;
          a.st = a.sub === 2 ? a.rng.range(2, 5) : a.rng.range(1, 3.5);
        }
        ease(P, o + M_TAIL, 1.2, 6, dt);
        ease(P, o + M_SIT, 0, 10, dt);
        head(sim, a, dt, 0);
      } else if (a.sub === 2) {
        // Sitting up on the haunches, paws to the mouth, tail curled up the back.
        placeOnGround(sim, a, 0.035 * a.s, -1.05, dt);
        ease(P, o + M_SIT, 1, 6, dt);
        ease(P, o + M_TAIL, 1.9, 4, dt);
        ease(P, o + M_GAITA, 0, 8, dt);
        head(sim, a, dt, 0.55);
      } else {
        // Nose down in the litter, tail up over the back, a quick look up now and then.
        placeOnGround(sim, a, 0, 0.05, dt);
        ease(P, o + M_SIT, 0, 8, dt);
        ease(P, o + M_TAIL, 2.2 + 0.15 * Math.sin(sim.time * 2 + a.id), 4, dt);
        ease(P, o + M_GAITA, 0, 8, dt);
        const up = Math.sin(sim.time * 0.9 + a.id * 3) > 0.75;
        head(sim, a, dt, up ? -0.1 : 0.75);
        ease(P, o + M_FRONT, up ? 0 : 0.25 * Math.max(0, Math.sin(sim.time * 9 + a.id)), 12, dt);
      }
      if (a.sub !== 1 && a.st <= 0) {
        const t = a.tree;
        const cx = t ? t.x : a.hx;
        const cz = t ? t.z : a.hz;
        if (sim.pickGround(a, cx, cz, 0.8, 7, F_FOREST | F_ROUGH | F_DIRT, 0, 0, 0.35)) a.sub = 1;
        else a.st = 1;
      }
      break;
    }
    case S_MOVE:
      ease(P, o + M_TAIL, 0.9, 6, dt);
      ease(P, o + M_SIT, 0, 10, dt);
      head(sim, a, dt, 0);
      if (bound(sim, a, k.ground.run * 0.45, dt)) {
        // Home is never by a wall.
        if (getOut(sim, a)) {
          setMode(a, S_RUN, 20);
          break;
        }
        setMode(a, S_FORAGE, 1);
        a.hx = a.x;
        a.hz = a.z;
      }
      break;
    case S_FREEZE:
      // Dead still but for the tail, which flicks; sitting up, on its haunches.
      placeOnGround(sim, a, a.sub === 1 ? 0.03 * a.s : 0, a.sub === 1 ? -0.9 : 0, dt);
      ease(P, o + M_SIT, a.sub === 1 ? 1 : 0, 8, dt);
      ease(P, o + M_GAITA, 0, 12, dt);
      P[o + M_TAIL] = 1.7 + 0.5 * Math.max(0, Math.sin(sim.time * 14 + a.id));
      head(sim, a, dt, -0.1);
      if (a.mt > a.md) toTrunk(sim, a, a.alarm > 0.5);
      break;
    case S_RUN: {
      ease(P, o + M_TAIL, 0.55, 8, dt);
      ease(P, o + M_SIT, 0, 12, dt);
      ease(P, o + M_HEADP, -0.1, 8, dt);
      ease(P, o + M_HEADY, 0, 8, dt);
      // A dodge first if the disc is on top of it, then the tree.
      if (a.t2 > 0) {
        a.t2 -= dt;
        dodge(sim, a, dt);
      }
      if (bound(sim, a, k.ground.run, dt, 14, true)) {
        // At the foot of its trunk it climbs; stopped short by a wall or paving it freezes and thinks
        // again, but by a wall it runs on at once: for a trunk it can reach straight, else clear of it.
        const t = a.tree;
        const h = sim.habitat;
        if (!t || (!h.walled && !h.paved) || len2(a.x - t.x, a.z - t.z) < h.trunkRadius(t, 0.15) + 0.6) startClimb(sim, a);
        else if (sim.inKeep(a) && sim.nearestClimb(a.x, a.z, 30, 0, 0)) toTrunk(sim, a, true);
        else if (getOut(sim, a)) a.mt = 0;
        else setMode(a, S_FREEZE, a.rng.range(0.4, 1));
      }
      break;
    }
    case S_CLIMB:
    case S_DOWN:
    case S_CLING:
      trunk(sim, a, dt);
      break;
    default:
      setMode(a, S_FORAGE, 1);
  }
}

function squirrelReact(sim: WildlifeSim, a: Animal, lvl: number): void {
  const m = a.mode;
  const onTree = m === S_CLIMB || m === S_CLING || m === S_DOWN;
  if (lvl === R_LOOK) {
    // Stop and sit up to watch a disc go by.
    if (m === S_FORAGE && a.sub !== 2) {
      a.sub = 2;
      a.st = 2.5;
    }
    return;
  }
  if (lvl <= a.react && lvl !== R_DANGER) return;
  a.react = Math.min(lvl, R_STRONG);
  if (onTree) {
    // Higher, and round to the far side of the trunk from the disc.
    a.sub = 1;
    a.ty = Math.min(a.ty + (lvl >= R_STRONG ? 3 : 1.5), maxClimb(sim, a.tree!));
    a.t2 = Math.atan2(-a.ez, -a.ex);
    if (m === S_DOWN || m === S_CLING) setMode(a, S_CLIMB, 20);
    a.ty = Math.max(a.ty, a.th + 1.5);
    return;
  }
  if (lvl === R_DANGER) {
    a.dvx = a.ex * 4.5;
    a.dvz = a.ez * 4.5;
    a.t2 = 0.4;
    toTrunk(sim, a, true);
    a.t2 = 0.4;
    return;
  }
  if (m === S_RUN) return;
  // A beat of stillness, longer when the disc is farther off, then the dash.
  setMode(a, S_FREEZE, lvl >= R_STRONG ? a.rng.range(0.15, 0.35) : a.rng.range(0.5, 1.3));
  a.sub = lvl >= R_STRONG ? 0 : 1;
}

function maxClimb(sim: WildlifeSim, t: TreeInstance): number {
  // Stay on bark the camera can see: below the crown's base, and where the trunk is still a trunk.
  let top = Math.min(t.height * 0.55, t.archetype === 'snag' ? t.height * 0.85 : Math.max(2.5, t.canopyBottom + 1.5));
  while (top > 1 && sim.habitat.trunkRadius(t, top) < 0.06) top -= 0.5;
  return Math.max(1.5, top);
}

function toTrunk(sim: WildlifeSim, a: Animal, hurry: boolean): void {
  const t = sim.nearestClimb(a.x, a.z, 30, a.ex === 0 && a.ez === 0 ? 0 : -a.ex, a.ez === 0 && a.ex === 0 ? 0 : -a.ez) ?? a.tree;
  if (!t) {
    if (sim.pickGround(a, a.x, a.z, 8, 20, 0, a.ex, a.ez)) setMode(a, S_MOVE, 10);
    return;
  }
  a.tree = t;
  // The near side of the trunk, at its foot.
  let rx = a.x - t.x;
  let rz = a.z - t.z;
  const l = len2(rx, rz) || 1;
  rx /= l;
  rz /= l;
  const r = sim.habitat.trunkRadius(t, 0.15) + 0.1;
  a.tx = t.x + rx * r;
  a.tz = t.z + rz * r;
  setMode(a, S_RUN, 20);
  if (hurry) a.t2 = 0;
  if (a.rng.next() < a.kind.sound.callChance && sim.time - a.callT > 8) {
    a.callT = sim.time;
    sim.emit(a.kind.sound.call, a.x, a.y, a.z, 0.5);
  }
}

function startClimb(sim: WildlifeSim, a: Animal): void {
  const t = a.tree!;
  a.ta = Math.atan2(a.z - t.z, a.x - t.x);
  a.th = 0.12;
  a.ty = clamp(2.5 + a.alarm * 5 + a.rng.range(0, 2), 2, maxClimb(sim, t));
  // Spiral the way that carries it round to the far side from the disc.
  a.t2 = Math.atan2(-a.ez, -a.ex);
  setMode(a, S_CLIMB, 20);
  a.sub = 1;
}

/** On the trunk: climbing, clinging, or coming down head first. */
function trunk(sim: WildlifeSim, a: Animal, dt: number): void {
  const t = a.tree!;
  const k = a.kind;
  const P = sim.poses;
  const o = a.o;
  let vh = 0;
  let vt = 0;
  if (a.mode === S_CLIMB) {
    vh = a.alarm > 0.3 ? 2.2 : 1.2;
    const want = wrap(a.t2 - a.ta);
    vt = clamp(want * 2, -2.6, 2.6);
    a.th += vh * dt;
    if (a.th >= a.ty) {
      a.th = a.ty;
      setMode(a, S_CLING, a.rng.range(6, 14));
      a.sub = a.rng.next() < 0.5 ? 1 : -1;
    }
  } else if (a.mode === S_CLING) {
    // Sidle round, away from where the trouble was; flick the tail.
    if (a.lookT > 0) a.t2 = Math.atan2(t.z - a.lz, t.x - a.lx);
    const want = wrap(a.t2 - a.ta);
    vt = clamp(want, -1, 1) * (a.alarm > 0.2 ? 1.5 : 0.3);
    if (a.mt > a.md && a.alarm < 0.08) setMode(a, S_DOWN, 30);
  } else {
    vh = -0.9;
    a.th += vh * dt;
    vt = 0.4 * Math.sin(sim.time * 0.7 + a.id);
    if (a.th <= 0.2) {
      // Off the trunk and onto the ground, facing away from it.
      const r = sim.habitat.trunkRadius(t, 0.15) + 0.3;
      a.x = t.x + Math.cos(a.ta) * r;
      a.z = t.z + Math.sin(a.ta) * r;
      a.yaw = Math.atan2(Math.cos(a.ta), Math.sin(a.ta));
      a.basis = false;
      a.pitch = 0;
      setMode(a, S_FORAGE, 1);
      a.st = 0.5;
      return;
    }
  }
  const R = sim.habitat.trunkRadius(t, a.th) + 0.045 * a.s;
  a.ta = wrap(a.ta + (vt / Math.max(0.1, R)) * dt);
  sim.sway(t, a.th, sw);
  const c = Math.cos(a.ta);
  const s = Math.sin(a.ta);
  a.x = t.x + c * R + sw.x;
  a.z = t.z + s * R + sw.z;
  a.y = t.y + a.th;
  // Belly to the bark: up is out from the trunk, forward along the climb.
  a.basis = true;
  a.air = false;
  a.ux = c;
  a.uy = 0;
  a.uz = s;
  const dir = a.mode === S_DOWN ? -1 : a.mode === S_CLING ? (a.sub || 1) : 1;
  const tx = -s * vt;
  const tz = c * vt;
  const vy = (a.mode === S_CLING ? 1 : Math.abs(vh)) * dir;
  a.fx = tx * 0.6;
  a.fy = vy;
  a.fz = tz * 0.6;
  const moving = Math.abs(vh) + Math.abs(vt) > 0.1;
  a.ph += (moving ? 9 : 0) * dt;
  P[o + M_GAIT] = a.ph;
  ease(P, o + M_GAITA, moving ? 0.55 : 0, 10, dt);
  ease(P, o + M_SPLAY, 0.85, 10, dt);
  ease(P, o + M_SIT, 0, 10, dt);
  ease(P, o + M_SPINE, 0, 10, dt);
  P[o + M_TAIL] = a.mode === S_CLING ? 0.6 + 0.4 * Math.max(0, Math.sin(sim.time * (a.alarm > 0.2 ? 12 : 3) + a.id)) : 0.2;
  ease(P, o + M_HEADP, a.mode === S_CLING ? -0.5 : -0.1, 6, dt);
  ease(P, o + M_HEADY, a.mode === S_CLING ? 0.5 * Math.sin(sim.time * 0.8 + a.id) : 0, 6, dt);
  if (a.mode === S_CLING && a.react >= R_MILD && a.t2 === a.t2 && sim.time - a.callT > 10 && a.rng.next() < dt * 0.6) {
    // The scold from a safe height.
    a.callT = sim.time;
    if (a.rng.next() < k.sound.callChance) sim.emit(k.sound.call, a.x, a.y, a.z, 0.45);
  }
}

/* ───────────────────────────── Rabbits ───────────────────────────── */

export function rabbitBrain(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const lvl = sim.assess(a, reach(k.spec) * a.s, dt);
  if (lvl >= R_LOOK) rabbitReact(sim, a, lvl);
  if (sim.golferOn && (a.gs !== sim.golferStamp || (sim.frame + a.id * 7) % 45 === 0)) {
    a.gs = sim.golferStamp;
    if (sim.golferZone(a.x, a.z, k.golferClear) && a.mode !== R_BOLT && a.mode !== R_MOVE) {
      sim.awayFromGolfer(a);
      if (sim.pickGround(a, a.x, a.z, k.golferClear * 0.8, k.golferClear * 1.8, 0, a.ex, a.ez)) setMode(a, R_MOVE, 15);
    }
  }
  const P = sim.poses;
  const o = a.o;
  a.mt += dt;
  a.st -= dt;
  const need = k.need ?? (k.base === 'rabbit' ? F_DEEP | F_ROUGH : F_DIRT | F_ROUGH);
  // A jackrabbit at rest holds its tail down against the rump, its black top to the world.
  const jack = k.base === 'jackrabbit';
  // It never stays by a wall: found inside its keep-out at rest or at a walk, it runs out of it.
  if (a.mode !== R_BOLT && a.mode !== R_FREEZE && outNow(sim, a)) runOff(a);
  switch (a.mode) {
    case R_GRAZE:
      if (a.sub === 1) {
        if (bound(sim, a, k.ground.walk, dt, 5)) {
          a.sub = 0;
          a.st = a.rng.range(2, 7);
        }
        ease(P, o + M_EARS, 0.2, 6, dt);
        head(sim, a, dt, 0.1);
      } else {
        // Nose down in the grass, ears up, chewing.
        placeOnGround(sim, a, 0, 0.12, dt);
        ease(P, o + M_GAITA, 0, 8, dt);
        ease(P, o + M_EARS, 0.15 + 0.15 * Math.sin(sim.time * 0.5 + a.id), 4, dt);
        head(sim, a, dt, 0.85 + 0.05 * Math.sin(sim.time * 8 + a.id));
        if (a.st <= 0) {
          const r = a.rng.next();
          if (r < 0.15) {
            setMode(a, R_SITUP, a.rng.range(1.5, 4));
          } else if (sim.pickGround(a, a.hx, a.hz, 0.3, 6, need)) {
            a.sub = 1;
          } else a.st = 2;
        }
      }
      ease(P, o + M_SIT, 0, 6, dt);
      ease(P, o + M_TAIL, jack ? -1.1 : 0.6, 4, dt);
      break;
    case R_SITUP:
      // Up on the haunches, ears tall, looking about.
      placeOnGround(sim, a, (jack ? 0.03 : 0.02) * a.s, -0.65, dt);
      ease(P, o + M_SIT, 0.8, 6, dt);
      // Sat up, the tail still pressed down: from behind, its black top shows, not the white under it.
      if (jack) ease(P, o + M_TAIL, -1.1, 4, dt);
      ease(P, o + M_EARS, -0.1, 6, dt);
      head(sim, a, dt, 0.35);
      if (a.mt > a.md && a.alarm < 0.2) setMode(a, R_GRAZE, 1);
      break;
    case R_FREEZE:
      // Pressed flat, ears laid back.
      placeOnGround(sim, a, -0.02 * a.s, 0.05, dt);
      ease(P, o + M_EARS, 1.1, 8, dt);
      ease(P, o + M_SIT, 0, 8, dt);
      ease(P, o + M_GAITA, 0, 12, dt);
      if (jack) ease(P, o + M_TAIL, -1.1, 6, dt);
      head(sim, a, dt, 0.1);
      if (a.mt > a.md) {
        if (a.sub === 1) bolt(sim, a);
        else if (toCover(sim, a, 6, 16, false)) setMode(a, R_MOVE, 15);
        else setMode(a, R_GRAZE, 1);
      }
      break;
    case R_BOLT: {
      ease(P, o + M_EARS, 0.9, 8, dt);
      ease(P, o + M_SIT, 0, 12, dt);
      ease(P, o + M_HEADP, -0.2, 8, dt);
      ease(P, o + M_HEADY, 0, 8, dt);
      ease(P, o + M_TAIL, 1.2, 8, dt);
      // Zigzag: the aim jumps side to side every few bounds.
      a.t2 -= dt;
      if (a.t2 > 0.35) dodge(sim, a, dt);
      if (a.t2 <= 0) {
        a.t2 = a.rng.range(0.35, 0.7);
        a.sub = -a.sub || 1;
      }
      const gx = a.tx;
      const gz = a.tz;
      const dx = gx - a.x;
      const dz = gz - a.z;
      const d = len2(dx, dz) || 1;
      // Straight while by a wall: a zig could carry it into one.
      const zig = sim.inKeep(a) ? 0 : Math.min(d * 0.4, 4) * a.sub;
      a.tx = gx + (-dz / d) * zig;
      a.tz = gz + (dx / d) * zig;
      const done = bound(sim, a, k.ground.run, dt, 9, true);
      a.tx = gx;
      a.tz = gz;
      // Stopped by a wall, it runs on clear of it: it lies up nowhere near one.
      if ((done || d < 0.8) && !getOut(sim, a)) setMode(a, R_HIDE, a.rng.range(6, 15));
      break;
    }
    case R_HIDE:
      placeOnGround(sim, a, -0.015 * a.s, 0.05, dt);
      ease(P, o + M_EARS, 0.9, 4, dt);
      ease(P, o + M_GAITA, 0, 10, dt);
      if (jack) ease(P, o + M_TAIL, -1.1, 4, dt);
      head(sim, a, dt, 0.1);
      if (a.mt > a.md && a.alarm < 0.1) {
        if (getOut(sim, a)) {
          runOff(a);
          break;
        }
        a.hx = a.x;
        a.hz = a.z;
        setMode(a, R_GRAZE, 1);
        a.st = a.rng.range(1, 3);
      }
      break;
    case R_MOVE:
      ease(P, o + M_EARS, 0.4, 6, dt);
      head(sim, a, dt, 0);
      if (bound(sim, a, k.ground.run * 0.3, dt, 6)) {
        // Home is never by a wall.
        if (getOut(sim, a)) {
          runOff(a);
          break;
        }
        a.hx = a.x;
        a.hz = a.z;
        setMode(a, R_GRAZE, 1);
        a.st = a.rng.range(1, 3);
      }
      break;
    default:
      setMode(a, R_GRAZE, 1);
  }
}

function rabbitReact(sim: WildlifeSim, a: Animal, lvl: number): void {
  if (lvl === R_LOOK) {
    if (a.mode === R_GRAZE && a.sub === 0) setMode(a, R_SITUP, 2.5);
    return;
  }
  if (lvl <= a.react && lvl !== R_DANGER) return;
  a.react = Math.min(lvl, R_STRONG);
  if (a.mode === R_BOLT) return;
  if (lvl === R_DANGER) {
    a.dvx = a.ex * 6;
    a.dvz = a.ez * 6;
    bolt(sim, a);
    a.t2 = 0.8;
    return;
  }
  setMode(a, R_FREEZE, lvl >= R_STRONG ? a.rng.range(0.1, 0.3) : a.rng.range(0.6, 1.8));
  a.sub = lvl >= R_STRONG ? 1 : 0;
}

function bolt(sim: WildlifeSim, a: Animal): void {
  if (!toCover(sim, a, 15, 35, true) && !sim.pickGround(a, a.x, a.z, 15, 30, 0, a.ex, a.ez, 0.3, 'run')) {
    if (!sim.habitat.walled) {
      a.tx = a.x + a.ex * 20;
      a.tz = a.z + a.ez * 20;
    } else if (!sim.pickGround(a, a.x, a.z, 8, 30, 0, a.ex, a.ez, 0.3, 'run') && !sim.runClear(a, 8, a.ex, a.ez, WALL_PAD + a.rch, null) && !sim.runClear(a, 0, a.ex, a.ez, WALL_PAD + a.rch, null)) {
      // Walled in all round: nowhere to run that is not by a wall.
      a.tx = a.x;
      a.tz = a.z;
    }
  }
  runOff(a);
}

/** Off at a run to (tx, tz). */
function runOff(a: Animal): void {
  setMode(a, R_BOLT, 12);
  a.sub = 1;
  a.t2 = 0;
}

/** Picks the edge of a shrub between rMin and rMax away, in the escape direction, to go to at a run or a walk. */
function toCover(sim: WildlifeSim, a: Animal, rMin: number, rMax: number, run: boolean): boolean {
  const list = sim.habitat.cover;
  let best: TreeInstance | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < 30 && list.length > 0; i++) {
    const t = list[a.rng.int(list.length)];
    const dx = t.x - a.x;
    const dz = t.z - a.z;
    const d = len2(dx, dz);
    if (d < rMin || d > rMax) continue;
    if (sim.golferZone(t.x, t.z, a.kind.golferClear)) continue;
    const score = (dx * a.ex + dz * a.ez) / (d || 1) + a.rng.next() * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (!best || bestScore < 0) return false;
  // Tucked in at the near side of the bush.
  const dx = a.x - best.x;
  const dz = a.z - best.z;
  const d = len2(dx, dz) || 1;
  const r = Math.max(0.4, best.canopyRadius * 0.75);
  const x = best.x + (dx / d) * r;
  const z = best.z + (dz / d) * r;
  if (!sim.groundOk(x, z, 0, a.kind, 0.1)) return false;
  if (sim.habitat.walled && !sim.wayOk(a, x, z, run)) return false;
  a.tx = x;
  a.tz = z;
  return true;
}

/* ───────────────────────────── Lizards ───────────────────────────── */

export function lizardBrain(sim: WildlifeSim, a: Animal, dt: number): void {
  const k = a.kind;
  const lvl = sim.assess(a, reach(k.spec) * a.s, dt);
  if (lvl >= R_MILD && a.mode !== L_DART && a.mode !== L_HIDDEN && (lvl > a.react || lvl === R_DANGER)) {
    a.react = Math.min(lvl, R_STRONG);
    dart(sim, a, lvl === R_DANGER);
  } else if (lvl === R_LOOK && a.mode === L_BASK) {
    a.lookT = Math.max(a.lookT, 0.5);
  }
  if (sim.golferOn && (a.gs !== sim.golferStamp || (sim.frame + a.id * 7) % 45 === 0)) {
    a.gs = sim.golferStamp;
    if (a.mode !== L_HIDDEN && a.mode !== L_DART && sim.golferZone(a.x, a.z, k.golferClear)) dart(sim, a, false);
  }
  const P = sim.poses;
  const o = a.o;
  a.mt += dt;
  a.st -= dt;
  switch (a.mode) {
    case L_BASK: {
      placeOnGround(sim, a, 0, 0, dt);
      ease(P, o + M_GAITA, 0, 12, dt);
      ease(P, o + M_TAILY, 0.25 * Math.sin(a.id), 2, dt);
      head(sim, a, dt, -0.05);
      // Push-ups: three quick bobs of the front legs, then stillness.
      a.t2 -= dt;
      if (a.t2 <= 0) a.t2 = a.rng.range(4, 12);
      const bob = a.t2 < 1.2 ? Math.max(0, Math.sin(a.t2 * Math.PI * 2.5)) : 0;
      P[o + M_FRONT] = 0;
      ease(P, o + M_SPLAY, -0.35 * bob, 20, dt);
      a.pitch -= bob * 0.12;
      if (a.st <= 0) {
        if (sim.pickGround(a, a.hx, a.hz, 0.3, 2.5, F_ROCK | F_DIRT, 0, 0, 0.1)) setMode(a, L_SCURRY, 4);
        a.st = a.rng.range(6, 20);
      }
      break;
    }
    case L_SCURRY:
    case L_EMERGE:
      ease(P, o + M_TAILY, 0, 6, dt);
      ease(P, o + M_SPLAY, 0, 10, dt);
      head(sim, a, dt, 0);
      if (a.mode === L_EMERGE && a.mt < 0.3) {
        // Up out of the crack before it walks off.
        placeOnGround(sim, a, -0.06 * a.s * (1 - a.mt / 0.3), -0.3, dt);
        break;
      }
      if (bound(sim, a, a.mode === L_SCURRY ? k.ground.run * 0.5 : k.ground.walk, dt, 12) || a.mt > a.md) {
        setMode(a, L_BASK, 1);
        a.st = a.rng.range(4, 14);
      }
      break;
    case L_DART:
      // Flat out, tail up, straight into the crack under the boulder, then down out of sight.
      ease(P, o + M_TAIL, 0.16, 10, dt);
      ease(P, o + M_SPLAY, 0, 10, dt);
      ease(P, o + M_HEADP, -0.1, 10, dt);
      ease(P, o + M_HEADY, 0, 10, dt);
      if (a.sub === 1) {
        a.st -= dt;
        placeOnGround(sim, a, -0.06 * a.s * (1 - Math.max(0, a.st) / 0.2), 0.3, dt);
        ease(P, o + M_GAITA, 0, 10, dt);
        if (a.st <= 0) {
          a.hidden = true;
          setMode(a, L_HIDDEN, a.rng.range(10, 25));
        }
        break;
      }
      if (a.t2 > 0) {
        a.t2 -= dt;
        dodge(sim, a, dt);
      }
      if (bound(sim, a, k.ground.run, dt, 16, true) || a.mt > a.md) {
        a.sub = 1;
        a.st = 0.2;
      }
      break;
    case L_HIDDEN:
      a.hidden = true;
      if (a.mt > a.md && a.alarm < 0.05 && !sim.golferZone(a.x, a.z, k.golferClear)) {
        a.hidden = false;
        a.tx = a.hx;
        a.tz = a.hz;
        setMode(a, L_EMERGE, 8);
      }
      break;
    default:
      setMode(a, L_BASK, 1);
  }
  ease(P, o + M_HIND, 0, 6, dt);
}

function dart(sim: WildlifeSim, a: Animal, urgent: boolean): void {
  // The nearest boulder, on the far side from the trouble.
  const rocks = sim.habitat.rocks;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    const d = len2(r.x - a.x, r.z - a.z) - r.radius;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best >= 0 && bestD < 12) {
    const r = rocks[best];
    let dx = a.x - r.x;
    let dz = a.z - r.z;
    const l = len2(dx, dz) || 1;
    dx /= l;
    dz /= l;
    a.tx = r.x + dx * (r.radius + 0.04);
    a.tz = r.z + dz * (r.radius + 0.04);
  } else {
    a.tx = a.x + a.ex * 3;
    a.tz = a.z + a.ez * 3;
  }
  if (urgent) {
    a.dvx = a.ex * 3;
    a.dvz = a.ez * 3;
    a.t2 = 0.25;
  } else a.t2 = 0;
  setMode(a, L_DART, 4);
}
