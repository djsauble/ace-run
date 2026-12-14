/**
 * The caddie (DESIGN §8). For a lie it picks the target, then the disc, style, angle, heading,
 * and power, by flying candidate shots through the real simulator and scoring where they rest
 * in expected strokes to hole out.
 *
 * Coarse to fine: a few targets (the basket when a perfect throw can reach it, else the farthest
 * clear points along the path), a short list of discs per target from a cached reach table, a
 * few steering probes per disc, then angle, style, and aim-offset variants of the best shape, and
 * last a full preview of the finalists. A fixed probe budget keeps it fast and deterministic.
 */
import { CIRCLE2_M } from '../core/constants';
import { angleDiff, clamp, dirToHeading, dist2D } from '../core/math';
import type {
  CaddieContext, CaddieSuggestion, DiscDef, GolferDef, HoleWorld, LieInfo, ShotSetup, ShotType, ThrowStyle, Vec3,
} from '../core/types';
import { PERFECT, predictFlight } from '../physics/predict';
import { solvePuttDetailed } from '../physics/putt';
import { simulateThrow } from '../physics/sim';
import { computeRelease, defaultSetup, perfectSwing, spinSignFor } from '../physics/throwModel';
import { STILL_AIR } from '../physics/wind';
import { TUNING } from '../tuning';
import { expectedStrokes, fieldInfo, type FieldInfo, firstIndexAfter, lineBlock } from './field';
import { flatWorld } from './flat';
import { type LayupReason, puttNote, shotNote, type TargetKind } from './note';
import { airProbe, canopyExposure, fullProbe, type Probe, scoreProbe } from './probe';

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
}

interface Search {
  ctx: CaddieContext;
  info: FieldInfo;
  probes: number;
  full: number;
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
    if (putt.cost < Infinity) return putt;
  }
  const s: Search = { ctx, info, probes: 0, full: 0 };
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

