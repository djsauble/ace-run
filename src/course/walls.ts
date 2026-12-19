/**
 * Walls as solid boxes (DESIGN §10, Building a world, step 7). A WallDef's centerline is cut into
 * straight boxes no longer than 3 m, shorter where the ground falls away under them, each standing
 * on the ground under its middle. Openings are the absence of a box, except that a head keeps a
 * lintel over the gap and a sill keeps the wall under it.
 */
import { dirToHeading } from '../core/math';
import type { SurfaceType, WallBox, WallDef, WallKind } from '../core/types';

export const WALL_THICKNESS: Record<WallKind, number> = { brick: 0.35, stone: 0.6, railing: 0.06, post: 0.14, log: 0.45 };
/** Longest box (m). */
export const WALL_BOX_MAX_M = 3;
/** Boxes split while the ground under them differs by more than this end to end (m)... */
export const WALL_STEP_M = 0.3;
/** ...down to this length (m). */
export const WALL_BOX_MIN_M = 0.75;
/** The ground under a wall is painted this far past its footprint (m). */
export const WALL_GROUND_PAD_M = 0.15;

export function wallThickness(def: WallDef): number {
  const t = def.thickness ?? WALL_THICKNESS[def.kind];
  return t > 0 ? t : WALL_THICKNESS[def.kind];
}

/** Stone walls stand on rock; brick, railings, and posts on paving. (A log lies on whatever is there.) */
export function wallSurface(kind: WallKind): SurfaceType {
  return kind === 'stone' ? 'rock' : 'path';
}

/** A built wall has its own ground under it; deadfall lies on the ground as it finds it. */
export function wallOwnsGround(kind: WallKind): boolean {
  return kind !== 'log';
}

/** Length of a wall's centerline (m). Zero for a pillar. */
export function wallLength(def: WallDef): number {
  let s = 0;
  for (let i = 1; i < def.path.length; i++) s += Math.hypot(def.path[i].x - def.path[i - 1].x, def.path[i].z - def.path[i - 1].z);
  return s;
}

type HeightFn = (x: number, z: number) => number;

/**
 * Cut one wall into boxes. `wall` is its index in HoleDef.walls and `firstId` the id of its first
 * box. Pure and deterministic: the same def and ground give the same boxes.
 */
