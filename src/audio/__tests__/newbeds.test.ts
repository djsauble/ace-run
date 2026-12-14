import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { ThemeId } from '../../core/types';
import { BED_CALL_PEAK, BURN, renderBedCall, type BedCall } from '../ambience';
import { analyzeSound, spectrogram } from '../analysis';
import { createAudioEngine, soundEntry } from '../engine';
import { RECIPES, VOICE_CAP } from '../sfx';
import { registerWallSounds } from '../walls';
import { asContext, FakeBufferSource, FakeContext } from './fakeContext';

const SR = 48000;

type Node = { outputs: unknown[] } & Record<string, unknown>;

/**
 * One-shot sources a bed starts over `seconds`, with the layer each one plays into. The schedule
 * does not depend on the rate, so a low one keeps the calls cheap to render.
 */
function events(theme: ThemeId, seconds: number, seed = 3) {
  const ctx = new FakeContext(8000);
  const engine = createAudioEngine({ context: asContext(ctx), seed, tracks: [] });
  engine.setVolumes(1, 1, 1, 0);
  engine.unlock();
  const from = ctx.started.length;
  engine.setAmbience(theme, 4);
  engine.pump(seconds);
  const layers = engine.debug.layers();
  const layerOf = (s: FakeBufferSource) => {
    // source -> voice out -> panner -> layer
    const pan = (s.outputs[0] as unknown as Node).outputs[0] as Node;
    const into = pan.outputs[0];
    return Object.keys(layers).find((k) => (layers[k] as unknown) === into) ?? '?';
  };
  const shots = (ctx.started.slice(from) as FakeBufferSource[]).filter((s) => s instanceof FakeBufferSource && !s.loop);
  return { layers, shots: shots.map((s) => ({ t: s.startedAt, layer: layerOf(s), data: s.buffer!.getChannelData(0) })) };
}

const gaps = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);

describe('urban and highland beds', () => {
  it('have their own layers: traffic in the park, a burn on the moor, and far sounds in both', () => {
    expect(Object.keys(events('urban', 1).layers)).toEqual(['wind', 'hiss', 'traffic', 'calls', 'far']);
    expect(Object.keys(events('highlands', 1).layers)).toEqual(['wind', 'hiss', 'burn', 'calls', 'far']);
  });

  it('roar a stag one in 40 to 90 s, never two close together', () => {
    for (const seed of [1, 2]) {
      const far = events('highlands', 600, seed).shots.filter((s) => s.layer === 'far').map((s) => s.t);
      expect(far.length).toBeGreaterThanOrEqual(600 / 90 - 1);
      expect(far[0]).toBeGreaterThanOrEqual(15);
      expect(far[0]).toBeLessThanOrEqual(56);
      for (const g of gaps(far)) {
        expect(g).toBeGreaterThanOrEqual(40);
        expect(g).toBeLessThanOrEqual(90);
      }
    }
  });

  it('call a curlew sparsely, and a bell or a far dog only rarely', () => {
    const moor = events('highlands', 600).shots.filter((s) => s.layer === 'calls').map((s) => s.t);
    for (const g of gaps(moor)) expect(g).toBeGreaterThanOrEqual(14);
    const park = events('urban', 600).shots;
    const far = park.filter((s) => s.layer === 'far').map((s) => s.t);
    for (const g of gaps(far)) expect(g).toBeGreaterThanOrEqual(40);
    const sparrows = park.filter((s) => s.layer === 'calls');
    expect(sparrows.length).toBeGreaterThan(600 / 14 - 2);
  });

  it('gust on soft-limited noise that cannot flip a gain negative', () => {
    const ctx = new FakeContext(SR);
    const engine = createAudioEngine({ context: asContext(ctx), seed: 3, tracks: [] });
    engine.setVolumes(1, 1, 1, 0);
    engine.unlock();
    const from = ctx.started.length;
    engine.setAmbience('highlands', 4);
    const controls = (ctx.started.slice(from) as FakeBufferSource[]).filter((s) => s.loop && s.playbackRate.value < 0.1);
    // The gusts and the burn's wander and drift: all slow noise, no period inside 200 s.
    expect(controls.length).toBeGreaterThanOrEqual(2);
    for (const c of controls) expect((c.buffer?.duration ?? 0) / c.playbackRate.value).toBeGreaterThanOrEqual(200);
    // The burn keeps the creek's limiter ratio, so it shares the curve and stays in its band.
    expect(BURN.wanderSpanHz / BURN.wanderLimitHz).toBe(4);
    expect(BURN.centerHz - BURN.wanderLimitHz).toBeGreaterThan(300);
  });

  it('render every call finite, audible, and as long as it should be, the same for the same seed', () => {
    const limits: Record<BedCall, [number, number]> = { sparrows: [0.05, 2.2], bell: [1.5, 9.5], dog: [0.1, 3], curlew: [0.8, 5.5], stag: [1.3, 9] };
    for (const kind of Object.keys(limits) as BedCall[]) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const d = renderBedCall(kind, SR, createRng(seed));
        const m = analyzeSound([d], SR);
        expect(m.nonFinite, kind).toBe(0);
        expect(m.peak, kind).toBeGreaterThan(1e-3);
        expect(m.durationS, `${kind} ${seed}`).toBeGreaterThanOrEqual(limits[kind][0]);
        expect(m.durationS, `${kind} ${seed}`).toBeLessThanOrEqual(limits[kind][1]);
      }
      expect(BED_CALL_PEAK[kind][0]).toBeLessThan(BED_CALL_PEAK[kind][1]);
      const a = renderBedCall(kind, SR, createRng(9));
      const b = renderBedCall(kind, SR, createRng(9));
      expect(Array.from(a.slice(0, 4000))).toEqual(Array.from(b.slice(0, 4000)));
    }
  });
});

