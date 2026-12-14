/**
 * Pose solver. A pose is described for a right-handed golfer (pelvis, spine, look, feet, hand
 * targets, elbow poles, finger grips) and solved into global bone rotations with FK and two-bone IK.
 * Limb twist is spread over helper bones so forearms and thighs do not candy-wrap. Left-handed
 * golfers solve the same pose and then mirror it across the body's midplane.
 */
import * as THREE from 'three';
import { bi, BONE_COUNT, FINGERS, MIRROR, PARENT, type Rig, type V3 } from './rig';

export type GripName = 'relax' | 'fist' | 'open' | 'bh' | 'fh' | 'putt' | 'thumber' | 'point' | 'cup';
export const GRIPS: GripName[] = ['relax', 'fist', 'open', 'bh', 'fh', 'putt', 'thumber', 'point', 'cup'];

/** Per finger: [base flex, middle flex, tip flex, spread] deg. Thumb: [opposition, abduction, mcp, ip]. */
type FingerPose = Record<(typeof FINGERS)[number], [number, number, number, number]>;

const GRIP_POSES: Record<GripName, FingerPose> = {
  relax: { thumb: [18, 8, 12, 14], index: [14, 22, 10, 2], middle: [18, 26, 12, 0], ring: [22, 30, 14, -2], pinky: [26, 32, 16, -5] },
  fist: { thumb: [55, -8, 38, 40], index: [88, 98, 55, 0], middle: [90, 100, 58, 0], ring: [92, 100, 58, 0], pinky: [94, 100, 58, -2] },
  open: { thumb: [4, 32, 2, 4], index: [2, 3, 2, 7], middle: [2, 3, 2, 0], ring: [3, 4, 2, -6], pinky: [4, 5, 3, -13] },
  point: { thumb: [45, 0, 30, 30], index: [6, 6, 4, 2], middle: [88, 98, 55, 0], ring: [90, 100, 58, 0], pinky: [92, 100, 58, -2] },
  cup: { thumb: [30, 18, 14, 14], index: [28, 30, 14, 3], middle: [30, 32, 15, 0], ring: [32, 34, 16, -3], pinky: [34, 36, 18, -6] },
  // Power grip: fingers wrap under the rim, thumb flat on the flight plate.
  bh: { thumb: [46, 6, 10, 12], index: [62, 78, 38, 0], middle: [66, 82, 42, 0], ring: [70, 84, 44, -1], pinky: [74, 86, 46, -3] },
  // Two fingers under the disc against the inner rim, the others tucked.
  fh: { thumb: [30, 8, 8, 6], index: [6, 6, 3, 5], middle: [8, 6, 3, 0], ring: [72, 88, 48, -2], pinky: [78, 90, 50, -4] },
  // Fan grip: fingers spread under the disc.
  putt: { thumb: [44, 8, 8, 10], index: [26, 22, 8, 9], middle: [34, 30, 12, 2], ring: [44, 40, 18, -5], pinky: [52, 44, 22, -12] },
  thumber: { thumb: [40, -10, 30, 34], index: [40, 30, 16, 2], middle: [46, 34, 18, 0], ring: [56, 50, 24, -2], pinky: [64, 56, 28, -4] },
};

/** How the disc sits in the hand, by grip family. */
export type SocketKind = 'bh' | 'fh' | 'putt' | 'thumber';

export interface HandTarget {
  /** Wrist position (root space, m). */
  p: THREE.Vector3;
  /** Hand rotation (global, relative to bind). */
  q: THREE.Quaternion;
}

export interface Foot {
  /** Ball of the foot on the ground (root space, m). */
  x: number;
  z: number;
  /** Toe direction, deg, positive turns left (counter-clockwise from above). */
  yaw: number;
  /** Heel lift about the ball, deg. */
  heel: number;
  /** Whole-foot lift for steps (m). */
  lift: number;
}

