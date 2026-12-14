/**
 * Free relief probe: how the obstacle-relief rule behaves, what lie it leaves, and where bots get stuck.
 *
 *   npx tsx tools/relief-probe.ts [options]
 *
 * --course <id|all>        course, or all three (default all)
 * --holes <spec>           1-18 or a list like 2,5,7-9 (default all)
 * --personas <a,b>         bot personas for the rounds (default novice,casual)
 * --golfer <id>            golfer (default bo); difficulty is always amateur
 * --rounds N               bot rounds per course and persona (default 40; 0 skips the rounds)
 * --seed N                 base seed (default 7919)
 * --grid M                 grid step for the static loop search (default 3; 0 skips it)
 * --ordinary N             also play N seeded off-fairway lies per course (no obstacle, off the
 *                          short grass, beyond 22 m) the same way, for the progress table (default 0)
 * --rule <name>            relief rule the grid replays: engine (default, the shipped
 *                          obstacleRelief), legacy (the straight-back rule it replaced), or
 *                          ringA..ringD (the nearest spot meeting that level of the ring search
 *                          below). Bot rounds always use the engine's rule.
 * --workers N              worker threads (default: cores minus one)
 * --json <file>            write every measured row as JSON
 * --quiet                  no progress lines
 *
 * What it measures:
 *  1. Bot rounds (simulateRoundWith, the real engine): every throw's lie, rest, relief granted (and
 *     the tier it reached) or wanted but unavailable (the rest is within RELIEF_TOUCH_M of an
 *     obstacle and the rule said no). Throws played from a relief lie: how often they hit foliage or
 *     a trunk within 3 m, and how often they come to rest in an obstacle again.
 *  2. The lie relief leaves: is the line to the basket, the line to the fairway ahead, and a fan of
 *     13 headings open; is there room to stand behind the lie.
 *  3. Stuck streaks: three or more throws in a row from lies within 4 m of each other. Plus a grid
 *     search: lies in or against an obstacle, or boxed in, played perfectly through resolveThrow,
 *     with the time each relief call took.
 *  4. Would a wider ring search have found a spot, at levels A (clear, in, dry, not nearer),
 *     B (A plus a dry walk there), C (B plus room to stand), D (C plus an open line).
 *  5. Progress: for grid lies (and --ordinary lies), the share where three perfect caddie throws
 *     fail to cut the caddie's own expected strokes (lie cost included, penalties added) by 0.3,
 *     and the meters gained toward the hole per perfect throw.
 */
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { planShot } from '../src/ai/caddie';
import { expectedStrokes, fieldInfo, firstIndexAfter } from '../src/ai/field';
import { simulateRoundWith, type ThrowTrace } from '../src/ai/harness';
import { steadyWind } from '../src/app/round/wind';
import { PLAYER_COLORS } from '../src/core/constants';
import { degToRad, dirToHeading, dist2D, radToDeg } from '../src/core/math';
import { createRng, hashSeed } from '../src/core/rng';
import type {
  BotPersona, CaddieContext, FlightEvent, HoleWorld, LieInfo, RockInstance, RoundConfig, ThrowOutcome, ThrowResult,
  TreeInstance, Vec2, Vec3, WallBox,
} from '../src/core/types';
import { courseById, COURSES } from '../src/courses';
import { DIFFICULTIES } from '../src/data/difficulty';
import { discById } from '../src/data/discs';
import { golferById } from '../src/data/golfers';
import { PERSONAS } from '../src/data/personas';
import { createRound, makeLie, reliefOf } from '../src/game';
import {
  obReliefPoint, obstacleRelief, RELIEF_CLEAR_M, RELIEF_TOUCH_M, type ObstacleRelief, type ReliefObstacle, type ReliefTier,
} from '../src/game/relief';
import { trunkRadiusAt } from '../src/physics/colliders';
import { PERFECT } from '../src/physics/predict';
import { simulateThrow } from '../src/physics/sim';
import { computeRelease, perfectSwing } from '../src/physics/throwModel';
import { createWindField } from '../src/physics/wind';
import { TUNING } from '../src/tuning';

/* ───────────────────────────── Rules ───────────────────────────── */

/** What a relief rule returns. Rules other than the engine's report no tier. */
export type ProbeRelief = Omit<ObstacleRelief, 'tier'> & { tier?: ReliefTier };

/** A relief rule: where a disc resting at `at` plays from, or null for "play it where it lies". */
export type ReliefFn = (world: HoleWorld, at: Vec3, cameFrom: Vec2 | null) => ProbeRelief | null;

const GIMME_M = 3;
const STUCK_M = 4;
const STAND_BACK_M = 0.8;
const STAND_R_M = 0.5;
/** A stance steeper than this has no room to stand (deg). */
const STAND_MAX_SLOPE_DEG = 20;
const LINE_START_M = 1.0;
const LINE_RISE_DEG = 9;
const LINE_STEP_M = 0.25;
const FAN_STEP_DEG = 15;
const RING_MAX_M = 12;
const RING_STEP_M = 0.25;
/** The straight-back rule's reach and step. */
const LEGACY_MAX_M = 5;
const LEGACY_STEP_M = 0.1;

/**
 * The relief rule the engine shipped before nearest-playable relief: straight back from the
 * basket to the first spot RELIEF_CLEAR_M clear, stopping at the first OB line, water, or hazard
 * edge, within LEGACY_MAX_M. Kept here so before and after come from one tool.
 */
export function legacyRelief(world: HoleWorld, at: Vec3, cameFrom: Vec2 | null = null): ProbeRelief | null {
  const ob = obstacleObjAt(world, at.x, at.z, RELIEF_TOUCH_M);
  if (!ob) return null;
  const B = world.basket;
  let dx = at.x - B.x;
  let dz = at.z - B.z;
  let len = Math.hypot(dx, dz);
  if (len < 1e-6 && cameFrom) {
    dx = cameFrom.x - at.x;
    dz = cameFrom.z - at.z;
    len = Math.hypot(dx, dz);
  }
  if (len < 1e-6) return null;
  dx /= len;
  dz /= len;
  const kind = world.obAt(at.x, at.z);
  for (let k = 1; k <= Math.round(LEGACY_MAX_M / LEGACY_STEP_M); k++) {
    const s = k * LEGACY_STEP_M;
    const x = at.x + dx * s;
    const z = at.z + dz * s;
    if (isOut(world, x, z) || world.obAt(x, z) !== kind) return null;
    if (!obstacleObjAt(world, x, z, RELIEF_CLEAR_M)) return { from: { ...at }, to: { x, z }, movedM: s, obstacle: ob.kind };
  }
  return null;
}

function ringRule(level: 'A' | 'B' | 'C' | 'D'): ReliefFn {
  return (world, at) => {
    const ob = obstacleObjAt(world, at.x, at.z, RELIEF_TOUCH_M);
    if (!ob) return null;
    const r = ringSearch(world, at.x, at.z, level);
    const hit = r[level];
    if (!hit) return null;
    return { from: { ...at }, to: { x: hit.x, z: hit.z }, movedM: hit.d, obstacle: ob.kind };
  };
}

/** The engine under test predates tiers: its relief is the straight-back rule. */
const LEGACY_ENGINE = !('tier' in (probeEngineTier() ?? { tier: 0 }));

function probeEngineTier(): ProbeRelief | null {
  // A disc in a lone shrub on an open hole always gets relief from either rule.
  const tree = { id: 0, species: 'shrub', archetype: 'shrub', x: 0, y: 0, z: -50, height: 1, trunkRadius: 0.05, canopyRadius: 1, canopyBottom: 0, variant: 0, rotation: 0 } as TreeInstance;
  const w = {
    basket: { x: 0, y: 0, z: -100 }, path: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -100 }], trees: [tree], rocks: [], walls: [],
    heightAt: () => 0, normalAt: (_x: number, _z: number, o: Vec3) => { o.x = 0; o.y = 1; o.z = 0; return o; },
    obAt: (x: number, z: number) => (Math.abs(x) > 50 || z > 20 || z < -120 ? 1 : 0), waterLevelAt: () => -Infinity,
    treesNear: (x: number, z: number, r: number, out: TreeInstance[]) => { out.length = 0; if (Math.hypot(x, z + 50) <= r + 0.05) out.push(tree); return out; },
    rocksNear: (_x: number, _z: number, _r: number, out: RockInstance[]) => { out.length = 0; return out; },
    wallsNear: (_x: number, _z: number, _r: number, out: WallBox[]) => { out.length = 0; return out; },
    pathInfo: (_x: number, z: number) => ({ along: Math.max(0, Math.min(100, -z)), offset: 0, halfWidth: 10 }),
  } as unknown as HoleWorld;
  return obstacleRelief(w, { x: 0, y: 0, z: -50 }, null);
}

export const RULES: Record<string, ReliefFn> = {
  engine: obstacleRelief,
  legacy: legacyRelief,
  ringA: ringRule('A'),
  ringB: ringRule('B'),
  ringC: ringRule('C'),
  ringD: ringRule('D'),
};

/* ───────────────────────────── Geometry ───────────────────────────── */

const treeTmp: TreeInstance[] = [];
const rockTmp: RockInstance[] = [];

interface Obj {
  kind: ReliefObstacle;
  id: string;
}

