/**
 * The basket (DESIGN §5), plugged into the simulator through the BodyCollider seam.
 *
 * The pole, band, and tray are rigid. The band is a solid drum with a closed top, so a disc can
 * land on it and stay there, not holed. The tray is a thin wire shell with a floor and a rolled
 * rim. The chains are two curtains of strands; each strand is a light mass on a soft spring that
 * turns stiff once its slack is used up. A disc that pushes into the chains hands its momentum to
 * the strands it meets, the damped strands soak it up, and friction at the rim (spin included)
 * drags the disc along them. A straight hit stalls and drops into the tray. A fast or glancing one
 * can shove the strands aside and cut through or spit out. Each strand also adds a little seeded
 * sideways scatter on first touch.
 */
import { BASKET } from '../core/constants';
import type { Rng } from '../core/rng';
import type { HoleWorld, Vec3 } from '../core/types';
import type { BodyCollider, DiscBody, FlightEmitter } from './colliders';

/**
 * Basket physics. The chain numbers were fitted by a seeded random search against the DESIGN §5
 * catch targets (see basket-catch.test.ts). Tools may override fields to explore; game code must not.
 * Strand counts and slack are read when a collider is built, so use createBasketColliderUncached
 * after changing them.
 */
export const BASKET_PARAMS = {
  outerStrands: 24,
  innerStrands: 12,
  /**
   * Chains hang slack, so they stay out wide below the band before curving in to the collar:
   * radius = bottom + (top − bottom) × frac^chainSag, where frac runs 0 at the collar to 1 at the band.
   */
  chainSag: 0.4,
  /** Half the width of a chain strand (m). */
  strandRadius: 0.006,
  /** Strand mass the disc has to move (kg). */
  strandMass: 0.049,
  /** Restoring spring within the slack (N/m), and its damping (N s/m). */
  strandSpring: 7.4,
  strandDamp: 0.4,
  /**
   * How far a strand can be pushed before it goes taut (m), outer and inner. A taut chain gives
   * nothing back: the push along it is lost, as with a rope.
   */
  slackOuter: 0.166,
  slackInner: 0.12,
  /** Friction between the disc rim and a strand. */
  chainFriction: 0.146,
  /** Most force (N) a taut strand holds before it slides around the rim and lets the disc by. */
  strandGrip: 18.7,
  /**
   * Tangled chains drag the disc's horizontal motion and its spin: 1/s for each strand touching
   * it. Fast discs blow the chains aside before they wrap: the drag fades above wrapSpeed (m/s).
   */
  wrapDrag: 40,
  wrapSpin: 7.4,
  /** How far a strand's push turns from the rim normal toward straight back against the travel, 0..1. */
  wrapBlend: 0.74,
  wrapSpeed: 11.2,
  /** Seeded spread of each strand's angle, as a fraction of the spacing. */
  strandJitter: 0.3,
  /** Sideways velocity kick on first touch of a strand, one sigma, as a fraction of speed. */
  scatter: 0.095,
  poleRestitution: 0.06,
  poleFriction: 0.25,
  bandRestitution: 0.35,
  bandFriction: 0.3,
  trayRestitution: 0.2,
  trayFriction: 0.5,
  /** Wire wall thickness (m) and the radius of the rolled rim (m). */
  wallThickness: 0.012,
  rimTube: 0.006,
  /** Bottom of the cage's outer wall, height above the ground (m). */
  cageBottom: 0.55,
  /** Spin decay (1/s) while lying on the band top or the tray floor. */
  restSpinDamp: 6,
  /** Inside the basket, sideways motion slower than shelterSpeed (m/s) dies at shelterDrag (1/s). */
  shelterSpeed: 2.8,
  shelterDrag: 4.5,
  /** Share of the air's sideways push that a slow disc inside the basket does not feel, 0..1. */
  windShelter: 1,
  /** Holed once the disc sits over the tray, under the band, slower than holdSpeed (m/s) for holdTime (s). */
  holdSpeed: 0.6,
  holdTime: 0.12,
  /** Held in the chains: slower than this (m/s) inside the chain cone for this long (s). */
  hangSpeed: 0.3,
  hangTime: 0.2,
  /** Least time (s) between two events of the same kind. */
  eventGap: 0.08,
  /** Impact speed (m/s) under which rigid parts make no event. */
  eventSpeed: 0.5,
};

