/**
 * Course validation (DESIGN §10, Validation): tees and basket on dry, in-bounds, gentle ground;
 * length fits par; the path stays inside the bounds; no trunk in the middle third of the fairway
 * unless it is a single; trees leave a flyable gap; the green is clear; the basket is reachable.
 */
import { SURFACE_TYPES } from '../core/constants';
import type { CourseDef, HoleDef, HoleWorld, TreeInstance, Vec2, Vec3 } from '../core/types';
import { segmentsCross } from './geom';
import { BASKET_CLEAR_M, TEE_CLEAR_M } from './vegetation';
import { buildHoleWorld, worldInternals } from './world';

export interface HoleCheck {
  number: number;
  par: number;
  /** Pro tee length along the path (m). */
  lengthM: number;
  /** Failures. Any error makes the course invalid. */
  errors: string[];
  /** Things worth a look that do not fail validation. */
  warnings: string[];
  name: string;
  amLengthM: number;
  /** Basket height minus pro tee height (m). */
  elevationM: number;
  /** Narrowest authored fairway, full width (m). */
  minWidthM: number;
  /** Narrowest clear lane at throwing height along the fairway (m). */
  airGapM: number;
  trees: number;
  shrubs: number;
  rocks: number;
  water: boolean;
  ob: boolean;
  hazard: boolean;
  mandos: number;
  /** Longest stretch of the centerline over water or OB (m). */
  carryM: number;
  buildMs: number;
}

export interface CourseValidation {
  courseId: string;
  ok: boolean;
  par: number;
  lengthM: number;
  holes: HoleCheck[];
  /** Course-wide failures and notes. */
  errors: string[];
  warnings: string[];
}

export const PAR_LENGTH: Record<number, [number, number]> = { 3: [65, 140], 4: [145, 250], 5: [255, 370] };
/** Meters of allowed length change per meter of elevation. */
const ELEVATION_ALLOWANCE = 1.5;
/** Hop for the reachability search: a comfortable layup for the shortest arm (m). */
const LAYUP_M = 50;
const BUILD_BUDGET_MS = 400;

export function validateCourse(course: CourseDef): CourseValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const holes: HoleCheck[] = [];
  if (course.holes.length !== 18) warnings.push(`${course.holes.length} holes; a full course has 18`);
  course.holes.forEach((h, i) => {
    if (h.number !== i + 1) errors.push(`hole at position ${i + 1} is numbered ${h.number}`);
  });
  if (!course.holes.some((h) => h.number === course.signatureHole)) errors.push(`signature hole ${course.signatureHole} does not exist`);
  const names = new Set<string>();
  for (const h of course.holes) {
    if (names.has(h.name)) warnings.push(`two holes are named "${h.name}"`);
    names.add(h.name);
  }
  for (const h of course.holes) {
    try {
      holes.push(validateHole(course, h));
    } catch (err) {
      holes.push(failedCheck(h, `does not build: ${err instanceof Error ? err.message : String(err)}`));
    }
  }
  const ok = errors.length === 0 && holes.every((h) => h.errors.length === 0);
  return {
    courseId: course.id,
    ok,
    par: course.holes.reduce((s, h) => s + h.par, 0),
    lengthM: holes.reduce((s, h) => s + h.lengthM, 0),
    holes,
    errors,
    warnings,
  };
}

function failedCheck(h: HoleDef, msg: string): HoleCheck {
  return {
    number: h.number, par: h.par, lengthM: 0, errors: [msg], warnings: [], name: h.name, amLengthM: 0, elevationM: 0,
    minWidthM: 0, airGapM: 0, trees: 0, shrubs: 0, rocks: 0, water: false, ob: false, hazard: false, mandos: 0, carryM: 0, buildMs: 0,
  };
}

