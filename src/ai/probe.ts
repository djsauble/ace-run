/**
 * Caddie probes: one perfect throw of a candidate shot through the real simulator, read back as
 * where it lands and rests, what it hits on the way, and what that costs in strokes.
 *
 * Air probes stop at the first ground contact and add a per-surface slide; they cost about half
 * a full preview. Full probes are predictFlight itself, so the shot the caddie returns is exactly
 * the preview the player sees.
 */
import { clamp, dirToHeading, dist2D } from '../core/math';
import type {
  CaddieContext, DiscDef, FlightPrediction, MandoGate, RockInstance, ShotSetup, SurfaceType, TreeInstance, Vec2, Vec3, WallBox,
} from '../core/types';
import { predictFlightDetailed, PERFECT } from '../physics/predict';
import { simulateThrow } from '../physics/sim';
import { attributeScale, computeRelease, perfectSwing } from '../physics/throwModel';
import { TUNING } from '../tuning';
import { branchiness, canopyRadiusAt, expectedStrokes, type FieldInfo, wallFootLoss, wallStamp } from './field';
import { obstacleAt, obstacleRelief, RELIEF_TOUCH_M } from '../game/relief';
import { type Clip, clipBox, hasWalls, type Pass, passBox } from './walls';

export interface Probe {
  setup: ShotSetup;
  power: number;
  disc: DiscDef;
  full: boolean;
  /** Air path, x y z triples, release to landing. */
  points: Float32Array;
  count: number;
  landing: Vec3;
  rest: Vec3;
  restSurface: SurfaceType;
  /** 0 in bounds, 1 OB or water, 2 hazard. */
  restOb: 0 | 1 | 2;
  inBasket: boolean;
  /** First trunk, rock, or wall the perfect flight meets, or null. */
  blocked: Vec3 | null;
  /** First wall the perfect throw meets, in the air or after landing, or null. */
  wall: Vec3 | null;
  /** Chance a real throw strikes a branch somewhere along this flight, and where it first enters a crown. */
  canopy: number;
  canopyAt: Vec3 | null;
  /** The same for shrubs, which stop a disc dead. */
  shrub: number;
  shrubAt: Vec3 | null;
  /** The flight's first meters keep clear of every shrub, trunk, rock, and low crown; null until asked (opens). */
  startOpen: boolean | null;
  /** The flight's first meters touch a shrub, trunk, or rock, rim to bark; null until asked (startsThrough). */
  startThrough: boolean | null;
  mando: MandoGate | null;
  /** Where a penalty throw would play from. */
  relief: Vec3 | null;
  /** Horizontal distance from the lie to the rest. */
  dist: number;
  prediction: FlightPrediction | null;
  cost: number;
  /** Center and ring parts of the cost, for notes and tests. */
  parts: CostParts;
}

export interface CostParts {
  center: number;
  ring: number;
  /** Expected strokes lost to trunks beside the line, which a real throw can clip. */
  trees: number;
  /** Expected strokes lost to trunks and branches on the perfect line itself. */
  flight: number;
  /** Share of ring samples that went OB or wet, and on which side of the line (−1 left .. 1 right). */
  obShare: number;
  obSide: number;
  /** Where along the shot those samples sat: −1 short .. 1 long. */
  obLong: number;
  waterShare: number;
  extras: number;
  /** Mean ring cost on the right minus the left (strokes). Positive: misses right cost more. */
  sideBias: number;
  /** One-sigma sideways spread used for the ring (m). */
  sigmaLat: number;
  /** One-sigma distance spread (m), and the chance a throw that runs long meets a wall past the rest. */
  sigmaLong: number;
  wallLong: number;
  /** Wall strike chance beside the flight, right minus left, and how far out the likelier side's is (m). */
  wallSide: number;
  wallSideAt: number;
  /** Chance a real throw meets some wall the perfect one misses: beside, over, under, or past the rest. */
  wallAny: number;
}

const tmpTrees: TreeInstance[] = [];

export function airProbe(ctx: CaddieContext, info: FieldInfo, disc: DiscDef, setup: ShotSetup, power: number): Probe {
  const release = computeRelease({ golfer: ctx.golfer, disc, setup, swing: perfectSwing(power), lie: ctx.lie, difficulty: PERFECT, seed: 1 });
  const r = simulateThrow(ctx.world, ctx.wind, disc, release, { seed: 1, ideal: true, stopAtGround: true, sampleHz: 20, maxTime: 12 });
  const n = r.count;
  const s = r.samples;
  const points = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    points[i * 3] = s[i * 7];
    points[i * 3 + 1] = s[i * 7 + 1];
    points[i * 3 + 2] = s[i * 7 + 2];
  }
  const last = r.events[r.events.length - 1];
  const landing: Vec3 = last ? { ...last.position } : { x: s[(n - 1) * 7], y: s[(n - 1) * 7 + 1], z: s[(n - 1) * 7 + 2] };
  const wet = r.events.some((e) => e.type === 'water');
  const caught = r.rest.inBasket;
  const w = ctx.world;
  let rest: Vec3 = caught ? { ...r.rest.position } : landing;
  const wallEv = hasWalls(w) ? r.events.find((e) => e.type === 'wall') : undefined;
  let wall: Vec3 | null = wallEv ? { ...wallEv.position } : null;
  if (!wet && !caught) {
    // Slide on along the landing direction, no farther than the first wall in the way.
    const k = Math.max(0, n - 3);
    let vx = landing.x - s[k * 7];
    let vz = landing.z - s[k * 7 + 2];
    const vl = Math.hypot(vx, vz) || 1;
    vx /= vl;
    vz /= vl;
    let slide = TUNING.caddie.slideM[w.surfaceAt(landing.x, landing.z)] ?? 1;
    if (!wall && hasWalls(w)) {
      const at = firstWall(w, landing.x, landing.z, vx, vz, slide);
      if (at < slide) {
        slide = Math.max(0, at - TUNING.caddie.rimM);
        wall = { x: landing.x + vx * at, y: landing.y, z: landing.z + vz * at };
      }
    }
    const rx = landing.x + vx * slide;
    const rz = landing.z + vz * slide;
    rest = { x: rx, y: w.heightAt(rx, rz), z: rz };
  }
  const blockedEv = r.events.find((e) => e.type === 'trunk' || e.type === 'rock' || e.type === 'wall');
  return finish(ctx, info, disc, setup, power, false, points, n, landing, rest, wet, caught, blockedEv ? { ...blockedEv.position } : null, null, wall);
}

