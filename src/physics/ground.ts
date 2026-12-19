/**
 * Ground contact (DESIGN §5). Rim points against world.heightAt and normalAt, solved with
 * sequential impulses: restitution on the normal, Coulomb friction at each contact point (rim
 * spin included), then a per-surface drag while sliding or rolling and a plough on impact.
 * Skips, slides, edge rolls, and rollers all come out of this; there are no special cases.
 */
import { surfaceProps } from '../core/constants';
import type { Rng } from '../core/rng';
import type { HoleWorld, SurfaceProps, SurfaceType, Vec3 } from '../core/types';
import { REST_THRESHOLD, type DiscBody } from './colliders';

/** Rim samples. The first is the lowest point; the rest matter when the disc is nearly flat. */
const POINTS = 4;
const ITERATIONS = 4;
/** Contacts within this gap (m) join the solve, so a fast approach cannot tunnel. */
const SPECULATIVE = 0.01;
/** Penetration left uncorrected (m). */
const SLOP = 0.0005;
/**
 * Contact model numbers. SURFACE_PROPS.drag is the fraction of speed lost per meter of travel in
 * contact (1/m): dv/ds = −drag × share × v, where share is how much of the disc is in the surface.
 * Tools may override fields to explore; game code must not.
 */
export const GROUND_PARAMS = {
  /** Share of the surface drag felt on the rim (on edge) versus flat (1). */
  rollShare: 0.04,
  /** Rolling resistance on the rim, as a fraction of g. */
  rollResist: 0.06,
  /**
   * An impact ploughs through the surface for this many meters per m/s of approach speed, losing
   * tangential speed and spin at the surface's drag. Soft ground eats a landing; hardpan skips.
   */
  plough: 0.15,
  /** Below this speed a touching disc settles quickly; grass grabs it. */
  settleSpeed: 1.2,
  settleDamp: 5,
  /**
   * Uneven grass: seeded angular kicks (N m s per √s) while the disc runs on its rim, so a roller
   * wanders and eventually falls instead of balancing forever on a perfect plane.
   */
  jitter: 0.008,
};

export interface ContactInfo {
  touching: boolean;
  /** Approach speed along the ground normal before the solve (m/s), 0 if separating. */
  impactSpeed: number;
  /** |n · N|: 1 flat on the ground, 0 on edge. */
  flatness: number;
  /** Largest contact-point slip after the solve (m/s). */
  slip: number;
  surface: SurfaceType;
  /** Ground normal under the disc. */
  normal: Vec3;
}

export function createContactInfo(): ContactInfo {
  return { touching: false, impactSpeed: 0, flatness: 1, slip: 0, surface: 'fairway', normal: { x: 0, y: 1, z: 0 } };
}

/** Reused per simulation. Holds scratch arrays so a step allocates nothing. */
export class GroundSolver {
  private readonly rx = new Float64Array(POINTS);
  private readonly ry = new Float64Array(POINTS);
  private readonly rz = new Float64Array(POINTS);
  private readonly depth = new Float64Array(POINTS);
  private readonly target = new Float64Array(POINTS);
  private readonly kn = new Float64Array(POINTS);
  private readonly jn = new Float64Array(POINTS);
  private readonly fx = new Float64Array(POINTS);
  private readonly fy = new Float64Array(POINTS);
  private readonly fz = new Float64Array(POINTS);
  private readonly active = new Uint8Array(POINTS);
  private readonly world: HoleWorld;

  constructor(world: HoleWorld) {
    this.world = world;
  }

  /**
   * Resolve ground contact for one step. Cheap early-out when the disc is clearly above ground.
   * `groundY` is world.heightAt under the center, already sampled by the caller.
   */
  solve(body: DiscBody, groundY: number, dt: number, gravity: number, rng: Rng, out: ContactInfo): boolean {
    out.touching = false;
    out.impactSpeed = 0;
    out.slip = 0;
    const p = body.pos;
    const R = body.radius;
    const hh = body.halfHeight;
    if (p.y - groundY > R + hh + SPECULATIVE + 0.05) return false;

    const world = this.world;
    const N = world.normalAt(p.x, p.z, out.normal);
    const n = body.n;
    const nN = n.x * N.x + n.y * N.y + n.z * N.z;
    out.flatness = Math.abs(nN);
    // t̂: in-plane direction up the slope of the disc; the lowest rim point is toward −t̂.
    let tx = N.x - nN * n.x;
    let ty = N.y - nN * n.y;
    let tz = N.z - nN * n.z;
    let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl < 1e-9) {
      // Exactly flat: any in-plane direction will do.
      tx = n.y; ty = -n.x; tz = 0;
      tl = Math.sqrt(tx * tx + ty * ty);
      if (tl < 1e-9) { tx = 0; ty = n.z; tz = -n.y; tl = Math.sqrt(ty * ty + tz * tz); }
    }
    tx /= tl; ty /= tl; tz /= tl;
    // b̂ = ±(n × t̂) completes the in-plane basis. The sign follows the spin so a mirrored throw
    // visits the rim points in the mirrored order, and sequential impulses mirror exactly.
    const L = body.L;
    const hand = L.x * n.x + L.y * n.y + L.z * n.z < 0 ? -1 : 1;
    const bx = hand * (n.y * tz - n.z * ty);
    const by = hand * (n.z * tx - n.x * tz);
    const bz = hand * (n.x * ty - n.y * tx);
    // Rounded rim (see DiscBody.support): ring of radius R − h/2, then h/2 toward the ground.
    const ring = R - hh;

