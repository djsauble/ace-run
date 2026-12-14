/**
 * One recipe per SfxId. Struck objects (chains, metal, wood, stone, ticks) are rendered as modal
 * partials into a buffer, because a chain hit needs hundreds of partials and a node per partial
 * would be a heavy graph. Breath, air, grass, water, and crowd are live noise and oscillator graphs.
 * Every recipe writes into `v.out` from `v.t0`; the engine pans, mixes, and cleans up.
 */
import { clamp } from '../core/math';
import type { Rng } from '../core/rng';
import type { SfxId, SurfaceType } from '../core/types';
import { addClick, addGlide, edgeFade, grainCurve, normalize, renderModes, soften, type Mode, type ShotDef, type Voice } from './dsp';

export interface SfxOpts {
  /** 0..1. */
  intensity: number;
  surface: SurfaceType | undefined;
}

export type Recipe = (v: Voice, o: SfxOpts) => void;

/* ─────────────────────────────── Helpers ────────────────────────────── */

function buf(v: Voice, seconds: number): Float32Array {
  return new Float32Array(Math.ceil(seconds * v.ctx.sampleRate));
}

/** Plays a rendered buffer at an exact peak. */
function playBuf(v: Voice, data: Float32Array, peak: number, at = v.t0): void {
  v.samples(normalize(edgeFade(data, v.ctx.sampleRate), peak), at, v.out);
}

/**
 * Gain that brings band-limited white noise to unit RMS. The bank's white noise has RMS 0.25;
 * a filter keeps the fraction bw / Nyquist of its power.
 */
function unitRms(v: Voice, bwHz: number): number {
  const nyq = v.ctx.sampleRate / 2;
  return 4 / Math.sqrt(clamp(bwHz / nyq, 1e-4, 1));
}
const bpBw = (f: number, q: number) => (Math.PI / 2) * (f / q);

function jitter(rng: Rng, x: number, frac: number): number {
  return x * (1 + rng.range(-frac, frac));
}

/**
 * Chain links: each strike rings a few inharmonic partials of one link for a few tens of ms.
 * Strike onsets bunch at the front and thin out, the way a curtain of chains settles.
 */
function addChainHits(
  out: Float32Array, sr: number, rng: Rng,
  o: { strikes: number; span: number; start: number; amp: number; ring: number },
): void {
  const links: { f0: number; ratios: number[] }[] = [];
  for (let i = 0; i < 9; i++) {
    links.push({
      f0: 2300 * Math.pow(2, rng.range(0, 1.45)),
      ratios: [1, 1.53, 2.16, 2.91, 3.74].map((r, k) => (k === 0 ? 1 : r * (1 + rng.range(-0.04, 0.04)))),
    });
  }
  const weights = [1, 0.8, 0.6, 0.42, 0.28];
  const modes: Mode[] = [];
  for (let s = 0; s < o.strikes; s++) {
    // The first few strikes are the disc entering the curtain; the rest are links knocking on.
    const t = o.start + (s < 4 ? rng.range(0, 0.012) : o.span * Math.pow(rng.next(), 1.7));
    const fade = Math.pow(Math.max(0, 1 - (0.8 * (t - o.start)) / o.span), 1.3);
    const a = o.amp * (0.35 + 0.65 * rng.next()) * fade;
    const link = links[rng.int(links.length)];
    const tau0 = rng.range(0.03, 0.11) * o.ring;
    for (let k = 0; k < link.ratios.length; k++) {
      const f = link.f0 * link.ratios[k];
      if (f > 15000) break;
      modes.push({ f, a: a * weights[k] * rng.range(0.3, 1), tau: tau0 / (1 + 0.6 * k), t, ph: rng.range(0, 6.283) });
    }
    addClick(out, sr, t, a * 0.5, 0.0004, rng);
  }
  // A few partials ring on: the whole assembly singing after the hit.
  const longRings = 3 + Math.round(3 * o.ring);
  for (let i = 0; i < longRings; i++) {
    modes.push({ f: rng.range(2600, 7200), a: o.amp * rng.range(0.15, 0.35), tau: rng.range(0.12, 0.3) * o.ring, t: o.start + rng.range(0, 0.03), ph: rng.range(0, 6.283) });
  }
  renderModes(out, sr, modes);
}

/** Struck-object modes from a base pitch, ratio, amplitude, and decay tables. */
function struck(f1: number, ratios: number[], amps: number[], taus: number[], t: number, rng: Rng, tauScale = 1): Mode[] {
  return ratios.map((r, k) => ({
    f: f1 * r * (k === 0 ? 1 : 1 + rng.range(-0.015, 0.015)),
    a: amps[k] * rng.range(0.8, 1.1),
    tau: taus[k] * tauScale * rng.range(0.85, 1.15),
    t,
    ph: rng.range(0, 6.283),
  }));
}

/** Noise through one filter with a percussive envelope. `peak` is an approximate peak level. */
function noiseHit(
  v: Voice, type: BiquadFilterType, f: number, q: number,
  at: number, peak: number, attack: number, tau: number, lowHz = 0,
): void {
  const bw = type === 'bandpass' ? bpBw(f, q) : type === 'lowpass' ? f * 1.1 : v.ctx.sampleRate / 2 - f;
  const env = v.gain(0, v.out);
  const flt = v.filter(type, f, q, lowHz > 0 ? v.filter('lowpass', lowHz, 0.7, env) : env);
  const end = v.perc(env.gain, at, (peak / 4) * unitRms(v, bw), attack, tau);
  v.noiseSrc('white', at, end, flt);
}

