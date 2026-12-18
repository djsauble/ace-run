import type { CourseDef, HoleDef, MandoDef, ObDef, PathPoint, SpeciesId, Vec2, WaterDef } from '../core/types';
import { buildPath } from '../course/path';
import { SPECIES } from '../course/species';
import { SURVEY_GROUND, SURVEY_LINES, SURVEY_SPECIES, SURVEY_TREES } from './champoeg-survey';

/*
 * Champoeg: the Oak Grove course at Champoeg State Heritage Area, Oregon, laid out as it stands.
 * Eighteen holes from the long tees under tall Oregon white oaks, on a level terrace between
 * Mission Creek and Champoeg Creek.
 *
 * Everything here is in park meters (x east, z south of 45.2504 N, 122.886 W) and is turned into
 * hole-local coordinates by `localize`. Tees, baskets, and doglegs are the long-tee layout as the
 * course's players have mapped it. The ground, every tree, the roads, and the creeks come from the
 * survey (champoeg-survey.ts), so a tree that guards one hole is the same tree, in the same place,
 * seen from the next. Hole names and mando trees are from the tee signs.
 */

type P = [number, number];

interface Layout {
  number: number;
  name: string;
  par: 3 | 4;
  tee: P;
  basket: P;
  /** Dogleg points between the tee and the basket. */
  via?: P[];
  /** Fairway half-width (m). */
  w: number;
  /** How much shorter the short tee plays, as a share of the hole. */
  short: number;
  green?: number;
  /** Mando trees: the surveyed trunk, and the side to pass it on. */
  mandos?: { tree: P; pass: 'left' | 'right' }[];
  /** Hole 8 plays between the bike path and the road; for every other hole the path and all beyond it is out. */
  betweenPathAndRoad?: boolean;
  tip: string;
}

