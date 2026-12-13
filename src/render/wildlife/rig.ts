/**
 * Builds an animal's mesh from its body plan (shapes.ts) as smooth lofted parts. Every vertex
 * carries a bone id and a weight (`aRig`) that the vertex shader (material.ts) uses to beat the
 * wings, turn the head, swing the legs, and curl the tail from a few numbers per animal, so a
 * whole kind draws as one instanced mesh.
 *
 * Bird bones: 0 body, 1 neck (w base→top), 2 head, 3/4 left/right wing (w inner→outer), 5 tail,
 * 6/7 left/right leg (w hip→foot).
 * Mammal and lizard bones: 1 body (w rump→chest), 2 head (w neck→head), 3 ears, 4 tail
 * (w base→tip), 5/6 front left/right leg, 7/8 hind left/right leg (w top→foot).
 */
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three';
import type { BirdSpec, MammalSpec, Paint, Part, Spec, V3 } from './shapes';

export interface RigGeometry {
  geometry: BufferGeometry;
  /** Joint pivots for the shader, model space (see material.ts). */
  pivots: Vector3[];
  /** Height of the body center above the ground when standing on level ground. */
  stand: number;
  /** Bounding radius about the body center, wings spread. */
  radius: number;
  triangles: number;
}

type P3 = [number, number, number];

class Builder {
  readonly pos: number[] = [];
  readonly col: number[] = [];
  readonly rig: number[] = [];
  readonly idx: number[] = [];
  private partV = 0;
  private partI = 0;
  private readonly c = new Color();

  constructor(private readonly paint: Paint) {}

  begin(): void {
    this.partV = this.pos.length / 3;
    this.partI = this.idx.length;
  }

  vert(p: P3, part: Part, u: number, v: number, bone: number, w: number, color?: string): number {
    this.pos.push(p[0], p[1], p[2]);
    this.c.set(color ?? this.paint(part, u, v, p));
    this.col.push(this.c.r, this.c.g, this.c.b);
    this.rig.push(bone, w);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /**
   * Closes the current part: flips its winding if it came out inside-out, judged by the signed
   * volume about its centroid, so every builder below can wind as it likes.
   */
  end(): void {
    const P = this.pos;
    const I = this.idx;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const n0 = this.partV;
    const n1 = P.length / 3;
    for (let i = n0; i < n1; i++) {
      cx += P[i * 3];
      cy += P[i * 3 + 1];
      cz += P[i * 3 + 2];
    }
    const k = Math.max(1, n1 - n0);
    cx /= k;
    cy /= k;
    cz /= k;
    let vol = 0;
    for (let t = this.partI; t < I.length; t += 3) {
      const a = I[t] * 3;
      const b = I[t + 1] * 3;
      const c = I[t + 2] * 3;
      const ax = P[a] - cx, ay = P[a + 1] - cy, az = P[a + 2] - cz;
      const bx = P[b] - cx, by = P[b + 1] - cy, bz = P[b + 2] - cz;
      const qx = P[c] - cx, qy = P[c + 1] - cy, qz = P[c + 2] - cz;
      vol += ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx);
    }
    if (vol < 0) {
      for (let t = this.partI; t < I.length; t += 3) {
        const s = I[t + 1];
        I[t + 1] = I[t + 2];
        I[t + 2] = s;
      }
    }
  }