/** Noise with a granular envelope: rustle, grit, crackle. */
function noiseGrains(
  v: Voice, type: BiquadFilterType, f: number, q: number, at: number, durationS: number, peak: number,
  grains: { t: number; a: number; attack: number; tau: number }[], lowHz = 0,
): GainNode {
  const bw = type === 'bandpass' ? bpBw(f, q) : type === 'lowpass' ? f * 1.1 : v.ctx.sampleRate / 2 - f;
  const level = v.gain((peak / 4) * unitRms(v, bw), v.out);
  const env = v.gain(0, level);
  // A band-pass alone leaves a long hiss above its band; the low-pass trims it for soft materials.
  const flt = v.filter(type, f, q, lowHz > 0 ? v.filter('lowpass', lowHz, 0.7, env) : env);
  v.curve(env.gain, at, grainCurve(durationS, 2000, grains), durationS);
  v.noiseSrc('white', at, at + durationS + 0.01, flt);
  return level;
}

/* ───────────────────── One-shots, rendered ahead ────────────────────── */

const unit = (d: Float32Array, sr: number) => normalize(edgeFade(d, sr), 1);
const samplesFor = (sr: number, seconds: number) => new Float32Array(Math.ceil(seconds * sr));

/**
 * Band-passed white noise at the level the bank's noise would have through a Web Audio band-pass
 * (RBJ, 0 dB peak, as BiquadFilterNode does), with a perc envelope: a linear attack, then a decay
 * with time constant `tau`, over by attack + 7 tau. `freq` gives the center at time t.
 */
function addNoiseBand(
  out: Float32Array, sr: number, rng: Rng, freq: (t: number) => number, q: number,
  level: number, attack: number, tau: number,
): void {
  const n = Math.min(out.length, Math.ceil((attack + tau * 7) * sr));
  // White noise in [-1, 1) has RMS 0.577; the bank's has 0.25.
  const white = 0.25 / Math.sqrt(1 / 3);
  let b0 = 0, b2 = 0, a1 = 0, a2 = 0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    if ((i & 15) === 0) {
      const w = (2 * Math.PI * freq(i / sr)) / sr;
      const alpha = Math.sin(w) / (2 * q);
      const a0 = 1 + alpha;
      b0 = alpha / a0;
      b2 = -alpha / a0;
      a1 = (-2 * Math.cos(w)) / a0;
      a2 = (1 - alpha) / a0;
    }
    const x = (rng.next() * 2 - 1) * white;
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    const t = i / sr;
    const env = t < attack ? t / attack : Math.exp(-(t - attack) / tau);
    out[i] += y * env * level;
  }
}

/**
 * The release at full level (A = 1): the snap of the rim leaving the fingers, a short tearing
 * whoosh that sweeps up faster on a harder throw, and the plastic tick of the rim.
 */
function releaseShot(intensity: number): ShotDef {
  return {
    variants: 3,
    absolute: true,
    render(sr, rng) {
      const d = samplesFor(sr, 0.4);
      const rms = (bw: number) => 4 / Math.sqrt(clamp(bw / (sr / 2), 1e-4, 1));
      addNoiseBand(d, sr, rng, () => 2200, 0.9, (0.42 / 4) * rms(bpBw(2200, 0.9)), 0.0008, 0.01);
      const top = 2600 + 1200 * intensity;
      addNoiseBand(d, sr, rng, (t) => (t < 0.13 ? 700 * (top / 700) ** (t / 0.13) : top), 1.6, (0.16 / 4) * rms(bpBw(1600, 1.6)), 0.03, 0.05);
      const tick = samplesFor(sr, 0.08);
      renderModes(tick, sr, [
        { f: jitter(rng, 1700, 0.05), a: 1, tau: 0.006, t: 0.001 },
        { f: jitter(rng, 2900, 0.05), a: 0.6, tau: 0.004, t: 0.001 },
        { f: 380, a: 0.5, tau: 0.012, t: 0.001 },
      ]);
      normalize(edgeFade(tick, sr), 0.22);
      for (let i = 0; i < tick.length; i++) d[i] += tick[i];
      return edgeFade(d, sr);
    },
  };
}

function tickShot(notes: [number, number][], tau: number): ShotDef {
  return {
    variants: 3,
    render(sr, rng) {
      const d = samplesFor(sr, 0.02 + notes[notes.length - 1][1] + tau * 8);
      for (const [f, t] of notes) {
        renderModes(d, sr, [
          { f: jitter(rng, f, 0.01), a: 1, tau, t: t + 0.0005 },
          { f: jitter(rng, f * 1.58, 0.01), a: 0.35, tau: tau * 0.5, t: t + 0.0005 },
        ]);
        addClick(d, sr, t, 0.25, 0.0004, rng, 6000);
      }
      return unit(d, sr);
    },
  };
}

