/**
 * The swing meter (DESIGN §14). One horizontal track in power units: the release line at power 0
 * near the left end, power filling to the right, 100% to 115% the hatched overswing zone.
 *
 * One scale for the whole swing. The three-click needle runs from the lock notch through the line
 * to the shank point in one straight line, and the zones are drawn at that line's scale
 * (ScaledSwingState.markerScale), so a zone's width on the meter is its width in time and the
 * needle never changes speed or jumps on the way.
 *
 * The still parts draw on two canvases, under and over the power fill. The fill and the needle are
 * layers of their own that hud.ts moves by transform only.
 */
import type { SwingState } from '../core/types';
import type { ScaledSwingState } from '../input';

export const COLORS = { ink: '#343231', paper: '#FAF9F6', lime: '#32CD32', dim: '#8d8984' } as const;
const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

/** Track span in power units. The left margin holds late presses (marker up to +1.5). */
export const TRACK_MIN = -0.24;
export const TRACK_MAX = 1.15;
/** Power units per marker unit for a state that carries no scale (made by hand, in debug scenes). */
export const TIMING_SCALE = 0.14;
export const MARKER_LIMIT = 1.5;

export function powerToX(p: number, x0: number, w: number): number {
  return x0 + ((p - TRACK_MIN) / (TRACK_MAX - TRACK_MIN)) * w;
}

/** Track position (power units) of a marker value. Late (positive) is left of the line. */
export function markerToPower(marker: number, scale = TIMING_SCALE): number {
  return -marker * scale;
}