  /**
   * Joins rings of equal length into a tube, capped at both ends by a point (the ring's center,
   * or `tip0`/`tip1`). Ring vertices are made by `vertAt`.
   */
  loft(rings: P3[][], part: Part, bone: (i: number) => number, weight: (i: number) => number, uOf: (i: number) => number, opts: { tip0?: P3; tip1?: P3; colors?: (i: number, j: number, p: P3) => string | undefined; splitCaps?: boolean } = {}): void {
    const n = rings.length;
    const k = rings[0].length;
    const ids: number[][] = [];
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      for (let j = 0; j < k; j++) {
        const p = rings[i][j];
        row.push(this.vert(p, part, uOf(i), j / k, bone(i), weight(i), opts.colors?.(i, j, p)));
      }
      ids.push(row);
    }
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < k; j++) {
        const a = ids[i][j];
        const b = ids[i][(j + 1) % k];
        const c = ids[i + 1][j];
        const d = ids[i + 1][(j + 1) % k];
        this.tri(a, c, b);
        this.tri(b, c, d);
      }
    }
    const cap = (ring: P3[], shared: number[], tip: P3 | undefined, i: number, flip: boolean) => {
      const c: P3 = tip ?? centroid(ring);
      // A flat end cap that shares its rim with the sides bends the rim's normals toward the axis,
      // which draws a dark ring wherever a tube's end shows (a collar where a neck meets a head).
      const row = opts.splitCaps && !tip ? ring.map((p, j) => this.vert(p, part, uOf(i), j / k, bone(i), weight(i), opts.colors?.(i, j, p))) : shared;
      const t = this.vert(c, part, uOf(i), 0.5, bone(i), weight(i), opts.colors?.(i, 0, c));
      for (let j = 0; j < k; j++) {
        if (flip) this.tri(t, row[(j + 1) % k], row[j]);
        else this.tri(t, row[j], row[(j + 1) % k]);
      }
    };
    cap(rings[0], ids[0], opts.tip0, 0, false);
    cap(rings[n - 1], ids[n - 1], opts.tip1, n - 1, true);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('aRig', new BufferAttribute(new Float32Array(this.rig), 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function centroid(ring: P3[]): P3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / ring.length, y / ring.length, z / ring.length];
}

/** An ellipse ring about `c` in the plane of unit axes `ax` (radius rx) and `ay` (radius ry). Starts at +ay, turns toward +ax. */
function ellipse(c: P3, ax: P3, ay: P3, rx: number, ry: number, k: number, bottomScale = 1): P3[] {
  const out: P3[] = [];
  for (let j = 0; j < k; j++) {
    const t = (j / k) * Math.PI * 2;
    const s = Math.sin(t);
    let co = Math.cos(t);
    if (co < 0) co *= bottomScale;
    out.push([c[0] + ax[0] * rx * s + ay[0] * ry * co, c[1] + ax[1] * rx * s + ay[1] * ry * co, c[2] + ax[2] * rx * s + ay[2] * ry * co]);
  }
  return out;
}

const sub = (a: V3, b: V3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, s: number): P3 => [a[0] * s, a[1] * s, a[2] * s];
const lerp3 = (a: V3, b: V3, t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function norm(a: V3): P3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function cross(a: V3, b: V3): P3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Side and up axes for rings along a direction. */
function frame(dir: V3, upHint: V3 = [0, 1, 0]): { ax: P3; ay: P3 } {
  const t = norm(dir);
  let ax = cross(upHint, t);
  if (Math.hypot(ax[0], ax[1], ax[2]) < 1e-4) ax = cross([0, 0, 1], t);
  ax = norm(ax);
  const ay = norm(cross(t, ax));
  return { ax, ay };
}

/** A tube along a polyline with a radius per point. */
function tube(b: Builder, pts: P3[], radii: number[], k: number, part: Part, bone: number, w: (i: number) => number, upHint: V3 = [0, 1, 0], squash = 1): void {
  const rings: P3[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const d = sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]);
    const { ax, ay } = frame(d, upHint);
    rings.push(ellipse(pts[i], ax, ay, radii[i], radii[i] * squash, k));
  }
  b.begin();
  b.loft(rings, part, () => bone, w, (i) => i / (pts.length - 1), { splitCaps: true });
  b.end();
}

/** An ellipsoid as a loft along Z. */
function ellipsoid(b: Builder, c: V3, r: V3, part: Part, bone: number, w: number, k = 10, n = 8, colors?: (p: P3) => string | undefined): void {
  const rings: P3[][] = [];
  for (let i = 1; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI;
    const z = c[2] + Math.sin(a) * r[2];
    const s = Math.cos(a);
    rings.push(ellipse([c[0], c[1], z], [1, 0, 0], [0, 1, 0], r[0] * s, r[1] * s, k));
  }
  b.begin();
  b.loft(rings, part, () => bone, () => w, (i) => i / (n - 2), {
    tip0: [c[0], c[1], c[2] - r[2]],
    tip1: [c[0], c[1], c[2] + r[2]],
    colors: colors ? (_i, _j, p) => colors(p) : undefined,
  });
  b.end();
}

