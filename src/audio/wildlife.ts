/**
 * Wildlife sounds: wingbeats on a flush, and a few alarm calls. All synthesized into short
 * buffers (pure functions, so Node can test them), played through the engine like any effect.
 * They are registered under their own ids so the engine plays them by name; wildlife is
 * background, so every peak sits well under the game's own sounds.
 */
import type { Rng } from '../core/rng';
import { edgeFade, normalize, type Voice } from './dsp';
import { registerSound } from './engine';
import type { Recipe } from './sfx';

export const WILDLIFE_SOUNDS = [
  'wildlifeWingsSmall', 'wildlifeWingsLarge', 'wildlifeWingsHeavy', 'wildlifeWingsCovey',
  'wildlifeSquirrel', 'wildlifeGull', 'wildlifeCrow', 'wildlifeRaven', 'wildlifeDuck',
  'wildlifeQuail', 'wildlifeHawk', 'wildlifePeep',
] as const;
export type WildlifeSoundId = (typeof WILDLIFE_SOUNDS)[number];

/* ───────────────────────────── Building blocks ───────────────────────────── */

/** Two-pole resonant band-pass over white noise, written into `out` with an envelope. */
function noiseBurst(out: Float32Array, sr: number, rng: Rng, t0: number, dur: number, f: number, q: number, amp: number, attack: number): void {
  const n0 = Math.max(0, Math.round(t0 * sr));
  const n1 = Math.min(out.length, n0 + Math.round(dur * sr));
  const w = (2 * Math.PI * f) / sr;
  const r = Math.exp(-w / (2 * q));
  const a1 = -2 * r * Math.cos(w);
  const a2 = r * r;
  const g = (1 - r) * 2;
  let y1 = 0;
  let y2 = 0;
  const na = Math.max(1, Math.round(attack * sr));
  const len = Math.max(1, n1 - n0);
  for (let n = n0; n < n1; n++) {
    const k = n - n0;
    const env = k < na ? k / na : Math.pow(1 - (k - na) / Math.max(1, len - na), 2);
    const x = (rng.next() * 2 - 1) * env;
    const y = g * x - a1 * y1 - a2 * y2;
    y2 = y1;
    y1 = y;
    out[n] += y * amp;
  }
}

/**
 * A voiced note: a buzz of harmonics whose pitch follows `pitch(t)` (0..1 of the note), shaped by
 * `env(t)`. `bright` tilts the harmonics; `rough` adds noise to the pitch for harsh calls.
 */
function note(
  out: Float32Array, sr: number, rng: Rng, t0: number, dur: number,
  pitch: (u: number) => number, env: (u: number) => number, amp: number, harmonics: number, bright: number, rough = 0,
): void {
  const n0 = Math.max(0, Math.round(t0 * sr));
  const n1 = Math.min(out.length, n0 + Math.round(dur * sr));
  let ph = rng.next() * Math.PI * 2;
  let jitter = 0;
  for (let n = n0; n < n1; n++) {
    const u = (n - n0) / Math.max(1, n1 - n0);
    if (rough > 0 && (n & 31) === 0) jitter = (rng.next() * 2 - 1) * rough;
    const f = pitch(u) * (1 + jitter);
    ph += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let h = 1; h <= harmonics; h++) {
      if (f * h > sr * 0.45) break;
      s += Math.sin(ph * h) * Math.pow(h, -bright);
    }
    out[n] += s * env(u) * amp;
  }
}

/** A simple one-pole low-pass in place, to take the edge off. */
function soften(out: Float32Array, sr: number, f: number): void {
  const k = 1 - Math.exp((-2 * Math.PI * f) / sr);
  let y = 0;
  for (let i = 0; i < out.length; i++) {
    y += k * (out[i] - y);
    out[i] = y;
  }
}

