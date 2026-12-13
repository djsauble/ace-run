/**
 * The disc as a rigid body, the seam for extra colliders (the basket), and the course colliders:
 * tree trunks, canopies, shrubs, rocks, and water (DESIGN §5).
 */
import { SURFACE_PROPS } from '../core/constants';
import type { Rng } from '../core/rng';
import { SPECIES } from '../course/species';
import type { DiscDef, FlightEventType, HoleWorld, Quat, RockInstance, SpeciesId, SurfaceType, TreeInstance, Vec3 } from '../core/types';

/* ───────────────────────────── Rigid body ───────────────────────────── */

/** Rim-heavy golf discs (DESIGN §5). */
export const IZZ_FACTOR = 0.62;
export const IXX_OVER_IZZ = 0.5;

/**
 * The disc's state during a simulation. One instance per throw, mutated in place.
 *
 * Colliders may read everything. They may write `pos`, `vel`, `L`, and `q`, and must call
 * `sync()` after writing `q` or `L` directly so `n` and `omega` stay true. `applyImpulse`,
 * `collide`, and `setAngularVelocity` keep everything in sync themselves.
 */
export class DiscBody {
  /** Center of mass, world (m). */
  readonly pos: Vec3 = { x: 0, y: 0, z: 0 };
  /** World (m/s). */
  readonly vel: Vec3 = { x: 0, y: 0, z: 0 };
  /** Body to world. Local +Y is the disc top. */
  readonly q: Quat = { x: 0, y: 0, z: 0, w: 1 };
  /** Angular momentum, world frame (kg m²/s). The integrated rotational state. */
  readonly L: Vec3 = { x: 0, y: 0, z: 0 };
  /** Derived: the disc normal (local +Y in world). Read-only for colliders. */
  readonly n: Vec3 = { x: 0, y: 1, z: 0 };
  /** Derived: angular velocity, world (rad/s). Read-only for colliders. */
  readonly omega: Vec3 = { x: 0, y: 0, z: 0 };

  readonly mass: number;
  readonly invMass: number;
  /** Rim radius (m). */
  readonly radius: number;
  /** Half the disc's height (m). */
  readonly halfHeight: number;
  /** Moment of inertia about the spin axis, and about any in-plane axis (kg m²). */
  readonly izz: number;
  readonly ixx: number;
  readonly invIzz: number;
  readonly invIxx: number;

  constructor(mass: number, radius: number, height: number) {
    this.mass = mass;
    this.invMass = 1 / mass;
    this.radius = radius;
    this.halfHeight = height / 2;
    this.izz = IZZ_FACTOR * mass * radius * radius;
    this.ixx = IXX_OVER_IZZ * this.izz;
    this.invIzz = 1 / this.izz;
    this.invIxx = 1 / this.ixx;
  }

  static fromDisc(disc: DiscDef): DiscBody {
    return new DiscBody(disc.massKg, disc.diameterM / 2, disc.heightM);
  }

  /** Recompute `n` from `q`, then `omega` from `L`. */
  sync(): void {
    const q = this.q;
    const n = this.n;
    n.x = 2 * (q.x * q.y - q.w * q.z);
    n.y = 1 - 2 * (q.x * q.x + q.z * q.z);
    n.z = 2 * (q.y * q.z + q.w * q.x);
    this.syncOmega();
  }

  /** ω = L/Ixx + (1/Izz − 1/Ixx)(L·n)n. Valid for an axisymmetric body at any spin. */
  syncOmega(): void {
    const L = this.L;
    const n = this.n;
    const k = (this.invIzz - this.invIxx) * (L.x * n.x + L.y * n.y + L.z * n.z);
    this.omega.x = L.x * this.invIxx + k * n.x;
    this.omega.y = L.y * this.invIxx + k * n.y;
    this.omega.z = L.z * this.invIxx + k * n.z;
  }