export interface PoseSpec {
  /** Pelvis offset from its bind position (m). */
  pelvis: THREE.Vector3;
  /** Pelvis yaw, forward pitch, right roll (deg). */
  hips: THREE.Vector3;
  /** Chest relative to pelvis (deg). */
  chest: THREE.Vector3;
  /** Head direction in root space: yaw, down, roll (deg). */
  look: THREE.Vector3;
  footL: Foot;
  footR: Foot;
  handR: HandTarget;
  handL: HandTarget;
  poleR: THREE.Vector3;
  poleL: THREE.Vector3;
  /** Grip weights per GRIPS entry. */
  gripR: Float32Array;
  gripL: Float32Array;
  /** Extra clavicle elevation and protraction (deg). */
  clavR: [number, number];
  clavL: [number, number];
  /**
   * How far the head follows `look` as documented (yaw, then down, then roll), 0..1. At 0 (every
   * throw and the six built-in clips) the head takes the target it always has: down is dropped and yaw
   * counts twice, because eulerQ below writes into the scratch quaternion it also works in. Fixing
   * that for all would move every throw's head, so reactions opt in, easing in and out of it.
   */
  lookFix: number;
}

export function emptySpec(): PoseSpec {
  const foot = (): Foot => ({ x: 0, z: 0, yaw: 0, heel: 0, lift: 0 });
  return {
    pelvis: new THREE.Vector3(),
    hips: new THREE.Vector3(),
    chest: new THREE.Vector3(),
    look: new THREE.Vector3(),
    footL: foot(),
    footR: foot(),
    handR: { p: new THREE.Vector3(), q: new THREE.Quaternion() },
    handL: { p: new THREE.Vector3(), q: new THREE.Quaternion() },
    poleR: new THREE.Vector3(0, 0, 1),
    poleL: new THREE.Vector3(0, 0, 1),
    gripR: new Float32Array(GRIPS.length),
    gripL: new Float32Array(GRIPS.length),
    clavR: [0, 0],
    clavL: [0, 0],
    lookFix: 0,
  };
}

/* ───────────────────────────── Scratch ───────────────────────────── */

const DEG = Math.PI / 180;
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const IDQ = new THREE.Quaternion();
const _look = new THREE.Quaternion();

/*
 * The solver runs several times per golfer per frame (the disc-driven grip settles in three more
 * solves, and the forward swing blends two), so it allocates nothing: every intermediate below is
 * module scratch (solve never re-enters), and bone indices are looked up once, not by name.
 */
const _ankR = new THREE.Vector3(), _ankL = new THREE.Vector3();
const _fqR = new THREE.Quaternion(), _fqL = new THREE.Quaternion();
/** Two-bone IK scratch, shared by arms and legs (one limb at a time). */
const _ik = {
  dn: new THREE.Vector3(), end: new THREE.Vector3(), pole: new THREE.Vector3(), pp: new THREE.Vector3(),
  mid: new THREE.Vector3(), u: new THREE.Vector3(), f: new THREE.Vector3(), H: new THREE.Vector3(),
  qFull: new THREE.Quaternion(), qSw: new THREE.Quaternion(), qLow: new THREE.Quaternion(),
};
const _pose = [0, 0, 0, 0];

const PELVIS = bi('pelvis'), SPINE1 = bi('spine1'), SPINE2 = bi('spine2'), SPINE3 = bi('spine3'), NECK = bi('neck'), HEAD = bi('head');
const HAND_R = bi('hand_R');

function sideIndices(s: 'R' | 'L') {
  const at = (n: string) => bi(`${n}_${s}`);
  return {
    clavicle: at('clavicle'), upperarm: at('upperarm'), shoulderHelper: at('shoulderHelper'),
    upperarmTwist1: at('upperarmTwist1'), upperarmTwist2: at('upperarmTwist2'), upperarmFull: at('upperarmFull'),
    elbowHelper: at('elbowHelper'), forearm: at('forearm'),
    forearmTwist1: at('forearmTwist1'), forearmTwist2: at('forearmTwist2'), forearmTwist3: at('forearmTwist3'), hand: at('hand'),
    /** The arm's bones placed by FK after the IK, in this order. */
    armChain: ['shoulderHelper', 'upperarmTwist1', 'upperarmTwist2', 'upperarmFull', 'elbowHelper', 'forearm', 'forearmTwist1', 'forearmTwist2', 'forearmTwist3', 'hand'].map(at),
    /** Per finger (FINGERS order): its three joints. */
    fingers: FINGERS.map((f) => [at(`${f}1`), at(`${f}2`), at(`${f}3`)]),
    thigh: at('thigh'), hipHelper: at('hipHelper'), thighTwist1: at('thighTwist1'), thighFull: at('thighFull'),
    kneeHelper: at('kneeHelper'), shin: at('shin'), shinTwist1: at('shinTwist1'), shinTwist2: at('shinTwist2'),
    foot: at('foot'), toe: at('toe'),
    legChain: ['hipHelper', 'thighTwist1', 'thighFull', 'kneeHelper', 'shin', 'shinTwist1', 'shinTwist2', 'foot', 'toe'].map(at),
  };
}
const SIDE = { R: sideIndices('R'), L: sideIndices('L') };

