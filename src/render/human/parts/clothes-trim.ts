/**
 * Garment trims built on a finished shell: a collar raised from the neckline loop (stand, fold,
 * fall, and points), buttons seated on the placket, a hoodie's pouch cut from the front panel and
 * lifted off it, drawcords hanging from the hood, and a hood lying folded on the back. Each trim
 * takes its weights from the shell it sits on, so it moves with the garment.
 */
import { PANEL } from './clothes-material';
import { addVertex, blendWeights, boundaryLoops, clip, computeNormals, emptySurf, surfCount, type Surf } from './clothes-mesh';
import { C, K, locate, rims, type SurfPoint } from './clothes-shell';

type V3 = [number, number, number];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/* ───────────────────────────── Loops ───────────────────────────── */

export interface LoopSample {
  p: V3;
  /** Shell normal (out of the body), and the direction away from the cloth along the surface. */
  n: V3;
  o: V3;
  bones: number[];
  wts: number[];
  /** Arc length from the loop's start. */
  arc: number;
}

/**
 * A boundary loop resampled evenly, starting at its most forward point near the midline and
 * running toward +x first.
 */
export function sampleLoop(s: Surf, loop: number[], count: number, upright = 0): { pts: LoopSample[]; length: number } {
  const P = s.pos, N = s.nrm;
  // Start at the front center: smallest z among points near x = 0.
  let start = 0, best = Infinity;
  for (let j = 0; j < loop.length; j++) {
    const i = loop[j];
    const score = P[i * 3 + 2] + 4 * Math.abs(P[i * 3]);
    if (score < best) {
      best = score;
      start = j;
    }
  }
  let order = [...loop.slice(start), ...loop.slice(0, start)];
  const second = order[1];
  if (P[second * 3] < P[order[0] * 3]) order = [order[0], ...order.slice(1).reverse()];
  const m = order.length;
  const cum = [0];
  for (let j = 1; j <= m; j++) {
    const a = order[j - 1], b = order[j % m];
    cum.push(cum[j - 1] + Math.hypot(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]));
  }
  const length = cum[m];
  const pts: LoopSample[] = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / count) * length;
    while (j < m - 1 && cum[j + 1] < target) j++;
    const a = order[j], b = order[(j + 1) % m];
    const t = (target - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
    const p: V3 = [0, 0, 0], n: V3 = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      p[c] = P[a * 3 + c] + (P[b * 3 + c] - P[a * 3 + c]) * t;
      n[c] = N[a * 3 + c] + (N[b * 3 + c] - N[a * 3 + c]) * t;
    }
    const ln = Math.hypot(n[0], n[1], n[2]) || 1;
    n[0] /= ln; n[1] /= ln; n[2] /= ln;
    const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
    blendWeights([{ b: s.bones, w: s.wts, o: a * 4, f: 1 - t }, { b: s.bones, w: s.wts, o: b * 4, f: t }], bb, ww);
    pts.push({ p, n, o: [0, 0, 0], bones: bb, wts: ww, arc: target });
  }
  // Away from the cloth: perpendicular to the loop within the surface, on the side away from the shell.
  for (let k = 0; k < count; k++) {
    const a = pts[(k + count - 1) % count].p, b = pts[(k + 1) % count].p, n = pts[k].n;
    const T = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let o = [T[1] * n[2] - T[2] * n[1], T[2] * n[0] - T[0] * n[2], T[0] * n[1] - T[1] * n[0]];
    const lo = Math.hypot(o[0], o[1], o[2]) || 1;
    o = o.map((x) => x / lo);
    pts[k].o = [o[0], o[1], o[2]];
  }
  // A neckline's outside points up the neck; flip if the winding said otherwise.
  const up = pts.reduce((acc, q) => acc + q.o[1], 0);
  if (up < 0) for (const q of pts) q.o = [-q.o[0], -q.o[1], -q.o[2]];
  // The neck rises nearly straight even where the shoulders slope away from it.
  if (upright > 0) {
    for (const q of pts) {
      const o = [q.o[0] * (1 - upright), q.o[1] * (1 - upright) + upright, q.o[2] * (1 - upright)];
      const l = Math.hypot(o[0], o[1], o[2]) || 1;
      q.o = [o[0] / l, o[1] / l, o[2] / l];
    }
  }
  return { pts, length };
}

