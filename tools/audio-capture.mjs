#!/usr/bin/env node
/**
 * Records the game's audio per bus in headless Chrome and measures it, since nobody on the build
 * can listen. Built to find periodic artifacts: throbs, wobbles, retriggers, and audible loops.
 *
 *   node tools/audio-capture.mjs capture --url "/?quick=1&course=cedar-hollow&holes=1" --seconds 120 --out <dir>
 *   node tools/audio-capture.mjs offline --theme forest --wind 4 --seconds 120 --out <dir>
 *   node tools/audio-capture.mjs analyze <dir>
 *   node tools/audio-capture.mjs selftest --out <dir>
 *   node tools/audio-capture.mjs compare --before <dir> --after <dir> --bus ambience --out <dir>
 *
 * capture: opens a game URL with sound allowed, taps the master (as heard, after the safety clip),
 *   effects, ambience, and music buses through window.__aceAudio.debug with an AudioWorklet, so the
 *   record is sample-continuous however busy the page is, and logs every play, setFlight, and
 *   setAmbience with its audio-clock time. Analysis starts 3 s after the ambience bed starts and runs
 *   for --seconds. Flags: --root <dir> serves that checkout with its own Vite dev server (default:
 *   this one), or --base <url> uses a running server; --mute <id,id> (sound ids, or 'flight');
 *   --mute-layer <name,name> and --solo-layer <name> (ambience layers); --solo <sfx|ambience|music>
 *   keeps only that bus's volume up, so the master record is what a listener would hear of it.
 * offline: renders an ambience bed through the real engine in an OfflineAudioContext (dev server
 *   only), whole or one layer at a time (--layer <name>, or --layers to render each in turn).
 * analyze: re-reads the WAVs a capture wrote and rewrites analysis.json.
 * selftest: checks the analysis on synthetic signals with known answers.
 * compare: before and after numbers, before-after.json, and PNG plots for one bus (or a layer run).
 *
 * Each capture folder gets <bus>.wav (32-bit float, stereo), log.json, meta.json, and analysis.json.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUSES = ['master', 'sfx', 'ambience', 'music'];
const HOP_S = 0.01;
const BANDS = [
  { name: 'low', lo: 0, hi: 200 },
  { name: 'lowMid', lo: 200, hi: 800 },
  { name: 'highMid', lo: 800, hi: 3000 },
  { name: 'high', lo: 3000, hi: 0 },
];
/** A narrow modulation peak this far over its local median counts as a periodic wobble. */
const PERIODIC_DB = 6;

/* ───────────── Args ───────────── */

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[k] = true;
      else {
        out[k] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

const list = (v) => (typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

/* ───────────── WAV ───────────── */

function writeWavFloat(path, channels, sr) {
  const n = channels[0].length;
  const ch = channels.length;
  const data = Buffer.alloc(n * ch * 4);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) data.writeFloatLE(channels[c][i], (i * ch + c) * 4);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20);
  h.writeUInt16LE(ch, 22);
  h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * ch * 4, 28);
  h.writeUInt16LE(ch * 4, 32);
  h.writeUInt16LE(32, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([h, data]));
}