const rockId = (r: RockInstance) => `r${r.x.toFixed(2)},${r.z.toFixed(2)}`;
const isOut = (w: HoleWorld, x: number, z: number) => w.obAt(x, z) === 1 || w.waterLevelAt(x, z) > w.heightAt(x, z);

/** obstacleAt (game/relief.ts), but naming which obstacle. Same order, same margins. */
export function obstacleObjAt(w: HoleWorld, x: number, z: number, margin: number): Obj | null {
  for (const t of w.treesNear(x, z, 3 + margin, treeTmp)) {
    const d = Math.hypot(x - t.x, z - t.z);
    if (t.archetype === 'shrub') {
      if (d < t.canopyRadius + margin) return { kind: t.species === 'sage' ? 'sage' : 'shrub', id: `t${t.id}` };
    } else if (d < trunkRadiusAt(t, 0) + margin) return { kind: 'trunk', id: `t${t.id}` };
  }
  for (const r of w.rocksNear(x, z, margin, rockTmp)) {
    if (Math.hypot(x - r.x, z - r.z) < r.radius + margin) return { kind: 'rock', id: rockId(r) };
  }
  return null;
}

export interface Block {
  kind: 'ground' | ReliefObstacle;
  dist: number;
  id: string;
}

/**
 * First thing a flight line meets: from 1 m over the lie, rising at 9°, stepping 0.25 m along
 * `heading` for `len` m. Ground within 0.15 m of the line; a trunk within its radius + 0.3 m below
 * the tree's top; a shrub's spread + 0.2 m below its top; a rock as a squashed sphere + 0.2 m.
 */
export function flightBlock(w: HoleWorld, x0: number, z0: number, heading: number, len: number): Block | null {
  const y0 = w.heightAt(x0, z0) + LINE_START_M;
  const rise = Math.tan(degToRad(LINE_RISE_DEG));
  const dx = Math.sin(heading);
  const dz = -Math.cos(heading);
  for (let s = LINE_STEP_M; s <= len + 1e-9; s += LINE_STEP_M) {
    const x = x0 + dx * s;
    const z = z0 + dz * s;
    const y = y0 + s * rise;
    if (w.heightAt(x, z) > y - 0.15) return { kind: 'ground', dist: s, id: 'ground' };
    for (const t of w.treesNear(x, z, 2.5, treeTmp)) {
      const d = Math.hypot(x - t.x, z - t.z);
      const above = y - t.y;
      if (t.archetype === 'shrub') {
        if (d < t.canopyRadius + 0.2 && above < t.height) return { kind: t.species === 'sage' ? 'sage' : 'shrub', dist: s, id: `t${t.id}` };
      } else if (above < t.height && d < trunkRadiusAt(t, Math.max(0, above)) + 0.3) {
        return { kind: 'trunk', dist: s, id: `t${t.id}` };
      }
    }
    for (const r of w.rocksNear(x, z, 0.2, rockTmp)) {
      const a = r.radius + 0.2;
      const b = r.radius * r.squash + 0.2;
      const q = ((x - r.x) ** 2 + (z - r.z) ** 2) / (a * a) + ((y - r.y) ** 2) / (b * b);
      if (q < 1) return { kind: 'rock', dist: s, id: rockId(r) };
    }
  }
  return null;
}

/** Heading from a lie to the path point about 30 m farther along, clamped to the basket. */
export function fairwayAheadHeading(w: HoleWorld, x: number, z: number): number {
  const info = fieldInfo(w);
  const along = w.pathInfo(x, z).along + 30;
  const B = w.basket;
  let p: Vec2 = B;
  if (along < info.length) p = w.path[firstIndexAfter(info, along)];
  if (dist2D(x, z, p.x, p.z) < 1) p = B;
  return dirToHeading(p.x - x, p.z - z);
}

const normalTmp: Vec3 = { x: 0, y: 1, z: 0 };
const slopeAt = (w: HoleWorld, x: number, z: number) => radToDeg(Math.acos(Math.min(1, w.normalAt(x, z, normalTmp).y)));

export interface Stand {
  /** Obstacle overlapping the stance circle, or null. */
  blocked: ReliefObstacle | null;
  wetOrOb: boolean;
  slopeStandDeg: number;
  slopeLieDeg: number;
  ok: boolean;
  okNew: boolean;
}

/**
 * Room to stand: a 0.5 m circle centred 0.8 m behind the lie, away from the basket, or away from
 * `heading` when given. `ok` ignores the lie's own slope (as the scout measured it); `okNew` adds
 * it, as the engine's rule does.
 */
export function standRoom(w: HoleWorld, x: number, z: number, heading?: number): Stand {
  let ux: number;
  let uz: number;
  if (heading === undefined) {
    const B = w.basket;
    ux = x - B.x;
    uz = z - B.z;
    const l = Math.hypot(ux, uz) || 1;
    ux /= l;
    uz /= l;
  } else {
    ux = -Math.sin(heading);
    uz = Math.cos(heading);
  }
  const cx = x + ux * STAND_BACK_M;
  const cz = z + uz * STAND_BACK_M;
  let blocked: ReliefObstacle | null = null;
  for (const t of w.treesNear(cx, cz, 3 + STAND_R_M, treeTmp)) {
    const d = Math.hypot(cx - t.x, cz - t.z);
    if (t.archetype === 'shrub') {
      if (d < t.canopyRadius + STAND_R_M) { blocked = t.species === 'sage' ? 'sage' : 'shrub'; break; }
    } else if (d < trunkRadiusAt(t, 0) + STAND_R_M) { blocked = 'trunk'; break; }
  }
  if (!blocked) {
    for (const r of w.rocksNear(cx, cz, STAND_R_M, rockTmp)) {
      if (Math.hypot(cx - r.x, cz - r.z) < r.radius + STAND_R_M) { blocked = 'rock'; break; }
    }
  }
  let wetOrOb = isOut(w, cx, cz);
  for (let k = 0; k < 8 && !wetOrOb; k++) {
    const a = (k * Math.PI) / 4;
    wetOrOb = isOut(w, cx + Math.cos(a) * STAND_R_M, cz + Math.sin(a) * STAND_R_M);
  }
  const slopeStandDeg = slopeAt(w, cx, cz);
  const slopeLieDeg = slopeAt(w, x, z);
  const ok = !blocked && !wetOrOb && slopeStandDeg <= STAND_MAX_SLOPE_DEG;
  return { blocked, wetOrOb, slopeStandDeg, slopeLieDeg, ok, okNew: ok && slopeLieDeg <= STAND_MAX_SLOPE_DEG };
}

export interface LieQuality {
  /** First block on the 8 m line to the basket (shorter when the basket is nearer). */
  ahead: Block | null;
  /** The same toward the fairway 30 m ahead. */
  fairway: Block | null;
  /** Of 13 headings, basket bearing −90..+90 in 15° steps, how many are open for 3 m and for 8 m. */
  fan3: number;
  fan8: number;
  stand: Stand;
  /** Room to stand (with the lie's slope) toward the basket or toward the fairway ahead. */
  standAny: boolean;
  /** A direction, basket or fairway ahead, with both room to stand and an open 8 m line. */
  playable: boolean;
}

export function lieQuality(w: HoleWorld, x: number, z: number): LieQuality {
  const B = w.basket;
  const hb = dirToHeading(B.x - x, B.z - z);
  const db = dist2D(x, z, B.x, B.z);
  const ahead = flightBlock(w, x, z, hb, Math.max(LINE_STEP_M, Math.min(8, db)));
  const fairway = flightBlock(w, x, z, fairwayAheadHeading(w, x, z), 8);
  let fan3 = 0;
  let fan8 = 0;
  for (let k = -6; k <= 6; k++) {
    const b = flightBlock(w, x, z, hb + degToRad(k * FAN_STEP_DEG), 8);
    if (!b) fan8++;
    if (!b || b.dist > 3) fan3++;
  }
  const hf = fairwayAheadHeading(w, x, z);
  const stand = standRoom(w, x, z);
  const standB = stand.okNew;
  const standF = standRoom(w, x, z, hf).okNew;
  return {
    ahead, fairway, fan3, fan8, stand, standAny: standB || standF,
    playable: (standB && !ahead) || (standF && !fairway),
  };
}

/**
 * Why a rule gave no relief. The straight-back rule: its ray met an edge, or found no clear spot.
 * The engine's rule: nothing clear (with a dry walk) in its reach.
 */
export function nullReason(w: HoleWorld, at: Vec3, cameFrom: Vec2 | null, legacy: boolean): 'edge' | 'noClear' | 'atBasket' {
  if (!legacy) return dist2D(at.x, at.z, w.basket.x, w.basket.z) < 1e-6 && !cameFrom ? 'atBasket' : 'noClear';
  const B = w.basket;
  let dx = at.x - B.x;
  let dz = at.z - B.z;
  let len = Math.hypot(dx, dz);
  if (len < 1e-6 && cameFrom) {
    dx = cameFrom.x - at.x;
    dz = cameFrom.z - at.z;
    len = Math.hypot(dx, dz);
  }
  if (len < 1e-6) return 'atBasket';
  dx /= len;
  dz /= len;
  const kind = w.obAt(at.x, at.z);
  for (let k = 1; k <= Math.round(LEGACY_MAX_M / LEGACY_STEP_M); k++) {
    const s = k * LEGACY_STEP_M;
    const x = at.x + dx * s;
    const z = at.z + dz * s;
    if (isOut(w, x, z) || w.obAt(x, z) !== kind) return 'edge';
    if (!obstacleObjAt(w, x, z, RELIEF_CLEAR_M)) return 'noClear';
  }
  return 'noClear';
}

