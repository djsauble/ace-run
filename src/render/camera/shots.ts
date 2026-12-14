/**
 * Wanted camera poses, one function per shot kind (DESIGN §13). Each is a function of the shot,
 * the hole, and a little state the director keeps, never of the frame rate.
 */
import { Vector3 } from 'three';
import { degToRad, dirToHeading, headingToDir } from '../../core/math';
import type { CameraShot, HoleWorld, TreeInstance, Vec3, WallBox } from '../../core/types';
import { smootherstep } from './blend';
import { crownCover, rayCrowns, treesAround } from './canopy';
import { clutterCost, gatherClutter, type Blob } from './clutter';
import { CAM } from './config';
import { insideTree, surfaceY, trunkSightFraction } from './constrain';
import { discAt, flightPlan, sampleAt, type FlightPlan } from './flightPlan';
import { railPoint, type HolePlan } from './holePlan';
import { SIGHT_REAL, wallFloor, wallHides, wallsGap } from './walls';

export interface Pose {
  pos: Vector3;
  look: Vector3;
  /** Vertical field of view (deg). */
  fov: number;
  /** Which way is up on screen when the camera looks straight down. */
  heading: number;
  /** What the shot is about; constraints keep it in sight. Null for scenic shots. */
  subject: Vector3 | null;
  hasSubject: boolean;
}

export function makePose(): Pose {
  return { pos: new Vector3(), look: new Vector3(), fov: 50, heading: 0, subject: new Vector3(), hasSubject: false };
}

export function copyPose(src: Pose, dst: Pose): Pose {
  dst.pos.copy(src.pos);
  dst.look.copy(src.look);
  dst.fov = src.fov;
  dst.heading = src.heading;
  dst.hasSubject = src.hasSubject;
  if (src.subject && dst.subject) dst.subject.copy(src.subject);
  return dst;
}

/** State the director keeps between frames for shots that need it. */
export interface ShotState {
  world: HoleWorld | null;
  plan: HolePlan | null;
  aspect: number;
  /** +1 puts aim cameras right of the line (right-handed backhand), -1 left. */
  aimSide: number;
  /** Smoothed aim look distance and free-look angles. */
  aimLookDist: number;
  lookYaw: number;
  lookPitch: number;
  /** Orbit start bearing and time in the orbit. */
  orbitAngle0: number;
  orbitTime: number;
  /** How far the orbit's view turns right of its target (rad), so the target sits off center. */
  orbitFrame: number;
  /** The target view's spot, chosen once per landing and line. */
  target?: { key: string; up: number; back: number; turn: number };
}

const v1 = new Vector3();
const v2 = new Vector3();
const p3 = { x: 0, y: 0, z: 0 };
const p4 = { x: 0, y: 0, z: 0 };
const arr = new Float32Array(4);

function groundAt(world: HoleWorld | null, x: number, z: number, fallback: number): number {
  return world ? surfaceY(world, x, z) : fallback;
}

/** Forward unit vector for a heading and a pitch (rad). */
function forward(h: number, pitch: number, out: Vector3): Vector3 {
  const c = Math.cos(pitch);
  return out.set(Math.sin(h) * c, Math.sin(pitch), -Math.cos(h) * c);
}

export interface AimArgs {
  lie: Vec3;
  heading: number;
  putt: boolean;
  /** Aim distance down the line (m). */
  lookDist: number;
  yaw: number;
  pitch: number;
}

/** Height of the ray from `o` along unit `d` at `t`, over the ground there, less a margin for the director's wider floor. */
function clearAt(world: HoleWorld, o: Vector3, d: Vector3, t: number): number {
  return o.y + d.y * t - surfaceY(world, o.x + d.x * t, o.z + d.z * t) - 0.3;
}

/** Distance along the ray from `o` along unit `d`, at most `len`, to a point clear of the ground. */
function clearAlong(world: HoleWorld, o: Vector3, d: Vector3, len: number): number {
  if (clearAt(world, o, d, len) >= 0) return len;
  let lo = 0, hi = len;
  for (let i = 0; i < 8; i++) {
    const m = (lo + hi) / 2;
    if (clearAt(world, o, d, m) >= 0) lo = m;
    else hi = m;
  }
  return Math.max(lo, 1);
}

