/**
 * The caddie (DESIGN §8). For a lie it picks the target, then the disc, style, angle, heading,
 * and power, by flying candidate shots through the real simulator and scoring where they rest
 * in expected strokes to hole out.
 *
 * Coarse to fine: a few targets (the basket when a perfect throw can reach it, else the farthest
 * clear points along the path; off the short grass, the cheapest spots along straight lines priced
 * with every strike on the way), a short list of discs per target from a cached reach table, a
 * few steering probes per disc, then angle, style, and aim-offset variants of the best shape, a
 * higher launch or an overhand when that goes nowhere, and last a full preview of the finalists.
 * When the preview of the chosen shot makes no progress after all, it flies what it left out and
 * previews that too. A throw off the short grass never starts through a shrub, trunk, rock, or wall
 * when an open line makes progress. A perfect throw that meets a wall is never the plan while one
 * that misses every wall gets somewhere; walls a real throw may meet are priced in the probes (over,
 * beside, and round the landing), and a plan near one is also tried higher, shorter, and moved
 * away from it. A strike, or a rest, at the foot of a wall too close to throw over it is priced
 * as the wasted throw it is. A fixed probe budget keeps it fast and deterministic.
 */
import { CIRCLE2_M } from '../core/constants';
import { angleDiff, clamp, dirToHeading, dist2D } from '../core/math';
import type {
  CaddieContext, CaddieSuggestion, DiscDef, GolferDef, HoleWorld, LieInfo, ShotSetup, ShotType, ThrowStyle, Vec3, WallKind,
} from '../core/types';
import { PERFECT, predictFlight, predictFlightDetailed } from '../physics/predict';
import { solvePuttDetailed } from '../physics/putt';
import { simulateThrow } from '../physics/sim';
import { computeRelease, defaultSetup, perfectSwing, spinSignFor } from '../physics/throwModel';
import { STILL_AIR } from '../physics/wind';
import { TUNING } from '../tuning';
import { expectedStrokes, fieldInfo, type FieldInfo, firstIndexAfter, lineBlock, wallLook } from './field';
import { flatWorld } from './flat';
import { type LayupReason, puttNote, shotNote, type TargetKind } from './note';
import { type LineStop, lineModel, spotCost, walkLine, wallChance } from './lines';
import { airProbe, canopyExposure, fullProbe, opens, type Probe, puttWallCost, riskSigma, scoreProbe, startsThrough } from './probe';
import { hasWalls } from './walls';
import { wallPlay } from './wallPlay';
import { wallOpenings } from './openings';

/** A suggestion plus what the caddie was thinking, for tools, tests, and the debug scene. */
export interface CaddiePlan extends CaddieSuggestion {
  kind: TargetKind | 'putt';
  target: Vec3;
  /** Expected strokes to hole out after this throw, risk included. */
  cost: number;
  probes: number;
  fullProbes: number;
  /** Putts only. */
  makeChance: number | null;
  /** Branch-strike chance along the planned line. */
  canopy: number;
  /** Everything flown, best first. */
  candidates: Probe[];
  /** Targets the search considered. */
  targets: { point: Vec3; kind: TargetKind }[];
}

interface Target {
  point: Vec3;
  kind: TargetKind;
  reason: LayupReason;
  /** Found as a low line out of trouble: worth a lower launch. */
  low?: boolean;
}

interface Search {
  ctx: CaddieContext;
  info: FieldInfo;
  probes: number;
  full: number;
  /** The lie is off the short grass: lines are priced, and a shot blocked early is straightened once. */
  rough: boolean;
  /** The cheapest stop on a line whose first meters are open, once a fan of lines has been walked. */
  open?: LineStop | null;
  /** Spots with a clear look, best first, for when the chosen shot turns out to go nowhere. */
  gated?: () => { p: Vec3; s: number; along: number }[];
  /** Off the short grass with only the basket in mind: the priced lines, for the same rescue. */
  priced?: () => Target[];
}

/** Tools may set `log` to watch the search. */
export const caddieDebug: { log?: (msg: string) => void } = {};

export function suggestShot(ctx: CaddieContext): CaddieSuggestion {
  const p = planShot(ctx);
  return { setup: p.setup, power: p.power, prediction: p.prediction, note: p.note, target: { ...p.target } };
}

export function planShot(ctx: CaddieContext): CaddiePlan {
  const info = fieldInfo(ctx.world);
  const lie = ctx.lie;
  let putt: CaddiePlan | null = null;
  if (!lie.onTee && lie.distanceToBasket <= CIRCLE2_M) {
    putt = planPutt(ctx, info);
    // A putt a wall may stop is weighed against the full search.
    if (putt.cost < Infinity && !puttByWall) return putt;
  }
  const s: Search = { ctx, info, probes: 0, full: 0, rough: !(lie.onTee || lie.surface === 'fairway' || lie.surface === 'tee' || lie.surface === 'green') };
  const plan = search(s);
  if (putt && (!plan || plan.cost >= putt.cost)) return putt;
  return plan ?? putt ?? fallbackPlan(ctx);
}

/* ───────────────────────────── Putts ───────────────────────────── */

function putterOf(ctx: CaddieContext): DiscDef {
  const byId = ctx.bag.find((d) => d.id === ctx.golfer.putterId);
  if (byId) return byId;
  return [...ctx.bag].sort((a, b) => a.speed - b.speed)[0];
}

/** Set by planPutt: walls beside or under the putt's line cost it something. */
let puttByWall = false;

function planPutt(ctx: CaddieContext, info: FieldInfo): CaddiePlan {
  const disc = putterOf(ctx);
  const det = solvePuttDetailed(ctx.world, ctx.wind, ctx.golfer, disc, ctx.lie, ctx.difficulty);
  const sol = det.solution;
  const flown = predictFlightDetailed(ctx.world, ctx.wind, ctx.golfer, disc, sol.setup, sol.power, ctx.lie);
  const pred = flown.prediction;
  const B = ctx.world.basket;
  const lp = ctx.lie.position;
  // A putt the solver cannot reach, or one that meets a trunk or a bush, goes to the full search.
  const cx = canopyExposure(info, pred.points, pred.count);
  // So does one that meets a wall, or with a wall in the way stops well short of the chains.
  const walled = hasWalls(ctx.world);
  const intoWall = walled && ((dist2D(pred.rest.x, pred.rest.z, B.x, B.z) > Math.max(3, 0.5 * ctx.lie.distanceToBasket)
      && wallLook(info, lp.x, lp.y, lp.z, B.x, B.y, B.z) > 0)
    || flown.result.events.some((e) => e.type === 'wall'));
  const clean = det.reachable && !pred.blocked && !intoWall && Math.max(cx.chance, cx.shrubChance) < 0.5;
  // After a miss: usually a short comebacker, a little longer from farther out.
  const miss = 1 + (0.1 * ctx.lie.distanceToBasket) / CIRCLE2_M;
  let cost = clean ? (1 - sol.makeChance) * miss : Infinity;
  // A putt that passes close by a wall can be stopped by it.
  puttByWall = false;
  if (clean && walled) {
    const D = Math.max(1, ctx.lie.distanceToBasket);
    const sig = riskSigma(ctx, sol.setup, sol.power, D);
    let priced = puttWallCost(info, pred.points, pred.count, (sig.lat - 0.3) / D, cost);
    // A miss flies on past the basket: one just wide of the chains either side, into a wall behind?
    const dh = Math.atan2(TUNING.caddie.puttMissM, D);
    let struck = 0;
    for (const side of [-1, 1]) {
      const { result } = predictFlightDetailed(ctx.world, ctx.wind, ctx.golfer, disc, { ...sol.setup, heading: sol.setup.heading + side * dh }, sol.power, ctx.lie);
      if (result.events.some((e) => e.type === 'wall')) struck++;
    }
    priced += (1 - sol.makeChance) * (struck / 2) * TUNING.caddie.wallHitLoss;
    puttByWall = priced > cost + TUNING.caddie.stallMargin;
    cost = priced;
  }
  // Wind across and along the line at mid height.
  const h = dirToHeading(B.x - lp.x, B.z - lp.z);
  const w = ctx.wind.sample((lp.x + B.x) / 2, (lp.y + B.y) / 2 + 1.5, (lp.z + B.z) / 2, 0, { x: 0, y: 0, z: 0 });
  const cross = w.x * Math.cos(h) + w.z * Math.sin(h);
  const head = -(w.x * Math.sin(h) - w.z * Math.cos(h));
  return {
    setup: sol.setup,
    power: sol.power,
    prediction: pred,
    note: puttNote(disc, cross, head, sol.makeChance),
    kind: 'putt',
    target: { ...B },
    cost,
    probes: det.trials,
    fullProbes: 1,
    makeChance: sol.makeChance,
    canopy: Math.max(cx.chance, cx.shrubChance),
    candidates: [],
    targets: [{ point: { ...B }, kind: 'basket' }],
  };
}