export interface RingHit { x: number; z: number; d: number }
export type RingResult = Record<'A' | 'B' | 'C' | 'D', RingHit | null>;

/**
 * Nearest spot around a lie, ring by ring (0.25 m to 12 m), meeting each level cumulatively.
 * A: clear of every obstacle by RELIEF_CLEAR_M, in bounds, dry, same hazard status, no nearer the basket.
 * B: A plus a straight walk there that never crosses OB, water, or a hazard edge.
 * C: B plus room to stand. D: C plus an open 8 m line to the basket or the fairway ahead.
 * `stopAt` ends the search once that level is found.
 */
export function ringSearch(w: HoleWorld, x0: number, z0: number, stopAt: 'A' | 'B' | 'C' | 'D' = 'D'): RingResult {
  const B = w.basket;
  const d0 = dist2D(x0, z0, B.x, B.z);
  const kind = w.obAt(x0, z0);
  const out: RingResult = { A: null, B: null, C: null, D: null };
  for (let r = RING_STEP_M; r <= RING_MAX_M + 1e-9; r += RING_STEP_M) {
    const n = Math.max(24, Math.ceil((2 * Math.PI * r) / 0.5));
    // Start each ring straight back from the basket, so ties favor the line of play.
    const a0 = Math.atan2(z0 - B.z, x0 - B.x);
    for (let k = 0; k < n; k++) {
      const j = k === 0 ? 0 : (k % 2 ? (k + 1) / 2 : -k / 2);
      const a = a0 + (j * 2 * Math.PI) / n;
      const x = x0 + Math.cos(a) * r;
      const z = z0 + Math.sin(a) * r;
      if (dist2D(x, z, B.x, B.z) < d0 - 1e-6) continue;
      if (isOut(w, x, z) || w.obAt(x, z) !== kind) continue;
      if (obstacleObjAt(w, x, z, RELIEF_CLEAR_M)) continue;
      const hit = { x, z, d: r };
      if (!out.A) out.A = hit;
      if (stopAt === 'A') return out;
      if (out.B && out.C && out.D) return out;
      let walk = true;
      const steps = Math.ceil(r / 0.1);
      for (let s = 1; s <= steps && walk; s++) {
        const u = s / steps;
        const px = x0 + (x - x0) * u;
        const pz = z0 + (z - z0) * u;
        if (isOut(w, px, pz) || w.obAt(px, pz) !== kind) walk = false;
      }
      if (!walk) continue;
      if (!out.B) out.B = hit;
      if (stopAt === 'B') return out;
      if (!standRoom(w, x, z).ok) continue;
      if (!out.C) out.C = hit;
      if (stopAt === 'C') return out;
      const db = dist2D(x, z, B.x, B.z);
      const open = !flightBlock(w, x, z, dirToHeading(B.x - x, B.z - z), Math.min(8, db))
        || !flightBlock(w, x, z, fairwayAheadHeading(w, x, z), 8);
      if (!open) continue;
      out.D = hit;
      return out;
    }
  }
  return out;
}

/* ───────────────────────────── Rows ───────────────────────────── */

const r2 = (v: number) => Math.round(v * 100) / 100;

interface QualityRow {
  aheadKind: string | null;
  aheadM: number | null;
  aheadSame: boolean;
  fairwayKind: string | null;
  fairwayM: number | null;
  fan3: number;
  fan8: number;
  standBlocked: string | null;
  standWet: boolean;
  standSlope: number;
  lieSlope: number;
  standOk: boolean;
  standAny: boolean;
  playable: boolean;
}

function qualityRow(w: HoleWorld, x: number, z: number, srcId: string | null): QualityRow {
  const q = lieQuality(w, x, z);
  return {
    aheadKind: q.ahead?.kind ?? null,
    aheadM: q.ahead ? r2(q.ahead.dist) : null,
    aheadSame: !!q.ahead && q.ahead.id === srcId,
    fairwayKind: q.fairway?.kind ?? null,
    fairwayM: q.fairway ? r2(q.fairway.dist) : null,
    fan3: q.fan3,
    fan8: q.fan8,
    standBlocked: q.stand.blocked,
    standWet: q.stand.wetOrOb,
    standSlope: r2(q.stand.slopeStandDeg),
    lieSlope: r2(q.stand.slopeLieDeg),
    standOk: q.stand.ok,
    standAny: q.standAny,
    playable: q.playable,
  };
}

interface RingRow { A: number | null; B: number | null; C: number | null; D: number | null }
const ringRow = (r: RingResult): RingRow => ({ A: r.A?.d ?? null, B: r.B?.d ?? null, C: r.C?.d ?? null, D: r.D?.d ?? null });

/** One relief case from a round: granted by the engine, or wanted and unavailable. */
interface ReliefCase {
  course: string;
  hole: number;
  persona: string;
  seed: number;
  x: number;
  z: number;
  kind: ReliefObstacle;
  granted: boolean;
  movedM: number | null;
  /** The tier the engine reported, or '-' when it reports none. */
  tier: string | null;
  why: string | null;
  afterOb: boolean;
  /** Quality of the lie the player plays next (the relief spot, or the obstacle lie). */
  q: QualityRow;
  ring: RingRow;
}

interface ThrowRow {
  hole: number;
  n: number;
  lieX: number;
  lieZ: number;
  lieSurface: string;
  lieD: number;
  restX: number;
  restZ: number;
  disc: string;
  style: string;
  shot: string;
  power: number;
  quality: string;
  aim: string;
  firstHit: string | null;
  firstHitM: number | null;
  holed: boolean;
  gimme: boolean;
  pickedUp: boolean;
  reason: string | null;
  penalty: number;
  relief: { kind: string; movedM: number; srcId: string | null; tier: string } | null;
  wantedNull: { kind: string; why: string } | null;
  lieFromRelief: { kind: string; srcId: string | null } | null;
}

interface Streak {
  course: string;
  hole: number;
  persona: string;
  seed: number;
  x: number;
  z: number;
  surface: string;
  lieD: number;
  obstruction: number;
  slope: number;
  inObstacle: string | null;
  fromRelief: string | null;
  q: QualityRow;
  throws: { disc: string; style: string; shot: string; power: number; aim: string; quality: string; firstHit: string | null; firstHitM: number | null; restD: number }[];
  strokes: number;
  ended: string;
  bucket: string;
}

const HIT_TYPES = new Set<FlightEvent['type']>(['trunk', 'foliage', 'rock', 'ground', 'water']);

function firstHit(result: ThrowResult, lie: Vec3): { type: string; m: number } | null {
  for (const e of result.events) {
    if (HIT_TYPES.has(e.type)) return { type: e.type, m: r2(dist2D(lie.x, lie.z, e.position.x, e.position.z)) };
  }
  return null;
}

/** Where the engine looked for obstacle relief after this throw, or null when it did not look. */
function reliefSpot(w: HoleWorld, result: ThrowResult, out: ThrowOutcome): { at: Vec3; afterOb: boolean } | null {
  if (out.holed || out.pickedUp || out.reason === 'mando') return null;
  let at: Vec3;
  let afterOb = false;
  if (out.reason === 'ob' || out.reason === 'water') {
    if (w.dropZone) return null;
    const back = obReliefPoint(w, result);
    if (!back) return null;
    at = { x: back.x, y: w.heightAt(back.x, back.z), z: back.z };
    afterOb = true;
  } else at = result.rest.position;
  if (dist2D(at.x, at.z, w.basket.x, w.basket.z) <= GIMME_M) return null;
  return { at, afterOb };
}

/* ───────────────────────────── Worker: rounds ───────────────────────────── */

interface RoundJob { kind: 'round'; id: number; course: string; holes: number[]; persona: BotPersona['id']; golfer: string; seed: number }
interface GridJob { kind: 'grid'; id: number; course: string; hole: number; golfer: string; seed: number; step: number; rule: string; ordinary: number }
type Job = RoundJob | GridJob;

interface RoundDone {
  kind: 'round';
  id: number;
  course: string;
  persona: string;
  seed: number;
  throws: number;
  rows: ThrowRow[];
  cases: ReliefCase[];
  streaks: Streak[];
  mismatches: string[];
}

function configFor(course: string, holes: number[], golfer: string, seed: number, maxOverPar = 4): RoundConfig {
  const c = courseById(course);
  return {
    courseId: course, holes, mode: 'stroke',
    players: [{ name: 'Bot', golferId: golfer, device: 'kbm', swing: 'threeClick', difficulty: 'amateur', tee: 'pro', color: PLAYER_COLORS[0] }],
    wind: c.defaultWind, timeOfDay: c.defaultTime, gimmeM: GIMME_M, maxOverPar, seed,
  };
}

