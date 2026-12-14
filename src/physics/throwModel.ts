/**
 * Throw model (DESIGN §6): intent (ShotSetup) plus execution (SwingResult), the golfer, the lie,
 * and the difficulty become a ReleaseState. Every number comes from TUNING.throw and TUNING.putt.
 * The orientation is built by releaseFromAngles in sim.ts, so these angles mean exactly what the
 * flight simulator means by them.
 */
import { RELEASE_HEIGHT, RELEASE_HEIGHT_REF_M } from '../core/constants';
import { degToRad, dirToHeading, radToDeg } from '../core/math';
import { createRng } from '../core/rng';
import type {
  DiscDef, GolferDef, Handedness, ReleaseInput, ReleaseState, ShotSetup, ShotType, SwingResult, ThrowStyle, Vec3,
} from '../core/types';
import { TUNING } from '../tuning';
import { releaseFromAngles, type ReleaseAngles } from './sim';

/* ───────────────────────────── Small helpers ───────────────────────────── */

/** DESIGN §2: RHBH and LHFH spin −1; RHFH and LHBH +1. Tomahawks take the forehand sign, thumbers the backhand sign. */
export function spinSignFor(hand: Handedness, style: ThrowStyle): 1 | -1 {
  const backhandLike = style === 'backhand' || style === 'thumber';
  return (hand === 'right') === backhandLike ? -1 : 1;
}

export function isOverhand(style: ThrowStyle): boolean {
  return style === 'tomahawk' || style === 'thumber';
}

/** f(t) = sign(t) × |t|^p. Small misses stay small; big ones grow fast. */
export function timingCurve(t: number): number {
  const p = TUNING.throw.timingExponent;
  return t < 0 ? -Math.pow(-t, p) : Math.pow(t, p);
}

/** Attribute scale: attrBase − attrSlope × attribute. 75 gives 1.0; 99 about 0.71; 40 gives 1.42. */
export function attributeScale(attribute: number): number {
  return TUNING.throw.attrBase - TUNING.throw.attrSlope * attribute;
}

/** World release point: over the lie at the style's height, a little forward and to the throwing side. */
export function releasePoint(golfer: GolferDef, style: ThrowStyle, shot: ShotType, lie: Vec3, heading: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const s = golfer.appearance.heightM / RELEASE_HEIGHT_REF_M;
  const key = shot === 'putt' ? 'putt' : style;
  const side = golfer.handedness === 'right' ? 1 : -1;
  const fwd = TUNING.throw.releaseForwardM * s;
  const lat = TUNING.throw.releaseSideM * s * side;
  // Forward is (sin h, 0, −cos h); the right side is (cos h, 0, sin h).
  out.x = lie.x + Math.sin(heading) * fwd + Math.cos(heading) * lat;
  out.y = lie.y + RELEASE_HEIGHT[key] * s;
  out.z = lie.z - Math.cos(heading) * fwd + Math.sin(heading) * lat;
  return out;
}

/* ───────────────────────────── Speed ───────────────────────────── */

export function topSpeed(golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType): number {
  if (shot === 'putt') return TUNING.putt.maxSpeed;
  const t = TUNING.throw;
  const vDrive = t.driveBase + t.drivePerPower * golfer.attributes.power;
  const discF = t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed);
  // Overhands cap the drive and roller factors; an approach is already slower.
  const shotF = isOverhand(style) ? Math.min(t.shotFactor[shot], t.shotFactor.overhand) : t.shotFactor[shot];
  const fhF = style === 'forehand' ? t.forehandBase + t.forehandSpan * (golfer.attributes.forehand / 100) : 1;
  return vDrive * discF * shotF * fhF;
}

/** Release speed for a swing power with no execution error: topSpeed × (floor + span × power) × lie power. */
export function releaseSpeed(top: number, power: number, liePowerFactor: number): number {
  const t = TUNING.throw;
  return top * (t.swingFloor + t.swingSpan * Math.max(0, power)) * liePowerFactor;
}

/** Inverse of releaseSpeed: the swing power that gives `speed`. Not clamped. */
export function powerForSpeed(top: number, speed: number, liePowerFactor: number): number {
  const t = TUNING.throw;
  return (speed / (top * liePowerFactor) - t.swingFloor) / t.swingSpan;
}

/* ───────────────────────────── Setup ───────────────────────────── */