/**
 * How far to the side the putt camera stands for a putt this long (m): far enough that the cage
 * stands clear of the golfer's silhouette, which a short putt needs more of.
 */
function puttSide(d: number): number {
  const P = CAM.putt;
  const apart = 1 / P.back - 1 / (P.back + d);
  const need = P.bodyHalf / P.back + P.cageHalf / (P.back + d) + Math.tan(degToRad(P.gapDeg));
  return Math.min(P.sideMax, Math.max(P.side, need / apart));
}

/**
 * Behind the lie on the aim line. The putt version sits lower and closer, off to the side, turned
 * so the golfer and the basket stand either side of the middle with the feet clear of the panel.
 */
export function aimPose(st: ShotState, a: AimArgs, out: Pose): Pose {
  const world = st.world;
  const dir = headingToDir(a.heading, p3);
  const rx = -dir.z;
  const rz = dir.x;
  const C = a.putt ? CAM.putt : CAM.aim;
  const b = world?.basket;
  const bd = a.putt ? Math.min(CAM.putt.maxDist, Math.max(CAM.putt.minDist, b ? Math.hypot(b.x - a.lie.x, b.z - a.lie.z) : 10)) : 0;
  const side = (a.putt ? puttSide(bd) : C.side) * st.aimSide;
  const x = a.lie.x - dir.x * C.back + rx * side;
  const z = a.lie.z - dir.z * C.back + rz * side;
  const gBehind = groundAt(world, x, z, a.lie.y);
  out.pos.set(x, Math.max(a.lie.y + C.up, gBehind + C.up * 0.7), z);

  let pitch: number;
  let dist: number;
  let turn = 0;
  if (a.putt) {
    const P = CAM.putt;
    // Bearings of the golfer and the basket off the line; the view turns to halfway between.
    const aG = Math.atan2(side, P.back);
    const aB = Math.atan2(side, P.back + bd);
    turn = -(aG + aB) / 2;
    const half = Math.tan(degToRad(P.fov / 2));
    const feetDepth = Math.hypot(P.back, side) * Math.cos(aG + turn);
    pitch = Math.atan2(a.lie.y - out.pos.y, feetDepth) + Math.atan(P.feetBelow * half);
    // The chains stay well inside the frame, uphill or down.
    const run = Math.hypot(P.back + bd, side);
    const chains = Math.atan2((b ? b.y : a.lie.y) + P.chainsY - out.pos.y, run * Math.cos(aB + turn));
    const keep = Math.atan(P.chainsKeep * half);
    pitch = Math.min(chains + keep, Math.max(chains - keep, pitch));
    dist = run;
  } else {
    dist = a.lookDist;
    const lx = a.lie.x + dir.x * dist;
    const lz = a.lie.z + dir.z * dist;
    const gLook = groundAt(world, lx, lz, a.lie.y);
    const rise = gLook - a.lie.y;
    pitch = degToRad(CAM.aim.pitch) + Math.atan2(rise, dist) * CAM.aim.terrainFollow;
    pitch = Math.min(degToRad(CAM.aim.pitchMax), Math.max(degToRad(CAM.aim.pitchMin), pitch));
    // Looking down a steep drop must not lift the golfer's head above the middle of the frame.
    const run = C.back - CAM.aim.stanceBack;
    const headBelow = Math.atan2(out.pos.y - (a.lie.y + CAM.aim.headY), run);
    pitch = Math.max(pitch, -headBelow + degToRad(CAM.aim.headMarginDeg));
    // Nor may looking up a hill, or down from high on a bank behind, drop the golfer lower in the
    // frame than on level ground, where the head rule above sets the pitch. The run-up starts
    // stanceBack behind the lie, on lower ground up a hill: its feet sit no lower than there. On a
    // tee pad the golfer stands at the lie's height, whatever the ground under the pad does.
    const A = CAM.aim;
    const flatPitch = Math.atan2(A.headY - A.up, run) + degToRad(A.headMarginDeg);
    const feetRoom = flatPitch - Math.atan2(-A.up, run) + degToRad(A.bodySlackDeg);
    const sx = a.lie.x - dir.x * A.stanceBack;
    const sz = a.lie.z - dir.z * A.stanceBack;
    const onPad = !world || world.surfaceAt(sx, sz) === 'tee';
    const feetY = onPad ? a.lie.y : Math.min(a.lie.y, groundAt(world, sx, sz, a.lie.y));
    pitch = Math.min(pitch, Math.atan2(feetY - out.pos.y, run) + feetRoom);
    // The ground where the view aims stays in the frame, whatever that costs the golfer.
    const far = Math.atan2(gLook - out.pos.y, dist + C.back);
    pitch = Math.max(pitch, far - Math.atan(A.farKeep * Math.tan(degToRad(A.fov / 2))));
    dist += C.back;
  }
  pitch = Math.max(-1.3, Math.min(1.2, pitch + a.pitch));
  forward(a.heading + turn + a.yaw, pitch, v1);
  // Up a hill the look point would sit in the ground, and the director would lift it, tipping the
  // view back up: aim short of the hill along the same ray. A putt's view keeps its point as it is.
  if (world && !a.putt) dist = clearAlong(world, out.pos, v1, dist);
  out.look.copy(out.pos).addScaledVector(v1, dist);
  out.fov = C.fov;
  out.heading = a.heading + turn + a.yaw;
  out.hasSubject = true;
  out.subject!.set(a.lie.x, a.lie.y + 1.3, a.lie.z);
  return out;
}

