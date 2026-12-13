/**
 * Face textures in the head's planar front projection (see FACE_W and FACE_Y in body.ts).
 * Without a photo the features are painted. With one, the photo is fitted by its landmarks and jaw
 * outline, tinted to appearance.skinTone (the truth for face and body alike), and feathered into it.
 */
import type { FaceTextureDef, GolferAppearance } from '../../core/types';
import { FACE_W, FACE_Y } from './body';

/** Canonical landmarks, head space (m). The head mesh is built around these. */
export const CANON = {
  eyeX: 0.031,
  eyeY: 0.0,
  mouthY: -0.0665,
  chinY: -0.117,
};

/** Head-space point to texture pixel (origin top-left). */
export function headToPx(x: number, y: number, size: number): [number, number] {
  const u = 0.5 - x / FACE_W;
  const v = 0.5 + (y - FACE_Y) / FACE_W;
  return [u * size, (1 - v) * size];
}

function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const c = (s: number) => {
    const x = (pa >> s) & 255, y = (pb >> s) & 255;
    return Math.round(x + (y - x) * t);
  };
  return `rgb(${c(16)}, ${c(8)}, ${c(0)})`;
}

function luminance(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255;
}

export function canvasAvailable(): boolean {
  return typeof document !== 'undefined';
}

