/**
 * The disc as a rigid body, the seam for extra colliders (the basket), and the course colliders:
 * tree trunks, canopies, shrubs, rocks, walls, and water (DESIGN §5).
 */
import { SURFACE_PROPS } from '../core/constants';
import type { Rng } from '../core/rng';
import { SPECIES } from '../course/species';
import type {
  DiscDef, FlightEventType, HoleWorld, Quat, RockInstance, SpeciesId, SurfaceType, TreeInstance, Vec3, WallBox, WallKind,
} from '../core/types';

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
export type FlightEmitter = (type: FlightEventType, intensity: number, surface?: SurfaceType, treeId?: number, wallId?: number) => void;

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

/** How a wall answers a disc (DESIGN §5 "Walls"). Brick and stone are hard and dead; iron rings a little. */
export interface WallParams {
  restitution: number;
  friction: number;
  /** Seeded scatter of the rebound about the vertical (rad, one sigma), for a square hit. */
  scatter: number;
  /** Fraction of spin kept after a hit. */
  spinKeep: number;
  /** Off-axis angular velocity added, per m/s of impact (rad/s). */
  wobble: number;
}

export const WALL_PARAMS: Record<WallKind, WallParams> = {
  brick: { restitution: 0.3, friction: 0.4, scatter: 0.05, spinKeep: 0.7, wobble: 0.6 },
  // Dry stone is rougher: it grabs more and kicks the disc about more.
  stone: { restitution: 0.3, friction: 0.45, scatter: 0.08, spinKeep: 0.65, wobble: 0.7 },
  // Bars and their gaps send a disc off at odd angles.
  railing: { restitution: 0.45, friction: 0.2, scatter: 0.1, spinKeep: 0.8, wobble: 0.5 },
  post: { restitution: 0.45, friction: 0.2, scatter: 0.06, spinKeep: 0.8, wobble: 0.5 },
  // Old wood, soft with rot and moss: a dead thump.
  log: { restitution: 0.22, friction: 0.5, scatter: 0.08, spinKeep: 0.65, wobble: 0.7 },
};
/** A disc on a wall's top is pushed toward the nearest clear ground at least this fast (m/s), so it never rests there. */
export const WALL_SHED_SPEED = 0.6;
/** A contact whose normal points up more than this is the top holding the disc up. */
const WALL_SHED_NY = 0.3;
/** A shed begins only below this horizontal speed (m/s): faster, the disc is skimming the top, not held by it. */
const WALL_SHED_START = 2;
/**
 * A shed lasts while the disc keeps touching tops, until this long (s) after the last touch. Its
 * direction is fixed when it starts, so a disc across two tops is carried over both, not pushed
 * back and forth between them.
 */
const WALL_SHED_HOLD = 0.15;
/** A shed still going after this long (s), at under half shed speed, becomes a glide: the disc slides over the tops to clear ground. */
const WALL_SHED_GLIDE = 0.5;
/** A disc at rest this little (m) into a wall's side is eased straight out; deeper, it is moved to clear ground. */
const WALL_REST_NUDGE = 0.03;
/** While shedding, a knock must be this fast (m/s) to ring: the shed's own nudges are silent. */
const WALL_SHED_RING = 2 * WALL_SHED_SPEED;
/** A knock quieter than this intensity, this soon (s) after the last that rang, is silent. */
const WALL_RATTLE_QUIET = 0.25;
const WALL_RATTLE_GAP = 0.2;
const WALL_KIND_BIT: Record<WallKind, number> = { brick: 1, stone: 2, railing: 4, post: 8, log: 16 };
/** How far (m) a shed looks for clear ground, how finely, and the air it leaves around the disc. */
const WALL_SHED_SEARCH = 4;
const WALL_SHED_STEP = 0.02;
const WALL_SHED_AIR = 0.01;
/** A box no longer than this many times its thickness is a pillar: it sheds to whichever side is nearer. */
const WALL_PILLAR_RATIO = 1.5;
/** Air left between disc and wall after a push out (m). */
const WALL_SKIN = 1e-4;
/** "Solid on down into the ground" for a box that stands on it (m below its base). */
const WALL_FLOOR = -1e4;
/**
 * The wall list refreshes once the disc is this far (m) from where it was taken, and holds every box
 * whose footprint comes within this plus the disc's radius and a margin. Walls are dense where they
 * stand, so a short list read often is cheaper than a long one read rarely.
 */
