/**
 * Per-node data the ground, grass, and water shaders read, built once per hole on the CPU:
 *
 *   splatA  R fairway edge, G rough edge (signed distances, 16 steps per meter around 128),
 *           B canopy shade 0..1, A wetness 0..1 (1 in water, fading over 3 m of bank)
 *   splatB  R sand, G rock, B dirt (one-hot by node, so bilinear filtering gives a soft edge),
 *           A conifer litter 0..1
 *   splatC  R local relief (height above the mean within 4 m, 100 steps per meter around 128),
 *           G broad relief (within 12 m, 20 steps per meter around 128): crests and hollows,
 *           B shore 0..1: inside a pond or creek outline (never the sea), fading over the
 *           theme's shore reach up the bank,
 *           A paving edge (signed distance, 32 steps per meter around 128, negative on the paving;
 *           255 on a hole with no paving)
 *   height  R32F ground height per node, for exact triangle heights on the GPU
 *   wall    RGBA32F, only on a hole with walls, read unfiltered: the nearest wall footprint
 *           (padded) to each node, in its own frame at the node: R along the run from its middle,
 *           G across it, B the run's heading, A the half length and half thickness packed
 *           (wallHalfSizes), negative for stone. The shader evaluates the footprints of the four
 *           nodes around a pixel exactly and keeps the nearest, so edges are true to the
 *           centimeter and two runs meeting at a corner each keep their own.
 *
 * Signed distances keep the mown edge sub-meter smooth; the one-hot channels get their ragged,
 * grown edge from noise and texture height in the shader. Paving and the ground under walls have
 * ruler edges, so they come from the paving's own distance and the wall boxes, never from the
 * raster's whole nodes.
 */
import { ClampToEdgeWrapping, DataTexture, FloatType, LinearFilter, NearestFilter, RedFormat, RGBAFormat, UnsignedByteType } from 'three';
import { SURFACE_TYPES } from '../../core/constants';
import type { HoleWorld, SurfaceType, WallBox } from '../../core/types';
import { THEMES, worldInternals } from '../../course';
import { WALL_GROUND_PAD_M, wallBoxDistance, wallOwnsGround, wallSurface } from '../../course/walls';
import { THEME_GROUND } from './layers';

export interface SplatData {
  cols: number;
  rows: number;
  originX: number;
  originZ: number;
  cell: number;
  splatA: DataTexture;
  splatB: DataTexture;
  splatC: DataTexture;
  height: DataTexture;
  /** The ground under walls (see the header), or null on a hole without walls. */
  wall: DataTexture | null;
  /** The hole has paving or wall ground: the shader adds its path slot. */
  paving: boolean;
  /** Median ground height, for the fog base. */
  baseHeight: number;
  dispose(): void;
}

const code = (s: SurfaceType) => SURFACE_TYPES.indexOf(s);
const SDF_SCALE = 16;
/** Paving edge steps per meter in splatC.a. */
export const PAVE_SCALE = 32;
/** The raster paints wall ground this far from a footprint (world.ts) so a railing leaves a line. */
const RASTER_WALL_REACH = WALL_GROUND_PAD_M + 0.6;
/** Nodes this close to a wall footprint carry its frame in the wall texture (m). */
export const WALL_FIELD_REACH = 2.5;
/** What a node with no wall near stores: far across any footprint. */
const WALL_FAR = [0, 64, 0, 1] as const;
/**
 * Packed half sizes: whole centimeters of half length times this, plus the half thickness in steps
 * of WALL_THICK_STEP. Room for 4 m of half thickness, so the broadest footing (a chimney's, 1.5 m
 * plus the pad) is drawn true; a millimeter scale topped out near a meter.
 */
export const WALL_PACK = 2048;
/** Half thickness quantum in the packing (m). */
export const WALL_THICK_STEP = 0.002;
/** Longest half run the packing keeps exact in a float, 2^24 (m); longer runs are drawn in pieces. */
const WALL_MAX_HALF = 80;

