/**
 * From a morphed MakeHuman body to a mesh bound to the existing rig (rig.ts, pose.ts).
 *
 * MakeHuman's rest pose bends the elbows about 45 degrees, kinks the knees a little, and turns the
 * palms down. The pose solver needs straight limbs along fixed bind directions with an identity
 * bind rotation on every bone, so we first re-pose the body with MakeHuman's own skeleton and
 * weights: arms straight at ARM_ABDUCTION in the frontal plane, palms facing the thighs with the
 * thumbs forward, legs straight from hip to ankle, feet flat. Forearm twist is spread along the
 * forearm so the wrist does not wrap. Then the rig's joints are read off the re-posed skeleton and
 * MakeHuman's weights are handed to the rig's bones, with limb weight spread over the twist bones
 * by position along the limb.
 */
import * as THREE from 'three';
import type { GolferAppearance } from '../../core/types';
import { ARM_ABDUCTION, bi, BONE_COUNT, BONE_NAMES, FINGERS, type FingerName, type FingerRig, type Rig, type V3 } from '../character/rig';
import type { HumanAsset } from './asset';
import { skinDq, writeDq } from './dq';
import { measureHead, type HeadFrame } from './head';

export interface BoundBody {
  rig: Rig;
  /** Morph-vertex positions in the bind pose (body and kept helpers re-posed; joint points placed). */
  pos: Float32Array;
  /** Body plus kept helper vertices: the morph vertices that carry weights. */
  nSkinned: number;
  /** Rig bone index and weight, four per skinned morph vertex. */
  bones: Uint16Array;
  weights: Float32Array;
  /** Per skinned morph vertex, share of weight on arm and leg chains (for painting garments). */
  armness: Float32Array;
  legness: Float32Array;
  /** The canonical head frame fitted to this skull; rig.headOrigin and rig.headScale match it. */
  head: HeadFrame;
  /** Bind-space anatomical landmarks. */
  marks: {
    eyeL: THREE.Vector3; eyeR: THREE.Vector3; crownY: number; chinY: number;
    neckBase: THREE.Vector3; waistY: number; hipY: number;
    shoulderR: THREE.Vector3; shoulderL: THREE.Vector3; ankleY: number;
  };
}

const _v = new THREE.Vector3(), _w = new THREE.Vector3();

/** Rotation turning unit a onto unit b by the shortest arc. */
function swing(a: THREE.Vector3, b: THREE.Vector3): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());
}

/** Rotation taking the orthonormal frame (a0, b0) to (a1, b1). */
function frameRot(a0: THREE.Vector3, b0: THREE.Vector3, a1: THREE.Vector3, b1: THREE.Vector3): THREE.Quaternion {
  const m0 = new THREE.Matrix4().makeBasis(a0, b0, a0.clone().cross(b0));
  const m1 = new THREE.Matrix4().makeBasis(a1, b1, a1.clone().cross(b1));
  return new THREE.Quaternion().setFromRotationMatrix(m1.multiply(m0.transpose()));
}