/* ───────────────────────────── Collars ───────────────────────────── */

export interface CollarOptions {
  /** Arc range of the loop the collar covers, as fractions (0 = front center, running round). */
  from: number;
  to: number;
  stand: number;
  /** Fall: how far the folded leaf reaches below the base, and how far it stands off. */
  fall: number;
  spread: number;
  /** Extra length and spread at the two ends (collar points). */
  point: number;
  pointSpread: number;
  /** Lean of the stand into the neck, meters at its top. */
  hug: number;
  headBone: number;
  rows: number;
}

/**
 * A collar from a neckline loop: up the neck as a stand, folded over, and down outside it as the
 * fall, with longer, splayed points at its ends. One sheet, drawn from both sides.
 */
export function buildCollar(s: Surf, loop: number[], o: CollarOptions): Surf {
  const N = 72;
  const { pts, length } = sampleLoop(s, loop, N, 0.6);
  const out = emptySurf(K);
  const cols = Math.max(8, Math.round(N * (o.to - o.from)));
  const grid: number[][] = [];
  const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  for (let i = 0; i <= cols; i++) {
    const f = o.from + (o.to - o.from) * (i / cols);
    const arcT = ((f % 1) + 1) % 1;
    const x = arcT * N;
    const k0 = Math.floor(x) % N, k1 = (k0 + 1) % N, w = x - Math.floor(x);
    const a = pts[k0], b = pts[k1];
    const lerp = (u: V3, v: V3): V3 => [u[0] + (v[0] - u[0]) * w, u[1] + (v[1] - u[1]) * w, u[2] + (v[2] - u[2]) * w];
    const p = lerp(a.p, b.p), n = lerp(a.n, b.n), up = lerp(a.o, b.o);
    const end = Math.max(0, 1 - Math.min(i, cols - i) / (cols * 0.22));
    const pointK = end * end;
    const col: number[] = [];
    for (let r = 0; r <= o.rows; r++) {
      const t = r / o.rows;
      const rise = t < 0.42 ? t / 0.42 : 1;
      const fold = t < 0.42 ? 0 : (t - 0.42) / 0.58;
      const stand = o.stand * (1 - 0.35 * pointK);
      const along = stand * rise - (stand + o.fall + o.point * pointK) * fold * fold;
      const off = -o.hug * rise * (1 - fold) + (0.0035 + o.spread * fold + o.pointSpread * pointK * fold) * Math.sin(Math.min(1, fold * 1.6) * Math.PI / 2);
      const pp = [p[0] + up[0] * along + n[0] * off, p[1] + up[1] * along + n[1] * off, p[2] + up[2] * along + n[2] * off];
      const hb = 0.3 * rise * (1 - 0.5 * fold);
      blendWeights([{ b: a.bones, w: a.wts, o: 0, f: (1 - w) * (1 - hb) }, { b: b.bones, w: b.wts, o: 0, f: w * (1 - hb) }, { b: [o.headBone, 0, 0, 0], w: [1, 0, 0, 0], o: 0, f: hb }], bb, ww);
      const ch = new Array(K).fill(0.5);
      ch[C.arm] = 0; ch[C.leg] = 0; ch[C.head] = 0;
      ch[C.u] = f * length;
      ch[C.v] = t * (o.stand * 2 + o.fall);
      ch[C.e0] = (1 - t) * (o.stand * 2 + o.fall);
      ch[C.panel] = PANEL.trim;
      ch[C.loose] = 0;
      col.push(addVertex(out, pp, n, bb, ww, ch));
    }
    grid.push(col);
  }
  for (let i = 0; i < cols; i++) {
    for (let r = 0; r < o.rows; r++) {
      const a = grid[i][r], b = grid[i + 1][r], c = grid[i + 1][r + 1], d = grid[i][r + 1];
      out.index.push(a, b, c, a, c, d);
    }
  }
  computeNormals(out);
  const edge = rims(out, boundaryLoops(out), 0.0022);
  return appendSurf(out, edge);
}