  /** Set the world angular velocity. Needs `n` current. */
  setAngularVelocity(wx: number, wy: number, wz: number): void {
    const n = this.n;
    const k = (this.izz - this.ixx) * (wx * n.x + wy * n.y + wz * n.z);
    this.L.x = this.ixx * wx + k * n.x;
    this.L.y = this.ixx * wy + k * n.y;
    this.L.z = this.ixx * wz + k * n.z;
    this.syncOmega();
  }

  /** Spin rate about the normal (rad/s), signed: positive is counter-clockwise seen from the top. */
  spin(): number {
    const w = this.omega;
    const n = this.n;
    return w.x * n.x + w.y * n.y + w.z * n.z;
  }

  speed(): number {
    const v = this.vel;
    return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  }

  /** Velocity of the body point at a world position. */
  velocityAt(px: number, py: number, pz: number, out: Vec3): Vec3 {
    const rx = px - this.pos.x;
    const ry = py - this.pos.y;
    const rz = pz - this.pos.z;
    const w = this.omega;
    out.x = this.vel.x + w.y * rz - w.z * ry;
    out.y = this.vel.y + w.z * rx - w.x * rz;
    out.z = this.vel.z + w.x * ry - w.y * rx;
    return out;
  }

  /** Apply a world impulse (N s) at a world point. */
  applyImpulse(px: number, py: number, pz: number, jx: number, jy: number, jz: number): void {
    const rx = px - this.pos.x;
    const ry = py - this.pos.y;
    const rz = pz - this.pos.z;
    this.vel.x += jx * this.invMass;
    this.vel.y += jy * this.invMass;
    this.vel.z += jz * this.invMass;
    this.L.x += ry * jz - rz * jy;
    this.L.y += rz * jx - rx * jz;
    this.L.z += rx * jy - ry * jx;
    this.syncOmega();
  }

  /**
   * Inverse effective mass for an impulse along unit `d` at offset `r` from the center:
   * 1/m + d · ((I⁻¹ (r × d)) × r).
   */
  invMassAlong(rx: number, ry: number, rz: number, dx: number, dy: number, dz: number): number {
    const cx = ry * dz - rz * dy;
    const cy = rz * dx - rx * dz;
    const cz = rx * dy - ry * dx;
    const n = this.n;
    const k = (this.invIzz - this.invIxx) * (cx * n.x + cy * n.y + cz * n.z);
    const ix = cx * this.invIxx + k * n.x;
    const iy = cy * this.invIxx + k * n.y;
    const iz = cz * this.invIxx + k * n.z;
    // (I⁻¹c × r) · d
    const tx = iy * rz - iz * ry;
    const ty = iz * rx - ix * rz;
    const tz = ix * ry - iy * rx;
    return this.invMass + tx * dx + ty * dy + tz * dz;
  }

  /**
   * The disc's farthest point in unit direction (dx, dy, dz). The rim is rounded: the shape is a
   * flat circle of radius R − h/2 swept by a ball of radius h/2, so a disc cannot balance on edge.
   */
  support(dx: number, dy: number, dz: number, out: Vec3): Vec3 {
    const n = this.n;
    const hh = this.halfHeight;
    const dn = dx * n.x + dy * n.y + dz * n.z;
    let px = dx - dn * n.x;
    let py = dy - dn * n.y;
    let pz = dz - dn * n.z;
    const len = Math.sqrt(px * px + py * py + pz * pz);
    if (len > 1e-9) {
      const s = (this.radius - hh) / len;
      px *= s; py *= s; pz *= s;
    } else {
      px = 0; py = 0; pz = 0;
    }
    out.x = this.pos.x + px + hh * dx;
    out.y = this.pos.y + py + hh * dy;
    out.z = this.pos.z + pz + hh * dz;
    return out;
  }

  /** How far the disc reaches from its center along unit direction d, given n·d. */
  reach(nd: number): number {
    const hh = this.halfHeight;
    return (this.radius - hh) * Math.sqrt(Math.max(0, 1 - nd * nd)) + hh;
  }

