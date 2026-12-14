/**
 * Ambience beds, one per theme. The steady parts (wind, needle hiss, creek, distant surf) are
 * looped noise and slow oscillators that run until the bed fades. The events (waves, birds,
 * gulls, a raven) are scheduled a little ahead and clean up after themselves.
 */
import { clamp } from '../core/math';
import type { Rng } from '../core/rng';
import type { ThemeId } from '../core/types';
import { addGlide, edgeFade, link, normalize, Voice, type NoiseBank } from './dsp';

export interface AmbienceBed {
  readonly theme: ThemeId;
  setWind(speed: number, at: number): void;
  /** Schedule waves and wildlife up to this context time. */
  schedule(until: number): void;
  /** Fade to silence. Returns the context time it is silent. */
  fadeOut(at: number, seconds: number): number;
  /** Drop finished events. */
  sweep(now: number): void;
  dispose(): void;
  nodeCount(): number;
  /** Each layer's own unity gain, by name, so a debug tool can mute one layer at a time. */
  layers(): Readonly<Record<string, GainNode>>;
}

/** Wind speed in m/s mapped to 0..1.3, the shape every wind layer follows. */
export function windAmount(speed: number): number {
  return clamp(speed / 10, 0, 1.3);
}

interface ThemeMix {
  /** Gust depth: how much the wind breathes. */
  gust: number;
  gustRates: [number, number, number];
  hiss: { type: BiquadFilterType; f: number; q: number; base: number; wind: number };
  windBase: number;
}

/**
 * The forest creek's babble: white noise through a narrow band-pass whose centre wanders. It used to
 * wander on three sines (4.1, 6.7 and 1.3 Hz) over the 2 s white loop, which together repeat every
 * 10 s: a throb 28 dB over the rest of its modulation spectrum. Band-limited noise now moves it as far,
 * at the same rates, with no period, over the bed-length white loop. A slow drift in that loop's rate
 * makes each pass land somewhere new. The controls play the 2 s white loop slowly, so they come round
 * every 200 s. Noise has tails the sines did not: unchecked, the centre fell through 0 Hz, where the
 * band passes nothing, so a soft limit holds it inside 750 ± 500 Hz, the old sines' span.
 */
export const BABBLE = {
  centerHz: 750,
  q: 3,
  level: 0.6,
  /** The controls: the 2 s white loop at this rate, then filtered. */
  controlRate: 0.01,
  /** The centre's wander: a band-pass at wanderHz, scaled to wanderSdHz. */
  wanderHz: 4,
  wanderQ: 0.9,
  /** That of the three old sines (peaks of 260, 150 and 90 Hz), before the limit. */
  wanderSdHz: Math.sqrt((260 ** 2 + 150 ** 2 + 90 ** 2) / 2),
  /** The limit: the centre moves wanderLimitHz × tanh(wander / wanderLimitHz), so small moves pass as they are. */
  wanderLimitHz: 500,
  /** The limiter's input full scale. Past it the curve's end holds, at tanh(4) of the limit. */
  wanderSpanHz: 2000,
  /** The audio's rate drift: a low-pass at driftHz, SD as a fraction of normal speed. Inaudible on white noise. */
  driftHz: 0.3,
  driftSd: 0.02,
} as const;

/** SD of white noise (RMS 0.25) played at `rate`, then through a filter of this noise bandwidth (Hz). */
export function slowedNoiseSd(rate: number, noiseBandwidthHz: number): number {
  return 0.25 * Math.sqrt(noiseBandwidthHz / (24000 * rate));
}

let softLimit: Float32Array<ArrayBuffer> | null = null;

/** The wander's WaveShaper curve: input ±1 is ±wanderSpanHz, output ±1 is ±wanderLimitHz. */
export function babbleLimitCurve(): Float32Array<ArrayBuffer> {
  if (!softLimit) {
    const n = 4097;
    const k = BABBLE.wanderSpanHz / BABBLE.wanderLimitHz;
    softLimit = new Float32Array(n);
    for (let i = 0; i < n; i++) softLimit[i] = Math.tanh(k * ((2 * i) / (n - 1) - 1));
  }
  return softLimit;
}

/** Noise bandwidths: a band-pass is pi/2 times f/Q wide; a Butterworth low-pass 1.11 times its corner. */
const bandpassNbw = (hz: number, q: number) => (Math.PI / 2) * (hz / q);
const lowpassNbw = (hz: number) => 1.1107 * hz;

