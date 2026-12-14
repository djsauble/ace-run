/**
 * Fitting the MakeHuman head to a photo's proportions, before the photo goes on it.
 *
 * The photo gives two pupils, the mouth, the chin, and the jaw outline (FaceTextureDef). The head
 * is posed like the photo's head (a turn, a nod, a roll, and an orthographic camera: a face crop is
 * far enough away), and two things are solved in turn until they agree:
 *   - the pose and the camera, from the landmarks and the outline;
 *   - a mix of the asset's face targets (chin height and width, jaw, cheeks, head shapes, fat), so
 *     the head's own mouth, chin, and outline land where the photo's are. Weights are kept to the
 *     targets' range and pulled gently toward the neutral face, so the head stays a plausible one.
 * The asset has no target for eye spacing or for the mouth's height, so what the targets cannot
 * reach (and a little they can) is finished by a smooth warp of the face front, small and bounded:
 * eye sockets slide apart or together, the mouth and chin move up or down, the outline in or out.
 *
 * Everything is in proportions: only ratios to the eye spacing are fitted, never the head's size.
 */
import * as THREE from 'three';
import type { FaceTextureDef } from '../../../core/types';
import { morph, targetWeights } from '../shape';
import { headShape, refreshHeadShape, type HeadShape } from './face-measure';
import { fitProxyPositions } from './fit';
import type { PartContext } from './types';

/* ───────────────────────────── Pose and projection ───────────────────────────── */

/** Photo pose: a turn (yaw), a nod (pitch), a roll, and a similarity onto the photo (normalized image units). */
export interface FacePose {
  yaw: number;
  pitch: number;
  roll: number;
  scale: number;
  tx: number;
  ty: number;
}

/** Bind-space head point to photo (normalized image coordinates, origin top-left), about `pivot`. */
export function projectPoint(pose: FacePose, pivot: THREE.Vector3, x: number, y: number, z: number, out: [number, number] = [0, 0]): [number, number] {
  const px = x - pivot.x, py = y - pivot.y, pz = z - pivot.z;
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw), cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  // Yaw about +Y, then pitch about +X.
  const x1 = cy * px + sy * pz, z1 = -sy * px + cy * pz;
  const y2 = cp * py - sp * z1;
  // The camera looks along +Z at the face: the golfer's right (+X) is on the image's left, up is up.
  const a = -x1, b = -y2;
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
  out[0] = pose.tx + pose.scale * (cr * a - sr * b);
  out[1] = pose.ty + pose.scale * (sr * a + cr * b);
  return out;
}

/** Depth toward the photo's camera (smaller is nearer) and the facing of a normal (1 faces the camera). */
export function viewDepth(pose: FacePose, pivot: THREE.Vector3, x: number, y: number, z: number): number {
  const px = x - pivot.x, py = y - pivot.y, pz = z - pivot.z;
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw), cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const z1 = -sy * px + cy * pz;
  return sp * py + cp * z1;
}

export function viewFacing(pose: FacePose, nx: number, ny: number, nz: number): number {
  return -viewDepth(pose, new THREE.Vector3(), nx, ny, nz);
}

/* ───────────────────────────── Photo landmarks ───────────────────────────── */

interface PhotoMarks {
  /** Image-left and image-right pupils: the golfer's right and left eyes. */
  eyeA: [number, number];
  eyeB: [number, number];
  mouth: [number, number];
  chin: [number, number];
  contour: [number, number][];
  ipd: number;
}

function photoMarks(f: FaceTextureDef, aspect: number): PhotoMarks {
  // Landmarks are normalized per axis; work in units of image height so x and y agree.
  const P = (p: [number, number]): [number, number] => [p[0] * aspect, p[1]];
  let a = P(f.leftEye), b = P(f.rightEye);
  if (a[0] > b[0]) [a, b] = [b, a];
  return {
    eyeA: a, eyeB: b, mouth: P(f.mouth), chin: P(f.chin),
    contour: (f.contour ?? []).map(P),
    ipd: Math.hypot(b[0] - a[0], b[1] - a[1]),
  };
}

/* ───────────────────────────── The model ───────────────────────────── */

