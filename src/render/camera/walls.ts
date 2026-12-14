/**
 * Walls for the camera (DESIGN §5, §13): the boxes of HoleWorld.walls as solid things the lens
 * stays out of and sight lines cannot pass. A railing is see-through, but a lens parked right behind
 * one sees nothing but bars, so it blocks only near the lens. Nothing here runs on a hole without
 * walls, so the camera on such a hole is exactly what it was.
 */
import { Vector3 } from 'three';
import type { HoleWorld, Vec3, WallBox } from '../../core/types';
import { rectGap, wallBoxDistance, WallIndex } from '../../course/walls';
import { CAM } from './config';

/** How a sight line meets walls. */
export interface WallSight {
  /**
   * Boxes whose top stands higher than this above their ground reach the sky: the view never goes
   * over them, only round. Infinity for real heights.
   */
  tall: number;
  /** A railing hides what lies behind it only this near the lens (m). */
  railReach: number;
  /**
   * A line passing this near a pillar on either side counts as hidden (m): what it looks at has some
   * width, and a lamp post just beside a line to a golfer still stands in front of them.
   */
  pad: number;
}

/** Real heights: flights, the target view, orbits. */
export const SIGHT_REAL: WallSight = { tall: Infinity, railReach: CAM.walls.railReach, pad: 0 };

/** Real heights, for a disc: a line just grazing a post leaves half of it hidden. */
export const SIGHT_DISC: WallSight = { tall: Infinity, railReach: CAM.walls.railReach, pad: CAM.walls.discPad };

/**
 * At the lie: the camera looks over a low wall and goes round a high one, so a high wall counts as
 * reaching the sky. Read with lieWalls' boxes, where a high wall is whole.
 */
export const SIGHT_LIE: WallSight = { tall: CAM.walls.lookOver, railReach: CAM.walls.railReach, pad: CAM.walls.bodyPad };

/** A post, a pier, or a standing stone: narrow enough to slip between the lines to a golfer's points. */
function pillar(b: WallBox): boolean {
  return b.kind !== 'railing' && b.halfLength < 0.5 && b.halfThickness < 0.5;
}

function bottomY(b: WallBox): number {
  // A box standing on the ground is solid on down into it.
  return b.bottom > 0 ? b.y + b.bottom : -Infinity;
}

function topY(b: WallBox, tall: number): number {
  return b.top > tall ? Infinity : b.y + b.top;
}

/**
 * Distance from the point to the box (m), 0 inside. Exact for a box; `tall` raises a high box's top
 * to the sky.
 */
export function wallGap(b: WallBox, x: number, y: number, z: number, tall = Infinity): number {
  const sx = Math.sin(b.heading), sz = -Math.cos(b.heading);
  const dx = x - b.x, dz = z - b.z;
  const u = Math.abs(dx * sx + dz * sz) - b.halfLength;
  const v = Math.abs(-dx * sz + dz * sx) - b.halfThickness;
  const lo = bottomY(b), hi = topY(b, tall);
  const w = y > hi ? y - hi : y < lo ? lo - y : 0;
  const qu = u > 0 ? u : 0, qv = v > 0 ? v : 0;
  return Math.sqrt(qu * qu + qv * qv + w * w);
}

/** Nearest any box comes to the point; Infinity with none. */
export function wallsGap(boxes: readonly WallBox[], x: number, y: number, z: number, tall = Infinity): number {
  let g = Infinity;
  for (const b of boxes) {
    const d = wallGap(b, x, y, z, tall);
    if (d < g) g = d;
  }
  return g;
}

/**
 * Where the segment from a to b first enters the box, grown by `pad` along the run and `padAcross`
 * across it, as a fraction of the way (0..1), or Infinity when it misses. Slabs in the box's own frame.
 */