const slideWalls: WallBox[] = [];
const slideClip: Clip = { s0: 0, s1: 0 };

/** Distance to the first wall standing on the ground along a ground line, or Infinity. */
function firstWall(w: CaddieContext['world'], x: number, z: number, ux: number, uz: number, len: number): number {
  let best = Infinity;
  w.wallsNear(x + (ux * len) / 2, z + (uz * len) / 2, len / 2 + 0.5, slideWalls);
  for (let i = 0; i < slideWalls.length; i++) {
    const b = slideWalls[i];
    // A lintel 2 m up lets a sliding disc pass.
    if (b.bottom > 0.3) continue;
    if (clipBox(b, x, z, ux, uz, len, TUNING.caddie.rimM, slideClip) && slideClip.s0 < best) best = slideClip.s0;
  }
  slideWalls.length = 0;
  return best;
}

export function fullProbe(ctx: CaddieContext, info: FieldInfo, disc: DiscDef, setup: ShotSetup, power: number): Probe {
  const { prediction: p, result } = predictFlightDetailed(ctx.world, ctx.wind, ctx.golfer, disc, setup, power, ctx.lie);
  const wet = result.rest.inWater || result.events.some((e) => e.type === 'water');
  const wallEv = hasWalls(ctx.world) ? result.events.find((e) => e.type === 'wall') : undefined;
  return finish(ctx, info, disc, setup, power, true, p.points, p.count, p.landing, { ...p.rest }, wet, p.restInBasket, p.blocked, p, wallEv ? { ...wallEv.position } : null);
}

function finish(
  ctx: CaddieContext, info: FieldInfo, disc: DiscDef, setup: ShotSetup, power: number, full: boolean,
  points: Float32Array, count: number, landing: Vec3, rest: Vec3, wet: boolean, inBasket: boolean,
  blocked: Vec3 | null, prediction: FlightPrediction | null, wall: Vec3 | null = null,
): Probe {
  const w = ctx.world;
  const ob = w.obAt(rest.x, rest.z);
  const restOb: 0 | 1 | 2 = wet ? 1 : ob;
  const restSurface: SurfaceType = wet ? 'water' : w.surfaceAt(rest.x, rest.z);
  const lie = ctx.lie.position;
  const mando = mandoCrossed(ctx, points, count, rest);
  let relief: Vec3 | null = null;
  if (mando) relief = mando.dropZone ? { ...mando.dropZone } : { ...lie };
  else if (restOb === 1) relief = obRelief(ctx, points, count);
  const probe: Probe = {
    setup: { ...setup },
    power,
    disc,
    full,
    points,
    count,
    landing,
    rest,
    restSurface,
    restOb,
    inBasket,
    blocked,
    wall,
    canopy: 0,
    canopyAt: null,
    shrub: 0,
    shrubAt: null,
    startOpen: null,
    startThrough: null,
    mando,
    relief,
    dist: dist2D(lie.x, lie.z, rest.x, rest.z),
    prediction,
    cost: 0,
    parts: { center: 0, ring: 0, trees: 0, flight: 0, obShare: 0, obSide: 0, obLong: 0, waterShare: 0, extras: 0, sideBias: 0, sigmaLat: 0, sigmaLong: 0, wallLong: 0, wallSide: 0, wallSideAt: 0, wallAny: 0 },
  };
  const cx = canopyExposure(info, points, count);
  probe.canopy = cx.chance;
  probe.canopyAt = cx.at;
  probe.shrub = cx.shrubChance;
  probe.shrubAt = cx.shrubAt;
  return probe;
}

const startTrees: TreeInstance[] = [];
const startRocks: RockInstance[] = [];
const startWalls: WallBox[] = [];

/** Whether a probe's first meters are open, worked out once and only when the search asks. */
export function opens(info: FieldInfo, lie: Vec3, p: Probe): boolean {
  if (p.startOpen === null) p.startOpen = startOpen(info, lie, p.points, p.count);
  return p.startOpen;
}

/** Whether a probe's first meters go through a shrub, trunk, or rock rather than only close past it. */
export function startsThrough(info: FieldInfo, lie: Vec3, p: Probe): boolean {
  if (p.startThrough === null) p.startThrough = !startOpen(info, lie, p.points, p.count, true);
  return p.startThrough;
}

/**
 * Whether the first startM meters of an air path pass every shrub, trunk, rock, wall, and crown
 * with room to spare, or with `tight`, every shrub, trunk, rock, and wall with no room past the rim.
 * A wall counts by its bottom and top: the path may pass over a low one or under a lintel.
 */
export function startOpen(info: FieldInfo, lie: Vec3, pts: Float32Array, n: number, tight = false): boolean {
  const w = info.world;
  const c = TUNING.caddie;
  const walled = hasWalls(w);
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    const s = Math.hypot(x - lie.x, z - lie.z);
    if (s > c.startM) break;
    const room = tight ? c.rimM : c.startRoomM + c.startSpread * s + c.rimM;
    if (w.trees.length) {
      w.treesNear(x, z, info.maxCanopy + room, startTrees);
      for (let k = 0; k < startTrees.length; k++) {
        const t = startTrees[k];
        const d = Math.hypot(x - t.x, z - t.z);
        if (y > t.y + t.height + 0.1) continue;
        // A shrub is a crown from the ground up: over its shoulder the disc is clear.
        // A tree's crown is a branch-strike chance, priced on its own, not a wall to go through.
        const crown = tight && t.archetype !== 'shrub' ? 0 : canopyRadiusAt(t, y);
        if ((crown > 0 && d < crown + room) || (t.archetype !== 'shrub' && d < t.trunkRadius + room)) {
          startTrees.length = 0;
          return false;
        }
      }
      startTrees.length = 0;
    }
    w.rocksNear(x, z, room + 0.5, startRocks);
    for (let k = 0; k < startRocks.length; k++) {
      const r = startRocks[k];
      const a = r.radius + room;
      const b = r.radius * r.squash + room;
      if (((x - r.x) ** 2 + (z - r.z) ** 2) / (a * a) + ((y - r.y) ** 2) / (b * b) < 1) { startRocks.length = 0; return false; }
    }
    startRocks.length = 0;
  }
  return !walled || startClearOfWalls(info, lie, pts, n, tight);
}

