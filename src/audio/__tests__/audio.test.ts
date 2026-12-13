import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import { analyzeSound, loopSeamRatio } from '../analysis';
import { addGlide, grainCurve, makeNoise, normalize, renderModes } from '../dsp';
import { createAudio, createAudioEngine } from '../index';

const SR = 48000;

describe('dsp', () => {
  it('renders a decaying partial at its pitch, decaying on time', () => {
    const d = renderModes(new Float32Array(SR), SR, [{ f: 3000, a: 0.5, tau: 0.1, t: 0 }]);
    const m = analyzeSound([d], SR);
    expect(m.peak).toBeGreaterThan(0.45);
    expect(m.peak).toBeLessThanOrEqual(0.5001);
    expect(Math.abs(m.centroidHz - 3000)).toBeLessThan(150);
    // -40 dB of a tau = 0.1 s decay is at 0.46 s.
    expect(m.durationS).toBeGreaterThan(0.4);
    expect(m.durationS).toBeLessThan(0.52);
  });

  it('skips partials past Nyquist and bad input', () => {
    const d = renderModes(new Float32Array(1000), SR, [{ f: 30000, a: 1, tau: 0.1, t: 0 }, { f: 1000, a: 1, tau: 0, t: 0 }]);
    expect(analyzeSound([d], SR).peak).toBe(0);
  });

  it('glides and normalizes without NaN', () => {
    const d = new Float32Array(SR / 2);
    addGlide(d, SR, 0.01, 1, 120, 60, 0.03, 0.05);
    normalize(d, 0.5);
    const m = analyzeSound([d], SR);
    expect(m.nonFinite).toBe(0);
    expect(m.peak).toBeCloseTo(0.5, 5);
    expect(m.centroidHz).toBeLessThan(300);
  });

  it('makes noise that loops without a seam', () => {
    for (const color of ['white', 'pink', 'brown'] as const) {
      const n = makeNoise(color, SR * 2, createRng(3));
      let ss = 0;
      for (const x of n) ss += x * x;
      expect(Math.sqrt(ss / n.length)).toBeGreaterThan(0.2);
      expect(Math.sqrt(ss / n.length)).toBeLessThan(0.3);
      expect(loopSeamRatio(n)).toBeLessThan(1);
    }
  });

  it('grain curves end at rest', () => {
    const c = grainCurve(0.2, 2000, [{ t: 0.19, a: 1, attack: 0.001, tau: 0.05 }]);
    expect(c[c.length - 1]).toBe(0);
    expect(Math.max(...c)).toBeGreaterThan(0.5);
  });
});

describe('engine without Web Audio', () => {
  it('is a quiet no-op', () => {
    const a = createAudio();
    expect(() => {
      a.unlock();
      a.unlock();
      a.setVolumes(0.5, 0.5, 0.5);
      a.play('chains', { intensity: 1, pan: 0.3 });
      a.play('ground', { surface: 'sand' });
      a.setAmbience('forest', 4);
      a.setAmbience(null, 0);
      a.setFlight(25, -0.2);
      a.setFlight(0, 0);
      a.update(0.016);
    }).not.toThrow();
    const e = createAudioEngine();
    e.unlock();
    expect(e.context).toBeNull();
    expect(e.stats()).toEqual({ voices: 0, nodes: 0, flight: false, beds: 0 });
  });
});