export function segmentBox(
  w: WallBox, ax: number, ay: number, az: number, bx: number, by: number, bz: number, tall = Infinity, pad = 0, padAcross = pad,
): number {
  const sx = Math.sin(w.heading), sz = -Math.cos(w.heading);
  const pax = ax - w.x, paz = az - w.z;
  const pbx = bx - w.x, pbz = bz - w.z;
  // Along the run, across it, and up.
  T[0] = 0;
  T[1] = 1;
  if (!slab(pax * sx + paz * sz, pbx * sx + pbz * sz, w.halfLength + pad)) return Infinity;
  if (!slab(-pax * sz + paz * sx, -pbx * sz + pbz * sx, w.halfThickness + padAcross)) return Infinity;
  // Either end may be infinite: a box on the ground runs on down, a high one at the lie up to the sky.
  if (!slabRange(ay, by, bottomY(w), topY(w, tall))) return Infinity;
  return T[0];
}

/** The segment's part still inside the slabs, [T[0], T[1]]: a typed array, so the hot loops box no numbers. */
const T = new Float64Array(2);

/** Clips [T[0], T[1]] to where p runs inside -h..h; false when nothing is left. */
function slab(p0: number, p1: number, h: number): boolean {
  return slabRange(p0, p1, -h, h);
}

function slabRange(p0: number, p1: number, lo: number, hi: number): boolean {
  const d = p1 - p0;
  if (Math.abs(d) < 1e-12) return p0 >= lo && p0 <= hi;
  let ta = (lo - p0) / d, tb = (hi - p0) / d;
  if (ta > tb) { const s = ta; ta = tb; tb = s; }
  if (ta > T[0]) T[0] = ta;
  if (tb < T[1]) T[1] = tb;
  return T[0] <= T[1];
}

/**
 * True when a wall hides the point from the camera: a solid box across the line, or a railing
 * across it within `railReach` of the lens.
 */
export function wallHides(boxes: readonly WallBox[], cam: Vec3, x: number, y: number, z: number, sight: WallSight): boolean {
  const len = Math.hypot(x - cam.x, y - cam.y, z - cam.z);
  if (len < 1e-3) return false;
  for (const b of boxes) {
    const p = pillar(b);
    // A high wall at the lie (lieWalls) leaves a way past its end, or through a gateway, only with room to spare.
    const t = segmentBox(b, cam.x, cam.y, cam.z, x, y, z, sight.tall, p || b.top === Infinity ? sight.pad : 0, p ? sight.pad : 0);
    if (t === Infinity) continue;
    if (b.kind !== 'railing' || t * len < sight.railReach) return true;
  }
  return false;
}

/** The boxes of a hole as the camera sees them at the lie, and the grid to find them by. */
export interface LieWalls {
  readonly boxes: readonly WallBox[];
  wallsNear(x: number, z: number, radius: number, out: WallBox[]): WallBox[];
}

interface LieEntry extends LieWalls {
  /** The lintels (boxes over an opening) each whole box filled, for LieView to open again. */
  readonly heads: Map<WallBox, WallBox[]>;
  /** A whole box cut open at one of its doorways, by the doorway's first lintel. */
  readonly opened: Map<WallBox, WallBox[]>;
}

const lieCache = new WeakMap<HoleWorld, LieEntry>();

/**
 * At the lie a wall is judged whole: the boxes of one wall that stand over one another or side by
 * side (a sill and the lintel over it, the jambs either side) are as high as the highest of them.
 * Each straight run of a wall higher than lookOver becomes one box from the ground to the sky, its
 * windows and doorways filled: the camera never looks over a sill, under a lintel, or over the top.
 * Only a gateway, open to the sky, still lets a view through. Lower walls keep their real boxes.
 */
export function lieWalls(world: HoleWorld): LieWalls {
  return lieEntry(world);
}

function lieEntry(world: HoleWorld): LieEntry {
  let lw = lieCache.get(world);
  if (lw) return lw;
  const heads = new Map<WallBox, WallBox[]>();
  const boxes = buildLieBoxes(world.walls, heads);
  const index = new WallIndex(boxes);
  lw = { boxes, wallsNear: (x, z, r, out) => index.near(x, z, r, out), heads, opened: new Map() };
  lieCache.set(world, lw);
  return lw;
}

