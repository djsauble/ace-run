/**
 * Ambience beds, one per theme. The steady parts (wind, needle hiss, creek, distant surf, far
 * traffic, a burn) are looped noise and slow controls that run until the bed fades. The events
 * (waves, birds, gulls, a raven, sparrows, a curlew, a far bell or dog or stag) are scheduled a
 * little ahead and clean up after themselves.
 */
import { clamp } from '../core/math';
import { hashSeed, type Rng } from '../core/rng';
import type { ThemeId } from '../core/types';
import { addBandpass, addGlide, edgeFade, link, noiseBurst, normalize, note, renderModes, soften, Voice, type NoiseBank } from './dsp';
import { renderOffThread } from './renderClient';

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
  /** Gusts on three slow sines at unrelated rates (Hz)... */
  gustRates?: [number, number, number];
  /**
   * ...or on band-limited noise under this corner (Hz), as the game's own wind gusts: smooth, with
   * no period at all. The newer beds use noise; the older ones keep the sines they were tuned on.
   */
  gustNoiseHz?: number;
  hiss: { type: BiquadFilterType; f: number; q: number; base: number; wind: number };
  windBase: number;
  /** Wind level per unit of windAmount^1.4. Default 0.3. */
  windGain?: number;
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

/** A babbling water layer's settings: the forest creek's, or the moor's burn. */
export interface BabbleSpec {
  centerHz: number;
  q: number;
  level: number;
  controlRate: number;
  wanderHz: number;
  wanderQ: number;
  wanderSdHz: number;
  wanderLimitHz: number;
  wanderSpanHz: number;
  driftHz: number;
  driftSd: number;
}

/**
 * The moor's burn: smaller and brighter than the forest creek, and far quieter. Its limit keeps the
 * creek's span-to-limit ratio, so the two share one limiter curve.
 */
export const BURN: BabbleSpec = {
  ...BABBLE,
  centerHz: 1150,
  q: 3.5,
  level: 0.16,
  wanderHz: 5,
  wanderSdHz: 160,
  wanderLimitHz: 400,
  wanderSpanHz: 1600,
};

/** Far traffic: a low body and a little tyre hush over it, both steady. */
export const TRAFFIC = { bodyHz: 300, body: 0.157, hushHz: 650, hushQ: 0.5, hush: 0.034, driftHz: 0.08, driftSd: 0.05 } as const;

/** The newer beds' wind loops wander in rate by this much (SD, held under `limit`), this slowly (Hz). */
export const WIND_DRIFT = { hz: 0.08, sd: 0.05, limit: 0.12 } as const;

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
  // A city park: half-sheltered, with light air in broad leaves.
  urban: { gust: 0.3, gustNoiseHz: 0.15, hiss: { type: 'bandpass', f: 3400, q: 0.6, base: 0.012, wind: 0.11 }, windBase: 0.022, windGain: 0.33 },
  savanna: { gust: 0.3, gustNoiseHz: 0.15, hiss: { type: 'bandpass', f: 3400, q: 0.6, base: 0.012, wind: 0.11 }, windBase: 0.022, windGain: 0.33 },
  // Open moor: wind over heather is the bed. A low, airy band and no treetop hiss; it gusts deep,
  // and on a moor the air is never quite still, so even a calm day keeps some wind.
  highlands: { gust: 0.5, gustNoiseHz: 0.15, hiss: { type: 'bandpass', f: 1100, q: 0.45, base: 0.036, wind: 0.13 }, windBase: 0.155 },
};

/** The limiter curve maps ±span to ±limit at this ratio, so every soft-limited control shares it. */
const LIMIT_RATIO = BABBLE.wanderSpanHz / BABBLE.wanderLimitHz;

/**
 * `seed` is the seed `rng` was made from (createRng(seed)), when the bed may render its far calls
 * in the worker: each call's stream is then rebuilt there from it, so the samples are the same.
 */