function twistAngle(q: THREE.Quaternion, axis: THREE.Vector3): number {
  const d = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  let a = 2 * Math.atan2(d, q.w);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

const SIDES = [['R', 1], ['L', -1]] as const;
const FINGER_MH: Record<FingerName, number> = { thumb: 1, index: 2, middle: 3, ring: 4, pinky: 5 };

/** How much of the needed forearm twist each MakeHuman forearm bone takes in the re-pose. */
const TWIST_LA01 = 0.3, TWIST_LA02 = 0.85;

export function bindBody(asset: HumanAsset, morphed: Float32Array, app: GolferAppearance): BoundBody {
  const nBody = asset.counts.body;
  const nSkinned = asset.counts.skinned;
  const nMorph = asset.counts.morph;
  const jb = asset.jointBase;
  const bones = asset.bones;
  const B = (name: string) => {
    const i = asset.boneIndex.get(name);
    if (i === undefined) throw new Error(`no MakeHuman bone ${name}`);
    return i;
  };
  const pos = morphed;

  /* Scale to height and stand on the ground, ankles over z = 0. */
  let minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < nBody; v++) {
    const y = pos[v * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const s = app.heightM / (maxY - minY);
  const jz = (b: number) => pos[(jb + bones[b].head) * 3 + 2];
  const cz = (jz(B('foot.L')) + jz(B('foot.R'))) / 2;
  for (let i = 0; i < nMorph; i++) {
    pos[i * 3] = pos[i * 3] * s;
    pos[i * 3 + 1] = (pos[i * 3 + 1] - minY) * s;
    pos[i * 3 + 2] = (pos[i * 3 + 2] - cz) * s;
  }

  /* Rest skeleton. */
  const nb = bones.length;
  const joint = (j: number) => new THREE.Vector3(pos[(jb + j) * 3], pos[(jb + j) * 3 + 1], pos[(jb + j) * 3 + 2]);
  const h0 = bones.map((b) => joint(b.head));
  const t0 = bones.map((b) => joint(b.tail));
  const G = bones.map(() => new THREE.Quaternion());
  const dir = (a: THREE.Vector3, b: THREE.Vector3) => b.clone().sub(a).normalize();

  const sinA = Math.sin(ARM_ABDUCTION), cosA = Math.cos(ARM_ABDUCTION);
  for (const [S, sg] of SIDES) {
    const n = (x: string) => B(`${x}.${S}`);
    // Arms straight along the bind direction.
    const armDir = new THREE.Vector3(sg * sinA, -cosA, 0);
    for (const ua of ['upperarm01', 'upperarm02']) G[n(ua)] = swing(dir(h0[n(ua)], t0[n(ua)]), armDir);
    const Sf = swing(dir(h0[n('lowerarm01')], t0[n('lowerarm02')]), armDir);
    // Palm toward the thigh, thumb forward.
    const W0 = h0[n('wrist')];
    const A0 = dir(W0, h0[n('finger3-1')]);
    const T0 = h0[n('finger2-1')].clone().sub(h0[n('finger5-1')]);
    T0.addScaledVector(A0, -T0.dot(A0)).normalize();
    const P0 = S === 'R' ? T0.clone().cross(A0) : A0.clone().cross(T0);
    const Ptgt = new THREE.Vector3(-sg * cosA, -sinA, 0);
    const Gh = frameRot(A0, P0, armDir, Ptgt);
    const Q = Gh.clone().multiply(Sf.clone().invert());
    const phi = twistAngle(Q, armDir);
    G[n('lowerarm01')] = new THREE.Quaternion().setFromAxisAngle(armDir, phi * TWIST_LA01).multiply(Sf);
    G[n('lowerarm02')] = new THREE.Quaternion().setFromAxisAngle(armDir, phi * TWIST_LA02).multiply(Sf);
    for (let b = 0; b < nb; b++) {
      if (isUnder(bones, b, n('wrist'))) G[b] = Gh.clone();
    }
    // Legs straight from hip to ankle; feet keep their rest orientation.
    const Hp = h0[n('upperleg01')], K = t0[n('upperleg02')], A = t0[n('lowerleg02')];
    const legDir = dir(Hp, A);
    const Gt = swing(dir(Hp, K), legDir), Gs = swing(dir(K, A), legDir);
    G[n('upperleg01')] = Gt; G[n('upperleg02')] = Gt.clone();
    G[n('lowerleg01')] = Gs; G[n('lowerleg02')] = Gs.clone();
  }

  /* Forward kinematics: new heads, then a rigid transform per bone. */
  const order = topoOrder(bones);
  const h1 = bones.map(() => new THREE.Vector3());
  for (const b of order) {
    const p = bones[b].parent;
    if (p < 0) h1[b].copy(h0[b]);
    else h1[b].copy(h0[b]).sub(h0[p]).applyQuaternion(G[p]).add(h1[p]);
  }
  const real = new Float32Array(nb * 4), dual = new Float32Array(nb * 4);
  for (let b = 0; b < nb; b++) {
    const t = h1[b].clone().sub(_v.copy(h0[b]).applyQuaternion(G[b]));
    writeDq(G[b], t, real, dual, b);
  }
  const tf = (b: number, p: THREE.Vector3) => p.clone().sub(h0[b]).applyQuaternion(G[b]).add(h1[b]);
  const head1 = (name: string) => h1[B(name)].clone();
  const tail1 = (name: string) => tf(B(name), t0[B(name)]);

  // Re-pose the body and the kept helpers, which garments and fitted meshes hang from.
  const wts = new Float32Array(nSkinned * 4);
  for (let i = 0; i < nSkinned * 4; i++) wts[i] = asset.skinW[i] / 255;
  skinDq(real, dual, asset.skinIdx, wts, pos, null, nSkinned);
  for (let b = 0; b < nb; b++) {
    const hj = jb + bones[b].head, tj = jb + bones[b].tail;
    pos[hj * 3] = h1[b].x; pos[hj * 3 + 1] = h1[b].y; pos[hj * 3 + 2] = h1[b].z;
    const tp = tf(b, t0[b]);
    pos[tj * 3] = tp.x; pos[tj * 3 + 1] = tp.y; pos[tj * 3 + 2] = tp.z;
  }

  /* The rig, read off the re-posed skeleton. */
  const bind: V3[] = BONE_NAMES.map(() => [0, 0, 0]);
  const set = (n: string, p: THREE.Vector3) => (bind[bi(n)] = [p.x, p.y, p.z]);
  set('root', new THREE.Vector3());
  set('pelvis', head1('spine05'));
  set('spine1', head1('spine03'));
  set('spine2', head1('spine02'));
  set('spine3', head1('spine01'));
  set('neck', head1('neck01'));
  set('head', head1('head'));
  const armDirR: V3 = [sinA, -cosA, 0];
  let upperArm = 0, forearm = 0, thigh = 0, shin = 0;
  let handLen = 0;
  const fingersR = {} as Record<FingerName, FingerRig>;
  let legDirR: V3 = [0, -1, 0];
  for (const [S, sg] of SIDES) {
    const n = (x: string) => `${x}.${S}`;
    const ad = new THREE.Vector3(sg * sinA, -cosA, 0);
    const sh = head1(n('upperarm01'));
    const el = tail1(n('upperarm02'));
    const wr = tail1(n('lowerarm02'));
    const L1 = el.distanceTo(sh), L2 = wr.distanceTo(el);
    upperArm = L1; forearm = L2;
    const at = (o: THREE.Vector3, d: number) => o.clone().addScaledVector(ad, d);
    set(`clavicle_${S}`, head1(n('clavicle')));
    set(`upperarm_${S}`, sh);
    set(`shoulderHelper_${S}`, sh);
    set(`upperarmTwist1_${S}`, at(sh, L1 / 3));
    set(`upperarmTwist2_${S}`, at(sh, (2 * L1) / 3));
    set(`upperarmFull_${S}`, el);
    set(`elbowHelper_${S}`, el);
    set(`forearm_${S}`, el);
    set(`forearmTwist1_${S}`, at(el, L2 / 3));
    set(`forearmTwist2_${S}`, at(el, (2 * L2) / 3));
    set(`forearmTwist3_${S}`, wr);
    set(`hand_${S}`, wr);
    for (const f of FINGERS) {
      const k = FINGER_MH[f];
      const js = [head1(n(`finger${k}-1`)), head1(n(`finger${k}-2`)), head1(n(`finger${k}-3`)), tail1(n(`finger${k}-3`))];
      for (let i = 0; i < 3; i++) set(`${f}${i + 1}_${S}`, js[i]);
      if (S === 'R') {
        const r = (0.05 - 0.004 * (k - 1)) * 0.19;
        fingersR[f] = { joints: js.map((p) => [p.x, p.y, p.z] as V3), radii: [r, r * 0.9, r * 0.8, r * 0.7] };
      }
    }
    if (S === 'R') handLen = tail1(n('finger3-3')).sub(wr).dot(ad);
    const hip = head1(n('upperleg01'));
    const knee = tail1(n('upperleg02'));
    const ankle = tail1(n('lowerleg02'));
    thigh = knee.distanceTo(hip); shin = ankle.distanceTo(knee);
    set(`thigh_${S}`, hip);
    set(`hipHelper_${S}`, hip);
    set(`thighTwist1_${S}`, hip.clone().lerp(knee, 0.5));
    set(`thighFull_${S}`, knee);
    set(`kneeHelper_${S}`, knee);
    set(`shin_${S}`, knee);
    set(`shinTwist1_${S}`, knee.clone().lerp(ankle, 0.5));
    set(`shinTwist2_${S}`, ankle);
    set(`foot_${S}`, ankle);
    const ball = new THREE.Vector3();
    for (let k = 1; k <= 5; k++) ball.add(head1(n(`toe${k}-1`)));
    set(`toe_${S}`, ball.multiplyScalar(0.2));
    if (S === 'R') {
      const d = ankle.clone().sub(hip).normalize();
      legDirR = [d.x, d.y, d.z];
    }
  }

  const H = app.heightM;
  const eyeR = head1('eye.R'), eyeL = head1('eye.L');
  const eyeMid = eyeR.clone().add(eyeL).multiplyScalar(0.5);
  const neckBase = head1('neck01');
  const handA = armDirR;
  const handP: V3 = [-cosA, -sinA, 0];
  const handT: V3 = [handA[1] * handP[2] - handA[2] * handP[1], handA[2] * handP[0] - handA[0] * handP[2], handA[0] * handP[1] - handA[1] * handP[0]];
  const shoulderR = new THREE.Vector3(...bind[bi('upperarm_R')]);
  const rig: Rig = {
    H, sole: 0, bind,
    upperArm, forearm, thigh, shin,
    armDirR, legDirR,
    handA, handP, handT, handLen,
    fingersR,
    // Set from the measured skull below, once weights are known.
    headOrigin: [0, eyeMid.y, eyeMid.z],
    headScale: 1,
    neckBaseY: neckBase.y,
    waistY: head1('spine04').y,
    shoulderTopY: shoulderR.y + 0.012 * H,
    app,
  };

  /* Weights onto the rig's bones. */
  const mapped = mapWeights(asset, pos, rig, nSkinned);
  smoothGirdle(asset, pos, rig, mapped);

  let crownY = 0, chinY = Infinity;
  for (let v = 0; v < nBody; v++) {
    const y = pos[v * 3 + 1];
    if (y > crownY) crownY = y;
    if (Math.abs(pos[v * 3]) < 0.01 && pos[v * 3 + 2] < eyeMid.z && y < eyeMid.y && y > eyeMid.y - 0.2 * (H / 1.8) && y < chinY) chinY = y;
  }

  /* The canonical head frame, measured on this skull. Only the first renderer's head-space parts
     read rig.headOrigin and rig.headScale (the pose solver does not), so they take the fit. */
  const headB = B('head');
  const underHead = bones.map((_, b) => isUnder(bones, b, headB));
  const isHead = (v: number) => {
    let w = 0;
    for (let k = 0; k < 4; k++) if (underHead[asset.skinIdx[v * 4 + k]]) w += asset.skinW[v * 4 + k];
    return w > 0.5 * 255;
  };
  const head = measureHead(pos, nBody, isHead, eyeL, eyeR, chinY);
  rig.headOrigin = [head.origin.x, head.origin.y, head.origin.z];
  rig.headScale = head.scale;
  return {
    rig,
    pos,
    nSkinned,
    head,
    ...mapped,
    marks: {
      eyeL, eyeR, crownY, chinY,
      neckBase, waistY: head1('spine04').y, hipY: head1('upperleg01.R').y,
      shoulderR, shoulderL: new THREE.Vector3(...bind[bi('upperarm_L')]),
      ankleY: bind[bi('foot_R')][1],
    },
  };
}

function isUnder(bones: HumanAsset['bones'], b: number, root: number): boolean {
  for (let x = b; x >= 0; x = bones[x].parent) if (x === root) return true;
  return false;
}

function topoOrder(bones: HumanAsset['bones']): number[] {
  const depth = (b: number) => {
    let d = 0;
    for (let x = bones[b].parent; x >= 0; x = bones[x].parent) d++;
    return d;
  };
  return bones.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
}

/* ───────────────────────────── Weight transfer ───────────────────────────── */

type Chain = 'ARM' | 'FA' | 'TH' | 'SH';
type Target = { chain: Chain; side: 'R' | 'L' } | [string, number][];

/**
 * Stations along a limb (0 at its root joint, 1 at the next; the arm runs clavicle 0, shoulder 1,
 * elbow 2). Same layout as body.ts: rotation ramps from the clavicle through the half-turn shoulder
 * helper to the upper arm, and twist ramps along each long bone.
 */
const STATIONS: Record<Chain, [number, string][]> = {
  ARM: [[0.72, 'clavicle'], [0.94, 'shoulderHelper'], [1.08, 'upperarm'], [1.36, 'upperarmTwist1'], [1.66, 'upperarmTwist2'], [1.88, 'upperarmFull']],
  FA: [[0.12, 'forearm'], [0.36, 'forearmTwist1'], [0.66, 'forearmTwist2'], [0.94, 'forearmTwist3']],
  TH: [[0.14, 'thigh'], [0.5, 'thighTwist1'], [0.88, 'thighFull']],
  SH: [[0.12, 'shin'], [0.5, 'shinTwist1'], [0.9, 'shinTwist2']],
};

function mhTarget(name: string): Target | null {
  const m = /^(.*)\.([LR])$/.exec(name);
  if (m) {
    const [, base, S] = m;
    const side = S as 'R' | 'L';
    const one = (b: string): [string, number][] => [[`${b}_${S}`, 1]];
    // MakeHuman's clavicle and shoulder weights are faint; the whole girdle is laid out by position.
    if (base === 'clavicle' || base === 'shoulder01' || base === 'upperarm01' || base === 'upperarm02') return { chain: 'ARM', side };
    if (base === 'lowerarm01' || base === 'lowerarm02') return { chain: 'FA', side };
    if (base === 'wrist' || base.startsWith('metacarpal')) return one('hand');
    const f = /^finger(\d)-(\d)$/.exec(base);
    if (f) return one(`${FINGERS[Number(f[1]) - 1]}${f[2]}`);
    if (base === 'pelvis') return [['pelvis', 1]];
    if (base === 'upperleg01' || base === 'upperleg02') return { chain: 'TH', side };
    if (base === 'lowerleg01' || base === 'lowerleg02') return { chain: 'SH', side };
    if (base === 'foot') return one('foot');
    if (base.startsWith('toe')) return one('toe');
    if (base === 'breast') return [['spine2', 0.5], ['spine3', 0.5]];
    return null;
  }
  const C: Record<string, [string, number][]> = {
    root: [['pelvis', 1]],
    spine05: [['pelvis', 1]],
    spine04: [['pelvis', 0.5], ['spine1', 0.5]],
    spine03: [['spine1', 1]],
    spine02: [['spine2', 1]],
    spine01: [['spine3', 1]],
    neck01: [['neck', 1]],
    neck02: [['neck', 1]],
    neck03: [['neck', 1]],
    head: [['head', 1]],
  };
  return C[name] ?? null;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Closest-point parameter on a polyline: segment index plus fraction, extended past the ends. */
function polylineParam(pts: THREE.Vector3[], p: THREE.Vector3): number {
  let best = Infinity, bestS = 0;
  const n = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[i + 1];
    const bx = b.x - a.x, by = b.y - a.y, bz = b.z - a.z;
    const px = p.x - a.x, py = p.y - a.y, pz = p.z - a.z;
    let t = (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz);
    t = Math.max(i === 0 ? -0.6 : 0, Math.min(i === n - 1 ? 1.6 : 1, t));
    const dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < best) {
      best = d;
      bestS = i + t;
    }
  }
  return bestS;
}

/** Girdle smoothing: reach around each shoulder joint (times height), fade width, passes, rate. */
const GIRDLE_R = 0.15, GIRDLE_FADE = 0.06, GIRDLE_PASSES = 12, GIRDLE_RATE = 0.6;

/**
 * Widen the weight transitions around each shoulder. MakeHuman hands the deltoid's cap, the
 * clavicle's skin, and the armpit's folds to different bones with narrow seams between them, which
 * is fine for an arm that moves 40 degrees but turns into creases and a ball-shaped cap when the arm
 * swings 120 degrees and more, as a throw does. Diffusing the weights over the mesh near the joint
 * spreads each seam over a few centimeters, so the pectoral, the lat, and the deltoid stretch from
 * torso to arm the way skin does. The neck and head are left alone.
 */
function smoothGirdle(asset: HumanAsset, pos: Float32Array, rig: Rig, m: { bones: Uint16Array; weights: Float32Array; armness: Float32Array; legness: Float32Array }): void {
  const nBody = asset.counts.body;
  const H = rig.H;
  const neckish = new Set([bi('neck'), bi('head')]);
  const strength = new Float32Array(nBody);
  const joints = [new THREE.Vector3(...rig.bind[bi('upperarm_R')]), new THREE.Vector3(...rig.bind[bi('upperarm_L')])];
  const region: number[] = [];
  for (let v = 0; v < nBody; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const J = joints[x >= 0 ? 0 : 1];
    const d = Math.hypot(x - J.x, y - J.y, z - J.z);
    let s = smooth(Math.max(0, Math.min(1, (GIRDLE_R * H - d) / (GIRDLE_FADE * H))));
    for (let k = 0; k < 4; k++) if (neckish.has(m.bones[v * 4 + k]) && m.weights[v * 4 + k] > 0) s = 0;
    if (s > 0) {
      strength[v] = s;
      region.push(v);
    }
  }
  if (!region.length) return;
  // Neighbors over the welded body mesh.
  const nbr: Set<number>[] = new Array(nBody);
  const idx = asset.index, rIdx = asset.rIdx;
  for (let t = 0; t < idx.length; t += 3) {
    const a = rIdx[idx[t]], b = rIdx[idx[t + 1]], c = rIdx[idx[t + 2]];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      if (p >= nBody || q >= nBody || (!strength[p] && !strength[q])) continue;
      (nbr[p] ??= new Set()).add(q);
      (nbr[q] ??= new Set()).add(p);
    }
  }
  // Dense weights for the region and its rim; everything else reads the mapped weights.
  const slot = new Int32Array(nBody).fill(-1);
  const list: number[] = [];
  const touch = (v: number) => {
    if (slot[v] < 0) {
      slot[v] = list.length;
      list.push(v);
    }
  };
  for (const v of region) {
    touch(v);
    for (const q of nbr[v] ?? []) touch(q);
  }
  let W = new Float32Array(list.length * BONE_COUNT);
  list.forEach((v, i) => {
    for (let k = 0; k < 4; k++) W[i * BONE_COUNT + m.bones[v * 4 + k]] += m.weights[v * 4 + k];
  });
  const used: number[] = [];
  for (let b = 0; b < BONE_COUNT; b++) {
    for (let i = 0; i < list.length; i++) {
      if (W[i * BONE_COUNT + b] > 0) {
        used.push(b);
        break;
      }
    }
  }
  let next = W.slice();
  for (let pass = 0; pass < GIRDLE_PASSES; pass++) {
    for (const v of region) {
      const i = slot[v], ns = nbr[v];
      if (!ns || !ns.size) continue;
      const f = GIRDLE_RATE * strength[v] / ns.size;
      for (const b of used) {
        let avg = 0;
        for (const q of ns) avg += W[slot[q] * BONE_COUNT + b];
        next[i * BONE_COUNT + b] = W[i * BONE_COUNT + b] * (1 - GIRDLE_RATE * strength[v]) + avg * f;
      }
    }
    [W, next] = [next, W];
    next.set(W);
  }
  const armSet = new Set<number>(), legSet = new Set<number>();
  BONE_NAMES.forEach((n, b) => {
    if (/^(upperarm|forearm|elbow|hand|thumb|index|middle|ring|pinky)/.test(n)) armSet.add(b);
    if (/^(thigh|knee|shin|foot|toe)/.test(n)) legSet.add(b);
  });
  const order: number[] = [];
  for (const v of region) {
    const i = slot[v];
    order.length = 0;
    for (let b = 0; b < BONE_COUNT; b++) if (W[i * BONE_COUNT + b] > 1e-4) order.push(b);
    order.sort((a, b) => W[i * BONE_COUNT + b] - W[i * BONE_COUNT + a]);
    let sum = 0, total = 0, arm = 0, leg = 0;
    for (let k = 0; k < order.length; k++) {
      const w = W[i * BONE_COUNT + order[k]];
      if (k < 4) sum += w;
      total += w;
      if (armSet.has(order[k])) arm += w;
      if (legSet.has(order[k])) leg += w;
    }
    for (let k = 0; k < 4; k++) {
      m.bones[v * 4 + k] = k < order.length ? order[k] : 0;
      m.weights[v * 4 + k] = k < order.length ? W[i * BONE_COUNT + order[k]] / sum : 0;
    }
    m.armness[v] = arm / (total || 1);
    m.legness[v] = leg / (total || 1);
  }
}