/** A golfer or a disc this near a whole box is standing in it (m). */
const INSIDE_M = 0.1;

/**
 * lieWalls as seen from one spot. A lie inside a whole box stands in one of its doorways, under the
 * lintel: filled, the doorway would swallow the golfer and leave the camera nothing to keep in sight.
 * That one doorway is judged by its real boxes (the lintel, the jambs reaching the sky as the rest
 * of the wall does), so the view comes through it with room to spare or round the wall. Each caller
 * keeps its own view: it holds the spot last set.
 */
export class LieView implements LieWalls {
  private base: LieEntry | null = null;
  private readonly drop: WallBox[] = [];
  private readonly add: WallBox[] = [];

  /** The walls as seen from (x, y, z): lieWalls(world) itself unless the spot stands in a doorway. */
  at(world: HoleWorld, x: number, y: number, z: number): LieWalls {
    const lw = lieEntry(world);
    this.base = lw;
    this.drop.length = 0;
    this.add.length = 0;
    if (lw.heads.size === 0) return lw;
    lw.wallsNear(x, z, INSIDE_M, near);
    for (const m of near) {
      const heads = lw.heads.get(m);
      if (!heads || wallGap(m, x, y, z) > INSIDE_M) continue;
      const parts = openAt(world, lw, m, heads, x, z);
      if (!parts) continue;
      this.drop.push(m);
      for (const p of parts) this.add.push(p);
    }
    return this.drop.length ? this : lw;
  }

  get boxes(): readonly WallBox[] {
    const out = this.base ? this.base.boxes.filter((b) => !this.drop.includes(b)) : [];
    return out.concat(this.add);
  }

  wallsNear(x: number, z: number, radius: number, out: WallBox[]): WallBox[] {
    this.base!.wallsNear(x, z, radius, out);
    if (this.drop.length === 0) return out;
    let k = 0;
    for (let i = 0; i < out.length; i++) if (!this.drop.includes(out[i])) out[k++] = out[i];
    out.length = k;
    for (const b of this.add) if (wallBoxDistance(b, x, z) <= radius) out.push(b);
    return out;
  }
}

/**
 * The whole box `m` cut open at the doorway whose lintel stands over (x, z): the run either side,
 * whole, and the lintels over the doorway. Null when no lintel stands over the spot.
 */
function openAt(world: HoleWorld, lw: LieEntry, m: WallBox, heads: readonly WallBox[], x: number, z: number): WallBox[] | null {
  const s = Math.sin(m.heading), c = Math.cos(m.heading);
  const along = (b: WallBox) => b.x * s - b.z * c;
  const u = x * s - z * c;
  let first: WallBox | null = null;
  for (const h of heads) if (Math.abs(u - along(h)) <= h.halfLength + 1e-6) first = h;
  if (!first) return null;
  // The doorway: the lintels touching the one overhead, end to end.
  let g0 = along(first) - first.halfLength, g1 = along(first) + first.halfLength;
  for (let grew = true; grew;) {
    grew = false;
    for (const h of heads) {
      const a = along(h) - h.halfLength, b = along(h) + h.halfLength;
      if (b < g0 - TOUCH_M || a > g1 + TOUCH_M || (a >= g0 && b <= g1)) continue;
      g0 = Math.min(g0, a);
      g1 = Math.max(g1, b);
      grew = true;
    }
  }
  const key = heads.find((h) => Math.abs(along(h) - h.halfLength - g0) < 1e-6) ?? first;
  let parts = lw.opened.get(key);
  if (parts !== undefined) return parts.length ? parts : null;
  const v = m.x * c + m.z * s;
  // A window, with a sill under it, is no way through: only a doorway opens.
  const gm = (g0 + g1) / 2, mx = gm * s + v * c, mz = -gm * c + v * s;
  world.wallsNear(mx, mz, 0.05, near2);
  if (wallsGap(near2, mx, first.y + 0.3, mz) <= 0) {
    lw.opened.set(key, []);
    return null;
  }
  parts = heads.filter((h) => along(h) - h.halfLength >= g0 - 1e-6 && along(h) + h.halfLength <= g1 + 1e-6);
  const u0 = along(m) - m.halfLength, u1 = along(m) + m.halfLength;
  for (const [a, b] of [[u0, g0], [g1, u1]]) {
    if (b - a < 1e-3) continue;
    const mid = (a + b) / 2;
    parts.push({ ...m, x: mid * s + v * c, z: -mid * c + v * s, halfLength: (b - a) / 2 });
  }
  lw.opened.set(key, parts);
  return parts;
}