export function createBed(
  ctx: BaseAudioContext, noise: NoiseBank, rng: Rng, theme: ThemeId,
  dest: AudioNode, windSpeed: number, at: number, seed?: number,
): AmbienceBed {
  const base = seed === undefined ? 0 : hashSeed(seed);
  const voiceSeeds = new WeakMap<Voice, number>();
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
  /** A babbling water band (DESIGN §16): its centre wanders on noise, held inside a safe range. */
  const babble = (spec: BabbleSpec, to: AudioNode, controlLabel: string) => {
    const band = filter('bandpass', spec.centerHz, spec.q, gain(spec.level, to));
    const water = loop(noise.whiteLong, band);
    const limit = track(ctx.createWaveShaper());
    limit.curve = babbleLimitCurve();
    limit.oversample = 'none';
    limit.connect(gain(spec.wanderLimitHz, band.frequency));
    const wanderSd = spec.wanderSdHz / spec.wanderSpanHz;
    const wander = filter('bandpass', spec.wanderHz, spec.wanderQ, gain(wanderSd / slowedNoiseSd(spec.controlRate, bandpassNbw(spec.wanderHz, spec.wanderQ)), limit));
    const drift = filter('lowpass', spec.driftHz, Math.SQRT1_2, gain(spec.driftSd / slowedNoiseSd(spec.controlRate, lowpassNbw(spec.driftHz)), water.playbackRate));
    // Its own stream, so the draws after it (the birds) land as they always did.
    const control = loop(noise.white, wander, rng.fork(controlLabel).next() * noise.white.duration);
    control.playbackRate.value = spec.controlRate;
    control.connect(drift);
  };

  const out = gain(0, dest);
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(1, at + 1.5);
  const layers: Record<string, GainNode> = {};
  const layer = (name: string, to: AudioNode = out) => (layers[name] = gain(1, to));

  // Wind: brown noise for the body, rising in pitch and level with speed. Gusts are three slow
  // sines at unrelated rates, so the pattern never audibly repeats, or in the newer beds slow noise.
  const windLevel = gain(0, layer('wind'));
  const gustA = gain(1, windLevel);
  const windLp = filter('lowpass', 300, 0.5, gustA);
  const windSrc = loop(noise.brownWide, windLp);
  const hissLevel = gain(0, layer('hiss'));
  const gustB = gain(1, hissLevel);
  const hiss = filter(mix.hiss.type, mix.hiss.f, mix.hiss.q, gustB);
  const hissSrc = loop(noise.pinkWide, hiss);
  /**
   * Slow band-limited noise, soft-limited to ±limit: the white loop played at the babble's control
   * rate (a 200 s period) through a low-pass at `hz`, at SD `sd` before the limit. Its own stream.
   */
  const slowNoise = (hz: number, sd: number, limit: number, label: string): GainNode => {
    const out = gain(limit);
    const shaper = track(ctx.createWaveShaper());
    shaper.curve = babbleLimitCurve();
    shaper.oversample = 'none';
    shaper.connect(out);
    const lp = filter('lowpass', hz, Math.SQRT1_2, gain(sd / (LIMIT_RATIO * limit) / slowedNoiseSd(BABBLE.controlRate, lowpassNbw(hz)), shaper));
    const control = loop(noise.white, lp, rng.fork(label).next() * noise.white.duration);
    control.playbackRate.value = BABBLE.controlRate;
    return out;
  };
  if (mix.gustNoiseHz) {
    // One gust signal moves the body, the hiss, and the body's brightness together, as a real gust does.
    const gusts = slowNoise(mix.gustNoiseHz, mix.gust * 0.5, 0.7, 'gust');
    gusts.connect(gustA.gain);
    gusts.connect(gain(1.2, gustB.gain));
    gusts.connect(gain(180, windLp.frequency));
    // A slow drift in the loops' rate, inaudible on noise, so no pass of the 23 s loop lines up
    // with the last: the gusts only scale it, and its own fine grain would otherwise come round.
    const drift = slowNoise(WIND_DRIFT.hz, WIND_DRIFT.sd, WIND_DRIFT.limit, 'windDrift');
    drift.connect(windSrc.playbackRate);
    drift.connect(hissSrc.playbackRate);
  } else if (mix.gustRates) {
    const [r1, r2, r3] = mix.gustRates;
    for (const [hz, d] of [[r1, 0.5], [r2, 0.3], [r3, 0.2]] as const) {
      const o = lfo(hz, mix.gust * d, gustA.gain);
      o.connect(gain(mix.gust * d * 1.3, gustB.gain));
    }
    lfo(r1 * 0.9, 120, windLp.frequency);
  }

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
    babble(BABBLE, layer('creekBabble', pan), 'babbleControl');
  }
  if (theme === 'highlands') {
    // A burn down the slope: a small babble, low under the wind.
    const pan = track(ctx.createStereoPanner());
    pan.pan.value = 0.4;
    pan.connect(out);
    babble(BURN, layer('burn', pan), 'burnControl');
  }
  if (theme === 'urban') {
    // Far traffic: a steady, broadband hush with no engine notes. Nothing moves it but a slow drift
    // in the loops' rate, inaudible on noise, so no pass of the 23 s loop lines up with the last.
    const t = layer('traffic');
    const body = filter('lowpass', TRAFFIC.bodyHz, 0.5, gain(TRAFFIC.body, t));
    const hush = filter('bandpass', TRAFFIC.hushHz, TRAFFIC.hushQ, gain(TRAFFIC.hush, t));
    const drift = slowNoise(TRAFFIC.driftHz, TRAFFIC.driftSd, WIND_DRIFT.limit, 'trafficDrift');
    drift.connect(loop(noise.brownWide, body).playbackRate);
    drift.connect(loop(noise.pinkWide, hush).playbackRate);
  }
  if (theme === 'links') {
    // The sea is always there, under the waves.
    const lp = filter('lowpass', 320, 0.6, gain(0.16, layer('sea')));
    loop(noise.brownWide, lp);
  }

  const windGain = mix.windGain ?? 0.3;
  // The far calls read it: in still air a far sound carries over less to hide it.
  let windNow = windAmount(windSpeed);
  const setWind = (speed: number, t: number) => {
    const w = windAmount(speed);
    windNow = w;
    windLevel.gain.setTargetAtTime(mix.windBase + windGain * Math.pow(w, 1.4), t, 0.6);
    windLp.frequency.setTargetAtTime(220 + 520 * w, t, 0.6);
    hissLevel.gain.setTargetAtTime(mix.hiss.base + mix.hiss.wind * Math.pow(w, 1.5), t, 0.6);
    whistleLevel?.gain.setTargetAtTime(0.25 * Math.pow(Math.max(0, w - 0.15), 1.5), t, 0.8);
  };
  // Start at the right level, then let later changes glide.
  {
    const w = windAmount(windSpeed);
    windLevel.gain.value = mix.windBase + windGain * Math.pow(w, 1.4);
    windLp.frequency.value = 220 + 520 * w;
    hissLevel.gain.value = mix.hiss.base + mix.hiss.wind * Math.pow(w, 1.5);
    if (whistleLevel) whistleLevel.gain.value = 0.25 * Math.pow(Math.max(0, w - 0.15), 1.5);
  }

  /* ───────────── Events ───────────── */

  let nextCall = at + rng.range(1.5, 4);
  let nextWave = at + 0.2;
  let serial = 0;
  let fading = false;
  // Rare, far sounds: never two within the gap's low end of each other.
  const rareGap = RARE_GAP[theme];
  let nextRare = rareGap ? at + rng.range(15, 55) : Infinity;

  const callsOut = layer('calls');
  const wavesOut = theme === 'links' ? layer('waves') : callsOut;
  const farOut = rareGap ? layer('far') : callsOut;
  const event = (t: number, pan: number, to: AudioNode = callsOut): Voice => {
    const v = new Voice(ctx, noise, rng.fork(serial), t);
    if (seed !== undefined) voiceSeeds.set(v, hashSeed(base, 'fork', serial));
    serial++;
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
    if (theme === 'forest' || theme === 'savanna') {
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
    } else if (theme === 'urban' || theme === 'highlands') {
      playCall(v, theme === 'urban' ? 'sparrows' : 'curlew', t);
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

  /** A new-theme call, rendered on the event's own stream so its content never moves the schedule. */
  const playCall = (v: Voice, kind: BedCall, t: number, scale = 1) => {
    const vs = voiceSeeds.get(v);
    if (vs !== undefined) {
      // Scheduled seconds ahead: the worker's samples are back long before the call is due. The
      // voice stays connected until they have played.
      v.end = Math.max(v.end, t + 6);
      void renderOffThread({ kind: 'call', call: kind, seed: vs, sr: ctx.sampleRate, scale }).then((data) => {
        if (fading && ctx.currentTime >= t) return;
        if (data) v.samples(data, Math.max(t, ctx.currentTime), v.out);
        else drawCall(v, kind, Math.max(t, ctx.currentTime), scale);
      });
      return;
    }
    drawCall(v, kind, t, scale);
  };
  const drawCall = (v: Voice, kind: BedCall, t: number, scale: number) => {
    const [lo, hi] = BED_CALL_PEAK[kind];
    v.samples(normalize(edgeFade(renderBedCall(kind, ctx.sampleRate, v.rng), ctx.sampleRate, 0.002, 0.05), scale * v.rng.range(lo, hi)), t, v.out);
  };

  const rare = (t: number) => {
    const kind: BedCall = theme === 'highlands' ? 'stag' : rng.next() < 0.5 ? 'bell' : 'dog';
    // The stag is far off and under the wind in loudness too, so it drops back as the wind drops.
    const scale = kind === 'stag' ? STAG_CALM + (1 - STAG_CALM) * Math.min(1, windNow / STAG_FULL_WIND) : 1;
    playCall(event(t, rng.range(-0.7, 0.7), farOut), kind, t, scale);
  };

  const gap: Record<ThemeId, [number, number]> = {
    forest: [4, 12], links: [7, 16], desert: [9, 20],
    // Sparrows chatter often but briefly; a curlew calls now and then across the moor.
    urban: [5, 14],
    highlands: [14, 34],
    savanna: [4, 12],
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
      if (rareGap) {
        while (nextRare < until) {
          rare(nextRare);
          nextRare += rng.range(rareGap[0], rareGap[1]);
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

/** The stag's level in still air, against its level at windAmount STAG_FULL_WIND (4 m/s) and above. */
const STAG_CALM = 0.7;
const STAG_FULL_WIND = 0.4;

/** Seconds between rare far sounds: a bell or a dog across the city, a stag on the hill. */
const RARE_GAP: Partial<Record<ThemeId, [number, number]>> = { urban: [40, 110], highlands: [40, 90] };

/* ───────────── Calls for the urban and highland beds ───────────── */

export type BedCall = 'sparrows' | 'bell' | 'dog' | 'curlew' | 'stag';

/**
 * Peak range each call plays at, before its pan. Far things sit low: the stag stays under the
 * moor's wind at 4 m/s, and the bell and dog are a city heard from inside a park, just clear of
 * the leaves and traffic at 4 m/s.
 */
export const BED_CALL_PEAK: Record<BedCall, [number, number]> = {
  sparrows: [0.022, 0.04],
  bell: [0.033, 0.048],
  dog: [0.025, 0.04],
  curlew: [0.02, 0.032],
  stag: [0.1, 0.13],
};

/** Renders one call as samples at no set level (the bed normalizes it). Pure, so Node can test it. */
export function renderBedCall(kind: BedCall, sr: number, rng: Rng): Float32Array {
  switch (kind) {
    case 'sparrows': {
      // House sparrows: a short run of "chirp"s, each a quick up-and-down sweep from 3 to 4 kHz.
      const notes = 2 + rng.int(4);
      const d = new Float32Array(Math.ceil(sr * (0.1 + notes * 0.32)));
      const base = rng.range(2600, 3200);
      let t = 0.01;
      for (let i = 0; i < notes; i++) {
        const f0 = base * rng.range(0.9, 1.12);
        const lift = rng.range(1.2, 1.45);
        const dur = rng.range(0.05, 0.09);
        note(d, sr, rng, t, dur, (u) => f0 * (u < 0.35 ? 1 + (lift - 1) * (u / 0.35) : lift - (lift - 0.9) * ((u - 0.35) / 0.65)), (u) => Math.sin(Math.PI * u), 1, 2, 2, 0.01);
        t += dur + rng.range(0.06, 0.22);
      }
      return d;
    }
    case 'bell': {
      // A church bell across the city: a bell's partials (hum, prime, tierce, quint, nominal and
      // above), struck once to three times, the highs lost to distance.
      const strokes = 1 + rng.int(3);
      const prime = rng.range(300, 380);
      const starts: number[] = [];
      let t = 0.005;
      for (let i = 0; i < strokes; i++) {
        starts.push(t);
        t += rng.range(1.9, 2.5);
      }
      const d = new Float32Array(Math.ceil(sr * (starts[strokes - 1] + 4.2)));
      const partials: [number, number, number][] = [[0.502, 0.45, 1], [1, 0.7, 0.8], [1.19, 0.55, 0.7], [1.505, 0.3, 0.45], [2, 0.6, 0.5], [2.51, 0.25, 0.3], [3.01, 0.18, 0.2], [4.08, 0.1, 0.12]];
      for (const s of starts) {
        const a = rng.range(0.85, 1);
        renderModes(d, sr, partials.map(([r, amp, tau]) => ({ f: prime * r, a: amp * a, tau, t: s, ph: rng.range(0, 6.283) })));
      }
      soften(d, sr, 1800);
      return d;
    }
    case 'dog': {
      // A dog a few streets off: two to four rough "woof"s with the highs gone.
      const barks = 2 + rng.int(3);
      const d = new Float32Array(Math.ceil(sr * (0.2 + barks * 0.8)));
      const f0 = rng.range(260, 360);
      let t = 0.01;
      for (let i = 0; i < barks; i++) {
        const dur = rng.range(0.11, 0.17);
        note(d, sr, rng, t, dur, (u) => f0 * (1 + 0.25 * Math.sin(Math.PI * Math.min(1, u * 1.6))) * (1 - 0.2 * u), (u) => Math.min(1, u * 14) * Math.pow(1 - u, 1.2), 1, 10, 0.8, 0.06);
        noiseBurst(d, sr, rng, t, dur, 900, 1.2, 0.5, 0.004);
        t += dur + rng.range(0.25, 0.6);
      }
      soften(d, sr, 1300);
      soften(d, sr, 1800);
      return d;
    }
    case 'curlew': {
      // A curlew's long rising "coor-lee": a near-pure whistle sliding up about a fifth, faster
      // at the end, once to three times.
      const calls = 1 + rng.int(3);
      const durs: number[] = [];
      for (let i = 0; i < calls; i++) durs.push(rng.range(0.9, 1.5));
      const d = new Float32Array(Math.ceil(sr * (0.1 + durs.reduce((a, b) => a + b + 0.7, 0))));
      let t = 0.01;
      for (let i = 0; i < calls; i++) {
        const f0 = rng.range(1400, 1600) * (1 + 0.03 * i);
        const rise = rng.range(0.4, 0.55);
        const dur = durs[i];
        note(d, sr, rng, t, dur, (u) => f0 * (1 + rise * Math.pow(u, 1.8)), (u) => Math.min(1, u / 0.08) * Math.min(1, (1 - u) / 0.15) * (0.75 + 0.25 * u), 1, 2, 2.2);
        t += dur + rng.range(0.35, 0.7);
      }
      return d;
    }
    case 'stag': {
      // A red deer stag far up the hill: one to three long, low, breathy roars.
      const roars = 1 + rng.int(2) + (rng.next() < 0.25 ? 1 : 0);
      const plan: { t: number; dur: number; f0: number }[] = [];
      let t = 0.01;
      const f0 = rng.range(95, 125);
      for (let i = 0; i < roars; i++) {
        const dur = rng.range(1.5, 2.3) * (1 - 0.12 * i);
        plan.push({ t, dur, f0: f0 * (1 - 0.05 * i) });
        t += dur + rng.range(0.7, 1.4);
      }
      const d = new Float32Array(Math.ceil(sr * (t + 0.1)));
      for (const r of plan) stagRoar(d, sr, rng, r.t, r.dur, r.f0);
      return d;
    }
  }
}

const SAW_TABLE = 2048;
let sawTable: Float32Array | null = null;

/** One cycle of a sawtooth with 12 harmonics, plus a wrap sample: a roar's buzz by table lookup. */
function saw12(): Float32Array {
  if (!sawTable) {
    sawTable = new Float32Array(SAW_TABLE + 1);
    for (let i = 0; i <= SAW_TABLE; i++) {
      let s = 0;
      for (let h = 1; h <= 12; h++) s += Math.sin((2 * Math.PI * h * i) / SAW_TABLE) / h;
      sawTable[i] = s * 0.55;
    }
  }
  return sawTable;
}

/**
 * One roar: a rough, low buzz and a lot of breath, through low formants, the highs lost to the
 * distance. The buzz is read from a table, so a bout of roars costs a few milliseconds to render.
 */
function stagRoar(out: Float32Array, sr: number, rng: Rng, t0: number, dur: number, f0: number): void {
  const n0 = Math.round(t0 * sr);
  const n = Math.min(out.length - n0, Math.round(dur * sr));
  if (n <= 0) return;
  const table = saw12();
  const src = new Float32Array(n);
  let ph = rng.next();
  let jitter = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const t = i / sr;
    if ((i & 63) === 0) jitter = (rng.next() * 2 - 1) * 0.05;
    const f = f0 * (1 + 0.18 * Math.sin(Math.PI * Math.min(1, u * 1.4))) * (1 - 0.22 * u) * (1 + jitter);
    ph += f / sr;
    ph -= Math.floor(ph);
    const x = ph * SAW_TABLE;
    const k = x | 0;
    const buzz = table[k] + (table[k + 1] - table[k]) * (x - k);
    const env = Math.min(1, t / 0.3) * Math.min(1, (dur - t) / 0.6) * (0.85 + 0.15 * Math.sin(Math.PI * u));
    src[i] = env * (0.6 * buzz + 0.8 * (rng.next() * 2 - 1));
  }
  const y = new Float32Array(n);
  addBandpass(y, src, sr, 260, 2.5, 1);
  addBandpass(y, src, sr, 620, 3, 0.7);
  addBandpass(y, src, sr, 1150, 4, 0.3);
  soften(y, sr, 900);
  soften(y, sr, 1000);
  soften(y, sr, 1400);
  for (let i = 0; i < n; i++) out[n0 + i] += y[i];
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
