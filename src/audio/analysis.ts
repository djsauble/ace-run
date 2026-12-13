/**
 * Measuring sound, since nobody on the build can listen. Pure math, so it runs in Node tests and
 * on OfflineAudioContext renders alike.
 */

export interface SoundMetrics {
  /** Largest absolute sample over all channels. */
  peak: number;
  peakDb: number;
  /** RMS over the audible span. */
  rms: number;
  rmsDb: number;
  /** First and last time the 5 ms envelope is within 40 dB of its peak (s). */
  startS: number;
  endS: number;
  durationS: number;
  /** Magnitude-weighted spectral centroid over the whole sound (Hz). */
  centroidHz: number;
  /** Samples that are NaN or infinite. */
  nonFinite: number;
  /** Level of the last 50 ms of the render, to show the sound has finished (dBFS). */
  tailDb: number;
}

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** In-place radix-2 FFT. `re` and `im` have a power-of-two length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

function mixDown(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i] / channels.length;
  return out;
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

export function analyzeSound(channels: readonly Float32Array[], sr: number): SoundMetrics {
  let peak = 0;
  let nonFinite = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i];
      if (!Number.isFinite(x)) nonFinite++;
      else if (Math.abs(x) > peak) peak = Math.abs(x);
    }
  }
  const mono = mixDown(channels);
  const n = channels[0]?.length ?? 0;

  // Envelope: RMS of 5 ms blocks, loudest channel.
  const block = Math.max(1, Math.round(sr * 0.005));
  const blocks = Math.ceil(n / block);
  const env = new Float64Array(blocks);
  let envPeak = 0;
  for (let b = 0; b < blocks; b++) {
    let best = 0;
    for (const ch of channels) {
      let ss = 0;
      const end = Math.min(n, (b + 1) * block);
      for (let i = b * block; i < end; i++) ss += Number.isFinite(ch[i]) ? ch[i] * ch[i] : 0;
      best = Math.max(best, Math.sqrt(ss / Math.max(1, end - b * block)));
    }
    env[b] = best;
    envPeak = Math.max(envPeak, best);
  }
  const thr = Math.max(envPeak * 0.01, 1e-5);
  let first = -1;
  let last = -1;
  for (let b = 0; b < blocks; b++) {
    if (env[b] >= thr) {
      if (first < 0) first = b;
      last = b;
    }
  }
  const startS = first < 0 ? 0 : (first * block) / sr;
  const endS = last < 0 ? 0 : ((last + 1) * block) / sr;

  let ss = 0;
  const i0 = Math.round(startS * sr);
  const i1 = Math.min(n, Math.round(endS * sr));
  for (let i = i0; i < i1; i++) ss += Number.isFinite(mono[i]) ? mono[i] * mono[i] : 0;
  const rms = i1 > i0 ? Math.sqrt(ss / (i1 - i0)) : 0;

  // Centroid over STFT frames; louder frames count more because their magnitudes are larger.
  const N = 2048;
  const hop = 1024;
  const w = hann(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let num = 0;
  let den = 0;
  for (let s = 0; s + N <= n || (s === 0 && n > 0); s += hop) {
    for (let i = 0; i < N; i++) {
      const x = s + i < n ? mono[s + i] : 0;
      re[i] = Number.isFinite(x) ? x * w[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      num += m * ((k * sr) / N);
      den += m;
    }
    if (s + N > n) break;
  }

  let tail = 0;
  const t0 = Math.max(0, n - Math.round(sr * 0.05));
  for (const ch of channels) for (let i = t0; i < n; i++) tail = Math.max(tail, Math.abs(ch[i]) || 0);

  return {
    peak,
    peakDb: toDb(peak),
    rms,
    rmsDb: toDb(rms),
    startS,
    endS,
    durationS: endS - startS,
    centroidHz: den > 0 ? num / den : 0,
    nonFinite,
    tailDb: toDb(tail),
  };
}

export interface Spectrogram {
  frames: number;
  bins: number;
  /** frames * bins magnitudes in dBFS-ish, frame-major. */
  db: Float32Array;
  hopS: number;
  binHz: number;
}

export function spectrogram(channels: readonly Float32Array[], sr: number, size = 1024, hop = 256): Spectrogram {
  const mono = mixDown(channels);
  const n = mono.length;
  const frames = Math.max(1, Math.floor((n - size) / hop) + 1);
  const bins = size / 2;
  const db = new Float32Array(frames * bins);
  const w = hann(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  // A full-scale sine through a Hann window peaks at size/4.
  const ref = size / 4;
  for (let f = 0; f < frames; f++) {
    const s = f * hop;
    for (let i = 0; i < size; i++) {
      const x = s + i < n ? mono[s + i] : 0;
      re[i] = Number.isFinite(x) ? x * w[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < bins; k++) db[f * bins + k] = 20 * Math.log10(Math.hypot(re[k], im[k]) / ref + 1e-9);
  }
  return { frames, bins, db, hopS: hop / sr, binHz: sr / size };
}

/** RMS of each window of `windowS`, for level traces. */
export function levelTrace(channels: readonly Float32Array[], sr: number, windowS: number): Float32Array {
  const mono = mixDown(channels);
  const w = Math.max(1, Math.round(windowS * sr));
  const out = new Float32Array(Math.floor(mono.length / w));
  for (let b = 0; b < out.length; b++) {
    let ss = 0;
    for (let i = b * w; i < (b + 1) * w; i++) ss += mono[i] * mono[i];
    out[b] = Math.sqrt(ss / w);
  }
  return out;
}

/** Spectral centroid of each window of `windowS`, for brightness traces. Silent windows give 0. */
export function centroidTrace(channels: readonly Float32Array[], sr: number, windowS: number): Float32Array {
  const mono = mixDown(channels);
  let N = 1;
  while (N < windowS * sr) N <<= 1;
  const out = new Float32Array(Math.floor(mono.length / N));
  const w = hann(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let b = 0; b < out.length; b++) {
    for (let i = 0; i < N; i++) {
      re[i] = mono[b * N + i] * w[i];
      im[i] = 0;
    }
    fft(re, im);
    let num = 0;
    let den = 0;
    for (let k = 1; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      num += m * ((k * sr) / N);
      den += m;
    }
    out[b] = den > 1e-6 ? num / den : 0;
  }
  return out;
}

/** Largest sample-to-sample step across a loop point compared with the median step elsewhere. */
export function loopSeamRatio(data: Float32Array): number {
  const steps: number[] = [];
  for (let i = 1; i < data.length; i += 7) steps.push(Math.abs(data[i] - data[i - 1]));
  steps.sort((a, b) => a - b);
  const typical = steps[Math.floor(steps.length * 0.99)] || 1e-9;
  return Math.abs(data[0] - data[data.length - 1]) / typical;
}
