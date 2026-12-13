/**
 * Hole maps for the HUD and the Setup course card. The course module draws the real thing; these
 * fallbacks keep the screen useful while it is missing or failing.
 */
import { headingToDir } from '../core/math';
import type { CourseDef, HoleWorld, Vec3 } from '../core/types';
import { COLORS } from './meter';

export interface MapLies {
  lies: { position: Vec3; color: string }[];
  aim: { from: Vec3; heading: number; landing: Vec3 | null } | null;
}

let courseMapBroken = false;
type DrawHoleMap = typeof import('../course').drawHoleMap;
let courseDraw: DrawHoleMap | null = null;
let courseLoad: Promise<boolean> | null = null;

/**
 * Loads the course module's drawHoleMap. Dynamic, so a course module that fails to load costs the
 * HUD its fancy map and nothing else. Resolves true once the real drawing is available.
 */
export function loadCourseMap(): Promise<boolean> {
  courseLoad ??= import('../course').then(
    (m) => {
      courseDraw = m.drawHoleMap;
      return true;
    },
    (err) => {
      console.warn('The course module did not load; the HUD map uses its plain drawing.', err);
      return false;
    },
  );
  return courseLoad;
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
      courseDraw(ctx, world, {
        width: canvas.width,
        height: canvas.height,
        padding: Math.round(canvas.width * 0.06),
        teeUp: true,
        showTrees: true,
        showOb: true,
        lies: extra.lies,
        aim: extra.aim,
        units,
      });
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
  const u = Math.max(4, w / 40);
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
  drawEnds(ctx, f, pts[0], pts[pts.length - 1], Math.max(5, w / 36));
}
