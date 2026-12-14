/**
 * Keyframed motion. A motion is a list of keys; each key sets any channels it names. Channels
 * interpolate on their own with monotone cubics, so a key can move the feet without restating the arms.
 * Positions are meters for a 1.8 m golfer and scale with height. Angles are degrees.
 */
import * as THREE from 'three';
import { createSolved, emptySpec, frameQ, GRIPS, type Foot, type GripName, type HandTarget, type PoseSolver, type PoseSpec, type SocketKind, type Solved } from './pose';
import { bi } from './rig';

export type V3 = [number, number, number];
/** Ball of the foot x, z, toe yaw, heel lift (deg), lift (m). */
export type F5 = [number, number, number, number, number];
export type Grip = GripName | Partial<Record<GripName, number>>;

export interface Key {
  u: number;
  pelvis?: V3;
  hips?: V3;
  chest?: V3;
  look?: V3;
  fr?: F5;
  fl?: F5;
  /** Disc in the right hand: center, normal, and the direction from center to the hand. */
  dp?: V3;
  dn?: V3;
  dg?: V3;
  /** Wrist cock (deg): how far the disc swings back around the grip from in line with the forearm. */
  dc?: [number];
  /** Right hand direct: wrist, finger direction, palm direction. */
  rp?: V3;
  ra?: V3;
  rn?: V3;
  lp?: V3;
  la?: V3;
  ln?: V3;
  re?: V3;
  le?: V3;
  rg?: Grip;
  lg?: Grip;
  rc?: [number, number];
  lc?: [number, number];
}

type Channel = Exclude<keyof Key, 'u'>;