/** The one-shot a play starts, as samples. */
function played(id: string, intensity: number, seed = 5): Float32Array {
  const ctx = new FakeContext(SR);
  const engine = createAudioEngine({ context: asContext(ctx), seed, tracks: [] });
  engine.setVolumes(1, 1, 1, 0);
  engine.unlock();
  const from = ctx.started.length;
  engine.play(id, { intensity });
  const shots = (ctx.started.slice(from) as FakeBufferSource[]).filter((s) => s instanceof FakeBufferSource && !s.loop);
  expect(shots, id).toHaveLength(1);
  return shots[0].buffer!.getChannelData(0);
}

/** How long any spectral component stays within 40 dB of the loudest (s); errs long by up to a window. */
function longestRing(d: Float32Array): number {
  const sp = spectrogram([d], SR, 1024, 256);
  let top = -Infinity;
  for (const v of sp.db) top = Math.max(top, v);
  let first = -1;
  let last = -1;
  for (let f = 0; f < sp.frames; f++) {
    for (let k = 1; k < sp.bins; k++) {
      if (sp.db[f * sp.bins + k] > top - 40) {
        if (first < 0) first = f;
        last = f;
        break;
      }
    }
  }
  return (last - first) * sp.hopS;
}

describe('walls', () => {
  it('clack dead on brick and stone: nothing rings past 80 ms, and a harder hit is louder and darker', () => {
    expect(RECIPES.wall).not.toBe(RECIPES.rock);
    expect(VOICE_CAP.wall).toBe(3);
    let last = { peak: 0, centroid: Infinity };
    for (const I of [0.2, 0.6, 1]) {
      const d = played('wall', I);
      const m = analyzeSound([d], SR);
      expect(longestRing(d), `wall ${I}`).toBeLessThanOrEqual(0.08);
      expect(m.durationS).toBeLessThanOrEqual(0.08);
      expect(m.peak).toBeGreaterThan(last.peak);
      expect(m.centroidHz).toBeLessThan(last.centroid);
      last = { peak: m.peak, centroid: m.centroidHz };
    }
  });

  it('ring short on a railing or a lamp post, registered as `iron`', () => {
    registerWallSounds();
    registerWallSounds();
    expect(soundEntry('iron')?.cap).toBe(3);
    for (const I of [0.2, 1]) {
      const m = analyzeSound([played('iron', I)], SR);
      expect(m.durationS, `iron ${I}`).toBeGreaterThanOrEqual(0.25);
      expect(m.durationS, `iron ${I}`).toBeLessThanOrEqual(0.4);
      // Well above the basket pole's 560 to 680 Hz.
      expect(m.centroidHz).toBeGreaterThan(1200);
    }
  });
});