const WALL_QUERY_STEP = 1;
const WALL_QUERY_MARGIN = 0.1;
/**
 * Per-box numbers cached in the near list: center x, ground y, center z, run direction x and z, half
 * length, half thickness, bottom, top, then the plan bounds (min x, max x, min z, max z) grown by the
 * disc's reach, which rule most boxes out with four compares.
 */
const WALL_STRIDE = 13;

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

  private readonly wallRng: Rng | null;

  private readonly trees: TreeInstance[] = [];
  private readonly rocks: RockInstance[] = [];
  private readonly walls: WallBox[] = [];
  private wallData = new Float64Array(0);
  private readonly hasTrees: boolean;
  private readonly hasRocks: boolean;
  private readonly hasWalls: boolean;
  private readonly hasWater: boolean;
  private readonly maxCanopy: number;
  private readonly waterTop: number;
  private queryX = Infinity;
  private queryZ = Infinity;
  /** Highest tree top and rock top in the current lists. */
  private treeTop = -Infinity;
  private rockTop = -Infinity;
  private wallTop = -Infinity;
  private wallQX = Infinity;
  private wallQZ = Infinity;
  /** Where the disc was at the end of the last wall step, so each step is swept from there. */
  private wx0 = 0;
  private wy0 = 0;
  private wz0 = 0;
  /** True while sweepRelease runs: the sweep is the hand's path, not the disc's flight. */
  private handPath = false;
  /** Slab sweep results, written by slab(). */
  private sIn = 0;
  private sOut = 0;
  private sFace = -1;
  private sSide = 0;
  /** Shedding off tops: clock (s), when the shed began and last touched a top, its direction, and the glide. */
  private clock = 0;
  /** When the last wall event rang (s). */
  private rangAt = -Infinity;
  /** Kinds of wall (WALL_KIND_BIT) that have rung this throw. */
  private rungKinds = 0;
  private shedOn = false;
  private gliding = false;
  private shedStart = 0;
  private shedSeen = 0;
  private shedX = 0;
  private shedZ = 0;
  /** Where the shed began, to tell one getting somewhere from one caught; and whether a glide was sought. */
  private shedPX = 0;
  private shedPZ = 0;
  private shedTried = false;
  /** Boxes around a shed, for finding clear ground and riding the glide. */
  private readonly shedWalls: WallBox[] = [];
  private shedPlan = new Float64Array(0);
  private shedCount = 0;
  /** Clear-ground search results, written by findClear(). */
  private clearX = 0;
  private clearZ = 0;
  private clearDX = 0;
  private clearDZ = 0;

  /** Tree id of the canopy or shrub the disc is inside, or -1. */
  private canopyId = -1;
  /** Water state for the simulator. */
  inWater = false;
  enteredWater = false;

  /** `wallRng` is needed only when the hole has walls. */
  constructor(world: HoleWorld, ideal: boolean, trunkRng: Rng, canopyRng: Rng, wallRng?: Rng) {
    this.world = world;
    this.ideal = ideal;
    this.trunkRng = trunkRng;
    this.canopyRng = canopyRng;
    this.wallRng = wallRng ?? null;
    this.hasTrees = world.trees.length > 0;
    this.hasRocks = world.rocks.length > 0;
    this.hasWalls = (world.walls?.length ?? 0) > 0;
    this.hasWater = world.water.length > 0;
    const ext = extentsOf(world);
    this.maxCanopy = ext.maxCanopy;
    this.waterTop = ext.waterTop;
  }

  /** Call once with the body at its release pose, before the first step. */
  begin(body: DiscBody): void {
    this.wx0 = body.pos.x;
    this.wy0 = body.pos.y;
    this.wz0 = body.pos.z;
  }

  /**
   * After begin: sweep the disc from `from` (over the lie) to its release pose against walls, as a
   * flight step is swept. A wall across that path is struck at once and the disc left on the near side.
   */
  sweepRelease(body: DiscBody, from: Vec3, emit: FlightEmitter): void {
    if (!this.hasWalls) return;
    const p = body.pos;
    this.refreshWalls(body, Math.max(WALL_QUERY_STEP, Math.hypot(p.x - from.x, p.z - from.z)));
    if (this.walls.length === 0) return;
    this.wx0 = from.x;
    this.wy0 = from.y;
    this.wz0 = from.z;
    this.handPath = true;
    this.stepWalls(body, emit);
    this.handPath = false;
  }

  /** Run trees, rocks, walls, and water for one step. Water forces are applied by the simulator from `inWater`. */
  step(body: DiscBody, dt: number, emit: FlightEmitter): void {
    const p = body.pos;
    if (this.hasTrees || this.hasRocks) {
      const dx = p.x - this.queryX;
      const dz = p.z - this.queryZ;
      if (dx * dx + dz * dz > QUERY_PAD * QUERY_PAD * 0.25) this.refresh(p.x, p.z);
      if (this.hasTrees && p.y < this.treeTop + 1) this.stepTrees(body, dt, emit);
      if (this.hasRocks && p.y < this.rockTop + 1) this.stepRocks(body, emit);
    }
    if (this.hasWalls) {
      this.clock += dt;
      const dx = p.x - this.wallQX;
      const dz = p.z - this.wallQZ;
      if (dx * dx + dz * dz > WALL_QUERY_STEP * WALL_QUERY_STEP) this.refreshWalls(body);
      if (this.gliding) this.glide(body);
      // An empty list means nothing is within reach until the next refresh.
      else if (this.walls.length > 0) this.stepWalls(body, emit);
      if (this.shedOn && !this.gliding && this.clock - this.shedSeen > WALL_SHED_HOLD) this.shedOn = false;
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

  /** `reach`: how far (m) the sweep may come from; a flight step comes from within WALL_QUERY_STEP. */
  private refreshWalls(body: DiscBody, reach = WALL_QUERY_STEP): void {
    const p = body.pos;
    const x = p.x, z = p.z;
    // With no list last step the sweep was idle; nothing was within reach, so start it here.
    if (this.walls.length === 0) {
      this.wx0 = x;
      this.wy0 = p.y;
      this.wz0 = z;
    }
    this.wallQX = x;
    this.wallQZ = z;
    const list = this.world.wallsNear(x, z, reach + body.radius + WALL_QUERY_MARGIN, this.walls);
    if (this.wallData.length < list.length * WALL_STRIDE) this.wallData = new Float64Array(Math.max(16, list.length * 2) * WALL_STRIDE);
    const d = this.wallData;
    let top = -Infinity;
    // Any reach of the disc, measured along the box's axes, stays inside this plan pad.
    const pad = body.radius * Math.SQRT2 + WALL_SKIN;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const o = i * WALL_STRIDE;
      const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
      d[o] = b.x;
      d[o + 1] = b.y;
      d[o + 2] = b.z;
      d[o + 3] = ux;
      d[o + 4] = uz;
      d[o + 5] = b.halfLength;
      d[o + 6] = b.halfThickness;
      d[o + 7] = b.bottom > 0 ? b.bottom : WALL_FLOOR;
      d[o + 8] = b.top;
      const ex = Math.abs(ux) * b.halfLength + Math.abs(uz) * b.halfThickness + pad;
      const ez = Math.abs(uz) * b.halfLength + Math.abs(ux) * b.halfThickness + pad;
      d[o + 9] = b.x - ex;
      d[o + 10] = b.x + ex;
      d[o + 11] = b.z - ez;
      d[o + 12] = b.z + ez;
      top = Math.max(top, b.y + b.top);
    }
    this.wallTop = top;
  }

  /**
   * Walls: each box is an oriented box with a vertical axis, standing on the ground (solid on down)
   * or, over an opening, hanging from `bottom` to `top`. The disc's center is swept from the last
   * step against the box grown by the disc's reach along each axis, so the face it came in by is
   * known however thin the box and fast the disc. Near an edge or corner the contact is measured
   * from the box's nearest point instead, so a disc slips past a corner it does not touch.
   */
  private stepWalls(body: DiscBody, emit: FlightEmitter): void {
    const p = body.pos;
    const x0 = this.wx0, y0 = this.wy0, z0 = this.wz0;
    const R = body.radius;
    const travel = Math.abs(p.x - x0) + Math.abs(p.y - y0) + Math.abs(p.z - z0);
    if (p.y - travel <= this.wallTop + R) {
      const d = this.wallData;
      const count = this.walls.length;
      const n = body.n;
      const xLo = Math.min(x0, p.x), xHi = Math.max(x0, p.x);
      const zLo = Math.min(z0, p.z), zHi = Math.max(z0, p.z);
      for (let i = 0; i < count; i++) {
        const o = i * WALL_STRIDE;
        if (d[o + 9] > xHi || d[o + 10] < xLo || d[o + 11] > zHi || d[o + 12] < zLo) continue;
        const cx = d[o], gy = d[o + 1], cz = d[o + 2];
        const ux = d[o + 3], uz = d[o + 4];
        const hu = d[o + 5], hw = d[o + 6], bot = d[o + 7], top = d[o + 8];
        // Across the run is (−uz, ux): the heading convention's right of travel.
        const wx = -uz, wz = ux;
        const rx = p.x - cx, rz = p.z - cz;
        const u1 = rx * ux + rz * uz;
        const w1 = rx * wx + rz * wz;
        const lim = R + travel;
        if (u1 > hu + lim || u1 < -hu - lim || w1 > hw + lim || w1 < -hw - lim) continue;
        const y1 = p.y - gy;
        if (y1 > top + lim || y1 < bot - lim) continue;
        const qx = x0 - cx, qz = z0 - cz;
        const u0 = qx * ux + qz * uz;
        const w0 = qx * wx + qz * wz;
        const yl0 = y0 - gy;
        const eu = hu + body.reach(n.x * ux + n.z * uz);
        const ew = hw + body.reach(n.x * wx + n.z * wz);
        const ry = body.reach(n.y);
        const ylo = bot - ry, yhi = top + ry;

        this.sIn = -Infinity;
        this.sOut = Infinity;
        this.sFace = -1;
        this.sSide = 0;
        if (!this.slab(u0, u1 - u0, -eu, eu, 0)) continue;
        if (!this.slab(w0, w1 - w0, -ew, ew, 1)) continue;
        if (!this.slab(yl0, y1 - yl0, ylo, yhi, 2)) continue;
        if (this.sIn > 1 || this.sOut < 0 || this.sIn > this.sOut) continue;
        let face = this.sFace;
        let side = this.sSide;
        const fresh = this.sIn > 0;
        if (!fresh) {
          // Already against it last step: the side it was least deep on.
          let best = eu - Math.abs(u0);
          face = 0;
          side = u0 >= 0 ? 1 : -1;
          const dw = ew - Math.abs(w0);
          if (dw < best) { best = dw; face = 1; side = w0 >= 0 ? 1 : -1; }
          const dTop = yhi - yl0;
          if (dTop < best) { best = dTop; face = 2; side = 1; }
          if (yl0 - ylo < best) { face = 2; side = -1; }
        } else if (this.handPath && face !== 2) {
          // The hand's path only finds the wall. The disc meets it on the face it is thrown at, of
          // those facing the lie: a hand that clips a post's side still throws the disc into its front.
          const v = body.vel;
          const vu = v.x * ux + v.z * uz, vw = v.x * wx + v.z * wz;
          let best = 0;
          if (u0 > eu && vu < best) { best = vu; face = 0; side = 1; }
          if (u0 < -eu && -vu < best) { best = -vu; face = 0; side = -1; }
          if (w0 > ew && vw < best) { best = vw; face = 1; side = 1; }
          if (w0 < -ew && -vw < best) { face = 1; side = -1; }
        }

        // The box's nearest point to the center now.
        const cu = u1 < -hu ? -hu : u1 > hu ? hu : u1;
        const cw = w1 < -hw ? -hw : w1 > hw ? hw : w1;
        const cy = y1 < bot ? bot : y1 > top ? top : y1;
        const ou = u1 - cu, ow = w1 - cw, oy = y1 - cy;
        const outside = (ou !== 0 ? 1 : 0) + (ow !== 0 ? 1 : 0) + (oy !== 0 ? 1 : 0);
        // Clean through to the far side along the entry axis this step: send it back the way it came.
        const along = face === 0 ? u1 : face === 1 ? w1 : y1;
        const loB = face === 0 ? -hu : face === 1 ? -hw : bot;
        const hiB = face === 0 ? hu : face === 1 ? hw : top;
        const through = fresh && (side > 0 ? along < loB : along > hiB);
        let nx: number, ny: number, nz: number, push: number;
        if (outside >= 2 && !through) {
          const dist = Math.sqrt(ou * ou + ow * ow + oy * oy);
          nx = (ou * ux + ow * wx) / dist;
          ny = oy / dist;
          nz = (ou * uz + ow * wz) / dist;
          push = body.reach(nx * n.x + ny * n.y + nz * n.z) - dist;
          if (push <= 0) continue;
        } else {
          if (face === 0) { nx = side * ux; ny = 0; nz = side * uz; push = eu - side * u1; }
          else if (face === 1) { nx = side * wx; ny = 0; nz = side * wz; push = ew - side * w1; }
          else { nx = 0; ny = side; nz = 0; push = side > 0 ? yhi - y1 : y1 - ylo; }
          if (push <= 0) continue;
        }
        this.hitWall(body, i, nx, ny, nz, push + WALL_SKIN, u1, w1, emit);
      }
    }
    this.wx0 = p.x;
    this.wy0 = p.y;
    this.wz0 = p.z;
  }

  /** One slab of the sweep: clips [sIn, sOut] to where a0 + t·da lies in [lo, hi]. False on a miss. */
  private slab(a0: number, da: number, lo: number, hi: number, axis: number): boolean {
    if (da > -1e-12 && da < 1e-12) return a0 >= lo && a0 <= hi;
    let ta = (lo - a0) / da;
    let tb = (hi - a0) / da;
    // Entering at lo means coming from the low side: the outward normal points down the axis.
    let side = -1;
    if (ta > tb) {
      const t = ta; ta = tb; tb = t;
      side = 1;
    }
    if (ta > this.sIn) {
      this.sIn = ta;
      this.sFace = axis;
      this.sSide = side;
    }
    if (tb < this.sOut) this.sOut = tb;
    return true;
  }

  private hitWall(
    body: DiscBody, i: number, nx: number, ny: number, nz: number, push: number, u: number, w: number, emit: FlightEmitter,
  ): void {
    const box = this.walls[i];
    const prm = WALL_PARAMS[box.kind];
    const p = body.pos;
    p.x += nx * push;
    p.y += ny * push;
    p.z += nz * push;
    const cp = body.support(-nx, -ny, -nz, tmpP);
    const vel = body.velocityAt(cp.x, cp.y, cp.z, tmpV2);
    const vn = vel.x * nx + vel.y * ny + vel.z * nz;
    if (vn < 0) {
      const V = body.speed();
      const jn = body.collide(cp.x, cp.y, cp.z, nx, ny, nz, prm.restitution, prm.friction);
      // Sliding or resting against the wall is not a hit: no spin loss, scatter, or event.
      if (jn > 0 && -vn > (this.shedOn ? WALL_SHED_RING : REST_THRESHOLD)) {
        const L = body.L;
        const dn = body.n;
        const ln = L.x * dn.x + L.y * dn.y + L.z * dn.z;
        const drop = ln * (1 - prm.spinKeep);
        L.x -= drop * dn.x; L.y -= drop * dn.y; L.z -= drop * dn.z;
        if (!this.ideal && this.wallRng) {
          const rng = this.wallRng;
          // A glancing hit is scattered less than a square one.
          const square = V > 1e-6 ? Math.min(1, -vn / V) : 1;
          const a = rng.gauss() * prm.scatter * square;
          const c = Math.cos(a), s = Math.sin(a);
          const v = body.vel;
          const vx = v.x, vz = v.z;
          v.x = c * vx + s * vz;
          v.z = -s * vx + c * vz;
          // Scatter never sends it back into the wall.
          const back = v.x * nx + v.y * ny + v.z * nz;
          if (back < 0) { v.x -= back * nx; v.y -= back * ny; v.z -= back * nz; }
          const wob = body.ixx * prm.wobble * -vn;
          L.x += wob * rng.gauss(); L.y += wob * rng.gauss(); L.z += wob * rng.gauss();
        }
        body.syncOmega();
        const k = intensityFor(-vn * 1.4);
        // A disc rattling in a gap knocks many times a second; only the first of the quiet knocks rings.
        // The first knock on each kind always rings: the callout for that kind comes from it.
        const bit = WALL_KIND_BIT[box.kind];
        if ((this.rungKinds & bit) === 0 || k >= WALL_RATTLE_QUIET || this.clock - this.rangAt >= WALL_RATTLE_GAP) {
          this.rungKinds |= bit;
          this.rangAt = this.clock;
          emit('wall', k, undefined, undefined, box.id);
        }
      }
    }
    if (ny > WALL_SHED_NY) {
      // A disc skimming a top flies on; only one the top holds is shed.
      const v = body.vel;
      if (this.shedOn || v.x * v.x + v.z * v.z < WALL_SHED_START * WALL_SHED_START) this.shed(body, box, nx, nz, u, w);
    }
  }

  /** The top of a wall never holds a disc: send it toward the nearest clear ground, where it drops. */
  private shed(body: DiscBody, box: WallBox, nx: number, nz: number, u: number, w: number): void {
    this.shedSeen = this.clock;
    if (!this.shedOn) {
      this.shedOn = true;
      this.shedTried = false;
      this.shedStart = this.clock;
      this.shedPX = body.pos.x;
      this.shedPZ = body.pos.z;
      if (this.findClear(body, box)) {
        this.shedX = this.clearDX;
        this.shedZ = this.clearDZ;
      } else {
        // Walled in for metres around: fall back to the side the contact faces, or the box's nearer side.
        let sx = nx, sz = nz;
        let sl = Math.sqrt(sx * sx + sz * sz);
        if (sl < 0.3) {
          const ux = Math.sin(box.heading), uz = -Math.cos(box.heading);
          if (box.halfLength <= WALL_PILLAR_RATIO * box.halfThickness && box.halfLength - Math.abs(u) < box.halfThickness - Math.abs(w)) {
            const sg = u >= 0 ? 1 : -1;
            sx = sg * ux; sz = sg * uz;
          } else {
            const sg = w >= 0 ? 1 : -1;
            sx = -sg * uz; sz = sg * ux;
          }
          sl = 1;
        }
        this.shedX = sx / sl;
        this.shedZ = sz / sl;
      }
    } else if (!this.shedTried && this.clock - this.shedStart > WALL_SHED_GLIDE) {
      // Caught between tops or on an edge, getting nowhere: slide it off over them.
      const t = this.clock - this.shedStart;
      const made = (body.pos.x - this.shedPX) * this.shedX + (body.pos.z - this.shedPZ) * this.shedZ;
      if (made < 0.5 * WALL_SHED_SPEED * t) {
        this.shedTried = true;
        if (this.findClear(body, box)) {
          this.gliding = true;
          this.shedX = this.clearDX;
          this.shedZ = this.clearDZ;
        }
      }
    }
    const v = body.vel;
    const sx = this.shedX, sz = this.shedZ;
    const vs = v.x * sx + v.z * sz;
    if (vs < WALL_SHED_SPEED) {
      v.x += sx * (WALL_SHED_SPEED - vs);
      v.z += sz * (WALL_SHED_SPEED - vs);
    }
  }

  /**
   * The glide: the disc moves at shed speed toward clear ground, riding on whatever tops are under
   * it, and drops once nothing is. Walls are not otherwise met until then.
   */
  private glide(body: DiscBody): void {
    const p = body.pos;
    const v = body.vel;
    v.x = this.shedX * WALL_SHED_SPEED;
    v.z = this.shedZ * WALL_SHED_SPEED;
    const ry = body.reach(body.n.y);
    const reach = body.radius + WALL_SHED_AIR * 0.5;
    const d = this.shedPlan;
    let floor = -Infinity;
    for (let j = 0, o = 0; j < this.shedCount; j++, o += SHED_STRIDE) {
      if (p.y < d[o + 6]) continue;
      if (planGap(d, o, p.x, p.z) < reach) floor = Math.max(floor, d[o + 7] + ry + WALL_SKIN);
    }
    if (floor === -Infinity) {
      this.gliding = false;
      this.shedOn = false;
    } else if (p.y < floor) {
      p.y = floor;
      if (v.y < 0) v.y = 0;
    }
    this.wx0 = p.x;
    this.wy0 = p.y;
    this.wz0 = p.z;
  }

  /**
   * Nearest clear ground from the disc, along the run of `box` or across it: the first spot where the
   * disc's footprint, with a little air, meets no box it could land on. Writes clearX/Z (the spot) and
   * clearDX/DZ (the way there). False if every way is blocked for WALL_SHED_SEARCH.
   */
  private findClear(body: DiscBody, box: WallBox): boolean {
    const p = body.pos;
    const list = this.world.wallsNear(p.x, p.z, WALL_SHED_SEARCH + body.radius + WALL_SHED_AIR, this.shedWalls);
    if (this.shedPlan.length < list.length * SHED_STRIDE) this.shedPlan = new Float64Array(Math.max(16, list.length * 2) * SHED_STRIDE);
    const d = this.shedPlan;
    for (let j = 0; j < list.length; j++) {
      const b = list[j];
      const o = j * SHED_STRIDE;
      d[o] = b.x;
      d[o + 1] = b.z;
      d[o + 2] = Math.sin(b.heading);
      d[o + 3] = -Math.cos(b.heading);
      d[o + 4] = b.halfLength;
      d[o + 5] = b.halfThickness;
      // A lintel is overhead to a disc below its underside.
      d[o + 6] = b.bottom > 0 ? b.y + b.bottom : -Infinity;
      d[o + 7] = b.y + b.top;
    }
    this.shedCount = list.length;
    const reach = body.radius + WALL_SHED_AIR;
    const ux = Math.sin(box.heading), uz = -Math.cos(box.heading);
    const v = body.vel;
    let best = Infinity, bestV = -Infinity;
    for (let k = 0; k < 4; k++) {
      // Across first, then along: (w, −w, u, −u).
      const dx = k === 0 ? -uz : k === 1 ? uz : k === 2 ? ux : -ux;
      const dz = k === 0 ? ux : k === 1 ? -ux : k === 2 ? uz : -uz;
      const along = v.x * dx + v.z * dz;
      for (let s = 0; s <= WALL_SHED_SEARCH && s <= best; s += WALL_SHED_STEP) {
        const x = p.x + dx * s, z = p.z + dz * s;
        let clear = true;
        for (let j = 0, o = 0; j < list.length && clear; j++, o += SHED_STRIDE) {
          if (p.y < d[o + 6]) continue;
          if (planGap(d, o, x, z) < reach) clear = false;
        }
        if (!clear) continue;
        // Equal ways: keep going the way it already moves.
        if (s < best - 1e-9 || along > bestV) {
          best = s;
          bestV = along;
          this.clearX = x;
          this.clearZ = z;
          this.clearDX = dx;
          this.clearDZ = dz;
        }
        break;
      }
    }
    return best < Infinity;
  }

  /**
   * At rest, a disc is never inside, on, or under a wall box. Should a throw end there anyway, ease it
   * out of a side it barely leans into, or else move it to the nearest ground clear of every box. True
   * if it moved; the simulator then settles it on the ground. Shedding makes this a last resort.
   */
  clearOfWalls(body: DiscBody): boolean {
    if (!this.hasWalls) return false;
    const p = body.pos;
    const n = body.n;
    const tol = 0.002;
    let moved = false;
    for (let pass = 0; pass < 4; pass++) {
      let eased = false;
      for (const b of this.world.wallsNear(p.x, p.z, body.radius + 0.5, restWalls)) {
        const ux = Math.sin(b.heading), uz = -Math.cos(b.heading);
        const wx = -uz, wz = ux;
        const rx = p.x - b.x, rz = p.z - b.z;
        const u = rx * ux + rz * uz;
        const w = rx * wx + rz * wz;
        const y = p.y - b.y;
        const eu = b.halfLength + body.reach(n.x * ux + n.z * uz);
        const ew = b.halfThickness + body.reach(n.x * wx + n.z * wz);
        const ry = body.reach(n.y);
        const bot = b.bottom > 0 ? b.bottom : WALL_FLOOR;
        const du = eu - Math.abs(u), dw = ew - Math.abs(w);
        if (du <= tol || dw <= tol) continue;
        if (y <= bot - ry + tol || y >= b.top + ry + 0.05) continue;
        if (y >= bot && y <= b.top && Math.min(du, dw) < WALL_REST_NUDGE) {
          if (du < dw) {
            const k = (u >= 0 ? 1 : -1) * (du + WALL_SKIN);
            p.x += ux * k; p.z += uz * k;
          } else {
            const k = (w >= 0 ? 1 : -1) * (dw + WALL_SKIN);
            p.x += wx * k; p.z += wz * k;
          }
          eased = true;
          continue;
        }
        restWalls.length = 0;
        // The search treats a lintel the disc is under as overhead; this one is in the way, so look from above it.
        const y0 = p.y;
        p.y = Math.max(p.y, b.y + b.top + ry);
        const found = this.findClear(body, b);
        p.y = y0;
        if (!found) return moved;
        p.x = this.clearX;
        p.z = this.clearZ;
        p.y = this.world.heightAt(p.x, p.z);
        if (this.hasWater && p.y < this.world.waterLevelAt(p.x, p.z)) {
          this.inWater = true;
          this.enteredWater = true;
        }
        return true;
      }
      restWalls.length = 0;
      if (!eased) break;
      moved = true;
    }
    return moved;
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
const restWalls: WallBox[] = [];

/** Per-box numbers for a shed: center x and z, run direction x and z, half length, half thickness, lintel underside, top. */
const SHED_STRIDE = 8;

/** Distance in plan from a point to a footprint cached at `o` in a shed plan (0 inside). */
function planGap(d: Float64Array, o: number, x: number, z: number): number {
  const ux = d[o + 2], uz = d[o + 3];
  const rx = x - d[o], rz = z - d[o + 1];
  const u = Math.abs(rx * ux + rz * uz) - d[o + 4];
  const w = Math.abs(rx * uz - rz * ux) - d[o + 5];
  if (u <= 0) return w > 0 ? w : 0;
  if (w <= 0) return u;
  return Math.sqrt(u * u + w * w);
}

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
  garry: { fork: 0.3, apex: 1.64, flare: 0.3, flareLen: 0.05 },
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
