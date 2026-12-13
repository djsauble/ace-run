import { describe, expect, it } from 'vitest';
import { createMusicPlayer, MAX_DECKS, MUSIC_FADES, RETRY_S, STALL_S, type MusicElement, type MusicGain, type MusicHost } from '../music';
import { MUSIC_TRACKS, type MusicTrack } from '../playlist';

/** Records a schedule and evaluates it the way an AudioParam does. */
class FakeGain implements MusicGain {
  events: { kind: 'set' | 'ramp'; v: number; t: number }[] = [];
  cancelScheduledValues(t: number): void {
    this.events = this.events.filter((e) => e.t < t);
  }
  setValueAtTime(v: number, t: number): void {
    this.insert({ kind: 'set', v, t });
  }
  linearRampToValueAtTime(v: number, t: number): void {
    this.insert({ kind: 'ramp', v, t });
  }
  private insert(e: { kind: 'set' | 'ramp'; v: number; t: number }): void {
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].t > e.t) i--;
    this.events.splice(i, 0, e);
  }
  valueAt(t: number): number {
    let pt = 0;
    let pv = 0;
    for (const e of this.events) {
      if (e.t <= t) {
        pt = e.t;
        pv = e.v;
        continue;
      }
      if (e.kind === 'ramp') return pv + ((e.v - pv) * (t - pt)) / (e.t - pt);
      break;
    }
    return pv;
  }
}

type PlayOutcome = 'ok' | 'NotAllowedError' | 'NotSupportedError' | 'AbortError';

class FakeElement implements MusicElement {
  src = '';
  preload = 'auto';
  currentTime = 0;
  duration = NaN;
  paused = true;
  error: unknown = null;
  loads = 0;
  outcome: PlayOutcome = 'ok';
  private listeners = new Map<string, (() => void)[]>();
  constructor(private readonly log: string[]) {}
  play(): Promise<void> {
    this.log.push(this.src);
    if (this.outcome !== 'ok') return Promise.reject(Object.assign(new Error(this.outcome), { name: this.outcome }));
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  load(): void {
    this.loads++;
    this.currentTime = 0;
    this.error = null;
  }
  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }
  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  fire(type: string): void {
    for (const l of this.listeners.get(type) ?? []) l();
  }
}

const MENU: MusicTrack = { id: 'theme', scene: 'menu', file: 'm/theme.m4a', title: 'Theme', artist: 'A', gain: 0.8, durationS: 100, outS: 96 };
const ROUND: MusicTrack[] = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
  id, scene: 'round', file: `m/${id}.m4a`, title: id, artist: 'B', gain: 0.5 + i * 0.1, durationS: 60, outS: 56,
}));
const TRACKS = [MENU, ...ROUND];

