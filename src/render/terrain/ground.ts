/**
 * The ground: one mesh on the 1 m grid, and a coarse skirt from its edge out to about 850 m so the
 * world never ends in a cliff. Both share one splat material.
 */
import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  UnsignedByteType,
  Vector3,
  Vector4,
  type DataArrayTexture,
  type IUniform,
} from 'three';
import type { HoleWorld, ThemeId, Vec2 } from '../../core/types';
import { SLOT_COUNT, SLOTS, THEME_GROUND, SETS, skirtRings, type SetId, type ThemeGround } from './layers';
import {
  GROUND_AO,
  GROUND_DEBUG,
  GROUND_FOG,
  GROUND_FRAGMENT_MAIN,
  GROUND_FRAGMENT_PARS,
  GROUND_NORMAL,
  GROUND_ROUGHNESS,
  GROUND_SPECULAR,
  GROUND_VERTEX,
  GROUND_VERTEX_PARS,
} from './groundShader';
import type { MarshField } from './marsh';
import type { SplatData } from './splat';

const CORNER_STEPS = 12;

export interface SeaInfo {
  level: number;
  polygon: Vec2[];
  /** A thinned outline for far distance tests. */
  coarse?: Vec2[];
}

/** Height for skirt vertices: the world's function, kept under the sea where the generator stopped carving. */
export function skirtHeight(world: HoleWorld, sea: SeaInfo | null, x: number, z: number): number {
  const h = world.heightAt(x, z);
  if (!sea) return h;
  const b = world.bounds;
  const beyond = Math.max(b.minX - 110 - x, x - b.maxX - 110, b.minZ - 110 - z, z - b.maxZ - 110);
  if (beyond <= 0) return h;
  const k = Math.min(1, beyond / 30);
  // A beach slope across the coastline: under the sea inside, above it outside, so no hollow
  // past the carving dips below the sea plane and no coast forms a wall.
  const d = signedDistance(x, z, sea.coarse ?? sea.polygon);
  const t = Math.min(1, Math.max(0, (d + 30) / 60));
  const shore = sea.level - 3 + 3.6 * t * t * (3 - 2 * t);
  const target = d > 30 ? Math.max(h, sea.level + 0.6) : d < -30 ? Math.min(h, sea.level - 3) : shore;
  return h + (target - h) * k;
}

/** Distance to a polygon's outline, negative inside. */
function signedDistance(x: number, z: number, poly: Vec2[]): number {
  let best = Infinity;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const L2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / L2));
    const dx = a.x + ex * t - x;
    const dz = a.z + ez * t - z;
    best = Math.min(best, dx * dx + dz * dz);
  }
  const d = Math.sqrt(best);
  return inside ? -d : d;
}

/** A ring closer than this to its neighbours is left as the world has it: a median over fewer than three vertices takes nothing out (m). */
const SMOOTH_MIN_M = 2;
/** After the median, a mean over this share of a ring's width turns the steps it leaves into short ramps. */
const SMOOTH_EDGE = 0.25;
/** Height bins the running median sorts a ring's heights into: few, so its place moves a short way per vertex. */
const MEDIAN_BINS = 256;

/**
 * How far along itself each ring's heights are filtered (m): its gap to its neighbours. A ring
 * sampled every meter but farther than that from the next draws a cliff it crosses, or a rim that
 * wanders across it, as a row of fins; the mesh can carry no detail finer than its coarser spacing.
 * The first rings are a meter or two apart, so they and the seam with the grid keep the world's heights.
 */
export function skirtSmoothing(rings: number[]): number[] {
  return rings.map((d, k) => {
    if (k === 0) return 0;
    const gap = k < rings.length - 1 ? (rings[k + 1] - rings[k - 1]) / 2 : d - rings[k - 1];
    return gap < SMOOTH_MIN_M ? 0 : gap;
  });
}

/**
 * Filters each ring's heights along the ring, in place: the median over the ring's width, which
 * drops what is narrower than half of it (the fins) and keeps a cliff a cliff and a canyon running
 * out from the bounds a canyon, then a short mean so the steps left are ramps. Lengths are measured
 * on the ground, so the wide steps of a corner fan count as they lie.
 */
