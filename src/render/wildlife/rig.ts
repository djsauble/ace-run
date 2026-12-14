/**
 * Builds an animal's mesh from its body plan (shapes.ts) as smooth lofted parts. Every vertex
 * carries a bone id and a weight (`aRig`) that the vertex shader (material.ts) uses to beat the
 * wings, turn the head, swing the legs, and curl the tail from a few numbers per animal, so a
 * whole kind draws as one instanced mesh.
 *
 * Bird bones: 0 body, 1 neck (w base→top), 2 head, 3/4 left/right wing (w inner→outer), 5 tail,
 * 6/7 left/right leg (w hip→foot).
 * Mammal and lizard bones: 1 body (w rump→chest), 2 head (w neck→head), 3 ears, 4 tail
 * (w base→tip), 5/6 front left/right leg, 7/8 hind left/right leg (w top→foot, by length, so the
 * shader can find the knee), 9 antlers.
 */
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three';
import type { BirdSpec, MammalForm, MammalSpec, Paint, Part, Spec, V3 } from './shapes';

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
  loft(rings: P3[][], part: Part, bone: (i: number) => number, weight: (i: number) => number, uOf: (i: number) => number, opts: { tip0?: P3; tip1?: P3; colors?: (i: number, j: number, p: P3) => string | undefined; splitCaps?: boolean; capMean?: boolean } = {}): void {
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
      if (opts.capMean) {
        // The rim's own average, so a closed end shows no fan of another color.
        for (let q = 0; q < 3; q++) {
          let sum = 0;
          for (let j = 0; j < k; j++) sum += this.col[row[j] * 3 + q];
          this.col[t * 3 + q] = sum / k;
        }
      }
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

/* ───────────────────────── Mammals from a MammalForm ───────────────────────── */

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Side axes along a polyline, carried from point to point so the rings never twist. */
function sideAxes(pts: readonly V3[], ax0: V3): { ax: P3; ay: P3 }[] {
  const out: { ax: P3; ay: P3 }[] = [];
  let ax: P3 = [ax0[0], ax0[1], ax0[2]];
  for (let i = 0; i < pts.length; i++) {
    const t = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)]));
    let a = sub(ax, scale(t, dot(ax, t)));
    if (Math.hypot(a[0], a[1], a[2]) < 1e-5) a = cross([0, 1, 0], t);
    a = norm(a);
    out.push({ ax: a, ay: norm(cross(t, a)) });
    ax = a;
  }
  return out;
}

/** A 0..1 hash for fur, stable per ring and vertex. */
function furHash(i: number, j: number, seed: number): number {
  const m = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453;
  return m - Math.floor(m);
}

interface LoftOpts {
  part: Part;
  bone: number;
  w: (i: number) => number;
  u: (i: number) => number;
  /** Rings per point around. */
  k: number;
  /** Side axis at the first point. */
  ax0: V3;
  /** Mirror `v` for a right-side part, so paint sees 0.25 as the outside on both. */
  mirror?: boolean;
  fur?: number;
  seed?: number;
  tip0?: P3;
  tip1?: P3;
  /** End caps take their rim's average color. */
  capMean?: boolean;
  /** Paint as another part (a haunch painted as the body). */
  paintAs?: (p: P3, v: number) => string;
}

/** A loft along a polyline with [half width, half height above, half height below] per point. */
function loftAlong(b: Builder, paint: Paint, pts: readonly V3[], r: readonly (readonly number[])[], o: LoftOpts): void {
  const axes = sideAxes(pts, o.ax0);
  const rings: P3[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const c = pts[i] as P3;
    const hw = r[i][0];
    const ht = r[i][1];
    const hb = r[i].length > 2 ? r[i][2] : r[i][1];
    const ring = ellipse(c, axes[i].ax, axes[i].ay, Math.max(hw, 0.0005), Math.max(ht, 0.0005), o.k, hb / Math.max(ht, 0.0005));
    if (o.fur) {
      // Clumps of fur: each vertex pushed out or in a little. Mostly a few soft lobes round the ring
      // and some per-vertex scatter, so a plume reads as tufts rather than crumpled paper.
      for (let j = 0; j < ring.length; j++) {
        const lobe = Math.sin((j / ring.length) * Math.PI * 8 + i * 1.3 + (o.seed ?? 0) * 2.1);
        const f = 1 + o.fur * (0.6 * lobe + 0.4 * (furHash(i, j, o.seed ?? 0) * 2 - 1));
        ring[j] = [c[0] + (ring[j][0] - c[0]) * f, c[1] + (ring[j][1] - c[1]) * f, c[2] + (ring[j][2] - c[2]) * f];
      }
    }
    rings.push(ring);
  }
  const k = o.k;
  const vOf = (j: number) => (o.mirror ? ((k - j) % k) / k : j / k);
  b.begin();
  b.loft(rings, o.part, () => o.bone, o.w, o.u, {
    tip0: o.tip0,
    tip1: o.tip1,
    capMean: o.capMean,
    splitCaps: true,
    colors: (i, j, p) => (o.paintAs ? o.paintAs(p, vOf(j)) : paint(o.part, o.u(i), vOf(j), p)),
  });
  b.end();
}