/** Boxes of one wall nearer each other than this stand together (m). */
const TOUCH_M = 0.05;

function buildLieBoxes(walls: readonly WallBox[], heads: Map<WallBox, WallBox[]>): WallBox[] {
  const L = CAM.walls.lookOver;
  const n = walls.length;
  const high = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = walls[i];
    if (a.top > L) high[i] = 1;
    for (let j = i + 1; j < n; j++) {
      const b = walls[j];
      if (b.wall !== a.wall || (a.top <= L && b.top <= L) || rectGap(a, b) > TOUCH_M) continue;
      high[i] = 1;
      high[j] = 1;
    }
  }
  const out: WallBox[] = [];
  // High boxes grouped by wall and straight run, merged where they touch along it.
  const runs = new Map<string, { u0: number; u1: number; b: WallBox }[]>();
  for (let i = 0; i < n; i++) {
    const b = walls[i];
    if (!high[i]) {
      out.push(b);
      continue;
    }
    const s = Math.sin(b.heading), c = Math.cos(b.heading);
    const u = b.x * s - b.z * c;
    const v = b.x * c + b.z * s;
    const key = `${b.wall}:${b.heading.toFixed(5)}:${v.toFixed(2)}`;
    let run = runs.get(key);
    if (!run) runs.set(key, (run = []));
    run.push({ u0: u - b.halfLength, u1: u + b.halfLength, b });
  }
  for (const run of runs.values()) {
    run.sort((p, q) => p.u0 - q.u0);
    let k = 0;
    while (k < run.length) {
      const first = run[k].b;
      let u0 = run[k].u0, u1 = run[k].u1, ht = first.halfThickness, y = first.y;
      let m = k + 1;
      while (m < run.length && run[m].u0 <= u1 + TOUCH_M) {
        u1 = Math.max(u1, run[m].u1);
        ht = Math.max(ht, run[m].b.halfThickness);
        y = Math.min(y, run[m].b.y);
        m++;
      }
      const s = Math.sin(first.heading), c = Math.cos(first.heading);
      const u = (u0 + u1) / 2;
      const v = first.x * c + first.z * s;
      const whole: WallBox = {
        id: first.id, wall: first.wall, kind: first.kind, x: u * s + v * c, y, z: -u * c + v * s,
        heading: first.heading, halfLength: (u1 - u0) / 2, halfThickness: ht, bottom: 0, top: Infinity,
      };
      out.push(whole);
      const lintels: WallBox[] = [];
      for (let i = k; i < m; i++) if (run[i].b.bottom > 0) lintels.push(run[i].b);
      if (lintels.length) heads.set(whole, lintels);
      k = m;
    }
  }
  return out;
}

const near: WallBox[] = [];

const fwd = new Vector3();
const right = new Vector3();
const up = new Vector3();
const ray = new Vector3();
const WORLD_UP = new Vector3(0, 1, 0);

/**
 * How much of the middle third of the view, across, a wall fills within `reach` of the lens: a wall
 * seen end-on just ahead stands like a pier in front of everything. One running by at the side of
 * the frame does not count. An nx-by-ny ray grid over that middle third.
 */