export function validateHole(course: CourseDef, hole: HoleDef): HoleCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (m: string) => errors.push(m);
  const warn = (m: string) => warnings.push(m);

  if (hole.path.length < 2) {
    return failedCheck(hole, 'the path needs at least a tee and a basket');
  }
  hole.path.forEach((p, i) => { if (!(p.w > 0)) err(`path point ${i} has no fairway width`); });
  if (hole.amTeeAt !== undefined && (hole.amTeeAt < 0 || hole.amTeeAt > 0.5)) warn(`amTeeAt ${hole.amTeeAt} is outside 0..0.5 and was clamped`);
  if (hole.greenRadius !== undefined && (hole.greenRadius < 5 || hole.greenRadius > 15)) warn(`greenRadius ${hole.greenRadius} m is unusual (5–15 m)`);
  if (Math.hypot(hole.path[0].x, hole.path[0].z) > 1) warn('the pro tee should sit at the origin');
  if (hole.tip.includes('!')) warn('the tip has an exclamation mark');

  const world = buildHoleWorld(course, hole.number);
  const inner = worldInternals(world)!;
  const L = world.lengthM.pro;

  /* Length against par, with an allowance for elevation. */
  const rise = world.basket.y - world.tees.pro.y;
  const range = PAR_LENGTH[hole.par];
  if (range) {
    const lo = range[0] - Math.max(0, rise) * ELEVATION_ALLOWANCE;
    const hi = range[1] + Math.max(0, -rise) * ELEVATION_ALLOWANCE;
    if (L < lo || L > hi) err(`${L.toFixed(0)} m is outside the par ${hole.par} range ${lo.toFixed(0)}–${hi.toFixed(0)} m`);
    else if (L < range[0] || L > range[1]) warn(`${L.toFixed(0)} m fits par ${hole.par} only through its ${rise.toFixed(1)} m of elevation`);
  }
  const amShort = 1 - world.lengthM.am / L;
  if (amShort < 0.12 || amShort > 0.25) warn(`the am tee is ${(amShort * 100).toFixed(0)}% shorter; aim for 12–25%`);

  /* Tees. */
  const near: TreeInstance[] = [];
  for (const id of ['pro', 'am'] as const) {
    const t = world.tees[id];
    const ob = world.obAt(t.x, t.z);
    if (world.surfaceAt(t.x, t.z) === 'water' || world.waterLevelAt(t.x, t.z) > -Infinity) err(`the ${id} tee is in water`);
    else if (ob === 1) err(`the ${id} tee is out of bounds`);
    else if (ob === 2) warn(`the ${id} tee is in a hazard`);
    const tilt = slopeDeg(world, t.x, t.z, 1.5);
    if (tilt > 2) err(`the ${id} tee pad tilts ${tilt.toFixed(1)}°`);
    for (const tr of world.treesNear(t.x, t.z, TEE_CLEAR_M, near)) {
      if (Math.hypot(tr.x - t.x, tr.z - t.z) < TEE_CLEAR_M) err(`a ${tr.species} trunk stands within ${TEE_CLEAR_M} m of the ${id} tee`);
    }
    for (const r of world.rocks) {
      if (Math.hypot(r.x - t.x, r.z - t.z) < r.radius + 2) err(`a rock crowds the ${id} tee`);
    }
  }

  /* Basket and green. */
  const bk = world.basket;
  const gR = world.greenRadius;
  if (world.waterLevelAt(bk.x, bk.z) > -Infinity) err('the basket is in water');
  else if (world.obAt(bk.x, bk.z) === 1) err('the basket is out of bounds');
  else if (world.obAt(bk.x, bk.z) === 2) warn('the basket is in a hazard');
  const bslope = slopeDeg(world, bk.x, bk.z, 2);
  if (bslope > 8) err(`the ground at the basket slopes ${bslope.toFixed(1)}°`);
  else if (bslope > 5) warn(`the ground at the basket slopes ${bslope.toFixed(1)}°`);
  for (const tr of world.treesNear(bk.x, bk.z, gR, near)) {
    const d = Math.hypot(tr.x - bk.x, tr.z - bk.z);
    const single = tr.id >= inner.firstSingle;
    if (d < BASKET_CLEAR_M) err(`a ${tr.species} trunk stands within ${BASKET_CLEAR_M} m of the basket`);
    else if (d < gR && !single) err(`a ${tr.species} grows on the green`);
    else if (d < gR && tr.archetype !== 'shrub') warn(`a hand-placed ${tr.species} stands on the green, ${d.toFixed(1)} m from the basket`);
  }
  for (const r of world.rocks) {
    const d = Math.hypot(r.x - bk.x, r.z - bk.z) - r.radius;
    if (d < 3) err('a rock sits within 3 m of the basket');
    else if (d < gR) warn('a rock sits on the green');
  }
  let greenWet = false;
  let greenOb = false;
  for (const rr of [0.25, 0.5, 0.75, 1]) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const x = bk.x + Math.cos(a) * rr * (gR - 0.5);
      const z = bk.z + Math.sin(a) * rr * (gR - 0.5);
      if (world.waterLevelAt(x, z) > -Infinity) greenWet = true;
      else if (world.obAt(x, z) === 1) greenOb = true;
    }
  }
  if (greenWet) err('water reaches onto the green');
  if (greenOb) err('OB reaches onto the green');

  /* Path inside the bounds. */
  const b = world.bounds;
  for (let i = 0; i < world.path.length; i++) {
    const p = world.path[i];
    const w = world.pathHalfWidth[i];
    if (p.x - w < b.minX + 5 || p.x + w > b.maxX - 5 || p.z - w < b.minZ + 5 || p.z + w > b.maxZ - 5) {
      err('the fairway runs out of the bounds');
      break;
    }
  }

  /* Trunks in the middle third. */
  let middle = 0;
  for (let i = 0; i < inner.firstSingle; i++) {
    const t = world.trees[i];
    if (inMiddleThird(world, t.x, t.z)) middle++;
  }
  if (middle) err(`${middle} scattered trunk(s) stand in the middle third of the fairway`);

  /* Flyable gap. */
  const gap = airGap(world);
  if (gap.width < 1.2) err(`the fairway is shut by trees ${gap.along.toFixed(0)} m from the tee`);
  else if (gap.width < 3) warn(`only ${gap.width.toFixed(1)} m of air ${gap.along.toFixed(0)} m from the tee`);

  /* Forced carries and reachability. */
  const carry = longestCarry(world);
  const hasOut = world.water.length > 0 || world.obRegions.length > 0;
  if (hasOut && carry > 0) {
    for (const id of ['pro', 'am'] as const) {
      const hop = minHopToBasket(world, world.tees[id]);
      if (hop === null) err(`the basket cannot be reached from the ${id} tee`);
      else if (hop > 110) err(`reaching the basket from the ${id} tee needs a ${hop} m carry`);
      else if (hop > LAYUP_M) warn(`the ${id} tee has a ${hop} m forced carry with no bail-out`);
    }
    if (carry > 80) warn(`the line crosses ${carry.toFixed(0)} m of water or OB; make sure the bail-out is clear`);
  }
  const ringOk = landableShare(world, bk, 20);
  if (ringOk < 0.4) warn(`only ${(ringOk * 100).toFixed(0)}% of circle 2 is dry and in bounds`);

  /* Mandos and drop zones. */
  const line: Vec2[] = world.path.map((p) => ({ x: p.x, z: p.z }));
  world.mandos.forEach((m, k) => {
    if (m.post.x < b.minX || m.post.x > b.maxX || m.post.z < b.minZ || m.post.z > b.maxZ) err(`mando ${k + 1} is outside the bounds`);
    for (let i = 1; i < line.length; i++) {
      if (segmentsCross(line[i - 1], line[i], m.missLine[0], m.missLine[1])) {
        err(`the fairway line misses mando ${k + 1}; move the post or flip its side`);
        break;
      }
    }
    if (m.dropZone) checkDrop(world, m.dropZone, `mando ${k + 1}'s drop zone`, err);
  });
  if (world.dropZone) checkDrop(world, world.dropZone, 'the drop zone', err);

  /* Water definitions. */
  (hole.water ?? []).forEach((w, k) => {
    const label = `${w.kind} ${k + 1}`;
    if (w.kind === 'creek') {
      if (!w.path || w.path.length < 2) { err(`${label} needs a path of two or more points`); return; }
      for (const end of [w.path[0], w.path[w.path.length - 1]]) {
        if (end.x > b.minX + 3 && end.x < b.maxX - 3 && end.z > b.minZ + 3 && end.z < b.maxZ - 3) {
          warn(`${label} ends inside the hole at (${end.x.toFixed(0)}, ${end.z.toFixed(0)}); run it past the bounds`);
        }
      }
    } else if (!w.polygon || w.polygon.length < 3) err(`${label} needs a polygon of three or more points`);
  });
  for (const c of inner.water.creekCuts) {
    if (c.cut > 2) warn(`creek ${c.index + 1} cuts ${c.cut.toFixed(1)} m deep near (${c.x.toFixed(0)}, ${c.z.toFixed(0)}): the ground rises downstream there`);
  }
  for (const d of inner.droppedSingles) err(`${d.reason}; it was left out`);

  /* Slopes that spoil lies. */
  const g = world.grid;
  const fairway = SURFACE_TYPES.indexOf('fairway');
  let fw = 0, steep = 0, maxSteep = 0;
  const shoreline = (i: number) => {
    const x = g.originX + (i % g.cols) * g.cell;
    const z = g.originZ + Math.floor(i / g.cols) * g.cell;
    return world.water.length > 0 && nearWater(world, x, z, 4);
  };
  for (let i = 0; i < g.surface.length; i++) {
    if (g.surface[i] !== fairway) continue;
    // Banks down to a creek are steep on purpose.
    if (inner.slope[i] > 15 && shoreline(i)) continue;
    fw++;
    const s = inner.slope[i];
    if (s > 15) steep++;
    maxSteep = Math.max(maxSteep, s);
  }
  if (fw > 0 && steep / fw > 0.03) warn(`${((steep / fw) * 100).toFixed(0)}% of the fairway is steeper than 15° (max ${maxSteep.toFixed(0)}°); lies there cost accuracy`);

  /* Authored heights. */
  hole.path.forEach((p, i) => {
    if (p.y === undefined || i === 0) return;
    const s = inner.path.knotS[i];
    const pt = inner.path.pointAt(s);
    const want = p.y + inner.ground.features(pt.x, pt.z);
    const got = world.heightAt(pt.x, pt.z);
    if (Math.abs(got - want) > 0.75) warn(`path point ${i} sits at ${got.toFixed(1)} m, not the ${want.toFixed(1)} m asked for`);
  });

  if (inner.buildMs > BUILD_BUDGET_MS) warn(`building took ${inner.buildMs.toFixed(0)} ms`);

  let shrubs = 0;
  for (const t of world.trees) if (t.archetype === 'shrub') shrubs++;
  return {
    number: hole.number,
    par: hole.par,
    lengthM: L,
    errors,
    warnings,
    name: hole.name,
    amLengthM: world.lengthM.am,
    elevationM: rise,
    minWidthM: 2 * Math.min(...hole.path.map((p) => p.w)),
    airGapM: gap.width,
    trees: world.trees.length - shrubs,
    shrubs,
    rocks: world.rocks.length,
    water: world.water.length > 0,
    ob: world.obRegions.some((o) => o.kind === 'ob'),
    hazard: world.obRegions.some((o) => o.kind === 'hazard'),
    mandos: world.mandos.length,
    carryM: carry,
    buildMs: inner.buildMs,
  };
}