/**
 * High over the landing, looking down the aim line. A short throw gets a lower, nearer view. When
 * leaves fill the view from up there, as from a lie in the woods, the view comes down under the
 * crowns, or round to a side where the landing zone shows (targetChoice).
 */
export function targetPose(st: ShotState, shot: Extract<CameraShot, { kind: 'target' }>, out: Pose): Pose {
  const T = CAM.target;
  const L = shot.landing;
  const g = groundAt(st.world, L.x, L.z, L.y);
  const span = Math.hypot(L.x - shot.lie.x, L.z - shot.lie.z);
  const k = Math.min(1, Math.max(T.minScale, span / T.fullAt));
  out.subject!.set(L.x, g + 0.5, L.z);
  const c = targetChoice(st, shot, g, k, out.subject!);
  const dir = headingToDir(shot.heading + c.turn, p3);
  targetSpot(st, L, dir, g, c.up, c.back, out.pos);
  targetLook(st, L, dir, k, Math.min(c.up, out.pos.y - g), out.look);
  out.fov = T.fov;
  out.heading = shot.heading + c.turn;
  // The landing is the subject, so the camera keeps it in sight.
  out.hasSubject = true;
  return out;
}

/** A low view looks along the ground: aim a little past the landing, not at the far fairway. */
function targetLook(st: ShotState, L: Vec3, dir: Vec3, k: number, up: number, out: Vector3): Vector3 {
  const T = CAM.target;
  const ahead = T.ahead * k * Math.min(1, up / (T.up * k));
  const ax = L.x + dir.x * ahead;
  const az = L.z + dir.z * ahead;
  return out.set(ax, groundAt(st.world, ax, az, L.y), az);
}

const crowns: TreeInstance[] = [];
const blobs: Blob[] = [];
const subjectPts: Vector3[] = [];
const tSpot = new Vector3();
const tLook = new Vector3();
const tRay = new Vector3();

/**
 * Where the target view stands for this landing and line: the high view when it is clear,
 * otherwise the lower, nearer, or turned spot whose frame holds the fewest leaves and still sees
 * the landing. Chosen once per landing, since the shot holds still while it is up.
 */