function smoothSkirt(pos: Float32Array, rings: number[], P: number, widths: number[], keepRaw: ((x: number, z: number) => number) | null): void {
  const s = new Float64Array(P + 1);
  const area = new Float64Array(P + 1);
  const raw = new Float64Array(P);
  const mid = new Float64Array(P);
  const pass = new Float64Array(P);
  const out = new Float64Array(P);
  const bin = new Int32Array(P);
  const count = new Int32Array(MEDIAN_BINS);
  const sum = new Float64Array(MEDIAN_BINS);

  // mid[j]: the median of raw within `half` meters of vertex j along the closed ring.
  const median = (half: number): void => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = 0; j < P; j++) {
      if (raw[j] < lo) lo = raw[j];
      if (raw[j] > hi) hi = raw[j];
    }
    const scale = hi > lo ? (MEDIAN_BINS - 1) / (hi - lo) : 0;
    for (let j = 0; j < P; j++) bin[j] = Math.round((raw[j] - lo) * scale);
    count.fill(0);
    sum.fill(0);
    const S = s[P];
    // The window holds samples a..b, fewer than P of them, so an index wraps at most once either way.
    const arcOf = (i: number) => (i < 0 ? s[i + P] - S : i >= P ? s[i - P] + S : s[i]);
    let a = 0;
    let b = -1;
    let n = 0;
    // m: the bin the median is in; under: samples in bins below it.
    let m = 0;
    let under = 0;
    const put = (i: number, d: number) => {
      const v = i < 0 ? i + P : i >= P ? i - P : i;
      count[bin[v]] += d;
      sum[bin[v]] += d * raw[v];
      n += d;
      if (bin[v] < m) under += d;
    };
    for (let j = 0; j < P; j++) {
      const from = s[j] - half;
      const to = s[j] + half;
      while (b - a + 1 < P && arcOf(b + 1) <= to) put(++b, 1);
      while (a > j - P + 1 && b - a + 1 < P && arcOf(a - 1) >= from) put(--a, 1);
      while (a < j && arcOf(a) < from) put(a++, -1);
      const want = (n + 1) >> 1;
      while (under >= want) under -= count[--m];
      while (under + count[m] < want) under += count[m++];
      // The bin's own heights, so a window of one vertex gives that vertex's height back exactly.
      mid[j] = sum[m] / count[m];
    }
  };
  // to[j]: the mean of y (straight between vertices) within `half` meters of vertex j.
  const mean = (y: Float64Array, half: number, to: Float64Array): void => {
    const S = s[P];
    // Each end of the window keeps its own place on the ring, so a ring costs one walk.
    const at = [0, 0];
    const upTo = (x: number, e: number): number => {
      const turns = Math.floor(x / S);
      x -= turns * S;
      let i = at[e];
      while (i > 0 && s[i] > x) i--;
      while (i < P - 1 && s[i + 1] <= x) i++;
      at[e] = i;
      const ds = s[i + 1] - s[i];
      const t = ds > 0 ? (x - s[i]) / ds : 0;
      return turns * area[P] + area[i] + (y[i] + 0.5 * (y[(i + 1) % P] - y[i]) * t) * t * ds;
    };
    area[0] = 0;
    for (let j = 0; j < P; j++) area[j + 1] = area[j] + 0.5 * (y[j] + y[(j + 1) % P]) * (s[j + 1] - s[j]);
    for (let j = 0; j < P; j++) to[j] = (upTo(s[j] + half, 1) - upTo(s[j] - half, 0)) / (2 * half);
  };
  for (let k = 1; k < rings.length; k++) {
    if (!(widths[k] > 0)) continue;
    for (let j = 0; j < P; j++) {
      const o = (k * P + j) * 3;
      const n = (k * P + ((j + 1) % P)) * 3;
      raw[j] = pos[o + 1];
      s[j + 1] = s[j] + Math.hypot(pos[n] - pos[o], pos[n + 2] - pos[o + 2]);
    }
    const w = Math.min(widths[k], s[P]);
    median(0.5 * w);
    // Twice over (a tent), so a ramp meets the ground either side of it without a crease.
    mean(mid, 0.5 * SMOOTH_EDGE * w, pass);
    mean(pass, 0.5 * SMOOTH_EDGE * w, out);
    for (let j = 0; j < P; j++) {
      const o = (k * P + j) * 3;
      let y = out[j];
      if (keepRaw) {
        const near = keepRaw(pos[o], pos[o + 2]);
        if (near > 0) y += (raw[j] - y) * near;
      }
      pos[o + 1] = y;
    }
  }
}