/** Rig weights for the first `count` morph vertices (body, then kept helpers). */
function mapWeights(asset: HumanAsset, pos: Float32Array, rig: Rig, count: number) {
  const bones = asset.bones;
  // Resolve every MakeHuman bone to a target, inheriting from the nearest mapped ancestor.
  const targets: Target[] = bones.map((b) => {
    for (let x = bones.indexOf(b); x >= 0; x = bones[x].parent) {
      const t = mhTarget(bones[x].name);
      if (t) return t;
    }
    return [['pelvis', 1]];
  });
  const resolved = targets.map((t) => (Array.isArray(t) ? t.map(([n, w]) => [bi(n), w] as [number, number]) : t));
  /** Each chain is a polyline; a point's parameter is segment index plus position along it. */
  const segs = {} as Record<string, { pts: THREE.Vector3[]; st: [number, number][] }>;
  const shoulders: THREE.Vector3[] = [];
  for (const S of ['R', 'L'] as const) {
    const P = (n: string) => new THREE.Vector3(...rig.bind[bi(`${n}_${S}`)]);
    const seg = (chain: Chain, names: string[]) => {
      segs[`${chain}${S}`] = { pts: names.map(P), st: STATIONS[chain].map(([t, n]) => [t, bi(`${n}_${S}`)]) };
    };
    seg('ARM', ['clavicle', 'upperarm', 'forearm']);
    seg('FA', ['forearm', 'hand']);
    seg('TH', ['thigh', 'shin']);
    seg('SH', ['shin', 'foot']);
    shoulders.push(P('upperarm'));
  }
  const clav = [bi('clavicle_R'), bi('clavicle_L')];
  const torsoBones = new Set([bi('spine2'), bi('spine3'), bi('neck')]);
  const H = rig.H;
  const armSet = new Set<number>(), legSet = new Set<number>();
  for (const n of BONE_NAMES) {
    if (/^(upperarm|forearm|elbow|hand|thumb|index|middle|ring|pinky)/.test(n)) armSet.add(bi(n));
    if (/^(thigh|knee|shin|foot|toe)/.test(n)) legSet.add(bi(n));
  }

  const outB = new Uint16Array(count * 4), outW = new Float32Array(count * 4);
  const armness = new Float32Array(count), legness = new Float32Array(count);
  const acc = new Float32Array(BONE_COUNT);
  const touched: number[] = [];
  const addW = (b: number, w: number) => {
    if (acc[b] === 0) touched.push(b);
    acc[b] += w;
  };
  for (let v = 0; v < count; v++) {
    touched.length = 0;
    _w.set(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    for (let k = 0; k < 4; k++) {
      const w = asset.skinW[v * 4 + k] / 255;
      if (w <= 0) continue;
      const t = resolved[asset.skinIdx[v * 4 + k]];
      if (Array.isArray(t)) {
        for (const [b, f] of t) addW(b, w * f);
        continue;
      }
      const sg = segs[`${t.chain}${t.side}`];
      const sp = polylineParam(sg.pts, _w);
      const st = sg.st;
      if (sp <= st[0][0]) addW(st[0][1], w);
      else if (sp >= st[st.length - 1][0]) addW(st[st.length - 1][1], w);
      else {
        for (let i = 0; i < st.length - 1; i++) {
          if (sp <= st[i + 1][0]) {
            const f = smooth((sp - st[i][0]) / (st[i + 1][0] - st[i][0]));
            addW(st[i][1], w * (1 - f));
            addW(st[i + 1][1], w * f);
            break;
          }
        }
      }
    }
    // Upper torso near a shoulder follows that clavicle, as in body.ts, so a shrug or reach
    // carries the trapezius and pectoral with it instead of stretching them.
    for (let side = 0; side < 2; side++) {
      const sh = shoulders[side];
      if ((_w.x >= 0) !== (side === 0)) continue;
      const d = Math.hypot(_w.x - sh.x, (_w.y - sh.y) * 1.2, _w.z - sh.z);
      const c = 0.75 * smooth(Math.max(0, Math.min(1, (0.11 * H - d) / (0.07 * H))));
      if (c <= 0) continue;
      for (const b of [...touched]) {
        if (!torsoBones.has(b)) continue;
        const moved = acc[b] * c * (b === bi('neck') ? 0.3 : 1);
        acc[b] -= moved;
        addW(clav[side], moved);
      }
    }
    touched.sort((a, b) => acc[b] - acc[a]);
    let sum = 0;
    for (let k = 0; k < Math.min(4, touched.length); k++) sum += acc[touched[k]];
    let arm = 0, leg = 0;
    for (const b of touched) {
      if (armSet.has(b)) arm += acc[b];
      if (legSet.has(b)) leg += acc[b];
    }
    let total = 0;
    for (const b of touched) total += acc[b];
    armness[v] = arm / (total || 1);
    legness[v] = leg / (total || 1);
    for (let k = 0; k < 4; k++) {
      if (k < touched.length) {
        outB[v * 4 + k] = touched[k];
        outW[v * 4 + k] = acc[touched[k]] / sum;
      } else {
        outB[v * 4 + k] = 0;
        outW[v * 4 + k] = 0;
      }
    }
    for (const b of touched) acc[b] = 0;
  }
  return { bones: outB, weights: outW, armness, legness };
}
