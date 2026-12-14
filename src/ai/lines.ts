/**
 * Straight lines out of a lie, priced in expected strokes: the chance a real throw clips a trunk,
 * a shrub, a rock, a crown, or rising ground on the way, what each costs where it happens, and
 * what the spot at the end is worth. The caddie uses it to find gaps: a low line that passes near
 * a trunk is a risk to price, not a line to refuse.
 */
import { CIRCLE2_M } from '../core/constants';
import { clamp, dist2D } from '../core/math';
import type { CaddieContext, RockInstance, TreeInstance } from '../core/types';
import { attributeScale } from '../physics/throwModel';
import { TUNING } from '../tuning';
import { branchiness, canopyRadiusAt, expectedStrokes, extraDistance, type FieldInfo, strokesAt } from './field';

/** A point along a line, and what a straight throw that ends there is worth. */
export interface LineStop {
  d: number;
  x: number;
  y: number;
  z: number;
  /** Expected strokes to hole out after the throw, strikes on the way included. */
  cost: number;
  /** Chance the throw gets there untouched. */
  clear: number;
}

/** The lie-wide numbers every line out of it shares. */
export interface LineModel {
  ctx: CaddieContext;
  info: FieldInfo;
  /** Sideways spread per meter from heading error, and from shape misses per meter of shot. */
  sinH: number;
  shapeK: number;
  /** Strokes from the lie itself, for nothing gained. */
  here: number;
  /** The lie's own detour for a blocked look (m), lent to spots a strike leaves near it. */
  detour: number;
}

export function lineModel(ctx: CaddieContext, info: FieldInfo): LineModel {
  const t = TUNING.caddie;
  const a = ctx.golfer.attributes;
  const e = 0.5 * (ctx.difficulty.errorScale + ctx.difficulty.noiseScale) * ctx.lie.errorFactor;
  const hd = ((t.riskHeadingSdDeg * Math.PI) / 180) * attributeScale(a.accuracy) * e;
  const lp = ctx.lie.position;
  return {
    ctx, info,
    sinH: Math.sin(hd),
    shapeK: (t.riskShapeFrac * attributeScale(a.control) * e) / t.riskShapeRefM,
    here: spotCost(info, lp.x, lp.z),
    detour: dist2D(lp.x, lp.z, ctx.world.basket.x, ctx.world.basket.z) <= CIRCLE2_M ? 0 : extraDistance(info, lp.x, lp.z),
  };
}

/**
 * Strokes from where a strike leaves the disc, short of the line's end. Its look is taken to be the
 * lie's, so pricing a strike never pays for a new look computation.
 */
function strikeCost(m: LineModel, x: number, z: number): number {
  const w = m.info.world;
  const b = w.basket;
  const d = dist2D(x, z, b.x, b.z);
  return strokesAt(d <= CIRCLE2_M ? d : d + m.detour) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0);
}

/** Expected strokes from a resting spot, its lie included. */
export function spotCost(info: FieldInfo, x: number, z: number): number {
  const w = info.world;
  return expectedStrokes(info, x, z) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0);
}


// Obstacles beside the line, sorted by distance along it. Pooled: the caddie allocates little.
interface Ev {
  a: number;
  /** Room between the rim and the obstacle (m), or -1 for a crown or the ground. */
  gap: number;
  side: number;
  /** Crown strike chance. */
  p: number;
  x: number;
  z: number;
  kind: 0 | 1 | 2;
}
const KIND_SIDE = 0;
const KIND_CROWN = 1;
const KIND_GROUND = 2;
const pool: Ev[] = [];
let used = 0;
const evs: Ev[] = [];
const trees: TreeInstance[] = [];
const rocks: RockInstance[] = [];

function ev(a: number, gap: number, side: number, p: number, x: number, z: number, kind: 0 | 1 | 2): void {
  let e = pool[used];
  if (!e) {
    e = { a: 0, gap: 0, side: 0, p: 0, x: 0, z: 0, kind: 0 };
    pool.push(e);
  }
  used++;
  e.a = a; e.gap = gap; e.side = side; e.p = p; e.x = x; e.z = z; e.kind = kind;
  evs.push(e);
}

const byAlong = (u: Ev, v: Ev) => u.a - v.a;