export function defaultSetup(golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType, heading: number): ShotSetup {
  const d = TUNING.throw.defaults;
  const a = shot === 'putt' ? d.putt : shot === 'roller' ? d.roller : isOverhand(style) ? d.overhand : d[shot];
  return { discId: disc.id, style, shot, heading, hyzerDeg: a.hyzerDeg, launchDeg: a.launchDeg, noseDeg: a.noseDeg };
}

/* ───────────────────────────── Release ───────────────────────────── */

/** The release as thrower angles, before it becomes a quaternion. Useful for HUDs, tests, and tools. */
export interface ReleaseDetail extends ReleaseAngles {
  /** Off-axis angular velocity added on top of the spin, world (rad/s). */
  wobble: Vec3;
  /** Errors applied to the setup (deg, and a speed fraction). */
  errors: { headingDeg: number; hyzerDeg: number; launchDeg: number; noseDeg: number; speed: number };
}

export function computeRelease(input: ReleaseInput): ReleaseState {
  const d = computeReleaseDetail(input);
  const release = releaseFromAngles(input.disc, d);
  // The hand sets out over the lie, so the simulator can sweep its path to the release point against walls.
  release.from = { x: input.lie.position.x, y: d.position.y, z: input.lie.position.z };
  return release;
}

export function computeReleaseDetail(input: ReleaseInput): ReleaseDetail {
  const { golfer, disc, setup, swing, lie, difficulty } = input;
  const t = TUNING.throw;
  const pt = TUNING.putt;
  const a = golfer.attributes;
  const isPutt = setup.shot === 'putt';
  const spinSign = spinSignFor(golfer.handedness, setup.style);

  // Forehands and overswings magnify every error, aimed and random alike.
  const fhGain = setup.style === 'forehand' ? t.forehandErrBase - t.forehandErrSpan * (a.forehand / 100) : 1;
  const power = Math.max(0, swing.power);
  const overGain = 1 + t.overswingErrorGain * Math.max(0, power - 1);
  const gain = fhGain * overGain;
  const E = difficulty.errorScale * lie.errorFactor * gain;
  const N = difficulty.noiseScale * lie.errorFactor * gain;
  const ft = timingCurve(swing.timing);

  // Draw every number in a fixed order so a change to one error never reshuffles the others.
  const rng = createRng(input.seed);
  const gHeading = rng.gauss();
  const gHyzer = rng.gauss();
  const gLaunch = rng.gauss();
  const gNose = rng.gauss();
  const gSpeed = rng.gauss();
  const uSpin = rng.range(-1, 1);
  const wobblePhase = rng.range(0, Math.PI * 2);

  let headingErr: number, hyzerErr: number, launchErr: number, noseErr: number, speedErr: number;
  let tempoKeep = 1;
  let wobbleMag: number;
  let spinRatio: number;
  if (isPutt) {
    const put = attributeScale(a.putting);
    headingErr = E * put * pt.headingTimingDeg * ft * -spinSign + N * put * gHeading * pt.headingNoiseDeg;
    hyzerErr = N * put * gHyzer * pt.hyzerNoiseDeg;
    launchErr = N * put * gLaunch * pt.launchNoiseDeg;
    noseErr = N * put * gNose * pt.noseNoiseDeg;
    speedErr = N * put * gSpeed * pt.speedNoise;
    wobbleMag = E * pt.wobblePerTiming * Math.abs(swing.timing);
    spinRatio = pt.spinRatio;
  } else {
    const acc = attributeScale(a.accuracy);
    const ctl = attributeScale(a.control);
    headingErr = E * acc * (t.headingTimingDeg * ft + t.headingPathDeg * swing.path) * -spinSign + N * acc * gHeading * t.headingNoiseDeg;
    hyzerErr = E * ctl * t.hyzerTimingDeg * ft + N * ctl * gHyzer * t.hyzerNoiseDeg;
    launchErr = N * ctl * gLaunch * t.launchNoiseDeg;
    noseErr = E * ctl * t.noseTempoDeg * swing.tempo + N * ctl * gNose * t.noseNoiseDeg;
    speedErr = N * ctl * gSpeed * t.speedNoise;
    tempoKeep = 1 - t.tempoSpeedLoss * Math.min(1, Math.abs(swing.tempo));
    wobbleMag = E * (t.wobblePerTiming * Math.abs(swing.timing) + t.wobblePerTempo * Math.abs(swing.tempo));
    spinRatio = setup.style === 'backhand' ? t.spinRatio.backhand : setup.style === 'forehand' ? t.spinRatio.forehand : t.spinRatio.overhand;
  }
  spinRatio *= 1 + t.spinSpread * Math.min(1, N) * uSpin;

  const top = topSpeed(golfer, disc, setup.style, setup.shot);
  const shankKeep = swing.quality === 'shank' ? t.shankSpeedKeep : 1;
  const speed = Math.max(0.5, releaseSpeed(top, power, lie.powerFactor) * (1 + speedErr) * tempoKeep * shankKeep);

  const heading = setup.heading + degToRad(headingErr);
  const hyzerDeg = setup.hyzerDeg + hyzerErr;
  const launchDeg = setup.launchDeg + launchErr;
  const noseDeg = setup.noseDeg + noseErr;
  const position = releasePoint(golfer, setup.style, setup.shot, lie.position, setup.heading);

  const wobble: Vec3 = { x: 0, y: 0, z: 0 };
  if (wobbleMag > 0) {
    // Off-axis: a random direction in the disc's plane.
    const base = releaseFromAngles(disc, { position, speed, heading, hyzerDeg, launchDeg, noseDeg, spinRatio: 0, spinSign });
    const n = normalOf(base.orientation);
    const e1 = perpendicular(n);
    const e2 = { x: n.y * e1.z - n.z * e1.y, y: n.z * e1.x - n.x * e1.z, z: n.x * e1.y - n.y * e1.x };
    const c = Math.cos(wobblePhase) * wobbleMag;
    const s = Math.sin(wobblePhase) * wobbleMag;
    wobble.x = c * e1.x + s * e2.x;
    wobble.y = c * e1.y + s * e2.y;
    wobble.z = c * e1.z + s * e2.z;
  }

  return {
    position,
    speed,
    heading,
    hyzerDeg,
    launchDeg,
    noseDeg,
    spinRatio,
    spinSign,
    wobble,
    errors: { headingDeg: headingErr, hyzerDeg: hyzerErr, launchDeg: launchErr, noseDeg: noseErr, speed: speedErr },
  };
}

