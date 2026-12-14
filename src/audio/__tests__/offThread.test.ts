import { describe, expect, it } from 'vitest';
import { createRng, hashSeed } from '../../core/rng';
import { renderBedCall } from '../ambience';
import { BASKET_SAMPLES } from '../sfx';

// The render worker rebuilds a voice's stream from a seed; it must be the stream the page forks.
describe('sounds rendered off the main thread', () => {
  it('rebuild the forked stream from its seed, so the samples are the same', () => {
    const root = createRng(0x5eed);
    const base = hashSeed(0x5eed);
    for (const serial of [0, 7, 123]) {
      for (const [id, render] of Object.entries(BASKET_SAMPLES)) {
        const page = render(48000, root.fork(serial), 0.7);
        const worker = render(48000, createRng(hashSeed(base, 'fork', serial)), 0.7);
        expect(worker, id).toEqual(page);
      }
    }
    const bed = root.fork('bed3');
    const bedBase = hashSeed(hashSeed(base, 'fork', 'bed3'));
    expect(renderBedCall('stag', 48000, createRng(hashSeed(bedBase, 'fork', 5)))).toEqual(renderBedCall('stag', 48000, bed.fork(5)));
  });
});
