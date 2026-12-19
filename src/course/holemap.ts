/**
 * Top-down hole maps for the HUD mini map, the menus, and course authoring. Muted natural tones, a
 * subtle hillshade, trees as canopy dots, OB hatching, walls, and the tee, basket, mandos, and drop
 * zones.
 * The hole is turned so play runs up the screen and fills the canvas.
 *
 * Works with any CanvasRenderingContext2D. The ground is painted into an ImageData, so a context
 * without createImageData (a bare test double) gets the vector layers only.
 */
import { SURFACE_TYPES } from '../core/constants';
import { dirToHeading, headingToDir } from '../core/math';
import { formatDistance } from '../core/units';
import type { HoleWorld, ObRegion, SurfaceType, ThemeId, TreeInstance, Vec2, Vec3, WallBox, WallKind } from '../core/types';
import { THEMES } from './themes';
import { worldInternals } from './world';

/** How drawHoleMap frames and decorates a hole. */
export interface HoleMapOptions {
  /** Canvas pixels to fill. Defaults to the canvas size. */
  width?: number;
  height?: number;
  /** Margin around the hole (px). */
  padding?: number;
  /** Rotate so the tee is at the bottom and the basket at the top. Default true. */
  teeUp?: boolean;
  tee?: 'pro' | 'am';
  showTrees?: boolean;
  showOb?: boolean;
  /** Player lies to mark. */
  lies?: { position: Vec3; color: string }[];
  /** Aim line from a point along a heading, with an optional landing ring. */
  aim?: { from: Vec3; heading: number; landing: Vec3 | null } | null;
  /** Show a distance scale bar in these units. */
  units?: 'ft' | 'm';
  /** Top-left corner of the map on the canvas (px). Default 0, 0. */
  x?: number;
  y?: number;
  /** Ground raster resolution per canvas pixel. Default 1. */
  pixelRatio?: number;
  /** 'hole' frames the fairway and its surroundings; 'bounds' frames the whole world. Default 'hole'. */
  fit?: 'hole' | 'bounds';
  /** Draw the scale bar. Default true. */
  showScale?: boolean;
}

/** World-to-canvas mapping for a drawn map. */
export interface MapFrame {
  /** Rotation applied so the given heading points up. */
  rot: number;
  /** Canvas pixels per meter. */
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
  toScreen(x: number, z: number): { x: number; y: number };
  toWorld(px: number, py: number): Vec2;
  /** Identifies the framing, for caching. */
  key: string;
}

const INK = '#343231';
const PAPER = '#FAF9F6';
const OB_RED = '#B8432F';
const HAZARD = '#D9962B';

const BASE: Record<SurfaceType, [number, number, number]> = {
  tee: [214, 208, 194],
  fairway: [146, 170, 104],
  green: [172, 198, 122],
  rough: [116, 140, 84],
  deepRough: [128, 138, 88],
  forestFloor: [86, 100, 66],
  dirt: [178, 150, 112],
  sand: [226, 212, 168],
  rock: [148, 140, 130],
  path: [196, 182, 156],
  water: [104, 146, 168],
};

export function surfaceColor(theme: ThemeId, s: SurfaceType): [number, number, number] {
  return THEMES[theme].mapTint[s] ?? BASE[s];
}

/** Frame a map: rotation, scale, and placement. */
export function holeMapFrame(world: HoleWorld, opts: HoleMapOptions, canvasW: number, canvasH: number): MapFrame {
  const W = opts.width ?? canvasW;
  const H = opts.height ?? canvasH;
  const ox = opts.x ?? 0;
  const oy = opts.y ?? 0;
  const pad = opts.padding ?? Math.round(Math.min(W, H) * 0.05);
  const tee = world.tees[opts.tee ?? 'pro'];
  const rot = opts.teeUp === false ? 0 : dirToHeading(world.basket.x - tee.x, world.basket.z - tee.z);
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const pts: Vec2[] = [];
  if (opts.fit === 'bounds') {
    const b = world.bounds;
    pts.push({ x: b.minX, z: b.minZ }, { x: b.maxX, z: b.minZ }, { x: b.maxX, z: b.maxZ }, { x: b.minX, z: b.maxZ });
  } else {
    const n = world.path.length;
    for (let i = 0; i < n; i += 2) {
      const p = world.path[i];
      const q = world.path[Math.min(n - 1, i + 1)];
      const r = world.path[Math.max(0, i - 1)];
      const dx = q.x - r.x;
      const dz = q.z - r.z;
      const len = Math.hypot(dx, dz) || 1;
      const w = world.pathHalfWidth[i] + 14;
      pts.push({ x: p.x - (dz / len) * w, z: p.z + (dx / len) * w }, { x: p.x + (dz / len) * w, z: p.z - (dx / len) * w });
    }
    for (const t of [world.tees.pro, world.tees.am]) {
      pts.push({ x: t.x, z: t.z });
      const d = headingToDir(t.heading);
      pts.push({ x: t.x - d.x * 8, z: t.z - d.z * 8 });
    }
    const gr = world.greenRadius + 6;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      pts.push({ x: world.basket.x + Math.cos(a) * gr, z: world.basket.z + Math.sin(a) * gr });
    }
    for (const m of world.mandos) pts.push({ x: m.post.x, z: m.post.z });
    for (const m of world.mandos) if (m.dropZone) pts.push(m.dropZone);
    if (world.dropZone) pts.push(world.dropZone);
  }
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const grow = (p: Vec2) => {
    const u = c * p.x + s * p.z;
    const v = -s * p.x + c * p.z;
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  };
  for (const p of pts) grow(p);
  const fit = () => Math.max(1e-3, Math.min((W - 2 * pad) / Math.max(1, maxU - minU), (H - 2 * pad) / Math.max(1, maxV - minV)));
  // The frame stays put while lies are on the map, so a HUD map does not jump; it widens for a lie that is not.
  let scale = fit();
  if (opts.fit !== 'bounds' && opts.lies?.length) {
    const cu0 = (minU + maxU) / 2, cv0 = (minV + maxV) / 2;
    const hu = (W / 2 - pad / 2) / scale, hv = (H / 2 - pad / 2) / scale;
    let outside = false;
    for (const l of opts.lies) {
      const u = c * l.position.x + s * l.position.z;
      const v = -s * l.position.x + c * l.position.z;
      if (Math.abs(u - cu0) > hu || Math.abs(v - cv0) > hv) outside = true;
    }
    if (outside) {
      for (const l of opts.lies) grow(l.position);
      scale = fit();
    }
  }
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  const sx = ox + W / 2;
  const sy = oy + H / 2;
  return {
    rot, scale, x: ox, y: oy, width: W, height: H,
    key: `${rot}|${scale}|${cu}|${cv}|${W}|${H}`,
    toScreen(x, z) {
      const u = c * x + s * z - cu;
      const v = -s * x + c * z - cv;
      return { x: sx + u * scale, y: sy + v * scale };
    },
    toWorld(px, py) {
      const u = (px - sx) / scale + cu;
      const v = (py - sy) / scale + cv;
      return { x: c * u - s * v, z: s * u + c * v };
    },
  };
}

