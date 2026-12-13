/**
 * Ponds, creeks, and the sea. Each sits in a carved bed: ground falls below the water surface just
 * inside the outline, and a bank rises `depth` meters above it just outside. The sea gets a wide,
 * gentle beach. Creeks follow the ground downhill as a chain of level reaches, each its own
 * WaterBody, so every body is a flat polygon at one level.
 *
 * Water is where a point is inside an outline and the ground (heightAt, as physics reads it) sits
 * more than WET_MARGIN_M under that level. surfaceAt, obAt, waterLevelAt, and the grid rasters all
 * use that one rule. The carve keeps the analytic ground under the level everywhere inside an
 * outline, so the rule trims only a thin fringe where the 1 m raster blends bank and bed.
 */
import { createNoise2D, fbm2D } from '../core/noise';
import { hashSeed } from '../core/rng';
import { smoothstep } from '../core/math';
import type { Vec2, WaterBody, WaterDef } from '../core/types';
import { newNearest, orient, polygonBox, roundAndDensify, SegField, signedArea, splineResample, type Nearest } from './geom';

type Box = { minX: number; maxX: number; minZ: number; maxZ: number };

/** What carving saw at a point, for surfaces and vegetation. */
export interface WaterRec {
  /** Inside some water outline. */
  wet: boolean;
  /** Distance outside the nearest pond or creek edge (m); large when far. */
  shore: number;
  /** Distance outside the sea edge (m); large when far. */
  beach: number;
  /** Highest water level among the outlines the point is inside, or -Infinity. */
  level: number;
}

export function newWaterRec(): WaterRec {
  return { wet: false, shore: 1e9, beach: 1e9, level: -Infinity };
}

interface Body {
  kind: 'pond' | 'creek' | 'sea';
  /** Creeks: deepest trench, where the level ran below the ground minus the bank height. */
  cut?: { cut: number; x: number; z: number };
  /** Signed distance (+ inside), the local carve level, and the water level at a point. */
  sample(x: number, z: number, out: BodySample): boolean;
  contains(x: number, z: number): boolean;
  levelAt(x: number, z: number): number;
  rim: number;
  bankW: number;
  bedDepth: number;
  bedRamp: number;
  zone: number;
  outputs(): WaterBody[];
  box: Box;
}

interface BodySample {
  s: number;
  /** Level the banks are shaped around (smooth). */
  carve: number;
  /** Level of the water surface here. */
  level: number;
}

export interface WaterModel {
  readonly bodies: WaterBody[];
  readonly count: number;
  /** Deepest cut each creek makes below its banks where the ground rises downstream (m), by definition index. */
  readonly creekCuts: { index: number; cut: number; x: number; z: number }[];
  carve(x: number, z: number, h: number, rec: WaterRec): number;
  levelAt(x: number, z: number): number;
  contains(x: number, z: number): boolean;
}

/**
 * Ground counts as water only inside an outline and at least this far under the surface, so a disc
 * resting there, even tilted on a steep bed, has its center under water and physics calls it wet.
 * world.ts applies it to surfaceAt, obAt, and waterLevelAt.
 */
export const WET_MARGIN_M = 0.1;
/** How far the bed drops in the first 0.35 m inside an outline (m). More than WET_MARGIN_M. */
const WATER_LIP_M = 0.2;
const POND_BANK_M = 1.6;
const CREEK_BANK_M = 1.2;
const BEACH_M = 14;

/**
 * Build bodies in two phases: outlines first, then levels from the ground before water.
 * `ground` is the height before any water.
 */
