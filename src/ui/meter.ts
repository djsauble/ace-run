/**
 * The swing meter, drawn on a canvas from SwingState.
 *
 * One horizontal track in power units. The release line sits at power 0, near the left end.
 * Power fills to the right; 100% to 115% is the overswing zone. In the forward phase the live
 * marker runs back to the line, and the last ±1.5 timing units are drawn at a fixed scale around
 * the line, so the perfect and good zones are true to size.
 */
import { TUNING } from '../tuning';
import type { SwingState } from '../core/types';

export const COLORS = { ink: '#343231', paper: '#FAF9F6', lime: '#32CD32', dim: '#8d8984' } as const;

/** Track span in power units. The left margin holds late presses (marker up to +1.5). */
export const TRACK_MIN = -0.24;
export const TRACK_MAX = 1.15;
/** Power units per timing unit near the release line. */
export const TIMING_SCALE = 0.14;
export const MARKER_LIMIT = 1.5;

export function powerToX(p: number, x0: number, w: number): number {
  return x0 + ((p - TRACK_MIN) / (TRACK_MAX - TRACK_MIN)) * w;
}

/** Track position (power units) of a timing marker value. Late (positive) is left of the line. */
export function markerToPower(marker: number): number {
  return -marker * TIMING_SCALE;
}

/**
 * Follows one swing to place the live marker. The controller reports `marker` only near the line
 * (it clamps at -1.5 while far away), so the run back from the locked power is estimated from the
 * same clock the controller uses, with the meter speed inferred from the climb.
 */
export class MeterTracker {
  private meterSpeed = 1;
  private forwardAt = -1;
  private lastElapsed = -1;
  private putt = false;

  reset(putt: boolean): void {
    this.meterSpeed = 1;
    this.forwardAt = -1;
    this.lastElapsed = -1;
    this.putt = putt;
  }

  /** Live marker position in power units. */
  position(s: SwingState): number {
    if (s.elapsed < this.lastElapsed) this.reset(this.putt);
    this.lastElapsed = s.elapsed;
    if (s.phase === 'backswing' || s.phase === 'ready') {
      if (s.lockedPower === null && s.power > 0.05 && s.power < 0.98 && s.elapsed > 0.05) {
        const climb = this.putt ? TUNING.swing.climbPuttS : TUNING.swing.climbS;
        const est = (s.power * climb) / s.elapsed;
        if (est > 0.4 && est < 3) this.meterSpeed = est;
      }
      return s.power;
    }
    if (s.phase === 'forward') {
      if (this.forwardAt < 0) this.forwardAt = s.elapsed;
      if (s.marker !== null && s.marker > -MARKER_LIMIT + 1e-3) return markerToPower(s.marker);
      const locked = s.lockedPower ?? s.power;
      // A controller that animates `power` on the way back is the best source.
      if (s.power < locked - 1e-3) return Math.max(MARKER_LIMIT * TIMING_SCALE, s.power);
      const run = (TUNING.swing.forwardBaseS + TUNING.swing.forwardPerPowerS * locked) / this.meterSpeed;
      const t = Math.min(1, (s.elapsed - this.forwardAt) / run);
      return Math.max(MARKER_LIMIT * TIMING_SCALE, locked * (1 - t));
    }
    if (s.result && s.result.mechanic === 'threeClick') return markerToPower(s.result.timing);
    if (s.marker !== null) return markerToPower(s.marker);
    return s.lockedPower ?? s.power;
  }
}

export interface MeterLayout {
  w: number;
  h: number;
}

/** Everything the draw reads. Compared field by field so an unchanged swing costs no draw. */
export interface MeterInput {
  phase: SwingState['phase'];
  power: number;
  locked: number | null;
  pos: number;
  perfect: number;
  good: number;
  target: number | null;
  showZones: boolean;
  quality: string;
}

