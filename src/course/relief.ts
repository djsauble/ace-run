/**
 * Shaded relief with contour lines, or a slope map, so course designers can judge terrain shape.
 * Same framing as drawHoleMap; draws into any CanvasRenderingContext2D.
 */
import { SURFACE_TYPES } from '../core/constants';
import type { HoleWorld, Vec2 } from '../core/types';
import { holeMapFrame, type HoleMapOptions, type MapFrame } from './holemap';
import { worldInternals } from './world';

export interface ReliefMapOptions extends Pick<HoleMapOptions, 'width' | 'height' | 'padding' | 'teeUp' | 'x' | 'y' | 'pixelRatio' | 'fit' | 'tee'> {
  /** 'relief': hypsometric tint, hillshade, and contours. 'slope': ground slope classes. */
  mode?: 'relief' | 'slope';
  /** Contour spacing (m). Chosen from the relief when omitted. */
  interval?: number;
  showTrees?: boolean;
  /** Fairway edges, centerline, tees, basket, and labels. Default true. */
  overlay?: boolean;
}

export interface ReliefInfo {
  min: number;
  max: number;
  interval: number;
  frame: MapFrame;
}

/** Slope classes for the slope map, in degrees, with their colors. */
export const SLOPE_CLASSES: { max: number; color: [number, number, number]; label: string }[] = [
  { max: 3, color: [196, 214, 170], label: 'under 3°' },
  { max: 8, color: [222, 222, 150], label: '3–8°' },
  { max: 15, color: [236, 192, 112], label: '8–15°' },
  { max: 25, color: [222, 130, 80], label: '15–25°' },
  { max: 35, color: [186, 70, 60], label: '25–35°' },
  { max: 90, color: [112, 40, 70], label: 'over 35°' },
];

const RAMP: [number, [number, number, number]][] = [
  [0, [70, 112, 88]],
  [0.25, [124, 154, 100]],
  [0.5, [198, 196, 140]],
  [0.75, [190, 150, 104]],
  [1, [236, 226, 214]],
];

function ramp(t: number, out: number[]): void {
  t = Math.max(0, Math.min(1, t));
  for (let k = 1; k < RAMP.length; k++) {
    if (t <= RAMP[k][0]) {
      const [t0, a] = RAMP[k - 1];
      const [t1, b] = RAMP[k];
      const u = (t - t0) / (t1 - t0);
      out[0] = a[0] + (b[0] - a[0]) * u;
      out[1] = a[1] + (b[1] - a[1]) * u;
      out[2] = a[2] + (b[2] - a[2]) * u;
      return;
    }
  }
}

export function pickInterval(range: number): number {
  if (range < 4) return 0.25;
  if (range < 8) return 0.5;
  if (range < 18) return 1;
  if (range < 45) return 2;
  return 5;
}