export function wallCover(
  boxes: readonly WallBox[], pos: Vector3, look: Vector3, fovDeg: number, aspect: number, reach: number, nx: number, ny: number,
): number {
  fwd.subVectors(look, pos);
  if (fwd.lengthSq() < 1e-8) return 0;
  fwd.normalize();
  right.crossVectors(fwd, WORLD_UP);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  up.crossVectors(right, fwd);
  const ty = Math.tan((fovDeg * Math.PI) / 360);
  const tx = (ty * (aspect > 0 ? aspect : 16 / 9)) / 3;
  let hits = 0;
  for (let i = 0; i < nx; i++) {
    const sx = (((i + 0.5) / nx) * 2 - 1) * tx;
    for (let j = 0; j < ny; j++) {
      ray.copy(fwd).addScaledVector(right, sx).addScaledVector(up, (((j + 0.5) / ny) * 2 - 1) * ty).normalize();
      const ex = pos.x + ray.x * reach, ey = pos.y + ray.y * reach, ez = pos.z + ray.z * reach;
      for (const b of boxes) {
        // Bars do not fill a frame.
        if (b.kind === 'railing') continue;
        if (segmentBox(b, pos.x, pos.y, pos.z, ex, ey, ez) !== Infinity) {
          hits++;
          break;
        }
      }
    }
  }
  return hits / (nx * ny);
}

/**
 * How far behind the lie, along (-dx, -dz), the golfer's run-up can start before it meets a wall,
 * whole as at the lie, keeping the hard margin off it: `want` when nothing is in the way.
 */
export function clearRunUp(
  world: HoleWorld, x: number, y: number, z: number, dx: number, dz: number, want: number, walls: LieWalls = lieWalls(world),
): number {
  if (world.walls.length === 0) return want;
  const reach = want + CAM.walls.hardMargin;
  // As the camera sees walls at the lie: a run-up back through a doorway is out of its sight.
  walls.wallsNear(x - (dx * reach) / 2, z - (dz * reach) / 2, reach / 2 + 0.5, near);
  let t = 1;
  for (const b of near) {
    const f = segmentBox(b, x, y + 0.3, z, x - dx * reach, y + 0.3, z - dz * reach);
    if (f < t) t = f;
  }
  return t >= 1 ? want : Math.max(0, Math.min(want, t * reach - CAM.walls.hardMargin));
}

/**
 * Fills `out` from `pool` (starting at `k`) with `steps` points on the aim line from `from` to `to`
 * meters out, at the release's height, as far as the first wall in `walls` the line meets: what lies
 * past that wall the golfer cannot see either. Returns the next free pool index.
 */
export function aimLinePoints(
  world: HoleWorld, walls: LieWalls, x: number, y: number, z: number, dx: number, dz: number, from: number, to: number, steps: number,
  pool: Vector3[], k: number, out: Vector3[],
): number {
  const h = y + CAM.walls.line.height;
  walls.wallsNear(x + (dx * to) / 2, z + (dz * to) / 2, to / 2 + 0.5, near);
  let t = 1;
  for (const b of near) {
    if (b.kind === 'railing') continue;
    const f = segmentBox(b, x, h, z, x + dx * to, h, z + dz * to);
    if (f < t) t = f;
  }
  const stop = t * to - 0.3;
  for (let i = 1; i <= steps && k < pool.length; i++) {
    const d = from + ((to - from) * i) / steps;
    if (d > stop) break;
    const px = x + dx * d, pz = z + dz * d;
    out.push(pool[k++].set(px, Math.max(h, world.heightAt(px, pz) + 0.3), pz));
  }
  return k;
}

/**
 * Moves the point out of any box it is in or within `margin` of, by the shortest way out that is
 * clear of every box nearby: up over the top, along the run, or across it. Returns true when it moved.
 */
