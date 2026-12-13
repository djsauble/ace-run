/**
 * A face photo warped into MakeHuman UV space, tinted to the golfer's skin tone, with an alpha that
 * feathers it into the skin texture.
 *
 * Every texel of the face in the UV atlas knows its point on the head (the triangles are rasterized
 * in UV space). That point is posed like the photo's head (face-shape.ts FacePose) and projected
 * into the photo, so a turned head is turned back to the front by the head's own geometry: what the
 * photo saw edge-on or not at all (the far cheek, behind the nose) is left to the skin texture.
 * The photo is cut to its jaw outline and closed over the forehead; above the brows and at the
 * temples only skin-colored pixels pass, so hair, hats, and hoods fade out.
 *
 * Color, as the first renderer does it (character/face.ts photoFace): the face's own skin is found
 * robustly and matched to appearance.skinTone, broad light is mostly divided out using a blur of
 * skin-only texels, and brows, beard, eyes, and lips keep their contrast. Photographed glasses
 * frames are lifted out (thin dark lines around the eyes, filled from the skin beside them) when the
 * golfer wears 3D frames.
 */
import type { FaceTextureDef } from '../../../core/types';
import { skinBlend } from '../material';
import type { HeadShape } from './face-measure';
import { faceCoords } from './facialHair-masks';
import { fitProxyPositions } from './fit';
import { projectPoint, viewDepth, viewFacing, type FacePose } from './face-shape';
import type { PartContext } from './types';

/** The first renderer's canonical face, which its zones and lighting constants are drawn in. */
const CANON = { eyeX: 0.031, mouthY: -0.0665, chinY: -0.117 };

/** Where MakeHuman's closed lips meet, in face-UV centimeters down the face (facialHair-masks.ts). */
const LIPS_MEET = 6.3;

export interface UvPhoto {
  canvas: HTMLCanvasElement;
  /** The canvas's pixels before the canvas premultiplied them (rows from v1 down), RGBA. */
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** UV box the canvas covers: u0, v0, u1, v1 (MakeHuman UV, v up). */
  box: [number, number, number, number];
  /** Share of face texels the photo saw (0..1). */
  coverage: number;
  /** How grainy the photo read, 0 clean .. 1 very noisy. */
  grain: number;
}

export interface UvPhotoOptions {
  skin: string;
  glasses: boolean;
  /** Texels across the box's longer side. */
  size?: number;
  /** Keep the photo's own brows (when the brow cards are hidden). */
  keepBrows?: boolean;
}

type P2 = [number, number];

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

const TO_LIN = new Float32Array(256).map((_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
});
function toSrgbByte(l: number): number {
  const v = l <= 0 ? 0 : l >= 1 ? 1 : l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
}
function hexLinear(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [TO_LIN[(v >> 16) & 255], TO_LIN[(v >> 8) & 255], TO_LIN[v & 255]];
}
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chromaticity = (r: number, g: number, b: number): [number, number] => {
  const s = r + g + b + 1e-6;
  return [r / s, b / s];
};

function boxBlur(a: Float32Array, w: number, h: number, r: number, passes = 3): void {
  if (r < 1) return;
  const tmp = new Float32Array(Math.max(w, h));
  const run = (get: (i: number) => number, set: (i: number, v: number) => void, n: number) => {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += get(Math.min(n - 1, Math.max(0, i)));
    for (let i = 0; i < n; i++) {
      tmp[i] = acc / (2 * r + 1);
      acc += get(Math.min(n - 1, i + r + 1)) - get(Math.max(0, i - r));
    }
    for (let i = 0; i < n; i++) set(i, tmp[i]);
  };
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) run((i) => a[y * w + i], (i, v) => { a[y * w + i] = v; }, w);
    for (let x = 0; x < w; x++) run((i) => a[i * w + x], (i, v) => { a[i * w + x] = v; }, h);
  }
}

function rankFilter(a: Float32Array, w: number, h: number, r: number, max: boolean): void {
  const tmp = new Float32Array(Math.max(w, h));
  const pick = max ? Math.max : Math.min;
  const run = (get: (i: number) => number, set: (i: number, v: number) => void, n: number) => {
    for (let i = 0; i < n; i++) {
      let v = get(i);
      for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) v = pick(v, get(k));
      tmp[i] = v;
    }
    for (let i = 0; i < n; i++) set(i, tmp[i]);
  };
  for (let y = 0; y < h; y++) run((i) => a[y * w + i], (i, v) => { a[y * w + i] = v; }, w);
  for (let x = 0; x < w; x++) run((i) => a[i * w + x], (i, v) => { a[i * w + x] = v; }, h);
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Lift photographed glasses frames out of the photo (linear RGB, in place): a grayscale closing
 * finds thin dark lines in a box around the eyes, which are filled from the skin around them. The
 * eyes themselves (lashes and irises are thin and dark too) are kept.
 */