export function buildSplat(world: HoleWorld): SplatData {
  const g = world.grid;
  const { cols, rows } = g;
  const N = cols * rows;
  const theme = THEMES[world.theme];
  const internals = worldInternals(world);
  const C = {
    fairway: code('fairway'), green: code('green'), tee: code('tee'), rough: code('rough'), water: code('water'),
    sand: code('sand'), rock: code('rock'), dirt: code('dirt'), path: code('path'), off: code(theme.offFairway),
    bank: code(theme.bank),
  };

  // What lies under water, tee pads, and the green.
  const base = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const s = g.surface[i];
    if (s === C.water || s === C.tee || s === C.green) base[i] = internals ? internals.under[i] : s === C.water ? C.bank : C.fairway;
    else base[i] = s;
  }
  const rects = wallGroundRects(world.walls);
  if (rects.length) unpaintWallBand(world, base, rects, internals?.pavingMargin ?? null, C.path);
  const pave = internals?.pavingMargin ?? null;

  let fm: Float32Array;
  let rm: Float32Array;
  if (internals) {
    fm = Float32Array.from(internals.fairwayMargin);
    rm = Float32Array.from(internals.roughMargin);
  } else {
    fm = signedDistance(cols, rows, (i) => base[i] === C.fairway);
    rm = signedDistance(cols, rows, (i) => base[i] === C.fairway || base[i] === C.rough);
  }
  // The codes win where noise put a node on the other side of its own edge (clearings, patches);
  // a node on its edge moves one encoding step inside, so it never decodes as exactly zero.
  const step = 1 / SDF_SCALE;
  for (let i = 0; i < N; i++) {
    const s = base[i];
    if (s === C.fairway) {
      fm[i] = fm[i] > 0 ? -0.5 : Math.min(fm[i], -step);
      rm[i] = rm[i] > 0 ? -0.5 : Math.min(rm[i], -step);
    } else if (s === C.rough) {
      fm[i] = fm[i] <= 0 ? 0.5 : Math.max(fm[i], step);
      rm[i] = rm[i] > 0 ? -0.5 : Math.min(rm[i], -step);
    } else if (s === C.off) {
      fm[i] = fm[i] <= 0 ? 0.5 : Math.max(fm[i], step);
      rm[i] = rm[i] <= 0 ? 0.5 : Math.max(rm[i], step);
    }
  }

  // Wetness from the distance to the nearest water node.
  const wetDist = chamfer(cols, rows, (i) => g.surface[i] === C.water);

  const shade = new Float32Array(N);
  const litter = new Float32Array(N);
  for (const t of world.trees) {
    let R: number;
    let k: number;
    if (t.archetype === 'snag') { R = Math.max(0.8, t.trunkRadius * 4); k = 0.15; }
    else if (t.archetype === 'shrub') { R = t.canopyRadius * 1.05; k = 0.35; }
    else if (t.archetype === 'conifer') { R = t.canopyRadius * 1.2; k = 0.8; }
    else { R = t.canopyRadius * 1.15; k = 0.65; }
    const litterR = t.archetype === 'conifer' ? t.canopyRadius * 1.35 : t.archetype === 'broadleaf' ? t.canopyRadius * 0.9 : 0;
    const reach = Math.max(R, litterR);
    const c0 = Math.max(0, Math.floor((t.x - reach - g.originX) / g.cell));
    const c1 = Math.min(cols - 1, Math.ceil((t.x + reach - g.originX) / g.cell));
    const r0 = Math.max(0, Math.floor((t.z - reach - g.originZ) / g.cell));
    const r1 = Math.min(rows - 1, Math.ceil((t.z + reach - g.originZ) / g.cell));
    for (let r = r0; r <= r1; r++) {
      const z = g.originZ + r * g.cell;
      for (let c = c0; c <= c1; c++) {
        const x = g.originX + c * g.cell;
        const d = Math.hypot(x - t.x, z - t.z);
        const i = r * cols + c;
        if (d < R) {
          const f = smooth(1, 0.35, d / R) * k;
          shade[i] = 1 - (1 - shade[i]) * (1 - f);
        }
        if (d < litterR) litter[i] = Math.max(litter[i], smooth(1, 0.5, d / litterR));
      }
    }
  }

  const A = new Uint8Array(N * 4);
  const B = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    A[o] = enc(fm[i]);
    A[o + 1] = enc(rm[i]);
    A[o + 2] = Math.round(Math.min(1, shade[i]) * 255);
    A[o + 3] = Math.round((1 - smooth(0, 3, wetDist[i])) * 255);
    const s = base[i];
    B[o] = s === C.sand ? 255 : 0;
    B[o + 1] = s === C.rock ? 255 : 0;
    // Paving draws from its own edge (splatC.a) where the world has one.
    B[o + 2] = (s === C.dirt || (s === C.path && !pave)) && s !== C.off ? 255 : 0;
    B[o + 3] = Math.round(litter[i] * 255);
  }

  const tex = (data: Uint8Array) => {
    const t = new DataTexture(data, cols, rows, RGBAFormat, UnsignedByteType);
    t.minFilter = LinearFilter;
    t.magFilter = LinearFilter;
    t.wrapS = ClampToEdgeWrapping;
    t.wrapT = ClampToEdgeWrapping;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  const splatA = tex(A);
  splatA.name = 'ace-splat-a';
  const splatB = tex(B);
  splatB.name = 'ace-splat-b';
  const shoreDist = chamfer(cols, rows, shoreMask(world));
  const shoreReach = THEME_GROUND[world.theme].shore.reach;
  const near = boxMean(g.heights, cols, rows, 4);
  const broad = boxMean(g.heights, cols, rows, 12);
  const rel = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    rel[o] = Math.max(0, Math.min(255, Math.round(128 + (g.heights[i] - near[i]) * 100)));
    rel[o + 1] = Math.max(0, Math.min(255, Math.round(128 + (g.heights[i] - broad[i]) * 20)));
    rel[o + 2] = Math.round((1 - smooth(0, shoreReach, shoreDist[i])) * 255);
    rel[o + 3] = pave ? Math.max(0, Math.min(255, Math.round(128 + pave[i] * PAVE_SCALE))) : 255;
  }
  const splatC = tex(rel);
  splatC.name = 'ace-splat-c';
  const height = new DataTexture(g.heights, cols, rows, RedFormat, FloatType);
  height.minFilter = NearestFilter;
  height.magFilter = NearestFilter;
  height.generateMipmaps = false;
  height.needsUpdate = true;
  height.name = 'ace-ground-height';
  const wall = rects.length ? wallTexture(world, rects) : null;

  const sorted = Float32Array.from(g.heights).sort();
  return {
    cols, rows, originX: g.originX, originZ: g.originZ, cell: g.cell,
    splatA, splatB, splatC, height, wall,
    paving: pave !== null || wall !== null,
    baseHeight: sorted[Math.floor(sorted.length / 2)] ?? 0,
    dispose() {
      splatA.dispose();
      splatB.dispose();
      splatC.dispose();
      height.dispose();
      wall?.dispose();
    },
  };
}

