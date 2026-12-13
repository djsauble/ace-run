/**
 * Disc aerodynamics (DESIGN §5). Flight numbers map to lift, drag, and pitching-moment
 * coefficients; `aeroStep` turns them into a world force and torque on the body.
 *
 * Turn and fade are not scripted. A negative pitching moment at low angle of attack precesses
 * into a roll toward the turn side; a positive one at high angle rolls toward the fade side.
 * Which one wins at any moment depends on airspeed, because a slower disc flies at a higher angle
 * to hold itself up. That is also why fast discs act overstable for slow arms.
 */
import { AIR_DENSITY } from '../core/constants';
import type { DiscDef, Vec3 } from '../core/types';
import type { DiscBody } from './colliders';

export interface AeroCoeffs {
  /** Planform area (m²) and diameter (m). */
  area: number;
  diameter: number;
  /** Lift: CL = cl0 + cla α + cla2 α|α|, easing into a flat-plate curve around `stall`. */
  cl0: number;
  cla: number;
  cla2: number;
  stall: number;
  stallWidth: number;
  /** Drag: CD = cd0 + cda (α − alpha0)², blended with a flat plate at large angles. */
  cd0: number;
  cda: number;
  alpha0: number;
  /**
   * Pitching moment: cm0 + cma α + cmFade × ramp(α − fadeKnee). Positive lifts the nose. The ramp
   * eases in over `fadeEase` rad, then rises linearly, so fade is a steeper slope at high α.
   */
  cm0: number;
  cma: number;
  cmFade: number;
  fadeKnee: number;
  fadeEase: number;
}

/**
 * Coefficient model. Starting magnitudes come from published disc wind-tunnel work, then were
 * calibrated against DESIGN §5 with the flight lab. Tools may override fields to explore; game
 * code must not.
 */
export const AERO_PARAMS = {
  cd0Base: 0.06257669538209552,
  cd0PerSpeed: 0.002721560905710929,
  cd0PerGlide: 0.001080606659800149,
  cda: 1.3669488728410153,
  cdaPerSpeed: -0.005230826071626801,
  cdaPerGlide: -0.04061807008756001,
  claBase: 2.661471880843051,
  claPerGlide: 0.06619527236644392,
  /** Bend in the lift curve (per rad²); negative flattens it toward stall. */
  cla2: -2.818634595455681,
  claPerSpeed: 0.042103832938312824,
  cl0Base: 0.19161456998110982,
  cl0PerGlide: 0.007060479872408007,
  cl0PerSpeed: 0.008880722445865427,
  /** Curvature in speed rating, about speed 7. */
  cl0PerSpeed2: -7.297825688703337e-05,
  stallBase: 0.48523422470180505,
  /** Half-width of the blend into the flat-plate curve (rad). */
  stallWidth: 0.13264911147930059,
  stallPerSpeed: 0.013534636007310676,
  cm0Base: -0.0007109919533453309,
  cm0PerTurn: 0.0013215103800192113,
  cm0PerSpeed: -0.00039835913992922195,
  cm0PerSpeed2: -8.220096253636517e-05,
  /** How the weight of the turn number shifts with speed rating. */
  cm0TurnSpeed: -0.00020355403310905396,
  cma: 0.15653182091588846,
  cmaPerSpeed: 0.0006844173583178891,
  cmFadeBase: -0.0010019022315442615,
  cmFadePerFade: 0.0423023308959522,
  fadeKnee: -0.014169120653973738,
  /** Width of the ease into the fade slope (rad). */
  fadeEase: 0.0030143955562577274,
  /** Pitch and roll rate damping, and spin decay: torque = −k ρ (V + 1) A d² ω. */
  rateDamp: 0.04399841996332441,
  spinDamp: 0.0005542226397351873,
  /** Wobble (nutation angle, rad) costs drag and stability while it lasts. */
  wobbleDrag: 2.0,
  wobbleTurn: 0.06,
  wobbleLift: 4,
};

