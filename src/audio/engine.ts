/**
 * The audio engine. Nothing touches Web Audio until prepare() or unlock(), and when there is no
 * Web Audio every method is a quiet no-op. Each sound is a short-lived graph that disconnects
 * itself when it ends; caps per sound and overall keep a burst of calls from piling up nodes.
 */
import { clamp } from '../core/math';
import { createRng, hashSeed } from '../core/rng';
import { defaultSettings } from '../core/storage';
import type { AudioEngine, MusicScene, SfxId, SurfaceType, ThemeId } from '../core/types';
import { publicUrl } from '../core/url';
import { jobEnd, jobStart, JOBS_ON } from '../render/jobs';
import { createBed, type AmbienceBed } from './ambience';
import { noiseBankJobs, ShotCache, Voice, type NoiseBank, type NoiseFill } from './dsp';
import { createMusicPlayer, type MusicPlayer, type MusicStats } from './music';
import { MUSIC_TRACKS, type MusicTrack } from './playlist';
import { renderOffThread, renderWorkerReady } from './renderClient';
import { BASKET_SAMPLES, DEFAULT_INTENSITY, RECIPES, SHOTS, VOICE_CAP, type Recipe } from './sfx';

interface SoundEntry {
  recipe: Recipe;
  /** At most this many at once; the oldest is cut when a new one starts. */
  cap: number;
}

const BUILT_IN = new Map<string, SoundEntry>(
  (Object.keys(RECIPES) as SfxId[]).map((id) => [id, { recipe: RECIPES[id], cap: VOICE_CAP[id] }]),
);
const EXTRA = new Map<string, SoundEntry>();

/**
 * Adds a sound that AudioEngine.play plays by `id`, for modules with sounds of their own (wildlife).
 * Registering an id again replaces it; a built-in id cannot be replaced. `cap` defaults to 2.
 */
export function registerSound(id: string, recipe: Recipe, opts: { cap?: number } = {}): void {
  if (BUILT_IN.has(id)) throw new Error(`audio: "${id}" is a built-in sound`);
  EXTRA.set(id, { recipe, cap: Math.max(1, Math.round(opts.cap ?? 2)) });
}

/** Ids added with registerSound. */
export function registeredSounds(): string[] {
  return [...EXTRA.keys()];
}

/** The recipe and cap for an id, built-in or registered, or undefined: such ids play nothing. */
export function soundEntry(id: string): SoundEntry | undefined {
  return BUILT_IN.get(id) ?? EXTRA.get(id);
}

export interface AudioEngineOptions {
  /** Use this context instead of opening one, e.g. an OfflineAudioContext to measure sounds. */
  context?: BaseAudioContext;
  seed?: number;
  /** Soft safety clip on the master bus. Default true. Off lets a lab see each sound's raw peak. */
  limiter?: boolean;
  /** Seeds the round shuffle. Default: derived from `seed`. */
  musicSeed?: number;
  /** The soundtrack. Default: the built-in playlist. An empty list turns music off. */
  tracks?: readonly MusicTrack[];
}

export interface AudioStats {
  /** Sound effects still holding nodes. */
  voices: number;
  /** Live nodes across effects, flight, and ambience. */
  nodes: number;
  flight: boolean;
  /** Ambience beds, counting one that is fading out. */
  beds: number;
}

export type AudioBus = 'sfx' | 'ambience' | 'music';

/** Capture-time hooks for tools/audio-capture.mjs. Nothing here changes the mix until a tool sets it. */
export interface AudioDebugHooks {
  /** Master as heard (after the safety clip) and each bus after its volume. Null before the context opens. */
  buses(): { master: AudioNode; sfx: AudioNode; ambience: AudioNode; music: AudioNode } | null;
  /** The current ambience bed's layers by name. */
  layers(): Readonly<Record<string, GainNode>>;
  /** Called with the context time on every play, setFlight, and setAmbience, before anything is dropped. */
  onCall: ((name: 'play' | 'setFlight' | 'setAmbience', args: unknown[], t: number) => void) | null;
  /** Sound ids that play nothing; 'flight' silences the whir. */
  readonly muted: Set<string>;
  /** Mutes an ambience layer by name, in this bed and the ones after it. */
  muteLayer(name: string, on: boolean): void;
  /** Keeps only this bus's volume up; null restores the mix. */
  solo(bus: AudioBus | null): void;
}