export function cutWall(def: WallDef, wall: number, heightAt: HeightFn, firstId = 0): WallBox[] {
  const out: WallBox[] = [];
  const t = wallThickness(def);
  const ht = t / 2;
  const top = def.height;
  if (!(top > 0) || def.path.length === 0) return out;
  const push = (x: number, z: number, heading: number, halfLength: number, bottom: number, boxTop: number) => {
    out.push({ id: firstId + out.length, wall, kind: def.kind, x, y: heightAt(x, z), z, heading, halfLength, halfThickness: ht, bottom, top: boxTop });
  };
  // Drop repeated points: a zero-length leg has no direction.
  const pts = def.path.filter((p, i) => i === 0 || Math.hypot(p.x - def.path[i - 1].x, p.z - def.path[i - 1].z) > 1e-6);
  if (pts.length === 1) {
    push(pts[0].x, pts[0].z, 0, ht, 0, top);
    return out;
  }

  /* Spans along the centerline: [from, to, bottom, top]. A plain gap removes the wall; a head
     keeps it above; a sill keeps it below. */
  const L = wallLength({ ...def, path: pts });
  const gaps = (def.openings ?? [])
    .map((o) => ({ from: Math.max(0, Math.min(o.from, o.to)), to: Math.min(L, Math.max(o.from, o.to)), sill: o.sill, head: o.head }))
    .filter((o) => o.to > o.from)
    .sort((a, b) => a.from - b.from);
  const spans: [number, number, number, number][] = [];
  // Solid wall: [0, L] less the union of the openings.
  let cursor = 0;
  for (const g of gaps) {
    if (g.from > cursor) spans.push([cursor, g.from, 0, top]);
    cursor = Math.max(cursor, g.to);
  }
  if (cursor < L) spans.push([cursor, L, 0, top]);
  for (const g of gaps) {
    if (g.sill !== undefined && g.sill > 0) spans.push([g.from, g.to, 0, Math.min(top, g.sill)]);
    if (g.head !== undefined && g.head < top) spans.push([g.from, g.to, Math.max(0, g.head), top]);
  }
  // Boxes come out in order along the wall, sill before lintel, so ids follow the run.
  spans.sort((p, q) => p[0] - q[0] || p[2] - q[2]);

  /* Legs: start and end arc length, direction, and how far a box runs on past a bend so the
     outside of the bend has no notch. The boxes overlap on the inside. */
  const legs: { s0: number; s1: number; ax: number; az: number; dx: number; dz: number; ext0: number; ext1: number }[] = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    legs.push({ s0: s, s1: s + len, ax: a.x, az: a.z, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len, ext0: 0, ext1: 0 });
    s += len;
  }
  for (let i = 1; i < legs.length; i++) {
    const p = legs[i - 1];
    const q = legs[i];
    const cos = Math.max(-1, Math.min(1, p.dx * q.dx + p.dz * q.dz));
    const turn = Math.acos(cos);
    // The miter on the outside of a bend lies ht·tan(turn/2) past the corner; past 90° cap it.
    const ext = ht * Math.min(1, Math.tan(turn / 2));
    p.ext1 = ext;
    q.ext0 = ext;
  }

  for (const [a0, a1, bottom, boxTop] of spans) {
    for (const leg of legs) {
      const lo = Math.max(a0, leg.s0);
      const hi = Math.min(a1, leg.s1);
      if (hi - lo <= 1e-6) continue;
      // Run past a corner only where the span itself carries on round it.
      const u0 = lo - leg.s0 - (lo <= leg.s0 + 1e-9 && a0 < leg.s0 ? leg.ext0 : 0);
      const u1 = hi - leg.s0 + (hi >= leg.s1 - 1e-9 && a1 > leg.s1 ? leg.ext1 : 0);
      const heading = dirToHeading(leg.dx, leg.dz);
      const n = Math.max(1, Math.ceil((u1 - u0) / WALL_BOX_MAX_M - 1e-9));
      const step = (u1 - u0) / n;
      for (let k = 0; k < n; k++) cutPiece(u0 + k * step, u0 + (k + 1) * step, leg, heading, bottom, boxTop);
    }
  }
  return out;

  function cutPiece(u0: number, u1: number, leg: (typeof legs)[number], heading: number, bottom: number, boxTop: number): void {
    const x0 = leg.ax + leg.dx * u0, z0 = leg.az + leg.dz * u0;
    const x1 = leg.ax + leg.dx * u1, z1 = leg.az + leg.dz * u1;
    // Halve a piece while the ground under it steps too far, so each box sits on its own ground.
    if (u1 - u0 >= 2 * WALL_BOX_MIN_M - 1e-9 && Math.abs(heightAt(x1, z1) - heightAt(x0, z0)) > WALL_STEP_M) {
      const um = (u0 + u1) / 2;
      cutPiece(u0, um, leg, heading, bottom, boxTop);
      cutPiece(um, u1, leg, heading, bottom, boxTop);
      return;
    }
    push((x0 + x1) / 2, (z0 + z1) / 2, heading, (u1 - u0) / 2, bottom, boxTop);
  }
}

/** Cut every wall of a hole, ids running on from wall to wall. */
export function cutWalls(defs: WallDef[] | undefined, heightAt: HeightFn): WallBox[] {
  const out: WallBox[] = [];
  (defs ?? []).forEach((d, i) => {
    for (const b of cutWall(d, i, heightAt, out.length)) out.push(b);
  });
  return out;
}

/** A rectangle on the ground: a box's footprint, or a tee pad. */
export interface GroundRect {
  x: number;
  z: number;
  heading: number;
  halfLength: number;
  halfThickness: number;
}

/** Distance on the ground from a point to a box's footprint; 0 inside it. */
export function wallBoxDistance(b: GroundRect, x: number, z: number): number {
  const sx = Math.sin(b.heading);
  const sz = -Math.cos(b.heading);
  const dx = x - b.x;
  const dz = z - b.z;
  const a = Math.abs(dx * sx + dz * sz) - b.halfLength;
  const c = Math.abs(-dx * sz + dz * sx) - b.halfThickness;
  const qa = a > 0 ? a : 0;
  const qc = c > 0 ? c : 0;
  return Math.sqrt(qa * qa + qc * qc);
}

/** The four footprint corners, counterclockwise from the back left, as [x, z] pairs. */
export function wallBoxCorners(b: GroundRect, pad = 0): [number, number][] {
  const sx = Math.sin(b.heading);
  const sz = -Math.cos(b.heading);
  const hl = b.halfLength + pad;
  const ht = b.halfThickness + pad;
  // Right of the run is (-sz, sx).
  const rx = -sz, rz = sx;
  return [
    [b.x - sx * hl - rx * ht, b.z - sz * hl - rz * ht],
    [b.x + sx * hl - rx * ht, b.z + sz * hl - rz * ht],
    [b.x + sx * hl + rx * ht, b.z + sz * hl + rz * ht],
    [b.x - sx * hl + rx * ht, b.z - sz * hl + rz * ht],
  ];
}

