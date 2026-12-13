/**
 * Garment shells grown from the body. A garment is the part of the body's surface inside its edge
 * fields (neckline, hem, sleeve ends, armholes, waist, leg hems), cut cleanly along those fields,
 * then moved off the skin: out along the normal by the cloth's thickness and ease, and out from the
 * torso's and each limb's axis to where cloth hangs (clothes-drape.ts). Vertices keep the body's
 * weights, so a shell deforms exactly as the skin under it does and never needs rigging.
 *
 * Each shell is then split into panels along real seams (armholes, side seams, the sleeve's
 * underarm seam, the crotch) so plaid, stripes, and the weave run along each panel's grain, and
 * every open edge gets a rolled rim that gives the cloth its thickness.
 */
import type { BottomStyle, TopStyle } from '../../../core/types';
import { DrapeTable, makeAxis, toCyl, type Axis, type Cyl } from './clothes-drape';
import { PANEL } from './clothes-material';
import { addVertex, adjacency, blendWeights, boundaryLoops, clip, computeNormals, emptySurf, surfCount, surfFromBody, type Surf } from './clothes-mesh';
import type { PartContext } from './types';

/** Channels every garment surface carries. */
export const C = { arm: 0, leg: 1, head: 2, e0: 3, e1: 4, e2: 5, e3: 6, u: 7, v: 8, panel: 9, loose: 10 } as const;
export const K = 11;

type V3 = [number, number, number];
const BIG = 1;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/* ───────────────────────────── Body measures ───────────────────────────── */

export interface ClothBody {
  H: number;
  neck: V3;
  /** Torso axis: vertical through x = 0, z = z0. */
  z0: number;
  crotchY: number;
  hipY: number;
  waistY: number;
  /** Shoulder joint, arm direction, hip joint, leg direction: index 0 right, 1 left. */
  sho: [V3, V3];
  armDir: [V3, V3];
  hip: [V3, V3];
  legDir: [V3, V3];
  upperArm: number;
  forearm: number;
  thigh: number;
  shin: number;
  /** Along the leg from the hip joint to the ankle joint. */
  ankleS: number;
  /** Armpit height. */
  pitY: number;
}

export function measureBody(ctx: PartContext): ClothBody {
  const { marks, rig, body } = ctx;
  const H = rig.H;
  const v3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];
  const mirror = (p: V3): V3 => [-p[0], p[1], p[2]];
  const sho = v3(marks.shoulder), ad = v3(marks.armDir), hip = v3(marks.hip), ld = v3(marks.legDir);
  const { pos, nBody, arm, leg } = body;
  let zf = Infinity, zb = -Infinity, crotchY = marks.hipY;
  const yLo = marks.waistY - 0.02 * H, yHi = marks.neckBase.y - 0.1 * H;
  for (let v = 0; v < nBody; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (arm[v] < 0.1 && leg[v] < 0.1 && y > yLo && y < yHi && Math.abs(x) < 0.05) {
      zf = Math.min(zf, z);
      zb = Math.max(zb, z);
    }
    if (Math.abs(x) < 0.012 && y < marks.hipY && y > marks.hipY - 0.15 * H && y < crotchY) crotchY = y;
  }
  // The armpit: the highest body point between the arm and the chest wall.
  let pitY = sho[1] - 0.07 * H;
  for (let v = 0; v < nBody; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (x > sho[0] - 0.03 * H && x < sho[0] + 0.01 * H && Math.abs(z - sho[2]) < 0.012 * H && y < sho[1] - 0.03 * H && arm[v] > 0.25 && arm[v] < 0.75) pitY = Math.max(pitY, y);
  }
  const ankleS = (hip[1] - marks.ankleY) / -ld[1];
  return {
    H,
    neck: v3(marks.neckBase),
    z0: (zf + zb) / 2,
    crotchY,
    hipY: marks.hipY,
    waistY: marks.waistY,
    sho: [sho, mirror(sho)],
    armDir: [ad, mirror(ad)],
    hip: [hip, mirror(hip)],
    legDir: [ld, mirror(ld)],
    upperArm: rig.upperArm,
    forearm: rig.forearm,
    thigh: rig.thigh,
    shin: rig.shin,
    ankleS,
    pitY,
  };
}

/** Station along a limb: index 0 right, 1 left by the sign of x. */
function along(o: V3, d: V3, x: number, y: number, z: number): number {
  return (x - o[0]) * d[0] + (y - o[1]) * d[1] + (z - o[2]) * d[2];
}

/* ───────────────────────────── Styles ───────────────────────────── */

export interface TopSpec {
  style: TopStyle;
  /** Along the arm from the shoulder joint; negative for none. */
  sleeveEnd: number;
  hemY: number;
  /** Cloth off the skin, meters. */
  thick: number;
  /** Share of the hanging drape the torso takes (0 skin-tight .. 1 free). */
  loose: number;
  /** How fast hanging cloth comes back in, meters per meter fallen. */
  taper: number;
  sleeveLoose: number;
  sleeveTaper: number;
  /** Bottom of an open V (button-up), else NaN. */
  vBottom: number;
}