/**
 * Sounds that play on timing-critical frames (meter presses, the release, menu moves), rendered
 * once per variant ahead of use. Each play picks a variant and adds a little gain and pitch
 * spread, so repeats never sound stamped.
 */
export const SHOTS: Record<string, ShotDef> = {
  uiMove: tickShot([[2600, 0]], 0.007),
  uiSelect: tickShot([[1900, 0], [2850, 0.035]], 0.011),
  uiBack: tickShot([[2000, 0], [1350, 0.032]], 0.01),
  meterLock: {
    variants: 4,
    render(sr, rng) {
      const d = samplesFor(sr, 0.14);
      renderModes(d, sr, [
        { f: jitter(rng, 1250, 0.01), a: 1, tau: 0.016, t: 0.0005 },
        { f: 2300, a: 0.45, tau: 0.008, t: 0.0005 },
        { f: 640, a: 0.4, tau: 0.02, t: 0.0005 },
      ]);
      addClick(d, sr, 0, 0.3, 0.0005, rng, 5000);
      return unit(d, sr);
    },
  },
  meterPerfect: {
    variants: 3,
    render(sr, rng) {
      const d = samplesFor(sr, 0.75);
      renderModes(d, sr, [
        { f: 1250, a: 0.8, tau: 0.016, t: 0.0005 },
        { f: 640, a: 0.3, tau: 0.02, t: 0.0005 },
        // A bright chime over the tick; the 2093/2098 pair beats slowly for shimmer. At three
        // times these levels it measured 11 LU over the plain lock tick and 9 over a full release.
        { f: 2093, a: 0.24, tau: 0.2, t: 0.004 },
        { f: 2098, a: 0.14, tau: 0.18, t: 0.004 },
        { f: 3136, a: 0.17, tau: 0.14, t: 0.004 },
        { f: 4186, a: 0.12, tau: 0.09, t: 0.004 },
        { f: 6272, a: 0.05, tau: 0.05, t: 0.004 },
      ]);
      addClick(d, sr, 0, 0.35, 0.0005, rng, 7000);
      return unit(d, sr);
    },
  },
  // Three strengths, since the whoosh's sweep depends on it; the level is set per play.
  release0: releaseShot(0.2),
  release1: releaseShot(0.6),
  release2: releaseShot(1),
};

/** A cached one-shot at about `peak` (a gain, for an absolute shot), spread by up to ±0.5 dB and ±`cents`. */
function shot(v: Voice, id: string, peak: number, cents: number, at = v.t0): void {
  const gain = peak * 10 ** (v.rng.range(-0.5, 0.5) / 20);
  v.shot(id, at, gain, 2 ** (v.rng.range(-cents, cents) / 1200));
}

/* ──────────────────────────────── Ticks ─────────────────────────────── */

const uiMove: Recipe = (v) => shot(v, 'uiMove', 0.1, 10);
const uiSelect: Recipe = (v) => shot(v, 'uiSelect', 0.14, 10);
const uiBack: Recipe = (v) => shot(v, 'uiBack', 0.12, 10);
const meterLock: Recipe = (v) => shot(v, 'meterLock', 0.22, 8);
// No pitch spread: the chime is tuned.
const meterPerfect: Recipe = (v) => shot(v, 'meterPerfect', 0.19, 0);

/* ─────────────────────────────── The disc ───────────────────────────── */

const release: Recipe = (v, o) => {
  const tier = o.intensity < 0.4 ? 0 : o.intensity < 0.8 ? 1 : 2;
  shot(v, `release${tier}`, 0.45 + 0.55 * o.intensity, 25);
};

/* ──────────────────────────────── Hits ──────────────────────────────── */

const trunk: Recipe = (v, o) => {
  const sr = v.ctx.sampleRate;
  const rng = v.rng;
  const d = buf(v, 0.5);
  // A trunk is a heavy, damped log: low, fast-dying, inharmonic modes.
  const f1 = rng.range(150, 230);
  const modes = struck(f1, [1, 2.31, 3.97, 5.6, 7.9], [1, 0.75, 0.5, 0.32, 0.2], [0.075, 0.05, 0.032, 0.02, 0.013], 0.001, rng, 0.8 + 0.4 * o.intensity);
  // The disc's own plastic tock.
  modes.push({ f: rng.range(950, 1200), a: 0.22, tau: 0.01, t: 0.001 });
  renderModes(d, sr, modes);
  addGlide(d, sr, 0, 0.7, 130, 75, 0.03, 0.04);
  addClick(d, sr, 0, 0.5, 0.0012, rng, 1600);
  // Bark crackle.
  for (let i = 0; i < 3; i++) addClick(d, sr, rng.range(0.004, 0.035), 0.08, 0.0006, rng, 2200);
  playBuf(v, d, 0.42 + 0.38 * o.intensity);
};

