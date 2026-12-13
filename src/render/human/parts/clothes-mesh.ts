/**
 * Garment surfaces as small editable meshes in bind space. A vertex carries a position, a normal,
 * four rig bones and weights, and K free channels (garment fields, limb shares, cloth coordinates)
 * that every cut interpolates. Cuts follow the zero line of a per-vertex field through the
 * triangles (marching triangles), so a hem or a seam is a clean line wherever the body's own
 * triangles happen to fall.
 */
import type { PartContext } from './types';

export interface Surf {
  /** Free channels per vertex. */
  k: number;
  pos: number[];
  nrm: number[];
  bones: number[];
  wts: number[];
  ch: number[];
  index: number[];
}

export function surfCount(s: Surf): number {
  return s.pos.length / 3;
}

export function emptySurf(k: number): Surf {
  return { k, pos: [], nrm: [], bones: [], wts: [], ch: [], index: [] };
}

/** Append one vertex; returns its index. */
export function addVertex(s: Surf, p: ArrayLike<number>, n: ArrayLike<number>, b: ArrayLike<number>, w: ArrayLike<number>, ch: ArrayLike<number>): number {
  const i = s.pos.length / 3;
  s.pos.push(p[0], p[1], p[2]);
  s.nrm.push(n[0], n[1], n[2]);
  s.bones.push(b[0], b[1], b[2], b[3]);
  s.wts.push(w[0], w[1], w[2], w[3]);
  for (let c = 0; c < s.k; c++) s.ch.push(ch[c] ?? 0);
  return i;
}

const _accB = new Int32Array(16), _accW = new Float64Array(16);
const _b = [0, 0, 0, 0], _w = [0, 0, 0, 0];

/** Blend weight sets: sum of f[j] times set j, the four largest kept and normalized. Writes _b/_w. */
export function blendWeights(sets: { b: ArrayLike<number>; w: ArrayLike<number>; o: number; f: number }[], outB = _b, outW = _w): void {
  // A handful of influences at most: a flat list beats a map here, and this runs per cut vertex.
  let n = 0;
  for (const s of sets) {
    if (s.f <= 0) continue;
    for (let k = 0; k < 4; k++) {
      const x = s.w[s.o + k] * s.f;
      if (x <= 0) continue;
      const bone = s.b[s.o + k];
      let j = 0;
      while (j < n && _accB[j] !== bone) j++;
      if (j === n) {
        if (n === 16) continue;
        _accB[n] = bone;
        _accW[n] = 0;
        n++;
      }
      _accW[j] += x;
    }
  }
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    let best = -1;
    for (let j = 0; j < n; j++) if (_accW[j] > 0 && (best < 0 || _accW[j] > _accW[best])) best = j;
    if (best < 0) {
      outB[k] = 0;
      outW[k] = 0;
      continue;
    }
    outB[k] = _accB[best];
    outW[k] = _accW[best];
    sum += _accW[best];
    _accW[best] = -1;
  }
  for (let k = 0; k < 4; k++) outW[k] = sum > 0 ? outW[k] / sum : 0;
}

/** A vertex lerped between a and b of `s`, appended to `out`. */
function lerpVertex(s: Surf, a: number, b: number, t: number, out: Surf): number {
  const p = [0, 0, 0], n = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    p[c] = s.pos[a * 3 + c] + (s.pos[b * 3 + c] - s.pos[a * 3 + c]) * t;
    n[c] = s.nrm[a * 3 + c] + (s.nrm[b * 3 + c] - s.nrm[a * 3 + c]) * t;
  }
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  n[0] /= l; n[1] /= l; n[2] /= l;
  blendWeights([{ b: s.bones, w: s.wts, o: a * 4, f: 1 - t }, { b: s.bones, w: s.wts, o: b * 4, f: t }]);
  const ch: number[] = [];
  for (let c = 0; c < s.k; c++) ch.push(s.ch[a * s.k + c] + (s.ch[b * s.k + c] - s.ch[a * s.k + c]) * t);
  return addVertex(out, p, n, _b, _w, ch);
}

