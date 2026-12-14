/**
 * Audio lab: renders every sound offline through the real engine and measures it, since the build
 * cannot listen. Each tile shows a waveform, a spectrogram, and the numbers, with each check
 * marked. `window.__audioLab` holds the results as JSON for tools.
 */
import { createAudioEngine, MAX_VOICES, registerWallSounds, type AudioEngineDebug } from '../../audio';
import { BED_CALL_PEAK, renderBedCall, type BedCall } from '../../audio/ambience';
import { analyzeSound, centroidTrace, levelTrace, spectrogram, type SoundMetrics } from '../../audio/analysis';
import { createRng } from '../../core/rng';
import type { DebugScene, SfxId, SurfaceType, ThemeId } from '../../core/types';

const SR = 48000;
let SEED = 11;

interface Spec {
  dur: [number, number];
  centroid?: [number, number];
  /** Most time (s) any spectral component may stay within 40 dB of the loudest one. */
  ringMax?: number;
}

interface Case {
  label: string;
  /** An SfxId, or a registered id such as `iron`. */
  id: SfxId | 'iron';
  opts?: { intensity?: number; surface?: SurfaceType };
  seconds: number;
  spec: Spec;
}

const C = (label: string, id: Case['id'], spec: Spec, opts?: Case['opts'], seconds = 3): Case => ({ label, id, opts, seconds, spec });

const GROUND_SURFACES: SurfaceType[] = ['fairway', 'green', 'rough', 'deepRough', 'forestFloor', 'dirt', 'sand', 'rock', 'tee', 'path'];

const HARD: SurfaceType[] = ['rock', 'tee', 'path'];

const CASES: Case[] = [
  C('uiMove', 'uiMove', { dur: [0.005, 0.12], centroid: [1500, 6000] }),
  C('uiSelect', 'uiSelect', { dur: [0.03, 0.16], centroid: [1500, 6000] }),
  C('uiBack', 'uiBack', { dur: [0.03, 0.16], centroid: [1000, 5000] }),
  C('meterLock', 'meterLock', { dur: [0.02, 0.16] }),
  C('meterPerfect', 'meterPerfect', { dur: [0.15, 0.8], centroid: [1800, 6000] }),
  C('release 0.9', 'release', { dur: [0.06, 0.35] }, { intensity: 0.9 }),
  C('trunk 0.3', 'trunk', { dur: [0.06, 0.45], centroid: [200, 900] }, { intensity: 0.3 }),
  C('trunk 1.0', 'trunk', { dur: [0.06, 0.45], centroid: [200, 900] }, { intensity: 1 }),
  C('foliage 0.6', 'foliage', { dur: [0.25, 1.0], centroid: [2000, 6000] }, { intensity: 0.6 }),
  C('rock 0.7', 'rock', { dur: [0.04, 0.3], centroid: [1200, 6000] }, { intensity: 0.7 }),
  // Brick and stone: dead, nothing rings. Railings and lamp posts: a short ring, a third of a second.
  C('wall 0.3', 'wall', { dur: [0.01, 0.08], centroid: [600, 4000], ringMax: 0.08 }, { intensity: 0.3 }),
  C('wall 1.0', 'wall', { dur: [0.01, 0.08], centroid: [600, 4000], ringMax: 0.08 }, { intensity: 1 }),
  C('iron 0.3', 'iron', { dur: [0.25, 0.4], centroid: [1200, 5000] }, { intensity: 0.3 }),
  C('iron 1.0', 'iron', { dur: [0.25, 0.4], centroid: [1200, 5000] }, { intensity: 1 }),
  // Soft ground is a thud with a little texture; hard ground adds a bright tick.
  ...GROUND_SURFACES.map((s) => C(`ground ${s}`, 'ground', { dur: [0.04, 0.5], centroid: HARD.includes(s) ? [1500, 8000] : [80, 3000] }, { intensity: 0.7, surface: s })),
  C('skip dirt', 'skip', { dur: [0.15, 0.6] }, { intensity: 0.7, surface: 'dirt' }),
  C('skip rock', 'skip', { dur: [0.15, 0.6] }, { intensity: 0.7, surface: 'rock' }),
  C('splash 0.7', 'splash', { dur: [0.35, 1.1], centroid: [1000, 5000] }, { intensity: 0.7 }),
  C('chains 0.15', 'chains', { dur: [0.6, 1.5], centroid: [2500, 12000] }, { intensity: 0.15 }),
  C('chains 0.5', 'chains', { dur: [0.6, 1.5], centroid: [2500, 12000] }, { intensity: 0.5 }),
  C('chains 1.0', 'chains', { dur: [0.6, 1.5], centroid: [2500, 12000] }, { intensity: 1 }),
  C('cage 0.7', 'cage', { dur: [0.25, 0.9], centroid: [200, 1500] }, { intensity: 0.7 }),
  C('pole 0.7', 'pole', { dur: [0.5, 1.8], centroid: [800, 4500] }, { intensity: 0.7 }),
  C('band 0.7', 'band', { dur: [0.2, 0.8] }, { intensity: 0.7 }),
  C('clap 0.6', 'clap', { dur: [0.5, 2.2] }, { intensity: 0.6 }),
  C('cheer', 'cheer', { dur: [1.5, 3.6] }, { intensity: 1 }, 4.5),
  C('groan', 'groan', { dur: [0.8, 2.2] }, { intensity: 0.7 }),
];