/* ───────────────────────── Ground raster ───────────────────────── */

interface Shading {
  rot: number;
  shade: Float32Array;
  depth: Float32Array;
}
const SHADE_CACHE = new WeakMap<HoleWorld, Shading>();

/** Hillshade per node for a light from the map's upper left, plus water depth per node. */
function shading(world: HoleWorld, rot: number): Shading {
  const cached = SHADE_CACHE.get(world);
  if (cached && cached.rot === rot) return cached;
  const g = world.grid;
  const shade = new Float32Array(g.cols * g.rows);
  const depth = cached?.depth ?? new Float32Array(g.cols * g.rows);
  // Light from the upper left of the screen, turned back into world axes.
  const lu = -0.62, lv = -0.62;
  const c = Math.cos(rot), s = Math.sin(rot);
  const lx = c * lu - s * lv;
  const lz = s * lu + c * lv;
  const ly = 0.75;
  const ll = Math.hypot(lx, ly, lz);
  const flat = ly / ll;
  for (let r = 0; r < g.rows; r++) {
    for (let col = 0; col < g.cols; col++) {
      const i = r * g.cols + col;
      const cl = Math.max(0, col - 1), cr = Math.min(g.cols - 1, col + 1);
      const ru = Math.max(0, r - 1), rd = Math.min(g.rows - 1, r + 1);
      const dx = (g.heights[r * g.cols + cr] - g.heights[r * g.cols + cl]) / ((cr - cl) * g.cell || 1);
      const dz = (g.heights[rd * g.cols + col] - g.heights[ru * g.cols + col]) / ((rd - ru) * g.cell || 1);
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      const lam = ((-dx * lx + ly - dz * lz) * inv) / ll;
      shade[i] = Math.max(0.72, Math.min(1.18, 1 + 0.6 * (lam - flat)));
    }
  }
  if (!cached) {
    for (let r = 0; r < g.rows; r++) {
      for (let col = 0; col < g.cols; col++) {
        const i = r * g.cols + col;
        if (SURFACE_TYPES[g.surface[i]] !== 'water') continue;
        const x = g.originX + col * g.cell;
        const z = g.originZ + r * g.cell;
        const lvl = world.waterLevelAt(x, z);
        depth[i] = Number.isFinite(lvl) ? Math.max(0, lvl - g.heights[i]) : 0.5;
      }
    }
  }
  const out = { rot, shade, depth };
  SHADE_CACHE.set(world, out);
  return out;
}

/**
 * Folds a coordinate back into [lo, hi] as a mirror would, again and again: past the bounds the map
 * borrows the hillshade at the mirrored point. The world's own heights there cost far too much to
 * sample per map, and a flat fill read as a slab.
 */
function fold(v: number, lo: number, hi: number): number {
  const L = hi - lo;
  if (!(L > 0)) return lo;
  let u = (v - lo) % (2 * L);
  if (u < 0) u += 2 * L;
  return lo + (u > L ? 2 * L - u : u);
}

const GROUND_CACHE = new WeakMap<HoleWorld, { key: string; image: OffscreenCanvas }>();

/** Raster rows painted between the steps of holeMapGroundSteps. */
const RASTER_ROWS = 12;

/**
 * A map's ground raster made elsewhere (the preview worker builds its own copy of the world), with
 * the hillshade it was painted from, for drawHoleMap to take instead of painting its own.
 */
export interface HoleMapGround {
  key: string;
  w: number;
  h: number;
  pixels: Uint8ClampedArray;
  rot: number;
  shade: Float32Array;
  depth: Float32Array;
}

const GIVEN_GROUND = new WeakMap<HoleWorld, HoleMapGround>();

function rasterSize(f: MapFrame, pr: number): { w: number; h: number; key: string } {
  return { w: Math.max(1, Math.round(f.width * pr)), h: Math.max(1, Math.round(f.height * pr)), key: `${f.key}|${pr}` };
}