/* ───────────────────────────── Reach table ───────────────────────────── */

interface Reach {
  /** Flat, still-air carry at full power, hyzer 0, and where it lands right of the aim line (m). */
  carry: number;
  right: number;
  /** The same at REACH_MID power: slower throws fade more for their length. */
  carryMid: number;
  rightMid: number;
}

const REACH_MID = 0.65;
const reachCache = new Map<string, Reach>();
const FLAT_LIE: LieInfo = {
  position: { x: 0, y: 0, z: 0 }, surface: 'fairway', onTee: false, distanceToBasket: 3000, elevationToBasket: 0,
  slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: false, inCircle2: false,
};

export function reachOf(golfer: GolferDef, disc: DiscDef, style: ThrowStyle, shot: ShotType): Reach {
  const a = golfer.attributes;
  const key = `${golfer.id}|${a.power}|${a.forehand}|${golfer.handedness}|${golfer.appearance.heightM}|${disc.id}|${style}|${shot}`;
  let r = reachCache.get(key);
  if (r) return r;
  const setup = defaultSetup(golfer, disc, style, shot, 0);
  const fly = (power: number) => {
    const release = computeRelease({ golfer, disc, setup, swing: perfectSwing(power), lie: FLAT_LIE, difficulty: PERFECT, seed: 1 });
    const res = simulateThrow(flatWorld(), STILL_AIR, disc, release, { seed: 1, ideal: true, stopAtGround: true, sampleHz: 10, maxTime: 12 });
    return res.events[res.events.length - 1].position;
  };
  const full = fly(1);
  const mid = fly(REACH_MID);
  r = {
    carry: Math.max(5, Math.hypot(full.x, full.z)),
    right: full.x,
    carryMid: Math.max(3, Math.hypot(mid.x, mid.z)),
    rightMid: mid.x,
  };
  reachCache.set(key, r);
  return r;
}

/** Where a flat throw at `power` lands right of its aim, as a fraction of its length. */
function rightShare(r: Reach, power: number): number {
  const u = clamp((power - REACH_MID) / (1 - REACH_MID), 0, 1);
  return (r.rightMid / r.carryMid) * (1 - u) + (r.right / r.carry) * u;
}

/**
 * Fill the reach table for a golfer's bag, so the first lie of a round is as quick as the rest.
 * Call it while a course loads. About 80 short simulations.
 */
export function warmCaddie(golfer: GolferDef, bag: DiscDef[]): void {
  for (const style of ['backhand', 'forehand'] as const) {
    for (const disc of bag) for (const shot of ['drive', 'approach'] as const) reachOf(golfer, disc, style, shot);
  }
}

/** Swing power whose flat carry is `d`, from the full-power carry and distance ∝ speed^k. */
function powerFor(reach: Reach, d: number, pf: number): number {
  const th = TUNING.throw;
  const frac = Math.pow(Math.max(1, d) / reach.carry, 1 / TUNING.caddie.speedExponent) / Math.max(0.3, pf);
  return (frac - th.swingFloor) / th.swingSpan;
}

function maxReach(ctx: CaddieContext, style: ThrowStyle): number {
  let best = 0;
  for (const d of ctx.bag) best = Math.max(best, reachOf(ctx.golfer, d, style, 'drive').carry);
  // Speed fraction from the lie, squared, for a rough lie.
  return best * Math.pow(ctx.lie.powerFactor, TUNING.caddie.speedExponent);
}

/* ───────────────────────────── Targets ───────────────────────────── */

function chooseTargets(s: Search, reach: number): Target[] {
  const { ctx, info } = s;
  const lie = ctx.lie;
  const w = ctx.world;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const B = w.basket;
  const out: Target[] = [];
  const reachTo = (p: Vec3) => reach - t.dropGainM * (p.y - lp.y);
  const Db = dist2D(lp.x, lp.z, B.x, B.z);
  const basketReach = Db <= reachTo(B) * 1.03;
  const basketBlock = lineBlock(info, lp.x, lp.y, lp.z, B.x, B.y, B.z);
  const trouble = troubleNearBasket(ctx);
  if (basketReach) out.push({ point: { ...B }, kind: 'basket', reason: null });
  caddieDebug.log?.(`targets lie ${lp.x.toFixed(1)},${lp.z.toFixed(1)} surface ${lie.surface} D ${Db.toFixed(1)} reach ${reach.toFixed(1)} basketReach ${basketReach} basketBlock ${basketBlock.toFixed(2)} trouble ${trouble}`);

  const onShort = lie.surface === 'fairway' || lie.surface === 'tee' || lie.surface === 'green';
  let want = basketReach ? (basketBlock >= t.canopyClear ? t.layupTargets : trouble ? 1 : 0) : t.layupTargets;
  // A wall this golfer's spread would likely meet on the way blocks the basket as a crown does:
  // look for other lines too. Walls only: the typical arc of basketBlock can clear a wall that a
  // real throw's scatter would not. Rising ground is not tested here; off the short grass the
  // rescue below prices lines when a bank or a cliff face stands in front of the lie.
  if (want === 0 && hasWalls(w) && wallChance(lineModel(ctx, info), dirToHeading(B.x - lp.x, B.z - lp.z), Db) > t.wallBlockChance) want = t.layupTargets;
  // A wall in the way of the basket: the openings in it, each played through to the spot on its
  // line nearest the basket.
  if (want > 0 && basketReach && hasWalls(w)) openingTargets(ctx, out, reachTo, Db);

  // Layups: the path ahead, as far as a clear line reaches.
  const pi = w.pathInfo(lp.x, lp.z);
  const n = w.path.length;
  const k0 = firstIndexAfter(info, pi.along - 10);
  const k1 = firstIndexAfter(info, Math.min(info.length - 12, pi.along + reach * 1.05));
  const stride = Math.max(1, Math.round(t.layupStepM / Math.max(0.5, info.length / Math.max(1, n - 1))));
  const cands: { p: Vec3; s: number; along: number }[] = [];
  const consider = (p: Vec3, along: number, extra: number) => {
    const d = dist2D(lp.x, lp.z, p.x, p.z);
    const drop = (why: string) => caddieDebug.log?.(`cand ${extra ? 'fan' : 'path'} ${p.x.toFixed(1)},${p.z.toFixed(1)} d ${d.toFixed(1)} es ${expectedStrokes(info, p.x, p.z).toFixed(3)} drop ${why}`);
    if (d < 10) return;
    if (w.obAt(p.x, p.z) !== 0) return drop('ob');
    if (d > reachTo(p) * 1.02) return drop('reach');
    const blk = lineBlock(info, lp.x, lp.y, lp.z, p.x, p.y, p.z);
    if (blk >= t.canopyClear) return drop(`block ${blk.toFixed(2)}`);
    const sc = expectedStrokes(info, p.x, p.z) + (t.lieCost[w.surfaceAt(p.x, p.z)] ?? 0) + 0.5 * blk + extra;
    caddieDebug.log?.(`cand ${extra ? 'fan' : 'path'} ${p.x.toFixed(1)},${p.z.toFixed(1)} d ${d.toFixed(1)} es ${expectedStrokes(info, p.x, p.z).toFixed(3)} keep ${sc.toFixed(3)} blk ${blk.toFixed(2)}`);
    cands.push({ p, s: sc, along });
  };
  // Spots down the path with a clear line, and when those are few, spots all around.
  let ran = false;
  const gated = () => {
    if (ran) return cands;
    ran = true;
    for (let k = k0; k <= k1; k += stride) consider(w.path[k], info.along[k], 0);
    if (cands.length < 2) {
      for (let k = 0; k < 24; k++) {
        const a = (k * Math.PI) / 12;
        for (const d of t.fanDistancesM) {
          if (d > reach) break;
          const x = lp.x + Math.sin(a) * d;
          const z = lp.z - Math.cos(a) * d;
          consider({ x, y: w.heightAt(x, z), z }, w.pathInfo(x, z).along, 0.02);
        }
      }
    }
    cands.sort((a, b) => a.s - b.s || b.along - a.along);
    return cands;
  };
  // Only the basket: off the short grass the rescue still gets the spots with a clear look, and
  // the priced lines when a bank or a cliff face stands in front of the lie.
  if (want === 0) {
    if (!onShort) {
      s.gated = gated;
      s.priced = () => (groundInWay(ctx, B) ? pricedTargets(s, [], reach, t.layupTargets, basketReach, basketBlock, trouble, gated) : []);
    }
    return out;
  }
  s.gated = gated;
  // Off the short grass every line is priced, not gated: a gap past a trunk is a risk with a cost.
  if (!onShort) return pricedTargets(s, out, reach, want, basketReach, basketBlock, trouble, gated);
  gated();
  const picked: typeof cands = [];
  for (const c of cands) {
    if (picked.length >= want) break;
    if (picked.some((q) => dist2D(q.p.x, q.p.z, c.p.x, c.p.z) < 15)) continue;
    picked.push(c);
  }
  // A shorter, safer layup too: the best spot well short of the best one. Its rest scores worse,
  // but a shorter throw scatters less, and only the probes can say which wins.
  if (picked.length > 0) {
    const first = picked[0];
    const dFirst = dist2D(lp.x, lp.z, first.p.x, first.p.z);
    const shorter = cands.find((c) => dist2D(lp.x, lp.z, c.p.x, c.p.z) <= dFirst * t.shortLayupFrac
      && !picked.some((q) => dist2D(q.p.x, q.p.z, c.p.x, c.p.z) < 15));
    if (shorter && dFirst > 50) picked.push(shorter);
  }
  // Nothing in sight at all: aim for the nearest path point and let the probes sort it out.
  if (picked.length === 0 && out.length === 0) {
    const nearest = w.path[firstIndexAfter(info, pi.along + 10)];
    out.push({ point: { ...nearest }, kind: 'layup', reason: 'trees' });
    caddieDebug.log?.(`target punch-fallback ${nearest.x.toFixed(1)},${nearest.z.toFixed(1)}`);
    return out;
  }
  for (const c of picked) {
    let reason: LayupReason;
    const short = troubleAhead(ctx, c.p);
    if (short) reason = short;
    // The water that made the basket risky may lie short of this spot, carried on the way there.
    else if (basketReach) reason = trouble === 'water' && wetBetween(w, c.p, B) ? 'water' : trouble === 'ob' ? 'ob' : basketBlock >= t.canopyClear ? 'trees' : null;
    else reason = isCorner(w, info, c.along) ? 'corner' : 'reach';
    const kind: TargetKind = c.along < pi.along + 15 && !onShort ? 'punch' : 'layup';
    out.push({ point: { ...c.p }, kind, reason: kind === 'punch' ? 'trees' : reason });
    caddieDebug.log?.(`target ${kind} ${c.p.x.toFixed(1)},${c.p.z.toFixed(1)} d ${dist2D(lp.x, lp.z, c.p.x, c.p.z).toFixed(1)} score ${c.s.toFixed(3)}`);
  }
  return out;
}