export function topSpec(style: TopStyle, b: ClothBody): TopSpec {
  const H = b.H, ua = b.upperArm, fa = b.forearm;
  const minHem = b.crotchY + 0.012 * H;
  const hem = (dy: number) => Math.max(minHem, b.hipY + dy * H);
  const base = { style, vBottom: NaN };
  switch (style) {
    case 'tee': return { ...base, sleeveEnd: 0.5 * ua, hemY: hem(-0.034), thick: 0.006, loose: 0.9, taper: 0.1, sleeveLoose: 1, sleeveTaper: -0.02 };
    case 'polo': return { ...base, sleeveEnd: 0.54 * ua, hemY: hem(-0.04), thick: 0.0065, loose: 0.85, taper: 0.1, sleeveLoose: 1, sleeveTaper: -0.02 };
    case 'jersey': return { ...base, sleeveEnd: 0.58 * ua, hemY: hem(-0.04), thick: 0.006, loose: 0.9, taper: 0.06, sleeveLoose: 1, sleeveTaper: -0.05 };
    case 'longSleeve': return { ...base, sleeveEnd: ua + 0.96 * fa, hemY: hem(-0.034), thick: 0.005, loose: 0.6, taper: 0.14, sleeveLoose: 0.55, sleeveTaper: 0.06 };
    case 'buttonUp': return { ...base, sleeveEnd: ua + 0.98 * fa, hemY: hem(-0.05), thick: 0.0065, loose: 0.95, taper: 0.06, sleeveLoose: 0.85, sleeveTaper: 0.04, vBottom: b.neck[1] - 0.085 * H };
    case 'hoodie': return { ...base, sleeveEnd: ua + 0.95 * fa, hemY: hem(-0.042), thick: 0.011, loose: 1, taper: 0.04, sleeveLoose: 1, sleeveTaper: 0.03 };
    case 'tank': return { ...base, sleeveEnd: -1, hemY: hem(-0.024), thick: 0.0045, loose: 0.55, taper: 0.14, sleeveLoose: 0, sleeveTaper: 0 };
  }
}

/** Height of the neckline at a point's azimuth around the neck (bind space). */
export function necklineY(style: TopStyle | 'under' | 'underV', b: ClothBody, x: number, z: number): number {
  const H = b.H, nb = b.neck;
  const dx = x - nb[0], dz = z - (nb[2] + 0.004 * H);
  const r = Math.hypot(dx, dz) || 1;
  const front = Math.max(0, -dz / r);
  const back = Math.max(0, dz / r);
  const y0 = nb[1];
  const vee = (w: number, depth: number) => {
    const v = Math.max(0, 1 - Math.abs(dx) / (w * H)) * smooth(0, -0.025 * H, dz);
    return depth * H * v * v * (3 - 2 * v);
  };
  switch (style) {
    case 'jersey':
      return y0 + 0.004 * H - 0.014 * H * front * front + 0.004 * H * back - vee(0.045, 0.055);
    case 'tank':
      return y0 - 0.004 * H - 0.04 * H * Math.pow(front, 1.6) - 0.008 * H * back;
    case 'hoodie':
      return y0 + 0.01 * H - 0.012 * H * front * front + 0.006 * H * back;
    case 'polo':
      return y0 + 0.008 * H - 0.012 * H * front * front + 0.006 * H * back;
    case 'buttonUp':
      return y0 + 0.008 * H - 0.012 * H * front * front + 0.006 * H * back - vee(0.04, 0.085) * 1.04;
    case 'underV':
      return y0 + 0.004 * H - 0.016 * H * front * front + 0.004 * H * back - vee(0.035, 0.07);
    case 'under':
      return y0 + 0.004 * H - 0.02 * H * front * front + 0.004 * H * back;
    default:
      return y0 + 0.005 * H - 0.018 * H * front * front + 0.005 * H * back;
  }
}

/** The tank's armhole: negative inside the scoop around the shoulder. */
function armhole(b: ClothBody, x: number, y: number, z: number): number {
  const H = b.H;
  const sho = b.sho[x >= 0 ? 0 : 1];
  const sg = x >= 0 ? 1 : -1;
  const cx = sho[0] + sg * 0.004 * H, cy = sho[1] - 0.03 * H, cz = sho[2] + 0.002 * H;
  return Math.hypot((x - cx) * 1.25, (y - cy) * 0.62, (z - cz) * 1.05) - 0.05 * H;
}

export interface BottomSpec {
  style: BottomStyle;
  waistY: number;
  /** Along the leg from the hip joint, where the body shell is cut. */
  cutS: number;
  thick: number;
  /** Leg drape share, taper by station, and how far the tube is made round (0 follows the thigh's shape). */
  loose: number;
  taper: (s: number) => number;
  round: number;
  /** Least room around the leg below the crotch, meters. */
  ease: number;
}