/** A swing with no error at the given power. */
export function perfectSwing(power: number): SwingResult {
  return { mechanic: 'threeClick', power, timing: 0, path: 0, tempo: 0, quality: 'perfect' };
}

/* ───────────────────────────── Reading a release back ───────────────────────────── */

/** Disc normal (local +Y in world) of an orientation. */
export function normalOf(q: { x: number; y: number; z: number; w: number }): Vec3 {
  return {
    x: 2 * (q.x * q.y - q.w * q.z),
    y: 1 - 2 * (q.x * q.x + q.z * q.z),
    z: 2 * (q.y * q.z + q.w * q.x),
  };
}

function perpendicular(n: Vec3): Vec3 {
  // Cross with whichever world axis is least parallel.
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  let x: number, y: number, z: number;
  if (ay <= ax && ay <= az) { x = -n.z; y = 0; z = n.x; } // n × Y
  else if (ax <= az) { x = 0; y = n.z; z = -n.y; } // X × n
  else { x = n.y; y = -n.x; z = 0; } // n × Z
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** The thrower angles of a release: the inverse of releaseFromAngles (wobble aside). */
export interface MeasuredRelease {
  speed: number;
  heading: number;
  launchDeg: number;
  hyzerDeg: number;
  noseDeg: number;
  spinRatio: number;
  /** The disc's own spin direction, from the angular velocity. */
  spinSign: 1 | -1;
}

export function measureRelease(release: ReleaseState, disc: DiscDef): MeasuredRelease {
  const v = release.velocity;
  const speed = Math.hypot(v.x, v.y, v.z);
  const heading = dirToHeading(v.x, v.z);
  const launch = Math.atan2(v.y, Math.hypot(v.x, v.z));
  // Undo the yaw, then n = (sin b, cos b cos p, cos b sin p) for pitch p and right bank b.
  const n = normalOf(release.orientation);
  const c = Math.cos(heading), s = Math.sin(heading);
  // Rotation about +Y by +heading undoes the yaw.
  const nx = c * n.x + s * n.z;
  const nz = -s * n.x + c * n.z;
  const bank = Math.asin(Math.max(-1, Math.min(1, nx)));
  const pitch = Math.atan2(nz, n.y);
  const w = release.angularVelocity;
  const spin = w.x * n.x + w.y * n.y + w.z * n.z;
  const sign = release.spinSign;
  return {
    speed,
    heading,
    launchDeg: radToDeg(launch),
    hyzerDeg: radToDeg(bank) * sign,
    noseDeg: radToDeg(pitch - launch),
    spinRatio: speed > 0 ? (Math.abs(spin) * disc.diameterM) / 2 / speed : 0,
    spinSign: spin < 0 ? -1 : 1,
  };
}