function removeFrames(lin: Float32Array, W: number, H: number, eyeA: P2, eyeB: P2): void {
  const ipd = Math.hypot(eyeB[0] - eyeA[0], eyeB[1] - eyeA[1]);
  const mid: P2 = [(eyeA[0] + eyeB[0]) / 2, (eyeA[1] + eyeB[1]) / 2];
  const x0 = Math.max(0, Math.floor(mid[0] - 1.25 * ipd)), x1 = Math.min(W, Math.ceil(mid[0] + 1.25 * ipd));
  const y0 = Math.max(0, Math.floor(mid[1] - 0.55 * ipd)), y1 = Math.min(H, Math.ceil(mid[1] + 0.62 * ipd));
  const gw = x1 - x0, gh = y1 - y0;
  if (gw < 8 || gh < 8) return;
  const L = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const o = ((y0 + j) * W + x0 + i) * 3;
    L[j * gw + i] = lum(lin[o], lin[o + 1], lin[o + 2]);
  }
  const closed = L.slice();
  const R = Math.max(2, Math.round(0.075 * ipd));
  rankFilter(closed, gw, gh, R, true);
  rankFilter(closed, gw, gh, R, false);
  const frameW = new Float32Array(gw * gh);
  const ex = ipd / 2, ey = ipd * 0.2;
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const px = x0 + i, py = y0 + j;
      const eye = Math.min(Math.hypot((px - eyeA[0]) / (ex * 0.46), (py - eyeA[1]) / ey), Math.hypot((px - eyeB[0]) / (ex * 0.46), (py - eyeB[1]) / ey));
      const d = closed[j * gw + i] / (L[j * gw + i] + 1e-4);
      // Nothing changes at the box's own edges: the closing only sees inside the box, and a frame
      // found along its border left a rectangle of different light on the cheek.
      const border = Math.min(i, gw - 1 - i, j, gh - 1 - j);
      frameW[j * gw + i] = smooth(1.12, 1.45, d) * smooth(1.0, 1.3, eye) * smooth(R, 4 * R, border);
    }
  }
  rankFilter(frameW, gw, gh, 1, true);
  const keepW = new Float32Array(gw * gh);
  const acc = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
  for (let n = 0; n < gw * gh; n++) {
    const j = Math.floor(n / gw), i = n % gw;
    const o = ((y0 + j) * W + x0 + i) * 3;
    const k = 1 - frameW[n];
    keepW[n] = k;
    for (let c = 0; c < 3; c++) acc[c][n] = lin[o + c] * k;
  }
  const rr = Math.max(2, Math.round(0.09 * ipd));
  boxBlur(keepW, gw, gh, rr, 2);
  for (const a of acc) boxBlur(a, gw, gh, rr, 2);
  for (let n = 0; n < gw * gh; n++) {
    const f = frameW[n];
    if (f <= 0 || keepW[n] < 1e-3) continue;
    const j = Math.floor(n / gw), i = n % gw;
    const o = ((y0 + j) * W + x0 + i) * 3;
    for (let c = 0; c < 3; c++) lin[o + c] += (acc[c][n] / keepW[n] - lin[o + c]) * f;
  }
}

/**
 * The photo in MakeHuman UV space. `pose` maps head points to the photo in units of image height
 * (x scaled by `aspect`), as face-shape.ts solved it.
 */