export function buildWater(defs: WaterDef[], bounds: Box, seed: number, ground: (x: number, z: number) => number): WaterModel {
  const extent: Box = { minX: bounds.minX - 120, maxX: bounds.maxX + 120, minZ: bounds.minZ - 120, maxZ: bounds.maxZ + 120 };
  const near: Box = { minX: bounds.minX - 40, maxX: bounds.maxX + 40, minZ: bounds.minZ - 40, maxZ: bounds.maxZ + 40 };
  const bodies: Body[] = [];
  const tmp: BodySample = { s: 0, carve: 0, level: 0 };
  const capLevel: number[] = [];
  const capDepth: number[] = [];
  const scratch = newWaterRec();

  const carve = (x: number, z: number, h: number, rec: WaterRec, upTo: number): number => {
    rec.wet = false;
    rec.shore = 1e9;
    rec.beach = 1e9;
    rec.level = -Infinity;
    capLevel.length = 0;
    capDepth.length = 0;
    for (let k = 0; k < upTo; k++) {
      const b = bodies[k];
      if (x < b.box.minX - b.zone || x > b.box.maxX + b.zone || z < b.box.minZ - b.zone || z > b.box.maxZ + b.zone) continue;
      if (!b.sample(x, z, tmp)) continue;
      const s = tmp.s;
      if (s >= 0) {
        rec.wet = true;
        if (tmp.level > rec.level) rec.level = tmp.level;
        capLevel.push(tmp.level);
        capDepth.push(s);
        // From the bank line down under the water within 0.35 m, so the ground never steps and is
        // under the surface by more than WET_MARGIN_M almost at once.
        const floor = Math.min(tmp.carve, tmp.level) - WATER_LIP_M;
        h = tmp.carve + (floor - tmp.carve) * smoothstep(0, 0.35, s) - b.bedDepth * smoothstep(0, b.bedRamp, s);
        continue;
      }
      const u = -s;
      if (b.kind === 'sea') rec.beach = Math.min(rec.beach, u);
      else rec.shore = Math.min(rec.shore, u);
      const L = tmp.carve;
      const R = L + b.rim;
      if (u < b.bankW) {
        const k2 = 1 - u / b.bankW;
        h = L + b.rim * (1 - k2 * k2);
        continue;
      }
      const blendW = Math.min(b.zone - b.bankW - 2, (b.kind === 'sea' ? 6 : 3) + 1.5 * Math.abs(h - R));
      const t = smoothstep(0, blendW, u - b.bankW);
      if (t >= 1) continue;
      let v = R + (h - R) * t;
      // Keep the near bank above the water even where the ground beyond dips lower.
      const floor = L + 0.02 - 8 * t;
      if (v < floor) v = floor;
      h = v;
    }
    // Where bodies overlap, a later bank must not lift ground out of an earlier body.
    for (let k = 0; k < capLevel.length; k++) {
      const cap = capLevel[k] - WATER_LIP_M;
      if (h > cap) h += (cap - h) * smoothstep(0.2, 0.8, capDepth[k]);
    }
    return h;
  };

  // Sea first, then ponds, then creeks. Creeks read the ground already carved by the bodies before
  // them, so a creek runs down into the sea or a pond instead of floating above it.
  const order = defs
    .map((d, i) => ({ d, i }))
    .sort((a, b) => rank(a.d.kind) - rank(b.d.kind) || a.i - b.i);
  const creekCuts: { index: number; cut: number; x: number; z: number }[] = [];
  for (const { d, i } of order) {
    const s = hashSeed(seed, 'water', i);
    const done = bodies.length;
    const carved = (x: number, z: number) => carve(x, z, ground(x, z), scratch, done);
    if (d.kind === 'creek') {
      if (d.path && d.path.length >= 2) {
        const b = buildCreek(d, extent, carved, near);
        bodies.push(b);
        if (b.cut) creekCuts.push({ index: i, ...b.cut });
      }
    } else if (d.polygon && d.polygon.length >= 3) {
      bodies.push(buildArea(d, s, extent, near, carved));
    }
  }
  const outputs = bodies.flatMap((b) => b.outputs());

  return {
    bodies: outputs,
    count: bodies.length,
    creekCuts,
    carve(x, z, h, rec) {
      if (bodies.length === 0) {
        rec.wet = false;
        rec.shore = 1e9;
        rec.beach = 1e9;
        rec.level = -Infinity;
        return h;
      }
      return carve(x, z, h, rec, bodies.length);
    },
    levelAt(x, z) {
      let best = -Infinity;
      for (let k = 0; k < bodies.length; k++) {
        const b = bodies[k];
        if (x < b.box.minX || x > b.box.maxX || z < b.box.minZ || z > b.box.maxZ) continue;
        const l = b.levelAt(x, z);
        if (l > best) best = l;
      }
      return best;
    },
    contains(x, z) {
      for (let k = 0; k < bodies.length; k++) {
        const b = bodies[k];
        if (x < b.box.minX || x > b.box.maxX || z < b.box.minZ || z > b.box.maxZ) continue;
        if (b.contains(x, z)) return true;
      }
      return false;
    },
  };
}