/** A wall's footprint on the ground: one or more boxes in a straight run, merged. */
export interface WallRect {
  x: number;
  z: number;
  heading: number;
  halfLength: number;
  halfThickness: number;
  stone: boolean;
}

/**
 * The footprints wall ground is drawn under: boxes that stand on the ground (not lintels), with
 * straight runs of one wall merged so no seam shows where one box meets the next.
 */
export function wallGroundRects(walls: WallBox[]): WallRect[] {
  const out: WallRect[] = [];
  const boxes = walls.filter((b) => b.bottom <= 0 && b.top > 0 && wallOwnsGround(b.kind)).sort((a, b) => a.wall - b.wall || a.id - b.id);
  let run: { b: WallBox; a0: number; a1: number } | null = null;
  const flush = () => {
    if (!run) return;
    const { b, a0, a1 } = run;
    const sx = Math.sin(b.heading);
    const sz = -Math.cos(b.heading);
    const mid = (a0 + a1) / 2;
    out.push({ x: b.x + sx * mid, z: b.z + sz * mid, heading: b.heading, halfLength: (a1 - a0) / 2, halfThickness: b.halfThickness, stone: wallSurface(b.kind) === 'rock' });
    run = null;
  };
  for (const b of boxes) {
    if (run) {
      const r = run.b;
      const sx = Math.sin(r.heading);
      const sz = -Math.cos(r.heading);
      // Where this box lies along the run's own line, and how far off it.
      const along = (b.x - r.x) * sx + (b.z - r.z) * sz;
      const off = Math.abs(-(b.x - r.x) * sz + (b.z - r.z) * sx);
      const turn = Math.abs(Math.atan2(Math.sin(b.heading - r.heading), Math.cos(b.heading - r.heading)));
      const same = b.wall === r.wall && b.kind === r.kind && Math.abs(b.halfThickness - r.halfThickness) < 1e-4 && turn < 1e-3 && off < 0.01;
      if (same && Math.abs(along - b.halfLength - run.a1) < 0.02) {
        run.a1 = along + b.halfLength;
        continue;
      }
      flush();
    }
    run = { b, a0: -b.halfLength, a1: b.halfLength };
  }
  flush();
  return out;
}

