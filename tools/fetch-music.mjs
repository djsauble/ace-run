#!/usr/bin/env node
/**
 * The soundtrack: fetch, check, trim, measure, and encode the tracks in assets/manifests/music.json.
 *
 *   npm run music                     check every license page, fetch and encode what is missing,
 *                                     then measure the files and write the playlist and credits
 *   npm run music -- --force          fetch and encode every track again
 *   npm run music -- --only <id>      fetch and encode just this track (the playlist still lists all)
 *   npm run music -- --offline        no network: re-measure the files on disk and rewrite the playlist
 *                                     and credits from the last license record (public/assets/music/tracks.json)
 *   npm run music -- --measure <file...>   print the measurements of any audio file and exit
 *
 * Writes public/assets/music/<id>.m4a, public/assets/music/tracks.json (what was checked and measured),
 * src/audio/playlist.ts (what the game plays, with a gain per track), and public/assets/credits/music.md.
 *
 * ── How to swap a track ──
 * 1. Find a CC0 track. Its own page must state CC0 (an OpenGameArt page lists "CC0" under License(s);
 *    any other page must link the CC0 1.0 deed, creativecommons.org/publicdomain/zero/1.0). Nothing
 *    that needs attribution or forbids commercial use. Read the page's Copyright/Attribution Notice
 *    too: the tool refuses one that adds terms. If the uploader is not plainly the artist, confirm
 *    the artist's own release is CC0 and say where in the entry's "note".
 * 2. Edit assets/manifests/music.json: replace the entry's id, title, artist, page, file (the audio
 *    URL, listed on that page), why, and (optional) note, which goes into the credits.
 *    "scene" is "menu" for the theme (exactly one) or "round".
 * 3. Run `npm run music`. It refuses a track whose page does not state CC0, or whose audio clips,
 *    goes silent inside, swings in loudness, or starts hard; the reason is printed. Then delete the old
 *    public/assets/music/<old id>.m4a, run the game, and commit the manifest, the new .m4a,
 *    tracks.json, playlist.ts, and the credits together.
 * Nobody on the build can listen, so every check is a measurement: loudness (ITU-R BS.1770 K-weighted
 * LUFS), short-term loudness range, sample peak and clipped runs, silences, an onset-based tempo, and
 * spectral centroid. The playlist stores a gain per track so every track plays at TARGET_LUFS.
 *
 * Needs macOS (afconvert) to decode and to encode AAC. Requests carry a generic User-Agent and no
 * personal details. Temp files live in a folder made by mkdtemp and only that folder is removed.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'assets', 'manifests', 'music.json');
const OUT_DIR = join(ROOT, 'public', 'assets', 'music');
const RECORD = join(OUT_DIR, 'tracks.json');
const PLAYLIST = join(ROOT, 'src', 'audio', 'playlist.ts');
const CREDITS = join(ROOT, 'public', 'assets', 'credits', 'music.md');
const HEADERS = { 'User-Agent': 'AceRun-music-fetch/1.0', Accept: '*/*' };
const CC0_DEED = 'creativecommons.org/publicdomain/zero/1.0';

/** Every track is brought to this integrated loudness by its playlist gain. */
const TARGET_LUFS = -20;
const BITRATE = 128000;
/** The encoder gets at most this peak, so AAC overshoot never clips a decoder that clamps. */
const ENCODE_PEAK_DB = -1;
/** Dead air is anything under this (dBFS on a 10 ms RMS envelope). */
const SILENCE_DB = -60;
/** A lead-in this far under the music's median level (dB) is inaudible under the ambience. */
const QUIET_UNDER_DB = 24;
const KEEP_LEAD_S = 0.05;
const KEEP_TAIL_S = 0.3;
/** Seconds the player takes to crossfade between tracks; outS leaves at least this much. */
const CROSSFADE_S = 4;

/** What makes a track unfit to sit under play. */
const LIMITS = {
  clipRuns: 0,
  gapS: 1.5,
  lra: 10,
  riseLu: 10,
  hardStartDb: 3,
};

/* ───────────── Args ───────────── */