/** An ellipsoid with its own colors from position and `v` around its long (z) axis. */
function blob(b: Builder, c: V3, r: V3, part: Part, bone: number, w: number, k: number, n: number, color: (p: P3, v: number) => string, mirror = false): void {
  const rings: P3[][] = [];
  for (let i = 1; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI;
    rings.push(ellipse([c[0], c[1], c[2] + Math.sin(a) * r[2]], [1, 0, 0], [0, 1, 0], r[0] * Math.cos(a), r[1] * Math.cos(a), k));
  }
  b.begin();
  b.loft(rings, part, () => bone, () => w, (i) => i / (n - 2), {
    tip0: [c[0], c[1], c[2] - r[2]],
    tip1: [c[0], c[1], c[2] + r[2]],
    colors: (_i, j, p) => color(p, mirror ? ((k - j) % k) / k : j / k),
  });
  b.end();
}

/** Arc length fractions along a polyline. */
function arcFractions(pts: readonly V3[]): number[] {
  const out = [0];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    out.push(s);
  }
  return out.map((x) => x / (s || 1));
}

/**
 * A leg's polyline with rings added on straight runs: either side of the fold, so the knee or hock
 * bends round instead of creasing, and along long segments, so the thigh is not one tapered prism.
 * Points stay on the original segments, so arc fractions (and the fold's place) do not move.
 */
function refineLeg(pts: readonly V3[], r: readonly (readonly number[])[], joint: number): { pts: P3[]; r: number[][] } {
  const fr = arcFractions(pts);
  const total = fr.length;
  const outP: P3[] = [];
  const outR: number[][] = [];
  const kw = fr[joint];
  for (let i = 0; i < total; i++) {
    outP.push([pts[i][0], pts[i][1], pts[i][2]]);
    outR.push([...r[i]]);
    if (i === total - 1) break;
    const f0 = fr[i];
    const f1 = fr[i + 1];
    const len = f1 - f0;
    const ts: number[] = [];
    // Either side of the fold, inside the shader's blend window (kw ± 0.05).
    if (i === joint - 1) ts.push(1 - 0.035 / len);
    if (i === joint) ts.push(0.035 / len);
    if (len > 0.2) ts.push(0.5);
    ts.sort((a, b) => a - b);
    let last = 0;
    for (const t of ts) {
      if (t < 0.08 || t > 0.92 || t - last < 0.1) continue;
      last = t;
      outP.push(lerp3(pts[i], pts[i + 1], t));
      outR.push(r[i].map((x, c) => x + (r[i + 1][c] - x) * t));
    }
  }
  return { pts: outP, r: outR };
}

const mirrorX = (p: V3, sg: number): P3 => [p[0] * sg, p[1], p[2]];

/**
 * An ear: a leaf with a crescent cross-section, its hollow facing `open`, so it reads as a cupped
 * ear from the front and a solid one from behind.
 */
