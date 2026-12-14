/**
 * Sounds rendered off the main thread: the basket's hits and the beds' far calls are hundreds of
 * partials into a buffer, several to fifty milliseconds each. The same pure functions the page
 * would run, on a stream rebuilt from the voice's seed, give the same samples.
 */
/// <reference lib="webworker" />
import { createRng } from '../core/rng';
import { BED_CALL_PEAK, renderBedCall, type BedCall } from './ambience';
import { edgeFade, normalize } from './dsp';
import { BASKET_SAMPLES } from './sfx';
import type { RenderJob, RenderReply } from './renderClient';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (ev: MessageEvent<RenderJob>) => {
  const m = ev.data;
  try {
    const rng = createRng(m.seed);
    let data: Float32Array;
    if (m.kind === 'sfx') {
      const render = BASKET_SAMPLES[m.sound];
      if (!render) throw new Error(`no render for ${m.sound}`);
      data = render(m.sr, rng, m.intensity);
    } else {
      const [lo, hi] = BED_CALL_PEAK[m.call as BedCall];
      data = normalize(edgeFade(renderBedCall(m.call as BedCall, m.sr, rng), m.sr, 0.002, 0.05), m.scale * rng.range(lo, hi));
    }
    self.postMessage({ id: m.id, data } satisfies RenderReply, [data.buffer]);
  } catch (err) {
    self.postMessage({ id: m.id, data: null, error: err instanceof Error ? err.message : String(err) } satisfies RenderReply);
  }
};