function parseArgs(argv) {
  const o = { force: false, offline: false, only: null, measure: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') o.force = true;
    else if (a === '--offline') o.offline = true;
    else if (a === '--only') o.only = argv[++i];
    else if (a === '--measure') {
      o.measure = argv.slice(i + 1);
      break;
    } else throw new Error(`Unknown argument: ${a}`);
  }
  if (o.only === undefined) throw new Error('--only needs a track id');
  if (o.measure && o.measure.length === 0) throw new Error('--measure needs at least one file');
  return o;
}

/* ───────────── Manifest ───────────── */

function loadManifest() {
  const json = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  if (!Array.isArray(json.tracks) || json.tracks.length === 0) throw new Error('music.json: "tracks" must be a non-empty array');
  const ids = new Set();
  for (const [i, t] of json.tracks.entries()) {
    const where = `music.json tracks[${i}]`;
    for (const k of ['id', 'scene', 'title', 'artist', 'page', 'file']) {
      if (typeof t[k] !== 'string' || t[k] === '') throw new Error(`${where}: needs "${k}"`);
    }
    if (!/^[a-z0-9-]+$/.test(t.id)) throw new Error(`${where}: "id" is lowercase letters, digits, and dashes`);
    if (ids.has(t.id)) throw new Error(`${where}: duplicate id ${t.id}`);
    ids.add(t.id);
    if (t.scene !== 'menu' && t.scene !== 'round') throw new Error(`${where}: "scene" is "menu" or "round"`);
    if (t.note !== undefined && typeof t.note !== 'string') throw new Error(`${where}: "note" is a string`);
  }
  const menus = json.tracks.filter((t) => t.scene === 'menu').length;
  if (menus !== 1) throw new Error(`music.json: exactly one "menu" track, found ${menus}`);
  if (!json.tracks.some((t) => t.scene === 'round')) throw new Error('music.json: at least one "round" track');
  return json.tracks;
}

/* ───────────── Network ───────────── */

async function withRetry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

async function fetchText(url) {
  return withRetry(async () => {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.text();
  });
}

async function download(url, dest) {
  return withRetry(async () => {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024) throw new Error(`${url} is only ${buf.length} bytes`);
    writeFileSync(dest, buf);
    return buf.length;
  });
}

const unescape = (s) => s.replace(/<[^>]*>/g, ' ').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * A Copyright/Attribution Notice can add terms the License(s) field does not show, e.g. "you must
 * credit me" beside a CC0 badge. Such a track is refused; a courtesy ("appreciated but not
 * required", "made by ...") is recorded and passes.
 */
function noticeDemands(notice) {
  return /\b(must|required?|requires|mandatory|have to|need to|only if|non-?commercial)\b/i.test(notice) &&
    !/\b(not required|not necessary|not needed|no need|optional|appreciated)\b/i.test(notice);
}

/**
 * Reads the license off the track's own page. OpenGameArt lists licenses by name; anything else
 * must link the CC0 deed. Returns the wording as found and the page's notice, or throws.
 */
async function checkLicense(track) {
  const html = await fetchText(track.page);
  const fileName = decodeURIComponent(basename(new URL(track.file).pathname));
  const listsFile = html.includes(track.file) || html.includes(encodeURI(fileName)) || html.includes(fileName);
  if (!listsFile) throw new Error(`the page does not list ${track.file}`);
  if (new URL(track.page).hostname.endsWith('opengameart.org')) {
    const block = (html.match(/field-name-field-art-licenses[\s\S]*?field-name-(?:collect|favorites)/) ?? [])[0] ?? '';
    const names = [...block.matchAll(/class='license-name'>([\s\S]*?)<\/div>/g)].map((m) => unescape(m[1]));
    if (!names.includes('CC0') || !block.includes(CC0_DEED)) {
      throw new Error(`the page's License(s) field reads "${names.join(', ') || 'nothing'}", not CC0`);
    }
    const notice = unescape((html.match(/field-name-field-copyright-notice[\s\S]*?field-items">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/) ?? [])[1] ?? '');
    if (notice && noticeDemands(notice)) throw new Error(`the page's Copyright/Attribution Notice adds terms: "${notice}"`);
    const others = names.filter((n) => n !== 'CC0');
    return { license: `License(s): ${names.join(', ')} (CC0 links ${CC0_DEED})${others.length ? '; used under CC0' : ''}`, notice };
  }
  if (!html.includes(CC0_DEED)) throw new Error(`the page does not link the CC0 deed (${CC0_DEED})`);
  return { license: `The page links the CC0 1.0 deed (${CC0_DEED})`, notice: '' };
}

/* ───────────── Audio I/O ───────────── */

async function decode(path, work) {
  const wav = join(work, `${randomBytes(6).toString('hex')}.wav`);
  await run('afconvert', ['-f', 'WAVE', '-d', 'LEF32', path, wav]);
  try {
    return readWav(readFileSync(wav));
  } finally {
    rmSync(wav, { force: true });
  }
}

function readWav(buf) {
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(body + 2), sr: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!fmt || fmt.bits !== 32) throw new Error('expected a 32-bit float WAV from afconvert');
      const frames = Math.floor(Math.min(size, buf.length - body) / (4 * fmt.channels));
      const all = new Float32Array(buf.buffer.slice(buf.byteOffset + body, buf.byteOffset + body + frames * 4 * fmt.channels));
      const channels = Array.from({ length: Math.min(2, fmt.channels) }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) for (let c = 0; c < channels.length; c++) channels[c][i] = all[i * fmt.channels + c];
      // Mono plays as two equal channels, so the loudness sum matches a stereo file.
      if (channels.length === 1) channels.push(channels[0].slice());
      return { sr: fmt.sr, channels };
    }
    off = body + size + (size & 1);
  }
  throw new Error('no data chunk in the decoded WAV');
}