const lineStops: LineStop[] = [];

interface Priced { p: Vec3; s: number; along: number; open: boolean; clear: number; d: number }

/** The line stops a throw of `reach` can get to. */
function stopsFor(reach: number): number[] {
  const all = TUNING.caddie.lineStopsM;
  let n = 0;
  while (n < all.length && all[n] <= reach * 1.1) n++;
  return all.slice(0, Math.max(1, n));
}

/**
 * Targets from a lie off the short grass: the path ahead and a fan of straight lines all round,
 * each priced in expected strokes with every strike on the way counted (lines.ts). Picks the
 * cheapest few, and always one whose first meters are open when such a line exists. When no line
 * looks better than staying put, the nearest point down the path goes first: the probes, which
 * fly the real shot, may find a way the straight lines cannot.
 */
function pricedTargets(
  s: Search, out: Target[], reach: number, want: number, basketReach: boolean, basketBlock: number, trouble: 'water' | 'ob' | null,
  gated: () => { p: Vec3; s: number; along: number }[],
): Target[] {
  const { ctx, info } = s;
  const w = ctx.world;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const B = w.basket;
  const m = lineModel(ctx, info);
  const pi = w.pathInfo(lp.x, lp.z);
  const n = w.path.length;
  const reachTo = (p: { y: number }) => reach - t.dropGainM * (p.y - lp.y);
  const cands: Priced[] = [];
  const take = (st: LineStop, open: boolean, extra: number, src: string): boolean => {
    if (st.d < 10 || st.d > reachTo(st) * 1.02) return false;
    const c = { p: { x: st.x, y: st.y, z: st.z }, s: st.cost + extra, along: w.pathInfo(st.x, st.z).along, open, clear: st.clear, d: st.d };
    cands.push(c);
    caddieDebug.log?.(`cand ${src} ${st.x.toFixed(1)},${st.z.toFixed(1)} d ${st.d.toFixed(1)} es ${expectedStrokes(info, st.x, st.z).toFixed(3)} keep ${c.s.toFixed(3)} clear ${st.clear.toFixed(2)} open ${open}`);
    return true;
  };
  // The path ahead, each point on its own line.
  const k0 = firstIndexAfter(info, pi.along - 10);
  const k1 = firstIndexAfter(info, Math.min(info.length - 12, pi.along + reach * 1.05));
  const stride = Math.max(1, Math.round(t.layupStepM / Math.max(0.5, info.length / Math.max(1, n - 1))));
  const one = [0];
  for (let k = k0; k <= k1; k += stride) {
    const q = w.path[k];
    one[0] = dist2D(lp.x, lp.z, q.x, q.z);
    if (one[0] < 10) continue;
    const open = walkLine(m, dirToHeading(q.x - lp.x, q.z - lp.z), one, lineStops);
    if (lineStops.length) take(lineStops[0], open, 0, 'path');
  }
  // A fan all round, plus the two lines relief keeps open: to the basket and to the fairway ahead.
  const stops = stopsFor(reach);
  const ahead = w.path[firstIndexAfter(info, Math.min(info.length, pi.along + 30))];
  const headings: number[] = [dirToHeading(B.x - lp.x, B.z - lp.z), dirToHeading(ahead.x - lp.x, ahead.z - lp.z)];
  for (let k = 0; k < t.fanLines; k++) headings.push((k * 2 * Math.PI) / t.fanLines);
  let bestOpen: LineStop | null = null;
  for (const h of headings) {
    const open = walkLine(m, h, stops, lineStops);
    for (const st of lineStops) {
      if (take(st, open, 0.01, 'fan') && open && (!bestOpen || st.cost < bestOpen.cost)) bestOpen = { ...st };
    }
  }
  s.open = bestOpen;
  cands.sort((a, b) => a.s - b.s || b.along - a.along);
  const picked: Priced[] = [];
  const spaced = (c: Priced) => !picked.some((q) => dist2D(q.p.x, q.p.z, c.p.x, c.p.z) < 15);
  for (const c of cands) {
    if (picked.length >= want) break;
    if (spaced(c)) picked.push(c);
  }
  // The first meters of the throw must be clear when some line is: the best open one goes too.
  if (picked.length && !picked.some((c) => c.open)) {
    const open = cands.find((c) => c.open && spaced(c));
    if (open) picked.push(open);
  }
  if (picked.length > 0) {
    const dFirst = picked[0].d;
    const shorter = cands.find((c) => c.d <= dFirst * t.shortLayupFrac && spaced(c));
    if (shorter && dFirst > 50) picked.push(shorter);
  }
  if (picked.length === 0 || picked[0].s >= m.here - t.stallMargin) {
    // The lines see no way forward: the best spot with a clear look, else the path just ahead.
    const fresh = (p: Vec3) => !out.some((o) => dist2D(o.point.x, o.point.z, p.x, p.z) < 10)
      && !picked.some((q) => dist2D(q.p.x, q.p.z, p.x, p.z) < 10);
    const g = gated().find((c) => c.s < m.here && fresh(c.p));
    const point = g ? g.p : w.path[firstIndexAfter(info, pi.along + 10)];
    if (fresh(point) || (picked.length === 0 && out.length === 0)) {
      out.push(lookTarget(s, point, g ? g.along : pi.along));
      caddieDebug.log?.(`target punch-fallback ${point.x.toFixed(1)},${point.z.toFixed(1)}`);
    }
    if (picked.length === 0) return out;
  }
  for (const c of picked) {
    const fairway = w.surfaceAt(c.p.x, c.p.z);
    const kind: TargetKind = c.along < pi.along + 15 ? 'punch' : 'layup';
    let reason: LayupReason;
    const short = troubleAhead(ctx, c.p);
    if (kind === 'punch') reason = fairway === 'fairway' || fairway === 'green' ? 'trees' : 'gap';
    else if (short) reason = short;
    else if (basketReach) reason = trouble === 'water' && wetBetween(w, c.p, B) ? 'water' : trouble === 'ob' ? 'ob' : c.clear < t.gapClear ? 'gap' : basketBlock >= t.canopyClear ? 'trees' : null;
    else reason = c.clear < t.gapClear ? 'gap' : isCorner(w, info, c.along) ? 'corner' : 'reach';
    out.push({ point: { ...c.p }, kind, reason, low: c.clear < t.gapClear });
    caddieDebug.log?.(`target ${kind} ${c.p.x.toFixed(1)},${c.p.z.toFixed(1)} d ${c.d.toFixed(1)} score ${c.s.toFixed(3)} open ${c.open}`);
  }
  return out;
}