function ear(b: Builder, paint: Paint, f: MammalForm, sg: number, k: number, n: number): void {
  const E = f.ear;
  const base = mirrorX(E.base, sg);
  const dir = norm(mirrorX(E.dir, sg));
  const open0 = norm(mirrorX(E.open, sg));
  const side = norm(cross(dir, open0));
  const o = norm(cross(side, dir));
  const rings: P3[][] = [];
  const us: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const c = add(base, scale(dir, t * E.len));
    // Narrow at the root, widest a third of the way up, rounded to the tip.
    const half = Math.max(0.0008, E.w * 0.5 * Math.pow(Math.sin(Math.min(1, 0.18 + t * 0.92) * Math.PI), 0.75) * (1 - 0.15 * t));
    const th = Math.max(0.0006, half * 0.16 + E.w * 0.02);
    const ring: P3[] = [];
    for (let j = 0; j < k; j++) {
      const a = (j / k) * Math.PI * 2;
      const x = Math.sin(a) * half;
      const y = Math.cos(a) * th - E.cup * half * (1 - (x / half) * (x / half));
      ring.push(add(add(c, scale(side, x)), scale(o, y)));
    }
    rings.push(ring);
    us.push(t);
  }
  b.begin();
  b.loft(rings, 'ear', () => 3, () => 1, (i) => us[i], {
    tip1: add(base, scale(dir, E.len * 1.03)),
    colors: (i, j, p) => paint('ear', us[i], j / k, p),
  });
  b.end();
}

/**
 * The torso as an implicit surface (1 on the skin, below 1 inside), from its rings, so parts that
 * meet it can take on its shading where they join.
 */
interface TorsoField {
  at(p: V3): number;
  normal(this: TorsoField, p: V3): P3;
  v(p: V3): number;
}

function torsoField(f: MammalForm): TorsoField {
  const T = f.torso;
  const ring = (z: number): [number, number, number, number] => {
    if (z <= T[0][0]) return [T[0][1], T[0][2], T[0][3], T[0][4]];
    for (let i = 0; i < T.length - 1; i++) {
      const a = T[i];
      const b = T[i + 1];
      if (z <= b[0]) {
        const t = (z - a[0]) / (b[0] - a[0]);
        return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t, a[4] + (b[4] - a[4]) * t];
      }
    }
    const e = T[T.length - 1];
    return [e[1], e[2], e[3], e[4]];
  };
  const out = (z: number) => (z < T[0][0] ? (T[0][0] - z) * 40 : z > T[T.length - 1][0] ? (z - T[T.length - 1][0]) * 40 : 0);
  return {
    at(p) {
      const [cy, hw, ht, hb] = ring(p[2]);
      const h = p[1] > cy ? ht : hb;
      return (p[0] / hw) ** 2 + ((p[1] - cy) / h) ** 2 + out(p[2]);
    },
    normal(p) {
      // Numerically: the rump and the chest curve along z as well.
      const e = 0.002;
      const f = (x: number, y: number, z: number) => this.at([x, y, z]);
      return norm([f(p[0] + e, p[1], p[2]) - f(p[0] - e, p[1], p[2]), f(p[0], p[1] + e, p[2]) - f(p[0], p[1] - e, p[2]), f(p[0], p[1], p[2] + e) - f(p[0], p[1], p[2] - e)]);
    },
    v(p) {
      const [cy, hw, ht, hb] = ring(p[2]);
      const h = p[1] > cy ? ht : hb;
      const t = Math.atan2(p[0] / hw, (p[1] - cy) / h) / (Math.PI * 2);
      return t < 0 ? t + 1 : t;
    },
  };
}

/**
 * Where a part meets the torso its normals bend toward the torso's and its color toward the body's,
 * so a leg, a thigh, or the neck grows out of the body instead of meeting it at a crease. With
 * `torso` (its ring count and ring size, the first vertices of `g`), a part lying almost on the
 * torso takes the torso's drawn color and normal there: two nearly coincident surfaces otherwise
 * cut each other in jagged patches.
 */