function writeWav(path, sr, channels) {
  const n = channels[0].length;
  const ch = channels.length;
  const buf = Buffer.alloc(44 + n * ch * 4);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * ch * 4, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * ch * 4, 28);
  buf.writeUInt16LE(ch * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * ch * 4, 40);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 4) buf.writeFloatLE(channels[c][i], o);
  writeFileSync(path, buf);
}

/* ───────────── Measuring ───────────── */

const toDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

function biquad(x, b0, b1, b2, a1, a2) {
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** ITU-R BS.1770-4 K-weighting at any sample rate (the derivation libebur128 uses). */
function kWeight(x, sr) {
  let K = Math.tan((Math.PI * 1681.974450955533) / sr);
  const Vh = 10 ** (3.999843853973347 / 20);
  const Vb = Vh ** 0.4996667741545416;
  let Q = 0.7071752369554196;
  let a0 = 1 + K / Q + K * K;
  const shelf = biquad(x, (Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  K = Math.tan((Math.PI * 38.13547087602444) / sr);
  Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  return biquad(shelf, 1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
}

/** Channel-summed mean square of the K-weighted signal per window. */
function windowPowers(kw, sr, winS, hopS) {
  const w = Math.round(winS * sr);
  const h = Math.round(hopS * sr);
  const n = kw[0].length;
  const pre = kw.map((ch) => {
    const p = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) p[i + 1] = p[i] + ch[i] * ch[i];
    return p;
  });
  const out = [];
  for (let s = 0; s + w <= n; s += h) {
    let z = 0;
    for (const p of pre) z += (p[s + w] - p[s]) / w;
    out.push(z);
  }
  return out;
}

const lufsOf = (z) => -0.691 + 10 * Math.log10(Math.max(z, 1e-20));

function gatedLoudness(blocks) {
  const abs = blocks.filter((z) => lufsOf(z) > -70);
  if (abs.length === 0) return -Infinity;
  const rel = lufsOf(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const kept = abs.filter((z) => lufsOf(z) > rel);
  return lufsOf(kept.reduce((a, b) => a + b, 0) / kept.length);
}

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))];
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

/** Spectral centroid, and an onset envelope (positive log-spectral flux under 8 kHz) at 100 frames/s. */
function spectral(mono, sr) {
  const N = 2048;
  const hop = Math.round(sr / 100);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const bins = N / 2;
  const top = Math.min(bins, Math.round((8000 * N) / sr));
  let prev = new Float64Array(bins);
  let cur = new Float64Array(bins);
  const flux = [];
  let num = 0;
  let den = 0;
  for (let s = 0; s + N <= mono.length; s += hop) {
    for (let i = 0; i < N; i++) {
      re[i] = mono[s + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    let f = 0;
    for (let k = 1; k < bins; k++) {
      const m = Math.hypot(re[k], im[k]);
      num += m * ((k * sr) / N);
      den += m;
      cur[k] = Math.log1p(100 * m);
      if (k < top && cur[k] > prev[k]) f += cur[k] - prev[k];
    }
    flux.push(f);
    [prev, cur] = [cur, prev];
  }
  return { centroidHz: den > 0 ? num / den : 0, flux, fps: sr / hop };
}

/** Tempo from the onset envelope's autocorrelation, weighted toward 120 BPM, where most listeners tap. */
function tempo(flux, fps) {
  const n = flux.length;
  const w = Math.round(fps);
  const e = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += flux[i];
    if (i >= w) acc -= flux[i - w];
    e[i] = Math.max(0, flux[i] - acc / Math.min(i + 1, w));
  }
  let best = 0;
  let bestScore = -Infinity;
  let sum = 0;
  let count = 0;
  for (let bpm = 50; bpm <= 200; bpm += 0.5) {
    const lag = (60 / bpm) * fps;
    const l0 = Math.floor(lag);
    const fr = lag - l0;
    let s = 0;
    for (let i = 0; i + l0 + 1 < n; i++) s += e[i] * (e[i + l0] * (1 - fr) + e[i + l0 + 1] * fr);
    const score = s * Math.exp(-0.5 * Math.log2(bpm / 120) ** 2);
    sum += score;
    count++;
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  const mean = sum / count;
  return { bpm: best, confidence: mean > 0 ? bestScore / mean : 0 };
}

/** RMS envelope in dB, loudest channel, `blockS` per value. */
function envelope(channels, sr, blockS) {
  const b = Math.max(1, Math.round(sr * blockS));
  const n = channels[0].length;
  const env = new Float64Array(Math.ceil(n / b));
  for (let k = 0; k < env.length; k++) {
    let m = 0;
    const s = k * b;
    const e = Math.min(n, s + b);
    for (const ch of channels) {
      let ss = 0;
      for (let i = s; i < e; i++) ss += ch[i] * ch[i];
      m = Math.max(m, ss / Math.max(1, e - s));
    }
    env[k] = 10 * Math.log10(m + 1e-20);
  }
  return env;
}

function measure(channels, sr) {
  const n = channels[0].length;
  let peak = 0;
  let clipRuns = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (const ch of channels) a = Math.max(a, Math.abs(ch[i]));
    if (a > peak) peak = a;
    // Three samples in a row at the rail is a flattened waveform, not a peak that touched full scale.
    if (a >= 0.999) {
      if (++run === 3) clipRuns++;
    } else run = 0;
  }
  const kw = channels.map((c) => kWeight(c, sr));
  const lufs = gatedLoudness(windowPowers(kw, sr, 0.4, 0.1));
  const short = windowPowers(kw, sr, 3, 1).map(lufsOf);
  const gated = short.filter((v) => v > -70 && v > lufs - 20).sort((a, b) => a - b);
  const lra = gated.length ? percentile(gated, 95) - percentile(gated, 10) : 0;
  // Swells after the opening: the biggest rise in short-term loudness over 3 s. Intros may build.
  let riseLu = 0;
  for (let i = 9; i < short.length; i++) riseLu = Math.max(riseLu, short[i] - short[i - 3]);
  let lastLoudS = 0;
  for (let i = 0; i < short.length; i++) if (short[i] > lufs - 10) lastLoudS = i + 3;

  const mono = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) mono[i] += ch[i] / channels.length;
  const sp = spectral(mono, sr);
  const t = tempo(sp.flux, sp.fps);

  const env10 = envelope(channels, sr, 0.01);
  let first = env10.findIndex((v) => v > -50);
  if (first < 0) first = env10.length;
  let last = env10.length - 1;
  while (last >= 0 && env10[last] <= -50) last--;
  let gap = 0;
  let quiet = 0;
  for (let i = first; i <= last; i++) {
    if (env10[i] <= -50) gap = Math.max(gap, ++quiet);
    else quiet = 0;
  }

  // A hard start: the opening half second hits harder than the music's usual peaks.
  const env100 = envelope(channels, sr, 0.1);
  const { median, p95 } = levels(env100);
  const open = env100.slice(Math.floor(first / 10), Math.floor(first / 10) + 5);
  const openingDb = open.length ? Math.max(...open) : -Infinity;
  // A jarring start: a second of near silence, then the full band at once, in the first 8 s.
  // Gaps between plucked notes are shorter than that and do not count.
  let jump = false;
  let hush = 0;
  for (let i = 0; i < Math.min(env100.length, 80); i++) {
    if (env100[i] < median - QUIET_UNDER_DB) hush++;
    else {
      if (hush >= 10 && env100[i] > median - 6) jump = true;
      hush = 0;
    }
  }

  return {
    durationS: n / sr,
    sampleRate: sr,
    peakDb: toDb(peak),
    clipRuns,
    lufs,
    lra,
    riseLu,
    lastLoudS: Math.min(lastLoudS, n / sr),
    centroidHz: sp.centroidHz,
    bpm: t.bpm,
    bpmConfidence: t.confidence,
    leadSilenceS: first * 0.01,
    tailSilenceS: (env10.length - 1 - last) * 0.01,
    longestGapS: gap * 0.01,
    openingOverPeaksDb: openingDb - p95,
    jarringStart: jump,
  };
}

/** Reasons a track would startle or grate, by measurement. Empty means fit. */
function faults(m) {
  const out = [];
  if (m.clipRuns > LIMITS.clipRuns) out.push(`clipping: ${m.clipRuns} runs of 3+ samples at full scale`);
  if (m.longestGapS > LIMITS.gapS) out.push(`a ${m.longestGapS.toFixed(1)} s silence inside`);
  if (m.lra > LIMITS.lra) out.push(`loudness range ${m.lra.toFixed(1)} LU`);
  if (m.riseLu > LIMITS.riseLu) out.push(`a ${m.riseLu.toFixed(1)} LU swell within 3 s`);
  if (m.openingOverPeaksDb > LIMITS.hardStartDb) out.push(`a hard start, ${m.openingOverPeaksDb.toFixed(1)} dB over its usual peaks`);
  if (m.jarringStart) out.push('a jarring start: near silence, then the full band at once');
  return out;
}

/** Median and 95th percentile of a 100 ms envelope, ignoring digital silence. */
function levels(env100) {
  const body = Array.from(env100).filter((v) => v > -70).sort((a, b) => a - b);
  return { median: body.length ? percentile(body, 50) : -Infinity, p95: body.length ? percentile(body, 95) : -Infinity };
}

/**
 * Cut dead air off both ends, with short fades where a cut lands in sound. A lead-in far under the
 * music's median level counts as dead air too: under the course ambience it is silence, and leaving
 * it would make the band's entry the start.
 */
function trim(channels, sr) {
  const env = envelope(channels, sr, 0.01);
  const { median } = levels(envelope(channels, sr, 0.1));
  const leadFloor = Math.max(SILENCE_DB, median - QUIET_UNDER_DB);
  let first = env.findIndex((v) => v > leadFloor);
  if (first < 0) throw new Error('the file is silent');
  let last = env.length - 1;
  while (env[last] <= SILENCE_DB) last--;
  const n = channels[0].length;
  const start = Math.max(0, Math.round((first * 0.01 - KEEP_LEAD_S) * sr));
  const end = Math.min(n, Math.round(((last + 1) * 0.01 + KEEP_TAIL_S) * sr));
  const out = channels.map((ch) => ch.slice(start, end));
  const fin = Math.min(out[0].length, Math.round(0.005 * sr));
  const fout = Math.min(out[0].length, Math.round(0.05 * sr));
  for (const ch of out) {
    for (let i = 0; i < fin; i++) ch[i] *= i / fin;
    for (let i = 0; i < fout; i++) ch[ch.length - 1 - i] *= i / fout;
  }
  return { channels: out, cutStartS: start / sr, cutEndS: (n - end) / sr };
}

/* ───────────── Output ───────────── */

function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function moveAtomic(src, path) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, readFileSync(src));
  renameSync(tmp, path);
}

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** Where the player starts the crossfade: after the last loud stretch, never later than the fade needs. */
function crossfadeAt(m) {
  const latest = m.durationS - CROSSFADE_S;
  return round(Math.max(Math.min(m.lastLoudS - 1, latest), Math.min(latest, m.durationS - 12), 0), 2);
}