export function bottomSpec(style: BottomStyle, b: ClothBody): BottomSpec {
  const H = b.H;
  const waistY = b.hipY + 0.05 * H;
  switch (style) {
    // Trousers narrow fast from the seat to the knee, then fall nearly straight to the hem.
    case 'shorts': return { style, waistY, cutS: 0.8 * b.thigh, thick: 0.005, loose: 1, taper: () => -0.03, round: 0.85, ease: 0.012 };
    case 'pants': return { style, waistY, cutS: b.ankleS - 0.045, thick: 0.005, loose: 1, taper: (s) => (s < b.thigh ? 0.12 : 0.02), round: 0.85, ease: 0.008 };
    case 'joggers': return { style, waistY, cutS: b.ankleS - 0.03, thick: 0.0055, loose: 1, taper: (s) => (s < b.thigh ? 0.1 : 0.06), round: 0.85, ease: 0.012 };
  }
}

/* ───────────────────────────── Shell assembly ───────────────────────────── */

export interface Shell {
  surf: Surf;
  /** Boundary loops of the main surface before panels split (vertex indices into `surf` before split). */
  loops: { kind: 'neck' | 'hem' | 'sleeve' | 'waist' | 'leg' | 'other'; side: number; verts: number[] }[];
}

/** Fields of a top at a body point: neck, hem, sleeve, armhole (positive inside). */
export function topFields(spec: TopSpec, b: ClothBody, x: number, y: number, z: number, arm: number, out: number[]): void {
  const si = x >= 0 ? 0 : 1;
  const gate = smooth(0.25, 0.7, arm);
  out[0] = necklineY(spec.style, b, x, z) - y;
  out[1] = y - spec.hemY + gate * BIG;
  if (spec.sleeveEnd >= 0) {
    out[2] = (1 - gate) * BIG + gate * (spec.sleeveEnd - along(b.sho[si], b.armDir[si], x, y, z));
    out[3] = BIG;
  } else {
    out[2] = BIG - 2 * gate * BIG;
    out[3] = armhole(b, x, y, z);
  }
}

export function bottomFields(spec: BottomSpec, b: ClothBody, x: number, y: number, z: number, arm: number, out: number[]): void {
  const si = x >= 0 ? 0 : 1;
  const H = b.H;
  // The waistband dips a little in front, as trousers sit under a belly.
  const front = Math.max(0, Math.min(1, (b.z0 - z) / (0.1 * H)));
  out[0] = spec.waistY - 0.012 * H * front - y - arm * BIG;
  out[1] = spec.cutS - along(b.hip[si], b.legDir[si], x, y, z);
  out[2] = BIG;
  out[3] = BIG;
}

/**
 * Points spread over the body's surface about every centimeter, with their limb shares: the body's
 * vertices are too sparse along a limb (rings several centimeters apart) to measure centimeter
 * stations. Six floats per point (x, y, z, arm, leg, head), made once per body and shared by every
 * drape table.
 */
const SAMPLES = new WeakMap<object, Float32Array>();
const HAND_BONES = ['hand_R', 'hand_L', ...['thumb', 'index', 'middle', 'ring', 'pinky'].flatMap((f) => [1, 2, 3].flatMap((k) => [`${f}${k}_R`, `${f}${k}_L`]))];
const FOOT_BONES = ['foot_R', 'foot_L', 'toe_R', 'toe_L'];
const CLOTH_BODY = new WeakMap<object, Float32Array>();

/**
 * The body as cloth sees it: blurred over the surface by about a centimeter and a half, so garments
 * glide over nipples, ribs, collarbones, and the spine instead of printing them. The blur is in
 * meters, over each vertex's neighbourhood on the mesh (never across a gap to the arm or the other
 * leg); a smoothing by mesh steps would keep MakeHuman's finely meshed details, which span many
 * vertices. Garment shells and drape tables are built on this; their edges and the hiding still
 * use the real body.
 */
