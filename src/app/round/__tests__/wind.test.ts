import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TUNING } from '../../../tuning';
import { steadyWind, throwWind } from '../wind';

const day = { heading: 0.7, speed: 6, gust: 0.4 };

describe('which wind a lie reads and a throw flies', () => {
  // These tests own their numbers, so a balance change to TUNING.wind cannot break them.
  const saved = { ...TUNING.wind };
  beforeEach(() => Object.assign(TUNING.wind, { gustSpeedSd: 0.6, gustHeadingSdDeg: 25, throwGustScale: 1 }));
  afterEach(() => Object.assign(TUNING.wind, saved));

  it('reads the steady wind with gusts off', () => {
    expect(steadyWind(day)).toEqual({ heading: 0.7, speed: 6, gust: 0 });
  });

  it('gives each throw its own gust, the same for the same seed', () => {
    const a = throwWind(day, 11);
    expect(throwWind(day, 11)).toEqual(a);
    const others = [12, 13, 14, 15].map((s) => throwWind(day, s));
    expect(others.some((o) => o.speed !== a.speed || o.heading !== a.heading)).toBe(true);
    expect(a.gust).toBeCloseTo(day.gust, 12);
  });

  it('moves the wind more on a gustier day, and not at all on a still one', () => {
    const spread = (gust: number) => {
      let s = 0;
      for (let i = 0; i < 400; i++) {
        const w = throwWind({ ...day, gust }, i);
        s += (w.speed - day.speed) ** 2;
      }
      return Math.sqrt(s / 400);
    };
    expect(spread(0)).toBe(0);
    expect(spread(0.8)).toBeGreaterThan(spread(0.3));
  });

  it('never turns the wind negative', () => {
    for (let i = 0; i < 1000; i++) expect(throwWind({ ...day, gust: 1 }, i).speed).toBeGreaterThanOrEqual(0);
  });
});
