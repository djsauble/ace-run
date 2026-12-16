/**
 * What still water reflects when there is no mirror pass (Low and Medium). A coarse height field
 * over the hole (per cell the canopy's top, the canopy's underside, and the ground), and from it a
 * horizon map around every pond and creek: how high the bank and the tree line stand in each
 * direction. Without it a sky-only pond in a forest reflects a uniform dark band and reads as a
 * flat green patch.
 *
 * Pure data, so it builds and tests in Node; water.ts turns the map into a texture.
 */
import type { HoleWorld, Vec2 } from '../../core/types';

/**
 * Cell size of the field (m): the ground grid's own, so a creek a couple of meters wide keeps its
 * bed below the water instead of blending into its banks.
 */
export const REFLECT_CELL = 1;

/** Height of open ground's underside over the ground (m): above any crown. */
export const OPEN_UNDERSIDE = 60;

export interface ReflectField {
  cols: number;
  rows: number;
  originX: number;
  originZ: number;
  cell: number;
  /**
   * RGBA per cell: canopy top, canopy underside, ground, and the tallest crown's tone 0..1.
   * Without a crown, top = ground and the underside is OPEN_UNDERSIDE above it.
   */
  data: Float32Array;
}

export function reflectField(world: HoleWorld, cell = REFLECT_CELL): ReflectField {
  const g = world.grid;
  const width = (g.cols - 1) * g.cell;
  const depth = (g.rows - 1) * g.cell;
  const cols = Math.max(2, Math.ceil(width / cell) + 1);
  const rows = Math.max(2, Math.ceil(depth / cell) + 1);
  const data = new Float32Array(cols * rows * 4);
  const ground = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const h = gridHeight(world, g.originX + c * cell, g.originZ + r * cell);
      ground[i] = h;
      data[i * 4] = h;
      data[i * 4 + 1] = Infinity;
      data[i * 4 + 2] = h;
    }
  }
  for (const t of world.trees) {
    // Snags are bare trunks: nothing broad enough to show in a rippled reflection.
    if (t.archetype === 'snag') continue;
    const R = Math.max(0.6, t.canopyRadius);
    const bottom = t.y + Math.max(0, Math.min(t.canopyBottom, t.height - 0.3));
    const top = t.y + t.height;
    const c0 = Math.max(0, Math.floor((t.x - R - g.originX) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((t.x + R - g.originX) / cell));
    const r0 = Math.max(0, Math.floor((t.z - R - g.originZ) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((t.z + R - g.originZ) / cell));
    for (let r = r0; r <= r1; r++) {
      const z = g.originZ + r * cell;
      for (let c = c0; c <= c1; c++) {
        const x = g.originX + c * cell;
        // Half a cell of slack so a crown narrower than a cell still lands on its nearest node.
        const d = Math.max(0, Math.hypot(x - t.x, z - t.z) - cell * 0.5) / R;
        if (d >= 1) continue;
        // Conifers taper to a spire; broadleaf crowns are domes.
        const k = t.archetype === 'conifer' ? 1 - d : Math.sqrt(1 - d * d);
        const h = bottom + (top - bottom) * k;
        const i = (r * cols + c) * 4;
        if (h > data[i]) {
          data[i] = h;
          data[i + 3] = tone(t.id);
        }
        if (bottom < data[i + 1]) data[i + 1] = bottom;
      }
    }
  }
  for (let i = 0; i < cols * rows; i++) {
    const o = i * 4;
    // Open ground has its underside high overhead, so between a crown's cell and the open one
    // next to it the crown ends sideways. Were it at the ground, the filtered crown would hang a
    // skirt down to the ground at every edge, and a grazing ray would catch on scraps of them.
    if (data[o + 1] === Infinity) data[o + 1] = ground[i] + OPEN_UNDERSIDE;
    // Shrubs and low crowns stand on the ground: no gap to see through under them.
    data[o + 1] = Math.max(ground[i], data[o + 1]);
  }
  return { cols, rows, originX: g.originX, originZ: g.originZ, cell, data };
}

/** Directions around the compass the horizon map keeps per node. */
export const HORIZON_DIRS = 32;
/** Node spacing of the horizon map (m): fine enough that a creek a few meters wide holds a node. */
export const HORIZON_CELL = 2;
/** How far the horizon looks (m); past the field, the theme's far skyline stands in. */
export const HORIZON_REACH = 220;
/** The nearest the far tree line past the field's edge stands (m). */
const WALL_NEAR = 120;
/** How far past the hole's ground a creek's horizon still reads the banks (m). */
const BANK_BEYOND = 30;
/** Heights more than this over the ground are a crown, not a bank. */
const CROWN_MIN = 1.2;

export interface HorizonMap {
  cols: number;
  rows: number;
  originX: number;
  originZ: number;
  cell: number;
  dirs: number;
  /**
   * Per direction (layer-major: dirs layers of rows x cols, RGBA), as tangents of elevation seen
   * from the water's surface: the bank's skyline, the underside of the first crown seen over it,
   * the skyline of all crowns, then the distance to that first crown (m). Direction k points at
   * angle -PI + 2 PI k / dirs in the xz plane, measured from +x toward +z.
   */
  data: Float32Array;
}

/**
 * What sky-only water (Low, Medium) reflects, precomputed. From nodes on and near every pond and
 * creek, look out along each direction through the reflection field and keep how high the bank,
 * the gap under the nearest crowns, and the whole tree line stand. The shader then needs two
 * reads per pixel instead of marching each reflected ray: cheap enough for Low, and the far
 * forest is in it however far away it stands. The sea is left out; it reflects its own sky.
 *
 * wall is the height (m) of the far skyline past the field's edge, or 0.
 */
export function horizonMap(world: HoleWorld, wall: number, field: ReflectField = reflectField(world)): HorizonMap | null {
  const bodies = world.water.filter((w) => w.kind !== 'sea' && w.polygon.length >= 3);
  if (bodies.length === 0) return null;
  const cell = HORIZON_CELL;
  const pad = cell * 3;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const b of bodies) for (const p of b.polygon) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
  }
  const originX = Math.floor((x0 - pad) / cell) * cell;
  const originZ = Math.floor((z0 - pad) / cell) * cell;
  const cols = Math.ceil((x1 + pad - originX) / cell) + 1;
  const rows = Math.ceil((z1 + pad - originZ) / cell) + 1;
  const n = cols * rows;
  const dirs = HORIZON_DIRS;
  const data = new Float32Array(n * dirs * 4);

  // Nodes on the water, or close enough to it that a narrow creek always holds one, look out from
  // the nearest body's level.
  const level = new Float32Array(n).fill(NaN);
  // Where each node looks out from: a node on the bank looks from just inside the water's edge,
  // or a narrow creek would see only the bank it stands on.
  const fromX = new Float32Array(n);
  const fromZ = new Float32Array(n);
  const creek = new Uint8Array(n);
  const near = cell * 0.75;
  const q = { x: 0, z: 0 };
  for (const b of bodies) {
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const p of b.polygon) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
    const c0 = Math.max(0, Math.floor((bx0 - near - originX) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((bx1 + near - originX) / cell));
    const r0 = Math.max(0, Math.floor((bz0 - near - originZ) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((bz1 + near - originZ) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const x = originX + c * cell;
        const z = originZ + r * cell;
        const inside = insidePolygon(b.polygon, x, z);
        const e = nearestOnEdge(b.polygon, x, z, q);
        if (!inside && e > near) continue;
        const i = r * cols + c;
        // Where reaches meet, the lower one: its surface is the one that runs on.
        if (!Number.isNaN(level[i]) && level[i] <= b.level) continue;
        level[i] = b.level;
        creek[i] = b.kind === 'creek' ? 1 : 0;
        const k = inside || e < 1e-6 ? 0 : 1 + 0.3 / e;
        fromX[i] = x + (q.x - x) * k;
        fromZ[i] = z + (q.z - z) * k;
      }
    }
  }

  const sample = fieldSampler(field);
  // Past the field: the channel's own banks at the field's spacing, the land farther off coarser.
  const bx0 = originX - BANK_BEYOND, bz0 = originZ - BANK_BEYOND;
  const bx1 = originX + cols * cell + BANK_BEYOND, bz1 = originZ + rows * cell + BANK_BEYOND;
  const beyondNear = groundBeyond(world, field.cell, bx0, bz0, bx1, bz1);
  const beyondFar = groundBeyond(world, 4, bx0, bz0, bx1, bz1);
  const dx = new Float32Array(dirs);
  const dz = new Float32Array(dirs);
  for (let k = 0; k < dirs; k++) {
    const a = -Math.PI + (2 * Math.PI * k) / dirs;
    dx[k] = Math.cos(a);
    dz[k] = Math.sin(a);
  }
  const fx0 = field.originX;
  const fz0 = field.originZ;
  const fx1 = field.originX + (field.cols - 1) * field.cell;
  const fz1 = field.originZ + (field.rows - 1) * field.cell;
  const out = { top: 0, under: 0, ground: 0 };
  const done = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const y0 = level[i];
    if (Number.isNaN(y0)) continue;
    done[i] = 1;
    const px = fromX[i];
    const pz = fromZ[i];
    for (let k = 0; k < dirs; k++) {
      let bank = 0;
      let top = 0;
      let under = -1;
      let first = HORIZON_REACH;
      let lastGround = y0;
      let d = 1.5;
      let left = false;
      while (d <= HORIZON_REACH) {
        const x = px + dx[k] * d;
        const z = pz + dz[k] * d;
        if (x < fx0 || x > fx1 || z < fz0 || z > fz1) {
          left = true;
          break;
        }
        sample(x, z, out);
        lastGround = out.ground;
        bank = Math.max(bank, (out.ground - y0) / d);
        const t = (out.top - y0) / d;
        // The first crown that stands clear over the bank: under it is the forest floor.
        if (under < 0 && out.top - out.ground > CROWN_MIN && t > bank) {
          under = Math.max(bank, (out.under - y0) / d);
          first = d;
        }
        top = Math.max(top, t);
        d += Math.max(1, d * 0.07);
      }
      if (left && wall > 0) {
        // Past the hole: a distant tree line whose crowns start a third of the way up. Distant even
        // where water runs out to the field's edge: no crown stands over it there.
        const dw = Math.max(d, WALL_NEAR);
        // It stands on land: where the water itself runs out to the field's edge, the last ground read
        // is its bed, and the tree line sank by the water's depth.
        const foot = Math.max(lastGround, y0);
        const t = (foot + wall - y0) / dw;
        if (under < 0 && t > bank) {
          under = Math.max(bank, (foot + wall * 0.35 - y0) / dw);
          first = dw;
        }
        top = Math.max(top, t);
      }
      if (left && creek[i]) {
        // Creeks run on past the hole's ground. No tree stands there, but the banks do, and at a
        // grazing look a narrow channel reflects mostly its own far bank: keep reading the ground
        // near by (land farther off would take the bank's dark tone, not its haze). Ponds lie well
        // inside the hole; theirs stays the far skyline.
        const reach = Math.min(HORIZON_REACH, Math.max(d, BANK_BEYOND));
        for (let e = d; e <= reach; e += Math.max(1, e * 0.07)) {
          const g = (e < 16 ? beyondNear : beyondFar)(px + dx[k] * e, pz + dz[k] * e);
          bank = Math.max(bank, (g - y0) / e);
        }
      }
      top = Math.max(top, bank);
      if (under < 0) under = top;
      const o = (k * n + i) * 4;
      data[o] = bank;
      // A bank that rises past the first crown farther on hides the gap under it.
      data[o + 1] = Math.min(Math.max(under, bank), top);
      data[o + 2] = top;
      data[o + 3] = first;
    }
  }

  // Grow the nodes out a few rings, so filtering at a shore or along a creek's edge reads its
  // neighbors' horizon instead of zeros.
  const acc = new Float32Array(dirs * 4);
  for (let ring = 0; ring < 3; ring++) {
    const add: number[] = [];
    for (let i = 0; i < n; i++) {
      if (done[i]) continue;
      const c = i % cols;
      const r = Math.floor(i / cols);
      let m = 0;
      acc.fill(0);
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
        const cc = c + u;
        const rr = r + v;
        if ((u === 0 && v === 0) || cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
        const j = rr * cols + cc;
        if (!done[j]) continue;
        m++;
        for (let k = 0; k < dirs; k++) for (let ch = 0; ch < 4; ch++) acc[k * 4 + ch] += data[(k * n + j) * 4 + ch];
      }
      if (m === 0) continue;
      for (let k = 0; k < dirs; k++) for (let ch = 0; ch < 4; ch++) data[(k * n + i) * 4 + ch] = acc[k * 4 + ch] / m;
      add.push(i);
    }
    for (const i of add) done[i] = 1;
  }
  return { cols, rows, originX, originZ, cell, dirs, data };
}