function runRound(job: RoundJob): RoundDone {
  const rows: ThrowRow[] = [];
  const cases: ReliefCase[] = [];
  const mismatches: string[] = [];
  const worlds = new Map<number, HoleWorld>();
  const lies = new Map<number, LieInfo[]>();
  let prevRelief: { hole: number; kind: string; srcId: string | null } | null = null;
  const rep = simulateRoundWith(configFor(job.course, job.holes, job.golfer, job.seed), [PERSONAS[job.persona]], job.seed, (t: ThrowTrace) => {
    const w = t.ctx.world;
    const hole = t.record.hole;
    worlds.set(hole, w);
    const lie = t.ctx.lie;
    (lies.get(hole) ?? lies.set(hole, []).get(hole)!).push(lie);
    const out = t.outcome;
    const rel = reliefOf(out);
    const spot = reliefSpot(w, t.result, out);
    const obj = spot ? obstacleObjAt(w, spot.at.x, spot.at.z, RELIEF_TOUCH_M) : null;
    if (rel && !obj) mismatches.push(`${job.course} ${hole}: relief granted but no obstacle found at ${rel.from.x.toFixed(1)},${rel.from.z.toFixed(1)}`);
    if (obj && rel && obj.kind !== rel.obstacle) mismatches.push(`${job.course} ${hole}: kind ${obj.kind} vs ${rel.obstacle}`);
    let wantedNull: ThrowRow['wantedNull'] = null;
    if (spot && obj) {
      const granted = !!rel;
      const why = granted ? null : nullReason(w, spot.at, lie.position, LEGACY_ENGINE);
      if (!granted) wantedNull = { kind: obj.kind, why: why! };
      const at = rel ? rel.to : spot.at;
      cases.push({
        course: job.course, hole, persona: job.persona, seed: job.seed, x: r2(spot.at.x), z: r2(spot.at.z), kind: obj.kind,
        granted, movedM: rel ? r2(rel.movedM) : null, tier: rel ? (rel.tier ?? '-') : null, why, afterOb: spot.afterOb,
        q: qualityRow(w, at.x, at.z, obj.id),
        ring: ringRow(ringSearch(w, spot.at.x, spot.at.z)),
      });
    }
    const fh = firstHit(t.result, lie.position);
    const fromRel = prevRelief && prevRelief.hole === hole && t.record.throwNumber > 1 ? { kind: prevRelief.kind, srcId: prevRelief.srcId } : null;
    rows.push({
      hole, n: t.record.throwNumber, lieX: r2(lie.position.x), lieZ: r2(lie.position.z), lieSurface: lie.surface,
      lieD: r2(lie.distanceToBasket), restX: r2(t.result.rest.position.x), restZ: r2(t.result.rest.position.z),
      disc: t.play.setup.discId, style: t.play.setup.style, shot: t.play.setup.shot, power: r2(t.play.plan.power),
      quality: t.play.swing.quality, aim: t.play.plan.kind, firstHit: fh?.type ?? null, firstHitM: fh?.m ?? null,
      holed: out.holed, gimme: out.gimme, pickedUp: out.pickedUp, reason: out.reason, penalty: out.penalty,
      relief: rel ? { kind: rel.obstacle, movedM: r2(rel.movedM), srcId: obj?.id ?? null, tier: rel.tier ?? '-' } : null,
      wantedNull, lieFromRelief: fromRel,
    });
    prevRelief = rel ? { hole, kind: rel.obstacle, srcId: obj?.id ?? null } : null;
  });
  const capped = new Set(rep.players[0].capped);
  const streaks = findStreaks(job, rows, worlds, lies, capped);
  return { kind: 'round', id: job.id, course: job.course, persona: job.persona, seed: job.seed, throws: rows.length, rows, cases, streaks, mismatches };
}

function findStreaks(job: RoundJob, rows: ThrowRow[], worlds: Map<number, HoleWorld>, lies: Map<number, LieInfo[]>, capped: Set<number>): Streak[] {
  const out: Streak[] = [];
  const byHole = new Map<number, ThrowRow[]>();
  for (const r of rows) (byHole.get(r.hole) ?? byHole.set(r.hole, []).get(r.hole)!).push(r);
  for (const [hole, list] of byHole) {
    const w = worlds.get(hole)!;
    const lieList = lies.get(hole)!;
    let i = 0;
    while (i < list.length) {
      if (list[i].holed) { i++; continue; }
      let j = i + 1;
      while (j < list.length && !list[j].holed
        && list.slice(i, j).every((p) => dist2D(p.lieX, p.lieZ, list[j].lieX, list[j].lieZ) <= STUCK_M)) j++;
      if (j - i >= 3) out.push(describeStreak(job, w, hole, list, lieList, i, j, capped.has(hole)));
      i = j - i >= 3 ? j : i + 1;
    }
  }
  return out;
}

function describeStreak(job: RoundJob, w: HoleWorld, hole: number, list: ThrowRow[], lieList: LieInfo[], i: number, j: number, capped: boolean): Streak {
  const first = list[i];
  const lie = lieList[i];
  const obj = obstacleObjAt(w, first.lieX, first.lieZ, RELIEF_TOUCH_M);
  const fromRelief = list.slice(i, j).find((r) => r.lieFromRelief)?.lieFromRelief ?? null;
  const q = qualityRow(w, first.lieX, first.lieZ, fromRelief?.srcId ?? obj?.id ?? null);
  const throws = list.slice(i, j).map((r) => ({
    disc: r.disc, style: r.style, shot: r.shot, power: r.power, aim: r.aim, quality: r.quality,
    firstHit: r.firstHit, firstHitM: r.firstHitM, restD: r2(dist2D(r.restX, r.restZ, w.basket.x, w.basket.z)),
  }));
  let ended: string;
  if (j < list.length) {
    const nx = list[j];
    ended = nx.holed ? (nx.gimme ? 'gimme' : 'holed') : `escaped ${dist2D(nx.lieX, nx.lieZ, first.lieX, first.lieZ).toFixed(1)} m`;
  } else {
    const last = list[j - 1];
    ended = last.pickedUp ? 'pickup' : capped ? 'throw cap' : 'hole over';
  }
  const strokes = list.slice(i, j).reduce((a, r) => a + 1 + r.penalty, 0);
  const s: Streak = {
    course: job.course, hole, persona: job.persona, seed: job.seed, x: first.lieX, z: first.lieZ, surface: first.lieSurface,
    lieD: first.lieD, obstruction: r2(lie.obstruction), slope: r2(lie.slopeDeg), inObstacle: obj?.kind ?? null,
    fromRelief: fromRelief?.kind ?? null, q, throws, strokes, ended, bucket: '',
  };
  s.bucket = classify(s, lie);
  return s;
}

/** A streak's cause, from evidence, highest priority first. */
function classify(s: Streak, lie: LieInfo): string {
  if (s.inObstacle === 'shrub' || s.inObstacle === 'sage') return 'in shrub/sage, relief unavailable';
  if (s.inObstacle === 'trunk' || s.inObstacle === 'rock') return `against ${s.inObstacle}, relief unavailable`;
  if (s.fromRelief && s.q.aheadKind && s.q.aheadKind !== 'ground') {
    return s.q.aheadSame ? 'relief granted, same obstacle dead ahead' : 'relief granted, other obstacle dead ahead';
  }
  const n = s.throws.length;
  const count = (f: (t: Streak['throws'][number]) => boolean) => s.throws.filter(f).length;
  if (s.lieD <= 20 && count((t) => t.shot === 'putt') >= n / 2) {
    return lie.elevationToBasket > 0.4 ? 'putt rolls back down a slope' : 'putting, other';
  }
  if (count((t) => t.firstHit === 'ground' && (t.firstHitM ?? 99) < 6) >= n / 2 && (s.q.aheadKind === 'ground' || s.q.fan8 <= 2)) {
    return 'steep rise / cliff base ahead';
  }
  if (count((t) => t.firstHit === 'trunk') >= n / 2) return 'trunk on the line';
  if (count((t) => t.firstHit === 'foliage') >= n / 2) return 'canopy / branches';
  if (count((t) => t.firstHit === 'rock') >= n / 2) return 'rock on the line';
  if (s.q.aheadKind === 'shrub' || s.q.aheadKind === 'sage') return 'shrub/sage on the line';
  if (count((t) => t.firstHit === 'ground' && (t.firstHitM ?? 99) < 6) >= n / 2) return 'short ground contact, line open';
  return 'other';
}

/* ───────────────────────────── Worker: grid ───────────────────────────── */

interface GridLie {
  course: string;
  hole: number;
  x: number;
  z: number;
  inObstacle: string | null;
  fan3: number;
  /** Where the rule put the first lie, if it moved it. */
  startX: number;
  startZ: number;
  startD: number;
  relief0: number | null;
  /** The relief rule's tier at the first lie, and how long the call took (ms). */
  tier0: string | null;
  reliefMs: number | null;
  gains: number[];
  gain3: number;
  /** Progress along the centreline after each throw, and stuck by that measure too. */
  alongGains: number[];
  stuckAlong: boolean;
  /** The caddie's expected strokes at the start, then after each throw with penalties added (0 once holed). */
  es: number[];
  holed: boolean;
  stuck: boolean;
  throws: { disc: string; style: string; shot: string; power: number; aim: string; firstHit: string | null; firstHitM: number | null; relief: string | null; reason: string | null }[];
  q: QualityRow;
  ring: RingRow | null;
  cause: string;
}