const LAYOUT: Layout[] = [
  {
    number: 1, name: 'Ka Kah', par: 3, tee: [64, -2.4], basket: [93.4, 102.5], w: 10, short: 0.146,
    mandos: [{ tree: [78.8, 26.3], pass: 'right' }, { tree: [69.3, 29.8], pass: 'left' }],
    tip: 'Between the two marked oaks, then straight down the grove. The bike path is out, a little past the basket.',
  },
  {
    number: 2, name: 'Discneyland', par: 3, tee: [-6.8, 99.4], basket: [47.5, 21], w: 11, short: 0.28,
    tip: 'From the open ground by the bike path back into the oaks. The gap is left of the big stand.',
  },
  {
    number: 3, name: 'French Prairie', par: 3, tee: [5.5, -28.5], basket: [-16.4, 74.3], w: 11, short: 0.187,
    tip: 'Out of the trees and across the open prairie. The parking loop behind the tee is out.',
  },
  {
    number: 4, name: 'Serpentine', par: 4, tee: [-37.2, 87.2], via: [[-51.8, 28.2]], basket: [-130.3, -47.1], w: 10, short: 0.205,
    tip: 'Up the lane, then left through the oaks. Two placed throws beat one big one.',
  },
  {
    number: 5, name: 'Lil Yampa', par: 3, tee: [-24.6, 0.6], basket: [-79.1, -57.4], w: 11, short: 0.13,
    tip: 'The short one. A clean line over open grass to a basket at the edge of the oaks.',
  },
  {
    number: 6, name: 'Trench Foot', par: 3, tee: [-73.5, -90.5], basket: [-179, -41.8], w: 10, short: 0.292,
    tip: 'Past the shelter and down the grove. It stays wet out here, so do not count on a skip.',
  },
  {
    number: 7, name: 'Mission Creek', par: 4, tee: [-155.5, -23.5], via: [[-81.6, 31]], basket: [-56.7, 85], w: 9, short: 0.4, green: 6,
    tip: 'The creek runs down the whole right side. Keep left of it, turn at the oaks, and stop short of the bike path.',
  },
  {
    number: 8, name: 'Pioneers Passage', par: 4, tee: [-49.4, 104.2], via: [[34, 128]], basket: [117.5, 135.5], w: 10, short: 0.222, green: 7, betweenPathAndRoad: true,
    mandos: [{ tree: [3.3, 99.3], pass: 'right' }],
    tip: 'A long open run between the bike path on the left and the road on the right. Both are out.',
  },
  {
    number: 9, name: 'Road Bend', par: 3, tee: [123.7, 108.1], basket: [144.5, 15], w: 10, short: 0.13,
    tip: 'Back into the grove from the corner of the field. The bike path and the road follow the right side.',
  },
  {
    number: 10, name: 'The Wolf', par: 4, tee: [171.1, 46.2], via: [[192.6, -16], [194.6, -51.5]], basket: [163.8, -116.2], w: 10, short: 0.269,
    mandos: [{ tree: [186.3, -24.8], pass: 'right' }, { tree: [200.3, -0.3], pass: 'left' }],
    tip: 'The long one. Through the gate of marked oaks, then bend left to the far basket. The road is out on the right.',
  },
  {
    number: 11, name: 'Long Bow', par: 3, tee: [187.2, -123.9], basket: [275.4, -60.6], w: 10, short: 0.13,
    mandos: [{ tree: [228.8, -88.8], pass: 'left' }],
    tip: 'Left of the marked oak at halfway. The road runs down the right and the bike path waits behind the basket.',
  },
  {
    number: 12, name: 'Stump Town', par: 3, tee: [307, -67], basket: [196.5, -140.3], w: 10, short: 0.13,
    tip: 'A long par 3 along the top of the bank. Everything right falls away to Champoeg Creek.',
  },
  {
    number: 13, name: 'What Tree on the Right', par: 3, tee: [187.9, -167.4], basket: [112.4, -224.3], w: 7, short: 0.13,
    tip: 'The bank to the creek is still on your right. Hold it left and let it fade in.',
  },
  {
    number: 14, name: 'The Tigers Meow', par: 3, tee: [86.6, -217.8], basket: [9, -249.7], w: 9, short: 0.13,
    tip: 'Short and wooded. Pick a gap in the oaks and trust it.',
  },
  {
    number: 15, name: 'Restroom Row', par: 3, tee: [19.5, -207.5], basket: [101.4, -159], w: 9, short: 0.13,
    tip: 'Through the thick of the grove toward the road. Long is out.',
  },
  {
    number: 16, name: 'Kowareta Pipeline', par: 3, tee: [91.8, -207.8], basket: [173.8, -150.5], w: 9, short: 0.293,
    mandos: [{ tree: [107.8, -199.8], pass: 'right' }],
    tip: 'Over the park road from the tee and right of the marked oak, then down a pipe of trees.',
  },
  {
    number: 17, name: 'Tie Breaker', par: 3, tee: [134.5, -125.6], basket: [166, -21], w: 10, short: 0.281,
    mandos: [{ tree: [142.3, -107.8], pass: 'right' }],
    tip: 'Right of the marked oak just off the tee, then a long straight run. The drive is out on the right.',
  },
  {
    number: 18, name: 'Home Loop', par: 3, tee: [125.4, -42.5], via: [[102.1, 19]], basket: [101.3, 61], w: 10, short: 0.371,
    tip: 'Down the side of the parking loop and a touch left at the end. The loop is out the whole way.',
  },
];

/* ───────────────────────────── The park ───────────────────────────── */

/** Paved widths (m). */
const ROAD_W = 6.6;
const DRIVE_W = 5.4;
const BIKE_W = 3.2;
const CREEK_W = 2.6;
/** Trees and features are gathered this far past the fairway box; the theme's bounds reach 50 m. */
const REACH_M = 47;

const heights = (() => {
  const g = SURVEY_GROUND;
  const bin = atob(g.data);
  const out = new Float32Array(g.cols * g.rows);
  for (let i = 0; i < out.length; i++) out[i] = g.base + bin.charCodeAt(i) * g.step;
  return out;
})();

/** Surveyed ground height at a park point, from the nearest grid node (m). */
function groundAt(p: P): number {
  const g = SURVEY_GROUND;
  const c = Math.min(g.cols - 1, Math.max(0, Math.round((p[0] - g.x0) / g.cell)));
  const r = Math.min(g.rows - 1, Math.max(0, Math.round((p[1] - g.z0) / g.cell)));
  return heights[r * g.cols + c];
}
/** A creek's points in the order the water runs. */
const downhill = (run: P[]): P[] => (groundAt(run[0]) >= groundAt(run[run.length - 1]) ? run : [...run].reverse());

interface Strip { run: P[]; width: number; label: string | null }

/** Width of the paving lanes a parking bay is filled with (m). */
const LANE_W = 4;

