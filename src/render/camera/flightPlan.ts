/**
 * Per-throw camera data, built once per ThrowResult. Everything the flight shot reads is smoothed
 * here, sample by sample at the throw's own rate, so the flight camera is a pure function of time
 * since release: the same at any frame rate, scrubbable, and calm when the disc bounces or stops.
 */
import { Vector3 } from 'three';
import { angleDiff, dirToHeading, headingToDir } from '../../core/math';
import type { FlightEventType, HoleWorld, ThrowResult, TreeInstance, WallBox } from '../../core/types';
import { approach, smootherstep } from './blend';
import { clutterGap, gatherClutter, segmentBlocked, type Blob } from './clutter';
import { CAM } from './config';
import { insideTree, surfaceY } from './constrain';
import { SIGHT_DISC, SIGHT_REAL, wallHides, wallsGap, type WallSight } from './walls';

export interface FlightPlan {
  readonly result: ThrowResult;
  readonly hz: number;
  readonly count: number;
  readonly totalTime: number;
  /** Lagged position the chase camera rides behind. */
  readonly anchor: Float32Array;
  /** Smoothed, unwrapped horizontal heading of travel. */
  readonly heading: Float32Array;
  /** Smoothed unit velocity direction. */
  readonly vdir: Float32Array;
  readonly speed: Float32Array;
  /** Smoothed disc position for the landing view to look at. */
  readonly look: Float32Array;
  /** Lightly smoothed disc position the chase looks ahead from; bounces do not jolt it. */
  readonly track: Float32Array;
  readonly release: Vector3;
  readonly releaseHeading: number;
  /** Ground height under the release. */
  readonly releaseGround: number;
  /** Seconds to the first touch of ground, water, or basket. */
  readonly tLand: number;
  /** When the swing to the landing view starts: before the landing, or at once after a trunk, rock, or wall hit. */
  readonly tSwing: number;
  /** First trunk, rock, or wall hit, or Infinity. The chase stops there. */
  readonly tHit: number;
  readonly landing: Vector3;
  /** Base position of the side-on landing camera. */
  readonly landCam: Vector3;
  /** How long the swing to the landing view takes; longer when it has far to go. */
  readonly landBlend: number;
  readonly rest: Vector3;
  /** Which side of the line the chase rides: +1 right, -1 left, 0 for the aim side. Picked once for the throw, for the side with clearer air. */
  readonly chaseSide: number;
  /**
   * Per sample, 0..1: how far the swing to the landing view rises over the walls about, so a wall
   * never stands between it and the disc for long; eased in before and out after. Null when no wall
   * comes between.
   */
  readonly overWall: Float32Array | null;
}

const LANDING_EVENTS: ReadonlySet<FlightEventType> = new Set<FlightEventType>([
  'ground', 'skip', 'roll', 'water', 'chains', 'cage', 'pole', 'band', 'holed',
]);

/** Hits that knock a disc back: the chase stops at the first. */
const HIT_EVENTS: ReadonlySet<FlightEventType> = new Set<FlightEventType>(['trunk', 'rock', 'wall']);

const cache = new WeakMap<ThrowResult, { world: HoleWorld | null; plan: FlightPlan }>();

export function flightPlan(result: ThrowResult, world: HoleWorld | null): FlightPlan {
  const hit = cache.get(result);
  if (hit && hit.world === world) return hit.plan;
  const plan = buildPlan(result, world);
  cache.set(result, { world, plan });
  return plan;
}