function rank(k: WaterDef['kind']): number {
  return k === 'sea' ? 0 : k === 'pond' ? 1 : 2;
}

/** Pond or sea: a smoothed, slightly wobbly outline at one level. */
function buildArea(def: WaterDef, seed: number, extent: Box, near: Box, ground: (x: number, z: number) => number): Body {
  const sea = def.kind === 'sea';
  const raw = orient(def.polygon as Vec2[]);
  const area = Math.abs(signedArea(raw));
  const pts = roundAndDensify(raw, sea ? 25 : 6, sea ? 3 : 1.5);
  const n1 = createNoise2D(hashSeed(seed, 'shore'));
  const n2 = createNoise2D(hashSeed(seed, 'coast'));
  const amp = sea ? 3.0 : Math.min(0.6, 0.04 * Math.sqrt(area));
  const amp2 = sea ? 0.8 : amp * 0.35;
  // Coves and points along a sea coast; ponds keep the shape they were drawn with.
  const amp3 = sea ? 7 : 0;
  const wl = sea ? 40 : 8;
  const outline: Vec2[] = pts.map((p, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length];
    const b = pts[(i + 1) % pts.length];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const len = Math.hypot(ex, ez) || 1;
    const k = amp * fbm2D(n1, p.x / wl, p.z / wl, 2) + amp2 * n1(p.x / (wl * 0.3) + 50, p.z / (wl * 0.3)) + (amp3 ? amp3 * n2(p.x / 150, p.z / 150) : 0);
    // Outward normal for a positive-area outline is (ez, -ex).
    return { x: p.x + (ez / len) * k, z: p.z + (-ex / len) * k };
  });
  const field = new SegField(outline, true, extent, sea ? 12 : 6);
  const box = polygonBox(outline);
  const depth = def.depth ?? 0.6;
  const rim = sea ? Math.max(0.5, depth) : Math.max(0.15, depth);

  // The water sits `depth` below a low bank: the 20th percentile of the shore near the hole, so one
  // hollow on the shore does not drain the whole pond. Lower shore gets a berm from the bank blend.
  const hs: number[] = [];
  for (const p of outline) {
    if (p.x < near.minX || p.x > near.maxX || p.z < near.minZ || p.z > near.maxZ) continue;
    hs.push(ground(p.x, p.z));
  }
  if (hs.length === 0) {
    for (let i = 0; i < outline.length; i += Math.max(1, Math.floor(outline.length / 200))) hs.push(ground(outline[i].x, outline[i].z));
  }
  hs.sort((a, b) => a - b);
  const level = hs[Math.floor((hs.length - 1) * 0.2)] - rim;
  const zone = sea ? 45 : 40;
  const nr: Nearest = newNearest();
  return {
    kind: def.kind,
    rim,
    bankW: sea ? BEACH_M : POND_BANK_M,
    bedDepth: sea ? 2.5 : 1.4,
    bedRamp: sea ? 30 : 4,
    zone,
    box,
    sample(x, z, out) {
      out.s = field.signed(x, z, zone, nr);
      out.carve = level;
      out.level = level;
      return true;
    },
    contains: (x, z) => field.contains(x, z, nr),
    levelAt: (x, z) => (field.contains(x, z, nr) ? level : -Infinity),
    outputs: () => [{ kind: def.kind, level, polygon: outline }],
  };
}