/** The cheapest spot along a straight line whose first meters are open, or null when none is. */
function openTarget(s: Search, reach: number): Target | null {
  const { ctx, info } = s;
  const w = ctx.world;
  let best: LineStop | null = s.open ?? null;
  if (s.open === undefined) {
    const m = lineModel(ctx, info);
    const stops = stopsFor(reach);
    const n = TUNING.caddie.fanLines;
    for (let k = 0; k < n; k++) {
      if (!walkLine(m, (k * 2 * Math.PI) / n, stops, lineStops)) continue;
      for (const st of lineStops) if (!best || st.cost < best.cost) best = { ...st };
    }
  }
  if (!best) return null;
  caddieDebug.log?.(`target open ${best.x.toFixed(1)},${best.z.toFixed(1)} d ${best.d.toFixed(1)} score ${best.cost.toFixed(3)}`);
  return lookTarget(s, best, w.pathInfo(best.x, best.z).along);
}

/** A spot off the straight way forward: from the rough a punch out unless it is well down the path. */
function lookTarget(s: Search, p: Vec3, along: number): Target {
  const w = s.ctx.world;
  const lp = s.ctx.lie.position;
  const back = along < w.pathInfo(lp.x, lp.z).along + 15;
  const point = { x: p.x, y: p.y, z: p.z };
  // From the short grass a sideways line is a layup to a clear look, not a punch out.
  if (!s.rough || !back) return { point, kind: 'layup', reason: back ? 'trees' : 'reach' };
  const surf = w.surfaceAt(p.x, p.z);
  return { point, kind: 'punch', reason: surf === 'fairway' || surf === 'green' ? 'trees' : 'gap' };
}

/** Water or OB within 40 m past a layup spot, on the way to the basket. */
function troubleAhead(ctx: CaddieContext, p: Vec3): 'water' | 'ob' | null {
  const w = ctx.world;
  const B = w.basket;
  const D = dist2D(p.x, p.z, B.x, B.z);
  let found: 'water' | 'ob' | null = null;
  for (let d = 4; d < Math.min(40, D); d += 4) {
    const x = p.x + ((B.x - p.x) * d) / D;
    const z = p.z + ((B.z - p.z) * d) / D;
    if (w.obAt(x, z) === 1) {
      if (w.waterLevelAt(x, z) > -Infinity) return 'water';
      found = 'ob';
    }
  }
  return found;
}

/** Water anywhere on the ground between `p` and `q`. Steps of 2 m so a narrow creek still shows. */
function wetBetween(w: HoleWorld, p: Vec3, q: Vec3): boolean {
  const D = dist2D(p.x, p.z, q.x, q.z);
  for (let d = 2; d < D; d += 2) {
    const x = p.x + ((q.x - p.x) * d) / D;
    const z = p.z + ((q.z - p.z) * d) / D;
    if (w.obAt(x, z) === 1 && w.waterLevelAt(x, z) > -Infinity) return true;
  }
  return false;
}

/**
 * Targets through the openings in the walls toward the basket: on the line through the middle of
 * each, as near the basket as that line comes, a few meters past the wall at least.
 */
function openingTargets(ctx: CaddieContext, out: Target[], reachTo: (p: Vec3) => number, Db: number): void {
  const w = ctx.world;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const B = w.basket;
  const list = wallOpenings(w, lp, B, Db);
  let added = 0;
  for (const o of list) {
    if (added >= t.openingTargets) break;
    const ux = Math.sin(o.heading), uz = -Math.cos(o.heading);
    const along = (B.x - lp.x) * ux + (B.z - lp.z) * uz;
    const d = Math.max(o.at + t.openingPastM, along);
    const x = lp.x + ux * d, z = lp.z + uz * d;
    const p = { x, y: w.heightAt(x, z), z };
    if (d > reachTo(p) || w.obAt(x, z) !== 0 || out.some((q) => dist2D(q.point.x, q.point.z, x, z) < 3)) continue;
    out.push({ point: p, kind: 'layup', reason: null });
    added++;
    caddieDebug.log?.(`target opening ${x.toFixed(1)},${z.toFixed(1)} d ${d.toFixed(1)} wall ${o.at.toFixed(1)} width ${o.width.toFixed(1)}`);
  }
}

/**
 * Rising ground in front of the lie, in the way of a typical arc to a meter over `q`: a bank or a
 * cliff face that a throw at `q` would run into in its first frontM meters.
 */
function groundInWay(ctx: CaddieContext, q: Vec3): boolean {
  const w = ctx.world;
  const lp = ctx.lie.position;
  const len = dist2D(lp.x, lp.z, q.x, q.z);
  if (len < 3) return false;
  const apex = clamp(0.06 * len, 1, 9);
  const front = Math.min(len, TUNING.caddie.frontM);
  for (let d = 1.5; d < front; d += 1.5) {
    const u = d / len;
    const x = lp.x + (q.x - lp.x) * u;
    const z = lp.z + (q.z - lp.z) * u;
    if (w.heightAt(x, z) > lp.y + 1 + (q.y - lp.y) * u + 4 * apex * u * (1 - u) - 0.15) return true;
  }
  return false;
}

/** Water or OB near the basket or across the line to it. */
function troubleNearBasket(ctx: CaddieContext): 'water' | 'ob' | null {
  const w = ctx.world;
  const B = w.basket;
  const lp = ctx.lie.position;
  let found: 'water' | 'ob' | null = null;
  const look = (x: number, z: number) => {
    if (w.obAt(x, z) === 1) {
      const wet = w.waterLevelAt(x, z) > -Infinity;
      if (wet) found = 'water';
      else if (!found) found = 'ob';
    }
  };
  for (const r of [7, 14, 22]) {
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      look(B.x + Math.cos(a) * r, B.z + Math.sin(a) * r);
    }
  }
  const D = dist2D(lp.x, lp.z, B.x, B.z);
  for (let d = 10; d < D; d += 4) {
    const u = d / D;
    look(lp.x + (B.x - lp.x) * u, lp.z + (B.z - lp.z) * u);
  }
  return found;
}

function isCorner(w: HoleWorld, info: FieldInfo, along: number): boolean {
  const k = firstIndexAfter(info, along);
  const a = w.path[firstIndexAfter(info, along - 25)];
  const b = w.path[k];
  const c = w.path[firstIndexAfter(info, along + 25)];
  if (!a || !c || a === b || b === c) return false;
  const h1 = dirToHeading(b.x - a.x, b.z - a.z);
  const h2 = dirToHeading(c.x - b.x, c.z - b.z);
  return Math.abs(angleDiff(h2, h1)) > (25 * Math.PI) / 180;
}