/** A parking bay as paving: lanes side by side along its length, each cut to the outline. */
function lanes(poly: P[]): Strip[] {
  let a = poly[0], b = poly[1], far = 0;
  for (const p of poly) for (const q of poly) {
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d > far) { far = d; a = p; b = q; }
  }
  const ex = (b[0] - a[0]) / far, ez = (b[1] - a[1]) / far;
  // Along and across the bay's length, from `a`.
  const uv = poly.map((p): P => [(p[0] - a[0]) * ex + (p[1] - a[1]) * ez, -(p[0] - a[0]) * ez + (p[1] - a[1]) * ex]);
  const lo = Math.min(...uv.map((p) => p[1])), hi = Math.max(...uv.map((p) => p[1]));
  const n = Math.max(1, Math.round((hi - lo) / LANE_W));
  const step = (hi - lo) / n;
  const out: Strip[] = [];
  for (let k = 0; k < n; k++) {
    const v = lo + (k + 0.5) * step;
    const cuts: number[] = [];
    for (let i = 0, j = uv.length - 1; i < uv.length; j = i++) {
      const p = uv[i], q = uv[j];
      if ((p[1] > v) !== (q[1] > v)) cuts.push(p[0] + ((v - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
    }
    cuts.sort((p, q) => p - q);
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      if (cuts[i + 1] - cuts[i] < 2) continue;
      const at = (u: number): P => [a[0] + ex * u - ez * v, a[1] + ez * u + ex * v];
      out.push({ run: [at(cuts[i]), at(cuts[i + 1])], width: step + 0.4, label: null });
    }
  }
  return out;
}

const bikeRuns = SURVEY_LINES.bike;
const STRIPS: Strip[] = [
  ...SURVEY_LINES.road.map((run) => ({ run, width: ROAD_W, label: 'Road' })),
  ...SURVEY_LINES.north.map((run) => ({ run, width: DRIVE_W, label: 'Road' })),
  ...SURVEY_LINES.loop.map((run) => ({ run, width: DRIVE_W, label: 'Parking loop' })),
  ...SURVEY_LINES.spur.map((run) => ({ run, width: DRIVE_W, label: 'Road' })),
  ...bikeRuns.map((run) => ({ run, width: BIKE_W, label: 'Bike path' })),
  ...SURVEY_LINES.parking.flatMap(lanes),
];

/** West to east along a line, then round the far south: all the ground on its south side. */
function southOf(line: P[]): P[] {
  const a = line[0], b = line[line.length - 1];
  return [...line, [b[0] + 400, b[1]], [b[0] + 400, 900], [a[0] - 400, 900], [a[0] - 400, a[1]]];
}
const byX = (runs: P[][]): P[] => runs.map((r) => (r[0][0] <= r[r.length - 1][0] ? r : [...r].reverse())).sort((p, q) => p[0][0] - q[0][0]).flat();
const BEYOND_ROAD = southOf(byX(SURVEY_LINES.road));
const BEYOND_BIKE = southOf(byX(bikeRuns));
/** Champoeg Creek, north to south where it passes the course, and the bottomland east of it. */
const EAST_CREEK = SURVEY_LINES.champoegCreek[0].filter((p) => p[1] < -30 && p[0] < 420);
const BEYOND_EAST_CREEK: P[] = [...EAST_CREEK, [800, EAST_CREEK[EAST_CREEK.length - 1][1]], [800, EAST_CREEK[0][1]]];
const CREEKS: P[][] = [SURVEY_LINES.missionCreek[0], SURVEY_LINES.champoegCreek[0]].map(downhill);

/* ───────────────────────────── Geometry ───────────────────────────── */

interface Box { minX: number; maxX: number; minZ: number; maxZ: number }

/** The parts of a polyline inside a box, as runs. */
function clipRun(run: Vec2[], b: Box): Vec2[][] {
  const out: Vec2[][] = [];
  let cur: Vec2[] = [];
  for (let i = 1; i < run.length; i++) {
    const p = run[i - 1], q = run[i];
    const dx = q.x - p.x, dz = q.z - p.z;
    let t0 = 0, t1 = 1, ok = true;
    for (const [den, num] of [[-dx, p.x - b.minX], [dx, b.maxX - p.x], [-dz, p.z - b.minZ], [dz, b.maxZ - p.z]]) {
      if (den === 0) { if (num < 0) ok = false; continue; }
      const t = num / den;
      if (den < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    }
    if (!ok || t0 > t1) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    const a = { x: p.x + dx * t0, z: p.z + dz * t0 };
    const c = { x: p.x + dx * t1, z: p.z + dz * t1 };
    if (cur.length === 0) cur.push(a);
    cur.push(c);
    if (t1 < 1) { out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out.filter((r) => r.some((p, i) => i > 0 && Math.hypot(p.x - r[i - 1].x, p.z - r[i - 1].z) > 0.5));
}

/** The outline of a strip `width` wide along a run. */
function outline(run: Vec2[], width: number): Vec2[] {
  const hw = width / 2;
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < run.length; i++) {
    const a = run[Math.max(0, i - 1)], b = run[Math.min(run.length - 1, i + 1)];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len;
    left.push({ x: run[i].x + nx * hw, z: run[i].z + nz * hw });
    right.push({ x: run[i].x - nx * hw, z: run[i].z - nz * hw });
  }
  return [...left, ...right.reverse()];
}

function distToRun(x: number, z: number, run: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i];
    const ex = b.x - a.x, ez = b.z - a.z;
    const l2 = ex * ex + ez * ez;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - a.x - ex * t, z - a.z - ez * t));
  }
  return best;
}