/** Place bone i from its parent: the bind offset turned by the parent's rotation. */
function fkBone(i: number, R: THREE.Quaternion[], W: THREE.Vector3[], b: THREE.Vector3[]): void {
  const p = PARENT[i];
  W[i].copy(b[i]).sub(b[p]).applyQuaternion(R[p]).add(W[p]);
}

/** Yaw (about Y), then forward pitch, then right roll, all deg. */
export function eulerQ(yaw: number, pitch: number, roll: number, out: THREE.Quaternion): THREE.Quaternion {
  _q1.setFromAxisAngle(Y, yaw * DEG);
  _q2.setFromAxisAngle(X, -pitch * DEG);
  _q3.setFromAxisAngle(Z, -roll * DEG);
  return out.copy(_q1).multiply(_q2).multiply(_q3);
}

/** Rotation taking the orthonormal frame (a0, b0, a0×b0) to (a1, b1, a1×b1). */
export function frameQ(a0: THREE.Vector3, b0: THREE.Vector3, a1: THREE.Vector3, b1: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  _v4.crossVectors(a0, b0);
  _m1.makeBasis(a0, b0, _v4);
  _v5.crossVectors(a1, b1);
  _m2.makeBasis(a1, b1, _v5);
  _m2.multiply(_m1.transpose());
  return out.setFromRotationMatrix(_m2);
}

/** Signed twist angle of q about unit axis a. */
function twistAngle(q: THREE.Quaternion, a: THREE.Vector3): number {
  const d = q.x * a.x + q.y * a.y + q.z * a.z;
  let ang = 2 * Math.atan2(d, q.w);
  if (ang > Math.PI) ang -= 2 * Math.PI;
  if (ang < -Math.PI) ang += 2 * Math.PI;
  return ang;
}

/** Orthonormalize b against a (in place on b). */
function ortho(a: THREE.Vector3, b: THREE.Vector3, fallback: THREE.Vector3): THREE.Vector3 {
  b.addScaledVector(a, -b.dot(a));
  if (b.lengthSq() < 1e-8) {
    b.copy(fallback).addScaledVector(a, -fallback.dot(a));
    if (b.lengthSq() < 1e-8) b.set(a.y, a.z, a.x).addScaledVector(a, -a.dot(_v1.set(a.y, a.z, a.x)));
  }
  return b.normalize();
}

/* ───────────────────────────── Solver ───────────────────────────── */

export interface Solved {
  /** Global rotation per bone (root space). */
  rot: THREE.Quaternion[];
  /** Global position per bone (root space). */
  pos: THREE.Vector3[];
}

export function createSolved(): Solved {
  return {
    rot: Array.from({ length: BONE_COUNT }, () => new THREE.Quaternion()),
    pos: Array.from({ length: BONE_COUNT }, () => new THREE.Vector3()),
  };
}

interface Limb {
  /** Bind direction of the limb and the bind hinge axis. */
  D: THREE.Vector3;
  H0: THREE.Vector3;
}

export class PoseSolver {
  readonly rig: Rig;
  private bind: THREE.Vector3[];
  private armR: Limb; private armL: Limb; private legR: Limb; private legL: Limb;
  /** Hand anatomy per side: along, palm, and their cross (A × P). */
  private hand: Record<'R' | 'L', { A: THREE.Vector3; P: THREE.Vector3; C: THREE.Vector3 }>;
  private fingerDir: Record<'R' | 'L', THREE.Vector3[]>;
  private socket: Record<SocketKind, { o: THREE.Vector3; r: THREE.Quaternion }>;

