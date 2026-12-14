import { describe, expect, it } from 'vitest';
import { PadClock } from '../padClock';

describe('a pad’s polling interval, for reports', () => {
  /** Reads every `readMs` of a pad the browser polls every `pollMs`; the data changes on every poll while `moving`. */
  function feed(clock: PadClock, pollMs: number, readMs: number, ms: number, moving: (t: number) => boolean): void {
    let stamp = 0;
    let seen = -1;
    for (let t = 1000; t < 1000 + ms; t += readMs) {
      const poll = Math.floor(t / pollMs) * pollMs;
      const changed = moving(poll) && poll !== seen;
      if (changed) {
        stamp = poll;
        seen = poll;
      }
      clock.read(t, stamp || 1000, changed);
    }
  }

  it('learns the interval from a run of new data in stamp mode', () => {
    for (const [poll, read, want] of [[4, 4.3, 4], [16, 4.2, 16], [8, 5, 8]] as const) {
      const c = new PadClock();
      feed(c, poll, read, 600, () => true);
      expect(c.mode()).toBe('stamp');
      expect(c.intervalMs()).toBeCloseTo(want, 6);
    }
  });

  it('a reader that misses polls still finds the smallest steady step', () => {
    const c = new PadClock();
    // Read every 6 ms of a 4 ms poll: steps of 4 and 8.
    feed(c, 4, 6, 600, () => true);
    expect(c.intervalMs()).toBe(4);
  });

  it('is unknown until a run is seen', () => {
    const sparse = new PadClock();
    // A press now and then: steps of hundreds of ms are pauses, not polls.
    feed(sparse, 4, 4.3, 2000, (t) => Math.floor(t / 300) % 2 === 0 && t % 300 < 4);
    expect(sparse.mode()).toBe('stamp');
    expect(sparse.intervalMs()).toBeNaN();
  });

  it('a pad that stamps every poll reports its poll step', () => {
    const c = new PadClock();
    // The stamp moves every 4 ms poll whether or not anything changed.
    for (let t = 1000, k = 0; t < 1400; t += 4.1, k++) c.read(t, Math.floor(t / 4) * 4, k % 10 === 0);
    expect(c.mode()).toBe('poll');
    expect(c.intervalMs()).toBeCloseTo(4, 6);
  });

  it('dates nothing by it: a stamp-mode edge is its stamp, whatever the interval', () => {
    for (const poll of [4, 16]) {
      const c = new PadClock();
      feed(c, poll, 4.2, 600, () => true);
      expect(c.intervalMs()).toBeCloseTo(poll, 6);
      // A press the browser stamped at 1700.5, read at 1703.
      c.read(1703, 1700.5, true);
      expect(c.edgeAt).toBe(1700.5);
      expect(c.edgeSpread).toBe(0);
    }
  });
});
