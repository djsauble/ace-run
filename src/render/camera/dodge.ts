/**
 * Keeps a shot's camera clear of shrubs and rocks by turning it round its subject, lifting it, or
 * moving it in, whichever small move clears the view. The subject stays where it was on screen:
 * the move swings the view with the camera. The chosen move is smoothed, so the camera slides or
 * rises rather than popping, and a move already under way is kept unless another is clearly better.
 */
import { Vector3 } from 'three';
import type { HoleWorld, TreeInstance } from '../../core/types';
import { approach } from './blend';
import { crownCover, treesAround } from './canopy';
import { coverCost, framedOut, gatherClutter, hiddenCost, lensCost, screenY, type Blob } from './clutter';
import { CAM } from './config';
import { floorAt, insideTree } from './constrain';
import { copyPose, makePose, type Pose } from './shots';

export interface DodgeProfile {
  /** Turns round the subject to try (deg, either side). */
  readonly yaw: readonly number[];
  /** Lifts round the subject to try (deg). */
  readonly elev: readonly number[];
  /** Fractions of the distance to the subject to try. */
  readonly scale: readonly number[];
}

/**
 * What the aim view must keep framed: the golfer's whole motion clear of the frame's edges and of
 * the swing meter's corner (`meterSide` +1 right, -1 left), and the far end of the line low enough
 * that the hole still shows above it.
 */
export interface AimFrame {
  points: readonly Vector3[];
  meterSide: number;
  far: Vector3;
}

interface Move {
  yaw: number;
  elev: number;
  scale: number;
  /** What the move itself costs: bigger moves only win against more clutter. */
  cost: number;
  /** Steps out along each axis (signed for yaw); the search tries every other step first, then the neighbors of the best. */
  yi: number;
  ei: number;
  si: number;
  coarse: boolean;
  /** Search pass this move was last scored in. */
  seen: number;
}

const DEG = Math.PI / 180;
const movesCache = new WeakMap<DodgeProfile, Move[]>();

function movesFor(p: DodgeProfile): Move[] {
  let list = movesCache.get(p);
  if (list) return list;
  const C = CAM.clutter;
  list = [];
  const mags = [...new Set(p.yaw.map(Math.abs))].sort((a, b) => a - b);
  const elevs = [...p.elev].sort((a, b) => a - b);
  const scales = [...p.scale].sort((a, b) => b - a);
  for (const y of p.yaw) {
    for (const e of p.elev) {
      for (const s of p.scale) {
        const yi = mags.indexOf(Math.abs(y)) * Math.sign(y);
        const ei = elevs.indexOf(e);
        const si = scales.indexOf(s);
        list.push({
          yaw: y * DEG, elev: e * DEG, scale: s,
          cost: (Math.abs(y) / 10) * C.yawCost + (e / 10) * C.elevCost + ((1 - s) / 0.1) * C.scaleCost,
          yi, ei, si, coarse: yi % 2 === 0 && ei % 2 === 0 && si % 2 === 0, seen: -1,
        });
      }
    }
  }
  list.sort((a, b) => a.cost - b.cost);
  movesCache.set(p, list);
  return list;
}

const off = new Vector3();
const fdir = new Vector3();

/**
 * Turns the pose round `s`: `yaw` about the vertical, `elev` up toward overhead, then pulls the
 * camera to `scale` of its distance. The view turns by the same angles, so `s` keeps its place on
 * screen. The look point is brought nearer when it would sink into the ground.
 */
export function turnAbout(world: HoleWorld | null, pose: Pose, s: Vector3, yaw: number, elev: number, scale: number): void {
  if (yaw === 0 && elev === 0 && scale === 1) return;
  off.subVectors(pose.pos, s);
  const r = off.length();
  if (r < 1e-3) return;
  const rh = Math.hypot(off.x, off.z);
  const a0 = Math.atan2(off.y, rh);
  const a1 = Math.min(75 * DEG, a0 + elev);
  const h0 = Math.atan2(off.x, off.z) + yaw;
  const lift = a1 - a0;
  const rr = r * scale;
  fdir.subVectors(pose.look, pose.pos);
  pose.pos.set(s.x + Math.sin(h0) * Math.cos(a1) * rr, s.y + Math.sin(a1) * rr, s.z + Math.cos(h0) * Math.cos(a1) * rr);
  const L = fdir.length();
  if (L < 1e-6) return;
  const fh = Math.atan2(fdir.x, fdir.z) + yaw;
  const fp = Math.max(-1.3, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, fdir.y / L))) - lift));
  fdir.set(Math.sin(fh) * Math.cos(fp), Math.sin(fp), Math.cos(fh) * Math.cos(fp));
  let len = L;
  // A view tipped down meets the ground sooner. Aim short of where it does, along the same ray:
  // the director lifts a look point under the ground, which would tip the view back up.
  if (world && fp < 0) len = groundHit(world, pose.pos, fdir, len);
  pose.look.copy(pose.pos).addScaledVector(fdir, len);
  // Headings run the other way round from atan2(x, z).
  pose.heading -= yaw;
}