/** Spin rates (rad/s) over which nutation starts to count as wobble. */
const WOBBLE_SPIN_MIN = 5;
const WOBBLE_SPIN_FULL = 30;

/** Flat plate at large angles: CN ≈ 1.2 sin α. */
const PLATE_CN = 1.2;

export function aeroCoeffs(disc: DiscDef): AeroCoeffs {
  const S = disc.speed;
  const G = disc.glide;
  const T = disc.turn;
  const F = disc.fade;
  const P = AERO_PARAMS;
  const r = disc.diameterM / 2;
  const cla = P.claBase + P.claPerGlide * (G - 5) - P.claPerSpeed * S;
  const s7 = S - 7;
  const cl0 = P.cl0Base + P.cl0PerGlide * (G - 5) - P.cl0PerSpeed * S + P.cl0PerSpeed2 * s7 * s7;
  return {
    area: Math.PI * r * r,
    diameter: disc.diameterM,
    cl0,
    cla,
    cla2: P.cla2,
    stall: P.stallBase - P.stallPerSpeed * (S - 7),
    stallWidth: P.stallWidth,
    cd0: P.cd0Base - P.cd0PerSpeed * S + P.cd0PerGlide * (G - 5),
    cda: P.cda + P.cdaPerSpeed * S + P.cdaPerGlide * (G - 5),
    alpha0: cla > 1e-6 ? -cl0 / cla : 0,
    cm0: P.cm0Base + P.cm0PerTurn * T + P.cm0PerSpeed * S + P.cm0PerSpeed2 * s7 * s7 + P.cm0TurnSpeed * T * s7,
    cma: P.cma + P.cmaPerSpeed * S,
    cmFade: P.cmFadeBase + P.cmFadePerFade * F,
    fadeKnee: P.fadeKnee,
    fadeEase: P.fadeEase,
  };
}

export interface CoeffOut {
  cl: number;
  cd: number;
  cm: number;
}

/** Coefficients at angle of attack α (rad, −π/2..π/2). */
export function evalCoeffs(c: AeroCoeffs, alpha: number, out: CoeffOut): CoeffOut {
  return coeffsAt(c, alpha, Math.sin(alpha), Math.cos(alpha), out);
}

/** evalCoeffs with sin α and cos α already known. */
function coeffsAt(c: AeroCoeffs, alpha: number, sa: number, ca: number, out: CoeffOut): CoeffOut {
  const abs = alpha < 0 ? -alpha : alpha;
  // Soft stall: ease from the attached-flow curve to a flat plate around `stall`.
  const w = smoothRange(c.stall - c.stallWidth, c.stall + c.stallWidth, abs);
  const clLin = c.cl0 + c.cla * alpha + c.cla2 * alpha * abs;
  const clPlate = PLATE_CN * sa * ca;
  out.cl = clLin + (clPlate - clLin) * w;
  const da = alpha - c.alpha0;
  const cdLin = c.cd0 + c.cda * da * da;
  const cdPlate = c.cd0 + PLATE_CN * sa * sa;
  out.cd = cdLin + (cdPlate - cdLin) * w;
  let cm = c.cm0 + c.cma * alpha;
  const e = alpha - c.fadeKnee;
  const ease = c.fadeEase;
  if (e > 0) cm += c.cmFade * (e < ease ? (e * e) / (2 * ease) : e - ease / 2);
  // The center of pressure comes back to the middle as the disc falls flat.
  out.cm = cm * (1 - smoothRange(0.7, 1.4, abs));
  return out;
}

