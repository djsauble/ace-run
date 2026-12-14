/**
 * Wall meshes from a hole's wall boxes (DESIGN §11, Walls), as plain typed arrays. Node-safe, so
 * tests can check that every drawn vertex stays inside the box that stops a disc.
 *
 * Everything solid goes into one merged mesh with a material id per vertex (brick, dressed stone,
 * rubble, cope stones, iron, lantern glass, kerb), so a hole's walls cost one draw per pass. The
 * fine iron of railings (bars, rails, posts) is marked near-only: past a distance the vertex shader
 * folds it away and a flat card with the same bars, filtered analytically, takes over. Standing
 * stones and lamp halos are listed for their own meshes.
 *
 * Every mesh is in world coordinates. UVs are in meters on the face's own axes: along the run and
 * up for the sides, so brick courses stay level and bricks keep their size whatever the box.
 */
import { createRng, hashSeed, type Rng } from '../../core/rng';
import type { WallBox } from '../../core/types';

export const WALL_MAT = { brick: 0, dressed: 1, rubble: 2, cope: 3, iron: 4, glass: 5, kerb: 6 } as const;

/** Brick course height (65 mm brick and 10 mm bed) and where the bed joints fall, for ragged ends. */
export const BRICK_COURSE_M = 0.075;
/** Bed joints sit at y = COURSE · (k + phase) in world height: where the brick texture puts them. */
export const BRICK_JOINT_PHASE = 0.103;
/** Railing bar spacing and diameter, and post spacing (m). */
export const RAIL_BAR_PITCH_M = 0.11;
export const RAIL_BAR_D_M = 0.016;
export const RAIL_POST_PITCH_M = 2.4;
export const RAIL_POST_W_M = 0.045;
/** Kerb under a railing: height above the ground and full width. */
export const RAIL_KERB_H_M = 0.12;
export const RAIL_KERB_W_M = 0.14;
/** The two flat rails of a railing: centers below the top and above the kerb (m), and their height. */
export const RAIL_TOP_DROP_M = 0.09;
export const RAIL_BOTTOM_RISE_M = 0.08;
export const RAIL_RAIL_H_M = 0.03;
export const RAIL_RAIL_W_M = 0.014;
/** Height of a lamp post's lantern center below its top (m). */
export const LAMP_GLOW_DROP_M = 0.45;

export interface SolidArrays {
  position: Float32Array;
  normal: Float32Array;
  /** Meters on the face's own axes. */
  uv: Float32Array;
  /** World direction of +u, and the sign that gives +v as cross(normal, tangent) · w. */
  tangent: Float32Array;
  mat: Float32Array;
  /** xyz: the box's middle; w: 1 for railing iron drawn only near. */
  anchor: Float32Array;
  /** xyz: offset from the part's own axis; w: the part's half width (0: not thin). */
  thin: Float32Array;
  index: Uint32Array;
  /** Per vertex, the index of the box it belongs to (tests). */
  owner: Int32Array;
}

export interface CardArrays {
  position: Float32Array;
  normal: Float32Array;
  /** u: meters along the run (world-consistent, so bars line up with the near geometry); v: world height. */
  uv: Float32Array;
  /** xyz: the box's middle; w: height of the top above the card's base (m). */
  anchor: Float32Array;
  /** x: kerb top (world y); y: wall top (world y). */
  span: Float32Array;
  index: Uint32Array;
}

export interface StandingStone {
  box: number;
  x: number;
  z: number;
  /** World height of the buried base and of the top. */
  base: number;
  top: number;
  /** Half extents of the footprint the stone must stay inside (m). */
  half: number;
  variant: number;
  /** Quarter turns: swaps the stone's wide and narrow sides. */
  quarter: number;
}

export interface WallBuild {
  solid: SolidArrays;
  card: CardArrays;
  stones: StandingStone[];
  /** Lantern centers, xyz per lamp. */
  lamps: Float32Array;
  /** Box indexes whose run end is drawn ragged (tests and debug). */
  ragged: { box: number; end: -1 | 1 }[];
}

export interface WallBuildOptions {
  heightAt(x: number, z: number): number;
}

class Grow {
  a: Float32Array;
  n = 0;
  constructor(cap = 1024) {
    this.a = new Float32Array(cap);
  }
  need(k: number): void {
    if (this.n + k <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + k) c *= 2;
    const b = new Float32Array(c);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  done(): Float32Array {
    return this.a.slice(0, this.n);
  }
}

class GrowU32 {
  a: Uint32Array;
  n = 0;
  constructor(cap = 1024) {
    this.a = new Uint32Array(cap);
  }
  push3(x: number, y: number, z: number): void {
    if (this.n + 3 > this.a.length) {
      const b = new Uint32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = x;
    this.a[this.n++] = y;
    this.a[this.n++] = z;
  }
}

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const UP: V3 = [0, 1, 0];

/** Writes vertices with the current state: material, anchor, thin axis, texture offset. */
class Solid {
  pos = new Grow();
  nor = new Grow();
  uv = new Grow();
  tan = new Grow();
  mat = new Grow();
  anc = new Grow();
  thin = new Grow();
  own: number[] = [];
  idx = new GrowU32();
  count = 0;
  // State.
  m = 0;
  owner = -1;
  anchor: V3 = [0, 0, 0];
  near = 0;
  /** Thin part axis: point, unit direction (zero for a point axis), half width. */
  axisP: V3 = [0, 0, 0];
  axisD: V3 = [0, 0, 0];
  half = 0;
  uOff = 0;
  vOff = 0;