function targetChoice(st: ShotState, shot: Extract<CameraShot, { kind: 'target' }>, g: number, k: number, subject: Vector3): { up: number; back: number; turn: number } {
  const T = CAM.target;
  const world = st.world;
  const up0 = T.up * k, back0 = T.back * k;
  if (!world) return { up: up0, back: back0, turn: 0 };
  const L = shot.landing;
  const key = `${L.x.toFixed(2)} ${L.z.toFixed(2)} ${shot.heading.toFixed(4)} ${world.courseId} ${world.number} ${st.aspect.toFixed(2)}`;
  if (st.target?.key === key) return st.target;
  treesAround(world, L.x, L.z, back0 + 4, crowns);
  const aspect = st.aspect > 0 ? st.aspect : 16 / 9;
  let best = { key, up: up0, back: back0, turn: 0 };
  let bestScore = Infinity;
  const tryAt = (up: number, back: number, turnDeg: number, pref: number) => {
    if (pref >= bestScore) return;
    const turn = degToRad(turnDeg);
    const dir = headingToDir(shot.heading + turn, p4);
    targetSpot(st, L, dir, g, up, back, tSpot);
    targetLook(st, L, dir, k, Math.min(up, tSpot.y - g), tLook);
    const dist = tSpot.distanceTo(subject);
    let score = pref + T.coverWeight * crownCover(crowns, tSpot, tLook, T.fov, aspect, g, dist + 15);
    tRay.subVectors(subject, tSpot).divideScalar(Math.max(1e-6, dist));
    if (rayCrowns(crowns, tSpot, tRay, dist - 1.5) < dist - 1.5) score += T.hiddenWeight;
    else if (trunkSightFraction(world, tSpot, subject) < 1) score += T.hiddenWeight * 0.5;
    if (insideTree(world, tSpot.x, tSpot.y, tSpot.z, 0.5, false)) score += T.hiddenWeight;
    // Shrubs and rocks near a low spot fill its frame as leaves overhead do.
    const reach = Math.min(CAM.clutter.reachMax, dist * CAM.clutter.reachFrac);
    gatherClutter(world, tSpot.x, tSpot.z, reach, blobs);
    subjectPts[0] = subject;
    score += clutterCost(blobs, { pos: tSpot, look: tLook, fov: T.fov, aspect, points: subjectPts, reach });
    if (world.walls.length) score += targetWallCost(world, tSpot, subject);
    if (score < bestScore) {
      bestScore = score;
      best = { key, up, back, turn };
    }
  };
  tryAt(up0, back0, 0, 0);
  // Clear from up high: the usual view.
  if (bestScore > T.clearEnough) {
    T.under.forEach(([u, b], i) => {
      if (u >= up0) return;
      for (const turn of T.turns) tryAt(u, Math.min(b, back0 + 2), turn, T.lowerCost * (i + 1) + (Math.abs(turn) / 60) * T.turnCost);
    });
  }
  st.target = best;
  return best;
}

const wallScratch: WallBox[] = [];

/** A target spot in or against a wall, or with one across its view of the landing, as the trees score. */
function targetWallCost(world: HoleWorld, spot: Vector3, subject: Vector3): number {
  const T = CAM.target;
  const W = CAM.walls;
  world.wallsNear((spot.x + subject.x) / 2, (spot.z + subject.z) / 2, spot.distanceTo(subject) / 2 + 1, wallScratch);
  if (wallScratch.length === 0) return 0;
  let c = 0;
  const g = wallsGap(wallScratch, spot.x, spot.y, spot.z);
  if (g < W.hardMargin) c += 2 * T.hiddenWeight;
  else if (g < W.lensMargin) c += T.hiddenWeight * ((W.lensMargin - g) / W.lensMargin);
  if (wallHides(wallScratch, spot, subject.x, subject.y, subject.z, SIGHT_REAL)) c += T.hiddenWeight;
  return c;
}

/** The target camera `back` meters short of the landing along `dir`, `up` over the higher ground. */
function targetSpot(st: ShotState, L: Vec3, dir: Vec3, g: number, up: number, back: number, out: Vector3): Vector3 {
  const x = L.x - dir.x * back;
  const z = L.z - dir.z * back;
  return out.set(x, Math.max(g, groundAt(st.world, x, z, g)) + up, z);
}

