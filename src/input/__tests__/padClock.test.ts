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
      clock.read(t, stamp || 1000, changed, changed);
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
    for (let t = 1000, k = 0; t < 1400; t += 4.1, k++) c.read(t, Math.floor(t / 4) * 4, k % 10 === 0, k % 10 === 0);
    expect(c.mode()).toBe('poll');
    expect(c.intervalMs()).toBeCloseTo(4, 6);
  });

  it('dates nothing by it: a stamp-mode edge is its stamp, whatever the interval', () => {
    for (const poll of [4, 16]) {
      const c = new PadClock();
      feed(c, poll, 4.2, 600, () => true);
      expect(c.intervalMs()).toBeCloseTo(poll, 6);
      // A press the browser stamped at 1700.5, read at 1703.
      c.read(1703, 1700.5, true, true);
      expect(c.edgeAt).toBe(1700.5);
      expect(c.edgeSpread).toBe(0);
    }
  });
});

describe('a press, dated by the pad\u2019s stamp until the stamp moves on its own', () => {
  /** A clock fed reads every 4 ms from 1000 to `to`, the stamp at 1002 and still. */
  function quiet(to = 1040): PadClock {
    const c = new PadClock();
    for (let t = 1000; t <= to; t += 4) c.read(t, 1002, t === 1000, t === 1000);
    return c;
  }

  it('a pad\u2019s first read dates a press at that read', () => {
    const c = new PadClock();
    c.read(1100, 1095, true, true);
    expect([c.edgeAt, c.edgeBy]).toEqual([1100, 'reads']);
  });

  it('a stamp that moved and lies in the read gap dates the press; any other is between reads', () => {
    for (const [stamp, want, by] of [
      [1042.5, 1042.5, 'stamp'],
      [1044, 1044, 'stamp'],
      // Not moved, at or before the last read, or past this read.
      [1002, 1042, 'reads'],
      [1040, 1042, 'reads'],
      [1044.5, 1042, 'reads'],
      [0, 1042, 'reads'],
      [NaN, 1042, 'reads'],
    ] as const) {
      const c = quiet();
      c.read(1044, stamp, true, true);
      expect([c.edgeAt, c.edgeBy, c.edgeSpread]).toEqual([want, by, by === 'stamp' ? 0 : 2]);
    }
  });

  it('the first stamp move with nothing shown marks the pad for good; a raw change the game does not read is nothing shown', () => {
    const c = quiet();
    expect(c.stampMovesAlone).toBe(false);
    // A move that came with a change the game reads, or a stamp that went back, marks nothing.
    c.read(1044, 1043, true, true);
    c.read(1048, 50, false, false);
    expect(c.stampMovesAlone).toBe(false);
    c.read(1052, 60, true, false);
    expect(c.stampMovesAlone).toBe(true);
    // From then on, every press is between reads, however its stamp looks.
    for (let t = 1056; t < 2000; t += 4) c.read(t, t - 1, true, true);
    c.read(2000, 1999, true, true);
    expect([c.edgeAt, c.edgeBy]).toEqual([1998, 'reads']);
    expect(c.stampMovesAlone).toBe(true);
    c.reset();
    expect(c.stampMovesAlone).toBe(false);
  });
});