class Track {
  readonly u: number[];
  readonly v: number[][];
  readonly m: number[][];
  readonly dim: number;
  constructor(us: number[], vs: number[][]) {
    this.u = us;
    this.v = vs;
    this.dim = vs[0].length;
    const n = us.length;
    this.m = vs.map(() => new Array(this.dim).fill(0));
    for (let d = 0; d < this.dim; d++) {
      const delta: number[] = [];
      for (let i = 0; i < n - 1; i++) delta.push((vs[i + 1][d] - vs[i][d]) / (us[i + 1] - us[i]));
      for (let i = 0; i < n; i++) {
        if (i === 0) this.m[i][d] = n > 1 ? delta[0] : 0;
        else if (i === n - 1) this.m[i][d] = delta[n - 2];
        else this.m[i][d] = delta[i - 1] * delta[i] <= 0 ? 0 : (delta[i - 1] + delta[i]) / 2;
      }
      // Fritsch-Carlson: no overshoot between keys.
      for (let i = 0; i < n - 1; i++) {
        if (delta[i] === 0) {
          this.m[i][d] = 0;
          this.m[i + 1][d] = 0;
          continue;
        }
        const a = this.m[i][d] / delta[i], b = this.m[i + 1][d] / delta[i];
        const s = a * a + b * b;
        if (s > 9) {
          const t = 3 / Math.sqrt(s);
          this.m[i][d] = t * a * delta[i];
          this.m[i + 1][d] = t * b * delta[i];
        }
      }
    }
  }
  eval(u: number, out: number[]): number[] {
    const us = this.u;
    const n = us.length;
    if (n === 1 || u <= us[0]) {
      for (let d = 0; d < this.dim; d++) out[d] = this.v[0][d];
      return out;
    }
    if (u >= us[n - 1]) {
      for (let d = 0; d < this.dim; d++) out[d] = this.v[n - 1][d];
      return out;
    }
    let i = 0;
    while (i < n - 2 && u > us[i + 1]) i++;
    const h = us[i + 1] - us[i];
    const t = (u - us[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    for (let d = 0; d < this.dim; d++) {
      out[d] = h00 * this.v[i][d] + h10 * h * this.m[i][d] + h01 * this.v[i + 1][d] + h11 * h * this.m[i + 1][d];
    }
    return out;
  }
}

function gripVec(g: Grip): number[] {
  const out = new Array(GRIPS.length).fill(0);
  if (typeof g === 'string') out[GRIPS.indexOf(g)] = 1;
  else for (const [k, w] of Object.entries(g)) out[GRIPS.indexOf(k as GripName)] = w ?? 0;
  return out;
}

/**
 * Runs after the keys are evaluated, with the time already wrapped for loops. Keys are the same for
 * every golfer; this is where a motion reaches for something only the golfer's rig knows, such as
 * where this golfer's hat brim is.
 */
export type MotionPost = (spec: PoseSpec, u: number, scale: number, solver: PoseSolver) => void;

export interface MotionOptions {
  loop?: boolean;
  /** How the disc sits in the right hand while this motion drives it by the disc. */
  socket?: SocketKind;
  post?: MotionPost;
}

export class Motion {
  readonly tracks = new Map<Channel, Track>();
  readonly start: number;
  readonly end: number;
  readonly loop: boolean;
  readonly socket: SocketKind;
  readonly discDriven: boolean;
  readonly post: MotionPost | null;
  constructor(keys: Key[], opts: MotionOptions = {}) {
    const sorted = [...keys].sort((a, b) => a.u - b.u);
    this.start = sorted[0].u;
    this.end = sorted[sorted.length - 1].u;
    this.loop = opts.loop ?? false;
    this.socket = opts.socket ?? 'bh';
    this.post = opts.post ?? null;
    const channels = new Set<Channel>();
    for (const k of sorted) for (const c of Object.keys(k)) if (c !== 'u') channels.add(c as Channel);
    for (const c of channels) {
      const us: number[] = [];
      const vs: number[][] = [];
      for (const k of sorted) {
        const v = k[c];
        if (v === undefined) continue;
        us.push(k.u);
        vs.push(c === 'rg' || c === 'lg' ? gripVec(v as Grip) : [...(v as number[])]);
      }
      this.tracks.set(c, new Track(us, vs));
    }
    this.discDriven = this.tracks.has('dp');
  }
}

/* ───────────────────────────── Defaults ───────────────────────────── */

const DEFAULTS: Record<Channel, number[]> = {
  pelvis: [0, -0.012, 0],
  hips: [0, 0, 0],
  chest: [0, 0, 0],
  look: [0, 4, 0],
  fr: [0.13, -0.12, -8, 0, 0],
  fl: [-0.13, -0.12, 8, 0, 0],
  dp: [0.2, 0.9, 0],
  dn: [0, 1, 0],
  dg: [1, 0, 0],
  dc: [0],
  rp: [0.215, 0.885, 0.01],
  ra: [0.05, -1, 0.08],
  rn: [-1, 0, 0.15],
  lp: [-0.215, 0.885, 0.01],
  la: [-0.05, -1, 0.08],
  ln: [1, 0, 0.15],
  re: [0.25, 0, 1],
  le: [-0.25, 0, 1],
  rg: gripVec('relax'),
  lg: gripVec('relax'),
  rc: [0, 0],
  lc: [0, 0],
};

const _s: number[] = new Array(12).fill(0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0);

function sample(m: Motion, c: Channel, u: number): number[] {
  const t = m.tracks.get(c);
  if (!t) {
    const d = DEFAULTS[c];
    for (let i = 0; i < d.length; i++) _s[i] = d[i];
    return _s;
  }
  return t.eval(u, _s);
}

function footFrom(m: Motion, c: 'fr' | 'fl', u: number, scale: number, f: Foot): void {
  const s = sample(m, c, u);
  f.x = s[0] * scale; f.z = s[1] * scale; f.yaw = s[2]; f.heel = s[3]; f.lift = Math.max(0, s[4]) * scale;
}

/**
 * Fill a pose spec from a motion at time u. `scale` is height / 1.8. Also returns where the disc
 * would be, for motions that drive the hand by the disc.
 */
export function evalMotion(m: Motion, u: number, scale: number, solver: PoseSolver, spec: PoseSpec): PoseSpec {
  if (m.loop) {
    const len = m.end - m.start;
    u = m.start + ((((u - m.start) % len) + len) % len);
  }
  let s = sample(m, 'pelvis', u);
  spec.pelvis.set(s[0] * scale, s[1] * scale, s[2] * scale);
  s = sample(m, 'hips', u);
  spec.hips.set(s[0], s[1], s[2]);
  s = sample(m, 'chest', u);
  spec.chest.set(s[0], s[1], s[2]);
  s = sample(m, 'look', u);
  spec.look.set(s[0], s[1], s[2]);
  footFrom(m, 'fr', u, scale, spec.footR);
  footFrom(m, 'fl', u, scale, spec.footL);
  if (m.discDriven) {
    s = sample(m, 'dp', u);
    _a.set(s[0] * scale, s[1] * scale, s[2] * scale);
    s = sample(m, 'dn', u);
    _b.set(s[0], s[1], s[2]).normalize();
    s = sample(m, 'dg', u);
    _c.set(s[0], s[1], s[2]);
    _c.addScaledVector(_b, -_c.dot(_b)).normalize();
    frameQ(AX, AY, _c, _b, _dq);
    solver.handFromDisc(m.socket, _a, _dq, spec.handR);
  } else {
    s = sample(m, 'rp', u);
    spec.handR.p.set(s[0] * scale, s[1] * scale, s[2] * scale);
    s = sample(m, 'ra', u);
    _a.set(s[0], s[1], s[2]);
    s = sample(m, 'rn', u);
    _b.set(s[0], s[1], s[2]);
    solver.handQ('R', _a, _b, spec.handR.q);
  }
  s = sample(m, 'lp', u);
  spec.handL.p.set(s[0] * scale, s[1] * scale, s[2] * scale);
  s = sample(m, 'la', u);
  _a.set(s[0], s[1], s[2]);
  s = sample(m, 'ln', u);
  _b.set(s[0], s[1], s[2]);
  solver.handQ('L', _a, _b, spec.handL.q);
  s = sample(m, 're', u);
  spec.poleR.set(s[0], s[1], s[2]).normalize();
  s = sample(m, 'le', u);
  spec.poleL.set(s[0], s[1], s[2]).normalize();
  s = sample(m, 'rg', u);
  for (let i = 0; i < GRIPS.length; i++) spec.gripR[i] = Math.max(0, s[i]);
  s = sample(m, 'lg', u);
  for (let i = 0; i < GRIPS.length; i++) spec.gripL[i] = Math.max(0, s[i]);
  s = sample(m, 'rc', u);
  spec.clavR[0] = s[0]; spec.clavR[1] = s[1];
  s = sample(m, 'lc', u);
  spec.clavL[0] = s[0]; spec.clavL[1] = s[1];
  spec.lookFix = 0;
  if (m.post) m.post(spec, u, scale, solver);
  return spec;
}

const UPPERARM_R = bi('upperarm_R'), FOREARM_R = bi('forearm_R');

/** Sine of the most the wrist bends out of the disc plane. */
const MAX_WRIST_SIN = Math.sin((38 * Math.PI) / 180);
const _f = new THREE.Vector3(), _n = new THREE.Vector3(), _g = new THREE.Vector3(), _p = new THREE.Vector3();
const _q = new THREE.Quaternion();

/**
 * Evaluate and solve a motion. For disc-driven motions the grip point around the rim is not keyed:
 * it is chosen so the hand lines up with the forearm, then turned by the keyed wrist cock. The disc
 * is round, so this only changes where the hand holds it.
 */
export function solveMotion(m: Motion, u: number, scale: number, solver: PoseSolver, spec: PoseSpec, sol: Solved): void {
  evalMotion(m, u, scale, solver, spec);
  solver.solve(spec, sol);
  if (!m.discDriven) return;
  if (m.loop) {
    const len = m.end - m.start;
    u = m.start + ((((u - m.start) % len) + len) % len);
  }
  const cock = sample(m, 'dc', u)[0];
  let s = sample(m, 'dp', u);
  _p.set(s[0] * scale, s[1] * scale, s[2] * scale);
  s = sample(m, 'dn', u);
  _n.set(s[0], s[1], s[2]).normalize();
  // Aim the hand along the line from the elbow to the disc: the disc is fixed, so this settles fast.
  for (let iter = 0; iter < 3; iter++) {
    _f.copy(_p).sub(sol.pos[iter === 0 ? UPPERARM_R : FOREARM_R]).normalize();
    // Tilt the disc rather than bend the wrist past what a wrist can do.
    const c = _f.dot(_n);
    if (Math.abs(c) > MAX_WRIST_SIN) {
      _n.addScaledVector(_f, -(c - Math.sign(c) * MAX_WRIST_SIN)).normalize();
    }
    solver.gripAligned(m.socket, _n, _f, cock, _g);
    frameQ(AX, AY, _g, _n, _dq);
    solver.handFromDisc(m.socket, _p, _dq, spec.handR);
    solver.solve(spec, sol);
  }
  void _q;
}

function blendFoot(fa: Foot, fb: Foot, w: number, fo: Foot): void {
  fo.x = fa.x + (fb.x - fa.x) * w; fo.z = fa.z + (fb.z - fa.z) * w; fo.yaw = fa.yaw + (fb.yaw - fa.yaw) * w;
  fo.heel = fa.heel + (fb.heel - fa.heel) * w; fo.lift = fa.lift + (fb.lift - fa.lift) * w;
}

const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();

function blendHand(ha: HandTarget, hb: HandTarget, w: number, ho: HandTarget): void {
  ho.p.lerpVectors(ha.p, hb.p, w);
  // slerpQuaternions copies its first argument into the output before reading the second, so
  // with ho === hb it would slerp a toward itself: read both ends before writing.
  ho.q.slerpQuaternions(_qa.copy(ha.q), _qb.copy(hb.q), w);
}

/**
 * Blend b into a by w (positions and angles linearly, rotations by slerp). out may be a, b, or
 * neither: every field reads both ends before it writes (copy-then-lerp would overwrite b first
 * when out is b). Allocates nothing: it runs every swing frame.
 */
export function blendSpec(a: PoseSpec, b: PoseSpec, w: number, out: PoseSpec): PoseSpec {
  out.pelvis.lerpVectors(a.pelvis, b.pelvis, w);
  out.hips.lerpVectors(a.hips, b.hips, w);
  out.chest.lerpVectors(a.chest, b.chest, w);
  out.look.lerpVectors(a.look, b.look, w);
  blendFoot(a.footL, b.footL, w, out.footL);
  blendFoot(a.footR, b.footR, w, out.footR);
  blendHand(a.handL, b.handL, w, out.handL);
  blendHand(a.handR, b.handR, w, out.handR);
  out.poleL.lerpVectors(a.poleL, b.poleL, w).normalize();
  out.poleR.lerpVectors(a.poleR, b.poleR, w).normalize();
  for (let i = 0; i < GRIPS.length; i++) {
    out.gripL[i] = a.gripL[i] + (b.gripL[i] - a.gripL[i]) * w;
    out.gripR[i] = a.gripR[i] + (b.gripR[i] - a.gripR[i]) * w;
  }
  for (let i = 0; i < 2; i++) {
    out.clavL[i] = a.clavL[i] + (b.clavL[i] - a.clavL[i]) * w;
    out.clavR[i] = a.clavR[i] + (b.clavR[i] - a.clavR[i]) * w;
  }
  out.lookFix = a.lookFix + (b.lookFix - a.lookFix) * w;
  return out;
}

/* ─────────────────────── Out of a short reach-back ─────────────────────── */

const _top = emptySpec(), _topSolved = createSolved();

/**
 * The top of a throw's full reach-back (u = 1), solved into a scratch spec that the next call
 * overwrites: the guide for blendFromShortReach.
 */
export function reachBackTop(m: Motion, scale: number, solver: PoseSolver): PoseSpec {
  solveMotion(m, 1, scale, solver, _top, _topSolved);
  return _top;
}

/** One arm's target in the frame of the pelvis's turn. */
interface ArmLocal { p: THREE.Vector3; q: THREE.Quaternion; pole: THREE.Vector3 }
const armLocal = (): ArmLocal => ({ p: new THREE.Vector3(), q: new THREE.Quaternion(), pole: new THREE.Vector3() });
const _la = { L: armLocal(), R: armLocal() }, _lb = { L: armLocal(), R: armLocal() }, _lt = { L: armLocal(), R: armLocal() };
const _yq = new THREE.Quaternion(), _qo = new THREE.Quaternion();
const _UP = new THREE.Vector3(0, 1, 0);
const SIDES = ['L', 'R'] as const;
const DEG2RAD = Math.PI / 180;

/**
 * The pelvis's turn about the vertical (rad). Not the chest's twist on top of it: carrying the arms
 * with that as well swings a forehand's off arm through its elbow pole (an elbow snap), while the
 * pelvis alone already keeps a hand that starts low in front clear of the hips.
 */
const turnOf = (s: PoseSpec) => s.hips.x * DEG2RAD;

function toLocal(s: PoseSpec, side: 'L' | 'R', out: ArmLocal): void {
  const yaw = turnOf(s);
  const h = side === 'L' ? s.handL : s.handR;
  out.p.copy(h.p).sub(s.pelvis).applyAxisAngle(_UP, -yaw);
  out.q.copy(_yq.setFromAxisAngle(_UP, -yaw)).multiply(h.q);
  out.pole.copy(side === 'L' ? s.poleL : s.poleR).applyAxisAngle(_UP, -yaw);
}

/**
 * Slerp from qa to qb on the arc that passes ref's side, short or long: both ends are taken on
 * ref's half of the quaternion sphere, then joined by the great arc between them. Overwrites qa and
 * qb. The shortest arc swaps sides when the ends pass half a turn apart, turning the hand over in a
 * single frame.
 */
function slerpVia(qa: THREE.Quaternion, qb: THREE.Quaternion, ref: THREE.Quaternion, w: number, out: THREE.Quaternion): void {
  if (qa.dot(ref) < 0) qa.set(-qa.x, -qa.y, -qa.z, -qa.w);
  if (qb.dot(ref) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
  if (w <= 0) { out.copy(qa); return; }
  if (w >= 1) { out.copy(qb); return; }
  const c = Math.max(-1, Math.min(1, qa.dot(qb)));
  const th = Math.acos(c), s = Math.sin(th);
  // Near-equal ends: a straight blend is as good. Ends a full turn apart have no arc: take the short one.
  if (s < 1e-4) {
    if (c > 0) out.set(qa.x + (qb.x - qa.x) * w, qa.y + (qb.y - qa.y) * w, qa.z + (qb.z - qa.z) * w, qa.w + (qb.w - qa.w) * w).normalize();
    else out.slerpQuaternions(qa, qb, w);
    return;
  }
  const ka = Math.sin((1 - w) * th) / s, kb = Math.sin(w * th) / s;
  out.set(qa.x * ka + qb.x * kb, qa.y * ka + qb.y * kb, qa.z * ka + qb.z * kb, qa.w * ka + qb.w * kb).normalize();
}

/**
 * The forward swing out of a reach-back that stopped short: blend a (where it stopped) into b (the
 * full forward swing at this moment) by w, with top the full reach-back's top (reachBackTop). out
 * may be a, b, or neither; from w = 1 on, out is b.
 *
 * Body, legs, and grips blend as blendSpec does. The arms are blended in the frame of the
 * pelvis's turn and carried round with it, the way the body carries them: blended in place, a hand
 * that starts low in front cuts straight through the turning hips. The hand rotations take
 * the arc on the top's side, so they turn the way the full swing turns them; the shortest arc
 * flips sides when the two ends pass half a turn apart, as a forehand's do mid-blend.
 */
export function blendFromShortReach(a: PoseSpec, b: PoseSpec, w: number, out: PoseSpec, top: PoseSpec): PoseSpec {
  if (w >= 1) return out === b ? out : blendSpec(b, b, 0, out);
  // Read both ends' arms before anything is written: out may be either.
  const yaw = turnOf(a) + (turnOf(b) - turnOf(a)) * w;
  for (const side of SIDES) {
    toLocal(a, side, _la[side]);
    toLocal(b, side, _lb[side]);
    toLocal(top, side, _lt[side]);
  }
  blendSpec(a, b, w, out);
  _yq.setFromAxisAngle(_UP, yaw);
  for (const side of SIDES) {
    const la = _la[side], lb = _lb[side], h = side === 'L' ? out.handL : out.handR;
    h.p.lerpVectors(la.p, lb.p, w).applyAxisAngle(_UP, yaw).add(out.pelvis);
    slerpVia(la.q, lb.q, _lt[side].q, w, _qo);
    h.q.copy(_yq).multiply(_qo);
    (side === 'L' ? out.poleL : out.poleR).lerpVectors(la.pole, lb.pole, w).normalize().applyAxisAngle(_UP, yaw);
  }
  return out;
}

export { emptySpec };
