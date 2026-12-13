/**
 * The wildlife of one hole as plain numbers: who is where, doing what, and how scared. Node-safe
 * (no WebGL), deterministic for a hole and seed, and allocation-free per frame. The renderer
 * (view.ts) only reads positions and pose slots from here.
 *
 * The disc is known only as a position per frame (HoleView.setDisc). Its velocity is measured
 * from frame to frame and its path extrapolated about a second and a half ahead, so an animal
 * starts to move well before the disc arrives and is never touched by it.
 */
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { GraphicsQuality, HoleWorld, TreeInstance, Vec3, WindState } from '../../core/types';
import {
  clamp, ease, len2, POSE, R_LOOK, R_MILD, R_NONE, R_STRONG, turnToward, wrap, B_FLAP, B_FOLD, B_TIP, B_TUCK, B_LEGP, B_TAIL, B_STEPA,
  type Animal, type Group,
} from './animal';
import { F_DRY, F_NEAR, F_OPEN, F_SEA, F_WATER, Habitat, type Perch } from './habitat';
import type { KindDef } from './kinds';

/** How far ahead the disc's path is projected (s). */
const LOOKAHEAD = 1.6;
/** Each second before the closest approach counts as this many meters of extra distance. */
const LEAD_M = 4.5;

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
  private hasPrev = false;
  private px = 0;
  private py = 0;
  private pz = 0;
  /** A disc lying on the ground: animals keep a step away from it. */
  restOn = false;
  restX = 0;
  restZ = 0;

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
  /** How often, and how far in all, the never-touch net had to move an animal (for tests and debug). */
  nudges = 0;
  nudged = 0;
  nudgeMax = 0;

  private readonly queue: WildlifeSound[] = [];
  private qHead = 0;
  private qLen = 0;
  private lastSoundT = -99;

  constructor(world: HoleWorld, opts: SimOptions) {
    this.world = world;
    this.quality = opts.quality;
    this.rng = createRng(hashSeed('wildlife', world.courseId, world.number, opts.seed ?? 0));
    this.habitat = new Habitat(world);
    for (let i = 0; i < 16; i++) this.queue.push({ id: '', x: 0, y: 0, z: 0, intensity: 0 });
  }

  /** Called once by spawn after every animal is added. */
  allocate(): void {
    this.poses = new Float32Array(this.animals.length * POSE);
  }

  setDisc(p: Vec3 | null): void {
    if (!p) {
      if (this.discOn) {
        this.restOn = true;
        this.restX = this.dx;
        this.restZ = this.dz;
      }
      this.discOn = false;
      this.hasPrev = false;
      this.dvx = this.dvy = this.dvz = 0;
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

  update(dt: number, wind: WindState): void {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.1);
    this.time += step;
    this.windHeading = wind.heading;
    this.windSpeed = wind.speed;
    this.gust = wind.gust;
    this.windX = Math.sin(wind.heading) * wind.speed;
    this.windZ = -Math.cos(wind.heading) * wind.speed;
    if (this.discOn) {
      if (this.hasPrev) {
        const jx = this.dx - this.px;
        const jy = this.dy - this.py;
        const jz = this.dz - this.pz;
        // A jump of more than 60 m is a new throw, not motion.
        if (jx * jx + jy * jy + jz * jz < 3600) {
          const k = 0.6;
          this.dvx += (jx / step - this.dvx) * k;
          this.dvy += (jy / step - this.dvy) * k;
          this.dvz += (jz / step - this.dvz) * k;
        } else {
          this.dvx = this.dvy = this.dvz = 0;
        }
      }
      this.hasPrev = true;
      this.px = this.dx;
      this.py = this.dy;
      this.pz = this.dz;
    }
    const list = this.animals;
    this.frame++;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      this.brains[i](this, a, step);
    }
    if (this.discOn) this.keepClear();
    for (let i = 0; i < this.groups.length; i++) {
      const g = this.groups[i];
      g.alarm = Math.max(0, g.alarm - step * 0.05);
      if (g.alarm < 0.02) g.sounded = false;
    }
  }

  /* ───────────────────────────── Threats ───────────────────────────── */

  /**
   * The last guarantee that a disc never touches an animal: anything the disc is about to pass
   * through is nudged off its line this frame. Reactions start a second or more earlier, so this
   * only ever moves an animal a few centimeters.
   */
  private keepClear(): void {
    const list = this.animals;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.hidden) continue;
      const clear = 0.62 + 0.25 * a.rch;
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
      this.nudges++;
      this.nudged += need;
      if (need > this.nudgeMax) this.nudgeMax = need;
    }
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

  /** True inside the golfer's space or in front of them on the aim line. Sets the escape direction. */
  golferZone(x: number, z: number, clear: number): boolean {
    if (!this.golferOn) return false;
    const dx = x - this.gx;
    const dz = z - this.gz;
    if (dx * dx + dz * dz < clear * clear) return true;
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

  /** Ground an animal may go to: the flags it needs, clear of trunks, rocks, golfer, and a resting disc. */
  groundOk(x: number, z: number, need: number, k: KindDef, pad: number): boolean {
    const f = this.habitat.at(x, z);
    if ((f & (F_DRY | F_OPEN | F_NEAR)) !== (F_DRY | F_OPEN | F_NEAR)) return false;
    if (need && !(f & need)) return false;
    if (this.golferZone(x, z, k.golferClear)) return false;
    if (this.restOn && (x - this.restX) ** 2 + (z - this.restZ) ** 2 < 2.5 * 2.5) return false;
    if (this.wet(x, z)) return false;
    return this.habitat.clearOfObstacles(x, z, pad);
  }

  /** Water at this exact point (the raster is 2 m; shorelines are finer). */
  wet(x: number, z: number): boolean {
    const l = this.world.waterLevelAt(x, z);
    return l > -Infinity && l > this.habitat.groundY(x, z) + 0.02;
  }

  /**
   * A ground spot between rMin and rMax from (cx, cz), biased along (bx, bz) when given. Writes
   * a.tx/ty/tz. False when nothing fits after a few tries.
   */
  pickGround(a: Animal, cx: number, cz: number, rMin: number, rMax: number, need: number, bx = 0, bz = 0, pad = 0.3): boolean {
    const rng = a.rng;
    for (let i = 0; i < 18; i++) {
      let ang = rng.range(0, Math.PI * 2);
      if (bx !== 0 || bz !== 0) ang = Math.atan2(bz, bx) + rng.range(-0.9, 0.9) * (1 + i * 0.08);
      const r = rng.range(rMin, rMax);
      const x = cx + Math.cos(ang) * r;
      const z = cz + Math.sin(ang) * r;
      if (!this.groundOk(x, z, need, a.kind, pad)) continue;
      a.tx = x;
      a.tz = z;
      a.ty = this.habitat.groundY(x, z);
      return true;
    }
    return false;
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
   * A perch between rMin and rMax from (cx, cz), of the allowed kinds, preferring the direction
   * (bx, bz) when given. Never at the tee, the basket, or the golfer.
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
      if (p.kind === 'top' ? !tops : p.kind === 'crown' ? !crowns : !shrubs) continue;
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
      if (score < bestD) {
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
    const vyWant = clamp((ty - a.y) * (dh < 8 ? 1.2 : 0.5), -Math.max(2, k.climb * 1.6), k.climb);
    a.vy += (vyWant - a.vy) * (1 - Math.exp(-2.5 * dt));
    const floor0 = this.airFloor(a.x, a.z);
    const wf = a.y - floor0 > 3 ? 0.55 : 0.25;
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

  /** Ground or water surface, whichever is higher. */
  floorAt(x: number, z: number): number {
    const g = this.habitat.groundY(x, z);
    const w = this.world.waterLevelAt(x, z);
    return w > g ? w : g;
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

