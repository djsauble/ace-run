/**
 * Marsh hazards (DESIGN §9 hazards, §11 Ground). A hazard region whose label names a marsh, bog,
 * swamp, or the like is drawn as one: wet, dark, rank ground, shallow standing water in its low
 * spots, and dense tussocks of sedge and rush, inside a soft, ragged edge that sits within the
 * painted hazard line. It is driven by the region (grid.ob === 2 and its label), never by a hole
 * number, so any future marsh gets it and every other hazard keeps the ground it had.
 *
 * Visual only: nothing here touches what physics or the rules read. A disc still lies on the
 * ground and is played from it, so the water is a skim in hollows, not a lake.
 *
 * Pure data, so it builds and tests in Node; ground.ts, grass.ts, and reeds.ts draw it.
 */
import { SURFACE_TYPES } from '../../core/constants';
import { createRng, hashSeed } from '../../core/rng';
import type { HoleWorld, Vec2 } from '../../core/types';
import { isMarshHazard } from '../../course/holemap';
import type { ReedLook } from './layers';
import { meshHeightAt } from './splat';

/** A hazard whose label says it is wet ground; the hole map uses the same test. */
export const isMarshRegion = isMarshHazard;

export interface MarshField {
  cols: number;
  rows: number;
  /** Per grid node: how much marsh, 0..1, already ragged and inset from the painted line. */
  weight: Float32Array;
  /** Per grid node: standing water, 0..1. Zero wherever weight is low. */
  pool: Float32Array;
  /**
   * Per grid node, two channels: the sward's patches (meters across) and their light and dark,
   * 0..1. Low reads them with the marsh map instead of sampling noise of its own.
   */
  grain: Float32Array;
}

/**
 * How far inside the painted line the marsh is full (m). From up the hole a narrow ramp is a few
 * pixels and the marsh reads as a rug laid on the dunes; over this width it grows in, in patches.
 */
export const MARSH_INSET = 7;
/** Standing water keeps at least this far inside the painted line (m), clear of its stakes. */
export const POOL_INSET = 3;
/**
 * The pool field's level for bare, wet mud with no water on it: the pans' margins and drifts
 * between the stands. Under the shader's waterline (0.5) by more than its noise, so mud never
 * floods; over the tussocks' limit (TUFT_POOL), so none stand in it.
 */
export const MUD_LEVEL = 0.27;
/** Tussocks stand only where the pool field is under this: off the water and the bare mud. */
export const TUFT_POOL = 0.2;