/** Ground this near a creek or pond keeps the world's heights, fading out over the next stretch (m). */
const WATER_KEEP_M = 5;
const WATER_FADE_M = 12;

/**
 * 1 at a creek or pond and on its banks, 0 away from them; null for a world without either. A creek
 * runs on past the bounds in a channel a few meters wide, and averaging along a ring would fill it
 * and bury the water drawn there.
 */
function waterKeep(world: HoleWorld): ((x: number, z: number) => number) | null {
  const reach = WATER_KEEP_M + WATER_FADE_M;
  const bodies = world.water.filter((w) => w.kind !== 'sea').map((w) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of w.polygon) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    return { polygon: w.polygon, x0: x0 - reach, x1: x1 + reach, z0: z0 - reach, z1: z1 + reach };
  });
  if (bodies.length === 0) return null;
  let X0 = Infinity, X1 = -Infinity, Z0 = Infinity, Z1 = -Infinity;
  for (const b of bodies) {
    X0 = Math.min(X0, b.x0); X1 = Math.max(X1, b.x1);
    Z0 = Math.min(Z0, b.z0); Z1 = Math.max(Z1, b.z1);
  }
  return (x, z) => {
    if (x < X0 || x > X1 || z < Z0 || z > Z1) return 0;
    let best = Infinity;
    for (const b of bodies) {
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      best = Math.min(best, Math.max(0, signedDistance(x, z, b.polygon)));
      if (best === 0) break;
    }
    const t = Math.min(1, Math.max(0, (best - WATER_KEEP_M) / WATER_FADE_M));
    return 1 - t * t * (3 - 2 * t);
  };
}
/** Grid mesh: a vertex per node, normals from the heights, the diagonal from (c+1, r) to (c, r+1). */
export function buildGridGeometry(world: HoleWorld): BufferGeometry {
  const g = world.grid;
  const { cols, rows, cell } = g;
  const N = cols * rows;
  const pos = new Float32Array(N * 3);
  const nrm = new Float32Array(N * 3);
  const H = g.heights;
  const hAt = (c: number, r: number) => {
    if (c >= 0 && c < cols && r >= 0 && r < rows) return H[r * cols + c];
    return world.heightAt(g.originX + c * cell, g.originZ + r * cell);
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      pos[i * 3] = g.originX + c * cell;
      pos[i * 3 + 1] = H[i];
      pos[i * 3 + 2] = g.originZ + r * cell;
      const dx = (hAt(c + 1, r) - hAt(c - 1, r)) / (2 * cell);
      const dz = (hAt(c, r + 1) - hAt(c, r - 1)) / (2 * cell);
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      nrm[i * 3] = -dx * inv;
      nrm[i * 3 + 1] = inv;
      nrm[i * 3 + 2] = -dz * inv;
    }
  }
  const quads = (cols - 1) * (rows - 1);
  const idx = new Uint32Array(quads * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const cc = a + cols;
      const d = cc + 1;
      idx[k++] = a; idx[k++] = cc; idx[k++] = b;
      idx[k++] = b; idx[k++] = cc; idx[k++] = d;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

type Sample = { c: number; r: number; dx: number; dz: number };

/** The skirt's perimeter samples: the grid's edge walked with the outside on the left, a fan at each corner. */
function skirtSamples(cols: number, rows: number): Sample[] {
  const samples: Sample[] = [];
  const fan = (c: number, r: number, a0: number, a1: number) => {
    for (let s = 0; s <= CORNER_STEPS; s++) {
      const a = a0 + ((a1 - a0) * s) / CORNER_STEPS;
      samples.push({ c, r, dx: Math.sin(a), dz: -Math.cos(a) });
    }
  };
  // z = min edge going +x, x = max edge going +z, ...
  for (let c = 0; c < cols - 1; c++) samples.push({ c, r: 0, dx: 0, dz: -1 });
  fan(cols - 1, 0, 0, Math.PI / 2);
  for (let r = 1; r < rows - 1; r++) samples.push({ c: cols - 1, r, dx: 1, dz: 0 });
  fan(cols - 1, rows - 1, Math.PI / 2, Math.PI);
  for (let c = cols - 2; c > 0; c--) samples.push({ c, r: rows - 1, dx: 0, dz: 1 });
  fan(0, rows - 1, Math.PI, (3 * Math.PI) / 2);
  for (let r = rows - 2; r > 0; r--) samples.push({ c: 0, r, dx: -1, dz: 0 });
  fan(0, 0, (3 * Math.PI) / 2, 2 * Math.PI);
  return samples;
}

/** The skirt's vertices as drawn: x, y, z, P to a ring, ring after ring from the grid's edge out. */
export interface SkirtField {
  rings: number[];
  P: number;
  pos: Float32Array;
}

const FIELDS = new WeakMap<HoleWorld, SkirtField>();

/**
 * The skirt's vertices, a ring a step so a build on the main thread can pace them. Kept per world:
 * the mesh and whatever stands on the far ground (the wood past the bounds) read the same heights.
 * `sea` is the world's own (seaOutline).
 */
export function* skirtFieldSteps(world: HoleWorld, sea: SeaInfo | null): Generator<void, SkirtField, void> {
  const have = FIELDS.get(world);
  if (have) return have;
  const g = world.grid;
  const { cols, rows, cell } = g;
  const samples = skirtSamples(cols, rows);
  // Rings in meters past the bounds. The fog curtain is opaque well before the last one.
  const rings = skirtRings(world.theme);
  const P = samples.length;
  const R = rings.length;
  const pos = new Float32Array(P * R * 3);
  for (let k = 0; k < R; k++) {
    const d = rings[k];
    for (let j = 0; j < P; j++) {
      const s = samples[j];
      const x = g.originX + s.c * cell + s.dx * d;
      const z = g.originZ + s.r * cell + s.dz * d;
      const o = (k * P + j) * 3;
      pos[o] = x;
      pos[o + 2] = z;
      pos[o + 1] = k === 0 ? g.heights[s.r * cols + s.c] : skirtHeight(world, sea, x, z);
    }
    if (k > 0) yield;
  }
  smoothSkirt(pos, rings, P, skirtSmoothing(rings), waterKeep(world));
  const field = { rings, P, pos };
  FIELDS.set(world, field);
  return field;
}

export function skirtField(world: HoleWorld, sea: SeaInfo | null): SkirtField {
  const steps = skirtFieldSteps(world, sea);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * Height of the drawn skirt at a point past the grid's edge: on the triangle the point lies in,
 * so a tree out there stands on the mesh, not on the world's finer ground.
 */
export function skirtFieldY(world: HoleWorld, f: SkirtField, x: number, z: number): number {
  const g = world.grid;
  const X0 = g.originX;
  const Z0 = g.originZ;
  const X1 = X0 + (g.cols - 1) * g.cell;
  const Z1 = Z0 + (g.rows - 1) * g.cell;
  const bx = Math.min(X1, Math.max(X0, x));
  const bz = Math.min(Z1, Math.max(Z0, z));
  const d = Math.hypot(x - bx, z - bz);
  if (d < 1e-6) return world.heightAt(x, z);
  // Where along the ring, in samples (skirtSamples' order): four edges, each ending in its fan.
  const edgeX = g.cols - 1;
  const edgeZ = g.rows - 1;
  const turn = (a0: number) => {
    let a = Math.atan2(x - bx, bz - z);
    if (a < 0) a += 2 * Math.PI;
    return Math.max(0, Math.min(CORNER_STEPS, ((a - a0) * CORNER_STEPS * 2) / Math.PI));
  };
  const inX = x >= X0 && x <= X1;
  const inZ = z >= Z0 && z <= Z1;
  let u: number;
  if (inX) u = z < Z0 ? (x - X0) / g.cell : edgeX + CORNER_STEPS + edgeZ + CORNER_STEPS + (X1 - x) / g.cell;
  else if (inZ) u = x > X1 ? edgeX + CORNER_STEPS + (z - Z0) / g.cell : 2 * (edgeX + CORNER_STEPS) + edgeZ + CORNER_STEPS + (Z1 - z) / g.cell;
  else if (x > X1) u = z < Z0 ? edgeX + turn(0) : edgeX + CORNER_STEPS + edgeZ + turn(Math.PI / 2);
  else u = z > Z1 ? 2 * edgeX + CORNER_STEPS + edgeZ + CORNER_STEPS + turn(Math.PI) : 2 * (edgeX + CORNER_STEPS + edgeZ) + CORNER_STEPS + turn(1.5 * Math.PI);
  const { rings, P, pos } = f;
  let k = 0;
  while (k < rings.length - 2 && rings[k + 1] <= d) k++;
  const j = Math.min(P - 1, Math.floor(u));
  const a = (k * P + j) * 3;
  const b = (k * P + ((j + 1) % P)) * 3;
  const c = a + P * 3;
  const e = b + P * 3;
  // The quad's two triangles as the index buffer cuts them: a b c, then b e c.
  const on = (p: number, q: number, r: number): number => {
    const qx = pos[q] - pos[p], qz = pos[q + 2] - pos[p + 2];
    const rx = pos[r] - pos[p], rz = pos[r + 2] - pos[p + 2];
    const det = qx * rz - qz * rx;
    if (Math.abs(det) < 1e-9) return NaN;
    const wq = ((x - pos[p]) * rz - (z - pos[p + 2]) * rx) / det;
    const wr = (qx * (z - pos[p + 2]) - qz * (x - pos[p])) / det;
    if (wq < -1e-3 || wr < -1e-3 || wq + wr > 1.001) return NaN;
    return pos[p + 1] + (pos[q + 1] - pos[p + 1]) * wq + (pos[r + 1] - pos[p + 1]) * wr;
  };
  let y = on(a, b, c);
  if (Number.isNaN(y)) y = on(b, e, c);
  if (!Number.isNaN(y)) return y;
  // On a seam or past the last ring: between the four vertices.
  const t = Math.max(0, Math.min(1, (d - rings[k]) / (rings[k + 1] - rings[k])));
  const fr = Math.max(0, Math.min(1, u - j));
  const y0 = pos[a + 1] + (pos[b + 1] - pos[a + 1]) * fr;
  const y1 = pos[c + 1] + (pos[e + 1] - pos[c + 1]) * fr;
  return y0 + (y1 - y0) * t;
}

/**
 * The skirt: rings around the bounds rectangle, each perimeter sample pushed out along its edge
 * normal (corners fan out). Ring 0 is the grid's own edge, so the seam shares vertices exactly.
 */
export function buildSkirtGeometry(world: HoleWorld, grid: BufferGeometry, sea: SeaInfo | null): BufferGeometry {
  const g = world.grid;
  const { cols, rows } = g;
  const gridNrm = grid.getAttribute('normal') as BufferAttribute;
  const samples = skirtSamples(cols, rows);
  const field = skirtField(world, sea);
  const P = field.P;
  const R = field.rings.length;
  // A copy: the geometry's arrays leave the worker, the field stays.
  const pos = field.pos.slice();
  const nrm = new Float32Array(P * R * 3);
  // Normals from the mesh itself: along the ring crossed with outward.
  const at = (k: number, j: number, out: Vector3) => {
    const o = (k * P + ((j + P) % P)) * 3;
    return out.set(pos[o], pos[o + 1], pos[o + 2]);
  };
  const a = new Vector3();
  const b = new Vector3();
  const t = new Vector3();
  const r = new Vector3();
  for (let k = 0; k < R; k++) {
    for (let j = 0; j < P; j++) {
      const o = (k * P + j) * 3;
      if (k === 0) {
        const s = samples[j];
        const gi = s.r * cols + s.c;
        nrm[o] = gridNrm.getX(gi);
        nrm[o + 1] = gridNrm.getY(gi);
        nrm[o + 2] = gridNrm.getZ(gi);
        continue;
      }
      t.subVectors(at(k, j + 1, a), at(k, j - 1, b));
      r.subVectors(at(Math.min(R - 1, k + 1), j, a), at(k - 1, j, b));
      t.cross(r).normalize();
      if (!(t.y > 0)) t.set(0, 1, 0);
      nrm[o] = t.x;
      nrm[o + 1] = t.y;
      nrm[o + 2] = t.z;
    }
  }
  const idx = new Uint32Array(P * (R - 1) * 6);
  let n = 0;
  for (let k = 0; k < R - 1; k++) {
    for (let j = 0; j < P; j++) {
      const j1 = (j + 1) % P;
      const a = k * P + j;
      const b = k * P + j1;
      const c = (k + 1) * P + j;
      const d = (k + 1) * P + j1;
      idx[n++] = a; idx[n++] = b; idx[n++] = c;
      idx[n++] = b; idx[n++] = d; idx[n++] = c;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

export interface GroundMaterialInputs {
  world: HoleWorld;
  splat: SplatData;
  /** A marsh hazard's ground, if the hole has one. */
  marsh?: MarshField | null;
  albedo: DataArrayTexture;
  detail: DataArrayTexture;
  noise: DataTexture;
  slotLayer: number[];
  rockSideLayer: number;
  /** Array layer of the path slot (paving, and the ground under brick, railings, and posts). */
  pathLayer: number;
  sea: SeaInfo | null;
}

/** Each theme's shader branch (groundShader.ts); the forest is the base. */
const THEME_DEFINE: Record<ThemeId, string | null> = { forest: null, links: 'ACE_LINKS', desert: 'ACE_DESERT', urban: 'ACE_URBAN', highlands: 'ACE_HIGHLANDS', savanna: 'ACE_SAVANNA' };
/** How strongly fallen needles and leaves read on the ground. A park is swept; a moor has none. */
const LITTER: Record<ThemeId, number> = { forest: 0.85, links: 0, desert: 0.35, urban: 0, highlands: 0, savanna: 0.9 };

export interface GroundMaterial {
  material: MeshStandardMaterial;
  /** Live uniforms; the grass and water share the grid, tee, green, and look entries. */
  uniforms: Record<string, IUniform>;
  setDetail(level: 'low' | 'full'): void;
  /** 0 off, 1 albedo, 2 roughness, 3 normals, 4 slots. */
  setDebug(view: number): void;
  /** The material and the textures it made. */
  dispose(): void;
}

export function createGroundMaterial(inp: GroundMaterialInputs): GroundMaterial {
  const { world, splat } = inp;
  const look = THEME_GROUND[world.theme];
  const g = world.grid;
  const teeVec = (t: HoleWorld['tees']['pro']) => new Vector4(t.x, t.z, Math.sin(t.heading), -Math.cos(t.heading));
  // A hole with paving or walls draws one slot more: the path, last.
  const paving = splat.paving;
  const slotLooks = paving ? [...SLOTS.map((s) => look.slots[s]), look.path] : SLOTS.map((s) => look.slots[s]);
  const slotTint = slotLooks.map((sl) => {
    const mean = SETS[sl.set as SetId].mean;
    return new Vector3(sl.color[0] / mean[0], sl.color[1] / mean[1], sl.color[2] / mean[2]);
  });
  const marshTex = inp.marsh ? marshTexture(inp.marsh) : null;
  const uniforms: Record<string, IUniform> = {
    tGroundAlbedo: { value: inp.albedo },
    tGroundDetail: { value: inp.detail },
    tGroundNoise: { value: inp.noise },
    tSplatA: { value: splat.splatA },
    tSplatB: { value: splat.splatB },
    tSplatC: { value: splat.splatC },
    uGrid: { value: { x: g.originX, y: g.originZ, z: 1 / (g.cols * g.cell), w: 1 / (g.rows * g.cell) } },
    uGridCell: { value: { x: g.cell, y: 0.5 * g.cell } },
    uBounds: { value: { x: world.bounds.minX, y: world.bounds.minZ, z: world.bounds.maxX, w: world.bounds.maxZ } },
    uSlotLayer: { value: paving ? [...inp.slotLayer, inp.pathLayer] : inp.slotLayer.slice() },
    uSlotScale: { value: slotLooks.map((sl) => 1 / SETS[sl.set as SetId].tile) },
    uSlotTint: { value: slotTint },
    uSlotRough: { value: slotLooks.map((sl) => sl.rough) },
    uSlotBump: { value: slotLooks.map((sl) => sl.bump) },
    uTee: { value: [teeVec(world.tees.pro), teeVec(world.tees.am)] },
    uTeeHalf: { value: { x: world.tees.pro.width / 2, y: world.tees.pro.length / 2 } },
    uGreen: { value: { x: world.basket.x, y: world.basket.z, z: world.greenRadius, w: 1 } },
    uLook: { value: { x: LITTER[world.theme], y: inp.sea?.level ?? -1e4, z: inp.sea ? 1 : 0, w: 0 } },
    uSlotTurf: { value: paving ? [...SLOTS.map((s) => look.turf[s]), 0] : SLOTS.map((s) => look.turf[s]) },
    uHueLush: { value: new Vector3(...look.hue.lush) },
    uHueDry: { value: new Vector3(...look.hue.dry) },
    uRockSide: { value: inp.rockSideLayer },
    // Wind over the ground (dir x, dir z, strength 0..1, time), for wind-combed tall grass.
    uWindG: { value: new Vector4(1, 0, 0.3, 0) },
    uFogScale: { value: look.fogScale },
    uGrassOn: { value: 1 },
    uShoreTint: { value: new Vector3(...look.shore.tint) },
    uShore: { value: look.shore.amount },
    tMarsh: { value: marshTex },
    uMarshSward: { value: new Vector3(...look.marsh.sward) },
    uMarshRust: { value: new Vector3(...look.marsh.rust) },
    uMarshPool: { value: new Vector3(...look.marsh.pool) },
    uMarshRef: { value: marshRef(look) },
    tWall: { value: splat.wall },
  };
  if (uniforms.uSlotLayer.value.length !== SLOT_COUNT + (paving ? 1 : 0)) throw new Error('slot table mismatch');

  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  material.name = 'ace-ground';
  let detail: 'low' | 'full' = 'full';
  const themeDefine: Record<string, string> = {};
  const td = THEME_DEFINE[world.theme];
  if (td) themeDefine[td] = '';
  // Only a hole with a marsh pays for the marsh's texture read; only one with paving or walls for
  // the path slot, and only one with walls for the wall texture.
  if (marshTex) themeDefine.ACE_MARSH = '';
  if (paving) themeDefine.ACE_PAVING = '';
  if (splat.wall) themeDefine.ACE_WALLS = '';
  const applyDefines = () => {
    material.defines = detail === 'full' ? { ACE_ANTITILE: '', ACE_TRIPLANAR: '', ...themeDefine } : { ACE_TRIPLANAR: '', ...themeDefine };
    material.needsUpdate = true;
  };
  applyDefines();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GROUND_VERTEX_PARS}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${GROUND_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', GROUND_FRAGMENT_MAIN)
      .replace('#include <roughnessmap_fragment>', GROUND_ROUGHNESS)
      .replace('#include <lights_physical_fragment>', GROUND_SPECULAR)
      .replace('#include <normal_fragment_maps>', GROUND_NORMAL)
      .replace('#include <aomap_fragment>', GROUND_AO)
      .replace('#include <opaque_fragment>', GROUND_DEBUG);
    if (look.fogScale !== 1) shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', GROUND_FOG);
  };
  material.customProgramCacheKey = () => `ace-ground-${world.theme}-${detail}${marshTex ? '-marsh' : ''}${paving ? '-paving' : ''}${splat.wall ? '-walls' : ''}`;
  return {
    material,
    uniforms,
    setDetail(level) {
      if (level === detail) return;
      detail = level;
      applyDefines();
    },
    setDebug(view) {
      (uniforms.uLook.value as { w: number }).w = view;
    },
    dispose() {
      material.dispose();
      marshTex?.dispose();
    },
  };
}

/** Mean luminance of the rough and the ground off it, the turf a marsh grows over. */
function marshRef(look: ThemeGround): number {
  const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return (lum(look.slots.rough.color) + lum(look.slots.off.color)) / 2;
}

/** The marsh field as a two-channel texture on the grid's nodes: R how much marsh, G standing water. */
function marshTexture(f: MarshField): DataTexture {
  const data = new Uint8Array(f.cols * f.rows * 4);
  for (let i = 0; i < f.cols * f.rows; i++) {
    data[i * 4] = Math.round(f.weight[i] * 255);
    data[i * 4 + 1] = Math.round(f.pool[i] * 255);
    data[i * 4 + 2] = Math.round(f.grain[i * 2] * 255);
    data[i * 4 + 3] = Math.round(f.grain[i * 2 + 1] * 255);
  }
  const t = new DataTexture(data, f.cols, f.rows, RGBAFormat, UnsignedByteType);
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  t.name = 'ace-marsh';
  return t;
}

/** `built` is the same geometry made elsewhere (the preview worker; see groundData.ts). */
export function makeGroundMeshes(
  world: HoleWorld, material: MeshStandardMaterial, sea: SeaInfo | null, built?: { grid: BufferGeometry; skirt: BufferGeometry },
): { grid: Mesh; skirt: Mesh } {
  const gridGeo = built?.grid ?? buildGridGeometry(world);
  const skirtGeo = built?.skirt ?? buildSkirtGeometry(world, gridGeo, sea);
  const grid = new Mesh(gridGeo, material);
  grid.name = 'ace-ground';
  grid.receiveShadow = true;
  grid.castShadow = true;
  const skirt = new Mesh(skirtGeo, material);
  skirt.name = 'ace-ground-skirt';
  skirt.receiveShadow = true;
  // Far terrain would be drawn once per cascade for shadows nobody sees.
  skirt.castShadow = false;
  return { grid, skirt };
}