/* ───────────────────────────── Candidate shots ───────────────────────────── */

interface Shape {
  disc: DiscDef;
  style: ThrowStyle;
  shot: ShotType;
  hyzerDeg: number;
  /** Change from the default launch (deg): negative is a lower line, under the crowns. */
  launchDeg: number;
}

interface Start {
  shape: Shape;
  heading: number;
  power: number;
  wantMax: boolean;
}

/** Discs (and drive or approach) for a throw of `d` meters toward `tp`, best first. */
function shortlist(ctx: CaddieContext, style: ThrowStyle, tp: Vec3, n: number): Start[] {
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const D = dist2D(lp.x, lp.z, tp.x, tp.z);
  const dEff = Math.max(5, D - 2 + t.dropGainM * (tp.y - lp.y));
  const bearing = dirToHeading(tp.x - lp.x, tp.z - lp.z);
  const pf = ctx.lie.powerFactor;
  const rows: { start: Start; score: number }[] = [];
  for (const disc of ctx.bag) {
    for (const shot of ['drive', 'approach'] as const) {
      const r = reachOf(ctx.golfer, disc, style, shot);
      const p = powerFor(r, dEff, pf);
      const reachable = p <= 1;
      const power = clamp(p, 0.08, 1);
      let score: number;
      if (!reachable) {
        if (shot === 'approach') continue;
        score = 5 + Math.max(0, dEff - r.carry * pf * pf) / 15;
      } else {
        score = Math.abs(p - 0.88) + (p < t.lowPowerFloor ? (t.lowPowerFloor - p) * 2 : 0) + (shot === 'approach' ? -0.06 : 0)
          + 0.3 * Math.abs(rightShare(r, power));
      }
      const heading = bearing - Math.atan(rightShare(r, power));
      rows.push({ start: { shape: { disc, style, shot, hyzerDeg: 0, launchDeg: 0 }, heading, power, wantMax: !reachable || p > 0.97 }, score });
    }
  }
  rows.sort((a, b) => a.score - b.score);
  const out: Start[] = [];
  for (const r of rows) {
    if (out.length >= n) break;
    if (out.some((o) => o.shape.disc.id === r.start.shape.disc.id)) continue;
    out.push(r.start);
  }
  return out;
}

function setupFor(ctx: CaddieContext, shape: Shape, heading: number): ShotSetup {
  const base = defaultSetup(ctx.golfer, shape.disc, shape.style, shape.shot, heading);
  return { ...base, hyzerDeg: base.hyzerDeg + shape.hyzerDeg, launchDeg: base.launchDeg + shape.launchDeg };
}

function extrasFor(ctx: CaddieContext, shape: Shape, power: number): number {
  const t = TUNING.caddie;
  let e = Math.abs(shape.hyzerDeg) * t.anglePenaltyPerDeg;
  if (shape.style !== ctx.golfer.preferredStyle) e += shape.style === 'backhand' || shape.style === 'forehand' ? t.otherStylePenalty : t.overhandPenalty;
  if (power < t.lowPowerFloor) e += (t.lowPowerFloor - power) * t.lowPowerPenalty;
  return e;
}

/** Fly a shape, then steer heading and power so its rest lands on the target. */
function refine(s: Search, start: Start, target: Target, maxProbes: number, extraBudget = 0): Probe | null {
  const { ctx, info } = s;
  const t = TUNING.caddie;
  const lp = ctx.lie.position;
  const tp = target.point;
  const dT = dist2D(lp.x, lp.z, tp.x, tp.z);
  const bearingT = dirToHeading(tp.x - lp.x, tp.z - lp.z);
  const tol = Math.max(t.refineTolM, t.refineTolFrac * dT);
  let h = start.heading;
  let p = start.wantMax ? 1 : start.power;
  let prev: { p: number; d: number } | null = null;
  let best: Probe | null = null;
  // Headings known to finish left (lo) and right (hi) of the target: once both exist, bisect.
  let lo = -Infinity, hi = Infinity;
  let shape = start.shape;
  let bestShape = shape;
  let straightened = !s.rough;
  let lofted = !s.rough || shape.launchDeg >= t.highLaunchDeg || shape.style === 'thumber' || shape.style === 'tomahawk';
  for (let i = 0; i < maxProbes && s.probes < t.maxProbes + extraBudget; i++) {
    const pr = airProbe(ctx, info, shape.disc, setupFor(ctx, shape, h), p);
    s.probes++;
    scoreProbe(ctx, info, pr, extrasFor(ctx, shape, p));
    caddieDebug.log?.(`refine ${shape.disc.id} ${shape.shot} ${shape.style} hz${shape.hyzerDeg} ln${shape.launchDeg} h${(h * 180 / Math.PI).toFixed(1)} p${p.toFixed(2)} -> rest ${pr.rest.x.toFixed(1)},${pr.rest.z.toFixed(1)} target ${tp.x.toFixed(1)},${tp.z.toFixed(1)} cost ${pr.cost.toFixed(3)}${pr.blocked ? ' BLOCKED' : ''}`);
    // Air probes flatter a lofted throw into a bank, so the loft has to win clearly.
    const loftedNow = shape.launchDeg > start.shape.launchDeg;
    if (!best || pr.cost < best.cost - (loftedNow ? t.stallMargin : 0)) {
      best = pr;
      bestShape = shape;
    }
    const dQ = Math.max(1, pr.dist);
    const err = dist2D(pr.rest.x, pr.rest.z, tp.x, tp.z);
    if (err < tol || pr.inBasket) break;
    // Stopped by a trunk well short: steering by where it fell would only chase the tree. Out of
    // trouble, a curve aimed off the gap is the usual reason, so fly it once straight down the gap.
    if (pr.blocked && dist2D(lp.x, lp.z, pr.blocked.x, pr.blocked.z) < 0.7 * dT) {
      if (straightened) break;
      straightened = true;
      shape = { ...shape, hyzerDeg: t.hyzerVariantsDeg[t.hyzerVariantsDeg.length - 1] };
      h = bearingT;
      lo = -Infinity;
      hi = Infinity;
      continue;
    }
    // Full power and well short with nothing struck: rising ground took it, so loft it over.
    if (!lofted && p >= 0.99 && pr.dist < 0.6 * dT && pr.canopy < 0.3 && pr.shrub < 0.3) {
      lofted = true;
      shape = { ...shape, launchDeg: t.highLaunchDeg };
      continue;
    }
    const bearingQ = dirToHeading(pr.rest.x - lp.x, pr.rest.z - lp.z);
    const miss = angleDiff(bearingT, bearingQ);
    if (miss > 0) lo = Math.max(lo, h);
    else hi = Math.min(hi, h);
    // Near trees a full correction overshoots, so take most of it.
    let next = h + clamp(0.8 * miss, -0.5, 0.5);
    if (Number.isFinite(lo) && Number.isFinite(hi) && !(next > lo && next < hi)) next = (lo + hi) / 2;
    h = next;
    if (!start.wantMax) {
      let nextP: number;
      if (prev && Math.abs(p - prev.p) > 1e-3 && Math.abs(dQ - prev.d) > 0.5 && (dQ - prev.d) / (p - prev.p) > 0) {
        nextP = p + (dT - dQ) / ((dQ - prev.d) / (p - prev.p));
      } else {
        const th = TUNING.throw;
        const frac = (th.swingFloor + th.swingSpan * p) * Math.pow(dT / dQ, 1 / t.speedExponent);
        nextP = (frac - th.swingFloor) / th.swingSpan;
      }
      prev = { p, d: dQ };
      p = clamp(nextP, 0.05, 1);
    }
  }
  start.shape = bestShape;
  return best;
}

/* ───────────────────────────── The search ───────────────────────────── */

/** `air` is where the air probe a finalist came from said it would rest. */
type Entry = { probe: Probe; start: Start; target: Target; air?: Vec3 };

