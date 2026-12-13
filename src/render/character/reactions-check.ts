/**
 * Checks on a solved clip, for tests and the reactions debug scenes: elbows that lock, wrists that
 * bend too far, hands inside the head or torso, feet through the ground or sliding while planted,
 * joints that jump between frames, and how far a clip's ends are from idle. Poses are solved on the
 * first renderer's rig for the golfer, the same way both renderers solve them.
 */
import * as THREE from 'three';
import type { GolferDef } from '../../core/types';
import { CLIPS } from './clips';
import { evalMotion } from './motion';
import { createSolved, emptySpec, mirrorSolved, PoseSolver, type Solved } from './pose';
import { bi, buildRig, type Rig } from './rig';

const DEG = 180 / Math.PI;

export interface ClipSampler {
  rig: Rig;
  solver: PoseSolver;
  /** The solved pose at a clip time (mirrored for a left-hander), as a renderer would show it. */
  at(clip: string, t: number): Solved;
}

const SAMPLERS = new Map<string, ClipSampler>();

export function clipSampler(def: GolferDef, rig?: Rig): ClipSampler {
  const key = rig ? '' : `${def.id}|${JSON.stringify(def.appearance)}|${def.handedness}`;
  const hit = key ? SAMPLERS.get(key) : undefined;
  if (hit) return hit;
  const r = rig ?? buildRig(def.appearance);
  const solver = new PoseSolver(r);
  const spec = emptySpec();
  const solR = createSolved(), solM = createSolved();
  const scale = r.H / 1.8;
  const lefty = def.handedness === 'left';
  const s: ClipSampler = {
    rig: r,
    solver,
    at(clip, t) {
      const m = CLIPS[clip];
      evalMotion(m, t, scale, solver, spec);
      solver.solve(spec, solR);
      if (!lefty) return solR;
      mirrorSolved(solR, solM);
      return solM;
    },
  };
  if (key) SAMPLERS.set(key, s);
  return s;
}

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();

/** Interior elbow angle, degrees (180 is a straight arm). */
export function elbowAngle(sol: Solved, side: 'R' | 'L'): number {
  const S = sol.pos[bi(`upperarm_${side}`)], E = sol.pos[bi(`forearm_${side}`)], W = sol.pos[bi(`hand_${side}`)];
  _v1.copy(S).sub(E).normalize();
  _v2.copy(W).sub(E).normalize();
  return Math.acos(Math.max(-1, Math.min(1, _v1.dot(_v2)))) * DEG;
}

/** Angle between the forearm and the hand's own axis, degrees. */
export function wristBend(rig: Rig, sol: Solved, side: 'R' | 'L'): number {
  const sx = side === 'L' ? -1 : 1;
  _v1.copy(sol.pos[bi(`hand_${side}`)]).sub(sol.pos[bi(`forearm_${side}`)]).normalize();
  _v2.set(rig.handA[0] * sx, rig.handA[1], rig.handA[2]).applyQuaternion(sol.rot[bi(`hand_${side}`)]);
  return Math.acos(Math.max(-1, Math.min(1, _v1.dot(_v2)))) * DEG;
}

/** Points of a hand that must stay out of the head and torso: wrist, palm, and finger joints. */
const HAND_POINTS = ['hand', 'middle1', 'middle3', 'index3', 'thumb3', 'pinky3'];

/** Inside a slightly shrunken head: an ellipsoid in canonical head space, scaled by the rig. */
export function insideHead(rig: Rig, sol: Solved, p: THREE.Vector3): boolean {
  const h = bi('head');
  const hb = rig.bind[h];
  // Head space: undo the head bone's pose, then the canonical frame's origin and scale.
  _v1.copy(p).sub(sol.pos[h]).applyQuaternion(_q.copy(sol.rot[h]).invert());
  const x = (_v1.x + hb[0] - rig.headOrigin[0]) / rig.headScale;
  const y = (_v1.y + hb[1] - rig.headOrigin[1]) / rig.headScale;
  const z = (_v1.z + hb[2] - rig.headOrigin[2]) / rig.headScale;
  return (x / 0.072) ** 2 + ((y + 0.01) / 0.11) ** 2 + ((z - 0.005) / 0.09) ** 2 < 1;
}

/**
 * Inside a slightly shrunken torso: elliptic cylinders around the pelvis, the belly, and the chest,
 * each riding its bone.
 */