    let any = false;
    let maxDepth = -Infinity;
    for (let k = 0; k < POINTS; k++) {
      // 0°, 180°, 90°, 270° from the lowest point.
      const c = k === 0 ? 1 : k === 1 ? -1 : 0;
      const sn = k === 2 ? 1 : k === 3 ? -1 : 0;
      const ox = ring * (-tx * c + bx * sn) - hh * N.x;
      const oy = ring * (-ty * c + by * sn) - hh * N.y;
      const oz = ring * (-tz * c + bz * sn) - hh * N.z;
      const px = p.x + ox, py = p.y + oy, pz = p.z + oz;
      const gy = k === 0 || out.flatness > 0.5 ? world.heightAt(px, pz) : groundY;
      const d = (gy - py) * N.y;
      this.active[k] = 0;
      if (d < -SPECULATIVE) continue;
      this.active[k] = 1;
      any = true;
      this.rx[k] = ox; this.ry[k] = oy; this.rz[k] = oz;
      this.depth[k] = d;
      if (d > maxDepth) maxDepth = d;
    }
    if (!any) return false;

    // Targets and effective masses before any impulse.
    const v = body.vel;
    const w = body.omega;
    let touching = false;
    for (let k = 0; k < POINTS; k++) {
      if (!this.active[k]) continue;
      const rx = this.rx[k], ry = this.ry[k], rz = this.rz[k];
      const vcx = v.x + w.y * rz - w.z * ry;
      const vcy = v.y + w.z * rx - w.x * rz;
      const vcz = v.z + w.x * ry - w.y * rx;
      const vn = vcx * N.x + vcy * N.y + vcz * N.z;
      const d = this.depth[k];
      if (d < 0) {
        // A gap: allow closing it this step, push back only on what would overshoot.
        this.target[k] = d / dt;
      } else {
        touching = true;
        this.target[k] = 0;
      }
      if (-vn > out.impactSpeed && (d >= 0 || vn * dt < d)) out.impactSpeed = -vn;
      this.kn[k] = body.invMassAlong(rx, ry, rz, N.x, N.y, N.z);
      this.jn[k] = 0;
      this.fx[k] = 0; this.fy[k] = 0; this.fz[k] = 0;
    }

    const surface = world.surfaceAt(p.x, p.z);
    out.surface = surface;
    const props: SurfaceProps = surfaceProps(world.theme, surface);
    const e = out.impactSpeed > REST_THRESHOLD ? props.restitution : 0;
    for (let k = 0; k < POINTS; k++) {
      if (!this.active[k] || this.depth[k] < 0) continue;
      const rx = this.rx[k], ry = this.ry[k], rz = this.rz[k];
      const vn = (v.x + w.y * rz - w.z * ry) * N.x + (v.y + w.z * rx - w.x * rz) * N.y + (v.z + w.x * ry - w.y * rx) * N.z;
      if (vn < 0) this.target[k] = -e * vn;
    }

