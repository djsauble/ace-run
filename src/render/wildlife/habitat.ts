/**
 * Where animals may be on one hole, worked out once from its HoleWorld: a 2 m raster of ground
 * flags (surface, water, sea, shore, near the fairway, and the places nobody stands: tee pads,
 * the green, the fairway in front of the tee), climbable trunks, perches, warm rocks, cover, and
 * the coastline. Queries during play read these tables and allocate nothing.
 */
import type { HoleWorld, RockInstance, SurfaceType, TreeInstance, Vec2 } from '../../core/types';
import { trunkRadiusAt } from '../../physics/colliders';
import { meshHeightAt } from '../terrain/splat';
import { seaOutline } from '../terrain/water';

export const F_DRY = 1;
/** Ground an animal may stand on: not a tee, the green, or the fairway in front of the tee. */
export const F_OPEN = 2;
export const F_FAIR = 4;
export const F_ROUGH = 8;
export const F_DEEP = 16;
export const F_FOREST = 32;
export const F_SAND = 64;
export const F_DIRT = 128;
export const F_ROCK = 256;
export const F_WATER = 512;
export const F_SEA = 1024;
/** Within sight of the fairway: where an animal is worth drawing at all. */
export const F_NEAR = 2048;
/** Dry ground a few meters from the sea. */
export const F_SHORE = 4096;
/** Sand at the sea's edge. */
export const F_WET = 8192;

const CELL = 2;
/** A crown whose base is under this (m) is brush to a deer, measured at its body's height (m). */
const LOW_CROWN = 1.2;
const BODY_Y = 1.0;

export interface Perch {
  x: number;
  y: number;
  z: number;
  tree: TreeInstance;
  /** Height above the tree's base, for wind sway. */
  h: number;
  /** Top of a snag or a conifer's leader, the outside of a crown, or the top of a shrub. */
  kind: 'top' | 'crown' | 'shrub';
}

export interface Coast {
  /** Unit vector along the shore, and the unit normal pointing out to sea. */
  ax: number;
  az: number;
  nx: number;
  nz: number;
  /** A point on the shoreline near the hole's middle. */
  cx: number;
  cz: number;
  /** Shore extent along `a` from the center point, both ways (m). */
  half: number;
  level: number;
  /**
   * Where the water's edge really is: its offset along `n` from the fitted line, sampled every
   * SHORE_STEP m along `a` from `s0`. Beyond the samples the end values hold.
   */
  edge: Float32Array;
  /** At each station, how far past the edge the water is surely open sea (bars and spits jut out). */
  clear: Float32Array;
  /** At each station, the highest ground above sea level in the band a line flies, for past the hole. */
  top: Float32Array;
  s0: number;
  /** The stretch along `a` where open sea was found off the beach: a line turns inside it. */
  sMin: number;
  sMax: number;
  /** The stretch of shore nearest the play (the landing ground and the green), as a distance along `a`. */
  play: number;
}

const SHORE_STEP = 8;

export class Habitat {
  readonly world: HoleWorld;
  readonly cols: number;
  readonly rows: number;
  readonly x0: number;
  readonly z0: number;
  readonly flags: Uint16Array;
  readonly climbs: TreeInstance[] = [];
  readonly perches: Perch[] = [];
  readonly rocks: RockInstance[] = [];
  readonly cover: TreeInstance[] = [];
  readonly coast: Coast | null;
  /** The sea as the terrain draws it past the hole's bounds (pushed out to the horizon), for tests out there. */
  private readonly farSea: Vec2[] | null;
  private readonly farBox: [number, number, number, number];
  /** Canopy shade 0..1 on the 2 m raster, as the ground shader darkens the floor under crowns. */
  readonly shade: Float32Array;
  /** Fairway direction from the tee, for keeping the line in front of a tee clear. */
  private readonly near: TreeInstance[] = [];
  private readonly rocksNear: RockInstance[] = [];

