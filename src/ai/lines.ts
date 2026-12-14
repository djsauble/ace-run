/**
 * Straight lines out of a lie, priced in expected strokes: the chance a real throw clips a trunk,
 * a shrub, a rock, a crown, a wall, or rising ground on the way, what each costs where it happens,
 * and what the spot at the end is worth. The caddie uses it to find gaps: a low line that passes
 * near a trunk is a risk to price, not a line to refuse.
 */
import { CIRCLE2_M } from '../core/constants';
import { clamp, dist2D } from '../core/math';
import type { CaddieContext, RockInstance, TreeInstance } from '../core/types';
import { attributeScale } from '../physics/throwModel';
import { TUNING } from '../tuning';
import { branchiness, canopyRadiusAt, expectedStrokes, extraDistance, type FieldInfo, nearExtraDistance, strokesAt, wallFootLoss, wallStamp } from './field';
import { type Clip, clipBox, hasWalls, loftY, type Pass, passBox } from './walls';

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
    detour: dist2D(lp.x, lp.z, ctx.world.basket.x, ctx.world.basket.z) <= CIRCLE2_M
      ? (info.walled ? nearExtraDistance(info, lp.x, lp.z) : 0)
      : extraDistance(info, lp.x, lp.z),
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
  return strokesAt(d <= CIRCLE2_M && !m.info.walled ? d : d + m.detour) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0);
}

/** Expected strokes from a resting spot, its lie included. */
export function spotCost(info: FieldInfo, x: number, z: number): number {
  const w = info.world;
  return expectedStrokes(info, x, z) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0) + wallFootLoss(info, x, z);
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

// Wall boxes the line runs over, priced per stop: how high a throw is over a wall depends on
// where it comes down. Pooled like the events.
interface Cross {
  /** Entry and exit along the line (m). */
  a0: number;
  a1: number;
  /** World heights of the box's bottom and top; bottom above the ground only for a lintel. */
  lo: number;
  hi: number;
  lintel: boolean;
  x: number;
  z: number;
  /** No throw clears it: an event in the walk, not a per-stop price. */
  certain: boolean;
}
const crossPool: Cross[] = [];
const crosses: Cross[] = [];
// Wall boxes beside the line: an end, or the jamb of an opening.
interface Side { a: number; gap: number; side: number; x: number; z: number }
const sidePool: Side[] = [];
const sides: Side[] = [];
const clip: Clip = { s0: 0, s1: 0 };
const pass: Pass = { gap: 0, a: 0, side: 0 };

/** A throw's height on the way up over a wall s m out, from a lie at height y. */
function upY(y: number, s: number): number {
  const t = TUNING.caddie;
  return y + t.wallStartM + s * Math.tan((t.wallRiseDeg * Math.PI) / 180);
}

/** The highest a throw of d m flies, from a lie at height y. */
function capY(y: number, d: number): number {
  const t = TUNING.caddie;
  return y + Math.max(t.wallStartM, t.wallApexFrac * d);
}

/**
 * The wall boxes along a line of `len` m from the lie: those it runs over go to `crosses`, those it
 * passes beside below their top, as a trunk is met, go to `sides`. Returns whether the first startM
 * meters keep clear of them.
 */
function gatherWalls(m: LineModel, ux: number, uz: number, len: number): boolean {
  const { ctx, info } = m;
  const w = ctx.world;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const rise = Math.tan((t.lineRiseDeg * Math.PI) / 180);
  crosses.length = 0;
  sides.length = 0;
  let open = true;
  const stamp = wallStamp(info);
  const near = info.walls;
  for (let s = 0; s <= len + 3; s += 6) {
    const q = Math.min(s, len);
    w.wallsNear(lp.x + ux * q, lp.z + uz * q, 3.5 + t.trunkRiskReachM, near);
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      if (info.wallStamp[b.id] === stamp) continue;
      info.wallStamp[b.id] = stamp;
      if (clipBox(b, lp.x, lp.z, ux, uz, len, t.rimM, clip)) {
        let c = crossPool[crosses.length];
        if (!c) {
          c = { a0: 0, a1: 0, lo: 0, hi: 0, lintel: false, x: 0, z: 0, certain: false };
          crossPool.push(c);
        }
        c.a0 = clip.s0; c.a1 = clip.s1; c.lo = b.y + b.bottom; c.hi = b.y + b.top; c.lintel = b.bottom > 0;
        // A strike leaves the disc at the foot of the near face, off the paving under the wall.
        const back = Math.max(0, clip.s0 - 0.5);
        c.x = lp.x + ux * back; c.z = lp.z + uz * back;
        // Even a lofted throw meets it: no stop past it is reached.
        const top = Math.max(Math.min(upY(lp.y, clip.s0), capY(lp.y, len)), loftY(lp.y, clip.s0, len, Infinity));
        c.certain = !c.lintel && top <= c.hi;
        const room = c.lintel ? c.lo - upY(lp.y, clip.s1) : top - c.hi;
        if (clip.s0 <= t.startM && room < t.startRoomM + t.startSpread * clip.s0) open = false;
        crosses.push(c);
        continue;
      }
      passBox(b, lp.x, lp.z, ux, uz, len, pass);
      const gap = pass.gap - t.rimM;
      if (gap >= t.trunkRiskReachM) continue;
      const y = lp.y + 1 + Math.min(pass.a * rise, t.lineCapM);
      if (y >= b.y + b.top || (b.bottom > 0 && y <= b.y + b.bottom)) continue;
      let d = sidePool[sides.length];
      if (!d) {
        d = { a: 0, gap: 0, side: 0, x: 0, z: 0 };
        sidePool.push(d);
      }
      d.a = pass.a; d.gap = gap; d.side = pass.side; d.x = lp.x + ux * pass.a; d.z = lp.z + uz * pass.a;
      sides.push(d);
    }
  }
  near.length = 0;
  return open;
}

