/**
 * Fitting the first renderer's hats (character/accessories.ts headwearPieces, character/hats.ts) to a
 * MakeHuman skull, and the volume a fitted hat covers, which the hair part reads to trim hair.
 *
 * The hats were drawn in canonical head space around a thick-haired head, about 2 cm loose at the
 * band. A fit here goes in three steps:
 *   1. Canonical to bind space by the skull's measured width, height, and length (as head.ts does).
 *   2. Around the vertical axis through the skull, per azimuth: inside the band ring, scale so the
 *      band meets the skull plus a hair allowance; outside it, keep the offset, so brims and flaps
 *      keep their length. Snug crowns (beanie, caps) also come down to sit near the crown.
 *   3. Push anything still inside the head (a crown's shoulder, the chin cord on a cheek) out to the
 *      surface.
 * The band heights stay where the hats put them relative to the eye line, so brims ride above the
 * brows on every head.
 */
import * as THREE from 'three';
import type { HairStyle, Headwear } from '../../../core/types';
import { HAT_CUT, headwearPieces, type HeadwearPiece } from '../../character/accessories';
import { headShape, type HeadShape } from './face-measure';
import type { HairCut } from './hair';
import type { PartContext } from './types';

/** How much hair a hat sits on, per style (meters between scalp and the inside of the band). */
const HAIR_GAP: Record<HairStyle, number> = {
  bald: 0.0025, buzz: 0.003, short: 0.005, medium: 0.0065, long: 0.0065, ponytail: 0.0055,
  bun: 0.0055, curly: 0.0085, afro: 0.011, braids: 0.0065,
};

/** Room above the crown for hats that sit on it (meters past the hair allowance); null keeps the hat's own height. */
const TOP_ROOM: Partial<Record<Headwear, number>> = {
  beanie: 0.008, cap: 0.008, capBackward: 0.008, flatCap: 0.005,
};

const NB = 72;

/** A hat fitted to this golfer, in bind space, plus what it covers. */
export interface HeadwearFit {
  style: Exclude<Headwear, 'none'>;
  pieces: HeadwearPiece[];
  cover: HeadwearCover;
  /** The same band for the hair part's own press (hair.ts setHairCut), in its canonical frame. */
  hairCut: HairCut;
  /** Per azimuth bin (debug): the band's height, the hat's band radius as drawn, and the fitted radius. */
  rings: { y: Float32Array; hat: Float32Array; head: Float32Array };
}

/**
 * The volume a hat covers, bind space. The hair part trims hair where `sdf` is negative: under the
 * crown, above the band all the way out (big hair would poke through a crown), and, for visors and
 * headbands, the band's own height all the way out. `bandY` is the hat's lower edge, for a hairline
 * under it.
 */
export interface HeadwearCover {
  style: Exclude<Headwear, 'none'>;
  /** Signed, roughly meters; negative is covered. */
  sdf(x: number, y: number, z: number): number;
  /** Height of the hat's lower edge above a bind-space (x, z). */
  bandY(x: number, z: number): number;
  /**
   * GLSL declaring `float headwearCoverSdf(vec3 p)` for bind-space p (same values as sdf), for
   * trimming hair cards in a fragment shader; its uniforms are all prefixed `headwearCover`.
   */
  glsl: { pars: string; uniforms: Record<string, THREE.IUniform> };
}

const CACHE = new WeakMap<PartContext, HeadwearFit | null>();

/** The golfer's hat, fitted (cached per context); null without headwear. */
export function headwearFit(ctx: PartContext): HeadwearFit | null {
  if (CACHE.has(ctx)) return CACHE.get(ctx)!;
  const style = ctx.app.headwear.style;
  const fit = style === 'none' ? null : fitHat(ctx, style);
  CACHE.set(ctx, fit);
  return fit;
}

/** What the golfer's hat covers, for the hair part; null without headwear. */
export function headwearCover(ctx: PartContext): HeadwearCover | null {
  return headwearFit(ctx)?.cover ?? null;
}

