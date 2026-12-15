/**
 * The wildlife of one hole as plain numbers: who is where, doing what, and how scared. Node-safe
 * (no WebGL), deterministic for a hole and seed, and allocation-free per frame. The renderer
 * (view.ts) only reads positions and pose slots from here.
 *
 * The disc is known only as a position per frame (HoleView.setDisc). Its velocity is measured
 * from frame to frame and its path extrapolated about a second and a half ahead, so an animal
 * starts to move well before the disc arrives and is never touched by it. A flight played faster
 * than real time (the skip held, a bots' round) plays the hole's life faster with it, at the pace
 * the game tells (setPace).
 */
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { GraphicsQuality, HoleWorld, TreeInstance, Vec3, WallBox, WindState } from '../../core/types';
import { wallBoxDistance } from '../../course/walls';
import {
  clamp, ease, len2, POSE, R_LOOK, R_MILD, R_NONE, R_STRONG, turnToward, wrap, B_FLAP, B_FOLD, B_TIP, B_TUCK, B_LEGP, B_TAIL, B_STEPA,
  type Animal, type Group,
} from './animal';
import { F_DRY, F_NEAR, F_OPEN, F_SEA, F_WATER, Habitat, KEEP_DEER, KEEP_FOOT, KEEP_SPARE, span, THEME_LIFE, WALL_PAD, wallSpan, type Perch } from './habitat';
import { reach, type KindDef } from './kinds';

/** How far ahead the disc's path is projected (s). */
const LOOKAHEAD = 1.6;
/** Each second before the closest approach counts as this many meters of extra distance. */
const LEAD_M = 4.5;
/** How far ahead (s), in how many samples, the net looks for a large animal. */
const EASE_T = 1.2;
const EASE_N = 30;
/** Faster than any real throw (m/s), in the hole's clock: a bounce or kick is no faster. */
const V_MAX = 40;
/** The longest step a brain takes; a faster clock takes several in one frame. */
const STEP_MAX = 0.1;
const SUBSTEPS = 4;
/** A velocity taken at once (a kick) counts as this settled (s), and the bend is read from this on. */
const SETTLE_T = 0.05;
const BEND_T = 0.115;
/** runClear's sweep: how many ways, how far out (m) in steps of (m), and what a way turned right round costs (m). */
const RUN_DIRS = 32;
const RUN_FAR = 30;
const RUN_STEP = 0.5;
const RUN_TURN = 6;
/** Past the keep-out a runClear spot lies (m): a run ends within a stride of its mark. */
const RUN_SPARE = 1;

/** The underside of a wall box: none for one standing on the ground, as it is solid on down into a slope. */
function wallFloor(b: WallBox): number {
  return b.bottom > 0 ? b.y + b.bottom : -Infinity;
}

/** How an animal gets to a spot: walking, running from trouble, or flying over walls (or placed there). */
export type Way = 'walk' | 'run' | 'air';

export interface WildlifeSound {
  id: string;
  x: number;
  y: number;
  z: number;
  intensity: number;
}

export interface SimOptions {
  quality: GraphicsQuality;
  seed?: number;
  /** Debug: spawn only these kinds. */
  only?: string[];
  /** The world's habitat, when it was made ahead (Habitat.steps, or from the worker's data). */
  habitat?: Habitat;
}

export type Brain = (sim: WildlifeSim, a: Animal, dt: number) => void;

export class WildlifeSim {
  readonly world: HoleWorld;
  readonly habitat: Habitat;
  readonly animals: Animal[] = [];
  readonly groups: Group[] = [];
  poses: Float32Array = new Float32Array(0);
  readonly brains: Brain[] = [];
  readonly quality: GraphicsQuality;
  readonly rng: Rng;
  /** The share of its wild distance from a golfer an animal here keeps (THEME_LIFE). */
  readonly tame: number;
  time = 0;
  windX = 0;
  windZ = 0;
  windSpeed = 0;
  windHeading = 0;
  gust = 0;

  /** The flying disc, its measured velocity, and where it was at the last update. */
  discOn = false;
  dx = 0;
  dy = 0;
  dz = 0;
  dvx = 0;
  dvy = 0;
  dvz = 0;
  /** Its measured sideways and along-track acceleration on the ground plane: how its path is curving. */
  dax = 0;
  daz = 0;
  /** Vertical too, for the net's look ahead: a disc dropping onto an animal. */
  private day = 0;
  /** From the last discMiss: when the curving path comes nearest, and where the disc is then. */
  missT = 0;
  missX = 0;
  missZ = 0;
  private velFrames = 0;
  /** Seconds of the hole's own clock since the velocity was trusted: the bend is read after a settle in that time, whatever the playback speed. */
  private velT = 0;
  /** How fast the game clock runs against real time, as the game last said. */
  private paceSet = 1;
  /** A jump not yet trusted as motion: the next frame must agree with it. */
  private candOn = false;
  private cvx = 0;
  private cvy = 0;
  private cvz = 0;
  private hasPrev = false;
  private px = 0;
  private py = 0;
  private pz = 0;
  /** A disc lying on the ground: animals keep a step away from it. Bumped each time one comes down. */
  restOn = false;
  restX = 0;
  restZ = 0;
  restStamp = 0;
  /**
   * From the last assess: the disc's effective distance (its closest approach, plus LEAD_M for each
   * second until then), or Infinity when no disc is in reach.
   */
  lastEff = Infinity;

  golferOn = false;
  gx = 0;
  gy = 0;
  gz = 0;
  /** Unit direction from the golfer toward the basket: the aim line keeps clear. */
  gdx = 0;
  gdz = -1;
  /**
   * Unit direction from the golfer down the fairway, toward the path some way ahead. On a dogleg
   * the throw goes this way rather than at the basket, so this line keeps clear too.
   */
  gfx = 0;
  gfz = -1;
  /** The camera, so nothing leaves or comes back in plain sight. Far away until a view sets it. */
  vx = 1e6;
  vy = 0;
  vz = 0;
  /** Bumped when the golfer moves, so each animal checks its own clearance once. */
  golferStamp = 0;

  /** Frames since spawn, to spread occasional checks over animals. */
  frame = 0;
  /**
   * How often, and how far in all, the never-touch net had to move an animal, and the most it moved
   * one in a single update (for tests and debug).
   */
  nudges = 0;
  nudged = 0;
  nudgeMax = 0;
  /** The same for the wary kinds (deer) alone. */
  nudgeMaxWary = 0;

  /** How often the wall rule cut a move short, and stepped an animal out of a wall (for tests and debug). */
  wallCuts = 0;
  wallOuts = 0;

  private readonly queue: WildlifeSound[] = [];
  private readonly airWalls: WallBox[] = [];
  private readonly moveWalls: WallBox[] = [];
  /** Where each animal was before this step's brains ran (x, y, z), for the wall rule; NaN where no move is checked. */
  private from: Float64Array = new Float64Array(0);
  /** The way out of the wall a move last stopped at (see slide). */
  private wnx = 0;
  private wnz = 0;
  /** The way out from a wall that pickOutWay last found. */
  outX = 0;
  outZ = 0;
  /** The wall firstHit last found. */
  private hitBox: WallBox | null = null;
  private qHead = 0;
  private qLen = 0;
  private lastSoundT = -99;

  constructor(world: HoleWorld, opts: SimOptions) {
    this.world = world;
    this.quality = opts.quality;
    this.rng = createRng(hashSeed('wildlife', world.courseId, world.number, opts.seed ?? 0));
    this.habitat = opts.habitat?.world === world ? opts.habitat : new Habitat(world);
    this.tame = THEME_LIFE[world.theme].tame;
    for (let i = 0; i < 16; i++) this.queue.push({ id: '', x: 0, y: 0, z: 0, intensity: 0 });
  }

  /** Called once by spawn after every animal is added. */
  allocate(): void {
    this.poses = new Float32Array(this.animals.length * POSE);
    this.from = new Float64Array(this.animals.length * 3);
  }