export function clothBody(ctx: PartContext): Float32Array {
  const key = ctx.body.pos;
  let P = CLOTH_BODY.get(key);
  if (P) return P;
  const { index, rIdx, nBody } = ctx.body;
  const src = key;
  const nbr: number[][] = Array.from({ length: nBody }, () => []);
  const area = new Float32Array(nBody);
  for (let t = 0; t < ctx.body.triangles; t++) {
    const a = rIdx[index[t * 3]], b = rIdx[index[t * 3 + 1]], c = rIdx[index[t * 3 + 2]];
    if (a >= nBody || b >= nBody || c >= nBody) continue;
    const e1 = [src[b * 3] - src[a * 3], src[b * 3 + 1] - src[a * 3 + 1], src[b * 3 + 2] - src[a * 3 + 2]];
    const e2 = [src[c * 3] - src[a * 3], src[c * 3 + 1] - src[a * 3 + 1], src[c * 3 + 2] - src[a * 3 + 2]];
    const ar = 0.5 * Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 3;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      area[x] += ar;
      if (!nbr[x].includes(y)) nbr[x].push(y);
      if (!nbr[y].includes(x)) nbr[y].push(x);
    }
  }
  // Three passes of a small kernel compound to a blur of about 1.4 cm and stay cheap where the
  // mesh is dense. Head, hands, and feet wear no cloth and are left alone.
  const { arm, leg, head, pos: P0 } = ctx.body;
  void P0;
  const skip = (v: number) => head[v] > 0.5 || (arm[v] > 0.9 && ctx.boneWeight(v, HAND_BONES) > 0.5) || (leg[v] > 0.9 && ctx.boneWeight(v, FOOT_BONES) > 0.5);
  const skipV = new Uint8Array(nBody);
  for (let v = 0; v < nBody; v++) skipV[v] = skip(v) ? 1 : 0;
  let cur = Float32Array.from(src);
  let nxt = Float32Array.from(src);
  const sigma = 0.0082, R = 2 * sigma, R2 = R * R, k2 = 1 / (2 * sigma * sigma);
  const seen = new Int32Array(nBody).fill(-1);
  const queue: number[] = [];
  let stamp = 0;
  for (let pass = 0; pass < 3; pass++) {
    for (let v = 0; v < nBody; v++) {
      if (skipV[v]) continue;
      const vx = cur[v * 3], vy = cur[v * 3 + 1], vz = cur[v * 3 + 2];
      let sx = 0, sy = 0, sz = 0, sw = 0;
      queue.length = 0;
      queue.push(v);
      stamp++;
      seen[v] = stamp;
      for (let q = 0; q < queue.length && q < 160; q++) {
        const u = queue[q];
        const dx = cur[u * 3] - vx, dy = cur[u * 3 + 1] - vy, dz = cur[u * 3 + 2] - vz;
        const w = Math.exp(-(dx * dx + dy * dy + dz * dz) * k2) * area[u];
        sx += cur[u * 3] * w; sy += cur[u * 3 + 1] * w; sz += cur[u * 3 + 2] * w; sw += w;
        for (const nb of nbr[u]) {
          if (seen[nb] === stamp) continue;
          seen[nb] = stamp;
          const ex = cur[nb * 3] - vx, ey = cur[nb * 3 + 1] - vy, ez = cur[nb * 3 + 2] - vz;
          if (ex * ex + ey * ey + ez * ez < R2) queue.push(nb);
        }
      }
      if (sw > 0) {
        nxt[v * 3] = sx / sw; nxt[v * 3 + 1] = sy / sw; nxt[v * 3 + 2] = sz / sw;
      }
    }
    [cur, nxt] = [nxt, cur];
    nxt.set(cur);
  }
  P = cur;
  CLOTH_BODY.set(key, P);
  return P;
}

const CLOTH_NORMALS = new WeakMap<object, Float32Array>();

/** Smooth normals of the cloth body (clothBody), so offsets never point into a groove. */
export function clothNormals(ctx: PartContext): Float32Array {
  const key = ctx.body.pos;
  let N = CLOTH_NORMALS.get(key);
  if (N) return N;
  const P = clothBody(ctx);
  const { index, rIdx, nBody } = ctx.body;
  N = Float32Array.from(ctx.body.normal);
  const acc = new Float64Array(nBody * 3);
  for (let t = 0; t < ctx.body.triangles; t++) {
    const a = rIdx[index[t * 3]], b = rIdx[index[t * 3 + 1]], c = rIdx[index[t * 3 + 2]];
    if (a >= nBody || b >= nBody || c >= nBody) continue;
    const e1x = P[b * 3] - P[a * 3], e1y = P[b * 3 + 1] - P[a * 3 + 1], e1z = P[b * 3 + 2] - P[a * 3 + 2];
    const e2x = P[c * 3] - P[a * 3], e2y = P[c * 3 + 1] - P[a * 3 + 1], e2z = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      acc[v * 3] += nx; acc[v * 3 + 1] += ny; acc[v * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < nBody; v++) {
    const l = Math.hypot(acc[v * 3], acc[v * 3 + 1], acc[v * 3 + 2]);
    if (l < 1e-12) continue;
    N[v * 3] = acc[v * 3] / l; N[v * 3 + 1] = acc[v * 3 + 1] / l; N[v * 3 + 2] = acc[v * 3 + 2] / l;
  }
  CLOTH_NORMALS.set(key, N);
  return N;
}

export function bodySamples(ctx: PartContext): Float32Array {
  const key = ctx.body.pos;
  let out = SAMPLES.get(key);
  if (out) return out;
  const step = 0.0105;
  const { index, rIdx, arm, leg, head, nBody } = ctx.body;
  const pos = clothBody(ctx);
  const list: number[] = [];
  for (let t = 0; t < ctx.body.triangles; t++) {
    const a = rIdx[index[t * 3]], b = rIdx[index[t * 3 + 1]], c = rIdx[index[t * 3 + 2]];
    if (a >= nBody || b >= nBody || c >= nBody) continue;
    const e = Math.max(
      Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]),
      Math.hypot(pos[b * 3] - pos[c * 3], pos[b * 3 + 1] - pos[c * 3 + 1], pos[b * 3 + 2] - pos[c * 3 + 2]),
      Math.hypot(pos[c * 3] - pos[a * 3], pos[c * 3 + 1] - pos[a * 3 + 1], pos[c * 3 + 2] - pos[a * 3 + 2]),
    );
    const n = Math.max(1, Math.ceil(e / step));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        const w1 = i / n, w2 = j / n, w0 = 1 - w1 - w2;
        list.push(
          pos[a * 3] * w0 + pos[b * 3] * w1 + pos[c * 3] * w2,
          pos[a * 3 + 1] * w0 + pos[b * 3 + 1] * w1 + pos[c * 3 + 1] * w2,
          pos[a * 3 + 2] * w0 + pos[b * 3 + 2] * w1 + pos[c * 3 + 2] * w2,
          arm[a] * w0 + arm[b] * w1 + arm[c] * w2,
          leg[a] * w0 + leg[b] * w1 + leg[c] * w2,
          head[a] * w0 + head[b] * w1 + head[c] * w2,
        );
      }
    }
  }
  out = Float32Array.from(list);
  SAMPLES.set(key, out);
  return out;
}