function playlistSource(records) {
  const str = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const rows = records.map((r) => {
    const fields = [
      `id: ${str(r.id)}`,
      `scene: ${str(r.scene)}`,
      `file: ${str(`assets/music/${r.id}.m4a`)}`,
      `title: ${str(r.title)}`,
      `artist: ${str(r.artist)}`,
      `gain: ${round(r.gain, 4)}`,
      `durationS: ${round(r.final.durationS, 2)}`,
      `outS: ${r.outS}`,
    ];
    return `  { ${fields.join(', ')} },`;
  });
  return `/**
 * The soundtrack, written by tools/fetch-music.mjs from assets/manifests/music.json. Do not edit by
 * hand: change the manifest and run \`npm run music\`. Every track is CC0; see
 * public/assets/credits/music.md. \`gain\` brings each track to ${TARGET_LUFS} LUFS; \`outS\` is where
 * the crossfade to the next track begins.
 */
import type { MusicScene } from '../core/types';

export interface MusicTrack {
  id: string;
  scene: MusicScene;
  /** Path inside public/. */
  file: string;
  title: string;
  artist: string;
  /** Linear gain to the common loudness. */
  gain: number;
  durationS: number;
  outS: number;
}

export const MUSIC_TRACKS: readonly MusicTrack[] = [
${rows.join('\n')}
];
`;
}