/**
 * Nearest-node reads of the world's own height past the field. Filled as rays reach each node:
 * the world's height function is far too slow to call per step.
 */
function groundBeyond(world: HoleWorld, cell: number, x0: number, z0: number, x1: number, z1: number): (x: number, z: number) => number {
  const inv = 1 / cell;
  const ox = Math.floor(x0 * inv) * cell;
  const oz = Math.floor(z0 * inv) * cell;
  const cols = Math.ceil((x1 - ox) * inv) + 1;
  const rows = Math.ceil((z1 - oz) * inv) + 1;
  const h = new Float32Array(cols * rows).fill(NaN);
  return (x, z) => {
    const c = Math.min(cols - 1, Math.max(0, Math.round((x - ox) * inv)));
    const r = Math.min(rows - 1, Math.max(0, Math.round((z - oz) * inv)));
    const i = r * cols + c;
    if (Number.isNaN(h[i])) h[i] = world.heightAt(ox + c * cell, oz + r * cell);
    return h[i];
  };
}

/** Nearest-node reads of the field: far steps are meters long, so filtering buys nothing. */
function fieldSampler(f: ReflectField): (x: number, z: number, out: { top: number; under: number; ground: number }) => void {
  const inv = 1 / f.cell;
  return (x, z, out) => {
    const c = Math.min(f.cols - 1, Math.max(0, Math.round((x - f.originX) * inv)));
    const r = Math.min(f.rows - 1, Math.max(0, Math.round((z - f.originZ) * inv)));
    const o = (r * f.cols + c) * 4;
    out.top = f.data[o];
    out.under = f.data[o + 1];
    out.ground = f.data[o + 2];
  };
}

function insidePolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Distance to the polygon's outline; the nearest point on it goes in out. */
function nearestOnEdge(poly: Vec2[], x: number, z: number, out: { x: number; z: number }): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const L = ex * ex + ez * ez;
    const t = L > 0 ? Math.min(1, Math.max(0, ((x - a.x) * ex + (z - a.z) * ez) / L)) : 0;
    const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
    if (d < best) {
      best = d;
      out.x = a.x + ex * t;
      out.z = a.z + ez * t;
    }
  }
  return best;
}

/** A stable 0..1 per tree, so each crown keeps its own shade. */
function tone(id: number): number {
  const x = Math.sin(id * 12.9898 + 4.1) * 43758.5453;
  return x - Math.floor(x);
}

/** Bilinear grid height, clamped to the grid. */
function gridHeight(world: HoleWorld, x: number, z: number): number {
  const g = world.grid;
  const fx = Math.min(g.cols - 1, Math.max(0, (x - g.originX) / g.cell));
  const fz = Math.min(g.rows - 1, Math.max(0, (z - g.originZ) / g.cell));
  const c = Math.min(g.cols - 2, Math.floor(fx));
  const r = Math.min(g.rows - 2, Math.floor(fz));
  const u = fx - c;
  const v = fz - r;
  const i = r * g.cols + c;
  const H = g.heights;
  return (H[i] * (1 - u) + H[i + 1] * u) * (1 - v) + (H[i + g.cols] * (1 - u) + H[i + g.cols + 1] * u) * v;
}

