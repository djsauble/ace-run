import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import { peakAbs } from '../dsp';
import { RECIPES, VOICE_CAP } from '../sfx';
import { registerWildlifeSounds, renderWildlife, WILDLIFE_SOUNDS } from '../wildlife';

const SR = 48000;

describe('wildlife sounds', () => {
  it('render short, finite, non-silent buffers for every id', () => {
    for (const id of WILDLIFE_SOUNDS) {
      for (const I of [0, 0.5, 1]) {
        const d = renderWildlife(id, SR, createRng(3), I);
        expect(d.length / SR, id).toBeGreaterThan(0.1);
        expect(d.length / SR, id).toBeLessThan(2);
        let finite = true;
        for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) finite = false;
        expect(finite, id).toBe(true);
        expect(peakAbs(d), id).toBeGreaterThan(1e-4);
      }
    }
  });

  it('are the same for the same seed', () => {
    const a = renderWildlife('wildlifeGull', SR, createRng(9), 0.7);
    const b = renderWildlife('wildlifeGull', SR, createRng(9), 0.7);
    expect(Array.from(a.slice(0, 2000))).toEqual(Array.from(b.slice(0, 2000)));
  });

  it('register under their own ids, once, beside the built-in set', () => {
    const before = Object.keys(RECIPES).length;
    registerWildlifeSounds();
    registerWildlifeSounds();
    const table = RECIPES as Record<string, unknown>;
    const caps = VOICE_CAP as Record<string, number>;
    for (const id of WILDLIFE_SOUNDS) {
      expect(typeof table[id], id).toBe('function');
      expect(caps[id], id).toBe(2);
    }
    expect(Object.keys(RECIPES).length).toBe(before + WILDLIFE_SOUNDS.length);
    expect(typeof table.chains).toBe('function');
  });
});