  /**
   * One-point collision against something fixed: a normal impulse with restitution, then Coulomb
   * friction at the contact point (rim spin included). (nx, ny, nz) is the unit normal pointing
   * from the obstacle toward the disc. Returns the normal impulse, 0 if the point was separating.
   */
  collide(px: number, py: number, pz: number, nx: number, ny: number, nz: number, restitution: number, friction: number): number {
    const v = this.velocityAt(px, py, pz, tmpV);
    const vn = v.x * nx + v.y * ny + v.z * nz;
    if (vn >= 0) return 0;
    const rx = px - this.pos.x;
    const ry = py - this.pos.y;
    const rz = pz - this.pos.z;
    const e = -vn > REST_THRESHOLD ? restitution : 0;
    const jn = (-(1 + e) * vn) / this.invMassAlong(rx, ry, rz, nx, ny, nz);
    this.applyImpulse(px, py, pz, jn * nx, jn * ny, jn * nz);
    if (friction > 0) {
      this.velocityAt(px, py, pz, v);
      const vn2 = v.x * nx + v.y * ny + v.z * nz;
      let tx = v.x - vn2 * nx;
      let ty = v.y - vn2 * ny;
      let tz = v.z - vn2 * nz;
      const vt = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (vt > 1e-9) {
        tx /= vt; ty /= vt; tz /= vt;
        let jt = vt / this.invMassAlong(rx, ry, rz, tx, ty, tz);
        const cap = friction * jn;
        if (jt > cap) jt = cap;
        this.applyImpulse(px, py, pz, -jt * tx, -jt * ty, -jt * tz);
      }
    }
    return jn;
  }
}

/** Below this approach speed (m/s) a contact does not bounce. Keeps resting contact quiet. */
export const REST_THRESHOLD = 0.5;

const tmpV: Vec3 = { x: 0, y: 0, z: 0 };

/* ───────────────────────────── Extra colliders ───────────────────────────── */

/**
 * Records a flight event. The simulator fills in time, position, and speed from the body.
 * `intensity` is 0..1 and should scale with impact speed.
 */
export type FlightEmitter = (type: FlightEventType, intensity: number, surface?: SurfaceType, treeId?: number) => void;

/**
 * A collider the simulator runs every step after ground and course contact. The basket is one.
 *
 * `step` may read the whole body and write `pos`, `vel`, `L`, and `q` (see DiscBody). Use
 * `body.collide` for hard contacts and `body.applyImpulse` for soft ones such as chains. It is
 * called once per 1 ms step, so early-out with a cheap distance check when the disc is far away.
 *
 * Return true to say "I am holding the disc at rest". The simulator then ends the throw with
 * `rest.inBasket = true` at the body's current pose. Emit 'holed' yourself before returning true.
 */
export interface BodyCollider {
  /** Clear any per-throw state. Called once before each simulation. */
  reset?(): void;
  step(body: DiscBody, dt: number, t: number, rng: Rng, emit: FlightEmitter): boolean;
}

/* ───────────────────────────── Course colliders ───────────────────────────── */

/** Trunk bounce (DESIGN §5: near 0.4). */
const TRUNK_RESTITUTION = 0.4;
const TRUNK_FRICTION = 0.3;
/** Seeded scatter of the rebound direction (rad, one sigma). */
const TRUNK_SCATTER = 0.06;
/** Fraction of spin kept after a trunk hit. */
const TRUNK_SPIN_KEEP = 0.75;
/** Off-axis angular velocity added by a trunk hit, per m/s of impact (rad/s). */
const TRUNK_WOBBLE = 0.6;
/** Light leaf drag inside a canopy: deceleration = k × V² (1/m). */
const LEAF_DRAG = 0.025;
/** Speed taken by a branch strike: uniform in this range. */
const STRIKE_LOSS_MIN = 0.3;
const STRIKE_LOSS_MAX = 0.8;
/** Largest deflection of a branch strike (rad). */
const STRIKE_DEFLECT = 0.9;
/** Shrubs: quadratic (1/m) and linear (1/s) drag. Strong enough to stop a drive inside a meter or two. */
const SHRUB_DRAG_QUAD = 2.5;
const SHRUB_DRAG_LIN = 4;
/** How far past its last query the disc may travel before the tree and rock lists refresh (m). */
const QUERY_PAD = 6;
/** Water: buoyancy leaves this fraction of gravity; linear drag comes from SURFACE_PROPS.water.drag. */
const WATER_GRAVITY_KEEP = 0.15;
const WATER_DRAG_QUAD = 1.5;