function rig(tracks: readonly MusicTrack[] = TRACKS, seed = 7) {
  const clock = { t: 10 };
  const requests: string[] = [];
  const decks: { el: FakeElement; gain: FakeGain }[] = [];
  let failNext: ((el: FakeElement) => void) | null = null;
  const host: MusicHost = {
    now: () => clock.t,
    url: (file) => `/base/${file}`,
    createDeck() {
      const d = { el: new FakeElement(requests), gain: new FakeGain() };
      failNext?.(d.el);
      decks.push(d);
      return d;
    },
  };
  const player = createMusicPlayer(tracks, host, seed);
  const deckOf = (id: string) => decks.find((d) => d.el.src.endsWith(`/${id}.m4a`));
  const current = () => {
    const id = player.stats().track;
    return id ? deckOf(id) : undefined;
  };
  /** Play the current track up to its crossfade point and let the player react. */
  const reachEnd = () => {
    const d = current()!;
    const id = player.stats().track!;
    const track = tracks.find((t) => t.id === id)!;
    d.el.currentTime = track.outS + 0.01;
    player.update();
  };
  return { clock, requests, decks, player, host, deckOf, current, reachEnd, setFailNext: (f: typeof failNext) => (failNext = f) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('music player', () => {
  it('loads nothing until a gesture, a scene, and a volume above zero', () => {
    const r = rig();
    r.player.setScene('menu');
    r.player.update();
    expect(r.decks).toHaveLength(0);
    r.player.setAudible(false);
    r.player.unlock();
    r.player.update();
    expect(r.decks).toHaveLength(0);
    expect(r.requests).toEqual([]);
    r.player.setAudible(true);
    expect(r.decks).toHaveLength(1);
    expect(r.requests).toEqual(['/base/m/theme.m4a']);
    expect(r.decks[0].el.preload).toBe('none');
  });

  it('wants a scene before it loads anything', () => {
    const r = rig();
    r.player.unlock();
    expect(r.decks).toHaveLength(0);
    r.player.setScene('menu');
    expect(r.player.stats().track).toBe('theme');
  });

  it('fades the first track in from silence', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('menu');
    const g = r.decks[0].gain;
    expect(g.valueAt(10)).toBe(0);
    expect(g.valueAt(10 + MUSIC_FADES.first / 2)).toBeCloseTo(MENU.gain * Math.SQRT1_2, 2);
    expect(g.valueAt(10 + MUSIC_FADES.first)).toBeCloseTo(MENU.gain, 5);
  });

  it('crossfades between scenes at equal power', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('menu');
    r.clock.t = 20;
    r.player.setScene('round');
    const s = r.player.stats();
    expect(ROUND.map((t) => t.id)).toContain(s.track);
    const menu = r.deckOf('theme')!;
    const round = r.current()!;
    const track = ROUND.find((t) => t.id === s.track)!;
    const mid = 20 + MUSIC_FADES.scene / 2;
    expect(menu.gain.valueAt(mid)).toBeCloseTo(MENU.gain * Math.SQRT1_2, 2);
    expect(round.gain.valueAt(mid)).toBeCloseTo(track.gain * Math.SQRT1_2, 2);
    expect(menu.gain.valueAt(20 + MUSIC_FADES.scene)).toBeCloseTo(0, 5);
    expect(round.gain.valueAt(20 + MUSIC_FADES.scene)).toBeCloseTo(track.gain, 5);
    expect(s.decks.map((d) => d.role).sort()).toEqual(['current', 'fading']);
    // Once faded, the menu element is stopped and its source dropped.
    r.clock.t = 20 + MUSIC_FADES.scene + 0.1;
    r.player.update();
    expect(menu.el.paused).toBe(true);
    expect(menu.el.src).toBe('');
    expect(menu.el.loads).toBeGreaterThan(0);
    expect(r.player.stats().decks).toHaveLength(1);
  });

  it('crossfades from one round track to the next as a track ends', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    const first = r.player.stats().track!;
    const firstDeck = r.current()!;
    r.clock.t = 70;
    r.reachEnd();
    const next = r.player.stats().track!;
    expect(next).not.toBe(first);
    const nextDeck = r.current()!;
    expect(nextDeck).not.toBe(firstDeck);
    const fade = Math.min(MUSIC_FADES.track, 60 - 56.01);
    expect(firstDeck.gain.valueAt(70 + fade)).toBeCloseTo(0, 5);
    expect(nextDeck.gain.valueAt(70 + fade)).toBeCloseTo(ROUND.find((t) => t.id === next)!.gain, 5);
  });

  it('loops the menu theme by crossfading into itself', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('menu');
    r.clock.t = 200;
    r.reachEnd();
    const s = r.player.stats();
    expect(s.track).toBe('theme');
    expect(s.decks.filter((d) => d.track === 'theme')).toHaveLength(2);
    expect(s.history).toEqual(['theme', 'theme']);
  });

  it('shuffles the round: every track once per pass, never the same twice in a row', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    for (let i = 0; i < 199; i++) {
      r.clock.t += 60;
      r.reachEnd();
    }
    const h = r.player.stats().history;
    // The history keeps the last 64; check what it holds.
    expect(h.length).toBe(64);
    for (let i = 1; i < h.length; i++) expect(h[i]).not.toBe(h[i - 1]);
    // 200 plays: the history starts at play 136, a pass boundary is every 5.
    const start = 200 - h.length;
    for (let p = Math.ceil(start / 5) * 5; p + 5 <= 200; p += 5) {
      const pass = h.slice(p - start, p - start + 5);
      expect(new Set(pass).size).toBe(5);
    }
    expect(r.decks.length).toBeLessThanOrEqual(MAX_DECKS);
  });

  it('shuffles the same way for the same seed, and differently for another', () => {
    const order = (seed: number) => {
      const r = rig(TRACKS, seed);
      r.player.unlock();
      r.player.setScene('round');
      for (let i = 0; i < 9; i++) {
        r.clock.t += 60;
        r.reachEnd();
      }
      return r.player.stats().history.join();
    };
    expect(order(3)).toBe(order(3));
    expect([order(4), order(5), order(6)].some((o) => o !== order(3))).toBe(true);
  });

  it('carries on through the bag after a trip back to the menu', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    const a = r.player.stats().track;
    r.clock.t = 30;
    r.player.setScene('menu');
    r.clock.t = 40;
    r.player.setScene('round');
    expect(r.player.stats().track).not.toBe(a);
  });

  it('fades out on null and frees every element after', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('menu');
    r.clock.t = 30;
    r.player.setScene(null);
    const d = r.decks[0];
    expect(d.gain.valueAt(30)).toBeCloseTo(MENU.gain, 5);
    expect(d.gain.valueAt(30 + MUSIC_FADES.stop)).toBeCloseTo(0, 5);
    expect(r.player.stats().track).toBeNull();
    r.clock.t = 30 + MUSIC_FADES.stop + 0.1;
    r.player.update();
    expect(d.el.paused).toBe(true);
    expect(d.el.src).toBe('');
    expect(r.player.stats().decks).toEqual([]);
  });

  it('stops at once at volume zero, requests nothing more, and starts again when raised', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    const before = r.requests.length;
    r.player.setAudible(false);
    expect(r.decks.every((d) => d.el.paused && d.el.src === '')).toBe(true);
    r.player.setScene('menu');
    r.player.unlock();
    r.clock.t += 100;
    r.player.update();
    expect(r.requests.length).toBe(before);
    r.player.setAudible(true);
    expect(r.player.stats().track).toBe('theme');
    expect(r.requests.length).toBe(before + 1);
  });

  it('skips a file that fails to load, for the rest of the session', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    const bad = r.player.stats().track!;
    const deck = r.current()!;
    deck.el.error = { code: 4 };
    deck.el.fire('error');
    const s = r.player.stats();
    expect(s.failed).toEqual([bad]);
    expect(s.track).not.toBe(bad);
    expect(s.track).not.toBeNull();
    for (let i = 0; i < 30; i++) {
      r.clock.t += 60;
      r.reachEnd();
    }
    expect(r.player.stats().history.slice(1)).not.toContain(bad);
  });

  it('skips a file whose play() is refused as unsupported', async () => {
    const r = rig();
    r.setFailNext((el) => (el.outcome = 'NotSupportedError'));
    r.player.unlock();
    r.player.setScene('menu');
    await flush();
    // The only menu track failed, so the menu goes quiet rather than retrying forever.
    expect(r.player.stats().failed).toEqual(['theme']);
    expect(r.player.stats().track).toBeNull();
    r.setFailNext(null);
    r.player.setScene('round');
    expect(r.player.stats().track).not.toBeNull();
  });

  it('gives up quietly when every file fails', async () => {
    const r = rig();
    r.setFailNext((el) => (el.outcome = 'NotSupportedError'));
    r.player.unlock();
    r.player.setScene('round');
    for (let i = 0; i < 10; i++) await flush();
    const s = r.player.stats();
    expect(s.failed.sort()).toEqual(ROUND.map((t) => t.id).sort());
    expect(s.track).toBeNull();
    expect(r.requests.length).toBe(ROUND.length);
  });

  it('skips a track that never starts', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    const stuck = r.player.stats().track!;
    r.clock.t += STALL_S + 1;
    r.player.update();
    expect(r.player.stats().failed).toEqual([stuck]);
    expect(r.player.stats().track).not.toBe(stuck);
  });

  it('waits for the next gesture when the browser refuses to play', async () => {
    const r = rig();
    r.setFailNext((el) => (el.outcome = 'NotAllowedError'));
    r.player.unlock();
    r.player.setScene('menu');
    await flush();
    const d = r.decks[0];
    expect(d.el.paused).toBe(true);
    expect(r.player.stats().failed).toEqual([]);
    // A blocked track is not a stalled one.
    r.clock.t += STALL_S + 5;
    r.player.update();
    await flush();
    expect(r.player.stats().failed).toEqual([]);
    d.el.outcome = 'ok';
    r.player.unlock();
    expect(d.el.paused).toBe(false);
    expect(d.gain.valueAt(r.clock.t)).toBe(0);
    expect(d.gain.valueAt(r.clock.t + MUSIC_FADES.resume)).toBeCloseTo(MENU.gain, 5);
  });

  it('tries a refused play again once the audio clock runs, without another press', async () => {
    const r = rig();
    r.setFailNext((el) => (el.outcome = 'NotAllowedError'));
    r.player.unlock();
    r.player.setScene('menu');
    await flush();
    const d = r.decks[0];
    expect(r.requests).toHaveLength(1);
    // A suspended context's clock stands still: no retries, no churn.
    for (let i = 0; i < 5; i++) r.player.update();
    expect(r.requests).toHaveLength(1);
    // The gesture lands where unlock() never hears it; the clock starts.
    d.el.outcome = 'ok';
    r.clock.t += RETRY_S;
    r.player.update();
    expect(r.requests).toHaveLength(2);
    expect(d.el.paused).toBe(false);
    expect(d.gain.valueAt(r.clock.t + MUSIC_FADES.resume)).toBeCloseTo(MENU.gain, 5);
    await flush();
    r.clock.t += RETRY_S * 3;
    r.player.update();
    expect(r.requests).toHaveLength(2);
  });

  it('pauses while the tab is hidden and fades back in where it left off', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('round');
    r.clock.t = 30;
    r.player.setScene('menu');
    const playing = r.current()!;
    playing.el.currentTime = 12;
    r.player.setHidden(true);
    expect(r.decks.every((d) => d.el.paused)).toBe(true);
    expect(r.player.stats().decks.map((d) => d.track)).toEqual(['theme']);
    const plays = r.requests.length;
    r.clock.t = 500;
    r.player.update();
    expect(r.requests.length).toBe(plays);
    r.player.setHidden(false);
    expect(playing.el.paused).toBe(false);
    expect(playing.el.currentTime).toBe(12);
    expect(playing.gain.valueAt(500)).toBe(0);
    expect(playing.gain.valueAt(500 + MUSIC_FADES.resume)).toBeCloseTo(MENU.gain, 5);
  });

  it('starts nothing while hidden, and the wanted scene once shown', () => {
    const r = rig();
    r.player.setHidden(true);
    r.player.unlock();
    r.player.setScene('menu');
    expect(r.decks).toHaveLength(0);
    r.player.setHidden(false);
    expect(r.player.stats().track).toBe('theme');
  });

  it('never holds more than three elements through rapid scene changes', () => {
    const r = rig();
    r.player.unlock();
    for (let i = 0; i < 20; i++) {
      r.clock.t += 0.2;
      r.player.setScene(i % 2 ? 'menu' : 'round');
    }
    expect(r.decks.length).toBeLessThanOrEqual(MAX_DECKS);
    expect(r.player.stats().decks.filter((d) => d.role === 'current')).toHaveLength(1);
  });

  it('ignores an error event left over from an element that moved on', () => {
    const r = rig();
    r.player.unlock();
    r.player.setScene('menu');
    const d = r.decks[0];
    d.el.fire('error');
    expect(r.player.stats().failed).toEqual([]);
  });
});

describe('playlist', () => {
  it('has one menu theme and four or five round tracks, all with sane numbers', () => {
    expect(MUSIC_TRACKS.filter((t) => t.scene === 'menu')).toHaveLength(1);
    const round = MUSIC_TRACKS.filter((t) => t.scene === 'round');
    expect(round.length).toBeGreaterThanOrEqual(4);
    expect(round.length).toBeLessThanOrEqual(5);
    expect(new Set(MUSIC_TRACKS.map((t) => t.id)).size).toBe(MUSIC_TRACKS.length);
    for (const t of MUSIC_TRACKS) {
      expect(t.file).toMatch(/^assets\/music\/[a-z0-9-]+\.m4a$/);
      expect(t.gain).toBeGreaterThan(0.2);
      expect(t.gain).toBeLessThan(2);
      expect(t.outS).toBeLessThanOrEqual(t.durationS - MUSIC_FADES.track + 1e-6);
      expect(t.outS).toBeGreaterThan(t.durationS - 15);
    }
  });
});