interface GridDone { kind: 'grid'; id: number; course: string; hole: number; sampled: number; lies: GridLie[]; ordinary: GridLie[]; dropZoneIssues: string[] }

function runGrid(job: GridJob): GridDone {
  const rule = RULES[job.rule] ?? obstacleRelief;
  const cfg = configFor(job.course, [job.hole], job.golfer, job.seed, 0);
  const engine = createRound(cfg);
  engine.startHole();
  const w = engine.world();
  const golfer = golferById(job.golfer);
  const bag = golfer.bag.map((id) => discById(id));
  const diff = DIFFICULTIES.amateur;
  const steady = createWindField(steadyWind(engine.windState()), w, hashSeed(job.seed, 'windField', job.hole), diff.windScale);
  const B = w.basket;
  const dropZoneIssues: string[] = [];
  for (const dz of [w.dropZone, ...w.mandos.map((m) => m.dropZone)]) {
    if (!dz) continue;
    const o = obstacleObjAt(w, dz.x, dz.z, RELIEF_TOUCH_M);
    if (o) dropZoneIssues.push(`${job.course} ${job.hole}: drop zone ${dz.x.toFixed(1)},${dz.z.toFixed(1)} is in/against a ${o.kind}`);
  }
  const lies: GridLie[] = [];
  let sampled = 0;
  const { minX, maxX, minZ, maxZ } = w.bounds;
  const x0 = Math.ceil(minX / job.step) * job.step;
  const z0 = Math.ceil(minZ / job.step) * job.step;
  for (let x = x0; x <= maxX; x += job.step) {
    for (let z = z0; z <= maxZ; z += job.step) {
      if (isOut(w, x, z)) continue;
      if (!nearCentreline(w, x, z, 60)) continue;
      if (dist2D(x, z, B.x, B.z) <= GIMME_M) continue;
      sampled++;
      const obj = obstacleObjAt(w, x, z, RELIEF_TOUCH_M);
      let fan3 = -1;
      if (!obj) {
        fan3 = lieQuality(w, x, z).fan3;
        if (fan3 > 0) continue;
      }
      lies.push(playGridLie(job, engine, w, golfer, bag, steady, rule, x, z, obj));
    }
  }
  // Ordinary off-fairway lies, seeded per hole: near the line of play, off the short grass, clear.
  const ordinary: GridLie[] = [];
  const rng = createRng(hashSeed(job.seed, 'ordinary', job.course, job.hole));
  for (let tries = 0; tries < 20000 && ordinary.length < job.ordinary; tries++) {
    const x = minX + (maxX - minX) * rng.next();
    const z = minZ + (maxZ - minZ) * rng.next();
    if (isOut(w, x, z) || w.obAt(x, z) !== 0 || !nearCentreline(w, x, z, 40)) continue;
    if (dist2D(x, z, B.x, B.z) <= 22 || SHORT.has(w.surfaceAt(x, z)) || obstacleObjAt(w, x, z, RELIEF_TOUCH_M)) continue;
    ordinary.push(playGridLie(job, engine, w, golfer, bag, steady, rule, r2(x), r2(z), null));
  }
  return { kind: 'grid', id: job.id, course: job.course, hole: job.hole, sampled, lies, ordinary, dropZoneIssues };
}

const SHORT = new Set(['fairway', 'tee', 'green', 'path', 'water']);

/** The caddie's own expected strokes from a spot, its lie included. */
function esAt(w: HoleWorld, x: number, z: number): number {
  return expectedStrokes(fieldInfo(w), x, z) + (TUNING.caddie.lieCost[w.surfaceAt(x, z)] ?? 0);
}

/** Within `max` m of a centreline sample, and not behind the pro tee. */
function nearCentreline(w: HoleWorld, x: number, z: number, max: number): boolean {
  let best = Infinity;
  let bi = 0;
  for (let i = 0; i < w.path.length; i++) {
    const d = (w.path[i].x - x) ** 2 + (w.path[i].z - z) ** 2;
    if (d < best) { best = d; bi = i; }
  }
  if (Math.sqrt(best) > max) return false;
  if (bi === 0 && w.path.length > 1) {
    const a = w.path[0];
    const b = w.path[1];
    if ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z) < 0) return false;
  }
  return true;
}

function playGridLie(
  job: GridJob, engine: ReturnType<typeof createRound>, w: HoleWorld, golfer: ReturnType<typeof golferById>,
  bag: ReturnType<typeof discById>[], steady: ReturnType<typeof createWindField>, rule: ReliefFn,
  x: number, z: number, obj: Obj | null,
): GridLie {
  const at: Vec3 = { x, y: w.heightAt(x, z), z };
  const t0 = performance.now();
  const r0 = obj ? rule(w, at, null) : null;
  const reliefMs = obj ? performance.now() - t0 : null;
  const sx = r0 ? r0.to.x : x;
  const sz = r0 ? r0.to.z : z;
  const p = engine.state.players[0];
  p.holedOut = false;
  p.pickedUp = false;
  p.holeStrokes = 1;
  p.lie = makeLie(w, sx, sz, false, golfer);
  const startD = p.lie.distanceToBasket;
  const startAlong = w.pathInfo(sx, sz).along;
  const gains: number[] = [];
  const alongGains: number[] = [];
  const throws: GridLie['throws'] = [];
  const es: number[] = [r2(esAt(w, sx, sz))];
  let penalty = 0;
  let holed = false;
  for (let k = 0; k < 4; k++) {
    if (k === 3 && startD - (p.lie?.distanceToBasket ?? 0) >= 5) break;
    const lie = p.lie!;
    const ctx: CaddieContext = { world: w, wind: steady, golfer, bag, lie, difficulty: DIFFICULTIES.amateur };
    const plan = planShot(ctx);
    const disc = bag.find((d) => d.id === plan.setup.discId) ?? discById(plan.setup.discId);
    const swing = perfectSwing(plan.power);
    const release = computeRelease({ golfer, disc, setup: plan.setup, swing, lie, difficulty: PERFECT, seed: hashSeed(job.seed, 'gridRelease', job.hole, k) });
    const result = simulateThrow(w, steady, disc, release, { seed: hashSeed(job.seed, 'gridSim', job.hole, Math.round(x * 10), Math.round(z * 10), k) });
    const out = engine.resolveThrow(plan.setup, swing, result);
    let rel: ProbeRelief | null = reliefOf(out);
    if (rule !== obstacleRelief && out.newLie) {
      // Swap the engine's relief for the rule under test, from the spot the engine looked at.
      const spot = reliefSpot(w, result, out);
      if (spot) {
        rel = obstacleObjAt(w, spot.at.x, spot.at.z, RELIEF_TOUCH_M) ? rule(w, spot.at, lie.position) : null;
        const to = rel ? rel.to : spot.at;
        p.lie = makeLie(w, to.x, to.z, false, golfer);
      }
    }
    const fh = firstHit(result, lie.position);
    throws.push({
      disc: disc.id, style: plan.setup.style, shot: plan.setup.shot, power: r2(plan.power), aim: plan.kind,
      firstHit: fh?.type ?? null, firstHitM: fh?.m ?? null, relief: rel ? `${rel.obstacle} ${rel.movedM.toFixed(1)}` : null, reason: out.reason,
    });
    penalty += out.penalty;
    if (out.holed) {
      holed = true;
      es.push(r2(penalty));
      gains.push(r2(startD));
      alongGains.push(r2(fieldInfo(w).length - startAlong));
      break;
    }
    es.push(r2(esAt(w, p.lie!.position.x, p.lie!.position.z) + penalty));
    gains.push(r2(startD - p.lie!.distanceToBasket));
    alongGains.push(r2(w.pathInfo(p.lie!.position.x, p.lie!.position.z).along - startAlong));
  }
  const holedIn3 = holed && gains.length <= 3;
  const gain3 = holedIn3 ? startD : gains[Math.min(2, gains.length - 1)];
  const stuck = !holedIn3 && gains.length >= 3 && gains[2] < 5;
  const g: GridLie = {
    course: job.course, hole: job.hole, x, z, inObstacle: obj?.kind ?? null, fan3: obj ? -1 : 0,
    startX: r2(sx), startZ: r2(sz), startD: r2(startD), relief0: r0 ? r2(r0.movedM) : null,
    tier0: r0 ? (r0.tier ?? '-') : null, reliefMs,
    gains, gain3: r2(gain3), alongGains, es, stuckAlong: stuck && alongGains.length >= 3 && alongGains[2] < 5, holed, stuck, throws,
    q: qualityRow(w, sx, sz, obj?.id ?? null),
    ring: obj ? ringRow(ringSearch(w, x, z)) : null,
    cause: '',
  };
  g.cause = g.stuck ? gridCause(g, w) : '';
  return g;
}