  setDisc(p: Vec3 | null): void {
    if (!p) {
      if (this.discOn) {
        this.restOn = true;
        this.restX = this.dx;
        this.restZ = this.dz;
        this.restStamp++;
      }
      this.discOn = false;
      this.hasPrev = false;
      this.dvx = this.dvy = this.dvz = 0;
      this.dax = this.daz = this.day = 0;
      this.velFrames = 0;
      this.velT = 0;
      this.candOn = false;
      return;
    }
    if (!this.discOn) this.restOn = false;
    this.discOn = true;
    this.dx = p.x;
    this.dy = p.y;
    this.dz = p.z;
  }

  setGolfer(p: Vec3 | null): void {
    if (!p) {
      this.golferOn = false;
      return;
    }
    // The director places the golfer every frame of the aim; only a new spot is news.
    const moved = !this.golferOn || len2(p.x - this.gx, p.z - this.gz) > 0.5;
    this.golferOn = true;
    this.gx = p.x;
    this.gy = p.y;
    this.gz = p.z;
    if (!moved) return;
    const b = this.world.basket;
    const l = len2(b.x - p.x, b.z - p.z);
    if (l > 0.5) {
      this.gdx = (b.x - p.x) / l;
      this.gdz = (b.z - p.z) / l;
    }
    this.gfx = this.gdx;
    this.gfz = this.gdz;
    if (l > 60) {
      // The fairway 50 m on from the golfer's spot (path samples are about 2 m apart).
      const w = this.world;
      const i = Math.min(w.path.length - 1, Math.round((w.pathInfo(p.x, p.z).along + 50) / 2));
      const q = w.path[Math.max(0, i)];
      const m = len2(q.x - p.x, q.z - p.z);
      if (m > 5) {
        this.gfx = (q.x - p.x) / m;
        this.gfz = (q.z - p.z) / m;
      }
    }
    this.golferStamp++;
  }

  /** Where the camera is. Called by the view each frame. */
  setViewer(x: number, y: number, z: number): void {
    this.vx = x;
    this.vy = y;
    this.vz = z;
  }

  /** True when (x, y, z) is past this distance from the camera, so a change there goes unseen. */
  unseen(x: number, y: number, z: number, beyond: number): boolean {
    const dx = x - this.vx;
    const dy = y - this.vy;
    const dz = z - this.vz;
    return dx * dx + dy * dy + dz * dz > beyond * beyond;
  }

  /** How fast the game clock runs (the skip held, a bots' round). The hole's life keeps to it. */
  setPace(k: number): void {
    const p = k > 0 && Number.isFinite(k) ? k : 1;
    // The seen velocity and bend are per real second: a new pace changes them along the same path.
    if (p !== this.paceSet && this.velFrames > 0) {
      const q = p / this.paceSet;
      this.dvx *= q;
      this.dvy *= q;
      this.dvz *= q;
      this.dax *= q * q;
      this.daz *= q * q;
      this.day *= q * q;
    }
    this.paceSet = p;
  }

  update(dt: number, wind: WindState): void {
    if (!(dt > 0)) return;
    this.windHeading = wind.heading;
    this.windSpeed = wind.speed;
    this.gust = wind.gust;
    this.windX = Math.sin(wind.heading) * wind.speed;
    this.windZ = -Math.cos(wind.heading) * wind.speed;
    const x1 = this.dx;
    const y1 = this.dy;
    const z1 = this.dz;
    let x0 = x1;
    let y0 = y1;
    let z0 = z1;
    if (this.discOn) {
      // Rates over the real frame: a long frame read against a capped step would look like a jump.
      if (this.hasPrev) {
        x0 = this.px;
        y0 = this.py;
        z0 = this.pz;
        this.track(dt);
      }
      this.hasPrev = true;
      this.px = x1;
      this.py = y1;
      this.pz = z1;
    }
    // A fast-forwarded flight fast-forwards the hole's life with it, so every animal has the same
    // time to get clear as it would at full speed: several steps in one frame, the disc moving
    // along its line between them. The disc's motion is read in that clock.
    const k = this.paceSet;
    const n = Math.min(SUBSTEPS, Math.max(1, Math.ceil((dt * k) / STEP_MAX - 1e-6)));
    const step = Math.min(dt * k, STEP_MAX * n) / n;
    const kk = (step * n) / dt;
    // Only a move it trusts as flight is filled in; a jump is not a path.
    const lerp = n > 1 && this.discOn && this.velFrames > 0;
    if (kk !== 1) this.scaleDisc(1 / kk);
    const list = this.animals;
    for (let i = 0; i < list.length; i++) list[i].nudge = 0;
    for (let s = 1; s <= n; s++) {
      if (lerp) {
        const u = s / n;
        this.dx = x0 + (x1 - x0) * u;
        this.dy = y0 + (y1 - y0) * u;
        this.dz = z0 + (z1 - z0) * u;
      }
      this.time += step;
      this.frame++;
      const walled = this.habitat.walled;
      if (walled) this.markFrom();
      for (let i = 0; i < list.length; i++) this.brains[i](this, list[i], step);
      if (walled) this.guardWalls();
      if (this.discOn) this.keepClear(step);
      for (let i = 0; i < this.groups.length; i++) {
        const g = this.groups[i];
        g.alarm = Math.max(0, g.alarm - step * 0.05);
        if (g.alarm < 0.02) g.sounded = false;
      }
    }
    this.dx = x1;
    this.dy = y1;
    this.dz = z1;
    if (kk !== 1) this.scaleDisc(kk);
  }

  /** The disc's velocity and bend into another clock: k per second of it. */
  private scaleDisc(k: number): void {
    this.dvx *= k;
    this.dvy *= k;
    this.dvz *= k;
    const k2 = k * k;
    this.dax *= k2;
    this.day *= k2;
    this.daz *= k2;
  }

  /**
   * The disc's velocity from this frame's move. The flight may be played faster than real time (a
   * skip held, a bots' round), so a speed limit cannot tell a jump from motion; continuity can. A
   * move that agrees with the last is flight. One no faster than the flight has gone is a bounce
   * or a kick, taken at once. Anything else is a jump (a new throw, the disc back in a hand): no
   * velocity until the next move agrees with it.
   */
  private track(step: number): void {
    const rx = (this.dx - this.px) / step;
    const ry = (this.dy - this.py) / step;
    const rz = (this.dz - this.pz) / step;
    const r = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (this.velFrames > 0) {
      // Against where its bend was taking it: a hard-curving flight played fast turns a lot in a frame.
      const ex = rx - this.dvx - this.dax * step;
      const ey = ry - this.dvy - this.day * step;
      const ez = rz - this.dvz - this.daz * step;
      const v = Math.sqrt(this.dvx * this.dvx + this.dvy * this.dvy + this.dvz * this.dvz);
      const tol = 0.3 * Math.max(r, v) + 2;
      if (ex * ex + ey * ey + ez * ez <= tol * tol) {
        // Smoothing per step of the hole's clock, so a fast-forwarded flight is not read late.
        const pk = this.paceSet;
        const k = 1 - Math.pow(0.4, pk);
        const ox = this.dvx;
        const oy = this.dvy;
        const oz = this.dvz;
        this.dvx = rx - ex * (1 - k);
        this.dvy = ry - ey * (1 - k);
        this.dvz = rz - ez * (1 - k);
        this.velFrames++;
        this.velT += step * pk;
        // The first moments of a new flight are the velocity settling, not the path bending.
        if (this.velT > BEND_T) {
          // A disc's turn grows with the square of its speed as seen, so a fast-forwarded one may bend harder.
          const lim = 40 * this.bendScale();
          const ka = 1 - Math.pow(0.7, pk);
          this.dax += (clamp((this.dvx - ox) / step, -lim, lim) - this.dax) * ka;
          this.daz += (clamp((this.dvz - oz) / step, -lim, lim) - this.daz) * ka;
          this.day += (clamp((this.dvy - oy) / step, -lim, lim) - this.day) * ka;
        }
        return;
      }
      if (r <= 1.25 * Math.max(v, V_MAX * this.paceSet) + 2) {
        this.dvx = rx;
        this.dvy = ry;
        this.dvz = rz;
        this.dax = this.daz = this.day = 0;
        this.velFrames = 3;
        this.velT = SETTLE_T;
        return;
      }
    } else if (this.candOn) {
      const ex = rx - this.cvx;
      const ey = ry - this.cvy;
      const ez = rz - this.cvz;
      const tol = 0.3 * Math.max(r, Math.sqrt(this.cvx * this.cvx + this.cvy * this.cvy + this.cvz * this.cvz)) + 2;
      if (ex * ex + ey * ey + ez * ez <= tol * tol) {
        this.dvx = rx;
        this.dvy = ry;
        this.dvz = rz;
        this.dax = this.daz = this.day = 0;
        this.velFrames = 3;
        this.velT = SETTLE_T;
        this.candOn = false;
        return;
      }
    }
    this.dvx = this.dvy = this.dvz = 0;
    this.dax = this.daz = this.day = 0;
    this.velFrames = 0;
    this.velT = 0;
    this.candOn = true;
    this.cvx = rx;
    this.cvy = ry;
    this.cvz = rz;
  }

