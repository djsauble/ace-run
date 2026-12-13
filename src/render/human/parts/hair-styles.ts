/**
 * Which fitted hair each HairStyle uses, and how it is adapted (hair.ts builds them).
 *
 * Positions are edited in canonical head space (head.ts) where a style needs it, so one recipe fits
 * every skull: the bun replaces the ponytail's tail (z past the skull's back, below the tie) with a
 * coil, box braids are tubes laid along the scalp from parted roots and then let fall, a medium cut
 * is the long hair with everything below the ears taken up.
 */
import * as THREE from 'three';
import { createRng, hashSeed } from '../../../core/rng';
import type { HairStyle } from '../../../core/types';
import type { PartContext } from './types';

export interface HairArrays {
  pos: Float32Array;
  root: Float32Array;
  /** The strand's axis point per vertex (tubes); absent: each vertex is its own. */
  axis?: Float32Array;
  uv: Float32Array;
  index: Uint16Array | Uint32Array;
  bones: Uint16Array;
  weights: Float32Array;
}

export interface HairRecipe {
  /** Proxy key in asset.fitted (its strand map colors the mesh). */
  key: string;
  /** Scale the mesh's offsets from the scalp (volume), 1 as made. */
  offsetScale?: number;
  /** How much of the strand map's shade to keep, 0..1. */
  contrast?: number;
  alphaCut?: number;
  /** Depth of the hair volume over which inner cards darken, meters. */
  depth?: number;
  /** Fine strand detail across the map (0: none). */
  detail?: number;
  /** Braid shading: chevrons per meter along the tube (0: none). */
  braid?: number;
  /** Lower hair follows the upper back by this much (long hair). */
  follow?: number;
  /** Fill aHair.y (hang 0..1) per vertex. */
  hang?(ctx: PartContext, a: HairArrays, out: Float32Array): void;
  /** The hang pivot in bind space. */
  pivot?(ctx: PartContext): THREE.Vector3;
  collide?: boolean;
  /** Clearance kept from the body when colliding, meters: room for the clothes over the skin. */
  margin?: number;
  /** Replace or edit the mesh. */
  edit?(ctx: PartContext, a: HairArrays): HairArrays | void;
  /** Raise (+) or lower the painted hairline at the forehead, meters. */
  hairline?: number;
  /**
   * Thin the sideburns out over their lowest this much (canonical meters), so they end in skin and
   * beard rather than in the strand map's cut wedge.
   */
  sideburnFade?: number;
  /** Paint parted rows on the scalp (cornrows under braids). */
  rows?: boolean;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The ponytail's tail, in canonical head space: behind the skull and below the tie. */
const isTail = (q: THREE.Vector3) => (q.z > 0.118 && q.y < 0.035) || q.y < -0.13 || (q.z > 0.085 && q.y < -0.05 && Math.abs(q.x) < 0.05);
const TIE = new THREE.Vector3(0, 0.035, 0.128);

function canon(ctx: PartContext, a: HairArrays): Float32Array {
  const n = a.pos.length / 3;
  const out = new Float32Array(n * 3);
  const q = new THREE.Vector3();
  for (let v = 0; v < n; v++) {
    ctx.head.frame.toCanonical(q.set(a.pos[v * 3], a.pos[v * 3 + 1], a.pos[v * 3 + 2]), q);
    out[v * 3] = q.x; out[v * 3 + 1] = q.y; out[v * 3 + 2] = q.z;
  }
  return out;
}

const ponytailHang = (ctx: PartContext, a: HairArrays, out: Float32Array) => {
  const c = canon(ctx, a);
  const q = new THREE.Vector3();
  for (let v = 0; v < out.length; v++) {
    q.set(c[v * 3], c[v * 3 + 1], c[v * 3 + 2]);
    if (isTail(q)) out[v] = 0.9 * smooth(0.04, -0.14, q.y);
  }
};

/**
 * Everything below the ears taken up toward them, so the lowest strand ends `depth` (canonical
 * meters) below the eye line: a long cut becomes a collar-length one, tips and all.
 */
function takeUp(depth: number) {
  return (ctx: PartContext, a: HairArrays) => {
    const f = ctx.head.frame;
    const y0 = f.toBind(0, -0.03, 0).y;
    // A soft limit: hair near the ears keeps its length and texture, the rest gathers above the
    // limit, so the tips end in a dense fringe instead of a squashed band.
    const D = (depth - 0.03) * f.scale3.y;
    for (let v = 0; v < a.pos.length / 3; v++) {
      const y = a.pos[v * 3 + 1];
      if (y >= y0) continue;
      const t = y0 - y;
      a.pos[v * 3 + 1] = y0 - D * Math.tanh(t / D);
      // Pull in toward the head's axis a little as it shortens, as a cut would fall.
      const pull = 1 - 0.08 * smooth(0, 0.3, t);
      a.pos[v * 3] = f.origin.x + (a.pos[v * 3] - f.origin.x) * pull;
      a.pos[v * 3 + 2] = f.origin.z + (a.pos[v * 3 + 2] - f.origin.z) * pull;
    }
  };
}

export const HAIR_STYLES: Record<Exclude<HairStyle, 'bald'>, (fem: boolean) => HairRecipe | null> = {
  buzz: () => null,
  short: () => ({ key: 'hair/short02', depth: 0.01, sideburnFade: 0.06 }),
  medium: (fem) => (fem ? { key: 'hair/bob02', depth: 0.014 } : { key: 'hair/long01', edit: takeUp(0.19), depth: 0.014, detail: 500 }),
  long: () => ({
    key: 'hair/long01', follow: 0.85, collide: true, margin: 0.008, depth: 0.016, detail: 500,
    hang: (ctx, a, out) => {
      const c = canon(ctx, a);
      for (let v = 0; v < out.length; v++) out[v] = 0.5 * smooth(-0.06, -0.3, c[v * 3 + 1]);
    },
    pivot: (ctx) => ctx.head.frame.toBind(0, -0.07, 0.07),
  }),
  ponytail: () => ({ key: 'hair/ponytail01', collide: true, hang: ponytailHang, pivot: (ctx) => ctx.head.frame.toBind(TIE.x, TIE.y, TIE.z), depth: 0.01, detail: 700 }),
  bun: () => ({ key: 'hair/ponytail01', edit: bun, depth: 0.012, detail: 700 }),
  curly: () => ({ key: 'hair/afro01', offsetScale: 0.6, depth: 0.012, contrast: 0.8, detail: 0, hairline: -0.004 }),
  afro: () => ({ key: 'hair/afro01', offsetScale: 1.55, depth: 0.03, contrast: 0.8, detail: 0, hairline: -0.006 }),
  braids: () => ({
    key: 'hair/ponytail01', edit: boxBraids, braid: 150, detail: 0, contrast: 0, collide: true, rows: true,
    hang: braidHang, pivot: (ctx) => ctx.head.frame.toBind(0, -0.02, 0.08), depth: 0.008,
  }),
};

/* ───────────────────────────── Builders ───────────────────────────── */

/** Arrays to append to: positions, roots, UVs, triangles, with every vertex on one bone. */
class Builder {
  pos: number[] = [];
  root: number[] = [];
  axis: number[] = [];
  uv: number[] = [];
  index: number[] = [];
  get count() { return this.pos.length / 3; }
  vert(p: THREE.Vector3, r: THREE.Vector3, u: number, v: number, axis: THREE.Vector3 = p): number {
    this.pos.push(p.x, p.y, p.z);
    this.root.push(r.x, r.y, r.z);
    this.axis.push(axis.x, axis.y, axis.z);
    this.uv.push(u, v);
    return this.count - 1;
  }
}

/** Keep the triangles `keep` passes, append a builder's geometry (all on `bone`), drop unused vertices. */
function merge(a: HairArrays, keep: (i0: number, i1: number, i2: number) => boolean, b: Builder, bone: number): HairArrays {
  const n0 = a.pos.length / 3;
  const used = new Int32Array(n0).fill(-1);
  const tris: number[] = [];
  for (let i = 0; i < a.index.length; i += 3) {
    const i0 = a.index[i], i1 = a.index[i + 1], i2 = a.index[i + 2];
    if (keep(i0, i1, i2)) tris.push(i0, i1, i2);
  }
  let m = 0;
  for (const i of tris) if (used[i] < 0) used[i] = m++;
  const n = m + b.count;
  const out: HairArrays = {
    pos: new Float32Array(n * 3), root: new Float32Array(n * 3), axis: new Float32Array(n * 3), uv: new Float32Array(n * 2),
    index: n > 65535 ? new Uint32Array(tris.length + b.index.length) : new Uint16Array(tris.length + b.index.length),
    bones: new Uint16Array(n * 4), weights: new Float32Array(n * 4),
  };
  for (let v = 0; v < n0; v++) {
    const w = used[v];
    if (w < 0) continue;
    for (let c = 0; c < 3; c++) {
      out.pos[w * 3 + c] = a.pos[v * 3 + c];
      out.root[w * 3 + c] = a.root[v * 3 + c];
      out.axis![w * 3 + c] = (a.axis ?? a.pos)[v * 3 + c];
    }
    out.uv[w * 2] = a.uv[v * 2]; out.uv[w * 2 + 1] = a.uv[v * 2 + 1];
    for (let k = 0; k < 4; k++) { out.bones[w * 4 + k] = a.bones[v * 4 + k]; out.weights[w * 4 + k] = a.weights[v * 4 + k]; }
  }
  tris.forEach((i, k) => (out.index[k] = used[i]));
  for (let v = 0; v < b.count; v++) {
    const w = m + v;
    for (let c = 0; c < 3; c++) { out.pos[w * 3 + c] = b.pos[v * 3 + c]; out.root[w * 3 + c] = b.root[v * 3 + c]; out.axis![w * 3 + c] = b.axis[v * 3 + c]; }
    out.uv[w * 2] = b.uv[v * 2]; out.uv[w * 2 + 1] = b.uv[v * 2 + 1];
    out.bones[w * 4] = bone; out.weights[w * 4] = 1;
  }
  b.index.forEach((i, k) => (out.index[tris.length + k] = m + i));
  return out;
}

/**
 * A bun: the ponytail's cap without its tail, and in its place a coil of strand strips wound like
 * a ball of yarn, two layers deep, mapped onto one of the ponytail map's tail strips.
 */
function bun(ctx: PartContext, a: HairArrays): HairArrays {
  const c = canon(ctx, a);
  const q = new THREE.Vector3();
  const tail = new Uint8Array(c.length / 3);
  for (let v = 0; v < tail.length; v++) tail[v] = isTail(q.set(c[v * 3], c[v * 3 + 1], c[v * 3 + 2])) ? 1 : 0;
  const f = ctx.head.frame;
  const b = new Builder();
  const center = new THREE.Vector3(0, 0.05, 0.142);
  // Axis out of the head, tilted up a little; two directions across it.
  const ax = new THREE.Vector3(0, 0.35, 1).normalize();
  const e1 = new THREE.Vector3(1, 0, 0);
  const e2 = new THREE.Vector3().crossVectors(ax, e1).normalize();
  const R = [0.034, 0.032, 0.027]; // across, across, along the axis
  const turns = 5, seg = 26 * turns, width = 0.024;
  const U0 = 0.128, U1 = 0.168, V0 = 0.15, V1 = 0.4;
  const rootB = f.toBind(center.x, center.y, center.z);
  const P = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), S = new THREE.Vector3(), W = new THREE.Vector3();
  const at = (t: number, lift: number, out: THREE.Vector3) => {
    // Latitude climbs from the base to the top over the turns; longitude goes round each turn.
    const lat = -1.45 + 2.9 * t, lon = t * turns * Math.PI * 2;
    const cl = Math.cos(lat), sl = Math.sin(lat);
    out.copy(center)
      .addScaledVector(e1, Math.cos(lon) * cl * (R[0] + lift))
      .addScaledVector(e2, Math.sin(lon) * cl * (R[1] + lift))
      .addScaledVector(ax, sl * (R[2] + lift));
    return out;
  };
  for (const [layer, lift, phase] of [[0, 0, 0], [1, 0.004, 0.37]] as const) {
    const base = b.count;
    for (let i = 0; i <= seg; i++) {
      const t = Math.min(1, i / seg + (layer ? 0.5 / seg : 0));
      at(t, lift, P);
      at(Math.min(1, t + 0.002), lift, T).sub(P).normalize();
      N.copy(P).sub(center).normalize();
      S.crossVectors(N, T).normalize();
      for (let k = 0; k < 2; k++) {
        W.copy(P).addScaledVector(S, (k - 0.5) * width).addScaledVector(N, 0.002 * (k - 0.5));
        const along = (i / seg) * turns * 2 + phase;
        // Mirror the strip along its length, so it repeats without a seam.
        const m = along % 2 < 1 ? along % 1 : 1 - (along % 1);
        b.vert(f.toBind(W.x, W.y, W.z), rootB, U0 + (U1 - U0) * k, V0 + (V1 - V0) * m);
      }
      if (i > 0) {
        const o = base + (i - 1) * 2;
        b.index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      }
    }
  }
  return merge(a, (i0, i1, i2) => !(tail[i0] || tail[i1] || tail[i2]), b, ctx.boneIndex('head'));
}