/**
 * The raster paints whole nodes out to 0.75 m from a wall so a thin railing leaves an unbroken
 * line; drawn as is that is a band of paving nearly 2 m wide. Those nodes get back the ground
 * beside them, and the wall texture draws the footprint itself.
 */
function unpaintWallBand(world: HoleWorld, base: Uint8Array, rects: WallRect[], pave: Float32Array | null, pathCode: number): void {
  const g = world.grid;
  const { cols, rows, cell } = g;
  const band = new Uint8Array(cols * rows);
  const wallCodes = new Set(rects.map((r) => code(r.stone ? 'rock' : 'path')));
  for (const rc of rects) {
    const reach = rc.halfLength + RASTER_WALL_REACH + 1;
    const c0 = Math.max(0, Math.floor((rc.x - reach - g.originX) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((rc.x + reach - g.originX) / cell));
    const r0 = Math.max(0, Math.floor((rc.z - reach - g.originZ) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((rc.z + reach - g.originZ) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * cols + c;
        if (!wallCodes.has(base[i])) continue;
        if (wallBoxDistance(rc, g.originX + c * cell, g.originZ + r * cell) <= RASTER_WALL_REACH + 1e-3) band[i] = 1;
      }
    }
  }
  // Nearest node outside the band, ring by ring.
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!band[i]) continue;
      if (pave && pave[i] <= 0) {
        base[i] = pathCode;
        continue;
      }
      let best = -1;
      let bestD = Infinity;
      for (let k = 1; k <= 3 && best < 0; k++) {
        for (let v = -k; v <= k; v++) {
          for (let u = -k; u <= k; u++) {
            if (Math.max(Math.abs(u), Math.abs(v)) !== k) continue;
            const cc = c + u;
            const rr = r + v;
            if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
            const j = rr * cols + cc;
            if (band[j]) continue;
            const d = u * u + v * v;
            if (d < bestD) { bestD = d; best = j; }
          }
        }
      }
      if (best >= 0) base[i] = base[best];
    }
  }
}

/** A footprint's padded half length and half thickness in the wall texture's alpha (see the header). */
export function wallHalfSizes(a: number): { halfLength: number; halfThickness: number; stone: boolean } {
  const q = Math.abs(a);
  return { halfLength: Math.floor(q / WALL_PACK) / 100, halfThickness: (q % WALL_PACK) * WALL_THICK_STEP, stone: a < 0 };
}