/** A creek: a smoothed centerline, a running-minimum level that only falls, cut into level reaches. */
function buildCreek(def: WaterDef, extent: Box, ground: (x: number, z: number) => number, near: Box): Body {
  const { line } = splineResample(def.path as Vec2[], 1);
  const n = line.x.length;
  const hw = Math.max(0.5, (def.width ?? 3) / 2);
  const depth = def.depth ?? 0.6;
  const rim = Math.max(0.15, depth);
  const field = new SegField({ x: line.x, z: line.z }, false, extent, 6);

  const T = new Float64Array(n);
  for (let i = 0; i < n; i++) T[i] = ground(line.x[i], line.z[i]);
  // Flow from the higher end. The level is a running minimum, so the creek never climbs.
  const forward = T[0] >= T[n - 1];
  const carve = new Float64Array(n);
  let run = Infinity;
  for (let k = 0; k < n; k++) {
    const i = forward ? k : n - 1 - k;
    run = Math.min(run, T[i] - rim);
    carve[i] = run;
  }
  // The deepest trench near the hole, for the validator.
  const cut = { cut: 0, x: 0, z: 0 };
  for (let i = 0; i < n; i++) {
    const x = line.x[i], z = line.z[i];
    if (x < near.minX || x > near.maxX || z < near.minZ || z > near.maxZ) continue;
    const c = T[i] - rim - carve[i];
    if (c > cut.cut) { cut.cut = c; cut.x = x; cut.z = z; }
  }
  // Reaches: break where the level has fallen 0.15 m or after 20 m.
  const reachOf = new Int32Array(n);
  const reachLevel: number[] = [];
  // Banks are shaped around `bed`, which is continuous and never above the level of any segment it
  // touches, so the ground meets the water at or below the surface even where reaches step down.
  const bed = new Float64Array(n);
  {
    let r = 0;
    let startK = 0;
    let startL = carve[forward ? 0 : n - 1];
    for (let k = 0; k < n; k++) {
      const i = forward ? k : n - 1 - k;
      if (k - startK >= 20 || startL - carve[i] > 0.15) {
        r++;
        startK = k;
        startL = carve[i];
      }
      reachOf[i] = r;
    }
    const count = r + 1;
    for (let q = 0; q < count; q++) reachLevel.push(Infinity);
    // A reach's outline runs one sample into the next reach, so count that sample too.
    for (let i = 0; i < n; i++) {
      const r = reachOf[i];
      reachLevel[r] = Math.min(reachLevel[r], carve[i]);
      if (i + 1 < n) reachLevel[r] = Math.min(reachLevel[r], carve[i + 1]);
    }
    // Segment j carries the level of sample j's reach; sample i touches segments i - 1 and i.
    for (let i = 0; i < n; i++) {
      const a = i > 0 ? reachLevel[reachOf[i - 1]] : Infinity;
      const b = i < n - 1 ? reachLevel[reachOf[i]] : Infinity;
      bed[i] = Math.min(a, b);
    }
  }

  // Normals for the outline polygons.
  const nx = new Float64Array(n);
  const nz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const ex = line.x[b] - line.x[a];
    const ez = line.z[b] - line.z[a];
    const len = Math.hypot(ex, ez) || 1;
    nx[i] = -ez / len;
    nz[i] = ex / len;
  }
  const outputs: WaterBody[] = [];
  {
    // Neighboring reaches share their boundary cross-section, so the outlines tile without gaps.
    const byReach = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const r = reachOf[i];
      if (!byReach.has(r)) byReach.set(r, []);
      byReach.get(r)!.push(i);
    }
    for (const [r, idx] of [...byReach.entries()].sort((a, b) => a[0] - b[0])) {
      let lo = Math.min(...idx);
      let hi = Math.max(...idx);
      if (hi < n - 1) hi++;
      if (lo === hi && lo > 0) lo--;
      const poly: Vec2[] = [];
      for (let i = lo; i <= hi; i++) poly.push({ x: line.x[i] + nx[i] * hw, z: line.z[i] + nz[i] * hw });
      for (let i = hi; i >= lo; i--) poly.push({ x: line.x[i] - nx[i] * hw, z: line.z[i] - nz[i] * hw });
      outputs.push({ kind: 'creek', level: reachLevel[r], polygon: orient(poly) });
    }
  }

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, line.x[i]); maxX = Math.max(maxX, line.x[i]);
    minZ = Math.min(minZ, line.z[i]); maxZ = Math.max(maxZ, line.z[i]);
  }
  const box = { minX: minX - hw, maxX: maxX + hw, minZ: minZ - hw, maxZ: maxZ + hw };
  const zone = 40;
  const nr: Nearest = newNearest();
  const segs = n - 1;

  /** Signed distance with flat ends, so the carve and the outlines agree at the creek's ends. */
  const signed = (x: number, z: number): number => {
    if (!field.nearest(x, z, zone, nr)) return -zone;
    const atStart = nr.i === 0 && nr.t === 0;
    const atEnd = nr.i === segs - 1 && nr.t === 1;
    if (!atStart && !atEnd) return hw - nr.d;
    const i = atStart ? 0 : n - 1;
    // The tangent is (nz, -nx); step outward past the end along it.
    const ox = atStart ? -nz[0] : nz[n - 1];
    const oz = atStart ? nx[0] : -nx[n - 1];
    const dx = x - line.x[i];
    const dz = z - line.z[i];
    const over = dx * ox + dz * oz;
    const across = Math.abs(dx * nx[i] + dz * nz[i]);
    if (over <= 0) return hw - across;
    return -Math.hypot(Math.max(0, across - hw), over);
  };

  return {
    kind: 'creek',
    cut,
    rim,
    bankW: CREEK_BANK_M,
    bedDepth: 0.7,
    bedRamp: Math.min(hw, 1.5),
    zone,
    box,
    sample(x, z, out) {
      const s = signed(x, z);
      if (s <= -zone) return false;
      const i = Math.min(segs - 1, nr.i);
      out.s = s;
      out.carve = bed[i] + (bed[i + 1] - bed[i]) * nr.t;
      // Segment i belongs to the outline of sample i's reach.
      out.level = reachLevel[reachOf[i]];
      return true;
    },
    contains: (x, z) => signed(x, z) > 0,
    levelAt(x, z) {
      const s = signed(x, z);
      if (s <= 0) return -Infinity;
      return reachLevel[reachOf[Math.min(segs - 1, nr.i)]];
    },
    outputs: () => outputs,
  };
}