function readWavFloat(path) {
  const b = readFileSync(path);
  let p = 12;
  let fmt = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 3 || fmt.bits !== 32) throw new Error(`${path}: not 32-bit float`);
      const n = Math.floor(size / (4 * fmt.ch));
      const chans = Array.from({ length: fmt.ch }, () => new Float32Array(n));
      for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) chans[c][i] = b.readFloatLE(p + 8 + (i * fmt.ch + c) * 4);
      return { sr: fmt.sr, channels: chans };
    }
    p += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data chunk`);
}

/* ───────────── DSP ───────────── */

/** RBJ biquad coefficients. */
function biquad(type, f, q, sr) {
  const w = (2 * Math.PI * f) / sr;
  const cw = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lowpass') [b0, b1, b2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2];
  else [b0, b1, b2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
  const a0 = 1 + al;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cw) / a0, a2: (1 - al) / a0 };
}

function runBiquad(x, c) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** Fourth-order Butterworth sections (Q 0.541 and 1.307). */
function butter4(x, type, f, sr) {
  return runBiquad(runBiquad(x, biquad(type, f, 0.5412, sr)), biquad(type, f, 1.3066, sr));
}

function bandSignal(x, sr, lo, hi) {
  let y = x;
  if (lo > 0) y = butter4(y, 'highpass', lo, sr);
  if (hi > 0) y = butter4(y, 'lowpass', hi, sr);
  return y;
}

/** RMS per 10 ms hop over any number of channels (power averaged across them). */
function envelope(chans, sr) {
  const hop = Math.round(sr * HOP_S);
  const n = Math.floor(chans[0].length / hop);
  const env = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const c of chans) for (let j = i * hop; j < (i + 1) * hop; j++) s += c[j] * c[j];
    env[i] = Math.sqrt(s / (hop * chans.length));
  }
  return env;
}

function fft(re, im) {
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
      let cr = 1, ci = 0;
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

const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const db = (x) => (x > 0 ? 10 * Math.log10(x) : -200);

/**
 * Modulation spectrum of an envelope (Welch, Hann, 50% overlap), normalized by the mean envelope
 * squared: a sinusoidal AM of depth d centred on a bin reads 20·log10(d) dB. Each segment's mean
 * is removed before its transform.
 */
function modSpectrum(env, rate) {
  let seg = 2048;
  while (seg > 256 && seg * 1.5 > env.length) seg >>= 1;
  const w = new Float64Array(seg);
  let sw = 0, sw2 = 0;
  for (let i = 0; i < seg; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (seg - 1));
    sw += w[i];
    sw2 += w[i] * w[i];
  }
  const half = seg / 2;
  const p = new Float64Array(half + 1);
  const lobe = new Float64Array(half + 1);
  let count = 0;
  for (let s0 = 0; s0 + seg <= env.length; s0 += seg / 2) {
    let mean = 0;
    for (let i = 0; i < seg; i++) mean += env[s0 + i];
    mean /= seg;
    if (mean <= 0) continue;
    const re = new Float64Array(seg);
    const im = new Float64Array(seg);
    for (let i = 0; i < seg; i++) re[i] = (env[s0 + i] - mean) * w[i];
    fft(re, im);
    for (let k = 0; k <= half; k++) {
      const m2 = re[k] * re[k] + im[k] * im[k];
      p[k] += (4 * m2) / (sw * sw) / (mean * mean);
      lobe[k] += (4 * m2) / (seg * sw2) / (mean * mean);
    }
    count++;
  }
  for (let k = 0; k <= half; k++) {
    p[k] /= Math.max(1, count);
    lobe[k] /= Math.max(1, count);
  }
  return { binHz: rate / seg, seg, segments: count, p, lobe };
}

/** Peaks of a modulation spectrum between lo and hi Hz, each against the median of its neighbourhood. */
function modPeaks(spec, lo = 0.2, hi = 30) {
  const { binHz, p, lobe } = spec;
  const dB = Array.from(p, db);
  const k0 = Math.max(2, Math.ceil(lo / binHz));
  const k1 = Math.min(p.length - 2, Math.floor(hi / binHz));
  const localMedian = (k) => {
    const f = k * binHz;
    const span = Math.max(0.5, 0.25 * f) / binHz;
    const vals = [];
    for (let j = Math.max(1, Math.round(k - span)); j <= Math.min(p.length - 1, Math.round(k + span)); j++) if (Math.abs(j - k) > 3) vals.push(dB[j]);
    return median(vals);
  };
  const peaks = [];
  for (let k = k0; k <= k1; k++) {
    if (!(p[k] >= p[k - 1] && p[k] >= p[k + 1])) continue;
    const med = localMedian(k);
    const prom = dB[k] - med;
    if (prom < 3) continue;
    // Depth from the lobe's power above the local floor (one-sided sum over the Hann main lobe).
    let s = 0;
    const floor = Math.pow(10, med / 10) * (lobe[k] / p[k]);
    for (let j = k - 2; j <= k + 2; j++) s += Math.max(0, lobe[j] - floor);
    peaks.push({ hz: +(k * binHz).toFixed(3), db: +dB[k].toFixed(1), overMedianDb: +prom.toFixed(1), depth: +Math.sqrt(s).toFixed(3) });
  }
  peaks.sort((a, b) => b.overMedianDb - a.overMedianDb);
  const top = peaks.slice(0, 8);
  const periodic = peaks.filter((q) => q.overMedianDb >= PERIODIC_DB);
  return { top, periodicCount: periodic.length, maxOverMedianDb: peaks.length ? peaks[0].overMedianDb : 0 };
}

/** The spectrum at given frequencies: the loudest bin within 2 of each, over its local median. */
function modAt(spec, freqs) {
  const { binHz, p } = spec;
  const dB = Array.from(p, db);
  return freqs.map((hz) => {
    const c = Math.round(hz / binHz);
    let k = c;
    for (let j = c - 2; j <= c + 2; j++) if (dB[j] > dB[k]) k = j;
    const span = Math.max(0.5, 0.25 * k * binHz) / binHz;
    const vals = [];
    for (let j = Math.max(1, Math.round(k - span)); j <= Math.min(p.length - 1, Math.round(k + span)); j++) if (Math.abs(j - k) > 3) vals.push(dB[j]);
    return { hz: +(k * binHz).toFixed(3), db: +dB[k].toFixed(1), overMedianDb: +(dB[k] - median(vals)).toFixed(1) };
  });
}

/** Normalized autocorrelation of the envelope with its slow drift (1 s moving mean) removed. */
function slowRepeats(env, rate, lo = 0.5, hi = 20) {
  const n = env.length;
  const win = Math.round(rate);
  const x = new Float64Array(n);
  let acc = 0;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + env[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - (win >> 1));
    const b = Math.min(n, i + (win >> 1) + 1);
    x[i] = env[i] - (pre[b] - pre[a]) / (b - a);
    acc += x[i] * x[i];
  }
  const L0 = Math.round(lo * rate);
  const L1 = Math.min(Math.round(hi * rate), Math.floor(n / 2));
  const r = new Float64Array(L1 + 1);
  for (let L = L0; L <= L1; L++) {
    let s = 0, e1 = 0, e2 = 0;
    for (let i = 0; i + L < n; i++) {
      s += x[i] * x[i + L];
      e1 += x[i] * x[i];
      e2 += x[i + L] * x[i + L];
    }
    r[L] = e1 > 0 && e2 > 0 ? s / Math.sqrt(e1 * e2) : 0;
  }
  const peaks = [];
  for (let L = L0 + 1; L < L1; L++) if (r[L] > r[L - 1] && r[L] >= r[L + 1] && r[L] >= 0.1) peaks.push({ lagS: +(L / rate).toFixed(2), r: +r[L].toFixed(3) });
  peaks.sort((a, b) => b.r - a.r);
  return { top: peaks.slice(0, 6), r, L0, L1, energy: acc };
}

/** Onsets: a 10 ms frame 6 dB over the mean of the 300 ms before it and 4 dB over the frame 30 ms back. */
function onsets(env, rate) {
  const dBe = Array.from(env, (v) => 20 * Math.log10(Math.max(v, 1e-7)));
  const out = [];
  const back = Math.round(0.3 * rate);
  let last = -Infinity;
  for (let i = back; i < dBe.length; i++) {
    let m = 0;
    for (let j = i - back; j < i; j++) m += dBe[j];
    m /= back;
    if (dBe[i] - m >= 6 && dBe[i] - dBe[i - 3] >= 4 && i - last > 0.1 * rate) {
      out.push(i / rate);
      last = i;
    }
  }
  // Regular trains: at least four onsets in a row whose gaps stay within 8% of the first.
  const trains = [];
  let s = 0;
  while (s < out.length - 3) {
    const g0 = out[s + 1] - out[s];
    let e = s + 1;
    while (e + 1 < out.length && Math.abs(out[e + 1] - out[e] - g0) <= 0.08 * g0) e++;
    if (e - s + 1 >= 4) {
      trains.push({ startS: +out[s].toFixed(2), count: e - s + 1, intervalS: +g0.toFixed(3) });
      s = e;
    } else s++;
  }
  return { times: out, trains };
}

function analyzeBus(chans, sr, events) {
  const rate = 1 / HOP_S;
  let pow = 0;
  for (const c of chans) for (let i = 0; i < c.length; i++) pow += c[i] * c[i];
  const levelDb = db(pow / (chans.length * chans[0].length));
  const env = envelope(chans, sr);
  const spec = modSpectrum(env, rate);
  const mono = new Float32Array(chans[0].length);
  for (let i = 0; i < mono.length; i++) {
    let s = 0;
    for (const c of chans) s += c[i];
    mono[i] = s / chans.length;
  }
  const bands = {};
  for (const b of BANDS) {
    const y = bandSignal(mono, sr, b.lo, b.hi);
    const e = envelope([y], sr);
    let p2 = 0;
    for (let i = 0; i < y.length; i++) p2 += y[i] * y[i];
    bands[b.name] = { levelDb: +db(p2 / y.length).toFixed(2), mod: modPeaks(modSpectrum(e, rate)), repeats: slowRepeats(e, rate).top };
  }
  const reps = slowRepeats(env, rate);
  const on = onsets(env, rate);
  // Which logged call lines up with each onset (within 80 ms after the call).
  const byId = {};
  for (const t of on.times) {
    let hit = 'none';
    for (const ev of events) {
      if (ev.name !== 'play') continue;
      if (t - ev.t >= -0.02 && t - ev.t <= 0.08) {
        hit = ev.args[0];
        break;
      }
    }
    byId[hit] = (byId[hit] ?? 0) + 1;
  }
  const envDb = Array.from(env, (v) => 20 * Math.log10(Math.max(v, 1e-7)));
  const sorted = [...envDb].sort((a, b) => a - b);
  return {
    levelDb: +levelDb.toFixed(2),
    envelopeDb: { p10: +sorted[Math.floor(sorted.length * 0.1)].toFixed(1), p50: +sorted[Math.floor(sorted.length * 0.5)].toFixed(1), p90: +sorted[Math.floor(sorted.length * 0.9)].toFixed(1) },
    mod: { binHz: +spec.binHz.toFixed(4), segments: spec.segments, ...modPeaks(spec) },
    repeats: reps.top,
    // Past the 20 s the task window covers: a long loop would show here.
    longRepeats: slowRepeats(env, rate, 20, 40).top,
    onsets: { count: on.times.length, trains: on.trains.slice(0, 10), trainCount: on.trains.length, byId },
    bands,
    _env: env,
    _spec: spec,
  };
}

function analyzeDir(dir) {
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const log = JSON.parse(readFileSync(join(dir, 'log.json'), 'utf8'));
  const out = { meta, buses: {} };
  for (const bus of meta.buses) {
    const { sr, channels } = readWavFloat(join(dir, `${bus}.wav`));
    const a = Math.max(0, Math.round(meta.analyzeFromS * sr));
    const b = Math.min(channels[0].length, Math.round((meta.analyzeFromS + meta.analyzeSeconds) * sr));
    const chans = channels.map((c) => c.subarray(a, b));
    const evs = log.events.filter((e) => e.t >= meta.analyzeFromS && e.t <= meta.analyzeFromS + meta.analyzeSeconds).map((e) => ({ ...e, t: e.t - meta.analyzeFromS }));
    const r = analyzeBus(chans, sr, evs);
    delete r._env;
    delete r._spec;
    out.buses[bus] = r;
  }
  const counts = {};
  for (const e of log.events) {
    const k = e.name === 'play' ? `play:${e.args[0]}` : e.name;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  out.calls = counts;
  writeFileSync(join(dir, 'analysis.json'), JSON.stringify(out, null, 2));
  return out;
}

/** The analysis-window envelope and spectrum of one bus in a capture folder, for comparisons and plots. */
function busDetail(dir, bus) {
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const { sr, channels } = readWavFloat(join(dir, `${bus}.wav`));
  const a = Math.max(0, Math.round(meta.analyzeFromS * sr));
  const b = Math.min(channels[0].length, Math.round((meta.analyzeFromS + meta.analyzeSeconds) * sr));
  return analyzeBus(channels.map((c) => c.subarray(a, b)), sr, []);
}

/* ───────────── Server ───────────── */

async function startServer(root) {
  const { createServer } = await import('vite');
  const cacheDir = mkdtempSync(join(tmpdir(), 'ace-run-audio-'));
  const server = await createServer({
    root,
    configFile: join(root, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  });
  await server.listen();
  const addr = server.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not report a port');
  return {
    base: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await server.close();
      if (cacheDir.startsWith(tmpdir() + sep) && cacheDir.includes('ace-run-audio-')) rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

async function withBrowser(fn) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    return await fn(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}

/* ───────────── Capture ───────────── */

const WORKLET = `
class AceTap extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.n = o.numberOfInputs;
    this.size = 8192;
    this.buf = new Float32Array(this.size * this.n * 2);
    this.i = 0;
    this.start = -1;
    this.on = true;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; };
  }
  process(inputs) {
    if (this.start < 0) this.start = currentFrame;
    for (let b = 0; b < this.n; b++) {
      const inp = inputs[b];
      for (let ch = 0; ch < 2; ch++) {
        const off = (b * 2 + ch) * this.size + this.i;
        const src = inp && inp.length ? inp[Math.min(ch, inp.length - 1)] : null;
        if (src) this.buf.set(src, off);
        else this.buf.fill(0, off, off + 128);
      }
    }
    this.i += 128;
    if (this.i >= this.size) {
      this.port.postMessage({ frame: this.start, data: this.buf }, [this.buf.buffer]);
      this.buf = new Float32Array(this.size * this.n * 2);
      this.i = 0;
      this.start = currentFrame + 128;
    }
    return this.on;
  }
}
registerProcessor('ace-tap', AceTap);
`;

async function capture(flags) {
  const url = flags.url;
  if (!url) throw new Error('capture needs --url');
  const seconds = Number(flags.seconds ?? 120);
  const out = resolve(flags.out ?? join(ROOT, 'shots', 'audio-capture', 'capture'));
  mkdirSync(out, { recursive: true });
  let server = null;
  let base = flags.base;
  if (!base) {
    server = await startServer(resolve(flags.root ?? ROOT));
    base = server.base;
  }
  try {
    return await withBrowser(async (browser) => {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e.message ?? e)));
      await page.goto(base.replace(/\/$/, '') + url, { waitUntil: 'load', timeout: 120000 });
      await page.waitForFunction(() => !!window.__aceAudio, null, { timeout: 60000 });
      const setup = {
        mute: list(flags.mute),
        muteLayer: list(flags['mute-layer']),
        soloLayer: typeof flags['solo-layer'] === 'string' ? flags['solo-layer'] : null,
        solo: typeof flags.solo === 'string' ? flags.solo : null,
      };
      await page.evaluate((s) => {
        const d = window.__aceAudio.debug;
        window.__cap = { chunks: [], log: [], stats: [], bedAt: null };
        d.onCall = (name, args, t) => window.__cap.log.push({ name, t, args: JSON.parse(JSON.stringify(args ?? [])) });
        for (const id of s.mute) d.muted.add(id);
        for (const l of s.muteLayer) d.muteLayer(l, true);
        if (s.solo) d.solo(s.solo);
      }, setup);
      // The game opens its context in idle time after boot; a press would unlock it.
      await page.waitForFunction(() => { const a = window.__aceAudio; if (!a.context) a.prepare(); return !!a.context; }, null, { timeout: 60000, polling: 250 });
      const sr = await page.evaluate(async (code) => {
        const a = window.__aceAudio;
        a.unlock();
        const ctx = a.context;
        const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        const buses = a.debug.buses();
        const tap = new AudioWorkletNode(ctx, 'ace-tap', { numberOfInputs: 4, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
        ['master', 'sfx', 'ambience', 'music'].forEach((b, i) => buses[b].connect(tap, 0, i));
        const sink = ctx.createGain();
        sink.gain.value = 0;
        tap.connect(sink);
        sink.connect(ctx.destination);
        tap.port.onmessage = (e) => window.__cap.chunks.push(e.data);
        window.__cap.tap = tap;
        return ctx.sampleRate;
      }, WORKLET);
      const chunks = [];
      const events = [];
      const stats = [];
      let firstFrame = null;
      let bedAt = null;
      let endAt = Infinity;
      const t0 = Date.now();
      const pull = async () => {
        const got = await page.evaluate((solo) => {
          const c = window.__cap;
          const a = window.__aceAudio;
          const now = a.context.currentTime;
          const layers = Object.keys(a.debug.layers());
          if (c.bedAt === null && layers.length) {
            c.bedAt = now;
            c.layers = layers;
            if (solo) for (const l of layers) if (l !== solo) a.debug.muteLayer(l, true);
          }
          const w = window.__aceWildlife?.sounds;
          c.stats.push({ t: now, ...a.stats(), wildlife: w ? { ...w } : null, state: a.context.state });
          const chunks = c.chunks.splice(0).map((ch) => {
            const u8 = new Uint8Array(ch.data.buffer);
            let s = '';
            for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
            return { frame: ch.frame, b64: btoa(s) };
          });
          return { chunks, log: c.log.splice(0), stats: c.stats.splice(0), bedAt: c.bedAt, layers: c.layers ?? null };
        }, setup.soloLayer);
        for (const ch of got.chunks) {
          const buf = Buffer.from(ch.b64, 'base64');
          const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
          if (firstFrame === null) firstFrame = ch.frame;
          chunks.push({ frame: ch.frame, data: Float32Array.from(f) });
        }
        events.push(...got.log);
        stats.push(...got.stats);
        if (got.bedAt !== null && bedAt === null) {
          bedAt = got.bedAt;
          endAt = bedAt + 3 + seconds;
          console.error(`audio-capture: bed started (layers: ${got.layers.join(', ')}); recording ${seconds} s more`);
        }
        return got;
      };
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        await pull();
        const last = chunks.length ? chunks[chunks.length - 1] : null;
        const heard = last && firstFrame !== null ? (last.frame + 8192) / sr : 0;
        if (heard >= endAt + 0.5) break;
        if (Date.now() - t0 > (seconds + 240) * 1000) throw new Error('capture ran too long (no ambience bed, or audio is not running)');
      }
      await page.evaluate(() => window.__cap.tap.port.postMessage('stop'));
      // Assemble and check continuity.
      const size = 8192;
      const gapList = [];
      for (let i = 1; i < chunks.length; i++) {
        const d = chunks[i].frame - (chunks[i - 1].frame + size);
        if (d !== 0) gapList.push({ atS: +((chunks[i].frame - firstFrame) / sr).toFixed(3), frames: d });
      }
      const gaps = gapList.length;
      // Placed by frame, so a skipped block stays a silent hole and the log's times still line up.
      const n = chunks[chunks.length - 1].frame + size - firstFrame;
      const startS = firstFrame / sr;
      const per = {};
      for (let b = 0; b < 4; b++) per[BUSES[b]] = [new Float32Array(n), new Float32Array(n)];
      chunks.forEach((ch) => {
        for (let b = 0; b < 4; b++) for (let c = 0; c < 2; c++) per[BUSES[b]][c].set(ch.data.subarray((b * 2 + c) * size, (b * 2 + c + 1) * size), ch.frame - firstFrame);
      });
      for (const bus of BUSES) writeWavFloat(join(out, `${bus}.wav`), per[bus], sr);
      const rel = (t) => +(t - startS).toFixed(4);
      writeFileSync(join(out, 'log.json'), JSON.stringify({ events: events.map((e) => ({ ...e, t: rel(e.t) })), stats: stats.map((s) => ({ ...s, t: rel(s.t) })) }));
      const meta = {
        url, base, root: flags.base ? null : resolve(flags.root ?? ROOT), sr, setup,
        recordedSeconds: +(n / sr).toFixed(2), chunkGaps: gaps, gapList: gapList.slice(0, 20), bedAtS: rel(bedAt), analyzeFromS: rel(bedAt) + 3, analyzeSeconds: seconds,
        wallSeconds: +((Date.now() - t0) / 1000).toFixed(1), pageErrors: pageErrors.slice(0, 5), buses: BUSES,
      };
      meta.gapsInWindow = gapList.filter((g) => g.atS >= meta.analyzeFromS && g.atS <= meta.analyzeFromS + seconds).length;
      writeFileSync(join(out, 'meta.json'), JSON.stringify(meta, null, 2));
      console.error(`audio-capture: ${meta.recordedSeconds} s at ${sr} Hz, ${gaps} gaps, ${events.length} calls -> ${out}`);
      return analyzeDir(out);
    });
  } finally {
    await server?.close().catch(() => {});
  }
}

/* ───────────── Offline ───────────── */

async function offline(flags) {
  const theme = flags.theme ?? 'forest';
  const wind = Number(flags.wind ?? 4);
  const seconds = Number(flags.seconds ?? 120);
  const seed = Number(flags.seed ?? 11);
  const out = resolve(flags.out ?? join(ROOT, 'shots', 'audio-capture', `offline-${theme}`));
  mkdirSync(out, { recursive: true });
  const server = flags.base ? null : await startServer(resolve(flags.root ?? ROOT));
  const base = flags.base ?? server.base;
  try {
    return await withBrowser(async (browser) => {
      const page = await browser.newPage();
      await page.goto(base.replace(/\/$/, '') + '/?scene=hello', { waitUntil: 'load', timeout: 120000 });
      const render = (layer) =>
        page.evaluate(async ({ theme, wind, seconds, seed, layer }) => {
          const { createAudioEngine } = await import('/src/audio/engine.ts');
          const SR = 48000;
          const pre = 3;
          const off = new OfflineAudioContext(2, Math.ceil(SR * (seconds + pre)), SR);
          const e = createAudioEngine({ context: off, seed, limiter: false, tracks: [] });
          e.setVolumes(1, 1, 1, 0);
          e.unlock();
          e.setAmbience(theme, wind);
          const names = Object.keys(e.debug.layers());
          if (layer) for (const l of names) if (l !== layer) e.debug.muteLayer(l, true);
          e.pump(seconds + pre);
          const buf = await off.startRendering();
          const enc = (f) => {
            const u8 = new Uint8Array(f.buffer, f.byteOffset + pre * SR * 4, seconds * SR * 4);
            let s = '';
            for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
            return btoa(s);
          };
          return { names, sr: SR, l: enc(buf.getChannelData(0)), r: enc(buf.getChannelData(1)) };
        }, { theme, wind, seconds, seed, layer });
      const probe = await render(null);
      const runs = flags.layers ? [null, ...probe.names] : [typeof flags.layer === 'string' ? flags.layer : null];
      const results = {};
      for (const layer of runs) {
        const r = layer === runs[0] && runs[0] === null ? probe : await render(layer);
        const dec = (b64) => {
          const buf = Buffer.from(b64, 'base64');
          return Float32Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4));
        };
        const name = layer ?? 'all';
        const dir = join(out, name);
        mkdirSync(dir, { recursive: true });
        writeWavFloat(join(dir, 'ambience.wav'), [dec(r.l), dec(r.r)], r.sr);
        writeFileSync(join(dir, 'log.json'), JSON.stringify({ events: [], stats: [] }));
        writeFileSync(join(dir, 'meta.json'), JSON.stringify({ offline: true, theme, wind, seed, layer: name, sr: r.sr, analyzeFromS: 0, analyzeSeconds: seconds, buses: ['ambience'] }, null, 2));
        const a = analyzeDir(dir);
        results[name] = a.buses.ambience;
        console.error(`audio-capture: offline ${theme} ${name}: ${a.buses.ambience.levelDb} dB, top mod peak ${JSON.stringify(a.buses.ambience.mod.top[0] ?? null)}`);
      }
      writeFileSync(join(out, 'layers.json'), JSON.stringify({ theme, wind, seed, seconds, layers: probe.names, results }, null, 2));
      return results;
    });
  } finally {
    await server?.close().catch(() => {});
  }
}

/* ───────────── Self-test ───────────── */

function selftest(flags) {
  const sr = 48000;
  const seconds = 120;
  const n = sr * seconds;
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const noise = () => {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (rnd() * 2 - 1) * 0.2;
    return x;
  };
  const cases = {};
  const am = noise();
  for (let i = 0; i < n; i++) am[i] *= 1 + 0.3 * Math.sin((2 * Math.PI * 4 * i) / sr);
  cases.noiseAm30at4Hz = am;
  cases.plainNoise = noise();
  // Noise from a 2 s loop: no modulation peak to speak of, but the envelope repeats every 2 s.
  const loop = noise();
  for (let i = 2 * sr; i < n; i++) loop[i] = loop[i - 2 * sr];
  cases.loop2s = loop;
  // A click every 1/2.6 s over quiet noise: a regular retrigger.
  const clicks = noise();
  for (let i = 0; i < n; i++) clicks[i] *= 0.05;
  for (let t = 1; t < seconds - 1; t += 1 / 2.6) for (let j = 0; j < 0.04 * sr; j++) clicks[Math.round(t * sr) + j] += (rnd() * 2 - 1) * 0.5 * Math.exp(-j / (0.01 * sr));
  cases.clicks2p6Hz = clicks;
  const res = {};
  for (const [k, x] of Object.entries(cases)) {
    const a = analyzeBus([x], sr, []);
    res[k] = { levelDb: a.levelDb, modTop: a.mod.top.slice(0, 3), periodicCount: a.mod.periodicCount, maxOverMedianDb: a.mod.maxOverMedianDb, repeats: a.repeats.slice(0, 3), onsetTrains: a.onsets.trainCount, firstTrain: a.onsets.trains[0] ?? null };
  }
  const checks = {
    amFound: Math.abs((res.noiseAm30at4Hz.modTop[0]?.hz ?? 0) - 4) < 0.1 && res.noiseAm30at4Hz.modTop[0].overMedianDb >= PERIODIC_DB,
    amDepthNear30pct: Math.abs((res.noiseAm30at4Hz.modTop[0]?.depth ?? 0) - 0.3) < 0.05,
    plainNoiseNoPeak: res.plainNoise.periodicCount === 0,
    loopSeen: Math.abs((res.loop2s.repeats[0]?.lagS ?? 0) - 2) < 0.02 && res.loop2s.repeats[0].r > 0.8,
    plainNoiseNoRepeat: (res.plainNoise.repeats[0]?.r ?? 0) < 0.2,
    clickTrainSeen: res.clicks2p6Hz.onsetTrains > 0 && Math.abs(res.clicks2p6Hz.firstTrain.intervalS - 1 / 2.6) < 0.02,
  };
  const out = { cases: res, checks, ok: Object.values(checks).every(Boolean) };
  if (typeof flags.out === 'string') {
    mkdirSync(flags.out, { recursive: true });
    writeFileSync(join(flags.out, 'selftest.json'), JSON.stringify(out, null, 2));
  }
  return out;
}

/* ───────────── Compare and plot ───────────── */

/** At most `max` points of a modulation spectrum on a log axis; each point is its group's loudest bin, so peaks survive. */
function spectrumPoints(spec, max = 120, lo = 0.2, hi = 30) {
  const pts = [];
  const edges = Array.from({ length: max + 1 }, (_, i) => lo * Math.pow(hi / lo, i / max));
  for (let g = 0; g < max; g++) {
    let best = -Infinity;
    let bestHz = 0;
    for (let k = Math.ceil(edges[g] / spec.binHz); k * spec.binHz < edges[g + 1] && k < spec.p.length; k++) {
      const v = db(spec.p[k]);
      if (v > best) {
        best = v;
        bestHz = k * spec.binHz;
      }
    }
    if (best > -Infinity) pts.push({ hz: +bestHz.toFixed(3), db: +best.toFixed(2) });
  }
  return pts;
}

function envelopePoints(env, fromS, seconds, max = 200) {
  const rate = 1 / HOP_S;
  const a = Math.round(fromS * rate);
  const per = Math.max(1, Math.round((seconds * rate) / max));
  const pts = [];
  for (let i = a; i + per <= Math.min(env.length, a + seconds * rate); i += per) {
    let s = 0;
    for (let j = i; j < i + per; j++) s += env[j] * env[j];
    pts.push({ t: +((i - a) / rate).toFixed(2), db: +(10 * Math.log10(Math.max(s / per, 1e-14))).toFixed(2) });
  }
  return pts;
}

function svgPlot({ title, series, xLog, xLabel, yLabel, w = 900, h = 300 }) {
  const all = series.flatMap((s) => s.pts);
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.floor(Math.min(...ys) / 5) * 5, y1 = Math.ceil(Math.max(...ys) / 5) * 5;
  const L = 60, R = 20, T = 30, B = 40;
  const fx = (x) => L + ((xLog ? Math.log(x / x0) / Math.log(x1 / x0) : (x - x0) / (x1 - x0)) * (w - L - R));
  const fy = (y) => T + (1 - (y - y0) / (y1 - y0)) * (h - T - B);
  let g = '';
  const ticks = xLog ? [0.2, 0.5, 1, 2, 4, 6.7, 10, 20, 30].filter((t) => t >= x0 && t <= x1) : Array.from({ length: 11 }, (_, i) => x0 + ((x1 - x0) * i) / 10);
  for (const t of ticks) g += `<line x1="${fx(t)}" x2="${fx(t)}" y1="${T}" y2="${h - B}" stroke="#ddd"/><text x="${fx(t)}" y="${h - B + 15}" font-size="11" text-anchor="middle">${+t.toFixed(1)}</text>`;
  for (let y = y0; y <= y1; y += Math.max(5, Math.round((y1 - y0) / 6 / 5) * 5)) g += `<line x1="${L}" x2="${w - R}" y1="${fy(y)}" y2="${fy(y)}" stroke="#eee"/><text x="${L - 6}" y="${fy(y) + 4}" font-size="11" text-anchor="end">${y}</text>`;
  for (const s of series) g += `<polyline fill="none" stroke="${s.color}" stroke-width="${s.width ?? 1.4}" points="${s.pts.map((p) => `${fx(p.x).toFixed(1)},${fy(p.y).toFixed(1)}`).join(' ')}"/>`;
  const legend = series.map((s, i) => `<rect x="${L + 10 + i * 170}" y="${T + 6}" width="14" height="4" fill="${s.color}"/><text x="${L + 28 + i * 170}" y="${T + 11}" font-size="12">${s.label}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Helvetica,Arial,sans-serif"><rect width="${w}" height="${h}" fill="#fff"/><text x="${L}" y="18" font-size="14" font-weight="bold">${title}</text>${g}<rect x="${L}" y="${T}" width="${w - L - R}" height="${h - T - B}" fill="none" stroke="#888"/>${legend}<text x="${(w + L) / 2}" y="${h - 6}" font-size="12" text-anchor="middle">${xLabel}</text><text x="14" y="${(h + T) / 2}" font-size="12" transform="rotate(-90 14 ${(h + T) / 2})" text-anchor="middle">${yLabel}</text></svg>`;
}