/** Cylindrical drape around the torso: measured on the torso's surface, applied to any point. */
export class TorsoDrape {
  readonly axis: Axis;
  readonly table: DrapeTable;
  constructor(ctx: PartContext, b: ClothBody, taper: number, top: number) {
    const H = b.H;
    this.axis = makeAxis([0, top, b.z0], [0, -1, 0], [0, 0, -1]);
    this.table = new DrapeTable(0, top - (b.crotchY - 0.04 * H), 0.01, 64);
    const c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
    const yLo = b.crotchY - 0.03 * H;
    const S = bodySamples(ctx);
    for (let i = 0; i < S.length; i += 6) {
      const x = S[i], y = S[i + 1], z = S[i + 2], ar = S[i + 3], lg = S[i + 4], hd = S[i + 5];
      if (ar > 0.3 || hd > 0.1 || y > top || y < yLo) continue;
      // Thighs below the crotch would read as a hollow between the legs; only the outer side counts.
      if (lg > 0.5 && Math.abs(x) < 0.06 * H && y < b.crotchY + 0.02 * H) continue;
      toCyl(this.axis, x, y, z, c);
      this.table.add(c);
    }
    // Cloth hangs from below the shoulders; above, it follows the body. It bridges the cleavage.
    this.table.finish(taper, top - (b.pitY + 0.01 * H), 2, 3, 1);
  }
}

/**
 * Drape around a limb. The bind direction from a joint is not the limb's centerline (the femur runs
 * in from the hip joint to the knee), so each station's ring is measured from its own centroid,
 * smoothed along the limb; cyl() gives coordinates about that centerline.
 */