/**
 * How much theme relief to keep near water: 0.25 in and beside it, rising to 1 at 30 m. Water
 * lies in gentle ground, and a creek's level is not dragged down by every ravine it crosses.
 * Uses the authored outlines, before levels exist.
 */
export function waterReliefMask(defs: WaterDef[], bounds: Box): (x: number, z: number) => number {
  const extent: Box = { minX: bounds.minX - 120, maxX: bounds.maxX + 120, minZ: bounds.minZ - 120, maxZ: bounds.maxZ + 120 };
  const fields: { field: SegField; closed: boolean; hw: number }[] = [];
  for (const d of defs) {
    if (d.kind === 'creek') {
      if (!d.path || d.path.length < 2) continue;
      const { line } = splineResample(d.path, 2);
      fields.push({ field: new SegField({ x: line.x, z: line.z }, false, extent, 8), closed: false, hw: Math.max(0.5, (d.width ?? 3) / 2) });
    } else if (d.polygon && d.polygon.length >= 3) {
      fields.push({ field: new SegField(roundAndDensify(orient(d.polygon), d.kind === 'sea' ? 25 : 6, 3), true, extent, 8), closed: true, hw: 0 });
    }
  }
  if (fields.length === 0) return () => 1;
  const nr = newNearest();
  const R = 30;
  return (x, z) => {
    let m = 1;
    for (const f of fields) {
      let u: number;
      if (f.closed) u = -f.field.signed(x, z, R, nr);
      else u = f.field.nearest(x, z, R + f.hw, nr) ? nr.d - f.hw : R;
      if (u < R) m = Math.min(m, 0.25 + 0.75 * smoothstep(0, R, u));
    }
    return m;
  };
}