/* ───────────────────────────── One hole ───────────────────────────── */

function localize(l: Layout): HoleDef {
  const knots: P[] = [l.tee, ...(l.via ?? []), l.basket];
  // Turn the park so the first leg runs toward -Z from the tee at the origin.
  const fl = Math.hypot(knots[1][0] - l.tee[0], knots[1][1] - l.tee[1]);
  const dx = (knots[1][0] - l.tee[0]) / fl, dz = (knots[1][1] - l.tee[1]) / fl;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const loc = (p: P): Vec2 => {
    const ax = p[0] - l.tee[0], az = p[1] - l.tee[1];
    return { x: r1(-ax * dz + az * dx), z: r1(-(ax * dx + az * dz)) };
  };
  const path: PathPoint[] = knots.map((k) => ({ ...loc(k), w: l.w }));
  const amTeeAt = Math.min(0.5, l.short);
  const greenRadius = l.green ?? 9;

  const model = buildPath({ path } as HoleDef);
  const am = model.pointAt(amTeeAt * model.length);
  const basket = path[path.length - 1];
  const pad = l.w + REACH_M;
  const box: Box = {
    minX: Math.min(...path.map((p) => p.x)) - pad, maxX: Math.max(...path.map((p) => p.x)) + pad,
    minZ: Math.min(...path.map((p) => p.z)) - pad, maxZ: Math.max(...path.map((p) => p.z)) + pad,
  };
  const inBox = (p: Vec2, m = 0) => p.x > box.minX + m && p.x < box.maxX - m && p.z > box.minZ + m && p.z < box.maxZ - m;

  /* Roads, drives, the bike path, and the parking bays: paved, and out of bounds. */
  const paving: NonNullable<HoleDef['paving']> = [];
  const ob: ObDef[] = [];
  const paved: { run: Vec2[]; hw: number }[] = [];
  for (const s of STRIPS) {
    for (const run of clipRun(s.run.map(loc), box)) {
      paving.push({ path: run, width: s.width });
      if (s.label) ob.push({ kind: 'ob', label: s.label, polygon: outline(run, s.width) });
      paved.push({ run, hw: s.width / 2 });
    }
  }
  for (const lot of SURVEY_LINES.parking) {
    const polygon = lot.map(loc);
    if (polygon.some((p) => inBox(p))) ob.push({ kind: 'ob', label: 'Parking lot', polygon });
  }
  ob.push({ kind: 'ob', label: l.betweenPathAndRoad ? 'Beyond the road' : 'Beyond the bike path', polygon: (l.betweenPathAndRoad ? BEYOND_ROAD : BEYOND_BIKE).map(loc) });
  ob.push({ kind: 'ob', label: 'Champoeg Creek', polygon: BEYOND_EAST_CREEK.map(loc) });

  /* Creeks, run a little past the box so none ends in sight. */
  const wide: Box = { minX: box.minX - 14, maxX: box.maxX + 14, minZ: box.minZ - 14, maxZ: box.maxZ + 14 };
  const water: WaterDef[] = [];
  for (const creek of CREEKS) {
    for (const run of clipRun(creek.map(loc), wide)) {
      if (run.some((p) => inBox(p, 2))) water.push({ kind: 'creek', width: CREEK_W, depth: 0.5, path: run });
    }
  }
  const wet = (x: number, z: number, m: number) => water.some((w) => distToRun(x, z, w.path!) < CREEK_W / 2 + m);

  /* Every surveyed tree and clump of brush that stands on this hole. */
  const singles: NonNullable<HoleDef['vegetation']['singles']> = [];
  const keepOff = (p: Vec2, c: Vec2, r: number) => {
    const d = Math.hypot(p.x - c.x, p.z - c.z);
    if (d >= r) return;
    // A trunk the survey puts on a tee or under the basket stands just beside it.
    const ux = d > 0.01 ? (p.x - c.x) / d : 1, uz = d > 0.01 ? (p.z - c.z) / d : 0;
    p.x = r1(c.x + ux * r); p.z = r1(c.z + uz * r);
  };
  for (let i = 0; i < SURVEY_TREES.length; i += 5) {
    const p = loc([SURVEY_TREES[i], SURVEY_TREES[i + 1]]);
    if (!inBox(p, 1.5)) continue;
    const species: SpeciesId = SURVEY_SPECIES[SURVEY_TREES[i + 4]];
    const brush = species === 'shrub';
    if (wet(p.x, p.z, brush ? 1.2 : 1.6)) continue;
    if (paved.some((s) => distToRun(p.x, p.z, s.run) < s.hw + (brush ? 1.2 : 0.6))) continue;
    if (brush) {
      if (Math.hypot(p.x, p.z) < 6 || Math.hypot(p.x - am.x, p.z - am.z) < 6 || Math.hypot(p.x - basket.x, p.z - basket.z) < greenRadius + 1) continue;
    } else {
      keepOff(p, { x: 0, z: 0 }, 4.2);
      keepOff(p, am, 4.6);
      keepOff(p, basket, 3.4);
    }
    // A measured height, held to what the species can be: a sapling is no shorter than the model can draw.
    const [lo, hi] = SPECIES[species].height;
    const height = Math.min(hi, Math.max(lo * 0.45, SURVEY_TREES[i + 2]));
    singles.push({ x: p.x, z: p.z, species, height, canopy: SURVEY_TREES[i + 3] });
  }

  /* Mandos stand at their trees, a step to the side the disc must pass. */
  const mandos: MandoDef[] = (l.mandos ?? []).map((m) => {
    const t = loc(m.tree);
    const hit = { along: 0, offset: 0, halfWidth: 0, dist: 0 };
    model.info(t.x, t.z, hit);
    const at = model.pointAt(hit.along);
    const ahead = model.pointAt(Math.min(model.length, hit.along + 8));
    const fx = ahead.x - at.x, fz = ahead.z - at.z;
    const fl2 = Math.hypot(fx, fz) || 1;
    const side = m.pass === 'right' ? 1 : -1;
    // Right of travel is the forward direction turned a quarter turn clockwise, seen from above.
    const rx = (-fz / fl2) * side, rz = (fx / fl2) * side;
    return {
      x: r1(t.x + rx * 0.9), z: r1(t.z + rz * 0.9), pass: m.pass, reach: 40,
      dropZone: { x: r1(t.x + rx * 5 + (fx / fl2) * 6), z: r1(t.z + rz * 5 + (fz / fl2) * 6) },
    };
  });

  const g = SURVEY_GROUND;
  const origin = loc([g.x0, g.z0]);
  return {
    number: l.number, name: l.name, par: l.par, seed: 6100 + l.number,
    path, amTeeAt, greenRadius,
    terrain: {
      roughness: 0.2,
      features: [{ kind: 'heightfield', x: origin.x, z: origin.z, angle: Math.atan2(-dx, -dz), cell: g.cell, cols: g.cols, rows: g.rows, heights }],
    },
    vegetation: { density: 0, shrubs: 0, singles },
    water: water.length ? water : undefined,
    ob,
    paving: paving.length ? paving : undefined,
    mandos: mandos.length ? mandos : undefined,
    tip: l.tip,
  };
}

export const champoeg: CourseDef = {
  id: 'champoeg',
  name: 'Champoeg Oak Grove',
  location: 'Champoeg State Park, Oregon',
  theme: 'savanna',
  blurb: 'The real Oak Grove course on the Willamette, tree for tree. Level ground, tall mossy oaks, and a road, a bike path, and two creeks that are all out of bounds.',
  difficulty: 3,
  seed: 6001,
  defaultWind: 'calm',
  defaultTime: 'midday',
  signatureHole: 10,
  holes: LAYOUT.map(localize),
};
