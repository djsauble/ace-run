/**
 * Keeps a shot's camera clear of shrubs and rocks by turning it round its subject, lifting it, or
 * moving it in, whichever small move clears the view. The subject stays where it was on screen:
 * the move swings the view with the camera. The chosen move is smoothed, so the camera slides or
 * rises rather than popping, and a move already under way is kept unless another is clearly better.
 */
import { Vector3 } from 'three';
import type { HoleWorld, TreeInstance, WallBox } from '../../core/types';
import { approach } from './blend';
import { crownCover, treesAround } from './canopy';
import { coverCost, framedOut, gatherClutter, hiddenCost, lensCost, screenY, type Blob } from './clutter';
import { CAM } from './config';
import { floorAt, insideTree } from './constrain';
import { copyPose, makePose, type Pose } from './shots';
import { wallCover, WallSet, type LieWalls, type WallSight } from './walls';

export interface DodgeProfile {
  /** Turns round the subject to try (deg, either side). */
  readonly yaw: readonly number[];
  /** Lifts round the subject to try (deg). */
  readonly elev: readonly number[];
  /** Fractions of the distance to the subject to try. */
  readonly scale: readonly number[];
  /** What a move costs per 10° turned, per 10° lifted, per 10% moved in. Default CAM.clutter's. */
  readonly yawCost?: number;
  readonly elevCost?: number;
  readonly scaleCost?: number;
  /**
   * Score every move cheapest first, not every other step first: the clear moves round a wall can
   * sit between the coarse steps, past a neighbor no better than where the climb starts.
   */
  readonly full?: boolean;
  /** Wider moves to try when none of these leaves the shot in sight. */
  readonly wide?: DodgeProfile;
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
  /**
   * Read only with walls near. Points on the aim line the view must keep framed (`line`) and should
   * (`lineSoft`): a move round a wall turns the look back toward them as little as frames them. The
   * golfer's run-up, from its start to the release, which the lens keeps out of (`body`).
   */
  line?: readonly Vector3[];
  lineSoft?: readonly Vector3[];
  body?: readonly [Vector3, Vector3];
}

/**
 * What walls must leave in sight, how sight lines meet them, and how much air the lens wants from
 * them (m). `soft` points should stay in sight too, at `softWeight` per fraction hidden. With
 * `cover`, a wall standing across the middle of the frame up close counts against a view (held shots).
 */
export interface WallView {
  points: readonly Vector3[];
  soft: readonly Vector3[];
  softWeight: number;
  sight: WallSight;
  /** The boxes as this sight judges them (lieWalls at the lie); null for the hole's own. */
  source: LieWalls | null;
  lensMargin: number;
  cover: boolean;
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
  /** The moves one step or none from it on every axis, itself included, in the order of the list. */
  nb: Move[];
}

const DEG = Math.PI / 180;
/** Views tried along an ease to a new move, ends left out, to see whether a wall cuts it off. */
const PATH_STEPS = 5;
const movesCache = new WeakMap<DodgeProfile, Move[]>();
let fullPasses = 0;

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
          cost: (Math.abs(y) / 10) * (p.yawCost ?? C.yawCost) + (e / 10) * (p.elevCost ?? C.elevCost) + (Math.abs(1 - s) / 0.1) * (p.scaleCost ?? C.scaleCost),
          yi, ei, si, coarse: yi % 2 === 0 && ei % 2 === 0 && si % 2 === 0, seen: -1, nb: [],
        });
      }
    }
  }
  list.sort((a, b) => a.cost - b.cost);
  // Neighbors and the coarse steps, kept in the list's order so a search scores them as a walk of the whole list would.
  const at = new Map<string, number>();
  list.forEach((m, i) => at.set(`${m.yi},${m.ei},${m.si}`, i));
  for (const m of list) {
    const idx: number[] = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const i = at.get(`${m.yi + a},${m.ei + b},${m.si + c}`);
      if (i !== undefined) idx.push(i);
    }
    m.nb = idx.sort((x, y) => x - y).map((i) => list![i]);
  }
  coarseCache.set(list, list.filter((m) => m.coarse));
  movesCache.set(p, list);
  return list;
}

const coarseCache = new WeakMap<Move[], Move[]>();

const off = new Vector3();
const fdir = new Vector3();
const jumpFrom = new Vector3();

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

/**
 * Turns the look round the lens by `turn` about the vertical (rad, as atan2(x, z) runs), then tips
 * it up by `tilt`.
 */
function turnLook(pose: Pose, turn: number, tilt: number): void {
  let fx = pose.look.x - pose.pos.x, fy = pose.look.y - pose.pos.y, fz = pose.look.z - pose.pos.z;
  const c = Math.cos(turn), s = Math.sin(turn);
  const rx = fx * c + fz * s;
  fz = -fx * s + fz * c;
  fx = rx;
  if (tilt !== 0) {
    const hl = Math.hypot(fx, fz);
    const L = Math.hypot(hl, fy);
    if (hl > 1e-6) {
      const p = Math.max(-1.3, Math.min(1.2, Math.atan2(fy, hl) + tilt));
      const k = (L * Math.cos(p)) / hl;
      fx *= k;
      fz *= k;
      fy = L * Math.sin(p);
    }
  }
  pose.look.set(pose.pos.x + fx, pose.pos.y + fy, pose.pos.z + fz);
  pose.heading -= turn;
}