const startClip: Clip = { s0: 0, s1: 0 };

/** The wall part of startOpen, swept segment by segment so a thin railing between samples still counts. */
function startClearOfWalls(info: FieldInfo, lie: Vec3, pts: Float32Array, n: number, tight: boolean): boolean {
  const w = info.world;
  const c = TUNING.caddie;
  for (let i = 1; i < n; i++) {
    const x0 = pts[(i - 1) * 3], y0 = pts[(i - 1) * 3 + 1], z0 = pts[(i - 1) * 3 + 2];
    const x1 = pts[i * 3], y1 = pts[i * 3 + 1], z1 = pts[i * 3 + 2];
    const s = Math.hypot(x0 - lie.x, z0 - lie.z);
    if (s > c.startM) break;
    // A wall is hard and square: a start needs more room past it than past a trunk.
    const room = tight ? c.rimM : c.startRoomM + c.wallStartRoomM + c.startSpread * s + c.rimM;
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 1e-6) continue;
    const ux = (x1 - x0) / len, uz = (z1 - z0) / len;
    w.wallsNear((x0 + x1) / 2, (z0 + z1) / 2, len / 2 + room, startWalls);
    for (let k = 0; k < startWalls.length; k++) {
      const b = startWalls[k];
      if (!clipBox(b, x0, z0, ux, uz, len, room, startClip)) continue;
      const ya = y0 + ((y1 - y0) * startClip.s0) / len;
      const yb = y0 + ((y1 - y0) * startClip.s1) / len;
      if (Math.min(ya, yb) > b.y + b.top + room || (b.bottom > 0 && Math.max(ya, yb) < b.y + b.bottom - room)) continue;
      startWalls.length = 0;
      return false;
    }
    startWalls.length = 0;
  }
  return true;
}

export interface CanopyExposure {
  /** Branch-strike chance in tree crowns, and the first crown entry. */
  chance: number;
  at: Vec3 | null;
  /** The same in shrubs. */
  shrubChance: number;
  shrubAt: Vec3 | null;
}

/** Branch-strike chance along an air path: the physics' per-meter hazard times meters inside each crown. */
export function canopyExposure(info: FieldInfo, pts: Float32Array, n: number): CanopyExposure {
  const w = info.world;
  if (w.trees.length === 0 || n < 2) return { chance: 0, at: null, shrubChance: 0, shrubAt: null };
  let at: Vec3 | null = null;
  let shrubAt: Vec3 | null = null;
  let shrub = 0;
  let strike = 0;
  let qx = Infinity, qz = Infinity;
  const reach = info.maxCanopy + 3.5;
  for (let i = 1; i < n; i++) {
    const x0 = pts[(i - 1) * 3], y0 = pts[(i - 1) * 3 + 1], z0 = pts[(i - 1) * 3 + 2];
    const x1 = pts[i * 3], y1 = pts[i * 3 + 1], z1 = pts[i * 3 + 2];
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
    if (Math.hypot(mx - qx, mz - qz) > 3) {
      w.treesNear(mx, mz, reach, tmpTrees);
      qx = mx;
      qz = mz;
    }
    const seg = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    for (let k = 0; k < tmpTrees.length; k++) {
      const t = tmpTrees[k];
      const r = canopyRadiusAt(t, my);
      if (r > 0 && Math.hypot(mx - t.x, mz - t.z) < r) {
        const hazard = -Math.log(Math.max(1e-6, 1 - branchiness(t))) * seg;
        if (t.archetype === 'shrub') {
          shrub += hazard;
          if (!shrubAt) shrubAt = { x: mx, y: my, z: mz };
        } else {
          strike += hazard;
          if (!at) at = { x: mx, y: my, z: mz };
        }
      }
    }
  }
  tmpTrees.length = 0;
  return { chance: 1 - Math.exp(-strike), at, shrubChance: 1 - Math.exp(-shrub), shrubAt };
}

function mandoCrossed(ctx: CaddieContext, pts: Float32Array, n: number, rest: Vec3): MandoGate | null {
  const ms = ctx.world.mandos;
  if (ms.length === 0) return null;
  const a: Vec2 = { x: 0, z: 0 };
  const b: Vec2 = { x: 0, z: 0 };
  for (let i = 0; i < n; i++) {
    a.x = pts[i * 3];
    a.z = pts[i * 3 + 2];
    if (i + 1 < n) {
      b.x = pts[(i + 1) * 3];
      b.z = pts[(i + 1) * 3 + 2];
    } else {
      b.x = rest.x;
      b.z = rest.z;
    }
    for (const m of ms) if (segmentsCross(a, b, m.missLine[0], m.missLine[1])) return m;
  }
  return null;
}

export function segmentCrossesMando(ctx: CaddieContext, a: Vec2, b: Vec2): MandoGate | null {
  for (const m of ctx.world.mandos) if (segmentsCross(a, b, m.missLine[0], m.missLine[1])) return m;
  return null;
}

