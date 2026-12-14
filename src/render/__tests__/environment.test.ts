import { describe, expect, it } from 'vitest';
import type { ThemeId, TimeOfDayId } from '../../core/types';
import { ENVIRONMENTS, SKIES } from '../environment';

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];
const THEMES: ThemeId[] = ['forest', 'links', 'desert', 'urban', 'highlands'];

describe('environments', () => {
  it('gives every theme its own preset at every time, on a sky already in the build', () => {
    for (const theme of THEMES) {
      for (const time of TIMES) {
        const p = ENVIRONMENTS[theme][time];
        expect(SKIES[p.sky]).toBeDefined();
        expect(p.haze).toBeGreaterThan(0);
        expect(p.hazeHeight).toBeGreaterThan(0);
        for (const c of p.ground) expect(c).toBeGreaterThan(0);
      }
    }
    // Their own presets, not another theme's borrowed.
    for (const theme of ['urban', 'highlands'] as const) {
      for (const other of ['forest', 'links', 'desert'] as const) expect(ENVIRONMENTS[theme]).not.toBe(ENVIRONMENTS[other]);
    }
  });

  it('keeps the park a little hazy and warm', () => {
    for (const time of TIMES) {
      const p = ENVIRONMENTS.urban[time];
      expect(p.haze).toBeGreaterThan(ENVIRONMENTS.links[time].haze);
      const wb = p.whiteBalance ?? [1, 1, 1];
      expect(wb[0]).toBeGreaterThan(wb[2]);
    }
  });

  it('makes the moor clear and cold in the morning, heavy and low under cloud', () => {
    const m = ENVIRONMENTS.highlands;
    expect(m.morning.haze).toBeLessThan(ENVIRONMENTS.links.morning.haze);
    const wb = m.morning.whiteBalance ?? [1, 1, 1];
    expect(wb[2]).toBeGreaterThan(wb[0]);
    expect(m.overcast.haze).toBeGreaterThan(ENVIRONMENTS.links.overcast.haze);
    // Stronger height fog: thicker haze held closer to the ground.
    expect(m.overcast.hazeHeight).toBeLessThan(ENVIRONMENTS.links.overcast.hazeHeight);
    expect(m.overcast.ev).toBeLessThan(0);
  });

  it('lifts the sky’s own light only on the clear skies a sun was exposed for', () => {
    for (const sky of Object.values(SKIES)) {
      const g = sky.skyGain ?? 1;
      expect(g).toBeGreaterThanOrEqual(1);
      if (sky.id === 'golden' || sky.id === 'overcast' || sky.id === 'misty' || sky.id === 'partlyCloudy') expect(g).toBe(1);
    }
  });

  it('warms golden hour where the sun is set low ahead of play, and leaves the desert’s alone', () => {
    for (const theme of ['links', 'urban', 'highlands'] as const) {
      const p = ENVIRONMENTS[theme].golden;
      expect(p.glow).toBeDefined();
      const [r, g, b] = p.glow!;
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
      const t = p.sunTint!;
      expect(t[0]).toBeGreaterThan(t[2]);
      // Ahead and to one side of play, so the tee shot sees the glow and the golfer has a rim.
      expect(Math.abs(p.sunHeadingDeg)).toBeLessThan(70);
    }
    expect(ENVIRONMENTS.desert.golden.glow).toBeUndefined();
    expect(ENVIRONMENTS.forest.golden.glow).toBeUndefined();
  });
});