export class LimbDrape {
  readonly axes: [Axis, Axis];
  readonly tables: [DrapeTable, DrapeTable];
  private readonly centers: [Float32Array, Float32Array];
  private readonly s0: number;
  private readonly ns: number;
  constructor(ctx: PartContext, o: [V3, V3], d: [V3, V3], ref: [V3, V3], share: Float32Array, minShare: number, s0: number, s1: number, from: number, taper: number | ((s: number) => number), round: number) {
    this.axes = [makeAxis(o[0], d[0], ref[0]), makeAxis(o[1], d[1], ref[1])];
    this.tables = [new DrapeTable(s0, s1, 0.01, 48), new DrapeTable(s0, s1, 0.01, 48)];
    this.s0 = s0;
    this.ns = this.tables[0].ns;
    const ns = this.ns;
    const sums = [new Float64Array(ns * 3), new Float64Array(ns * 3)];
    const c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };
    const pts: number[] = [];
    const S = bodySamples(ctx);
    const col = share === ctx.body.arm ? 3 : 4;
    for (let i = 0; i < S.length; i += 6) if (S[i + col] >= minShare) pts.push(S[i], S[i + 1], S[i + 2]);
    for (let i = 0; i < pts.length; i += 3) {
      const si = pts[i] >= 0 ? 0 : 1;
      toCyl(this.axes[si], pts[i], pts[i + 1], pts[i + 2], c);
      const k = Math.round((c.s - s0) / 0.01);
      if (k < 0 || k >= ns) continue;
      sums[si][k * 3] += c.r * Math.cos(c.th);
      sums[si][k * 3 + 1] += c.r * Math.sin(c.th);
      sums[si][k * 3 + 2] += 1;
    }
    this.centers = [new Float32Array(ns * 2), new Float32Array(ns * 2)];
    for (let si = 0; si < 2; si++) {
      const cen = this.centers[si], sm = sums[si];
      let last = -1;
      for (let k = 0; k < ns; k++) {
        if (sm[k * 3 + 2] < 3) continue;
        cen[k * 2] = sm[k * 3] / sm[k * 3 + 2];
        cen[k * 2 + 1] = sm[k * 3 + 1] / sm[k * 3 + 2];
        // Fill a gap by holding the last good center.
        for (let j = last + 1; j < k; j++) {
          cen[j * 2] = last < 0 ? cen[k * 2] : cen[last * 2];
          cen[j * 2 + 1] = last < 0 ? cen[k * 2 + 1] : cen[last * 2 + 1];
        }
        last = k;
      }
      for (let j = last + 1; j < ns && last >= 0; j++) {
        cen[j * 2] = cen[last * 2];
        cen[j * 2 + 1] = cen[last * 2 + 1];
      }
      const tmp = new Float32Array(cen.length);
      for (let it = 0; it < 6; it++) {
        for (let k = 0; k < ns; k++) {
          const a = Math.max(0, k - 1), b = Math.min(ns - 1, k + 1);
          tmp[k * 2] = 0.25 * cen[a * 2] + 0.5 * cen[k * 2] + 0.25 * cen[b * 2];
          tmp[k * 2 + 1] = 0.25 * cen[a * 2 + 1] + 0.5 * cen[k * 2 + 1] + 0.25 * cen[b * 2 + 1];
        }
        cen.set(tmp);
      }
    }
    for (let i = 0; i < pts.length; i += 3) {
      const si = pts[i] >= 0 ? 0 : 1;
      this.cyl(si, pts[i], pts[i + 1], pts[i + 2], c);
      this.tables[si].add(c);
    }
    for (const t of this.tables) {
      t.finish(taper, from, 2, 2, 0.8);
      if (round > 0) roundTable(t, round);
    }
  }

  /** Cylindrical coordinates about this limb's centerline. */
  cyl(si: number, x: number, y: number, z: number, out: Cyl): Cyl {
    const a = this.axes[si];
    const px = x - a.o[0], py = y - a.o[1], pz = z - a.o[2];
    const s = px * a.d[0] + py * a.d[1] + pz * a.d[2];
    const fk = Math.max(0, Math.min(this.ns - 1, (s - this.s0) / 0.01));
    const k0 = Math.floor(fk), k1 = Math.min(this.ns - 1, k0 + 1), w = fk - k0;
    const cen = this.centers[si];
    const c1 = cen[k0 * 2] * (1 - w) + cen[k1 * 2] * w, c2 = cen[k0 * 2 + 1] * (1 - w) + cen[k1 * 2 + 1] * w;
    const qx = px - a.d[0] * s - a.e1[0] * c1 - a.e2[0] * c2;
    const qy = py - a.d[1] * s - a.e1[1] * c1 - a.e2[1] * c2;
    const qz = pz - a.d[2] * s - a.e1[2] * c1 - a.e2[2] * c2;
    const r = Math.hypot(qx, qy, qz) || 1e-9;
    out.s = s;
    out.r = r;
    out.th = Math.atan2(qx * a.e2[0] + qy * a.e2[1] + qz * a.e2[2], qx * a.e1[0] + qy * a.e1[1] + qz * a.e1[2]);
    out.ux = qx / r;
    out.uy = qy / r;
    out.uz = qz / r;
    return out;
  }

  /** Drape radius at a point, with its cylindrical coordinates left in `out`. */
  at(si: number, x: number, y: number, z: number, out: Cyl): number {
    this.cyl(si, x, y, z, out);
    return this.tables[si].at(out);
  }
}

/** Pull each station's ring toward a circle of its mean radius: loose cloth rounds out. */
function roundTable(t: DrapeTable, k: number): void {
  const d = (t as unknown as { drape: Float32Array }).drape;
  for (let si = 0; si < t.ns; si++) {
    let m = 0;
    for (let ti = 0; ti < t.nt; ti++) m += d[si * t.nt + ti];
    m /= t.nt;
    for (let ti = 0; ti < t.nt; ti++) d[si * t.nt + ti] += (m - d[si * t.nt + ti]) * k;
  }
}

const _c: Cyl = { s: 0, r: 0, th: 0, ux: 0, uy: 0, uz: 0 };

/**
 * Smooth a displacement field without shrinking it: a vertex takes its neighbours' mean only where
 * that moves it farther out, so a hollow the drape filled stays filled while binning ripples fade.
 */
function smoothField(s: Surf, disp: Float32Array, iters: number, adj: number[][]): void {
  const n = surfCount(s);
  const tmp = new Float32Array(disp.length);
  for (let it = 0; it < iters; it++) {
    for (let v = 0; v < n; v++) {
      const nb = adj[v];
      const dx = disp[v * 3], dy = disp[v * 3 + 1], dz = disp[v * 3 + 2];
      tmp[v * 3] = dx; tmp[v * 3 + 1] = dy; tmp[v * 3 + 2] = dz;
      if (!nb.length) continue;
      let x = 0, y = 0, z = 0;
      for (const w of nb) {
        x += disp[w * 3]; y += disp[w * 3 + 1]; z += disp[w * 3 + 2];
      }
      const k = 1 / nb.length;
      const mx = 0.5 * dx + 0.5 * x * k, my = 0.5 * dy + 0.5 * y * k, mz = 0.5 * dz + 0.5 * z * k;
      if (mx * mx + my * my + mz * mz >= dx * dx + dy * dy + dz * dz) {
        tmp[v * 3] = mx; tmp[v * 3 + 1] = my; tmp[v * 3 + 2] = mz;
      }
    }
    disp.set(tmp);
  }
}