function smoothRange(e0: number, e1: number, x: number): number {
  if (x <= e0) return 0;
  if (x >= e1) return 1;
  const t = (x - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}

export interface AeroOut {
  fx: number; fy: number; fz: number;
  tx: number; ty: number; tz: number;
  /** Airspeed (m/s) and angle of attack (rad), for diagnostics. */
  airspeed: number;
  alpha: number;
}

export function createAeroOut(): AeroOut {
  return { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, airspeed: 0, alpha: 0 };
}

const co: CoeffOut = { cl: 0, cd: 0, cm: 0 };

/** Aerodynamic force and torque on the body in air moving at `wind`. Writes `out`, allocates nothing. */
export function aeroStep(c: AeroCoeffs, body: DiscBody, wind: Vec3, out: AeroOut): AeroOut {
  const v = body.vel;
  const n = body.n;
  const w = body.omega;
  const ux = v.x - wind.x;
  const uy = v.y - wind.y;
  const uz = v.z - wind.z;
  const V2 = ux * ux + uy * uy + uz * uz;
  out.fx = 0; out.fy = 0; out.fz = 0;
  out.tx = 0; out.ty = 0; out.tz = 0;
  out.airspeed = 0;
  out.alpha = 0;

  // Rate damping and spin decay, both from the air moving past.
  const V = Math.sqrt(V2);
  const wn = w.x * n.x + w.y * n.y + w.z * n.z;
  const wpx = w.x - wn * n.x;
  const wpy = w.y - wn * n.y;
  const wpz = w.z - wn * n.z;
  const dampBase = AIR_DENSITY * (V + 1) * c.area * c.diameter * c.diameter;
  const kd = AERO_PARAMS.rateDamp * dampBase;
  const ks = AERO_PARAMS.spinDamp * dampBase;
  out.tx = -kd * wpx - ks * wn * n.x;
  out.ty = -kd * wpy - ks * wn * n.y;
  out.tz = -kd * wpz - ks * wn * n.z;
  if (V < 1e-6) return out;

  const inv = 1 / V;
  const hx = ux * inv, hy = uy * inv, hz = uz * inv;
  let sa = -(hx * n.x + hy * n.y + hz * n.z);
  if (sa > 1) sa = 1;
  else if (sa < -1) sa = -1;
  const alpha = Math.asin(sa);
  const ca = Math.sqrt(1 - sa * sa);
  out.airspeed = V;
  out.alpha = alpha;

  // Wobble: how far the spin axis sits off the angular momentum (rad, small-angle). Only a
  // spinning disc nutates; a slow or tumbling one has no meaningful wobble.
  const L = body.L;
  const Lm = Math.sqrt(L.x * L.x + L.y * L.y + L.z * L.z);
  const Ldn = L.x * n.x + L.y * n.y + L.z * n.z;
  const spinRate = (Ldn < 0 ? -Ldn : Ldn) * body.invIzz;
  let wob = 0;
  if (spinRate > WOBBLE_SPIN_MIN) {
    wob = 1 - (Ldn < 0 ? -Ldn : Ldn) / Lm;
    wob = wob > 0 ? Math.sqrt(2 * wob) : 0;
    if (spinRate < WOBBLE_SPIN_FULL) wob *= (spinRate - WOBBLE_SPIN_MIN) / (WOBBLE_SPIN_FULL - WOBBLE_SPIN_MIN);
  }

  coeffsAt(c, alpha, sa, ca, co);
  const qA = 0.5 * AIR_DENSITY * V2 * c.area;
  const cd = co.cd + AERO_PARAMS.wobbleDrag * wob * wob;
  const cm = co.cm - AERO_PARAMS.wobbleTurn * wob;

  // Drag against the airflow.
  const D = qA * cd;
  out.fx -= D * hx;
  out.fy -= D * hy;
  out.fz -= D * hz;

  if (ca > 1e-6) {
    // Lift along the part of n perpendicular to the airflow: (n + sin α û) / cos α.
    const Lf = (qA * co.cl) / (ca * (1 + AERO_PARAMS.wobbleLift * wob));
    out.fx += Lf * (n.x + sa * hx);
    out.fy += Lf * (n.y + sa * hy);
    out.fz += Lf * (n.z + sa * hz);
    // Pitching moment about (û × n) / cos α, the in-plane axis across the airflow. Positive lifts the nose.
    const M = (qA * c.diameter * cm) / ca;
    out.tx += M * (hy * n.z - hz * n.y);
    out.ty += M * (hz * n.x - hx * n.z);
    out.tz += M * (hx * n.y - hy * n.x);
  }
  return out;
}