async function compare(flags) {
  const bus = flags.bus ?? 'ambience';
  const out = resolve(flags.out ?? join(ROOT, 'shots', 'audio-capture'));
  mkdirSync(out, { recursive: true });
  const before = busDetail(resolve(flags.before), bus);
  const after = busDetail(resolve(flags.after), bus);
  const from = Number(flags.from ?? 20);
  const slice = Number(flags.slice ?? 10);
  const label = flags.label ?? bus;
  const at = list(flags.at).map(Number);
  const json = {
    bus: label,
    note: 'Modulation spectra are max-pooled into log-spaced groups (each point is its group\'s loudest bin, dB re mean envelope squared). Envelope points are 50 ms power means of the 10 ms RMS envelope (dBFS).',
    before: { levelDb: before.levelDb, at: modAt(before._spec, at), peaks: before.mod.top.slice(0, 5), repeats: before.repeats.slice(0, 3), spectrum: spectrumPoints(before._spec), envelope: envelopePoints(before._env, from, slice) },
    after: { levelDb: after.levelDb, at: modAt(after._spec, at), peaks: after.mod.top.slice(0, 5), repeats: after.repeats.slice(0, 3), spectrum: spectrumPoints(after._spec), envelope: envelopePoints(after._env, from, slice) },
  };
  writeFileSync(join(out, flags.json ?? 'before-after.json'), JSON.stringify(json, null, 2));
  // Plots: an 8 s stretch of the envelope (50 ms power mean, so a wobble of a few Hz shows), and the
  // full-resolution modulation spectrum.
  const envSeries = (d, color, lab) => {
    const e = d._env.subarray(from * 100, (from + 8) * 100);
    const pts = [];
    for (let i = 2; i < e.length - 2; i++) {
      let p = 0;
      for (let j = i - 2; j <= i + 2; j++) p += e[j] * e[j];
      pts.push({ x: i / 100, y: 10 * Math.log10(Math.max(p / 5, 1e-14)) });
    }
    return { label: lab, color, pts };
  };
  const specSeries = (d, color, lab) => {
    const pts = [];
    for (let k = Math.ceil(0.2 / d._spec.binHz); k * d._spec.binHz <= 30; k++) pts.push({ x: k * d._spec.binHz, y: db(d._spec.p[k]) });
    return { label: lab, color, pts, width: 1.1 };
  };
  const envTitle = (w) => `${label}, ${w}: loudness envelope (50 ms), ${from}-${from + 8} s`;
  const svg0 = svgPlot({ title: envTitle('before'), series: [envSeries(before, '#c0392b', `before, ${before.levelDb.toFixed(1)} dB overall`)], xLog: false, xLabel: 'seconds', yLabel: 'dBFS', h: 220 });
  const svg1 = svgPlot({ title: envTitle('after'), series: [envSeries(after, '#2471a3', `after, ${after.levelDb.toFixed(1)} dB overall`)], xLog: false, xLabel: 'seconds', yLabel: 'dBFS', h: 220 });
  const svg2 = svgPlot({ title: `${label}: modulation spectrum of the envelope (dB re mean²)`, series: [specSeries(before, '#c0392b', 'before'), specSeries(after, '#2471a3', 'after')], xLog: true, xLabel: 'modulation frequency (Hz)', yLabel: 'dB' });
  const html = `<!doctype html><body style="margin:0;background:#fff">${svg0}<br>${svg1}<br>${svg2}</body>`;
  const png = resolve(flags.png ?? join(ROOT, 'shots', `audio-${label}-before-after.png`));
  await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 760 } });
    await page.setContent(html);
    await page.screenshot({ path: png });
    if (out !== dirname(png)) await page.screenshot({ path: join(out, `${label}-before-after.png`) });
  });
  return { png, atBefore: json.before.at, atAfter: json.after.at, before: json.before.peaks, after: json.after.peaks, levelBefore: before.levelDb, levelAfter: after.levelDb, repeatsBefore: json.before.repeats, repeatsAfter: json.after.repeats };
}

/* ───────────── Main ───────────── */

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const cmd = flags._[0];
  let res;
  if (cmd === 'capture') res = await capture(flags);
  else if (cmd === 'offline') res = await offline(flags);
  else if (cmd === 'analyze') res = analyzeDir(resolve(flags._[1]));
  else if (cmd === 'selftest') res = selftest(flags);
  else if (cmd === 'compare') res = await compare(flags);
  else throw new Error('usage: audio-capture.mjs capture|offline|analyze|selftest|compare (see the header)');
  console.log(JSON.stringify(res, (k, v) => (k === 'bands' && flags.brief ? undefined : v), 2));
  return res?.ok === false ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`audio-capture: FAILED. ${err.stack ?? err.message}`);
    process.exit(1);
  },
);