export function pushOutOfWalls(world: HoleWorld, p: Vector3, margin: number): boolean {
  if (world.walls.length === 0) return false;
  world.wallsNear(p.x, p.z, margin + 0.05, near);
  if (near.length === 0) return false;
  let moved = false;
  for (let pass = 0; pass < 3; pass++) {
    let hit: WallBox | null = null;
    for (const b of near) {
      if (wallGap(b, p.x, p.y, p.z) < margin - 1e-6) {
        hit = b;
        break;
      }
    }
    if (!hit) return moved;
    exitBox(world, hit, p, margin);
    moved = true;
    // The way out may reach boxes the first query did not.
    world.wallsNear(p.x, p.z, margin + 0.05, near);
  }
  return moved;
}

const cand = new Vector3();
const bestP = new Vector3();
const near2: WallBox[] = [];
let bestD = Infinity;
let bestClear = false;

/** Puts p `margin` outside box b, the shortest way that lands clear of the boxes around it. */
function exitBox(world: HoleWorld, b: WallBox, p: Vector3, margin: number): void {
  const sx = Math.sin(b.heading), sz = -Math.cos(b.heading);
  const dx = p.x - b.x, dz = p.z - b.z;
  const u = dx * sx + dz * sz;
  const v = -dx * sz + dz * sx;
  const m = margin + 1e-4;
  bestD = Infinity;
  bestClear = false;
  // Out across the run, either face; out past the nearer end; over the top; under a lintel.
  for (let k = 0; k < 3; k++) {
    const uu = k === 2 ? (u >= 0 ? b.halfLength + m : -b.halfLength - m) : u;
    const vv = k === 2 ? v : (v >= 0) === (k === 0) ? b.halfThickness + m : -b.halfThickness - m;
    exitTry(world, p, b.x + sx * uu - sz * vv, p.y, b.z + sz * uu + sx * vv, margin);
  }
  exitTry(world, p, p.x, b.y + b.top + m, p.z, margin);
  if (b.bottom > 0) exitTry(world, p, p.x, b.y + b.bottom - m, p.z, margin);
  p.copy(bestP);
}

function exitTry(world: HoleWorld, p: Vector3, x: number, y: number, z: number, margin: number): void {
  cand.set(x, y, z);
  const d = cand.distanceTo(p);
  world.wallsNear(x, z, margin + 0.05, near2);
  const clear = wallsGap(near2, x, y, z) >= margin - 1e-6;
  // A spot clear of every box beats a nearer one inside the next box along the run.
  if ((clear && !bestClear) || (clear === bestClear && d < bestD)) {
    bestD = d;
    bestClear = clear;
    bestP.copy(cand);
  }
}

/**
 * The least height at (x, z) that clears the walls around it with `clear` to spare, falling away
 * by `slope` per meter of distance from each box down to the ground: a camera with no subject to
 * keep rides up over a wall instead of stopping at its face. -Infinity with none near.
 */
export function wallFloor(world: HoleWorld, x: number, z: number, clear: number, slope: number, reach: number): number {
  if (world.walls.length === 0) return -Infinity;
  world.wallsNear(x, z, reach, near);
  let m = -Infinity;
  for (const b of near) {
    const sx = Math.sin(b.heading), sz = -Math.cos(b.heading);
    const dx = x - b.x, dz = z - b.z;
    const u = Math.max(0, Math.abs(dx * sx + dz * sz) - b.halfLength);
    const v = Math.max(0, Math.abs(-dx * sz + dz * sx) - b.halfThickness);
    const d = Math.hypot(u, v);
    // Never below the wall's own foot, so the ramp meets the ground before the reach cuts it off.
    const h = Math.max(b.y, b.y + b.top + clear - slope * Math.max(0, d - clear));
    if (h > m) m = h;
  }
  return m;
}

/** Floats per box in a WallSet. */
const WS = 12;

/**
 * Boxes gathered for one search, with what every sight test needs worked out once: a search runs
 * these tests some tens of thousands of times. The same answers as wallHides and wallsGap.
 */