/** Fit a hat of any style (the debug scenes try every style on one head). */
export function fitHat(ctx: PartContext, style: Exclude<Headwear, 'none'>, hairStyle: HairStyle = ctx.app.hair.style): HeadwearFit {
  const h = headShape(ctx);
  const pieces = headwearPieces(style);
  const map = canonicalToBind(h);
  const open = style === 'visor' || style === 'headband';
  // The band slab, as drawn: crown vertices just above the hat's cut line (a band's are all of it).
  const [cf, cb] = HAT_CUT[style];
  const slab = new Map<HeadwearPiece, Uint8Array>();
  for (const p of pieces) {
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    const m = new Uint8Array(a.count);
    for (let i = 0; i < a.count; i++) {
      const cut = cf + ((a.getZ(i) + 0.1) / 0.21) * (cb - cf);
      m[i] = open || (a.getY(i) > cut - 0.008 && a.getY(i) < cut + 0.008) ? 1 : 0;
    }
    slab.set(p, m);
  }
  // A crown meshed from a solid has a floor across the band, inside the head; it must stay there.
  const floor = new Map<HeadwearPiece, Uint8Array>();
  for (const p of pieces) {
    if (p.role !== 'crown' || !(style === 'flatCap' || style === 'fedora' || style === 'sunHat')) continue;
    const n = p.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
    if (!n) continue;
    const m = new Uint8Array(n.count);
    for (let i = 0; i < n.count; i++) m[i] = n.getY(i) < -0.6 ? 1 : 0;
    floor.set(p, m);
  }
  for (const p of pieces) {
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      const v = map(a.getX(i), a.getY(i), a.getZ(i));
      a.setXYZ(i, v.x, v.y, v.z);
    }
  }
  const ring = pieces.filter((p) => p.role === (style === 'visor' || style === 'headband' ? 'band' : 'crown'));
  const ringRef = style === 'headband' ? ring.slice(0, 1) : ring;
  const cx = h.center.x, cz = h.center.z;
  const gap = HAIR_GAP[hairStyle] + (style === 'beanie' ? 0.001 : 0.0015);

  // The band ring per azimuth, from the band slab: its lowest edge and its outermost radius.
  const yHat = new Float32Array(NB).fill(Infinity);
  const rHat = new Float32Array(NB);
  for (const p of ringRef) {
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    const m = slab.get(p)!;
    for (let i = 0; i < a.count; i++) {
      if (!m[i]) continue;
      const dx = a.getX(i) - cx, dz = a.getZ(i) - cz;
      const b = binOf(dx, dz);
      yHat[b] = Math.min(yHat[b], a.getY(i));
      rHat[b] = Math.max(rHat[b], Math.hypot(dx, dz));
    }
  }
  fillCircular(yHat, Number.isFinite);
  fillCircular(rHat, (v) => v > 0);
  // Where a brim leaves the hat, the band is the brim's root, even if the crown overhangs it (a flat
  // cap's front lies forward over its brim).
  const brimIn = new Float32Array(NB).fill(Infinity);
  for (const p of pieces) {
    if (p.role !== 'brim') continue;
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      const dx = a.getX(i) - cx, dz = a.getZ(i) - cz;
      const b = binOf(dx, dz);
      brimIn[b] = Math.min(brimIn[b], Math.hypot(dx, dz));
    }
  }
  const hasBrim = new Uint8Array(NB);
  for (let b = 0; b < NB; b++) {
    if (!Number.isFinite(brimIn[b])) continue;
    hasBrim[b] = 1;
    rHat[b] = Math.min(rHat[b], brimIn[b]);
  }
  const rHead = new Float32Array(NB);
  for (let b = 0; b < NB; b++) rHead[b] = h.ringRadius(yHat[b] + 0.003, thOf(b)) + gap;
  // Smooth over azimuth, so the band follows the skull and not its vertex spacing.
  const yS = lowPass(yHat, 6), rHatS = lowPass(rHat, 6), rHeadS = lowPass(rHead, 6);

  const sample = (arr: Float32Array, th: number) => {
    const f = ((th / (Math.PI * 2)) * NB + NB * 2) % NB;
    const i0 = Math.floor(f), i1 = (i0 + 1) % NB, t = f - i0;
    return arr[i0] * (1 - t) + arr[i1] * t;
  };
  const yMean = yS.reduce((s, v) => s + v, 0) / NB;

  // Horizontal: scale inside the band ring, offset outside it.
  for (const p of pieces) {
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      const dx = a.getX(i) - cx, dz = a.getZ(i) - cz;
      const r = Math.hypot(dx, dz);
      if (r < 1e-6) continue;
      const th = Math.atan2(dx, -dz);
      const R0 = sample(rHatS, th), R1 = sample(rHeadS, th);
      // Crowns scale whole (a puffed top shrinks with its band); brims and flaps keep their reach.
      let r2 = r <= R0 || p.role === 'crown' || p.role === 'band' || p.role === 'button' ? r * (R1 / R0) : r + (R1 - R0);
      // A crown that billows past its band (a flat cap's wool) keeps only half the overhang on a
      // bare skull; the first renderer's left room for a full head of hair. Over a brim it stays.
      if (p.role === 'crown' && r2 > R1 && !hasBrim[binOf(dx, dz)]) r2 = R1 + (r2 - R1) * 0.5;
      // A ribbon drawn half a millimeter off a crown with folds in it shows the crown through; lift it.
      if (p.role === 'band' && !open) r2 += 0.0012;
      a.setX(i, cx + (dx / r) * r2);
      a.setZ(i, cz + (dz / r) * r2);
    }
  }

  // Vertical: hats that sit on the crown come down to it.
  const room = TOP_ROOM[style];
  if (room !== undefined) {
    let top = -Infinity;
    for (const p of ring) {
      const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) top = Math.max(top, a.getY(i));
    }
    const want = h.crownY + HAIR_GAP[hairStyle] + room;
    const kv = Math.max(0.7, Math.min(1.08, (want - yMean) / (top - yMean)));
    for (const p of pieces) {
      if (p.role === 'brim') continue;
      const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        const dx = a.getX(i) - cx, dz = a.getZ(i) - cz;
        const th = Math.atan2(dx, -dz);
        const r = Math.hypot(dx, dz);
        const yb = yMean + (sample(yS, th) - yMean) * Math.min(1, r / sample(rHeadS, th));
        const y = a.getY(i);
        if (y > yb) a.setY(i, yb + (y - yb) * kv);
      }
    }
  }

  // Nothing inside the head: push out to the surface (ears included, so a beanie rides over them).
  const d = new THREE.Vector3();
  for (const p of pieces) {
    if (p.role === 'flap' || p.role === 'brim') continue;
    const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    const clear = p.role === 'cord' ? 0.0025 : gap * 0.6;
    const fl = floor.get(p);
    for (let i = 0; i < a.count; i++) {
      if (fl?.[i]) continue;
      d.set(a.getX(i) - h.center.x, a.getY(i) - h.center.y, a.getZ(i) - h.center.z);
      const len = d.length();
      if (len < 1e-6) continue;
      d.divideScalar(len);
      const R = h.radius(d) + clear;
      // Deep inside is a solid crown's hidden floor; leave it. A soft push keeps a band in front of
      // the crown it was drawn over, where a hard clamp would land both on the same surface.
      const s = 0.0015;
      if (len < R - 0.035 || len > R + 0.012) continue;
      const r2 = R + s * Math.log1p(Math.exp((len - R) / s));
      a.setXYZ(i, h.center.x + d.x * r2, h.center.y + d.y * r2, h.center.z + d.z * r2);
    }
  }
  // A chin cord drawn for the canonical face hangs in a loop on this one; lay it along this face.
  const cordAt = pieces.findIndex((p) => p.role === 'cord');
  if (cordAt >= 0) {
    pieces[cordAt].geometry.dispose();
    pieces[cordAt] = { ...pieces[cordAt], geometry: chinCord(ctx, h, (th) => sample(yS, th), (th) => sample(rHeadS, th)) };
  }
  for (const p of pieces) {
    p.geometry.computeVertexNormals();
    p.geometry.computeBoundingSphere();
  }

  const cover = makeCover(style, cx, cz, yS, rHeadS, ring);
  return {
    style, pieces, cover,
    hairCut: hairCutFor(ctx, style, cover, cx, cz, yS, rHeadS, HAIR_GAP[hairStyle]),
    rings: { y: yS, hat: rHatS, head: rHeadS },
  };
}