function copyVertex(s: Surf, a: number, out: Surf): number {
  const i = out.pos.length / 3;
  out.pos.push(s.pos[a * 3], s.pos[a * 3 + 1], s.pos[a * 3 + 2]);
  out.nrm.push(s.nrm[a * 3], s.nrm[a * 3 + 1], s.nrm[a * 3 + 2]);
  out.bones.push(s.bones[a * 4], s.bones[a * 4 + 1], s.bones[a * 4 + 2], s.bones[a * 4 + 3]);
  out.wts.push(s.wts[a * 4], s.wts[a * 4 + 1], s.wts[a * 4 + 2], s.wts[a * 4 + 3]);
  for (let c = 0; c < s.k; c++) out.ch.push(s.ch[a * s.k + c]);
  return i;
}

/**
 * The welded body surface over morph vertices: every body triangle for which `use(a, b, c)` holds,
 * with the body's bind positions, normals, and weights, and channels from `channels(v, out)`.
 */
export function surfFromBody(ctx: PartContext, k: number, use: (a: number, b: number, c: number) => boolean, channels: (v: number, out: number[]) => void, posOverride?: Float32Array, normalOverride?: Float32Array): Surf {
  const { index, rIdx, bones, weights, nBody } = ctx.body;
  const pos = posOverride ?? ctx.body.pos;
  const normal = normalOverride ?? ctx.body.normal;
  const s = emptySurf(k);
  const map = new Map<number, number>();
  const ch: number[] = new Array(k).fill(0);
  const vert = (v: number) => {
    let i = map.get(v);
    if (i === undefined) {
      ch.fill(0);
      channels(v, ch);
      i = addVertex(s, [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], [normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]],
        [bones[v * 4], bones[v * 4 + 1], bones[v * 4 + 2], bones[v * 4 + 3]], [weights[v * 4], weights[v * 4 + 1], weights[v * 4 + 2], weights[v * 4 + 3]], ch);
      map.set(v, i);
    }
    return i;
  };
  for (let t = 0; t < ctx.body.triangles; t++) {
    const a = rIdx[index[t * 3]], b = rIdx[index[t * 3 + 1]], c = rIdx[index[t * 3 + 2]];
    if (a >= nBody || b >= nBody || c >= nBody || a === b || b === c || a === c) continue;
    if (!use(a, b, c)) continue;
    s.index.push(vert(a), vert(b), vert(c));
  }
  return s;
}

/**
 * Keep the part of `s` where f >= 0, cutting triangles along f = 0. Edge vertices are shared
 * between neighbouring triangles, so the result stays welded.
 */
export function clip(s: Surf, f: ArrayLike<number>): Surf {
  const out = emptySurf(s.k);
  const n = surfCount(s);
  const keep = new Int32Array(n).fill(-1);
  const edge = new Map<number, number>();
  const vin = (v: number) => {
    if (keep[v] < 0) keep[v] = copyVertex(s, v, out);
    return keep[v];
  };
  const cut = (a: number, b: number) => {
    const key = a < b ? a * n + b : b * n + a;
    let i = edge.get(key);
    if (i === undefined) {
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const t = f[lo] / (f[lo] - f[hi]);
      i = lerpVertex(s, lo, hi, Math.max(0, Math.min(1, t)), out);
      edge.set(key, i);
    }
    return i;
  };
  const I = s.index;
  const v = [0, 0, 0];
  const inside = [false, false, false];
  for (let t = 0; t < I.length; t += 3) {
    v[0] = I[t]; v[1] = I[t + 1]; v[2] = I[t + 2];
    let nIn = 0;
    for (let k = 0; k < 3; k++) {
      inside[k] = f[v[k]] >= 0;
      if (inside[k]) nIn++;
    }
    if (nIn === 0) continue;
    if (nIn === 3) {
      out.index.push(vin(v[0]), vin(v[1]), vin(v[2]));
      continue;
    }
    // Rotate so the odd vertex is first, keeping the winding.
    let r = 0;
    for (let k = 0; k < 3; k++) {
      const odd = nIn === 1 ? inside[k] : !inside[k];
      if (odd) r = k;
    }
    const a = v[r], b = v[(r + 1) % 3], c = v[(r + 2) % 3];
    if (nIn === 1) {
      out.index.push(vin(a), cut(a, b), cut(a, c));
    } else {
      const ab = cut(a, b), ac = cut(a, c);
      out.index.push(ab, vin(b), vin(c), ab, vin(c), ac);
    }
  }
  return dropDegenerate(out);
}