  vertex(p: V3, n: V3, T: V3, B: V3, tw: number): number {
    const i = this.count++;
    this.pos.need(3); this.nor.need(3); this.uv.need(2); this.tan.need(4); this.mat.need(1); this.anc.need(4); this.thin.need(4);
    const P = this.pos, N = this.nor, U = this.uv, Ta = this.tan, M = this.mat, A = this.anc, Th = this.thin;
    P.a[P.n++] = p[0]; P.a[P.n++] = p[1]; P.a[P.n++] = p[2];
    N.a[N.n++] = n[0]; N.a[N.n++] = n[1]; N.a[N.n++] = n[2];
    U.a[U.n++] = dot(p, T) + this.uOff; U.a[U.n++] = dot(p, B) + this.vOff;
    Ta.a[Ta.n++] = T[0]; Ta.a[Ta.n++] = T[1]; Ta.a[Ta.n++] = T[2]; Ta.a[Ta.n++] = tw;
    M.a[M.n++] = this.m;
    A.a[A.n++] = this.anchor[0]; A.a[A.n++] = this.anchor[1]; A.a[A.n++] = this.anchor[2]; A.a[A.n++] = this.near;
    if (this.half > 0) {
      let o = sub(p, this.axisP);
      const d = dot(o, this.axisD);
      o = [o[0] - this.axisD[0] * d, o[1] - this.axisD[1] * d, o[2] - this.axisD[2] * d];
      Th.a[Th.n++] = o[0]; Th.a[Th.n++] = o[1]; Th.a[Th.n++] = o[2]; Th.a[Th.n++] = this.half;
    } else {
      Th.a[Th.n++] = 0; Th.a[Th.n++] = 0; Th.a[Th.n++] = 0; Th.a[Th.n++] = 0;
    }
    this.own.push(this.owner);
    return i;
  }

  /** A planar polygon (convex, in order), facing toward `hint`. T is the direction of +u, B of +v. */
  poly(ps: V3[], hint: V3, T: V3, B: V3): void {
    let n = norm(cross(sub(ps[1], ps[0]), sub(ps[ps.length - 1], ps[0])));
    if (Math.hypot(n[0], n[1], n[2]) < 0.5 || !Number.isFinite(n[0])) n = norm(hint);
    const flip = dot(n, hint) < 0;
    if (flip) n = [-n[0], -n[1], -n[2]];
    const tw = dot(cross(n, T), B) >= 0 ? 1 : -1;
    const base = this.count;
    for (const p of ps) this.vertex(p, n, T, B, tw);
    for (let k = 1; k < ps.length - 1; k++) {
      if (flip) this.idx.push3(base, base + k + 1, base + k);
      else this.idx.push3(base, base + k, base + k + 1);
    }
  }