/** Impact speed (m/s) that maps to full event intensity. */
export const FULL_INTENSITY_SPEED = 25;

export function intensityFor(speed: number): number {
  const v = speed / FULL_INTENSITY_SPEED;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Trees, shrubs, rocks, and water for one throw. Keeps short lists of nearby trees and rocks so
 * the per-step cost is a few compares per item.
 */
export class CourseColliders {
  private readonly world: HoleWorld;
  private readonly ideal: boolean;
  private readonly trunkRng: Rng;
  private readonly canopyRng: Rng;

  private readonly trees: TreeInstance[] = [];
  private readonly rocks: RockInstance[] = [];
  private readonly hasTrees: boolean;
  private readonly hasRocks: boolean;
  private readonly hasWater: boolean;
  private readonly maxCanopy: number;
  private readonly waterTop: number;
  private queryX = Infinity;
  private queryZ = Infinity;
  /** Highest tree top and rock top in the current lists. */
  private treeTop = -Infinity;
  private rockTop = -Infinity;

  /** Tree id of the canopy or shrub the disc is inside, or -1. */
  private canopyId = -1;
  /** Water state for the simulator. */
  inWater = false;
  enteredWater = false;

  constructor(world: HoleWorld, ideal: boolean, trunkRng: Rng, canopyRng: Rng) {
    this.world = world;
    this.ideal = ideal;
    this.trunkRng = trunkRng;
    this.canopyRng = canopyRng;
    this.hasTrees = world.trees.length > 0;
    this.hasRocks = world.rocks.length > 0;
    this.hasWater = world.water.length > 0;
    const ext = extentsOf(world);
    this.maxCanopy = ext.maxCanopy;
    this.waterTop = ext.waterTop;
  }

  /** Run trees, rocks, and water for one step. Water forces are applied by the simulator from `inWater`. */
  step(body: DiscBody, dt: number, emit: FlightEmitter): void {
    const p = body.pos;
    if (this.hasTrees || this.hasRocks) {
      const dx = p.x - this.queryX;
      const dz = p.z - this.queryZ;
      if (dx * dx + dz * dz > QUERY_PAD * QUERY_PAD * 0.25) this.refresh(p.x, p.z);
      if (this.hasTrees && p.y < this.treeTop + 1) this.stepTrees(body, dt, emit);
      if (this.hasRocks && p.y < this.rockTop + 1) this.stepRocks(body, emit);
    }
    if (this.hasWater) this.stepWater(body, emit);
  }

  private refresh(x: number, z: number): void {
    this.queryX = x;
    this.queryZ = z;
    if (this.hasTrees) {
      // treesNear pads by each trunk radius only, so ask wide enough to catch whole canopies.
      this.world.treesNear(x, z, QUERY_PAD + this.maxCanopy + 0.5, this.trees);
      let top = -Infinity;
      for (const t of this.trees) top = Math.max(top, t.y + t.height);
      this.treeTop = top;
    }
    if (this.hasRocks) {
      this.world.rocksNear(x, z, QUERY_PAD + 0.5, this.rocks);
      let top = -Infinity;
      for (const r of this.rocks) top = Math.max(top, r.y + r.radius * r.squash);
      this.rockTop = top;
    }
  }

  private stepTrees(body: DiscBody, dt: number, emit: FlightEmitter): void {
    const p = body.pos;
    const v = body.vel;
    const n = body.n;
    const R = body.radius;
    let inside = -1;
    let insideShrub = false;
    let branchiness = 0;
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      const dx = p.x - t.x;
      const dz = p.z - t.z;
      const trunkReach = TRUNK_BOUND * t.trunkRadius + R;
      const reachH = t.canopyRadius > trunkReach ? t.canopyRadius : trunkReach;
      if (dx > reachH || dx < -reachH || dz > reachH || dz < -reachH) continue;
      const hy = p.y - t.y;
      if (hy < -R || hy > t.height + R) continue;
      const d2 = dx * dx + dz * dz;
      const arch = t.archetype;

      // Trunk: a vertical, tapered column. The bound skips the profile unless the disc is close.
      if (arch !== 'shrub' && d2 < trunkReach * trunkReach) {
        const tr = trunkAt(t, hy, trunkSample);
        const d = Math.sqrt(d2);
        if (tr > 0 && d > 1e-6) {
          // Reach of the disc toward the trunk depends on its tilt.
          const nx = dx / d;
          const nz = dz / d;
          const pen = tr + body.reach(nx * n.x + nz * n.z) - d;
          if (pen > 0) this.hitTrunk(body, t, nx, nz, trunkSample.slope, pen, emit);
        }
      }

      if (arch === 'snag' || t.canopyRadius <= 0) continue;
      const cb = t.canopyBottom;
      if (hy < cb || hy > t.height) continue;
      let inCanopy = false;
      if (arch === 'conifer') {
        const frac = (t.height - hy) / Math.max(1e-6, t.height - cb);
        const r = t.canopyRadius * frac;
        inCanopy = d2 < r * r;
      } else {
        const av = Math.max(1e-6, (t.height - cb) / 2);
        const yc = cb + av;
        const ey = (hy - yc) / av;
        inCanopy = d2 / (t.canopyRadius * t.canopyRadius) + ey * ey < 1;
      }
      if (inCanopy && inside < 0) {
        inside = t.id;
        insideShrub = arch === 'shrub';
        branchiness = getBranchiness(t);
      }
    }

    if (inside < 0) {
      this.canopyId = -1;
      return;
    }
    const V = body.speed();
    if (inside !== this.canopyId) {
      this.canopyId = inside;
      emit('foliage', intensityFor(V) * 0.6, undefined, inside);
    }
    if (V < 1e-6) return;
    // Leaf drag, or the heavy drag of a shrub.
    const k = insideShrub ? SHRUB_DRAG_QUAD * V + SHRUB_DRAG_LIN : LEAF_DRAG * V;
    const keep = Math.max(0, 1 - k * dt);
    v.x *= keep; v.y *= keep; v.z *= keep;
    if (insideShrub) {
      const lk = Math.max(0, 1 - SHRUB_DRAG_LIN * dt);
      body.L.x *= lk; body.L.y *= lk; body.L.z *= lk;
      body.syncOmega();
    }
    if (this.ideal || branchiness <= 0) return;
    // Each meter inside carries a `branchiness` chance of a strike.
    const hazard = -Math.log(Math.max(1e-6, 1 - branchiness));
    if (this.canopyRng.next() < hazard * V * dt) this.branchStrike(body, V, inside, emit);
  }

  private branchStrike(body: DiscBody, V: number, treeId: number, emit: FlightEmitter): void {
    const rng = this.canopyRng;
    emit('foliage', intensityFor(V), undefined, treeId);
    const keep = 1 - rng.range(STRIKE_LOSS_MIN, STRIKE_LOSS_MAX);
    const v = body.vel;
    // Deflect: tilt the direction toward a random perpendicular by a random angle.
    const ux = v.x / V, uy = v.y / V, uz = v.z / V;
    let ax = rng.gauss(), ay = rng.gauss(), az = rng.gauss();
    const ad = ax * ux + ay * uy + az * uz;
    ax -= ad * ux; ay -= ad * uy; az -= ad * uz;
    const al = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    const ang = rng.next() * STRIKE_DEFLECT;
    const c = Math.cos(ang), s = Math.sin(ang);
    const nv = V * keep;
    v.x = nv * (c * ux + (s * ax) / al);
    v.y = nv * (c * uy + (s * ay) / al);
    v.z = nv * (c * uz + (s * az) / al);
    // Spin loss and a knock off-axis.
    const L = body.L;
    const sk = 0.6 + 0.3 * rng.next();
    L.x *= sk; L.y *= sk; L.z *= sk;
    const wob = body.ixx * V * 0.8;
    L.x += wob * rng.gauss(); L.y += wob * rng.gauss(); L.z += wob * rng.gauss();
    body.syncOmega();
  }

  private hitTrunk(body: DiscBody, t: TreeInstance, hx: number, hz: number, slope: number, pen: number, emit: FlightEmitter): void {
    // The bark leans in as the trunk tapers, so its normal tilts up by the taper's slope. A disc
    // sliding down a widening trunk is then pushed out, rather than nudged in again every step.
    const k = 1 / Math.sqrt(1 + slope * slope);
    const nx = hx * k, ny = -slope * k, nz = hz * k;
    // Contact point: the disc's extreme point toward the trunk.
    const cp = body.support(-nx, -ny, -nz, tmpP);
    const vel = body.velocityAt(cp.x, cp.y, cp.z, tmpV2);
    const vn = vel.x * nx + vel.y * ny + vel.z * nz;
    // Push out first so a slow disc never ends up inside the bark.
    body.pos.x += hx * pen;
    body.pos.z += hz * pen;
    if (vn >= 0) return;
    const cp2 = body.support(-nx, -ny, -nz, tmpP);
    const jn = body.collide(cp2.x, cp2.y, cp2.z, nx, ny, nz, TRUNK_RESTITUTION, TRUNK_FRICTION);
    // Sliding or resting against bark is not a hit: no spin loss, scatter, or event.
    if (jn <= 0 || -vn <= REST_THRESHOLD) return;
    const L = body.L;
    const n = body.n;
    // Bark eats spin.
    const ln = L.x * n.x + L.y * n.y + L.z * n.z;
    const drop = ln * (1 - TRUNK_SPIN_KEEP);
    L.x -= drop * n.x; L.y -= drop * n.y; L.z -= drop * n.z;
    if (!this.ideal) {
      const rng = this.trunkRng;
      // Scatter the rebound about the vertical, and knock the disc off-axis.
      const a = rng.gauss() * TRUNK_SCATTER;
      const c = Math.cos(a), s = Math.sin(a);
      const v = body.vel;
      const vx = v.x, vz = v.z;
      v.x = c * vx + s * vz;
      v.z = -s * vx + c * vz;
      const wob = body.ixx * TRUNK_WOBBLE * -vn;
      L.x += wob * rng.gauss(); L.y += wob * rng.gauss(); L.z += wob * rng.gauss();
    }
    body.syncOmega();
    emit('trunk', intensityFor(-vn * 1.4), undefined, t.id);
  }

  private stepRocks(body: DiscBody, emit: FlightEmitter): void {
    const p = body.pos;
    const R = body.radius + body.halfHeight;
    const props = SURFACE_PROPS.rock;
    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      const a = r.radius;
      const b = Math.max(0.05, r.radius * r.squash);
      const dx = p.x - r.x;
      const dy = p.y - r.y;
      const dz = p.z - r.z;
      if (dx > a + R || dx < -a - R || dz > a + R || dz < -a - R || dy > b + R) continue;
      // Outward normal of the squashed sphere at the disc's center.
      let gx = dx / (a * a), gy = dy / (b * b), gz = dz / (a * a);
      const gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (gl < 1e-9) continue;
      gx /= gl; gy /= gl; gz /= gl;
      const sp = body.support(-gx, -gy, -gz, tmpP);
      const sx = (sp.x - r.x) / a, sy = (sp.y - r.y) / b, sz = (sp.z - r.z) / a;
      const k = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (k >= 1) continue;
      // Gradient length at the support point turns (1 − k) into meters.
      const hx = (sp.x - r.x) / (a * a), hy = (sp.y - r.y) / (b * b), hz = (sp.z - r.z) / (a * a);
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) / Math.max(k, 1e-6);
      const depth = (1 - k) / Math.max(hl, 1e-6);
      const vc = body.velocityAt(sp.x, sp.y, sp.z, tmpV2);
      const vn = vc.x * gx + vc.y * gy + vc.z * gz;
      p.x += gx * depth; p.y += gy * depth; p.z += gz * depth;
      if (vn >= 0) continue;
      const jn = body.collide(sp.x + gx * depth, sp.y + gy * depth, sp.z + gz * depth, gx, gy, gz, props.restitution, props.friction);
      if (jn > 0 && -vn > REST_THRESHOLD) {
            emit('rock', intensityFor(-vn * 1.4), 'rock');
      }
    }
  }

  private stepWater(body: DiscBody, emit: FlightEmitter): void {
    const p = body.pos;
    if (p.y > this.waterTop + 0.5) {
      this.inWater = false;
      return;
    }
    const level = this.world.waterLevelAt(p.x, p.z);
    const wet = p.y < level;
    if (wet && !this.enteredWater) {
      this.enteredWater = true;
      emit('water', intensityFor(body.speed()), 'water');
    }
    this.inWater = wet;
  }

  /** Water forces for a step: buoyancy and heavy drag. */
  static applyWater(body: DiscBody, dt: number, gravity: number): void {
    const v = body.vel;
    const V = body.speed();
    const k = SURFACE_PROPS.water.drag + WATER_DRAG_QUAD * V;
    const keep = Math.max(0, 1 - k * dt);
    v.x *= keep; v.y *= keep; v.z *= keep;
    // Gravity was already applied in full; give most of it back as buoyancy.
    v.y += gravity * (1 - WATER_GRAVITY_KEEP) * dt;
    const L = body.L;
    const lk = Math.max(0, 1 - 6 * dt);
    L.x *= lk; L.y *= lk; L.z *= lk;
    body.syncOmega();
  }
}