/** Samples around the compass in the azimuth noise. */
export const AZIMUTH_SAMPLES = 2048;

/**
 * What a reflected tree line varies by around the compass, precomputed so the water shader reads
 * it once instead of evaluating noise per pixel: RGBA per sample, 0..1, wrapping around. R lifts
 * and drops the crowns' top, G shades the crowns, B and A are near and far trunks (coverage).
 */
export function azimuthNoise(seed = 7): Uint8Array {
  const n = AZIMUTH_SAMPLES;
  const out = new Uint8Array(n * 4);
  const layer = (cells: number, salt: number) => {
    const v = new Float32Array(cells);
    for (let i = 0; i < cells; i++) {
      const x = Math.sin((i + 1) * 12.9898 + salt * 78.233 + seed) * 43758.5453;
      v[i] = x - Math.floor(x);
    }
    return (t: number) => {
      const f = t * cells;
      const i = Math.floor(f);
      const u = f - i;
      const w = u * u * (3 - 2 * u);
      return v[i % cells] * (1 - w) + v[(i + 1) % cells] * w;
    };
  };
  const bumpA = layer(50, 1), bumpB = layer(138, 2), leafA = layer(38, 3), leafB = layer(226, 4);
  const nearT = layer(226, 5), farT = layer(578, 6);
  const step = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < n; i++) {
    const t = i / n;
    out[i * 4] = Math.round(255 * (bumpA(t) * 0.7 + bumpB(t) * 0.3));
    out[i * 4 + 1] = Math.round(255 * (leafA(t) * 0.6 + leafB(t) * 0.4));
    out[i * 4 + 2] = Math.round(255 * step(0.62, 0.7, nearT(t)));
    out[i * 4 + 3] = Math.round(255 * 0.65 * step(0.6, 0.67, farT(t)));
  }
  return out;
}