const rock: Recipe = (v, o) => {
  const sr = v.ctx.sampleRate;
  const rng = v.rng;
  const d = buf(v, 0.35);
  const f1 = rng.range(1700, 2400);
  const ratios = [1, 1.58, 2.31, 3.05, 4.2];
  const amps = [1, 0.8, 0.6, 0.4, 0.25];
  const taus = [0.02, 0.015, 0.011, 0.008, 0.006];
  const modes = struck(f1, ratios, amps, taus, 0.001, rng);
  modes.push({ f: rng.range(800, 1000), a: 0.45, tau: 0.01, t: 0.001 });
  // The disc bounces once more, softer.
  const t2 = rng.range(0.04, 0.075);
  for (const m of struck(f1 * 1.04, ratios, amps, taus, t2, rng, 0.8)) modes.push({ ...m, a: m.a * 0.35 });
  renderModes(d, sr, modes);
  addClick(d, sr, 0, 0.9, 0.0006, rng);
  addClick(d, sr, t2, 0.3, 0.0005, rng);
  addGlide(d, sr, 0, 0.25, 180, 120, 0.02, 0.02);
  playBuf(v, d, 0.4 + 0.4 * o.intensity);
};

/**
 * Brick or stone: a hard, dead clack. A wall is massive and damped, so nothing in it rings: a short
 * band of noise for the contact, a low thump of the mass under it, and no modal partials at all.
 */
const wall: Recipe = (v, o) => {
  const sr = v.ctx.sampleRate;
  const rng = v.rng;
  const I = o.intensity;
  const d = buf(v, 0.2);
  // A harder hit is heavier: the contact darkens and the thump grows.
  const f = rng.range(1900, 2300) * (1 - 0.25 * I);
  addNoiseBand(d, sr, rng, () => f, 0.9, 3, 0.0005, rng.range(0.005, 0.0075));
  addNoiseBand(d, sr, rng, () => f * 1.7, 1.2, 0.8, 0.0003, 0.003);
  addGlide(d, sr, 0, 0.35 + 0.45 * I, rng.range(170, 200), rng.range(85, 100), 0.012, 0.011, 0.0015);
  addClick(d, sr, 0, 0.4, 0.0005, rng, 3500);
  // Brick and stone have no sparkle: the band's upper skirt is trimmed.
  soften(d, sr, 5000);
  playBuf(v, d, 0.4 + 0.42 * I);
};

/**
 * A railing bar or a lamp post: a short metallic ring of three inharmonic partials, high and quick,
 * so it reads as thin iron and never as the basket pole's long low ring.
 */
export const iron: Recipe = (v, o) => {
  const sr = v.ctx.sampleRate;
  const rng = v.rng;
  const I = o.intensity;
  const d = buf(v, 0.6);
  const f1 = rng.range(1250, 1600);
  renderModes(d, sr, struck(f1, [1, 1.83, 2.61], [1, 0.55, 0.3], [0.068, 0.05, 0.034], 0.001, rng, 1 + 0.08 * I));
  // The knock of the strike, gone in a few milliseconds.
  addGlide(d, sr, 0, 0.45, 420, 260, 0.01, 0.006);
  addClick(d, sr, 0, 0.7, 0.0004, rng);
  playBuf(v, d, 0.3 + 0.36 * I);
};

const foliage: Recipe = (v, o) => {
  const rng = v.rng;
  const I = o.intensity;
  const span = 0.25 + 0.45 * I;
  const n = Math.round(18 + 40 * I);
  const grains = [];
  for (let i = 0; i < n; i++) {
    const t = span * Math.pow(rng.next(), 1.3);
    grains.push({ t, a: (0.3 + 0.7 * rng.next()) * (1 - (0.6 * t) / span), attack: rng.range(0.001, 0.004), tau: rng.range(0.004, 0.02) });
  }
  const dur = span + 0.15;
  // Leaves: two bands so it reads as many leaves, not one hiss.
  noiseGrains(v, 'bandpass', 2800, 0.8, v.t0, dur, 0.13 + 0.12 * I, grains, 5500);
  noiseGrains(v, 'bandpass', 5200, 1.4, v.t0, dur, 0.03 + 0.03 * I, grains.filter((_, i) => i % 2 === 0), 8000);
  // Twigs snapping, and a branch for a heavy hit.
  const sr = v.ctx.sampleRate;
  const d = buf(v, dur);
  const twigs = 1 + Math.round(3 * I);
  for (let i = 0; i < twigs; i++) {
    const t = rng.range(0, span * 0.6);
    renderModes(d, sr, [{ f: rng.range(900, 1700), a: 0.6, tau: 0.005, t }]);
    addClick(d, sr, t, 0.5, 0.0005, rng, 5000);
  }
  if (I > 0.4) renderModes(d, sr, [{ f: rng.range(140, 200), a: 0.5 * I, tau: 0.03, t: 0.002 }]);
  playBuf(v, d, 0.12 + 0.15 * I);
};

/* ─────────────────────────────── Ground ─────────────────────────────── */

interface GroundTone {
  thudF: number;
  thudA: number;
  thudTau: number;
  /** Plastic or stone tick on hard ground. */
  tickF: number;
  tickA: number;
  tex: { type: BiquadFilterType; f: number; q: number; a: number; tau: number; grains: number } | null;
}