function creditsSource(records) {
  const lines = [
    '# Music credits',
    '',
    'Every track below is dedicated to the public domain under CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/).',
    'No attribution is required; we credit the artists anyway. The license was read off each track\'s own page on the date shown.',
    'Written by tools/fetch-music.mjs from assets/manifests/music.json.',
    '',
    '| Track | Artist | Plays in | Source | License as found | Checked | File |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of records) {
    const scene = r.scene === 'menu' ? 'Menus' : 'Rounds';
    lines.push(`| ${r.title} | ${r.artist} | ${scene} | ${r.page} | ${r.license} | ${r.checkedOn} | \`assets/music/${r.id}.m4a\` |`);
  }
  const notes = records.filter((r) => r.notice || r.note);
  if (notes.length) {
    lines.push('', '## Notes', '');
    for (const r of notes) {
      const parts = [];
      if (r.notice) parts.push(`The page's Copyright/Attribution Notice reads: "${r.notice}"`);
      if (r.note) parts.push(r.note);
      lines.push(`- ${r.title}: ${parts.join(' ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

function describe(m) {
  const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
  return `${f(m.durationS)} s, ${f(m.lufs)} LUFS, LRA ${f(m.lra)} LU, peak ${f(m.peakDb, 2)} dBFS, ` +
    `clip runs ${m.clipRuns}, ${f(m.bpm)} BPM (x${f(m.bpmConfidence, 1)}), centroid ${f(m.centroidHz, 0)} Hz, ` +
    `lead ${f(m.leadSilenceS, 2)} s, tail ${f(m.tailSilenceS, 2)} s, gap ${f(m.longestGapS, 2)} s, ` +
    `opening ${f(m.openingOverPeaksDb)} dB vs peaks, swell ${f(m.riseLu)} LU`;
}

/* ───────────── Main ───────────── */

async function encodeTrack(track, work) {
  const raw = join(work, `${track.id}-src${extname(track.file)}`);
  const bytes = await download(track.file, raw);
  const src = await decode(raw, work);
  const cut = trim(src.channels, src.sr);
  const source = measure(cut.channels, src.sr);
  const bad = faults(source);
  if (bad.length) throw new Error(`unfit: ${bad.join('; ')}`);
  let peak = 0;
  for (const ch of cut.channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  const pre = Math.min(1, 10 ** (ENCODE_PEAK_DB / 20) / Math.max(peak, 1e-9));
  if (pre < 1) for (const ch of cut.channels) for (let i = 0; i < ch.length; i++) ch[i] *= pre;
  const wav = join(work, `${track.id}.wav`);
  writeWav(wav, src.sr, cut.channels);
  const m4a = join(work, `${track.id}.m4a`);
  await run('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', String(BITRATE), '-s', '2', '-q', '127', wav, m4a]);
  moveAtomic(m4a, join(OUT_DIR, `${track.id}.m4a`));
  return {
    downloadedBytes: bytes,
    source: { ...source, faults: [] },
    trimmed: { startS: round(cut.cutStartS, 2), endS: round(cut.cutEndS, 2) },
    preGainDb: round(toDb(pre), 2),
  };
}

function extname(url) {
  const m = new URL(url).pathname.match(/\.[a-z0-9]+$/i);
  return m ? m[0].toLowerCase() : '.bin';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const work = mkdtempSync(join(tmpdir(), 'ace-run-music-'));
  try {
    if (opts.measure) {
      for (const f of opts.measure) {
        const { sr, channels } = await decode(resolve(f), work);
        const cut = trim(channels, sr);
        const m = measure(cut.channels, sr);
        const bad = faults(m);
        console.log(`${f}\n  as is:   ${describe(measure(channels, sr))}\n  trimmed: ${describe(m)} (cut ${cut.cutStartS.toFixed(2)} s, ${cut.cutEndS.toFixed(2)} s)\n  ${bad.length ? `unfit: ${bad.join('; ')}` : 'fit'}`);
      }
      return;
    }
    const tracks = loadManifest();
    if (opts.only && !tracks.some((t) => t.id === opts.only)) throw new Error(`No track "${opts.only}" in music.json`);
    const previous = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')) : { tracks: [] };
    const prior = new Map(previous.tracks.map((r) => [r.id, r]));
    const records = [];
    const failures = [];
    // The local calendar date, as a person checking the page would write it.
    const today = new Date().toLocaleDateString('en-CA');
    for (const t of tracks) {
      const target = join(OUT_DIR, `${t.id}.m4a`);
      const old = prior.get(t.id);
      const rec = { id: t.id, scene: t.scene, title: t.title, artist: t.artist, page: t.page, file: t.file, why: t.why ?? '', note: t.note ?? '' };
      try {
        if (opts.offline) {
          if (!old || old.page !== t.page || old.file !== t.file) throw new Error('no license record for this page and file; run online once');
          rec.license = old.license;
          rec.notice = old.notice ?? '';
          rec.checkedOn = old.checkedOn;
        } else {
          Object.assign(rec, await checkLicense(t));
          rec.checkedOn = today;
        }
        const wanted = !opts.only || opts.only === t.id;
        const stale = old && (old.page !== t.page || old.file !== t.file);
        if (wanted && (opts.force || stale || !existsSync(target) || statSync(target).size === 0)) {
          if (opts.offline) throw new Error(`public/assets/music/${t.id}.m4a is missing and --offline cannot fetch it`);
          console.log(`fetching ${t.id}: ${t.file}`);
          Object.assign(rec, await encodeTrack(t, work));
        } else if (old?.source) {
          Object.assign(rec, { source: old.source, trimmed: old.trimmed, preGainDb: old.preGainDb, downloadedBytes: old.downloadedBytes });
        }
        if (!existsSync(target)) throw new Error(`public/assets/music/${t.id}.m4a is missing`);
        const fin = await decode(target, work);
        rec.final = measure(fin.channels, fin.sr);
        rec.sizeBytes = statSync(target).size;
        rec.gain = 10 ** ((TARGET_LUFS - rec.final.lufs) / 20);
        rec.outS = crossfadeAt(rec.final);
        records.push(rec);
        console.log(`${t.id} (${t.scene}): ${describe(rec.final)}\n  gain ${toDb(rec.gain).toFixed(1)} dB, crossfade at ${rec.outS} s, ${(rec.sizeBytes / 1048576).toFixed(2)} MB`);
      } catch (err) {
        failures.push(`${t.id}: ${err.message}`);
      }
    }
    if (failures.length) {
      for (const f of failures) console.error(`  failed: ${f}`);
      console.error('fetch-music: nothing written; fix the manifest or the network and run again.');
      process.exitCode = 1;
      return;
    }
    const total = records.reduce((a, r) => a + r.sizeBytes, 0);
    writeAtomic(RECORD, JSON.stringify({ targetLufs: TARGET_LUFS, bitrate: BITRATE, tracks: records }, null, 2) + '\n');
    writeAtomic(PLAYLIST, playlistSource(records));
    writeAtomic(CREDITS, creditsSource(records));
    console.log(`fetch-music: ${records.length} tracks, ${(total / 1048576).toFixed(1)} MB. Wrote ${[RECORD, PLAYLIST, CREDITS].map((p) => p.slice(ROOT.length + 1)).join(', ')}.`);
  } finally {
    // Only ever remove the folder mkdtemp made for this run.
    if (work.startsWith(tmpdir() + sep) && basename(work).startsWith('ace-run-music-')) rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`fetch-music: ${err.message}`);
  process.exitCode = 1;
});