/**
 * True when a point lies within a third of the half-width of the centerline. Uses the true
 * distance to the centerline, not pathInfo's offset: pathInfo clamps `along` to the path, so a
 * point behind the basket reads as a small offset from the last segment.
 */
export function inMiddleThird(world: HoleWorld, x: number, z: number): boolean {
  const inner = worldInternals(world);
  if (!inner) {
    const p = world.pathInfo(x, z);
    return p.along > 0 && p.along < world.lengthM.pro && Math.abs(p.offset) < p.halfWidth / 3;
  }
  const hit = inner.path.info(x, z, { along: 0, offset: 0, halfWidth: 0, dist: 0 });
  return hit.dist < hit.halfWidth / 3;
}

function nearWater(world: HoleWorld, x: number, z: number, r: number): boolean {
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    if (world.waterLevelAt(x + Math.cos(a) * r, z + Math.sin(a) * r) > -Infinity) return true;
  }
  return world.waterLevelAt(x, z) > -Infinity;
}

function checkDrop(world: HoleWorld, p: Vec3, label: string, err: (m: string) => void): void {
  if (world.waterLevelAt(p.x, p.z) > -Infinity) err(`${label} is in water`);
  else if (world.obAt(p.x, p.z) === 1) err(`${label} is out of bounds`);
}

