import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DifficultyDef, ShotType, Standing, SwingContext, SwingState } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { createMeterSwingController, evalKeys, releaseRunS, timeToPower, timingWindowsMs, type TimedSwingInput } from '../../input';
import { elevationText, holeScoreName, hyzerText, joinNames, toPar, windText, winnerLine } from '../format';
import {
  MARKER_LIMIT, TIMING_SCALE, TRACK_MAX, TRACK_MIN, caddieLabelAt, carrierBox, drawMeterOver, drawMeterUnder, fillClip, markerScaleOf,
  markerToPower, meterGeom, needleHeadTop, needlePower, needleSvg, powerToX, sameFrame, trackTransform,
} from '../meter';

function sw(p: Partial<SwingState>): SwingState {
  return { phase: 'backswing', power: 0, lockedPower: null, marker: null, perfectZone: 0.375, goodZone: 1, elapsed: 0, result: null, ...p };
}

function ctxOf(difficulty: DifficultyDef, shot: ShotType, forgiveness = 1): SwingContext {
  return { difficulty, shot, powerTarget: 0.8, forgiveness };
}

const idle = (): TimedSwingInput => ({ press: false, held: false, stickX: 0, stickY: 0, dragX: 0, dragY: 0 });
const press = (agoS = 0): TimedSwingInput => ({ ...idle(), press: true, pressAgoS: agoS });

/** A real three-click swing locked at `power`, stepped at `dt` from the lock to the shank. Needle per step. */
function run(ctx: SwingContext, power: number, dt: number): { needle: number[]; scale: number; runS: number } {
  const ctl = createMeterSwingController('threeClick');
  ctl.start(ctx);
  ctl.update(0, press());
  ctl.update(timeToPower(ctx, power), press());
  const needle = [needlePower(ctl.state)];
  while (ctl.state.phase === 'forward') {
    ctl.update(dt, idle());
    if (ctl.state.phase === 'forward') needle.push(needlePower(ctl.state));
  }
  return { needle, scale: ctl.state.markerScale!, runS: releaseRunS(ctx, power) };
}