function planPutt(ctx: CaddieContext, info: FieldInfo): CaddiePlan {
  const disc = putterOf(ctx);
  const det = solvePuttDetailed(ctx.world, ctx.wind, ctx.golfer, disc, ctx.lie, ctx.difficulty);
  const sol = det.solution;
  const pred = predictFlight(ctx.world, ctx.wind, ctx.golfer, disc, sol.setup, sol.power, ctx.lie);
  const B = ctx.world.basket;
  const lp = ctx.lie.position;
  // A putt the solver cannot reach, or one that meets a trunk or a bush, goes to the full search.
  const cx = canopyExposure(info, pred.points, pred.count);
  const clean = det.reachable && !pred.blocked && Math.max(cx.chance, cx.shrubChance) < 0.5;
  // After a miss: usually a short comebacker, a little longer from farther out.
  const miss = 1 + (0.1 * ctx.lie.distanceToBasket) / CIRCLE2_M;
  const cost = clean ? (1 - sol.makeChance) * miss : Infinity;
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

  const want = basketReach ? (basketBlock >= t.canopyClear ? t.layupTargets : trouble ? 1 : 0) : t.layupTargets;
  if (want === 0) return out;

  // Layups: the path ahead, as far as a clear line reaches.
  const pi = w.pathInfo(lp.x, lp.z);
  const n = w.path.length;
  const k0 = firstIndexAfter(info, pi.along - 10);
  const k1 = firstIndexAfter(info, Math.min(info.length - 12, pi.along + reach * 1.05));
  const stride = Math.max(1, Math.round(t.layupStepM / Math.max(0.5, info.length / Math.max(1, n - 1))));
  const cands: { p: Vec3; s: number; along: number }[] = [];
  const consider = (p: Vec3, along: number, extra: number) => {
    const d = dist2D(lp.x, lp.z, p.x, p.z);
    if (d < 10) return;
    if (w.obAt(p.x, p.z) !== 0) return;
    if (d > reachTo(p) * 1.02) return;
    const blk = lineBlock(info, lp.x, lp.y, lp.z, p.x, p.y, p.z);
    if (blk >= t.canopyClear) return;
    cands.push({ p, s: expectedStrokes(info, p.x, p.z) + (t.lieCost[w.surfaceAt(p.x, p.z)] ?? 0) + 0.5 * blk + extra, along });
  };
  for (let k = k0; k <= k1; k += stride) consider(w.path[k], info.along[k], 0);
  // Off the fairway or blocked: also look all around for an open spot to play to.
  const onShort = lie.surface === 'fairway' || lie.surface === 'tee' || lie.surface === 'green';
  if (!onShort || cands.length < 2) {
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
    out.push({ point: { ...nearest }, kind: 'punch', reason: 'trees' });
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
  }
  return out;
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
  for (let i = 0; i < maxProbes && s.probes < t.maxProbes + extraBudget; i++) {
    const pr = airProbe(ctx, info, start.shape.disc, setupFor(ctx, start.shape, h), p);
    s.probes++;
    scoreProbe(ctx, info, pr, extrasFor(ctx, start.shape, p));
    caddieDebug.log?.(`refine ${start.shape.disc.id} ${start.shape.shot} ${start.shape.style} hz${start.shape.hyzerDeg} ln${start.shape.launchDeg} h${(h * 180 / Math.PI).toFixed(1)} p${p.toFixed(2)} -> rest ${pr.rest.x.toFixed(1)},${pr.rest.z.toFixed(1)} target ${tp.x.toFixed(1)},${tp.z.toFixed(1)} cost ${pr.cost.toFixed(3)}${pr.blocked ? ' BLOCKED' : ''}`);
    if (!best || pr.cost < best.cost) best = pr;
    const dQ = Math.max(1, pr.dist);
    const err = dist2D(pr.rest.x, pr.rest.z, tp.x, tp.z);
    if (err < tol || pr.inBasket) break;
    // Stopped by a trunk well short: steering by where it fell would only chase the tree.
    if (pr.blocked && dist2D(lp.x, lp.z, pr.blocked.x, pr.blocked.z) < 0.7 * dT) break;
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
  return best;
}

/* ───────────────────────────── The search ───────────────────────────── */

function search(s: Search): CaddiePlan | null {
  const { ctx } = s;
  const t = TUNING.caddie;
  const pref = ctx.golfer.preferredStyle;
  const other: ThrowStyle = pref === 'backhand' ? 'forehand' : 'backhand';
  const reach = maxReach(ctx, pref);
  const targets = chooseTargets(s, reach);
  if (targets.length === 0) return null;

  // Coarse: a short list of discs at each target, hyzer 0, preferred style.
  const perTarget = targets.length === 1 ? t.shortlist : Math.max(2, t.shortlist - 1);
  const bests: { probe: Probe; start: Start; target: Target }[] = [];
  for (const target of targets) {
    for (const start of shortlist(ctx, pref, target.point, perTarget)) {
      const pr = refine(s, start, target, t.refineProbes);
      if (pr) bests.push({ probe: pr, start: { ...start, heading: pr.setup.heading, power: pr.power }, target });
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
  if (top.probe.canopy > 0.15) {
    variants.unshift({ ...top.start, shape: { ...top.start.shape, launchDeg: t.lowLaunchDeg }, power: Math.min(1, top.start.power * 1.08) });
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
    // Shift the target away from the side where misses cost more.
    const lp = ctx.lie.position;
    const tp = lead.target.point;
    const h = dirToHeading(tp.x - lp.x, tp.z - lp.z);
    for (const k of [1, 2]) {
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

  // Going nowhere (in a shrub, behind a trunk): try an overhand, released high over the trouble.
  {
    const b0 = bests[0];
    const lp = ctx.lie.position;
    const want = dist2D(lp.x, lp.z, b0.target.point.x, b0.target.point.z);
    if (b0.probe.dist < t.escapeShare * want || b0.probe.shrub > 0.3) {
      for (const style of ['thumber', 'tomahawk'] as const) {
        for (const target of targets.slice(0, 2)) {
          if (s.probes >= t.maxProbes + t.escapeProbes) break;
          const st = shortlist(ctx, style, target.point, 1)[0];
          if (!st) continue;
          const pr = refine(s, st, target, 2, t.escapeProbes);
          if (pr) bests.push({ probe: pr, start: { ...st, heading: pr.setup.heading, power: pr.power }, target });
        }
      }
      bests.sort((a, b) => a.probe.cost - b.probe.cost);
    }
  }

  // Finalists: full previews, with one correction each when the rest moved.
  const finals: { probe: Probe; target: Target; start: Start }[] = [];
  const seen = new Set<string>();
  for (const b of bests) {
    if (finals.length >= 2 || s.full >= t.maxFullProbes) break;
    const key = `${b.probe.disc.id}|${b.probe.setup.style}|${b.probe.setup.shot}|${Math.round(b.probe.setup.hyzerDeg)}|${Math.round(b.probe.setup.launchDeg)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let fp = fullProbe(ctx, s.info, b.probe.disc, b.probe.setup, b.probe.power);
    s.full++;
    scoreProbe(ctx, s.info, fp, extrasFor(ctx, b.start.shape, fp.power));
    // Steer the full preview back onto the air probe's rest.
    const aim = b.probe.rest;
    const lp = ctx.lie.position;
    const miss = dist2D(fp.rest.x, fp.rest.z, aim.x, aim.z);
    if (!fp.inBasket && miss > Math.max(TUNING.caddie.refineTolM, 0.04 * b.probe.dist) && s.full < t.maxFullProbes) {
      const setup = { ...fp.setup };
      setup.heading += clamp(angleDiff(dirToHeading(aim.x - lp.x, aim.z - lp.z), dirToHeading(fp.rest.x - lp.x, fp.rest.z - lp.z)), -0.3, 0.3);
      let power = fp.power;
      if (!(b.start.wantMax && power >= 1)) {
        const th = TUNING.throw;
        const frac = (th.swingFloor + th.swingSpan * power) * Math.pow(b.probe.dist / Math.max(1, fp.dist), 1 / t.speedExponent);
        power = clamp((frac - th.swingFloor) / th.swingSpan, 0.05, 1);
      }
      const fp2 = fullProbe(ctx, s.info, b.probe.disc, setup, power);
      s.full++;
      scoreProbe(ctx, s.info, fp2, extrasFor(ctx, b.start.shape, power));
      if (fp2.cost < fp.cost) fp = fp2;
    }
    finals.push({ probe: fp, target: b.target, start: b.start });
  }
  finals.sort((a, b) => a.probe.cost - b.probe.cost);
  const win = finals[0];
  const pr = win.probe;
  return {
    setup: pr.setup,
    power: pr.power,
    prediction: pr.prediction!,
    note: noteFor(ctx, pr, win.target),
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

function noteFor(ctx: CaddieContext, pr: Probe, target: Target): string {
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
  return shotNote({
    disc: pr.disc, setup: pr.setup, power: pr.power, kind: target.kind, reason: target.reason,
    aimRight, restRight, fadeSide, danger, dangerLong, dangerWater: pr.parts.waterShare > 0,
    restLeft: dist2D(pr.rest.x, pr.rest.z, ctx.world.basket.x, ctx.world.basket.z),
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