const GROUND: Record<Exclude<SurfaceType, 'water'>, GroundTone> = {
  fairway: { thudF: 95, thudA: 1, thudTau: 0.05, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 2400, q: 0.8, a: 0.22, tau: 0.05, grains: 0 } },
  green: { thudF: 100, thudA: 0.9, thudTau: 0.045, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 2600, q: 0.8, a: 0.16, tau: 0.04, grains: 0 } },
  tee: { thudF: 140, thudA: 0.6, thudTau: 0.025, tickF: 1150, tickA: 0.8, tex: { type: 'highpass', f: 2500, q: 0.7, a: 0.25, tau: 0.01, grains: 0 } },
  path: { thudF: 130, thudA: 0.6, thudTau: 0.03, tickF: 950, tickA: 0.6, tex: { type: 'bandpass', f: 2200, q: 0.9, a: 0.3, tau: 0.03, grains: 6 } },
  rough: { thudF: 85, thudA: 0.9, thudTau: 0.06, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 1800, q: 0.6, a: 0.3, tau: 0.1, grains: 10 } },
  deepRough: { thudF: 75, thudA: 0.7, thudTau: 0.07, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 1500, q: 0.6, a: 0.35, tau: 0.16, grains: 16 } },
  forestFloor: { thudF: 70, thudA: 0.9, thudTau: 0.07, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 2800, q: 1, a: 0.3, tau: 0.08, grains: 12 } },
  dirt: { thudF: 105, thudA: 1, thudTau: 0.04, tickF: 0, tickA: 0, tex: { type: 'bandpass', f: 1100, q: 1.2, a: 0.32, tau: 0.05, grains: 8 } },
  sand: { thudF: 60, thudA: 0.4, thudTau: 0.05, tickF: 0, tickA: 0, tex: { type: 'lowpass', f: 2500, q: 0.7, a: 0.4, tau: 0.12, grains: 0 } },
  rock: { thudF: 160, thudA: 0.4, thudTau: 0.02, tickF: 1900, tickA: 1, tex: { type: 'highpass', f: 3000, q: 0.7, a: 0.2, tau: 0.008, grains: 0 } },
};

const ground: Recipe = (v, o) => {
  const surface = o.surface ?? 'fairway';
  if (surface === 'water') return splash(v, o);
  const g = GROUND[surface];
  const I = o.intensity;
  const rng = v.rng;
  const sr = v.ctx.sampleRate;
  const d = buf(v, 0.4);
  addGlide(d, sr, 0, g.thudA, g.thudF * 1.5, g.thudF, 0.02, g.thudTau * (0.8 + 0.4 * I), 0.002);
  if (g.tickA > 0) {
    renderModes(d, sr, struck(g.tickF, [1, 1.62, 2.4], [g.tickA, g.tickA * 0.6, g.tickA * 0.3], [0.014, 0.009, 0.006], 0.001, rng));
    addClick(d, sr, 0, g.tickA * 0.6, 0.0006, rng);
  } else {
    addClick(d, sr, 0, 0.3, 0.002, rng, 1500);
  }
  // Normalized to a peak, a short bright tick carries less loudness than a thud: hard ground
  // measured 6 to 7 LU under grass and dirt at the same intensity, so it gets 4 dB back.
  const level = g.tickA > 0 ? 1.6 : 1;
  playBuf(v, d, (0.18 + 0.3 * I) * level);
  const tex = g.tex;
  if (!tex) return;
  // The texture sits under the thud; a landing is mostly felt, not heard as hiss.
  const peak = 0.4 * tex.a * (0.4 + 0.6 * I) * level;
  const lowHz = g.tickA > 0 ? 0 : 4500;
  if (tex.grains === 0) {
    noiseHit(v, tex.type, tex.f, tex.q, v.t0, peak, 0.003, tex.tau * (0.7 + 0.6 * I), lowHz);
  } else {
    const span = tex.tau * 2.5 * (0.6 + 0.6 * I);
    const grains = [];
    for (let i = 0; i < tex.grains; i++) {
      const t = span * Math.pow(rng.next(), 1.5);
      grains.push({ t, a: rng.range(0.4, 1) * (1 - (0.7 * t) / span), attack: 0.001, tau: rng.range(0.003, 0.012) });
    }
    grains.push({ t: 0, a: 0.8, attack: 0.002, tau: tex.tau * 0.6 });
    noiseGrains(v, tex.type, tex.f, tex.q, v.t0, span + 0.1, peak, grains, lowHz);
  }
};