/** The fitted band as the hair part's HairCut: a plane in head.frame's canonical space. */
function hairCutFor(ctx: PartContext, style: Exclude<Headwear, 'none'>, cover: HeadwearCover, cx: number, cz: number, yS: Float32Array, rS: Float32Array, gap: number): HairCut {
  const f = ctx.head.frame;
  const back = NB / 2;
  const qf = f.toCanonical(new THREE.Vector3(cx, yS[0], cz - rS[0]));
  const qb = f.toCanonical(new THREE.Vector3(cx, yS[back], cz + rS[back]));
  const m = (qb.y - qf.y) / (qb.z - qf.z || 1e-6);
  const open = style === 'visor' || style === 'headband';
  const cut: HairCut = {
    kind: open ? 'band' : 'crown',
    front: qf.y + m * (-0.1 - qf.z),
    back: qf.y + m * (0.11 - qf.z),
    // Pressed hair must stay inside the band, which sits `gap` off the scalp.
    press: Math.max(0.0015, (gap - 0.0015) / f.scale3.y),
  };
  if (open) {
    // The band's height: the cover's top edge above its lower edge, at the front.
    let lo = yS[0], hi = lo;
    for (let y = lo; y < lo + 0.08; y += 0.001) {
      if (cover.sdf(cx, y, cz - rS[0] + 0.004) < 0) hi = y;
    }
    cut.band = Math.max(0.01, (hi - lo) / f.scale3.y);
  }
  return cut;
}