export function photoToUv(ctx: PartContext, h: HeadShape, img: HTMLImageElement | HTMLCanvasElement, def: FaceTextureDef, pose: FacePose, aspect: number, opts: UvPhotoOptions): UvPhoto {
  const W = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const H = 'naturalHeight' in img ? img.naturalHeight : img.height;
  const src = canvas(W, H);
  const sg = src.getContext('2d', { willReadFrequently: true })!;
  sg.drawImage(img, 0, 0);
  const sd = sg.getImageData(0, 0, W, H).data;
  // Pose units (image height, x scaled by aspect) to photo pixels.
  const toPx = (q: P2): P2 => [(q[0] / aspect) * W, q[1] * H];
  const lm = (p: [number, number]): P2 => [p[0] * W, p[1] * H];
  let eyeA = lm(def.leftEye), eyeB = lm(def.rightEye);
  if (eyeA[0] > eyeB[0]) [eyeA, eyeB] = [eyeB, eyeA];
  const ipd = Math.hypot(eyeB[0] - eyeA[0], eyeB[1] - eyeA[1]);

  const lin = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    lin[i * 3] = TO_LIN[sd[i * 4]];
    lin[i * 3 + 1] = TO_LIN[sd[i * 4 + 1]];
    lin[i * 3 + 2] = TO_LIN[sd[i * 4 + 2]];
  }
  if (opts.glasses) removeFrames(lin, W, H, eyeA, eyeB);
  // How grainy the photo is: pixel-to-neighbor luminance jitter over the cheeks and nose, relative
  // to its level. A dim, high-ISO shot needs far more smoothing than a sunny phone photo.
  const noise = (() => {
    const mid: P2 = [(eyeA[0] + eyeB[0]) / 2, (eyeA[1] + eyeB[1]) / 2];
    const d: number[] = [];
    for (let y = Math.floor(mid[1] + 0.25 * ipd); y < Math.min(H - 1, mid[1] + 0.8 * ipd); y++) {
      for (let x = Math.max(1, Math.floor(mid[0] - 0.6 * ipd)); x < Math.min(W - 1, mid[0] + 0.6 * ipd); x++) {
        const L = (i: number) => lum(lin[i * 3], lin[i * 3 + 1], lin[i * 3 + 2]);
        const o = y * W + x;
        const c = L(o), n = (L(o - 1) + L(o + 1) + L(o - W) + L(o + W)) / 4;
        if (n > 1e-3) d.push(Math.abs(c - n) / n);
      }
    }
    d.sort((a, b) => a - b);
    return d.length ? d[Math.floor(d.length / 2)] : 0;
  })();
  const grain = smooth(0.015, 0.06, noise);
  // Color from a softened copy: phone and high-ISO photos carry most of their noise in color.
  const soft = new Float32Array(W * H * 3);
  {
    const ch1 = new Float32Array(W * H);
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < W * H; i++) ch1[i] = lin[i * 3 + c];
      boxBlur(ch1, W, H, Math.max(1, Math.round((0.012 + 0.03 * grain) * ipd)), 2);
      for (let i = 0; i < W * H; i++) soft[i * 3 + c] = ch1[i];
    }
  }
  // Luminance detail from a lightly denoised copy when the photo is grainy.
  if (grain > 0.05) {
    const ch1 = new Float32Array(W * H);
    const r = Math.max(1, Math.round(0.004 * ipd * grain));
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < W * H; i++) ch1[i] = lin[i * 3 + c];
      boxBlur(ch1, W, H, r, 2);
      for (let i = 0; i < W * H; i++) lin[i * 3 + c] += (ch1[i] - lin[i * 3 + c]) * grain;
    }
  }

  // Photo-space mask: inside the jaw outline, closed over the forehead, feathered.
  const contour = (def.contour ?? []).map(lm);
  const mcan = canvas(W, H);
  const mg = mcan.getContext('2d', { willReadFrequently: true })!;
  mg.fillStyle = '#fff';
  if (contour.length >= 5) {
    // Close the outline well above the brows; what is not skin up there fades later.
    const up: P2 = [-(eyeB[1] - eyeA[1]) / ipd, (eyeB[0] - eyeA[0]) / ipd];
    const lift = 1.25 * ipd;
    const a = contour[contour.length - 1], b = contour[0];
    mg.beginPath();
    contour.forEach((p, i) => (i ? mg.lineTo(p[0], p[1]) : mg.moveTo(p[0], p[1])));
    mg.lineTo(a[0] - up[0] * lift, a[1] - up[1] * lift);
    mg.lineTo(b[0] - up[0] * lift, b[1] - up[1] * lift);
    mg.closePath();
    mg.fill();
  } else {
    const mid: P2 = [(eyeA[0] + eyeB[0]) / 2, (eyeA[1] + eyeB[1]) / 2];
    mg.beginPath();
    mg.ellipse(mid[0], mid[1] + 0.5 * ipd, 1.15 * ipd, 1.85 * ipd, 0, 0, Math.PI * 2);
    mg.fill();
  }
  const md = mg.getImageData(0, 0, W, H).data;
  const mask = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = md[i * 4 + 3] / 255;
  boxBlur(mask, W, H, Math.max(1, Math.round(0.035 * ipd)), 3);
  for (let i = 0; i < W * H; i++) mask[i] = Math.max(0, Math.min(1, (mask[i] - 0.55) / 0.45));

  // The head in the photo's view: a depth buffer, so what the nose or a near cheek hid stays hidden.
  const { pos, normal, index, rIdx, uv, nBody } = ctx.body;
  const pivot = h.eye;
  const head = ctx.body.head;
  const nR = rIdx.length;
  const proj = new Float32Array(nR * 2), depth = new Float32Array(nR);
  const q: P2 = [0, 0];
  for (let r = 0; r < nR; r++) {
    const v = rIdx[r];
    projectPoint(pose, pivot, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], q);
    const p = toPx(q);
    proj[r * 2] = p[0];
    proj[r * 2 + 1] = p[1];
    depth[r] = viewDepth(pose, pivot, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
  }
  const tris: number[] = [];
  for (let t = 0; t < index.length / 3; t++) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
    const va = rIdx[a], vb = rIdx[b], vc = rIdx[c];
    if (va >= nBody || vb >= nBody || vc >= nBody) continue;
    if (head[va] + head[vb] + head[vc] < 1.2) continue;
    if (h.isEar[va] || h.isEar[vb] || h.isEar[vc]) continue;
    tris.push(t);
  }
  const zbuf = new Float32Array(W * H).fill(Infinity);
  // The eyeballs hide the sockets' insides.
  {
    const ep = ctx.asset.proxies.eyes;
    const vp = fitProxyPositions(ep, pos);
    const eProj = new Float32Array(ep.rIdx.length * 2), eDepth = new Float32Array(ep.rIdx.length);
    for (let r = 0; r < ep.rIdx.length; r++) {
      const i = ep.rIdx[r];
      projectPoint(pose, pivot, vp[i * 3], vp[i * 3 + 1], vp[i * 3 + 2], q);
      const p = toPx(q);
      eProj[r * 2] = p[0];
      eProj[r * 2 + 1] = p[1];
      eDepth[r] = viewDepth(pose, pivot, vp[i * 3], vp[i * 3 + 1], vp[i * 3 + 2]);
    }
    for (let t = 0; t < ep.index.length / 3; t++) {
      const a = ep.index[t * 3], b = ep.index[t * 3 + 1], c = ep.index[t * 3 + 2];
      raster(eProj[a * 2], eProj[a * 2 + 1], eProj[b * 2], eProj[b * 2 + 1], eProj[c * 2], eProj[c * 2 + 1], W, H, (x, y, wa, wb, wc) => {
        const z = eDepth[a] * wa + eDepth[b] * wb + eDepth[c] * wc;
        const i = y * W + x;
        if (z < zbuf[i]) zbuf[i] = z;
      });
    }
  }
  for (const t of tris) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
    raster(proj[a * 2], proj[a * 2 + 1], proj[b * 2], proj[b * 2 + 1], proj[c * 2], proj[c * 2 + 1], W, H, (x, y, wa, wb, wc) => {
      const z = depth[a] * wa + depth[b] * wb + depth[c] * wc;
      const i = y * W + x;
      if (z < zbuf[i]) zbuf[i] = z;
    });
  }

  // The face's box in UV space: texels the photo can reach, on the face's own UV island (the eye
  // sockets' and the mouth's insides are islands of their own elsewhere in the atlas).
  const near: number[] = [];
  for (const t of tris) {
    let inside = 0;
    for (let k = 0; k < 3; k++) {
      const r = index[t * 3 + k];
      const x = proj[r * 2], y = proj[r * 2 + 1];
      if (x >= 0 && y >= 0 && x < W && y < H && mask[Math.floor(y) * W + Math.floor(x)] > 0) inside++;
    }
    if (!inside) continue;
    // Facing the photo's camera: the back of the head projects inside the outline too.
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < 3; k++) {
      const v = rIdx[index[t * 3 + k]];
      nx += normal[v * 3]; ny += normal[v * 3 + 1]; nz += normal[v * 3 + 2];
    }
    if (viewFacing(pose, nx, ny, nz) > 0.05) near.push(t);
  }
  const parent = new Map<number, number>();
  const find = (a: number): number => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let x = a;
    while (x !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
    return r;
  };
  for (const t of near) {
    for (let k = 0; k < 3; k++) if (!parent.has(index[t * 3 + k])) parent.set(index[t * 3 + k], index[t * 3 + k]);
    const a = find(index[t * 3]);
    parent.set(find(index[t * 3 + 1]), a);
    parent.set(find(index[t * 3 + 2]), a);
  }
  const sizes = new Map<number, number>();
  for (const t of near) sizes.set(find(index[t * 3]), (sizes.get(find(index[t * 3])) ?? 0) + 1);
  let island = -1, most = 0;
  for (const [k, n] of sizes) if (n > most) { most = n; island = k; }
  let u0 = 1, v0 = 1, u1 = 0, v1 = 0;
  const faceTris: number[] = [];
  for (const t of near) {
    if (find(index[t * 3]) !== island) continue;
    faceTris.push(t);
    for (let k = 0; k < 3; k++) {
      const r = index[t * 3 + k];
      u0 = Math.min(u0, uv[r * 2]); u1 = Math.max(u1, uv[r * 2]);
      v0 = Math.min(v0, uv[r * 2 + 1]); v1 = Math.max(v1, uv[r * 2 + 1]);
    }
  }
  const pad = 0.004;
  u0 = Math.max(0, u0 - pad); v0 = Math.max(0, v0 - pad); u1 = Math.min(1, u1 + pad); v1 = Math.min(1, v1 + pad);
  const size = opts.size ?? 1024;
  const longSide = Math.max(u1 - u0, v1 - v0);
  const TW = Math.max(16, Math.round((size * (u1 - u0)) / longSide)), TH = Math.max(16, Math.round((size * (v1 - v0)) / longSide));
  // UV to texel (row 0 at the top, v1).
  const tx = (u: number) => ((u - u0) / (u1 - u0)) * TW;
  const ty = (v: number) => ((v1 - v) / (v1 - v0)) * TH;

  // Per texel: photo position, visibility, facing, and the canonical face coordinates for zones.
  const N = TW * TH;
  const has = new Uint8Array(N);
  const ppx = new Float32Array(N * 2), vis = new Float32Array(N), fx = new Float32Array(N), fy = new Float32Array(N);
  const eyeHalf = Math.abs(h.eyeR.x - h.eyeL.x) / 2;
  const kx = CANON.eyeX / eyeHalf;
  const mouthRel = h.mouth.y - h.eye.y, chinRel = h.menton.y - h.eye.y;
  const canonY = (yr: number) => (yr >= mouthRel ? (yr >= 0 ? yr * kx : (yr / mouthRel) * CANON.mouthY) : CANON.mouthY + ((yr - mouthRel) / (chinRel - mouthRel)) * (CANON.chinY - CANON.mouthY));
  for (const t of faceTris) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
    const va = rIdx[a], vb = rIdx[b], vc = rIdx[c];
    raster(tx(uv[a * 2]), ty(uv[a * 2 + 1]), tx(uv[b * 2]), ty(uv[b * 2 + 1]), tx(uv[c * 2]), ty(uv[c * 2 + 1]), TW, TH, (x, y, wa, wb, wc) => {
      const i = y * TW + x;
      const px = pos[va * 3] * wa + pos[vb * 3] * wb + pos[vc * 3] * wc;
      const py = pos[va * 3 + 1] * wa + pos[vb * 3 + 1] * wb + pos[vc * 3 + 1] * wc;
      const pz = pos[va * 3 + 2] * wa + pos[vb * 3 + 2] * wb + pos[vc * 3 + 2] * wc;
      const nx = normal[va * 3] * wa + normal[vb * 3] * wb + normal[vc * 3] * wc;
      const ny = normal[va * 3 + 1] * wa + normal[vb * 3 + 1] * wb + normal[vc * 3 + 1] * wc;
      const nz = normal[va * 3 + 2] * wa + normal[vb * 3 + 2] * wb + normal[vc * 3 + 2] * wc;
      const nl = Math.hypot(nx, ny, nz) || 1;
      projectPoint(pose, pivot, px, py, pz, q);
      const p = toPx(q);
      ppx[i * 2] = p[0];
      ppx[i * 2 + 1] = p[1];
      const facing = viewFacing(pose, nx / nl, ny / nl, nz / nl);
      const ix = Math.floor(p[0]), iy = Math.floor(p[1]);
      let seen = 0;
      if (ix >= 0 && iy >= 0 && ix < W && iy < H) {
        const z = viewDepth(pose, pivot, px, py, pz);
        // A small allowance, so a surface is not hidden by itself.
        seen = 1 - smooth(0.003, 0.008, z - zbuf[iy * W + ix]);
      }
      // A cheek seen edge-on holds little detail and borders whatever was behind the head.
      vis[i] = seen * smooth(0.2, 0.5, facing);
      fx[i] = (px - h.eye.x) * kx;
      fy[i] = canonY(py - h.eye.y);
      has[i] = 1;
    });
  }

  // The skin the photo blends into, as the body material draws it here, blurred to its broad color:
  // the photo's detail rides on it, so photo and skin texture meet without a seam.
  const { color: base, lips: lipsTex } = skinBase(ctx, [u0, v0, u1, v1], TW, TH, opts.skin, has, 0.012 / texelM0(ctx, faceTris, tx, ty));

  // Sample the photo.
  const col = new Float32Array(N * 3), colS = new Float32Array(N * 3), alpha = new Float32Array(N);
  const sampled = new Uint8Array(N);
  let seenCount = 0, faceCount = 0;
  for (let i = 0; i < N; i++) {
    if (!has[i]) continue;
    const fxp = ppx[i * 2] - 0.5, fyp = ppx[i * 2 + 1] - 0.5;
    const ix = Math.floor(fxp), iy = Math.floor(fyp);
    if (ix < 0 || iy < 0 || ix >= W - 1 || iy >= H - 1) continue;
    sampled[i] = 1;
    const ax = fxp - ix, ay = fyp - iy;
    const o = iy * W + ix;
    const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
    const m = mask[o] * w00 + mask[o + 1] * w10 + mask[o + W] * w01 + mask[o + W + 1] * w11;
    if (m > 0.5) faceCount++;
    alpha[i] = m * vis[i];
    if (alpha[i] > 0.5) seenCount++;
    for (let c = 0; c < 3; c++) {
      col[i * 3 + c] = lin[o * 3 + c] * w00 + lin[(o + 1) * 3 + c] * w10 + lin[(o + W) * 3 + c] * w01 + lin[(o + W + 1) * 3 + c] * w11;
      colS[i * 3 + c] = soft[o * 3 + c] * w00 + soft[(o + 1) * 3 + c] * w10 + soft[(o + W) * 3 + c] * w01 + soft[(o + W + 1) * 3 + c] * w11;
    }
  }

  // The face's own skin: robust over skin-like texels, away from eyes, brows, mouth, and hairline.
  const T = hexLinear(opts.skin);
  const isFeature = (hx: number, hy: number) =>
    Math.hypot((Math.abs(hx) - CANON.eyeX) / 0.02, hy / 0.011) < 1 || Math.hypot(hx / 0.03, (hy + 0.066) / 0.017) < 1;
  const isZone = (hx: number, hy: number) => {
    const ax = Math.abs(hx);
    if (hy > 0.05 || hy < -0.1 || ax > 0.06) return false;
    if (Math.hypot((ax - CANON.eyeX) / 0.02, hy / 0.012) < 1) return false;
    if (hy > 0.012 && hy < 0.032 && ax > 0.008) return false;
    if (Math.hypot(hx / 0.032, (hy + 0.067) / 0.016) < 1) return false;
    return true;
  };
  const samples: number[] = [];
  for (let i = 0; i < N; i++) if (alpha[i] >= 0.7 && isZone(fx[i], fy[i])) samples.push(i);
  let M: [number, number, number] = [...T];
  let medL = lum(...T);
  if (samples.length > 50) {
    const Ls = samples.map((t) => lum(colS[t * 3], colS[t * 3 + 1], colS[t * 3 + 2])).sort((a, b) => a - b);
    medL = Ls[Math.floor(Ls.length * 0.55)];
    for (let pass = 0; pass < 2; pass++) {
      let sr = 0, sg2 = 0, sb = 0, n = 0;
      const [mr, mb] = chromaticity(M[0], M[1], M[2]);
      for (const t of samples) {
        const r = colS[t * 3], g = colS[t * 3 + 1], b = colS[t * 3 + 2];
        const l = lum(r, g, b) + 1e-6;
        if (l < medL * 0.65 || l > medL * 1.6) continue;
        const [cr, cb] = chromaticity(r, g, b);
        if (pass > 0 && Math.hypot(cr - mr, cb - mb) > 0.1) continue;
        sr += r; sg2 += g; sb += b; n++;
      }
      if (n > 20) M = [sr / n, sg2 / n, sb / n];
      medL = lum(...M);
    }
  }
  const [mcr, mcb] = chromaticity(M[0], M[1], M[2]);
  const skinHue = (r: number, g: number, b: number) => {
    const [cr, cb] = chromaticity(r, g, b);
    return 1 - smooth(0.06, 0.15, Math.hypot(cr - mcr, cb - mcb));
  };
  const skinLike = (r: number, g: number, b: number) => {
    const l = lum(r, g, b) + 1e-6;
    return smooth(0.45, 0.7, l / medL) * (1 - smooth(1.7, 2.3, l / medL)) * skinHue(r, g, b);
  };

  // Lips, for a smile with teeth: the MakeHuman mouth is closed, so photographed teeth would be
  // painted across closed lips as a white bar (a grimace up close). They take the lips' own color
  // instead, a shade darker where the lips meet, which reads as a closed-mouth smile.
  // A broad grin runs wider and taller than the closed mouth's lips.
  const inMouth = (hx: number, hy: number) => 1 - smooth(0.8, 1.05, Math.hypot(hx / 0.033, (hy - CANON.mouthY) / 0.014));
  const sat = (r: number, g: number, b: number) => 1 - Math.min(r, g, b) / (Math.max(r, g, b) + 1e-6);
  let lip: [number, number, number] | null = null;
  let lipL = 0;
  const mcr0 = chromaticity(M[0], M[1], M[2])[0];
  {
    const ls: number[] = [];
    const acc = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < N; i++) {
      if (alpha[i] < 0.5 || inMouth(fx[i], fy[i]) < 0.9) continue;
      const r = colS[i * 3], g = colS[i * 3 + 1], b = colS[i * 3 + 2];
      // Lips are the red, saturated part of the mouth, redder than the skin around them (under a
      // mustache only skin is found, and the fallback below is used); teeth are pale.
      if (sat(r, g, b) < 0.45 || chromaticity(r, g, b)[0] < mcr0 + 0.025) continue;
      ls.push(lum(r, g, b));
      acc[0] += r; acc[1] += g; acc[2] += b; n++;
    }
    if (n > 20) {
      ls.sort((a, b) => a - b);
      lipL = ls[Math.floor(ls.length / 2)];
      lip = [acc[0] / n, acc[1] / n, acc[2] / n];
    } else {
      // A mustache hides the lips: take a lip color from the skin, rosier and darker.
      lip = [M[0] * 0.62, M[1] * 0.4, M[2] * 0.38];
      lipL = lum(...lip);
    }
  }
  const teethOf = (hx: number, hy: number, r: number, g: number, b: number) => {
    const m = inMouth(hx, hy);
    if (m <= 0) return 0;
    // Teeth are less red than the skin (lips are redder) and brighter than it, even in a shaded
    // face or warm light that yellows them; a closed mouth's pale lip edge is neither.
    const l = lum(r, g, b);
    const cr = chromaticity(r, g, b)[0];
    // Near white in absolute terms too: under a warm, dim light lips can be less red than an
    // orange-lit skin, but never as neutral as enamel.
    return m * smooth(mcr0 - 0.015, mcr0 - 0.045, cr) * smooth(0.52, 0.47, cr) * smooth(1.12, 1.4, l / medL) * smooth(1.2, 1.5, l / (lipL + 1e-6));
  };

  // Face-UV centimeters of a texel (facialHair-masks.ts; the same for every morph).
  const uvAt = (i: number, j: number): [number, number] => faceCoords(u0 + ((i + 0.5) / TW) * (u1 - u0), v1 - ((j + 0.5) / TH) * (v1 - v0));
  // On the MakeHuman lips, what the photo shows that is not lips becomes lips: a grin's teeth (as
  // bright as the skin and far less red than the photo's own lips, even in warm light that defeats
  // teethOf), the dark inside of an open mouth, and skin a turned head's fit lands there.
  const lipCr = lip ? chromaticity(lip[0], lip[1], lip[2])[0] : 0;
  const notLips = (t: number, r: number, g: number, b: number) => {
    const inLips = lipsTex[t];
    if (inLips <= 0 || !lip) return 0;
    const l = lum(r, g, b);
    const pale = smooth(0.5, 0.75, l / medL) * smooth(lipCr - 0.04, lipCr - 0.12, chromaticity(r, g, b)[0]);
    const dark = 1 - smooth(0.35, 0.6, l / (lipL + 1e-6));
    return inLips * Math.max(pale, dark);
  };

  // Where the face is plain skin (no eye, brow, lip, or beard), its color is the skin's: a dim or
  // colored light leaves patches (a yellow cheek) that the broad-light division below misses where
  // they are not skin-colored enough to be counted as skin.
  const beard = ctx.app.facialHair.style !== 'none' && ctx.app.facialHair.style !== 'stubble';
  const featureW = (hx: number, hy: number) => {
    const ax = Math.abs(hx);
    // The lids and lash line only: the socket around them is skin, and a dim photo tints it most.
    const eye = 1 - smooth(1.0, 1.6, Math.hypot((ax - CANON.eyeX) / 0.016, hy / 0.0065));
    const browB = smooth(0.006, 0.012, hy) * (1 - smooth(0.036, 0.044, hy)) * (1 - smooth(0.05, 0.06, ax));
    const mouth = 1 - smooth(1.0, 1.6, Math.hypot(hx / 0.03, (hy - CANON.mouthY) / 0.016));
    const chin = beard ? smooth(-0.045, -0.06, hy) : 0;
    return Math.max(eye, browB, mouth, chin);
  };

  // Broad lighting from skin-like texels only, on a coarse grid.
  const G = 8;
  const gw = Math.ceil(TW / G), gh = Math.ceil(TH / G);
  const gW = new Float32Array(gw * gh);
  const gC = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
  for (let j = 0; j < TH; j++) {
    for (let i = 0; i < TW; i++) {
      const t = j * TW + i;
      if (alpha[t] <= 0.05) continue;
      const r = colS[t * 3], g = colS[t * 3 + 1], b = colS[t * 3 + 2];
      const w = alpha[t] * skinLike(r, g, b);
      const cell = Math.floor(j / G) * gw + Math.floor(i / G);
      gW[cell] += w;
      gC[0][cell] += w * r; gC[1][cell] += w * g; gC[2][cell] += w * b;
    }
  }
  // Meters per texel on the face, from the triangles' own edges (median), so blurs are sized in
  // centimeters of face whatever the atlas does.
  const ratios: number[] = [];
  for (const t of faceTris) {
    const a = index[t * 3], b = index[t * 3 + 1];
    const va = rIdx[a], vb = rIdx[b];
    const m3 = Math.hypot(pos[va * 3] - pos[vb * 3], pos[va * 3 + 1] - pos[vb * 3 + 1], pos[va * 3 + 2] - pos[vb * 3 + 2]);
    const m2 = Math.hypot(tx(uv[a * 2]) - tx(uv[b * 2]), ty(uv[a * 2 + 1]) - ty(uv[b * 2 + 1]));
    if (m2 > 1e-3) ratios.push(m3 / m2);
  }
  ratios.sort((x, y) => x - y);
  const texelM = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 0.0003;
  const gr = Math.max(2, Math.round(0.012 / (texelM * G)));
  boxBlur(gW, gw, gh, gr, 3);
  for (const a of gC) boxBlur(a, gw, gh, gr, 3);
  const wRef = G * G * 0.02;

  // A grainy photo's color varies more by its noise and its light than by the face; trust less of it.
  const AC = 0.85, AL = 0.8, BETA = 0.5 - 0.25 * grain;
  const lumM = medL;
  const chM = [M[0] / lumM, M[1] / lumM, M[2] / lumM];
  const tinted = base.slice();
  const finalA = new Float32Array(N);
  for (let j = 0; j < TH; j++) {
    const gyf = Math.min(gh - 1, Math.max(0, (j + 0.5) / G - 0.5));
    const gy0 = Math.floor(gyf), gy1 = Math.min(gh - 1, gy0 + 1), fyy = gyf - gy0;
    for (let i = 0; i < TW; i++) {
      const t = j * TW + i;
      let a = alpha[t];
      // Tint every texel the photo reaches, even hidden ones, so a feathered edge has real color.
      if (!sampled[t]) continue;
      const hx = fx[t], hy = fy[t];
      let r = col[t * 3], g = col[t * 3 + 1], b = col[t * 3 + 2];
      let rs = colS[t * 3], gs = colS[t * 3 + 1], bs = colS[t * 3 + 2];
      let teeth = teethOf(hx, hy, rs, gs, bs);
      // Repainted lips: the upper a shade darker than the lower, darker still where they meet.
      let k = 0.82;
      const nl = notLips(t, rs, gs, bs);
      if (nl > 0) {
        const fd = uvAt(i, j)[0];
        teeth = Math.max(teeth, nl);
        k = 0.86 * (fd < LIPS_MEET ? 0.92 : 1) * (1 - 0.3 * (1 - smooth(0.05, 0.35, Math.abs(fd - LIPS_MEET))));
      }
      if (teeth > 0 && lip) {
        r += (lip[0] * k - r) * teeth; g += (lip[1] * k - g) * teeth; b += (lip[2] * k - b) * teeth;
        rs += (lip[0] * k - rs) * teeth; gs += (lip[1] * k - gs) * teeth; bs += (lip[2] * k - bs) * teeth;
      }
      // Above the brows and out at the temples keep only what looks like skin: hair, a hat, a
      // hood, or a wall behind the head fades to the skin texture.
      const brow = smooth(0.022, 0.036, hy), cheekRow = smooth(-0.07, -0.03, hy);
      const edge = Math.max(brow, smooth(0.054, 0.066, Math.abs(hx)) * cheekRow);
      if (edge > 0) a *= 1 - edge * (1 - skinLike(rs, gs, bs));
      // Above the brows the forehead belongs to the skin texture: a photo's forehead is where
      // brims, hair, and frames cast their shade and color, and it carries little of the likeness.
      a *= 1 - smooth(0.036, 0.062, hy);
      // The brow band is the brow cards'; a photographed brow a few millimeters off would double it.
      if (opts.keepBrows !== true) a *= 1 - 0.92 * smooth(0.009, 0.015, hy) * (1 - smooth(0.036, 0.046, hy)) * smooth(0.004, 0.011, Math.abs(hx));
      // Bright and not skin-colored, outside the eyes and mouth: something in front of the face.
      const bright = smooth(1.25, 1.6, lum(rs, gs, bs) / medL) * (isFeature(hx, hy) ? 0 : 1);
      if (bright > 0) a *= 1 - bright * (1 - skinHue(rs, gs, bs));
      const gxf = Math.min(gw - 1, Math.max(0, (i + 0.5) / G - 0.5));
      const gx0 = Math.floor(gxf), gx1 = Math.min(gw - 1, gx0 + 1), fxx = gxf - gx0;
      const bil = (arr: Float32Array) => (arr[gy0 * gw + gx0] * (1 - fxx) + arr[gy0 * gw + gx1] * fxx) * (1 - fyy) + (arr[gy1 * gw + gx0] * (1 - fxx) + arr[gy1 * gw + gx1] * fxx) * fyy;
      const wv = bil(gW);
      const trust = smooth(0, wRef, wv);
      const B: [number, number, number] = [0, 0, 0];
      for (let c = 0; c < 3; c++) B[c] = trust * (bil(gC[c]) / Math.max(wv, 1e-6)) + (1 - trust) * M[c];
      const lumB = lum(...B) + 1e-6;
      const lumS = lum(rs, gs, bs) + 1e-6;
      const lumP = lum(r, g, b) * (0.65 - 0.2 * grain) + lumS * (0.35 + 0.2 * grain) + 1e-6;
      const cap = 1.3 + 0.8 * (1 - skinHue(rs, gs, bs));
      const raw = lumP / (Math.pow(lumM, 1 - AL) * Math.pow(lumB, AL));
      const lumDetail = raw <= 1 ? raw : 1 + (cap - 1) * Math.tanh((raw - 1) / (cap - 1));
      const px3 = [rs, gs, bs];
      // Plain skin keeps only a little of the photo's own color variation; features keep it all.
      const fw = Math.max(featureW(hx, hy), teeth);
      const beta = BETA * (0.3 + 0.7 * fw);
      const lo = 0.6 + 0.28 * (1 - fw), hi = 1.8 - 0.62 * (1 - fw);
      for (let c = 0; c < 3; c++) {
        const ref = Math.pow(chM[c], 1 - AC) * Math.pow(B[c] / lumB, AC) + 1e-6;
        const chroma = Math.max(lo, Math.min(hi, Math.pow((px3[c] / lumS + 1e-6) / ref, beta)));
        tinted[t * 3 + c] = base[t * 3 + c] * lumDetail * chroma;
      }
      finalA[t] = Math.max(0, a);
    }
  }
  // A photo has far fewer pixels across the face than the atlas has texels, so its warp is soft:
  // sharpen the luminance a little (less on grainy photos, whose noise would sharpen with it).
  {
    const Lc = new Float32Array(N), Lb = new Float32Array(N);
    for (let i = 0; i < N; i++) Lc[i] = Lb[i] = lum(tinted[i * 3], tinted[i * 3 + 1], tinted[i * 3 + 2]);
    boxBlur(Lb, TW, TH, Math.max(1, Math.round(0.0016 / texelM)), 2);
    const amount = 0.7 * (1 - 0.6 * grain);
    for (let i = 0; i < N; i++) {
      if (!sampled[i] || Lb[i] < 1e-5) continue;
      const k = Math.max(0.75, Math.min(1.3, 1 + amount * (Lc[i] - Lb[i]) / Lb[i]));
      for (let c = 0; c < 3; c++) tinted[i * 3 + c] *= k;
    }
  }
  // Feather every cut (jaw, hairline, far cheek, occluders) a little more in texture space.
  boxBlur(finalA, TW, TH, Math.max(1, Math.round(0.003 / texelM)), 2);
  for (let i = 0; i < N; i++) if (!has[i]) finalA[i] = 0;

  const out = canvas(TW, TH);
  const og = out.getContext('2d')!;
  const id = og.createImageData(TW, TH);
  const od = id.data;
  for (let t = 0; t < N; t++) {
    const a = finalA[t];
    // Transparent texels carry the skin tone, so filtering at the edge never darkens it.
    for (let c = 0; c < 3; c++) od[t * 4 + c] = toSrgbByte(tinted[t * 3 + c]);
    od[t * 4 + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
  }
  og.putImageData(id, 0, 0);
  return { canvas: out, rgba: od, width: TW, height: TH, box: [u0, v0, u1, v1], coverage: faceCount ? seenCount / faceCount : 0, grain };
}