/** Fraction of the track, 0 at TRACK_MIN and 1 at TRACK_MAX. */
export function trackFraction(p: number): number {
  const f = (p - TRACK_MIN) / (TRACK_MAX - TRACK_MIN);
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

/**
 * Power units per marker unit for this swing, or null while the zones have no size yet (before the
 * lock). States the controllers make always say; one without the field (made by hand, in debug
 * scenes) is drawn at the fixed TIMING_SCALE.
 */
export function markerScaleOf(s: SwingState): number | null {
  const k = (s as Partial<ScaledSwingState>).markerScale;
  return k === undefined ? TIMING_SCALE : k;
}

/**
 * Where the needle sits on the power scale. Inside the timing range the marker places it; beyond
 * it (far from the line) `power` carries the same straight run. The two agree where both hold, so
 * the needle never changes speed or jumps as it enters the window.
 */
export function needlePower(s: SwingState): number {
  const k = markerScaleOf(s);
  if (k !== null && s.marker !== null && s.marker > -MARKER_LIMIT) return markerToPower(s.marker, k);
  return s.power;
}

/** The power fill: the climbing marker, then the locked power. */
export function fillPower(s: SwingState): number {
  return s.lockedPower ?? s.power;
}

/** The meter's still parts. Compared field by field so an unchanged swing costs no draw. */
export interface MeterFrame {
  locked: number | null;
  /** Power units per marker unit for the zones. Null hides them. */
  scale: number | null;
  perfect: number;
  good: number;
  target: number | null;
}

export function sameFrame(a: MeterFrame, b: MeterFrame): boolean {
  return a.locked === b.locked && a.scale === b.scale && a.perfect === b.perfect && a.good === b.good && a.target === b.target;
}

/** Track geometry in CSS pixels for a meter box of w × h. The layers and both canvases share it. */
export interface MeterGeom {
  w: number;
  h: number;
  padX: number;
  tw: number;
  top: number;
  th: number;
  fillH: number;
}

/**
 * Room above the track: the caddie label's lane on top, then the lane the needle head runs in.
 * The gauge's CSS height (ui.css, .hud-meter__gauge) is this plus the track and the labels below.
 */
const TRACK_TOP = 34;
/** How far the needle's box rises above the track; its pointer is the top 14 px of that. */
const NEEDLE_RISE = 18;

export function meterGeom(w: number, h: number): MeterGeom {
  const padX = 14;
  const top = TRACK_TOP;
  const th = Math.max(26, h - top - 26);
  return { w, h, padX, tw: w - padX * 2, top, th, fillH: Math.round(th * 0.62) };
}

/** Top of the needle's pointer, keyline included, in the meter's coordinates. */
export function needleHeadTop(g: MeterGeom): number {
  return g.top - NEEDLE_RISE + 1;
}

/**
 * Where the caddie label's baseline starts: centered over its tick, in a lane of its own above the
 * needle head's. The needle crosses the tick on most drives and on its way to any target, so a
 * label beside the tick, at the head's height, was drawn over ("Ca▼die").
 */
export function caddieLabelAt(g: MeterGeom, tickX: number, width: number): { x: number; y: number } {
  const x = Math.max(2, Math.min(g.w - 2 - width, tickX - width / 2));
  return { x, y: needleHeadTop(g) - 3 };
}

/** Under the fill: the track, the overswing hatch, the timing zones, and the ticks. */
export function drawMeterUnder(ctx: CanvasRenderingContext2D, g: MeterGeom, m: MeterFrame): void {
  const { w, h, padX, tw, top, th, fillH } = g;
  ctx.clearRect(0, 0, w, h);
  const x = (p: number) => powerToX(p, padX, tw);
  const x100 = x(1);
  const xMax = x(TRACK_MAX);

  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(padX, top, tw, th);

  // Overswing zone: hatched, so it reads without color.
  ctx.save();
  ctx.beginPath();
  ctx.rect(x100, top, xMax - x100, th);
  ctx.clip();
  ctx.strokeStyle = COLORS.dim;
  ctx.lineWidth = 2;
  for (let sx = x100 - th; sx < xMax + th; sx += 8) {
    ctx.beginPath();
    ctx.moveTo(sx, top + th);
    ctx.lineTo(sx + th, top);
    ctx.stroke();
  }
  ctx.restore();

  // Timing zones, bottom band, centered on the release line, at the needle's own scale: the needle
  // spends exactly goodMs crossing each half of the good zone.
  if (m.scale !== null && m.good > 0) {
    const zy = top + fillH + 3;
    const zh = th - fillH - 3;
    const gw = m.good * m.scale;
    const pw = m.perfect * m.scale;
    ctx.fillStyle = COLORS.dim;
    ctx.fillRect(x(-gw), zy, x(gw) - x(-gw), zh);
    ctx.fillStyle = COLORS.lime;
    ctx.fillRect(x(-pw), zy, Math.max(3, x(pw) - x(-pw)), zh);
  }

  // Ticks every 25%.
  ctx.fillStyle = COLORS.dim;
  for (let p = 0.25; p < 1.01; p += 0.25) ctx.fillRect(Math.round(x(p)) - 1, top + th - 8, 2, 8);
}

/** Over the fill: the frame, the 100% rule, the release line, the lock notch, the caddie tick, and labels. */
export function drawMeterOver(ctx: CanvasRenderingContext2D, g: MeterGeom, m: MeterFrame): void {
  const { w, h, padX, tw, top, th, fillH } = g;
  ctx.clearRect(0, 0, w, h);
  const x = (p: number) => powerToX(p, padX, tw);
  const xLine = x(0);
  const x100 = x(1);

  ctx.strokeStyle = COLORS.paper;
  ctx.lineWidth = 2;
  ctx.strokeRect(padX + 1, top + 1, tw - 2, th - 2);
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(Math.round(x100) - 1, top, 2, th);

  // Release line: lime, the center of the sweet spot, so the paper needle never blends into it.
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(Math.round(xLine) - 3, top - 6, 6, th + 12);
  ctx.fillStyle = COLORS.lime;
  ctx.fillRect(Math.round(xLine) - 2, top - 6, 4, th + 12);

  if (m.locked !== null) {
    const lx = Math.round(x(Math.min(TRACK_MAX, m.locked)));
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(lx - 2, top - 6, 4, th + 12);
  }

  // Caddie tick: a hollow triangle above the track and a dashed rule through it.
  ctx.font = `16px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  if (m.target !== null) {
    const cx = Math.round(x(m.target));
    // Hollow, so it never reads as the live needle's solid pointer.
    ctx.strokeStyle = COLORS.paper;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 7, top - 15);
    ctx.lineTo(cx + 7, top - 15);
    ctx.lineTo(cx, top - 4);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = COLORS.paper;
    // Grey reads on the paper fill and on the bare track.
    ctx.strokeStyle = COLORS.dim;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, top);
    ctx.lineTo(cx, top + fillH);
    ctx.stroke();
    ctx.setLineDash([]);
    const label = 'Caddie';
    const at = caddieLabelAt(g, cx, ctx.measureText(label).width);
    ctx.fillText(label, at.x, at.y);
  }

  ctx.fillStyle = COLORS.paper;
  const by = top + th + 20;
  ctx.textAlign = 'center';
  ctx.fillText('Release', xLine, by);
  ctx.fillText('100', x100, by);
  ctx.textAlign = 'left';
}

/**
 * The needle as SVG, drawn around x = 0 of its own box: a paper bar with an ink keyline and a
 * pointer above the track. `left` and `top` place the box in the meter's coordinates.
 */
export function needleSvg(g: MeterGeom): { svg: string; left: number; top: number; width: number; height: number } {
  const bar = g.th + 8;
  const height = 14 + bar;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="${height}" viewBox="0 0 20 ${height}" aria-hidden="true">` +
    `<rect x="6" y="14" width="8" height="${bar}" fill="${COLORS.ink}"/>` +
    `<rect x="8" y="14" width="4" height="${bar}" fill="${COLORS.paper}"/>` +
    `<path d="M2 2 L18 2 L10 14 Z" fill="${COLORS.paper}" stroke="${COLORS.ink}" stroke-width="2"/>` +
    '</svg>';
  return { svg, left: -10, top: g.top - NEEDLE_RISE, width: 20, height };
}