export function insideTorso(rig: Rig, sol: Solved, p: THREE.Vector3): boolean {
  const s = rig.H / 1.8;
  const app = rig.app;
  const wide = 1 + 0.25 * (app.build - 0.5);
  const segs: [string, number, number, number, number][] = [
    // bone, y from, y to (m from the bone, 1.8 m golfer), half width, half depth
    ['pelvis', -0.07, 0.06, 0.11 * wide, 0.08 * wide],
    ['spine1', -0.04, 0.1, 0.105 * wide, 0.082 * wide],
    ['spine3', -0.06, 0.13, 0.12 * wide, 0.085 * (1 + 0.3 * app.chest) * wide],
  ];
  for (const [name, y0, y1, rx, rz] of segs) {
    const b = bi(name);
    _v1.copy(p).sub(sol.pos[b]).applyQuaternion(_q.copy(sol.rot[b]).invert()).divideScalar(s);
    if (_v1.y < y0 || _v1.y > y1) continue;
    // The spine bones sit toward the back of the body.
    if ((_v1.x / rx) ** 2 + ((_v1.z + 0.02) / rz) ** 2 < 1) return true;
  }
  return false;
}

const _heel = new THREE.Vector3(), _toe = new THREE.Vector3();

/** Lowest point of a foot (heel or toe tip) above the ground, m. */
export function footClearance(rig: Rig, sol: Solved, side: 'R' | 'L'): number {
  const f = bi(`foot_${side}`), t = bi(`toe_${side}`);
  const fb = rig.bind[f], tb = rig.bind[t];
  // The heel is under and a little behind the ankle; the toe tip a little ahead of the ball.
  _heel.set(0, rig.sole - fb[1], 0.035 * (rig.H / 1.8)).applyQuaternion(sol.rot[f]).add(sol.pos[f]);
  _toe.set(0, rig.sole - tb[1], -0.05 * (rig.H / 1.8)).applyQuaternion(sol.rot[t]).add(sol.pos[t]);
  return Math.min(_heel.y, _toe.y) - rig.sole;
}

/** Joints compared between poses. */
const KEY_JOINTS = ['pelvis', 'head', 'hand_R', 'hand_L', 'forearm_R', 'forearm_L', 'shin_R', 'shin_L', 'foot_R', 'foot_L', 'middle3_R', 'middle3_L'];

/** Largest distance between matching key joints of two poses, m. */
export function poseDistance(a: Solved, b: Solved): number {
  let d = 0;
  for (const n of KEY_JOINTS) d = Math.max(d, a.pos[bi(n)].distanceTo(b.pos[bi(n)]));
  return d;
}

function copySolved(src: Solved, out: Solved): Solved {
  for (let i = 0; i < src.pos.length; i++) {
    out.pos[i].copy(src.pos[i]);
    out.rot[i].copy(src.rot[i]);
  }
  return out;
}

export interface ClipReport {
  /** Worst interior elbow angle (deg) and when. */
  elbow: { deg: number; t: number };
  wrist: { deg: number; t: number };
  /** Lowest foot point relative to the ground (m), and when. */
  foot: { m: number; t: number };
  /** Times a hand point was inside the head or torso, and the first point found. */
  handInHead: number[];
  handInTorso: number[];
  hits: string[];
  /** Planted feet that slid more than 1.5 cm between samples. */
  slides: number[];
  /** Largest joint move between samples 1/60 s apart (m), when, and which joint. */
  jump: { m: number; t: number; joint: string };
  /** Distance from the idle pose at the clip's first and last frame (m). */
  startFromIdle: number;
  endFromIdle: number;
}