/* ─────────────────────────────── Birds ─────────────────────────────── */

/** Bird body profile, rear (0) to breast (1): [t, rx, ry, center y] as fractions of the half sizes. */
const BIRD_BODY: number[][] = [
  [0, 0.14, 0.16, 0.12],
  [0.1, 0.46, 0.5, 0.07],
  [0.25, 0.76, 0.78, 0.03],
  [0.45, 0.95, 0.96, 0],
  [0.62, 1, 1, 0],
  [0.78, 0.94, 0.95, 0.03],
  [0.9, 0.72, 0.76, 0.1],
  [1, 0.32, 0.38, 0.22],
];

function birdBody(b: Builder, s: BirdSpec): void {
  const { z0, z1, w, h } = s.body;
  const keel = s.body.keel ?? 0;
  const rings: P3[][] = [];
  const us: number[] = [];
  for (const [t, rx, ry, cy] of BIRD_BODY) {
    const z = z0 + (z1 - z0) * t;
    // A keel below 0 flattens the belly (ducks float on it); above 0 deepens the breast.
    const bottom = 1 + keel / (h / 2);
    rings.push(ellipse([0, cy * h * 0.5, z], [1, 0, 0], [0, 1, 0], rx * w * 0.5, ry * h * 0.5, 14, bottom));
    us.push(t);
  }
  b.begin();
  b.loft(rings, 'body', () => 0, () => 0, (i) => us[i]);
  b.end();
}

function birdNeckHead(b: Builder, s: BirdSpec): void {
  const N = s.neck;
  const pts: P3[] = [];
  const radii: number[] = [];
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(lerp3(N.base, N.top, t));
    radii.push(N.r0 + (N.r1 - N.r0) * t);
  }
  tube(b, pts, radii, 10, 'neck', 1, (i) => i / n, [0, 0, -1]);

  const hc = add(N.top, s.head.c);
  ellipsoid(b, hc, s.head.r, 'head', 2, 1, 12, 9);
  // Eyes, a little forward of the head's middle.
  for (const sg of [1, -1]) {
    const e: P3 = [hc[0] + sg * s.head.r[0] * 0.78, hc[1] + s.head.r[1] * 0.22, hc[2] + s.head.r[2] * 0.3];
    ellipsoid(b, e, [s.eye.r * 0.7, s.eye.r, s.eye.r], 'eye', 2, 1, 6, 4, () => s.eye.color);
  }
  birdBill(b, s, hc);
  if (s.crest === 'topknot') {
    // Gambel's quail plume: a thin stalk from the forehead ending in a forward-curling teardrop.
    const base: P3 = [hc[0], hc[1] + s.head.r[1] * 0.85, hc[2] + s.head.r[2] * 0.35];
    const L = s.head.r[1] * 1.9;
    const path: P3[] = [];
    const rr: number[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      const a = t * 1.7;
      path.push([base[0], base[1] + Math.sin(a) * L * 0.75, base[2] + (1 - Math.cos(a)) * L * 0.55 + t * L * 0.1]);
      rr.push(t < 0.5 ? s.head.r[0] * 0.09 : s.head.r[0] * (0.09 + 0.33 * Math.sin(((t - 0.5) / 0.5) * Math.PI * 0.85)));
    }
    tube(b, path, rr, 6, 'crest', 2, () => 1, [1, 0, 0], 0.55);
  }
}