const tmpP: Vec3 = { x: 0, y: 0, z: 0 };
const tmpV2: Vec3 = { x: 0, y: 0, z: 0 };

interface WorldExtents { maxCanopy: number; waterTop: number }
/** Previews and bots simulate the same hole thousands of times; scan its trees once. */
const EXTENTS = new WeakMap<HoleWorld, WorldExtents>();
function extentsOf(world: HoleWorld): WorldExtents {
  let e = EXTENTS.get(world);
  if (!e) {
    let mc = 0;
    for (const t of world.trees) mc = Math.max(mc, t.canopyRadius, TRUNK_BOUND * t.trunkRadius);
    let wt = -Infinity;
    for (const w of world.water) wt = Math.max(wt, w.level);
    e = { maxCanopy: mc, waterTop: wt };
    EXTENTS.set(world, e);
  }
  return e;
}

/* ───────────────────────────── Trunk taper ───────────────────────────── */

/**
 * The trunk's shape, fitted to the drawn trees (render/props) so a disc hits bark where bark shows.
 * The trunk ends at T = canopyBottom + fork × (height − canopyBottom): conifers run nearly to the
 * tip, broadleaf trunks stop where the crown splits into limbs. With u = y / T the profile is
 * P(u) = (1 − u/apex)(1 + flare·e^(−u/flareLen)), scaled to `trunkRadius` at chest height.
 * `fork` sits low in the spread of the drawn variants, so a disc never strikes bark nobody sees.
 */