const B = BASKET;
const FLOOR = B.trayRimHeight - B.trayDepth;
const CHAIN_SPAN = B.chainTopHeight - B.chainBottomHeight;
/** Horizontal reach (m) beyond which the disc cannot touch anything. */
const NEAR = B.trayRadius + 0.2;
/** A strand this close to its slack (squared fraction) counts as taut. */
const TAUT = 0.95 * 0.95;

type EventKind = 'chains' | 'cage' | 'pole' | 'band';

class BasketCollider implements BodyCollider {
  private readonly bx: number;
  private readonly by: number;
  private readonly bz: number;
  private readonly n: number;
  private readonly angle: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rTop: Float64Array;
  private readonly rBot: Float64Array;
  private readonly slack: Float64Array;
  /** Strand displacement and velocity at the contact height, horizontal. */
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly ux: Float64Array;
  private readonly uz: Float64Array;
  /** Time of the last touch, for first-touch scatter. */
  private readonly touchT: Float64Array;
  private strandsMoving = false;
  private jittered = false;
  private holdTimer = 0;
  /** Horizontal velocity as this collider left it last step, for the wind shelter. */
  private lastVx = 0;
  private lastVz = 0;
  private lastValid = false;
  private hangTimer = 0;
  private readonly lastEvent: Record<EventKind, number> = { chains: -1, cage: -1, pole: -1, band: -1 };