export function drawReliefMap(ctx: CanvasRenderingContext2D, world: HoleWorld, opts: ReliefMapOptions): ReliefInfo {
  const cw = ctx.canvas?.width ?? 300;
  const ch = ctx.canvas?.height ?? 300;
  const f = holeMapFrame(world, { ...opts, fit: opts.fit ?? 'bounds' }, cw, ch);
  const g = world.grid;
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < g.heights.length; i++) {
    const h = g.heights[i];
    if (h < min) min = h;
    if (h > max) max = h;
  }
  const interval = opts.interval ?? pickInterval(max - min);
  const info: ReliefInfo = { min, max, interval, frame: f };
  const unit = Math.max(0.75, Math.min(2.2, Math.min(f.width, f.height) / 320));
  ctx.save();
  ctx.beginPath();
  ctx.rect(f.x, f.y, f.width, f.height);
  ctx.clip();
  if (typeof ctx.createImageData === 'function') paint(ctx, world, f, opts, info);
  if (opts.showTrees) {
    ctx.fillStyle = 'rgba(30, 44, 30, 0.45)';
    for (const t of world.trees) {
      if (t.archetype === 'shrub') continue;
      const p = f.toScreen(t.x, t.z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.8, t.trunkRadius * 2 * f.scale), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (opts.overlay !== false) overlay(ctx, world, f, unit);
  ctx.restore();
  return info;
}

function paint(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, opts: ReliefMapOptions, info: ReliefInfo): void {
  const pr = Math.max(0.25, opts.pixelRatio ?? 1);
  const w = Math.max(1, Math.round(f.width * pr));
  const h = Math.max(1, Math.round(f.height * pr));
  const g = world.grid;
  const b = world.bounds;
  const internals = worldInternals(world);
  const slopeMode = opts.mode === 'slope';
  const hs = new Float32Array(w * h);
  const inb = new Uint8Array(w * h);
  const wet = new Uint8Array(w * h);
  const c = Math.cos(f.rot), s = Math.sin(f.rot);
  const p0 = f.toWorld(f.x, f.y);
  const ux = c / f.scale / pr, uz = s / f.scale / pr;
  const vx = -s / f.scale / pr, vz = c / f.scale / pr;
  const waterCode = SURFACE_TYPES.indexOf('water');
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = p0.x + ux * (i + 0.5) + vx * (j + 0.5);
      const z = p0.z + uz * (i + 0.5) + vz * (j + 0.5);
      const k = j * w + i;
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) {
        hs[k] = internals ? internals.heightFn(x, z) : world.heightAt(x, z);
        continue;
      }
      inb[k] = 1;
      hs[k] = world.heightAt(x, z);
      const ni = Math.round((z - g.originZ) / g.cell) * g.cols + Math.round((x - g.originX) / g.cell);
      if (g.surface[ni] === waterCode) wet[k] = 1;
    }
  }
  const img = ctx.createImageData(w, h);
  const data = img.data;
  const lx = -0.55, ly = 0.7, lz = -0.45;
  const ll = Math.hypot(lx, ly, lz);
  // Light in screen space; the gradient below is measured in screen pixels, so it stays upper left.
  const mpp = 1 / (f.scale * pr);
  const range = Math.max(0.5, info.max - info.min);
  const col = [0, 0, 0];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      const hk = hs[k];
      const hr = hs[j * w + Math.min(w - 1, i + 1)];
      const hl = hs[j * w + Math.max(0, i - 1)];
      const hd = hs[Math.min(h - 1, j + 1) * w + i];
      const hu = hs[Math.max(0, j - 1) * w + i];
      const gx = (hr - hl) / (2 * mpp);
      const gy = (hd - hu) / (2 * mpp);
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const lam = ((-gx * lx + ly - gy * lz) * inv) / ll;
      const shade = 0.45 + 0.75 * Math.max(0, lam);
      if (slopeMode) {
        const deg = (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI;
        let cls = SLOPE_CLASSES[SLOPE_CLASSES.length - 1].color;
        for (const sc of SLOPE_CLASSES) if (deg < sc.max) { cls = sc.color; break; }
        const sh = 0.8 + 0.25 * Math.max(0, lam);
        col[0] = cls[0] * sh; col[1] = cls[1] * sh; col[2] = cls[2] * sh;
      } else {
        ramp((hk - info.min) / range, col);
        col[0] *= shade; col[1] *= shade; col[2] *= shade;
      }
      if (wet[k]) {
        col[0] = col[0] * 0.25 + 70 * 0.75;
        col[1] = col[1] * 0.25 + 120 * 0.75;
        col[2] = col[2] * 0.25 + 160 * 0.75;
      }
      // A contour runs between pixels whose heights fall in different bands.
      const band = Math.floor(hk / info.interval);
      const br = Math.floor(hr / info.interval);
      const bd = Math.floor(hd / info.interval);
      if (band !== br || band !== bd) {
        const level = Math.max(band, br, bd);
        const index = level % 5 === 0;
        const t = index ? 0.42 : 0.68;
        col[0] *= t; col[1] *= t; col[2] *= t;
      }
      if (!inb[k]) {
        col[0] = col[0] * 0.45 + 52 * 0.55;
        col[1] = col[1] * 0.45 + 50 * 0.55;
        col[2] = col[2] * 0.45 + 49 * 0.55;
      }
      const o = k * 4;
      data[o] = col[0];
      data[o + 1] = col[1];
      data[o + 2] = col[2];
      data[o + 3] = 255;
    }
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const oc = new OffscreenCanvas(w, h);
    const octx = oc.getContext('2d');
    if (octx) {
      octx.putImageData(img, 0, 0);
      ctx.drawImage(oc, f.x, f.y, f.width, f.height);
      return;
    }
  }
  ctx.putImageData(img, Math.round(f.x), Math.round(f.y));
}