/** A wingbeat flurry: `beats` swishes at `rate` per second, each a short noise band, the first strongest. */
function wingbeats(sr: number, rng: Rng, o: { beats: number; rate: number; f: number; q: number; swish: number; birds?: number; decay?: number }): Float32Array {
  const birds = o.birds ?? 1;
  const span = o.beats / o.rate + 0.25 + (birds > 1 ? 0.25 : 0);
  const out = new Float32Array(Math.ceil(span * sr));
  for (let b = 0; b < birds; b++) {
    const start = birds > 1 ? rng.range(0, 0.25) : 0;
    const rate = o.rate * rng.range(0.92, 1.08);
    for (let i = 0; i < o.beats; i++) {
      const t = start + i / rate + rng.range(-0.004, 0.004);
      const a = Math.pow(o.decay ?? 0.86, i) * rng.range(0.75, 1);
      noiseBurst(out, sr, rng, t, o.swish, o.f * rng.range(0.85, 1.15), o.q, a, o.swish * 0.25);
      // The low thump of the downstroke under the swish.
      noiseBurst(out, sr, rng, t, o.swish * 0.8, o.f * 0.35, 1.2, a * 0.6, o.swish * 0.2);
    }
  }
  return out;
}

/* ───────────────────────────── The sounds ───────────────────────────── */

/** Renders one sound as samples. `intensity` 0..1 (from distance and how hard the flush was). */
export function renderWildlife(id: WildlifeSoundId, sr: number, rng: Rng, intensity: number): Float32Array {
  const I = Math.max(0, Math.min(1, intensity));
  switch (id) {
    case 'wildlifeWingsSmall':
      return wingbeats(sr, rng, { beats: 6 + Math.round(4 * I), rate: 19, f: 3200, q: 1.4, swish: 0.03, decay: 0.84 });
    case 'wildlifeWingsLarge':
      return wingbeats(sr, rng, { beats: 4 + Math.round(2 * I), rate: 6.5, f: 1300, q: 1.1, swish: 0.09, decay: 0.82 });
    case 'wildlifeWingsHeavy':
      return wingbeats(sr, rng, { beats: 4, rate: 2.6, f: 700, q: 0.9, swish: 0.22, decay: 0.85 });
    case 'wildlifeWingsCovey':
      // A covey bursts up all at once: many small wings whirring over each other.
      return wingbeats(sr, rng, { beats: 9, rate: 24, f: 2600, q: 1.2, swish: 0.025, birds: 5, decay: 0.88 });
    case 'wildlifeSquirrel': {
      // Scolding chatter: quick "chuk" notes falling in pitch, then a buzzy trill.
      const out = new Float32Array(Math.ceil(1.1 * sr));
      const n = 5 + Math.round(4 * I);
      for (let i = 0; i < n; i++) {
        const t = i * rng.range(0.085, 0.11);
        const f0 = rng.range(3400, 4200) * (1 - i * 0.015);
        note(out, sr, rng, t, 0.035, (u) => f0 * (1 - 0.35 * u), (u) => Math.sin(Math.PI * Math.min(1, u * 1.4)), 0.5, 3, 1.3);
        noiseBurst(out, sr, rng, t, 0.02, 3000, 2, 0.15, 0.002);
      }
      const tr = n * 0.095 + 0.05;
      for (let i = 0; i < 6; i++) note(out, sr, rng, tr + i * 0.045, 0.03, () => 3100, (u) => Math.sin(Math.PI * u), 0.35 * (1 - i / 7), 3, 1.2);
      return out;
    }
    case 'wildlifeGull': {
      // "Kee-ow": a nasal cry that climbs, then falls, once or twice.
      const out = new Float32Array(Math.ceil(1.2 * sr));
      const calls = I > 0.5 ? 2 : 1;
      for (let c = 0; c < calls; c++) {
        const t = c * 0.52;
        const f0 = rng.range(950, 1100);
        note(out, sr, rng, t, 0.42, (u) => f0 * (u < 0.3 ? 1 + 0.5 * (u / 0.3) : 1.5 - 0.75 * ((u - 0.3) / 0.7)), (u) => Math.min(1, u * 12) * Math.pow(1 - u, 0.6), 0.45, 9, 0.7, 0.01);
      }
      soften(out, sr, 5000);
      return out;
    }
    case 'wildlifeCrow':
    case 'wildlifeRaven': {
      // Caws: harsh, rasping notes; the raven's lower and hollower.
      const raven = id === 'wildlifeRaven';
      const out = new Float32Array(Math.ceil(1.3 * sr));
      const n = raven ? 1 + Math.round(I) : 2 + Math.round(I);
      for (let i = 0; i < n; i++) {
        const t = i * rng.range(0.36, 0.44);
        const f0 = raven ? rng.range(300, 360) : rng.range(560, 680);
        note(out, sr, rng, t, raven ? 0.3 : 0.24, (u) => f0 * (1 + 0.1 * Math.sin(u * Math.PI)) * (1 - 0.15 * u), (u) => Math.min(1, u * 15) * Math.pow(1 - u, 0.8), 0.4, 14, 0.55, raven ? 0.05 : 0.08);
        noiseBurst(out, sr, rng, t, raven ? 0.3 : 0.24, raven ? 900 : 1400, 1.5, 0.3, 0.01);
      }
      soften(out, sr, raven ? 2600 : 3800);
      return out;
    }
    case 'wildlifeDuck': {
      // A run of quacks, each a little lower and softer: the hen's decrescendo.
      const out = new Float32Array(Math.ceil(1.1 * sr));
      const n = 2 + Math.round(2 * I);
      for (let i = 0; i < n; i++) {
        const t = i * 0.2;
        const f0 = rng.range(280, 340) * (1 - i * 0.05);
        note(out, sr, rng, t, 0.14, (u) => f0 * (1 - 0.2 * u), (u) => Math.min(1, u * 10) * (1 - u), 0.45 * (1 - i * 0.12), 12, 0.45, 0.03);
      }
      soften(out, sr, 2200);
      return out;
    }
    case 'wildlifeQuail': {
      // The covey's alarm: sharp "pit" notes.
      const out = new Float32Array(Math.ceil(0.5 * sr));
      for (let i = 0; i < 3; i++) note(out, sr, rng, i * 0.11, 0.05, (u) => 2300 * (1 + 0.2 * u), (u) => Math.sin(Math.PI * u), 0.4, 4, 1.1);
      return out;
    }
    case 'wildlifeHawk': {
      // A hoarse, falling "kee-eeer", far overhead.
      const out = new Float32Array(Math.ceil(1.3 * sr));
      note(out, sr, rng, 0, 1.1, (u) => 2900 - 900 * u, (u) => Math.min(1, u * 6) * Math.pow(1 - u, 0.5), 0.35, 6, 0.9, 0.04);
      noiseBurst(out, sr, rng, 0, 1.1, 2600, 2, 0.12, 0.08);
      soften(out, sr, 6000);
      return out;
    }
    case 'wildlifePeep': {
      // Sanderlings: thin "twick" chips.
      const out = new Float32Array(Math.ceil(0.45 * sr));
      for (let i = 0; i < 3; i++) note(out, sr, rng, i * rng.range(0.09, 0.13), 0.035, (u) => 4600 * (1 - 0.15 * u), (u) => Math.sin(Math.PI * u), 0.4, 3, 1.4);
      return out;
    }
  }
}

