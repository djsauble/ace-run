import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import { peakAbs } from '../dsp';
import { createAudioEngine, registeredSounds, registerSound, soundEntry } from '../engine';
import { RECIPES } from '../sfx';
import { asContext, audible, FakeContext } from './fakeContext';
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

  it('register through the engine, leaving the built-in tables alone', () => {
    const before = Object.keys(RECIPES).length;
    registerWildlifeSounds();
    registerWildlifeSounds();
    for (const id of WILDLIFE_SOUNDS) {
      expect(typeof soundEntry(id)?.recipe, id).toBe('function');
      expect(soundEntry(id)?.cap, id).toBe(2);
    }
    expect(registeredSounds()).toEqual(expect.arrayContaining([...WILDLIFE_SOUNDS]));
    expect(Object.keys(RECIPES).length).toBe(before);
    expect(() => registerSound('chains', () => {})).toThrow();
  });

  it('every registered id plays something, and an unknown id plays nothing', () => {
    registerWildlifeSounds();
    const ctx = new FakeContext(SR);
    const engine = createAudioEngine({ context: asContext(ctx), seed: 5, tracks: [] });
    engine.setVolumes(1, 1, 1, 0);
    engine.unlock();
    const ids = registeredSounds();
    expect(ids.length).toBeGreaterThanOrEqual(WILDLIFE_SOUNDS.length);
    for (const id of ids) {
      for (const intensity of [0.05, 1]) {
        const from = ctx.started.length;
        engine.play(id, { intensity });
        const started = ctx.started.slice(from);
        expect(started.some(audible), `${id} at ${intensity}`).toBe(true);
      }
    }
    const from = ctx.started.length;
    expect(() => engine.play('noSuchSound')).not.toThrow();
    expect(() => engine.play('toString')).not.toThrow();
    expect(ctx.started.length).toBe(from);
  });
});