/** Target stems the fit may move, with how strongly each is held to the neutral face. */
const STEMS: { stem: string; bipolar: boolean; hold: number }[] = [
  { stem: 'chin-height', bipolar: true, hold: 0.008 },
  { stem: 'chin-width', bipolar: true, hold: 0.03 },
  { stem: 'chin-bones', bipolar: true, hold: 0.03 },
  { stem: 'cheek-volume', bipolar: true, hold: 0.04 },
  { stem: 'cheek-bones', bipolar: true, hold: 0.05 },
  { stem: 'head-fat', bipolar: true, hold: 0.04 },
  { stem: 'head-oval', bipolar: false, hold: 0.03 },
  { stem: 'head-round', bipolar: false, hold: 0.03 },
  { stem: 'head-square', bipolar: false, hold: 0.03 },
  { stem: 'head-triangular', bipolar: false, hold: 0.03 },
  // Proportions: eye spacing and height, face width and length, the mouth's height.
  { stem: 'eyes-trans-horiz', bipolar: true, hold: 0.01 },
  { stem: 'eyes-trans-vert', bipolar: true, hold: 0.02 },
  { stem: 'head-scale-horiz', bipolar: true, hold: 0.015 },
  { stem: 'head-scale-vert', bipolar: true, hold: 0.02 },
  { stem: 'mouth-trans-vert', bipolar: true, hold: 0.01 },
];

/** Pseudo-vertices in a Variable's deltas: the pupils, which ride the eye helpers' targets. */
const PUPIL_R = -1, PUPIL_L = -2;

interface Variable {
  target: string;
  hold: number;
  /** Weight in the body as built. */
  w0: number;
  /** Bind-space delta per unit weight, by morph vertex (only vertices the fit reads). */
  d: Map<number, [number, number, number]>;
}

/** The head points the fit reads, as a mutable working copy. */
interface Model {
  pivot: THREE.Vector3;
  /** Morph vertex per point: pupils are eye-mesh centers and do not move with the targets. */
  cand: Int32Array;
  pupilR: THREE.Vector3;
  pupilL: THREE.Vector3;
  mouthV: [number, number];
  chinV: number;
  /** The chin's surface around chinV: the photo's chin is the lowest point of its outline. */
  chinRing: Int32Array;
}

const MOUTH_V: [number, number] = [474, 523];
/**
 * How far in front of the eyeball's center the fit takes the photographed pupil (meters, toward
 * the camera). None: people look into the lens, so a pupil lies on the line from its eyeball's
 * center to the camera and projects onto that center. Taking a forward-looking pupil instead put a
 * turned head's eyes a few millimeters toward the nose, and the fit undid half the turn to match.
 */
const PUPIL_FWD = 0;
const CHIN_V = 747;

export interface FaceFit {
  pose: FacePose;
  /** Image aspect (width over height) the pose's x is scaled by. */
  aspect: number;
  /** RMS landmark error over the eye spacing, before and after the fit. */
  errorBefore: number;
  errorAfter: number;
  /** Final weight of each face target the fit set (absolute, 0..1). */
  weights: Record<string, number>;
  /** Target deltas to bind space (the rest mesh's height to the golfer's). */
  restScale: number;
  /** The warp as applied, so applyFaceFit can replay it exactly; null when the warp was off. */
  warp: FaceWarp | null;
  /** Largest warp displacement applied, meters. */
  warpMax: number;
  /** What the warp asked for at each control (meters, before the limit): eyes, mouth, chin. */
  warpAsk: { at: string; dx: number; dy: number }[];
}

/** A control of the residual warp: a point on the face plane (relative to `pivot`), its move, and its reach. */
export interface WarpControl {
  x: number;
  y: number;
  dx: number;
  dy: number;
  r: number;
}

export interface FaceWarp {
  pivot: [number, number, number];
  /** Depth of the ear's front: only the face in front of it moves. */
  frontZ: number;
  ctrl: WarpControl[];
}

/**
 * Reshape the head by a fit solved earlier (a baked one, tools/bake-faces.mjs): the same weights
 * and warp, applied in the same order, so the head comes out as fitFaceShape left it.
 */
export function applyFaceFit(ctx: PartContext, fit: FaceFit): void {
  applyWeights(ctx, fit.weights, new Map(targetWeights(ctx.params)), fit.restScale);
  if (fit.warp) applyWarp(ctx, fit.warp);
}

/** Add each target's change from the weight the body was built with, to every vertex it touches. */
function applyWeights(ctx: PartContext, weights: Record<string, number>, built: Map<string, number>, sRest: number): void {
  const { pos } = ctx.body;
  const nSk = ctx.body.nSkinned;
  for (const [name, w] of Object.entries(weights)) {
    const dw = w - (built.get(name) ?? 0);
    if (Math.abs(dw) < 1e-5) continue;
    const t = ctx.asset.targets.get(name);
    if (!t) continue;
    const k = t.scale * sRest * dw;
    for (let i = 0; i < t.idx.length; i++) {
      const vv = t.idx[i];
      if (vv >= nSk) continue;
      pos[vv * 3] += t.delta[i * 3] * k;
      pos[vv * 3 + 1] += t.delta[i * 3 + 1] * k;
      pos[vv * 3 + 2] += t.delta[i * 3 + 2] * k;
    }
  }
}