function wrap(a: number): number {
  return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

let spanLo = 0;
let spanHi = 0;

/**
 * Angles of the points seen from the lens relative to `ref`, into [spanLo, spanHi] grown from
 * [lo, hi]: bearings as atan2(x, z) runs, or with `up`, heights above the horizon.
 */
function span(pts: readonly Vector3[] | undefined, pos: Vector3, ref: number, up: boolean, lo: number, hi: number): void {
  spanLo = lo;
  spanHi = hi;
  if (!pts || pts.length === 0) return;
  // The angle grows with the tangent, so only the two extremes need one: this runs for every move tried.
  const c = up ? 1 : Math.cos(ref), s = up ? 0 : Math.sin(ref);
  let tLo = Infinity, tHi = -Infinity;
  for (const q of pts) {
    const dx = q.x - pos.x, dz = q.z - pos.z;
    let num: number, den: number;
    if (up) {
      num = q.y - pos.y;
      den = Math.sqrt(dx * dx + dz * dz);
    } else {
      num = dx * c - dz * s;
      den = dx * s + dz * c;
    }
    // Behind the lens, or straight overhead: the slow way.
    if (!(den > 1e-9)) return spanSlow(pts, pos, ref, up);
    const t = num / den;
    if (t < tLo) tLo = t;
    if (t > tHi) tHi = t;
  }
  const a = Math.atan(tLo) - (up ? ref : 0), b = Math.atan(tHi) - (up ? ref : 0);
  if (a < spanLo) spanLo = a;
  if (b > spanHi) spanHi = b;
}

function spanSlow(pts: readonly Vector3[], pos: Vector3, ref: number, up: boolean): void {
  for (const q of pts) {
    const dx = q.x - pos.x, dz = q.z - pos.z;
    const r = up ? Math.atan2(q.y - pos.y, Math.hypot(dx, dz)) - ref : wrap(Math.atan2(dx, dz) - ref);
    if (r < spanLo) spanLo = r;
    if (r > spanHi) spanHi = r;
  }
}

/** The value in [lo, hi] nearest 0. */
function nearest0(lo: number, hi: number): number {
  return lo > 0 ? lo : hi < 0 ? hi : 0;
}

/**
 * The least shift of the view along one axis that brings the golfer within ±kg of its middle and
 * the aim line within -klo..khi of it. With the far line too wide to fit beside the golfer, the near
 * line alone; with that too wide, the golfer comes first, shifted as far toward the line as keeps them.
 */
function fitShift(frame: AimFrame, pos: Vector3, ref: number, up: boolean, kg: number, klo: number, khi: number): number {
  span(frame.points, pos, ref, up, Infinity, -Infinity);
  const glo = spanLo, ghi = spanHi;
  if (glo > ghi) return 0;
  // A shift t fits when every golfer angle less t lies within ±kg and every line angle within -klo..khi.
  let lo = ghi - kg, hi = glo + kg;
  if (lo > hi) return (glo + ghi) / 2;
  span(frame.line, pos, ref, up, Infinity, -Infinity);
  if (spanLo > spanHi) return nearest0(lo, hi);
  const nlo = Math.max(lo, spanHi - khi), nhi = Math.min(hi, spanLo + klo);
  if (nlo > nhi) return spanHi - khi > hi ? hi : lo;
  lo = nlo;
  hi = nhi;
  span(frame.lineSoft, pos, ref, up, spanLo, spanHi);
  const flo = Math.max(lo, spanHi - khi), fhi = Math.min(hi, spanLo + klo);
  return flo <= fhi ? nearest0(flo, fhi) : nearest0(lo, hi);
}

let reTurn = 0;
let reTilt = 0;

/**
 * The least turn and tilt of the look (into reTurn, reTilt) that bring the golfer and the aim line
 * into the frame: a move round a wall turns the view with it, and then looks across the throw; a
 * lift over one tips it down, and the line leaves the top.
 */
function reaimFor(pos: Vector3, look: Vector3, fov: number, aspect: number, frame: AimFrame): void {
  const W = CAM.walls.reaim;
  const ty = Math.tan((fov * DEG) / 2);
  const tx = ty * (aspect > 0 ? aspect : 16 / 9);
  const fx = look.x - pos.x, fy = look.y - pos.y, fz = look.z - pos.z;
  const kl = Math.atan(W.lineEdge * tx);
  reTurn = fitShift(frame, pos, Math.atan2(fx, fz), false, Math.atan(W.golferEdge * tx), kl, kl);
  // Up the screen the line's far end stops where the aim view keeps it, so the hole shows above.
  reTilt = fitShift(frame, pos, Math.atan2(fy, Math.hypot(fx, fz)), true, Math.atan(W.golferEdge * ty), Math.atan(W.lineEdge * ty), Math.atan(CAM.clutter.frame.farY * ty));
}

/** Horizontal distance from (x, z) to the segment a-b. */
function segDist(x: number, z: number, a: Vector3, b: Vector3): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const u = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2)) : 0;
  return Math.hypot(x - a.x - dx * u, z - a.z - dz * u);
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