/** Sample a clip at 60 Hz and gather everything the checks look at. */
export function checkClip(def: GolferDef, clip: string, rig?: Rig): ClipReport {
  const s = clipSampler(def, rig);
  const m = CLIPS[clip];
  const idle = copySolved(s.at('idle', 0), createSolved());
  const prev = createSolved();
  const rep: ClipReport = {
    elbow: { deg: 0, t: 0 }, wrist: { deg: 0, t: 0 }, foot: { m: Infinity, t: 0 },
    handInHead: [], handInTorso: [], hits: [], slides: [], jump: { m: 0, t: 0, joint: '' }, startFromIdle: 0, endFromIdle: 0,
  };
  const p = new THREE.Vector3();
  const prevBall = [new THREE.Vector3(), new THREE.Vector3()];
  const plantAt: (THREE.Vector3 | null)[] = [null, null];
  const steps = Math.max(2, Math.ceil((m.end - m.start) * 60));
  for (let i = 0; i <= steps; i++) {
    const t = m.start + ((m.end - m.start) * i) / steps;
    const sol = s.at(clip, t);
    if (i === 0) rep.startFromIdle = poseDistance(sol, idle);
    if (i === steps) rep.endFromIdle = poseDistance(sol, idle);
    for (const side of ['R', 'L'] as const) {
      const e = elbowAngle(sol, side);
      if (e > rep.elbow.deg) rep.elbow = { deg: e, t };
      const w = wristBend(s.rig, sol, side);
      if (w > rep.wrist.deg) rep.wrist = { deg: w, t };
      const f = footClearance(s.rig, sol, side);
      if (f < rep.foot.m) rep.foot = { m: f, t };
      for (const n of HAND_POINTS) {
        p.copy(sol.pos[bi(`${n}_${side}`)]);
        if (insideHead(s.rig, sol, p) && rep.handInHead.at(-1) !== t) {
          rep.handInHead.push(t);
          if (rep.hits.length < 6) rep.hits.push(`${n}_${side} head ${t.toFixed(2)}`);
        }
        if (insideTorso(s.rig, sol, p) && rep.handInTorso.at(-1) !== t) {
          rep.handInTorso.push(t);
          if (rep.hits.length < 6) rep.hits.push(`${n}_${side} torso ${t.toFixed(2)}`);
        }
      }
    }
    // A planted foot (ball on the ground) should not slide; a pivot on the ball is fine.
    ['R', 'L'].forEach((side, k) => {
      const ball = sol.pos[bi(`toe_${side}`)];
      const planted = ball.y - s.rig.bind[bi(`toe_${side}`)][1] < 0.004;
      if (!planted) {
        plantAt[k] = null;
      } else if (!plantAt[k]) {
        plantAt[k] = prevBall[k].copy(ball);
      } else if (Math.hypot(ball.x - plantAt[k]!.x, ball.z - plantAt[k]!.z) > 0.015) {
        if (rep.slides.at(-1) !== t) rep.slides.push(t);
        plantAt[k]!.copy(ball);
      }
    });
    if (i > 0) {
      const dt = (m.end - m.start) / steps;
      for (const n of KEY_JOINTS) {
        const d = sol.pos[bi(n)].distanceTo(prev.pos[bi(n)]) * (1 / 60) / dt;
        if (d > rep.jump.m) rep.jump = { m: d, t, joint: n };
      }
    }
    copySolved(sol, prev);
  }
  return rep;
}

/** Human-readable problems with a clip for a golfer, at most a few per kind. */
export function clipFrameIssues(def: GolferDef, clip: string, _samples = 48): string[] {
  const r = checkClip(def, clip);
  const out: string[] = [];
  const f = (t: number) => t.toFixed(2);
  if (r.elbow.deg > 172) out.push(`elbow locks: ${r.elbow.deg.toFixed(0)}° at ${f(r.elbow.t)}`);
  if (r.wrist.deg > 75) out.push(`wrist bends ${r.wrist.deg.toFixed(0)}° at ${f(r.wrist.t)}`);
  if (r.foot.m < -0.01) out.push(`foot ${(-r.foot.m * 100).toFixed(1)} cm under ground at ${f(r.foot.t)}`);
  if (r.handInHead.length) out.push(`hand in head at ${r.handInHead.slice(0, 3).map(f).join(', ')}`);
  if (r.handInTorso.length) out.push(`hand in torso at ${r.handInTorso.slice(0, 3).map(f).join(', ')}`);
  if (r.slides.length) out.push(`planted foot slides at ${r.slides.slice(0, 3).map(f).join(', ')}`);
  if (r.jump.m > 0.16) out.push(`${r.jump.joint} jumps ${(r.jump.m * 100).toFixed(0)} cm in a frame at ${f(r.jump.t)}`);
  if (r.startFromIdle > 0.05 || r.endFromIdle > 0.05) out.push(`ends ${(r.startFromIdle * 100).toFixed(0)} / ${(r.endFromIdle * 100).toFixed(0)} cm from idle`);
  return out;
}