const skip: Recipe = (v, o) => {
  const surface = o.surface ?? 'dirt';
  const I = o.intensity;
  const rng = v.rng;
  const hard = surface === 'rock' || surface === 'tee' || surface === 'path';
  const soft = surface === 'sand' || surface === 'water';
  const grassy = surface === 'fairway' || surface === 'green' || surface === 'rough' || surface === 'deepRough' || surface === 'forestFloor';
  const fHi = hard ? 3600 : soft ? 1500 : grassy ? 2200 : 2600;
  const fLo = fHi * 0.4;
  const span = 0.15 + 0.3 * I;
  const t = v.t0;
  // A scrape is grit: many tiny contacts, thinning out as the disc slows.
  const n = Math.round(span * 220);
  const grains = [];
  for (let i = 0; i < n; i++) {
    const gt = span * rng.next();
    grains.push({ t: gt, a: rng.range(0.3, 1) * Math.pow(1 - gt / span, 0.8), attack: 0.0008, tau: rng.range(0.002, 0.007) });
  }
  const peak = (hard ? 0.32 : grassy ? 0.18 : 0.26) * (0.5 + 0.5 * I);
  const level = v.gain(1, v.out);
  const env = v.gain(0, level);
  const bp = v.filter('bandpass', fHi, 1.2, env);
  bp.frequency.setValueAtTime(fHi, t);
  bp.frequency.exponentialRampToValueAtTime(fLo, t + span);
  level.gain.value = (peak / 4) * unitRms(v, bpBw((fHi + fLo) / 2, 1.2));
  const rate = 2000;
  const c = grainCurve(span + 0.05, rate, grains);
  // Underneath the grit, a continuous rub.
  for (let i = 0; i < c.length; i++) c[i] = 0.35 * Math.max(0, 1 - i / (span * rate)) + 0.65 * Math.min(1.4, c[i]);
  // The rub would otherwise start at a third of full level in one sample, a step under the
  // touchdown; from zero, the curve's interpolation ramps it in over its first 0.5 ms.
  c[0] = 0;
  c[c.length - 1] = 0;
  v.curve(env.gain, t, c, span + 0.05);
  v.noiseSrc('white', t, t + span + 0.06, bp);
  // The touchdown.
  const sr = v.ctx.sampleRate;
  const d = buf(v, 0.2);
  addGlide(d, sr, 0, 1, 150, 95, 0.02, 0.03);
  if (hard) renderModes(d, sr, struck(1200, [1, 1.62], [0.8, 0.4], [0.01, 0.006], 0.001, rng));
  addClick(d, sr, 0, 0.4, 0.0008, rng, hard ? 0 : 3000);
  playBuf(v, d, 0.18 + 0.22 * I);
};

const splash: Recipe = (v, o) => {
  const I = o.intensity;
  const rng = v.rng;
  const t = v.t0;
  // The slap on the surface, then spray falling back.
  noiseHit(v, 'lowpass', 2500, 0.7, t, 0.22 + 0.2 * I, 0.001, 0.025);
  noiseHit(v, 'bandpass', 2200, 0.7, t + 0.005, 0.08 + 0.07 * I, 0.015, 0.12 + 0.1 * I);
  // Bubbles rise as they close, so their pitch climbs; droplets are tiny high bubbles.
  const sr = v.ctx.sampleRate;
  const d = buf(v, 1.1);
  const bloops = 3 + Math.round(3 * I);
  for (let i = 0; i < bloops; i++) {
    const f0 = rng.range(380, 900);
    addGlide(d, sr, rng.range(0.02, 0.35), rng.range(0.5, 1), f0, f0 * 1.7, 0.03, rng.range(0.015, 0.03), 0.002);
  }
  const drops = 8 + Math.round(10 * I);
  for (let i = 0; i < drops; i++) {
    const f0 = rng.range(1400, 4000);
    addGlide(d, sr, rng.range(0.12, 0.85), rng.range(0.15, 0.4), f0, f0 * 1.5, 0.008, rng.range(0.006, 0.012), 0.001);
  }
  addGlide(d, sr, 0, 0.8, 180, 90, 0.03, 0.04, 0.002);
  playBuf(v, d, 0.22 + 0.2 * I);
};

/* ─────────────────────────────── Basket ─────────────────────────────── */

/*
 * The basket's sounds are many partials rendered into a buffer: a chain hit costs several
 * milliseconds. Each is a pure function of the sample rate, the voice's stream, and the intensity,
 * so the engine can render it in a worker (render.worker.ts) and play the same samples.
 */

/** The chains, ready to play at the voice's start. */
export function chainsSamples(sr: number, rng: Rng, I: number): Float32Array {
  const span = 0.3 + 0.75 * I;
  const d = new Float32Array(Math.ceil((span + 0.7) * sr));
  addChainHits(d, sr, rng, { strikes: Math.round(12 + 48 * I), span, start: 0.002, amp: 1, ring: 0.8 + 0.4 * I });
  normalize(d, 0.32 + 0.28 * I);
  // The disc's thump into the chains, and its plastic slap. Added after the chains are leveled.
  const low = new Float32Array(d.length);
  addGlide(low, sr, 0, 1, 115, 60, 0.03, 0.045, 0.002);
  addClick(low, sr, 0, 0.5, 0.003, rng, 900);
  normalize(low, 0.1 + 0.12 * I);
  for (let i = 0; i < d.length; i++) d[i] += low[i];
  return edgeFade(d, sr);
}

const chains: Recipe = (v, o) => {
  v.samples(chainsSamples(v.ctx.sampleRate, v.rng, o.intensity), v.t0, v.out);
};

/** A few chain links knocked by a hit elsewhere on the basket. */
function jingle(d: Float32Array, sr: number, rng: Rng, n: number, amp: number): void {
  const j = new Float32Array(d.length);
  addChainHits(j, sr, rng, { strikes: n, span: 0.25, start: 0.01, amp: 1, ring: 0.6 });
  normalize(j, amp);
  for (let i = 0; i < d.length; i++) d[i] += j[i];
}

/** A rendered hit at an exact peak, as playBuf plays it. */
function leveled(d: Float32Array, sr: number, peak: number): Float32Array {
  return normalize(edgeFade(d, sr), peak);
}