function birdBill(b: Builder, s: BirdSpec, hc: P3): void {
  const B = s.bill;
  const r = s.head.r;
  const root: P3 = [hc[0], hc[1] - r[1] * (B.kind === 'pouch' ? 0.25 : 0.12), hc[2] + r[2] * 0.82];
  const n = 7;
  const rings: P3[][] = [];
  const us: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const z = root[2] + t * B.len;
    // Hooked bills bend down at the tip; others droop gently along their length.
    const dy = B.kind === 'hook' ? -B.droop * Math.pow(t, 3) * 1.6 : -B.droop * t * t;
    let rw = B.w * 0.5;
    let rh = B.h * 0.5;
    if (B.kind === 'flat') {
      rw *= 1 - 0.05 * t + 0.08 * Math.sin(t * Math.PI);
      rh *= 1 - 0.5 * t;
    } else if (B.kind === 'pouch') {
      rw *= 1 - 0.45 * t;
      rh *= 1 - 0.4 * t;
    } else {
      rw *= 1 - 0.85 * t;
      rh *= 1 - 0.8 * t;
    }
    rings.push(ellipse([root[0], root[1] + dy, z], [1, 0, 0], [0, 1, 0], Math.max(rw, 0.0006), Math.max(rh, 0.0006), 8));
    us.push(t);
  }
  const tip: P3 = [root[0], root[1] - (B.kind === 'hook' ? B.droop * 1.6 : B.droop) - (B.kind === 'pouch' ? B.h * 0.15 : 0), root[2] + B.len + B.w * 0.08];
  b.begin();
  b.loft(rings, 'bill', () => 2, () => 1, (i) => us[i], { tip1: tip });
  b.end();
  if (B.kind === 'pouch') {
    // The pelican's throat pouch: a deep, narrow sack under the lower mandible, folded in tight.
    const pr: P3[][] = [];
    const pu: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const z = root[2] - r[2] * 0.6 + t * (B.len * 0.92 + r[2] * 0.6);
      const depth = B.h * (0.35 + 1.1 * Math.sin(Math.min(1, t * 1.25) * Math.PI) * (1 - t * 0.4));
      const y = root[1] - B.h * 0.45 - depth * 0.5 - B.droop * t * t;
      pr.push(ellipse([root[0], y, z], [1, 0, 0], [0, 1, 0], B.w * 0.36 * (1 - 0.4 * t), depth * 0.5, 8));
      pu.push(t);
    }
    b.begin();
    b.loft(pr, 'pouch', () => 2, () => 1, (i) => pu[i]);
    b.end();
  }
}

/** Chord at span fraction s. */
function chordAt(s: number, W: BirdSpec['wing']): number {
  const mid = W.root * 0.9;
  let c: number;
  if (s <= W.wrist) c = W.root + (mid - W.root) * (s / W.wrist);
  else {
    const t = (s - W.wrist) / (1 - W.wrist);
    c = W.tipShape === 'pointed' ? mid + (W.tip - mid) * Math.pow(t, 0.75) : mid + (W.tip - mid) * t * t;
  }
  if (W.tipShape !== 'pointed' && s > 0.9) c *= Math.sqrt(Math.max(0.02, 1 - ((s - 0.9) / 0.1) ** 2));
  if (W.tipShape === 'pointed' && s > 0.96) c *= (1 - s) / 0.04 * 0.6 + 0.05;
  // Separated primaries make a broad, blunt tip.
  if (W.tipShape === 'finger' && s > 0.9) c *= 1.06;
  return c;
}

function birdWing(b: Builder, s: BirdSpec, sg: number): void {
  const W = s.wing;
  const S = W.shoulder;
  const spans = [0, 0.06, 0.14, 0.24, 0.34, W.wrist - 0.05, W.wrist, W.wrist + 0.05, 0.56, 0.65, 0.73, 0.8];
  const fine = W.tipShape === 'finger' ? 0.02 : 0.04;
  for (let x = 0.8 + fine; x < 0.995; x += fine) spans.push(x);
  spans.push(0.995);
  spans.sort((a, c) => a - c);
  const rings: P3[][] = [];
  const us: number[] = [];
  const AF: [number, number][] = [
    [0, 0],
    [0.22, 1],
    [0.55, 0.7],
    [1, 0],
    [0.6, -0.25],
    [0.25, -0.35],
  ];
  for (const u of spans) {
    const c = chordAt(u, W);
    const le = S[2] + W.root * 0.32 - W.sweep * Math.pow(u, 1.4) - (W.root - c) * 0.12;
    const th = W.thick * (1 - 0.78 * u);
    const x = S[0] + u * W.half;
    // A little dihedral and a soft droop at the tip, as wings hold in a glide.
    const y = S[1] + u * W.half * 0.04 - u * u * u * W.half * 0.05;
    rings.push(AF.map(([cf, yt]) => [sg * x, y + yt * th, le - cf * c] as P3));
    us.push(u);
  }
  b.begin();
  b.loft(rings, 'wingTop', () => (sg > 0 ? 3 : 4), (i) => smooth(W.wrist - 0.07, W.wrist + 0.07, us[i]), (i) => us[i], {
    colors: (i, j) => {
      const cf = AF[j][0];
      const top = j <= 3;
      const p: P3 = rings[i][j];
      return s.paint(top ? 'wingTop' : 'wingBottom', us[i], cf, p);
    },
  });
  b.end();
}