/** Steepest rise across a small cross of samples (degrees). */
function slopeDeg(world: HoleWorld, x: number, z: number, r: number): number {
  const gx = (world.heightAt(x + r, z) - world.heightAt(x - r, z)) / (2 * r);
  const gz = (world.heightAt(x, z + r) - world.heightAt(x, z - r)) / (2 * r);
  return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
}

/** Narrowest clear lane 2.5 m above the centerline, from 6 m past the tee to the green. */
export function airGap(world: HoleWorld): { width: number; along: number } {
  const n = world.path.length;
  const near: TreeInstance[] = [];
  let best = Infinity;
  let at = 0;
  const L = world.lengthM.pro;
  for (let i = 0; i < n; i++) {
    const s = (i / (n - 1)) * L;
    if (s < 6 || s > L - world.greenRadius) continue;
    const p = world.path[i];
    const a = world.path[Math.max(0, i - 1)];
    const c = world.path[Math.min(n - 1, i + 1)];
    const len = Math.hypot(c.x - a.x, c.z - a.z) || 1;
    const tx = (c.x - a.x) / len, tz = (c.z - a.z) / len;
    const hw = world.pathHalfWidth[i];
    const fly = p.y + 2.5;
    const blocks: [number, number][] = [];
    for (const t of world.treesNear(p.x, p.z, hw + 12, near)) {
      const dx = t.x - p.x, dz = t.z - p.z;
      const along = dx * tx + dz * tz;
      const lat = -dx * tz + dz * tx;
      if (Math.abs(along) <= t.trunkRadius + 0.5 && t.y + t.height > fly - 2) {
        blocks.push([lat - t.trunkRadius - 0.12, lat + t.trunkRadius + 0.12]);
      }
      if (t.canopyRadius <= 0 || t.archetype === 'snag') continue;
      const cb = t.y + t.canopyBottom;
      const top = t.y + t.height;
      if (fly < cb || fly > top) continue;
      let r: number;
      if (t.archetype === 'conifer') r = t.canopyRadius * (1 - (fly - cb) / Math.max(0.1, top - cb));
      else {
        const mid = (cb + top) / 2;
        const half = Math.max(0.1, (top - cb) / 2);
        const q = (fly - mid) / half;
        r = t.canopyRadius * Math.sqrt(Math.max(0, 1 - q * q));
      }
      // The edge of a crown is thin; a disc slips through the outer fifth.
      r *= 0.8;
      if (Math.abs(along) >= r) continue;
      const hc = Math.sqrt(r * r - along * along);
      blocks.push([lat - hc, lat + hc]);
    }
    blocks.sort((u, v) => u[0] - v[0]);
    let cursor = -hw;
    let widest = 0;
    for (const [lo, hi] of blocks) {
      if (hi < cursor) continue;
      if (lo > cursor) widest = Math.max(widest, Math.min(lo, hw) - cursor);
      cursor = Math.max(cursor, hi);
      if (cursor >= hw) break;
    }
    if (cursor < hw) widest = Math.max(widest, hw - cursor);
    if (widest < best) { best = widest; at = s; }
  }
  return { width: Number.isFinite(best) ? best : 2 * Math.max(...world.pathHalfWidth), along: at };
}