export function appendSurf(a: Surf, b: Surf): Surf {
  const off = surfCount(a);
  for (const x of b.pos) a.pos.push(x);
  for (const x of b.nrm) a.nrm.push(x);
  for (const x of b.bones) a.bones.push(x);
  for (const x of b.wts) a.wts.push(x);
  for (const x of b.ch) a.ch.push(x);
  for (const i of b.index) a.index.push(i + off);
  return a;
}

/* ───────────────────────────── Rolls ───────────────────────────── */

/**
 * A soft roll of cloth lying along part of a loop (a hood's gathered opening around the neck):
 * a tube resting on the shell, radius by position along the range.
 */
export function buildRoll(s: Surf, loop: number[], from: number, to: number, radius: (t: number) => number): Surf {
  const N = 72;
  const { pts, length } = sampleLoop(s, loop, N, 0.25);
  const out = emptySurf(K);
  const cols = Math.max(8, Math.round(N * (to - from)));
  const seg = 10;
  const bb = [0, 0, 0, 0], ww = [0, 0, 0, 0];
  const rings: number[][] = [];
  for (let i = 0; i <= cols; i++) {
    const t = i / cols;
    const x = (((from + (to - from) * t) % 1) + 1) % 1 * N;
    const k0 = Math.floor(x) % N, k1 = (k0 + 1) % N, w = x - Math.floor(x);
    const a = pts[k0], b = pts[k1];
    const lerp = (u: V3, v: V3): V3 => [u[0] + (v[0] - u[0]) * w, u[1] + (v[1] - u[1]) * w, u[2] + (v[2] - u[2]) * w];
    const p = lerp(a.p, b.p), n = lerp(a.n, b.n), up = lerp(a.o, b.o);
    const r = radius(t);
    blendWeights([{ b: a.bones, w: a.wts, o: 0, f: 1 - w }, { b: b.bones, w: b.wts, o: 0, f: w }], bb, ww);
    const ch = new Array(K).fill(0.5);
    ch[C.panel] = PANEL.trim;
    ch[C.u] = (from + (to - from) * t) * length;
    const ring: number[] = [];
    for (let j = 0; j < seg; j++) {
      const ang = (j / seg) * Math.PI * 2;
      // Flattened against the shoulders: wider along the surface than it stands off it.
      const dn = Math.cos(ang), du = Math.sin(ang);
      const nn: V3 = [n[0] * dn + up[0] * du, n[1] * dn + up[1] * du, n[2] * dn + up[2] * du];
      const pp: V3 = [
        p[0] + n[0] * (r * 0.7 * (1 + dn)) + up[0] * (r * 1.25 * du - r * 0.35),
        p[1] + n[1] * (r * 0.7 * (1 + dn)) + up[1] * (r * 1.25 * du - r * 0.35),
        p[2] + n[2] * (r * 0.7 * (1 + dn)) + up[2] * (r * 1.25 * du - r * 0.35),
      ];
      ch[C.v] = ang * r;
      ch[C.e0] = 0.5;
      ring.push(addVertex(out, pp, nn, bb, ww, ch));
    }
    rings.push(ring);
  }
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      const a = rings[i][j], b = rings[i + 1][j], c = rings[i + 1][j1], d = rings[i][j1];
      out.index.push(a, d, c, a, c, b);
    }
  }
  // Close the ends by pinching them shut.
  for (const [i, flip] of [[0, true], [cols, false]] as const) {
    const ring = rings[i];
    const cx = [0, 0, 0];
    for (const v of ring) for (let c = 0; c < 3; c++) cx[c] += out.pos[v * 3 + c] / ring.length;
    const center = addVertex(out, cx, [0, 1, 0], out.bones.slice(ring[0] * 4, ring[0] * 4 + 4), out.wts.slice(ring[0] * 4, ring[0] * 4 + 4), out.ch.slice(ring[0] * K, ring[0] * K + K));
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      if (flip) out.index.push(center, ring[j1], ring[j]);
      else out.index.push(center, ring[j], ring[j1]);
    }
  }
  computeNormals(out);
  return out;
}