  constructor(world: HoleWorld) {
    this.bx = world.basket.x;
    this.by = world.basket.y;
    this.bz = world.basket.z;
    const P = BASKET_PARAMS;
    this.n = P.outerStrands + P.innerStrands;
    const n = this.n;
    this.angle = new Float64Array(n);
    this.cos = new Float64Array(n);
    this.sin = new Float64Array(n);
    this.rTop = new Float64Array(n);
    this.rBot = new Float64Array(n);
    this.slack = new Float64Array(n);
    this.dx = new Float64Array(n);
    this.dz = new Float64Array(n);
    this.ux = new Float64Array(n);
    this.uz = new Float64Array(n);
    this.touchT = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const outer = i < P.outerStrands;
      const k = outer ? i : i - P.outerStrands;
      const count = outer ? P.outerStrands : P.innerStrands;
      // The inner set sits between the outer strands.
      this.angle[i] = ((k + (outer ? 0 : 0.5)) / count) * Math.PI * 2;
      this.rTop[i] = outer ? B.chainTopRadius : B.innerChainTopRadius;
      this.rBot[i] = B.chainBottomRadius;
      this.slack[i] = outer ? P.slackOuter : P.slackInner;
    }
    this.reset();
  }

  reset(): void {
    this.dx.fill(0);
    this.dz.fill(0);
    this.ux.fill(0);
    this.uz.fill(0);
    this.touchT.fill(-1);
    this.strandsMoving = false;
    this.jittered = false;
    this.holdTimer = 0;
    this.hangTimer = 0;
    this.lastValid = false;
    this.lastEvent.chains = -1;
    this.lastEvent.cage = -1;
    this.lastEvent.pole = -1;
    this.lastEvent.band = -1;
    for (let i = 0; i < this.n; i++) {
      this.cos[i] = Math.cos(this.angle[i]);
      this.sin[i] = Math.sin(this.angle[i]);
    }
  }

  step(body: DiscBody, dt: number, t: number, rng: Rng, emit: FlightEmitter): boolean {
    const p = body.pos;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const ly = p.y - this.by;
    const R = body.radius;
    const near = NEAR + R;
    if (lx * lx + lz * lz > near * near || ly > B.bandTop + R + 0.05 || ly < -0.05) {
      if (this.strandsMoving) this.relax(dt);
      this.holdTimer = 0;
      this.hangTimer = 0;
      this.lastValid = false;
      return false;
    }
    if (!this.jittered) this.jitter(rng);
    if (this.strandsMoving) this.relax(dt);
    this.shelter(body);

    const inChains = this.chains(body, dt, t, rng, emit);
    this.pole(body, t, emit);
    this.band(body, dt, t, emit);
    this.tray(body, dt, t, emit);
    const held = this.held(body, dt, inChains, emit);
    this.lastVx = body.vel.x;
    this.lastVz = body.vel.z;
    this.lastValid = true;
    return held;
  }

  /**
   * Chain hangs all around a slow disc inside the basket, so the wind cannot get at it. Take back
   * the sideways push the air gave it since our last step; rebounds off the chains are ours and stay.
   */
  private shelter(body: DiscBody): void {
    if (!this.lastValid) return;
    const P = BASKET_PARAMS;
    const p = body.pos;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const ly = p.y - this.by;
    if (lx * lx + lz * lz > B.trayRadius * B.trayRadius || ly < FLOOR || ly > B.chainTopHeight) return;
    const v = body.vel;
    if (v.x * v.x + v.z * v.z > P.shelterSpeed * P.shelterSpeed) return;
    v.x -= (v.x - this.lastVx) * P.windShelter;
    v.z -= (v.z - this.lastVz) * P.windShelter;
  }

  /* ───────────────────────────── Chains ───────────────────────────── */

  /** Chains never hang the same way twice: nudge each strand's angle once per throw. */
  private jitter(rng: Rng): void {
    this.jittered = true;
    const P = BASKET_PARAMS;
    for (let i = 0; i < this.n; i++) {
      const count = i < P.outerStrands ? P.outerStrands : P.innerStrands;
      const a = this.angle[i] + rng.range(-1, 1) * P.strandJitter * ((Math.PI * 2) / count);
      this.cos[i] = Math.cos(a);
      this.sin[i] = Math.sin(a);
    }
  }

  /** Strand springs: soft within the slack; at the slack the strand is taut and stops dead. */
  private relax(dt: number): void {
    const P = BASKET_PARAMS;
    const invM = 1 / P.strandMass;
    let moving = false;
    for (let i = 0; i < this.n; i++) {
      let dx = this.dx[i], dz = this.dz[i];
      let ux = this.ux[i], uz = this.uz[i];
      ux += (-P.strandSpring * dx - P.strandDamp * ux) * invM * dt;
      uz += (-P.strandSpring * dz - P.strandDamp * uz) * invM * dt;
      dx += ux * dt;
      dz += uz * dt;
      const S = this.slack[i];
      const d2 = dx * dx + dz * dz;
      if (d2 > S * S) {
        const d = Math.sqrt(d2);
        const ex = dx / d, ez = dz / d;
        dx = ex * S;
        dz = ez * S;
        const ur = ux * ex + uz * ez;
        if (ur > 0) {
          ux -= ur * ex;
          uz -= ur * ez;
        }
      }
      this.dx[i] = dx; this.dz[i] = dz; this.ux[i] = ux; this.uz[i] = uz;
      if (!moving && (dx * dx + dz * dz > 1e-8 || ux * ux + uz * uz > 1e-6)) moving = true;
    }
    this.strandsMoving = moving;
  }

  /** Disc against every strand it reaches. Returns true when any strand touches the disc. */
  private chains(body: DiscBody, dt: number, t: number, rng: Rng, emit: FlightEmitter): boolean {
    const P = BASKET_PARAMS;
    const p = body.pos;
    const n = body.n;
    const ly = p.y - this.by;
    // Vertical reach of the disc: its own tilt decides how tall it stands.
    const vReach = body.reach(n.y);
    if (ly + vReach < B.chainBottomHeight || ly - vReach > B.chainTopHeight) return false;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const yc = ly < B.chainBottomHeight ? B.chainBottomHeight : ly > B.chainTopHeight ? B.chainTopHeight : ly;
    const frac = Math.pow((yc - B.chainBottomHeight) / CHAIN_SPAN, P.chainSag);
    const lim = body.radius + P.strandRadius;
    const invM = 1 / P.strandMass;
    let touches = 0;
    for (let i = 0; i < this.n; i++) {
      const r = this.rBot[i] + (this.rTop[i] - this.rBot[i]) * frac;
      const sx = r * this.cos[i] + this.dx[i];
      const sz = r * this.sin[i] + this.dz[i];
      const ex = lx - sx;
      const ez = lz - sz;
      const d2 = ex * ex + ez * ez;
      if (d2 > lim * lim) continue;
      const d = Math.sqrt(d2);
      if (d < 1e-9) continue;
      // Contact normal: from the strand toward the disc center.
      const nx = ex / d, nz = ez / d;
      const pen = body.reach(nx * n.x + nz * n.z) + P.strandRadius - d;
      if (pen <= 0) continue;
      const cp = body.support(-nx, 0, -nz, tmpP);
      const rx = cp.x - p.x, ry = cp.y - p.y, rz = cp.z - p.z;
      const vc = body.velocityAt(cp.x, cp.y, cp.z, tmpV);
      // A slack strand is a free light mass pushed along the contact normal. A taut one pulls the
      // disc back toward its rest line, whichever side of the rim it touches: chains drape.
      let ax = nx, az = nz, give = invM, grip = Infinity;
      // Chains drape over the leading edge, so a strand pushes back against the travel more than a
      // rigid post at that point of the rim would.
      const vhx = body.vel.x, vhz = body.vel.z;
      const vh = Math.sqrt(vhx * vhx + vhz * vhz);
      if (vh > 1e-6 && P.wrapBlend > 0) {
        const bx = (1 - P.wrapBlend) * nx - (P.wrapBlend * vhx) / vh;
        const bz = (1 - P.wrapBlend) * nz - (P.wrapBlend * vhz) / vh;
        const bl = Math.sqrt(bx * bx + bz * bz);
        if (bl > 1e-6 && (bx * nx + bz * nz) > 0) {
          ax = bx / bl;
          az = bz / bl;
        }
      }
      const ddx = this.dx[i], ddz = this.dz[i];
      const S = this.slack[i];
      const sd2 = ddx * ddx + ddz * ddz;
      if (sd2 >= S * S * TAUT && nx * ddx + nz * ddz < 0) {
        const sd = Math.sqrt(sd2);
        ax = -ddx / sd;
        az = -ddz / sd;
        give = 0;
        grip = P.strandGrip * dt;
      }
      const vn = (vc.x - this.ux[i]) * ax + (vc.z - this.uz[i]) * az;
      if (vn < 0) {
        let jn = -vn / (body.invMassAlong(rx, ry, rz, ax, 0, az) + give);
        if (jn > grip) jn = grip;
        body.applyImpulse(cp.x, cp.y, cp.z, jn * ax, 0, jn * az);
        this.ux[i] -= jn * give * ax;
        this.uz[i] -= jn * give * az;
        // Friction along the strand and around it, rim spin included.
        body.velocityAt(cp.x, cp.y, cp.z, vc);
        let tx = vc.x - this.ux[i];
        let ty = vc.y;
        let tz = vc.z - this.uz[i];
        const vn2 = tx * ax + tz * az;
        tx -= vn2 * ax;
        tz -= vn2 * az;
        const vt = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (vt > 1e-6) {
          tx /= vt; ty /= vt; tz /= vt;
          let jt = vt / (body.invMassAlong(rx, ry, rz, tx, ty, tz) + invM * (tx * tx + tz * tz));
          const cap = P.chainFriction * jn;
          if (jt > cap) jt = cap;
          body.applyImpulse(cp.x, cp.y, cp.z, -jt * tx, -jt * ty, -jt * tz);
          this.ux[i] += jt * invM * tx;
          this.uz[i] += jt * invM * tz;
        }
      }
      // The light strand gives way; the disc does not.
      this.dx[i] -= nx * pen;
      this.dz[i] -= nz * pen;
      this.strandsMoving = true;
      if (t - this.touchT[i] > 0.05) this.firstTouch(body, t, rng, emit);
      this.touchT[i] = t;
      touches++;
    }
    if (touches > 0) {
      const v = body.vel;
      const vs = (v.x * v.x + v.z * v.z) / (P.wrapSpeed * P.wrapSpeed);
      const tangle = touches / (1 + vs * vs);
      const keep = Math.max(0, 1 - P.wrapDrag * tangle * dt);
      v.x *= keep;
      v.z *= keep;
      const L = body.L;
      const nn = body.n;
      const ln = (L.x * nn.x + L.y * nn.y + L.z * nn.z) * Math.min(1, P.wrapSpin * tangle * dt);
      L.x -= ln * nn.x; L.y -= ln * nn.y; L.z -= ln * nn.z;
      body.syncOmega();
    }
    return touches > 0;
  }

  private firstTouch(body: DiscBody, t: number, rng: Rng, emit: FlightEmitter): void {
    const v = body.vel;
    const vx = v.x, vz = v.z;
    const vh = Math.sqrt(vx * vx + vz * vz);
    const kick = rng.gauss() * BASKET_PARAMS.scatter;
    if (vh > 1e-6) {
      // Sideways, across the horizontal travel.
      v.x -= vz * kick;
      v.z += vx * kick;
    }
    this.event('chains', body.speed() / 15, t, emit);
  }

  /* ───────────────────────────── Rigid parts ───────────────────────────── */

  private pole(body: DiscBody, t: number, emit: FlightEmitter): void {
    const P = BASKET_PARAMS;
    const p = body.pos;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const d = Math.sqrt(lx * lx + lz * lz);
    if (d < 1e-9) return;
    const nx = lx / d, nz = lz / d;
    const pen = B.poleRadius + body.reach(nx * body.n.x + nz * body.n.z) - d;
    if (pen <= 0) return;
    const cp = body.support(-nx, 0, -nz, tmpP);
    const cy = cp.y - this.by;
    // Above the chains the pole is inside the band.
    if (cy < 0 || cy > B.bandBottom) return;
    p.x += nx * pen;
    p.z += nz * pen;
    this.hit(body, cp.x + nx * pen, cp.y, cp.z + nz * pen, nx, 0, nz, P.poleRestitution, P.poleFriction, 'pole', t, emit);
  }

  /** The band is a solid drum from bandBottom to bandTop with a closed lid. */
  private band(body: DiscBody, dt: number, t: number, emit: FlightEmitter): void {
    const P = BASKET_PARAMS;
    const p = body.pos;
    const ly = p.y - this.by;
    const vReach = body.reach(body.n.y);
    if (ly - vReach > B.bandTop || ly + vReach < B.bandBottom) return;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const d = Math.sqrt(lx * lx + lz * lz);
    const Rb = B.bandRadius;
    if (d > Rb + body.radius) return;
    const rx = d > 1e-9 ? lx / d : 1;
    const rz = d > 1e-9 ? lz / d : 0;

    let best = Infinity;
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;

    // Side: the disc's extreme point toward the axis.
    const s = body.support(-rx, 0, -rz, tmpP);
    const sy = s.y - this.by;
    if (sy >= B.bandBottom && sy <= B.bandTop) {
      const depth = Rb - ((s.x - this.bx) * rx + (s.z - this.bz) * rz);
      if (depth > 0 && depth < best) {
        best = depth; nx = rx; ny = 0; nz = rz; cx = s.x; cy = s.y; cz = s.z;
      }
    }
    // Lid and underside: the disc's lowest and highest points over the drum.
    const lo = this.overDrum(body, -1, rx, rz, d, tmpQ);
    if (lo) {
      const depth = B.bandTop - (lo.y - this.by);
      if (depth > 0 && depth < 0.05 && depth < best) {
        best = depth; nx = 0; ny = 1; nz = 0; cx = lo.x; cy = lo.y; cz = lo.z;
      }
    }
    const hi = this.overDrum(body, 1, rx, rz, d, tmpQ2);
    if (hi) {
      const depth = hi.y - this.by - B.bandBottom;
      if (depth > 0 && depth < 0.05 && depth < best) {
        best = depth; nx = 0; ny = -1; nz = 0; cx = hi.x; cy = hi.y; cz = hi.z;
      }
    }
    if (best === Infinity) return;
    p.x += nx * best; p.y += ny * best; p.z += nz * best;
    this.hit(body, cx + nx * best, cy + ny * best, cz + nz * best, nx, ny, nz, P.bandRestitution, P.bandFriction, 'band', t, emit);
    if (ny > 0) this.damp(body, dt);
  }

  /**
   * The disc's lowest (dir −1) or highest (dir +1) point that lies over the drum's footprint, or
   * null. Falls back from the plain support point to the part of the disc nearest the axis.
   */
  private overDrum(body: DiscBody, dir: 1 | -1, rx: number, rz: number, d: number, out: Vec3): Vec3 | null {
    const Rb = B.bandRadius;
    const s = body.support(0, dir, 0, out);
    let ox = s.x - this.bx, oz = s.z - this.bz;
    if (ox * ox + oz * oz <= Rb * Rb) return s;
    // Walk along the disc plane toward the axis.
    const n = body.n;
    let ux = -rx, uy = 0, uz = -rz;
    const un = ux * n.x + uz * n.z;
    ux -= un * n.x; uy -= un * n.y; uz -= un * n.z;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
    if (ul < 1e-9) return null;
    const core = body.radius - body.halfHeight;
    const k = Math.min(core, d / Math.max(ul, 1e-9)) / ul;
    const p = body.pos;
    out.x = p.x + ux * k;
    out.y = p.y + uy * k + dir * body.halfHeight;
    out.z = p.z + uz * k;
    ox = out.x - this.bx; oz = out.z - this.bz;
    return ox * ox + oz * oz <= Rb * Rb ? out : null;
  }

  /** Tray: floor, wire wall from either side, and the rolled rim. */
  private tray(body: DiscBody, dt: number, t: number, emit: FlightEmitter): void {
    const P = BASKET_PARAMS;
    const p = body.pos;
    const ly = p.y - this.by;
    const vReach = body.reach(body.n.y);
    if (ly - vReach > B.trayRimHeight + P.rimTube || ly + vReach < P.cageBottom) return;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const d = Math.sqrt(lx * lx + lz * lz);
    const Rt = B.trayRadius;
    const half = P.wallThickness / 2;
    const rx = d > 1e-9 ? lx / d : 1;
    const rz = d > 1e-9 ? lz / d : 0;
    const inside = d < Rt;

    if (inside) {
      // Floor.
      const s = body.support(0, -1, 0, tmpP);
      const sx = s.x - this.bx, sz = s.z - this.bz;
      const depth = FLOOR - (s.y - this.by);
      if (depth > 0 && depth < 0.06 && sx * sx + sz * sz < Rt * Rt) {
        p.y += depth;
        this.hit(body, s.x, s.y + depth, s.z, 0, 1, 0, P.trayRestitution, P.trayFriction, 'cage', t, emit);
        this.damp(body, dt);
      }
      // Wall from the inside: the disc's farthest point outward.
      const w = body.support(rx, 0, rz, tmpP);
      const wy = w.y - this.by;
      if (wy >= FLOOR - 0.02 && wy <= B.trayRimHeight) {
        const out = (w.x - this.bx) * rx + (w.z - this.bz) * rz - (Rt - half);
        if (out > 0) {
          p.x -= rx * out;
          p.z -= rz * out;
          this.hit(body, w.x - rx * out, w.y, w.z - rz * out, -rx, 0, -rz, P.trayRestitution, P.trayFriction, 'cage', t, emit);
        }
      }
    } else {
      // Wall from the outside: the disc's nearest point toward the pole.
      const w = body.support(-rx, 0, -rz, tmpP);
      const wy = w.y - this.by;
      if (wy >= P.cageBottom && wy <= B.trayRimHeight) {
        const into = Rt + half - ((w.x - this.bx) * rx + (w.z - this.bz) * rz);
        if (into > 0) {
          p.x += rx * into;
          p.z += rz * into;
          this.hit(body, w.x + rx * into, w.y, w.z + rz * into, rx, 0, rz, P.trayRestitution, P.trayFriction, 'cage', t, emit);
        }
      }
    }

    // Rim: a ring at the tray's lip. Test the ring point under the disc's center.
    const qx = this.bx + rx * Rt;
    const qy = this.by + B.trayRimHeight;
    const qz = this.bz + rz * Rt;
    const dist = pointToDisc(body, qx, qy, qz, tmpN, tmpC);
    const pen = P.rimTube - dist;
    if (pen > 0) {
      // tmpN points from the disc toward the ring; the disc moves the other way.
      const nx = -tmpN.x, ny = -tmpN.y, nz = -tmpN.z;
      p.x += nx * pen; p.y += ny * pen; p.z += nz * pen;
      this.hit(body, tmpC.x + nx * pen, tmpC.y + ny * pen, tmpC.z + nz * pen, nx, ny, nz, P.trayRestitution, P.trayFriction, 'cage', t, emit);
    }
  }

  private hit(
    body: DiscBody, px: number, py: number, pz: number, nx: number, ny: number, nz: number,
    restitution: number, friction: number, kind: EventKind, t: number, emit: FlightEmitter,
  ): void {
    const v = body.velocityAt(px, py, pz, tmpV);
    const impact = -(v.x * nx + v.y * ny + v.z * nz);
    const jn = body.collide(px, py, pz, nx, ny, nz, restitution, friction);
    if (jn > 0 && impact > BASKET_PARAMS.eventSpeed) this.event(kind, (impact * 1.4) / 25, t, emit);
  }

  /** Resting on the band top or the tray floor scrubs spin, which a single flat contact cannot. */
  private damp(body: DiscBody, dt: number): void {
    const L = body.L;
    const n = body.n;
    const k = Math.min(1, BASKET_PARAMS.restSpinDamp * dt);
    const ln = (L.x * n.x + L.y * n.y + L.z * n.z) * k;
    L.x -= ln * n.x; L.y -= ln * n.y; L.z -= ln * n.z;
    body.syncOmega();
  }

  private event(kind: EventKind, intensity: number, t: number, emit: FlightEmitter): void {
    if (this.lastEvent[kind] >= 0 && t - this.lastEvent[kind] < BASKET_PARAMS.eventGap) return;
    this.lastEvent[kind] = t;
    emit(kind, intensity);
  }

  /* ───────────────────────────── Holding ───────────────────────────── */

  private held(body: DiscBody, dt: number, inChains: boolean, emit: FlightEmitter): boolean {
    const P = BASKET_PARAMS;
    const p = body.pos;
    const lx = p.x - this.bx;
    const lz = p.z - this.bz;
    const ly = p.y - this.by;
    const d2 = lx * lx + lz * lz;
    // A slow disc inside the basket is wrapped in chain on every side, not only by the strands
    // this model draws: hold its sideways drift so a gust cannot sail it back out over the rim.
    if (d2 < B.trayRadius * B.trayRadius && ly > FLOOR && ly < B.chainTopHeight) {
      const v = body.vel;
      if (v.x * v.x + v.z * v.z < P.shelterSpeed * P.shelterSpeed) {
        const keep = Math.max(0, 1 - P.shelterDrag * dt);
        v.x *= keep;
        v.z *= keep;
      }
    }
    const speed = body.speed();
    // In the tray, on its lip, or lodged in the chains above it: anything still over the tray and under the band.
    const inTray = d2 < B.trayRadius * B.trayRadius && ly > FLOOR - 0.05 && ly < B.bandBottom;
    this.holdTimer = inTray && speed < P.holdSpeed ? this.holdTimer + dt : 0;
    const inCone = inChains && d2 < B.chainTopRadius * B.chainTopRadius && ly > B.trayRimHeight && ly < B.chainTopHeight;
    this.hangTimer = inCone && speed < P.hangSpeed ? this.hangTimer + dt : 0;
    if (this.holdTimer >= P.holdTime || this.hangTimer >= P.hangTime) {
      emit('holed', 0.3);
      return true;
    }
    return false;
  }
}