function gridCause(g: GridLie, w: HoleWorld): string {
  const lieObj = obstacleObjAt(w, g.startX, g.startZ, RELIEF_TOUCH_M);
  if (lieObj) return `in/against ${lieObj.kind}, relief unavailable`;
  if (g.relief0 !== null && g.q.aheadKind && g.q.aheadKind !== 'ground') return g.q.aheadSame ? 'relief granted, same obstacle dead ahead' : 'relief granted, other obstacle dead ahead';
  const n = g.throws.length;
  const c = (f: (t: GridLie['throws'][number]) => boolean) => g.throws.filter(f).length;
  if (c((t) => t.firstHit === 'ground' && (t.firstHitM ?? 99) < 6) >= n / 2 && (g.q.aheadKind === 'ground' || g.q.fan8 <= 2)) return 'steep rise / cliff base ahead';
  if (c((t) => t.relief !== null) >= n / 2) return 'relief loop (each throw ends in an obstacle)';
  if (c((t) => t.firstHit === 'trunk') >= n / 2) return 'trunk on the line';
  if (c((t) => t.firstHit === 'foliage') >= n / 2) return 'canopy / branches';
  if (c((t) => t.firstHit === 'rock') >= n / 2) return 'rock on the line';
  if (g.q.aheadKind === 'shrub' || g.q.aheadKind === 'sage') return 'shrub/sage on the line';
  if (g.startD <= 20) return 'putting';
  return 'other';
}

if (!isMainThread) {
  parentPort!.on('message', (job: Job | null) => {
    if (job === null) process.exit(0);
    try {
      parentPort!.postMessage(job.kind === 'round' ? runRound(job) : runGrid(job));
    } catch (e) {
      parentPort!.postMessage({ kind: 'error', id: job.id, error: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) });
    }
  });
  void workerData;
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Run only as a script, so other tools can import the geometry helpers.
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

/* ───────────────────────────── Main ───────────────────────────── */

interface Args {
  course: string; holes: string; personas: string; golfer: string; rounds: number; seed: number; grid: number; ordinary: number;
  rule: string; workers: number; json: string | null; quiet: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    course: 'all', holes: 'all', personas: 'novice,casual', golfer: 'bo', rounds: 40, seed: 7919, grid: 3, ordinary: 0, rule: 'engine',
    workers: Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1), json: null, quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => argv[++i];
    switch (k) {
      case '--course': a.course = val(); break;
      case '--holes': a.holes = val(); break;
      case '--personas': a.personas = val(); break;
      case '--golfer': a.golfer = val(); break;
      case '--rounds': a.rounds = Math.max(0, Math.round(Number(val()))); break;
      case '--seed': a.seed = Math.round(Number(val())); break;
      case '--grid': a.grid = Number(val()); break;
      case '--ordinary': a.ordinary = Math.max(0, Math.round(Number(val()))); break;
      case '--rule': a.rule = val(); break;
      case '--workers': a.workers = Math.max(1, Math.round(Number(val()))); break;
      case '--json': a.json = val(); break;
      case '--quiet': a.quiet = true; break;
      default:
        console.error(`unknown argument: ${k}\nsee the header of tools/relief-probe.ts`);
        process.exit(2);
    }
  }
  if (!RULES[a.rule]) throw new Error(`unknown rule ${a.rule}; known: ${Object.keys(RULES).join(', ')}`);
  return a;
}

function parseHoles(spec: string): number[] {
  if (spec === 'all') return Array.from({ length: 18 }, (_, i) => i + 1);
  const out: number[] = [];
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-').map(Number);
    for (let h = a; h <= (b || a); h++) out.push(h);
  }
  return out;
}