/** Meters per texel on the face (median over triangle edges). */
function texelM0(ctx: PartContext, faceTris: number[], tx: (u: number) => number, ty: (v: number) => number): number {
  const { pos, index, rIdx, uv } = ctx.body;
  const ratios: number[] = [];
  for (const t of faceTris) {
    const a = index[t * 3], b = index[t * 3 + 1];
    const va = rIdx[a], vb = rIdx[b];
    const m3 = Math.hypot(pos[va * 3] - pos[vb * 3], pos[va * 3 + 1] - pos[vb * 3 + 1], pos[va * 3 + 2] - pos[vb * 3 + 2]);
    const m2 = Math.hypot(tx(uv[a * 2]) - tx(uv[b * 2]), ty(uv[a * 2 + 1]) - ty(uv[b * 2 + 1]));
    if (m2 > 1e-3) ratios.push(m3 / m2);
  }
  ratios.sort((x, y) => x - y);
  return ratios.length ? ratios[Math.floor(ratios.length / 2)] : 0.0003;
}

/**
 * The body material's skin color (both skin sources, gained and mixed as material.ts does) over a
 * UV box, linear, blurred by `radius` texels over the texels in `on` only.
 */
function skinBase(ctx: PartContext, box: [number, number, number, number], TW: number, TH: number, tone: string, on: Uint8Array, radius: number): { color: Float32Array; lips: Float32Array } {
  const N = TW * TH;
  const out = new Float32Array(N * 3);
  const lips = new Float32Array(N);
  const T = hexLinear(tone);
  const sb = skinBlend(ctx.asset, ctx.params.frame, tone);
  const read = (tex: { image: unknown }): Uint8ClampedArray | null => {
    const img = tex.image as CanvasImageSource & { width: number; height: number };
    if (!img || !img.width) return null;
    const c = canvas(TW, TH);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    // Rows top to bottom run from v1 down to v0, as the photo canvas does.
    g.drawImage(img, box[0] * img.width, (1 - box[3]) * img.height, (box[2] - box[0]) * img.width, (box[3] - box[1]) * img.height, 0, 0, TW, TH);
    return g.getImageData(0, 0, TW, TH).data;
  };
  const A = read(sb.a), B = read(sb.b);
  const w = new Float32Array(N);
  const ch = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const gA = [sb.gainA.x, sb.gainA.y, sb.gainA.z], gB = [sb.gainB.x, sb.gainB.y, sb.gainB.z];
  for (let i = 0; i < N; i++) {
    if (!on[i] || !A || !B) continue;
    w[i] = 1;
    for (let c = 0; c < 3; c++) {
      const a = TO_LIN[A[i * 4 + c]] * gA[c], b = TO_LIN[B[i * 4 + c]] * gB[c];
      ch[c][i] = a + (b - a) * sb.mixB;
    }
  }
  // The lips where the skin texture draws them (the mesh's own lips): redder than the skin a couple
  // of centimeters around, near the mouth.
  if (A) {
    const cr = new Float32Array(N), crB = new Float32Array(N), wl = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!on[i]) continue;
      const rr = TO_LIN[A[i * 4]], gg = TO_LIN[A[i * 4 + 1]], bb = TO_LIN[A[i * 4 + 2]];
      cr[i] = crB[i] = rr / (rr + gg + bb + 1e-6);
      wl[i] = 1;
    }
    const rr = Math.max(2, Math.round(radius * 2));
    boxBlur(crB, TW, TH, rr, 2);
    boxBlur(wl, TW, TH, rr, 2);
    for (let j = 0; j < TH; j++) {
      for (let i = 0; i < TW; i++) {
        const t = j * TW + i;
        if (!on[t] || wl[t] < 1e-3) continue;
        const [d, a] = faceCoords(box[0] + ((i + 0.5) / TW) * (box[2] - box[0]), box[3] - ((j + 0.5) / TH) * (box[3] - box[1]));
        if (d < 4.6 || d > 8.2 || Math.abs(a) > 3.4) continue;
        lips[t] = smooth(0.01, 0.035, cr[t] - crB[t] / wl[t]);
      }
    }
    // The texture draws the line where the lips meet paler; close it, or a grin's teeth show there.
    rankFilter(lips, TW, TH, Math.max(1, Math.round(radius * 0.12)), true);
    boxBlur(lips, TW, TH, Math.max(1, Math.round(radius * 0.12)), 2);
  }
  const r = Math.max(1, Math.round(radius));
  boxBlur(w, TW, TH, r, 3);
  for (const a of ch) boxBlur(a, TW, TH, r, 3);
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < 3; c++) out[i * 3 + c] = w[i] > 1e-3 ? ch[c][i] / w[i] : T[c];
  }
  return { color: out, lips };
}

/** Triangle rasterizer over texel centers, with barycentric weights. */
function raster(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, W: number, H: number,
  f: (x: number, y: number, wa: number, wb: number, wc: number) => void): void {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
  const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(den) < 1e-12) return;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const wa = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / den;
      const wb = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / den;
      const wc = 1 - wa - wb;
      // A hair of slack closes the seams between neighbors.
      if (wa < -1e-3 || wb < -1e-3 || wc < -1e-3) continue;
      f(x, y, wa, wb, wc);
    }
  }
}