function buildPlan(result: ThrowResult, world: HoleWorld | null): FlightPlan {
  const F = CAM.flight;
  const n = Math.max(1, result.count);
  const hz = result.sampleHz > 0 ? result.sampleHz : 120;
  const dt = 1 / hz;
  const s = result.samples;
  const px = (i: number) => s[Math.min(n - 1, Math.max(0, i)) * 7];
  const py = (i: number) => s[Math.min(n - 1, Math.max(0, i)) * 7 + 1];
  const pz = (i: number) => s[Math.min(n - 1, Math.max(0, i)) * 7 + 2];

  const anchor = new Float32Array(n * 3);
  const heading = new Float32Array(n);
  const vdir = new Float32Array(n * 3);
  const speed = new Float32Array(n);
  const look = new Float32Array(n * 3);
  const track = new Float32Array(n * 3);

  // Velocity by central difference over about 50 ms, so single contact samples do not spike it.
  const k = Math.max(1, Math.round(0.025 * hz));
  const vel = (i: number, out: Vector3) => {
    const a = Math.max(0, i - k);
    const b = Math.min(n - 1, i + k);
    const span = Math.max(1, b - a) * dt;
    return out.set((px(b) - px(a)) / span, (py(b) - py(a)) / span, (pz(b) - pz(a)) / span);
  };

  const v = new Vector3();
  const vs = new Vector3();
  // Release heading from the first stretch of flight, robust to a slow first sample.
  const j = Math.min(n - 1, Math.max(1, Math.round(0.15 * hz)));
  let h0 = dirToHeading(px(j) - px(0), pz(j) - pz(0));
  if (Math.hypot(px(j) - px(0), pz(j) - pz(0)) < 0.05) h0 = 0;

  const aH = approach(dt, F.headingTau);
  const aXZ = approach(dt, F.anchorTauXZ);
  const aY = approach(dt, F.anchorTauY);
  const aV = approach(dt, F.vdirTau);
  const aL = approach(dt, F.lookTau);
  const aT = approach(dt, F.trackTau);
  let h = h0;
  let ax = px(0), ay = py(0), az = pz(0);
  let lx = ax, ly = ay, lz = az;
  let tx = ax, ty = ay, tz = az;
  vel(0, vs);
  let dx = Math.sin(h0), dy = 0, dz = -Math.cos(h0);
  for (let i = 0; i < n; i++) {
    vel(i, v);
    const hs = Math.hypot(v.x, v.z);
    if (hs > F.headingMinSpeed) h += aH * angleDiff(dirToHeading(v.x, v.z), h);
    heading[i] = h;
    ax += aXZ * (px(i) - ax);
    az += aXZ * (pz(i) - az);
    ay += aY * (py(i) - ay);
    anchor[i * 3] = ax;
    anchor[i * 3 + 1] = ay;
    anchor[i * 3 + 2] = az;
    vs.lerp(v, aV);
    const sp = vs.length();
    speed[i] = sp;
    if (sp > 1) {
      dx = vs.x / sp;
      dy = vs.y / sp;
      dz = vs.z / sp;
    }
    vdir[i * 3] = dx;
    vdir[i * 3 + 1] = dy;
    vdir[i * 3 + 2] = dz;
    lx += aL * (px(i) - lx);
    ly += aL * (py(i) - ly);
    lz += aL * (pz(i) - lz);
    look[i * 3] = lx;
    look[i * 3 + 1] = ly;
    look[i * 3 + 2] = lz;
    tx += aT * (px(i) - tx);
    ty += aT * (py(i) - ty);
    tz += aT * (pz(i) - tz);
    track[i * 3] = tx;
    track[i * 3 + 1] = ty;
    track[i * 3 + 2] = tz;
  }

  const totalTime = (n - 1) * dt;
  let tLand = Infinity;
  for (const e of result.events) if (LANDING_EVENTS.has(e.type) && e.t > 0.02) tLand = Math.min(tLand, e.t);
  if (result.firstGround >= 0) tLand = Math.min(tLand, result.firstGround * dt);
  if (!Number.isFinite(tLand)) tLand = totalTime;
  tLand = Math.min(tLand, totalTime);
  // A disc knocked back by a trunk or a wall would drag a chase camera round with it; go to the landing view.
  let tHit = Infinity;
  for (const e of result.events) if (HIT_EVENTS.has(e.type) && e.t < tHit) tHit = e.t;
  const tSwing = Math.max(F.hold + 0.2, Math.min(tLand - F.landLead, tHit));

  const li = Math.min(n - 1, Math.round(tLand * hz));
  const landing = new Vector3(px(li), py(li), pz(li));
  const release = new Vector3(px(0), py(0), pz(0));
  const rest = new Vector3(px(n - 1), py(n - 1), pz(n - 1));
  const releaseGround = world ? surfaceY(world, release.x, release.z) : release.y - 1;
  // Where the chase camera will be when the swing to the landing view starts.
  const si = Math.max(0, Math.min(n - 1, Math.round(tSwing * hz)));
  const sh = headingToDir(heading[si]);
  const fromX = anchor[si * 3] - sh.x * F.behind;
  const fromZ = anchor[si * 3 + 2] - sh.z * F.behind;
  // Where the disc flies while the camera swings to the landing view, for walls to be judged against.
  const path = world && world.walls.length ? swingPath(px, py, pz, si, li) : null;
  let landCam = chooseLandingCamera(world, landing, rest, heading[li], fromX, fromZ, path);
  // Knocked down by a trunk near where it lands: stay behind, back off a little, and watch it drop.
  // Swinging round to a side view would whip past the disc. Not when it drops behind a wall it
  // clipped: the side view is chosen to see past walls.
  if (Number.isFinite(tHit) && Math.hypot(landing.x - fromX, landing.z - fromZ) < F.hitHoldRange) {
    const bx = fromX - sh.x * F.hitBackOff;
    const bz = fromZ - sh.z * F.hitBackOff;
    const g = world ? surfaceY(world, bx, bz) : landing.y;
    const hold = new Vector3(bx, Math.max(g + F.landUp + 1, Math.min(anchor[si * 3 + 1] + F.above, g + 6)), bz);
    if (!world || !world.walls.length || !wallBetween(world, hold, landing, rest)) landCam = hold;
  }
  const landBlend = Math.max(F.landBlend, Math.hypot(landCam.x - fromX, landCam.z - fromZ) / F.landSwingSpeed);
  const overWall = world && world.walls.length ? overWalls(world, n, hz, px, py, pz, anchor, heading, tSwing, tHit, landBlend, landCam) : null;

  const chaseSide = world ? pickChaseSide(world, anchor, heading, n, hz, tSwing) : 0;

  return {
    chaseSide,
    overWall,
    result, hz, count: n, totalTime, anchor, heading, vdir, speed, look, track,
    release, releaseHeading: h0, releaseGround, tLand, tSwing, tHit, landing, landCam, landBlend, rest,
  };
}

