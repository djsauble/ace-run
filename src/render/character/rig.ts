/**
 * Skeleton layout and body proportions. Every bone binds with an identity rotation, so a bone's
 * rotation is always "relative to the bind pose, in root axes". That keeps posing, mirroring, and
 * skin weights simple.
 *
 * Root space: feet on y = 0, facing -Z, the character's right is +X.
 */
import type { GolferAppearance } from '../../core/types';

export type V3 = [number, number, number];

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type FingerName = (typeof FINGERS)[number];

/** Bone names. Twist and helper bones are leaves the pose solver drives. */
export const BONE_NAMES = [
  'root', 'pelvis', 'spine1', 'spine2', 'spine3', 'neck', 'head',
  ...sideBones('R'), ...sideBones('L'),
] as const;

function sideBones(s: 'R' | 'L'): string[] {
  const arm = [
    'clavicle', 'upperarm', 'shoulderHelper', 'upperarmTwist1', 'upperarmTwist2', 'upperarmFull', 'elbowHelper',
    'forearm', 'forearmTwist1', 'forearmTwist2', 'forearmTwist3', 'hand',
  ];
  const fingers = FINGERS.flatMap((f) => [`${f}1`, `${f}2`, `${f}3`]);
  const leg = ['thigh', 'hipHelper', 'thighTwist1', 'thighFull', 'kneeHelper', 'shin', 'shinTwist1', 'shinTwist2', 'foot', 'toe'];
  return [...arm, ...fingers, ...leg].map((n) => `${n}_${s}`);
}

export const BONE_COUNT = BONE_NAMES.length;
const INDEX = new Map<string, number>(BONE_NAMES.map((n, i) => [n, i]));
export function bi(name: string): number {
  const i = INDEX.get(name);
  if (i === undefined) throw new Error(`unknown bone ${name}`);
  return i;
}

/** Mirror partner of each bone (itself for center bones). */
export const MIRROR: number[] = BONE_NAMES.map((n) => {
  if (n.endsWith('_R')) return bi(n.slice(0, -2) + '_L');
  if (n.endsWith('_L')) return bi(n.slice(0, -2) + '_R');
  return bi(n);
});

function parentName(n: string): string | null {
  if (n === 'root') return null;
  if (n === 'pelvis') return 'root';
  if (n === 'spine1') return 'pelvis';
  if (n === 'spine2') return 'spine1';
  if (n === 'spine3') return 'spine2';
  if (n === 'neck') return 'spine3';
  if (n === 'head') return 'neck';
  const s = n.slice(-1);
  const b = n.slice(0, -2);
  const P: Record<string, string> = {
    clavicle: 'spine3', upperarm: 'clavicle', shoulderHelper: 'clavicle',
    upperarmTwist1: 'upperarm', upperarmTwist2: 'upperarm', upperarmFull: 'upperarm', elbowHelper: 'upperarm',
    forearm: 'upperarm', forearmTwist1: 'forearm', forearmTwist2: 'forearm', forearmTwist3: 'forearm', hand: 'forearm',
    thigh: 'pelvis', hipHelper: 'pelvis', thighTwist1: 'thigh', thighFull: 'thigh', kneeHelper: 'thigh',
    shin: 'thigh', shinTwist1: 'shin', shinTwist2: 'shin', foot: 'shin', toe: 'foot',
  };
  if (P[b]) return P[b] === 'spine3' || P[b] === 'pelvis' ? P[b] : `${P[b]}_${s}`;
  // Fingers: segment 1 hangs off the hand, the rest off the previous segment.
  const seg = Number(b.slice(-1));
  const f = b.slice(0, -1);
  return seg === 1 ? `hand_${s}` : `${f}${seg - 1}_${s}`;
}

export const PARENT: number[] = BONE_NAMES.map((n) => {
  const p = parentName(n);
  return p === null ? -1 : bi(p);
});

export interface FingerRig {
  /** Joint positions: base (MCP or CMC), two inner joints, tip. */
  joints: V3[];
  radii: [number, number, number, number];
}