/**
 * Loudest peak each sound plays at, full intensity. The chains ring at about 0.6. Long tonal calls
 * carry more loudness per peak than chips and swishes: at equal-looking peaks the gull and hawk
 * measured 7 LU over the crow, raven and duck, so they sit lower here.
 */
const PEAK: Record<WildlifeSoundId, number> = {
  wildlifeWingsSmall: 0.09, wildlifeWingsLarge: 0.13, wildlifeWingsHeavy: 0.15, wildlifeWingsCovey: 0.14,
  wildlifeSquirrel: 0.08, wildlifeGull: 0.075, wildlifeCrow: 0.13, wildlifeRaven: 0.12, wildlifeDuck: 0.11,
  wildlifeQuail: 0.08, wildlifeHawk: 0.05, wildlifePeep: 0.07,
};

function recipe(id: WildlifeSoundId): Recipe {
  return (v: Voice, o) => {
    const sr = v.ctx.sampleRate;
    const data = renderWildlife(id, sr, v.rng, o.intensity);
    v.samples(normalize(edgeFade(data, sr, 0.002, 0.03), PEAK[id] * (0.35 + 0.65 * o.intensity)), v.t0, v.out);
  };
}

/** Registers the wildlife sounds under their own ids, so AudioEngine.play plays them by name. Safe to call more than once. */
export function registerWildlifeSounds(): void {
  // Two at once at most: a flock is one flurry, not a crowd.
  for (const id of WILDLIFE_SOUNDS) registerSound(id, recipe(id), { cap: 2 });
}