/** Canonical scalp (the first renderer's: skull plus forehead), signed distance. */
function scalpD(x: number, y: number, z: number): number {
  const ell = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number) => {
    const ax = (x - cx) / rx, ay = (y - cy) / ry, az = (z - cz) / rz;
    const k0 = Math.hypot(ax, ay, az);
    const k1 = Math.hypot(ax / rx, ay / ry, az / rz) || 1;
    return (k0 * (k0 - 1)) / k1;
  };
  const a = ell(0, 0.026, 0.01, 0.075, 0.093, 0.097), b = ell(0, 0.042, -0.044, 0.062, 0.052, 0.05);
  const k = 0.03, h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Push a canonical point out to the scalp plus `lift`, along the scalp's gradient. */
function onScalp(p: THREE.Vector3, lift: number): THREE.Vector3 {
  for (let i = 0; i < 6; i++) {
    const d = scalpD(p.x, p.y, p.z) - lift;
    const e = 1e-4;
    const g = new THREE.Vector3(
      scalpD(p.x + e, p.y, p.z) - scalpD(p.x - e, p.y, p.z),
      scalpD(p.x, p.y + e, p.z) - scalpD(p.x, p.y - e, p.z),
      scalpD(p.x, p.y, p.z + e) - scalpD(p.x, p.y, p.z - e),
    ).normalize();
    p.addScaledVector(g, -d);
  }
  return p;
}