function birdTail(b: Builder, s: BirdSpec): void {
  const T = s.tail;
  const n = 6;
  const rings: P3[][] = [];
  const vs: number[] = [];
  const th = Math.max(0.003, T.w0 * 0.08);
  for (let i = 0; i <= n; i++) {
    const xf = -1 + (2 * i) / n;
    const ax = Math.abs(xf);
    let L = T.len;
    if (T.shape === 'round') L *= 1 - 0.12 * ax * ax;
    else if (T.shape === 'wedge') L *= 1 - 0.32 * ax;
    else if (T.shape === 'point') L *= 1 - 0.55 * ax;
    else if (T.shape === 'notch') L *= 1 + 0.12 * ax;
    const base: P3 = [T.base[0] + xf * T.w0 * 0.5, T.base[1], T.base[2]];
    const end: P3 = [T.base[0] + xf * T.w1 * 0.5, T.base[1] - L * 0.08, T.base[2] - L];
    // A thin lens in the y-z plane from the base to the end.
    const mid1 = lerp3(base, end, 0.35);
    const mid2 = lerp3(base, end, 0.7);
    rings.push([base, [mid1[0], mid1[1] + th, mid1[2]], [mid2[0], mid2[1] + th * 0.6, mid2[2]], end, [mid2[0], mid2[1] - th * 0.4, mid2[2]], [mid1[0], mid1[1] - th * 0.6, mid1[2]]]);
    vs.push((xf + 1) / 2);
  }
  b.begin();
  b.loft(rings, 'tail', () => 5, () => 1, () => 0.5, {
    colors: (i, j) => s.paint('tail', j === 0 ? 0 : j === 3 ? 1 : 0.5, vs[i], rings[i][j]),
  });
  b.end();
  if (s.crest === 'drakeCurl') {
    // The drake's black curl feathers over the tail.
    const c0: P3 = [0, T.base[1] + 0.012, T.base[2] + 0.01];
    const pts: P3[] = [];
    const rr: number[] = [];
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI * 1.3;
      pts.push([c0[0], c0[1] + Math.sin(a) * 0.018, c0[2] - 0.012 + Math.cos(a) * 0.012]);
      rr.push(0.004 * (1 - i / 8));
    }
    tube(b, pts, rr, 5, 'crest', 5, () => 1, [1, 0, 0]);
  }
}

function birdLegs(b: Builder, s: BirdSpec, sg: number): number {
  const L = s.legs;
  const hip: P3 = [sg * L.hip[0], L.hip[1], L.hip[2]];
  const ground = L.hip[1] - L.len;
  const ankle: P3 = [hip[0], ground + L.r * 1.4, hip[2] + L.len * 0.05];
  const knee = lerp3(hip, ankle, 0.35);
  tube(b, [hip, knee, ankle], [L.r * 1.7, L.r * 1.2, L.r], 6, 'leg', sg > 0 ? 6 : 7, (i) => [0, 0.4, 1][i], [0, 0, 1]);
  // Foot: a flat fan of toes forward of the ankle, webbed or open.
  const f = L.foot;
  const spread = L.webbed ? 0.7 : 0.45;
  const toeY = ground + L.r * 0.5;
  const rings: P3[][] = [];
  const n = 4;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const z = ankle[2] - f * 0.18 + t * f;
    const half = f * spread * 0.5 * Math.sin(Math.min(1, 0.25 + t) * Math.PI * 0.62);
    rings.push(ellipse([hip[0], toeY, z], [1, 0, 0], [0, 1, 0], Math.max(half, L.r * 0.8), L.r * 0.45, 6));
  }
  b.begin();
  b.loft(rings, 'leg', () => (sg > 0 ? 6 : 7), () => 1, () => 1);
  b.end();
  return ground;
}