/* ───────────────────────────── Buttons ───────────────────────────── */

/** A small domed button seated on a shell point. Plain arrays for a skinned geometry. */
export function buildButtons(points: SurfPoint[], radius: number, thick: number): Surf {
  const out = emptySurf(K);
  const seg = 12;
  for (const q of points) {
    const n = q.nrm;
    // Any tangent frame will do for a round button.
    const ref: V3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let t1: V3 = [n[1] * ref[2] - n[2] * ref[1], n[2] * ref[0] - n[0] * ref[2], n[0] * ref[1] - n[1] * ref[0]];
    const l = Math.hypot(t1[0], t1[1], t1[2]);
    t1 = [t1[0] / l, t1[1] / l, t1[2] / l];
    const t2: V3 = [n[1] * t1[2] - n[2] * t1[1], n[2] * t1[0] - n[0] * t1[2], n[0] * t1[1] - n[1] * t1[0]];
    const ch = new Array(K).fill(0.5);
    ch[C.panel] = PANEL.trim;
    const at = (r: number, a: number, h: number): V3 => [
      q.pos[0] + (t1[0] * Math.cos(a) + t2[0] * Math.sin(a)) * r + n[0] * h,
      q.pos[1] + (t1[1] * Math.cos(a) + t2[1] * Math.sin(a)) * r + n[1] * h,
      q.pos[2] + (t1[2] * Math.cos(a) + t2[2] * Math.sin(a)) * r + n[2] * h,
    ];
    const center = addVertex(out, at(0, 0, thick * 1.15), n, q.bones, q.wts, ch);
    const top: number[] = [], bot: number[] = [];
    for (let k = 0; k < seg; k++) {
      const a = (k / seg) * Math.PI * 2;
      const rim: V3 = [t1[0] * Math.cos(a) + t2[0] * Math.sin(a), t1[1] * Math.cos(a) + t2[1] * Math.sin(a), t1[2] * Math.cos(a) + t2[2] * Math.sin(a)];
      const tn: V3 = [n[0] * 0.6 + rim[0] * 0.8, n[1] * 0.6 + rim[1] * 0.8, n[2] * 0.6 + rim[2] * 0.8];
      top.push(addVertex(out, at(radius, a, thick), tn, q.bones, q.wts, ch));
      bot.push(addVertex(out, at(radius * 1.02, a, -0.0005), rim, q.bones, q.wts, ch));
    }
    for (let k = 0; k < seg; k++) {
      const k1 = (k + 1) % seg;
      out.index.push(center, top[k], top[k1]);
      out.index.push(top[k], bot[k], bot[k1], top[k], bot[k1], top[k1]);
    }
  }
  return out;
}

/* ───────────────────────────── Cut-out patches ───────────────────────────── */

/**
 * A patch of a panel inside field f (from the panel's cloth coordinates and channels), lifted off it
 * by lift(distance inside the border, v) along the panel's normals, with a rolled border. Its e0
 * channel holds the distance to its border, for stitching.
 */
export function liftPatch(panel: Surf, f: (u: number, v: number) => number, lift: (inside: number, v: number) => number, rimThick: number): Surf {
  const n = surfCount(panel);
  const vals = new Float32Array(n);
  for (let i = 0; i < n; i++) vals[i] = f(panel.ch[i * K + C.u], panel.ch[i * K + C.v]);
  const s = clip(panel, vals);
  for (let i = 0; i < surfCount(s); i++) {
    const u = s.ch[i * K + C.u], v = s.ch[i * K + C.v];
    const d = Math.max(0, f(u, v));
    const h = lift(d, v);
    for (let c = 0; c < 3; c++) s.pos[i * 3 + c] += s.nrm[i * 3 + c] * h;
    s.ch[i * K + C.e0] = d;
    s.ch[i * K + C.e1] = 0.5;
    s.ch[i * K + C.e2] = 0.5;
    s.ch[i * K + C.e3] = 0.5;
    s.ch[i * K + C.panel] = PANEL.trim;
  }
  computeNormals(s);
  const r = rims(s, boundaryLoops(s), rimThick);
  return appendSurf(s, r);
}