  constructor(rig: Rig) {
    this.rig = rig;
    this.bind = rig.bind.map((p) => new THREE.Vector3(...p));
    const D = new THREE.Vector3(...rig.armDirR);
    const DL = new THREE.Vector3(-D.x, D.y, D.z);
    const fwd = new THREE.Vector3(0, 0, -1);
    this.armR = { D, H0: D.clone().cross(fwd).normalize() };
    this.armL = { D: DL, H0: DL.clone().cross(fwd).normalize() };
    const LD = this.bind[bi('foot_R')].clone().sub(this.bind[bi('thigh_R')]).normalize();
    const LDL = new THREE.Vector3(-LD.x, LD.y, LD.z);
    this.legR = { D: LD, H0: LD.clone().cross(Z).normalize() };
    this.legL = { D: LDL, H0: LDL.clone().cross(Z).normalize() };
    const A = new THREE.Vector3(...rig.handA), P = new THREE.Vector3(...rig.handP);
    const AL = new THREE.Vector3(-A.x, A.y, A.z), PL = new THREE.Vector3(-P.x, P.y, P.z);
    this.hand = {
      R: { A, P, C: A.clone().cross(P) },
      L: { A: AL, P: PL, C: AL.clone().cross(PL) },
    };
    this.fingerDir = { R: [], L: [] };
    for (const f of FINGERS) {
      const j = rig.fingersR[f].joints;
      const d = new THREE.Vector3(j[3][0] - j[0][0], j[3][1] - j[0][1], j[3][2] - j[0][2]).normalize();
      this.fingerDir.R.push(d);
      this.fingerDir.L.push(new THREE.Vector3(-d.x, d.y, d.z));
    }
    this.socket = this.makeSockets();
  }