const MIX: Record<ThemeId, ThemeMix> = {
  // Sheltered: soft low wind, needles hissing overhead.
  forest: { gust: 0.3, gustRates: [0.047, 0.11, 0.021], hiss: { type: 'highpass', f: 2600, q: 0.6, base: 0.02, wind: 0.16 }, windBase: 0.025 },
  // Open: big wind that breathes slowly, grass hiss.
  links: { gust: 0.42, gustRates: [0.061, 0.13, 0.027], hiss: { type: 'bandpass', f: 3200, q: 0.5, base: 0.015, wind: 0.12 }, windBase: 0.03 },
  // Dry: gusty, with sand hiss and a whistle over rock. With no creek or sea under it, calm air
  // measured 15 LU under the other beds at the old 0.02 hiss floor; a little more air remains.
  desert: { gust: 0.5, gustRates: [0.071, 0.17, 0.031], hiss: { type: 'bandpass', f: 1800, q: 0.7, base: 0.045, wind: 0.14 }, windBase: 0.04 },
  // Placeholder: borrowed from forest until the urban look is built.
  get urban(): ThemeMix { return MIX.forest; },
  // Placeholder: borrowed from links until the highlands look is built.
  get highlands(): ThemeMix { return MIX.links; },
};

export function createBed(
  ctx: BaseAudioContext, noise: NoiseBank, rng: Rng, theme: ThemeId,
  dest: AudioNode, windSpeed: number, at: number,
): AmbienceBed {
  const mix = MIX[theme];
  const nodes: AudioNode[] = [];
  const sources: AudioScheduledSourceNode[] = [];
  const events: Voice[] = [];
  const track = <T extends AudioNode>(n: T): T => {
    nodes.push(n);
    return n;
  };
  const gain = (v: number, to?: AudioNode | AudioParam) => {
    const g = track(ctx.createGain());
    g.gain.value = v;
    if (to) link(g, to);
    return g;
  };
  const filter = (type: BiquadFilterType, f: number, q: number, to?: AudioNode) => {
    const n = track(ctx.createBiquadFilter());
    n.type = type;
    n.frequency.value = f;
    n.Q.value = q;
    if (to) n.connect(to);
    return n;
  };
  const loop = (b: AudioBuffer, to: AudioNode, offset = rng.next() * b.duration * 0.9) => {
    const s = track(ctx.createBufferSource());
    s.buffer = b;
    s.loop = true;
    s.connect(to);
    s.start(at, offset);
    sources.push(s);
    return s;
  };
  const lfo = (hz: number, depth: number, to: AudioParam) => {
    const o = track(ctx.createOscillator());
    o.frequency.value = hz;
    o.connect(gain(depth, to));
    o.start(at);
    sources.push(o);
    return o;
  };

  const out = gain(0, dest);
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(1, at + 1.5);
  const layers: Record<string, GainNode> = {};
  const layer = (name: string, to: AudioNode = out) => (layers[name] = gain(1, to));

  // Wind: brown noise for the body, rising in pitch and level with speed. Gusts are three slow
  // sines at unrelated rates, so the pattern never audibly repeats.
  const windLevel = gain(0, layer('wind'));
  const gustA = gain(1, windLevel);
  const windLp = filter('lowpass', 300, 0.5, gustA);
  loop(noise.brownWide, windLp);
  const hissLevel = gain(0, layer('hiss'));
  const gustB = gain(1, hissLevel);
  const hiss = filter(mix.hiss.type, mix.hiss.f, mix.hiss.q, gustB);
  loop(noise.pinkWide, hiss);
  const [r1, r2, r3] = mix.gustRates;
  for (const [hz, d] of [[r1, 0.5], [r2, 0.3], [r3, 0.2]] as const) {
    const o = lfo(hz, mix.gust * d, gustA.gain);
    o.connect(gain(mix.gust * d * 1.3, gustB.gain));
  }
  lfo(r1 * 0.9, 120, windLp.frequency);

  let whistleLevel: GainNode | null = null;
  if (theme === 'desert') {
    // Wind over a rock edge: a narrow band that wanders in pitch.
    whistleLevel = gain(0, layer('whistle'));
    const bp = filter('bandpass', 650, 16, whistleLevel);
    lfo(0.09, 110, bp.frequency);
    lfo(0.23, 40, bp.frequency);
    loop(noise.pinkWide, bp);
  }
  if (theme === 'forest') {
    // A creek off to one side: a broad wash plus a narrow band that babbles.
    const pan = track(ctx.createStereoPanner());
    pan.pan.value = -0.35;
    pan.connect(out);
    const wash = filter('bandpass', 1500, 0.5, gain(0.09, layer('creekWash', pan)));
    loop(noise.pinkWide, wash);
    const babble = filter('bandpass', BABBLE.centerHz, BABBLE.q, gain(BABBLE.level, layer('creekBabble', pan)));
    const water = loop(noise.whiteLong, babble);
    const limit = track(ctx.createWaveShaper());
    limit.curve = babbleLimitCurve();
    limit.oversample = 'none';
    limit.connect(gain(BABBLE.wanderLimitHz, babble.frequency));
    const wanderSd = BABBLE.wanderSdHz / BABBLE.wanderSpanHz;
    const wander = filter('bandpass', BABBLE.wanderHz, BABBLE.wanderQ, gain(wanderSd / slowedNoiseSd(BABBLE.controlRate, bandpassNbw(BABBLE.wanderHz, BABBLE.wanderQ)), limit));
    const drift = filter('lowpass', BABBLE.driftHz, Math.SQRT1_2, gain(BABBLE.driftSd / slowedNoiseSd(BABBLE.controlRate, lowpassNbw(BABBLE.driftHz)), water.playbackRate));
    // Its own stream, so the draws after it (the birds) land as they always did.
    const control = loop(noise.white, wander, rng.fork('babbleControl').next() * noise.white.duration);
    control.playbackRate.value = BABBLE.controlRate;
    control.connect(drift);
  }
  if (theme === 'links') {
    // The sea is always there, under the waves.
    const lp = filter('lowpass', 320, 0.6, gain(0.16, layer('sea')));
    loop(noise.brownWide, lp);
  }

  const setWind = (speed: number, t: number) => {
    const w = windAmount(speed);
    windLevel.gain.setTargetAtTime(mix.windBase + 0.3 * Math.pow(w, 1.4), t, 0.6);
    windLp.frequency.setTargetAtTime(220 + 520 * w, t, 0.6);
    hissLevel.gain.setTargetAtTime(mix.hiss.base + mix.hiss.wind * Math.pow(w, 1.5), t, 0.6);
    whistleLevel?.gain.setTargetAtTime(0.25 * Math.pow(Math.max(0, w - 0.15), 1.5), t, 0.8);
  };
  // Start at the right level, then let later changes glide.
  {
    const w = windAmount(windSpeed);
    windLevel.gain.value = mix.windBase + 0.3 * Math.pow(w, 1.4);
    windLp.frequency.value = 220 + 520 * w;
    hissLevel.gain.value = mix.hiss.base + mix.hiss.wind * Math.pow(w, 1.5);
    if (whistleLevel) whistleLevel.gain.value = 0.25 * Math.pow(Math.max(0, w - 0.15), 1.5);
  }

  /* ───────────── Events ───────────── */

  let nextCall = at + rng.range(1.5, 4);
  let nextWave = at + 0.2;
  let serial = 0;
  let fading = false;

  const callsOut = layer('calls');
  const wavesOut = theme === 'links' ? layer('waves') : callsOut;
  const event = (t: number, pan: number, to: AudioNode = callsOut): Voice => {
    const v = new Voice(ctx, noise, rng.fork(serial++), t);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    v.nodes.push(p);
    v.out.connect(p);
    p.connect(to);
    events.push(v);
    return v;
  };

  const wave = (t: number) => {
    const v = event(t, rng.range(-0.3, 0.3), wavesOut);
    const rise = rng.range(2, 3);
    const size = rng.range(0.6, 1);
    // The swell builds as a low rumble, breaks, and washes up as hiss.
    const body = v.gain(0, v.out);
    const lp = v.filter('lowpass', 250, 0.7, body);
    lp.frequency.setValueAtTime(250, t);
    lp.frequency.exponentialRampToValueAtTime(1300, t + rise);
    lp.frequency.setTargetAtTime(400, t + rise, 0.8);
    body.gain.setValueAtTime(0, t);
    body.gain.linearRampToValueAtTime(0.3 * size, t + rise);
    body.gain.setTargetAtTime(0, t + rise, 1.1);
    const wash = v.gain(0, v.out);
    const hp = v.filter('bandpass', 2800, 0.5, wash);
    wash.gain.setValueAtTime(0, t + rise - 0.2);
    wash.gain.linearRampToValueAtTime(0.16 * size, t + rise + 0.3);
    wash.gain.setTargetAtTime(0, t + rise + 0.3, 1.2);
    const end = t + rise + 0.3 + 1.2 * 7;
    v.noiseSrc('brownWide', t, end, lp);
    v.noiseSrc('pinkWide', t + rise - 0.2, end, hp);
  };

  const call = (t: number) => {
    const v = event(t, rng.range(-0.8, 0.8));
    const sr = ctx.sampleRate;
    if (theme === 'forest') {
      // A small songbird: a few quick upward chirps.
      const d = new Float32Array(Math.ceil(sr * 1.2));
      const notes = 3 + rng.int(5);
      const base = rng.range(3200, 4600);
      let nt = 0.01;
      for (let i = 0; i < notes; i++) {
        const f0 = base * rng.range(0.85, 1.1);
        addGlide(d, sr, nt, 1, f0, f0 * rng.range(1.25, 1.6), 0.02, rng.range(0.018, 0.035), 0.004);
        nt += rng.range(0.07, 0.14);
      }
      v.samples(normalize(edgeFade(d, sr), rng.range(0.025, 0.05)), t, v.out);
    } else if (theme === 'links') {
      const d = new Float32Array(Math.ceil(sr * 2));
      const calls = 2 + rng.int(3);
      let ct = 0.01;
      for (let i = 0; i < calls; i++) {
        const dur = rng.range(0.28, 0.42);
        gullCall(d, sr, ct, dur, rng.range(780, 950), rng);
        ct += dur + rng.range(0.08, 0.2);
      }
      v.samples(normalize(edgeFade(d, sr), rng.range(0.03, 0.055)), t, v.out);
    } else {
      const d = new Float32Array(Math.ceil(sr * 2));
      const caws = 2 + rng.int(2);
      let ct = 0.01;
      for (let i = 0; i < caws; i++) {
        ravenCaw(d, sr, ct, rng.range(0.26, 0.34), rng.range(340, 400), rng);
        ct += rng.range(0.42, 0.55);
      }
      v.samples(normalize(edgeFade(d, sr), rng.range(0.025, 0.04)), t, v.out);
    }
  };

  const gap: Record<ThemeId, [number, number]> = {
    forest: [4, 12], links: [7, 16], desert: [9, 20],
    // Placeholder: borrowed from forest until the urban look is built.
    urban: [4, 12],
    // Placeholder: borrowed from links until the highlands look is built.
    highlands: [7, 16],
  };

  return {
    theme,
    setWind,
    schedule(until) {
      if (fading) return;
      while (nextCall < until) {
        call(nextCall);
        nextCall += rng.range(gap[theme][0], gap[theme][1]);
      }
      if (theme === 'links') {
        while (nextWave < until) {
          wave(nextWave);
          nextWave += rng.range(6.5, 10.5);
        }
      }
    },
    fadeOut(t, seconds) {
      fading = true;
      out.gain.cancelScheduledValues(t);
      out.gain.setValueAtTime(out.gain.value, t);
      out.gain.linearRampToValueAtTime(0, t + seconds);
      return t + seconds;
    },
    sweep(now) {
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].end < now) {
          for (const n of events[i].nodes) n.disconnect();
          events.splice(i, 1);
        }
      }
    },
    dispose() {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          // Already stopped.
        }
      }
      for (const v of events) {
        for (const s of v.sources) {
          try {
            s.stop();
          } catch {
            // Already stopped.
          }
        }
        for (const n of v.nodes) n.disconnect();
      }
      events.length = 0;
      for (const n of nodes) n.disconnect();
      nodes.length = 0;
    },
    nodeCount() {
      let n = nodes.length;
      for (const v of events) n += v.nodes.length;
      return n;
    },
    layers: () => layers,
  };
}

