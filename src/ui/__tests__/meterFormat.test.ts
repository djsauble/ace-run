import { describe, expect, it } from 'vitest';
import type { Standing, SwingState } from '../../core/types';
import { elevationText, holeScoreName, hyzerText, joinNames, toPar, windText, winnerLine } from '../format';
import { MARKER_LIMIT, MeterTracker, TIMING_SCALE, TRACK_MAX, TRACK_MIN, markerToPower, powerToX, sameMeter } from '../meter';

function sw(p: Partial<SwingState>): SwingState {
  return { phase: 'backswing', power: 0, lockedPower: null, marker: null, perfectZone: 0.375, goodZone: 1, elapsed: 0, result: null, ...p };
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

  it('follows the climb, then runs back to the line without jumping past the timing window', () => {
    const t = new MeterTracker();
    t.reset(false);
    expect(t.position(sw({ power: 0.4, elapsed: 0.5 }))).toBeCloseTo(0.4);
    const locked = 0.8;
    const start = t.position(sw({ phase: 'forward', power: locked, lockedPower: locked, marker: -1.5, elapsed: 1.0 }));
    expect(start).toBeCloseTo(locked, 1);
    const mid = t.position(sw({ phase: 'forward', power: locked, lockedPower: locked, marker: -1.5, elapsed: 1.4 }));
    expect(mid).toBeLessThan(start);
    expect(mid).toBeGreaterThanOrEqual(MARKER_LIMIT * TIMING_SCALE - 1e-9);
    const near = t.position(sw({ phase: 'forward', power: locked, lockedPower: locked, marker: -0.5, elapsed: 1.8 }));
    expect(near).toBeCloseTo(0.5 * TIMING_SCALE);
  });

  it('compares meter inputs by value', () => {
    const a = { phase: 'forward' as const, power: 1, locked: 1, pos: 0.1, perfect: 0.3, good: 1, target: 0.8, showZones: true, quality: '' };
    expect(sameMeter(a, { ...a })).toBe(true);
    expect(sameMeter(a, { ...a, pos: 0.11 })).toBe(false);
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
