/**
 * The soundtrack player. Tracks stream through media elements, so no track is ever decoded whole
 * into memory, and nothing is created or requested until a scene is wanted, the volume is up, and a
 * gesture has unlocked sound. Fades are scheduled on the audio clock, so a frame loop that stalls
 * (a long load, a hidden tab) never stalls a fade. A file that will not load is skipped for the session.
 */
import { createRng } from '../core/rng';
import type { MusicScene } from '../core/types';
import type { MusicTrack } from './playlist';

/** The parts of HTMLAudioElement the player touches, so tests can pass a fake. */
export interface MusicElement {
  src: string;
  preload: string;
  readonly currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly error: unknown;
  play(): Promise<void> | void;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
}

/** The parts of AudioParam the player schedules. */
export interface MusicGain {
  cancelScheduledValues(time: number): unknown;
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
}

export interface MusicDeckIO {
  el: MusicElement;
  /** This element's own gain, already wired to the music bus. */
  gain: MusicGain;
}

export interface MusicHost {
  /** Seconds on the clock the gains run on. */
  now(): number;
  /** A new element wired through its own gain, or null if that cannot be done here. */
  createDeck(): MusicDeckIO | null;
  /** The URL of a track's file. */
  url(file: string): string;
}

export interface MusicDeckStats {
  track: string;
  role: 'current' | 'fading';
  playing: boolean;
  timeS: number;
}

export interface MusicStats {
  scene: MusicScene | null;
  audible: boolean;
  unlocked: boolean;
  hidden: boolean;
  /** The track playing or about to, or null. */
  track: string | null;
  decks: MusicDeckStats[];
  /** Media elements made so far. Each is reused, so this stays small. */
  elements: number;
  /** Every track started, oldest first (the last 64). */
  history: string[];
  failed: string[];
}

export interface MusicPlayer {
  setScene(scene: MusicScene | null): void;
  /** False when the music or master volume is zero: playback stops and nothing more is requested. */
  setAudible(on: boolean): void;
  /** A user gesture: start what is wanted, or retry a play the browser refused. Cheap; call on every press. */
  unlock(): void;
  /** A hidden tab pauses the soundtrack; showing it again picks up where it left off. */
  setHidden(hidden: boolean): void;
  /** Starts crossfades and frees faded elements. Cheap; call every frame. */
  update(): void;
  stats(): MusicStats;
}

/** Fade lengths in seconds. */
export const MUSIC_FADES = {
  /** From silence: the first start, a raised volume, or a scene after a stop. */
  first: 2,
  /** One round track into the next. */
  track: 4,
  /** Menu theme to round playlist and back. */
  scene: 3,
  /** The scene set to null. */
  stop: 2,
  /** Back from a hidden tab or a refused play. */
  resume: 1,
} as const;

/** At most this many elements: the one playing, one fading, and one spare for a quick change. */
export const MAX_DECKS = 3;
/** A track that has not started this long after it was asked for is skipped (s). */
export const STALL_S = 30;
/**
 * A play the browser refused is tried again this often (s) while the audio clock runs. The clock
 * only runs once the page has had a gesture, and a gesture does not always reach unlock(): a touch
 * activates the page on release, a bare Shift press not at all.
 */
export const RETRY_S = 1;
const RAMP_STEPS = 8;
const HISTORY = 64;

type Role = 'idle' | 'current' | 'fading';

interface Envelope {
  t0: number;
  t1: number;
  v0: number;
  v1: number;
}

interface Deck {
  io: MusicDeckIO;
  role: Role;
  track: MusicTrack | null;
  /** Bumped on every reassignment, so a late promise from an old track is ignored. */
  token: number;
  env: Envelope;
  retireAt: number;
  startedAt: number;
  started: boolean;
  /** play() was refused for want of a gesture; the next unlock(), or update() after `retryAt`, tries again. */
  blocked: boolean;
  retryAt: number;
}

/** Equal power: a rise follows a sine and a fall a cosine, so a crossfade holds its loudness. */
function shaped(a: number, b: number, x: number): number {
  return b >= a ? a + (b - a) * Math.sin((x * Math.PI) / 2) : b + (a - b) * Math.cos((x * Math.PI) / 2);
}

/** The envelope's value at `t`, exactly as the piecewise ramps the param was given. */
function envAt(e: Envelope, t: number): number {
  if (t <= e.t0 || e.t1 <= e.t0) return t <= e.t0 ? e.v0 : e.v1;
  if (t >= e.t1) return e.v1;
  const x = ((t - e.t0) / (e.t1 - e.t0)) * RAMP_STEPS;
  const k = Math.floor(x);
  const a = shaped(e.v0, e.v1, k / RAMP_STEPS);
  const b = shaped(e.v0, e.v1, (k + 1) / RAMP_STEPS);
  return a + (b - a) * (x - k);
}