/**
 * The shell of a garment: body triangles inside `fields`, cut along them, displaced by `move`
 * (which returns the displacement for a body point and also sets the loose channel), smoothed,
 * with normals from the new shape.
 */
export function growShell(
  ctx: PartContext,
  fields: (x: number, y: number, z: number, arm: number, leg: number, out: number[]) => void,
  move: (p: V3, n: V3, ch: number[], out: V3) => number,
  smoothIters = 6,
  extend?: (s: Surf) => void,
): Surf {
  const { arm, leg, head, nBody } = ctx.body;
  // Edges are placed on the same smoothed surface the shell is made of, so cuts stay straight.
  const pos = clothBody(ctx);
  const f = new Float32Array(nBody * 4).fill(-1);
  const fmin = new Float32Array(nBody).fill(-1);
  const tmp = [0, 0, 0, 0];
  for (let v = 0; v < nBody; v++) {
    fields(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], arm[v], leg[v], tmp);
    f.set(tmp, v * 4);
    fmin[v] = Math.min(tmp[0], tmp[1], tmp[2], tmp[3]);
  }
  const raw = surfFromBody(ctx, K, (a, b, c) => fmin[a] >= 0 || fmin[b] >= 0 || fmin[c] >= 0, (v, ch) => {
    ch[C.arm] = arm[v];
    ch[C.leg] = leg[v];
    ch[C.head] = head[v];
    for (let k = 0; k < 4; k++) ch[C.e0 + k] = f[v * 4 + k];
  }, clothBody(ctx), clothNormals(ctx));
  const vals = new Float32Array(surfCount(raw));
  for (let i = 0; i < vals.length; i++) {
    const o = i * K;
    vals[i] = Math.min(raw.ch[o + C.e0], raw.ch[o + C.e1], raw.ch[o + C.e2], raw.ch[o + C.e3]);
  }
  const s = clip(raw, vals);
  const n = surfCount(s);
  const adj = adjacency(s);

  const disp = new Float32Array(n * 3);
  const p: V3 = [0, 0, 0], nr: V3 = [0, 0, 0], d: V3 = [0, 0, 0];
  const ch: number[] = new Array(K).fill(0);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      p[k] = s.pos[i * 3 + k];
      nr[k] = s.nrm[i * 3 + k];
    }
    for (let k = 0; k < K; k++) ch[k] = s.ch[i * K + k];
    s.ch[i * K + C.loose] = move(p, nr, ch, d);
    disp.set(d, i * 3);
  }
  smoothField(s, disp, smoothIters, adj);
  for (let i = 0; i < n * 3; i++) s.pos[i] += disp[i];
  extend?.(s);
  computeNormals(s);
  return s;
}

/* ───────────────────────────── Rims ───────────────────────────── */

/**
 * A rolled edge on each open loop: the cloth turns back toward the body by `thick`, so a hem, a
 * cuff, or a neckline shows the fabric's thickness instead of a paper edge.
 */
export function rims(s: Surf, loops: number[][], thick: number): Surf {
  const out = emptySurf(K);
  const P = s.pos, N = s.nrm;
  for (const loop of loops) {
    const m = loop.length;
    const rows: number[][] = [[], [], []];
    for (let j = 0; j < m; j++) {
      const i = loop[j], ip = loop[(j + m - 1) % m], inx = loop[(j + 1) % m];
      const T = [P[inx * 3] - P[ip * 3], P[inx * 3 + 1] - P[ip * 3 + 1], P[inx * 3 + 2] - P[ip * 3 + 2]];
      const n = [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]];
      // Away from the cloth: the loop runs with the cloth on its left.
      let o = [T[1] * n[2] - T[2] * n[1], T[2] * n[0] - T[0] * n[2], T[0] * n[1] - T[1] * n[0]];
      const lo = Math.hypot(o[0], o[1], o[2]) || 1;
      o = o.map((x) => x / lo);
      const base = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
      const ch = s.ch.slice(i * K, i * K + K);
      ch[C.panel] = PANEL.rim;
      const b = s.bones.slice(i * 4, i * 4 + 4), w = s.wts.slice(i * 4, i * 4 + 4);
      const prof: [number, number, number[]][] = [
        [0, 0, n],
        [thick * 0.5, thick * 0.45, o],
        [thick, 0.0, n.map((x) => -x)],
      ];
      prof.forEach(([inw, outw, nn], r) => {
        const pp = [base[0] - n[0] * inw + o[0] * outw, base[1] - n[1] * inw + o[1] * outw, base[2] - n[2] * inw + o[2] * outw];
        const nm = r === 1 ? [o[0] + n[0] * 0.2, o[1] + n[1] * 0.2, o[2] + n[2] * 0.2] : nn;
        const l = Math.hypot(nm[0], nm[1], nm[2]) || 1;
        rows[r].push(addVertex(out, pp, nm.map((x) => x / l), b, w, ch));
      });
    }
    for (let j = 0; j < m; j++) {
      const k = (j + 1) % m;
      for (let r = 0; r < 2; r++) {
        const a = rows[r][j], bb = rows[r][k], c = rows[r + 1][k], d = rows[r + 1][j];
        out.index.push(a, d, c, a, c, bb);
      }
    }
  }
  return out;
}