  /** Disc pose relative to the right hand's bind frame, per grip family. */
  private makeSockets(): Record<SocketKind, { o: THREE.Vector3; r: THREE.Quaternion }> {
    const L = this.rig.handLen;
    const R = 0.106;
    const { A, P, C: T } = this.hand.R;
    const make = (xAxis: THREE.Vector3, yAxis: THREE.Vector3, a: number, p: number, t: number) => {
      const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis);
      const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
      return {
        o: new THREE.Vector3().addScaledVector(A, a).addScaledVector(P, p).addScaledVector(T, t),
        r: new THREE.Quaternion().setFromRotationMatrix(m),
      };
    };
    const nP = P.clone().negate(), nA = A.clone().negate(), nT = T.clone().negate();
    return {
      // Disc +X points from the center to the grip, +Y is the flight plate.
      bh: make(nP, T, 0.5 * L, 0.05 * L + R - 0.012, -0.02 * L),
      putt: make(nP, T, 0.48 * L, 0.06 * L + R - 0.02, -0.03 * L),
      fh: make(nA, P, 0.56 * L + R - 0.012, 0.11 * L, 0.0),
      thumber: make(nP, nT, 0.5 * L, 0.05 * L + R - 0.012, 0.03 * L),
    };
  }

  /**
   * The disc's grip direction (center to hand, in the disc plane) that lines the hand up with the
   * forearm, turned about the normal by `cockDeg`.
   */
  gripAligned(kind: SocketKind, normal: THREE.Vector3, forearm: THREE.Vector3, cockDeg: number, out: THREE.Vector3): THREE.Vector3 {
    // The hand's along-axis in disc coordinates.
    const a = _v1.copy(this.hand.R.A).applyQuaternion(_q4.copy(this.socket[kind].r).invert());
    const phi = Math.atan2(a.z, a.x);
    const f = _v2.copy(forearm).addScaledVector(normal, -forearm.dot(normal));
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1).addScaledVector(normal, normal.z);
    f.normalize();
    return out.copy(f).applyAxisAngle(normal, phi + cockDeg * DEG);
  }

  /** Hand target (wrist and rotation) that puts the disc at a pose. */
  handFromDisc(kind: SocketKind, discP: THREE.Vector3, discQ: THREE.Quaternion, out: HandTarget): HandTarget {
    const s = this.socket[kind];
    out.q.copy(discQ).multiply(_q4.copy(s.r).invert());
    out.p.copy(discP).sub(_v1.copy(s.o).applyQuaternion(out.q));
    return out;
  }

  /** Disc pose from the solved right hand. */
  discFromHand(kind: SocketKind, sol: Solved, outP: THREE.Vector3, outQ: THREE.Quaternion): void {
    const h = HAND_R;
    const s = this.socket[kind];
    outQ.copy(sol.rot[h]).multiply(s.r);
    outP.copy(s.o).applyQuaternion(sol.rot[h]).add(sol.pos[h]);
  }

  /** Hand rotation from where the fingers point and where the palm faces (root space). */
  handQ(side: 'R' | 'L', fingers: THREE.Vector3, palm: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
    const h = this.hand[side];
    _v2.copy(fingers).normalize();
    _v3.copy(palm);
    ortho(_v2, _v3, Y);
    return frameQ(h.A, h.P, _v2, _v3, out);
  }

  solve(spec: PoseSpec, out: Solved): void {
    const rig = this.rig;
    const b = this.bind;
    const R = out.rot, W = out.pos;
    for (let i = 0; i < BONE_COUNT; i++) R[i].identity();

    // Pelvis, lowered as needed so both feet can be reached.
    const pel = PELVIS;
    eulerQ(spec.hips.x, spec.hips.y, spec.hips.z, R[pel]);
    W[pel].copy(b[pel]).add(spec.pelvis);
    const ankR = _ankR, ankL = _ankL;
    const fqR = _fqR, fqL = _fqL;
    this.footAnkle(spec.footR, 'R', ankR, fqR);
    this.footAnkle(spec.footL, 'L', ankL, fqL);
    const legLen = (rig.thigh + rig.shin) * 0.996;
    let drop = 0;
    const needR = this.legDrop(SIDE.R.thigh, ankR, legLen, out);
    if (needR > drop) drop = needR;
    const needL = this.legDrop(SIDE.L.thigh, ankL, legLen, out);
    if (needL > drop) drop = needL;
    W[pel].y -= drop;

    // Spine and head.
    eulerQ(spec.chest.x, spec.chest.y, spec.chest.z, _q4);
    const s1 = SPINE1, s2 = SPINE2, s3 = SPINE3, nk = NECK, hd = HEAD;
    R[s1].copy(R[pel]).multiply(_q1.slerpQuaternions(IDQ, _q4, 0.3));
    R[s2].copy(R[pel]).multiply(_q1.slerpQuaternions(IDQ, _q4, 0.64));
    R[s3].copy(R[pel]).multiply(_q4);
    fkBone(s1, R, W, b); fkBone(s2, R, W, b); fkBone(s3, R, W, b);
    if (spec.lookFix > 0) eulerQ(spec.look.x, spec.look.y, spec.look.z, _look);
    eulerQ(spec.look.x, spec.look.y, spec.look.z, _q2);
    if (spec.lookFix > 0) _q2.slerp(_look, Math.min(1, spec.lookFix));
    _q3.copy(R[s3]).invert().multiply(_q2);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(_q3.w)));
    if (ang > 85 * DEG) _q3.slerpQuaternions(IDQ, _q3, (85 * DEG) / ang);
    R[nk].copy(R[s3]).multiply(_q1.slerpQuaternions(IDQ, _q3, 0.45));
    R[hd].copy(R[s3]).multiply(_q3);
    fkBone(nk, R, W, b); fkBone(hd, R, W, b);

    // Arms.
    this.solveArm('R', spec, out);
    this.solveArm('L', spec, out);

    // Legs.
    this.solveLeg('R', ankR, fqR, spec.footR, out);
    this.solveLeg('L', ankL, fqL, spec.footL, out);
  }

  /** Where a foot puts its ankle (root space) and how it turns, from its ball on the ground. */
  private footAnkle(f: Foot, side: 'R' | 'L', outA: THREE.Vector3, outQ: THREE.Quaternion): void {
    const b = this.bind;
    _q1.setFromAxisAngle(Y, f.yaw * DEG);
    _q2.setFromAxisAngle(X, -f.heel * DEG);
    outQ.copy(_q1).multiply(_q2);
    const ball = b[SIDE[side].toe], ank = b[SIDE[side].foot];
    outA.copy(ank).sub(ball).applyQuaternion(outQ);
    outA.x += f.x; outA.y += ball.y + f.lift; outA.z += f.z;
  }

  /** How far the pelvis must drop for this leg to reach its ankle. */
  private legDrop(thigh: number, ank: THREE.Vector3, legLen: number, out: Solved): number {
    const b = this.bind, R = out.rot, W = out.pos;
    _v1.copy(b[thigh]).sub(b[PELVIS]).applyQuaternion(R[PELVIS]).add(W[PELVIS]);
    const dx = _v1.x - ank.x, dz = _v1.z - ank.z, dy = _v1.y - ank.y;
    const h2 = dx * dx + dz * dz;
    return dy - Math.sqrt(Math.max(0, legLen * legLen - h2));
  }

  private solveArm(side: 'R' | 'L', spec: PoseSpec, out: Solved): void {
    const rig = this.rig;
    const b = this.bind;
    const R = out.rot, W = out.pos;
    const sgn = side === 'R' ? 1 : -1;
    const limb = side === 'R' ? this.armR : this.armL;
    const tgt = side === 'R' ? spec.handR : spec.handL;
    const pole = side === 'R' ? spec.poleR : spec.poleL;
    const extra = side === 'R' ? spec.clavR : spec.clavL;
    const ix = SIDE[side];
    const s3 = SPINE3;
    const cl = ix.clavicle, ua = ix.upperarm;

    // Clavicle: lift when the hand goes high, reach forward when it goes forward.
    _v1.copy(b[ua]).sub(b[s3]).applyQuaternion(R[s3]).add(W[s3]);
    _v2.copy(tgt.p).sub(_v1).applyQuaternion(_q1.copy(R[s3]).invert()).normalize();
    const elev = Math.max(0, Math.min(26, (_v2.y - 0.25) * 34)) + extra[0];
    // A reach across the body adds nothing: pulling the blade back is the wrong way round, and more
    // forward reach balloons the skinned shoulder.
    const prot = Math.max(-16, Math.min(18, -_v2.z * 16)) + extra[1];
    _q1.setFromAxisAngle(Y, sgn * prot * DEG);
    _q2.setFromAxisAngle(Z, sgn * elev * DEG);
    R[cl].copy(R[s3]).multiply(_q1).multiply(_q2);
    W[cl].copy(b[cl]).sub(b[s3]).applyQuaternion(R[s3]).add(W[s3]);
    const S = W[ua].copy(b[ua]).sub(b[cl]).applyQuaternion(R[cl]).add(W[cl]);

    // Two-bone IK to the wrist.
    const L1 = rig.upperArm, L2 = rig.forearm;
    const d = _v1.copy(tgt.p).sub(S);
    let dist = d.length();
    const dn = _ik.dn.copy(d).divideScalar(dist || 1);
    dist = Math.max(Math.abs(L1 - L2) + 0.01, Math.min(dist, (L1 + L2) * 0.998));
    const wrist = _ik.end.copy(S).addScaledVector(dn, dist);
    const pp = _ik.pp.copy(ortho(dn, _v3.copy(pole), Z));
    const cosA = Math.max(-1, Math.min(1, (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist)));
    const sinA = Math.sqrt(1 - cosA * cosA);
    const E = _ik.mid.copy(S).addScaledVector(dn, L1 * cosA).addScaledVector(pp, L1 * sinA);
    const u = _ik.u.copy(E).sub(S).normalize();
    const f = _ik.f.copy(wrist).sub(E).normalize();
    const H = _ik.H.crossVectors(u, f);
    if (H.lengthSq() < 1e-6) H.crossVectors(pp, u);
    H.normalize();

    const qFull = frameQ(limb.D, limb.H0, u, H, _ik.qFull);
    const qSw = _ik.qSw.setFromUnitVectors(limb.D, u);
    _q1.copy(qSw).invert().multiply(qFull);
    const phi = twistAngle(_q1, limb.D);
    R[ua].copy(qSw);
    R[ix.shoulderHelper].slerpQuaternions(R[cl], qSw, 0.5);
    R[ix.upperarmTwist1].copy(qSw).multiply(_q2.setFromAxisAngle(limb.D, phi * (1 / 3)));
    R[ix.upperarmTwist2].copy(qSw).multiply(_q2.setFromAxisAngle(limb.D, phi * (2 / 3)));
    R[ix.upperarmFull].copy(qFull);
    const qFh = frameQ(limb.D, limb.H0, f, H, _ik.qLow);
    R[ix.elbowHelper].slerpQuaternions(qFull, qFh, 0.5);
    R[ix.forearm].copy(qFh);
    // Pronation spreads along the forearm.
    _q1.copy(qFh).invert().multiply(tgt.q);
    const pr = twistAngle(_q1, limb.D);
    R[ix.forearmTwist1].copy(qFh).multiply(_q2.setFromAxisAngle(limb.D, pr * (1 / 3)));
    R[ix.forearmTwist2].copy(qFh).multiply(_q2.setFromAxisAngle(limb.D, pr * (2 / 3)));
    R[ix.forearmTwist3].copy(qFh).multiply(_q2.setFromAxisAngle(limb.D, pr * 1));
    R[ix.hand].copy(tgt.q);
    const chain = ix.armChain;
    for (let k = 0; k < chain.length; k++) fkBone(chain[k], R, W, b);
    this.solveFingers(side, side === 'R' ? spec.gripR : spec.gripL, out);
  }

  private solveFingers(side: 'R' | 'L', grip: Float32Array, out: Solved): void {
    const R = out.rot, W = out.pos, b = this.bind;
    const ix = SIDE[side];
    const hand = ix.hand;
    const h = this.hand[side];
    const pose = _pose;
    for (let fi = 0; fi < FINGERS.length; fi++) {
      const f = FINGERS[fi];
      pose[0] = pose[1] = pose[2] = pose[3] = 0;
      let wsum = 0;
      for (let g = 0; g < GRIPS.length; g++) {
        const w = grip[g];
        if (w <= 0) continue;
        const fp = GRIP_POSES[GRIPS[g]][f];
        for (let k = 0; k < 4; k++) pose[k] += fp[k] * w;
        wsum += w;
      }
      if (wsum > 0) for (let k = 0; k < 4; k++) pose[k] /= wsum;
      const dir = this.fingerDir[side][fi];
      const joints = ix.fingers[fi];
      const i1 = joints[0], i2 = joints[1], i3 = joints[2];
      if (f === 'thumb') {
        // Opposition swings the thumb in front of the palm; abduction opens it from the index.
        _q1.setFromAxisAngle(h.A, -pose[0] * DEG * (side === 'R' ? 1 : -1));
        _q2.setFromAxisAngle(h.P, -pose[1] * DEG * (side === 'R' ? 1 : -1));
        R[i1].copy(R[hand]).multiply(_q1).multiply(_q2);
        _v1.crossVectors(dir, h.P).normalize();
        R[i2].copy(R[i1]).multiply(_q3.setFromAxisAngle(_v1, pose[2] * DEG));
        R[i3].copy(R[i2]).multiply(_q3.setFromAxisAngle(_v1, pose[3] * DEG));
      } else {
        _v1.crossVectors(dir, h.P).normalize();
        _q1.setFromAxisAngle(h.P, pose[3] * DEG * (side === 'R' ? -1 : 1));
        R[i1].copy(R[hand]).multiply(_q1).multiply(_q2.setFromAxisAngle(_v1, pose[0] * DEG));
        R[i2].copy(R[i1]).multiply(_q2.setFromAxisAngle(_v1, pose[1] * DEG));
        R[i3].copy(R[i2]).multiply(_q2.setFromAxisAngle(_v1, pose[2] * DEG));
      }
      fkBone(i1, R, W, b); fkBone(i2, R, W, b); fkBone(i3, R, W, b);
    }
  }

  private solveLeg(side: 'R' | 'L', ankle: THREE.Vector3, footQ: THREE.Quaternion, foot: Foot, out: Solved): void {
    const rig = this.rig;
    const b = this.bind;
    const R = out.rot, W = out.pos;
    const limb = side === 'R' ? this.legR : this.legL;
    const ix = SIDE[side];
    const pel = PELVIS;
    const th = ix.thigh;
    const Hp = W[th].copy(b[th]).sub(b[pel]).applyQuaternion(R[pel]).add(W[pel]);
    const L1 = rig.thigh, L2 = rig.shin;
    const d = _v1.copy(ankle).sub(Hp);
    let dist = d.length();
    const dn = _ik.dn.copy(d).divideScalar(dist || 1);
    dist = Math.max(0.05, Math.min(dist, (L1 + L2) * 0.999));
    const A = _ik.end.copy(Hp).addScaledVector(dn, dist);
    // Knees point over the toes, a little outward.
    const sgn = side === 'R' ? 1 : -1;
    const toe = _ik.pole.set(0, 0, -1).applyQuaternion(_q1.setFromAxisAngle(Y, foot.yaw * DEG));
    _v2.set(0, 0, -1).applyQuaternion(R[pel]);
    const pole = toe.multiplyScalar(0.7).addScaledVector(_v2, 0.3).add(_v3.set(sgn * 0.12, 0, 0));
    const pp = _ik.pp.copy(ortho(dn, pole, Z));
    const cosA = Math.max(-1, Math.min(1, (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist)));
    const sinA = Math.sqrt(1 - cosA * cosA);
    const K = _ik.mid.copy(Hp).addScaledVector(dn, L1 * cosA).addScaledVector(pp, L1 * sinA);
    const u = _ik.u.copy(K).sub(Hp).normalize();
    const f = _ik.f.copy(A).sub(K).normalize();
    const H = _ik.H.crossVectors(u, f);
    if (H.lengthSq() < 1e-6) H.crossVectors(u, pp).negate();
    H.normalize();
    const qFull = frameQ(limb.D, limb.H0, u, H, _ik.qFull);
    const qSw = _ik.qSw.setFromUnitVectors(limb.D, u);
    _q1.copy(qSw).invert().multiply(qFull);
    const phi = twistAngle(_q1, limb.D);
    R[th].copy(qSw);
    R[ix.hipHelper].slerpQuaternions(R[pel], qSw, 0.5);
    R[ix.thighTwist1].copy(qSw).multiply(_q2.setFromAxisAngle(limb.D, phi * 0.5));
    R[ix.thighFull].copy(qFull);
    const qSh = frameQ(limb.D, limb.H0, f, H, _ik.qLow);
    R[ix.kneeHelper].slerpQuaternions(qFull, qSh, 0.5);
    R[ix.shin].copy(qSh);
    _q1.copy(qSh).invert().multiply(footQ);
    const ft = twistAngle(_q1, limb.D);
    R[ix.shinTwist1].copy(qSh).multiply(_q2.setFromAxisAngle(limb.D, ft * 0.5));
    R[ix.shinTwist2].copy(qSh).multiply(_q2.setFromAxisAngle(limb.D, ft));
    R[ix.foot].copy(footQ);
    // Toes stay flat while the foot is planted and the heel rises.
    _q1.setFromAxisAngle(Y, foot.yaw * DEG);
    if (foot.lift > 0.002) R[ix.toe].copy(footQ).multiply(_q2.setFromAxisAngle(X, Math.min(foot.heel, 15) * DEG * 0.5));
    else R[ix.toe].copy(_q1);
    const chain = ix.legChain;
    for (let k = 0; k < chain.length; k++) fkBone(chain[k], R, W, b);
  }
}

