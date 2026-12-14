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

/** Two-pole resonant band-pass over white noise, written into `out` with an envelope. */
export function noiseBurst(out: Float32Array, sr: number, rng: Rng, t0: number, dur: number, f: number, q: number, amp: number, attack: number): void {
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
export function note(
  out: Float32Array, sr: number, rng: Rng, t0: number, dur: number,
  pitch: (u: number) => number, env: (u: number) => number, amp: number, harmonics: number, bright: number, rough = 0,
): void {
  const n0 = Math.max(0, Math.round(t0 * sr));
  const n1 = Math.min(out.length, n0 + Math.round(dur * sr));
  let ph = rng.next() * Math.PI * 2;
  let jitter = 0;
  // The tilt per harmonic, worked out once rather than per sample.
  const tilt = new Float64Array(harmonics + 1);
  for (let h = 1; h <= harmonics; h++) tilt[h] = Math.pow(h, -bright);
  for (let n = n0; n < n1; n++) {
    const u = (n - n0) / Math.max(1, n1 - n0);
    if (rough > 0 && (n & 31) === 0) jitter = (rng.next() * 2 - 1) * rough;
    const f = pitch(u) * (1 + jitter);
    ph += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let h = 1; h <= harmonics; h++) {
      if (f * h > sr * 0.45) break;
      s += Math.sin(ph * h) * tilt[h];
    }
    out[n] += s * env(u) * amp;
  }
}

/** A simple one-pole low-pass in place, to take the edge off. */
export function soften(out: Float32Array, sr: number, f: number): void {
  const k = 1 - Math.exp((-2 * Math.PI * f) / sr);
  let y = 0;
  for (let i = 0; i < out.length; i++) {
    y += k * (out[i] - y);
    out[i] = y;
  }
}