/** Runs too long for the packing, cut into overlapping pieces whose union is the run. */
function wallPieces(rects: WallRect[]): WallRect[] {
  const out: WallRect[] = [];
  for (const rc of rects) {
    const n = Math.ceil(rc.halfLength / WALL_MAX_HALF);
    if (n <= 1) { out.push(rc); continue; }
    const sx = Math.sin(rc.heading);
    const sz = -Math.cos(rc.heading);
    const step = (2 * rc.halfLength) / n;
    for (let k = 0; k < n; k++) {
      const mid = -rc.halfLength + step * (k + 0.5);
      out.push({ ...rc, x: rc.x + sx * mid, z: rc.z + sz * mid, halfLength: step / 2 + 1 });
    }
  }
  return out;
}

/** The wall texture: each node near a footprint holds that footprint's frame (see the header). */
function wallTexture(world: HoleWorld, allRects: WallRect[]): DataTexture {
  const g = world.grid;
  const { cols, rows, cell } = g;
  const N = cols * rows;
  const best = new Float32Array(N).fill(Infinity);
  const v = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) v.set(WALL_FAR, i * 4);
  const pad = WALL_GROUND_PAD_M;
  for (const rc of wallPieces(allRects)) {
    const packed = (Math.round((rc.halfLength + pad) * 100) * WALL_PACK + Math.min(WALL_PACK - 1, Math.round((rc.halfThickness + pad) / WALL_THICK_STEP))) * (rc.stone ? -1 : 1);
    const reach = rc.halfLength + rc.halfThickness + WALL_FIELD_REACH;
    const sx = Math.sin(rc.heading);
    const sz = -Math.cos(rc.heading);
    const c0 = Math.max(0, Math.floor((rc.x - reach - g.originX) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((rc.x + reach - g.originX) / cell));
    const r0 = Math.max(0, Math.floor((rc.z - reach - g.originZ) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((rc.z + reach - g.originZ) / cell));
    for (let r = r0; r <= r1; r++) {
      const z = g.originZ + r * cell;
      for (let c = c0; c <= c1; c++) {
        const x = g.originX + c * cell;
        const d = wallBoxDistance(rc, x, z);
        const i = r * cols + c;
        if (d > WALL_FIELD_REACH || d >= best[i]) continue;
        best[i] = d;
        const dx = x - rc.x;
        const dz = z - rc.z;
        const o = i * 4;
        v[o] = dx * sx + dz * sz;
        v[o + 1] = -dx * sz + dz * sx;
        v[o + 2] = rc.heading;
        v[o + 3] = packed;
      }
    }
  }
  const t = new DataTexture(v, cols, rows, RGBAFormat, FloatType);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  t.name = 'ace-wall-ground';
  return t;
}

/** Signed distance (m) to a wall rect's padded footprint, as the shader reads it; negative inside. */
export function wallGroundDistance(rc: WallRect, x: number, z: number): number {
  const sx = Math.sin(rc.heading);
  const sz = -Math.cos(rc.heading);
  const dx = x - rc.x;
  const dz = z - rc.z;
  const qa = Math.abs(dx * sx + dz * sz) - rc.halfLength - WALL_GROUND_PAD_M;
  const qc = Math.abs(-dx * sz + dz * sx) - rc.halfThickness - WALL_GROUND_PAD_M;
  const out = Math.hypot(Math.max(qa, 0), Math.max(qc, 0));
  return out > 0 ? out : Math.max(qa, qc);
}

/**
 * Nodes inside a pond or creek outline as drawn. The outline, not the surface code, because the
 * drawn water reaches past the wet rule's edge; the sea is left out, its shore is a beach.
 */
function shoreMask(world: HoleWorld): (i: number) => boolean {
  const g = world.grid;
  const mask = new Uint8Array(g.cols * g.rows);
  for (const body of world.water) {
    if (body.kind === 'sea' || body.polygon.length < 3) continue;
    const P = body.polygon;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of P) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const c0 = Math.max(0, Math.ceil((minX - g.originX) / g.cell));
    const c1 = Math.min(g.cols - 1, Math.floor((maxX - g.originX) / g.cell));
    const r0 = Math.max(0, Math.ceil((minZ - g.originZ) / g.cell));
    const r1 = Math.min(g.rows - 1, Math.floor((maxZ - g.originZ) / g.cell));
    for (let r = r0; r <= r1; r++) {
      const z = g.originZ + r * g.cell;
      for (let c = c0; c <= c1; c++) {
        const x = g.originX + c * g.cell;
        let inside = false;
        for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
          const a = P[i];
          const b = P[j];
          if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
        }
        if (inside) mask[r * g.cols + c] = 1;
      }
    }
  }
  return (i) => mask[i] === 1;
}