function segmentsCross(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): boolean {
  const d1 = cross(q1, q2, p1);
  const d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1);
  const d4 = cross(p1, p2, q2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function cross(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

/** The engine's relief: the drop zone, or the last in-bounds point of the track. */
function obRelief(ctx: CaddieContext, pts: Float32Array, n: number): Vec3 {
  const w = ctx.world;
  if (w.dropZone) return { ...w.dropZone };
  for (let i = n - 1; i >= 0; i--) {
    const x = pts[i * 3], z = pts[i * 3 + 2];
    if (w.obAt(x, z) === 0) return { x, y: w.heightAt(x, z), z };
  }
  return { ...ctx.lie.position };
}

/** Relief for a hypothetical rest: the drop zone, or back toward the lie until in bounds. */
function reliefToward(ctx: CaddieContext, x: number, z: number): Vec2 {
  const w = ctx.world;
  if (w.dropZone) return w.dropZone;
  const l = ctx.lie.position;
  const d = dist2D(x, z, l.x, l.z);
  const steps = Math.max(1, Math.ceil(d / 2));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = x + (l.x - x) * t;
    const pz = z + (l.z - z) * t;
    if (w.obAt(px, pz) === 0) return { x: px, z: pz };
  }
  return l;
}

/** One-sigma sideways and distance spread of a shot (m), for a typical player at this difficulty. */
export function riskSigma(ctx: CaddieContext, setup: ShotSetup, power: number, dist: number): { lat: number; long: number; headingRad: number; shapeFrac: number } {
  const t = TUNING.caddie;
  const th = TUNING.throw;
  const a = ctx.golfer.attributes;
  const fh = setup.style === 'forehand' ? th.forehandErrBase - th.forehandErrSpan * (a.forehand / 100) : 1;
  const diff = 0.5 * (ctx.difficulty.errorScale + ctx.difficulty.noiseScale);
  const e = diff * ctx.lie.errorFactor * fh;
  const hd = (t.riskHeadingSdDeg * Math.PI / 180) * attributeScale(a.accuracy) * e;
  // Shape misses (hyzer, nose) bend a long flight more than a short one.
  const shapeFrac = t.riskShapeFrac * Math.min(2, dist / t.riskShapeRefM) * attributeScale(a.control) * e;
  const lat = dist * (Math.sin(hd) + shapeFrac) + 0.3;
  const speedFrac = (th.swingSpan * t.riskPowerSd) / (th.swingFloor + th.swingSpan * clamp(power, 0.05, 1.1));
  const long = dist * (2 * speedFrac * e + t.riskDistFrac) + 1;
  return { lat, long, headingRad: hd, shapeFrac };
}

/** Strokes for a probe: the planned rest, a ring of likely misses around it, and the flight's own risks. */
export function scoreProbe(ctx: CaddieContext, info: FieldInfo, p: Probe, extras: number): number {
  const t = TUNING.caddie;
  const w = ctx.world;
  const lie = ctx.lie.position;

  // Planned rest.
  let center: number;
  if (p.mando) center = t.mandoPenalty + expectedStrokes(info, p.relief!.x, p.relief!.z);
  else if (p.inBasket) center = 0;
  else if (p.restOb === 1) center = t.obPenalty + expectedStrokes(info, p.relief!.x, p.relief!.z);
  else {
    center = restCost(ctx, info, p);
    if (p.restOb === 2) center += t.hazardPenalty;
  }
  // Trouble on the way costs whatever the miss distribution looks like, so it is not weighted.
  // The planned rest already shows where a trunk on the line sends the perfect throw; real ones scatter.
  let flight = p.blocked ? t.trunkHitPenalty : 0;
  if (p.canopy > 0 && p.canopyAt) {
    // A branch strike keeps part of the throw, so it costs a share of the distance left at the
    // crown. A crown right beside the lie is met dead on and at once, so it costs nearly all of it.
    const lost = expectedStrokes(info, p.canopyAt.x, p.canopyAt.z) - center;
    const near = clamp(dist2D(lie.x, lie.z, p.canopyAt.x, p.canopyAt.z) / t.nearCrownM, 0, 1);
    const share = t.nearCrownLossShare + (t.canopyLossShare - t.nearCrownLossShare) * near;
    flight += p.canopy * (t.treeHitLoss + share * Math.max(0, lost));
  }
  if (p.shrub > 0 && p.shrubAt) {
    // A shrub stops the disc where it meets it.
    const lost = expectedStrokes(info, p.shrubAt.x, p.shrubAt.z) - center;
    flight += p.shrub * (t.treeHitLoss + Math.max(0, lost));
  }

  // Ring of likely misses, in the frame of the shot as thrown.
  const sig = riskSigma(ctx, p.setup, p.power, Math.max(5, p.dist));
  const h = dirToHeading(p.rest.x - lie.x, p.rest.z - lie.z);
  // A shot that starts well off its finish line depends on its shape coming off just so.
  const curve = Math.abs(Math.sin(p.setup.heading - h));
  sig.lat += t.riskCurveFrac * curve * p.dist;
  const fx = Math.sin(h), fz = -Math.cos(h);
  const rx = Math.cos(h), rz = Math.sin(h);
  // Rings of likely misses around the planned rest: a quadrature of the 2D spread.
  let ring = 0;
  let ringW = 0;
  let obW = 0, wetW = 0, side = 0, long = 0, left = 0, right = 0, sideW = 0;
  const a: Vec2 = { x: lie.x, z: lie.z };
  const b: Vec2 = { x: 0, z: 0 };
  t.riskRings.forEach((rg, ri) => {
    const ra = sig.long * rg.radius;
    const rl = sig.lat * rg.radius;
    const wk = rg.weight / 8;
    for (let k = 0; k < 8; k++) {
      // Rings interleave so their samples cover different directions.
      const ang = ((k + 0.5 * ri) * Math.PI) / 4;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const x = p.rest.x + fx * ca * ra + rx * sa * rl;
      const z = p.rest.z + fz * ca * ra + rz * sa * rl;
      b.x = x;
      b.z = z;
      let c: number;
      const m = segmentCrossesMando(ctx, a, b);
      const ob = m ? 0 : w.obAt(x, z);
      if (m) {
        const dz = m.dropZone ?? lie;
        c = t.mandoPenalty + expectedStrokes(info, dz.x, dz.z);
      } else if (ob === 1) {
        const rp = reliefToward(ctx, x, z);
        c = t.obPenalty + expectedStrokes(info, rp.x, rp.z);
        obW += wk;
        side += sa * wk;
        long += ca * wk;
        if (w.waterLevelAt(x, z) > -Infinity) wetW += wk;
      } else {
        c = expectedStrokes(info, x, z) + (t.lieCost[w.surfaceAt(x, z)] ?? 0);
        if (ob === 2) c += t.hazardPenalty;
      }
      ring += c * wk;
      ringW += wk;
      if (sa < -0.1) left += c * wk;
      else if (sa > 0.1) right += c * wk;
      if (Math.abs(sa) > 0.1) sideW += wk / 2;
    }
  });
  ring /= Math.max(1e-9, ringW);
  runout = 0;
  sideBias = 0;
  sideAt = 0;
  anyWall = 0;
  const trees = treeRisk(ctx, info, p, center, sig.headingRad, sig.shapeFrac, sig.long, ring);
  const cost = t.riskCenterWeight * center + (1 - t.riskCenterWeight) * ring + flight + trees + extras;
  p.parts = {
    center, ring, trees, flight,
    obShare: obW / Math.max(1e-9, ringW), obSide: obW ? side / obW : 0, obLong: obW ? long / obW : 0,
    waterShare: wetW / Math.max(1e-9, ringW), extras,
    sideBias: sideW > 0 ? (right - left) / sideW : 0, sigmaLat: sig.lat, sigmaLong: sig.long, wallLong: runout, wallSide: sideBias, wallSideAt: sideAt, wallAny: anyWall,
  };
  p.cost = cost;
  return cost;
}

/**
 * Strokes from a planned rest. One in a shrub or against a trunk or rock plays from wherever free
 * relief puts it, which may be right back where the throw began.
 */
function restCost(ctx: CaddieContext, info: FieldInfo, p: Probe): number {
  const t = TUNING.caddie;
  const w = ctx.world;
  const r = p.rest;
  if (obstacleAt(w, r.x, r.z, RELIEF_TOUCH_M)) {
    const to = obstacleRelief(w, r, ctx.lie.position)?.to;
    if (to) return expectedStrokes(info, to.x, to.z) + (t.lieCost[w.surfaceAt(to.x, to.z)] ?? 0);
  }
  return expectedStrokes(info, r.x, r.z) + (t.lieCost[p.restSurface] ?? 0) + wallFootLoss(info, r.x, r.z);
}

const near = new Map<number, { gap: number; s: number; x: number; z: number; side: number }>();

/**
 * Expected strokes lost to trunks the perfect line passes close by. A real throw leaves on a
 * slightly different heading, so a trunk g meters off the line at s meters out is clipped with
 * chance Φ(−g / σ(s)), and a clipped throw rests about there.
 */
function treeRisk(ctx: CaddieContext, info: FieldInfo, p: Probe, center: number, hd: number, shape: number, long: number, ring: number): number {
  const w = ctx.world;
  const walled = hasWalls(w);
  if ((w.trees.length === 0 && !walled) || p.count < 2) return 0;
  const t = TUNING.caddie;
  const pts = p.points;
  const n = p.count;
  near.clear();
  let s = 0;
  let qx = Infinity, qz = Infinity;
  for (let i = 1; i < n; i++) {
    const ax = pts[(i - 1) * 3], az = pts[(i - 1) * 3 + 2];
    const bx = pts[i * 3], by = pts[i * 3 + 1], bz = pts[i * 3 + 2];
    const seg = Math.hypot(bx - ax, bz - az);
    if (Math.hypot(bx - qx, bz - qz) > 2.5) {
      w.treesNear(bx, bz, t.trunkRiskReachM + 2.5, tmpTrees);
      qx = bx;
      qz = bz;
    }
    for (let k = 0; k < tmpTrees.length; k++) {
      const tr = tmpTrees[k];
      if (tr.archetype === 'shrub' || by > tr.y + tr.height) continue;
      // Distance from the trunk axis to this segment of the line.
      let u = seg > 1e-6 ? ((tr.x - ax) * (bx - ax) + (tr.z - az) * (bz - az)) / (seg * seg) : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(ax + (bx - ax) * u - tr.x, az + (bz - az) * u - tr.z) - tr.trunkRadius - t.rimM;
      const prev = near.get(tr.id);
      if (!prev || d < prev.gap) {
        // Which side of the line: the sign of the cross product of the travel and the trunk offset.
        const side = (bx - ax) * (tr.z - az) - (bz - az) * (tr.x - ax);
        near.set(tr.id, { gap: d, s: s + seg * u, x: tr.x, z: tr.z, side });
      }
    }
    s += seg;
  }
  tmpTrees.length = 0;
  // One sideways miss decides the trees on each side, so only the tightest trunk per side counts.
  const sinH = Math.sin(hd);
  let zL = Infinity, zR = Infinity;
  let eL: { x: number; z: number } | null = null, eR: { x: number; z: number } | null = null;
  for (const e of near.values()) {
    if (e.gap <= 0 || e.gap > t.trunkRiskReachM) continue;
    const z = e.gap / (e.s * (sinH + shape) + 0.15);
    if (e.side < 0 && z < zL) { zL = z; eL = e; }
    if (e.side >= 0 && z < zR) { zR = z; eR = e; }
  }
  let loss = 0;
  let pL = -1, pR = -1;
  // A wall beside the line is mostly met by a throw already well off it: its strike costs against
  // the misses' own cost, the ring, not against the planned rest.
  const missed = Math.max(center, ring);
  if (walled) {
    // A wall beside the line joins the trunks on its side when it is the likelier strike; walls
    // under or over the line, and one past the rest, are priced on their own.
    loss += wallRisk(ctx, info, p, center, t.wallSpread * Math.hypot(sinH + shape, gustSpread(ctx, p)), t.wallSpread * long);
    if (wallSide.pL > normalTail(zL)) { pL = wallSide.pL; eL = wallSide.left; }
    if (wallSide.pR > normalTail(zR)) { pR = wallSide.pR; eR = wallSide.right; }
    sideBias = wallSide.pR - wallSide.pL;
    anyWall = 1 - (1 - wallSide.pL) * (1 - wallSide.pR) * (1 - wallOver.p) * (1 - runout);
    // With no wall on either side, wallSide's points are an earlier path's.
    const at = sideBias > 0 ? wallSide.right : wallSide.left;
    sideAt = sideBias !== 0 ? dist2D(ctx.lie.position.x, ctx.lie.position.z, at.x, at.z) : 0;
  }
  for (const [z, e, po] of [[zL, eL, pL], [zR, eR, pR]] as const) {
    if (!e) continue;
    const pHit = po >= 0 ? po : normalTail(z);
    if (pHit < 0.003) continue;
    loss += pHit * Math.max(0, po >= 0
      ? expectedStrokes(info, e.x, e.z) + wallFootLoss(info, e.x, e.z) + t.wallHitLoss - missed
      : expectedStrokes(info, e.x, e.z) + t.treeHitLoss - center);
  }
  return loss;
}

const riskWalls: WallBox[] = [];
const riskClip: Clip = { s0: 0, s1: 0 };
const riskPass: Pass = { gap: 0, a: 0, side: 0 };
/** The likeliest wall strike on each side of the flight, and where, for treeRisk's sides. */
const wallSide = { pL: 0, pR: 0, left: { x: 0, z: 0 }, right: { x: 0, z: 0 } };
// Boxes beside the flight, nearest approach each, kept until the whole flight is read: a wall it
// crosses is not beside it. Pooled, with a slot per box id.
interface Beside {
  id: number; wall: number; left: boolean;
  /** Room to the near edge and to the far edge, across the flight (m). */
  gap: number; far: number;
  /** Sideways spread there, and the chance a throw is low (or high) enough to meet it at all. */
  sig: number; vf: number;
  x: number; z: number;
}
const besidePool: Beside[] = [];
let slotOf = new Int32Array(0);
let slotStamp = new Uint32Array(0);
let slotN = 0;
// One run of wall on one side: a sideways miss meets it between its nearest and farthest edge, in
// spreads, as seen from each box's own distance out.
interface Run { wall: number; left: boolean; lo: number; hi: number; vf: number; x: number; z: number }
const runPool: Run[] = [];

const windAt: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Sideways spread per meter that gusts add, from the steady crosswind halfway out: a wall is met by
 * a good throw the wind moved as surely as by a poor one. Measured for perfect and casual throws in
 * gusty wind.
 */
function gustSpread(ctx: CaddieContext, p: Probe): number {
  const lp = ctx.lie.position;
  const d = Math.max(1, p.dist);
  const fx = (p.rest.x - lp.x) / d, fz = (p.rest.z - lp.z) / d;
  ctx.wind.sample((lp.x + p.rest.x) / 2, lp.y + 4, (lp.z + p.rest.z) / 2, 0, windAt);
  return TUNING.caddie.wallGustSpread * Math.abs(windAt.x * fz - windAt.z * fx);
}

/** Set by wallRisk and treeRisk for the cost parts: runout chance, side bias and where. */
let runout = 0;
let sideBias = 0;
let sideAt = 0;
let anyWall = 0;

/** The stamp pathWalls left on the boxes the path runs over. */
let lastCrossed = 0;

/**
 * The chance a throw that comes up short meets a box this path flew over: one that falls `e` short
 * of a landing `land` m out flies about the planned path scaled by 1 + e / land, so over a box s m
 * out it is as high as the planned path is s / (1 + e / land) m out. It meets the box when that is
 * past the last point where the path is above the box's top.
 */
function shortOver(pts: Float32Array, n: number, b: WallBox, land: number, long: number): number {
  const top = b.y + b.top;
  let cum = 0, s = 0, near = Infinity, last = -1;
  for (let i = 0; i < n; i++) {
    if (i > 0) cum += Math.hypot(pts[i * 3] - pts[(i - 1) * 3], pts[i * 3 + 2] - pts[(i - 1) * 3 + 2]);
    const d = Math.hypot(pts[i * 3] - b.x, pts[i * 3 + 2] - b.z);
    if (d < near) { near = d; s = cum; }
    if (pts[i * 3 + 1] >= top) last = cum;
  }
  if (last <= s) return 1;
  return normalTail((land * (1 - s / last)) / Math.max(0.1, long));
}

/** The point half a meter out from a box's footprint toward (px, pz), into `out`. */
function footOf(b: WallBox, px: number, pz: number, out: { x: number; z: number }): void {
  const sx = Math.sin(b.heading), sz = -Math.cos(b.heading);
  const dx = px - b.x, dz = pz - b.z;
  const a = clamp(dx * sx + dz * sz, -b.halfLength, b.halfLength);
  const c = clamp(-dx * sz + dz * sx, -b.halfThickness, b.halfThickness);
  const fx = b.x + sx * a - sz * c, fz = b.z + sz * a + sx * c;
  const d = Math.hypot(px - fx, pz - fz);
  const k = d > 1e-6 ? Math.min(0.5, d) / d : 0;
  out.x = fx + (px - fx) * k;
  out.z = fz + (pz - fz) * k;
}

/** The likeliest strike over or under a wall along a path, and where; filled by pathWalls. */
const wallOver = { p: 0, x: 0, z: 0 };

/**
 * Walls a real throw along this air path can meet that the perfect one misses. A real throw leaves
 * a little off its heading and flies a little higher or lower, by wallSpreadV of the sideways
 * spread. A wall the path passes over (or under, for a lintel) is met on a vertical miss; one it
 * passes beside below its top on a sideways one; one beside it and a little below, on both at
 * once. The likeliest strike each side goes to wallSide, over or under to wallOver. `k` is the
 * sideways spread per meter.
 */
function pathWalls(info: FieldInfo, pts: Float32Array, n: number, k: number): void {
  const w = info.world;
  const t = TUNING.caddie;
  wallSide.pL = 0;
  wallSide.pR = 0;
  wallOver.p = 0;
  const crossed = wallStamp(info);
  lastCrossed = crossed;
  let nb = 0;
  if (slotOf.length < w.walls.length) {
    slotOf = new Int32Array(w.walls.length);
    slotStamp = new Uint32Array(w.walls.length);
  }
  if (++slotN === 0xffffffff) { slotStamp.fill(0); slotN = 1; }
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(pts[i * 3] - pts[(i - 1) * 3], pts[i * 3 + 2] - pts[(i - 1) * 3 + 2]);
  let s = 0;
  let qx = Infinity, qz = Infinity;
  for (let i = 1; i < n; i++) {
    const ax = pts[(i - 1) * 3], ay = pts[(i - 1) * 3 + 1], az = pts[(i - 1) * 3 + 2];
    const bx = pts[i * 3], by = pts[i * 3 + 1], bz = pts[i * 3 + 2];
    const seg = Math.hypot(bx - ax, bz - az);
    if (seg < 1e-6) continue;
    if (Math.hypot(bx - qx, bz - qz) > 2.5) {
      w.wallsNear(bx, bz, t.wallRiskReachM + 2.5 + seg, riskWalls);
      qx = bx;
      qz = bz;
    }
    const ux = (bx - ax) / seg, uz = (bz - az) / seg;
    for (let j = 0; j < riskWalls.length; j++) {
      const b = riskWalls[j];
      const lo = b.y + b.bottom;
      const hi = b.y + b.top;
      if (clipBox(b, ax, az, ux, uz, seg, t.rimM, riskClip)) {
        info.wallStamp[b.id] = crossed;
        const ya = ay + ((by - ay) * riskClip.s0) / seg;
        const yb = ay + ((by - ay) * riskClip.s1) / seg;
        const sv = t.wallSpreadV * ((s + riskClip.s0) * k + 0.15);
        // Between bottom and top the simulator has met it already.
        let q = 0;
        if (b.bottom > 0 && Math.max(ya, yb) < lo) q = normalTail((lo - Math.max(ya, yb)) / sv);
        else if (Math.min(ya, yb) > hi) q = normalTail((Math.min(ya, yb) - hi) / sv);
        // Priced at the foot of the near face.
        const back = riskClip.s0 - 0.5;
        if (q > wallOver.p) { wallOver.p = q; wallOver.x = ax + ux * back; wallOver.z = az + uz * back; }
        continue;
      }
      passBox(b, ax, az, ux, uz, seg, riskPass);
      // Nearest about an end of the flight, more ahead of the landing (or behind the lie) than to
      // one side: not beside the flight. The landing's own risk is priced round the landing.
      if (total - (s + riskPass.a) < riskPass.gap || s + riskPass.a < riskPass.gap) continue;
      const gap = riskPass.gap - t.rimM;
      if (gap <= 0 || gap > t.wallRiskReachM) continue;
      let e: Beside;
      if (slotStamp[b.id] === slotN) {
        e = besidePool[slotOf[b.id]];
        if (gap >= e.gap) continue;
      } else {
        e = besidePool[nb];
        if (!e) {
          e = { id: 0, wall: 0, left: false, gap: 0, far: 0, sig: 0, vf: 0, x: 0, z: 0 };
          besidePool.push(e);
        }
        slotStamp[b.id] = slotN;
        slotOf[b.id] = nb++;
      }
      const at = s + riskPass.a;
      const y = ay + ((by - ay) * riskPass.a) / seg;
      const sig = at * k + 0.15;
      // Over its top or under its bottom, a strike takes a miss both ways.
      let vf = 1;
      if (y > hi) vf = normalTail((y - hi) / (t.wallSpreadV * sig));
      else if (b.bottom > 0 && y < lo) vf = normalTail((lo - y) / (t.wallSpreadV * sig));
      // The box's width across the flight.
      const sh = Math.sin(b.heading), ch = Math.cos(b.heading);
      const across = 2 * (b.halfLength * Math.abs(-sh * uz - ch * ux) + b.halfThickness * Math.abs(-ch * uz + sh * ux));
      // treeRisk's sides: the sign of travel × offset.
      e.id = b.id; e.wall = b.wall; e.left = riskPass.side > 0;
      e.gap = gap; e.far = gap + across; e.sig = sig; e.vf = vf;
      // A strike drops the disc at the wall's foot, on the flight's side of it.
      footOf(b, ax + ux * riskPass.a, az + uz * riskPass.a, e);
    }
    s += seg;
  }
  riskWalls.length = 0;
  // A run of wall is met by any sideways miss between its nearest and farthest edge: a long wall
  // by every wide one, a lone post or standing stone only by one that ends on it.
  let nr = 0;
  for (let i = 0; i < nb; i++) {
    const e = besidePool[i];
    if (info.wallStamp[e.id] === crossed) continue;
    let r: Run | null = null;
    for (let j = 0; j < nr; j++) if (runPool[j].wall === e.wall && runPool[j].left === e.left) { r = runPool[j]; break; }
    if (!r) {
      r = runPool[nr];
      if (!r) {
        r = { wall: 0, left: false, lo: 0, hi: 0, vf: 0, x: 0, z: 0 };
        runPool.push(r);
      }
      nr++;
      r.wall = e.wall; r.left = e.left; r.lo = Infinity; r.hi = 0;
    }
    const lo = e.gap / e.sig;
    if (lo < r.lo) { r.lo = lo; r.vf = e.vf; r.x = e.x; r.z = e.z; }
    r.hi = Math.max(r.hi, e.far / e.sig);
  }
  let keepL = 1, keepR = 1, bestL = 0, bestR = 0;
  for (let j = 0; j < nr; j++) {
    const r = runPool[j];
    const q = r.vf * (normalTail(r.lo) - normalTail(r.hi));
    if (q < 0.003) continue;
    if (r.left) {
      keepL *= 1 - q;
      if (q > bestL) { bestL = q; wallSide.left.x = r.x; wallSide.left.z = r.z; }
    } else {
      keepR *= 1 - q;
      if (q > bestR) { bestR = q; wallSide.right.x = r.x; wallSide.right.z = r.z; }
    }
  }
  wallSide.pL = 1 - keepL;
  wallSide.pR = 1 - keepR;
}

/**
 * Expected strokes lost to walls a real throw can meet that the perfect one misses: over, under,
 * or beside its flight (pathWalls; the sides are left in wallSide for treeRisk), and a wall a
 * little past the rest, which a throw that runs long meets. `base` is what the throw costs when it
 * meets none of them.
 */
function wallRisk(ctx: CaddieContext, info: FieldInfo, p: Probe, base: number, k: number, long: number): number {
  const w = ctx.world;
  const t = TUNING.caddie;
  const pts = p.points;
  const n = p.count;
  pathWalls(info, pts, n, k);
  const pv = wallOver.p, vx = wallOver.x, vz = wallOver.z;
  let loss = 0;
  // Round the landing: a throw that comes down a little long or short, or to one side, into a wall
  // standing on the ground there, or slides on into one. Each box is met by the landings that fall
  // across its width and, along the line, from a slide short of it to a little past it, where a
  // disc coming down is still below its top.
  if (!p.inBasket && !p.wall) {
    let dx = p.rest.x - p.landing.x;
    let dz = p.rest.z - p.landing.z;
    let slide = Math.hypot(dx, dz);
    let dl = slide;
    if (dl < 0.5) {
      // Stopped where it landed: the way it was going is the way from the lie.
      const lie = ctx.lie.position;
      dx = p.landing.x - lie.x;
      dz = p.landing.z - lie.z;
      dl = Math.hypot(dx, dz);
      slide = 0;
    }
    if (dl > 1e-6) {
      const fx = dx / dl, fz = dz / dl;
      // A real throw slides at least as far as the ground lets one.
      slide = Math.max(slide, t.slideM[w.surfaceAt(p.landing.x, p.landing.z)] ?? 1);
      const lat = k * p.dist + 0.15;
      const land = Math.max(1, dist2D(ctx.lie.position.x, ctx.lie.position.z, p.landing.x, p.landing.z));
      const tan = Math.tan((t.wallDescentDeg * Math.PI) / 180);
      const reach = Math.max(3 * lat, slide + t.wallRunoutSd * long, 3 * long);
      let pr = 0, best = 0, bx = 0, bz = 0;
      w.wallsNear(p.landing.x, p.landing.z, reach, slideWalls);
      for (let i = 0; i < slideWalls.length; i++) {
        const b = slideWalls[i];
        if (b.bottom > 0.3) continue;
        // The box's extent along the line and across it, from the planned landing.
        const sh = Math.sin(b.heading), ch = Math.cos(b.heading);
        const ox = b.x - p.landing.x, oz = b.z - p.landing.z;
        const ca = ox * fx + oz * fz;
        const cl = -ox * fz + oz * fx;
        const ea = b.halfLength * Math.abs(sh * fx - ch * fz) + b.halfThickness * Math.abs(ch * fx + sh * fz) + t.rimM;
        const el = b.halfLength * Math.abs(-sh * fz - ch * fx) + b.halfThickness * Math.abs(-ch * fz + sh * fx) + t.rimM;
        const c = ca - ea;
        if (c < 0 && c + 2 * ea > 0 && Math.abs(cl) < el) continue;
        if (ca + ea < 0) {
          // Behind the landing: passed in the air, which pathWalls prices, unless it was flown over.
          if (info.wallStamp[b.id] !== lastCrossed) continue;
          const q = shortOver(pts, n, b, land, long);
          if (q < 1e-4) continue;
          pr += q;
          if (q > best) { best = q; bx = b.x - fx * (ea + 1); bz = b.z - fz * (ea + 1); }
          continue;
        }
        const across = normalTail((cl - el) / lat) - normalTail((cl + el) / lat);
        if (across < 1e-3) continue;
        const along = normalTail((c - slide) / long) - normalTail((c + b.top / tan) / long);
        const q = across * along;
        if (q < 1e-4) continue;
        pr += q;
        if (q > best) {
          best = q;
          // Priced a meter short of the face, on the side the disc comes to rest.
          const at = c - 1;
          bx = p.landing.x + fx * at - fz * cl;
          bz = p.landing.z + fz * at + fx * cl;
        }
      }
      slideWalls.length = 0;
      runout = Math.min(1, pr);
      if (runout >= 0.003) loss += runout * Math.max(0, expectedStrokes(info, bx, bz) + wallFootLoss(info, bx, bz) + t.wallHitLoss - base);
    }
  }
  // Priced only once the landing has read pathWalls' stamps: a spot whose look is not cached yet
  // restamps the boxes it looks past, which would make the plan depend on what was planned before.
  // A throw that meets the wall it was to go over drops at its foot.
  if (pv >= 0.003) loss += pv * Math.max(0, expectedStrokes(info, vx, vz) + wallFootLoss(info, vx, vz) + t.wallHitLoss - base);
  return loss;
}

/**
 * Expected strokes after a putt along this path when walls beside or under it can stop it: a
 * strike leaves the disc about where it met the wall. `cost` is the putt's own, `k` its spread per meter.
 */
export function puttWallCost(info: FieldInfo, pts: Float32Array, n: number, k: number, cost: number): number {
  const t = TUNING.caddie;
  pathWalls(info, pts, n, k);
  let out = cost;
  for (const [q, x, z] of [[wallSide.pL, wallSide.left.x, wallSide.left.z], [wallSide.pR, wallSide.right.x, wallSide.right.z], [wallOver.p, wallOver.x, wallOver.z]]) {
    if (q < 0.003) continue;
    out += q * Math.max(0, expectedStrokes(info, x, z) + t.wallHitLoss - cost);
  }
  return out;
}

/** P(Z > x) for a standard normal. */
function normalTail(x: number): number {
  // Abramowitz and Stegun 7.1.26, good to about 1e-7.
  const z = x / Math.SQRT2;
  const tt = 1 / (1 + 0.3275911 * Math.abs(z));
  const y = 1 - (((((1.061405429 * tt - 1.453152027) * tt) + 1.421413741) * tt - 0.284496736) * tt + 0.254829592) * tt * Math.exp(-z * z);
  const erf = z >= 0 ? y : -y;
  return 0.5 * (1 - erf);
}

