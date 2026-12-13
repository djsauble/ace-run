/**
 * Small synthesis helpers shared by every sound. Pure math lives at the top so it runs in Node tests;
 * the Voice class at the bottom needs a Web Audio context.
 */
import type { Rng } from '../core/rng';

/* ───────────────────────────── Pure buffers ─────────────────────────── */

/** A decaying sinusoid: one partial of a struck object. */
export interface Mode {
  /** Hz. */
  f: number;
  /** Peak amplitude. */
  a: number;
  /** Decay time constant (s). */
  tau: number;
  /** Onset (s) from the start of the buffer. */
  t: number;
  /** Start phase (rad). */
  ph?: number;
}

/**
 * Sums decaying sinusoids into `out`. A two-term recurrence replaces Math.sin per sample, so a
 * chain hit of a few hundred partials renders in a millisecond or two.
 */
export function renderModes(out: Float32Array, sr: number, modes: readonly Mode[]): Float32Array {
  const nyq = sr * 0.45;
  for (const m of modes) {
    if (m.f <= 0 || m.f >= nyq || m.a === 0 || m.tau <= 0) continue;
    const n0 = Math.max(0, Math.round(m.t * sr));
    // Stop at -66 dB; the rest is below hearing in any mix.
    const n1 = Math.min(out.length, n0 + Math.ceil(m.tau * 7.6 * sr));
    if (n1 <= n0) continue;
    const w = (2 * Math.PI * m.f) / sr;
    const r = Math.exp(-1 / (m.tau * sr));
    const c = 2 * r * Math.cos(w);
    const r2 = r * r;
    const ph = m.ph ?? 0;
    let y2 = m.a * Math.sin(ph - w) / r;
    let y1 = m.a * Math.sin(ph);
    out[n0] += y1;
    for (let n = n0 + 1; n < n1; n++) {
      const y = c * y1 - r2 * y2;
      out[n] += y;
      y2 = y1;
      y1 = y;
    }
  }
  return out;
}

/**
 * Adds a short burst of decaying noise: the contact click of a hit. `lowHz` above zero rounds it
 * off with a one-pole low-pass, for soft materials.
 */
export function addClick(out: Float32Array, sr: number, t: number, amp: number, tau: number, rng: Rng, lowHz = 0): void {
  const n0 = Math.max(0, Math.round(t * sr));
  const n1 = Math.min(out.length, n0 + Math.ceil(tau * 7 * sr));
  const r = Math.exp(-1 / (tau * sr));
  const lp = lowHz > 0 ? 1 - Math.exp((-2 * Math.PI * lowHz) / sr) : 1;
  // A low-passed click loses level; give some back so `amp` stays roughly the peak.
  let g = amp * (lowHz > 0 ? Math.min(4, 1 / Math.sqrt(lp)) : 1);
  let prev = 0;
  let y = 0;
  for (let n = n0; n < n1; n++) {
    const w = rng.next() * 2 - 1;
    // First difference keeps the click from adding a DC step.
    y += lp * (w - prev * 0.6 - y);
    out[n] += y * g;
    prev = w;
    g *= r;
  }
}

/**
 * Adds a sine whose pitch slides exponentially from f0 toward f1 (time constant `glide`) while its
 * level decays with `tau`. A falling slide is a thump; a rising one is a water bubble.
 */
export function addGlide(
  out: Float32Array, sr: number, t: number, amp: number,
  f0: number, f1: number, glide: number, tau: number, attack = 0.001,
): void {
  const n0 = Math.max(0, Math.round(t * sr));
  const n1 = Math.min(out.length, n0 + Math.ceil((attack + tau * 7.6) * sr));
  const na = Math.max(1, Math.round(attack * sr));
  const rf = Math.exp(-1 / (glide * sr));
  const ra = Math.exp(-1 / (tau * sr));
  let f = f0;
  let decay = 1;
  let ph = 0;
  for (let n = n0; n < n1; n++) {
    const k = n - n0;
    let env = decay;
    if (k < na) env = k / na;
    else decay *= ra;
    out[n] += amp * env * Math.sin(ph);
    ph += (2 * Math.PI * f) / sr;
    f = f1 + (f - f1) * rf;
  }
}

export function peakAbs(data: Float32Array): number {
  let p = 0;
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i]);
    if (v > p) p = v;
  }
  return p;
}