/** Copies the points into `out`, backed by `pool`, which grows only the first time it is short. */
function copyPoints(src: readonly Vector3[], pool: Vector3[], out: Vector3[]): Vector3[] {
  out.length = 0;
  for (let i = 0; i < src.length; i++) {
    if (i >= pool.length) pool.push(new Vector3());
    out.push(pool[i].copy(src[i]));
  }
  return out;
}

export class ClutterDodge {
  /** The move applied now, smoothed toward the chosen one. */
  yaw = 0;
  elev = 0;
  scale = 1;
  /** With walls near at the lie, the look's turn back toward the aim line after the move (rad). */
  reaim = 0;
  retilt = 0;
  private pick: Move | null = null;
  /** The move applied now leaves a wall hiding what the shot shows: leave it quickly, whichever way. */
  private cutOff = false;
  /** The last search found a move that leaves everything the shot must show in sight. */
  private solved = false;
  /** The last search changed the move to ease toward. */
  private turned = false;
  /** This frame jumped straight to a new move; the camera should cut, not blend. */
  cut = false;
  /** The move eased toward before the last search changed it. */
  private held: Move | null = null;
  /** The last search was the full one of a shot holding still. */
  private settled = false;
  /** The view held still for this long (s), and a search from still is owed once it has held a while. */
  private stillFor = 0;
  private owed = false;
  /** Time since the last wide cut or snap (s), and the aim view has been cut off (s). */
  private sinceCut = Infinity;
  private hiddenFor = 0;
  private jWorld: HoleWorld | null = null;
  private readonly now: Move = { yaw: 0, elev: 0, scale: 1, cost: 0, yi: 0, ei: 0, si: 0, coarse: false, seen: -1, nb: [] };
  private readonly blobs: Blob[] = [];
  private readonly walls: WallBox[] = [];
  private readonly wallSet = new WallSet();
  private readonly trunks: TreeInstance[] = [];
  private wallView: WallView | null = null;
  private readonly trial = makePose();
  /*
   * The search under way. With walls near it is spread over frames, a few hundred moves a frame, on
   * a copy of what it was asked: the shot moves on meanwhile, and the copy keeps its scores comparable.
   */
  private job = false;
  /** The quick pass (every other step and the climb), at a cut or while the shot moves. */
  private jCoarse = false;
  /** A full search is owed once the shot holds still. */
  private refine = false;
  /** The full search of a shot holding still near walls. */
  private jStill = false;
  private jProfile: DodgeProfile | null = null;
  private jMoves: Move[] = [];
  private jPass = 0;
  private jPhase = 0;
  private jI = 0;
  private jRound = 0;
  private jFrom: Move | null = null;
  private jBest: Move | null = null;
  private jBestTotal = Infinity;
  private jReach = 0;
  private jAspect = 1;
  private readonly jView = makePose();
  private readonly jPoints: Vector3[] = [];
  private readonly jPool: Vector3[] = [];
  private jFrame: AimFrame | undefined = undefined;
  private readonly jFrameCopy = {
    points: [] as Vector3[], meterSide: 0, far: new Vector3(), line: [] as Vector3[], lineSoft: [] as Vector3[], body: [new Vector3(), new Vector3()] as [Vector3, Vector3],
  };
  private readonly jFramePool: Vector3[][] = [[], [], []];
  private sWall: WallView | null = null;
  private readonly jWall: WallView = { points: [], soft: [], softWeight: 0, sight: { tall: Infinity, railReach: 0, pad: 0 }, source: null, lensMargin: 0, cover: false };
  private readonly jWallPool: Vector3[][] = [[], []];
  private readonly sPivot = new Vector3();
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
  private readonly lastPoint = new Vector3(Infinity, 0, 0);
  private readonly lastDir = new Vector3();
  private readonly viewDir = new Vector3();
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
    this.reaim = 0;
    this.retilt = 0;
    this.pick = null;
    this.held = null;
    this.sinceCut = Infinity;
    this.hiddenFor = 0;
    this.stillFor = 0;
    this.owed = false;
    this.solved = false;
    this.job = false;
    this.refine = false;
    this.turned = false;
    this.cut = false;
    this.baseCost = 0;
    this.lastProfile = null;
  }

  /**
   * Choose a move for `view` (the shot as asked, before free look) and ease toward it. `points` must
   * stay in sight; `frame` points must stay framed. Moves turn about `pivot` (default the subject).
   * With `walls`, no wall may hide its points or come near the lens. With `snap`, jump straight to
   * the choice (new shot or cut).
   */
  choose(
    world: HoleWorld, view: Pose, points: readonly Vector3[], profile: DodgeProfile, aspect: number, dt: number, snap: boolean,
    frame?: AimFrame,
    pivot?: Vector3,
    walls?: WallView,
  ): void {
    const C = CAM.clutter;
    this.pivot.copy(pivot ?? view.subject!);
    this.wallView = walls ?? null;
    this.sinceSearch += dt;
    fdir.subVectors(view.look, view.pos).normalize();
    this.viewDir.copy(fdir);
    // A shot that holds still needs one search; a moving one a few a second, the smoothing between.
    let still = view.pos.distanceToSquared(this.lastPos) < 0.03 * 0.03 && fdir.dot(this.lastDir) > Math.cos(0.5 * DEG);
    // A wall cuts a view off at once, where a shrub only creeps into it: look more often and move
    // sooner, and look again when what it must show moves, as a disc does under a camera holding still.
    const W = this.walls.length ? CAM.walls : C;
    if (this.walls.length && walls && walls.points.length) {
      const q = walls.points[walls.points.length - 1];
      if (q.distanceToSquared(this.lastPoint) > 0.05 * 0.05) still = false;
    }
    const fresh = snap || profile !== this.lastProfile;
    this.stillFor = still && !fresh ? this.stillFor + dt : 0;
    if (!still || fresh) this.owed = false;
    let due = fresh || this.refine || (!still && this.sinceSearch >= W.recheckS);
    if (this.owed && this.stillFor >= CAM.walls.settleS && !this.job) {
      this.owed = false;
      due = true;
    }
    // A still view that had a clear move can drift onto a line grazing a post: look again when a
    // wall has come to hide what it shows.
    if (!due && this.solved && !this.job && this.walls.length && walls && this.sinceSearch >= W.recheckS && this.hiddenNow(world, view)) due = true;
    // A search under way runs on to its end unless the shot itself changed.
    if (this.job && !fresh) {
      if (this.runSearch(world, CAM.walls.budget)) this.finishSearch(world);
    } else if (due) {
      this.refine = false;
      // A full search near walls takes several frames: while the shot moves, the quick one keeps up,
      // and the full one runs once it holds still.
      this.startSearch(world, view, points, profile, aspect, frame, snap || !still);
      // Without walls, and at a cut, the search ends now; near walls it goes on over the next frames.
      const budget = this.walls.length && !snap ? CAM.walls.budget : Infinity;
      if (this.runSearch(world, budget)) this.finishSearch(world);
      this.lastPos.copy(view.pos);
      // The search leaves fdir holding a trial's view, so a still shot searches again each recheck,
      // and the camera has always moved as that makes it. A full search settles in one go and costs
      // more: remember the view itself.
      this.lastDir.copy(profile.full ? this.viewDir : fdir);
      if (walls && walls.points.length) this.lastPoint.copy(walls.points[walls.points.length - 1]);
      this.lastProfile = profile;
      this.sinceSearch = 0;
    }
    // A new move far round the other way would swing the camera through the wall it goes round:
    // cut to it instead (the director cuts with it). So does a smaller one from a view already cut
    // off: easing would keep it so. But at the lie a cut is a jolt, and a sweep of the aim can flip
    // the best move from side to side: there it cuts only when the view held is cut off and no
    // clear view lies near it, never again soon after, and a post swept past (a blink) is no reason.
    this.cut = false;
    this.sinceCut += dt;
    if (snap) this.sinceCut = 0;
    this.hiddenFor = !snap && frame && walls && this.walls.length && this.hiddenNow(world, view) ? this.hiddenFor + dt : 0;
    if (!snap && this.turned && walls && this.walls.length) {
      this.turned = false;
      const to = this.pick;
      const ty = to?.yaw ?? 0, te = to?.elev ?? 0, ts = to?.scale ?? 1;
      const turn = Math.abs(ty - this.yaw) + Math.abs(te - this.elev);
      const hidden = turn > CAM.walls.cutTurnHidden * DEG && this.hiddenNow(world, view);
      const aim = !!frame;
      if ((turn > CAM.walls.cutTurn * DEG || hidden) && this.pathHidden(world, view, ty, te, ts, !aim)) {
        let near: Move | null | undefined;
        if (!aim) this.cut = true;
        // Once the aim holds still, the view is the one a search from still picks, whatever the
        // sweep left: one cut at most, when the last is far enough behind.
        // A sweep slows to a stop at each end before it turns back: still means still a while.
        else if (this.settled && this.stillFor >= CAM.walls.settleS) this.cutOrWait(view);
        else if (!hidden && this.heldClear()) {
          this.pick = this.held;
          if (this.settled) this.owed = true;
        }
        // A clear move near the one held, reached by easing, beats a cut to the best.
        else if ((near = this.nearClear(world, view)) !== undefined) this.pick = near;
        else this.cutOrWait(view);
      }
    }
    const best = this.pick;
    const ty = best?.yaw ?? 0, te = best?.elev ?? 0, ts = best?.scale ?? 1;
    if (snap || this.cut) {
      this.yaw = ty;
      this.elev = te;
      this.scale = ts;
    } else {
      // Quick to get out of the way, slow to drift back.
      const step = (cur: number, to: number, rest: number) =>
        cur + (to - cur) * approach(dt, this.cutOff || Math.abs(to - rest) > Math.abs(cur - rest) ? W.inTau : W.outTau);
      this.yaw = step(this.yaw, ty, 0);
      this.elev = step(this.elev, te, 0);
      this.scale = step(this.scale, ts, 1);
    }
    // The look's turn back to the line follows the move as it is now, so the two never disagree.
    this.reaim = 0;
    this.retilt = 0;
    if (this.walls.length && frame?.line && this.active()) {
      const t = copyPose(view, this.trial);
      turnAbout(null, t, this.pivot, this.yaw, this.elev, this.scale);
      reaimFor(t.pos, t.look, t.fov, aspect, frame);
      this.reaim = reTurn;
      this.retilt = reTilt;
    }
  }

  /**
   * Cuts to the move picked, at the lie. A wide cut waits until the last is cutGapS behind, holding
   * the view as it is and looking again each frame: swinging round meanwhile would pass behind the wall.
   */
  private cutOrWait(view: Pose): void {
    const W = CAM.walls;
    const to = this.pick;
    const t = copyPose(view, this.trial);
    turnAbout(null, t, this.pivot, this.yaw, this.elev, this.scale);
    jumpFrom.copy(t.pos);
    copyPose(view, t);
    turnAbout(null, t, this.pivot, to?.yaw ?? 0, to?.elev ?? 0, to?.scale ?? 1);
    const wide = t.pos.distanceTo(jumpFrom) > W.cutWideM;
    // A wait never leaves the shot cut off for more than a moment.
    if (!wide || this.sinceCut >= W.cutGapS || this.hiddenFor >= W.waitHiddenS) {
      this.cut = true;
      if (wide) this.sinceCut = 0;
    } else {
      this.pick = this.held;
      this.refine = true;
    }
  }

  /**
   * The best clear move found climbing from neighbor to neighbor out from the one held, whose ease
   * from the move applied now no wall cuts off; undefined when there is none (null is no move).
   */
  private nearClear(world: HoleWorld, view: Pose): Move | null | undefined {
    const moves = this.jMoves;
    let from = this.held && moves.includes(this.held) ? this.held : moves[0];
    const total = (m: Move) =>
      this.costOf(world, this.jView, m, this.jPoints, this.jAspect, this.jReach, this.jFrame, Infinity) + m.cost;
    let best = from, bestT = total(from);
    for (let round = 0; round < CAM.walls.climb; round++) {
      for (const m of from.nb) {
        if (m === from) continue;
        const t = total(m);
        if (t < bestT) {
          bestT = t;
          best = m;
        }
      }
      if (best === from) break;
      from = best;
    }
    if (bestT - best.cost >= CAM.walls.hiddenWeight) return undefined;
    if (this.pathHidden(world, view, best.yaw, best.elev, best.scale, false)) return undefined;
    return best.cost > 0 ? best : null;
  }

  /** True when the move eased toward before the last search still leaves everything in sight, and frames it nearly as well. */
  private heldClear(): boolean {
    const h = this.held;
    const m = h ?? this.now;
    if (!h) {
      m.yaw = 0;
      m.elev = 0;
      m.scale = 1;
      m.cost = 0;
    }
    const c = this.costOf(this.jWorld!, this.jView, m, this.jPoints, this.jAspect, this.jReach, this.jFrame, Infinity);
    // Clear, and not much worse framed than the best: a view that crops the golfer is no keeper.
    return c < CAM.walls.hiddenWeight && c + m.cost < this.jBestTotal + CAM.walls.holdWorse;
  }

  /** True when the ease from the move applied now to the given one passes views a wall cuts off; posts count with `pillars`. */
  private pathHidden(world: HoleWorld, view: Pose, yaw: number, elev: number, scale: number, pillars: boolean): boolean {
    for (let k = 1; k < PATH_STEPS; k++) {
      const f = k / PATH_STEPS;
      if (this.hiddenNow(world, view, this.yaw + (yaw - this.yaw) * f, this.elev + (elev - this.elev) * f, this.scale + (scale - this.scale) * f, pillars)) return true;
    }
    return false;
  }

  /** True when a wall hides a point the shot must show, under the move given (default the one applied now). */
  private hiddenNow(world: HoleWorld, view: Pose, yaw = this.yaw, elev = this.elev, scale = this.scale, pillars = true): boolean {
    const t = copyPose(view, this.trial);
    turnAbout(null, t, this.pivot, yaw, elev, scale);
    const floor = floorAt(world, t.pos.x, t.pos.z) + CAM.limits.groundClearance;
    if (t.pos.y < floor) t.pos.y = floor;
    const v = this.wallView!;
    for (const q of v.points) if (this.wallSet.hides(t.pos, q.x, q.y, q.z, v.sight, pillars)) return true;
    return false;
  }

  /** Apply the current move to a pose, about the pivot given to choose(). */
  apply(world: HoleWorld | null, pose: Pose): void {
    if (!pose.hasSubject || !this.active()) return;
    turnAbout(world, pose, this.pivot, this.yaw, this.elev, this.scale);
    if (this.reaim !== 0 || this.retilt !== 0) turnLook(pose, this.reaim, this.retilt);
  }

  active(): boolean {
    return Math.abs(this.yaw) > 1e-5 || this.elev > 1e-5 || Math.abs(1 - this.scale) > 1e-5;
  }

  /** Sets up a search of `profile` for the shot as asked now. */
  private startSearch(
    world: HoleWorld, view: Pose, points: readonly Vector3[], profile: DodgeProfile, aspect: number,
    frame: AimFrame | undefined, quick: boolean,
  ): void {
    this.searches++;
    const C = CAM.clutter;
    this.jWorld = world;
    this.sPivot.copy(this.pivot);
    copyPose(view, this.jView);
    copyPoints(points, this.jPool, this.jPoints);
    this.jFrame = frame ? this.copyFrame(frame) : undefined;
    this.sWall = this.wallView ? this.copyWall(this.wallView) : null;
    this.jAspect = aspect;
    const s = this.sPivot;
    const dist = view.pos.distanceTo(s);
    const reach = Math.min(C.reachMax, Math.max(2, dist * C.reachFrac));
    this.jReach = reach;
    // Every candidate lies within the camera's distance of the pivot; most searches find nothing.
    gatherClutter(world, view.pos.x, view.pos.z, Math.min(dist, 14) + reach, this.blobs);
    // Every candidate and every point it must see lies within this of the pivot.
    if (this.sWall && world.walls.length) (this.sWall.source ?? world).wallsNear(s.x, s.z, dist + CAM.walls.reach, this.walls);
    else this.walls.length = 0;
    this.wallSet.load(this.walls);
    // Moves round a wall are wide: they must not trade the wall for a trunk.
    if (this.walls.length) world.treesNear(s.x, s.z, dist + CAM.walls.reach, this.trunks);
    else this.trunks.length = 0;
    this.jBest = null;
    this.jBestTotal = Infinity;
    this.baseCost = 0;
    this.jProfile = profile;
    // Near walls, a quick pass picks the view at a cut or while the shot moves, and a full one follows.
    this.jCoarse = !!profile.full && quick && this.walls.length > 0;
    this.jStill = !!profile.full && !quick && this.walls.length > 0;
    if (this.jCoarse) this.refine = true;
    // Moves are shared by every dodge; a full pass marks them with an id no other search uses (and
    // not -1, which marks a move never scored), as does one near walls, which may run while another
    // dodge's does.
    this.jPass = profile.full || this.walls.length ? -1 - ++fullPasses : this.searches;
    this.jMoves = movesFor(profile);
    this.jPhase = 0;
    this.jI = 0;
    this.jRound = 0;
    this.jFrom = null;
    this.job = this.blobs.length > 0 || this.walls.length > 0;
    if (!this.job) return;
    const v = this.jView;
    const f = this.jFrame;
    this.frameBase = f ? framedOut(f.points, v.pos, v.look, v.fov, aspect, f.meterSide) : 0;
    this.farBase = f ? screenY(f.far, v.pos, v.look, v.fov) : 0;
    this.baseInCrown = insideTree(world, v.pos.x, v.pos.y, v.pos.z, C.crownMargin, false);
    this.crowns.length = 0;
    this.crownBase = -1;
    this.crownReach = dist + 4;
    this.groundY = floorAt(world, s.x, s.z);
  }

  private score(world: HoleWorld, m: Move): void {
    m.seen = this.jPass;
    // A move under way keeps going unless another is clearly better; once the shot holds still, the
    // full search picks as if from scratch, so where a sweep ends never decides where the camera rests.
    const bonus = m === this.pick && !this.jStill ? CAM.clutter.keep : 0;
    if (m.cost - bonus >= this.jBestTotal) return;
    const c = this.costOf(world, this.jView, m, this.jPoints, this.jAspect, this.jReach, this.jFrame, this.jBestTotal - m.cost + bonus);
    if (m === this.jMoves[0] && this.jMoves === movesFor(this.jProfile!)) this.baseCost = c;
    const total = c + m.cost - bonus;
    if (total < this.jBestTotal) {
      this.jBestTotal = total;
      this.jBest = m;
    }
  }

  /** Scores moves until `budget` have been tried or the search is done; true when done. */
  private runSearch(world: HoleWorld, budget: number): boolean {
    if (!this.job) return true;
    const moves = this.jMoves;
    const pass = this.jPass;
    const wide = this.jProfile!.wide;
    const full = !!(wide && moves === movesFor(wide) ? wide.full : this.jProfile!.full) && !this.jCoarse;
    // Every other step on each axis first (cheapest first, so a clear one ends it), then the
    // move under way, then the neighbors of the best.
    while (budget > 0) {
      if (this.jPhase === 0) {
        // A full pass starts from the move under way: its score bounds the rest, most of which then stop early.
        if (full && this.pick && moves.includes(this.pick)) {
          this.score(world, this.pick);
          budget--;
        }
        this.jPhase = 1;
      } else if (this.jPhase === 1) {
        const list = full ? moves : coarseCache.get(moves)!;
        const m = this.jI < list.length ? list[this.jI] : null;
        if (!m || m.cost >= this.jBestTotal) {
          this.jPhase = 2;
          continue;
        }
        this.jI++;
        if (!full || m.seen !== pass) {
          this.score(world, m);
          budget--;
        }
      } else if (this.jPhase === 2) {
        if (this.pick && this.pick.seen !== pass && moves.includes(this.pick)) {
          this.score(world, this.pick);
          budget--;
        }
        this.jPhase = 3;
        this.jFrom = null;
      } else {
        // With walls near, climb on from neighbor to neighbor while that helps: the clear moves can
        // lie far apart, and one pass would settle near the first, then creep on search after search
        // while the shot holds still.
        if (!this.jFrom) {
          const b = this.jBest;
          if (this.jRound >= (this.walls.length ? CAM.walls.climb : 1) || !b || b === moves[0]) break;
          this.jFrom = b;
          this.jI = 0;
        }
        const nb = this.jFrom.nb;
        if (this.jI >= nb.length) {
          if (this.jBest === this.jFrom) break;
          this.jRound++;
          this.jFrom = null;
          continue;
        }
        const m = nb[this.jI++];
        if (m.seen === pass || m.cost >= this.jBestTotal) continue;
        this.score(world, m);
        budget--;
      }
    }
    if (budget <= 0) return false;
    if (this.walls.length && this.jBestTotal >= CAM.walls.hiddenWeight) {
      // A quick pass that leaves the shot cut off goes on to the full one before the camera moves,
      // and a full one to the wider moves, if the shot has them.
      const wide = this.jProfile!.wide;
      if (this.jCoarse) {
        this.jCoarse = false;
        this.refine = false;
      } else if (wide && this.jMoves !== movesFor(wide)) {
        this.jMoves = movesFor(wide);
        this.jPass = -1 - ++fullPasses;
      } else {
        this.job = false;
        return true;
      }
      this.jPhase = 0;
      this.jI = 0;
      this.jRound = 0;
      this.jFrom = null;
      return this.runSearch(world, budget);
    }
    this.job = false;
    return true;
  }

  /** Takes the search's best move as the one to ease toward. */
  private finishSearch(world: HoleWorld): void {
    this.job = false;
    this.settled = this.jStill;
    const best = this.jBest;
    const was = this.pick;
    this.pick = best && best.cost > 0 ? best : null;
    if (this.pick !== was) {
      this.turned = true;
      this.held = was;
    }
    this.solved = this.jBestTotal < CAM.walls.hiddenWeight;
    // Easing back from a wide move to a smaller one can pass through views a wall cuts off.
    this.cutOff = false;
    if (this.walls.length && best !== null) {
      const n = this.now;
      n.yaw = this.yaw;
      n.elev = this.elev;
      n.scale = this.scale;
      this.cutOff = this.costOf(world, this.jView, n, this.jPoints, this.jAspect, this.jReach, this.jFrame, Infinity) >= CAM.walls.hiddenWeight;
    }
  }

  private copyFrame(f: AimFrame): AimFrame {
    const c = this.jFrameCopy;
    const P = this.jFramePool;
    copyPoints(f.points, P[0], c.points);
    c.meterSide = f.meterSide;
    c.far.copy(f.far);
    const out: AimFrame = { points: c.points, meterSide: c.meterSide, far: c.far };
    if (f.line) out.line = copyPoints(f.line, P[1], c.line);
    if (f.lineSoft) out.lineSoft = copyPoints(f.lineSoft, P[2], c.lineSoft);
    if (f.body) {
      c.body[0].copy(f.body[0]);
      c.body[1].copy(f.body[1]);
      out.body = c.body;
    }
    return out;
  }

  private copyWall(w: WallView): WallView {
    const c = this.jWall;
    copyPoints(w.points, this.jWallPool[0], c.points as Vector3[]);
    copyPoints(w.soft, this.jWallPool[1], c.soft as Vector3[]);
    c.softWeight = w.softWeight;
    c.sight = w.sight;
    c.source = w.source;
    c.lensMargin = w.lensMargin;
    c.cover = w.cover;
    return c;
  }

  /** What the clutter costs after move `m`; stops counting, returning Infinity, once past `bound`. */
  private costOf(
    world: HoleWorld, view: Pose, m: Move, points: readonly Vector3[], aspect: number, reach: number,
    frame: AimFrame | undefined, bound: number,
  ): number {
    const C = CAM.clutter;
    const t = copyPose(view, this.trial);
    // Only the view's direction counts here, so skip finding where it meets the ground.
    turnAbout(null, t, this.sPivot, m.yaw, m.elev, m.scale);
    // The ground clamp will lift it anyway; judge it where it will be.
    const floor = floorAt(world, t.pos.x, t.pos.z) + CAM.limits.groundClearance;
    if (t.pos.y < floor) t.pos.y = floor;
    const W = CAM.walls;
    // Cheapest first, so a hopeless move is dropped early.
    let c = lensCost(this.blobs, t.pos);
    if (this.walls.length) {
      c += this.wallCost(t.pos, bound - c);
      // A lens in the golfer's run-up sees nothing of them.
      const b = frame?.body;
      if (b && t.pos.y < b[1].y + W.body.up && segDist(t.pos.x, t.pos.z, b[0], b[1]) < W.body.clear) c += W.hiddenWeight;
      if (c >= bound) return Infinity;
      // A view a wall cuts off is ranked by how much it loses and what the move costs; what else
      // it shows does not matter, and working that out is most of a search's time.
      if (c >= CAM.walls.hiddenWeight) return c;
      // The look turns back toward the line only for a lens worth framing from: nothing above reads the look.
      if (frame?.line && m.cost > 0) {
        reaimFor(t.pos, t.look, t.fov, aspect, frame);
        turnLook(t, reTurn, reTilt);
      }
    }
    if (m.cost > 0) {
      // A move that drops the golfer's feet out of the frame, or behind the meter, is no fix. Only
      // what it makes worse counts: the shot as asked may already crop them, as in a thicket.
      if (frame) {
        c += C.frameWeight * Math.max(0, framedOut(frame.points, t.pos, t.look, t.fov, aspect, frame.meterSide) - this.frameBase);
        // A lift tips the view down and the line's far end up the screen; past a point the hole is gone.
        const fy = screenY(frame.far, t.pos, t.look, t.fov);
        c += C.farWeight * Math.max(0, fy - Math.max(C.frame.farY, this.farBase));
        // Round a wall, the view still looks down the line.
        if (this.walls.length && frame.line) {
          c += W.reaim.lineWeight * framedOut(frame.line, t.pos, t.look, t.fov, aspect, 0);
          if (frame.lineSoft?.length) c += W.reaim.softWeight * framedOut(frame.lineSoft, t.pos, t.look, t.fov, aspect, 0);
        }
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
    if (this.walls.length && this.sWall!.cover) {
      const k = wallCover(this.walls, t.pos, t.look, t.fov, aspect, W.coverReach, 4, 5);
      if (k > W.coverFree) c += W.coverWeight * (k - W.coverFree);
    }
    if (c >= bound || m.cost === 0) return c;
    // Nor is a lift over a shrub that looks down into the crowns instead: weigh what leaves it adds.
    if (this.crownBase < 0) {
      treesAround(world, (view.pos.x + this.sPivot.x) / 2, (view.pos.z + this.sPivot.z) / 2, view.pos.distanceTo(this.sPivot) / 2 + 2, this.crowns);
      this.crownBase = this.crowns.length ? crownCover(this.crowns, view.pos, view.look, view.fov, aspect, this.groundY, this.crownReach, 4, 3) : 0;
    }
    if (this.crowns.length) {
      const cc = crownCover(this.crowns, t.pos, t.look, t.fov, aspect, this.groundY, this.crownReach, 4, 3);
      c += C.coverWeight * Math.max(0, cc - this.crownBase);
    }
    return c;
  }

  /** True when a trunk stands across the line from the lens to q, short of q itself. */
  private trunkHides(p: Vector3, q: Vector3): boolean {
    const dx = q.x - p.x, dz = q.z - p.z;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-6) return false;
    for (const t of this.trunks) {
      if (t.archetype === 'shrub') continue;
      const tx = t.x - p.x, tz = t.z - p.z;
      const u = (tx * dx + tz * dz) / len2;
      if (u <= 0 || u >= 1) continue;
      const gx = tx - dx * u, gz = tz - dz * u;
      if (Math.sqrt(gx * gx + gz * gz) >= t.trunkRadius + 0.1) continue;
      const y = p.y + (q.y - p.y) * u;
      if (y >= t.y - 0.5 && y <= t.y + Math.min(t.height, Math.max(t.canopyBottom, 2.5))) return true;
    }
    return false;
  }

  /**
   * The lens in or near a wall, and points a wall hides. Infinity for a lens inside the hard margin,
   * or once past `bound`.
   */
  private wallCost(p: Vector3, bound: number): number {
    const W = CAM.walls;
    const v = this.sWall!;
    const g = this.wallSet.gap(p.x, p.y, p.z);
    if (g < W.hardMargin) return Infinity;
    let c = g < v.lensMargin ? CAM.clutter.lensWeight * ((v.lensMargin - g) / v.lensMargin) : 0;
    let hid = 0;
    const pts = v.points, n = pts.length;
    for (let i = 0; i < n; i++) {
      const q = pts[i];
      if (!this.wallSet.hides(p, q.x, q.y, q.z, v.sight) && !this.trunkHides(p, q)) continue;
      hid++;
      // Every hidden point costs at least this much: a move already past the best is done.
      if (c + W.hiddenWeight * (1 + hid / n) >= bound) return Infinity;
    }
    if (hid > 0) c += W.hiddenWeight * (1 + hid / n);
    const soft = v.soft, ns = soft.length;
    if (ns) {
      let k = 0;
      for (let i = 0; i < ns; i++) {
        const q = soft[i];
        if (this.wallSet.hides(p, q.x, q.y, q.z, v.sight) || this.trunkHides(p, q)) k++;
      }
      c += v.softWeight * (k / ns);
    }
    return c;
  }
}