export function cageSamples(sr: number, rng: Rng, I: number): Float32Array {
  const d = new Float32Array(Math.ceil(1.0 * sr));
  // Welded wire: a dull, low, quickly damped clang.
  const modes = struck(rng.range(230, 290), [1, 1.53, 2.31, 3.17, 4.12, 5.4], [0.7, 1, 0.75, 0.5, 0.35, 0.22], [0.18, 0.14, 0.1, 0.07, 0.05, 0.04], 0.001, rng);
  renderModes(d, sr, modes);
  addGlide(d, sr, 0, 1.2, 130, 75, 0.03, 0.035);
  addClick(d, sr, 0, 0.4, 0.0015, rng, 1200);
  normalize(d, 1);
  jingle(d, sr, rng, Math.round(4 + 5 * I), 0.06);
  return leveled(d, sr, 0.36 + 0.34 * I);
}

export function poleSamples(sr: number, rng: Rng, I: number): Float32Array {
  const d = new Float32Array(Math.ceil(1.8 * sr));
  // A steel tube rings at free-free bar ratios.
  const modes = struck(rng.range(560, 680), [1, 2.756, 5.404, 8.933], [0.35, 1, 0.6, 0.3], [0.4, 0.34, 0.18, 0.09], 0.001, rng);
  modes.push({ f: rng.range(900, 1100), a: 0.3, tau: 0.01, t: 0.001 });
  renderModes(d, sr, modes);
  addClick(d, sr, 0, 0.7, 0.0005, rng);
  normalize(d, 1);
  jingle(d, sr, rng, Math.round(4 + 4 * I), 0.1);
  // Its long ring made the pole the loudest basket sound, 1.7 LU over the chains at full strength
  // (offline, 400 ms loudness); 3 dB down keeps the chains on top.
  return leveled(d, sr, 0.21 + 0.25 * I);
}

export function bandSamples(sr: number, rng: Rng, I: number): Float32Array {
  const d = new Float32Array(Math.ceil(0.8 * sr));
  // A thin painted steel ring: a short clank, mid-heavy.
  const modes = struck(rng.range(380, 460), [1, 2.2, 3.62, 5.1, 6.9], [0.7, 1, 0.7, 0.45, 0.3], [0.14, 0.11, 0.08, 0.06, 0.04], 0.001, rng);
  renderModes(d, sr, modes);
  addGlide(d, sr, 0, 0.8, 140, 85, 0.03, 0.03);
  addClick(d, sr, 0, 0.8, 0.0008, rng);
  normalize(d, 1);
  jingle(d, sr, rng, Math.round(6 + 6 * I), 0.15);
  return leveled(d, sr, 0.35 + 0.35 * I);
}

/** The basket's sounds by id, as pure renders. */
export const BASKET_SAMPLES: Readonly<Record<string, (sr: number, rng: Rng, intensity: number) => Float32Array>> = {
  chains: chainsSamples, cage: cageSamples, pole: poleSamples, band: bandSamples,
};

const cage: Recipe = (v, o) => v.samples(cageSamples(v.ctx.sampleRate, v.rng, o.intensity), v.t0, v.out);
const pole: Recipe = (v, o) => v.samples(poleSamples(v.ctx.sampleRate, v.rng, o.intensity), v.t0, v.out);
const band: Recipe = (v, o) => v.samples(bandSamples(v.ctx.sampleRate, v.rng, o.intensity), v.t0, v.out);

/* ────────────────────────────── Gallery ─────────────────────────────── */

/** A handful of people clapping, each with their own hands (pitch) and tempo. */
function claps(v: Voice, people: number, perPerson: [number, number], at: number, peak: number, spread: number): number {
  const rng = v.rng;
  const bus = v.gain(1, v.out);
  const lp = v.filter('lowpass', 7000, 0.7, bus);
  let end = at;
  for (let p = 0; p < people; p++) {
    const f = rng.range(900, 2100);
    const q = 1.1;
    const count = perPerson[0] + rng.int(perPerson[1] - perPerson[0] + 1);
    const period = 1 / rng.range(3.6, 5.2);
    const start = rng.range(0, spread);
    const grains = [];
    for (let k = 0; k < count; k++) {
      const t = start + k * period + rng.range(-0.012, 0.012);
      const a = rng.range(0.6, 1) * (k === count - 1 ? 0.7 : 1);
      grains.push({ t: Math.max(0, t), a, attack: 0.0006, tau: rng.range(0.008, 0.013) });
      // The open air gives a faint, short tail.
      grains.push({ t: Math.max(0, t), a: a * 0.12, attack: 0.002, tau: 0.04 });
    }
    const dur = start + count * period + 0.3;
    const lvl = v.gain(((peak / 4) * unitRms(v, bpBw(f, q))) / Math.sqrt(people), lp);
    const env = v.gain(0, lvl);
    const bp = v.filter('bandpass', f, q, env);
    v.curve(env.gain, at, grainCurve(dur, 4000, grains), dur);
    v.noiseSrc('white', at, at + dur + 0.01, bp);
    end = Math.max(end, at + dur);
  }
  return end;
}

const clap: Recipe = (v, o) => {
  claps(v, 3 + Math.round(5 * o.intensity), [3, 6], v.t0, 0.42 + 0.2 * o.intensity, 0.25);
};

