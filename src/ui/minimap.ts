/**
 * Hole maps for the HUD and the Setup course card. The course module draws the real thing; these
 * fallbacks keep the screen useful while it is missing or failing.
 */
import { surfaceCode } from '../core/constants';
import { headingToDir } from '../core/math';
import type { CourseDef, HoleDef, HoleWorld, Vec2, Vec3, WallBox, WallKind } from '../core/types';
import { COLORS } from './meter';

export interface MapLies {
  lies: { position: Vec3; color: string }[];
  aim: { from: Vec3; heading: number; landing: Vec3 | null } | null;
}

let courseMapBroken = false;
type DrawHoleMap = typeof import('../course').drawHoleMap;
type CacheGround = typeof import('../course').cacheHoleMapGroundSteps;
let courseDraw: DrawHoleMap | null = null;
let courseGround: CacheGround | null = null;
let courseLoad: Promise<boolean> | null = null;

/**
 * Loads the course module's drawHoleMap. Dynamic, so a course module that fails to load costs the
 * HUD its fancy map and nothing else. Resolves true once the real drawing is available.
 */
export function loadCourseMap(): Promise<boolean> {
  courseLoad ??= import('../course').then(
    (m) => {
      courseDraw = m.drawHoleMap;
      courseGround = m.cacheHoleMapGroundSteps;
      return true;
    },
    (err) => {
      console.warn('The course module did not load; the HUD map uses its plain drawing.', err);
      return false;
    },
  );
  return courseLoad;
}

function mapOptions(canvas: HTMLCanvasElement, extra: MapLies, units: 'ft' | 'm') {
  return {
    width: canvas.width,
    height: canvas.height,
    padding: Math.round(canvas.width * 0.06),
    teeUp: true,
    showTrees: true,
    showOb: true,
    lies: extra.lies,
    aim: extra.aim,
    units,
  };
}

/**
 * The ground the next drawWorldMap of this world at this canvas size will need, painted ahead a few
 * rows per step. Null when the course module is not in yet (the draw then paints its own).
 */
export function prepareWorldMap(canvas: HTMLCanvasElement, world: HoleWorld, extra: MapLies): Generator<void, void, void> | null {
  if (!courseGround || courseMapBroken) return null;
  return courseGround(world, mapOptions(canvas, extra, 'm'), canvas.width, canvas.height);
}

/** Draws into a canvas already sized for the device pixel ratio. Returns false when it fell back. */
export function drawWorldMap(
  canvas: HTMLCanvasElement,
  world: HoleWorld,
  extra: MapLies,
  units: 'ft' | 'm',
): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!courseDraw) void loadCourseMap();
  if (courseDraw && !courseMapBroken) {
    try {
      ctx.save();
      courseDraw(ctx, world, mapOptions(canvas, extra, units));
      ctx.restore();
      return true;
    } catch (err) {
      ctx.restore();
      // A stub throws every time; say so once, then stop paying for the throw.
      if (String(err).includes('not implemented')) courseMapBroken = true;
      else console.warn('drawHoleMap failed; using the plain map.', err);
    }
  }
  fallbackWorldMap(ctx, canvas.width, canvas.height, world, extra);
  return false;
}

interface Frame {
  cx: number;
  cz: number;
  s: number;
  rot: number;
  ox: number;
  oy: number;
}

/** Tee at the bottom, basket at the top, uniform scale. */
function frameFor(points: { x: number; z: number }[], tee: { x: number; z: number }, basket: { x: number; z: number }, w: number, hgt: number, pad: number): Frame {
  // Rotate so the tee-to-basket line points up the screen.
  const rot = Math.atan2(basket.x - tee.x, -(basket.z - tee.z));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  for (const p of points) {
    const rx = p.x * c - p.z * s;
    const ry = p.x * s + p.z * c;
    minX = Math.min(minX, rx);
    maxX = Math.max(maxX, rx);
    minY = Math.min(minY, ry);
    maxY = Math.max(maxY, ry);
  }
  const spanX = Math.max(10, maxX - minX);
  const spanY = Math.max(10, maxY - minY);
  const sc = Math.min((w - pad * 2) / spanX, (hgt - pad * 2) / spanY);
  return { cx: (minX + maxX) / 2, cz: (minY + maxY) / 2, s: sc, rot, ox: w / 2, oy: hgt / 2 };
}

function project(f: Frame, x: number, z: number): [number, number] {
  const c = Math.cos(-f.rot);
  const s = Math.sin(-f.rot);
  const rx = x * c - z * s;
  const ry = x * s + z * c;
  return [f.ox + (rx - f.cx) * f.s, f.oy + (ry - f.cz) * f.s];
}