function buildBird(s: BirdSpec): RigGeometry {
  const b = new Builder(s.paint);
  birdBody(b, s);
  birdNeckHead(b, s);
  birdWing(b, s, 1);
  birdWing(b, s, -1);
  birdTail(b, s);
  const ground = birdLegs(b, s, 1);
  birdLegs(b, s, -1);
  const g = b.build();
  const W = s.wing;
  const wrist = new Vector3(W.shoulder[0] + W.wrist * W.half, W.shoulder[1], W.shoulder[2]);
  const pivots = [
    new Vector3(...s.neck.base),
    new Vector3(...s.neck.top),
    new Vector3(...W.shoulder),
    wrist,
    new Vector3(...s.tail.base),
    new Vector3(...s.legs.hip),
    new Vector3(s.legs.len, s.legs.foot, 0),
    new Vector3(),
  ];
  const radius = Math.max(W.shoulder[0] + W.half, s.body.z1 + s.bill.len + 0.1, -s.tail.base[2] + s.tail.len);
  return { geometry: g, pivots, stand: -ground, radius, triangles: b.idx.length / 3 };
}

/* ─────────────────────────── Mammals, lizards ────────────────────────── */

const MAMMAL_BODY: number[][] = [
  [0, 0.22, 0.22],
  [0.08, 0.64, 0.66],
  [0.2, 0.9, 0.92],
  [0.38, 1, 1],
  [0.6, 0.93, 0.93],
  [0.8, 0.84, 0.86],
  [0.93, 0.64, 0.68],
  [1, 0.3, 0.34],
];

function mammalBody(b: Builder, s: MammalSpec): void {
  const { z0, z1, w, h, hump, rumpLift } = s.body;
  const rings: P3[][] = [];
  const us: number[] = [];
  const lizard = s.rig === 'lizard';
  const prof = lizard
    ? [[0, 0.5, 0.5], [0.15, 0.85, 0.85], [0.4, 1, 1], [0.65, 1, 1], [0.85, 0.85, 0.9], [1, 0.55, 0.6]]
    : MAMMAL_BODY;
  for (const [t, rx, ry] of prof) {
    const z = z0 + (z1 - z0) * t;
    const cy = hump * Math.sin(Math.PI * t) + rumpLift * (1 - t) * (1 - t);
    rings.push(ellipse([0, cy, z], [1, 0, 0], [0, 1, 0], rx * w * 0.5, ry * h * 0.5, 14, lizard ? 0.7 : 1));
    us.push(t);
  }
  b.begin();
  b.loft(rings, 'body', () => 1, (i) => (lizard ? us[i] : smooth(0.25, 0.95, us[i])), (i) => us[i]);
  b.end();
}