function search(s: Search): CaddiePlan | null {
  const { ctx } = s;
  const t = TUNING.caddie;
  const pref = ctx.golfer.preferredStyle;
  const other: ThrowStyle = pref === 'backhand' ? 'forehand' : 'backhand';
  const reach = maxReach(ctx, pref);
  const targets = chooseTargets(s, reach);
  if (targets.length === 0) return null;
  const lp = ctx.lie.position;
  // Strokes from the lie as it stands: a plan has to leave fewer to be progress.
  const here = spotCost(s.info, lp.x, lp.z);

  // Coarse: a short list of discs at each target, hyzer 0, preferred style.
  const perTarget = targets.length === 1 ? t.shortlist : Math.max(2, t.shortlist - 1);
  const bests: Entry[] = [];
  for (const target of targets) {
    // Out of trouble there are more lines to try: one disc each after the first.
    const discs = s.rough && target !== targets[0] ? 1 : perTarget;
    // Over a wall only a lofted throw clears: launch it high from the start.
    const tp0 = target.point;
    const loft = s.info.walled && wallLook(s.info, lp.x, lp.y, lp.z, tp0.x, tp0.y, tp0.z) === 1;
    for (const start of shortlist(ctx, pref, target.point, discs)) {
      if (loft) start.shape.launchDeg = t.wallLaunchDeg;
      const pr = refine(s, start, target, t.refineProbes);
      if (!pr) continue;
      bests.push({ probe: pr, start: { ...start, heading: pr.setup.heading, power: pr.power }, target });
      // Out of trouble the probes are better spent on other lines than on a second disc that lands,
      // unless the landing misses a mando or leaves no fewer strokes than the lie.
      const tp = target.point;
      if (s.rough && !pr.blocked && !pr.mando && pr.cost < here && opens(s.info, lp, pr)
        && dist2D(pr.rest.x, pr.rest.z, tp.x, tp.z) < Math.max(t.refineTolM, t.refineTolFrac * pr.dist)) break;
    }
  }
  if (bests.length === 0) return null;
  bests.sort((a, b) => a.probe.cost - b.probe.cost);

  // Fine: angle and style variants of the best shape, then aim away from the costlier side.
  const top = bests[0];
  const variants: Start[] = [];
  for (const hz of t.hyzerVariantsDeg) {
    variants.push({ ...top.start, shape: { ...top.start.shape, hyzerDeg: hz }, power: Math.min(1, top.start.power * (hz > 0 ? 1.06 : 0.98)) });
  }
  // Branches overhead: try the same shape on a lower line.
  if (top.probe.canopy > 0.15 || (top.target.low && top.probe.canopy > 0.03)) {
    variants.unshift({ ...top.start, shape: { ...top.start.shape, launchDeg: t.lowLaunchDeg }, power: Math.min(1, top.start.power * 1.08) });
  }
  // A wall it may meet: try it higher, with room over the wall.
  if (hasWalls(ctx.world) && top.probe.parts.wallAny > t.wallLoftChance) {
    variants.unshift({ ...top.start, shape: { ...top.start.shape, launchDeg: t.wallLaunchDeg }, power: Math.min(1, top.start.power * 1.05) });
  }
  const otherList = shortlist(ctx, other, top.target.point, 1);
  if (otherList.length) variants.push(otherList[0]);
  for (const v of variants) {
    if (s.probes >= t.maxProbes - 2) break;
    const pr = refine(s, v, top.target, 2);
    if (pr) bests.push({ probe: pr, start: { ...v, heading: pr.setup.heading, power: pr.power }, target: top.target });
  }
  bests.sort((a, b) => a.probe.cost - b.probe.cost);
  const lead = bests[0];
  const bias = lead.probe.parts.sideBias;
  if (Math.abs(bias) > 0.04 && s.probes < t.maxProbes) {
    // Shift the target away from the side where misses cost more; twice when a mando is missed.
    const tp = lead.target.point;
    const h = dirToHeading(tp.x - lp.x, tp.z - lp.z);
    for (const k of s.rough && !lead.probe.mando ? [1] : [1, 2]) {
      if (s.probes >= t.maxProbes) break;
      const shift = -Math.sign(bias) * k * 0.8 * lead.probe.parts.sigmaLat;
      const sx = tp.x + Math.cos(h) * shift;
      const sz = tp.z + Math.sin(h) * shift;
      if (ctx.world.obAt(sx, sz) !== 0) break;
      const shifted: Target = { ...lead.target, point: { x: sx, y: ctx.world.heightAt(sx, sz), z: sz } };
      const start: Start = { ...lead.start, heading: lead.start.heading + Math.atan2(shift, Math.max(5, dist2D(lp.x, lp.z, tp.x, tp.z))) };
      const pr = refine(s, start, shifted, 2);
      if (pr) bests.push({ probe: pr, start: { ...start, heading: pr.setup.heading, power: pr.power }, target: lead.target });
    }
    bests.sort((a, b) => a.probe.cost - b.probe.cost);
  }
  const walled = s.info.walled;
  // A wall a little past the rest, which a throw that runs long meets: the same shot, shorter.
  if (walled && bests[0].probe.parts.wallLong > t.wallShortChance && s.probes < t.maxProbes) {
    const lead = bests[0];
    const tp = lead.probe.rest;
    const D = dist2D(lp.x, lp.z, tp.x, tp.z);
    const u = 1 - Math.min(0.4 * D, lead.probe.parts.sigmaLong) / Math.max(1, D);
    const sx = lp.x + (tp.x - lp.x) * u;
    const sz = lp.z + (tp.z - lp.z) * u;
    if (ctx.world.obAt(sx, sz) === 0) {
      const short: Target = { ...lead.target, point: { x: sx, y: ctx.world.heightAt(sx, sz), z: sz } };
      const start: Start = { ...lead.start, wantMax: false, power: lead.start.power * Math.sqrt(u) };
      const pr = refine(s, start, short, 2);
      if (pr) bests.push({ probe: pr, start: { ...start, heading: pr.setup.heading, power: pr.power }, target: lead.target });
      bests.sort((a, b) => a.probe.cost - b.probe.cost);
    }
  }

  // A wall close beside the line on one side, a jamb or an end: the same shot, its line moved a
  // little away from it where it passes.
  if (walled && Math.abs(bests[0].probe.parts.wallSide) > t.wallShiftChance && s.probes < t.maxProbes) {
    const lead = bests[0];
    const q = lead.probe.parts;
    const tp = lead.probe.rest;
    const D = Math.max(5, dist2D(lp.x, lp.z, tp.x, tp.z));
    const h = dirToHeading(tp.x - lp.x, tp.z - lp.z);
    for (const m of t.wallShiftM) {
      if (s.probes >= t.maxProbes) break;
      // Moved m meters where it passes the wall, so the rest moves in proportion.
      const shift = -Math.sign(q.wallSide) * Math.min(0.6 * q.sigmaLat, (m * D) / Math.max(5, q.wallSideAt));
      const sx = tp.x + Math.cos(h) * shift;
      const sz = tp.z + Math.sin(h) * shift;
      if (ctx.world.obAt(sx, sz) !== 0) break;
      const moved: Target = { ...lead.target, point: { x: sx, y: ctx.world.heightAt(sx, sz), z: sz } };
      const start: Start = { ...lead.start, heading: lead.start.heading + Math.atan2(shift, D) };
      const pr = refine(s, start, moved, 2);
      if (pr) bests.push({ probe: pr, start: { ...start, heading: pr.setup.heading, power: pr.power }, target: lead.target });
    }
    bests.sort((a, b) => a.probe.cost - b.probe.cost);
  }
  const want = (tg: Target) => dist2D(lp.x, lp.z, tg.point.x, tg.point.z);
  const going = (p: Probe, tg: Target) => p.inBasket || p.dist >= t.escapeShare * want(tg);
  // Progress: the shot gets somewhere and leaves fewer strokes than the lie, at its planned rest
  // too, not only through the scatter around a rest that is no better.
  const progress = (p: Probe, tg: Target) => p.cost < here - t.stallMargin && p.parts.center < here - t.stallMargin && going(p, tg);

  // Going nowhere (in a shrub, behind a trunk, under a bank), no better off than now, or out of
  // trouble only a little better off: try a higher launch over the trouble, then an overhand.
  const escaped = new Set<Target>();
  const escape = (list: Target[], budget: number, launch = t.highLaunchDeg) => {
    for (const target of list) escaped.add(target);
    for (const target of list) {
      if (s.probes >= t.maxProbes + budget) break;
      const st = shortlist(ctx, pref, target.point, 1)[0];
      if (!st) continue;
      const high: Start = { ...st, shape: { ...st.shape, launchDeg: launch }, power: Math.min(1, st.power * 1.08) };
      const pr = refine(s, high, target, 2, budget);
      if (pr) bests.push({ probe: pr, start: { ...high, heading: pr.setup.heading, power: pr.power }, target });
    }
    for (const style of ['thumber', 'tomahawk'] as const) {
      for (const target of list) {
        if (s.probes >= t.maxProbes + budget) break;
        const st = shortlist(ctx, style, target.point, 1)[0];
        if (!st) continue;
        const pr = refine(s, st, target, 2, budget);
        if (pr) bests.push({ probe: pr, start: { ...st, heading: pr.setup.heading, power: pr.power }, target });
      }
    }
  };
  {
    const b0 = bests[0];
    // A wall in the way: a higher launch may carry it.
    if (b0.probe.shrub > 0.3 || !progress(b0.probe, b0.target) || (s.rough && here - b0.probe.cost < t.escapeCut) || (walled && b0.probe.wall)) {
      escape(targets.slice(0, 2), t.escapeProbes, walled && b0.probe.wall ? t.wallLaunchDeg : t.highLaunchDeg);
      bests.sort((a, b) => a.probe.cost - b.probe.cost);
    }
  }

  // Off the short grass the first meters of the throw should be open. A start through a shrub,
  // trunk, or rock is ruled out whenever an open line also makes progress; one that only passes
  // close is priced: a clip there wastes the throw.
  const open = (p: Probe) => opens(s.info, lp, p);
  if (s.rough && !bests.some((b) => open(b.probe) && progress(b.probe, b.target))) {
    const ot = openTarget(s, reach);
    if (ot) {
      for (const st of shortlist(ctx, pref, ot.point, 2)) {
        if (s.probes >= t.maxProbes + t.escapeProbes) break;
        const pr = refine(s, st, ot, 2, t.escapeProbes);
        if (pr) bests.push({ probe: pr, start: { ...st, heading: pr.setup.heading, power: pr.power }, target: ot });
      }
    }
  }
  const anyOpen = bests.some((b) => open(b.probe));
  let hard = s.rough && bests.some((b) => open(b.probe) && progress(b.probe, b.target));
  // A perfect throw that meets a wall is never the plan while one that misses every wall gets somewhere.
  const wallFree = (list: Entry[]) => walled && list.some((b) => !b.probe.wall && progress(b.probe, b.target));
  let clearOfWalls = wallFree(bests);
  const rank = (p: Probe): number => {
    if (clearOfWalls && p.wall) return Infinity;
    if (!s.rough || !anyOpen || open(p)) return p.cost;
    if (hard && startsThrough(s.info, lp, p)) return Infinity;
    return p.cost + t.startClipChance * Math.max(0, here - p.cost + t.treeHitLoss);
  };
  const byRank = (a: Probe, b: Probe) => {
    const ra = rank(a), rb = rank(b);
    return ra === rb ? a.cost - b.cost : ra - rb;
  };
  // Shots that make progress go to the full preview first.
  bests.sort((a, b) => Number(!progress(a.probe, a.target)) - Number(!progress(b.probe, b.target)) || byRank(a.probe, b.probe));

  // Finalists: full previews, with one correction each when the rest moved.
  const finals: Entry[] = [];
  const seen = new Set<string>();
  const keyOf = (p: Probe) => `${p.disc.id}|${p.setup.style}|${p.setup.shot}|${Math.round(p.setup.hyzerDeg)}|${Math.round(p.setup.launchDeg)}`;
  const finalize = (b: Entry, cap: number) => {
    seen.add(keyOf(b.probe));
    let fp = fullProbe(ctx, s.info, b.probe.disc, b.probe.setup, b.probe.power);
    s.full++;
    scoreProbe(ctx, s.info, fp, extrasFor(ctx, b.start.shape, fp.power));
    // Steer the full preview back onto the air probe's rest.
    const aim = b.probe.rest;
    const miss = dist2D(fp.rest.x, fp.rest.z, aim.x, aim.z);
    if (!fp.inBasket && miss > Math.max(t.refineTolM, 0.04 * b.probe.dist) && s.full < cap) {
      const setup = { ...fp.setup };
      setup.heading += clamp(angleDiff(dirToHeading(aim.x - lp.x, aim.z - lp.z), dirToHeading(fp.rest.x - lp.x, fp.rest.z - lp.z)), -0.3, 0.3);
      let power = fp.power;
      // A disc that lands and rolls on into a wall: land it short enough that the roll stops at the aim.
      const lw = fp.wall;
      const rolled = lw && dist2D(lp.x, lp.z, lw.x, lw.z) > dist2D(lp.x, lp.z, fp.landing.x, fp.landing.z) + 1;
      if (rolled || !(b.start.wantMax && power >= 1)) {
        const th = TUNING.throw;
        const landD = Math.max(1, dist2D(lp.x, lp.z, fp.landing.x, fp.landing.z));
        const ratio = rolled
          ? Math.max(0.3, b.probe.dist - dist2D(fp.landing.x, fp.landing.z, lw.x, lw.z) - t.rimM) / landD
          : b.probe.dist / Math.max(1, fp.dist);
        const frac = (th.swingFloor + th.swingSpan * power) * Math.pow(ratio, 1 / t.speedExponent);
        power = clamp((frac - th.swingFloor) / th.swingSpan, 0.05, 1);
      }
      const fp2 = fullProbe(ctx, s.info, b.probe.disc, setup, power);
      s.full++;
      scoreProbe(ctx, s.info, fp2, extrasFor(ctx, b.start.shape, power));
      if (byRank(fp2, fp) < 0) fp = fp2;
    }
    finals.push({ probe: fp, target: b.target, start: b.start, air: b.probe.rest });
  };
  for (const b of bests) {
    if (finals.length >= 2 || s.full >= t.maxFullProbes) break;
    if (rank(b.probe) === Infinity && finals.length > 0) break;
    if (seen.has(keyOf(b.probe))) continue;
    finalize(b, t.maxFullProbes);
  }
  // A full preview can start differently from its air probe, so rank the finalists again.
  finals.sort((a, b) => byRank(a.probe, b.probe));

  // The air probes were wrong: the shot they liked goes nowhere, or its full preview meets a wall.
  // Fly what was left out (a spot with a clear look, an escape over the trouble) and preview the
  // best of the rest.
  if (!progress(finals[0].probe, finals[0].target) || (walled && finals[0].probe.wall)) {
    const budget = t.escapeProbes + t.rescueProbes;
    const fresh: Target[] = [];
    const isNew = (p: Vec3) => !targets.some((o) => dist2D(o.point.x, o.point.z, p.x, p.z) < 10);
    const g = s.gated?.().find((c) => c.s < here && isNew(c.p));
    const look: Target[] = g ? [lookTarget(s, g.p, g.along)] : [];
    // Off the short grass with only the basket in mind, the priced lines have not been walked yet.
    for (const pt of s.priced?.() ?? []) {
      if (look.length >= t.rescueLines) break;
      if (isNew(pt.point) && !look.some((l) => dist2D(l.point.x, l.point.z, pt.point.x, pt.point.z) < 10)) look.push(pt);
    }
    if (s.rough && s.open === undefined) {
      const ot = openTarget(s, reach);
      if (ot && isNew(ot.point) && !look.some((l) => dist2D(l.point.x, l.point.z, ot.point.x, ot.point.z) < 10)) look.push(ot);
    }
    // Lines the first pass never had: all of them when it looked only at the basket.
    const added = new Set<Target>(s.priced || !g ? look : look.slice(1));
    for (const tg of look) {
      targets.push(tg);
      fresh.push(tg);
      const st = shortlist(ctx, pref, tg.point, 1)[0];
      const pr = st && s.probes < t.maxProbes + budget ? refine(s, st, tg, 3, budget) : null;
      if (pr) bests.push({ probe: pr, start: { ...st, heading: pr.setup.heading, power: pr.power }, target: tg });
    }
    escape([...fresh, ...targets.filter((tg) => !escaped.has(tg))].slice(0, 2), budget);
    hard = false;
    // Short is fine here, as long as the air probe says it leaves fewer strokes.
    // Out of trouble, an air probe that leaves the same way and rests where one already previewed
    // was stopped well short is wrong the same way: a bank in front of the lie stopped both.
    const wrong = s.rough ? finals.filter((f) => !progress(f.probe, f.target) && f.probe.dist < 0.5 * dist2D(lp.x, lp.z, f.air!.x, f.air!.z)) : [];
    const sameWay = (b: Entry, f: Entry) => dist2D(f.air!.x, f.air!.z, b.probe.rest.x, b.probe.rest.z) < t.wrongRestM
      && Math.abs(angleDiff(b.probe.setup.heading, f.probe.setup.heading)) < t.wrongHeadingRad;
    const rest = bests.filter((b) => !seen.has(keyOf(b.probe)) && b.probe.cost < here - t.stallMargin && !wrong.some((f) => sameWay(b, f)));
    clearOfWalls = wallFree(rest);
    rest.sort((a, b) => byRank(a.probe, b.probe));
    // Previews of the added lines must not crowd out the shots already in hand: they come extra.
    let cap = t.maxFullProbes + t.rescueFull;
    for (const b of rest) {
      if (s.full >= cap) break;
      if (seen.has(keyOf(b.probe))) continue;
      const before = s.full;
      finalize(b, added.has(b.target) ? cap + t.rescueFull : cap);
      if (added.has(b.target)) cap += s.full - before;
    }
    hard = s.rough && finals.some((f) => open(f.probe) && progress(f.probe, f.target));
    clearOfWalls = wallFree(finals);
    finals.sort((a, b) => byRank(a.probe, b.probe));
  }
  // Still into a wall: any finalist that misses every wall, or failing that the best air probe
  // that does, previewed, unless it costs far more than the strike.
  if (walled && finals[0].probe.wall) {
    let alt = finals.find((f) => !f.probe.wall);
    if (!alt) {
      const free = bests.filter((e) => !e.probe.wall && !e.probe.blocked && !seen.has(keyOf(e.probe))).sort((a, c) => a.probe.cost - c.probe.cost);
      for (const b of free.slice(0, t.wallSwapTries)) {
        if (seen.has(keyOf(b.probe))) continue;
        finalize(b, 0);
        if (!finals[finals.length - 1].probe.wall) { alt = finals[finals.length - 1]; break; }
      }
    }
    if (alt && alt.probe.cost < finals[0].probe.cost + t.wallSwapCost) {
      finals.splice(finals.indexOf(alt), 1);
      finals.unshift(alt);
    }
  }
  const win = finals[0];
  const pr = win.probe;
  if (caddieDebug.log) {
    for (const b of bests) caddieDebug.log(`cand-probe ${probeLine(b.probe)} target ${b.target.kind} ${b.target.point.x.toFixed(1)},${b.target.point.z.toFixed(1)}`);
    for (const f of finals) caddieDebug.log(`final ${probeLine(f.probe)} target ${f.target.kind} ${f.target.point.x.toFixed(1)},${f.target.point.z.toFixed(1)}`);
    caddieDebug.log(`chose ${probeLine(pr)} target ${win.target.kind} probes ${s.probes} full ${s.full}`);
  }
  return {
    setup: pr.setup,
    power: pr.power,
    prediction: pr.prediction!,
    note: noteFor(ctx, s.info, pr, win.target),
    kind: win.target.kind,
    target: win.target.point,
    cost: pr.cost,
    probes: s.probes,
    fullProbes: s.full,
    makeChance: null,
    canopy: Math.max(pr.canopy, pr.shrub),
    candidates: [...finals.map((f) => f.probe), ...bests.map((b) => b.probe)],
    targets: targets.map((t) => ({ point: t.point, kind: t.kind })),
  };
}