interface Rendered {
  channels: Float32Array[];
  engine: AudioEngineDebug;
}

async function renderWith(
  seconds: number,
  drive: (e: AudioEngineDebug, off: OfflineAudioContext) => void,
  vols: [number, number, number] = [1, 1, 1],
): Promise<Rendered> {
  const off = new OfflineAudioContext(2, Math.ceil(SR * seconds), SR);
  const engine = createAudioEngine({ context: off, seed: SEED, limiter: false });
  engine.setVolumes(...vols);
  engine.unlock();
  drive(engine, off);
  const buf = await off.startRendering();
  // Let queued `ended` events land, then sweep.
  await new Promise((r) => window.setTimeout(r, 0));
  engine.update(0);
  return { channels: [buf.getChannelData(0), buf.getChannelData(1)], engine };
}

/** Run `fn` at render time `t` (rounded to a render quantum). */
function at(off: OfflineAudioContext, t: number, fn: () => void): void {
  off
    .suspend(t)
    .then(() => {
      fn();
      return off.resume();
    })
    .catch((err) => console.error(`audio-lab: suspend at ${t.toFixed(3)} s failed`, err));
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

interface Result {
  label: string;
  m: SoundMetrics;
  checks: Check[];
  channels: Float32Array[];
  finalNodes: number;
}

/**
 * The longest any spectral component lasts: per 1024-point frame (5.3 ms hop), the time from the
 * first frame within 40 dB of the loudest bin to the last frame any bin is still that loud. The
 * window adds up to 21 ms, so this errs long.
 */
function longestRing(channels: Float32Array[]): number {
  const sp = spectrogram(channels, SR, 1024, 256);
  let top = -Infinity;
  for (const v of sp.db) top = Math.max(top, v);
  const thr = top - 40;
  let first = -1;
  let last = -1;
  for (let f = 0; f < sp.frames; f++) {
    for (let k = 1; k < sp.bins; k++) {
      if (sp.db[f * sp.bins + k] > thr) {
        if (first < 0) first = f;
        last = f;
        break;
      }
    }
  }
  return first < 0 ? 0 : (last - first) * sp.hopS;
}

function judge(m: SoundMetrics, spec: Spec, finalNodes: number, ring = 0): Check[] {
  const checks: Check[] = [
    { name: 'peak', ok: m.peakDb <= -1, detail: `${m.peakDb.toFixed(1)} dBFS` },
    { name: 'audible', ok: m.peakDb > -40, detail: `${m.peakDb.toFixed(1)} dBFS` },
    { name: 'finite', ok: m.nonFinite === 0, detail: `${m.nonFinite} bad` },
    { name: 'ends', ok: m.tailDb < -70, detail: `tail ${Number.isFinite(m.tailDb) ? m.tailDb.toFixed(0) : '-inf'} dB` },
    { name: 'duration', ok: m.durationS >= spec.dur[0] && m.durationS <= spec.dur[1], detail: `${m.durationS.toFixed(2)} s in ${spec.dur[0]}..${spec.dur[1]}` },
    { name: 'cleanup', ok: finalNodes === 0, detail: `${finalNodes} nodes left` },
  ];
  if (spec.centroid) {
    checks.push({ name: 'centroid', ok: m.centroidHz >= spec.centroid[0] && m.centroidHz <= spec.centroid[1], detail: `${m.centroidHz.toFixed(0)} Hz in ${spec.centroid[0]}..${spec.centroid[1]}` });
  }
  if (spec.ringMax !== undefined) {
    checks.push({ name: 'ring', ok: ring <= spec.ringMax, detail: `longest component ${(ring * 1000).toFixed(0)} ms (max ${(spec.ringMax * 1000).toFixed(0)})` });
  }
  return checks;
}

/* ───────────────────────────── Drawing ─────────────────────────────── */

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const BAD = '#E4572E';

function heat(x: number): string {
  // Dark to warm to pale: a simple sequential ramp, readable on the dark page.
  const t = Math.max(0, Math.min(1, x));
  const r = Math.round(255 * Math.min(1, t * 1.6));
  const g = Math.round(255 * Math.max(0, Math.min(1, (t - 0.35) * 1.6)));
  const b = Math.round(255 * Math.max(0, (t - 0.75) * 3.5) + 60 * (1 - t) * t);
  return `rgb(${r},${g},${b})`;
}

function drawWave(cv: HTMLCanvasElement, channels: Float32Array[], seconds: number): void {
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const { width: w, height: h } = cv;
  g.fillStyle = '#242322';
  g.fillRect(0, 0, w, h);
  // -1 dBFS lines.
  g.strokeStyle = '#6b2b20';
  const lim = 0.891;
  for (const y of [h / 2 - (lim * h) / 2, h / 2 + (lim * h) / 2]) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  const data = channels[0];
  const n = Math.min(data.length, Math.round(seconds * SR));
  g.fillStyle = PAPER;
  for (let x = 0; x < w; x++) {
    const i0 = Math.floor((x / w) * n);
    const i1 = Math.floor(((x + 1) / w) * n);
    let lo = 0;
    let hi = 0;
    for (let i = i0; i < i1; i++) {
      for (const ch of channels) {
        if (ch[i] < lo) lo = ch[i];
        if (ch[i] > hi) hi = ch[i];
      }
    }
    const y0 = h / 2 - (hi * h) / 2;
    const y1 = h / 2 - (lo * h) / 2;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}

function drawSpec(cv: HTMLCanvasElement, channels: Float32Array[], seconds: number): void {
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const { width: w, height: h } = cv;
  const n = Math.round(seconds * SR);
  const sp = spectrogram(channels.map((c) => c.subarray(0, n)), SR, 1024, 256);
  const img = g.createImageData(w, h);
  const fLo = 50;
  const fHi = 20000;
  for (let x = 0; x < w; x++) {
    const f = Math.min(sp.frames - 1, Math.floor((x / w) * sp.frames));
    for (let y = 0; y < h; y++) {
      const hz = fLo * Math.pow(fHi / fLo, 1 - y / (h - 1));
      const k = Math.min(sp.bins - 1, Math.max(1, Math.round(hz / sp.binHz)));
      const db = sp.db[f * sp.bins + k];
      const t = (db + 100) / 90;
      const c = heat(t).match(/\d+/g) as RegExpMatchArray;
      const o = (y * w + x) * 4;
      img.data[o] = +c[0];
      img.data[o + 1] = +c[1];
      img.data[o + 2] = +c[2];
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // Guide lines at 1 kHz and 10 kHz.
  g.fillStyle = 'rgba(250,249,246,0.5)';
  g.font = '10px ui-monospace, Menlo, monospace';
  for (const hz of [100, 1000, 10000]) {
    const y = (1 - Math.log(hz / fLo) / Math.log(fHi / fLo)) * (h - 1);
    g.fillRect(0, y, 6, 1);
    g.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, 8, y + 3);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text !== undefined) e.textContent = text;
  return e;
}

function tile(label: string, m: SoundMetrics, checks: Check[], channels: Float32Array[], seconds: number, width = 300): HTMLElement {
  const ok = checks.every((c) => c.ok);
  const box = el('div', { background: INK, borderLeft: `5px solid ${ok ? LIME : BAD}`, padding: '6px 8px', width: `${width}px` });
  const head = el('div', { display: 'flex', justifyContent: 'space-between', fontSize: '15px' });
  head.append(el('span', {}, label), el('span', { color: ok ? LIME : BAD }, ok ? 'pass' : 'FAIL'));
  const cw = el('canvas');
  cw.width = width;
  cw.height = 46;
  const cs = el('canvas');
  cs.width = width;
  cs.height = 90;
  drawWave(cw, channels, seconds);
  drawSpec(cs, channels, seconds);
  const nums = el('div', { font: '11px/1.35 ui-monospace, Menlo, monospace', color: PAPER, marginTop: '3px' });
  nums.textContent = `peak ${m.peakDb.toFixed(1)} dB  rms ${m.rmsDb.toFixed(1)} dB\ndur ${m.durationS.toFixed(2)} s  centroid ${m.centroidHz.toFixed(0)} Hz`;
  nums.style.whiteSpace = 'pre';
  const bad = checks.filter((c) => !c.ok);
  box.append(head, cw, cs, nums);
  if (bad.length) box.append(el('div', { font: '11px ui-monospace, Menlo, monospace', color: BAD }, bad.map((c) => `${c.name}: ${c.detail}`).join('  ')));
  return box;
}

/* ─────────────────────────────── Scene ─────────────────────────────── */

const scene: DebugScene = async ({ root, ready, params }) => {
  const only = params.get('only');
  SEED = Number(params.get('seed') ?? 11);
  registerWallSounds();
  const page = el('div', { position: 'absolute', inset: '0', overflow: 'auto', padding: '16px 20px', background: '#1d1c1b', color: PAPER });
  root.replaceChildren(page);
  const title = el('h1', { fontSize: '26px', fontWeight: '400', marginBottom: '4px' }, 'Audio lab');
  const sub = el('p', { fontSize: '14px', color: '#c9c6bf', marginBottom: '10px' }, 'Every sound rendered offline through the engine at full volume, no safety clip. Red lines on waveforms are -1 dBFS. Spectrograms run 50 Hz to 20 kHz on a log scale.');
  const summary = el('div', { font: '13px/1.4 ui-monospace, Menlo, monospace', marginBottom: '12px', whiteSpace: 'pre' });
  const grid = el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px' });
  const grid2 = el('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px' });
  page.append(title, sub, summary, grid, grid2);

  const results: Record<string, unknown> = {};
  const failures: string[] = [];
  const lines: string[] = [];

  for (const c of CASES) {
    if (only && !c.label.startsWith(only)) continue;
    const r = await renderWith(c.seconds, (e) => e.play(c.id, c.opts));
    const m = analyzeSound(r.channels, SR);
    const finalNodes = r.engine.stats().nodes;
    const ring = longestRing(r.channels);
    const checks = judge(m, c.spec, finalNodes, ring);
    for (const k of checks) if (!k.ok) failures.push(`${c.label} ${k.name} ${k.detail}`);
    results[c.label] = { ...m, finalNodes, ringS: ring, ok: checks.every((k) => k.ok) };
    grid.append(tile(c.label, m, checks, r.channels, Math.min(c.seconds, Math.max(0.3, m.endS * 1.15 + 0.05))));
  }

  if (!only || only === 'amb') {
    // Ambience: each theme at 4 m/s, plus wind following speed.
    for (const theme of ['forest', 'links', 'desert', 'urban', 'highlands'] as ThemeId[]) {
      const seconds = 12;
      const r = await renderWith(seconds, (e) => {
        e.setAmbience(theme, 4);
        e.pump(seconds);
      });
      const steady = r.channels.map((ch) => ch.subarray(SR * 2));
      const m = analyzeSound(steady, SR);
      const calm = await renderWith(8, (e) => { e.setAmbience(theme, 1); e.pump(8); });
      const windy = await renderWith(8, (e) => { e.setAmbience(theme, 9); e.pump(8); });
      const rmsCalm = analyzeSound(calm.channels.map((ch) => ch.subarray(SR * 2)), SR).rms;
      const rmsWindy = analyzeSound(windy.channels.map((ch) => ch.subarray(SR * 2)), SR).rms;
      const ratioDb = 20 * Math.log10(rmsWindy / rmsCalm);
      const checks: Check[] = [
        { name: 'peak', ok: m.peakDb <= -1, detail: `${m.peakDb.toFixed(1)} dBFS` },
        { name: 'level', ok: m.rmsDb > -45 && m.rmsDb < -14, detail: `rms ${m.rmsDb.toFixed(1)} dB` },
        { name: 'finite', ok: m.nonFinite === 0, detail: `${m.nonFinite} bad` },
        { name: 'wind follows speed', ok: ratioDb > 4, detail: `9 m/s is ${ratioDb.toFixed(1)} dB over 1 m/s` },
      ];
      for (const k of checks) if (!k.ok) failures.push(`ambience ${theme} ${k.name} ${k.detail}`);
      results[`ambience ${theme}`] = { ...m, windyOverCalmDb: ratioDb, ok: checks.every((k) => k.ok) };
      const t = tile(`ambience ${theme} (4 m/s)`, m, checks, r.channels, seconds, 500);
      const note = el('div', { font: '11px ui-monospace, Menlo, monospace', color: PAPER }, `wind 1 m/s rms ${(20 * Math.log10(rmsCalm)).toFixed(1)} dB, 9 m/s ${(20 * Math.log10(rmsWindy)).toFixed(1)} dB`);
      t.append(note);
      grid2.append(t);
    }

    // Ambience off: setAmbience(null) fades the bed out and frees it.
    {
      let bedsAfter = -1;
      let nodesAfter = -1;
      const r = await renderWith(7, (e, off) => {
        e.setAmbience('links', 6);
        e.pump(7);
        at(off, 3, () => e.setAmbience(null, 0));
        at(off, 6.5, () => {
          e.update(0);
          bedsAfter = e.stats().beds;
          nodesAfter = e.stats().nodes;
        });
      });
      const end = analyzeSound(r.channels.map((ch) => ch.subarray(Math.round(SR * 4.6))), SR);
      const before = analyzeSound(r.channels.map((ch) => ch.subarray(SR * 1, SR * 3)), SR);
      const ok = end.peak < 1e-4 && before.rms > 1e-3 && bedsAfter === 0 && nodesAfter === 0;
      lines.push(`setAmbience(null): rms before ${before.rmsDb.toFixed(1)} dB, peak after fade ${end.peakDb.toFixed(1)} dB, beds ${bedsAfter}, nodes ${nodesAfter}  ${ok ? 'pass' : 'FAIL'}`);
      if (!ok) failures.push('setAmbience(null) did not silence and free the bed');
      results['ambience off'] = { ok, beforeRmsDb: before.rmsDb, afterPeakDb: end.peakDb, bedsAfter, nodesAfter };
    }

    // Theme change crossfades: two beds at once, then one.
    {
      let mid = -1;
      let after = -1;
      await renderWith(5, (e, off) => {
        e.setAmbience('forest', 3);
        at(off, 1, () => e.setAmbience('desert', 3));
        at(off, 1.5, () => { e.update(0); mid = e.stats().beds; });
        at(off, 4.5, () => { e.update(0); after = e.stats().beds; });
      });
      const ok = mid === 2 && after === 1;
      lines.push(`theme change: beds while crossfading ${mid}, after ${after}  ${ok ? 'pass' : 'FAIL'}`);
      if (!ok) failures.push('theme change did not crossfade and free the old bed');
      results['ambience switch'] = { ok, mid, after };
    }
  }

  if (!only || only === 'calls') {
    // The new beds' calls, each rendered as the bed plays it at the top of its range (pan 0 is
    // -3 dB per channel), at three seeds so each tile shows a typical one.
    const CALL_SPECS: Record<BedCall, Spec> = {
      sparrows: { dur: [0.08, 2.2], centroid: [2500, 7000] },
      bell: { dur: [1.5, 9.5], centroid: [250, 1200] },
      dog: { dur: [0.1, 2.8], centroid: [250, 1500] },
      curlew: { dur: [0.8, 5.5], centroid: [1300, 3200] },
      stag: { dur: [1.3, 8.5], centroid: [150, 900] },
    };
    for (const kind of Object.keys(CALL_SPECS) as BedCall[]) {
      for (const seed of [1, 2]) {
        const d = renderBedCall(kind, SR, createRng(seed));
        let p = 0;
        for (const x of d) p = Math.max(p, Math.abs(x));
        const k = (BED_CALL_PEAK[kind][1] * Math.SQRT1_2) / (p || 1);
        const ch = new Float32Array(d.length + Math.round(SR * 0.1));
        for (let i = 0; i < d.length; i++) ch[i] = d[i] * k;
        const m = analyzeSound([ch], SR);
        const checks = judge(m, CALL_SPECS[kind], 0).filter((c) => c.name !== 'peak' && c.name !== 'cleanup');
        for (const c of checks) if (!c.ok) failures.push(`call ${kind} ${seed} ${c.name} ${c.detail}`);
        results[`call ${kind} ${seed}`] = { ...m, ok: checks.every((c) => c.ok) };
        grid2.append(tile(`${kind} (seed ${seed})`, m, checks, [ch], Math.max(0.3, m.endS * 1.1 + 0.05), 400));
      }
    }

    // The stag is far off: in the bed it stays under the moor's wind at 4 m/s.
    const solo = (layer: string) => renderWith(75, (e) => {
      for (const l of ['wind', 'hiss', 'burn', 'calls', 'far']) e.debug.muteLayer(l, l !== layer);
      e.setAmbience('highlands', 4);
      e.pump(75);
    });
    // Levels as power averaged over both channels: the wind is wide stereo noise and the stag one
    // panned voice, and a mono mix would favour the stag by up to 3 dB.
    const power = (chs: Float32Array[], i0: number, i1: number) => {
      let p = 0;
      for (const c of chs) for (let i = i0; i < i1; i++) p += c[i] * c[i];
      return p / (chs.length * Math.max(1, i1 - i0));
    };
    const windChs = (await solo('wind')).channels;
    const windDb = 10 * Math.log10(power(windChs, SR * 3, windChs[0].length) + 1e-20);
    const far = (await solo('far')).channels;
    const stag = analyzeSound(far, SR);
    // The roar's level: power over the 100 ms windows within 20 dB of its loudest, so the silence
    // between two stags does not count.
    const win = SR / 10;
    const lv: number[] = [];
    for (let i = 0; i + win <= far[0].length; i += win) lv.push(power(far, i, i + win));
    const top = Math.max(...lv);
    const loud = lv.filter((x) => x > top / 100);
    const roarDb = 10 * Math.log10(loud.reduce((a, x) => a + x, 0) / Math.max(1, loud.length) + 1e-20);
    const ok = stag.peak > 0 && roarDb < windDb;
    lines.push(`stag in the bed at 4 m/s: ${loud.length / 10} s of roar at ${roarDb.toFixed(1)} dB rms, peak ${stag.peakDb.toFixed(1)} dB; wind layer ${windDb.toFixed(1)} dB rms  ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) failures.push('the stag is not under the wind');
    results['stag under wind'] = { ok, roarDb, roarSeconds: loud.length / 10, stagPeakDb: stag.peakDb, windDb };
  }

  if (!only || only === 'flight') {
    // Flight: speed rises to 30 m/s, eases to 8, then stops. Pan sweeps left to right.
    const seconds = 4.5;
    const speedAt = (t: number) => (t < 0.2 ? 0 : t < 0.6 ? ((t - 0.2) / 0.4) * 30 : t < 3.2 ? 30 - ((t - 0.6) / 2.6) * 22 : 0);
    let torn = false;
    const r = await renderWith(seconds, (e, off) => {
      for (let k = 0; k < 60; k++) {
        const t = 0.2 + k * 0.05;
        const tt = t;
        at(off, tt, () => e.setFlight(speedAt(tt), -1 + (2 * (tt - 0.2)) / 3));
      }
      at(off, 3.25, () => e.setFlight(0, 0));
      at(off, 4.2, () => {
        e.update(0);
        torn = !e.stats().flight;
      });
    });
    const m = analyzeSound(r.channels, SR);
    const lv = levelTrace(r.channels, SR, 0.1);
    const ct = centroidTrace(r.channels, SR, 0.085);
    // 0.085 s rounds up to 4096-sample windows.
    const ctAt = (t: number) => ct[Math.floor((t * SR) / 4096)] ?? 0;
    const lvAt = (t: number) => 20 * Math.log10(lv[Math.floor(t / 0.1)] + 1e-9);
    const fast = { lv: lvAt(0.8), ct: ctAt(0.8) };
    const slow = { lv: lvAt(3.0), ct: ctAt(3.0) };
    const quiet = lvAt(3.9);
    // Stereo: early is left, late is right.
    const side = (t: number) => {
      const i0 = Math.round(t * SR);
      let l = 0;
      let rr = 0;
      for (let i = i0; i < i0 + 4800; i++) {
        l += r.channels[0][i] ** 2;
        rr += r.channels[1][i] ** 2;
      }
      return 10 * Math.log10((rr + 1e-12) / (l + 1e-12));
    };
    const checks: Check[] = [
      { name: 'peak', ok: m.peakDb <= -1, detail: `${m.peakDb.toFixed(1)} dBFS` },
      { name: 'finite', ok: m.nonFinite === 0, detail: `${m.nonFinite} bad` },
      { name: 'louder fast', ok: fast.lv > slow.lv + 6, detail: `30 m/s ${fast.lv.toFixed(1)} dB, 9 m/s ${slow.lv.toFixed(1)} dB` },
      { name: 'brighter fast', ok: fast.ct > slow.ct * 1.4, detail: `${fast.ct.toFixed(0)} Hz vs ${slow.ct.toFixed(0)} Hz` },
      { name: 'stops', ok: quiet < -90 && torn, detail: `${quiet.toFixed(0)} dB after stop, nodes freed ${torn}` },
      { name: 'pans', ok: side(0.4) < -3 && side(3.0) > 3, detail: `R-L ${side(0.4).toFixed(1)} dB then ${side(3.0).toFixed(1)} dB` },
    ];
    for (const k of checks) if (!k.ok) failures.push(`flight ${k.name} ${k.detail}`);
    results.flight = { ...m, fast, slow, quiet, torn, ok: checks.every((k) => k.ok) };
    const t = tile('flight whir: 0 to 30 to 8 m/s, then 0', m, checks, r.channels, seconds, 500);
    t.append(el('div', { font: '11px ui-monospace, Menlo, monospace', color: PAPER }, checks.map((c) => `${c.name}: ${c.detail}`).join('\n')));
    (t.lastChild as HTMLElement).style.whiteSpace = 'pre';
    grid2.append(t);
  }

  if (!only || only === 'vol') {
    // Volumes: gain is the square of each setting.
    const full = await renderWith(2, (e) => e.play('chains', { intensity: 0.5 }));
    const half = await renderWith(2, (e) => e.play('chains', { intensity: 0.5 }), [1, 0.5, 1]);
    const mute = await renderWith(2, (e) => e.play('chains', { intensity: 0.5 }), [0, 1, 1]);
    const ambHalf = await renderWith(6, (e) => { e.setAmbience('forest', 4); e.pump(6); }, [1, 1, 0.5]);
    const ambFull = await renderWith(6, (e) => { e.setAmbience('forest', 4); e.pump(6); });
    const sfxRatio = analyzeSound(half.channels, SR).peak / analyzeSound(full.channels, SR).peak;
    const ambRatio = analyzeSound(ambHalf.channels.map((c) => c.subarray(SR * 2)), SR).rms / analyzeSound(ambFull.channels.map((c) => c.subarray(SR * 2)), SR).rms;
    const mutePeak = analyzeSound(mute.channels, SR).peak;
    const ok = Math.abs(sfxRatio - 0.25) < 0.01 && Math.abs(ambRatio - 0.25) < 0.02 && mutePeak === 0;
    lines.push(`setVolumes: sfx 0.5 gives x${sfxRatio.toFixed(3)} (want 0.25), ambience 0.5 gives x${ambRatio.toFixed(3)}, master 0 peak ${mutePeak}  ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) failures.push('setVolumes ratios off');
    results.volumes = { ok, sfxRatio, ambRatio, mutePeak };
  }

  if (!only || only === 'stress') {
    // Spam: 400 plays over 2 s, every 5 ms, mixed sounds. Nodes must stay bounded and all free at the end.
    const ids: SfxId[] = ['chains', 'ground', 'trunk', 'uiMove', 'clap', 'cheer', 'splash', 'foliage', 'pole', 'skip'];
    let maxVoices = 0;
    let maxNodes = 0;
    const r = await renderWith(6, (e, off) => {
      for (let i = 0; i < 400; i++) {
        const t = 0.005 * (i + 1);
        at(off, t, () => {
          for (let k = 0; k < 2; k++) e.play(ids[(i + k * 3) % ids.length], { intensity: 1, surface: 'dirt' });
          e.update(0);
          const s = e.stats();
          maxVoices = Math.max(maxVoices, s.voices);
          maxNodes = Math.max(maxNodes, s.nodes);
        });
      }
    });
    const m = analyzeSound(r.channels, SR);
    const finalNodes = r.engine.stats().nodes;
    const ok = maxVoices <= MAX_VOICES * 2 && finalNodes === 0 && m.nonFinite === 0;
    lines.push(`stress, 800 plays in 2 s: max voices ${maxVoices} (cap ${MAX_VOICES} + fading), max nodes ${maxNodes}, left after ${finalNodes}, raw peak ${m.peakDb.toFixed(1)} dB (the safety clip catches this)  ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) failures.push('stress left nodes or exceeded the voice cap');
    results.stress = { ok, maxVoices, maxNodes, finalNodes, peakDb: m.peakDb };
  }

  {
    // The real-time path: a live context, the safety clip, and every call once. Headless Chrome may keep it suspended.
    const live = createAudioEngine({ seed: SEED });
    let ok = true;
    let detail = '';
    try {
      live.unlock();
      live.unlock();
      live.setVolumes(0.8, 0.8, 0.6);
      for (const id of new Set(CASES.map((c) => c.id))) live.play(id, { intensity: 0.5, pan: 0.2, surface: 'dirt' });
      live.setFlight(20, 0);
      live.setAmbience('desert', 5);
      live.update(0.016);
      const s = live.stats();
      detail = `context ${live.context?.state ?? 'none'}, voices ${s.voices}, beds ${s.beds}, flight ${s.flight}`;
      ok = live.context !== null && s.voices > 0 && s.beds === 1 && s.flight;
      await (live.context as AudioContext | null)?.close();
    } catch (err) {
      ok = false;
      detail = String(err);
    }
    lines.push(`real-time engine: ${detail}  ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) failures.push('real-time engine smoke failed');
    results.realtime = { ok, detail };
  }

  const total = Object.keys(results).length;
  const okCount = Object.values(results).filter((r) => (r as { ok: boolean }).ok).length;
  summary.textContent = [`${okCount} of ${total} pass.`, ...lines, ...(failures.length ? ['Failures:', ...failures] : [])].join('\n');
  summary.style.color = failures.length ? '#ffb4a3' : PAPER;
  (window as unknown as { __audioLab: unknown }).__audioLab = { results, failures, lines };
  ready();
};

export default scene;