function makeCanvas(size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/** Painted eyes, brows, nose, and mouth. Transparent where the plain skin should show. */
export function paintFace(app: GolferAppearance, size = 512, eyeX = CANON.eyeX): HTMLCanvasElement {
  const c = makeCanvas(size);
  const g = c.getContext('2d')!;
  const px = (x: number, y: number) => headToPx(x, y, size);
  const s = size / FACE_W; // pixels per meter
  const skin = app.skinTone;
  const dark = luminance(skin) < 0.35;

  // Soft modelling: warm cheeks, shade in the eye sockets and under the nose.
  const blob = (x: number, y: number, rx: number, ry: number, color: string, alpha: number) => {
    const [cx, cy] = px(x, y);
    g.save();
    g.translate(cx, cy);
    g.scale(1, ry / rx);
    const grd = g.createRadialGradient(0, 0, 0, 0, 0, rx * s);
    grd.addColorStop(0, color);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = alpha;
    g.fillStyle = grd;
    g.beginPath();
    g.arc(0, 0, rx * s, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };
  const blush = mixHex(skin, '#C0504A', 0.45);
  const shade = mixHex(skin, '#2A1810', 0.55);
  for (const sx of [1, -1]) {
    blob(sx * 0.044, -0.036, 0.022, 0.016, blush, dark ? 0.18 : 0.28);
    blob(sx * eyeX, 0.004, 0.018, 0.011, shade, 0.18);
  }
  blob(0, -0.047, 0.016, 0.006, shade, 0.35);
  blob(0, -0.083, 0.016, 0.007, shade, 0.22);

  // Brows.
  for (const sx of [1, -1]) {
    g.save();
    g.fillStyle = app.eyebrowColor;
    g.globalAlpha = 0.92;
    g.beginPath();
    const pts: [number, number, number][] = [
      [0.012, 0.0205, 0.0028], [0.022, 0.0245, 0.0034], [0.034, 0.0262, 0.003], [0.046, 0.0235, 0.0019], [0.052, 0.019, 0.001],
    ];
    const top = pts.map(([x, y, w]) => px(sx * (x + (eyeX - CANON.eyeX)), y + w));
    const bot = pts.map(([x, y, w]) => px(sx * (x + (eyeX - CANON.eyeX)), y - w)).reverse();
    g.moveTo(top[0][0], top[0][1]);
    for (const p of top.slice(1)) g.lineTo(p[0], p[1]);
    for (const p of bot) g.lineTo(p[0], p[1]);
    g.closePath();
    g.shadowColor = app.eyebrowColor;
    g.shadowBlur = size / 256;
    g.fill();
    g.restore();
  }

  // Eyes.
  for (const sx of [1, -1]) {
    const [cx, cy] = px(sx * eyeX, CANON.eyeY);
    const w = 0.0145 * s, h = 0.0058 * s;
    g.save();
    g.beginPath();
    // Almond: a higher upper lid peak toward the inside.
    g.moveTo(cx - w, cy + h * 0.1);
    g.bezierCurveTo(cx - w * 0.5, cy - h * 1.55, cx + w * 0.45, cy - h * 1.45, cx + w, cy - h * 0.05);
    g.bezierCurveTo(cx + w * 0.45, cy + h * 1.15, cx - w * 0.5, cy + h * 1.2, cx - w, cy + h * 0.1);
    g.closePath();
    g.fillStyle = '#ECE6DC';
    g.fill();
    g.clip();
    // Iris and pupil.
    const ir = 0.0058 * s;
    const grd = g.createRadialGradient(cx, cy - h * 0.1, ir * 0.2, cx, cy - h * 0.1, ir);
    grd.addColorStop(0, mixHex(app.eyeColor, '#FFFFFF', 0.25));
    grd.addColorStop(0.75, app.eyeColor);
    grd.addColorStop(1, mixHex(app.eyeColor, '#000000', 0.5));
    g.fillStyle = grd;
    g.beginPath();
    g.arc(cx, cy - h * 0.1, ir, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#0A0706';
    g.beginPath();
    g.arc(cx, cy - h * 0.1, ir * 0.42, 0, Math.PI * 2);
    g.fill();
    // Lid shadow across the top of the eye.
    const lid = g.createLinearGradient(cx, cy - h * 1.4, cx, cy);
    lid.addColorStop(0, 'rgba(20,12,8,0.55)');
    lid.addColorStop(1, 'rgba(20,12,8,0)');
    g.fillStyle = lid;
    g.fillRect(cx - w, cy - h * 1.6, w * 2, h * 1.6);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.beginPath();
    g.arc(cx + ir * 0.35 * -sx, cy - h * 0.45, ir * 0.2, 0, Math.PI * 2);
    g.fill();
    g.restore();
    // Lash line and lower lid.
    g.save();
    g.strokeStyle = '#1A110D';
    g.lineCap = 'round';
    g.lineWidth = Math.max(1.5, 0.0016 * s);
    g.beginPath();
    g.moveTo(cx - w, cy + h * 0.1);
    g.bezierCurveTo(cx - w * 0.5, cy - h * 1.55, cx + w * 0.45, cy - h * 1.45, cx + w * 1.05, cy - h * 0.15);
    g.stroke();
    g.globalAlpha = 0.35;
    g.lineWidth = Math.max(1, 0.0008 * s);
    g.beginPath();
    g.moveTo(cx - w * 0.9, cy + h * 0.3);
    g.bezierCurveTo(cx - w * 0.4, cy + h * 1.2, cx + w * 0.45, cy + h * 1.15, cx + w, cy);
    g.stroke();
    // Crease above the lid.
    g.globalAlpha = 0.25;
    g.strokeStyle = shade;
    g.lineWidth = Math.max(1, 0.001 * s);
    g.beginPath();
    g.moveTo(cx - w * 0.85, cy - h * 1.2);
    g.bezierCurveTo(cx - w * 0.3, cy - h * 2.4, cx + w * 0.5, cy - h * 2.2, cx + w * 0.95, cy - h * 0.9);
    g.stroke();
    g.restore();
  }

  // Nostrils.
  for (const sx of [1, -1]) {
    const [cx, cy] = px(sx * 0.0075, -0.0455);
    g.save();
    g.translate(cx, cy);
    g.rotate(sx * 0.4);
    g.fillStyle = mixHex(skin, '#140A06', 0.55);
    g.globalAlpha = 0.5;
    g.beginPath();
    g.ellipse(0, 0, 0.0028 * s, 0.0014 * s, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  // Lips.
  // Lips sit close to the skin tone; softer chests read as wearing a little more color.
  const soft = app.chest > 0.3 ? 1 : 0;
  const lipBase = dark ? mixHex(skin, '#5A2A28', 0.3 + 0.1 * soft) : mixHex(skin, '#A4524E', 0.32 + 0.16 * soft);
  const lipLow = dark ? mixHex(skin, '#6B3634', 0.26 + 0.08 * soft) : mixHex(skin, '#B0605A', 0.3 + 0.14 * soft);
  const L = (x: number, y: number) => px(x, y);
  g.save();
  g.fillStyle = lipBase;
  g.beginPath();
  let p = L(-0.024, -0.0665); g.moveTo(p[0], p[1]);
  p = L(-0.012, -0.0595); let q = L(-0.006, -0.0585); let r = L(0, -0.0605); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  p = L(0.006, -0.0585); q = L(0.012, -0.0595); r = L(0.024, -0.0665); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  p = L(0.012, -0.0662); q = L(-0.012, -0.0662); r = L(-0.024, -0.0665); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  g.fill();
  g.fillStyle = lipLow;
  g.beginPath();
  p = L(-0.0225, -0.0668); g.moveTo(p[0], p[1]);
  p = L(-0.012, -0.0672); q = L(0.012, -0.0672); r = L(0.0225, -0.0668); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  p = L(0.014, -0.0775); q = L(-0.014, -0.0775); r = L(-0.0225, -0.0668); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  g.fill();
  // Highlight on the lower lip and the line between.
  g.globalAlpha = 0.08;
  g.fillStyle = '#FFFFFF';
  g.beginPath();
  const [hx, hy] = L(0, -0.0715);
  g.ellipse(hx, hy, 0.007 * s, 0.0016 * s, 0, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 0.7;
  g.strokeStyle = mixHex(skin, '#1A0C08', 0.75);
  g.lineWidth = Math.max(1, 0.0011 * s);
  g.beginPath();
  p = L(-0.0235, -0.0665); g.moveTo(p[0], p[1]);
  p = L(-0.01, -0.0673); q = L(0.01, -0.0673); r = L(0.0235, -0.0665); g.bezierCurveTo(p[0], p[1], q[0], q[1], r[0], r[1]);
  g.stroke();
  g.restore();
  return c;
}

/* ───────────────────────────── Photo fitting ───────────────────────────── */

type P2 = [number, number];

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** sRGB byte to linear light, by table. */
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
/** Red and blue shares of a color, which stay put as light gets brighter or dimmer. */
const chromaticity = (r: number, g: number, b: number): [number, number] => {
  const s = r + g + b + 1e-6;
  return [r / s, b / s];
};

/**
 * The photo in a face-local frame: x along the eye line, y down the face, origin between the eyes,
 * in photo pixels. Eyes are sorted by image x, so their labels do not matter.
 */
interface FaceFrame {
  mid: P2;
  ux: P2;
  uy: P2;
  eyeDist: number;
  toLocal(p: P2): P2;
  toPhoto(lx: number, ly: number): P2;
}

function faceFrame(def: FaceTextureDef, w: number, h: number): FaceFrame {
  const P = (p: [number, number]): P2 => [p[0] * w, p[1] * h];
  let e1 = P(def.leftEye), e2 = P(def.rightEye);
  if (e1[0] > e2[0]) [e1, e2] = [e2, e1];
  const mid: P2 = [(e1[0] + e2[0]) / 2, (e1[1] + e2[1]) / 2];
  const ex = e2[0] - e1[0], ey = e2[1] - e1[1];
  const eyeDist = Math.hypot(ex, ey);
  const ux: P2 = [ex / eyeDist, ey / eyeDist];
  const uy: P2 = [-ux[1], ux[0]];
  return {
    mid, ux, uy, eyeDist,
    toLocal: (p) => {
      const dx = p[0] - mid[0], dy = p[1] - mid[1];
      return [dx * ux[0] + dy * ux[1], dx * uy[0] + dy * uy[1]];
    },
    toPhoto: (lx, ly) => [mid[0] + lx * ux[0] + ly * uy[0], mid[1] + lx * ux[1] + ly * uy[1]],
  };
}

/**
 * The jaw outline as two sides (image left and right) that can be read row by row, in face-local
 * pixels. Above its top ends each side keeps its top x; below its lowest point there is no face.
 */
interface Outline {
  at(ly: number): [number, number] | null;
  bottom: number;
  top: [P2, P2];
}

function outline(pts: P2[]): Outline | null {
  if (pts.length < 5) return null;
  let lo = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i][1] > pts[lo][1]) lo = i;
  if (lo === 0 || lo === pts.length - 1) return null;
  let a = pts.slice(0, lo + 1).reverse();
  let b = pts.slice(lo);
  if (a[a.length - 1][0] > b[b.length - 1][0]) [a, b] = [b, a];
  // Each side as x by y, from the chin upward.
  const side = (s: P2[]) => (ly: number): number => {
    if (ly >= s[0][1]) return s[0][0];
    for (let i = 0; i < s.length - 1; i++) {
      const p = s[i], q = s[i + 1];
      if ((ly <= p[1] && ly >= q[1]) || (ly >= p[1] && ly <= q[1])) {
        const t = q[1] === p[1] ? 0 : (ly - p[1]) / (q[1] - p[1]);
        return p[0] + (q[0] - p[0]) * t;
      }
    }
    return s[s.length - 1][0];
  };
  const L = side(a), R = side(b);
  const bottom = pts[lo][1];
  return {
    at: (ly) => (ly > bottom ? null : [L(ly), R(ly)]),
    bottom,
    top: [a[a.length - 1], b[b.length - 1]],
  };
}

/** A stand-in jaw outline for photos that came without one: an oval fitted by the eyes. */
function ovalOutline(fr: FaceFrame, eyeX: number): P2[] {
  const s = fr.eyeDist / (2 * eyeX);
  const pts: P2[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = (-0.55 + (1.1 * i) / 16) * Math.PI;
    pts.push([-Math.sin(a) * 0.07 * s, (0.03 + 0.12 * Math.cos(a) - 0.03) * s]);
  }
  return pts;
}

/** Separable box blur, in place, `passes` times. Approximates a gaussian. */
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

/** Separable min or max filter over a window of radius r, in place. */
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

export interface PhotoFaceOptions {
  /** The golfer's skin tone. The photo's own colors are not trusted; it is tinted to this. */
  skin: string;
  /** The golfer wears glasses. Their frames are drawn in 3D, so thin dark frame lines are lifted out of the photo. */
  glasses?: boolean;
  /**
   * The head's nostril height. When given, the photo's nostrils are found and the rows between the
   * eyes and mouth are slid so they land there; a nose seen from below otherwise paints its shadow on
   * the lip. Leave it out when a mustache could be mistaken for nostrils.
   */
  noseY?: number;
}

const FACE_CACHE = new Map<string, HTMLCanvasElement>();

/**
 * The photo fitted onto the head's front projection and tinted to the golfer's skin tone.
 *
 * Fit: rows of the face follow the photo's vertical scale (eyes, mouth, chin). Across each row the face
 * is treated as a turned cylinder spanning the jaw outline, with its midline through the eyes, mouth,
 * and chin, so a head turned in the photo is turned back to the front: the near side is compressed,
 * the far side is stretched, and where the far side was out of sight (or too foreshortened to hold
 * detail) the plain skin tone shows instead of whatever was behind the head.
 *
 * Color: the face's own skin (a robust mean over skin-like pixels) is matched to the skin tone, and the
 * photo's broad lighting is mostly divided out using a blur of skin-only pixels, so brows, beard, eyes,
 * and lips keep their contrast. The result is opaque: outside the face it is the skin tone itself.
 */
export function photoFace(img: HTMLImageElement | HTMLCanvasElement, def: FaceTextureDef, size: number, eyeX: number, opts: PhotoFaceOptions): HTMLCanvasElement {
  const key = `${def.url.length > 200 ? def.url.slice(-200) : def.url}|${size}|${eyeX.toFixed(5)}|${opts.skin}|${opts.glasses ? 1 : 0}|${opts.noseY ?? ''}|${JSON.stringify(def.contour ?? [])}`;
  const hit = FACE_CACHE.get(key);
  if (hit) return hit;
  const W = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const H = 'naturalHeight' in img ? img.naturalHeight : img.height;
  const src = makeCanvas(1);
  src.width = W;
  src.height = H;
  const sg = src.getContext('2d', { willReadFrequently: true })!;
  sg.drawImage(img, 0, 0);
  const sd = sg.getImageData(0, 0, W, H).data;

  const fr = faceFrame(def, W, H);
  const eyeD = fr.eyeDist;
  // Vertical scale (photo px per head meter) through the mouth and chin.
  const lm = fr.toLocal([def.mouth[0] * W, def.mouth[1] * H]);
  const lc = fr.toLocal([def.chin[0] * W, def.chin[1] * H]);
  const dm = -CANON.mouthY, dc = -CANON.chinY;
  const sx0 = eyeD / (2 * eyeX);
  let sy = (lm[1] * dm + lc[1] * dc) / (dm * dm + dc * dc);
  if (!(sy > 0)) sy = sx0;
  sy = Math.max(sx0 * 0.7, Math.min(sx0 * 1.6, sy));

  // Jaw outline in face-local pixels, or an oval when there is none.
  const contour: P2[] = def.contour && def.contour.length >= 5
    ? def.contour.map((p) => fr.toLocal([p[0] * W, p[1] * H]))
    : ovalOutline(fr, eyeX);
  const out = outline(contour) ?? outline(ovalOutline(fr, eyeX))!;

  // The eye row: solve the cylinder's turn and the eyes' azimuth from where the eyes sit within it.
  const e0 = out.at(0) ?? [-eyeD, eyeD];
  const c0 = (e0[0] + e0[1]) / 2, r0 = Math.max(1, (e0[1] - e0[0]) / 2);
  const A = -c0 / r0, B = Math.min(0.95, eyeD / 2 / r0);
  const k = 1 - A * A + B * B;
  const P = Math.max(1e-4, (k - Math.sqrt(Math.max(0, k * k - 4 * B * B))) / 2);
  const S = Math.max(0, P + A * A - B * B);
  const sinT0 = Math.sign(A) * Math.min(0.85, Math.sqrt(S));
  const W0 = eyeX / Math.sqrt(P);
  // The facial midline: between the eyes at the eye row, then through the mouth and the chin.
  const mid0 = c0 + r0 * sinT0;
  const midAt = (ly: number): number => {
    if (ly <= 0) return mid0;
    if (ly <= lm[1]) return mid0 + (lm[0] - mid0) * (ly / Math.max(1, lm[1]));
    if (ly <= lc[1]) return lm[0] + (lc[0] - lm[0]) * ((ly - lm[1]) / Math.max(1, lc[1] - lm[1]));
    return lc[0];
  };

  // Photo-space mask: inside the jaw outline, closed over the forehead, feathered.
  const mcan = makeCanvas(1);
  mcan.width = W;
  mcan.height = H;
  const mg = mcan.getContext('2d', { willReadFrequently: true })!;
  const topLy = -0.08 * sy;
  const poly: P2[] = [...contour, [contour[contour.length - 1][0], topLy], [contour[0][0], topLy]];
  mg.fillStyle = '#fff';
  mg.beginPath();
  poly.forEach((p, i) => {
    const q = fr.toPhoto(p[0], p[1]);
    if (i === 0) mg.moveTo(q[0], q[1]);
    else mg.lineTo(q[0], q[1]);
  });
  mg.closePath();
  mg.fill();
  const md = mg.getImageData(0, 0, W, H).data;
  const mask = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = md[i * 4 + 3] / 255;
  // Pull the edge in by the feather, then soften it.
  const feather = Math.max(1, Math.round(0.0035 * sy));
  boxBlur(mask, W, H, feather, 3);
  for (let i = 0; i < W * H; i++) mask[i] = Math.max(0, Math.min(1, (mask[i] - 0.6) / 0.4));

  const lin = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    lin[i * 3] = TO_LIN[sd[i * 4]];
    lin[i * 3 + 1] = TO_LIN[sd[i * 4 + 1]];
    lin[i * 3 + 2] = TO_LIN[sd[i * 4 + 2]];
  }
  // Color comes from a softened copy: phone and high-ISO photos carry most of their noise in color.
  const soft = new Float32Array(W * H * 3);
  {
    const ch1 = new Float32Array(W * H);
    for (let ch = 0; ch < 3; ch++) {
      for (let i = 0; i < W * H; i++) ch1[i] = lin[i * 3 + ch];
      boxBlur(ch1, W, H, Math.max(1, Math.round(0.0012 * sy)), 2);
      for (let i = 0; i < W * H; i++) soft[i * 3 + ch] = ch1[i];
    }
  }

  // Rows: piecewise linear through the eyes, mouth, and chin exactly, so the lips land on the lips.
  const hyM = CANON.mouthY, hyC = CANON.chinY;
  const sUp = Math.max(sx0 * 0.7, Math.min(sx0 * 1.6, lm[1] / -hyM));
  const lyM = -hyM * sUp;
  const sLow = Math.max(sx0 * 0.7, Math.min(sx0 * 1.6, (lc[1] - lyM) / (hyM - hyC)));
  const lyC = lyM + (hyM - hyC) * sLow;
  let lyOf = (hy: number) => (hy >= 0 ? -hy * sUp : hy >= hyM ? -hy * sUp : hy >= hyC ? lyM + (hyM - hy) * sLow : lyC + (hyC - hy) * sLow);
  if (opts.noseY !== undefined) {
    const kx = r0 / W0;
    const want = -opts.noseY * sUp;
    const prof: [number, number][] = [];
    for (let ly = want - 0.009 * sy; ly <= want + 0.009 * sy; ly += 0.5) {
      const m = midAt(ly);
      let sum = 0, n = 0;
      for (const side of [-1, 1]) {
        for (let k = 0.003; k <= 0.0135; k += 0.0015) {
          const [px, py] = fr.toPhoto(m + side * k * kx, ly);
          const ix = Math.round(px), iy = Math.round(py);
          if (ix < 0 || iy < 0 || ix >= W || iy >= H) continue;
          const o = (iy * W + ix) * 3;
          sum += lum(soft[o], soft[o + 1], soft[o + 2]);
          n++;
        }
      }
      if (n) prof.push([ly, sum / n]);
    }
    if (prof.length > 8) {
      const sorted = prof.map((p) => p[1]).sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      let best = prof[0];
      for (const p of prof) if (p[1] < best[1]) best = p;
      // Only a clear dark band counts; a flat profile means the nostrils are not visible.
      if (best[1] < med * 0.85) {
        const lyN = Math.max(want - 0.007 * sy, Math.min(want + 0.007 * sy, best[0]));
        const hyN = opts.noseY, base = lyOf;
        lyOf = (hy: number) => {
          if (hy >= 0 || hy <= hyM) return base(hy);
          if (hy >= hyN) return (hy / hyN) * lyN;
          return lyN + ((hy - hyN) / (hyM - hyN)) * (lyM - lyN);
        };
      }
    }
  }

  // Warp into texture space over the face's box only.
  const texel = FACE_W / size;
  const [x0, y0] = headToPx(0.1, 0.09, size);
  const [x1, y1] = headToPx(-0.1, -0.165, size);
  const bx0 = Math.max(0, Math.floor(x0)), by0 = Math.max(0, Math.floor(y0));
  const bw = Math.min(size, Math.ceil(x1)) - bx0, bh = Math.min(size, Math.ceil(y1)) - by0;
  const col = new Float32Array(bw * bh * 3);
  const colS = new Float32Array(bw * bh * 3);
  const alpha = new Float32Array(bw * bh);
  const visA = new Float32Array(bw * bh);
  for (let j = 0; j < bh; j++) {
    const hy = FACE_Y + (0.5 - (by0 + j + 0.5) / size) * FACE_W;
    const ly = lyOf(hy);
    const e = out.at(ly);
    if (!e) continue;
    const c = (e[0] + e[1]) / 2, r = (e[1] - e[0]) / 2;
    if (r < 1) continue;
    const Wr = W0 * (r / r0);
    const sinT = Math.max(-0.85, Math.min(0.85, (midAt(ly) - c) / r));
    const th = Math.asin(sinT);
    const top = 1 - smooth(0.04, 0.066, hy);
    for (let i = 0; i < bw; i++) {
      const hx = (0.5 - (bx0 + i + 0.5) / size) * FACE_W;
      const s = -hx / Wr;
      if (Math.abs(s) >= 1) continue;
      const phi = Math.asin(s);
      const vis = Math.cos(phi + th);
      if (vis <= 0.08) continue;
      const u = c + r * Math.sin(phi + th);
      const [px, py] = fr.toPhoto(u, ly);
      const fx = px - 0.5, fy = py - 0.5;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix >= W - 1 || iy >= H - 1) continue;
      const tx = fx - ix, ty = fy - iy;
      const o = iy * W + ix;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const m = mask[o] * w00 + mask[o + 1] * w10 + mask[o + W] * w01 + mask[o + W + 1] * w11;
      const t = j * bw + i;
      // A far cheek seen edge-on holds little detail and borders whatever was behind the head.
      alpha[t] = m * smooth(0.3, 0.6, vis) * top;
      visA[t] = vis;
      for (let ch = 0; ch < 3; ch++) {
        col[t * 3 + ch] = lin[o * 3 + ch] * w00 + lin[(o + 1) * 3 + ch] * w10 + lin[(o + W) * 3 + ch] * w01 + lin[(o + W + 1) * 3 + ch] * w11;
        colS[t * 3 + ch] = soft[o * 3 + ch] * w00 + soft[(o + 1) * 3 + ch] * w10 + soft[(o + W) * 3 + ch] * w01 + soft[(o + W + 1) * 3 + ch] * w11;
      }
    }
  }
  const at = (hx: number, hy: number): [number, number] => {
    const [px, py] = headToPx(hx, hy, size);
    return [px - bx0, py - by0];
  };

  // Glasses: a grayscale closing finds thin dark lines around the eyes; fill them from nearby skin.
  if (opts.glasses) {
    const [ax0, ay0] = at(0.078, 0.017);
    const [ax1, ay1] = at(-0.078, -0.032);
    const gx0 = Math.max(0, Math.floor(ax0)), gy0 = Math.max(0, Math.floor(ay0));
    const gw = Math.min(bw, Math.ceil(ax1)) - gx0, gh = Math.min(bh, Math.ceil(ay1)) - gy0;
    if (gw > 4 && gh > 4) {
      const L = new Float32Array(gw * gh);
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        const t = (gy0 + j) * bw + gx0 + i;
        L[j * gw + i] = lum(col[t * 3], col[t * 3 + 1], col[t * 3 + 2]);
      }
      const closed = L.slice();
      const R = Math.max(2, Math.round(0.0024 / texel));
      rankFilter(closed, gw, gh, R, true);
      rankFilter(closed, gw, gh, R, false);
      const frameW = new Float32Array(gw * gh);
      for (let j = 0; j < gh; j++) {
        const hy = FACE_Y + (0.5 - (by0 + gy0 + j + 0.5) / size) * FACE_W;
        for (let i = 0; i < gw; i++) {
          const hx = (0.5 - (bx0 + gx0 + i + 0.5) / size) * FACE_W;
          // Keep the eyes themselves: lashes and irises are dark and thin too.
          const eye = Math.min(Math.hypot((Math.abs(hx) - eyeX) / 0.0135, hy / 0.0062), 9);
          const d = closed[j * gw + i] / (L[j * gw + i] + 1e-4);
          frameW[j * gw + i] = smooth(1.12, 1.45, d) * smooth(1.0, 1.3, eye);
        }
      }
      // Grow the frame mask a little so anti-aliased edges go too.
      rankFilter(frameW, gw, gh, 1, true);
      const keepW = new Float32Array(gw * gh);
      const acc = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
      for (let n = 0; n < gw * gh; n++) {
        const j = Math.floor(n / gw), i = n % gw;
        const t = (gy0 + j) * bw + gx0 + i;
        const k2 = (1 - frameW[n]) * (alpha[t] > 0 ? 1 : 0);
        keepW[n] = k2;
        for (let ch = 0; ch < 3; ch++) acc[ch][n] = col[t * 3 + ch] * k2;
      }
      const rr = Math.max(2, Math.round(0.003 / texel));
      boxBlur(keepW, gw, gh, rr, 2);
      for (const a of acc) boxBlur(a, gw, gh, rr, 2);
      for (let n = 0; n < gw * gh; n++) {
        const f = frameW[n];
        if (f <= 0 || keepW[n] < 1e-3) continue;
        const j = Math.floor(n / gw), i = n % gw;
        const t = (gy0 + j) * bw + gx0 + i;
        for (let ch = 0; ch < 3; ch++) col[t * 3 + ch] += (acc[ch][n] / keepW[n] - col[t * 3 + ch]) * f;
      }
    }
  }

  // The face's own skin: robust over skin-like texels, away from eyes, brows, mouth, and the hairline.
  const T = hexLinear(opts.skin);
  const samples: number[] = [];
  const isFeature = (hx: number, hy: number) =>
    Math.hypot((Math.abs(hx) - eyeX) / 0.02, hy / 0.011) < 1 || Math.hypot(hx / 0.03, (hy + 0.066) / 0.017) < 1;
  const isZone = (hx: number, hy: number) => {
    const ax = Math.abs(hx);
    if (hy > 0.05 || hy < -0.1 || ax > 0.06) return false;
    if (Math.hypot((ax - eyeX) / 0.02, hy / 0.012) < 1) return false;
    if (hy > 0.012 && hy < 0.032 && ax > 0.008) return false;
    if (Math.hypot(hx / 0.032, (hy + 0.067) / 0.016) < 1) return false;
    return true;
  };
  for (let j = 0; j < bh; j += 2) {
    const hy = FACE_Y + (0.5 - (by0 + j + 0.5) / size) * FACE_W;
    for (let i = 0; i < bw; i += 2) {
      const t = j * bw + i;
      if (alpha[t] < 0.7) continue;
      const hx = (0.5 - (bx0 + i + 0.5) / size) * FACE_W;
      if (!isZone(hx, hy)) continue;
      samples.push(t);
    }
  }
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

  // Broad lighting from skin-like texels only, on a coarse grid.
  const G = 8;
  const gw = Math.ceil(bw / G), gh = Math.ceil(bh / G);
  const gW = new Float32Array(gw * gh);
  const gC = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
  for (let j = 0; j < bh; j++) {
    for (let i = 0; i < bw; i++) {
      const t = j * bw + i;
      if (alpha[t] <= 0.05) continue;
      const r = colS[t * 3], g = colS[t * 3 + 1], b = colS[t * 3 + 2];
      const w = alpha[t] * skinLike(r, g, b);
      const cell = Math.floor(j / G) * gw + Math.floor(i / G);
      gW[cell] += w;
      gC[0][cell] += w * r; gC[1][cell] += w * g; gC[2][cell] += w * b;
    }
  }
  const gr = Math.max(2, Math.round(0.01 / (texel * G)));
  boxBlur(gW, gw, gh, gr, 3);
  for (const a of gC) boxBlur(a, gw, gh, gr, 3);
  const wRef = (G * G) * 0.02;

  // Tint: the skin tone, carrying the photo's luminance detail (most of its broad light divided out)
  // and its color relative to the skin around it (nearly all of the light's color divided out). Working
  // relative to the face's own skin means no channel ever needs a large gain, however strong the cast.
  const AC = 0.85, AL = 0.8, BETA = 0.5;
  const lumM = medL;
  const chM = [M[0] / lumM, M[1] / lumM, M[2] / lumM];
  const outC = makeCanvas(size);
  const og = outC.getContext('2d', { willReadFrequently: true })!;
  const tb = [toSrgbByte(T[0]), toSrgbByte(T[1]), toSrgbByte(T[2])];
  og.fillStyle = `rgb(${tb[0]}, ${tb[1]}, ${tb[2]})`;
  og.fillRect(0, 0, size, size);
  const id = og.getImageData(bx0, by0, bw, bh);
  const od = id.data;
  const finalA = new Float32Array(bw * bh);
  const tinted = new Float32Array(bw * bh * 3);
  for (let t = 0; t < bw * bh; t++) tinted.set(T, t * 3);
  for (let j = 0; j < bh; j++) {
    const gy = Math.min(gh - 1, Math.max(0, (j + 0.5) / G - 0.5));
    const gy0 = Math.floor(gy), gy1 = Math.min(gh - 1, gy0 + 1), fy = gy - gy0;
    const hy = FACE_Y + (0.5 - (by0 + j + 0.5) / size) * FACE_W;
    const brow = smooth(0.022, 0.036, hy), cheekRow = smooth(-0.07, -0.03, hy);
    for (let i = 0; i < bw; i++) {
      const t = j * bw + i;
      let a = alpha[t];
      if (a <= 0) continue;
      const r = col[t * 3], g = col[t * 3 + 1], b = col[t * 3 + 2];
      const rs = colS[t * 3], gs = colS[t * 3 + 1], bs = colS[t * 3 + 2];
      // Above the brows, out at the temples, and on a far cheek seen edge-on, keep only what looks
      // like skin: hair, a hat, a hood, or a wall behind the head fades to the plain tone.
      const hx = (0.5 - (bx0 + i + 0.5) / size) * FACE_W;
      const edge = Math.max(brow, smooth(0.054, 0.066, Math.abs(hx)) * cheekRow);
      if (edge > 0) a *= 1 - edge * (1 - skinLike(rs, gs, bs));
      // Anything bright that is not skin-colored, outside the eyes and mouth, is in front of the face
      // (a held object, a glint). Lit skin is still skin, so color decides.
      const bright = smooth(1.25, 1.6, lum(rs, gs, bs) / medL) * (isFeature(hx, hy) ? 0 : 1);
      if (bright > 0) a *= 1 - bright * (1 - skinHue(rs, gs, bs));
      const gx = Math.min(gw - 1, Math.max(0, (i + 0.5) / G - 0.5));
      const gx0 = Math.floor(gx), gx1 = Math.min(gw - 1, gx0 + 1), fx = gx - gx0;
      const bil = (arr: Float32Array) => (arr[gy0 * gw + gx0] * (1 - fx) + arr[gy0 * gw + gx1] * fx) * (1 - fy) + (arr[gy1 * gw + gx0] * (1 - fx) + arr[gy1 * gw + gx1] * fx) * fy;
      const wv = bil(gW);
      const trust = smooth(0, wRef, wv);
      const B: [number, number, number] = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) B[ch] = trust * (bil(gC[ch]) / Math.max(wv, 1e-6)) + (1 - trust) * M[ch];
      const lumB = lum(...B) + 1e-6;
      const lumS = lum(rs, gs, bs) + 1e-6;
      // A little of the softened copy in the detail too: dim photos are grainy at this magnification.
      const lumP = lum(r, g, b) * 0.65 + lumS * 0.35 + 1e-6;
      // Highlights on skin are the photo's light, so they roll off softly; teeth and eye whites, which
      // are not skin-colored, may stay bright.
      const cap = 1.3 + 0.8 * (1 - skinHue(rs, gs, bs));
      const raw = lumP / (Math.pow(lumM, 1 - AL) * Math.pow(lumB, AL));
      const lumDetail = raw <= 1 ? raw : 1 + (cap - 1) * Math.tanh((raw - 1) / (cap - 1));
      const px3 = [rs, gs, bs];
      for (let ch = 0; ch < 3; ch++) {
        const ref = Math.pow(chM[ch], 1 - AC) * Math.pow(B[ch] / lumB, AC) + 1e-6;
        const chroma = Math.max(0.6, Math.min(1.8, Math.pow((px3[ch] / lumS + 1e-6) / ref, BETA)));
        tinted[t * 3 + ch] = T[ch] * lumDetail * chroma;
      }
      finalA[t] = a;
    }
  }
  // Feather every cut (hat, hood, far cheek, occluders), not just the jaw line.
  boxBlur(finalA, bw, bh, Math.max(1, Math.round(0.0012 / texel)), 2);
  for (let t = 0; t < bw * bh; t++) {
    const a = finalA[t];
    for (let ch = 0; ch < 3; ch++) od[t * 4 + ch] = toSrgbByte(T[ch] + (tinted[t * 3 + ch] - T[ch]) * a);
    od[t * 4 + 3] = 255;
  }
  og.putImageData(id, bx0, by0);
  FACE_CACHE.set(key, outC);
  if (FACE_CACHE.size > 24) FACE_CACHE.delete(FACE_CACHE.keys().next().value!);
  return outC;
}