function mammalHead(b: Builder, s: MammalSpec): void {
  const H = s.head;
  // Neck: from inside the chest to the head, blending from the body's motion to the head's.
  const n = 4;
  const pts: P3[] = [];
  const rr: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(lerp3(H.neck, H.c, t * 0.8));
    rr.push(Math.min(H.r[0], H.r[1]) * (0.95 - 0.15 * t) * (s.rig === 'lizard' ? 0.9 : 0.85));
  }
  tube(b, pts, rr, 10, 'head', 2, (i) => smooth(0.1, 0.9, i / n), [0, 1, 0], s.rig === 'lizard' ? 0.7 : 1);
  ellipsoid(b, H.c, H.r, 'head', 2, 1, 12, 8);
  // Snout: a short taper from the front of the head, nose tip dark.
  const root: P3 = [H.c[0], H.c[1] - H.r[1] * 0.22, H.c[2] + H.r[2] * 0.62];
  const sp: P3[] = [];
  const sr: number[] = [];
  for (let i = 0; i <= 3; i++) {
    const t = i / 3;
    sp.push([root[0], root[1] - t * H.snoutR * 0.25, root[2] + t * H.snout]);
    sr.push(H.snoutR * (1 - 0.45 * t));
  }
  b.begin();
  const rings = sp.map((c, i) => ellipse(c, [1, 0, 0], [0, 1, 0], sr[i] * (s.rig === 'lizard' ? 1.15 : 1), sr[i] * (s.rig === 'lizard' ? 0.65 : 0.9), 8));
  b.loft(rings, 'snout', () => 2, () => 1, (i) => i / 3, { tip1: [root[0], root[1] - H.snoutR * 0.3, root[2] + H.snout + H.snoutR * 0.35] });
  b.end();
  for (const sg of [1, -1]) {
    const e: P3 = [H.c[0] + sg * H.r[0] * 0.8, H.c[1] + H.r[1] * 0.3, H.c[2] + H.r[2] * 0.38];
    ellipsoid(b, e, [s.eye.r * 0.6, s.eye.r, s.eye.r * 1.1], 'eye', 2, 1, 6, 4, () => s.eye.color);
  }
  if (s.ears) {
    const E = s.ears;
    for (const sg of [1, -1]) {
      // A leaf-shaped ear, tipped back and out, cupped forward.
      const base: P3 = [sg * E.base[0], E.base[1], E.base[2]];
      const dir = norm([sg * 0.22, 1, -0.32]);
      const rings2: P3[][] = [];
      const n2 = 5;
      for (let i = 0; i <= n2; i++) {
        const t = i / n2;
        const c = add(base, scale(dir, t * E.len));
        const half = E.w * 0.5 * Math.sin(Math.min(1, 0.2 + t * 0.95) * Math.PI) * (1 - 0.15 * t);
        rings2.push(ellipse(c, [sg, 0, 0.2], [0, 0.25, 1], Math.max(half, 0.001), Math.max(half * 0.28, 0.0008), 6));
      }
      b.begin();
      b.loft(rings2, 'ear', () => 3, () => 1, (i) => i / n2, { tip1: add(base, scale(dir, E.len * 1.04)) });
      b.end();
    }
  }
}

function mammalTail(b: Builder, s: MammalSpec): void {
  const T = s.tail;
  const n = s.rig === 'lizard' ? 10 : 8;
  const pts: P3[] = [];
  const rr: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([T.base[0], T.base[1] + T.lift * T.len * t * t, T.base[2] - T.len * t]);
    const r = t < 0.5 ? T.r0 + (T.r1 - T.r0) * Math.sin(t * Math.PI) : T.r1 + (T.r2 - T.r1) * ((t - 0.5) / 0.5) ** 1.5;
    rr.push(Math.max(r, 0.001));
  }
  b.begin();
  const rings = pts.map((c, i) => {
    const d = sub(pts[Math.min(n, i + 1)], pts[Math.max(0, i - 1)]);
    const { ax, ay } = frame(d);
    return ellipse(c, ax, ay, rr[i], rr[i] * (s.rig === 'lizard' ? 0.8 : 1), 10);
  });
  b.loft(rings, 'tail', () => 4, (i) => i / n, (i) => i / n, { tip1: [pts[n][0], pts[n][1], pts[n][2] - rr[n] * 0.8] });
  b.end();
}