describe('swing meter geometry', () => {
  it('maps the track ends and the release line', () => {
    expect(powerToX(TRACK_MIN, 10, 500)).toBeCloseTo(10);
    expect(powerToX(TRACK_MAX, 10, 500)).toBeCloseTo(510);
    expect(powerToX(0, 0, 1)).toBeGreaterThan(0);
  });

  it('puts late presses left of the line and keeps the full timing range on the track', () => {
    expect(markerToPower(0)).toBeCloseTo(0);
    expect(markerToPower(1)).toBeLessThan(0);
    expect(markerToPower(-1)).toBeGreaterThan(0);
    expect(markerToPower(MARKER_LIMIT)).toBeGreaterThanOrEqual(TRACK_MIN);
  });

  it('runs the needle from the lock notch to the shank point at one speed: no stop, no lurch, every difficulty', () => {
    // The old meter held still for 84-608 ms just outside the window, then ran 1.5-8.6 times faster.
    for (const d of Object.values(DIFFICULTIES)) {
      for (const [shot, power, forgiveness] of [['drive', 1, 1], ['drive', 0.5, 0.7], ['putt', 0.15, 1], ['putt', 0.53, 0.7]] as const) {
        const ctx = ctxOf(d, shot, forgiveness);
        const dt = 1 / 60;
        const { needle, scale, runS } = run(ctx, power, dt);
        expect(needle[0]).toBeCloseTo(power, 9);
        const speed = power / runS;
        for (let i = 1; i < needle.length; i++) expect((needle[i - 1] - needle[i]) / dt).toBeCloseTo(speed, 6);
        // And it reaches the shank point, 1.5 timing units past the line, on the same line.
        const last = needle[needle.length - 1];
        expect(last).toBeLessThan(0);
        expect(last).toBeGreaterThanOrEqual(-MARKER_LIMIT * scale - 1e-9);
        expect(-MARKER_LIMIT * scale).toBeGreaterThanOrEqual(TRACK_MIN);
      }
    }
  });

  it('draws the zones at the needle scale: crossing half the good zone takes goodMs', () => {
    const ctx = ctxOf(DIFFICULTIES.tour, 'drive', 0.7);
    const { scale, runS } = run(ctx, 0.9, 1 / 60);
    const speed = 0.9 / runS;
    expect((1 * scale) / speed).toBeCloseTo(timingWindowsMs(ctx).goodMs / 1000, 9);
  });

  it('leaves the needle where the release press was, even before the window', () => {
    const ctx = ctxOf(DIFFICULTIES.amateur, 'drive');
    for (const earlyMs of [400, 40, -20]) {
      const ctl = createMeterSwingController('threeClick');
      ctl.start(ctx);
      ctl.update(0, press());
      ctl.update(timeToPower(ctx, 0.8), press());
      const at = releaseRunS(ctx, 0.8) - earlyMs / 1000;
      const keys = ctl.timeline().marker!;
      const lockS = keys[0].s;
      ctl.update(at, press());
      expect(ctl.state.phase).toBe('done');
      expect(needlePower(ctl.state)).toBeCloseTo(Math.max(-1, evalKeys(keys, lockS + at)), 9);
    }
  });

  it('has no zone size before the lock, and draws hand-made states at the fixed scale', () => {
    const ctl = createMeterSwingController('threeClick');
    ctl.start(ctxOf(DIFFICULTIES.amateur, 'drive'));
    ctl.update(0, press());
    expect(markerScaleOf(ctl.state)).toBeNull();
    expect(needlePower(ctl.state)).toBe(ctl.state.power);
    expect(markerScaleOf(sw({}))).toBe(TIMING_SCALE);
    expect(needlePower(sw({ phase: 'forward', power: 0.8, lockedPower: 0.8, marker: -0.5 }))).toBeCloseTo(0.5 * TIMING_SCALE, 9);
  });

  it('keeps the caddie label out of the needle head\'s lane, for any target and any needle position', () => {
    // The gauge's height comes from the stylesheet; the canvases and the needle take it from there.
    const css = readFileSync(fileURLToPath(new URL('../../styles/ui.css', import.meta.url)), 'utf8');
    const gaugeH = Number(/\.hud-meter__gauge \{[^}]*?height: (\d+)px/.exec(css)![1]);
    // "Caddie" at 16 px is about 48 px wide; the serif's ascender stays under 0.8 em.
    const labelW = 50;
    const ascent = 13;
    // The gauge widths at 1280x720 and at 1920x1080 (after the 1.4 zoom), and a narrow one.
    for (const w of [434, 468, 300]) {
      const g = meterGeom(w, gaugeH);
      const n = needleSvg(g);
      // The pointer's keyline starts 1 px into the needle's box.
      expect(needleHeadTop(g)).toBe(n.top + 1);
      for (const target of [0.15, 0.5, 0.85, 1.0]) {
        const at = caddieLabelAt(g, powerToX(target, g.padX, g.tw), labelW);
        // Above the head: the needle can sit anywhere on the track and never cover a letter.
        expect(at.y).toBeLessThan(needleHeadTop(g));
        // Inside the gauge, which clips.
        expect(at.y - ascent).toBeGreaterThanOrEqual(0);
        expect(at.x).toBeGreaterThanOrEqual(0);
        expect(at.x + labelW).toBeLessThanOrEqual(w);
        // Centered over its tick unless an end pushes it in.
        if (target < 1) expect(at.x + labelW / 2).toBeCloseTo(powerToX(target, g.padX, g.tw), 6);
      }
      // The track keeps its height.
      expect(g.th).toBeGreaterThanOrEqual(32);
    }
  });

  it('moves the needle and the fill by fractions of a track-wide box, never by a pixel length', () => {
    for (const w of [300, 426, 434, 620]) {
      const g = meterGeom(w, 92);
      const box = carrierBox(g);
      for (const p of [TRACK_MIN, -0.1, 0, 0.25, 0.5, 1, 1.1, TRACK_MAX]) {
        const m = /^translateX\(([-\d.e]+)%\)$/.exec(trackTransform(p));
        expect(m).not.toBeNull();
        // The box's right edge, where the needle is drawn and the fill ends, lands on the power.
        expect(box.left + box.width + (Number(m![1]) / 100) * box.width).toBeCloseTo(powerToX(p, g.padX, g.tw), 9);
      }
      // The fill is cut at the release line, in its band only, so the needle on its edge is never cut.
      const pts = /^polygon\((.*)\)$/.exec(fillClip(g))![1].split(', ').map((q) => q.split(' ').map((v) => parseFloat(v)));
      const cut = pts.filter(([x]) => x > 0 && x < g.w);
      expect(cut.map(([x]) => x)).toEqual([powerToX(0, g.padX, g.tw), powerToX(0, g.padX, g.tw)]);
      expect(cut.map(([, y]) => y).sort((a, b) => a - b)).toEqual([g.top, g.top + g.fillH]);
    }
    // No moving part of the HUD may be placed by a pixel translate: a zoomed ancestor can scale it apart
    // from the canvases.
    const hud = readFileSync(fileURLToPath(new URL('../hud.ts', import.meta.url)), 'utf8');
    expect(hud).not.toMatch(/translate[XY3d]*\(.*px\)/);
  });

  it('draws the still marks on device pixels, where the needle stands at their power', () => {
    // A canvas recorder: the rects each draw makes, in CSS pixels.
    const rects: { x: number; w: number; fill: string }[] = [];
    const ctx = new Proxy({ fillStyle: '', measureText: () => ({ width: 48 }) } as Record<string, unknown>, {
      get: (t, k) => (k in t ? t[k as string] : k === 'fillRect' ? (x: number, _y: number, w: number) => rects.push({ x, w, fill: String(t.fillStyle) }) : () => {}),
      set: (t, k, v) => ((t[k as string] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    for (const px of [1, 1.25, 1.5, 2, 2.4, 2.8]) {
      for (const w of [426, 434, 468]) {
        const g = meterGeom(w, 92);
        rects.length = 0;
        drawMeterUnder(ctx, g, { locked: null, scale: null, perfect: 0, good: 0, target: 0.8 }, px);
        drawMeterOver(ctx, g, { locked: 0.7, scale: null, perfect: 0, good: 0, target: 0.8 }, px);
        const center = (x: number, wd: number) => (x + wd / 2) * px;
        const near = (p: number, wd: number) => rects.filter((r) => Math.abs(r.w - wd) < 1e-9 && Math.abs(r.x + r.w / 2 - powerToX(p, g.padX, g.tw)) < 1);
        // The 100 rule, the release line, and the lock notch: each centered within half a device pixel.
        for (const [p, wd] of [[1, 2], [0, 6], [0, 4], [0.7, 4]] as const) {
          const r = near(p, wd);
          expect(r.length).toBeGreaterThan(0);
          for (const q of r) expect(Math.abs(center(q.x, q.w) - powerToX(p, g.padX, g.tw) * px)).toBeLessThanOrEqual(0.5 + 1e-9);
        }
      }
    }
  });

  it('compares still parts by value', () => {
    const a = { locked: 1, scale: 0.1, perfect: 0.3, good: 1, target: 0.8 };
    expect(sameFrame(a, { ...a })).toBe(true);
    expect(sameFrame(a, { ...a, scale: 0.11 })).toBe(false);
  });
});

describe('house voice', () => {
  it('formats scores and shapes', () => {
    expect(toPar(0)).toBe('E');
    expect(toPar(2)).toBe('+2');
    expect(toPar(-1)).toBe('−1');
    expect(hyzerText(0)).toBe('Flat');
    expect(hyzerText(6)).toBe('6° hyzer');
    expect(hyzerText(-4)).toBe('4° anhyzer');
    expect(elevationText(0.2, 'm')).toBe('Level');
    expect(holeScoreName(1, 3)).toBe('Ace');
    expect(holeScoreName(2, 3)).toBe('Birdie');
    expect(holeScoreName(5, 3)).toBe('Double bogey');
  });

  it('reads the wind relative to the aim', () => {
    expect(windText(0.1, 0)).toBe('Calm');
    expect(windText(5, 0)).toBe('Tailwind');
    expect(windText(5, Math.PI)).toBe('Headwind');
    expect(windText(5, Math.PI / 2)).toBe('Left to right');
    expect(windText(5, -Math.PI / 2)).toBe('Right to left');
  });

  it('writes winner lines with Oxford commas and no exclamation marks', () => {
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B, and C');
    const st = (name: string, total: number, rank: number): Standing => ({ playerIndex: rank, name, color: '#000000', toPar: total - 60, total, thru: 18, rank, detail: '' });
    const line = winnerLine('stroke', [st('North', 58, 1), st('South', 60, 2)]);
    expect(line).toBe('North wins by two, at −2.');
    expect(winnerLine('stroke', [st('North', 58, 1), st('South', 58, 1)])).toContain('tie');
    for (const l of [line, winnerLine('practice', [st('North', 58, 1)])]) expect(l).not.toContain('!');
  });
});