  arrays(): SolidArrays {
    return {
      position: this.pos.done(), normal: this.nor.done(), uv: this.uv.done(), tangent: this.tan.done(),
      mat: this.mat.done(), anchor: this.anc.done(), thin: this.thin.done(),
      index: this.idx.a.slice(0, this.idx.n), owner: Int32Array.from(this.own),
    };
  }
}

/** A box's frame on the ground: along the run (a), across to its right (r). */
interface Frame {
  x: number;
  z: number;
  ax: number;
  az: number;
  rx: number;
  rz: number;
}

function frameOf(b: WallBox): Frame {
  const ax = Math.sin(b.heading);
  const az = -Math.cos(b.heading);
  return { x: b.x, z: b.z, ax, az, rx: -az, rz: ax };
}

/** World point at along s, across t, height y. */
function at(f: Frame, s: number, t: number, y: number): V3 {
  return [f.x + f.ax * s + f.rx * t, y, f.z + f.az * s + f.rz * t];
}

/**
 * A prism over [s0, s1] along the run whose cross-section is a polygon in (across, height), listed
 * counterclockwise seen from +s, bottom first. Draws its sides and both ends; the bottom edge
 * (the polygon's first edge) is left open unless `closed`.
 */
function prism(S: Solid, f: Frame, s0: number, s1: number, sec: [number, number][], closed = false, ends: [boolean, boolean] = [true, true]): void {
  const A: V3 = [f.ax, 0, f.az];
  const R: V3 = [f.rx, 0, f.rz];
  const n = sec.length;
  for (let i = 0; i < n; i++) {
    if (i === 0 && !closed) continue;
    const [t0, y0] = sec[i];
    const [t1, y1] = sec[(i + 1) % n];
    // Outward in the section plane: the edge turned clockwise (sections run counterclockwise).
    const dt = t1 - t0, dy = y1 - y0;
    const hint: V3 = [R[0] * dy, -dt, R[2] * dy];
    const horiz = Math.abs(dy) < Math.abs(dt) * 0.5;
    S.poly([at(f, s0, t0, y0), at(f, s1, t0, y0), at(f, s1, t1, y1), at(f, s0, t1, y1)], hint, A, horiz ? R : UP);
  }
  const pts0 = sec.map(([t, y]) => at(f, s0, t, y));
  const pts1 = sec.map(([t, y]) => at(f, s1, t, y));
  if (ends[0]) S.poly(pts0, [-A[0], 0, -A[2]], R, UP);
  if (ends[1]) S.poly(pts1, A, R, UP);
}

/** A plain block: along [s0, s1], across [t0, t1], height [y0, y1]. */
function block(S: Solid, f: Frame, s0: number, s1: number, t0: number, t1: number, y0: number, y1: number, bottom = false, ends: [boolean, boolean] = [true, true]): void {
  prism(S, f, s0, s1, [[t0, y0], [t1, y0], [t1, y1], [t0, y1]], bottom, ends);
}

/** A vertical tube of `sides` facets with smooth normals, from y0 to y1. */
function tube(S: Solid, cx: number, cz: number, y0: number, y1: number, r: number, sides: number, phase = 0): void {
  const base = S.count;
  for (let k = 0; k <= sides; k++) {
    const a = phase + (k / sides) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    const n: V3 = [c, 0, s];
    const T: V3 = [-s, 0, c];
    S.vertex([cx + c * r, y0, cz + s * r], n, T, UP, 1);
    S.vertex([cx + c * r, y1, cz + s * r], n, T, UP, 1);
  }
  for (let k = 0; k < sides; k++) {
    const a = base + k * 2;
    S.idx.push3(a, a + 3, a + 2);
    S.idx.push3(a, a + 1, a + 3);
  }
}

/** A lathe from a profile of [radius, y] pairs, bottom to top, faceted in `sides`. Hard edges between bands. */
function lathe(S: Solid, cx: number, cz: number, prof: [number, number][], sides: number, mats?: number[]): void {
  for (let i = 0; i < prof.length - 1; i++) {
    const [r0, y0] = prof[i];
    const [r1, y1] = prof[i + 1];
    if (mats) S.m = mats[i];
    const dr = r1 - r0, dy = y1 - y0;
    const l = Math.hypot(dr, dy) || 1;
    const base = S.count;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2 + Math.PI / sides;
      const c = Math.cos(a), s = Math.sin(a);
      const n: V3 = [(c * dy) / l, -dr / l, (s * dy) / l];
      const T: V3 = [-s, 0, c];
      S.vertex([cx + c * r0, y0, cz + s * r0], n, T, UP, 1);
      S.vertex([cx + c * r1, y1, cz + s * r1], n, T, UP, 1);
    }
    for (let k = 0; k < sides; k++) {
      const a = base + k * 2;
      S.idx.push3(a, a + 3, a + 2);
      S.idx.push3(a, a + 1, a + 3);
    }
  }
}

/* ───────────────────────────── Run topology ───────────────────────────── */

interface BoxInfo {
  /** Highest top among the boxes of its wall. */
  wallTop: number;
  /** A one-point wall: a pillar. */
  pillar: boolean;
  /** Per end (start, end): nothing touches it. */
  free: [boolean, boolean];
  /** Per end: free, and no box of the same wall carries on beyond it (not an opening's edge). */
  runEnd: [boolean, boolean];
}

function endPoint(b: WallBox, f: Frame, e: -1 | 1): [number, number] {
  return [b.x + f.ax * b.halfLength * e, b.z + f.az * b.halfLength * e];
}

function footDist(b: WallBox, f: Frame, x: number, z: number): number {
  const dx = x - b.x, dz = z - b.z;
  const a = Math.abs(dx * f.ax + dz * f.az) - b.halfLength;
  const c = Math.abs(dx * f.rx + dz * f.rz) - b.halfThickness;
  return Math.hypot(Math.max(0, a), Math.max(0, c));
}

function analyse(boxes: WallBox[], frames: Frame[]): BoxInfo[] {
  const byWall = new Map<number, number[]>();
  boxes.forEach((b, i) => {
    let l = byWall.get(b.wall);
    if (!l) byWall.set(b.wall, (l = []));
    l.push(i);
  });
  // A coarse grid, so finding what touches an end stays cheap on a hole with hundreds of boxes.
  const cell = 4;
  const grid = new Map<string, number[]>();
  boxes.forEach((b, i) => {
    const r = b.halfLength + b.halfThickness + 0.2;
    for (let gx = Math.floor((b.x - r) / cell); gx <= Math.floor((b.x + r) / cell); gx++) {
      for (let gz = Math.floor((b.z - r) / cell); gz <= Math.floor((b.z + r) / cell); gz++) {
        const k = `${gx},${gz}`;
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(i);
      }
    }
  });
  return boxes.map((b, i) => {
    const f = frames[i];
    const mates = byWall.get(b.wall)!;
    let wallTop = 0;
    for (const j of mates) wallTop = Math.max(wallTop, boxes[j].top);
    const pillar = mates.length === 1 && Math.abs(b.halfLength - b.halfThickness) < 1e-6;
    const free: [boolean, boolean] = [true, true];
    const runEnd: [boolean, boolean] = [true, true];
    for (const [k, e] of [[0, -1], [1, 1]] as const) {
      const [ex, ez] = endPoint(b, f, e);
      for (const j of grid.get(`${Math.floor(ex / cell)},${Math.floor(ez / cell)}`) ?? []) {
        if (j === i) continue;
        const o = boxes[j];
        // A neighbor of the same run, or a return wall: the end is joined.
        if (footDist(o, frames[j], ex, ez) <= (o.wall === b.wall ? 0.02 : 0.1)) {
          free[k] = false;
          break;
        }
      }
      if (!free[k]) {
        runEnd[k] = false;
        continue;
      }
      // The same wall carrying on in line past a gap: an opening's edge, kept square.
      for (const j of mates) {
        if (j === i) continue;
        const o = boxes[j];
        const dx = o.x - ex, dz = o.z - ez;
        const along = (dx * f.ax + dz * f.az) * e;
        const lat = Math.abs(dx * f.rx + dz * f.rz);
        if (along > 0 && along < 40 && lat < b.halfThickness + 0.05 && Math.abs(Math.sin(o.heading - b.heading)) < 0.05) {
          runEnd[k] = false;
          break;
        }
      }
    }
    return { wallTop, pillar, free, runEnd };
  });
}

/* ───────────────────────────── The kinds ───────────────────────────── */

/** Lowest ground under a footprint, less a margin: walls stand on down into the ground. */
function footBase(b: WallBox, f: Frame, heightAt: WallBuildOptions['heightAt']): number {
  let lo = b.y;
  for (const s of [-1, 0, 1]) {
    for (const t of [-1, 1]) {
      const p = at(f, s * b.halfLength, t * b.halfThickness, 0);
      lo = Math.min(lo, heightAt(p[0], p[2]));
    }
  }
  return lo - 0.3;
}

const COPE_H = 0.1;
const COPE_OVER = 0.03;

/** Snap a height to the nearest brick bed joint at or below it. */
function jointBelow(y: number): number {
  return (Math.floor(y / BRICK_COURSE_M - BRICK_JOINT_PHASE) + BRICK_JOINT_PHASE) * BRICK_COURSE_M;
}

function brickBox(S: Solid, b: WallBox, f: Frame, info: BoxInfo, base: number, rng: Rng, ragged: WallBuild['ragged'], boxIndex: number): void {
  const hl = b.halfLength, ht = b.halfThickness;
  const top = b.y + b.top;
  const isLintel = b.bottom > 0;
  const isSill = !isLintel && b.top < info.wallTop - 1e-6;
  const y0 = isLintel ? b.y + b.bottom : base;
  let bodyTop = top;
  if (isSill) bodyTop = top - 0.06;
  else bodyTop = top - COPE_H;
  let lo = -hl, hi = hl;
  let brickFrom = y0;
  if (isLintel) {
    // A stone lintel over the opening.
    const lh = Math.min(0.15, (top - y0) * 0.5);
    S.m = WALL_MAT.dressed;
    block(S, f, lo, hi, -ht, ht, y0, y0 + lh, true);
    brickFrom = y0 + lh;
  }
  // Ragged ends: a ruin broken off in steps of whole bricks, inside the box.
  if (info.pillar) {
    S.m = WALL_MAT.brick;
    block(S, f, lo, hi, -ht, ht, brickFrom, bodyTop);
    S.m = WALL_MAT.dressed;
    // A pier cap: a slab and a low pyramid, inside the box.
    const capTop = top - 0.05;
    block(S, f, lo, hi, -ht, ht, bodyTop, capTop);
    const c = at(f, 0, 0, top);
    const corners = [at(f, lo, -ht, capTop), at(f, hi, -ht, capTop), at(f, hi, ht, capTop), at(f, lo, ht, capTop)];
    for (let k = 0; k < 4; k++) {
      const p = corners[k], q = corners[(k + 1) % 4];
      const mid: V3 = [(p[0] + q[0]) / 2 - b.x, 0, (p[2] + q[2]) / 2 - b.z];
      S.poly([p, q, c], [mid[0], 0.6, mid[2]], [f.ax, 0, f.az], [f.rx, 0, f.rz]);
    }
    return;
  }
  const full = !isLintel && !isSill;
  for (const [k, e] of [[0, -1], [1, 1]] as const) {
    if (!full || !info.runEnd[k]) continue;
    ragged.push({ box: boxIndex, end: e });
    const L = Math.min(rng.range(0.9, 1.7), hl * 2 - 0.15);
    if (L < 0.2) continue;
    const drop = rng.range(0.5, 0.8) * (bodyTop - b.y);
    const colW = 0.1125;
    const cols = Math.max(1, Math.round(L / colW));
    const w = L / cols;
    for (let c = 0; c < cols; c++) {
      const d0 = c * w, d1 = (c + 1) * w;
      const frac = 1 - (c + 0.5) / cols;
      for (const [t0, t1] of [[-ht, 0], [0, ht]] as const) {
        // Broken back in a rough stair, a few courses either way, and lowest at the very end.
        const want = bodyTop - drop * Math.pow(frac, 0.8) - rng.int(4) * BRICK_COURSE_M * (frac > 0.1 ? 1 : 0) + (frac < 0.1 ? 0 : rng.range(-1, 1) * 2 * BRICK_COURSE_M);
        const yTop = Math.max(b.y + 0.1, jointBelow(want));
        // Columns sit side by side from the free end inward.
        const sA = e < 0 ? -hl + d0 : hl - d1;
        const sB = e < 0 ? -hl + d1 : hl - d0;
        S.m = WALL_MAT.brick;
        block(S, f, sA, sB, t0, t1, brickFrom, yTop);
      }
    }
    if (e < 0) lo = -hl + L;
    else hi = hl - L;
  }
  if (hi - lo < 1e-3) return;
  S.m = WALL_MAT.brick;
  block(S, f, lo, hi, -ht, ht, brickFrom, bodyTop);
  S.m = WALL_MAT.dressed;
  const over = Math.min(COPE_OVER, 0.05);
  if (isSill) block(S, f, lo, hi, -ht - over, ht + over, bodyTop, top, true);
  else {
    // Coping in short stones, so joints show.
    const n = Math.max(1, Math.round((hi - lo) / 0.6));
    for (let k = 0; k < n; k++) {
      const s0 = lo + ((hi - lo) * k) / n;
      const s1 = lo + ((hi - lo) * (k + 1)) / n - (k < n - 1 ? 0.006 : 0);
      S.uOff = rng.range(0, 10);
      block(S, f, s0, s1, -ht - over, ht + over, bodyTop, top, true);
    }
    S.uOff = 0;
  }
}

function stoneBox(S: Solid, b: WallBox, f: Frame, info: BoxInfo, base: number, rng: Rng): void {
  const hl = b.halfLength, ht = b.halfThickness;
  const top = b.y + b.top;
  const isLintel = b.bottom > 0;
  const isSill = !isLintel && b.top < info.wallTop - 1e-6;
  const y0 = isLintel ? b.y + b.bottom : base;
  const copeH = isSill ? 0 : Math.min(0.32, Math.max(0.12, (b.top - b.bottom) * 0.25));
  const bodyTop = top - copeH;
  // Battered: full thickness at the ground, narrower at the top.
  const ground = Math.max(y0, Math.min(b.y, bodyTop));
  const wt = ht * (isLintel ? 0.9 : 0.66);
  const k = (bodyTop - ground) / Math.max(1e-6, top - ground);
  const tw = ht + (wt - ht) * k;
  S.m = WALL_MAT.rubble;
  prism(S, f, -hl, hl, [[-ht, y0], [ht, y0], [ht, ground], [tw, bodyTop], [-tw, bodyTop], [-ht, ground]], isLintel);
  if (copeH <= 0) return;
  // Copes: a row of rough slabs on edge across the top.
  S.m = WALL_MAT.cope;
  let s = -hl + 0.005;
  while (s < hl - 0.04) {
    const t = Math.min(rng.range(0.08, 0.2), hl - 0.005 - s);
    if (t < 0.035) break;
    const h = copeH * rng.range(0.82, 1);
    const w = Math.min(ht, tw * rng.range(1.0, 1.2));
    const lean = rng.range(-0.12, 0.12) * t;
    const y1 = bodyTop + h;
    // Top edge uneven: the two top corners at their own heights, lean kept inside the slab's run.
    const yA = y1 - rng.range(0, 0.03), yB = y1 - rng.range(0, 0.03);
    const sA = s, sB = s + t;
    const lA = Math.max(-hl - sA, Math.min(hl - sB, lean));
    const by = bodyTop - 0.03;
    const off = rng.range(0, 20);
    S.uOff = off;
    S.vOff = off * 0.7;
    const P = (ss: number, tt: number, yy: number) => at(f, ss, tt, yy);
    const A: V3 = [f.ax, 0, f.az], R: V3 = [f.rx, 0, f.rz];
    const c = [
      P(sA, -w, by), P(sB, -w, by), P(sB, w, by), P(sA, w, by),
      P(sA + lA, -w, yA), P(sB + lA, -w, yB), P(sB + lA, w, yB), P(sA + lA, w, yA),
    ];
    S.poly([c[0], c[1], c[5], c[4]], [-R[0], 0, -R[2]], A, UP);
    S.poly([c[2], c[3], c[7], c[6]], R, A, UP);
    S.poly([c[1], c[2], c[6], c[5]], A, R, UP);
    S.poly([c[3], c[0], c[4], c[7]], [-A[0], 0, -A[2]], R, UP);
    S.poly([c[4], c[5], c[6], c[7]], UP, A, R);
    s = sB + rng.range(0.002, 0.01);
  }
  S.uOff = 0;
  S.vOff = 0;
}

function railingBox(S: Solid, b: WallBox, f: Frame, info: BoxInfo, base: number, card: CardBuilder, boxIndex: number): void {
  const hl = b.halfLength, ht = b.halfThickness;
  const top = b.y + b.top;
  const lintel = b.bottom > 0;
  const kerbTop = lintel ? b.y + b.bottom : b.y + Math.min(RAIL_KERB_H_M, b.top * 0.3);
  if (!lintel) {
    S.m = WALL_MAT.kerb;
    const kw = Math.min(RAIL_KERB_W_M / 2, ht + 0.045);
    block(S, f, -hl, hl, -kw, kw, base, kerbTop);
  }
  const height = top - kerbTop;
  if (height < 0.05) return;
  S.m = WALL_MAT.iron;
  S.near = 1;
  S.anchor = [b.x, b.y + b.top * 0.5, b.z];
  const A: V3 = [f.ax, 0, f.az];
  // Along-run coordinate shared by every box on the same line, so bars keep their spacing.
  const U0 = b.x * f.ax + b.z * f.az;
  const rw = Math.min(RAIL_RAIL_W_M / 2, ht);
  const rails = [top - RAIL_TOP_DROP_M];
  if (height > 0.45) rails.push(kerbTop + RAIL_BOTTOM_RISE_M);
  for (const yc of rails) {
    S.axisP = at(f, 0, 0, yc);
    S.axisD = A;
    S.half = rw;
    block(S, f, -hl, hl, -rw, rw, yc - RAIL_RAIL_H_M / 2, yc + RAIL_RAIL_H_M / 2, true, info.free);
  }
  const barR = Math.min(RAIL_BAR_D_M / 2, ht);
  const finialH = Math.min(0.07, height * 0.2);
  const k0 = Math.ceil((U0 - hl + 0.02) / RAIL_BAR_PITCH_M);
  const k1 = Math.floor((U0 + hl - 0.02) / RAIL_BAR_PITCH_M);
  for (let k = k0; k <= k1; k++) {
    const s = k * RAIL_BAR_PITCH_M - U0;
    const [cx, , cz] = at(f, s, 0, 0);
    S.axisP = [cx, 0, cz];
    S.axisD = UP;
    S.half = barR;
    tube(S, cx, cz, kerbTop - 0.01, top - finialH, barR, 6);
    // A spear head.
    S.half = 0;
    const tipR = Math.min(barR * 2, ht);
    const ring: V3[] = [];
    for (let q = 0; q < 4; q++) {
      const a = (q / 4) * Math.PI * 2 + b.heading;
      ring.push([cx + Math.cos(a) * tipR, top - finialH, cz + Math.sin(a) * tipR]);
    }
    const apex: V3 = [cx, top, cz];
    for (let q = 0; q < 4; q++) {
      const p = ring[q], r = ring[(q + 1) % 4];
      S.poly([p, r, apex], [(p[0] + r[0]) / 2 - cx, 0.4, (p[2] + r[2]) / 2 - cz], A, UP);
    }
  }
  // Posts every RAIL_POST_PITCH_M, and at the free ends.
  const pw = Math.min(RAIL_POST_W_M / 2, ht);
  // The cap may stand a little proud across the run, never along it.
  const cp = Math.min(pw + 0.008, ht + 0.04);
  const posts: number[] = [];
  const p0 = Math.ceil((U0 - hl) / RAIL_POST_PITCH_M), p1 = Math.floor((U0 + hl) / RAIL_POST_PITCH_M);
  for (let k = p0; k <= p1; k++) posts.push(Math.max(-hl + cp, Math.min(hl - cp, k * RAIL_POST_PITCH_M - U0)));
  if (info.free[0]) posts.push(-hl + cp);
  if (info.free[1]) posts.push(hl - cp);
  for (const s of posts) {
    S.axisP = at(f, s, 0, 0);
    S.axisD = UP;
    S.half = pw;
    block(S, f, s - pw, s + pw, -pw, pw, kerbTop - 0.01, top - 0.02, false);
    S.half = 0;
    block(S, f, s - cp, s + cp, -cp, cp, top - 0.05, top - 0.02, true);
    const c = at(f, s, 0, top);
    const corners = [at(f, s - cp, -cp, top - 0.02), at(f, s + cp, -cp, top - 0.02), at(f, s + cp, cp, top - 0.02), at(f, s - cp, cp, top - 0.02)];
    for (let q = 0; q < 4; q++) {
      const p = corners[q], r = corners[(q + 1) % 4];
      S.poly([p, r, c], [(p[0] + r[0]) / 2 - c[0], 0.5, (p[2] + r[2]) / 2 - c[2]], A, UP);
    }
  }
  S.near = 0;
  S.half = 0;
  card.add(b, f, kerbTop, top, boxIndex);
}

function lampPost(S: Solid, b: WallBox, base: number, lamps: number[]): void {
  const H = b.y + b.top;
  const y = b.y;
  // Everything stays inside the box plus the 5 cm the drawn wall may stand out.
  const R = b.halfThickness + 0.045;
  const k = Math.min(1, R / 0.12);
  const r = (v: number) => v * k;
  const I = WALL_MAT.iron, G = WALL_MAT.glass;
  const lt = H - 0.75;
  const prof: [number, number][] = [
    [r(0.115), base], [r(0.115), y + 0.32], [r(0.1), y + 0.36], [r(0.085), y + 0.4], [r(0.085), y + 0.52], [r(0.065), y + 0.6],
    [r(0.05), y + 0.7], [r(0.045), y + 0.78], [r(0.038), lt - 0.2], [r(0.058), lt - 0.18], [r(0.058), lt - 0.13], [r(0.03), lt - 0.1],
    [r(0.03), lt], [r(0.06), lt + 0.06], [r(0.1), lt + 0.12], [r(0.1), lt + 0.14],
    // Glass, then the roof.
    [r(0.112), lt + 0.46], [r(0.112), lt + 0.48], [r(0.12), lt + 0.5], [r(0.12), lt + 0.53], [r(0.05), lt + 0.66], [r(0.025), lt + 0.68], [r(0.025), lt + 0.71], [0, H],
  ];
  const mats = prof.slice(0, -1).map((_, i) => (i === 15 ? G : I));
  S.m = I;
  lathe(S, b.x, b.z, prof, 8, mats);
  // Corner bars of the lantern frame over the glass.
  const g0 = lt + 0.14, g1 = lt + 0.46;
  for (let q = 0; q < 8; q += 2) {
    const a = (q / 8) * Math.PI * 2 + Math.PI / 8;
    const cr = r(0.106);
    const cx = b.x + Math.cos(a) * cr, cz = b.z + Math.sin(a) * cr;
    S.m = I;
    tube(S, cx, cz, g0, g1, 0.009, 4);
  }
  lamps.push(b.x, (g0 + g1) / 2, b.z);
}

class CardBuilder {
  pos = new Grow();
  nor = new Grow();
  uv = new Grow();
  anc = new Grow();
  span = new Grow();
  idx = new GrowU32();
  count = 0;
  add(b: WallBox, f: Frame, y0: number, y1: number, _box: number): void {
    const U0 = b.x * f.ax + b.z * f.az;
    const hl = b.halfLength;
    const base = this.count;
    for (const [s, y] of [[-hl, y0], [hl, y0], [hl, y1], [-hl, y1]] as const) {
      const p = at(f, s, 0, y);
      this.pos.need(3); this.nor.need(3); this.uv.need(2); this.anc.need(4); this.span.need(2);
      this.pos.a.set(p, this.pos.n); this.pos.n += 3;
      this.nor.a.set([f.rx, 0, f.rz], this.nor.n); this.nor.n += 3;
      this.uv.a.set([U0 + s, y], this.uv.n); this.uv.n += 2;
      this.anc.a.set([b.x, b.y + b.top * 0.5, b.z, y1 - y0], this.anc.n); this.anc.n += 4;
      this.span.a.set([y0, y1], this.span.n); this.span.n += 2;
      this.count++;
    }
    this.idx.push3(base, base + 1, base + 2);
    this.idx.push3(base, base + 2, base + 3);
  }
  arrays(): CardArrays {
    return { position: this.pos.done(), normal: this.nor.done(), uv: this.uv.done(), anchor: this.anc.done(), span: this.span.done(), index: this.idx.a.slice(0, this.idx.n) };
  }
}

/** Build every wall of a hole. Deterministic for the same boxes and ground. */
export function buildWalls(boxes: WallBox[], opts: WallBuildOptions): WallBuild {
  const S = new Solid();
  const card = new CardBuilder();
  const frames = boxes.map(frameOf);
  const infos = analyse(boxes, frames);
  const stones: StandingStone[] = [];
  const lamps: number[] = [];
  const ragged: WallBuild['ragged'] = [];
  boxes.forEach((b, i) => {
    const f = frames[i];
    const info = infos[i];
    const rng = createRng(hashSeed('wall', b.wall, b.id));
    const base = b.bottom > 0 ? b.y + b.bottom : footBase(b, f, opts.heightAt);
    S.owner = i;
    S.near = 0;
    S.half = 0;
    S.anchor = [b.x, b.y + b.top * 0.5, b.z];
    switch (b.kind) {
      case 'brick':
        brickBox(S, b, f, info, base, rng, ragged, i);
        break;
      case 'stone':
        if (info.pillar) {
          stones.push({ box: i, x: b.x, z: b.z, base, top: b.y + b.top, half: b.halfThickness, variant: Math.abs(hashSeed('standing', b.wall)) % 3, quarter: Math.abs(hashSeed('turn', b.wall)) % 4 });
        } else stoneBox(S, b, f, info, base, rng);
        break;
      case 'railing':
        railingBox(S, b, f, info, base, card, i);
        break;
      case 'post':
        if (info.pillar) lampPost(S, b, base, lamps);
        else {
          S.m = WALL_MAT.iron;
          block(S, f, -b.halfLength, b.halfLength, -b.halfThickness, b.halfThickness, base, b.y + b.top, b.bottom > 0);
        }
        break;
    }
  });
  return { solid: S.arrays(), card: card.arrays(), stones, lamps: Float32Array.from(lamps), ragged };
}

/* ───────────────────────────── Standing stones ───────────────────────────── */

/** Smooth 2D value noise, -1..1, periodic in x over `px` cells. */
function noise2(seed: number, px: number): (x: number, y: number) => number {
  const h = (i: number, j: number) => {
    i = ((i % px) + px) % px;
    let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    const fx = s(x - i), fy = s(y - j);
    const a = h(i, j) + (h(i + 1, j) - h(i, j)) * fx;
    const b = h(i, j + 1) + (h(i + 1, j + 1) - h(i, j + 1)) * fx;
    return (a + (b - a) * fy) * 2 - 1;
  };
}

export interface StoneGeometry {
  position: Float32Array;
  normal: Float32Array;
  index: Uint32Array;
}

/**
 * A unit standing stone: footprint inside [-1, 1] in x and z, base at y = 0, top at y = 1. Wider
 * than deep (never square in section), tapering, with a weathered, tilted crown. Three shapes.
 */
export function standingStoneGeometry(variant: number): StoneGeometry {
  const rng = createRng(hashSeed('standing-stone', variant));
  const SIDES = 24;
  const RINGS = 14;
  const depth = [0.5, 0.66, 0.56][variant % 3];
  const taper = [0.72, 0.86, 0.64][variant % 3];
  const lean = rng.range(-0.05, 0.05);
  // An angular section: a few split faces round the stone, each corner at its own radius.
  const K = 6 + rng.int(3);
  const ca: number[] = [];
  const cr: number[] = [];
  for (let i = 0; i < K; i++) {
    ca.push(((i + rng.range(-0.3, 0.3)) / K) * Math.PI * 2);
    cr.push(rng.range(0.82, 1));
  }
  const radiusAt = (a: number): number => {
    a = ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    for (let i = 0; i < K; i++) {
      const a0 = ca[i];
      let a1 = ca[(i + 1) % K];
      if (a1 <= a0) a1 += Math.PI * 2;
      let aa = a;
      if (aa < a0) aa += Math.PI * 2;
      if (aa >= a0 && aa <= a1) {
        // Straight faces between corners: the chord, in polar form.
        const p0x = Math.cos(a0) * cr[i], p0z = Math.sin(a0) * cr[i];
        const p1x = Math.cos(a1) * cr[(i + 1) % K], p1z = Math.sin(a1) * cr[(i + 1) % K];
        const dx = Math.cos(aa), dz = Math.sin(aa);
        const ex = p1x - p0x, ez = p1z - p0z;
        const den = dx * ez - dz * ex;
        return Math.abs(den) < 1e-9 ? cr[i] : (p0x * ez - p0z * ex) / den;
      }
    }
    return 1;
  };
  // The top broke off along a slanted plane.
  const slope = [0.22, -0.16, 0.1][variant % 3];
  const topAt = (x: number) => 1 - Math.abs(slope) + slope * x;
  const n1 = noise2(hashSeed('ss-n1', variant), 5);
  const n2 = noise2(hashSeed('ss-n2', variant), 9);
  const pos: number[] = [];
  const idx: number[] = [];
  // Rings up the stone, then a cap fan.
  for (let r = 0; r <= RINGS; r++) {
    const v = r / RINGS;
    const sc = 1 - (1 - taper) * Math.pow(v, 1.2);
    for (let k = 0; k < SIDES; k++) {
      const a = (k / SIDES) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const bump = 1 + 0.07 * n1((k / SIDES) * 5, v * 2.5) + 0.03 * n2((k / SIDES) * 9, v * 7);
      const rr = radiusAt(a) * sc * bump;
      let x = c * rr + lean * v;
      let z = s * rr * depth;
      x = Math.max(-1, Math.min(1, x));
      z = Math.max(-1, Math.min(1, z));
      // Every ring reaches up to the break, so the top ring is the broken face's rim.
      const y = Math.min(v, topAt(x)) * (r === RINGS ? 1 : 1);
      pos.push(x, r === RINGS ? topAt(x) : y, z);
    }
  }
  for (let r = 0; r < RINGS; r++) {
    for (let k = 0; k < SIDES; k++) {
      const a = r * SIDES + k, b = r * SIDES + ((k + 1) % SIDES);
      idx.push(a, b + SIDES, b, a, a + SIDES, b + SIDES);
    }
  }
  const top = RINGS * SIDES;
  let cx = 0, cy = 0, cz = 0;
  for (let k = 0; k < SIDES; k++) {
    cx += pos[(top + k) * 3];
    cy = Math.max(cy, pos[(top + k) * 3 + 1]);
    cz += pos[(top + k) * 3 + 2];
  }
  const apex = pos.length / 3;
  pos.push(cx / SIDES, Math.min(1, topAt(cx / SIDES) + 0.015), cz / SIDES);
  void cy;
  for (let k = 0; k < SIDES; k++) idx.push(top + k, apex, top + ((k + 1) % SIDES));
  // Smooth normals by face accumulation.
  const nor = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const pa: V3 = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const pb: V3 = [pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]];
    const pc: V3 = [pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]];
    const n = cross(sub(pb, pa), sub(pc, pa));
    for (const v of [a, b, c]) {
      nor[v * 3] += n[0];
      nor[v * 3 + 1] += n[1];
      nor[v * 3 + 2] += n[2];
    }
  }
  for (let v = 0; v < nor.length; v += 3) {
    const l = Math.hypot(nor[v], nor[v + 1], nor[v + 2]) || 1;
    nor[v] /= l;
    nor[v + 1] /= l;
    nor[v + 2] /= l;
  }
  return { position: new Float32Array(pos), normal: nor, index: new Uint32Array(idx) };
}