/**
 * Walk a straight line from the lie along `heading` and price a throw that ends at each of
 * `stops` (m, ascending). One sideways miss decides the obstacles on each side, so only the
 * tightest one per side so far counts, as in the probes' trunk risk. Crowns strike independently
 * and keep part of the throw; a shrub, trunk, rock, or the ground ends it where it stands.
 * Returns whether the first startM meters are open; stops in OB or water, or past a mando's miss
 * line, are left out of `out`.
 */
export function walkLine(m: LineModel, heading: number, stops: readonly number[], out: LineStop[]): boolean {
  out.length = 0;
  if (stops.length === 0) return true;
  const { ctx, info } = m;
  const w = ctx.world;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const ux = Math.sin(heading);
  const uz = -Math.cos(heading);
  const len = stops[stops.length - 1];
  // Heights of a low line, and of a lofted one, over the lie's ground s m out.
  const rise = Math.tan((t.lineRiseDeg * Math.PI) / 180);
  const lobRise = Math.tan((t.lobRiseDeg * Math.PI) / 180);
  evs.length = 0;
  used = 0;

  // Obstacles within reach of the line, each once.
  const reach = Math.max(info.maxCanopy, t.trunkRiskReachM + 1.5);
  const stamp = ++info.stampN;
  if (stamp === 0xffffffff) {
    info.stamp.fill(0);
    info.stampN = 1;
  }
  if (w.trees.length > 0) {
    for (let s = 0; s <= len + 3; s += 6) {
      const q = Math.min(s, len);
      w.treesNear(lp.x + ux * q, lp.z + uz * q, 3 + reach, trees);
      for (let i = 0; i < trees.length; i++) {
        const tr = trees[i];
        if (info.stamp[tr.id] === stamp) continue;
        info.stamp[tr.id] = stamp;
        const dx = tr.x - lp.x;
        const dz = tr.z - lp.z;
        const a = dx * ux + dz * uz;
        if (a < -0.5 || a > len + 0.5) continue;
        const cr = dx * uz - dz * ux;
        const perp = Math.abs(cr);
        const y = lp.y + 1 + Math.min(Math.max(0, a) * rise, t.lineCapM);
        if (tr.archetype === 'shrub') {
          if (y > tr.y + tr.height + 0.1) continue;
          const gap = perp - tr.canopyRadius - t.rimM;
          if (gap < t.trunkRiskReachM) ev(Math.max(0, a), gap, cr, 0, tr.x, tr.z, KIND_SIDE);
          continue;
        }
        if (y < tr.y + tr.height) {
          const gap = perp - tr.trunkRadius - t.rimM;
          if (gap < t.trunkRiskReachM) ev(Math.max(0, a), gap, cr, 0, tr.x, tr.z, KIND_SIDE);
        }
        const r = canopyRadiusAt(tr, y);
        if (r > perp) {
          const chord = 2 * Math.sqrt(r * r - perp * perp);
          const p = 1 - Math.pow(Math.max(1e-6, 1 - branchiness(tr)), chord);
          const ca = Math.max(0, a - chord / 2);
          ev(ca, -1, 0, p, lp.x + ux * ca, lp.z + uz * ca, KIND_CROWN);
        }
      }
    }
    trees.length = 0;
  }
  for (let s = 0; s <= len + 3; s += 6) {
    const q = Math.min(s, len);
    w.rocksNear(lp.x + ux * q, lp.z + uz * q, 3 + t.trunkRiskReachM, rocks);
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i];
      const dx = r.x - lp.x;
      const dz = r.z - lp.z;
      const a = dx * ux + dz * uz;
      if (a < -0.5 || a > len + 0.5 || Math.abs(a - q) > 3.01) continue;
      if (lp.y + 1 + Math.min(Math.max(0, a) * rise, t.lineCapM) > r.y + r.radius * r.squash) continue;
      const cr = dx * uz - dz * ux;
      const gap = Math.abs(cr) - r.radius - t.rimM;
      if (gap < t.trunkRiskReachM) ev(Math.max(0, a), gap, cr, 0, r.x, r.z, KIND_SIDE);
    }
  }
  rocks.length = 0;
  // Ground a lofted throw could not clear either ends the line.
  for (let s = 1.5; s <= len; s += 1.5) {
    const x = lp.x + ux * s;
    const z = lp.z + uz * s;
    if (w.heightAt(x, z) > lp.y + 1 + Math.min(s * lobRise, t.lobCapM) - 0.15) {
      ev(s, -1, 0, 1, x, z, KIND_GROUND);
      break;
    }
  }
  evs.sort(byAlong);
  // Past a mando's miss line a straight throw has missed the mando: no stop there is a target.
  let mandoD = Infinity;
  for (const g of w.mandos) {
    const [p, q] = g.missLine;
    const ex = q.x - p.x, ez = q.z - p.z;
    const den = ux * ez - uz * ex;
    if (Math.abs(den) < 1e-9) continue;
    const px = p.x - lp.x, pz = p.z - lp.z;
    const along = (px * ez - pz * ex) / den;
    const v = (px * uz - pz * ux) / den;
    if (along > 0 && v >= 0 && v <= 1) mandoD = Math.min(mandoD, along);
  }

  let open = true;
  let zL = Infinity, zR = Infinity;
  let sideKeep = 1;
  let crownKeep = 1;
  let groundKeep = 1;
  let hitE = 0;
  let canA = 0;
  let canB = 0;
  let k = 0;
  const B = w.basket;
  const emit = (d: number) => {
    const x = lp.x + ux * d;
    const z = lp.z + uz * d;
    if (d > mandoD || w.obAt(x, z) !== 0) return;
    const S = sideKeep * crownKeep * groundKeep;
    // With a clear look from the end, could this throw gain anything? If not, skip the look.
    const lie = TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0;
    const best = strokesAt(dist2D(x, z, B.x, B.z)) + lie;
    if (hitE + canA + (canB + S) * best >= m.here) return;
    const end = expectedStrokes(info, x, z) + lie;
    out.push({ d, x, y: w.heightAt(x, z), z, cost: hitE + canA + canB * end + S * end, clear: S });
  };
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    while (k < stops.length && stops[k] < e.a) emit(stops[k++]);
    if (k >= stops.length) break;
    const before = sideKeep * crownKeep * groundKeep;
    if (before <= 0) break;
    if (e.kind === KIND_GROUND) {
      if (e.a <= t.startM) open = false;
      groundKeep = 0;
      hitE += before * strikeCost(m, e.x, e.z);
      continue;
    }
    if (e.kind === KIND_CROWN) {
      if (e.a <= t.startM && e.p > 0.05) open = false;
      const near = clamp(e.a / t.nearCrownM, 0, 1);
      const share = t.nearCrownLossShare + (t.canopyLossShare - t.nearCrownLossShare) * near;
      const lost = before * e.p;
      canA += lost * (share * strikeCost(m, e.x, e.z) + t.treeHitLoss);
      canB += lost * (1 - share);
      crownKeep *= 1 - e.p;
      continue;
    }
    if (e.a <= t.startM && e.gap < t.startRoomM + t.startSpread * e.a) open = false;
    const sigma = e.a * (m.sinH + m.shapeK * Math.min(2 * t.riskShapeRefM, e.a)) + 0.15;
    const zz = e.gap <= 0 ? -Infinity : e.gap / sigma;
    if (e.side < 0 ? zz >= zL : zz >= zR) continue;
    if (e.side < 0) zL = zz;
    else zR = zz;
    sideKeep = (1 - tail(zL)) * (1 - tail(zR));
    const after = sideKeep * crownKeep * groundKeep;
    hitE += (before - after) * (strikeCost(m, e.x, e.z) + t.treeHitLoss);
  }
  while (k < stops.length) emit(stops[k++]);
  return open;
}

/** P(Z > x) for a standard normal; 1 at −∞. */
function tail(x: number): number {
  if (x === Infinity) return 0;
  if (x === -Infinity) return 1;
  const z = x / Math.SQRT2;
  const tt = 1 / (1 + 0.3275911 * Math.abs(z));
  const y = 1 - (((((1.061405429 * tt - 1.453152027) * tt) + 1.421413741) * tt - 0.284496736) * tt + 0.254829592) * tt * Math.exp(-z * z);
  return 0.5 * (1 - (z >= 0 ? y : -y));
}