/* ───────────────────────────── Synthetic test photo ───────────────────────────── */

export interface TestPhoto {
  canvas: HTMLCanvasElement;
  face: FaceTextureDef;
}

/**
 * A painted stand-in for a phone photo: a face with known landmarks on a busy background, so the
 * fit can be checked. `offset` moves, shrinks, and tilts the face away from the center.
 */
export function syntheticPhoto(offset: boolean): TestPhoto {
  const W = 600, H = 800;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const bgr = g.createLinearGradient(0, 0, W, H);
  bgr.addColorStop(0, '#6E8FA8');
  bgr.addColorStop(1, '#3E4E5C');
  g.fillStyle = bgr;
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,0.08)';
  for (let i = 0; i < 12; i++) g.fillRect((i * 97) % W, (i * 53) % H, 40, 260);

  const cx = offset ? 210 : 300, cy = offset ? 300 : 380;
  const sc = offset ? 0.72 : 1.0;
  const rot = offset ? -0.14 : 0;
  g.save();
  g.translate(cx, cy);
  g.rotate(rot);
  g.scale(sc, sc);
  const skin = '#C99872';
  // Neck and shirt.
  g.fillStyle = '#B98B66';
  g.fillRect(-62, 120, 124, 200);
  g.fillStyle = '#2F5D50';
  g.beginPath();
  g.moveTo(-260, 420); g.quadraticCurveTo(-200, 250, -60, 240); g.lineTo(60, 240); g.quadraticCurveTo(200, 250, 260, 420);
  g.fill();
  // Ears.
  g.fillStyle = '#BE8D68';
  for (const s of [-1, 1]) {
    g.beginPath();
    g.ellipse(s * 128, -5, 22, 42, 0, 0, Math.PI * 2);
    g.fill();
  }
  // Face oval with soft side light.
  const fg = g.createRadialGradient(-30, -40, 20, 0, 0, 170);
  fg.addColorStop(0, '#D8A985');
  fg.addColorStop(0.7, skin);
  fg.addColorStop(1, '#A87A58');
  g.fillStyle = fg;
  g.beginPath();
  g.ellipse(0, 0, 125, 165, 0, 0, Math.PI * 2);
  g.fill();
  // Hair cap.
  g.fillStyle = '#2B1C14';
  g.beginPath();
  g.ellipse(0, -95, 138, 95, 0, Math.PI, Math.PI * 2);
  g.ellipse(0, -100, 132, 60, 0, 0, Math.PI);
  g.fill();
  // Brows.
  g.strokeStyle = '#2B1C14';
  g.lineWidth = 9;
  g.lineCap = 'round';
  for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(s * 18, -42); g.quadraticCurveTo(s * 48, -58, s * 80, -44);
    g.stroke();
  }
  // Eyes at (±52, -20).
  for (const s of [-1, 1]) {
    g.fillStyle = '#F1ECE4';
    g.beginPath();
    g.ellipse(s * 52, -20, 24, 11, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#4C6E3A';
    g.beginPath();
    g.arc(s * 52, -20, 10, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#111';
    g.beginPath();
    g.arc(s * 52, -20, 4.5, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#241812';
    g.lineWidth = 3;
    g.beginPath();
    g.ellipse(s * 52, -20, 24, 11, 0, Math.PI, Math.PI * 2);
    g.stroke();
  }
  // Nose.
  g.strokeStyle = 'rgba(110,70,45,0.6)';
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(-6, -10); g.quadraticCurveTo(-14, 40, -20, 52); g.quadraticCurveTo(0, 62, 20, 52);
  g.stroke();
  // Mouth at (0, 98).
  g.fillStyle = '#A3524C';
  g.beginPath();
  g.moveTo(-40, 98); g.quadraticCurveTo(0, 84, 40, 98); g.quadraticCurveTo(0, 120, -40, 98);
  g.fill();
  g.strokeStyle = '#5A2622';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(-40, 98); g.quadraticCurveTo(0, 104, 40, 98);
  g.stroke();
  // A mole, to check orientation: on the subject's left cheek (image right).
  g.fillStyle = '#4A2A1C';
  g.beginPath();
  g.arc(70, 40, 5, 0, Math.PI * 2);
  g.fill();
  g.restore();

  // Landmarks through the same transform.
  const T = (x: number, y: number): [number, number] => {
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const X = cx + (x * cs - y * sn) * sc, Y = cy + (x * sn + y * cs) * sc;
    return [X / W, Y / H];
  };
  const face: FaceTextureDef = {
    url: c.toDataURL('image/png'),
    // Subject's left eye is on the image right.
    leftEye: T(52, -20),
    rightEye: T(-52, -20),
    mouth: T(0, 98),
    chin: T(0, 165),
  };
  return { canvas: c, face };
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`face photo failed to load: ${url.slice(0, 64)}`));
    img.src = url;
  });
}