/** Beard depth a chin cord lies on, by style and length. */
function beardDepth(ctx: PartContext): number {
  const f = ctx.app.facialHair;
  const len = f.length ?? 0.5;
  switch (f.style) {
    case 'beard': return 0.004 + 0.012 * len;
    case 'longBeard': return 0.008 + 0.016 * len;
    case 'goatee': case 'chinStrap': return 0.002 + 0.004 * len;
    case 'stubble': return 0.001;
    default: return 0;
  }
}

/**
 * A sun hat's chin cord on this face: from the band at each temple, down the cheeks in front of the
 * ears, along the jaw, and under the chin, lying on the skin (or the beard).
 */
function chinCord(ctx: PartContext, h: HeadShape, bandY: (th: number) => number, bandR: (th: number) => number): THREE.BufferGeometry {
  const beard = beardDepth(ctx);
  const on = (y: number, th: number, lift: number) => {
    const r = h.ringRadius(y, th) + lift;
    return new THREE.Vector3(h.center.x + Math.sin(th) * r, y, h.center.z - Math.cos(th) * r);
  };
  const deg = Math.PI / 180;
  const side = (s: number) => {
    const th0 = s * 84 * deg;
    return [
      new THREE.Vector3(h.center.x + Math.sin(th0) * (bandR(th0) + 0.002), bandY(th0) + 0.004, h.center.z - Math.cos(th0) * (bandR(th0) + 0.002)),
      on(h.eye.y - 0.012 * h.k, s * 78 * deg, 0.003),
      on(h.eye.y - 0.045 * h.k, s * 70 * deg, 0.003 + beard * 0.5),
      on(h.eye.y - 0.085 * h.k, s * 52 * deg, 0.003 + beard),
      on(h.menton.y + 0.004, s * 28 * deg, 0.004 + beard),
    ];
  };
  const bottom = new THREE.Vector3(h.menton.x, h.menton.y - 0.006 - beard * 0.8, h.menton.z + 0.012);
  const pts = [...side(1), bottom, ...side(-1).reverse()];
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 120, 0.0015, 6, false);
}

/* ───────────────────────────── Mapping ───────────────────────────── */

/** Canonical skull (first renderer): crown, back, forehead, half width above the ears. */
const CANON = { crownY: 0.119, backZ: 0.107, foreZ: -0.094, halfW: 0.075 };

function canonicalToBind(h: HeadShape): (x: number, y: number, z: number) => THREE.Vector3 {
  const halfW = (h.ringRadius(h.eye.y + 0.028 * h.k, Math.PI / 2) + h.ringRadius(h.eye.y + 0.028 * h.k, -Math.PI / 2)) / 2;
  const sx = halfW / CANON.halfW;
  const sy = (h.crownY - h.eye.y) / CANON.crownY;
  const sz = (h.backZ - h.foreZ) / (CANON.backZ - CANON.foreZ);
  const midC = (CANON.backZ + CANON.foreZ) / 2;
  const oz = (h.backZ + h.foreZ) / 2 - midC * sz;
  const out = new THREE.Vector3();
  return (x, y, z) => out.set(h.eye.x + x * sx, h.eye.y + y * sy, oz + z * sz);
}

/* ───────────────────────────── Azimuth bins ───────────────────────────── */

function binOf(dx: number, dz: number): number {
  const th = Math.atan2(dx, -dz);
  return Math.round(((th / (Math.PI * 2)) * NB + NB) % NB) % NB;
}

const thOf = (b: number) => (b / NB) * Math.PI * 2;

function fillCircular(a: Float32Array, ok: (v: number) => boolean): void {
  const good: number[] = [];
  for (let i = 0; i < a.length; i++) if (ok(a[i])) good.push(i);
  if (!good.length) return;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    if (ok(a[i])) continue;
    let l = i, r = i;
    while (!ok(a[(l + n) % n])) l--;
    while (!ok(a[r % n])) r++;
    const t = (i - l) / (r - l);
    a[i] = a[(l + n) % n] * (1 - t) + a[r % n] * t;
  }
}