function mammalLegs(b: Builder, s: MammalSpec, ground: number): void {
  const L = s.legs;
  for (const sg of [1, -1]) {
    // Front leg: straight down from the shoulder, a small paw forward.
    const P: P3 = [sg * L.front[0], L.front[1], L.front[2]];
    if (L.sprawl > 0) {
      // Lizards: out sideways, then down at the elbow.
      const elbow: P3 = [P[0] + sg * L.frontLen * 1.1, P[1] - L.frontLen * 0.1, P[2] + 0.004];
      const foot: P3 = [elbow[0] + sg * L.frontLen * 0.25, ground + L.r * 0.6, elbow[2] + 0.006];
      tube(b, [P, elbow, foot], [L.r * 1.3, L.r, L.r * 0.8], 6, 'leg', sg > 0 ? 5 : 6, (i) => [0, 0.5, 1][i], [0, 0, 1]);
      paw(b, foot, L.foot, L.r, sg, sg > 0 ? 5 : 6, 0.5);
      const Q: P3 = [sg * L.hind[0], L.hind[1], L.hind[2]];
      const knee: P3 = [Q[0] + sg * L.hindLen * 1.1, Q[1] - L.hindLen * 0.05, Q[2] - 0.006];
      const hf: P3 = [knee[0] + sg * L.hindLen * 0.3, ground + L.r * 0.6, knee[2] - 0.012];
      tube(b, [Q, knee, hf], [L.r * 1.5, L.r * 1.1, L.r * 0.8], 6, 'leg', sg > 0 ? 7 : 8, (i) => [0, 0.5, 1][i], [0, 0, 1]);
      paw(b, hf, L.hindFoot, L.r, sg, sg > 0 ? 7 : 8, -0.4);
      continue;
    }
    const pFoot: P3 = [P[0], ground + L.r * 0.7, P[2] + 0.006];
    tube(b, [P, lerp3(P, pFoot, 0.5), pFoot], [L.r * 1.35, L.r, L.r * 0.85], 6, 'leg', sg > 0 ? 5 : 6, (i) => [0, 0.5, 1][i], [0, 0, 1]);
    paw(b, pFoot, L.foot, L.r, sg, sg > 0 ? 5 : 6, 0);
    // Hind leg: thigh forward-down to the knee, shin back to the heel, a long foot forward.
    const Q: P3 = [sg * L.hind[0], L.hind[1], L.hind[2]];
    const len = L.hind[1] - ground;
    const knee: P3 = [Q[0], Q[1] - len * 0.45, Q[2] + len * 0.38];
    const heel: P3 = [Q[0], ground + L.r * 0.8, Q[2] - len * 0.22];
    tube(b, [Q, knee, heel], [L.r * 2.3, L.r * 1.25, L.r * 0.9], 7, 'leg', sg > 0 ? 7 : 8, (i) => [0, 0.5, 1][i], [0, 0, 1]);
    paw(b, heel, L.hindFoot, L.r, sg, sg > 0 ? 7 : 8, 0, true);
  }
}

/** A flat paw or foot from `at` forward along +Z. */
function paw(b: Builder, at: P3, len: number, r: number, sg: number, bone: number, out: number, heel = false): void {
  const n = 3;
  const rings: P3[][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const c: P3 = [at[0] + sg * out * len * t * 0.6, at[1] - r * 0.15, at[2] + (heel ? -r * 0.5 : -len * 0.15) + t * len];
    const half = r * (heel ? 0.85 : 1.05) * (0.8 + 0.3 * Math.sin(t * Math.PI));
    rings.push(ellipse(c, [1, 0, 0], [0, 1, 0], half, r * 0.5, 6));
  }
  b.begin();
  b.loft(rings, 'leg', () => bone, () => 1, () => 1);
  b.end();
}

function buildMammal(s: MammalSpec): RigGeometry {
  const b = new Builder(s.paint);
  const L = s.legs;
  // Every foot ends on one ground plane.
  const ground = Math.min(L.front[1] - L.frontLen, L.hind[1] - L.hindLen);
  mammalBody(b, s);
  mammalHead(b, s);
  mammalTail(b, s);
  mammalLegs(b, s, ground);
  const g = b.build();
  const pivots = [
    new Vector3(...s.spine),
    new Vector3(...s.head.neck),
    s.ears ? new Vector3(...s.ears.base) : new Vector3(),
    new Vector3(...s.tail.base),
    new Vector3(...L.front),
    new Vector3(...L.hind),
    new Vector3(L.front[1] - ground, L.hind[1] - ground, 0),
    new Vector3(),
  ];
  const radius = Math.max(s.head.c[2] + s.head.r[2] + s.head.snout, -s.tail.base[2] + s.tail.len, s.ears ? s.ears.base[1] + s.ears.len : 0) + 0.02;
  return { geometry: g, pivots, stand: -ground, radius, triangles: b.idx.length / 3 };
}

export function buildRig(spec: Spec): RigGeometry {
  return spec.rig === 'bird' ? buildBird(spec) : buildMammal(spec);
}