/** Longest run of centerline where the whole fairway is water or OB. */
function longestCarry(world: HoleWorld): number {
  const n = world.path.length;
  const step = world.lengthM.pro / Math.max(1, n - 1);
  let run = 0;
  let best = 0;
  for (let i = 0; i < n; i++) {
    const p = world.path[i];
    const a = world.path[Math.max(0, i - 1)];
    const c = world.path[Math.min(n - 1, i + 1)];
    const len = Math.hypot(c.x - a.x, c.z - a.z) || 1;
    const rx = -(c.z - a.z) / len, rz = (c.x - a.x) / len;
    const hw = world.pathHalfWidth[i];
    let dry = false;
    for (const k of [-0.6, 0, 0.6]) {
      if (world.obAt(p.x + rx * hw * k, p.z + rz * hw * k) !== 1) { dry = true; break; }
    }
    if (dry) run = 0;
    else { run += step; best = Math.max(best, run); }
  }
  return best;
}

/** Share of a circle around a point that is dry and in bounds. */
function landableShare(world: HoleWorld, c: Vec3, r: number): number {
  let ok = 0, all = 0;
  for (let rr = 2; rr <= r; rr += 3) {
    const k = Math.max(8, Math.round(rr * 1.5));
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      all++;
      if (world.obAt(c.x + Math.cos(a) * rr, c.z + Math.sin(a) * rr) !== 1) ok++;
    }
  }
  return ok / Math.max(1, all);
}