/**
 * Distance from a point to the disc's surface (negative inside), with the unit direction from
 * the disc toward the point in `normal` and the nearest disc surface point in `contact`.
 */
function pointToDisc(body: DiscBody, qx: number, qy: number, qz: number, normal: Vec3, contact: Vec3): number {
  const c = body.pos;
  const n = body.n;
  const hh = body.halfHeight;
  const core = body.radius - hh;
  const wx = qx - c.x, wy = qy - c.y, wz = qz - c.z;
  const wn = wx * n.x + wy * n.y + wz * n.z;
  let px = wx - wn * n.x, py = wy - wn * n.y, pz = wz - wn * n.z;
  const rho = Math.sqrt(px * px + py * py + pz * pz);
  if (rho > core) {
    const k = core / rho;
    px *= k; py *= k; pz *= k;
  }
  // Nearest point on the core circle, then out by the rim's ball radius.
  let vx = wx - px, vy = wy - py, vz = wz - pz;
  let dist = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (dist < 1e-9) {
    vx = n.x; vy = n.y; vz = n.z;
    dist = 1e-9;
  } else {
    vx /= dist; vy /= dist; vz /= dist;
  }
  normal.x = vx; normal.y = vy; normal.z = vz;
  contact.x = c.x + px + vx * hh;
  contact.y = c.y + py + vy * hh;
  contact.z = c.z + pz + vz * hh;
  return dist - hh;
}

const tmpP: Vec3 = { x: 0, y: 0, z: 0 };
const tmpQ: Vec3 = { x: 0, y: 0, z: 0 };
const tmpQ2: Vec3 = { x: 0, y: 0, z: 0 };
const tmpV: Vec3 = { x: 0, y: 0, z: 0 };
const tmpN: Vec3 = { x: 0, y: 0, z: 0 };
const tmpC: Vec3 = { x: 0, y: 0, z: 0 };

/** One collider per world: simulateThrow asks for it on every throw. */
const CACHE = new WeakMap<HoleWorld, BasketCollider>();

export function createBasketCollider(world: HoleWorld): BodyCollider {
  let c = CACHE.get(world);
  if (!c) {
    c = new BasketCollider(world);
    CACHE.set(world, c);
  }
  return c;
}

/** A fresh collider that no other simulation shares. For tools that run several at once. */
export function createBasketColliderUncached(world: HoleWorld): BodyCollider {
  return new BasketCollider(world);
}