export interface AudioEngineDebug extends AudioEngine {
  /**
   * Opens the context and starts building noise and one-shots in idle time, without starting
   * sound. Opening an AudioContext blocks for 100 to 200 ms the first time in a page; doing it
   * ahead keeps that off the first press, which on a quick-start round is a swing.
   */
  prepare(): void;
  /** True once noise, one-shots and the ambience bed's buffers are built. */
  readonly warm: boolean;
  readonly context: BaseAudioContext | null;
  stats(): AudioStats;
  /** The soundtrack player's state, or null before the first unlock or without a live context. */
  musicStats(): MusicStats | null;
  /** Schedule ambience events up to this context time. update() does this as time passes. */
  pump(until: number): void;
  readonly debug: AudioDebugHooks;
}

/** Most effects at once. Past this the oldest is cut. */
export const MAX_VOICES = 32;
/**
 * Music bus gain at a full slider. Tracks arrive normalized to -20 LUFS, so at the default settings
 * the soundtrack plays near -42 LUFS: a little under the forest and links ambience (-39 and -40 LUFS
 * at 4 m/s), above the desert's (-45). Set by the quietest effect that must read over it, the disc
 * release: its loudest 100 ms is -38 LUFS at mid strength and -36 on a drive, against the music's
 * 100 ms median of -43 to -45 and 90th percentile of -37 to -40. At 0.7 a mid release only matched the music's median. The chains (-25 to -22 LUFS
 * over 100 ms) clear that median by 17 dB or more. A full slider brings the music to about -30 LUFS.
 */
export const MUSIC_LEVEL = 0.5;
/** The music setting older saves lack reads as this. */
export const DEFAULT_MUSIC_VOLUME = 0.5;
/**
 * A whir that setFlight has not refreshed for this long fades out on its own, in the audio graph, so
 * a caller that never says the flight ended, or a page that stops calling, cannot leave it on.
 */
export const FLIGHT_HOLD_S = 0.4;
/** Scheduling lead so a sound never starts in the past. */
const LEAD = 0.005;
/** How far ahead ambience events are scheduled. */
const LOOKAHEAD = 2;
/** Samples of noise per warm-up step: about 0.3 ms here, 1.3 ms on a CPU four times slower. */
const WARM_SLICE = 8192;
/** Most warm-up work per idle callback (ms), so a press that arrives meanwhile waits little. */
const WARM_BUDGET_MS = 3;

interface Playing {
  id: string;
  v: Voice;
  stolen: boolean;
}

interface Flight {
  nodes: AudioNode[];
  src: AudioBufferSourceNode;
  lfo: OscillatorNode;
  bp: BiquadFilterNode;
  bp2: BiquadFilterNode;
  lfoFreq: AudioParam;
  level: GainNode;
  pan: StereoPannerNode;
  /** Context time to tear down, once the whir has faded. Infinity while flying. */
  stopAt: number;
  /** Context time of the last setFlight that kept it going. */
  refreshedAt: number;
}

function openContext(): BaseAudioContext | null {
  if (typeof window === 'undefined') return null;
  const g = globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  return Ctor ? new Ctor({ latencyHint: 'interactive' }) : null;
}