  constructor(world: HoleWorld) {
    this.world = world;
    const b = world.bounds;
    this.x0 = b.minX;
    this.z0 = b.minZ;
    this.cols = Math.max(1, Math.ceil((b.maxX - b.minX) / CELL));
    this.rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / CELL));
    this.flags = new Uint16Array(this.cols * this.rows);
    const band = world.theme === 'forest' ? 18 : world.theme === 'links' ? 40 : 32;
    const seas = world.water.filter((w) => w.kind === 'sea');
    const seaBoxes = seas.map((w) => box(w.polygon));
    const surfBit: Partial<Record<SurfaceType, number>> = {
      fairway: F_FAIR, green: F_FAIR, rough: F_ROUGH, deepRough: F_DEEP, forestFloor: F_FOREST,
      sand: F_SAND, dirt: F_DIRT, rock: F_ROCK, path: F_DIRT,
    };
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const x = this.x0 + (c + 0.5) * CELL;
        const z = this.z0 + (r + 0.5) * CELL;
        const s = world.surfaceAt(x, z);
        let f = 0;
        const wl = world.waterLevelAt(x, z);
        const wet = s === 'water' || (wl > -Infinity && wl > world.heightAt(x, z) + 0.05);
        if (wet) {
          f |= F_WATER;
          for (let i = 0; i < seas.length; i++) {
            const bb = seaBoxes[i];
            if (x >= bb[0] && x <= bb[2] && z >= bb[1] && z <= bb[3] && inside(seas[i].polygon, x, z)) {
              f |= F_SEA;
              break;
            }
          }
        } else {
          f |= F_DRY | (surfBit[s] ?? 0);
          if (this.standable(x, z, s)) f |= F_OPEN;
        }
        const pi = world.pathInfo(x, z);
        if (Math.abs(pi.offset) - pi.halfWidth < band) f |= F_NEAR;
        this.flags[r * this.cols + c] = f;
      }
    }
    // Shore and wet sand: dry cells within two cells of the sea.
    if (seas.length > 0) {
      const copy = this.flags.slice();
      for (let r = 0; r < this.rows; r++) {
        for (let c = 0; c < this.cols; c++) {
          const i = r * this.cols + c;
          if (!(copy[i] & F_DRY)) continue;
          // 2: water in the next cell; 1: within two cells. Any water counts, as the sea's edge raster is ragged.
          let sea = 0;
          for (let dr = -2; dr <= 2 && sea < 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const rr = r + dr;
              const cc = c + dc;
              if (rr < 0 || cc < 0 || rr >= this.rows || cc >= this.cols) continue;
              if (copy[rr * this.cols + cc] & F_WATER) sea = Math.max(sea, Math.abs(dr) <= 1 && Math.abs(dc) <= 1 ? 2 : 1);
            }
          }
          if (sea) {
            this.flags[i] |= F_SHORE;
            if (sea === 2 && copy[i] & F_SAND) this.flags[i] |= F_WET;
          }
        }
      }
    }
    const far = seas.length > 0 ? seaOutline(world) : null;
    this.farSea = far ? far.coarse : null;
    this.farBox = far ? box(far.coarse) : [0, 0, 0, 0];
    this.coast = seas.length > 0 ? this.fitCoast(seas[0].level) : null;

    for (const t of world.trees) {
      if (!this.isNear(t.x, t.z)) continue;
      if (t.archetype === 'shrub') {
        this.cover.push(t);
        if (t.height > 0.8) this.perches.push({ x: t.x, y: t.y + t.height * 0.95, z: t.z, tree: t, h: t.height * 0.95, kind: 'shrub' });
        continue;
      }
      if (t.height >= 7 && t.trunkRadius >= 0.12) this.climbs.push(t);
      if (t.archetype === 'snag' || t.archetype === 'conifer') {
        // Feet on the very top: the broken column of a snag, the leader of a conifer.
        this.perches.push({ x: t.x, y: t.y + t.height, z: t.z, tree: t, h: t.height, kind: 'top' });
      }
      if (t.archetype !== 'snag' && t.canopyRadius > 0.8) {
        // A spot on the outside of the crown, facing the fairway, where a small bird would sit.
        const pi = world.pathInfo(t.x, t.z);
        const side = pi.offset >= 0 ? -1 : 1;
        const h = t.archetype === 'conifer' ? 0.55 + 0.15 * frac(t.id * 0.37) : 0.7 + 0.12 * frac(t.id * 0.61);
        const y = h * t.height;
        const cb = t.canopyBottom;
        const rad = t.archetype === 'conifer'
          ? t.canopyRadius * Math.max(0, (t.height - y) / Math.max(0.5, t.height - cb))
          : t.canopyRadius * Math.sqrt(Math.max(0, 1 - ((y - (cb + (t.height - cb) / 2)) / Math.max(0.5, (t.height - cb) / 2)) ** 2));
        const a = Math.atan2(side * 1, 0) + (frac(t.id * 0.913) - 0.5) * 1.6;
        const r = rad * 0.92;
        if (r > 0.5) this.perches.push({ x: t.x + Math.cos(a) * r, y: t.y + y, z: t.z + Math.sin(a) * r, tree: t, h: y, kind: 'crown' });
      }
    }
    for (const r of world.rocks) if (r.radius >= 0.55 && this.isNear(r.x, r.z)) this.rocks.push(r);
    this.shade = this.shadeRaster();
  }

  /** The terrain's canopy-shade rule (terrain/splat.ts), on this raster. */
  private shadeRaster(): Float32Array {
    const out = new Float32Array(this.cols * this.rows);
    for (const t of this.world.trees) {
      let R: number;
      let k: number;
      if (t.archetype === 'snag') { R = Math.max(0.8, t.trunkRadius * 4); k = 0.15; }
      else if (t.archetype === 'shrub') { R = t.canopyRadius * 1.05; k = 0.35; }
      else if (t.archetype === 'conifer') { R = t.canopyRadius * 1.2; k = 0.8; }
      else { R = t.canopyRadius * 1.15; k = 0.65; }
      const c0 = Math.max(0, Math.floor((t.x - R - this.x0) / CELL));
      const c1 = Math.min(this.cols - 1, Math.floor((t.x + R - this.x0) / CELL));
      const r0 = Math.max(0, Math.floor((t.z - R - this.z0) / CELL));
      const r1 = Math.min(this.rows - 1, Math.floor((t.z + R - this.z0) / CELL));
      for (let r = r0; r <= r1; r++) {
        const z = this.z0 + (r + 0.5) * CELL;
        for (let c = c0; c <= c1; c++) {
          const x = this.x0 + (c + 0.5) * CELL;
          const d = Math.hypot(x - t.x, z - t.z);
          if (d >= R) continue;
          const u = Math.min(1, Math.max(0, (d / R - 1) / (0.35 - 1)));
          const f = u * u * (3 - 2 * u) * k;
          const i = r * this.cols + c;
          out[i] = 1 - (1 - out[i]) * (1 - f);
        }
      }
    }
    return out;
  }

  /** Canopy shade at a point, bilinear over the raster. */
  shadeAt(x: number, z: number): number {
    const fx = (x - this.x0) / CELL - 0.5;
    const fz = (z - this.z0) / CELL - 0.5;
    const c = Math.floor(fx);
    const r = Math.floor(fz);
    if (c < 0 || r < 0 || c >= this.cols - 1 || r >= this.rows - 1) return 0;
    const u = fx - c;
    const v = fz - r;
    const i = r * this.cols + c;
    const S = this.shade;
    return (S[i] * (1 - u) + S[i + 1] * u) * (1 - v) + (S[i + this.cols] * (1 - u) + S[i + this.cols + 1] * u) * v;
  }

  private standable(x: number, z: number, s: SurfaceType): boolean {
    const w = this.world;
    if (s === 'tee' || s === 'green') return false;
    for (const id of ['pro', 'am'] as const) {
      const t = w.tees[id];
      const dx = x - t.x;
      const dz = z - t.z;
      const fx = Math.sin(t.heading);
      const fz = -Math.cos(t.heading);
      const along = dx * fx + dz * fz;
      const lat = Math.abs(dx * fz - dz * fx);
      // The pad, its sign and bench behind and beside it, and a margin.
      if (along > -t.length / 2 - 8 && along < t.length / 2 + 6 && lat < t.width / 2 + 6) return false;
    }
    if (Math.hypot(x - w.basket.x, z - w.basket.z) < w.greenRadius + 2.5) return false;
    const pi = w.pathInfo(x, z);
    if (pi.along < 45 && Math.abs(pi.offset) < pi.halfWidth + 4) return false;
    return true;
  }

  private fitCoast(level: number): Coast | null {
    let n = 0;
    let sx = 0;
    let sz = 0;
    let wx = 0;
    let wz = 0;
    let wn = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const f = this.flags[r * this.cols + c];
        const x = this.x0 + (c + 0.5) * CELL;
        const z = this.z0 + (r + 0.5) * CELL;
        if (f & F_SHORE) {
          sx += x;
          sz += z;
          n++;
        }
        if (f & F_SEA) {
          wx += x;
          wz += z;
          wn++;
        }
      }
    }
    if (n < 4 || wn < 4) return null;
    const cx = sx / n;
    const cz = sz / n;
    let xx = 0;
    let zz = 0;
    let xz = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (!(this.flags[r * this.cols + c] & F_SHORE)) continue;
        const dx = this.x0 + (c + 0.5) * CELL - cx;
        const dz = this.z0 + (r + 0.5) * CELL - cz;
        xx += dx * dx;
        zz += dz * dz;
        xz += dx * dz;
      }
    }
    // Principal axis of the shore cells.
    const ang = 0.5 * Math.atan2(2 * xz, xx - zz);
    const ax = Math.cos(ang);
    const az = Math.sin(ang);
    let nx = -az;
    let nz = ax;
    if ((wx / wn - cx) * nx + (wz / wn - cz) * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    let half = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (!(this.flags[r * this.cols + c] & F_SHORE)) continue;
        const d = Math.abs((this.x0 + (c + 0.5) * CELL - cx) * ax + (this.z0 + (r + 0.5) * CELL - cz) * az);
        if (d > half) half = d;
      }
    }
    const coast: Coast = { ax, az, nx, nz, cx, cz, half, level, edge: new Float32Array(0), clear: new Float32Array(0), top: new Float32Array(0), s0: 0, sMin: -half, sMax: half, play: 0 };
    this.measureShore(coast);
    return coast;
  }

  /** Fills coast.edge and coast.play by walking out along the normal at each station until the sea. */
  private measureShore(c: Coast): void {
    // Well past the hole both ways: a line of pelicans turns far beyond it and must follow the beach there too.
    c.s0 = -c.half - 450;
    const n = Math.max(2, Math.ceil((2 * c.half + 900) / SHORE_STEP) + 1);
    const edge = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const s = c.s0 + i * SHORE_STEP;
      const inside = Math.abs(s) <= c.half;
      for (let o = -80; o <= 200; o += inside ? 2 : 4) {
        if (this.seaAtLine(c, s, o)) {
          edge[i] = o;
          break;
        }
      }
    }
    const found = edge.map((e) => (Number.isNaN(e) ? 0 : 1));
    // Stations with no sea in reach take their nearest measured neighbor's edge.
    let last = NaN;
    for (let i = 0; i < n; i++) if (Number.isNaN(edge[i])) edge[i] = last; else last = edge[i];
    last = NaN;
    for (let i = n - 1; i >= 0; i--) if (Number.isNaN(edge[i])) edge[i] = last; else last = edge[i];
    for (let i = 0; i < n; i++) if (Number.isNaN(edge[i])) edge[i] = 0;
    // The raster's waterline is ragged at 2 m; a line of birds should follow the beach's sweep, not its steps.
    for (let pass = 0; pass < 3; pass++) {
      const src = edge.slice();
      for (let i = 0; i < n; i++) {
        let sum = 0;
        let wsum = 0;
        for (let d = -3; d <= 3; d++) {
          const j = Math.min(n - 1, Math.max(0, i + d));
          const wt = 4 - Math.abs(d);
          sum += src[j] * wt;
          wsum += wt;
        }
        edge[i] = sum / wsum;
      }
    }
    c.edge = edge;
    // Where the smoothed waterline lags a sharp bend of the beach, a point just off it can still be
    // land; find, once, how far out each station's water is open.
    const clear = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = c.s0 + i * SHORE_STEP;
      let out = 0;
      while (out < 64 && !this.seaAtLine(c, s, edge[i] + out)) out += 8;
      clear[i] = out;
    }
    c.clear = clear;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!found[i] || clear[i] >= 64) continue;
      const s = c.s0 + i * SHORE_STEP;
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
    }
    if (hi > lo) {
      c.sMin = lo;
      c.sMax = hi;
    }
    // Past the hole the world's height is a costly function; sample the band the birds fly in once.
    const top = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = c.s0 + i * SHORE_STEP;
      let hi = 0;
      for (let o = -16; o <= 104; o += 8) {
        const d = edge[i] + o;
        hi = Math.max(hi, this.world.heightAt(c.cx + c.ax * s + c.nx * d, c.cz + c.az * s + c.nz * d) - c.level);
      }
      top[i] = hi;
    }
    for (let i = 0; i < n; i++) top[i] = Math.max(top[i], i > 0 ? top[i - 1] : 0, i < n - 1 ? top[i + 1] : 0);
    c.top = top;
    // The station whose waterline is nearest the second half of the fairway, where the camera looks.
    const w = this.world;
    const from = Math.floor(w.path.length * 0.35);
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const s = c.s0 + i * SHORE_STEP;
      if (Math.abs(s) > c.half) continue;
      const x = c.cx + c.ax * s + c.nx * edge[i];
      const z = c.cz + c.az * s + c.nz * edge[i];
      for (let j = from; j < w.path.length; j += 2) {
        const d = Math.hypot(x - w.path[j].x, z - w.path[j].z) - w.pathHalfWidth[j];
        if (d < best) {
          best = d;
          c.play = s;
        }
      }
    }
  }

  private seaAtLine(c: Coast, s: number, o: number): boolean {
    return this.seaAt(c.cx + c.ax * s + c.nx * o, c.cz + c.az * s + c.nz * o);
  }

  /**
   * A point `out` m seaward of the water's edge at distance `s` along the coast, into `p`; never
   * short of open water. Allocates nothing.
   */
  shorePoint(s: number, out: number, p: { x: number; z: number }): void {
    const c = this.coast!;
    const e = c.edge;
    const f = (s - c.s0) / SHORE_STEP;
    const i = Math.floor(f);
    let o: number;
    let k: number;
    if (i < 0) {
      o = e[0];
      k = c.clear[0];
    } else if (i >= e.length - 1) {
      o = e[e.length - 1];
      k = c.clear[e.length - 1];
    } else {
      o = e[i] + (e[i + 1] - e[i]) * (f - i);
      k = Math.max(c.clear[i], c.clear[i + 1]);
    }
    const d = o + (out > k ? out : k);
    p.x = c.cx + c.ax * s + c.nx * d;
    p.z = c.cz + c.az * s + c.nz * d;
  }

  /** The highest ground over sea level near the coast at distance `s` along it (0 over open water). */
  coastTop(s: number): number {
    const c = this.coast!;
    const i = Math.round((s - c.s0) / SHORE_STEP);
    return c.top[i < 0 ? 0 : i >= c.top.length ? c.top.length - 1 : i];
  }

  /** Distance along the coast of a point. */
  coastAlong(x: number, z: number): number {
    const c = this.coast!;
    return (x - c.cx) * c.ax + (z - c.cz) * c.az;
  }

  /** Flags at a point; 0 outside the hole. */
  at(x: number, z: number): number {
    const c = Math.floor((x - this.x0) / CELL);
    const r = Math.floor((z - this.z0) / CELL);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return 0;
    return this.flags[r * this.cols + c];
  }

  /** Open sea here: from the raster inside the hole, from the sea as the terrain draws it beyond. */
  seaAt(x: number, z: number): boolean {
    const far = this.farSea;
    if (!far) return false;
    const c = Math.floor((x - this.x0) / CELL);
    const r = Math.floor((z - this.z0) / CELL);
    if (c >= 0 && r >= 0 && c < this.cols && r < this.rows) return (this.flags[r * this.cols + c] & F_SEA) !== 0;
    const b = this.farBox;
    return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && inside(far, x, z);
  }

  /** Inside the hole's raster, where every lookup is a cheap table read. */
  inside(x: number, z: number): boolean {
    return x >= this.x0 && z >= this.z0 && x < this.x0 + this.cols * CELL && z < this.z0 + this.rows * CELL;
  }

  isNear(x: number, z: number): boolean {
    return (this.at(x, z) & F_NEAR) !== 0;
  }

  groundY(x: number, z: number): number {
    return meshHeightAt(this.world, x, z);
  }

  /** Clear of trunks (with `pad` m to spare) and rocks. */
  clearOfObstacles(x: number, z: number, pad: number): boolean {
    const near = this.world.treesNear(x, z, 4, this.near);
    for (let i = 0; i < near.length; i++) {
      const t = near[i];
      // Shrubs are soft; a small animal may sit under or beside one.
      if (t.archetype === 'shrub') continue;
      const r = trunkRadiusAt(t, 0.15) + pad;
      const dx = x - t.x;
      const dz = z - t.z;
      if (dx * dx + dz * dz < r * r) return false;
    }
    const rocks = this.world.rocksNear(x, z, 4, this.rocksNear);
    for (let i = 0; i < rocks.length; i++) {
      const k = rocks[i];
      const r = k.radius + pad;
      const dx = x - k.x;
      const dz = z - k.z;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  }

  /**
   * Clear of the brush by `pad` m: every shrub's crown, and any crown low enough to reach a deer's
   * body (a juniper's, say), as wide as it is at that height. A deer may not stand or walk in it.
   */
  clearOfBrush(x: number, z: number, pad: number): boolean {
    // A pinyon's low crown reaches 4 m.
    const near = this.world.treesNear(x, z, 5, this.near);
    for (let i = 0; i < near.length; i++) {
      const t = near[i];
      let r: number;
      if (t.archetype === 'shrub') r = t.canopyRadius + pad;
      else if (t.canopyBottom < LOW_CROWN) r = crownAt(t, BODY_Y) + pad;
      else continue;
      const dx = x - t.x;
      const dz = z - t.z;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  }

  /** Trunk radius of a tree at a height above its base, as physics and the drawn tree have it. */
  trunkRadius(t: TreeInstance, h: number): number {
    return trunkRadiusAt(t, h);
  }
}

function box(poly: Vec2[]): [number, number, number, number] {
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (const p of poly) {
    a = Math.min(a, p.x);
    b = Math.min(b, p.z);
    c = Math.max(c, p.x);
    d = Math.max(d, p.z);
  }
  return [a, b, c, d];
}

function inside(poly: Vec2[], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

/**
 * How far a tree's crown reaches out at `ry` m above its foot, as drawn: a tall conifer a cone
 * widest at the bottom, a juniper or a broadleaf rounded and full below its middle, and every
 * crown's lowest boughs hanging a little under its numbers' bottom.
 */
export function crownAt(t: TreeInstance, ry: number): number {
  if (t.archetype === 'snag') return 0;
  const span = Math.max(0.5, t.height - t.canopyBottom);
  if (ry < t.canopyBottom) return ry > t.canopyBottom - Math.min(1.5, 0.2 * span) ? t.canopyRadius * 0.8 : 0;
  const u = (ry - t.canopyBottom) / span;
  const round = Math.sqrt(Math.max(0, 1 - (2 * u - 1) * (2 * u - 1)));
  if (t.archetype === 'conifer') return t.canopyRadius * (t.height < 9 ? Math.max(1 - u, round) : 1 - u);
  return t.canopyRadius * (u < 0.5 ? Math.max(0.75, round) : round);
}

function frac(x: number): number {
  const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