/** The ground raster drawHoleMap would paint for these options, as plain data. */
export function holeMapGround(world: HoleWorld, opts: HoleMapOptions, canvasW: number, canvasH: number): HoleMapGround {
  const steps = holeMapGroundSteps(world, opts, canvasW, canvasH);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The same raster as holeMapGround, painted a few rows per next(). */
export function* holeMapGroundSteps(world: HoleWorld, opts: HoleMapOptions, canvasW: number, canvasH: number): Generator<void, HoleMapGround, void> {
  const f = holeMapFrame(world, opts, canvasW, canvasH);
  const pr = Math.max(0.25, opts.pixelRatio ?? 1);
  const { w, h, key } = rasterSize(f, pr);
  const pixels = new Uint8ClampedArray(w * h * 4);
  const paint = groundPainter(world, f, pr, w, h, pixels);
  const s = SHADE_CACHE.get(world)!;
  for (let j = 0; j < h; j += RASTER_ROWS) {
    yield;
    paint(j, Math.min(h, j + RASTER_ROWS));
  }
  return { key, w, h, pixels, rot: s.rot, shade: s.shade, depth: s.depth };
}

/** A raster made elsewhere for this world, taken (once) by the next draw with the same framing. */
export function giveHoleMapGround(world: HoleWorld, g: HoleMapGround): void {
  GIVEN_GROUND.set(world, g);
}

/** True when the next draw of this world with these options will take a given raster. */
export function hasHoleMapGround(world: HoleWorld, opts: HoleMapOptions, canvasW: number, canvasH: number): boolean {
  const g = GIVEN_GROUND.get(world);
  return !!g && g.key === rasterSize(holeMapFrame(world, opts, canvasW, canvasH), Math.max(0.25, opts.pixelRatio ?? 1)).key;
}

/**
 * Paints, a few rows per next(), the ground the next drawHoleMap of this world with these options
 * would paint, and leaves it where that draw looks first, so the draw only copies it. The HUD's
 * first map of a hole is made ahead this way.
 */
export function* cacheHoleMapGroundSteps(world: HoleWorld, opts: HoleMapOptions, canvasW: number, canvasH: number): Generator<void, void, void> {
  if (typeof OffscreenCanvas === 'undefined' || typeof ImageData === 'undefined') return;
  const { w, h, key } = rasterSize(holeMapFrame(world, opts, canvasW, canvasH), Math.max(0.25, opts.pixelRatio ?? 1));
  if (GROUND_CACHE.get(world)?.key === key) return;
  const g = yield* holeMapGroundSteps(world, opts, canvasW, canvasH);
  const oc = new OffscreenCanvas(w, h);
  const octx = oc.getContext('2d');
  if (!octx) return;
  octx.putImageData(new ImageData(g.pixels as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  GROUND_CACHE.set(world, { key, image: oc });
}

function paintGround(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, pr: number): void {
  if (typeof ctx.createImageData !== 'function') return;
  const { w, h, key } = rasterSize(f, pr);
  // The HUD redraws for every aim change; the ground under it only changes with the framing.
  const hit = GROUND_CACHE.get(world);
  if (hit && hit.key === key) {
    ctx.drawImage(hit.image, f.x, f.y, f.width, f.height);
    return;
  }
  const img = ctx.createImageData(w, h);
  const given = GIVEN_GROUND.get(world);
  if (given && given.key === key && given.w === w && given.h === h) {
    GIVEN_GROUND.delete(world);
    img.data.set(given.pixels);
    // The hillshade as shading() would have left it, for the maps drawn after this one.
    const had = SHADE_CACHE.get(world);
    if (!had || had.rot !== given.rot) SHADE_CACHE.set(world, { rot: given.rot, shade: given.shade, depth: had?.depth ?? given.depth });
  } else {
    groundPainter(world, f, pr, w, h, img.data)(0, h);
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const oc = new OffscreenCanvas(w, h);
    const octx = oc.getContext('2d');
    if (octx) {
      octx.putImageData(img, 0, 0);
      GROUND_CACHE.set(world, { key, image: oc });
      ctx.drawImage(oc, f.x, f.y, f.width, f.height);
      return;
    }
  }
  ctx.putImageData(img, Math.round(f.x), Math.round(f.y));
}

/** Paints rows [j0, j1) of the ground raster for a frame into `data` (w × h RGBA). */
function groundPainter(world: HoleWorld, f: MapFrame, pr: number, w: number, h: number, data: Uint8ClampedArray): (j0: number, j1: number) => void {
  const g = world.grid;
  const { shade, depth } = shading(world, f.rot);
  const internals = worldInternals(world);
  const theme = world.theme;
  const palette = SURFACE_TYPES.map((s) => surfaceColor(theme, s));
  const waterCode = SURFACE_TYPES.indexOf('water');
  const fairwayCode = SURFACE_TYPES.indexOf('fairway');
  const roughCode = SURFACE_TYPES.indexOf('rough');
  const pathCode = SURFACE_TYPES.indexOf('path');
  const water = surfaceColor(theme, 'water');
  const deep: [number, number, number] = [58, 96, 122];
  const off = surfaceColor(theme, THEMES[theme].offFairway);
  const b = world.bounds;
  const pxPerM = f.scale * pr;
  const sub = pxPerM < 0.9 ? 2 : 1;
  const smooth = pxPerM > 1.2;
  const c = Math.cos(f.rot), s = Math.sin(f.rot);
  const p0 = f.toWorld(f.x, f.y);
  // World step per raster pixel along screen x and y.
  const ux = (c / f.scale) / pr, uz = (s / f.scale) / pr;
  const vx = (-s / f.scale) / pr, vz = (c / f.scale) / pr;
  const rgb = [0, 0, 0];
  const sampleNode = (x: number, z: number, out: number[]) => {
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) {
      const wet = internals ? internals.water.count > 0 && internals.water.contains(x, z) : false;
      // Water past the bounds is the open sea or a creek running on: show it at depth.
      if (wet) { out[0] = deep[0]; out[1] = deep[1]; out[2] = deep[2]; return; }
      // Past the bounds there is only the off-fairway ground, and a flat fill there read as a slab.
      // Keep a relief going (see fold), ease the edge's own colour into that ground over the first
      // metres, and dim it gradually.
      const ex = Math.min(b.maxX, Math.max(b.minX, x)), ez = Math.min(b.maxZ, Math.max(b.minZ, z));
      const d = Math.hypot(x - ex, z - ez);
      const ci = Math.min(g.cols - 1, Math.max(0, Math.round((fold(x, b.minX, b.maxX) - g.originX) / g.cell)));
      const ri = Math.min(g.rows - 1, Math.max(0, Math.round((fold(z, b.minZ, b.maxZ) - g.originZ) / g.cell)));
      const ni = ri * g.cols + ci;
      // The borrowed relief eases to half its strength farther out, so its mirroring does not show.
      const sh = g.surface[ni] === waterCode ? 1 : 1 + (shade[ni] - 1) * (1 - 0.5 * Math.min(1, d / 60));
      const ei = Math.min(g.rows - 1, Math.max(0, Math.round((ez - g.originZ) / g.cell))) * g.cols
        + Math.min(g.cols - 1, Math.max(0, Math.round((ex - g.originX) / g.cell)));
      nodeColor(ei, rgb);
      const t = Math.min(1, d / 8);
      const k = 1 - 0.22 * Math.min(1, d / 40);
      for (let q = 0; q < 3; q++) out[q] = (rgb[q] + (off[q] * sh - rgb[q]) * t) * k;
      return;
    }
    const fx = (x - g.originX) / g.cell;
    const fz = (z - g.originZ) / g.cell;
    if (smooth) {
      let c0 = Math.floor(fx), r0 = Math.floor(fz);
      if (c0 > g.cols - 2) c0 = g.cols - 2;
      if (r0 > g.rows - 2) r0 = g.rows - 2;
      const tx = fx - c0, tz = fz - r0;
      const base = r0 * g.cols + c0;
      const wa = g.surface[base] === waterCode, wb = g.surface[base + 1] === waterCode;
      const wc = g.surface[base + g.cols] === waterCode, wd = g.surface[base + g.cols + 1] === waterCode;
      // Shorelines from the exact outline, not the 1 m nodes, so coasts are not stair-stepped.
      let mode = 0;
      if (wa || wb || wc || wd) {
        if (wa && wb && wc && wd) mode = 1;
        else mode = world.waterLevelAt(x, z) > -Infinity ? 1 : -1;
      }
      out[0] = out[1] = out[2] = 0;
      let sum = 0;
      // Mixed fairway, rough, tee, or green corners: decide this pixel from the margins and the
      // exact tests, so edges stay ragged but smooth instead of showing 1 m blocks.
      let pick = -1;
      let skip = -1;
      if (mode === 0 && internals) {
        const ca = g.surface[base], cb = g.surface[base + 1], cc = g.surface[base + g.cols], cd = g.surface[base + g.cols + 1];
        if (ca !== cb || ca !== cc || ca !== cd) {
          const exact = world.surfaceAt(x, z);
          if (exact === 'tee' || exact === 'green' || exact === 'path') pick = SURFACE_TYPES.indexOf(exact);
          else {
            // Paving is drawn with a ruler: off it, its nodes lend the pixel nothing.
            if (ca === pathCode || cb === pathCode || cc === pathCode || cd === pathCode) skip = pathCode;
            const lerp4 = (arr: Float32Array) => {
              const a = arr[base] + (arr[base + 1] - arr[base]) * tx;
              const b2 = arr[base + g.cols] + (arr[base + g.cols + 1] - arr[base + g.cols]) * tx;
              return a + (b2 - a) * tz;
            };
            const has = (code: number) => ca === code || cb === code || cc === code || cd === code;
            const fm = lerp4(internals.fairwayMargin);
            if (has(fairwayCode) && fm <= 0) pick = fairwayCode;
            else if (has(roughCode) && fm > 0 && lerp4(internals.roughMargin) <= 0) pick = roughCode;
          }
        }
      }
      for (let k = 0; k < 4; k++) {
        const ci = c0 + (k & 1);
        const ri = r0 + (k >> 1);
        const ni = ri * g.cols + ci;
        const isWater = g.surface[ni] === waterCode;
        if ((mode === 1 && !isWater) || (mode === -1 && isWater)) continue;
        if (g.surface[ni] === skip) continue;
        const wgt = ((k & 1) ? tx : 1 - tx) * ((k >> 1) ? tz : 1 - tz) + 1e-6;
        if (pick >= 0) {
          const col = palette[pick];
          const sh = shade[ni];
          out[0] += col[0] * sh * wgt; out[1] += col[1] * sh * wgt; out[2] += col[2] * sh * wgt;
          sum += wgt;
          continue;
        }
        nodeColor(ni, rgb);
        out[0] += rgb[0] * wgt; out[1] += rgb[1] * wgt; out[2] += rgb[2] * wgt;
        sum += wgt;
      }
      if (sum > 0) { out[0] /= sum; out[1] /= sum; out[2] /= sum; }
      else { out[0] = water[0]; out[1] = water[1]; out[2] = water[2]; }
      return;
    }
    nodeColor(Math.round(fz) * g.cols + Math.round(fx), out);
  };
  const nodeColor = (i: number, out: number[]) => {
    const code = g.surface[i];
    const col = palette[code];
    let k = shade[i];
    if (SURFACE_TYPES[code] === 'water') {
      const t = Math.min(1, depth[i] / 2.2);
      out[0] = water[0] + (deep[0] - water[0]) * t;
      out[1] = water[1] + (deep[1] - water[1]) * t;
      out[2] = water[2] + (deep[2] - water[2]) * t;
      return;
    }
    if (g.ob[i] === 1) k *= 0.9;
    out[0] = col[0] * k; out[1] = col[1] * k; out[2] = col[2] * k;
  };
  const acc = [0, 0, 0];
  return (j0, j1) => {
    for (let j = j0; j < j1; j++) {
      for (let i = 0; i < w; i++) {
        let r = 0, gg = 0, bb = 0;
        for (let sj = 0; sj < sub; sj++) {
          for (let si = 0; si < sub; si++) {
            const pu = i + (si + 0.5) / sub;
            const pv = j + (sj + 0.5) / sub;
            const x = p0.x + ux * pu + vx * pv;
            const z = p0.z + uz * pu + vz * pv;
            sampleNode(x, z, acc);
            r += acc[0]; gg += acc[1]; bb += acc[2];
          }
        }
        const n = sub * sub;
        const o = (j * w + i) * 4;
        data[o] = r / n;
        data[o + 1] = gg / n;
        data[o + 2] = bb / n;
        data[o + 3] = 255;
      }
    }
  };
}

/* ───────────────────────── Vector layers ───────────────────────── */

const TREE_ORDER = new WeakMap<HoleWorld, TreeInstance[]>();

const CONIFER_INK: Record<ThemeId, string> = {
  forest: 'rgba(34, 56, 40, 0.82)', links: 'rgba(34, 56, 40, 0.82)', desert: 'rgba(66, 82, 52, 0.85)',
  urban: 'rgba(34, 56, 40, 0.82)', highlands: 'rgba(38, 56, 44, 0.85)', savanna: 'rgba(34, 56, 40, 0.82)',
};
/** Understory, clipped hedges in the park, and gorse on the moor. */
const SHRUB_INK: Record<ThemeId, string> = {
  forest: 'rgba(78, 102, 58, 0.75)', links: 'rgba(78, 102, 58, 0.75)', desert: 'rgba(78, 102, 58, 0.75)',
  urban: 'rgba(58, 88, 48, 0.82)', highlands: 'rgba(104, 106, 46, 0.82)', savanna: 'rgba(70, 96, 52, 0.78)',
};

function treeColor(t: TreeInstance, theme: ThemeId): string {
  switch (t.archetype) {
    case 'conifer': return CONIFER_INK[theme];
    case 'broadleaf': return 'rgba(64, 88, 44, 0.78)';
    case 'shrub': return t.species === 'sage' ? 'rgba(150, 156, 128, 0.85)' : SHRUB_INK[theme];
    case 'snag': return 'rgba(112, 96, 82, 0.9)';
  }
}

function drawTrees(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  let order = TREE_ORDER.get(world);
  if (!order) {
    order = world.trees.slice().sort((a, b) => a.height - b.height);
    TREE_ORDER.set(world, order);
  }
  const big = f.scale >= 1.2;
  const minR = Math.max(0.5, 0.45 * unit);
  if (big) {
    // Soft shadows to the lower right, under the crowns.
    ctx.fillStyle = 'rgba(20, 28, 18, 0.22)';
    for (const t of order) {
      if (t.archetype === 'snag') continue;
      const p = f.toScreen(t.x, t.z);
      const r = Math.max(minR, t.canopyRadius * f.scale);
      ctx.beginPath();
      ctx.arc(p.x + r * 0.3, p.y + r * 0.3, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  for (const t of order) {
    const p = f.toScreen(t.x, t.z);
    const r = t.archetype === 'snag' ? Math.max(minR, t.trunkRadius * 2.5 * f.scale) : Math.max(minR, t.canopyRadius * f.scale);
    ctx.fillStyle = treeColor(t, world.theme);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    if (big && t.archetype !== 'shrub' && r > 3) {
      ctx.strokeStyle = 'rgba(16, 24, 16, 0.35)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }
}

function polyPath(ctx: CanvasRenderingContext2D, f: MapFrame, poly: Vec2[]): void {
  ctx.beginPath();
  poly.forEach((p, i) => {
    const q = f.toScreen(p.x, p.z);
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  });
  ctx.closePath();
}

const MARSH_WORDS = /\b(marsh(es)?|saltmarsh(es)?|swamps?|bogs?|peat ?bogs?|fens?|mires?|wetlands?|sloughs?|reedbeds?|cienegas?)\b/i;

/** A hazard whose label says it is wet ground. The map and the renderer both draw it as marsh. */
export function isMarshHazard(o: ObRegion): boolean {
  return o.kind === 'hazard' && MARSH_WORDS.test(o.label);
}

/**
 * Anchors for the map's marsh symbol (a dash with three tufts above it) inside a polygon given in
 * canvas pixels: staggered rows, each mark wholly inside so none is cut by the outline.
 */
export function marshMarks(poly: { x: number; y: number }[], gap: number): { x: number; y: number }[] {
  if (poly.length < 3 || !(gap > 0)) return [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const half = gap * 0.55;
  const inside = (x: number, y: number) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  const out: { x: number; y: number }[] = [];
  const dx = gap * 2.5;
  const dy = gap * 1.4;
  let row = 0;
  for (let y = minY + dy * 0.7; y < maxY; y += dy, row++) {
    for (let x = minX + (row % 2 ? dx / 2 : 0) + dx * 0.4; x < maxX; x += dx) {
      if (inside(x - half, y) && inside(x + half, y) && inside(x, y - gap * 0.5)) out.push({ x, y });
    }
  }
  return out;
}

function drawMarsh(ctx: CanvasRenderingContext2D, f: MapFrame, o: ObRegion, unit: number): void {
  ctx.save();
  polyPath(ctx, f, o.polygon);
  // A quiet wash toward the map's water, then the marsh symbol: shape, not color, says marsh.
  ctx.fillStyle = 'rgba(78, 112, 108, 0.3)';
  ctx.fill();
  const gap = Math.max(5, 6.5 * unit);
  const marks = marshMarks(o.polygon.map((p) => f.toScreen(p.x, p.z)), gap);
  const L = gap * 0.55;
  ctx.strokeStyle = 'rgba(36, 56, 58, 0.78)';
  ctx.lineWidth = Math.max(1, 0.9 * unit);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const m of marks) {
    ctx.moveTo(m.x - L, m.y);
    ctx.lineTo(m.x + L, m.y);
    // Three tufts: the middle upright, the outer two leaning out.
    ctx.moveTo(m.x, m.y - 0.6);
    ctx.lineTo(m.x, m.y - gap * 0.5);
    ctx.moveTo(m.x - L * 0.45, m.y - 0.6);
    ctx.lineTo(m.x - L * 0.75, m.y - gap * 0.38);
    ctx.moveTo(m.x + L * 0.45, m.y - 0.6);
    ctx.lineTo(m.x + L * 0.75, m.y - gap * 0.38);
  }
  ctx.stroke();
  ctx.restore();
}

function drawOb(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  for (const o of world.obRegions) {
    const color = o.kind === 'ob' ? OB_RED : HAZARD;
    if (isMarshHazard(o)) {
      drawMarsh(ctx, f, o, unit);
      outline(ctx, f, o.polygon, color, unit);
      continue;
    }
    ctx.save();
    polyPath(ctx, f, o.polygon);
    ctx.fillStyle = o.kind === 'ob' ? 'rgba(184, 67, 47, 0.14)' : 'rgba(217, 150, 43, 0.14)';
    ctx.fill();
    ctx.clip();
    // Diagonal hatching across the region's screen box.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of o.polygon) {
      const q = f.toScreen(p.x, p.z);
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
    const gap = Math.max(4, 6 * unit);
    ctx.strokeStyle = o.kind === 'ob' ? 'rgba(184, 67, 47, 0.55)' : 'rgba(217, 150, 43, 0.6)';
    ctx.lineWidth = Math.max(1, 0.9 * unit);
    ctx.beginPath();
    for (let k = minX - (maxY - minY); k < maxX; k += gap) {
      ctx.moveTo(k, maxY);
      ctx.lineTo(k + (maxY - minY), minY);
    }
    ctx.stroke();
    ctx.restore();
    outline(ctx, f, o.polygon, color, unit);
  }
}

/** The line itself: the color over a paper halo, so it reads on any ground. */
function outline(ctx: CanvasRenderingContext2D, f: MapFrame, poly: Vec2[], color: string, unit: number): void {
  polyPath(ctx, f, poly);
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = Math.max(2, 2.6 * unit);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, 1.5 * unit);
  ctx.stroke();
}

const WALL_INK: Record<WallKind, string> = { brick: '#5B3328', stone: '#46433F', railing: '#222426', post: '#222426', log: '#4E3B28' };

/**
 * Walls as firm dark lines with their openings left as gaps (a lintel over a doorway and the wall
 * under a window are both left out), posts as dots, and standing stones and piers as small squares.
 */
function drawWalls(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  if (world.walls.length === 0) return;
  // A wall's full height and its box count tell its runs from its openings and its pillars.
  const top = new Map<number, number>();
  const count = new Map<number, number>();
  for (const b of world.walls) {
    top.set(b.wall, Math.max(top.get(b.wall) ?? 0, b.top));
    count.set(b.wall, (count.get(b.wall) ?? 0) + 1);
  }
  const runs: WallBox[] = [];
  const pillars: WallBox[] = [];
  for (const b of world.walls) {
    if (count.get(b.wall) === 1 && Math.abs(b.halfLength - b.halfThickness) < 1e-9) pillars.push(b);
    else if (b.bottom === 0 && b.top >= (top.get(b.wall) ?? 0)) runs.push(b);
  }
  const width = (b: WallBox) => {
    const t = 2 * b.halfThickness * f.scale;
    return b.kind === 'railing' ? Math.max(1.1, 1.05 * unit, t) : Math.max(1.6, 1.6 * unit, t);
  };
  const seg = (b: WallBox) => {
    const d = headingToDir(b.heading);
    const a = f.toScreen(b.x - d.x * b.halfLength, b.z - d.z * b.halfLength);
    const c = f.toScreen(b.x + d.x * b.halfLength, b.z + d.z * b.halfLength);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(c.x, c.y);
  };
  // One stroke per wall, so the boxes of a run join without seams.
  const byWall = new Map<number, WallBox[]>();
  for (const b of runs) {
    let list = byWall.get(b.wall);
    if (!list) byWall.set(b.wall, (list = []));
    list.push(b);
  }
  ctx.save();
  ctx.lineCap = 'butt';
  // Halos first, so no halo covers a neighbor's line.
  ctx.strokeStyle = 'rgba(250, 249, 246, 0.7)';
  for (const list of byWall.values()) {
    ctx.beginPath();
    for (const b of list) seg(b);
    ctx.lineWidth = width(list[0]) + Math.max(1.2, 1.1 * unit);
    ctx.stroke();
  }
  for (const list of byWall.values()) {
    ctx.beginPath();
    for (const b of list) seg(b);
    ctx.lineWidth = width(list[0]);
    ctx.strokeStyle = WALL_INK[list[0].kind];
    ctx.stroke();
  }
  for (const b of pillars) {
    const p = f.toScreen(b.x, b.z);
    ctx.beginPath();
    if (b.kind === 'post') {
      ctx.arc(p.x, p.y, Math.max(1.8, 1.9 * unit, b.halfThickness * f.scale), 0, Math.PI * 2);
    } else {
      const h = Math.max(2, 2.1 * unit, b.halfThickness * f.scale);
      ctx.rect(p.x - h, p.y - h, 2 * h, 2 * h);
    }
    ctx.fillStyle = WALL_INK[b.kind];
    ctx.fill();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(0.8, 0.8 * unit);
    ctx.stroke();
  }
  ctx.restore();
}

const BOUNDS_RUNS = new WeakMap<HoleWorld, Vec2[][] | null>();

/**
 * The bounds' edge in runs over dry ground, or null when it is dry all round. The sea and a creek
 * running on past the bounds have no fence: a ruled line across open water read as a drawing error.
 * Found once per hole (the HUD redraws the map on every aim change).
 */
function dryBoundsRuns(world: HoleWorld): Vec2[][] | null {
  if (BOUNDS_RUNS.has(world)) return BOUNDS_RUNS.get(world)!;
  const b = world.bounds;
  const corners = [{ x: b.minX, z: b.minZ }, { x: b.maxX, z: b.minZ }, { x: b.maxX, z: b.maxZ }, { x: b.minX, z: b.maxZ }];
  const pts: Vec2[] = [];
  const dry: boolean[] = [];
  for (let e = 0; e < 4; e++) {
    const a = corners[e], c = corners[(e + 1) % 4];
    const n = Math.max(1, Math.ceil(Math.hypot(c.x - a.x, c.z - a.z) / 2));
    for (let i = 0; i < n; i++) {
      const x = a.x + ((c.x - a.x) * i) / n, z = a.z + ((c.z - a.z) * i) / n;
      pts.push({ x, z });
      dry.push(!(world.waterLevelAt(x, z) > -Infinity));
    }
  }
  const start = dry.indexOf(false);
  let runs: Vec2[][] | null = null;
  if (start >= 0) {
    runs = [];
    let run: Vec2[] | null = null;
    // From a wet point once round, so no run is split where the loop closes.
    for (let j = 1; j <= pts.length; j++) {
      const i = (start + j) % pts.length;
      if (dry[i]) {
        if (!run) { run = []; runs.push(run); }
        run.push(pts[i]);
      } else run = null;
    }
  }
  BOUNDS_RUNS.set(world, runs);
  return runs;
}

function drawBoundsVeil(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  const b = world.bounds;
  const runs = dryBoundsRuns(world);
  if (!runs) polyPath(ctx, f, [{ x: b.minX, z: b.minZ }, { x: b.maxX, z: b.minZ }, { x: b.maxX, z: b.maxZ }, { x: b.minX, z: b.maxZ }]);
  else {
    ctx.beginPath();
    for (const run of runs) {
      if (run.length < 2) continue;
      run.forEach((p, i) => {
        const q = f.toScreen(p.x, p.z);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
    }
  }
  ctx.strokeStyle = 'rgba(52, 50, 49, 0.55)';
  ctx.lineWidth = Math.max(1, unit);
  ctx.setLineDash([4 * unit, 3 * unit]);
  ctx.stroke();
  ctx.setLineDash([]);
}

function teePoly(t: { x: number; z: number; heading: number; width: number; length: number }): Vec2[] {
  const d = headingToDir(t.heading);
  const rx = -d.z, rz = d.x;
  const hl = t.length / 2, hw = t.width / 2;
  return [
    { x: t.x + d.x * hl + rx * hw, z: t.z + d.z * hl + rz * hw },
    { x: t.x + d.x * hl - rx * hw, z: t.z + d.z * hl - rz * hw },
    { x: t.x - d.x * hl - rx * hw, z: t.z - d.z * hl - rz * hw },
    { x: t.x - d.x * hl + rx * hw, z: t.z - d.z * hl + rz * hw },
  ];
}

function drawTees(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number, which: 'pro' | 'am'): void {
  const order: ('pro' | 'am')[] = which === 'pro' ? ['am', 'pro'] : ['pro', 'am'];
  for (const id of order) {
    const t = world.tees[id];
    const active = id === which;
    // Keep pads readable on small maps.
    const grow = Math.max(1, (4.5 * unit) / (t.length * f.scale));
    polyPath(ctx, f, teePoly({ ...t, width: t.width * grow, length: t.length * grow }));
    ctx.fillStyle = active ? '#E4DDCC' : 'rgba(214, 208, 194, 0.8)';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = active ? Math.max(1.2, 1.4 * unit) : Math.max(0.8, 0.8 * unit);
    ctx.stroke();
  }
}

function drawBasket(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  const p = f.toScreen(world.basket.x, world.basket.z);
  if (f.scale >= 1.2) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 10 * f.scale, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(250, 249, 246, 0.6)';
    ctx.lineWidth = Math.max(1, unit * 0.9);
    ctx.setLineDash([3 * unit, 3 * unit]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const r = Math.max(3.5, 4 * unit, 0.9 * f.scale);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = PAPER;
  ctx.fill();
  ctx.lineWidth = Math.max(1.4, 1.5 * unit);
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 0.38, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();
}

function arrow(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, head: number): void {
  const a = Math.atan2(y1 - y0, x1 - x0);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.moveTo(x1 - Math.cos(a - 0.5) * head, y1 - Math.sin(a - 0.5) * head);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x1 - Math.cos(a + 0.5) * head, y1 - Math.sin(a + 0.5) * head);
}

function drawMandos(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  for (const m of world.mandos) {
    const a = f.toScreen(m.missLine[0].x, m.missLine[0].z);
    const b = f.toScreen(m.missLine[1].x, m.missLine[1].z);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(2.5, 3 * unit);
    ctx.stroke();
    ctx.strokeStyle = OB_RED;
    ctx.lineWidth = Math.max(1.4, 1.6 * unit);
    ctx.stroke();
    // Direction of play at the post is perpendicular to the miss line.
    const lx = b.x - a.x, ly = b.y - a.y;
    const len = Math.hypot(lx, ly) || 1;
    const sideX = -lx / len, sideY = -ly / len;
    let fx = -sideY, fy = sideX;
    // Point the arrow away from the tee.
    const tee = f.toScreen(world.tees.pro.x, world.tees.pro.z);
    if ((a.x - tee.x) * fx + (a.y - tee.y) * fy < 0) { fx = -fx; fy = -fy; }
    const off = Math.max(6, 7 * unit);
    const al = Math.max(10, 12 * unit);
    const cx = a.x + sideX * off, cy = a.y + sideY * off;
    arrow(ctx, cx - fx * al * 0.5, cy - fy * al * 0.5, cx + fx * al * 0.5, cy + fy * al * 0.5, Math.max(4, 4.5 * unit));
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2.6, 3.2 * unit);
    ctx.stroke();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(1.3, 1.6 * unit);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(a.x, a.y, Math.max(2.5, 2.8 * unit), 0, Math.PI * 2);
    ctx.fillStyle = OB_RED;
    ctx.fill();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(1, unit);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }
}

function drawDropZones(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  const zones: Vec3[] = [];
  if (world.dropZone) zones.push(world.dropZone);
  for (const m of world.mandos) if (m.dropZone) zones.push(m.dropZone);
  for (const z of zones) {
    const p = f.toScreen(z.x, z.z);
    const r = Math.max(4, 4.5 * unit, 1.5 * f.scale);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(52, 50, 49, 0.55)';
    ctx.fill();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(1.2, 1.3 * unit);
    ctx.setLineDash([2.5 * unit, 2 * unit]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (r >= 7) {
      ctx.fillStyle = PAPER;
      ctx.font = `${Math.round(r * 0.95)}px ${SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('DZ', p.x, p.y + 0.5);
    }
  }
}

const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

function drawScale(ctx: CanvasRenderingContext2D, f: MapFrame, unit: number, units: 'ft' | 'm'): void {
  const perUnit = units === 'ft' ? 0.3048 : 1;
  const want = (f.width * 0.24) / f.scale / perUnit;
  const steps = units === 'ft' ? [10, 25, 50, 100, 150, 200, 250, 500, 1000] : [5, 10, 20, 25, 50, 75, 100, 150, 200, 250, 500];
  let len = steps[0];
  for (const s of steps) if (s <= want) len = s;
  const px = len * perUnit * f.scale;
  const fs = Math.round(Math.min(14, Math.max(10, 8 + 2.5 * unit)));
  const x0 = f.x + Math.max(8, 8 * unit);
  const y0 = f.y + f.height - Math.max(8, 8 * unit);
  const bh = Math.max(3, Math.min(5, 2.5 * unit));
  ctx.fillStyle = 'rgba(250, 249, 246, 0.82)';
  ctx.fillRect(x0 - 5, y0 - bh - fs - 7, px + 10, bh + fs + 12);
  ctx.fillStyle = INK;
  ctx.fillRect(x0, y0 - bh, px / 2, bh);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 + 0.5, y0 - bh + 0.5, px - 1, bh - 1);
  ctx.font = `${fs}px ${SERIF}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(formatDistance(len * perUnit, units), x0, y0 - bh - 3);
}

function drawLies(ctx: CanvasRenderingContext2D, f: MapFrame, unit: number, lies: { position: Vec3; color: string }[]): void {
  for (const l of lies) {
    const p = f.toScreen(l.position.x, l.position.z);
    const r = Math.max(4, 4.5 * unit, 1.2 * f.scale);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = l.color;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1.4, 1.6 * unit);
    ctx.stroke();
  }
}

function drawAim(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number, aim: NonNullable<HoleMapOptions['aim']>): void {
  const d = headingToDir(aim.heading);
  const len = aim.landing
    ? Math.hypot(aim.landing.x - aim.from.x, aim.landing.z - aim.from.z)
    : Math.min(120, Math.max(30, Math.hypot(world.basket.x - aim.from.x, world.basket.z - aim.from.z)));
  const a = f.toScreen(aim.from.x, aim.from.z);
  const end = aim.landing ?? { x: aim.from.x + d.x * len, z: aim.from.z + d.z * len };
  const b = f.toScreen(end.x, end.z);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = 'rgba(52, 50, 49, 0.7)';
  ctx.lineWidth = Math.max(3, 3.4 * unit);
  ctx.stroke();
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = Math.max(1.5, 1.7 * unit);
  ctx.setLineDash([5 * unit, 4 * unit]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  if (aim.landing) {
    const r = Math.max(5, 5 * unit, 4 * f.scale);
    ctx.beginPath();
    ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(52, 50, 49, 0.7)';
    ctx.lineWidth = Math.max(3, 3.4 * unit);
    ctx.stroke();
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(1.5, 1.7 * unit);
    ctx.stroke();
  }
}

/** Draw a top-down map of a hole. */
export function drawHoleMap(ctx: CanvasRenderingContext2D, world: HoleWorld, opts: HoleMapOptions): void {
  const cw = ctx.canvas?.width ?? 300;
  const ch = ctx.canvas?.height ?? 300;
  const f = holeMapFrame(world, opts, cw, ch);
  // Lines and marks scale gently with the map so 200 px and 900 px both read.
  const unit = Math.max(0.75, Math.min(2.2, Math.min(f.width, f.height) / 320));
  ctx.save();
  ctx.beginPath();
  ctx.rect(f.x, f.y, f.width, f.height);
  ctx.clip();
  paintGround(ctx, world, f, Math.max(0.25, opts.pixelRatio ?? 1));
  drawBoundsVeil(ctx, world, f, unit);
  if (opts.showTrees !== false) drawTrees(ctx, world, f, unit);
  // OB sits above the canopy: a line under the trees would be lost.
  if (opts.showOb !== false) drawOb(ctx, world, f, unit);
  // Rocks above the canopy dots so outcrops stay visible.
  ctx.fillStyle = 'rgba(132, 124, 116, 0.95)';
  ctx.strokeStyle = 'rgba(52, 50, 49, 0.6)';
  ctx.lineWidth = Math.max(0.6, 0.6 * unit);
  for (const r of world.rocks) {
    const p = f.toScreen(r.x, r.z);
    const rad = Math.max(0.8, r.radius * f.scale);
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
    if (rad > 2) ctx.stroke();
  }
  drawWalls(ctx, world, f, unit);
  drawTees(ctx, world, f, unit, opts.tee ?? 'pro');
  drawMandos(ctx, world, f, unit);
  drawDropZones(ctx, world, f, unit);
  drawBasket(ctx, world, f, unit);
  if (opts.aim) drawAim(ctx, world, f, unit, opts.aim);
  if (opts.lies?.length) drawLies(ctx, f, unit, opts.lies);
  if (opts.showScale !== false) drawScale(ctx, f, unit, opts.units ?? 'm');
  ctx.restore();
}