/** A transparent curve below 0.65 that bends smoothly to a ceiling just under -1 dBFS. */
function safetyCurve(): Float32Array<ArrayBuffer> {
  const n = 4097;
  const c = new Float32Array(n);
  const knee = 0.65;
  const room = 0.24;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + room * Math.tanh((a - knee) / room);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

export function createAudioEngine(opts: AudioEngineOptions = {}): AudioEngineDebug {
  let ctx: BaseAudioContext | null = null;
  let disabled = false;
  let realtime = false;
  let noise: NoiseBank | null = null;
  let shots: ShotCache | null = null;
  let whiteFills: NoiseFill[] = [];
  let wideFills: NoiseFill[] = [];
  let warmQueued = false;
  let resumeAskedAt = -Infinity;
  let master: GainNode | null = null;
  let sfxBus: GainNode | null = null;
  let ambBus: GainNode | null = null;
  let musicBus: GainNode | null = null;
  let player: MusicPlayer | null = null;
  const busNodes: AudioNode[] = [];
  const rng = createRng(opts.seed ?? 0x5eed);
  // rng.fork(label) is createRng(hashSeed(this base, 'fork', label)): a worker rebuilds a voice's stream from it.
  const rngBase = hashSeed(opts.seed ?? 0x5eed);
  let serial = 0;
  let warned = false;

  const defaults = defaultSettings();
  const vol = {
    master: defaults.masterVolume,
    sfx: defaults.sfxVolume,
    ambience: defaults.ambienceVolume,
    music: defaults.musicVolume ?? DEFAULT_MUSIC_VOLUME,
  };
  let wantAmbience: { theme: ThemeId | null; wind: number } = { theme: null, wind: 0 };
  let wantMusic: MusicScene | null = null;

  const muted = new Set<string>();
  const mutedLayers = new Set<string>();
  let soloBus: AudioBus | null = null;
  let onCall: AudioDebugHooks['onCall'] = null;
  const busLevel = (bus: AudioBus) =>
    soloBus && soloBus !== bus ? 0 : bus === 'music' ? curve(vol.music) * MUSIC_LEVEL : curve(bus === 'sfx' ? vol.sfx : vol.ambience);

  const playing: Playing[] = [];
  let flight: Flight | null = null;
  let bed: AmbienceBed | null = null;
  const fadingBeds: { bed: AmbienceBed; end: number }[] = [];

  // Sliders feel even when the gain is the square of the setting.
  const curve = (x: number) => clamp(x, 0, 1) ** 2;

  function open(): boolean {
    if (ctx) return true;
    if (disabled) return false;
    try {
      ctx = opts.context ?? openContext();
    } catch {
      ctx = null;
    }
    if (!ctx) {
      disabled = true;
      return false;
    }
    realtime = typeof AudioContext !== 'undefined' && ctx instanceof AudioContext;
    try {
      const jobs = noiseBankJobs(ctx, rng.fork('noise'));
      whiteFills = jobs.white;
      wideFills = jobs.wide;
      const bank = jobs.bank;
      // Any use before the warm-up gets there finishes that buffer on the spot.
      noise = {
        get white() {
          if (whiteFills.length) finish(whiteFills);
          return bank.white;
        },
        get pinkWide() {
          if (wideFills.length) finish(wideFills);
          return bank.pinkWide;
        },
        get brownWide() {
          if (wideFills.length) finish(wideFills);
          return bank.brownWide;
        },
        get whiteLong() {
          if (wideFills.length) finish(wideFills);
          return bank.whiteLong;
        },
      };
      shots = new ShotCache(ctx, rng.fork('shots'), SHOTS);
      master = ctx.createGain();
      sfxBus = ctx.createGain();
      ambBus = ctx.createGain();
      musicBus = ctx.createGain();
      sfxBus.connect(master);
      ambBus.connect(master);
      musicBus.connect(master);
      busNodes.push(master, sfxBus, ambBus, musicBus);
      if (opts.limiter ?? true) {
        const shaper = ctx.createWaveShaper();
        shaper.curve = safetyCurve();
        shaper.oversample = 'none';
        master.connect(shaper);
        shaper.connect(ctx.destination);
        busNodes.push(shaper);
      } else {
        master.connect(ctx.destination);
      }
      master.gain.value = curve(vol.master);
      sfxBus.gain.value = busLevel('sfx');
      ambBus.gain.value = busLevel('ambience');
      musicBus.gain.value = busLevel('music');
    } catch {
      ctx = null;
      disabled = true;
      return false;
    }
    // An offline render needs everything before it starts; a live page builds it in idle time.
    if (opts.context) while (!warmStep());
    else scheduleWarm();
    applyAmbience();
    startMusic();
    return true;
  }

  /* ───────────── Warm-up ───────────── */

  function finish(fills: NoiseFill[]): void {
    const j = jobStart();
    for (const f of fills) while (!f.step(Infinity));
    fills.length = 0;
    jobEnd('sound: noise bank', j);
  }

  /** One small piece of the build: white noise first (effects need it), then one-shots, then beds. */
  function warmStep(): boolean {
    if (whiteFills.length) {
      if (whiteFills[0].step(WARM_SLICE)) whiteFills.shift();
      return false;
    }
    if (shots && !shots.done) {
      shots.step();
      return false;
    }
    if (wideFills.length) {
      if (wideFills[0].step(WARM_SLICE)) wideFills.shift();
      return false;
    }
    return true;
  }

  function scheduleWarm(): void {
    if (warmQueued) return;
    warmQueued = true;
    const run = (deadline?: IdleDeadline) => {
      warmQueued = false;
      const budget = deadline && !deadline.didTimeout ? Math.min(WARM_BUDGET_MS, deadline.timeRemaining()) : WARM_BUDGET_MS;
      const t0 = performance.now();
      let done = false;
      do done = warmStep();
      while (!done && performance.now() - t0 < budget);
      jobEnd('sound: warm', t0);
      if (!done) scheduleWarm();
      // A bed asked for while the noise was still being made starts now.
      else if (wantAmbience.theme && !bed) applyAmbience();
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 250 });
    else setTimeout(run, 0);
  }

  /**
   * A live context that has not started would queue sounds and play them all at once when it does.
   * resume() takes a moment to land, so the sound of the press that asked for it still plays.
   */
  const silent = () => !ctx || (realtime && ctx.state !== 'running' && performance.now() - resumeAskedAt > 500);

  /* ───────────── Music ───────────── */

  const musicAudible = () => vol.master > 0 && vol.music > 0;

  /** Media elements need a live context in a page; an offline lab renders without music. */
  function startMusic(): void {
    const tracks = opts.tracks ?? MUSIC_TRACKS;
    if (!realtime || !musicBus || tracks.length === 0) return;
    if (typeof document === 'undefined' || typeof Audio === 'undefined') return;
    const c = ctx as AudioContext;
    const bus = musicBus;
    player = createMusicPlayer(
      tracks,
      {
        now: () => c.currentTime,
        url: (file) => publicUrl(file),
        createDeck() {
          try {
            const el = new Audio();
            el.preload = 'none';
            const gain = c.createGain();
            gain.gain.value = 0;
            c.createMediaElementSource(el).connect(gain);
            gain.connect(bus);
            return { el, gain: gain.gain };
          } catch {
            return null;
          }
        },
      },
      opts.musicSeed ?? rng.fork('music').int(0x7fffffff),
    );
    player.setAudible(musicAudible());
    player.setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', () => player?.setHidden(document.visibilityState === 'hidden'));
    player.setScene(wantMusic);
  }

  /* ───────────── Effects ───────────── */

  function disposeVoice(p: Playing): void {
    const i = playing.indexOf(p);
    if (i >= 0) playing.splice(i, 1);
    if (p.v.done) return;
    p.v.done = true;
    for (const s of p.v.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        // Already stopped.
      }
    }
    for (const n of p.v.nodes) n.disconnect();
  }

  /** Cut a voice quickly without a click. It cleans up when its sources end. */
  function steal(p: Playing, now: number): void {
    p.stolen = true;
    const g = p.v.out.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + 0.015);
    for (const s of p.v.sources) {
      try {
        s.stop(now + 0.02);
      } catch {
        // Already stopped.
      }
    }
    p.v.end = Math.min(p.v.end, now + 0.02);
  }

  function makeRoom(id: string, cap: number, now: number): void {
    let same = 0;
    let active = 0;
    let stolen = 0;
    for (const p of playing) {
      if (p.stolen) {
        stolen++;
        continue;
      }
      active++;
      if (p.id === id) same++;
    }
    // Cut voices fade for 20 ms; a flood of calls inside that window must not grow the list.
    if (stolen >= MAX_VOICES) {
      const oldest = playing.find((p) => p.stolen);
      if (oldest) disposeVoice(oldest);
    }
    if (same >= cap) {
      const oldest = playing.find((p) => !p.stolen && p.id === id);
      if (oldest) {
        steal(oldest, now);
        active--;
      }
    }
    if (active >= MAX_VOICES) {
      const oldest = playing.find((p) => !p.stolen);
      if (oldest) steal(oldest, now);
    }
  }

  function play(id: string, o?: { intensity?: number; pan?: number; surface?: SurfaceType }): void {
    if (onCall && ctx) onCall('play', [id, o], ctx.currentTime);
    if (muted.has(id)) return;
    if (!ctx || !noise || !sfxBus || silent()) return;
    if (vol.master <= 0 || vol.sfx <= 0) return;
    const entry = soundEntry(id);
    if (!entry) return;
    const recipe = entry.recipe;
    const now = ctx.currentTime;
    makeRoom(id, entry.cap, now);
    const voiceSeed = hashSeed(rngBase, 'fork', serial);
    const v = new Voice(ctx, noise, rng.fork(serial++), now + LEAD, shots);
    const p: Playing = { id, v, stolen: false };
    const offThread = realtime && !!BASKET_SAMPLES[id] && renderWorkerReady();
    try {
      const pan = ctx.createStereoPanner();
      pan.pan.value = clamp(o?.pan ?? 0, -1, 1);
      v.nodes.push(pan);
      v.out.connect(pan);
      pan.connect(sfxBus);
      const intensity = clamp(Number.isFinite(o?.intensity) ? (o?.intensity as number) : DEFAULT_INTENSITY, 0, 1);
      if (offThread) {
        playRendered(p, id, voiceSeed, intensity);
        return;
      }
      const j = jobStart();
      recipe(v, { intensity, surface: o?.surface });
      if (JOBS_ON) jobEnd(`sound: ${id}`, j);
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(`audio: ${id} failed`, err);
      }
      disposeVoice(p);
      return;
    }
    playing.push(p);
    let left = v.sources.length;
    if (left === 0) {
      disposeVoice(p);
      return;
    }
    for (const s of v.sources) {
      s.onended = () => {
        if (--left === 0) disposeVoice(p);
      };
    }
  }

  /**
   * A basket sound rendered in the worker: the voice waits, panned and counted, and plays the samples
   * the page would have made as soon as they come back (a frame or so after the hit).
   */
  function playRendered(p: Playing, id: string, seed: number, intensity: number): void {
    const v = p.v;
    const c = ctx!;
    // Kept alive for the sweep until the samples come.
    v.end = c.currentTime + 2;
    playing.push(p);
    void renderOffThread({ kind: 'sfx', sound: id, seed, sr: c.sampleRate, intensity }).then((data) => {
      if (p.stolen || v.done || !ctx) return;
      if (!data) {
        // No worker after all: render it here, late.
        try {
          RECIPES[id as SfxId]?.(v, { intensity, surface: undefined });
        } catch {
          disposeVoice(p);
          return;
        }
      } else {
        v.samples(data, Math.max(v.t0, c.currentTime + LEAD), v.out);
      }
      let left = v.sources.length;
      if (left === 0) {
        disposeVoice(p);
        return;
      }
      for (const s of v.sources) {
        s.onended = () => {
          if (--left === 0) disposeVoice(p);
        };
      }
    });
  }

  /* ───────────── Flight whir ───────────── */

  function buildFlight(now: number): Flight {
    const c = ctx as BaseAudioContext;
    const src = c.createBufferSource();
    src.buffer = (noise as NoiseBank).white;
    src.loop = true;
    // Two band-passes in series: one alone leaves enough highs that the whir never darkens as it slows.
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.3;
    bp.frequency.value = 600;
    const bp2 = c.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.Q.value = 0.9;
    bp2.frequency.value = 600;
    // The spinning disc flutters the air it cuts.
    const am = c.createGain();
    am.gain.value = 0.75;
    const lfo = c.createOscillator();
    lfo.frequency.value = 12;
    const depth = c.createGain();
    depth.gain.value = 0.25;
    const level = c.createGain();
    level.gain.value = 0;
    const pan = c.createStereoPanner();
    src.connect(bp);
    bp.connect(bp2);
    bp2.connect(am);
    lfo.connect(depth);
    depth.connect(am.gain);
    am.connect(level);
    level.connect(pan);
    pan.connect(sfxBus as GainNode);
    src.start(now);
    lfo.start(now);
    return { nodes: [src, bp, bp2, am, lfo, depth, level, pan], src, lfo, bp, bp2, lfoFreq: lfo.frequency, level, pan, stopAt: Infinity, refreshedAt: now };
  }

  function teardownFlight(): void {
    if (!flight) return;
    try {
      flight.src.stop();
      flight.lfo.stop();
    } catch {
      // Already stopped.
    }
    for (const n of flight.nodes) n.disconnect();
    flight = null;
  }

  function setFlight(speed: number, pan: number): void {
    if (onCall && ctx) onCall('setFlight', [speed, pan], ctx.currentTime);
    if (muted.has('flight')) speed = 0;
    if (!ctx || !noise) return;
    if (silent() && !flight) return;
    const now = ctx.currentTime;
    const s = Number.isFinite(speed) ? Math.max(0, speed) : 0;
    if (s < 0.5) {
      if (flight && flight.stopAt === Infinity) {
        flight.level.gain.setTargetAtTime(0, now, 0.05);
        flight.stopAt = now + 0.5;
      }
      return;
    }
    if (!flight) flight = buildFlight(now);
    flight.stopAt = Infinity;
    flight.refreshedAt = now;
    const x = clamp(s / 30, 0, 1.2);
    // White noise through the band-pass near 1 kHz, brought to unit RMS, then to the whir level.
    const norm = 4 / Math.sqrt(((Math.PI / 2) * (1000 / 1.3)) / (ctx.sampleRate / 2));
    const level = flight.level.gain;
    // Drops the fade the last call left waiting, then leaves a new one.
    level.cancelScheduledValues(now + 1e-4);
    level.setTargetAtTime(0.05 * norm * x ** 1.5, now, 0.06);
    level.setTargetAtTime(0, now + FLIGHT_HOLD_S, 0.05);
    flight.bp.frequency.setTargetAtTime(220 + 42 * s, now, 0.05);
    flight.bp2.frequency.setTargetAtTime(220 + 42 * s, now, 0.05);
    flight.lfoFreq.setTargetAtTime(8 + 0.5 * s, now, 0.1);
    flight.pan.pan.setTargetAtTime(clamp(Number.isFinite(pan) ? pan : 0, -1, 1), now, 0.05);
  }

  /* ───────────── Ambience ───────────── */

  function applyAmbience(): void {
    if (!ctx || !noise || !ambBus) return;
    const now = ctx.currentTime;
    const { theme, wind } = wantAmbience;
    if (bed && bed.theme === theme) {
      bed.setWind(wind, now);
      return;
    }
    if (bed) {
      fadingBeds.push({ bed, end: bed.fadeOut(now, 1.2) });
      bed = null;
    }
    // A bed needs the long noise. Asked for before the warm-up has made it, it waits for the warm-up
    // (which starts it) rather than make the rest at once on this frame.
    if (theme && (whiteFills.length || wideFills.length)) {
      scheduleWarm();
      return;
    }
    if (theme) {
      const j = jobStart();
      const label = `bed${serial++}`;
      // A live page renders the bed's far calls in the worker, from the bed's own seed.
      const seed = realtime && renderWorkerReady() ? hashSeed(rngBase, 'fork', label) : undefined;
      bed = createBed(ctx, noise, rng.fork(label), theme, ambBus, wind, now + LEAD, seed);
      bed.schedule(now + LOOKAHEAD);
      jobEnd('sound: ambience bed', j);
      for (const name of mutedLayers) {
        const g = bed.layers()[name];
        if (g) g.gain.value = 0;
      }
    }
  }

  /* ───────────── Housekeeping ───────────── */

  function sweep(now: number): void {
    for (let i = playing.length - 1; i >= 0; i--) {
      const p = playing[i];
      // onended does this; the sweep is a backstop for engines that drop the event.
      if (p.v.end + 0.25 < now) disposeVoice(p);
    }
    if (flight && flight.stopAt === Infinity && now - flight.refreshedAt > FLIGHT_HOLD_S) flight.stopAt = flight.refreshedAt + FLIGHT_HOLD_S + 0.5;
    if (flight && now > flight.stopAt) teardownFlight();
    for (let i = fadingBeds.length - 1; i >= 0; i--) {
      if (fadingBeds[i].end + 0.1 < now) {
        fadingBeds[i].bed.dispose();
        fadingBeds.splice(i, 1);
      }
    }
    bed?.sweep(now);
  }

  return {
    get context() {
      return ctx;
    },
    get warm() {
      return !!ctx && whiteFills.length === 0 && wideFills.length === 0 && !!shots?.done;
    },
    prepare() {
      open();
    },
    unlock() {
      if (!open() || !ctx) return;
      if (realtime && ctx.state !== 'running') {
        resumeAskedAt = performance.now();
        (ctx as AudioContext).resume().catch(() => {
          // Still locked; the next gesture tries again.
        });
      }
      player?.unlock();
    },
    setVolumes(m, s, a, mu) {
      vol.master = Number.isFinite(m) ? clamp(m, 0, 1) : vol.master;
      vol.sfx = Number.isFinite(s) ? clamp(s, 0, 1) : vol.sfx;
      vol.ambience = Number.isFinite(a) ? clamp(a, 0, 1) : vol.ambience;
      // Callers that predate music pass three numbers; the music level stays as it was.
      vol.music = mu !== undefined && Number.isFinite(mu) ? clamp(mu, 0, 1) : vol.music;
      if (!ctx || !master || !sfxBus || !ambBus || !musicBus) return;
      const now = ctx.currentTime;
      master.gain.setTargetAtTime(curve(vol.master), now, 0.03);
      sfxBus.gain.setTargetAtTime(busLevel('sfx'), now, 0.03);
      ambBus.gain.setTargetAtTime(busLevel('ambience'), now, 0.03);
      // Slower, so a pause eases the music down rather than stepping it.
      musicBus.gain.setTargetAtTime(busLevel('music'), now, 0.12);
      player?.setAudible(musicAudible());
    },
    setMusic(scene) {
      wantMusic = scene ?? null;
      player?.setScene(wantMusic);
    },
    play,
    setAmbience(theme, windSpeed) {
      if (onCall && ctx) onCall('setAmbience', [theme, windSpeed], ctx.currentTime);
      wantAmbience = { theme, wind: Number.isFinite(windSpeed) ? Math.max(0, windSpeed) : 0 };
      applyAmbience();
    },
    setFlight,
    update() {
      if (!ctx) return;
      const now = ctx.currentTime;
      sweep(now);
      const j = jobStart();
      bed?.schedule(now + LOOKAHEAD);
      jobEnd('sound: ambience', j);
      player?.update();
    },
    musicStats() {
      return player?.stats() ?? null;
    },
    pump(until) {
      bed?.schedule(until);
    },
    debug: {
      buses() {
        if (!master || !sfxBus || !ambBus || !musicBus) return null;
        // The safety clip, when there is one, is the last bus node and the one that feeds the speakers.
        const heard = busNodes[busNodes.length - 1];
        return { master: heard, sfx: sfxBus, ambience: ambBus, music: musicBus };
      },
      layers: () => bed?.layers() ?? {},
      get onCall() {
        return onCall;
      },
      set onCall(f) {
        onCall = f;
      },
      muted,
      muteLayer(name, on) {
        if (on) mutedLayers.add(name);
        else mutedLayers.delete(name);
        const g = bed?.layers()[name];
        if (g) g.gain.value = on ? 0 : 1;
      },
      solo(bus) {
        soloBus = bus;
        if (!ctx || !sfxBus || !ambBus || !musicBus) return;
        const now = ctx.currentTime;
        sfxBus.gain.setTargetAtTime(busLevel('sfx'), now, 0.03);
        ambBus.gain.setTargetAtTime(busLevel('ambience'), now, 0.03);
        musicBus.gain.setTargetAtTime(busLevel('music'), now, 0.03);
      },
    },
    stats() {
      let nodes = 0;
      for (const p of playing) nodes += p.v.nodes.length;
      if (flight) nodes += flight.nodes.length;
      if (bed) nodes += bed.nodeCount();
      for (const f of fadingBeds) nodes += f.bed.nodeCount();
      return { voices: playing.length, nodes, flight: flight !== null, beds: (bed ? 1 : 0) + fadingBeds.length };
    },
  };
}