/** Straight down, the whole hole in frame, play running up the screen. */
export function mapPose(st: ShotState, out: Pose): Pose {
  const plan = st.plan;
  if (!plan) {
    out.pos.set(0, 300, 0);
    out.look.set(0, 0, 0);
    out.fov = CAM.map.fov;
    out.heading = 0;
    out.hasSubject = false;
    return out;
  }
  const tanH = Math.tan(degToRad(CAM.map.fov) / 2);
  const aspect = st.aspect > 0 ? st.aspect : 16 / 9;
  const h = Math.max(plan.mapHalfAlong / tanH, plan.mapHalfSide / (tanH * aspect)) * CAM.map.frame;
  const c = plan.mapCenter;
  const g = groundAt(st.world, c.x, c.z, 0);
  out.pos.set(c.x, Math.max(plan.mapTopY, g) + h, c.z);
  out.look.set(c.x, g, c.z);
  out.fov = CAM.map.fov;
  out.heading = plan.mapHeading;
  out.hasSubject = false;
  return out;
}

/** From near the basket, pull back down the fairway to behind the tee, looking toward the basket. */
export function flyoverPose(st: ShotState, progress: number, out: Pose): Pose {
  const plan = st.plan;
  const world = st.world;
  if (!plan || !world) return mapPose(st, out);
  const F = CAM.flyover;
  const p = Math.min(1, Math.max(0, progress));
  // Eased so it starts and settles gently, with most travel mid-sweep.
  const u = smootherstep(p);
  const L = plan.length;
  const s0 = Math.max(L * 0.5, L - F.startBefore);
  const s1 = -CAM.aim.back;
  const s = s0 + (s1 - s0) * u;
  const rail = railPoint(plan, s, p3);
  const tee = world.tees.pro;
  const bump = Math.pow(Math.sin(Math.PI * u), 1.2);
  // Rail height, eased in the second half into the aim camera's height at the tee.
  const railY = rail.y + F.startUp + F.midUp * bump;
  const endY = tee.y + CAM.aim.up + F.midUp * bump;
  const y = railY + (endY - railY) * smootherstep((u - 0.5) / 0.5);
  out.pos.set(rail.x, y, rail.z);

  const ahead = F.lookStart + (F.lookEnd - F.lookStart) * u;
  const sl = Math.min(L, s + ahead);
  const lp = railPoint(plan, sl, p4);
  const atBasket = sl >= L - 0.01;
  const ly = (atBasket ? world.basket.y + 0.9 : groundAt(world, lp.x, lp.z, lp.y) + 1.5);
  out.look.set(lp.x, ly, lp.z);
  // Near the end, settle onto the aim view from the tee.
  const settle = smootherstep((u - 0.8) / 0.2);
  if (settle > 0) {
    const d = headingToDir(tee.heading, p3);
    const pitch = degToRad(CAM.aim.pitch);
    const dist = CAM.aim.lookDist + CAM.aim.back;
    v2.set(tee.x - d.x * CAM.aim.back, tee.y + CAM.aim.up, tee.z - d.z * CAM.aim.back);
    forward(tee.heading, pitch, v1);
    v1.multiplyScalar(dist).add(v2);
    out.look.lerp(v1, settle);
  }
  out.fov = F.fovStart + (F.fovMid - F.fovStart) * bump;
  out.fov += (CAM.aim.fov - out.fov) * settle;
  out.heading = dirToHeading(out.look.x - out.pos.x, out.look.z - out.pos.z);
  out.hasSubject = false;
  return out;
}

export function holdPose(shot: Extract<CameraShot, { kind: 'hold' }>, out: Pose): Pose {
  const d = headingToDir(shot.heading, p3);
  const t = shot.target;
  out.pos.set(t.x - d.x * shot.distance, t.y + shot.height, t.z - d.z * shot.distance);
  // Look a little over the spot, so it sits low in the frame with the way on to the basket above it.
  const down = Math.atan2(shot.height, Math.max(0.1, shot.distance));
  const pitch = Math.max(-1.3, Math.min(1.2, -down + degToRad(CAM.hold.subjectBelowDeg)));
  forward(shot.heading, pitch, v1);
  out.look.copy(out.pos).addScaledVector(v1, Math.hypot(shot.distance, shot.height));
  out.fov = CAM.hold.fov;
  out.heading = shot.heading;
  out.hasSubject = true;
  out.subject!.set(t.x, t.y, t.z);
  return out;
}