export interface TrunkTaper { fork: number; apex: number; flare: number; flareLen: number }

export const TRUNK_TAPER: Partial<Record<SpeciesId, TrunkTaper>> = {
  fir: { fork: 0.94, apex: 1.02, flare: 0.35, flareLen: 0.05 },
  cedar: { fork: 0.94, apex: 1.04, flare: 0.9, flareLen: 0.05 },
  pine: { fork: 0.78, apex: 1.06, flare: 0.2, flareLen: 0.02 },
  pinyon: { fork: 0.82, apex: 1.02, flare: 0.2, flareLen: 0.02 },
  // Splits into several stems low down.
  juniper: { fork: 0.07, apex: 3.92, flare: 0.3, flareLen: 0.2 },
  maple: { fork: 0.26, apex: 1.56, flare: 0.25, flareLen: 0.08 },
  alder: { fork: 0.35, apex: 1.32, flare: 0.1, flareLen: 0.02 },
  oak: { fork: 0.22, apex: 1.8, flare: 0.3, flareLen: 0.2 },
  cottonwood: { fork: 0.18, apex: 1.54, flare: 0.2, flareLen: 0.08 },
  // The column runs up to the jagged break.
  snag: { fork: 1, apex: 1.62, flare: 0.45, flareLen: 0.05 },
};