/** Distance along the ray, at most `len`, to just short of the first ground it meets; at least 2 m. */
function groundHit(world: HoleWorld, o: Vector3, d: Vector3, len: number): number {
  const above = (t: number) => o.y + d.y * t - (floorAt(world, o.x + d.x * t, o.z + d.z * t) + 0.15);
  if (above(len) >= 0) return len;
  let lo = 2;
  if (above(lo) < 0) return lo;
  let hi = len;
  for (let t = 2 + 3; t < len; t += 3) {
    if (above(t) < 0) {
      hi = t;
      break;
    }
    lo = t;
  }
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    if (above(mid) >= 0) lo = mid;
    else hi = mid;
  }
  return lo;
}

export class ClutterDodge {
  /** The move applied now, smoothed toward the chosen one. */
  yaw = 0;
  elev = 0;
  scale = 1;
  private pick: Move | null = null;
  private readonly blobs: Blob[] = [];
  private readonly trial = makePose();
  private frameBase = 0;
  private farBase = 0;
  private baseInCrown = false;
  private readonly crowns: TreeInstance[] = [];
  private crownBase = -1;
  private crownReach = 0;
  private groundY = 0;
  private readonly pivot = new Vector3();
  /** The view and the time of the last search, so a still shot searches once. */
  private readonly lastPos = new Vector3(Infinity, 0, 0);
  private readonly lastDir = new Vector3();
  private lastProfile: DodgeProfile | null = null;
  private sinceSearch = Infinity;
  /** Clutter cost of the shot as asked for at the last search (for tests and debugging). */
  baseCost = 0;
  /** Searches run, for tests. */
  searches = 0;

  /** Back to no move, at once. */
  reset(): void {
    this.yaw = 0;
    this.elev = 0;
    this.scale = 1;
    this.pick = null;
    this.baseCost = 0;
    this.lastProfile = null;
  }

  /**
   * Choose a move for `view` (the shot as asked, before free look) and ease toward it. `points` must
   * stay in sight; `frame` points must stay framed. Moves turn about `pivot` (default the subject).
   * With `snap`, jump straight to the choice (new shot or cut).
   */
  choose(
    world: HoleWorld, view: Pose, points: readonly Vector3[], profile: DodgeProfile, aspect: number, dt: number, snap: boolean,
    frame?: AimFrame,
    pivot?: Vector3,
  ): void {
    const C = CAM.clutter;
    this.pivot.copy(pivot ?? view.subject!);
    this.sinceSearch += dt;
    fdir.subVectors(view.look, view.pos).normalize();
    // A shot that holds still needs one search; a moving one a few a second, the smoothing between.
    const still = view.pos.distanceToSquared(this.lastPos) < 0.03 * 0.03 && fdir.dot(this.lastDir) > Math.cos(0.5 * DEG);
    if (snap || profile !== this.lastProfile || (!still && this.sinceSearch >= C.recheckS)) {
      this.search(world, view, points, profile, aspect, frame);
      this.lastPos.copy(view.pos);
      this.lastDir.copy(fdir);
      this.lastProfile = profile;
      this.sinceSearch = 0;
    }
    const best = this.pick;
    const ty = best?.yaw ?? 0, te = best?.elev ?? 0, ts = best?.scale ?? 1;
    if (snap) {
      this.yaw = ty;
      this.elev = te;
      this.scale = ts;
      return;
    }
    // Quick to get out of the way, slow to drift back.
    const step = (cur: number, to: number, rest: number) =>
      cur + (to - cur) * approach(dt, Math.abs(to - rest) > Math.abs(cur - rest) ? C.inTau : C.outTau);
    this.yaw = step(this.yaw, ty, 0);
    this.elev = step(this.elev, te, 0);
    this.scale = step(this.scale, ts, 1);
  }

  /** Apply the current move to a pose, about the pivot given to choose(). */
  apply(world: HoleWorld | null, pose: Pose): void {
    if (!pose.hasSubject || !this.active()) return;
    turnAbout(world, pose, this.pivot, this.yaw, this.elev, this.scale);
  }

  active(): boolean {
    return Math.abs(this.yaw) > 1e-5 || this.elev > 1e-5 || Math.abs(1 - this.scale) > 1e-5;
  }