export class WallSet {
  readonly boxes: WallBox[] = [];
  private d = new Float64Array(WS * 16);

  load(boxes: readonly WallBox[]): void {
    this.boxes.length = 0;
    if (this.d.length < boxes.length * WS) this.d = new Float64Array(boxes.length * WS * 2);
    const d = this.d;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      this.boxes.push(b);
      const o = i * WS;
      d[o] = b.x;
      d[o + 1] = b.z;
      d[o + 2] = Math.sin(b.heading);
      d[o + 3] = -Math.cos(b.heading);
      d[o + 4] = b.halfLength;
      d[o + 5] = b.halfThickness;
      d[o + 6] = bottomY(b);
      d[o + 7] = b.y;
      d[o + 8] = b.top;
      d[o + 9] = b.kind === 'railing' ? 1 : 0;
      d[o + 10] = pillar(b) ? 1 : 0;
      d[o + 11] = b.top === Infinity ? 1 : 0;
    }
  }

  /** As wallsGap. */
  gap(x: number, y: number, z: number): number {
    const d = this.d;
    let g = Infinity;
    for (let i = 0, o = 0; i < this.boxes.length; i++, o += WS) {
      const sx = d[o + 2], sz = d[o + 3];
      const dx = x - d[o], dz = z - d[o + 1];
      const u = Math.abs(dx * sx + dz * sz) - d[o + 4];
      const v = Math.abs(-dx * sz + dz * sx) - d[o + 5];
      const lo = d[o + 6], hi = d[o + 7] + d[o + 8];
      const w = y > hi ? y - hi : y < lo ? lo - y : 0;
      const qu = u > 0 ? u : 0, qv = v > 0 ? v : 0;
      const r = Math.sqrt(qu * qu + qv * qv + w * w);
      if (r < g) g = r;
    }
    return g;
  }

  /** As wallHides; posts and piers left out unless `pillars`. */
  hides(cam: Vec3, x: number, y: number, z: number, sight: WallSight, pillars = true): boolean {
    const ax = cam.x, ay = cam.y, az = cam.z;
    const ey = y - ay;
    const len = Math.sqrt((x - ax) * (x - ax) + ey * ey + (z - az) * (z - az));
    if (len < 1e-3) return false;
    const ex = x - ax, ez = z - az;
    const l2 = ex * ex + ez * ez;
    const d = this.d;
    for (let i = 0, o = 0; i < this.boxes.length; i++, o += WS) {
      const p = d[o + 10] === 1;
      if (p && !pillars) continue;
      const padU = p || d[o + 11] === 1 ? sight.pad : 0, padV = p ? sight.pad : 0;
      const cx = d[o], cz = d[o + 1];
      // Off the box's footprint circle on the ground: the slabs cannot meet.
      const hl = d[o + 4] + padU, ht = d[o + 5] + padV;
      const k = l2 > 1e-12 ? Math.max(0, Math.min(1, ((cx - ax) * ex + (cz - az) * ez) / l2)) : 0;
      const qx = ax + ex * k - cx, qz = az + ez * k - cz;
      if (qx * qx + qz * qz > hl * hl + ht * ht) continue;
      const sx = d[o + 2], sz = d[o + 3];
      const pax = ax - cx, paz = az - cz, pbx = x - cx, pbz = z - cz;
      T[0] = 0;
      T[1] = 1;
      if (!slab(pax * sx + paz * sz, pbx * sx + pbz * sz, hl)) continue;
      if (!slab(-pax * sz + paz * sx, -pbx * sz + pbz * sx, ht)) continue;
      const top = d[o + 8] > sight.tall ? Infinity : d[o + 7] + d[o + 8];
      if (!slabRange(ay, y, d[o + 6], top)) continue;
      if (d[o + 9] !== 1 || T[0] * len < sight.railReach) return true;
    }
    return false;
  }
}