/** Keep the first `k` harmonics of a periodic signal. */
function lowPass(a: Float32Array, k: number): Float32Array {
  const n = a.length;
  const out = new Float32Array(n);
  for (let m = 0; m <= k; m++) {
    let c = 0, s = 0;
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * m * i) / n;
      c += a[i] * Math.cos(t);
      s += a[i] * Math.sin(t);
    }
    const f = m === 0 ? 1 / n : 2 / n;
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * m * i) / n;
      out[i] += f * (c * Math.cos(t) + s * Math.sin(t));
    }
  }
  return out;
}

/** Cosine series (left-right symmetric) of a periodic signal: a0..a3. */
function cosSeries(a: Float32Array): [number, number, number, number] {
  const n = a.length;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let m = 0; m < 4; m++) {
    let c = 0;
    for (let i = 0; i < n; i++) c += a[i] * Math.cos((2 * Math.PI * m * i) / n);
    out[m] = (m === 0 ? 1 / n : 2 / n) * c;
  }
  return out;
}

/* ───────────────────────────── Cover ───────────────────────────── */

function makeCover(
  style: Exclude<Headwear, 'none'>, cx: number, cz: number, yBand: Float32Array, rBand: Float32Array, ring: HeadwearPiece[],
): HeadwearCover {
  // A visor or headband covers only its band: find its top edge per azimuth.
  const open = style === 'visor' || style === 'headband';
  const yTop = new Float32Array(NB).fill(-Infinity);
  if (open) {
    for (const p of ring) {
      const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        const b = binOf(a.getX(i) - cx, a.getZ(i) - cz);
        yTop[b] = Math.max(yTop[b], a.getY(i));
      }
    }
    fillCircular(yTop, Number.isFinite);
  }
  const Y = cosSeries(yBand), R = cosSeries(rBand), T = open ? cosSeries(yTop) : [0, 0, 0, 0];
  const ser = (c: number[], th: number) => c[0] + c[1] * Math.cos(th) + c[2] * Math.cos(2 * th) + c[3] * Math.cos(3 * th);
  // Hair outside a crown but above its edge would poke through, so a crown covers a wide column.
  // A band covers its own height just as far out: big hair (an afro's cards stand 4 cm off the
  // scalp) that crosses it would otherwise hang in front of it; real hair is under the band there.
  const reach = 0.09;
  const sdf = (x: number, y: number, z: number) => {
    const dx = x - cx, dz = z - cz;
    const th = Math.atan2(dx, -dz);
    const r = Math.hypot(dx, dz);
    const side = r - (ser(R, th) + reach);
    const below = ser(Y, th) - 0.002 - y;
    return open ? Math.max(side, below, y - (ser(T, th) + 0.002)) : Math.max(side, below);
  };
  const v4 = (c: number[]) => new THREE.Vector4(c[0], c[1], c[2], c[3]);
  const glsl = {
    pars: /* glsl */ `
uniform vec2 headwearCoverAxis;
uniform vec4 headwearCoverBand, headwearCoverRadius, headwearCoverTop;
uniform vec2 headwearCoverReach;
float headwearCoverSer(vec4 c, float th) { return c.x + c.y * cos(th) + c.z * cos(2.0 * th) + c.w * cos(3.0 * th); }
float headwearCoverSdf(vec3 p) {
  vec2 d = vec2(p.x - headwearCoverAxis.x, p.z - headwearCoverAxis.y);
  float th = atan(d.x, -d.y);
  float side = length(d) - (headwearCoverSer(headwearCoverRadius, th) + headwearCoverReach.x);
  float below = headwearCoverSer(headwearCoverBand, th) - 0.002 - p.y;
  float f = max(side, below);
  return headwearCoverReach.y > 0.5 ? max(f, p.y - (headwearCoverSer(headwearCoverTop, th) + 0.002)) : f;
}
`,
    uniforms: {
      headwearCoverAxis: { value: new THREE.Vector2(cx, cz) },
      headwearCoverBand: { value: v4(Y) },
      headwearCoverRadius: { value: v4(R) },
      headwearCoverTop: { value: v4(T) },
      headwearCoverReach: { value: new THREE.Vector2(reach, open ? 1 : 0) },
    },
  };
  return {
    style,
    sdf,
    bandY: (x, z) => ser(Y, Math.atan2(x - cx, -(z - cz))),
    glsl,
  };
}