/** Mean of each node's (2r + 1)² neighborhood, clamped at the edges, from a summed-area table. */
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
      const sum = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
      out[y * cols + x] = sum / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

function enc(d: number): number {
  return Math.max(0, Math.min(255, Math.round(128 + d * SDF_SCALE)));
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Two-pass chamfer distance (m) to the nearest node where `inside` holds. */
function chamfer(cols: number, rows: number, inside: (i: number) => boolean): Float32Array {
  const d = new Float32Array(cols * rows);
  const BIG = 1e6;
  for (let i = 0; i < d.length; i++) d[i] = inside(i) ? 0 : BIG;
  const D = Math.SQRT2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let v = d[i];
      if (c > 0) v = Math.min(v, d[i - 1] + 1);
      if (r > 0) {
        v = Math.min(v, d[i - cols] + 1);
        if (c > 0) v = Math.min(v, d[i - cols - 1] + D);
        if (c < cols - 1) v = Math.min(v, d[i - cols + 1] + D);
      }
      d[i] = v;
    }
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = cols - 1; c >= 0; c--) {
      const i = r * cols + c;
      let v = d[i];
      if (c < cols - 1) v = Math.min(v, d[i + 1] + 1);
      if (r < rows - 1) {
        v = Math.min(v, d[i + cols] + 1);
        if (c < cols - 1) v = Math.min(v, d[i + cols + 1] + D);
        if (c > 0) v = Math.min(v, d[i + cols - 1] + D);
      }
      d[i] = v;
    }
  }
  return d;
}

/** Signed distance (negative inside) from node membership, for worlds without build internals. */
function signedDistance(cols: number, rows: number, inside: (i: number) => boolean): Float32Array {
  const out = chamfer(cols, rows, (i) => !inside(i));
  const outside = chamfer(cols, rows, inside);
  const s = new Float32Array(cols * rows);
  for (let i = 0; i < s.length; i++) s[i] = inside(i) ? 0.5 - out[i] : outside[i] - 0.5;
  return s;
}

/**
 * Ground height on the rendered mesh: the grid's own triangles (diagonal from (c+1, r) to
 * (c, r+1)), so lines and grass sit exactly on what is drawn. Outside the grid, heightAt.
 */
export function meshHeightAt(world: HoleWorld, x: number, z: number): number {
  const g = world.grid;
  const fx = (x - g.originX) / g.cell;
  const fz = (z - g.originZ) / g.cell;
  if (fx < 0 || fz < 0 || fx > g.cols - 1 || fz > g.rows - 1) return world.heightAt(x, z);
  const c = Math.min(g.cols - 2, Math.floor(fx));
  const r = Math.min(g.rows - 2, Math.floor(fz));
  const u = fx - c;
  const v = fz - r;
  const i = r * g.cols + c;
  const ha = g.heights[i];
  const hb = g.heights[i + 1];
  const hc = g.heights[i + g.cols];
  const hd = g.heights[i + g.cols + 1];
  if (u + v <= 1) return ha + (hb - ha) * u + (hc - ha) * v;
  return hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
}