function drawFairway(ctx: CanvasRenderingContext2D, f: Frame, pts: { x: number; z: number; w: number }[]): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Each segment at its own width keeps the drawing honest without a polygon builder.
  for (let i = 1; i < pts.length; i++) {
    const a = project(f, pts[i - 1].x, pts[i - 1].z);
    const b = project(f, pts[i].x, pts[i].z);
    ctx.strokeStyle = '#5f7f45';
    ctx.lineWidth = Math.max(4, (pts[i - 1].w + pts[i].w) * f.s);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
  ctx.strokeStyle = COLORS.paper;
  ctx.lineWidth = Math.max(1.5, f.s * 0.6);
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  pts.forEach((p, i) => {
    const q = project(f, p.x, p.z);
    if (i === 0) ctx.moveTo(q[0], q[1]);
    else ctx.lineTo(q[0], q[1]);
  });
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawEnds(ctx: CanvasRenderingContext2D, f: Frame, tee: { x: number; z: number }, basket: { x: number; z: number }, size: number): void {
  const t = project(f, tee.x, tee.z);
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(t[0] - size, t[1] - size * 0.6, size * 2, size * 1.2);
  const b = project(f, basket.x, basket.z);
  ctx.fillStyle = COLORS.ink;
  ctx.strokeStyle = COLORS.paper;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(b[0], b[1], size, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COLORS.lime;
  ctx.beginPath();
  ctx.arc(b[0], b[1], size * 0.45, 0, Math.PI * 2);
  ctx.fill();
}

/* Walls and paving read as they do on the course module's map: dark runs over a pale halo, and
 * paving as a ruled pale strip. */
const PAVING = '#c4b69c';
const WALL_INK: Record<WallKind, string> = { brick: '#5B3328', stone: '#46433F', railing: '#222426', post: '#222426', log: '#4E3B28' };
const WALL_HALO = 'rgba(250, 249, 246, 0.7)';
const PATH_CODE = surfaceCode('path');

/** Paved row runs of a world's raster as (x, z, length) in meters, found once per world. */
const pavedRuns = new WeakMap<HoleWorld, Float32Array>();

function pavedRunsOf(world: HoleWorld): Float32Array {
  let runs = pavedRuns.get(world);
  if (runs) return runs;
  const g = world.grid;
  const out: number[] = [];
  for (let r = 0; r < g.rows; r++) {
    let start = -1;
    for (let col = 0; col <= g.cols; col++) {
      const on = col < g.cols && g.surface[r * g.cols + col] === PATH_CODE;
      if (on && start < 0) start = col;
      else if (!on && start >= 0) {
        out.push(g.originX + start * g.cell, g.originZ + r * g.cell, (col - start) * g.cell);
        start = -1;
      }
    }
  }
  runs = new Float32Array(out);
  pavedRuns.set(world, runs);
  return runs;
}

/** Paving from the world's raster, drawn in world meters through the frame. */
function drawPavedCells(ctx: CanvasRenderingContext2D, f: Frame, world: HoleWorld): void {
  const runs = pavedRunsOf(world);
  if (runs.length === 0) return;
  const cell = world.grid.cell;
  const c = Math.cos(-f.rot) * f.s;
  const sn = Math.sin(-f.rot) * f.s;
  ctx.save();
  ctx.transform(c, sn, -sn, c, f.ox - f.cx * f.s, f.oy - f.cz * f.s);
  ctx.fillStyle = PAVING;
  // A hair of overlap, so neighboring rows show no seams.
  for (let i = 0; i < runs.length; i += 3) ctx.fillRect(runs[i], runs[i + 1], runs[i + 2] + 0.05, cell + 0.05);
  ctx.restore();
}

function wallWidth(kind: WallKind, thickness: number, f: Frame, u: number): number {
  return Math.max(kind === 'railing' ? 1.2 : 1.8, kind === 'railing' ? u * 0.25 : u * 0.4, thickness * f.s);
}

function drawPillar(ctx: CanvasRenderingContext2D, f: Frame, kind: WallKind, x: number, z: number, half: number, u: number): void {
  const p = project(f, x, z);
  const r = Math.max(kind === 'post' ? 2 : 2.4, u * (kind === 'post' ? 0.45 : 0.55), half * f.s);
  ctx.beginPath();
  if (kind === 'post') ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  else ctx.rect(p[0] - r, p[1] - r, 2 * r, 2 * r);
  ctx.fillStyle = WALL_INK[kind];
  ctx.fill();
  ctx.strokeStyle = WALL_HALO;
  ctx.lineWidth = Math.max(1, u * 0.2);
  ctx.stroke();
}

/** The world's wall boxes: the solid runs as lines (lintels and the wall under a window left out, as gaps), pillars as marks. */
function drawWallBoxes(ctx: CanvasRenderingContext2D, f: Frame, walls: readonly WallBox[], u: number): void {
  if (walls.length === 0) return;
  const top = new Map<number, number>();
  const count = new Map<number, number>();
  for (const b of walls) {
    top.set(b.wall, Math.max(top.get(b.wall) ?? 0, b.top));
    count.set(b.wall, (count.get(b.wall) ?? 0) + 1);
  }
  ctx.save();
  ctx.lineCap = 'butt';
  for (const pass of [0, 1]) {
    for (const b of walls) {
      if (count.get(b.wall) === 1 && Math.abs(b.halfLength - b.halfThickness) < 1e-9) {
        if (pass === 1) drawPillar(ctx, f, b.kind, b.x, b.z, b.halfThickness, u);
        continue;
      }
      if (b.bottom !== 0 || b.top < (top.get(b.wall) ?? 0)) continue;
      const d = headingToDir(b.heading);
      const a = project(f, b.x - d.x * b.halfLength, b.z - d.z * b.halfLength);
      const e = project(f, b.x + d.x * b.halfLength, b.z + d.z * b.halfLength);
      const w = wallWidth(b.kind, b.halfThickness * 2, f, u);
      ctx.strokeStyle = pass === 0 ? WALL_HALO : WALL_INK[b.kind];
      ctx.lineWidth = pass === 0 ? w + Math.max(1.2, u * 0.3) : w;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

const WALL_THICKNESS: Record<WallKind, number> = { brick: 0.35, stone: 0.6, railing: 0.06, post: 0.14, log: 0.45 };

/** Calls `seg` for each stretch of a polyline outside the given [from, to] ranges (meters along it). */
function solidStretches(path: readonly Vec2[], gaps: readonly { from: number; to: number }[], seg: (a: Vec2, b: Vec2) => void): void {
  let along = 0;
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1];
    const q = path[i];
    const len = Math.hypot(q.x - p.x, q.z - p.z);
    if (len <= 0) continue;
    // Cut points of this segment, as fractions, from the gaps that overlap it.
    let t = 0;
    const cuts = gaps
      .filter((g) => g.to > along && g.from < along + len)
      .map((g) => [Math.max(0, (g.from - along) / len), Math.min(1, (g.to - along) / len)])
      .sort((x, y) => x[0] - y[0]);
    const at = (k: number): Vec2 => ({ x: p.x + (q.x - p.x) * k, z: p.z + (q.z - p.z) * k });
    for (const [a, b] of cuts) {
      if (a > t) seg(at(t), at(a));
      t = Math.max(t, b);
    }
    if (t < 1) seg(at(t), at(1));
    along += len;
  }
}

/** The authored walls of a hole, for the course card's plain map. Every opening is drawn as a gap. */
function drawWallDefs(ctx: CanvasRenderingContext2D, f: Frame, hole: HoleDef, u: number): void {
  const walls = hole.walls ?? [];
  if (walls.length === 0) return;
  ctx.save();
  ctx.lineCap = 'butt';
  for (const pass of [0, 1]) {
    for (const wall of walls) {
      const thick = wall.thickness ?? WALL_THICKNESS[wall.kind];
      if (wall.path.length === 1) {
        if (pass === 1) drawPillar(ctx, f, wall.kind, wall.path[0].x, wall.path[0].z, thick / 2, u);
        continue;
      }
      const w = wallWidth(wall.kind, thick, f, u);
      ctx.strokeStyle = pass === 0 ? WALL_HALO : WALL_INK[wall.kind];
      ctx.lineWidth = pass === 0 ? w + Math.max(1.2, u * 0.3) : w;
      ctx.beginPath();
      solidStretches(wall.path, wall.openings ?? [], (a, b) => {
        const pa = project(f, a.x, a.z);
        const pb = project(f, b.x, b.z);
        ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
      });
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawPavingDefs(ctx: CanvasRenderingContext2D, f: Frame, hole: HoleDef): void {
  ctx.save();
  ctx.strokeStyle = PAVING;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const strip of hole.paving ?? []) {
    if (strip.path.length < 2) continue;
    ctx.lineWidth = Math.max(1.5, strip.width * f.s);
    ctx.beginPath();
    strip.path.forEach((p, i) => {
      const q = project(f, p.x, p.z);
      if (i === 0) ctx.moveTo(q[0], q[1]);
      else ctx.lineTo(q[0], q[1]);
    });
    ctx.stroke();
  }
  ctx.restore();
}

export function fallbackWorldMap(ctx: CanvasRenderingContext2D, w: number, hgt: number, world: HoleWorld, extra: MapLies): void {
  ctx.fillStyle = '#3d4a33';
  ctx.fillRect(0, 0, w, hgt);
  const tee = world.tees.pro;
  const pts = world.path.map((p, i) => ({ x: p.x, z: p.z, w: world.pathHalfWidth[i] ?? 8 }));
  const f = frameFor(pts.length ? pts : [tee, world.basket], tee, world.basket, w, hgt, Math.max(14, w * 0.1));
  for (const tr of world.trees) {
    const p = project(f, tr.x, tr.z);
    ctx.fillStyle = '#26301f';
    ctx.beginPath();
    ctx.arc(p[0], p[1], Math.max(1.5, tr.canopyRadius * f.s * 0.7), 0, Math.PI * 2);
    ctx.fill();
  }
  drawFairway(ctx, f, pts);
  drawPavedCells(ctx, f, world);
  const u = Math.max(4, w / 40);
  drawWallBoxes(ctx, f, world.walls, u);
  drawEnds(ctx, f, tee, world.basket, u);
  if (extra.aim) {
    const a = project(f, extra.aim.from.x, extra.aim.from.z);
    let end: [number, number];
    if (extra.aim.landing) end = project(f, extra.aim.landing.x, extra.aim.landing.z);
    else {
      const d = headingToDir(extra.aim.heading);
      end = project(f, extra.aim.from.x + d.x * 60, extra.aim.from.z + d.z * 60);
    }
    ctx.strokeStyle = COLORS.lime;
    ctx.lineWidth = Math.max(2, u * 0.5);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(end[0], end[1]);
    ctx.stroke();
    if (extra.aim.landing) {
      ctx.beginPath();
      ctx.arc(end[0], end[1], u * 1.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  for (const l of extra.lies) {
    const p = project(f, l.position.x, l.position.z);
    ctx.fillStyle = COLORS.ink;
    ctx.beginPath();
    ctx.arc(p[0], p[1], u * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = l.color;
    ctx.beginPath();
    ctx.arc(p[0], p[1], u * 0.65, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** The course card's map: the course module's drawing through deps, else the authoring path. */
export function drawCourseCardMap(
  canvas: HTMLCanvasElement,
  course: CourseDef,
  holeNumber: number,
  depsDraw: ((canvas: HTMLCanvasElement, courseId: string, holeNumber: number) => void) | null,
): void {
  if (depsDraw) {
    try {
      depsDraw(canvas, course.id, holeNumber);
      return;
    } catch {
      // Fall back below.
    }
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const w = canvas.width;
  const hgt = canvas.height;
  ctx.fillStyle = '#3d4a33';
  ctx.fillRect(0, 0, w, hgt);
  const hole = course.holes.find((x) => x.number === holeNumber) ?? course.holes[0];
  if (!hole || hole.path.length < 2) return;
  const pts = hole.path.map((p) => ({ x: p.x, z: p.z, w: p.w }));
  const f = frameFor(pts, pts[0], pts[pts.length - 1], w, hgt, Math.max(16, w * 0.08));
  for (const water of hole.water ?? []) {
    ctx.fillStyle = '#2f5d73';
    if (water.polygon && water.polygon.length > 2) {
      ctx.beginPath();
      water.polygon.forEach((p, i) => {
        const q = project(f, p.x, p.z);
        if (i === 0) ctx.moveTo(q[0], q[1]);
        else ctx.lineTo(q[0], q[1]);
      });
      ctx.closePath();
      ctx.fill();
    } else if (water.path && water.path.length > 1) {
      ctx.strokeStyle = '#2f5d73';
      ctx.lineWidth = Math.max(3, (water.width ?? 4) * f.s);
      ctx.beginPath();
      water.path.forEach((p, i) => {
        const q = project(f, p.x, p.z);
        if (i === 0) ctx.moveTo(q[0], q[1]);
        else ctx.lineTo(q[0], q[1]);
      });
      ctx.stroke();
    }
  }
  drawFairway(ctx, f, pts);
  drawPavingDefs(ctx, f, hole);
  const u = Math.max(5, w / 36);
  drawWallDefs(ctx, f, hole, u);
  drawEnds(ctx, f, pts[0], pts[pts.length - 1], u);
}