export function sameMeter(a: MeterInput, b: MeterInput): boolean {
  return (
    a.phase === b.phase && a.power === b.power && a.locked === b.locked && a.pos === b.pos && a.perfect === b.perfect &&
    a.good === b.good && a.target === b.target && a.showZones === b.showZones && a.quality === b.quality
  );
}

const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

/** Draw in CSS pixels; the caller scales the context for the device pixel ratio. */
export function drawMeter(ctx: CanvasRenderingContext2D, L: MeterLayout, m: MeterInput): void {
  const { w, h } = L;
  ctx.clearRect(0, 0, w, h);
  const padX = 14;
  const tw = w - padX * 2;
  const top = 30;
  const th = Math.max(26, h - top - 26);
  const x = (p: number) => powerToX(p, padX, tw);
  const xLine = x(0);
  const x100 = x(1);
  const xMax = x(TRACK_MAX);

  // Track.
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

  // Power fill, top two thirds of the track.
  const fillH = Math.round(th * 0.62);
  const fillTo = m.locked ?? m.power;
  if (fillTo > 0) {
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(xLine, top, Math.max(0, x(Math.min(TRACK_MAX, fillTo)) - xLine), fillH);
  }

  // Timing zones, bottom band, centered on the release line.
  if (m.showZones) {
    const zy = top + fillH + 3;
    const zh = th - fillH - 3;
    const gw = m.good * TIMING_SCALE;
    const pw = m.perfect * TIMING_SCALE;
    ctx.fillStyle = COLORS.dim;
    ctx.fillRect(x(-gw), zy, x(gw) - x(-gw), zh);
    ctx.fillStyle = COLORS.lime;
    ctx.fillRect(x(-pw), zy, Math.max(3, x(pw) - x(-pw)), zh);
  }

  // Ticks every 25%.
  ctx.fillStyle = COLORS.dim;
  for (let p = 0.25; p < 1.01; p += 0.25) ctx.fillRect(Math.round(x(p)) - 1, top + th - 8, 2, 8);

  // Frame.
  ctx.strokeStyle = COLORS.paper;
  ctx.lineWidth = 2;
  ctx.strokeRect(padX + 1, top + 1, tw - 2, th - 2);
  // 100% rule.
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(Math.round(x100) - 1, top, 2, th);

  // Release line: lime, the center of the sweet spot, so the paper marker never blends into it.
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(Math.round(xLine) - 3, top - 6, 6, th + 12);
  ctx.fillStyle = COLORS.lime;
  ctx.fillRect(Math.round(xLine) - 2, top - 6, 4, th + 12);

  // Locked power notch.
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
    // Hollow, so it never reads as the live marker's solid pointer.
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
    const lw = ctx.measureText(label).width;
    // Right of the tick, or left of it when the tick is near the end, never over it.
    const lx = cx + 12 + lw <= w - 2 ? cx + 12 : Math.max(2, cx - 12 - lw);
    ctx.fillText(label, lx, top - 6);
  }

  // Live marker: a paper needle with an ink keyline and pointers, so it stands apart from the lime zone.
  if (m.phase !== 'ready' && m.phase !== 'cancelled') {
    const mx = Math.round(x(Math.max(TRACK_MIN, Math.min(TRACK_MAX, m.pos))));
    ctx.fillStyle = COLORS.ink;
    ctx.fillRect(mx - 4, top - 4, 8, th + 8);
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(mx - 2, top - 4, 4, th + 8);
    ctx.beginPath();
    ctx.moveTo(mx - 8, top - 16);
    ctx.lineTo(mx + 8, top - 16);
    ctx.lineTo(mx, top - 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = COLORS.ink;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Labels under the track.
  ctx.fillStyle = COLORS.paper;
  const by = top + th + 20;
  ctx.textAlign = 'center';
  ctx.fillText('Release', xLine, by);
  ctx.fillText('100', x100, by);
  ctx.textAlign = 'left';
}