async function runJobs(jobs: Job[], workers: number, log: (s: string) => void): Promise<(RoundDone | GridDone)[]> {
  const done: (RoundDone | GridDone)[] = [];
  const errors: string[] = [];
  let next = 0;
  const t0 = performance.now();
  // Longest first, so the grid jobs do not trail.
  const order = [...jobs].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'grid' ? -1 : 1));
  await new Promise<void>((resolve) => {
    if (order.length === 0) return resolve();
    let alive = Math.min(workers, order.length);
    for (let k = 0; k < Math.min(workers, order.length); k++) {
      const worker = new Worker(new URL(import.meta.url));
      const feed = () => worker.postMessage(next < order.length ? order[next++] : null);
      worker.on('message', (m: RoundDone | GridDone | { kind: 'error'; error: string }) => {
        if (m.kind === 'error') errors.push(m.error);
        else done.push(m);
        const n = done.length + errors.length;
        if (n % Math.max(1, Math.round(order.length / 20)) === 0) log(`  ${n}/${order.length} jobs, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
        feed();
      });
      worker.on('error', (e) => errors.push(String(e)));
      worker.on('exit', () => { if (--alive === 0) resolve(); });
      feed();
    }
  });
  if (errors.length) console.error(`${errors.length} job(s) failed. First:\n${errors[0]}`);
  return done;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const log = (s: string) => { if (!args.quiet) console.log(s); };
  const courses = args.course === 'all' ? COURSES.map((c) => c.id) : args.course.split(',');
  const holes = parseHoles(args.holes);
  const personas = args.personas.split(',') as BotPersona['id'][];
  const jobs: Job[] = [];
  for (const course of courses) {
    for (const persona of personas) {
      for (let r = 0; r < args.rounds; r++) {
        jobs.push({ kind: 'round', id: jobs.length, course, holes, persona, golfer: args.golfer, seed: hashSeed(args.seed, 'round', r) });
      }
    }
    if (args.grid > 0) {
      holes.forEach((hole, i) => {
        // The course's ordinary lies, spread over its holes.
        const ordinary = Math.floor(args.ordinary / holes.length) + (i < args.ordinary % holes.length ? 1 : 0);
        jobs.push({ kind: 'grid', id: jobs.length, course, hole, golfer: args.golfer, seed: args.seed, step: args.grid, rule: args.rule, ordinary });
      });
    }
  }
  log(`Relief probe: ${jobs.length} jobs on ${args.workers} workers, rule ${args.rule}, seed ${args.seed}.`);
  const t0 = performance.now();
  const done = await runJobs(jobs, args.workers, log);
  const rounds = done.filter((d): d is RoundDone => d.kind === 'round');
  const grids = done.filter((d): d is GridDone => d.kind === 'grid');
  log(`Done in ${((performance.now() - t0) / 1000).toFixed(0)} s.`);

  const report = new Report();
  if (rounds.length) {
    report.frequency(courses, rounds);
    report.fromRelief(courses, rounds);
    report.quality(courses, rounds.flatMap((r) => r.cases));
    report.streaks(courses, rounds);
  }
  if (grids.length) {
    report.grid(courses, grids, args.rule);
    report.progress(courses, grids);
  }
  report.rings(courses, rounds.flatMap((r) => r.cases), grids.flatMap((g) => g.lies));
  const mism = rounds.flatMap((r) => r.mismatches);
  const dz = [...new Set(grids.flatMap((g) => g.dropZoneIssues))];
  console.log('');
  console.log(`Checks: ${mism.length} relief/obstacle mismatches${mism.length ? ` (first: ${mism[0]})` : ''}; ${dz.length} drop zones in or against an obstacle${dz.length ? `: ${dz.join('; ')}` : ''}.`);

  if (args.json) {
    writeFileSync(args.json, JSON.stringify({
      args, rounds: rounds.map((r) => ({ course: r.course, persona: r.persona, seed: r.seed, throws: r.rows })),
      cases: rounds.flatMap((r) => r.cases), streaks: rounds.flatMap((r) => r.streaks), grid: grids, mismatches: mism, dropZoneIssues: dz,
    }));
    console.log(`Wrote ${args.json}.`);
  }
}

/* ───────────────────────────── Tables ───────────────────────────── */

const pad = (s: string | number, n: number) => String(s).padStart(n);
const padR = (s: string | number, n: number) => String(s).padEnd(n);
const pct = (a: number, b: number) => (b > 0 ? `${((100 * a) / b).toFixed(0)}%` : '-');

function quant(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
}
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '-');

function table(head: string[], rows: (string | number)[][], widths: number[]): void {
  console.log(head.map((h, i) => (i === 0 ? padR(h, widths[i]) : pad(h, widths[i]))).join(' '));
  for (const r of rows) console.log(r.map((c, i) => (i === 0 ? padR(c, widths[i]) : pad(c, widths[i]))).join(' '));
}

const KINDS: ReliefObstacle[] = ['shrub', 'sage', 'trunk', 'rock'];

class Report {
  frequency(courses: string[], rounds: RoundDone[]): void {
    console.log(`\n1. Relief in bot rounds (engine rule${LEGACY_ENGINE ? ', straight back' : ''}). granted / wanted-but-null by obstacle; null split by edge (OB, water, hazard met first) and noClear (nothing clear in reach). Tiers p/s/c: playable, standable, clear.`);
    const rows: (string | number)[][] = [];
    for (const c of courses) {
      const rs = rounds.filter((r) => r.course === c);
      const throws = rs.reduce((a, r) => a + r.throws, 0);
      const cs = rs.flatMap((r) => r.cases);
      const g = cs.filter((x) => x.granted);
      const nl = cs.filter((x) => !x.granted);
      const byK = (xs: ReliefCase[]) => KINDS.map((k) => xs.filter((x) => x.kind === k).length).join('/');
      const mv = g.map((x) => x.movedM!);
      const tiers = ['playable', 'standable', 'clear'].map((t) => g.filter((x) => x.tier === t).length).join('/');
      rows.push([c, rs.length, throws, g.length, pct(g.length, throws), byK(g), tiers, nl.length, byK(nl),
        nl.filter((x) => x.why === 'edge').length, nl.filter((x) => x.why === 'noClear').length,
        cs.filter((x) => x.afterOb).length, f1(quant(mv, 0.5)), f1(quant(mv, 0.9)), f1(Math.max(0, ...mv))]);
    }
    const cs = rounds.flatMap((r) => r.cases);
    const g = cs.filter((x) => x.granted);
    const all = g.map((x) => x.movedM!);
    rows.push(['all', rounds.length, rounds.reduce((a, r) => a + r.throws, 0), g.length, pct(g.length, rounds.reduce((a, r) => a + r.throws, 0)),
      KINDS.map((k) => g.filter((x) => x.kind === k).length).join('/'), ['playable', 'standable', 'clear'].map((t) => g.filter((x) => x.tier === t).length).join('/'),
      cs.length - g.length, KINDS.map((k) => cs.filter((x) => !x.granted && x.kind === k).length).join('/'),
      cs.filter((x) => x.why === 'edge').length, cs.filter((x) => x.why === 'noClear').length, cs.filter((x) => x.afterOb).length,
      f1(quant(all, 0.5)), f1(quant(all, 0.9)), f1(Math.max(0, ...all))]);
    table(['course', 'rounds', 'throws', 'granted', '%thr', 'sh/sa/tr/rk', 'p/s/c', 'null', 'sh/sa/tr/rk', 'edge', 'noClear', 'afterOB', 'mv p50', 'p90', 'max'],
      rows, [16, 6, 7, 7, 5, 13, 11, 5, 13, 5, 7, 7, 6, 5, 5]);
    const bins = [0, 1, 2, 3, 4, 5, 6, 7, 8.01];
    console.log(`movedM histogram (all courses): ${bins.slice(0, -1).map((b, i) => `${b}-${Math.floor(bins[i + 1])} m: ${all.filter((m) => m > b && m <= bins[i + 1]).length}`).join(', ')}`);
  }

  fromRelief(courses: string[], rounds: RoundDone[]): void {
    console.log('\n1b. Throws played from a relief lie, against throws from other non-tee lies: first contact with foliage or a trunk within 3 m, and coming to rest in an obstacle again (relief granted or wanted on that throw).');
    const rows: (string | number)[][] = [];
    for (const c of [...courses, 'all']) {
      const rs = rounds.filter((r) => c === 'all' || r.course === c).flatMap((r) => r.rows);
      const rel = rs.filter((r) => r.lieFromRelief);
      const other = rs.filter((r) => !r.lieFromRelief && r.n > 1);
      const hit3 = (r: ThrowRow) => (r.firstHit === 'foliage' || r.firstHit === 'trunk') && (r.firstHitM ?? 99) <= 3;
      const again = (r: ThrowRow) => !!(r.relief || r.wantedNull);
      rows.push([c, rel.length, rel.filter(hit3).length, pct(rel.filter(hit3).length, rel.length), rel.filter(again).length, pct(rel.filter(again).length, rel.length),
        other.length, other.filter(hit3).length, pct(other.filter(hit3).length, other.length), pct(other.filter(again).length, other.length)]);
    }
    table(['course', 'fromRel', 'hit3', '%', 'again', '%', 'other', 'hit3', '%', 'again%'], rows, [16, 7, 5, 4, 5, 4, 7, 5, 5, 6]);
  }

  quality(courses: string[], cases: ReliefCase[]): void {
    console.log('\n2. The lie after relief. "granted" scores the relief spot; "null" scores the obstacle lie the player keeps.');
    console.log('ahead: 8 m line to the basket blocked (by kind g/sh/sa/tr/rk), same = blocked by the obstacle relief came from. fw: line to the fairway 30 m on.');
    console.log('fan: of 13 headings (basket ±90°), open at 3 m and 8 m (mean, and share with none). stand: 0.5 m circle 0.8 m behind the lie.');
    const rows: (string | number)[][] = [];
    for (const c of courses) {
      for (const granted of [true, false]) {
        const xs = cases.filter((x) => x.course === c && x.granted === granted);
        const n = xs.length;
        const blk = xs.filter((x) => x.q.aheadKind);
        const byK = ['ground', ...KINDS].map((k) => blk.filter((x) => x.q.aheadKind === k).length).join('/');
        rows.push([`${c} ${granted ? 'granted' : 'null'}`, n, pct(blk.length, n), byK, pct(xs.filter((x) => x.q.aheadSame).length, n),
          f1(quant(blk.map((x) => x.q.aheadM!), 0.5)), pct(xs.filter((x) => x.q.fairwayKind).length, n),
          f1(xs.reduce((a, x) => a + x.q.fan3, 0) / Math.max(1, n)), pct(xs.filter((x) => x.q.fan3 === 0).length, n),
          f1(xs.reduce((a, x) => a + x.q.fan8, 0) / Math.max(1, n)), pct(xs.filter((x) => x.q.fan8 === 0).length, n),
          pct(xs.filter((x) => x.q.standBlocked).length, n), KINDS.map((k) => xs.filter((x) => x.q.standBlocked === k).length).join('/'),
          pct(xs.filter((x) => x.q.standWet).length, n), f1(quant(xs.map((x) => x.q.standSlope), 0.5)), f1(quant(xs.map((x) => x.q.standSlope), 0.9)),
          f1(quant(xs.map((x) => x.q.lieSlope), 0.5)), f1(quant(xs.map((x) => x.q.lieSlope), 0.9)), pct(xs.filter((x) => x.q.standOk).length, n),
          pct(xs.filter((x) => x.q.aheadKind && x.q.fairwayKind).length, n), pct(xs.filter((x) => x.q.standAny).length, n), pct(xs.filter((x) => x.q.playable).length, n)]);
      }
    }
    for (const granted of [true, false]) {
      const xs = cases.filter((x) => x.granted === granted);
      const n = xs.length;
      rows.push([`all ${granted ? 'granted' : 'null'}`, n, pct(xs.filter((x) => x.q.aheadKind).length, n), '', pct(xs.filter((x) => x.q.aheadSame).length, n), '',
        pct(xs.filter((x) => x.q.fairwayKind).length, n), '', '', '', '', pct(xs.filter((x) => x.q.standBlocked).length, n), '', '', '', '', '', '',
        pct(xs.filter((x) => x.q.standOk).length, n), pct(xs.filter((x) => x.q.aheadKind && x.q.fairwayKind).length, n),
        pct(xs.filter((x) => x.q.standAny).length, n), pct(xs.filter((x) => x.q.playable).length, n)]);
    }
    table(['course / case', 'n', 'ahead', 'g/sh/sa/tr/rk', 'same', 'at m', 'fw', 'fan3', '0@3', 'fan8', '0@8', 'stBlk', 'sh/sa/tr/rk', 'wet', 'stSl50', 'p90', 'lieSl50', 'p90', 'standOK', 'both', 'stAny', 'play'],
      rows, [24, 4, 5, 14, 5, 5, 5, 5, 4, 5, 4, 5, 11, 4, 6, 5, 7, 5, 7, 5, 5, 5]);
    console.log('standOK: stance toward the basket, stance slope only (the scout\'s measure). both: lines to basket and fairway both blocked. stAny: stance toward either, lie slope included. play: a direction with stance and an open line.');
    // Granted relief by obstacle kind, all courses.
    console.log('Granted relief by obstacle kind, all courses: blocked ahead / same obstacle ahead / fan3 mean / fan8 mean');
    for (const k of KINDS) {
      const xs = cases.filter((x) => x.granted && x.kind === k);
      if (!xs.length) continue;
      console.log(`  ${padR(k, 6)} n ${pad(xs.length, 4)}  ahead ${pad(pct(xs.filter((x) => x.q.aheadKind).length, xs.length), 4)}  same ${pad(pct(xs.filter((x) => x.q.aheadSame).length, xs.length), 4)}  fan3 ${f1(xs.reduce((a, x) => a + x.q.fan3, 0) / xs.length)}  fan8 ${f1(xs.reduce((a, x) => a + x.q.fan8, 0) / xs.length)}`);
    }
  }

  streaks(courses: string[], rounds: RoundDone[]): void {
    const all = rounds.flatMap((r) => r.streaks);
    console.log(`\n3a. Stuck streaks in bot rounds: ${STUCK_M} m, 3+ throws, none holed. ${all.length} streaks, ${all.reduce((a, s) => a + s.strokes, 0)} strokes.`);
    const buckets = [...new Set(all.map((s) => s.bucket))].sort();
    const rows: (string | number)[][] = [];
    for (const b of buckets) {
      rows.push([b, ...courses.map((c) => all.filter((s) => s.course === c && s.bucket === b).length), all.filter((s) => s.bucket === b).reduce((a, s) => a + s.strokes, 0)]);
    }
    rows.push(['total', ...courses.map((c) => all.filter((s) => s.course === c).length), all.reduce((a, s) => a + s.strokes, 0)]);
    rows.push(['throws in rounds', ...courses.map((c) => rounds.filter((r) => r.course === c).reduce((a, r) => a + r.throws, 0)), '']);
    table(['bucket', ...courses, 'strokes'], rows, [40, ...courses.map(() => 16), 8]);
    const ends = new Map<string, number>();
    for (const s of all) { const k = s.ended.startsWith('escaped') ? 'escaped' : s.ended; ends.set(k, (ends.get(k) ?? 0) + 1); }
    console.log(`Ended: ${[...ends].map(([k, v]) => `${k} ${v}`).join(', ')}`);
    console.log('\nWorst 15 (most strokes): course hole persona seed | lie x,z | surface d slope | obstacle fromRelief | ahead fan3/fan8 stand | throws (disc style shot power -> first hit @m) | ended | bucket');
    for (const s of [...all].sort((a, b) => b.strokes - a.strokes).slice(0, 15)) {
      const th = s.throws.map((t) => `${t.disc} ${t.style} ${t.shot} ${t.power.toFixed(2)}->${t.firstHit ?? '-'}@${t.firstHitM ?? '-'}`).join('; ');
      console.log(`  ${s.course} ${s.hole} ${s.persona} ${s.seed} | ${s.x.toFixed(1)},${s.z.toFixed(1)} | ${s.surface} ${s.lieD.toFixed(0)}m ${s.slope.toFixed(0)}deg | ${s.inObstacle ?? '-'} ${s.fromRelief ?? '-'} | ${s.q.aheadKind ?? 'open'}${s.q.aheadM !== null ? `@${s.q.aheadM}` : ''} ${s.q.fan3}/${s.q.fan8} ${s.q.standOk ? 'ok' : 'cramped'} | ${s.strokes} strokes: ${th} | ${s.ended} | ${s.bucket}`);
    }
  }

  grid(courses: string[], grids: GridDone[], rule: string): void {
    console.log(`\n3b. Grid search (rule ${rule}): lies on the grid in/against an obstacle or with 0 of 13 headings open at 3 m, played perfectly (caddie shot, perfect swing, steady wind) through resolveThrow.`);
    console.log('stuck = three throws gain under 5 m toward the basket in total (from the lie the rule plays from).');
    const rows: (string | number)[][] = [];
    for (const c of courses) {
      const gs = grids.filter((g) => g.course === c);
      const lies = gs.flatMap((g) => g.lies);
      const obs = lies.filter((l) => l.inObstacle);
      const boxed = lies.filter((l) => !l.inObstacle);
      const stuck = lies.filter((l) => l.stuck);
      rows.push([c, gs.reduce((a, g) => a + g.sampled, 0), obs.length, KINDS.map((k) => obs.filter((l) => l.inObstacle === k).length).join('/'), boxed.length,
        stuck.length, stuck.filter((l) => l.inObstacle).length, stuck.filter((l) => !l.inObstacle).length, pct(stuck.length, lies.length),
        stuck.filter((l) => l.stuckAlong).length]);
    }
    table(['course', 'sampled', 'inObst', 'sh/sa/tr/rk', 'boxed', 'stuck', 'stuckObs', 'stuckBoxed', '%', '+along'], rows, [16, 8, 7, 15, 6, 6, 8, 10, 5, 6]);
    console.log('+along: stuck lies that also gained under 5 m along the centreline (not a dogleg punch-out).');
    const stuck = grids.flatMap((g) => g.lies).filter((l) => l.stuck);
    const causes = [...new Set(stuck.map((l) => l.cause))].sort();
    console.log('Stuck grid lies by cause:');
    for (const k of causes) console.log(`  ${padR(k, 48)} ${courses.map((c) => pad(stuck.filter((l) => l.course === c && l.cause === k).length, 5)).join(' ')}   along: ${courses.map((c) => pad(stuck.filter((l) => l.course === c && l.cause === k && l.stuckAlong).length, 4)).join(' ')}`);
    console.log(`  ${padR('(columns: ' + courses.join(', ') + ')', 48)}`);
    const obsLies = grids.flatMap((g) => g.lies).filter((l) => l.reliefMs !== null);
    for (const c of courses) {
      const xs = obsLies.filter((l) => l.course === c);
      const ms = xs.map((l) => l.reliefMs!);
      const tiers = ['playable', 'standable', 'clear', '-'].map((t) => xs.filter((l) => l.tier0 === t).length).join('/');
      console.log(`Relief at grid obstacle lies, ${c}: ${xs.length} lies, granted p/s/c/untiered ${tiers}, null ${xs.filter((l) => l.tier0 === null).length}; call time mean ${(ms.reduce((a, v) => a + v, 0) / Math.max(1, ms.length)).toFixed(3)} ms, p99 ${f1(quant(ms, 0.99))} ms, max ${f1(Math.max(0, ...ms))} ms`);
    }
    console.log('Stuck grid lies, worst first (least gain), up to 100: course hole x,z | obstacle | start x,z d | gains | throws | cause');
    for (const l of [...stuck].sort((a, b) => a.gain3 - b.gain3).slice(0, 100)) {
      console.log(`  ${l.course} ${l.hole} ${l.x},${l.z} | ${l.inObstacle ?? `boxed`}${l.relief0 !== null ? ` relief ${l.relief0}m ${l.tier0}` : ''} | ${l.startX},${l.startZ} ${l.startD.toFixed(0)}m | ${l.gains.join(',')} (along ${l.alongGains.join(',')}) | ${l.throws.map((t) => `${t.disc} ${t.style} ${t.shot} ${t.power}->${t.firstHit ?? '-'}@${t.firstHitM ?? '-'}${t.relief ? ` rel ${t.relief}` : ''}${t.reason ? ` ${t.reason}` : ''}`).join('; ')} | ${l.cause}`);
    }
  }

  progress(courses: string[], grids: GridDone[]): void {
    console.log('\n5. Progress from grid lies (and --ordinary lies), three perfect caddie throws. noProg: the caddie\'s expected strokes (lie cost in, penalties added) fall by under 0.3. m/throw: meters gained toward the hole per throw; 1st: the first throw.');
    const rows: (string | number)[][] = [];
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, v) => a + v, 0) / xs.length : NaN);
    const cut = (l: GridLie) => l.es[0] - l.es[Math.min(3, l.es.length - 1)];
    for (const c of [...courses, 'all']) {
      const gs = grids.filter((g) => c === 'all' || g.course === c);
      const sets: [string, GridLie[]][] = [
        ['obstacle', gs.flatMap((g) => g.lies).filter((l) => l.inObstacle)],
        ['boxed', gs.flatMap((g) => g.lies).filter((l) => !l.inObstacle)],
        ['ordinary', gs.flatMap((g) => g.ordinary)],
      ];
      for (const [name, ls] of sets) {
        if (!ls.length) continue;
        const noProg = ls.filter((l) => cut(l) < 0.3).length;
        const per = ls.flatMap((l) => l.gains.slice(0, 3).map((g, i) => (i === 0 ? g : g - l.gains[i - 1])));
        rows.push([`${c} ${name}`, ls.length, ls.filter((l) => l.stuck).length, noProg, pct(noProg, ls.length), f1(mean(per)), f1(mean(ls.map((l) => l.gains[0]))), mean(ls.map(cut)).toFixed(2)]);
      }
    }
    table(['course / lies', 'n', 'stuck', 'noProg', '%', 'm/throw', '1st', 'ES cut'], rows, [26, 6, 6, 7, 6, 8, 6, 7]);
  }

  rings(courses: string[], cases: ReliefCase[], gridLies: GridLie[]): void {
    console.log('\n4. Nearest spot a ring search finds (0.25..12 m), by level. A clear 0.6 m, in, dry, same hazard status, not nearer; B + dry walk; C + room to stand; D + open 8 m line to basket or fairway.');
    const rows: (string | number)[][] = [];
    const src: [string, RingRow[]][] = [];
    for (const c of courses) {
      src.push([`${c} rounds`, cases.filter((x) => x.course === c).map((x) => x.ring)]);
      src.push([`${c} grid`, gridLies.filter((l) => l.course === c && l.ring).map((l) => l.ring!)]);
    }
    for (const [name, rs] of src) {
      if (!rs.length) continue;
      for (const lv of ['A', 'B', 'C', 'D'] as const) {
        const ds = rs.map((r) => r[lv]).filter((d): d is number => d !== null);
        const none = (m: number) => pct(rs.filter((r) => r[lv] === null || r[lv]! > m).length, rs.length);
        rows.push([`${name} ${lv}`, rs.length, f1(quant(ds, 0.5)), f1(quant(ds, 0.9)), f1(Math.max(0, ...ds)), none(5), none(8), none(12)]);
      }
    }
    table(['source level', 'lies', 'p50 m', 'p90 m', 'max m', '>5m', '>8m', '>12m'], rows, [30, 5, 6, 6, 6, 5, 5, 5]);
    const g = cases.filter((x) => x.granted && x.ring.A !== null);
    if (g.length) {
      console.log(`Engine's granted relief vs ring level A: engine moved p50 ${f1(quant(g.map((x) => x.movedM!), 0.5))} m; ring A p50 ${f1(quant(g.map((x) => x.ring.A!), 0.5))} m; ring D found within 5 m for ${pct(g.filter((x) => x.ring.D !== null && x.ring.D <= 5).length, g.length)} of granted cases.`);
    }
  }
}