/** An RBJ band-pass (0 dB peak) over `x`, added into `out` times `amp`. */
export function addBandpass(out: Float32Array, x: Float32Array, sr: number, f: number, q: number, amp: number): void {
  const w = (2 * Math.PI * f) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const n = Math.min(out.length, x.length);
  for (let i = 0; i < n; i++) {
    const y = b0 * (x[i] - x2) - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    out[i] += y * amp;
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

/**
 * Seeded noise of a color written into `out`, looping without a seam, RMS near 0.25, a slice at a
 * time: seconds of stereo noise take tens of milliseconds, too long to hold the main thread in one go.
 */
export class NoiseFill {
  private readonly raw: Float32Array;
  private readonly fade: number;
  private i = 0;
  private writing = false;
  private sum = 0;
  private sumSq = 0;
  private mean = 0;
  private k = 1;
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;

  constructor(
    private readonly color: NoiseColor,
    private readonly out: Float32Array,
    private readonly rng: Rng,
  ) {
    this.fade = Math.min(Math.floor(out.length / 4), 4096);
    this.raw = new Float32Array(out.length + this.fade);
  }

  get done(): boolean {
    return this.writing && this.i >= this.out.length;
  }

  /** Does up to `samples` more samples of work. True once `out` is complete. */
  step(samples: number): boolean {
    if (!this.writing) {
      const raw = this.raw;
      const end = Math.min(raw.length, this.i + samples);
      const rng = this.rng;
      let { b0, b1, b2, sum, sumSq } = this;
      for (let i = this.i; i < end; i++) {
        const w = rng.next() * 2 - 1;
        let x: number;
        if (this.color === 'white') {
          x = w;
        } else if (this.color === 'pink') {
          // Voss-McCartney-free pinking filter (Kellet, economy form): flat to within a dB or so.
          b0 = 0.99765 * b0 + w * 0.099046;
          b1 = 0.963 * b1 + w * 0.2965164;
          b2 = 0.57 * b2 + w * 1.0526913;
          x = b0 + b1 + b2 + w * 0.1848;
        } else {
          // Leaky so the walk never drifts off into DC.
          b0 = 0.996 * b0 + 0.06 * w;
          x = b0;
        }
        raw[i] = x;
        sum += raw[i];
        sumSq += raw[i] * raw[i];
      }
      this.b0 = b0;
      this.b1 = b1;
      this.b2 = b2;
      this.sum = sum;
      this.sumSq = sumSq;
      this.i = end;
      if (end < raw.length) return false;
      // Remove any DC, then set the level.
      const n = raw.length;
      this.mean = sum / n;
      const rms = Math.sqrt(Math.max(0, sumSq / n - this.mean * this.mean)) || 1;
      this.k = 0.25 / rms;
      this.writing = true;
      this.i = 0;
      return false;
    }
    // Cross-fade the run's last `fade` samples into its first ones, so sample N-1 flows into sample 0
    // exactly as raw[N-1] flowed into raw[N].
    const { raw, out, fade, mean, k } = this;
    const L = out.length;
    const end = Math.min(L, this.i + samples);
    for (let i = this.i; i < end; i++) {
      if (i < fade) {
        const x = i / fade;
        out[i] = ((raw[i] - mean) * Math.sin(x * Math.PI * 0.5) + (raw[L + i] - mean) * Math.cos(x * Math.PI * 0.5)) * k;
      } else {
        out[i] = (raw[i] - mean) * k;
      }
    }
    this.i = end;
    return end >= L;
  }
}

/** Seeded noise of a color, `length` samples, looping without a seam, RMS near 0.25. */
export function makeNoise(color: NoiseColor, length: number, rng: Rng): Float32Array {
  const out = new Float32Array(length);
  const fill = new NoiseFill(color, out, rng);
  while (!fill.step(Infinity));
  return out;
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

/** Shared noise sources, built once per context. */
export interface NoiseBank {
  /** Effects and the flight whir. */
  white: AudioBuffer;
  /** Stereo beds for ambience: independent channels give natural width. */
  pinkWide: AudioBuffer;
  brownWide: AudioBuffer;
  /** Ambience: white noise as long as the beds, for a layer whose loop must not be heard. */
  whiteLong: AudioBuffer;
}

/** Seconds of white noise: effects start it at random points and stop long before it comes round. */
export const WHITE_NOISE_S = 2;
/**
 * Seconds of each bed noise. A looped bed repeats its own slow pattern once per loop: at 5 s the
 * wind's low band came round with a correlation of 0.8 to 0.9 in every theme. Past 20 s the repeat
 * outlasts the gusts that reshape it. The three bed buffers cost 22 MB at 48 kHz.
 */
export const WIDE_NOISE_S = 23;

/**
 * The bank's buffers, allocated at once and filled by `fills` in order: white first, since effects
 * need it, then the ambience beds. A buffer must not be played before its fills are done.
 */
export function noiseBankJobs(ctx: BaseAudioContext, rng: Rng): { bank: NoiseBank; white: NoiseFill[]; wide: NoiseFill[] } {
  const sr = ctx.sampleRate;
  const fills = (b: AudioBuffer, color: NoiseColor, label: string) =>
    Array.from({ length: b.numberOfChannels }, (_, ch) => new NoiseFill(color, b.getChannelData(ch), rng.fork(b.numberOfChannels > 1 ? label + 'LR'[ch] : label)));
  const bank: NoiseBank = {
    white: ctx.createBuffer(1, Math.round(sr * WHITE_NOISE_S), sr),
    pinkWide: ctx.createBuffer(2, Math.round(sr * WIDE_NOISE_S), sr),
    brownWide: ctx.createBuffer(2, Math.round(sr * WIDE_NOISE_S), sr),
    whiteLong: ctx.createBuffer(1, Math.round(sr * WIDE_NOISE_S), sr),
  };
  return {
    bank,
    white: fills(bank.white, 'white', 'white'),
    wide: [...fills(bank.pinkWide, 'pink', 'pinkWide'), ...fills(bank.brownWide, 'brown', 'brownWide'), ...fills(bank.whiteLong, 'white', 'whiteLong')],
  };
}

/** The whole bank at once, for offline renders that need it before they start. */
export function makeNoiseBank(ctx: BaseAudioContext, rng: Rng): NoiseBank {
  const { bank, white, wide } = noiseBankJobs(ctx, rng);
  for (const f of [...white, ...wide]) while (!f.step(Infinity));
  return bank;
}

/* ─────────────────────────── Cached one-shots ───────────────────────── */

/** A short sound rendered once per variant, ahead of time, instead of on every play. */
export interface ShotDef {
  variants: number;
  /** One variant's samples, edge-faded and normalized to a peak of 1, unless `absolute`. */
  render(sr: number, rng: Rng): Float32Array;
  /** The render sets its own level, and a play's gain scales it. */
  absolute?: boolean;
}

/**
 * Pre-rendered one-shots. Sounds that land on timing-critical frames (the meter, the release, menu
 * ticks) play a cached buffer, so a press costs a few nodes, not a render and megabytes of garbage.
 */
export class ShotCache {
  private readonly made = new Map<string, AudioBuffer[]>();
  private readonly todo: string[];

  constructor(
    readonly ctx: BaseAudioContext,
    private readonly rng: Rng,
    private readonly defs: Readonly<Record<string, ShotDef>>,
  ) {
    this.todo = Object.keys(defs);
  }

  get done(): boolean {
    return this.todo.length === 0;
  }

  /** Renders one more variant. True once everything is rendered. */
  step(): boolean {
    const id = this.todo[0];
    if (id === undefined) return true;
    const list = this.made.get(id) ?? [];
    this.made.set(id, list);
    list.push(this.renderOne(id, list.length));
    if (list.length >= this.defs[id].variants) this.todo.shift();
    return this.todo.length === 0;
  }

  /** Every variant of `id`, rendering any still missing (only if asked before the warm-up got there). */
  get(id: string): AudioBuffer[] {
    const def = this.defs[id];
    if (!def) throw new Error(`no one-shot "${id}"`);
    const list = this.made.get(id) ?? [];
    this.made.set(id, list);
    while (list.length < def.variants) list.push(this.renderOne(id, list.length));
    const i = this.todo.indexOf(id);
    if (i >= 0) this.todo.splice(i, 1);
    return list;
  }

  private renderOne(id: string, k: number): AudioBuffer {
    const sr = this.ctx.sampleRate;
    // Forked by name and index, so the variants do not depend on the order they were made in.
    const data = this.defs[id].render(sr, this.rng.fork(`${id}:${k}`));
    const buf = this.ctx.createBuffer(1, Math.max(1, data.length), sr);
    buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    return buf;
  }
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
    readonly shots: ShotCache | null = null,
  ) {
    this.out = this.gain(1);
  }

  /**
   * Plays a cached one-shot: a random variant at `gain` (its peak), pitched by `rate`, which also
   * scales its length.
   */
  shot(id: string, start: number, gain: number, rate = 1, dest: AudioNode = this.out): AudioBufferSourceNode {
    if (!this.shots) throw new Error('this voice has no one-shot cache');
    const list = this.shots.get(id);
    const buf = list[this.rng.int(list.length)];
    const s = this.track(this.ctx.createBufferSource());
    s.buffer = buf;
    s.playbackRate.value = rate;
    s.connect(this.gain(gain, dest));
    s.start(start);
    this.end = Math.max(this.end, start + buf.duration / rate);
    this.sources.push(s);
    return s;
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
