/** Geometry helpers for world building. Plain numbers and typed arrays; no allocation in queries. */
import type { Vec2 } from '../core/types';

export interface Polyline {
  x: Float64Array;
  z: Float64Array;
  /** Arc length at each point. */
  s: Float64Array;
  length: number;
}

/* ───────────────────────────── Splines ───────────────────────────── */

const EPS = 1e-6;

/** Centripetal Catmull-Rom point between p1 and p2. Centripetal never loops or cusps. */
function crPoint(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number, out: Vec2): Vec2 {
  const k = (a: Vec2, b: Vec2) => Math.max(EPS, Math.sqrt(Math.hypot(b.x - a.x, b.z - a.z)));
  const t0 = 0;
  const t1 = t0 + k(p0, p1);
  const t2 = t1 + k(p1, p2);
  const t3 = t2 + k(p2, p3);
  const u = t1 + (t2 - t1) * t;
  const a1x = ((t1 - u) * p0.x + (u - t0) * p1.x) / (t1 - t0);
  const a1z = ((t1 - u) * p0.z + (u - t0) * p1.z) / (t1 - t0);
  const a2x = ((t2 - u) * p1.x + (u - t1) * p2.x) / (t2 - t1);
  const a2z = ((t2 - u) * p1.z + (u - t1) * p2.z) / (t2 - t1);
  const a3x = ((t3 - u) * p2.x + (u - t2) * p3.x) / (t3 - t2);
  const a3z = ((t3 - u) * p2.z + (u - t2) * p3.z) / (t3 - t2);
  const b1x = ((t2 - u) * a1x + (u - t0) * a2x) / (t2 - t0);
  const b1z = ((t2 - u) * a1z + (u - t0) * a2z) / (t2 - t0);
  const b2x = ((t3 - u) * a2x + (u - t1) * a3x) / (t3 - t1);
  const b2z = ((t3 - u) * a2z + (u - t1) * a3z) / (t3 - t1);
  out.x = ((t2 - u) * b1x + (u - t1) * b2x) / (t2 - t1);
  out.z = ((t2 - u) * b1z + (u - t1) * b2z) / (t2 - t1);
  return out;
}

/**
 * Smooth an open polyline with a centripetal Catmull-Rom spline that passes through every point,
 * then resample it every `step` meters (adjusted so the last sample lands on the last point).
 * Returns the samples and the arc length at each control point.
 */
export function splineResample(pts: Vec2[], step: number): { line: Polyline; knotS: number[] } {
  const n = pts.length;
  if (n < 2) throw new Error('a spline needs two points');
  // Mirror the ends so the end tangents follow the first and last legs.
  const at = (i: number): Vec2 => {
    if (i < 0) return { x: 2 * pts[0].x - pts[1].x, z: 2 * pts[0].z - pts[1].z };
    if (i >= n) return { x: 2 * pts[n - 1].x - pts[n - 2].x, z: 2 * pts[n - 1].z - pts[n - 2].z };
    return pts[i];
  };
  const dx: number[] = [];
  const dz: number[] = [];
  const ds: number[] = [];
  const knotS: number[] = [0];
  const tmp: Vec2 = { x: 0, z: 0 };
  let s = 0;
  dx.push(pts[0].x);
  dz.push(pts[0].z);
  ds.push(0);
  for (let i = 0; i < n - 1; i++) {
    const chord = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
    const m = Math.max(4, Math.ceil(chord / 0.5));
    for (let j = 1; j <= m; j++) {
      crPoint(at(i - 1), at(i), at(i + 1), at(i + 2), j / m, tmp);
      if (j === m) { tmp.x = pts[i + 1].x; tmp.z = pts[i + 1].z; }
      s += Math.hypot(tmp.x - dx[dx.length - 1], tmp.z - dz[dz.length - 1]);
      dx.push(tmp.x);
      dz.push(tmp.z);
      ds.push(s);
    }
    knotS.push(s);
  }
  const length = s;
  const count = Math.max(1, Math.round(length / step));
  const x = new Float64Array(count + 1);
  const z = new Float64Array(count + 1);
  const ss = new Float64Array(count + 1);
  let k = 0;
  for (let i = 0; i <= count; i++) {
    const target = (length * i) / count;
    while (k < ds.length - 2 && ds[k + 1] < target) k++;
    const span = ds[k + 1] - ds[k];
    const t = span > 0 ? Math.min(1, Math.max(0, (target - ds[k]) / span)) : 0;
    x[i] = dx[k] + (dx[k + 1] - dx[k]) * t;
    z[i] = dz[k] + (dz[k + 1] - dz[k]) * t;
    ss[i] = target;
  }
  return { line: { x, z, s: ss, length }, knotS };
}