  private search(
    world: HoleWorld, view: Pose, points: readonly Vector3[], profile: DodgeProfile, aspect: number,
    frame?: AimFrame,
  ): void {
    this.searches++;
    const C = CAM.clutter;
    const s = this.pivot;
    const dist = view.pos.distanceTo(s);
    const reach = Math.min(C.reachMax, Math.max(2, dist * C.reachFrac));
    // Every candidate lies within the camera's distance of the pivot; most searches find nothing.
    gatherClutter(world, view.pos.x, view.pos.z, Math.min(dist, 14) + reach, this.blobs);
    let best: Move | null = null;
    let bestTotal = Infinity;
    this.baseCost = 0;
    const pass = this.searches;
    if (this.blobs.length) {
      const moves = movesFor(profile);
      this.frameBase = frame ? framedOut(frame.points, view.pos, view.look, view.fov, aspect, frame.meterSide) : 0;
      this.farBase = frame ? screenY(frame.far, view.pos, view.look, view.fov) : 0;
      this.baseInCrown = insideTree(world, view.pos.x, view.pos.y, view.pos.z, C.crownMargin, false);
      this.crowns.length = 0;
      this.crownBase = -1;
      this.crownReach = dist + 4;
      this.groundY = floorAt(world, s.x, s.z);
      const score = (m: Move) => {
        m.seen = pass;
        // A move under way keeps going unless another is clearly better.
        const bonus = m === this.pick ? C.keep : 0;
        if (m.cost - bonus >= bestTotal) return;
        const c = this.costOf(world, view, m, points, aspect, reach, frame, bestTotal - m.cost + bonus);
        if (m === moves[0]) this.baseCost = c;
        const total = c + m.cost - bonus;
        if (total < bestTotal) {
          bestTotal = total;
          best = m;
        }
      };
      // Every other step on each axis first (cheapest first, so a clear one ends it), then the
      // move under way, then the neighbors of the best.
      for (const m of moves) {
        if (m.cost >= bestTotal) break;
        if (m.coarse) score(m);
      }
      if (this.pick && this.pick.seen !== pass && moves.includes(this.pick)) score(this.pick);
      const b = best as Move | null;
      if (b && b !== moves[0]) {
        for (const m of moves) {
          if (m.seen === pass || m.cost >= bestTotal) continue;
          if (Math.abs(m.yi - b.yi) <= 1 && Math.abs(m.ei - b.ei) <= 1 && Math.abs(m.si - b.si) <= 1) score(m);
        }
      }
    }
    const chosen = best as Move | null;
    this.pick = chosen && chosen.cost > 0 ? chosen : null;
  }

  /** What the clutter costs after move `m`; stops counting, returning Infinity, once past `bound`. */
  private costOf(
    world: HoleWorld, view: Pose, m: Move, points: readonly Vector3[], aspect: number, reach: number,
    frame: AimFrame | undefined, bound: number,
  ): number {
    const C = CAM.clutter;
    const t = copyPose(view, this.trial);
    // Only the view's direction counts here, so skip finding where it meets the ground.
    turnAbout(null, t, this.pivot, m.yaw, m.elev, m.scale);
    // The ground clamp will lift it anyway; judge it where it will be.
    const floor = floorAt(world, t.pos.x, t.pos.z) + CAM.limits.groundClearance;
    if (t.pos.y < floor) t.pos.y = floor;
    // Cheapest first, so a hopeless move is dropped early.
    let c = lensCost(this.blobs, t.pos);
    if (m.cost > 0) {
      // A move that drops the golfer's feet out of the frame, or behind the meter, is no fix. Only
      // what it makes worse counts: the shot as asked may already crop them, as in a thicket.
      if (frame) {
        c += C.frameWeight * Math.max(0, framedOut(frame.points, t.pos, t.look, t.fov, aspect, frame.meterSide) - this.frameBase);
        // A lift tips the view down and the line's far end up the screen; past a point the hole is gone.
        const fy = screenY(frame.far, t.pos, t.look, t.fov);
        c += C.farWeight * Math.max(0, fy - Math.max(C.frame.farY, this.farBase));
      }
      if (c >= bound) return Infinity;
      // Out of a shrub and into a crown is no better.
      if (insideTree(world, t.pos.x, t.pos.y, t.pos.z, 0.5, false)) c += C.lensWeight * 1.5;
      else if (!this.baseInCrown && insideTree(world, t.pos.x, t.pos.y, t.pos.z, C.crownMargin, false)) c += C.lensWeight;
    }
    if (c >= bound) return Infinity;
    c += hiddenCost(this.blobs, t.pos, points);
    if (c >= bound) return Infinity;
    c += coverCost(this.blobs, { pos: t.pos, look: t.look, fov: t.fov, aspect, points, reach });
    if (c >= bound || m.cost === 0) return c;
    // Nor is a lift over a shrub that looks down into the crowns instead: weigh what leaves it adds.
    if (this.crownBase < 0) {
      treesAround(world, (view.pos.x + this.pivot.x) / 2, (view.pos.z + this.pivot.z) / 2, view.pos.distanceTo(this.pivot) / 2 + 2, this.crowns);
      this.crownBase = this.crowns.length ? crownCover(this.crowns, view.pos, view.look, view.fov, aspect, this.groundY, this.crownReach, 4, 3) : 0;
    }
    if (this.crowns.length) {
      const cc = crownCover(this.crowns, t.pos, t.look, t.fov, aspect, this.groundY, this.crownReach, 4, 3);
      c += C.coverWeight * Math.max(0, cc - this.crownBase);
    }
    return c;
  }
}