/** A gull's "kee-ow": a harmonic call that rises, peaks, and falls, a little rough. */
function gullCall(out: Float32Array, sr: number, t: number, dur: number, f0: number, rng: Rng): void {
  const n0 = Math.round(t * sr);
  const n = Math.round(dur * sr);
  const amps = [1, 0.7, 0.45, 0.2, 0.1];
  let ph = 0;
  const rough = rng.range(0.1, 0.2);
  for (let i = 0; i < n && n0 + i < out.length; i++) {
    const x = i / n;
    // Pitch: up fast, then a long fall.
    const f = f0 * (x < 0.25 ? 1 + 0.55 * (x / 0.25) : 1.55 - 0.75 * ((x - 0.25) / 0.75));
    const env = Math.sin(Math.PI * Math.min(1, x * 1.15)) ** 0.7;
    ph += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin(ph * (k + 1));
    out[n0 + i] += s * env * (1 - rough + rough * Math.sin(ph * 0.11));
  }
}

/** A far raven's "kraa": low and harsh, with the highs lost to distance. */
function ravenCaw(out: Float32Array, sr: number, t: number, dur: number, f0: number, rng: Rng): void {
  const n0 = Math.round(t * sr);
  const n = Math.round(dur * sr);
  // A formant near 1.1 kHz gives the "aa"; a few harmonics are enough at this distance.
  const amps: number[] = [];
  for (let k = 1; k <= 8; k++) amps.push(Math.exp(-(((k * f0 - 1100) / 600) ** 2)) + 0.25 / k);
  const fmHz = rng.range(48, 62);
  let ph = 0;
  for (let i = 0; i < n && n0 + i < out.length; i++) {
    const x = i / n;
    const f = f0 * (1 + 0.08 * Math.sin(x * Math.PI)) * (1 + 0.22 * Math.sin((2 * Math.PI * fmHz * i) / sr));
    const env = Math.min(1, x / 0.08) * Math.min(1, (1 - x) / 0.35);
    ph += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin(ph * (k + 1));
    out[n0 + i] += s * env;
  }
}