/** Mirror a solved pose across x = 0, swapping sides. */
export function mirrorSolved(src: Solved, out: Solved): void {
  for (let i = 0; i < BONE_COUNT; i++) {
    const m = MIRROR[i];
    const q = src.rot[i], p = src.pos[i];
    out.rot[m].set(q.x, -q.y, -q.z, q.w);
    out.pos[m].set(-p.x, p.y, p.z);
  }
}

/** Write a solved pose into three.js bones (local transforms). */
export function applyToBones(sol: Solved, bones: THREE.Bone[], bind: V3[]): void {
  for (let i = 0; i < BONE_COUNT; i++) {
    const bone = bones[i];
    const p = PARENT[i];
    if (p < 0) {
      bone.position.copy(sol.pos[i]);
      bone.quaternion.copy(sol.rot[i]);
      continue;
    }
    bone.quaternion.copy(_q1.copy(sol.rot[p]).invert().multiply(sol.rot[i]));
    if (i === PELVIS) {
      bone.position.copy(sol.pos[i]).sub(sol.pos[p]);
    } else {
      const bp = bind[i], bpp = bind[p];
      bone.position.set(bp[0] - bpp[0], bp[1] - bpp[1], bp[2] - bpp[2]);
    }
  }
}

export { GRIP_POSES };