/**
 * Solve the photo pose and the head's face shape, and reshape the head in place (ctx.body.pos and
 * the body geometry). `aspect` is the photo's width over its height.
 */
export function fitFaceShape(ctx: PartContext, face: FaceTextureDef, aspect: number, opts: { warp?: boolean } = {}): FaceFit {
  const h = headShape(ctx);
  const marks = photoMarks(face, aspect);
  const { pos } = ctx.body;

  // Rest-to-bind scale: the head is only scaled and moved by the bind re-pose.
  const rest = morph(ctx.asset, targetWeights(ctx.params));
  let minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < ctx.asset.counts.body; v++) {
    minY = Math.min(minY, rest[v * 3 + 1]);
    maxY = Math.max(maxY, rest[v * 3 + 1]);
  }
  const sRest = ctx.rig.H / (maxY - minY);

  // Silhouette candidates: the face in front of the ears, above the neck.
  const cand: number[] = [];
  const earFrontZ = h.ear.front.z;
  for (const v of h.headVerts) {
    if (h.isEar[v]) continue;
    if (pos[v * 3 + 2] > earFrontZ + 0.004) continue;
    if (pos[v * 3 + 1] > h.eye.y + 0.03 * h.k) continue;
    cand.push(v);
  }
  const model: Model = {
    pivot: h.eye.clone(),
    cand: Int32Array.from(cand),
    pupilR: h.eyeR.clone().add(new THREE.Vector3(0, 0, -PUPIL_FWD)),
    pupilL: h.eyeL.clone().add(new THREE.Vector3(0, 0, -PUPIL_FWD)),
    mouthV: MOUTH_V,
    chinV: CHIN_V,
    chinRing: chinRing(h, pos),
  };

  // The pupils move as the eyeball's own vertices do: the mean of the eye proxy's references, by side.
  const eyeRefs: [Set<number>, Set<number>] = [new Set(), new Set()];
  const ep = ctx.asset.proxies.eyes;
  for (let i = 0; i < ep.ref.length; i++) {
    const v = ep.ref[i];
    eyeRefs[pos[v * 3] >= h.eye.x ? 0 : 1].add(v);
  }
  // Variables: each face target's delta at the points the fit reads.
  const reads = new Set<number>([...cand, ...MOUTH_V, CHIN_V, ...model.chinRing, ...eyeRefs[0], ...eyeRefs[1]]);
  const built = new Map(targetWeights(ctx.params));
  const vars: Variable[] = [];
  for (const s of STEMS) {
    const names = s.bipolar ? [`face/${s.stem}-decr`, `face/${s.stem}-incr`] : [`face/${s.stem}`];
    for (const name of names) {
      const t = ctx.asset.targets.get(name);
      if (!t) continue;
      const d = new Map<number, [number, number, number]>();
      const k = t.scale * sRest;
      for (let i = 0; i < t.idx.length; i++) {
        const v = t.idx[i];
        if (reads.has(v)) d.set(v, [t.delta[i * 3] * k, t.delta[i * 3 + 1] * k, t.delta[i * 3 + 2] * k]);
      }
      eyeRefs.forEach((refs, side) => {
        const m: [number, number, number] = [0, 0, 0];
        for (const v of refs) {
          const dv = d.get(v);
          if (dv) for (let c = 0; c < 3; c++) m[c] += dv[c] / refs.size;
        }
        if (m[0] || m[1] || m[2]) d.set(side === 0 ? PUPIL_R : PUPIL_L, m);
      });
      vars.push({ target: name, hold: s.hold, w0: built.get(name) ?? 0, d });
    }
  }

  const ev = createEvaluator(model, marks, pos);
  let pose = initialPose(ev, model, marks);
  const errorBefore = ev.rms(pose, null);
  const w = vars.map((v) => v.w0);
  const delta = (): WeightDelta => ({ vars, dw: w.map((x, j) => x - vars[j].w0) });
  for (let round = 0; round < 4; round++) {
    pose = refinePose(ev, pose, delta());
    solveShape(ev, pose, vars, w);
  }
  pose = refinePose(ev, pose, delta());

  // Apply the solved weights to every vertex the targets touch (body and helpers).
  const weights: Record<string, number> = {};
  vars.forEach((v, j) => (weights[v.target] = w[j]));
  applyWeights(ctx, weights, built, sRest);
  // The eyes moved with their targets: measure them again for the warp and the final pose.
  const h2 = refreshHeadShape(ctx);
  model.pupilR.copy(h2.eyeR).z -= PUPIL_FWD;
  model.pupilL.copy(h2.eyeL).z -= PUPIL_FWD;
  let warpMax = 0;
  let warp: FaceWarp | null = null;
  const warpAsk: FaceFit['warpAsk'] = [];
  if (opts.warp !== false) {
    warp = warpControls(h2, model.pivot, pose, marks, ctx.body.pos, warpAsk);
    warpMax = applyWarp(ctx, warp);
    pose = refinePose(ev, pose);
  }
  const errorAfter = ev.rms(pose, null);
  return { pose, aspect, errorBefore, errorAfter, weights, restScale: sRest, warp, warpMax, warpAsk };
}