function blendIntoTorso(g: BufferGeometry, f: MammalForm, paint: Paint, bodyU: (z: number) => number, ranges: [number, number, number][], torso?: { n: number; k: number }): void {
  const field = torsoField(f);
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal');
  const col = g.getAttribute('color');
  const c = new Color();
  const drawn = [0, 0, 0, 0, 0, 0];
  for (const [a, b, reach] of ranges) {
    for (let i = a; i < b; i++) {
      const p: P3 = [pos.getX(i), pos.getY(i), pos.getZ(i)];
      const at = field.at(p);
      const k = smooth(torso ? reach : 1.5, 1.0, at);
      if (k <= 0) continue;
      if (torso && torsoAt(f, torso.n, torso.k, p, field.v(p), col, nrm, drawn)) {
        const e = smooth(1.25, 1.0, at);
        const t = k * 0.9 + (1 - k * 0.9) * e;
        const n = norm([nrm.getX(i) + (drawn[3] - nrm.getX(i)) * t, nrm.getY(i) + (drawn[4] - nrm.getY(i)) * t, nrm.getZ(i) + (drawn[5] - nrm.getZ(i)) * t]);
        nrm.setXYZ(i, n[0], n[1], n[2]);
        col.setXYZ(i, col.getX(i) + (drawn[0] - col.getX(i)) * k, col.getY(i) + (drawn[1] - col.getY(i)) * k, col.getZ(i) + (drawn[2] - col.getZ(i)) * k);
        continue;
      }
      const tn = field.normal(p);
      const n = norm([nrm.getX(i) + (tn[0] - nrm.getX(i)) * k * 0.9, nrm.getY(i) + (tn[1] - nrm.getY(i)) * k * 0.9, nrm.getZ(i) + (tn[2] - nrm.getZ(i)) * k * 0.9]);
      nrm.setXYZ(i, n[0], n[1], n[2]);
      c.set(paint('body', bodyU(p[2]), field.v(p), p));
      col.setXYZ(i, col.getX(i) + (c.r - col.getX(i)) * k, col.getY(i) + (c.g - col.getY(i)) * k, col.getZ(i) + (c.b - col.getZ(i)) * k);
    }
  }
}

/**
 * The torso's drawn color and normal at the point of its surface nearest `p` (by ring and by the
 * angle `v` round it), from its own vertices: into out[0..2] and out[3..5].
 */
function torsoAt(f: MammalForm, n: number, k: number, p: V3, v: number, col: { getX(i: number): number; getY(i: number): number; getZ(i: number): number }, nrm: { getX(i: number): number; getY(i: number): number; getZ(i: number): number }, out: number[]): boolean {
  const T = f.torso;
  if (n !== T.length) return false;
  let r = 0;
  while (r < n - 2 && p[2] > T[r + 1][0]) r++;
  // Past either end ring, that ring's own colors: a neck leaving the chest carries them on.
  const fr = Math.min(1, Math.max(0, (p[2] - T[r][0]) / (T[r + 1][0] - T[r][0])));
  const fj = v * k;
  const j0 = Math.floor(fj) % k;
  const j1 = (j0 + 1) % k;
  const w = fj - Math.floor(fj);
  const ids = [r * k + j0, r * k + j1, (r + 1) * k + j0, (r + 1) * k + j1];
  const ws = [(1 - fr) * (1 - w), (1 - fr) * w, fr * (1 - w), fr * w];
  for (let q = 0; q < 6; q++) out[q] = 0;
  for (let q = 0; q < 4; q++) {
    out[0] += col.getX(ids[q]) * ws[q];
    out[1] += col.getY(ids[q]) * ws[q];
    out[2] += col.getZ(ids[q]) * ws[q];
    out[3] += nrm.getX(ids[q]) * ws[q];
    out[4] += nrm.getY(ids[q]) * ws[q];
    out[5] += nrm.getZ(ids[q]) * ws[q];
  }
  const l = Math.hypot(out[3], out[4], out[5]) || 1;
  out[3] /= l;
  out[4] /= l;
  out[5] /= l;
  return true;
}

/**
 * The rebuilt mammals: torso, neck, head, ears, eyes with a catch of light, tail, two-jointed legs
 * with thigh and shoulder muscle, and antlers when the form has them. `far` halves the segments
 * and drops what cannot show at a distance.
 */