/**
 * Where a wall would stand between the swing to the landing view and the disc: the swing as a
 * straight blend from behind the chase anchor to the landing camera, tested against the disc every
 * few samples, then eased both ways in time so the rise starts before the wall comes between.
 */
function overWalls(
  world: HoleWorld, n: number, hz: number, px: (i: number) => number, py: (i: number) => number, pz: (i: number) => number,
  anchor: Float32Array, heading: Float32Array, tSwing: number, tHit: number, landBlend: number, landCam: Vector3,
): Float32Array | null {
  const F = CAM.flight;
  const out = new Float32Array(n);
  const step = Math.max(1, Math.round(hz / 30));
  const ih = Number.isFinite(tHit) ? Math.min(n - 1, Math.round(tHit * hz)) : n - 1;
  let any = false;
  for (let i = Math.max(0, Math.floor(tSwing * hz)); i < n; i += step) {
    const w = smootherstep((i / hz - tSwing) / landBlend);
    if (w <= 0 || w >= 1) continue;
    const k = Math.min(i, ih);
    const d = headingToDir(heading[k]);
    lift.set(anchor[k * 3] - d.x * F.behind, anchor[k * 3 + 1] + F.above, anchor[k * 3 + 2] - d.z * F.behind).lerp(landCam, w);
    disc.set(px(i), py(i), pz(i));
    if (!wallBetweenPoints(world, lift, disc)) continue;
    any = true;
    for (let j = i; j < Math.min(n, i + step); j++) out[j] = 1;
  }
  if (!any) return null;
  const a = approach(1 / hz, CAM.walls.overTau);
  let v = 0;
  for (let i = 0; i < n; i++) out[i] = v = Math.max(out[i], v + (out[i] - v) * a);
  v = 0;
  for (let i = n - 1; i >= 0; i--) out[i] = v = Math.max(out[i], v + (out[i] - v) * a);
  return out;
}

const trees: TreeInstance[] = [];
const blobs: Blob[] = [];
const walls: WallBox[] = [];
const lift = new Vector3();
const disc = new Vector3();

/** True when a camera here sits in or right against a crown, a trunk, a shrub, a rock, or a wall. */
function crowded(world: HoleWorld, x: number, y: number, z: number): boolean {
  if (insideTree(world, x, y, z, undefined, false)) return true;
  if (nearWall(world, x, y, z)) return true;
  gatherClutter(world, x, z, CAM.clutter.lensMargin + 0.5, blobs);
  return clutterGap(blobs, x, y, z) < CAM.clutter.lensMargin;
}

/** True when a wall stands between the camera and the landing or the rest. */
function wallBetween(world: HoleWorld, cam: Vector3, landing: Vector3, rest: Vector3): boolean {
  return wallBetweenPoints(world, cam, lift.set(landing.x, landing.y + 0.3, landing.z))
    || wallBetweenPoints(world, cam, lift.set(rest.x, rest.y + 0.3, rest.z));
}

function wallBetweenPoints(world: HoleWorld, cam: Vector3, q: Vector3, sight: WallSight = SIGHT_REAL): boolean {
  const dx = q.x - cam.x, dz = q.z - cam.z;
  world.wallsNear(cam.x + dx / 2, cam.z + dz / 2, Math.hypot(dx, dz) / 2 + 0.5, walls);
  return walls.length > 0 && wallHides(walls, cam, q.x, q.y, q.z, sight);
}

