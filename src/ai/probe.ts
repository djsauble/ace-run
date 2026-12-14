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
  CaddieContext, DiscDef, FlightPrediction, MandoGate, RockInstance, ShotSetup, SurfaceType, TreeInstance, Vec2, Vec3,
} from '../core/types';
import { predictFlightDetailed, PERFECT } from '../physics/predict';
import { simulateThrow } from '../physics/sim';
import { attributeScale, computeRelease, perfectSwing } from '../physics/throwModel';
import { TUNING } from '../tuning';
import { branchiness, canopyRadiusAt, expectedStrokes, type FieldInfo } from './field';
import { obstacleAt, obstacleRelief, RELIEF_TOUCH_M } from '../game/relief';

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
  /** First trunk or rock the perfect flight meets, or null. */
  blocked: Vec3 | null;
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
  if (!wet && !caught) {
    // Slide on along the landing direction.
    const k = Math.max(0, n - 3);
    let vx = landing.x - s[k * 7];
    let vz = landing.z - s[k * 7 + 2];
    const vl = Math.hypot(vx, vz) || 1;
    vx /= vl;
    vz /= vl;
    const slide = TUNING.caddie.slideM[w.surfaceAt(landing.x, landing.z)] ?? 1;
    const rx = landing.x + vx * slide;
    const rz = landing.z + vz * slide;
    rest = { x: rx, y: w.heightAt(rx, rz), z: rz };
  }
  const blockedEv = r.events.find((e) => e.type === 'trunk' || e.type === 'rock');
  return finish(ctx, info, disc, setup, power, false, points, n, landing, rest, wet, caught, blockedEv ? { ...blockedEv.position } : null, null);
}

export function fullProbe(ctx: CaddieContext, info: FieldInfo, disc: DiscDef, setup: ShotSetup, power: number): Probe {
  const { prediction: p, result } = predictFlightDetailed(ctx.world, ctx.wind, ctx.golfer, disc, setup, power, ctx.lie);
  const wet = result.rest.inWater || result.events.some((e) => e.type === 'water');
  return finish(ctx, info, disc, setup, power, true, p.points, p.count, p.landing, { ...p.rest }, wet, p.restInBasket, p.blocked, p);
}

function finish(
  ctx: CaddieContext, info: FieldInfo, disc: DiscDef, setup: ShotSetup, power: number, full: boolean,
  points: Float32Array, count: number, landing: Vec3, rest: Vec3, wet: boolean, inBasket: boolean,
  blocked: Vec3 | null, prediction: FlightPrediction | null,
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
    parts: { center: 0, ring: 0, trees: 0, flight: 0, obShare: 0, obSide: 0, obLong: 0, waterShare: 0, extras: 0, sideBias: 0, sigmaLat: 0 },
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
 * Whether the first startM meters of an air path pass every shrub, trunk, rock, and crown with room
 * to spare, or with `tight`, every shrub, trunk, and rock with no room past the rim.
 */
export function startOpen(info: FieldInfo, lie: Vec3, pts: Float32Array, n: number, tight = false): boolean {
  const w = info.world;
  const c = TUNING.caddie;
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
  const trees = treeRisk(ctx, info, p, center, sig.headingRad, sig.shapeFrac);
  const cost = t.riskCenterWeight * center + (1 - t.riskCenterWeight) * ring + flight + trees + extras;
  p.parts = {
    center, ring, trees, flight,
    obShare: obW / Math.max(1e-9, ringW), obSide: obW ? side / obW : 0, obLong: obW ? long / obW : 0,
    waterShare: wetW / Math.max(1e-9, ringW), extras,
    sideBias: sideW > 0 ? (right - left) / sideW : 0, sigmaLat: sig.lat,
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
  return expectedStrokes(info, r.x, r.z) + (t.lieCost[p.restSurface] ?? 0);
}

const near = new Map<number, { gap: number; s: number; x: number; z: number; side: number }>();

/**
 * Expected strokes lost to trunks the perfect line passes close by. A real throw leaves on a
 * slightly different heading, so a trunk g meters off the line at s meters out is clipped with
 * chance Φ(−g / σ(s)), and a clipped throw rests about there.
 */
function treeRisk(ctx: CaddieContext, info: FieldInfo, p: Probe, center: number, hd: number, shape: number): number {
  const w = ctx.world;
  if (w.trees.length === 0 || p.count < 2) return 0;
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
  for (const [z, e] of [[zL, eL], [zR, eR]] as const) {
    if (!e) continue;
    const pHit = normalTail(z);
    if (pHit < 0.003) continue;
    loss += pHit * Math.max(0, expectedStrokes(info, e.x, e.z) + t.treeHitLoss - center);
  }
  return loss;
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