function buildFormMammal(s: MammalSpec, f: MammalForm, far: boolean): RigGeometry {
  const b = new Builder(s.paint);
  const P = s.paint;
  const q = (k: number) => (far ? Math.max(5, Math.round(k / 2)) : k);
  const z0 = f.torso[0][0];
  const z1 = f.torso[f.torso.length - 1][0];
  const bodyU = (z: number) => (z - z0) / (z1 - z0);
  // Torso.
  const tp: V3[] = f.torso.map((r) => [0, r[1], r[0]]);
  const tr = f.torso.map((r) => [r[2], r[3], r[4]]);
  const deer = s.gait === 'walk';
  const front = f.torso[f.torso.length - 1];
  loftAlong(b, P, tp, tr, {
    part: 'body', bone: 1, k: q(f.seg), ax0: [1, 0, 0], u: (i) => bodyU(tp[i][2]), w: (i) => smooth(0.25, 0.95, bodyU(tp[i][2])),
    fur: far ? 0 : f.fur, seed: 1,
    // A deer's brisket shows below the neck: rounded off in its own coat, not a flat disc.
    ...(deer ? { tip1: [0, front[1] - front[4] * 0.2, front[0] + front[2] * 0.7] as P3, capMean: true } : {}),
  });
  // Neck: from the body's motion to the head's.
  const nn = f.neck.pts.length;
  // Parts that grow out of the torso, and how far out (in the torso field) they take on its coat.
  const joins: [number, number, number][] = [];
  let mark = b.pos.length / 3;
  loftAlong(b, P, f.neck.pts, f.neck.r.map((r) => [r[0], r[1], r[1]]), {
    part: 'neck', bone: 2, k: q(deer ? 16 : 12), ax0: [1, 0, 0], u: (i) => i / (nn - 1),
    // The last ring is in the skull, so it nods with the head and never shows its end.
    w: (i) => (i === nn - 1 ? 1 : deer ? 0.9 * (i / (nn - 1)) : smooth(0.0, 0.9, i / (nn - 1))), fur: far ? 0 : f.fur, seed: 2,
  });
  // A neck leaves a narrowing chest at a shallow angle, so it takes the coat further out.
  joins.push([mark, b.pos.length / 3, 2.4]);
  // Head.
  const hn = f.head.pts.length;
  const last = f.head.pts[hn - 1];
  const prev = f.head.pts[hn - 2];
  const tip = add(last, scale(norm(sub(last, prev)), f.head.r[hn - 1][0] * 0.6));
  loftAlong(b, P, f.head.pts, f.head.r, { part: 'head', bone: 2, k: q(16), ax0: [1, 0, 0], u: (i) => i / (hn - 1), w: () => 1, tip1: tip });
  blob(b, f.nose.c, f.nose.r, 'nose', 2, 1, q(10), far ? 4 : 6, (p) => P('nose', 1, 0, p));
  // Eyes, each with a small bright catchlight up and forward on its surface.
  for (const sg of [1, -1]) {
    const e = mirrorX(f.eye.c, sg);
    const r = f.eye.r;
    blob(b, e, [r * 0.62, r * 0.82, r * 1.08], 'eye', 2, 1, q(10), far ? 4 : 6, () => s.eye.color);
    if (!far) {
      const hc: P3 = [e[0] + sg * r * 0.5, e[1] + r * 0.42, e[2] + r * 0.5];
      blob(b, hc, [r * 0.22, r * 0.22, r * 0.22], 'eyeShine', 2, 1, 5, 3, (p) => P('eyeShine', 0, 0, p));
    }
  }
  // Five rings far, so a ring sits near the tip for black ear tips to land on.
  for (const sg of [1, -1]) ear(b, P, f, sg, q(10), far ? 5 : 7);
  // Tail.
  const tn = f.tail.pts.length;
  const tl = f.tail.pts[tn - 1];
  const tq = f.tail.pts[tn - 2];
  const tailAt = b.pos.length / 3;
  loftAlong(b, P, f.tail.pts, f.tail.r.map((r) => [r[0], r[1], r[1]]), {
    part: 'tail', bone: 4, k: q(14), ax0: [1, 0, 0], u: (i) => i / (tn - 1), w: (i) => i / (tn - 1),
    fur: far ? f.tailFur * 0.5 : f.tailFur, seed: 3, tip1: add(tl, scale(norm(sub(tl, tq)), f.tail.r[tn - 1][0] * 0.7)),
  });
  if (far && f.tailGrizzle) {
    // Grizzle painted per vertex turns to bands on so few vertices: each ring takes its average.
    // Not for a tail marked top and bottom, whose markings would average away.
    const k = q(14);
    for (let i = 0; i < tn; i++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++) sum += b.col[(tailAt + i * k + j) * 3 + c];
        for (let j = 0; j < k; j++) b.col[(tailAt + i * k + j) * 3 + c] = sum / k;
      }
    }
  }
  // Legs, with the thigh and the shoulder on the same bones as the leg tops.
  // Thigh and shoulder take the torso's own paint coordinates, but are coat on the outside: the
  // belly color stops short of them, so a splayed or swung leg does not turn a pale side out.
  const field = torsoField(f);
  const muscleV = (v: number) => (v < 0.5 ? Math.min(v, 0.3) : Math.max(v, 0.7));
  const musclePaint = (p: P3) => P('body', bodyU(p[2]), muscleV(field.v(p)), p);
  const legK = q(deer ? 10 : 11);
  for (const sg of [1, -1]) {
    for (const front of [true, false]) {
      const L = front ? f.front : f.hind;
      const bone = front ? (sg > 0 ? 5 : 6) : sg > 0 ? 7 : 8;
      const R = far ? { pts: L.pts, r: L.r } : refineLeg(L.pts, L.r, L.joint);
      const pts = R.pts.map((p) => mirrorX(p, sg));
      const fr = arcFractions(R.pts);
      const end = pts[pts.length - 1];
      const before = pts[pts.length - 2];
      mark = b.pos.length / 3;
      loftAlong(b, P, pts, R.r.map((r) => [r[0], r[1], r[1]]), {
        part: 'leg', bone, k: legK, ax0: [1, 0, 0], mirror: sg < 0, u: (i) => fr[i], w: (i) => fr[i],
        tip1: add(end, scale(norm(sub(end, before)), L.r[L.r.length - 1][0] * 0.5)),
      });
      const m = front ? f.shoulder : f.haunch;
      blob(b, mirrorX(m.c, sg), m.r, 'body', bone, -f.muscle, q(12), far ? 5 : 8, musclePaint, sg < 0);
      joins.push([mark, b.pos.length / 3, 1.5]);
    }
  }
  if (f.antlers) {
    for (const sg of [1, -1]) {
      for (const br of f.antlers.pts) {
        const pts = br.map((p) => mirrorX(p, sg));
        const fr = arcFractions(br);
        const A = f.antlers;
        loftAlong(b, P, pts, fr.map((t) => [A.r0 + (A.r1 - A.r0) * t, A.r0 + (A.r1 - A.r0) * t]), {
          part: 'antler', bone: 9, k: q(7), ax0: [1, 0, 0], u: (i) => (br === A.pts[0] ? fr[i] : 0.5 + fr[i] * 0.5), w: () => 1,
          tip1: add(pts[pts.length - 1], scale(norm(sub(pts[pts.length - 1], pts[pts.length - 2])), A.r1)),
        });
      }
    }
  }
  const g = b.build();
  blendIntoTorso(g, f, P, bodyU, joins, f.seamless ? { n: f.torso.length, k: q(f.seg) } : undefined);
  const pos = g.getAttribute('position');
  const jf = arcFractions(f.front.pts)[f.front.joint];
  const jh = arcFractions(f.hind.pts)[f.hind.joint];
  const pivots = [
    new Vector3(...s.spine),
    new Vector3(...f.neck.pivot),
    new Vector3(...f.ear.base),
    new Vector3(...f.tail.pts[0]),
    new Vector3(...f.front.pts[0]),
    new Vector3(...f.hind.pts[0]),
    new Vector3(f.front.pts[0][1] - f.ground, f.hind.pts[0][1] - f.ground, 0),
    f.atlas ? new Vector3(...f.atlas) : new Vector3(),
    new Vector3(...f.front.pts[f.front.joint]),
    new Vector3(...f.hind.pts[f.hind.joint]),
    new Vector3(jf, jh, 0),
    f.antlers ? new Vector3(...f.antlers.root) : new Vector3(),
    new Vector3(f.fold.front[0], f.fold.front[1], f.fold.hind[0]),
    new Vector3(f.fold.hind[1], f.fold.sit[0], f.fold.sit[1]),
    new Vector3(f.sitAngle[0], f.sitAngle[1], 0),
    // A bounder's hind hock, the point after the knee, and its arc fraction (0: no hock joint).
    deer ? new Vector3() : new Vector3(...f.hind.pts[f.hind.joint + 1]),
    new Vector3(deer ? 0 : arcFractions(f.hind.pts)[f.hind.joint + 1], 0, 0),
  ];
  let radius = 0;
  for (let i = 0; i < pos.count; i++) radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)));
  return { geometry: g, pivots, stand: -f.ground, radius, triangles: b.idx.length / 3 };
}

/** Uniform slots every rig fills, so all three shader bodies share one declaration. */
export const PIVOTS = 17;

function padPivots(p: Vector3[]): Vector3[] {
  while (p.length < PIVOTS) p.push(new Vector3());
  return p;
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

/** `far` builds the cheap shape drawn once the animal is small on screen (mammals with a form only). */
export function buildRig(spec: Spec, far = false): RigGeometry {
  const r = spec.rig === 'bird' ? buildBird(spec) : spec.form ? buildFormMammal(spec, spec.form, far) : buildMammal(spec);
  padPivots(r.pivots);
  return r;
}