/**
 * Box braids: rows of roots parted from the hairline back, each braid laid along the scalp (falling
 * toward the back and sides) until it leaves the skull, then hanging. Tubes of six sides, UV u along
 * the braid in meters and v around it, shaded as braids by the material (HairRecipe.braid).
 */
function boxBraids(ctx: PartContext, a: HairArrays): HairArrays {
  const f = ctx.head.frame;
  const H = ctx.marks.H;
  const b = new Builder();
  // Rows run front to back; roots step from the hairline over the crown toward the occiput.
  const roots: [number, number][] = [];
  const rowsN = 9;
  for (let r = 0; r < rowsN; r++) {
    const ux = (r / (rowsN - 1) - 0.5) * 1.8;
    for (const beta of [-0.95, -0.45, 0.05, 0.55]) roots.push([ux, beta]);
  }
  const rad = 0.0042;
  const sides = 5;
  const len = 0.42 * (H / 1.7);
  const P = new THREE.Vector3(), D = new THREE.Vector3(), G = new THREE.Vector3();
  const pts: THREE.Vector3[] = [];
  const lying: boolean[] = [];
  const rng = createRng(hashSeed('human-braids', ctx.def.id));
  const rnd = () => rng.next();
  for (const [ux, beta] of roots) {
    const b0 = beta + (rnd() - 0.5) * 0.12;
    P.set(ux * 0.9, Math.cos(b0), Math.sin(b0)).normalize().multiplyScalar(0.09).add(new THREE.Vector3(0, 0.03, 0.012));
    onScalp(P, rad);
    const az = ux;
    pts.length = 0;
    lying.length = 0;
    pts.push(P.clone());
    lying.push(true);
    // Comb toward the back and down along the scalp, then fall once off the skull.
    let onHead = true;
    let traveled = 0;
    const step = 0.011;
    while (traveled < len && pts.length < 80) {
      if (onHead) {
        G.set(Math.sign(P.x) * 0.45 * Math.abs(az), -0.45, 0.9).normalize();
        const e = 1e-4;
        const n = new THREE.Vector3(
          scalpD(P.x + e, P.y, P.z) - scalpD(P.x - e, P.y, P.z),
          scalpD(P.x, P.y + e, P.z) - scalpD(P.x, P.y - e, P.z),
          scalpD(P.x, P.y, P.z + e) - scalpD(P.x, P.y, P.z - e),
        ).normalize();
        D.copy(G).addScaledVector(n, -G.dot(n));
        // The scalp turns under below the occiput; there the braid leaves it.
        if (n.y < -0.25 || P.y < -0.03) onHead = false;
        else {
          P.addScaledVector(D.normalize(), step);
          onScalp(P, rad);
        }
      }
      if (!onHead) {
        // Fall: mostly down, a little out from the head, splayed by azimuth.
        D.set(az * 0.1, -1, 0.12).normalize();
        P.addScaledVector(D, step * 1.6);
      }
      traveled += pts[pts.length - 1].distanceTo(P);
      pts.push(P.clone());
      lying.push(onHead);
    }
    // Tube.
    const base = b.count;
    let along = 0;
    const T = new THREE.Vector3(), N0 = new THREE.Vector3(1, 0, 0), B0 = new THREE.Vector3(), Q = new THREE.Vector3();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      T.copy(pts[Math.min(pts.length - 1, i + 1)]).sub(pts[Math.max(0, i - 1)]).normalize();
      N0.addScaledVector(T, -N0.dot(T)).normalize();
      if (N0.lengthSq() < 0.5) N0.set(0, 0, 1).addScaledVector(T, -T.z).normalize();
      B0.crossVectors(T, N0);
      if (i > 0) along += pts[i].distanceTo(pts[i - 1]);
      // Tapered at the tip; the root sits on the scalp.
      const r = rad * (1 - 0.45 * smooth(len * 0.85, len, along));
      // Lying segments rest on the scalp: their root is the scalp point below.
      const rb = lying[i] ? f.toBind(...onScalp(p.clone(), 0).toArray()) : f.toBind(p.x, p.y, p.z);
      const axisB = f.toBind(p.x, p.y, p.z);
      for (let s = 0; s <= sides; s++) {
        const ang = (s / sides) * Math.PI * 2;
        Q.copy(p).addScaledVector(N0, Math.cos(ang) * r).addScaledVector(B0, Math.sin(ang) * r);
        b.vert(f.toBind(Q.x, Q.y, Q.z), rb, along, s / sides, axisB);
      }
      if (i > 0) {
        const o0 = base + (i - 1) * (sides + 1), o1 = base + i * (sides + 1);
        for (let s = 0; s < sides; s++) b.index.push(o0 + s, o0 + s + 1, o1 + s, o0 + s + 1, o1 + s + 1, o1 + s);
      }
    }
  }
  return merge(a, () => false, b, ctx.boneIndex('head'));
}

/** Braids hang from where they leave the skull. */
function braidHang(ctx: PartContext, a: HairArrays, out: Float32Array): void {
  const c = canon(ctx, a);
  for (let v = 0; v < out.length; v++) out[v] = 0.85 * smooth(-0.02, -0.16, c[v * 3 + 1]);
}