    const mu = props.friction;
    for (let it = 0; it < ITERATIONS; it++) {
      for (let k = 0; k < POINTS; k++) {
        if (!this.active[k]) continue;
        const rx = this.rx[k], ry = this.ry[k], rz = this.rz[k];
        // Normal.
        let vcx = v.x + w.y * rz - w.z * ry;
        let vcy = v.y + w.z * rx - w.x * rz;
        let vcz = v.z + w.x * ry - w.y * rx;
        const vn = vcx * N.x + vcy * N.y + vcz * N.z;
        let dj = (this.target[k] - vn) / this.kn[k];
        const acc = this.jn[k] + dj > 0 ? this.jn[k] + dj : 0;
        dj = acc - this.jn[k];
        this.jn[k] = acc;
        if (dj !== 0) {
          body.applyImpulse(p.x + rx, p.y + ry, p.z + rz, dj * N.x, dj * N.y, dj * N.z);
          vcx = v.x + w.y * rz - w.z * ry;
          vcy = v.y + w.z * rx - w.x * rz;
          vcz = v.z + w.x * ry - w.y * rx;
        }
        if (acc <= 0) continue;
        touching = true;
        // Friction: drive the tangential slip toward zero inside the Coulomb cone.
        const vn2 = vcx * N.x + vcy * N.y + vcz * N.z;
        const stx = vcx - vn2 * N.x;
        const sty = vcy - vn2 * N.y;
        const stz = vcz - vn2 * N.z;
        const st = Math.sqrt(stx * stx + sty * sty + stz * stz);
        if (st < 1e-9) continue;
        const ux = stx / st, uy = sty / st, uz = stz / st;
        const kt = body.invMassAlong(rx, ry, rz, ux, uy, uz);
        let nfx = this.fx[k] - (st / kt) * ux;
        let nfy = this.fy[k] - (st / kt) * uy;
        let nfz = this.fz[k] - (st / kt) * uz;
        const cap = mu * acc;
        const fl = Math.sqrt(nfx * nfx + nfy * nfy + nfz * nfz);
        if (fl > cap) {
          const sc = cap / fl;
          nfx *= sc; nfy *= sc; nfz *= sc;
        }
        const djx = nfx - this.fx[k], djy = nfy - this.fy[k], djz = nfz - this.fz[k];
        this.fx[k] = nfx; this.fy[k] = nfy; this.fz[k] = nfz;
        body.applyImpulse(p.x + rx, p.y + ry, p.z + rz, djx, djy, djz);
      }
    }

    // Push out of the ground.
    if (maxDepth > SLOP) {
      const c = maxDepth - SLOP;
      p.x += N.x * c; p.y += N.y * c; p.z += N.z * c;
    }
    if (!touching) return false;
    out.touching = true;

    // Slip after the solve, for edge-roll detection.
    let slip = 0;
    for (let k = 0; k < POINTS; k++) {
      if (!this.active[k] || this.jn[k] <= 0) continue;
      const rx = this.rx[k], ry = this.ry[k], rz = this.rz[k];
      const vcx = v.x + w.y * rz - w.z * ry;
      const vcy = v.y + w.z * rx - w.x * rz;
      const vcz = v.z + w.x * ry - w.y * rx;
      const vn = vcx * N.x + vcy * N.y + vcz * N.z;
      const sx = vcx - vn * N.x, sy = vcy - vn * N.y, sz = vcz - vn * N.z;
      const sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (sl > slip) slip = sl;
    }
    out.slip = slip;

    // Surface drag, scaled by how much of the disc is in the grass.
    const G = GROUND_PARAMS;
    const f = out.flatness;
    // More of the disc is in the surface the flatter it lies.
    const f2 = f * f;
    const share = G.rollShare + (1 - G.rollShare) * f2;
    const vN = v.x * N.x + v.y * N.y + v.z * N.z;
    const vtx = v.x - vN * N.x, vty = v.y - vN * N.y, vtz = v.z - vN * N.z;
    const vt = Math.sqrt(vtx * vtx + vty * vty + vtz * vtz);
    let keep = 1 - props.drag * share * vt * dt;
    // Rolling resistance on the rim grows as the disc leans and scrubs.
    if (vt > 1e-6) keep -= (G.rollResist * gravity * (1 + 3 * f) * (1 - f2) * dt) / vt;
    if (out.impactSpeed > REST_THRESHOLD) keep *= Math.exp(-props.drag * share * G.plough * out.impactSpeed);
    const speed = body.speed();
    if (speed < G.settleSpeed) keep -= G.settleDamp * (1 - speed / G.settleSpeed) * dt;
    if (keep < 0) keep = 0;
    v.x -= vtx * (1 - keep);
    v.y -= vty * (1 - keep);
    v.z -= vtz * (1 - keep);
    // The same drag on rotation keeps a rolling disc rolling, and spins a flat one down.
    L.x *= keep; L.y *= keep; L.z *= keep;
    if (f < 0.8 && vt > 0.3 && G.jitter > 0) {
      // About the ground normal and the line of travel; signed by the spin so mirrors stay exact.
      const k = hand * G.jitter * Math.sqrt(dt);
      const a = k * rng.gauss();
      const b = k * rng.gauss();
      const iv = 1 / vt;
      L.x += a * N.x + b * vtx * iv;
      L.y += a * N.y + b * vty * iv;
      L.z += a * N.z + b * vtz * iv;
    }
    body.syncOmega();
    return true;
  }
}