export function createMusicPlayer(tracks: readonly MusicTrack[], host: MusicHost, seed: number): MusicPlayer {
  const rng = createRng(seed);
  const decks: Deck[] = [];
  const failed = new Set<string>();
  const history: string[] = [];
  let want: MusicScene | null = null;
  let audible = true;
  let unlocked = false;
  let hidden = false;
  let current: Deck | null = null;
  let bag: MusicTrack[] = [];
  let bagAt = 0;
  let lastRound: MusicTrack | null = null;

  const canPlay = () => want !== null && audible && unlocked && !hidden;

  /* ── Choosing ── */

  function shuffled(pool: readonly MusicTrack[]): MusicTrack[] {
    const out = pool.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    // A fresh bag never opens with the track that just ended.
    if (out.length > 1 && out[0] === lastRound) {
      const j = 1 + rng.int(out.length - 1);
      [out[0], out[j]] = [out[j], out[0]];
    }
    return out;
  }

  /** The menu theme, or the next round track from a shuffled bag: each plays once before any repeats. */
  function pick(scene: MusicScene): MusicTrack | null {
    const pool = tracks.filter((t) => t.scene === scene && !failed.has(t.id));
    if (pool.length === 0) return null;
    if (scene === 'menu') return pool[0];
    for (let pass = 0; pass < 2; pass++) {
      while (bagAt < bag.length) {
        const t = bag[bagAt++];
        if (!failed.has(t.id)) {
          lastRound = t;
          return t;
        }
      }
      bag = shuffled(pool);
      bagAt = 0;
    }
    return null;
  }

  /* ── Gains ── */

  function rampTo(d: Deck, target: number, seconds: number, now: number): void {
    const v0 = envAt(d.env, now);
    const p = d.io.gain;
    try {
      p.cancelScheduledValues(now);
      p.setValueAtTime(v0, now);
      if (seconds > 0) {
        for (let k = 1; k <= RAMP_STEPS; k++) p.linearRampToValueAtTime(shaped(v0, target, k / RAMP_STEPS), now + (seconds * k) / RAMP_STEPS);
      } else {
        p.setValueAtTime(target, now);
      }
    } catch {
      // A param that refuses a schedule keeps its last value; the next fade tries again.
    }
    d.env = { t0: now, t1: now + Math.max(0, seconds), v0, v1: target };
  }

  function setNow(d: Deck, value: number, now: number): void {
    d.env = { t0: now, t1: now, v0: value, v1: value };
    try {
      d.io.gain.cancelScheduledValues(now);
      d.io.gain.setValueAtTime(value, now);
    } catch {
      // As above.
    }
  }

  /* ── Decks ── */

  function release(d: Deck): void {
    if (current === d) current = null;
    d.role = 'idle';
    d.track = null;
    d.token++;
    d.blocked = false;
    setNow(d, 0, host.now());
    const el = d.io.el;
    try {
      el.pause();
      // Dropping the source and reloading aborts any download in flight and frees the buffer.
      el.removeAttribute('src');
      el.load();
    } catch {
      // Nothing left to stop.
    }
  }

  function acquire(): Deck | null {
    let d = decks.find((x) => x.role === 'idle');
    if (!d && decks.length < MAX_DECKS) {
      const io = host.createDeck();
      if (!io) return null;
      d = { io, role: 'idle', track: null, token: 0, env: { t0: 0, t1: 0, v0: 0, v1: 0 }, retireAt: 0, startedAt: 0, started: false, blocked: false, retryAt: 0 };
      listen(d);
      decks.push(d);
    }
    if (!d) {
      let oldest: Deck | null = null;
      for (const x of decks) if (x.role === 'fading' && (!oldest || x.retireAt < oldest.retireAt)) oldest = x;
      if (!oldest) return null;
      release(oldest);
      d = oldest;
    }
    return d;
  }

  function listen(d: Deck): void {
    const el = d.io.el;
    el.addEventListener('ended', () => {
      if (d === current) advance(MUSIC_FADES.first);
      else if (d.role === 'fading') release(d);
    });
    el.addEventListener('error', () => {
      // A load that starts clears el.error, so an error event left over from an old source is ignored.
      if (d.role !== 'idle' && el.error) fail(d);
    });
    el.addEventListener('timeupdate', () => service());
  }

  function tryPlay(d: Deck): void {
    const token = d.token;
    const refused = (err: unknown) => {
      if (token !== d.token || d.role === 'idle') return;
      const name = (err as { name?: string } | null)?.name;
      // A pause or a new source interrupted the start. That is not the file's fault.
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        d.blocked = true;
        d.retryAt = host.now() + RETRY_S;
        return;
      }
      fail(d);
    };
    try {
      const p = d.io.el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (token === d.token) d.blocked = false;
        }, refused);
      }
    } catch (err) {
      refused(err);
    }
  }

  function fail(d: Deck): void {
    if (d.track) failed.add(d.track.id);
    const was = d === current;
    release(d);
    if (was && canPlay()) start(MUSIC_FADES.first);
  }

  /* ── Playing ── */

  /** Fade out whatever plays and bring in the next track for the wanted scene. */
  function start(fade: number): void {
    const now = host.now();
    const out = current;
    if (out) {
      out.role = 'fading';
      out.retireAt = now + fade + 0.05;
      rampTo(out, 0, fade, now);
      current = null;
    }
    const track = want ? pick(want) : null;
    if (!track) return;
    const d = acquire();
    if (!d) return;
    d.role = 'current';
    d.track = track;
    d.token++;
    d.startedAt = now;
    d.started = false;
    d.blocked = false;
    setNow(d, 0, now);
    rampTo(d, track.gain, out ? fade : MUSIC_FADES.first, now);
    current = d;
    history.push(track.id);
    if (history.length > HISTORY) history.shift();
    try {
      d.io.el.preload = 'none';
      d.io.el.src = host.url(track.file);
    } catch {
      fail(d);
      return;
    }
    tryPlay(d);
  }

  /** The current track is ending: crossfade to the next, over whatever time it has left. */
  function advance(fade: number): void {
    if (!canPlay()) return;
    start(fade);
  }

  function stopAll(fade: number): void {
    const now = host.now();
    for (const d of decks) {
      if (d.role === 'idle') continue;
      if (fade <= 0) release(d);
      else if (d.role === 'current') {
        // Decks already fading keep their own, shorter, fade.
        d.role = 'fading';
        d.retireAt = now + fade + 0.05;
        rampTo(d, 0, fade, now);
      }
    }
    current = null;
  }

  /** Bring the current deck back in from silence, e.g. after a hidden tab or a refused play. */
  function resume(d: Deck, track: MusicTrack): void {
    const now = host.now();
    d.blocked = false;
    d.startedAt = now;
    setNow(d, 0, now);
    rampTo(d, track.gain, MUSIC_FADES.resume, now);
    tryPlay(d);
  }

  function sync(fade: number): void {
    if (!canPlay()) return;
    if (current && current.track?.scene === want) return;
    start(current ? fade : MUSIC_FADES.first);
  }

  function service(): void {
    const now = host.now();
    for (const d of decks) if (d.role === 'fading' && now >= d.retireAt) release(d);
    const d = current;
    if (!d || !d.track || !canPlay()) return;
    if (d.blocked) {
      if (now >= d.retryAt) {
        d.retryAt = now + RETRY_S;
        resume(d, d.track);
      }
      return;
    }
    const el = d.io.el;
    const t = el.currentTime;
    if (t > 0) d.started = true;
    if (d.started) {
      const end = Number.isFinite(el.duration) && el.duration > 0 ? Math.min(el.duration, d.track.durationS) : d.track.durationS;
      const at = Math.min(d.track.outS, end - 0.5);
      if (t >= at) advance(Math.max(0.5, Math.min(MUSIC_FADES.track, end - t)));
    } else if (now - d.startedAt > STALL_S) {
      fail(d);
    }
  }

  return {
    setScene(scene) {
      if (scene === want) return;
      want = scene;
      if (scene === null) stopAll(MUSIC_FADES.stop);
      else sync(MUSIC_FADES.scene);
    },
    setAudible(on) {
      if (on === audible) return;
      audible = on;
      // Nothing is heard at zero, so stop at once and free every element: no more requests.
      if (!on) stopAll(0);
      else sync(MUSIC_FADES.first);
    },
    unlock() {
      unlocked = true;
      const d = current;
      if (d?.blocked && d.track && canPlay()) resume(d, d.track);
      else sync(MUSIC_FADES.first);
    },
    setHidden(h) {
      if (h === hidden) return;
      hidden = h;
      const now = host.now();
      if (h) {
        for (const d of decks) if (d.role === 'fading') release(d);
        if (current) {
          try {
            current.io.el.pause();
          } catch {
            // Already stopped.
          }
          setNow(current, 0, now);
        }
        return;
      }
      const d = current;
      if (d?.track && canPlay() && d.track.scene === want) resume(d, d.track);
      else sync(MUSIC_FADES.first);
    },
    update() {
      service();
    },
    stats() {
      const out: MusicDeckStats[] = [];
      for (const d of decks) {
        if (d.role === 'idle' || !d.track) continue;
        out.push({ track: d.track.id, role: d.role, playing: !d.io.el.paused, timeS: d.io.el.currentTime });
      }
      return {
        scene: want,
        audible,
        unlocked,
        hidden,
        track: current?.track?.id ?? null,
        decks: out,
        elements: decks.length,
        history: history.slice(),
        failed: [...failed],
      };
    },
  };
}