/* ───────────────────────────── Panels and cloth coordinates ───────────────────────────── */

/** Split along f = 0 into the f >= 0 and f < 0 sides (seam vertices duplicated). */
export function split(s: Surf, f: (i: number) => number): [Surf, Surf] {
  const n = surfCount(s);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = f(i);
    b[i] = -a[i] - 1e-7;
  }
  return [clip(s, a), clip(s, b)];
}

export function setCoords(s: Surf, panel: number, uv: (x: number, y: number, z: number, i: number) => [number, number]): Surf {
  const n = surfCount(s);
  for (let i = 0; i < n; i++) {
    const [u, v] = uv(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2], i);
    s.ch[i * K + C.u] = u;
    s.ch[i * K + C.v] = v;
    s.ch[i * K + C.panel] = panel;
  }
  return s;
}

/** The torso's grain: arc around the torso from the front (or back) center, and height. */
export const TORSO_R = 0.15;
export const ARM_R = 0.05;
export const LEG_R = 0.06;

export function torsoUV(b: ClothBody, back: boolean) {
  return (x: number, y: number, z: number): [number, number] => {
    const th = back ? Math.atan2(-x, z - b.z0) : Math.atan2(x, -(z - b.z0));
    return [th * TORSO_R, y];
  };
}

/**
 * Limb grain: angle around the limb's centerline from `e1` (outer top for arms, front for legs) and
 * station. `half` says which side of the angle-zero seam a split half lies on, so vertices on the
 * seam itself take that half's side of the wrap. Left limbs mirror, so +u is the same side of both.
 */
export function limbUV(d: LimbDrape, si: number, R: number, half: number) {
  return (x: number, y: number, z: number): [number, number] => {
    d.cyl(si, x, y, z, _c);
    let th = _c.th;
    if (half > 0 && th < -Math.PI / 2) th += 2 * Math.PI;
    if (half < 0 && th > Math.PI / 2) th -= 2 * Math.PI;
    return [th * R * (si === 0 ? 1 : -1), _c.s];
  };
}

/* ───────────────────────────── Locating points on a panel ───────────────────────────── */

export interface SurfPoint {
  pos: V3;
  nrm: V3;
  bones: number[];
  wts: number[];
  ch: number[];
}

/** The point of a panel at cloth coordinates (u, v), by the triangle that holds them; null if none. */
export function locate(s: Surf, u: number, v: number): SurfPoint | null {
  const I = s.index, ch = s.ch;
  let best: SurfPoint | null = null;
  let bestD = Infinity;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const ua = ch[a * K + C.u], va = ch[a * K + C.v];
    const ub = ch[b * K + C.u], vb = ch[b * K + C.v];
    const uc = ch[c * K + C.u], vc = ch[c * K + C.v];
    const det = (ub - ua) * (vc - va) - (uc - ua) * (vb - va);
    if (Math.abs(det) < 1e-12) continue;
    const l1 = ((u - ua) * (vc - va) - (uc - ua) * (v - va)) / det;
    const l2 = ((ub - ua) * (v - va) - (u - ua) * (vb - va)) / det;
    const l0 = 1 - l1 - l2;
    const out = Math.max(0, -l0, -l1, -l2);
    if (out < bestD) {
      bestD = out;
      const w = [Math.max(0, l0), Math.max(0, l1), Math.max(0, l2)];
      const sw = w[0] + w[1] + w[2];
      const idx = [a, b, c];
      const pos: V3 = [0, 0, 0], nrm: V3 = [0, 0, 0];
      const cc: number[] = new Array(K).fill(0);
      for (let j = 0; j < 3; j++) {
        const f = w[j] / sw, vi = idx[j];
        for (let k = 0; k < 3; k++) {
          pos[k] += s.pos[vi * 3 + k] * f;
          nrm[k] += s.nrm[vi * 3 + k] * f;
        }
        for (let k = 0; k < K; k++) cc[k] += ch[vi * K + k] * f;
      }
      const l = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
      const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
      blendWeights(idx.map((vi, j) => ({ b: s.bones, w: s.wts, o: vi * 4, f: w[j] / sw })), bb, ww);
      best = { pos, nrm: [nrm[0] / l, nrm[1] / l, nrm[2] / l], bones: bb, wts: ww, ch: cc };
      if (out === 0) break;
    }
  }
  return bestD < 0.02 ? best : null;
}

export { boundaryLoops };