/* ───────────────────────── Monotone cubic (PCHIP) ───────────────────────── */

/** Fritsch-Carlson monotone cubic through (xs, ys). Hits every knot and never overshoots. */
export function pchip(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  if (n === 1) return () => ys[0];
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(Math.max(EPS, xs[i + 1] - xs[i]));
    d.push((ys[i + 1] - ys[i]) / h[i]);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  if (n > 2) {
    // Flat ends read better than a slope that runs straight into the tee or the green.
    if (d[0] * m[1] <= 0) m[0] = 0; else m[0] = Math.min(Math.abs(d[0]), Math.abs(m[1])) * Math.sign(d[0]);
    if (d[n - 2] * m[n - 2] <= 0) m[n - 1] = 0;
    else m[n - 1] = Math.min(Math.abs(d[n - 2]), Math.abs(m[n - 2])) * Math.sign(d[n - 2]);
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i];
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

/* ───────────────────────────── Polygons ───────────────────────────── */

export function signedArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j].x * poly[i].z - poly[i].x * poly[j].z;
  return a / 2;
}

/** Positive signed area: inside is on the left of each edge in (x, z) terms (cross > 0). */
export function orient(poly: Vec2[]): Vec2[] {
  return signedArea(poly) < 0 ? poly.slice().reverse() : poly.slice();
}

export function pointInPolygon(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export function pointInPolygonXZ(x: number, z: number, px: Float64Array, pz: Float64Array, n: number): boolean {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const az = pz[i];
    const bz = pz[j];
    if (az > z !== bz > z && x < ((px[j] - px[i]) * (z - az)) / (bz - az) + px[i]) inside = !inside;
  }
  return inside;
}

export function polygonBox(poly: Vec2[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ };
}

/**
 * Round every corner of a closed polygon with a quadratic curve that starts `cut` meters back
 * along each edge (at most a quarter of the edge), then resample at about `step` meters.
 */
export function roundAndDensify(poly: Vec2[], maxCut: number, step: number): Vec2[] {
  const n = poly.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const v = poly[i];
    const next = poly[(i + 1) % n];
    const lp = Math.hypot(v.x - prev.x, v.z - prev.z);
    const ln = Math.hypot(next.x - v.x, next.z - v.z);
    const cut = Math.min(maxCut, lp * 0.25, ln * 0.25);
    const ax = v.x + ((prev.x - v.x) / Math.max(lp, EPS)) * cut;
    const az = v.z + ((prev.z - v.z) / Math.max(lp, EPS)) * cut;
    const bx = v.x + ((next.x - v.x) / Math.max(ln, EPS)) * cut;
    const bz = v.z + ((next.z - v.z) / Math.max(ln, EPS)) * cut;
    const m = Math.max(2, Math.ceil((2 * cut) / step));
    for (let j = 0; j < m; j++) {
      const t = j / m;
      const u = 1 - t;
      out.push({ x: u * u * ax + 2 * u * t * v.x + t * t * bx, z: u * u * az + 2 * u * t * v.z + t * t * bz });
    }
    // Straight run to the next corner's curve.
    const nn = poly[(i + 2) % n];
    const lnn = Math.hypot(nn.x - next.x, nn.z - next.z);
    const cutNext = Math.min(maxCut, ln * 0.25, lnn * 0.25);
    const ex = next.x + ((v.x - next.x) / Math.max(ln, EPS)) * cutNext;
    const ez = next.z + ((v.z - next.z) / Math.max(ln, EPS)) * cutNext;
    const run = Math.hypot(ex - bx, ez - bz);
    const k = Math.max(1, Math.ceil(run / step));
    for (let j = 0; j < k; j++) {
      const t = j / k;
      out.push({ x: bx + (ex - bx) * t, z: bz + (ez - bz) * t });
    }
  }
  return out;
}

/* ───────────────────────── Segment field ───────────────────────── */