  /** 1 up to 30 m/s as seen, then the square of the excess: how much harder a faster disc's path may bend. */
  private bendScale(): number {
    const v2 = this.dvx * this.dvx + this.dvy * this.dvy + this.dvz * this.dvz;
    return v2 > 900 ? v2 / 900 : 1;
  }

  /* ───────────────────────────── Threats ───────────────────────────── */

  /**
   * The last guarantee that a disc never touches an animal: anything the disc is about to pass
   * through is nudged off its line this frame. Reactions start a second or more earlier, so this
   * rarely moves an animal more than a few centimeters (a disc kicked off a tree straight at one
   * from a few meters away is the exception: nothing can get clear in that time).
   */
  private keepClear(step: number): void {
    const list = this.animals;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.hidden) continue;
      // A deer is big and must never be near a disc: its margin covers its whole body and more.
      const clear = a.kind.wary ? 2.3 + a.rch : 0.62 + 0.25 * a.rch;
      if (a.kind.wary) this.easeClear(a, clear, step);
      let rx = a.x - this.dx;
      const ry = a.y - this.dy;
      let rz = a.z - this.dz;
      const d2 = rx * rx + ry * ry + rz * rz;
      if (d2 >= clear * clear) continue;
      let h = Math.sqrt(rx * rx + rz * rz);
      if (h < 0.05) {
        rx = a.ex;
        rz = a.ez;
        h = 1;
      }
      // Sideways only: far enough that even straight below the disc it is clear.
      const need = Math.sqrt(Math.max(0, clear * clear - ry * ry)) - Math.sqrt(Math.max(0, d2 - ry * ry)) + 0.02;
      if (need <= 0) continue;
      a.x += (rx / h) * need;
      a.z += (rz / h) * need;
      // The disc first, as in the open; the one thing a wall still asks is not to be stood in.
      if (this.habitat.walled && this.onFoot(a)) this.stepOut(a, a.rch);
      this.nudges++;
      this.nudged += need;
      a.nudge += need;
      if (a.nudge > this.nudgeMax) this.nudgeMax = a.nudge;
      if (a.kind.wary && a.nudge > this.nudgeMaxWary) this.nudgeMaxWary = a.nudge;
    }
  }

  /**
   * Before the plain net, a large animal's looks ahead along the disc's line: whatever shove it
   * will need when the disc arrives is spread over the frames until then, so a disc kicked straight
   * at a deer moves it in small steps rather than one sideways pop. Only once the velocity has
   * settled: a kick's first frames would aim it anywhere.
   */
  private easeClear(a: Animal, clear: number, step: number): void {
    if (this.velFrames < 3) return;
    const vx = this.dvx;
    const vy = this.dvy;
    const vz = this.dvz;
    // The path's bend once it has settled, no more than a disc really turns.
    const sc = this.bendScale();
    const bent = this.velT > BEND_T;
    const ax = bent ? clamp(this.dax, -12 * sc, 12 * sc) : 0;
    const az = bent ? clamp(this.daz, -12 * sc, 12 * sc) : 0;
    const ay = bent ? clamp(this.day, -12 * sc, 6 * sc) : 0;
    const spd = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const fx = Math.sin(a.yaw);
    const fz = Math.cos(a.yaw);
    const ox = a.x - this.dx;
    const oz = a.z - this.dz;
    const reach = clear + spd * EASE_T + 1;
    if (ox * ox + oz * oz > reach * reach) return;
    let push = 0;
    let px = 0;
    let pz = 0;
    const dt = EASE_T / EASE_N;
    for (let i = 1; i <= EASE_N; i++) {
      // The nearest point of this stretch of the path: a fast disc covers meters between samples.
      const t0 = (i - 1) * dt;
      const t1 = i * dt;
      const x0 = this.dx + vx * t0 + 0.5 * ax * t0 * t0;
      const z0 = this.dz + vz * t0 + 0.5 * az * t0 * t0;
      const sx = vx * dt + 0.5 * ax * (t1 * t1 - t0 * t0);
      const sz = vz * dt + 0.5 * az * (t1 * t1 - t0 * t0);
      const s2 = sx * sx + sz * sz;
      const u = s2 > 1e-9 ? clamp(((a.x - x0) * sx + (a.z - z0) * sz) / s2, 0, 1) : 1;
      const t = t0 + u * dt;
      const ry = a.y - (this.dy + vy * t + 0.5 * ay * t * t);
      if (ry * ry >= clear * clear) continue;
      const rx = a.x - (x0 + sx * u);
      const rz = a.z - (z0 + sz * u);
      const h = Math.sqrt(rx * rx + rz * rz);
      const ux = h < 0.05 ? a.ex : rx / h;
      const uz = h < 0.05 ? a.ez : rz / h;
      // Sideways only, far enough that even straight below the disc it is clear; and only what
      // its own run will not cover by then: as fast as it is going that way now, or, bolting,
      // at a run once it has turned and got going.
      const across = a.spd * (fx * ux + fz * uz);
      let cover = Math.max(0, across) * t;
      if (a.react >= R_STRONG && a.kind.ground) {
        const rl = len2(a.tx - a.x, a.tz - a.z);
        if (rl > 0.5) cover = Math.max(cover, Math.min(rl, a.kind.ground.run * Math.max(0, t - 0.3)) * (((a.tx - a.x) * ux + (a.tz - a.z) * uz) / rl));
      }
      const reachY = Math.sqrt(clear * clear - ry * ry) + 0.02;
      let need = reachY - h - cover;
      let sg = 1;
      // Running for the far side of the line: help it across rather than shove it back against its run.
      const far = reachY + h + Math.min(0, across) * t;
      if (far < need) {
        need = far;
        sg = -1;
      }
      if (need <= 0) continue;
      const now = need * Math.min(1, step / Math.max(t, step));
      if (now > push) {
        push = now;
        px = ux * sg;
        pz = uz * sg;
      }
    }
    if (push <= 0) return;
    a.x += px * push;
    a.z += pz * push;
    if (this.habitat.walled && this.onFoot(a)) this.stepOut(a, a.rch);
    this.nudges++;
    this.nudged += push;
    a.nudge += push;
    if (a.nudge > this.nudgeMax) this.nudgeMax = a.nudge;
    if (a.kind.wary && a.nudge > this.nudgeMaxWary) this.nudgeMaxWary = a.nudge;
  }

  /**
   * The nearest the disc will come to (x, z) on the ground plane within `horizon` seconds, on a
   * path that keeps curving and slowing as it is now (a straight-line guess misses a disc that is
   * turning or fading into something). Sets missT, missX, missZ. Infinity with no disc in flight.
   */
  discMiss(x: number, z: number, horizon: number): number {
    if (!this.discOn) return Infinity;
    let best = Infinity;
    let qx = this.dx;
    let qz = this.dz;
    // Nearest point on each stretch between samples, so a fast-forwarded disc is not missed between them.
    for (let t = 0.08; t <= horizon + 0.08 - 1e-6; t += 0.08) {
      const px = this.dx + this.dvx * t + 0.5 * this.dax * t * t;
      const pz = this.dz + this.dvz * t + 0.5 * this.daz * t * t;
      const sx = px - qx;
      const sz = pz - qz;
      const s2 = sx * sx + sz * sz;
      const u = s2 > 1e-9 ? clamp(((x - qx) * sx + (z - qz) * sz) / s2, 0, 1) : 0;
      const cx = qx + sx * u;
      const cz = qz + sz * u;
      const d = len2(x - cx, z - cz);
      if (d < best) {
        best = d;
        this.missT = t - 0.08 * (1 - u);
        this.missX = cx;
        this.missZ = cz;
      }
      qx = px;
      qz = pz;
    }
    return best;
  }

  /**
   * How the disc bears on this animal now: sets its escape direction, look point, alarm, and
   * returns R_NONE..R_STRONG. `size` is the animal's own reach (m) for the never-touch margin.
   */
  assess(a: Animal, size: number, dt: number): number {
    const k = a.kind;
    a.calm += dt;
    a.lookT = Math.max(0, a.lookT - dt);
    a.alarm = Math.max(0, a.alarm - dt * (a.calm > 4 ? 0.12 : 0.03));
    if (a.alarm < 0.03 && a.calm > 6) a.react = R_NONE;
    this.lastEff = Infinity;
    if (!this.discOn) return R_NONE;
    const rx = a.x - this.dx;
    const ry = a.y - this.dy;
    const rz = a.z - this.dz;
    const d2 = rx * rx + ry * ry + rz * rz;
    const vx = this.dvx;
    const vy = this.dvy;
    const vz = this.dvz;
    const v2 = vx * vx + vy * vy + vz * vz;
    const reach = k.look + LOOKAHEAD * Math.sqrt(v2) + 5;
    if (d2 > reach * reach) return R_NONE;
    const d = Math.sqrt(d2);
    let tca = v2 > 1 ? (rx * vx + ry * vy + rz * vz) / v2 : 0;
    if (tca < 0) tca = 0;
    else if (tca > LOOKAHEAD) tca = LOOKAHEAD;
    const cx = rx - vx * tca;
    const cy = ry - vy * tca;
    const cz = rz - vz * tca;
    const dca = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const eff = Math.min(d, dca + tca * LEAD_M);
    this.lastEff = eff;
    let s = clamp((k.react * 1.3 - eff) / (k.react * 0.9), 0, 1);
    const spd = Math.sqrt(v2);
    s *= 0.72 + 0.28 * clamp(spd / 15, 0, 1);
    // Mostly above it and not low: a disc sailing over earns a look, not a bolt.
    const horiz = len2(cx, cz);
    if (-cy > 4 && -cy > horiz * 1.5) s *= 0.35;
    // Escape: straight away from the path's nearest point; across the path when it comes dead on.
    let ex = cx;
    let ez = cz;
    let el = len2(ex, ez);
    if (el < 0.3) {
      const hv = len2(vx, vz);
      const side = a.id % 2 === 0 ? 1 : -1;
      if (hv > 0.5) {
        ex = (-vz / hv) * side;
        ez = (vx / hv) * side;
      } else {
        ex = rx || 1;
        ez = rz;
      }
      el = len2(ex, ez) || 1;
    }
    a.ex = ex / el;
    a.ez = ez / el;
    const danger = (dca < size + 1.6 && tca < 1.1) || d < size + 1.4;
    let level = R_NONE;
    if (danger || s > 0.55) level = R_STRONG;
    else if (s > 0.22) level = R_MILD;
    else if (eff < k.look) level = R_LOOK;
    if (level >= R_LOOK) {
      a.lx = this.dx;
      a.ly = this.dy;
      a.lz = this.dz;
      a.lookT = 1.2;
    }
    if (level >= R_MILD) {
      a.calm = 0;
      a.alarm = Math.max(a.alarm, danger ? 1 : s);
      if (a.group) a.group.alarm = Math.max(a.group.alarm, a.alarm);
    }
    return danger ? R_STRONG + 1 : level;
  }

  /**
   * True inside the golfer's space (`clear` m, less where animals are tame) or in front of them on
   * the aim line, which is kept clear everywhere.
   */
  golferZone(x: number, z: number, clear: number): boolean {
    if (!this.golferOn) return false;
    const dx = x - this.gx;
    const dz = z - this.gz;
    const c = clear * this.tame;
    if (dx * dx + dz * dz < c * c) return true;
    return this.inWedge(dx, dz, this.gdx, this.gdz) || this.inWedge(dx, dz, this.gfx, this.gfz);
  }

  /** In front of the golfer along (ux, uz), inside a narrow wedge out to 45 m. */
  private inWedge(dx: number, dz: number, ux: number, uz: number): boolean {
    const along = dx * ux + dz * uz;
    if (along <= 0 || along >= 45) return false;
    const lat = Math.abs(dx * uz - dz * ux);
    return lat < 2.5 + along * 0.22;
  }

  /** Points `a`'s escape direction away from the golfer and across the aim line. */
  awayFromGolfer(a: Animal): void {
    let ex = a.x - this.gx;
    let ez = a.z - this.gz;
    // Off whichever line it is on: toward the basket, or down the fairway.
    const onFair = this.inWedge(ex, ez, this.gfx, this.gfz) && !this.inWedge(ex, ez, this.gdx, this.gdz);
    const ux = onFair ? this.gfx : this.gdx;
    const uz = onFair ? this.gfz : this.gdz;
    const along = ex * ux + ez * uz;
    if (along > 0) {
      // In front: step off the line sideways rather than further down it.
      const side = ex * uz - ez * ux >= 0 ? 1 : -1;
      ex = uz * side;
      ez = -ux * side;
    }
    const l = len2(ex, ez) || 1;
    a.ex = ex / l;
    a.ez = ez / l;
  }

  /* ───────────────────────────── Places ───────────────────────────── */

  /** How near a wall (m) an animal of kind k lives: nowhere it stands or walks to is nearer. */
  keep(k: KindDef): number {
    return k.wary ? KEEP_DEER : KEEP_FOOT;
  }

  /** On its feet inside its keep-out of a wall: somewhere it may run through, not stay. */
  inKeep(a: Animal): boolean {
    return this.habitat.walled && this.onFoot(a) && !this.habitat.clearOfWalls(a.x, a.z, this.keep(a.kind));
  }

  /** Ground an animal may go to: the flags it needs, off paving, clear of trunks, rocks, walls, golfer, and a resting disc. */
  groundOk(x: number, z: number, need: number, k: KindDef, pad: number): boolean {
    const h = this.habitat;
    const f = h.at(x, z);
    if ((f & (F_DRY | F_OPEN | F_NEAR)) !== (F_DRY | F_OPEN | F_NEAR)) return false;
    if (need && !(f & need)) return false;
    // Its keep-out of a wall, with room to spare for where it settles (a landing ends near the
    // spot, not on it), and room for its whole body whichever way it turns.
    if (h.walled && !h.clearOfWalls(x, z, Math.max(this.keep(k) + KEEP_SPARE, pad + WALL_PAD + reach(k.spec) * (k.size ?? 1)))) return false;
    if (h.paved && h.onPaving(x, z)) return false;
    if (this.golferZone(x, z, k.golferClear)) return false;
    if (this.restOn && (x - this.restX) ** 2 + (z - this.restZ) ** 2 < 2.5 * 2.5) return false;
    if (this.wet(x, z)) return false;
    return this.habitat.clearOfObstacles(x, z, pad);
  }

  /**
   * A step on foot from (a.x, a.z) to (x1, z1) that keeps off paving and out of its keep-out of a
   * wall, or at least gets no further into it. On a run only the room its body needs counts.
   * Always true on a hole with neither.
   */
  stepOk(a: Animal, x1: number, z1: number, run: boolean): boolean {
    const h = this.habitat;
    if (h.paved && h.onPaving(x1, z1) && !h.onPaving(a.x, a.z)) return false;
    if (h.walled) {
      const pad = run ? WALL_PAD + a.rch : this.keep(a.kind);
      const g = h.wallGap(x1, z1, pad);
      if (g < pad && g < h.wallGap(a.x, a.z, pad)) return false;
    }
    return true;
  }

  /**
   * The straight way from where a stands to (x, z) for a walk (keeping its keep-out of every wall)
   * or a run (keeping room for its body): never nearer a wall than that, or than it is already.
   */
  wayOk(a: Animal, x: number, z: number, run: boolean): boolean {
    return this.habitat.wayClear(a.x, a.z, x, z, run ? WALL_PAD + a.rch : this.keep(a.kind));
  }

  /** Where a perched bird's feet are moved by the wind this frame: with its tree, or not at all on a wall. */
  perchSway(p: Perch, out: { x: number; z: number }): void {
    if (p.tree) this.sway(p.tree, p.h, out);
    else out.x = out.z = 0;
  }

  /** Water at this exact point (the raster is 2 m; shorelines are finer). */
  wet(x: number, z: number): boolean {
    const l = this.world.waterLevelAt(x, z);
    return l > -Infinity && l > this.habitat.groundY(x, z) + 0.02;
  }

  /**
   * A ground spot between rMin and rMax from (cx, cz), biased along (bx, bz) when given, that `a`
   * gets to by `way`: on foot at a walk or a run (straight, by wayOk), or by air or set down there
   * (any way). Writes a.tx/ty/tz. False when nothing fits after a few tries.
   */
  pickGround(a: Animal, cx: number, cz: number, rMin: number, rMax: number, need: number, bx = 0, bz = 0, pad = 0.3, way: Way = 'walk'): boolean {
    const rng = a.rng;
    for (let i = 0; i < 18; i++) {
      let ang = rng.range(0, Math.PI * 2);
      if (bx !== 0 || bz !== 0) ang = Math.atan2(bz, bx) + rng.range(-0.9, 0.9) * (1 + i * 0.08);
      const r = rng.range(rMin, rMax);
      const x = cx + Math.cos(ang) * r;
      const z = cz + Math.sin(ang) * r;
      if (!this.groundOk(x, z, need, a.kind, pad)) continue;
      if (way !== 'air' && this.habitat.walled && !this.wayOk(a, x, z, way === 'run')) continue;
      a.tx = x;
      a.tz = z;
      a.ty = this.habitat.groundY(x, z);
      return true;
    }
    return false;
  }

  /** The way out from the wall nearest a, within its keep-out, into outX, outZ. False with none there. */
  pickOutWay(a: Animal): boolean {
    const near = this.world.wallsNear(a.x, a.z, this.keep(a.kind), this.moveWalls);
    let g = Infinity;
    for (let i = 0; i < near.length; i++) {
      const d = wallBoxDistance(near[i], a.x, a.z);
      if (d < g) {
        g = d;
        this.outOf(near[i], a.x, a.z);
        this.outX = this.wnx;
        this.outZ = this.wnz;
      }
    }
    return g < Infinity;
  }

  /** A spot clear of a's keep-out to run on to, away from the wall it is by. Writes a.tx/ty/tz. */
  pickOut(a: Animal): boolean {
    if (!this.pickOutWay(a)) return false;
    const r = this.keep(a.kind);
    return this.pickGround(a, a.x, a.z, r * 0.5, r * 3, 0, this.outX, this.outZ, 0.3, 'run') || this.pickGround(a, a.x, a.z, r * 0.5, r * 5, 0, 0, 0, 0.3, 'run');
  }

  /**
   * The last resort when no spot it would choose will do (the only open side is the golfer's, say):
   * the nearest spot clear of a's keep-out that a straight run from where it stands reaches, at
   * least rMin away and turned as little as it can from (bx, bz) when given. Every way is swept, so
   * only walls closing it in all round leave nothing. Its way keeps `m` m off every wall (or comes no
   * nearer than it is), over dry ground, onto paving only from paving, and by `ok` when given. The
   * golfer's ground and the green count against a spot, not out. Writes a.tx/ty/tz.
   */
  runClear(a: Animal, rMin: number, bx: number, bz: number, m: number, ok: ((sim: WildlifeSim, x: number, z: number) => boolean) | null): boolean {
    const h = this.habitat;
    const clear = this.keep(a.kind) + RUN_SPARE;
    const pave = h.paved && !h.onPaving(a.x, a.z);
    const bl = len2(bx, bz);
    let best = Infinity;
    let tx = 0;
    let tz = 0;
    for (let i = 0; i < RUN_DIRS; i++) {
      const ang = (i / RUN_DIRS) * Math.PI * 2;
      const ux = Math.cos(ang);
      const uz = Math.sin(ang);
      const turn = bl > 0 ? (1 - (ux * bx + uz * bz) / bl) * RUN_TURN : 0;
      for (let r = RUN_STEP; r <= RUN_FAR && r + turn < best; r += RUN_STEP) {
        const x = a.x + ux * r;
        const z = a.z + uz * r;
        if (!(h.at(x, z) & F_DRY) || this.wet(x, z) || (pave && h.onPaving(x, z)) || (ok !== null && !ok(this, x, z))) break;
        if (r < rMin || !h.clearOfWalls(x, z, clear)) continue;
        if (!h.wayClear(a.x, a.z, x, z, m)) break;
        const s = r + turn + (this.golferZone(x, z, a.kind.golferClear) ? 25 : 0) + ((h.at(x, z) & (F_OPEN | F_NEAR)) !== (F_OPEN | F_NEAR) ? 10 : 0);
        if (s < best) {
          best = s;
          tx = x;
          tz = z;
        }
        break;
      }
    }
    if (best === Infinity) return false;
    a.tx = tx;
    a.tz = tz;
    a.ty = h.groundY(tx, tz);
    return true;
  }

  /** A spot on water (any, or the sea) between rMin and rMax away. */
  pickWater(a: Animal, cx: number, cz: number, rMin: number, rMax: number, sea: boolean, bx = 0, bz = 0): boolean {
    const rng = a.rng;
    const need = sea ? F_SEA : F_WATER;
    for (let i = 0; i < 18; i++) {
      let ang = rng.range(0, Math.PI * 2);
      if (bx !== 0 || bz !== 0) ang = Math.atan2(bz, bx) + rng.range(-1, 1);
      const r = rng.range(rMin, rMax);
      const x = cx + Math.cos(ang) * r;
      const z = cz + Math.sin(ang) * r;
      const f = this.habitat.at(x, z);
      // Open sea need not be near the fairway; a pond or creek must be in sight of it.
      if (!(f & need) || (!sea && !(f & F_NEAR))) continue;
      // Not right at the bank: a body length of water all round.
      if (!(this.habitat.at(x + 1.5, z) & F_WATER) || !(this.habitat.at(x - 1.5, z) & F_WATER) || !(this.habitat.at(x, z + 1.5) & F_WATER) || !(this.habitat.at(x, z - 1.5) & F_WATER)) continue;
      if (this.golferZone(x, z, a.kind.golferClear)) continue;
      const lvl = this.world.waterLevelAt(x, z);
      if (!(lvl > -Infinity)) continue;
      a.tx = x;
      a.tz = z;
      a.ty = lvl;
      return true;
    }
    return false;
  }

  /**
   * A perch between rMin and rMax from (cx, cz), of the allowed kinds (`tops` takes in walls too),
   * preferring the direction (bx, bz) when given. Never at the tee, the basket, or the golfer.
   */
  pickPerch(a: Animal, cx: number, cz: number, rMin: number, rMax: number, tops: boolean, crowns: boolean, shrubs: boolean, bx = 0, bz = 0, maxH = 60): Perch | null {
    const list = this.habitat.perches;
    if (list.length === 0) return null;
    const rng = a.rng;
    let best: Perch | null = null;
    let bestScore = -Infinity;
    const b = this.world.basket;
    for (let i = 0; i < 40; i++) {
      const p = list[rng.int(list.length)];
      // A wall, a post, or a standing stone is a top: where a crow or a raven sits, not a songbird.
      if (p.kind === 'top' || p.kind === 'wall' ? !tops : p.kind === 'crown' ? !crowns : !shrubs) continue;
      const dx = p.x - cx;
      const dz = p.z - cz;
      const d = len2(dx, dz);
      if (d < rMin || d > rMax) continue;
      if (p.h > maxH) continue;
      if (this.golferZone(p.x, p.z, a.kind.golferClear)) continue;
      if (len2(p.x - b.x, p.z - b.z) < this.world.greenRadius + 3) continue;
      if (!(this.habitat.at(p.x, p.z) & F_OPEN) && p.kind === 'shrub') continue;
      if (this.perchTaken(p, a)) continue;
      const dir = bx !== 0 || bz !== 0 ? (dx * bx + dz * bz) / (d || 1) : 0;
      const score = dir * 2 + rng.next();
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    return best;
  }

  private perchTaken(p: Perch, self: Animal): boolean {
    for (let i = 0; i < this.animals.length; i++) {
      const o = this.animals[i];
      if (o !== self && o.perch === p) return true;
    }
    return false;
  }

  /** Nearest climbable trunk to (x, z) within r, preferring trees away from (bx, bz). */
  nearestClimb(x: number, z: number, r: number, bx = 0, bz = 0): TreeInstance | null {
    let best: TreeInstance | null = null;
    let bestD = Infinity;
    const list = this.habitat.climbs;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const dx = t.x - x;
      const dz = t.z - z;
      const d = len2(dx, dz);
      if (d > r) continue;
      // A trunk on the threat's side of the animal counts as farther away.
      const toward = bx !== 0 || bz !== 0 ? Math.max(0, -(dx * bx + dz * bz) / (d || 1)) : 0;
      const score = d * (1 + toward * 1.5);
      // Not one across a wall, or by one: the run there would end at the wall.
      if (score < bestD && !(this.habitat.walled && !this.habitat.wayClear(x, z, t.x, t.z, 0.6))) {
        bestD = score;
        best = t;
      }
    }
    return best;
  }

  /* ───────────────────────────── Motion ───────────────────────────── */

  /**
   * Sway of a tree at height h above its base, as the tree shader moves it (props/treeMaterials):
   * a perched bird or a squirrel on a trunk moves with the wood under it.
   */
  sway(t: TreeInstance, h: number, out: { x: number; z: number }): void {
    const H = Math.max(t.height, 0.5);
    const hh = clamp(h / H, 0, 1.3);
    const ph = t.x * 0.173 + t.z * 0.131;
    const rate = 1 / Math.sqrt(H * 0.12 + 0.5);
    const s = Math.min(2.5, this.windSpeed / 10);
    const g = clamp(this.gust, 0, 1);
    const tt = this.time;
    const rock = 0.55 + 0.3 * Math.sin(tt * 1.3 * rate + ph) + g * 0.35 * Math.sin(tt * 0.47 * rate + ph * 2.3) * Math.sin(tt * 2.1 * rate + ph);
    const wx = Math.sin(this.windHeading);
    const wz = -Math.cos(this.windHeading);
    const lean = 0.016 * H * hh * hh * s * rock;
    const side = 0.004 * H * hh * hh * s * Math.sin(tt * 1.7 * rate + ph * 1.3);
    out.x = wx * lean - wz * side;
    out.z = wz * lean + wx * side;
  }

  /**
   * One step of flight toward a point: limited turn rate with a bank into the turn, a climb or
   * sink toward the target height, and drift with the wind. `speed` is airspeed.
   */
  flyToward(a: Animal, tx: number, ty: number, tz: number, speed: number, dt: number, maxBank = 0.9): void {
    const k = a.kind.fly!;
    const dx = tx - a.x;
    const dz = tz - a.z;
    const want = Math.atan2(dx, dz);
    const before = a.yaw;
    turnToward(a, want, k.turn * (a.spd < speed * 0.6 ? 1.6 : 1), dt);
    const rate = wrap(a.yaw - before) / dt;
    a.spd += clamp(speed - a.spd, -4 * dt, 3 * dt);
    const bank = clamp(-Math.atan((a.spd * rate) / 9.81), -maxBank, maxBank);
    // Big birds roll slowly into a bank; a quick roll on a pelican or a gull looks like a wobble.
    a.roll += (bank - a.roll) * (1 - Math.exp(-(a.rch > 0.5 ? 1.4 : 3) * dt));
    const dh = len2(dx, dz);
    let vyWant = clamp((ty - a.y) * (dh < 8 ? 1.2 : 0.5), -Math.max(2, k.climb * 1.6), k.climb);
    // Up and over a wall ahead, starting about a second out.
    if (this.habitat.walled && this.wallAhead(a.x, a.z, Math.sin(a.yaw), Math.cos(a.yaw), 2 + a.spd) + 0.3 * a.s > a.y) {
      vyWant = Math.max(vyWant, k.climb * 1.5);
    }
    a.vy += (vyWant - a.vy) * (1 - Math.exp(-2.5 * dt));
    const floor0 = this.airFloor(a.x, a.z);
    const wf = a.y - floor0 > 3 ? 0.55 : 0.25;
    const x0 = a.x;
    const y0 = a.y;
    const z0 = a.z;
    a.x += (Math.sin(a.yaw) * a.spd + this.windX * wf + a.dvx) * dt;
    a.z += (Math.cos(a.yaw) * a.spd + this.windZ * wf + a.dvz) * dt;
    a.y += a.vy * dt;
    a.dvx *= Math.exp(-1.5 * dt);
    a.dvz *= Math.exp(-1.5 * dt);
    a.pitch += (clamp(-Math.atan2(a.vy, Math.max(2, a.spd)) * 0.7, -0.6, 0.6) - a.pitch) * (1 - Math.exp(-4 * dt));
    // Never through the ground or the water.
    const floor = this.airFloor(a.x, a.z) + 0.4 * a.s;
    if (a.y < floor) {
      a.y = floor;
      if (a.vy < 0) a.vy = 0;
    }
    this.wallStop(a, x0, y0, z0);
  }

  /**
   * The floor under a bird in the air. Past the hole on a coast it is the sea's level, or the top of
   * any land in the band along the shore: the world's own height and water tests are costly out
   * there (noise, a long polygon), and a line of pelicans spends half its time there.
   */
  airFloor(x: number, z: number): number {
    const h = this.habitat;
    if (h.coast && !h.inside(x, z)) return h.coast.level + h.coastTop(h.coastAlong(x, z));
    return this.floorAt(x, z);
  }

  /** Ground or water, whichever is higher. Walls are kept out of by wallStop and wallAhead instead. */
  floorAt(x: number, z: number): number {
    const g = this.habitat.groundY(x, z);
    const w = this.world.waterLevelAt(x, z);
    return w > g ? w : g;
  }

  /** The highest wall top within 0.3 m of the line `look` m from (x, z) along (hx, hz), or -Infinity. */
  wallAhead(x: number, z: number, hx: number, hz: number, look: number): number {
    const list = this.habitat.wallsAlong(x, z, x + hx * look, z + hz * look, 0.3, this.airWalls);
    let top = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.y + b.top > top) top = b.y + b.top;
    }
    return top;
  }

  /**
   * A bird in the air never passes into a wall. After a step from (x0, y0, z0): flying at the side
   * of one, it stays where it was (to climb on, as wallAhead tells it); come down onto one from
   * above, it rests on the top; under a lintel, it keeps under.
   */
  wallStop(a: Animal, x0: number, y0: number, z0: number): void {
    if (!this.habitat.walled) return;
    const r = 0.5 * a.rch;
    // Across one within the step: a railing is thinner than a small bird's step at a low frame rate.
    const mx = a.x - x0;
    const mz = a.z - z0;
    if (mx * mx + mz * mz > 1e-12) {
      const list = this.habitat.wallsAlong(x0, z0, a.x, a.z, 0, this.moveWalls);
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        // Into one or out of one is for the tests below.
        if (wallBoxDistance(b, x0, z0) <= 0 || wallBoxDistance(b, a.x, a.z) <= 0 || !wallSpan(b, x0, z0, mx, mz, 0)) continue;
        const ya = y0 + (a.y - y0) * span.t0;
        const yb = y0 + (a.y - y0) * span.t1;
        if ((ya < yb ? ya : yb) >= b.y + b.top || (ya > yb ? ya : yb) + r < wallFloor(b)) continue;
        a.x = x0;
        a.z = z0;
        a.spd = Math.min(a.spd, 1);
        a.dvx = a.dvz = 0;
        break;
      }
    }
    let near = this.world.wallsNear(a.x, a.z, r, this.airWalls);
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      if (a.y >= b.y + b.top || a.y + r < wallFloor(b)) continue;
      // Beside it: no nearer. Moving off is always allowed.
      const d0 = wallBoxDistance(b, x0, z0);
      if (d0 > 0 && wallBoxDistance(b, a.x, a.z) < d0) {
        a.x = x0;
        a.z = z0;
        a.spd = Math.min(a.spd, 1);
        a.dvx = a.dvz = 0;
        near = this.world.wallsNear(a.x, a.z, 0, this.airWalls);
        break;
      }
    }
    // Over one: above its top, or under a lintel.
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      const top = b.y + b.top;
      const bot = wallFloor(b);
      if (a.y >= top || a.y + r < bot || wallBoxDistance(b, a.x, a.z) > 0) continue;
      if (y0 + r < bot + 0.01) {
        a.y = bot - r;
        if (a.vy > 0) a.vy = 0;
      } else {
        a.y = top;
        if (a.vy < 0) a.vy = 0;
      }
    }
  }

  /* ───────────────────────────── Walls ───────────────────────────── */

  /*
   * One rule for every animal and every way it moves (a walk, a run, a hop, a group's spacing step,
   * a landing, the disc's nudge): no move ends with the body in a wall or passes through one below
   * its top. A move that would is cut short at the wall and carries on along it. Brains keep well
   * clear of walls on their own (no animal lives within its keep-out of one); this is the floor
   * under all of them.
   */

  /** On its feet on the ground: not flying, perched, on a trunk, or afloat. */
  private onFoot(a: Animal): boolean {
    return !a.air && !a.perch && !a.basis && !(a.lvl > -Infinity);
  }

  /** Box b stands in a's way at its height: all of it for an animal on its feet, short of a lintel overhead. */
  private inTheWay(a: Animal, b: WallBox): boolean {
    if (a.y + 0.5 * a.rch <= wallFloor(b)) return false;
    return this.onFoot(a) || a.y < b.y + b.top;
  }

  private markFrom(): void {
    const list = this.animals;
    const f = this.from;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const j = i * 3;
      if (a.hidden || (a.perch && !a.air) || a.basis || a.lvl > -Infinity) {
        f[j] = NaN;
        continue;
      }
      f[j] = a.x;
      f[j + 1] = a.y;
      f[j + 2] = a.z;
    }
  }

  /** The rule applied to what the brains did this step. */
  private guardWalls(): void {
    const list = this.animals;
    const f = this.from;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.hidden || (a.perch && !a.air) || a.basis || a.lvl > -Infinity) continue;
      const j = i * 3;
      const known = f[j] === f[j];
      if (a.air) {
        if (known) this.wallStop(a, f[j], f[j + 1], f[j + 2]);
        else this.wallStop(a, a.x, a.y, a.z);
        continue;
      }
      if (known) this.slide(a, f[j], f[j + 2], a.rch);
      this.stepOut(a, a.rch);
    }
  }

  /**
   * The move from (x0, z0) to (a.x, a.z) stops `m` m short of a wall in the way and carries on
   * along it (see firstHit for one it is already too near). True when a wall cut it;
   * the way out of that wall is then in wnx, wnz.
   */
  private slide(a: Animal, x0: number, z0: number, m: number): boolean {
    let px = x0;
    let pz = z0;
    let dx = a.x - x0;
    let dz = a.z - z0;
    let cut = false;
    let hx = 0;
    let hz = 0;
    for (let it = 0; it < 3; it++) {
      const l = len2(dx, dz);
      if (l < 1e-9) break;
      const hitT = this.firstHit(a, px, pz, dx, dz, m);
      const hit = this.hitBox;
      if (!hit) break;
      cut = true;
      const t = Math.max(0, hitT - 1e-3 / l);
      px += dx * t;
      pz += dz * t;
      this.outOf(hit, px, pz);
      hx = this.wnx;
      hz = this.wnz;
      dx *= 1 - t;
      dz *= 1 - t;
      const into = dx * hx + dz * hz;
      if (into < 0) {
        dx -= into * hx;
        dz -= into * hz;
      }
      if (it === 2) dx = dz = 0;
    }
    if (!cut) return false;
    a.x = px + dx;
    a.z = pz + dz;
    this.wnx = hx;
    this.wnz = hz;
    this.wallCuts++;
    return true;
  }

  /**
   * The share of the move from (px, pz) along (dx, dz) at which it first comes within `m` m of a wall
   * in a's way, or 2 when it never does; the wall in hitBox. A move off or along one it is already
   * nearer than `m` is free, so long as it comes no nearer: past a corner, along can swing in.
   */
  private firstHit(a: Animal, px: number, pz: number, dx: number, dz: number, m: number): number {
    const l = len2(dx, dz);
    const list = this.world.wallsNear(px + dx * 0.5, pz + dz * 0.5, l * 0.5 + m, this.moveWalls);
    let hitT = 2;
    this.hitBox = null;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!this.inTheWay(a, b) || !wallSpan(b, px, pz, dx, dz, m)) continue;
      let t = span.t0;
      if (t <= 0) {
        this.outOf(b, px, pz);
        if (dx * this.wnx + dz * this.wnz >= 0) {
          // Already this near (in the box's own square measure, as wallSpan pads): no nearer.
          const sx = Math.sin(b.heading);
          const sz = -Math.cos(b.heading);
          const ox = px - b.x;
          const oz = pz - b.z;
          const q = Math.max(Math.abs(ox * sx + oz * sz) - b.halfLength, Math.abs(-ox * sz + oz * sx) - b.halfThickness);
          if (q <= 1e-4 || !wallSpan(b, px, pz, dx, dz, q - 1e-4) || span.t0 <= 0) continue;
          t = span.t0;
        } else t = 0;
      }
      if (t < hitT) {
        hitT = t;
        this.hitBox = b;
      }
    }
    return hitT;
  }

  /** The way out of box b's footprint at (x, z), on the ground plane, into wnx, wnz. */
  private outOf(b: WallBox, x: number, z: number): void {
    const sx = Math.sin(b.heading);
    const sz = -Math.cos(b.heading);
    const ox = x - b.x;
    const oz = z - b.z;
    const al = ox * sx + oz * sz;
    const ac = -ox * sz + oz * sx;
    const qa = Math.abs(al) - b.halfLength;
    const qc = Math.abs(ac) - b.halfThickness;
    // The face of the box widened square, as wallSpan widens it: off a corner the rounded way out
    // would leave a slide still cutting into the square.
    let la = 0;
    let lc = 0;
    if (qc > qa) lc = ac < 0 ? -1 : 1;
    else la = al < 0 ? -1 : 1;
    // Along the run is (sx, sz), across it (-sz, sx).
    this.wnx = la * sx - lc * sz;
    this.wnz = la * sz + lc * sx;
  }

  /**
   * The backstop: an animal on its feet found with its body in a wall (whatever put it there) steps
   * out at once, to the nearer side that is clear of every wall.
   */
  private stepOut(a: Animal, m: number): void {
    for (let it = 0; it < 3; it++) {
      const list = this.world.wallsNear(a.x, a.z, m - 1e-3, this.moveWalls);
      let worst: WallBox | null = null;
      let gap = m - 1e-3;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (!this.inTheWay(a, b)) continue;
        const g = wallBoxDistance(b, a.x, a.z);
        if (g < gap) {
          gap = g;
          worst = b;
        }
      }
      if (!worst) return;
      this.wallOuts++;
      // Out across the wall either way, or past either end: the nearest spot clear of every wall.
      const b = worst;
      const sx = Math.sin(b.heading);
      const sz = -Math.cos(b.heading);
      const ox = a.x - b.x;
      const oz = a.z - b.z;
      const al = ox * sx + oz * sz;
      const ac = -ox * sz + oz * sx;
      const pad = m + 0.01;
      let bestS = Infinity;
      let bestX = 0;
      let bestZ = 0;
      let anyS = Infinity;
      let anyX = 0;
      let anyZ = 0;
      for (let k = 0; k < 4; k++) {
        const across = k < 2;
        const sg = k % 2 === 0 ? 1 : -1;
        const c = across ? ac : al;
        const s = (across ? b.halfThickness : b.halfLength) + pad - sg * c;
        if (!(s > 0)) continue;
        const ux = across ? -sz * sg : sx * sg;
        const uz = across ? sx * sg : sz * sg;
        const x = a.x + ux * s;
        const z = a.z + uz * s;
        if (s < anyS) {
          anyS = s;
          anyX = x;
          anyZ = z;
        }
        if (s < bestS && this.clearAt(a, x, z, m)) {
          bestS = s;
          bestX = x;
          bestZ = z;
        }
      }
      if (bestS < Infinity) {
        a.x = bestX;
        a.z = bestZ;
        return;
      }
      a.x = anyX;
      a.z = anyZ;
    }
  }

  /** No wall in a's way within `m` m of (x, z). */
  private clearAt(a: Animal, x: number, z: number, m: number): boolean {
    const list = this.world.wallsNear(x, z, m, this.moveWalls);
    for (let i = 0; i < list.length; i++) if (this.inTheWay(a, list[i])) return false;
    return true;
  }

  /**
   * Wingbeat for one frame of flight in the kind's style. `effort` 0..1 scales the stroke (a climb
   * or takeoff beats hard, a level glide not at all). Writes flap, fold, tip flex, legs, and tail.
   */
  wings(a: Animal, effort: number, dt: number, glideFold = 0.12): void {
    const P = this.poses;
    const o = a.o;
    const k = a.kind.fly!;
    let beating = a.flapping;
    a.spell -= dt;
    if (k.style === 'flap' || k.style === 'whirr') {
      beating = effort > 0.15 || a.vy > -0.6;
      if (k.style === 'whirr' && a.vy < -1.2 && effort < 0.3) beating = false;
    } else if (k.style === 'bound') {
      // Finches and thrushes: a burst of beats, then a moment with the wings shut.
      if (a.spell <= 0) {
        a.flapping = !a.flapping;
        a.spell = a.flapping ? a.rng.range(0.25, 0.45) : a.rng.range(0.1, 0.2);
      }
      beating = a.flapping || effort > 0.8;
    } else if (k.style === 'flapGlide' || k.style === 'glide') {
      if (a.spell <= 0) {
        a.flapping = !a.flapping;
        const glidey = k.style === 'glide';
        a.spell = a.flapping ? a.rng.range(glidey ? 0.8 : 2, glidey ? 1.8 : 4) : a.rng.range(glidey ? 4 : 2.5, glidey ? 12 : 7);
      }
      beating = a.flapping || effort > 0.6;
    }
    const hz = k.flapHz * (0.9 + 0.35 * effort);
    if (beating) {
      a.ph += Math.PI * 2 * hz * dt;
      const amp = k.flapAmp * (0.55 + 0.45 * clamp(effort + 0.4, 0, 1));
      // A quick downstroke and a slower recovery.
      const s = Math.sin(a.ph);
      const flap = amp * (s + 0.22 * Math.sin(2 * a.ph)) + amp * 0.18;
      P[o + B_FLAP] = flap;
      ease(P, o + B_FOLD, 0.02, 10, dt);
      P[o + B_TIP] = -0.45 * amp * Math.cos(a.ph);
    } else if (k.style === 'bound') {
      ease(P, o + B_FLAP, 0, 14, dt);
      ease(P, o + B_FOLD, 0.85, 14, dt);
      ease(P, o + B_TIP, 0, 10, dt);
    } else {
      // Gliding: wings held out with a slight dihedral; let the phase run so a new spell starts mid-stroke smoothly.
      a.ph += Math.PI * 2 * hz * dt * 0.2;
      ease(P, o + B_FLAP, 0.06 + 0.03 * Math.sin(this.time * 0.9 + a.id), 4, dt);
      ease(P, o + B_FOLD, glideFold, 3, dt);
      ease(P, o + B_TIP, -0.06, 3, dt);
    }
    ease(P, o + B_TUCK, 1, 6, dt);
    ease(P, o + B_LEGP, 0, 6, dt);
    ease(P, o + B_TAIL, clamp(-a.pitch * 0.5, -0.3, 0.3), 4, dt);
    ease(P, o + B_STEPA, 0, 8, dt);
  }

  /** Queues a sound (dropped if the queue is full or one just played). */
  emit(id: string | undefined, x: number, y: number, z: number, intensity: number): void {
    if (!id) return;
    if (this.time - this.lastSoundT < 0.15) return;
    if (this.qLen >= this.queue.length) return;
    this.lastSoundT = this.time;
    const e = this.queue[(this.qHead + this.qLen) % this.queue.length];
    e.id = id;
    e.x = x;
    e.y = y;
    e.z = z;
    e.intensity = intensity;
    this.qLen++;
  }

  /** Takes queued sounds, oldest first. Returns how many were handed to `cb`. */
  drain(cb: (s: WildlifeSound) => void): number {
    let n = 0;
    while (this.qLen > 0) {
      const e = this.queue[this.qHead];
      this.qHead = (this.qHead + 1) % this.queue.length;
      this.qLen--;
      cb(e);
      n++;
    }
    return n;
  }

  /** Sets a.hw, the head yaw wanted: toward the look point, else `idle`. */
  aimHead(a: Animal, idle: number): void {
    if (a.lookT > 0) {
      const want = wrap(Math.atan2(a.lx - a.x, a.lz - a.z) - a.yaw);
      a.hw = want < -1.5 ? -1.5 : want > 1.5 ? 1.5 : want;
    } else a.hw = idle;
  }

  /**
   * Ground height under the animal and the slope along its heading, into a.gy0 and a.gsl.
   * Cached until it moves a centimeter or turns, so a still animal costs nothing.
   */
  ground(a: Animal, reach: number): void {
    if (Math.abs(a.x - a.gx0) + Math.abs(a.z - a.gz0) < 0.01 && Math.abs(a.yaw - a.gyaw0) < 0.05) return;
    a.gx0 = a.x;
    a.gz0 = a.z;
    a.gyaw0 = a.yaw;
    const h = this.habitat;
    const fx = Math.sin(a.yaw) * reach;
    const fz = Math.cos(a.yaw) * reach;
    a.gy0 = h.groundY(a.x, a.z);
    a.gsl = (h.groundY(a.x + fx, a.z + fz) - h.groundY(a.x - fx, a.z - fz)) / (2 * reach);
  }
}