/** The marsh over the hole's grid, or null when the hole has none. */
export function marshField(world: HoleWorld): MarshField | null {
  const regions = world.obRegions.filter(isMarshRegion);
  if (!regions.length) return null;
  const g = world.grid;
  const { cols, rows, cell } = g;
  const N = cols * rows;
  const code = (s: (typeof SURFACE_TYPES)[number]) => SURFACE_TYPES.indexOf(s);
  // Short grass, pads, and real water are never marsh, even inside the line.
  const keepOut = new Set([code('fairway'), code('green'), code('tee'), code('water')]);
  const inside = new Uint8Array(N);
  let any = false;
  for (const reg of regions) {
    const box = bbox(reg.polygon);
    const c0 = Math.max(0, Math.floor((box.minX - g.originX) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((box.maxX - g.originX) / cell));
    const r0 = Math.max(0, Math.floor((box.minZ - g.originZ) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((box.maxZ - g.originZ) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * cols + c;
        if (g.ob[i] !== 2 || keepOut.has(g.surface[i])) continue;
        if (!pointInPolygon(reg.polygon, g.originX + c * cell, g.originZ + r * cell)) continue;
        inside[i] = 1;
        any = true;
      }
    }
  }
  if (!any) return null;

  const dist = chamferInside(cols, rows, inside, cell);
  const seed = hashSeed('ace-marsh', world.courseId, world.number);
  const n1 = valueNoise(seed);
  const n2 = valueNoise(seed + 1);
  const n3 = valueNoise(seed + 2);
  const local = boxMean(g.heights, cols, rows, 3);
  const weight = new Float32Array(N);
  const pool = new Float32Array(N);
  const grain = new Float32Array(N * 2);
  const n4 = valueNoise(seed + 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      // A node or so past the marsh too, so filtering at its edge reads patches, not zeros.
      if (!inside[i] && !nearInside(inside, cols, rows, c, r)) continue;
      const x = g.originX + c * cell;
      const z = g.originZ + r * cell;
      grain[i * 2] = 0.7 * n4(x / 6.1, z / 6.1) + 0.3 * n2(x / 2.3, z / 2.3);
      grain[i * 2 + 1] = 0.65 * n4(x / 2.9 + 17.3, z / 2.9 + 5.1) + 0.35 * n3(x / 1.3, z / 1.3);
      if (!inside[i]) continue;
      // A ragged edge just inside the line, wandering in and out by a few meters.
      const edge = dist[i] - 0.8 + 2.4 * (n1(x / 11, z / 11) - 0.5) + 0.9 * (n2(x / 3.3, z / 3.3) - 0.5);
      const w = smooth(0.3, MARSH_INSET, edge);
      weight[i] = w;
      if (w < 0.5) continue;
      // Water stands where the ground is low and level: hollows, and pans across the flats.
      const hollow = smooth(-0.02, -0.14, g.heights[i] - local[i]);
      const pan = smooth(0.46, 0.58, 0.7 * n3(x / 13, z / 13) + 0.3 * n2(x / 4.1, z / 4.1));
      const slope = gridSlope(g.heights, cols, rows, c, r, cell);
      // Water lies level: on a visible grade it would read as a tilted sheet.
      const level = smooth(0.13, 0.05, slope);
      const clear = smooth(0.5, 0.85, w) * smooth(POOL_INSET, POOL_INSET + 1.5, dist[i]);
      const water = Math.max(hollow, pan) * level * clear;
      // Bare mud: a margin round each pan (the same noise at a looser threshold), and drifts of
      // open, wet ground between the stands. It is what makes a saltmarsh dark from afar.
      const margin = smooth(0.4, 0.5, 0.7 * n3(x / 13, z / 13) + 0.3 * n2(x / 4.1, z / 4.1)) * smooth(0.2, 0.11, slope);
      const drift = smooth(0.64, 0.7, 0.6 * n4(x / 9.3 + 3.1, z / 9.3 + 7.7) + 0.4 * n1(x / 3.7 + 11.3, z / 3.7 + 2.9));
      pool[i] = Math.max(water, MUD_LEVEL * Math.max(margin, drift) * clear);
    }
  }
  return { cols, rows, weight, pool, grain };
}

function nearInside(inside: Uint8Array, cols: number, rows: number, c: number, r: number): boolean {
  for (let v = -1; v <= 1; v++) {
    for (let u = -1; u <= 1; u++) {
      const cc = c + u;
      const rr = r + v;
      if (cc >= 0 && rr >= 0 && cc < cols && rr < rows && inside[rr * cols + cc]) return true;
    }
  }
  return false;
}

/** Bilinear sample of a per-node field at a world point (0 outside the grid). */
export function sampleField(world: HoleWorld, f: Float32Array, x: number, z: number): number {
  const g = world.grid;
  const fx = (x - g.originX) / g.cell;
  const fz = (z - g.originZ) / g.cell;
  if (fx < 0 || fz < 0 || fx > g.cols - 1 || fz > g.rows - 1) return 0;
  const c = Math.min(g.cols - 2, Math.floor(fx));
  const r = Math.min(g.rows - 2, Math.floor(fz));
  const u = fx - c;
  const v = fz - r;
  const i = r * g.cols + c;
  return (f[i] * (1 - u) + f[i + 1] * u) * (1 - v) + (f[i + g.cols] * (1 - u) + f[i + g.cols + 1] * u) * v;
}

/** Floats per tuft, the reed layout: x, root y, z, height; yaw, random, water depth, 0. */
export const TUFT_STRIDE = 8;
/** No tussocks on or beside a tee pad (m). */
const TEE_CLEAR = 4;

/**
 * Where the sedge and rush tussocks stand, in the reeds' layout. Deterministic per hole. Only in
 * the marsh itself (well inside the line, never in its pools), off short grass and pads, and out
 * of real water. Tussocks gather in stands with wet lanes between, as a marsh grows.
 */
export function placeMarshTufts(world: HoleWorld, field: MarshField, look: ReedLook): Float32Array {
  const g = world.grid;
  const rng = createRng(hashSeed('ace-marsh-tufts', world.courseId, world.number));
  const stands = valueNoise(hashSeed('ace-marsh-stands', world.courseId, world.number));
  const tees = [world.tees.pro, world.tees.am];
  const short = new Set(['fairway', 'green', 'tee', 'water']);
  const out: number[] = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      if (field.weight[r * g.cols + c] <= 0) continue;
      const x = g.originX + c * g.cell;
      const z = g.originZ + r * g.cell;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
  }
  if (minX > maxX) return new Float32Array(0);
  const step = look.spacing;
  const [h0, h1] = look.height;
  for (let z = minZ; z <= maxZ; z += step) {
    for (let x = minX; x <= maxX; x += step) {
      const px = x + (rng.next() - 0.5) * step * 0.9;
      const pz = z + (rng.next() - 0.5) * step * 0.9;
      const yaw = rng.next() * Math.PI * 2;
      const rnd = rng.next();
      const keep = rng.next();
      const hr = rng.next();
      const w = sampleField(world, field.weight, px, pz);
      // Thinner toward the ragged edge, and in stands with open lanes between: two scales, so the
      // stands are ragged clumps of every size rather than a scatter of even dots.
      const stand = smooth(0.42, 0.58, 0.7 * stands(px / 7.5, pz / 7.5) + 0.3 * stands(px / 2.3 + 19.1, pz / 2.3 + 7.3));
      if (keep > smooth(0.45, 0.85, w) * (1 - look.gaps + look.gaps * stand)) continue;
      if (sampleField(world, field.pool, px, pz) > TUFT_POOL) continue;
      if (world.obAt(px, pz) !== 2 || world.waterLevelAt(px, pz) > -Infinity) continue;
      if (short.has(world.surfaceAt(px, pz))) continue;
      if (tees.some((t) => Math.hypot(px - t.x, pz - t.z) < TEE_CLEAR)) continue;
      const ground = meshHeightAt(world, px, pz);
      // Tall and rank in the stands, short where they thin out toward the edge.
      const H = (h0 + (h1 - h0) * hr) * (0.62 + 0.38 * stand * smooth(0.5, 0.9, w));
      out.push(px, ground, pz, H, yaw, rnd, 0, 0);
    }
  }
  return Float32Array.from(out);
}