export function orbitPose(st: ShotState, shot: Extract<CameraShot, { kind: 'orbit' }>, out: Pose): Pose {
  const h = st.orbitAngle0 + shot.speed * st.orbitTime;
  const d = headingToDir(h, p3);
  const t = shot.target;
  out.pos.set(t.x - d.x * shot.distance, t.y + shot.height, t.z - d.z * shot.distance);
  if (st.orbitFrame !== 0) {
    // Turned about the camera, so the target sits off center and the orbit still circles it.
    const f = headingToDir(h + st.orbitFrame, p4);
    out.look.set(out.pos.x + f.x * shot.distance, t.y, out.pos.z + f.z * shot.distance);
  } else {
    out.look.set(t.x, t.y, t.z);
  }
  out.fov = CAM.orbit.fov;
  out.heading = h + st.orbitFrame;
  out.hasSubject = true;
  out.subject!.set(t.x, t.y, t.z);
  return out;
}

const chase = makePose();
const land = makePose();
const disc = new Vector3();

/**
 * Hold behind the release, ease into a chase behind the disc looking along its travel, then swing
 * to a side-on view near the ground for the landing. Putts stay behind the golfer on the basket.
 */
export function flightPose(st: ShotState, shot: Extract<CameraShot, { kind: 'flight' }>, out: Pose): Pose {
  const F = CAM.flight;
  const plan = flightPlan(shot.result, st.world);
  const t = Math.max(0, Math.min(plan.totalTime, shot.t));
  const lieG = { x: plan.release.x, y: plan.releaseGround, z: plan.release.z };
  discAt(plan, t, disc);

  if (shot.putt) {
    aimPose(st, { lie: lieG, heading: plan.releaseHeading, putt: true, lookDist: 0, yaw: 0, pitch: 0 }, out);
    const dir = headingToDir(plan.releaseHeading, p3);
    const bd = st.world ? Math.hypot(st.world.basket.x - lieG.x, st.world.basket.z - lieG.z) : 10;
    const push = Math.min(F.puttPush, 0.08 * bd) * smootherstep(t / 1.5);
    out.pos.x += dir.x * push;
    out.pos.z += dir.z * push;
    sampleAt(plan.look, 3, plan, t, arr);
    v1.set(arr[0], arr[1], arr[2]);
    out.look.lerp(v1, 0.3);
    out.fov = CAM.putt.fov + (F.puttFovEnd - CAM.putt.fov) * smootherstep(t / 1.5);
    out.subject!.copy(disc);
    out.hasSubject = true;
    return out;
  }

  aimPose(st, { lie: lieG, heading: plan.releaseHeading, putt: false, lookDist: CAM.aim.lookDist, yaw: 0, pitch: 0 }, out);

  // Chase. It stops where the disc hits a trunk or rock, so a bounce back cannot drag it round.
  const tc = Math.min(t, plan.tHit);
  sampleAt(plan.anchor, 3, plan, tc, arr);
  const ax = arr[0], ay = arr[1], az = arr[2];
  sampleAt(plan.heading, 1, plan, tc, arr);
  const hd = headingToDir(arr[0], p3);
  const sd = F.side * (plan.chaseSide || st.aimSide);
  chase.pos.set(ax - hd.x * F.behind - hd.z * sd, ay + F.above, az - hd.z * F.behind + hd.x * sd);
  sampleAt(plan.track, 3, plan, t, arr);
  v1.set(arr[0], arr[1], arr[2]);
  sampleAt(plan.vdir, 3, plan, t, arr);
  sampleAt(plan.speed, 1, plan, t, arr, 3);
  // Look ahead only while the disc still travels the way the chase faces; a bounce back must not
  // swing the view round.
  const along = Math.max(0, Math.min(1, (arr[0] * hd.x + arr[2] * hd.z) / Math.max(1e-3, Math.hypot(arr[0], arr[2]))));
  const ahead = Math.min(F.lookAheadMax, arr[3] * F.lookAheadPerSpeed) * along;
  chase.look.set(v1.x + arr[0] * ahead, v1.y + arr[1] * ahead, v1.z + arr[2] * ahead);

  const wC = smootherstep((t - F.hold) / F.chaseIn);
  // The look turns toward the disc a little sooner than the camera moves.
  const wLook = smootherstep(t / (F.hold + F.chaseIn * 0.6));
  out.pos.lerp(chase.pos, wC);
  out.look.lerp(chase.look, wLook);
  out.fov += (F.fovChase - out.fov) * wC;

  // Landing.
  const start = plan.tSwing;
  const wL = smootherstep((t - start) / plan.landBlend);
  if (wL > 0) {
    sampleAt(plan.look, 3, plan, t, arr);
    const follow = Math.max(0, Math.min(1, (t - plan.tLand) / 0.5)) * F.landFollow;
    land.pos.copy(plan.landCam);
    land.pos.x += (arr[0] - plan.landing.x) * follow;
    land.pos.z += (arr[2] - plan.landing.z) * follow;
    if (st.world) land.pos.y = Math.max(land.pos.y, surfaceY(st.world, land.pos.x, land.pos.z) + F.landUp);
    land.look.set(arr[0], arr[1] + 0.15, arr[2]);
    // Blend straight across, but keep the camera from cutting close past the disc, where it
    // would whip round: hold it at least as far from the disc as the nearer of the two views.
    const rc = Math.hypot(out.pos.x - disc.x, out.pos.z - disc.z);
    const rl = Math.hypot(land.pos.x - disc.x, land.pos.z - disc.z);
    out.pos.lerp(land.pos, wL);
    const rmin = Math.min(rc, rl) * 0.9;
    const vx = out.pos.x - disc.x;
    const vz = out.pos.z - disc.z;
    const r = Math.hypot(vx, vz);
    if (r < rmin && rmin > 0.5) {
      const k = r > 1e-3 ? rmin / r : 0;
      out.pos.x = r > 1e-3 ? disc.x + vx * k : land.pos.x;
      out.pos.z = r > 1e-3 ? disc.z + vz * k : land.pos.z;
    }
    out.look.lerp(land.look, wL);
    out.fov += (F.fovLand - out.fov) * wL;
    // A swing across a wall goes up over it, looking down both sides, not through it or along its face.
    if (plan.overWall && st.world) {
      sampleAt(plan.overWall, 1, plan, t, arr);
      const W = CAM.walls;
      const up = arr[0] > 0 ? wallFloor(st.world, out.pos.x, out.pos.z, W.flyClear, W.flySlope, W.flyReach) - out.pos.y : 0;
      if (up > 0) out.pos.y += up * arr[0];
    }
  }
  // Lightly smoothed, so a bounce does not jolt the sight-line constraints.
  sampleAt(plan.track, 3, plan, t, arr);
  out.subject!.set(arr[0], arr[1], arr[2]);
  // Never let the disc come closer than this on the ground plane; it would whip the view round.
  const kx = out.pos.x - arr[0];
  const kz = out.pos.z - arr[2];
  const kd = Math.hypot(kx, kz);
  const minD = F.keepOut * smootherstep(t / (F.hold + F.chaseIn));
  if (kd < minD) {
    const k = kd > 1e-3 ? minD / kd : 0;
    out.pos.x = kd > 1e-3 ? arr[0] + kx * k : out.pos.x - headingToDir(plan.releaseHeading, p3).x * minD;
    out.pos.z = kd > 1e-3 ? arr[2] + kz * k : out.pos.z - p3.z * minD;
  }
  out.heading = dirToHeading(out.look.x - out.pos.x, out.look.z - out.pos.z);
  out.hasSubject = true;
  return out;
}

export function planFor(shot: Extract<CameraShot, { kind: 'flight' }>, world: HoleWorld | null): FlightPlan {
  return flightPlan(shot.result, world);
}