/** For species without their own entry. */
export const ARCHETYPE_TAPER: Record<TreeInstance['archetype'], TrunkTaper> = {
  conifer: { fork: 0.85, apex: 1.04, flare: 0.3, flareLen: 0.05 },
  broadleaf: { fork: 0.2, apex: 1.6, flare: 0.25, flareLen: 0.1 },
  snag: { fork: 1, apex: 1.62, flare: 0.45, flareLen: 0.05 },
  shrub: { fork: 1, apex: 1.5, flare: 0, flareLen: 1 },
};

/** Where trunkRadius is measured (m), as foresters and the tree renderer do. */
export const TRUNK_CHEST_M = 1.3;
/** The profile never exceeds this multiple of trunkRadius, so farther trees skip it. */
export const TRUNK_BOUND = 4;

/** Radius (m) and its slope dr/dy at a height, written by trunkAt. */
interface TrunkSample { r: number; slope: number }
const trunkSample: TrunkSample = { r: 0, slope: 0 };

function taperProfile(s: TrunkTaper, u: number): number {
  const flare = u < 8 * s.flareLen ? 1 + s.flare * Math.exp(-u / s.flareLen) : 1;
  return (1 - u / s.apex) * flare;
}

/** Fills `out` with the radius and slope at height `y` above the base. Returns the radius, 0 above the top. */
function trunkAt(t: TreeInstance, y: number, out: TrunkSample): number {
  const s = TRUNK_TAPER[t.species] ?? ARCHETYPE_TAPER[t.archetype];
  const H = t.height;
  // Clamped as the renderer clamps its crown and trunk.
  const B = Math.min(Math.max(0, t.canopyBottom), 0.92 * H);
  const T = Math.min(H, Math.max(0.15 * H, B + s.fork * (H - B)));
  out.r = 0;
  out.slope = 0;
  if (y > T || T <= 0) return 0;
  const uc = Math.min(0.5, TRUNK_CHEST_M / T);
  const u = y > 0 ? y / T : 0;
  const e = u < 8 * s.flareLen ? s.flare * Math.exp(-u / s.flareLen) : 0;
  const lin = 1 - u / s.apex;
  const scale = t.trunkRadius / taperProfile(s, uc);
  out.r = scale * lin * (1 + e);
  // d/du of (1 − u/apex)(1 + e), then per meter.
  out.slope = (scale * (-(1 + e) / s.apex - (lin * e) / s.flareLen)) / T;
  return out.r;
}

/** Physics trunk radius at height `y` above the tree's base (m). 0 above the trunk's top. */
export function trunkRadiusAt(t: TreeInstance, y: number): number {
  return trunkAt(t, y, scratchSample);
}
const scratchSample: TrunkSample = { r: 0, slope: 0 };

/** Branchiness is not on TreeInstance; it comes from the species. */
function getBranchiness(t: TreeInstance): number {
  return SPECIES[t.species]?.branchiness ?? 0.3;
}