/* ───────────────────────────── Cords ───────────────────────────── */

/** Round cords that hang down a panel's surface from (u, v0) to (u, v1), with tipped ends. */
export function buildCords(panel: Surf, us: number[], v0: number, v1: number, radius: number): Surf {
  const out = emptySurf(K);
  const seg = 7, steps = 14;
  for (const u of us) {
    const path: SurfPoint[] = [];
    for (let k = 0; k <= steps; k++) {
      const v = v0 + (v1 - v0) * (k / steps);
      // Cords swing a little toward the center as they fall.
      const q = locate(panel, u * (1 - 0.15 * (k / steps)), v);
      if (q) path.push(q);
    }
    if (path.length < 3) continue;
    let prev: number[] | null = null;
    for (let k = 0; k < path.length; k++) {
      const q = path[k];
      const nxt = path[Math.min(path.length - 1, k + 1)].pos, prv = path[Math.max(0, k - 1)].pos;
      let tg: V3 = [nxt[0] - prv[0], nxt[1] - prv[1], nxt[2] - prv[2]];
      const lt = Math.hypot(tg[0], tg[1], tg[2]) || 1;
      tg = [tg[0] / lt, tg[1] / lt, tg[2] / lt];
      const n = q.nrm;
      const side: V3 = [tg[1] * n[2] - tg[2] * n[1], tg[2] * n[0] - tg[0] * n[2], tg[0] * n[1] - tg[1] * n[0]];
      const tip = k >= path.length - 2 ? 1.35 : 1;
      const ring: number[] = [];
      const ch = new Array(K).fill(0.5);
      ch[C.panel] = PANEL.trim;
      ch[C.v] = k * 0.015;
      ch[C.u] = 0;
      ch[C.e0] = k >= path.length - 2 ? 0 : 0.5;
      for (let j = 0; j < seg; j++) {
        const a = (j / seg) * Math.PI * 2;
        const d: V3 = [n[0] * Math.cos(a) + side[0] * Math.sin(a), n[1] * Math.cos(a) + side[1] * Math.sin(a), n[2] * Math.cos(a) + side[2] * Math.sin(a)];
        const r = radius * tip;
        const p: V3 = [q.pos[0] + n[0] * (r + 0.0015) + d[0] * r, q.pos[1] + n[1] * (r + 0.0015) + d[1] * r, q.pos[2] + n[2] * (r + 0.0015) + d[2] * r];
        ring.push(addVertex(out, p, d, q.bones, q.wts, ch));
      }
      if (prev) {
        for (let j = 0; j < seg; j++) {
          const j1 = (j + 1) % seg;
          out.index.push(prev[j], ring[j], ring[j1], prev[j], ring[j1], prev[j1]);
        }
      }
      prev = ring;
    }
    // Cap the end.
    if (prev) {
      const last = path[path.length - 1];
      const ch = new Array(K).fill(0.5);
      ch[C.panel] = PANEL.trim;
      ch[C.e0] = 0;
      const cap = addVertex(out, [last.pos[0] + last.nrm[0] * (radius * 1.35 + 0.0015), last.pos[1] - 0.004 + last.nrm[1] * radius, last.pos[2] + last.nrm[2] * (radius * 1.35 + 0.0015)], [0, -1, 0], last.bones, last.wts, ch);
      for (let j = 0; j < seg; j++) out.index.push(prev[j], cap, prev[(j + 1) % seg]);
    }
  }
  return out;
}

export { smooth };