/** Place a unit stone for a standing-stone box: world positions and normals, inside the box. */
export function placeStone(g: StoneGeometry, s: StandingStone, outPos: Float32Array, outNor: Float32Array, at0: number): void {
  const h = s.top - s.base;
  const q = s.quarter % 4;
  const cos = [1, 0, -1, 0][q], sin = [0, 1, 0, -1][q];
  // Stay 1 cm inside the box.
  const half = Math.max(0.01, s.half - 0.01);
  for (let i = 0; i < g.position.length; i += 3) {
    const x = g.position[i] * half, z = g.position[i + 2] * half;
    outPos[at0 + i] = s.x + x * cos - z * sin;
    outPos[at0 + i + 1] = s.base + g.position[i + 1] * h;
    outPos[at0 + i + 2] = s.z + x * sin + z * cos;
    // Normals under a non-uniform scale: divide by the scale, then normalize.
    const nx0 = g.normal[i] / half, ny0 = g.normal[i + 1] / h, nz0 = g.normal[i + 2] / half;
    const nx = nx0 * cos - nz0 * sin, nz = nx0 * sin + nz0 * cos;
    const l = Math.hypot(nx, ny0, nz) || 1;
    outNor[at0 + i] = nx / l;
    outNor[at0 + i + 1] = ny0 / l;
    outNor[at0 + i + 2] = nz / l;
  }
}