const follow = new Vector3();

/**
 * True when a wall or a post hides the disc itself, lying at its rest, from where the landing camera
 * at `p` ends up once it has followed the slide there.
 */
function restHidden(world: HoleWorld, p: Vector3, landing: Vector3, rest: Vector3): boolean {
  const F = CAM.flight;
  const x = p.x + (rest.x - landing.x) * F.landFollow, z = p.z + (rest.z - landing.z) * F.landFollow;
  follow.set(x, Math.max(p.y, surfaceY(world, x, z) + F.landUp), z);
  return wallBetweenPoints(world, follow, disc.set(rest.x, rest.y + REST_Y, rest.z), SIGHT_DISC);
}

/** Height over the rest point of a disc lying on the ground that the landing camera keeps in sight (m). */
const REST_Y = 0.05;

/** True when a lens here would sit in or right against a wall. */
function nearWall(world: HoleWorld, x: number, y: number, z: number): boolean {
  if (world.walls.length === 0) return false;
  const m = CAM.walls.lensMargin;
  world.wallsNear(x, z, m, walls);
  return walls.length > 0 && wallsGap(walls, x, y, z) < m;
}

/** Count, for each side, how often a chase camera there would sit in a crown, shrub, or rock; prefer the clearer one. */
function pickChaseSide(world: HoleWorld, anchor: Float32Array, heading: Float32Array, n: number, hz: number, tEnd: number): number {
  const F = CAM.flight;
  const step = Math.max(1, Math.round(hz * 0.2));
  const end = Math.min(n - 1, Math.round(tEnd * hz));
  let right = 0;
  let left = 0;
  for (let i = Math.round(F.hold * hz); i <= end; i += step) {
    const d = headingToDir(heading[i]);
    const bx = anchor[i * 3] - d.x * F.behind;
    const bz = anchor[i * 3 + 2] - d.z * F.behind;
    const y = anchor[i * 3 + 1] + F.above;
    if (crowded(world, bx - d.z * F.side, y, bz + d.x * F.side)) right++;
    if (crowded(world, bx + d.z * F.side, y, bz - d.x * F.side)) left++;
  }
  return left < right ? -1 : right < left ? 1 : 0;
}

const SWING_SAMPLES = 6;

/** Disc positions through the swing to the landing view, from sample i0 to i1. */
function swingPath(px: (i: number) => number, py: (i: number) => number, pz: (i: number) => number, i0: number, i1: number): Vector3[] {
  const out: Vector3[] = [];
  for (let k = 1; k <= SWING_SAMPLES; k++) {
    const i = Math.round(i0 + ((i1 - i0) * k) / SWING_SAMPLES);
    out.push(new Vector3(px(i), py(i), pz(i)));
  }
  return out;
}

/**
 * Side-on spot near the landing with a clear view of the landing and the rest, and of the disc on
 * its way there when walls stand about (`path`). Right side wins ties.
 */
function chooseLandingCamera(
  world: HoleWorld | null, landing: Vector3, rest: Vector3, h: number, fromX: number, fromZ: number, path: Vector3[] | null,
): Vector3 {
  const F = CAM.flight;
  const dir = headingToDir(h);
  const rx = -dir.z;
  const rz = dir.x;
  let best: Vector3 | null = null;
  let bestScore = Infinity;
  // Frame the stretch from landing to rest; a long slide pushes the camera back to keep it in view.
  const bx = (landing.x + rest.x) / 2;
  const bz = (landing.z + rest.z) / 2;
  const slide = Math.hypot(rest.x - landing.x, rest.z - landing.z);
  const extra = Math.min(12, slide * 0.4);
  const tryAt = (x: number, z: number, up: number, base: number) => {
    const g = world ? surfaceY(world, x, z) : landing.y;
    const y = Math.max(g + F.landUp, landing.y + 0.8) + up;
    const p = new Vector3(x, y, z);
    let score = base;
    // A short swing from the chase reads better than a long one around the landing.
    const swing = Math.abs(angleDiff(Math.atan2(z - landing.z, x - landing.x), Math.atan2(fromZ - landing.z, fromX - landing.x)));
    score += (swing / Math.PI) * 4;
    if (world) {
      if (insideTree(world, x, y, z, undefined, false)) score += 10;
      // A shrub, rock, or wall at the lens fills the frame as surely as a crown does.
      gatherClutter(world, x, z, CAM.clutter.lensMargin + 0.5, blobs);
      if (clutterGap(blobs, x, y, z) < CAM.clutter.lensMargin) score += 10;
      if (nearWall(world, x, y, z)) score += 10;
      score += 5 * blockedLines(world, p, landing.x, landing.y + 0.3, landing.z);
      score += 3 * blockedLines(world, p, rest.x, rest.y + 0.3, rest.z);
      // A spot over a wall from the disc's way down loses it behind the wall as the camera swings there.
      if (path) for (const q of path) if (wallBetweenPoints(world, p, q)) score += 4 / SWING_SAMPLES;
      if (world.walls.length && restHidden(world, p, landing, rest)) score += 3;
      if (Math.hypot(rest.x - x, rest.z - z) > 30) score += 2;
    }
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  };
  for (const side of [1, -1]) {
    for (const d0 of F.landDists) {
      const d = d0 + extra;
      tryAt(bx + rx * side * d + dir.x * F.landAhead, bz + rz * side * d + dir.z * F.landAhead, 0, (d - F.landDists[0]) * 0.05 + (side < 0 ? 0.01 : 0));
    }
  }
  // Every side-on spot has a wall in the way, as for a disc inside a walled yard: look in from
  // nearer and higher up.
  if (world && world.walls.length && (wallBetween(world, best!, landing, rest) || restHidden(world, best!, landing, rest))) {
    for (const side of [1, -1, 0]) {
      for (const d of F.wallDists) {
        for (const up of F.wallUps) {
          const x = side ? bx + rx * side * d : bx - dir.x * d;
          const z = side ? bz + rz * side * d : bz - dir.z * d;
          tryAt(x, z, up, up * F.wallUpCost);
        }
      }
    }
  }
  return best!;
}