export interface Nearest {
  /** Distance to the nearest point. */
  d: number;
  /** Segment index and parameter of the nearest point. */
  i: number;
  t: number;
  /** Nearest point. */
  x: number;
  z: number;
  /** Signed side: > 0 left of travel (inside a positive-area polygon), < 0 right. */
  side: number;
}

/**
 * A bucket grid over a polyline or closed polygon. Finds the nearest segment fast, and knows which
 * far-away buckets are inside a closed polygon, so a signed distance is cheap anywhere nearby.
 */
export class SegField {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly n: number;
  readonly segs: number;
  readonly closed: boolean;
  private readonly ox: number;
  private readonly oz: number;
  private readonly cell: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  /** Chebyshev ring distance, in buckets, to the nearest non-empty bucket. */
  private readonly ring: Int32Array;
  /** For closed polygons: 1 inside, 0 outside, judged at the bucket center. */
  private readonly inside: Uint8Array | null;

  constructor(pts: Vec2[] | { x: Float64Array; z: Float64Array }, closed: boolean, extent: { minX: number; maxX: number; minZ: number; maxZ: number }, cell = 8) {
    if (Array.isArray(pts)) {
      this.x = Float64Array.from(pts, (p) => p.x);
      this.z = Float64Array.from(pts, (p) => p.z);
    } else {
      this.x = pts.x;
      this.z = pts.z;
    }
    this.n = this.x.length;
    this.closed = closed;
    this.segs = closed ? this.n : this.n - 1;
    this.cell = cell;
    this.ox = Math.floor(extent.minX / cell) * cell;
    this.oz = Math.floor(extent.minZ / cell) * cell;
    this.cols = Math.max(1, Math.ceil((extent.maxX - this.ox) / cell) + 1);
    this.rows = Math.max(1, Math.ceil((extent.maxZ - this.oz) / cell) + 1);
    const nb = this.cols * this.rows;
    const count = new Int32Array(nb + 1);
    const each = (fn: (b: number, s: number) => void) => {
      for (let s = 0; s < this.segs; s++) {
        const a = s;
        const b = (s + 1) % this.n;
        const c0 = Math.floor((Math.min(this.x[a], this.x[b]) - this.ox) / cell);
        const c1 = Math.floor((Math.max(this.x[a], this.x[b]) - this.ox) / cell);
        const r0 = Math.floor((Math.min(this.z[a], this.z[b]) - this.oz) / cell);
        const r1 = Math.floor((Math.max(this.z[a], this.z[b]) - this.oz) / cell);
        for (let r = Math.max(0, r0); r <= Math.min(this.rows - 1, r1); r++) {
          for (let c = Math.max(0, c0); c <= Math.min(this.cols - 1, c1); c++) fn(r * this.cols + c, s);
        }
      }
    };
    each((b) => count[b + 1]++);
    for (let i = 0; i < nb; i++) count[i + 1] += count[i];
    this.start = count;
    this.items = new Int32Array(count[nb]);
    const fill = new Int32Array(nb);
    each((b, s) => { this.items[count[b] + fill[b]++] = s; });

    // Multi-source BFS over buckets gives a lower bound on the distance to any segment.
    const ring = new Int32Array(nb).fill(-1);
    let frontier: number[] = [];
    for (let b = 0; b < nb; b++) if (count[b + 1] > count[b]) { ring[b] = 0; frontier.push(b); }
    let level = 0;
    while (frontier.length) {
      const next: number[] = [];
      level++;
      for (const b of frontier) {
        const r = Math.floor(b / this.cols);
        const c = b - r * this.cols;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= this.rows || cc >= this.cols) continue;
            const k = rr * this.cols + cc;
            if (ring[k] >= 0) continue;
            ring[k] = level;
            next.push(k);
          }
        }
      }
      frontier = next;
    }
    // No segments at all: everything is far.
    for (let b = 0; b < nb; b++) if (ring[b] < 0) ring[b] = 1 << 20;
    this.ring = ring;

    if (closed) {
      const ins = new Uint8Array(nb);
      for (let r = 0; r < this.rows; r++) {
        const zc = this.oz + (r + 0.5) * cell;
        // One scanline per row of buckets: sort the crossings, then fill.
        const xs: number[] = [];
        for (let i = 0, j = this.n - 1; i < this.n; j = i++) {
          const az = this.z[i];
          const bz = this.z[j];
          if (az > zc !== bz > zc) xs.push(((this.x[j] - this.x[i]) * (zc - az)) / (bz - az) + this.x[i]);
        }
        xs.sort((a, b) => a - b);
        for (let c = 0; c < this.cols; c++) {
          const xc = this.ox + (c + 0.5) * cell;
          let k = 0;
          while (k < xs.length && xs[k] < xc) k++;
          ins[r * this.cols + c] = k % 2;
        }
      }
      this.inside = ins;
    } else {
      this.inside = null;
    }
  }

  /** Nearest segment within `maxR`. Returns false when none is that close. */
  nearest(x: number, z: number, maxR: number, out: Nearest): boolean {
    const cell = this.cell;
    const c = Math.floor((x - this.ox) / cell);
    const r = Math.floor((z - this.oz) / cell);
    let best = Infinity;
    let bestSeg = -1;
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) {
      // Off the grid: brute force, which is rare.
      for (let s = 0; s < this.segs; s++) {
        const d = this.segDist2(s, x, z);
        if (d < best) { best = d; bestSeg = s; }
      }
      if (bestSeg < 0 || Math.sqrt(best) > maxR) return false;
      return this.finish(bestSeg, x, z, out);
    }
    const r0 = this.ring[r * this.cols + c];
    if ((r0 - 1) * cell > maxR) return false;
    const maxRing = Math.ceil(maxR / cell) + 1;
    for (let k = Math.max(0, r0); k <= maxRing; k++) {
      if (bestSeg >= 0 && (k - 1) * cell > Math.sqrt(best)) break;
      const rr0 = r - k, rr1 = r + k, cc0 = c - k, cc1 = c + k;
      for (let rr = rr0; rr <= rr1; rr++) {
        if (rr < 0 || rr >= this.rows) continue;
        const edgeRow = rr === rr0 || rr === rr1;
        for (let cc = cc0; cc <= cc1; cc += edgeRow ? 1 : cc1 - cc0 || 1) {
          if (cc < 0 || cc >= this.cols) continue;
          const b = rr * this.cols + cc;
          for (let q = this.start[b]; q < this.start[b + 1]; q++) {
            const s = this.items[q];
            const d = this.segDist2(s, x, z);
            if (d < best) { best = d; bestSeg = s; }
          }
        }
      }
    }
    if (bestSeg < 0 || Math.sqrt(best) > maxR) return false;
    return this.finish(bestSeg, x, z, out);
  }

  /** Inside test for closed polygons. Exact near the edge, bucket-judged far from it. */
  contains(x: number, z: number, scratch: Nearest): boolean {
    if (!this.closed) return false;
    const c = Math.floor((x - this.ox) / this.cell);
    const r = Math.floor((z - this.oz) / this.cell);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return pointInPolygonXZ(x, z, this.x, this.z, this.n);
    const b = r * this.cols + c;
    if (this.ring[b] >= 2 && this.inside) return this.inside[b] === 1;
    if (this.nearest(x, z, this.cell * 3, scratch)) return scratch.side > 0;
    return pointInPolygonXZ(x, z, this.x, this.z, this.n);
  }

  /** Signed distance for closed polygons: positive inside. Clamped to ±maxR. */
  signed(x: number, z: number, maxR: number, scratch: Nearest): number {
    if (this.nearest(x, z, maxR, scratch)) return scratch.side > 0 ? scratch.d : -scratch.d;
    return this.contains(x, z, scratch) ? maxR : -maxR;
  }

  private segDist2(s: number, x: number, z: number): number {
    const a = s;
    const b = (s + 1) % this.n;
    const ax = this.x[a], az = this.z[a];
    const ex = this.x[b] - ax, ez = this.z[b] - az;
    const len2 = ex * ex + ez * ez;
    let t = len2 > 0 ? ((x - ax) * ex + (z - az) * ez) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = x - (ax + ex * t);
    const dz = z - (az + ez * t);
    return dx * dx + dz * dz;
  }

  private finish(s: number, x: number, z: number, out: Nearest): boolean {
    const a = s;
    const b = (s + 1) % this.n;
    const ax = this.x[a], az = this.z[a];
    const ex = this.x[b] - ax, ez = this.z[b] - az;
    const len2 = ex * ex + ez * ez;
    let t = len2 > 0 ? ((x - ax) * ex + (z - az) * ez) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + ex * t;
    const pz = az + ez * t;
    out.i = s;
    out.t = t;
    out.x = px;
    out.z = pz;
    out.d = Math.hypot(x - px, z - pz);
    let side = ex * (z - az) - ez * (x - ax);
    if (this.closed && (t === 0 || t === 1)) {
      // At a vertex, use both edges: convex corners need both, reflex corners need either.
      const v = t === 0 ? a : b;
      const pv = (v - 1 + this.n) % this.n;
      const nv = (v + 1) % this.n;
      const e1x = this.x[v] - this.x[pv], e1z = this.z[v] - this.z[pv];
      const e2x = this.x[nv] - this.x[v], e2z = this.z[nv] - this.z[v];
      const s1 = e1x * (z - this.z[pv]) - e1z * (x - this.x[pv]);
      const s2 = e2x * (z - this.z[v]) - e2z * (x - this.x[v]);
      const convex = e1x * e2z - e1z * e2x > 0;
      side = convex ? (s1 > 0 && s2 > 0 ? 1 : -1) : s1 > 0 || s2 > 0 ? 1 : -1;
    }
    out.side = side;
    return true;
  }
}