/** Scales in place to the given peak. Silence stays silent. */
export function normalize(data: Float32Array, peak: number): Float32Array {
  const p = peakAbs(data);
  if (p > 0) {
    const k = peak / p;
    for (let i = 0; i < data.length; i++) data[i] *= k;
  }
  return data;
}

/** Fades the first and last few milliseconds so a buffer never starts or stops on a step. */
export function edgeFade(data: Float32Array, sr: number, inS = 0.0005, outS = 0.01): Float32Array {
  const a = Math.min(data.length, Math.ceil(inS * sr));
  for (let i = 0; i < a; i++) data[i] *= i / a;
  const b = Math.min(data.length, Math.ceil(outS * sr));
  for (let i = 0; i < b; i++) data[data.length - 1 - i] *= i / b;
  return data;
}

/**
 * Makes a buffer loop without a seam: the last `fade` samples of the raw run are cross-faded
 * into the first ones, so sample N-1 flows into sample 0 exactly as raw[N-1] flowed into raw[N].
 */
export function seamlessLoop(raw: Float32Array, length: number): Float32Array {
  const fade = raw.length - length;
  if (fade <= 0) return raw.slice(0, length);
  const out = raw.slice(0, length);
  for (let i = 0; i < fade; i++) {
    const x = i / fade;
    const wIn = Math.sin(x * Math.PI * 0.5);
    const wOut = Math.cos(x * Math.PI * 0.5);
    out[i] = raw[i] * wIn + raw[length + i] * wOut;
  }
  return out;
}

export type NoiseColor = 'white' | 'pink' | 'brown';

/** Seeded noise of a color, `length` samples, looping without a seam, RMS near 0.25. */
export function makeNoise(color: NoiseColor, length: number, rng: Rng): Float32Array {
  const fade = Math.min(Math.floor(length / 4), 4096);
  const raw = new Float32Array(length + fade);
  if (color === 'white') {
    for (let i = 0; i < raw.length; i++) raw[i] = rng.next() * 2 - 1;
  } else if (color === 'pink') {
    // Voss-McCartney-free pinking filter (Kellet, economy form): flat to within a dB or so.
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = rng.next() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      raw[i] = b0 + b1 + b2 + w * 0.1848;
    }
  } else {
    let b = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = rng.next() * 2 - 1;
      // Leaky so the walk never drifts off into DC.
      b = 0.996 * b + 0.06 * w;
      raw[i] = b;
    }
  }
  // Remove any DC, then set the level.
  let mean = 0;
  for (let i = 0; i < raw.length; i++) mean += raw[i];
  mean /= raw.length;
  let ss = 0;
  for (let i = 0; i < raw.length; i++) {
    raw[i] -= mean;
    ss += raw[i] * raw[i];
  }
  const rms = Math.sqrt(ss / raw.length) || 1;
  const k = 0.25 / rms;
  for (let i = 0; i < raw.length; i++) raw[i] *= k;
  return seamlessLoop(raw, length);
}

/**
 * An envelope as a list of [time, value] breakpoints, sampled into a curve for setValueCurveAtTime.
 * Grains add, so overlapping claps or leaf ticks sum naturally.
 */
export function grainCurve(
  durationS: number,
  rate: number,
  grains: readonly { t: number; a: number; attack: number; tau: number }[],
  floor = 0,
): Float32Array {
  const n = Math.max(2, Math.ceil(durationS * rate));
  const c = new Float32Array(n).fill(floor);
  for (const g of grains) {
    const i0 = Math.floor(g.t * rate);
    const ia = Math.max(1, Math.round(g.attack * rate));
    const iEnd = Math.min(n, i0 + ia + Math.ceil(g.tau * 6 * rate));
    for (let i = Math.max(0, i0); i < iEnd; i++) {
      const k = i - i0;
      c[i] += k < ia ? (g.a * k) / ia : g.a * Math.exp(-(k - ia) / (g.tau * rate));
    }
  }
  // Curves must end at rest so the param does not hold a stray value.
  c[n - 1] = floor;
  return c;
}

/* ────────────────────────────── Web Audio ───────────────────────────── */

/** connect() is overloaded by destination kind; this picks the right one. */
export function link(src: AudioNode, dest: AudioNode | AudioParam): void {
  if ('numberOfInputs' in dest) src.connect(dest);
  else src.connect(dest);
}

/** Shared noise sources, built once when the context opens. */
export interface NoiseBank {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
  /** Stereo beds for ambience: independent channels give natural width. */
  pinkWide: AudioBuffer;
  brownWide: AudioBuffer;
}