/** Number of trunk, shrub, rock, wall, and terrain blockers on the line from the camera to a point, capped at 2. */
function blockedLines(world: HoleWorld, cam: Vector3, x: number, y: number, z: number): number {
  let hits = 0;
  const dx = x - cam.x;
  const dz = z - cam.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.5) return 0;
  const steps = Math.max(4, Math.ceil(len / 1.5));
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const sx = cam.x + dx * f;
    const sz = cam.z + dz * f;
    const sy = cam.y + (y - cam.y) * f;
    if (surfaceY(world, sx, sz) > sy) {
      hits++;
      break;
    }
  }
  world.treesNear(cam.x + dx / 2, cam.z + dz / 2, len / 2 + 0.5, trees);
  for (const t of trees) {
    // Distance from the trunk axis to the segment on the ground plane.
    const tx = t.x - cam.x;
    const tz = t.z - cam.z;
    const u = Math.max(0, Math.min(1, (tx * dx + tz * dz) / (len * len)));
    const d = Math.hypot(tx - dx * u, tz - dz * u);
    // Near the camera a trunk beside the line still fills the frame.
    const margin = 0.15 + 1.2 * Math.max(0, 1 - (u * len) / 6);
    if (d < t.trunkRadius + margin && u > 0.02 && u < 0.95) hits++;
  }
  // Shrubs and rocks low across the line hide a disc on the grass.
  gatherClutter(world, cam.x + dx / 2, cam.z + dz / 2, len / 2 + 0.5, blobs);
  if (blobs.length && segmentBlocked(blobs, cam, x, y, z)) hits++;
  if (world.walls.length) {
    world.wallsNear(cam.x + dx / 2, cam.z + dz / 2, len / 2 + 0.5, walls);
    if (walls.length && wallHides(walls, cam, x, y, z, SIGHT_REAL)) hits++;
  }
  return Math.min(2, hits);
}

/** Linear interpolation into a per-sample array of `stride` floats. */
export function sampleAt(arr: Float32Array, stride: number, plan: FlightPlan, t: number, out: number[] | Float32Array, offset = 0): void {
  const f = Math.max(0, Math.min(plan.count - 1, t * plan.hz));
  const i = Math.floor(f);
  const j = Math.min(plan.count - 1, i + 1);
  const w = f - i;
  for (let c = 0; c < stride; c++) out[offset + c] = arr[i * stride + c] * (1 - w) + arr[j * stride + c] * w;
}

/** Disc position at time t, interpolated from the throw samples. */
export function discAt(plan: FlightPlan, t: number, out: Vector3): Vector3 {
  const s = plan.result.samples;
  const f = Math.max(0, Math.min(plan.count - 1, t * plan.hz));
  const i = Math.floor(f);
  const j = Math.min(plan.count - 1, i + 1);
  const w = f - i;
  return out.set(
    s[i * 7] * (1 - w) + s[j * 7] * w,
    s[i * 7 + 1] * (1 - w) + s[j * 7 + 1] * w,
    s[i * 7 + 2] * (1 - w) + s[j * 7 + 2] * w,
  );
}