export interface Rig {
  H: number;
  /** Shoe sole thickness; the bare foot stands this high. */
  sole: number;
  bind: V3[];
  /** Bone lengths used by IK. */
  upperArm: number;
  forearm: number;
  thigh: number;
  shin: number;
  /** Unit bind directions. */
  armDirR: V3;
  legDirR: V3;
  /** Right hand anatomical axes in bind: along the hand, palm normal, thumb side. */
  handA: V3;
  handP: V3;
  handT: V3;
  handLen: number;
  fingersR: Record<FingerName, FingerRig>;
  /** Canonical head transform: head-space origin (mid-eye level, skull center) and scale. */
  headOrigin: V3;
  headScale: number;
  /** Key heights. */
  neckBaseY: number;
  waistY: number;
  shoulderTopY: number;
  app: GolferAppearance;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const v3 = { sub, add, mul, norm, cross, dot: (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] };

/** Bind-pose arm angle from straight down. */
export const ARM_ABDUCTION = (38 * Math.PI) / 180;

export function buildRig(app: GolferAppearance): Rig {
  const H = app.heightM;
  const sole = 0.026;
  const bind: V3[] = BONE_NAMES.map(() => [0, 0, 0]);
  const set = (n: string, p: V3) => {
    bind[bi(n)] = p;
  };
  const y = (f: number) => f * H + sole;

  const hipJointY = y(0.528);
  set('root', [0, 0, 0]);
  set('pelvis', [0, y(0.555), 0.004 * H]);
  set('spine1', [0, y(0.605), 0.012 * H]);
  set('spine2', [0, y(0.665), 0.014 * H]);
  set('spine3', [0, y(0.73), 0.012 * H]);
  set('neck', [0, y(0.818), 0.014 * H]);
  set('head', [0, y(0.872), 0.004 * H]);

  const shX = (0.094 + 0.016 * (app.shoulders - 0.5)) * H;
  const shoulder: V3 = [shX, y(0.806), 0.008 * H];
  const upperArm = 0.186 * H;
  const forearm = 0.148 * H;
  const armDirR: V3 = [Math.sin(ARM_ABDUCTION), -Math.cos(ARM_ABDUCTION), 0];
  const elbow = add(shoulder, mul(armDirR, upperArm));
  const wrist = add(elbow, mul(armDirR, forearm));

  const hipX = (0.05 + 0.01 * (app.hips - 0.5)) * H;
  const hip: V3 = [hipX, hipJointY, 0];
  const ankle: V3 = [hipX + 0.016 * H, y(0.039), 0.0];
  const knee: V3 = add(hip, mul(sub(ankle, hip), 0.5));
  knee[1] = y(0.286);
  const thigh = Math.hypot(...sub(knee, hip));
  const shin = Math.hypot(...sub(ankle, knee));
  const legDirR = norm(sub(ankle, hip));
  const ball: V3 = [ankle[0] + 0.004 * H, sole + 0.012 * H, ankle[2] - 0.078 * H];

  for (const s of ['R', 'L'] as const) {
    const m = s === 'R' ? 1 : -1;
    const X = (p: V3): V3 => [p[0] * m, p[1], p[2]];
    set(`clavicle_${s}`, X([0.014 * H, y(0.812), -0.012 * H]));
    set(`upperarm_${s}`, X(shoulder));
    set(`shoulderHelper_${s}`, X(shoulder));
    set(`upperarmTwist1_${s}`, X(add(shoulder, mul(armDirR, upperArm / 3))));
    set(`upperarmTwist2_${s}`, X(add(shoulder, mul(armDirR, (2 * upperArm) / 3))));
    set(`upperarmFull_${s}`, X(elbow));
    set(`elbowHelper_${s}`, X(elbow));
    set(`forearm_${s}`, X(elbow));
    set(`forearmTwist1_${s}`, X(add(elbow, mul(armDirR, forearm / 3))));
    set(`forearmTwist2_${s}`, X(add(elbow, mul(armDirR, (2 * forearm) / 3))));
    set(`forearmTwist3_${s}`, X(wrist));
    set(`hand_${s}`, X(wrist));
    set(`thigh_${s}`, X(hip));
    set(`hipHelper_${s}`, X(hip));
    set(`thighTwist1_${s}`, X(add(hip, mul(sub(knee, hip), 0.5))));
    set(`thighFull_${s}`, X(knee));
    set(`kneeHelper_${s}`, X(knee));
    set(`shin_${s}`, X(knee));
    set(`shinTwist1_${s}`, X(add(knee, mul(sub(ankle, knee), 0.5))));
    set(`shinTwist2_${s}`, X(ankle));
    set(`foot_${s}`, X(ankle));
    set(`toe_${s}`, X(ball));
  }

  // Hand frame (right): A along the hand, P palm normal (toward the body), T thumb side (forward).
  const handA = armDirR;
  const handP: V3 = norm([-Math.cos(ARM_ABDUCTION), -Math.sin(ARM_ABDUCTION), 0]);
  const handT = cross(handA, handP);
  const L = 0.106 * H * (1.0 + 0.04 * (app.build - 0.5));
  const at = (a: number, t: number, p: number): V3 =>
    add(wrist, add(mul(handA, a * L), add(mul(handT, t * L), mul(handP, p * L))));
  const dirAT = (deg: number): V3 => {
    const r = (deg * Math.PI) / 180;
    return norm(add(mul(handA, Math.cos(r)), mul(handT, Math.sin(r))));
  };
  const finger = (base: V3, dir: V3, lens: number[], r0: number, r3: number): FingerRig => {
    const j1 = add(base, mul(dir, lens[0] * L));
    const j2 = add(j1, mul(dir, lens[1] * L));
    const j3 = add(j2, mul(dir, lens[2] * L));
    const rr = (f: number) => (r0 + (r3 - r0) * f) * L;
    return { joints: [base, j1, j2, j3], radii: [rr(0), rr(0.45), rr(0.75), rr(1)] };
  };
  const thick = 1 + 0.12 * (app.build - 0.5) + 0.08 * (app.muscle - 0.5);
  const fr = (r: number) => r * thick;
  const fingersR: Record<FingerName, FingerRig> = {
    index: finger(at(0.47, 0.155, 0.0), dirAT(4), [0.215, 0.13, 0.105], fr(0.05), fr(0.041)),
    middle: finger(at(0.475, 0.05, 0.0), dirAT(0), [0.235, 0.15, 0.11], fr(0.052), fr(0.043)),
    ring: finger(at(0.46, -0.055, 0.0), dirAT(-5), [0.215, 0.14, 0.105], fr(0.049), fr(0.04)),
    pinky: finger(at(0.43, -0.155, 0.0), dirAT(-11), [0.17, 0.105, 0.095], fr(0.043), fr(0.035)),
    // The thumb leaves the palm toward the thumb side and a little toward the palm.
    thumb: finger(
      at(0.07, 0.11, 0.06),
      norm(add(add(mul(handA, 0.62), mul(handT, 0.68)), mul(handP, 0.38))),
      [0.235, 0.17, 0.15], fr(0.07), fr(0.05),
    ),
  };
  for (const f of FINGERS) {
    const r = fingersR[f];
    for (let i = 0; i < 3; i++) {
      set(`${f}${i + 1}_R`, r.joints[i]);
      set(`${f}${i + 1}_L`, [-r.joints[i][0], r.joints[i][1], r.joints[i][2]]);
    }
  }

  // Heads vary less than bodies, and read a touch large so faces carry at a distance.
  const headScale = 1.05 * Math.pow(H / 1.8, 0.45) * (1 + 0.03 * (app.build - 0.5));
  const headOrigin: V3 = [0, y(0.93), -0.006 * H];

  return {
    H, sole, bind,
    upperArm, forearm, thigh, shin,
    armDirR, legDirR,
    handA, handP, handT, handLen: L,
    fingersR,
    headOrigin, headScale,
    neckBaseY: y(0.818),
    waistY: y(0.585),
    shoulderTopY: y(0.818),
    app,
  };
}