function bbox(poly: Vec2[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const p of poly) {
    b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
    b.minZ = Math.min(b.minZ, p.z); b.maxZ = Math.max(b.maxZ, p.z);
  }
  return b;
}

function pointInPolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Smooth value noise in 0..1 on a unit lattice, seeded. */
function valueNoise(seed: number): (x: number, z: number) => number {
  const h = (ix: number, iz: number) => {
    let k = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ seed;
    k = Math.imul(k ^ (k >>> 15), 0x85ebca6b);
    k = Math.imul(k ^ (k >>> 13), 0xc2b2ae35);
    return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
  };
  return (x, z) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const u = fx * fx * (3 - 2 * fx);
    const v = fz * fz * (3 - 2 * fz);
    const a = h(ix, iz);
    const b = h(ix + 1, iz);
    const c = h(ix, iz + 1);
    const d = h(ix + 1, iz + 1);
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  };
}

/** Distance (m) from each inside node to the nearest outside node; zero outside. */
function chamferInside(cols: number, rows: number, inside: Uint8Array, cell: number): Float32Array {
  const d = new Float32Array(cols * rows);
  const BIG = 1e6;
  for (let i = 0; i < d.length; i++) d[i] = inside[i] ? BIG : 0;
  const D = Math.SQRT2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!d[i]) continue;
      let v = d[i];
      v = Math.min(v, c > 0 ? d[i - 1] + 1 : 1);
      v = Math.min(v, r > 0 ? d[i - cols] + 1 : 1);
      if (r > 0 && c > 0) v = Math.min(v, d[i - cols - 1] + D);
      if (r > 0 && c < cols - 1) v = Math.min(v, d[i - cols + 1] + D);
      d[i] = v;
    }
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = cols - 1; c >= 0; c--) {
      const i = r * cols + c;
      if (!d[i]) continue;
      let v = d[i];
      v = Math.min(v, c < cols - 1 ? d[i + 1] + 1 : 1);
      v = Math.min(v, r < rows - 1 ? d[i + cols] + 1 : 1);
      if (r < rows - 1 && c < cols - 1) v = Math.min(v, d[i + cols + 1] + D);
      if (r < rows - 1 && c > 0) v = Math.min(v, d[i + cols - 1] + D);
      d[i] = v;
    }
  }
  for (let i = 0; i < d.length; i++) d[i] *= cell;
  return d;
}

/** Mean of each node's (2r + 1)² neighborhood, clamped at the edges. */
function boxMean(h: Float32Array, cols: number, rows: number, r: number): Float32Array {
  const W = cols + 1;
  const sat = new Float64Array(W * (rows + 1));
  for (let y = 0; y < rows; y++) {
    let run = 0;
    for (let x = 0; x < cols; x++) {
      run += h[y * cols + x];
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + run;
    }
  }
  const out = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(rows, y + r + 1);
    for (let x = 0; x < cols; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(cols, x + r + 1);
      out[y * cols + x] = (sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

function gridSlope(h: Float32Array, cols: number, rows: number, c: number, r: number, cell: number): number {
  const at = (cc: number, rr: number) => h[Math.min(rows - 1, Math.max(0, rr)) * cols + Math.min(cols - 1, Math.max(0, cc))];
  const dx = (at(c + 1, r) - at(c - 1, r)) / (2 * cell);
  const dz = (at(c, r + 1) - at(c, r - 1)) / (2 * cell);
  return Math.hypot(dx, dz);
}