export function newNearest(): Nearest {
  return { d: 0, i: 0, t: 0, x: 0, z: 0, side: 0 };
}

export function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const len2 = ex * ex + ez * ez;
  let t = len2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + ex * t), pz - (az + ez * t));
}

export function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  // Touching counts, so a line through a path vertex is caught; collinear overlap does not.
  if (d1 === 0 && d2 === 0) return false;
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

/** Smooth saturation: slope 1 at zero, levels off at ±lim. */
export function softClamp(v: number, lim: number): number {
  return v / (1 + Math.abs(v) / lim);
}

/* ───────────────────────────── Lattice ───────────────────────────── */

export interface Lattice {
  /** Bicubic (Catmull-Rom) read; exact at lattice nodes. */
  sample(x: number, z: number): number;
}

/**
 * Sample a smooth field every `step` meters over a box (with a two-node apron) and read it back
 * with bicubic interpolation. Much cheaper than evaluating costly noise at every raster node.
 */
export function makeLattice(box: { minX: number; maxX: number; minZ: number; maxZ: number }, step: number, fn: (x: number, z: number) => number): Lattice {
  const it = makeLatticeSteps(box, step, fn, () => false);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** makeLattice in pieces: it pauses between rows once `due()` says the caller's time is up. */
export function* makeLatticeSteps(
  box: { minX: number; maxX: number; minZ: number; maxZ: number }, step: number, fn: (x: number, z: number) => number, due: () => boolean,
): Generator<void, Lattice> {
  const ox = box.minX - 2 * step;
  const oz = box.minZ - 2 * step;
  const cols = Math.ceil((box.maxX - box.minX) / step) + 5;
  const rows = Math.ceil((box.maxZ - box.minZ) / step) + 5;
  const v = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    if (due()) yield;
    for (let c = 0; c < cols; c++) v[r * cols + c] = fn(ox + c * step, oz + r * step);
  }
  const w = [0, 0, 0, 0];
  const weights = (t: number, out: number[]) => {
    const t2 = t * t;
    const t3 = t2 * t;
    out[0] = -0.5 * t3 + t2 - 0.5 * t;
    out[1] = 1.5 * t3 - 2.5 * t2 + 1;
    out[2] = -1.5 * t3 + 2 * t2 + 0.5 * t;
    out[3] = 0.5 * t3 - 0.5 * t2;
  };
  const wz = [0, 0, 0, 0];
  return {
    sample(x, z) {
      const fx = (x - ox) / step;
      const fz = (z - oz) / step;
      let c = Math.floor(fx);
      let r = Math.floor(fz);
      if (c < 1 || r < 1 || c > cols - 3 || r > rows - 3) return fn(x, z);
      const tx = fx - c;
      const tz = fz - r;
      if (tx === 0 && tz === 0) return v[r * cols + c];
      weights(tx, w);
      weights(tz, wz);
      let sum = 0;
      for (let j = 0; j < 4; j++) {
        const row = (r - 1 + j) * cols + c - 1;
        sum += wz[j] * (w[0] * v[row] + w[1] * v[row + 1] + w[2] * v[row + 2] + w[3] * v[row + 3]);
      }
      return sum;
    },
  };
}