/* ───────────────────────────── Residuals ───────────────────────────── */

interface Evaluator {
  /** Residuals (over the photo's eye spacing), and per residual which point it read. */
  residuals(pose: FacePose, wd: WeightDelta | null): Float64Array;
  rms(pose: FacePose, wd: WeightDelta | null): number;
  count: number;
  weightsOf: Float64Array;
}

/** A trial change of target weights, applied on the fly. */
interface WeightDelta {
  vars: Variable[];
  dw: number[];
}

const BINS = 720;
/** How much the jaw outline counts against the four landmarks; it is what sees a turned head. */
const CONTOUR_W = 1.0;
const WEDGE = 6; // bins each side (3 degrees)

function createEvaluator(model: Model, m: PhotoMarks, pos: Float32Array): Evaluator {
  const nC = m.contour.length;
  // eyes (4), mouth (2), chin (2), contour radial (nC)
  const count = 8 + nC;
  const weightsOf = new Float64Array(count);
  weightsOf.fill(1, 0, 4);
  weightsOf[4] = weightsOf[5] = 1.2;
  // The chin's outline is nearly level at its bottom, so where along it the lowest point lies is
  // poorly seen, and on a turned or nodding head it is not the midline: it says little about a turn.
  weightsOf[6] = 0.2; weightsOf[7] = 1.6;
  for (let k = 0; k < nC; k++) {
    // The outline's ends sit at the temples, where hair and ears make them least sure.
    const t = nC > 1 ? k / (nC - 1) : 0.5;
    // Vision's outline runs inside the true chin at the bottom (the chin landmark is the bottom),
    // so the outline speaks mostly for the jaw's width, along the sides.
    const bottom = Math.exp(-(((t - 0.5) / 0.16) ** 2));
    weightsOf[8 + k] = CONTOUR_W * (0.55 + 0.45 * Math.sin(Math.PI * t)) * (1 - 0.8 * bottom);
  }
  const pt: [number, number] = [0, 0];
  const bestR = new Float64Array(BINS), bestI = new Int32Array(BINS);
  const n = model.cand.length;
  const proj = new Float64Array(n * 2);
  const at = (v: number, wd: WeightDelta | null, out: THREE.Vector3) => {
    out.set(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    if (wd) {
      for (let j = 0; j < wd.vars.length; j++) {
        const d = wd.vars[j].d.get(v);
        if (d && wd.dw[j]) out.x += d[0] * wd.dw[j], out.y += d[1] * wd.dw[j], out.z += d[2] * wd.dw[j];
      }
    }
    return out;
  };
  const tmp = new THREE.Vector3();
  const pupilP = new THREE.Vector3();
  const pupil = (which: number, wd: WeightDelta | null) => {
    pupilP.copy(which === PUPIL_R ? model.pupilR : model.pupilL);
    if (wd) {
      for (let j = 0; j < wd.vars.length; j++) {
        const d = wd.vars[j].d.get(which);
        if (d && wd.dw[j]) pupilP.x += d[0] * wd.dw[j], pupilP.y += d[1] * wd.dw[j], pupilP.z += d[2] * wd.dw[j];
      }
    }
    return pupilP;
  };
  // Down in the photo, across its eye line.
  const ex = m.eyeB[0] - m.eyeA[0], ey = m.eyeB[1] - m.eyeA[1];
  const downX = -ey / m.ipd, downY = ex / m.ipd;
  const chinP = new THREE.Vector3();
  /**
   * The chin as the photo shows it: the point of the chin lowest in the picture. On a frontal face
   * that is the menton; on a turned or nodding one it moves off the midline along the chin's curve.
   */
  const lowestChin = (pose: FacePose, wd: WeightDelta | null) => {
    let best = -Infinity;
    for (let i = 0; i < model.chinRing.length; i++) {
      at(model.chinRing[i], wd, tmp);
      projectPoint(pose, model.pivot, tmp.x, tmp.y, tmp.z, pt);
      const d = pt[0] * downX + pt[1] * downY;
      if (d > best) { best = d; chinP.copy(tmp); }
    }
    return chinP;
  };
  const centerOf = (pose: FacePose, wd: WeightDelta | null): [number, number] => {
    const e = projectPoint(pose, model.pivot, model.pivot.x, model.pivot.y, model.pivot.z, [0, 0]);
    const ma = at(model.mouthV[0], wd, new THREE.Vector3()).add(at(model.mouthV[1], wd, tmp)).multiplyScalar(0.5);
    const mo = projectPoint(pose, model.pivot, ma.x, ma.y, ma.z, [0, 0]);
    return [(e[0] + mo[0]) / 2, (e[1] + mo[1]) / 2];
  };
  const silhouette = (pose: FacePose, wd: WeightDelta | null, c: [number, number]) => {
    bestR.fill(-1);
    bestI.fill(-1);
    for (let i = 0; i < n; i++) {
      const v = model.cand[i];
      at(v, wd, tmp);
      projectPoint(pose, model.pivot, tmp.x, tmp.y, tmp.z, pt);
      proj[i * 2] = pt[0];
      proj[i * 2 + 1] = pt[1];
      const dx = pt[0] - c[0], dy = pt[1] - c[1];
      const b = Math.floor(((Math.atan2(dy, dx) / (Math.PI * 2)) * BINS + BINS) % BINS);
      const r = Math.hypot(dx, dy);
      if (r > bestR[b]) { bestR[b] = r; bestI[b] = i; }
    }
  };
  const contourModel = (k: number, c: [number, number]): [number, number] => {
    const q = m.contour[k];
    const dx = q[0] - c[0], dy = q[1] - c[1];
    const ang = Math.atan2(dy, dx);
    const b0 = Math.floor(((ang / (Math.PI * 2)) * BINS + BINS) % BINS);
    let best = -1, bi = -1;
    for (let o = -WEDGE; o <= WEDGE; o++) {
      const b = (b0 + o + BINS) % BINS;
      if (bestI[b] < 0) continue;
      const i = bestI[b];
      const px = proj[i * 2] - c[0], py = proj[i * 2 + 1] - c[1];
      const r = (px * dx + py * dy) / Math.hypot(dx, dy);
      if (r > best) { best = r; bi = i; }
    }
    return [best, bi];
  };
  const residuals = (pose: FacePose, wd: WeightDelta | null) => {
    const r = new Float64Array(count);
    const s = 1 / m.ipd;
    const put = (i: number, p: THREE.Vector3, q: [number, number]) => {
      projectPoint(pose, model.pivot, p.x, p.y, p.z, pt);
      r[i] = (q[0] - pt[0]) * s * weightsOf[i];
      r[i + 1] = (q[1] - pt[1]) * s * weightsOf[i + 1];
    };
    put(0, pupil(PUPIL_R, wd), m.eyeA);
    put(2, pupil(PUPIL_L, wd), m.eyeB);
    const ma = at(model.mouthV[0], wd, new THREE.Vector3()).add(at(model.mouthV[1], wd, tmp)).multiplyScalar(0.5);
    put(4, ma, m.mouth);
    put(6, lowestChin(pose, wd), m.chin);
    const c = centerOf(pose, wd);
    silhouette(pose, wd, c);
    for (let k = 0; k < nC; k++) {
      const q = m.contour[k];
      const rq = Math.hypot(q[0] - c[0], q[1] - c[1]);
      const [rm] = contourModel(k, c);
      r[8 + k] = rm < 0 ? 0 : (rq - rm) * s * weightsOf[8 + k];
    }
    return r;
  };
  return {
    count,
    weightsOf,
    residuals,
    rms(pose, wd) {
      const r = residuals(pose, wd);
      let e = 0, ww = 0;
      for (let i = 0; i < count; i++) {
        e += r[i] * r[i];
        ww += weightsOf[i] * weightsOf[i];
      }
      return Math.sqrt(e / ww);
    },
  };
}

/** Head vertices on the chin's curve: within a few centimeters of the menton, below the lips. */
function chinRing(h: HeadShape, pos: Float32Array): Int32Array {
  const cx = pos[CHIN_V * 3], cy = pos[CHIN_V * 3 + 1], cz = pos[CHIN_V * 3 + 2];
  const R = 0.03 * h.k;
  const out: number[] = [CHIN_V];
  for (const v of h.headVerts) {
    if (v === CHIN_V || h.isEar[v]) continue;
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (y > h.mouth.y - 0.015 * h.k) continue;
    if (Math.hypot(x - cx, y - cy, z - cz) < R) out.push(v);
  }
  return Int32Array.from(out);
}

/* ───────────────────────────── Pose solve ───────────────────────────── */

const DEG = Math.PI / 180;

/** Eyes alone fix scale, roll, and offset for a given turn and nod. */
function poseFromEyes(model: Model, m: PhotoMarks, yaw: number, pitch: number): FacePose {
  const base: FacePose = { yaw, pitch, roll: 0, scale: 1, tx: 0, ty: 0 };
  const a = projectPoint(base, model.pivot, model.pupilR.x, model.pupilR.y, model.pupilR.z, [0, 0]);
  const b = projectPoint(base, model.pivot, model.pupilL.x, model.pupilL.y, model.pupilL.z, [0, 0]);
  const mv = [b[0] - a[0], b[1] - a[1]], pv = [m.eyeB[0] - m.eyeA[0], m.eyeB[1] - m.eyeA[1]];
  const scale = Math.hypot(pv[0], pv[1]) / Math.max(1e-9, Math.hypot(mv[0], mv[1]));
  const roll = Math.atan2(pv[1], pv[0]) - Math.atan2(mv[1], mv[0]);
  const pose: FacePose = { yaw, pitch, roll, scale, tx: 0, ty: 0 };
  const a2 = projectPoint(pose, model.pivot, model.pupilR.x, model.pupilR.y, model.pupilR.z, [0, 0]);
  pose.tx = m.eyeA[0] - a2[0];
  pose.ty = m.eyeA[1] - a2[1];
  return pose;
}

function initialPose(ev: Evaluator, model: Model, m: PhotoMarks): FacePose {
  let best: FacePose | null = null, bestE = Infinity;
  for (let yaw = -50; yaw <= 50; yaw += 4) {
    for (let pitch = -8; pitch <= 8; pitch += 8) {
      const p = poseFromEyes(model, m, yaw * DEG, pitch * DEG);
      const e = ev.rms(p, null) + 0.0005 * pitch * pitch;
      if (e < bestE) { bestE = e; best = p; }
    }
  }
  return best!;
}

const KEYS: (keyof FacePose)[] = ['yaw', 'pitch', 'roll', 'scale', 'tx', 'ty'];

/** Gauss-Newton on the pose, with mild priors against a large nod and a large roll. */
function refinePose(ev: Evaluator, start: FacePose, wd: WeightDelta | null = null): FacePose {
  let pose = { ...start };
  // A nod would stretch or squash the face to fit; that is the shape's job, so nods cost.
  const prior = (p: FacePose) => [p.pitch / (8 * DEG) * 0.15, p.roll / (20 * DEG) * 0.02];
  const full = (p: FacePose) => {
    const r = ev.residuals(p, wd);
    return [...r, ...prior(p)];
  };
  let r0 = full(pose);
  let e0 = r0.reduce((s, v) => s + v * v, 0);
  for (let it = 0; it < 8; it++) {
    const steps = [0.3 * DEG, 0.3 * DEG, 0.2 * DEG, pose.scale * 0.003, 0.002, 0.002];
    const J: number[][] = [];
    for (let j = 0; j < 6; j++) {
      const p1 = { ...pose };
      (p1[KEYS[j]] as number) += steps[j];
      const a = full(p1);
      J.push(a.map((v, i) => (v - r0[i]) / steps[j]));
    }
    // Normal equations with Levenberg damping.
    const A = Array.from({ length: 6 }, () => new Float64Array(6));
    const g = new Float64Array(6);
    for (let i = 0; i < r0.length; i++) {
      for (let a = 0; a < 6; a++) {
        g[a] += J[a][i] * r0[i];
        for (let b = 0; b < 6; b++) A[a][b] += J[a][i] * J[b][i];
      }
    }
    let improved = false;
    for (const lam of [1e-3, 1e-2, 1e-1, 1]) {
      const M = A.map((row, a) => Array.from(row, (v, b) => v + (a === b ? lam * (A[a][a] + 1e-9) : 0)));
      const dx = solve(M, Array.from(g, (v) => -v));
      if (!dx) continue;
      const p = { ...pose };
      KEYS.forEach((k, j) => ((p[k] as number) += dx[j]));
      p.yaw = Math.max(-60 * DEG, Math.min(60 * DEG, p.yaw));
      p.pitch = Math.max(-25 * DEG, Math.min(25 * DEG, p.pitch));
      const r = full(p);
      const e = r.reduce((s, v) => s + v * v, 0);
      if (e < e0) {
        improved = e0 - e > 1e-7;
        pose = p; r0 = r; e0 = e;
        break;
      }
    }
    if (!improved) break;
  }
  return pose;
}

/** Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/* ───────────────────────────── Shape solve ───────────────────────────── */

/**
 * Target weights for a fixed pose: a box-constrained, regularized least squares on the residuals
 * linearized at the current weights, by coordinate descent. Weights are applied to `ev`'s positions
 * as it goes, so the next round linearizes at the new shape.
 */
function solveShape(ev: Evaluator, pose: FacePose, vars: Variable[], w: number[]): void {
  const nv = vars.length;
  // The evaluator reads positions as built; express the current solution as a delta from them.
  const cur = (): WeightDelta => ({ vars, dw: w.map((x, j) => x - vars[j].w0) });
  const r0 = ev.residuals(pose, cur());
  const J: Float64Array[] = [];
  const eps = 0.2;
  for (let j = 0; j < nv; j++) {
    const d = cur();
    d.dw[j] += eps;
    const r1 = ev.residuals(pose, d);
    J.push(r1.map((v, i) => (v - r0[i]) / eps));
  }
  // Minimize |r0 + J dx|^2 + sum hold_j (w_j + dx_j)^2 over 0 <= w + dx <= 1.
  const dx = new Float64Array(nv);
  const res = Float64Array.from(r0);
  for (let sweep = 0; sweep < 200; sweep++) {
    let moved = 0;
    for (let j = 0; j < nv; j++) {
      const Jj = J[j];
      let num = 0, den = vars[j].hold;
      for (let i = 0; i < res.length; i++) {
        num += Jj[i] * res[i];
        den += Jj[i] * Jj[i];
      }
      num += vars[j].hold * (w[j] + dx[j]);
      let nx = dx[j] - num / den;
      nx = Math.max(-w[j], Math.min(1 - w[j], nx));
      const step = nx - dx[j];
      if (Math.abs(step) > 1e-7) {
        for (let i = 0; i < res.length; i++) res[i] += Jj[i] * step;
        dx[j] = nx;
        moved += Math.abs(step);
      }
    }
    if (moved < 1e-6) break;
  }
  // A partial step: the silhouette is only piecewise linear.
  for (let j = 0; j < nv; j++) w[j] += dx[j] * 0.8;
}

/* ───────────────────────────── Residual warp ───────────────────────────── */

/**
 * What the targets left: controls that move the face front smoothly so the eyes, mouth, chin, and
 * outline land on the photo's, in the face plane only, bounded to a few millimeters.
 */
function warpControls(h: HeadShape, pivot: THREE.Vector3, pose: FacePose, m: PhotoMarks, pos: Float32Array, ask: FaceFit['warpAsk']): FaceWarp {
  // Photo point back to the head's face plane (meters, relative to the eye midpoint), ignoring depth.
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
  const toPlane = (q: [number, number]): [number, number] => {
    const u = (q[0] - pose.tx) / pose.scale, v = (q[1] - pose.ty) / pose.scale;
    const a = cr * u + sr * v, b = -sr * u + cr * v;
    // a = -x', b = -y' in the turned frame; undo the turn approximately for points near the face plane.
    return [-a / Math.max(0.5, Math.cos(pose.yaw)), -b / Math.max(0.5, Math.cos(pose.pitch))];
  };
  const here = (p: THREE.Vector3): [number, number] => {
    const q = projectPoint(pose, pivot, p.x, p.y, p.z, [0, 0]);
    return toPlane(q);
  };
  // Controls: [x, y] on the face plane, [dx, dy] wanted, and a radius of influence.
  const ctrl: WarpControl[] = [];
  const add = (p: THREE.Vector3, q: [number, number], r: number, keepX = false, keepY = false) => {
    const a = here(p), b = toPlane(q);
    ctrl.push({ x: p.x - pivot.x, y: p.y - pivot.y, dx: keepX ? 0 : b[0] - a[0], dy: keepY ? 0 : b[1] - a[1], r });
  };
  const pR = h.eyeR.clone().add(new THREE.Vector3(0, 0, -PUPIL_FWD));
  const pL = h.eyeL.clone().add(new THREE.Vector3(0, 0, -PUPIL_FWD));
  // Eye spacing only: the eye line's height is the pose's to fit.
  add(pR, m.eyeA, 0.022, false, true);
  add(pL, m.eyeB, 0.022, false, true);
  const mouth = new THREE.Vector3(pos[MOUTH_V[0] * 3], pos[MOUTH_V[0] * 3 + 1], pos[MOUTH_V[0] * 3 + 2])
    .add(new THREE.Vector3(pos[MOUTH_V[1] * 3], pos[MOUTH_V[1] * 3 + 1], pos[MOUTH_V[1] * 3 + 2])).multiplyScalar(0.5);
  add(mouth, m.mouth, 0.025, true, false);
  const chin = new THREE.Vector3(pos[CHIN_V * 3], pos[CHIN_V * 3 + 1], pos[CHIN_V * 3 + 2]);
  add(chin, m.chin, 0.03, true, false);
  // Anchors that hold the forehead and the back of the head still.
  ctrl.push({ x: 0, y: 0.06 * h.k, dx: 0, dy: 0, r: 0.04 });
  // Eyes move apart or together only: a shift of both one way is the pose's error, not the face's.
  const spread = (ctrl[0].dx - ctrl[1].dx) / 2;
  ctrl[0].dx = spread;
  ctrl[1].dx = -spread;
  ['eyeR', 'eyeL', 'mouth', 'chin'].forEach((at, i) => ask.push({ at, dx: ctrl[i].dx, dy: ctrl[i].dy }));
  // The targets now carry eye spacing, face width, and the mouth's height; the warp only finishes.
  const LIMIT = 0.004;
  for (const c of ctrl) {
    const l = Math.hypot(c.dx, c.dy);
    if (l > LIMIT) { c.dx *= LIMIT / l; c.dy *= LIMIT / l; }
  }
  return { pivot: [pivot.x, pivot.y, pivot.z], frontZ: h.ear.front.z, ctrl };
}

/** Move the face front by the warp's controls (normalized Gaussian blend). Returns the largest move. */
function applyWarp(ctx: PartContext, warp: FaceWarp): number {
  const { pos, nSkinned } = ctx.body;
  const { ctrl, frontZ } = warp;
  const pivot = { x: warp.pivot[0], y: warp.pivot[1] };
  let maxMove = 0;
  for (let v = 0; v < nSkinned; v++) {
    const x = pos[v * 3] - pivot.x, y = pos[v * 3 + 1] - pivot.y, z = pos[v * 3 + 2];
    if (y > 0.09 || y < -0.17 || Math.abs(x) > 0.11) continue;
    // Only the face front moves; the back of the head and the ears stay.
    const front = 1 - smooth(frontZ - 0.035, frontZ - 0.005, z);
    if (front <= 0) continue;
    let sx = 0, sy = 0, sw = 0, wsum = 0;
    for (const c of ctrl) {
      const d2 = ((x - c.x) ** 2 + (y - c.y) ** 2) / (c.r * c.r);
      const g = Math.exp(-d2);
      // Mirror the eye controls' influence by side, so one eye's move never drags the other.
      if (c.dx !== 0 && Math.sign(x) !== Math.sign(c.x) && Math.abs(x) > 0.004) continue;
      sx += c.dx * g; sy += c.dy * g; sw += g;
      wsum = Math.max(wsum, g);
    }
    if (sw <= 0) continue;
    // Influence fades where no control is near, so far parts keep still.
    const k = front * Math.min(1, wsum * 1.5);
    const mx = (sx / sw) * k, my = (sy / sw) * k;
    pos[v * 3] += mx;
    pos[v * 3 + 1] += my;
    maxMove = Math.max(maxMove, Math.hypot(mx, my));
  }
  return maxMove;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/* ───────────────────────────── After reshaping ───────────────────────────── */

/**
 * Bring everything built from the old positions up to date: smooth normals (body and helpers, as
 * build.ts makes them) and the body's render geometry.
 */
export function refreshBodyGeometry(ctx: PartContext): void {
  const { pos, normal, nSkinned, geometry, rIdx } = ctx.body;
  normal.fill(0, 0, nSkinned * 3);
  const accum = (idx: ArrayLike<number>, map: ArrayLike<number>) => {
    for (let i = 0; i < idx.length; i += 3) {
      const a = map[idx[i]], b = map[idx[i + 1]], c = map[idx[i + 2]];
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
      const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      for (const v of [a, b, c]) {
        normal[v * 3] += nx; normal[v * 3 + 1] += ny; normal[v * 3 + 2] += nz;
      }
    }
  };
  accum(ctx.asset.index, rIdx);
  for (const hp of Object.values(ctx.asset.helpers)) accum(hp.index, hp.rIdx);
  for (let v = 0; v < nSkinned; v++) {
    const l = Math.hypot(normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]) || 1;
    normal[v * 3] /= l; normal[v * 3 + 1] /= l; normal[v * 3 + 2] /= l;
  }
  const P = geometry.getAttribute('position') as THREE.BufferAttribute;
  const N = geometry.getAttribute('normal') as THREE.BufferAttribute;
  for (let r = 0; r < rIdx.length; r++) {
    const v = rIdx[r];
    P.setXYZ(r, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    N.setXYZ(r, normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]);
  }
  P.needsUpdate = true;
  N.needsUpdate = true;
}

/**
 * The eyes, brows, and lashes were fitted to the head before the face part reshaped it, and they
 * belong to the view, not to a part. Once the view has put them on the head bone, find them by
 * their proxy's own index array and refit them to the reshaped head.
 */
export function refitHeadProxies(ctx: PartContext): number {
  const { proxies } = ctx.asset;
  let n = 0;
  ctx.head.bone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const idx = mesh.geometry.index?.array;
    for (const p of [proxies.eyes, proxies.brows, proxies.lashes]) {
      if (idx !== p.index) continue;
      const vp = fitProxyPositions(p, ctx.body.pos);
      const a = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let r = 0; r < p.rIdx.length; r++) a.setXYZ(r, vp[p.rIdx[r] * 3], vp[p.rIdx[r] * 3 + 1], vp[p.rIdx[r] * 3 + 2]);
      a.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      n++;
    }
  });
  return n;
}