/**
 * The chance a real throw straight along `heading` to a stop `d` m out meets a wall: beside the
 * line, as a trunk is met, or over or under it. 0 on a hole without walls.
 */
export function wallChance(m: LineModel, heading: number, d: number): number {
  const w = m.ctx.world;
  if (!hasWalls(w) || d < 1) return 0;
  const t = TUNING.caddie;
  const lp = m.ctx.lie.position;
  const ux = Math.sin(heading);
  const uz = -Math.cos(heading);
  gatherWalls(m, ux, uz, d);
  let zL = Infinity, zR = Infinity;
  for (let i = 0; i < sides.length; i++) {
    const e = sides[i];
    const sigma = e.a * (m.sinH + m.shapeK * Math.min(2 * t.riskShapeRefM, e.a)) + 0.15;
    const z = e.gap <= 0 ? -Infinity : e.gap / sigma;
    if (e.side < 0) zL = Math.min(zL, z);
    else zR = Math.min(zR, z);
  }
  const keep = (1 - tail(zL)) * (1 - tail(zR));
  const lost = crosses.length ? wallLoss(m, crosses, d, w.heightAt(lp.x + ux * d, lp.z + uz * d)).p : 0;
  for (let i = 0; i < crosses.length; i++) if (crosses[i].certain && crosses[i].a0 < d) return 1;
  return 1 - keep * (1 - lost);
}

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
  let open0 = true;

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
  if (hasWalls(w)) {
    open0 = gatherWalls(m, ux, uz, len);
    for (let i = 0; i < crosses.length; i++) {
      const c = crosses[i];
      if (c.certain) ev(c.a0, -1, 0, 1, c.x, c.z, KIND_GROUND);
    }
    for (let i = 0; i < sides.length; i++) {
      const d = sides[i];
      ev(d.a, d.gap, d.side, 0, d.x, d.z, KIND_SIDE);
    }
  } else crosses.length = 0;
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

  let open = open0;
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
    let S = sideKeep * crownKeep * groundKeep;
    let hit = hitE;
    const y = w.heightAt(x, z);
    if (crosses.length && S > 0) {
      const lost = wallLoss(m, crosses, d, y);
      if (lost.p > 0) {
        hit += S * lost.p * (strikeCost(m, lost.x, lost.z) + wallFootLoss(info, lost.x, lost.z) + t.wallHitLoss);
        S *= 1 - lost.p;
      }
    }
    // With a clear look from the end, could this throw gain anything? If not, skip the look.
    const lie = TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0;
    const best = strokesAt(dist2D(x, z, B.x, B.z)) + lie;
    if (hit + canA + (canB + S) * best >= m.here) return;
    const end = expectedStrokes(info, x, z) + lie + wallFootLoss(info, x, z);
    out.push({ d, x, y, z, cost: hit + canA + canB * end + S * end, clear: S });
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

const lossOut = { p: 0, x: 0, z: 0 };

/**
 * The chance a real throw of `d` m meets one of the walls the line runs over, and where. Its
 * planned height over a wall is the lower of the way up and the way down to the stop at `yEnd`;
 * a poor throw flies lower (or higher, under a lintel) by the sideways spread at that distance,
 * and one vertical miss decides every wall, so only the tightest one each way counts.
 */
function wallLoss(m: LineModel, list: Cross[], d: number, yEnd: number): typeof lossOut {
  const t = TUNING.caddie;
  const lpY = m.ctx.lie.position.y;
  const cap = capY(lpY, d);
  const down = Math.tan((t.wallDescentDeg * Math.PI) / 180);
  let zLow = Infinity, zHigh = Infinity;
  let lx = 0, lz = 0, hx = 0, hz = 0;
  lossOut.p = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.certain || c.a0 >= d) continue;
    const sig = t.wallSpreadV * (c.a0 * (m.sinH + m.shapeK * Math.min(2 * t.riskShapeRefM, c.a0)) + 0.15);
    // A stop on the wall, or just past it, comes down on it.
    if (d <= c.a1 + 0.5) {
      lossOut.p = 1; lossOut.x = c.x; lossOut.z = c.z;
      return lossOut;
    }
    const low = Math.min(upY(lpY, c.a0), cap, yEnd + (d - c.a1) * down);
    const high = Math.min(upY(lpY, c.a1), cap, yEnd + (d - c.a0) * down);
    let zl = Infinity, zh = Infinity;
    if (c.lintel && high < c.lo) zh = (c.lo - high) / sig;
    else if (low > c.hi) zl = (low - c.hi) / sig;
    else {
      // Too high for the usual line: over it on a lofted one, which misses high or low by more.
      const lofted = c.lintel ? -Infinity : Math.min(loftY(lpY, c.a0, d, yEnd), loftY(lpY, c.a1, d, yEnd));
      zl = lofted > c.hi ? (lofted - c.hi) / (sig * t.wallLoftSpread) : -Infinity;
    }
    if (zl < zLow) { zLow = zl; lx = c.x; lz = c.z; }
    if (zh < zHigh) { zHigh = zh; hx = c.x; hz = c.z; }
  }
  const pl = tail(zLow);
  const ph = tail(zHigh);
  lossOut.p = 1 - (1 - pl) * (1 - ph);
  if (pl >= ph) { lossOut.x = lx; lossOut.z = lz; } else { lossOut.x = hx; lossOut.z = hz; }
  return lossOut;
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