/** Formant voices: sawtooth throats through a vowel filter bank. */
function voices(
  v: Voice, at: number,
  o: {
    count: number; vowel: [number, number, number]; peak: number;
    pitch: (rng: Rng) => number; contour: (osc: OscillatorNode, f0: number, t: number, dur: number) => void;
    attack: number; hold: [number, number]; release: number; spread: number;
  },
): number {
  const rng = v.rng;
  const out = v.gain(1, v.out);
  const lp = v.filter('lowpass', 4500, 0.7, out);
  const bank = v.gain(1);
  const [f1, f2, f3] = o.vowel;
  for (const [f, q, g] of [[f1, 5, 1], [f2, 6, 0.55], [f3, 8, 0.25]] as const) {
    const bp = v.filter('bandpass', f, q);
    bank.connect(bp);
    bp.connect(v.gain(g, lp));
  }
  // Vowel formants pass a narrow slice of a saw; bring it back to a usable level.
  out.gain.value = o.peak * 6 / Math.sqrt(o.count);
  const plan = [];
  let end = at;
  for (let i = 0; i < o.count; i++) {
    const start = at + rng.range(0, o.spread);
    const hold = rng.range(o.hold[0], o.hold[1]);
    const stop = start + o.attack + hold + o.release * 7;
    plan.push({ f0: o.pitch(rng), start, hold, stop, level: rng.range(0.6, 1) });
    end = Math.max(end, stop);
  }
  // One shared vibrato; each voice takes it at its own depth.
  const vibBus = v.gain(1);
  v.osc('sine', 5.3, at, end, vibBus);
  for (const p of plan) {
    const env = v.gain(0, bank);
    const osc = v.osc('sawtooth', p.f0, p.start, p.stop, env);
    vibBus.connect(v.gain(p.f0 * 0.025, osc.frequency));
    o.contour(osc, p.f0, p.start, o.attack + p.hold);
    env.gain.setValueAtTime(0, p.start);
    env.gain.linearRampToValueAtTime(p.level, p.start + o.attack);
    env.gain.setTargetAtTime(0, p.start + o.attack + p.hold, o.release);
  }
  return end;
}

const cheer: Recipe = (v, o) => {
  const rng = v.rng;
  const t = v.t0;
  voices(v, t, {
    count: 6 + rng.int(3),
    vowel: [720, 1200, 2600],
    peak: 0.12 + 0.05 * o.intensity,
    pitch: (r) => (r.next() < 0.5 ? r.range(130, 180) : r.range(230, 320)),
    contour: (osc, f0, s, dur) => {
      osc.frequency.setValueAtTime(f0 * 0.85, s);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.45, s + 0.35);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.15, s + dur + 0.3);
    },
    attack: 0.15,
    hold: [0.7, 1.4],
    release: 0.18,
    spread: 0.35,
  });
  // The breath of the crowd under the voices.
  const env = v.gain(0, v.out);
  const bp = v.filter('bandpass', 1200, 0.6, env);
  const level = (0.08 / 4) * unitRms(v, bpBw(1200, 0.6));
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(level, t + 0.25);
  env.gain.setTargetAtTime(0, t + 1.2, 0.25);
  v.noiseSrc('white', t, t + 3, bp);
  claps(v, 8, [6, 10], t + 0.2, 0.24, 0.4);
};

const groan: Recipe = (v, o) => {
  const rng = v.rng;
  voices(v, v.t0, {
    count: 4 + rng.int(3),
    vowel: [450, 800, 2600],
    // At 0.14 + 0.06 the groan measured as loud as an ace's cheer and the chains it follows
    // (-19 LUFS over 400 ms); a spit-out's groan sits 5 dB under them.
    peak: 0.08 + 0.034 * o.intensity,
    pitch: (r) => (r.next() < 0.6 ? r.range(105, 150) : r.range(180, 230)),
    contour: (osc, f0, s, dur) => {
      osc.frequency.setValueAtTime(f0 * 1.06, s);
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.76, s + dur + 0.2);
    },
    attack: 0.12,
    hold: [0.45, 0.8],
    release: 0.14,
    spread: 0.15,
  });
};

export const RECIPES: Record<SfxId, Recipe> = {
  uiMove, uiSelect, uiBack,
  meterLock, meterPerfect,
  release, trunk, foliage, rock, ground, skip, splash,
  chains, cage, pole, band,
  clap, cheer, groan,
  wall,
};

/** At most this many of one sound at once; the oldest is cut when a new one starts. */
export const VOICE_CAP: Record<SfxId, number> = {
  uiMove: 3, uiSelect: 2, uiBack: 2,
  meterLock: 2, meterPerfect: 2,
  release: 2, trunk: 4, foliage: 3, rock: 3, ground: 4, skip: 3, splash: 2,
  chains: 3, cage: 2, pole: 2, band: 2,
  clap: 2, cheer: 1, groan: 1,
  wall: 3,
};

/** The sound id for a railing or a lamp post struck, registered by registerWallSounds. */
export const IRON_SOUND = 'iron';

/** Default intensity when the caller gives none. */
export const DEFAULT_INTENSITY = 0.6;