function overlay(ctx: CanvasRenderingContext2D, world: HoleWorld, f: MapFrame, unit: number): void {
  const n = world.path.length;
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = world.path[Math.max(0, i - 1)];
    const b = world.path[Math.min(n - 1, i + 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const w = world.pathHalfWidth[i];
    const p = world.path[i];
    left.push({ x: p.x + (dz / len) * w, z: p.z - (dx / len) * w });
    right.push({ x: p.x - (dz / len) * w, z: p.z + (dx / len) * w });
  }
  const line = (pts: Vec2[]) => {
    ctx.beginPath();
    pts.forEach((p, i) => {
      const q = f.toScreen(p.x, p.z);
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    });
  };
  ctx.strokeStyle = 'rgba(250, 249, 246, 0.85)';
  ctx.lineWidth = Math.max(1, unit);
  line(left); ctx.stroke();
  line(right); ctx.stroke();
  ctx.setLineDash([4 * unit, 4 * unit]);
  ctx.strokeStyle = 'rgba(52, 50, 49, 0.8)';
  line(world.path); ctx.stroke();
  ctx.setLineDash([]);
  for (const wb of world.water) {
    ctx.beginPath();
    wb.polygon.forEach((p, i) => {
      const q = f.toScreen(p.x, p.z);
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
    ctx.strokeStyle = 'rgba(40, 80, 120, 0.9)';
    ctx.lineWidth = Math.max(1, 0.9 * unit);
    ctx.stroke();
  }
  for (const o of world.obRegions) {
    ctx.beginPath();
    o.polygon.forEach((p, i) => {
      const q = f.toScreen(p.x, p.z);
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
    ctx.strokeStyle = o.kind === 'ob' ? '#B8432F' : '#D9962B';
    ctx.lineWidth = Math.max(1.2, 1.4 * unit);
    ctx.stroke();
  }
  const fs = Math.round(Math.min(14, Math.max(10, 8 + 2.5 * unit)));
  ctx.font = `${fs}px "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`;
  ctx.textBaseline = 'middle';
  const label = (x: number, z: number, text: string, dx: number) => {
    const p = f.toScreen(x, z);
    ctx.textAlign = dx >= 0 ? 'left' : 'right';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(52, 50, 49, 0.85)';
    ctx.strokeText(text, p.x + dx, p.y);
    ctx.fillStyle = '#FAF9F6';
    ctx.fillText(text, p.x + dx, p.y);
  };
  const mark = (x: number, z: number, fill: string) => {
    const p = f.toScreen(x, z);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(3.5, 4 * unit), 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = '#343231';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  const fmt = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} m`;
  const tee = world.tees.pro;
  mark(tee.x, tee.z, '#E4DDCC');
  mark(world.tees.am.x, world.tees.am.z, 'rgba(228, 221, 204, 0.7)');
  mark(world.basket.x, world.basket.z, '#FAF9F6');
  const off = Math.max(8, 9 * unit);
  label(tee.x, tee.z, `Tee ${fmt(tee.y)}`, off);
  label(world.basket.x, world.basket.z, `Basket ${fmt(world.basket.y)}`, off);
}