export function makeNoiseBank(ctx: BaseAudioContext, rng: Rng): NoiseBank {
  const sr = ctx.sampleRate;
  const mono = (color: NoiseColor, s: number, label: string) => {
    const b = ctx.createBuffer(1, Math.round(sr * s), sr);
    b.copyToChannel(makeNoise(color, b.length, rng.fork(label)) as Float32Array<ArrayBuffer>, 0);
    return b;
  };
  const wide = (color: NoiseColor, s: number, label: string) => {
    const b = ctx.createBuffer(2, Math.round(sr * s), sr);
    b.copyToChannel(makeNoise(color, b.length, rng.fork(label + 'L')) as Float32Array<ArrayBuffer>, 0);
    b.copyToChannel(makeNoise(color, b.length, rng.fork(label + 'R')) as Float32Array<ArrayBuffer>, 1);
    return b;
  };
  return {
    white: mono('white', 2, 'white'),
    pink: mono('pink', 2, 'pink'),
    brown: mono('brown', 2, 'brown'),
    pinkWide: wide('pink', 5, 'pinkWide'),
    brownWide: wide('brown', 5, 'brownWide'),
  };
}

/**
 * One playing sound: the nodes it made, the sources to stop, and when it ends. The engine
 * disconnects everything when the voice is done, so a graph never outlives its sound.
 */
export class Voice {
  readonly nodes: AudioNode[] = [];
  readonly sources: AudioScheduledSourceNode[] = [];
  /** Context time the last source stops. */
  end = 0;
  readonly out: GainNode;
  done = false;

  constructor(
    readonly ctx: BaseAudioContext,
    readonly noise: NoiseBank,
    readonly rng: Rng,
    readonly t0: number,
  ) {
    this.out = this.gain(1);
  }

  private track<T extends AudioNode>(n: T): T {
    this.nodes.push(n);
    return n;
  }

  gain(value: number, dest?: AudioNode | AudioParam): GainNode {
    const g = this.track(this.ctx.createGain());
    g.gain.value = value;
    if (dest) link(g, dest);
    return g;
  }

  filter(type: BiquadFilterType, freq: number, q: number, dest?: AudioNode): BiquadFilterNode {
    const f = this.track(this.ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    if (dest) f.connect(dest);
    return f;
  }

  /** A looped noise source started at a random point, so two hits never share a waveform. */
  noiseSrc(color: keyof NoiseBank, start: number, stop: number, dest: AudioNode): AudioBufferSourceNode {
    const buf = this.noise[color];
    const s = this.track(this.ctx.createBufferSource());
    s.buffer = buf;
    s.loop = true;
    s.connect(dest);
    s.start(start, this.rng.next() * buf.duration * 0.9);
    this.stopAt(s, stop);
    return s;
  }

  osc(type: OscillatorType, freq: number, start: number, stop: number, dest: AudioNode): OscillatorNode {
    const o = this.track(this.ctx.createOscillator());
    o.type = type;
    o.frequency.value = freq;
    o.connect(dest);
    o.start(start);
    this.stopAt(o, stop);
    return o;
  }

  /** Plays rendered samples once. */
  samples(data: Float32Array, start: number, dest: AudioNode): AudioBufferSourceNode {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, Math.max(1, data.length), sr);
    buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    const s = this.track(this.ctx.createBufferSource());
    s.buffer = buf;
    s.connect(dest);
    s.start(start);
    this.end = Math.max(this.end, start + buf.duration);
    this.sources.push(s);
    return s;
  }

  private stopAt(s: AudioScheduledSourceNode, t: number): void {
    s.stop(t);
    this.end = Math.max(this.end, t);
    this.sources.push(s);
  }

  /** Attack to `peak`, then an exponential decay with time constant `tau`. Returns when it is silent. */
  perc(param: AudioParam, t: number, peak: number, attack: number, tau: number): number {
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.setTargetAtTime(0, t + attack, tau);
    return t + attack + tau * 7;
  }

  /** Writes an envelope curve that starts at `t`. The param rests at the curve's first value before then. */
  curve(param: AudioParam, t: number, values: Float32Array, durationS: number): void {
    // A setValueAtTime at the same instant would collide with the curve and throw.
    param.value = values[0];
    param.setValueCurveAtTime(values as Float32Array<ArrayBuffer>, t, durationS);
  }
}