/** Gap between two rectangles on the ground; 0 when they touch or overlap. */
export function rectGap(a: GroundRect, b: GroundRect): number {
  const ca = wallBoxCorners(a);
  const cb = wallBoxCorners(b);
  // Separating axes: the two rectangles' own axes.
  let apart = false;
  for (const r of [a, b]) {
    for (const [ux, uz] of [[Math.sin(r.heading), -Math.cos(r.heading)], [Math.cos(r.heading), Math.sin(r.heading)]]) {
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const [x, z] of ca) { const v = x * ux + z * uz; a0 = Math.min(a0, v); a1 = Math.max(a1, v); }
      for (const [x, z] of cb) { const v = x * ux + z * uz; b0 = Math.min(b0, v); b1 = Math.max(b1, v); }
      if (a1 < b0 || b1 < a0) apart = true;
    }
  }
  if (!apart) return 0;
  // Apart convex shapes are nearest at a corner of one or the other.
  let best = Infinity;
  for (const [x, z] of ca) best = Math.min(best, wallBoxDistance(b, x, z));
  for (const [x, z] of cb) best = Math.min(best, wallBoxDistance(a, x, z));
  return best;
}

/**
 * A bucket grid over the box footprints for wallsNear. Each box sits in every bucket its footprint's
 * bounding box touches; a query visits the buckets its own square touches and tests each box
 * exactly. Queries allocate nothing: a stamp per box drops the repeats.
 */
export class WallIndex {
  readonly boxes: WallBox[];
  private readonly cell: number;
  private readonly ox: number;
  private readonly oz: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly stamp: Uint32Array;
  private query = 0;

  constructor(boxes: WallBox[], cell = 4) {
    this.boxes = boxes;
    this.cell = cell;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const box = boxes.map((b) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of wallBoxCorners(b)) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minZ = Math.min(minZ, z0); maxZ = Math.max(maxZ, z1);
      return [x0, x1, z0, z1];
    });
    if (boxes.length === 0) { minX = maxX = minZ = maxZ = 0; }
    this.ox = Math.floor(minX / cell) * cell;
    this.oz = Math.floor(minZ / cell) * cell;
    this.cols = Math.max(1, Math.floor((maxX - this.ox) / cell) + 1);
    this.rows = Math.max(1, Math.floor((maxZ - this.oz) / cell) + 1);
    const nb = this.cols * this.rows;
    const count = new Int32Array(nb + 1);
    const each = (fn: (bucket: number, i: number) => void) => {
      box.forEach(([x0, x1, z0, z1], i) => {
        const c0 = this.colOf(x0), c1 = this.colOf(x1), r0 = this.rowOf(z0), r1 = this.rowOf(z1);
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r * this.cols + c, i);
      });
    };
    each((b) => count[b + 1]++);
    for (let i = 0; i < nb; i++) count[i + 1] += count[i];
    const items = new Int32Array(count[nb]);
    const fill = new Int32Array(nb);
    each((b, i) => { items[count[b] + fill[b]++] = i; });
    this.start = count;
    this.items = items;
    this.stamp = new Uint32Array(boxes.length);
  }

  /** Fills and returns `out` with boxes whose footprint comes within `radius` of the point. */
  near(x: number, z: number, radius: number, out: WallBox[]): WallBox[] {
    out.length = 0;
    if (this.boxes.length === 0 || !(radius >= 0)) return out;
    // Every footprint lies inside the grid, so clamping the query square loses nothing.
    const c0 = Math.max(0, this.colRaw(x - radius)), c1 = Math.min(this.cols - 1, this.colRaw(x + radius));
    const r0 = Math.max(0, this.rowRaw(z - radius)), r1 = Math.min(this.rows - 1, this.rowRaw(z + radius));
    if (c0 > c1 || r0 > r1) return out;
    if (++this.query === 0xffffffff) { this.stamp.fill(0); this.query = 1; }
    const q = this.query;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const b = r * this.cols + c;
        for (let k = this.start[b]; k < this.start[b + 1]; k++) {
          const i = this.items[k];
          if (this.stamp[i] === q) continue;
          this.stamp[i] = q;
          const w = this.boxes[i];
          if (wallBoxDistance(w, x, z) <= radius) out.push(w);
        }
      }
    }
    return out;
  }

  private colRaw(x: number): number {
    return Math.floor((x - this.ox) / this.cell);
  }
  private rowRaw(z: number): number {
    return Math.floor((z - this.oz) / this.cell);
  }
  private colOf(x: number): number {
    return Math.min(this.cols - 1, Math.max(0, this.colRaw(x)));
  }
  private rowOf(z: number): number {
    return Math.min(this.rows - 1, Math.max(0, this.rowRaw(z)));
  }
}