/**
 * Each triangle split into four at its edges' midpoints (shared edges share them), channels and
 * weights interpolated. For trims shaped by a field finer than the body's triangles.
 */
export function subdivide(s: Surf): Surf {
  const out = emptySurf(s.k);
  const n = surfCount(s);
  for (let v = 0; v < n; v++) copyVertex(s, v, out);
  const mid = new Map<number, number>();
  const at = (a: number, b: number) => {
    const key = a < b ? a * n + b : b * n + a;
    let i = mid.get(key);
    if (i === undefined) {
      i = lerpVertex(s, a, b, 0.5, out);
      mid.set(key, i);
    }
    return i;
  };
  const I = s.index;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const ab = at(a, b), bc = at(b, c), ca = at(c, a);
    out.index.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  return out;
}

/** Remove zero-area triangles left where a cut passes through a vertex. */
function dropDegenerate(s: Surf): Surf {
  const I = s.index, P = s.pos;
  const out: number[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    if (a === b || b === c || a === c) continue;
    const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
    const e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    if (cx * cx + cy * cy + cz * cz < 1e-14) continue;
    out.push(a, b, c);
  }
  s.index = out;
  return s;
}

/** Area-weighted smooth normals from the triangles (welded vertices share them). */
export function computeNormals(s: Surf): void {
  const n = surfCount(s);
  const N = new Float64Array(n * 3);
  const I = s.index, P = s.pos;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const e1x = P[b * 3] - P[a * 3], e1y = P[b * 3 + 1] - P[a * 3 + 1], e1z = P[b * 3 + 2] - P[a * 3 + 2];
    const e2x = P[c * 3] - P[a * 3], e2y = P[c * 3 + 1] - P[a * 3 + 1], e2z = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      N[v * 3] += nx; N[v * 3 + 1] += ny; N[v * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < n; v++) {
    const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]);
    if (l < 1e-12) continue;
    s.nrm[v * 3] = N[v * 3] / l;
    s.nrm[v * 3 + 1] = N[v * 3 + 1] / l;
    s.nrm[v * 3 + 2] = N[v * 3 + 2] / l;
  }
}

/** Vertex neighbours over the triangles. */
export function adjacency(s: Surf): number[][] {
  const adj: Set<number>[] = Array.from({ length: surfCount(s) }, () => new Set<number>());
  const I = s.index;
  for (let t = 0; t < I.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = I[t + k], b = I[t + (k + 1) % 3];
      adj[a].add(b);
      adj[b].add(a);
    }
  }
  return adj.map((x) => [...x]);
}

/** Open edges chained into loops, each in the winding of its triangles (interior on the left). */
export function boundaryLoops(s: Surf): number[][] {
  const n = surfCount(s);
  const I = s.index;
  const directed = new Set<number>();
  for (let t = 0; t < I.length; t += 3) {
    for (let k = 0; k < 3; k++) directed.add(I[t + k] * n + I[t + (k + 1) % 3]);
  }
  const next = new Map<number, number>();
  for (const e of directed) {
    const a = Math.floor(e / n), b = e % n;
    if (!directed.has(b * n + a)) next.set(a, b);
  }
  const loops: number[][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    let v = start;
    while (!seen.has(v)) {
      seen.add(v);
      loop.push(v);
      const nx = next.get(v);
      if (nx === undefined) break;
      v = nx;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Append `b` to `a` (same channel count). */
export function append(a: Surf, b: Surf): Surf {
  const off = surfCount(a);
  a.pos.push(...b.pos);
  a.nrm.push(...b.nrm);
  a.bones.push(...b.bones);
  a.wts.push(...b.wts);
  a.ch.push(...b.ch);
  for (const i of b.index) a.index.push(i + off);
  return a;
}