function probeLine(p: Probe): string {
  const q = p.parts;
  return `${p.disc.id} ${p.setup.style} ${p.setup.shot} hz ${p.setup.hyzerDeg.toFixed(0)} ln ${p.setup.launchDeg.toFixed(0)} p ${p.power.toFixed(2)} rest ${p.rest.x.toFixed(1)},${p.rest.z.toFixed(1)} dist ${p.dist.toFixed(1)} cost ${p.cost.toFixed(3)} center ${q.center.toFixed(3)} ring ${q.ring.toFixed(3)} flight ${q.flight.toFixed(3)} trees ${q.trees.toFixed(3)} extras ${q.extras.toFixed(3)} canopy ${p.canopy.toFixed(2)} shrub ${p.shrub.toFixed(2)} blocked ${p.blocked ? 1 : 0} surf ${p.restSurface}`;
}

function noteFor(ctx: CaddieContext, info: FieldInfo, pr: Probe, target: Target): string {
  const lp = ctx.lie.position;
  const tp = target.point;
  const h = pr.setup.heading;
  const rx = Math.cos(h), rz = Math.sin(h);
  const dT = dist2D(lp.x, lp.z, tp.x, tp.z);
  const bearingT = dirToHeading(tp.x - lp.x, tp.z - lp.z);
  const aimRight = Math.sin(angleDiff(h, bearingT)) * dT;
  const restRight = (pr.rest.x - lp.x) * rx + (pr.rest.z - lp.z) * rz;
  // RHBH (spin −1) fades left.
  const fadeSide = spinSignFor(ctx.golfer.handedness, pr.setup.style) < 0 ? -1 : 1;
  const trouble = pr.parts.obShare >= 0.125;
  const danger: -1 | 0 | 1 = trouble ? (pr.parts.obSide > 0.2 ? 1 : pr.parts.obSide < -0.2 ? -1 : 0) : 0;
  const dangerLong: -1 | 0 | 1 = trouble && danger === 0 ? (pr.parts.obLong > 0.2 ? 1 : pr.parts.obLong < -0.2 ? -1 : 0) : 0;
  // A gap was the plan, but the shot that won goes up and over: say that instead.
  const st = pr.setup.style;
  const over = st === 'tomahawk' || st === 'thumber'
    || pr.setup.launchDeg > defaultSetup(ctx.golfer, pr.disc, st, pr.setup.shot, 0).launchDeg + 0.5;
  let reason: LayupReason = target.reason === 'gap' && over ? 'over' : target.reason;
  // Water or OB past the target may be far past a throw that rests well short of it.
  if ((reason === 'water' || reason === 'ob') && target.kind !== 'basket' && dist2D(pr.rest.x, pr.rest.z, tp.x, tp.z) > 20 && !troubleAhead(ctx, pr.rest)) reason = 'reach';
  // A wall the throw goes over, through, or round is the play to name; one ahead of a layup is its reason.
  let wallKind: WallKind | undefined;
  if (hasWalls(ctx.world) && reason !== 'water' && reason !== 'ob' && reason !== 'mando') {
    const wp = wallPlay(info, ctx.lie.position, pr, target.kind !== 'basket');
    const generic = reason === 'reach' || reason === 'corner' || reason === null || (reason === 'trees' && target.kind === 'layup');
    if (wp && (wp.play !== 'wall' || generic)) {
      reason = wp.play;
      wallKind = wp.kind;
    }
  }
  return shotNote({
    disc: pr.disc, setup: pr.setup, power: pr.power, kind: target.kind, reason,
    aimRight, restRight, fadeSide, danger, dangerLong, dangerWater: pr.parts.waterShare > 0,
    restLeft: dist2D(pr.rest.x, pr.rest.z, ctx.world.basket.x, ctx.world.basket.z), wallKind,
  });
}

/** Never reached in practice: a straight throw at the basket with the putter. */
function fallbackPlan(ctx: CaddieContext): CaddiePlan {
  const disc = putterOf(ctx);
  const lp = ctx.lie.position;
  const B = ctx.world.basket;
  const setup = defaultSetup(ctx.golfer, disc, ctx.golfer.preferredStyle, 'approach', dirToHeading(B.x - lp.x, B.z - lp.z));
  const prediction = predictFlight(ctx.world, ctx.wind, ctx.golfer, disc, setup, 0.7, ctx.lie);
  return {
    setup, power: 0.7, prediction, note: `${disc.name}, flat, at the pin.`, kind: 'basket', target: { ...B },
    cost: Infinity, probes: 0, fullProbes: 1, makeChance: null, canopy: 0, candidates: [], targets: [],
  };
}