/**
 * Smallest hop (from a short list) that links the tee to the basket over landable ground, or null.
 * Landable is in bounds and dry; hazards count, since play goes on from them.
 */
function minHopToBasket(world: HoleWorld, tee: Vec3 | { x: number; z: number }): number | null {
  const b = world.bounds;
  const cell = 3;
  const cols = Math.floor((b.maxX - b.minX) / cell) + 1;
  const rows = Math.floor((b.maxZ - b.minZ) / cell) + 1;
  const land = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = b.minX + c * cell, z = b.minZ + r * cell;
      land[r * cols + c] = world.obAt(x, z) !== 1 ? 1 : 0;
    }
  }
  const idx = (x: number, z: number) => {
    const c = Math.max(0, Math.min(cols - 1, Math.round((x - b.minX) / cell)));
    const r = Math.max(0, Math.min(rows - 1, Math.round((z - b.minZ) / cell)));
    return r * cols + c;
  };
  const start = idx(tee.x, tee.z);
  const goal = idx(world.basket.x, world.basket.z);
  land[start] = 1;
  land[goal] = 1;
  for (const hop of [LAYUP_M, 70, 90, 110]) {
    const rad = Math.floor(hop / cell);
    const offs: number[] = [];
    for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) if (dr * dr + dc * dc <= rad * rad) offs.push(dr, dc);
    const seen = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    let head = 0, tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let found = false;
    while (head < tail && !found) {
      const cur = queue[head++];
      const r0 = Math.floor(cur / cols), c0 = cur - r0 * cols;
      for (let k = 0; k < offs.length; k += 2) {
        const r = r0 + offs[k], c = c0 + offs[k + 1];
        if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
        const j = r * cols + c;
        if (seen[j] || !land[j]) continue;
        seen[j] = 1;
        if (j === goal) { found = true; break; }
        queue[tail++] = j;
      }
    }
    if (found) return hop;
  }
  return null;
}

/* ───────────────────────────── Table ───────────────────────────── */

export function formatCourseTable(v: CourseValidation, name = v.courseId): string {
  const head = ['#', 'Name', 'Par', 'Pro m', 'Am m', 'Am -%', 'Elev', 'Min W', 'Air', 'Trees', 'Shrub', 'Rocks', 'Carry', 'Wtr', 'OB', 'Hz', 'Mando', 'ms', 'Err', 'Warn'];
  const rows = v.holes.map((h) => [
    String(h.number),
    h.name.slice(0, 16),
    String(h.par),
    h.lengthM.toFixed(0),
    h.amLengthM.toFixed(0),
    h.lengthM > 0 ? ((1 - h.amLengthM / h.lengthM) * 100).toFixed(0) : '-',
    (h.elevationM >= 0 ? '+' : '') + h.elevationM.toFixed(1),
    h.minWidthM.toFixed(0),
    h.airGapM.toFixed(1),
    String(h.trees),
    String(h.shrubs),
    String(h.rocks),
    h.carryM > 0 ? h.carryM.toFixed(0) : '-',
    h.water ? 'yes' : '-',
    h.ob ? 'yes' : '-',
    h.hazard ? 'yes' : '-',
    h.mandos ? String(h.mandos) : '-',
    h.buildMs.toFixed(0),
    h.errors.length ? String(h.errors.length) : '-',
    h.warnings.length ? String(h.warnings.length) : '-',
  ]);
  const total = ['', 'Total', String(v.par), v.lengthM.toFixed(0), v.holes.reduce((s, h) => s + h.amLengthM, 0).toFixed(0), '', '', '', '', String(v.holes.reduce((s, h) => s + h.trees, 0)), '', '', '', '', '', '', '', '', '', ''];
  const all = [head, ...rows, total];
  const widths = head.map((_, c) => Math.max(...all.map((r) => r[c].length)));
  const fmt = (r: string[]) => r.map((cell, c) => (c === 1 ? cell.padEnd(widths[c]) : cell.padStart(widths[c]))).join('  ');
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  return [`${name}`, fmt(head), rule, ...rows.map(fmt), rule, fmt(total)].join('\n');
}
