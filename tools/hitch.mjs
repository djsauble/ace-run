#!/usr/bin/env node
/**
 * Hitch finder: plays a fixed stretch of real rounds with bots in headless Chrome, with the GPU on
 * and the frame-rate limit off, so a stall on the main thread shows as one long frame. For each run
 * it plays one hole (flyover, tee shot, play to the basket, chains), the hole summary, and the next
 * hole's flyover, and reports every frame interval over the threshold with what the game was doing:
 * the director's stage, the moment (below), and the named jobs (performance.measure, written by a
 * build that has them when the URL carries ?hitch=1) that ran in it.
 *
 *   node tools/hitch.mjs --target after=dist:<dir> --runs 8
 *   node tools/hitch.mjs --target before=root:<checkout> --target after=root:. --runs 8 --out shots/hitch.json
 *   node tools/hitch.mjs --report shots/hitch.json
 *
 * Targets: `name=dist:<dir>` serves a built game, `name=root:<checkout>` builds it first (vite build,
 * base /, into a temp dir), `name=url:<base>` uses a running server. With several targets the runs
 * interleave (run 1 of each, then run 2 of each), so all of them see the same machine.
 *
 * Options: --courses "cedar-hollow:7,8;copper-mesa:16,17" (one course and two holes per item;
 * default one per theme), --runs N (default 8), --seed N (default 3), --speed N (bot time scale,
 * default 1), --threshold ms (default 20), --size WxH (default 1920x1080), --timeout s per run
 * (default 240), --out file.json, --report file.json (print the tables of an earlier run, no browser),
 * --no-drain (see below), --cool N (before each run, wait up to 3 minutes for the 1-minute load
 * average to fall under N, so a run does not start on the last one's tail).
 *
 * Moments, in order of precedence, for the interval ending at each frame:
 *   impact       a flight event (trunk, chains, ...) fired in it
 *   flight-early the first 1.5 s of a flight
 *   turn-start   the first 0.3 s of a turn's aim
 *   flyover      the first 1.5 s of a hole's flyover
 *   next-hole    the hole summary and the next hole's loading screen
 *   load         the round's first load, up to the flyover's first frame
 *   other        the rest
 * "wait" is the time from the summary's dismissal to the next flyover's first moving frame.
 *
 * With the frame-rate limit off, the page can run frames ahead of the GPU process, and the first
 * call that must be answered (a program's info log, a uniform's location, getError) then waits for
 * the whole backlog: hundreds of ms on a loaded machine, wherever it falls. So by default the tool
 * waits that out on purpose at the start of each frame and before each named job (window.__hitchDrain,
 * called by src/render/jobs.ts), measures it as "gpu wait", and reports each frame's main-thread
 * time (the interval less its GPU waits) beside the raw interval. --no-drain turns this off.
 */
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MOMENTS = ['flyover', 'next-hole', 'flight-early', 'impact', 'turn-start', 'load', 'other'];
const NAMED = ['flyover', 'next-hole', 'flight-early', 'impact', 'turn-start'];
const DEFAULT_COURSES = 'saltgrass-links:11,12;cedar-hollow:7,8;copper-mesa:16,17;foundry-park:10,11';
const STAGES = ['none', 'idle', 'loading', 'intro', 'aim', 'swing', 'throw', 'flight', 'outcome', 'holeSummary', 'results'];

function parseArgs(argv) {
  const o = { targets: [], courses: DEFAULT_COURSES, runs: 8, seed: 3, speed: 1, threshold: 20, size: '1920x1080', timeout: 240, out: null, report: null, drain: true, cool: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${a} needs a value`);
      return x;
    };
    if (a === '--target') o.targets.push(v());
    else if (a === '--courses') o.courses = v();
    else if (a === '--runs') o.runs = Number(v());
    else if (a === '--seed') o.seed = Number(v());
    else if (a === '--speed') o.speed = Number(v());
    else if (a === '--threshold') o.threshold = Number(v());
    else if (a === '--size') o.size = v();
    else if (a === '--timeout') o.timeout = Number(v());
    else if (a === '--out') o.out = v();
    else if (a === '--report') o.report = v();
    else if (a === '--no-drain') o.drain = false;
    else if (a === '--cool') o.cool = Number(v());
    else if (a === '--help' || a === '-h') {
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  return o;
}

/* ───────────── Serving ───────────── */

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.hdr': 'application/octet-stream',
  '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.txt': 'text/plain', '.md': 'text/plain',
  '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2', '.webp': 'image/webp',
};

function serveDir(dir) {
  const rootDir = resolve(dir);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let path = normalize(join(rootDir, decodeURIComponent(url.pathname)));
    if (!path.startsWith(rootDir)) {
      res.writeHead(403).end();
      return;
    }
    if (!existsSync(path) || statSync(path).isDirectory()) path = existsSync(join(path, 'index.html')) ? join(path, 'index.html') : join(rootDir, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(path).pipe(res);
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      ok({ base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

/** Builds made by this run, removed when it ends, however it ends. */
const ownBuilds = new Set();
const dropBuilds = () => {
  for (const d of ownBuilds) rmSync(d, { recursive: true, force: true });
  ownBuilds.clear();
};
process.on('exit', dropBuilds);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));

function buildRoot(root) {
  const out = mkdtempSync(join(tmpdir(), 'ace-run-hitch-'));
  ownBuilds.add(out);
  const local = join(root, 'node_modules', '.bin', 'vite');
  const vite = existsSync(local) ? local : join(ROOT, 'node_modules', '.bin', 'vite');
  console.error(`hitch: building ${root} into ${out}`);
  return new Promise((ok, fail) => {
    const p = spawn(vite, ['build', '--outDir', out, '--emptyOutDir', '--base', '/', '--logLevel', 'error'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (code) => (code === 0 ? ok(out) : fail(new Error(`vite build in ${root} exited ${code}`))));
  });
}

async function openTarget(spec) {
  const m = /^([^=]+)=(dist|root|url):(.+)$/.exec(spec);
  if (!m) throw new Error(`--target ${spec}: want name=dist:<dir>, name=root:<checkout>, or name=url:<base>`);
  const [, name, kind, where] = m;
  if (kind === 'url') return { name, base: where.replace(/\/$/, ''), close: async () => {} };
  const dir = kind === 'root' ? await buildRoot(resolve(where)) : resolve(where);
  const s = await serveDir(dir);
  // A build made here is the tool's own: it goes when the tool is done with it.
  const close = async () => {
    await s.close();
    if (kind === 'root') {
      rmSync(dir, { recursive: true, force: true });
      ownBuilds.delete(dir);
    }
  };
  return { name, base: s.base, close, dir };
}

/* ───────────── The page's recorder ───────────── */

/**
 * Runs before the game's own scripts, so its animation-frame callback comes first in every frame.
 * Each frame it notes the time and the director's state as the last frame left it.
 */
function recorder([stages, drainOn]) {
  const H = { t: [], st: [], ft: [], ev: [], hole: [], done: [], prog: [], heap: [], events: [], measures: [], long: [] };
  window.__hitch = H;
  // Wait for the GPU process to run everything sent so far (see the header), as a measured job.
  const drain = () => {
    const gl = window.__game?.director?.scene?.gr?.three?.getContext?.();
    if (!gl) return;
    const t0 = performance.now();
    gl.getError();
    const t1 = performance.now();
    if (t1 - t0 > 0.5) performance.measure('gpu wait', { start: t0, end: t1 });
  };
  if (drainOn) window.__hitchDrain = drain;
  let lastEv = 0;
  let lastResult = null;
  let unlocked = false;
  const tick = (t) => {
    if (drainOn) drain();
    // As a player's first key press would: sound opens and warms up.
    if (!unlocked && window.__aceAudio) {
      unlocked = true;
      try {
        window.__aceAudio.unlock();
      } catch {}
    }
    const d = window.__game?.director;
    const stage = d ? stages.indexOf(d.stage) : 0;
    H.t.push(t);
    H.st.push(stage < 0 ? 0 : stage);
    H.ft.push(typeof d?.flightT === 'number' ? d.flightT : -1);
    H.hole.push(d?.engine?.state?.holeIndex ?? -1);
    H.done.push(d?.summaryDone ? 1 : 0);
    H.prog.push(typeof d?.shotFlyover?.progress === 'number' ? d.shotFlyover.progress : -1);
    // A heap that shrank across a long frame says a garbage collection ran in it.
    H.heap.push(performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0);
    // Flight events played since the last frame.
    const r = d?.result ?? null;
    const idx = typeof d?.eventIdx === 'number' ? d.eventIdx : 0;
    let fired = '';
    const events = Array.isArray(r?.events) ? r.events : [];
    const from = r && r === lastResult ? lastEv : 0;
    for (let i = from; i < Math.min(idx, events.length); i++) fired += (fired ? '+' : '') + (events[i]?.type ?? '?');
    lastResult = r;
    lastEv = idx;
    H.ev.push(fired);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) H.measures.push(e.detail ? [e.name, e.startTime, e.duration, e.detail] : [e.name, e.startTime, e.duration]);
    }).observe({ type: 'measure', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) H.long.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
}

/* ───────────── One run ───────────── */

async function playRun(chromium, target, course, holes, o) {
  const [w, h] = o.size.split('x').map(Number);
  if (o.cool > 0) {
    const until = Date.now() + 180000;
    while (loadavg()[0] >= o.cool && Date.now() < until) await new Promise((r) => setTimeout(r, 2000));
  }
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'],
  });
  const load0 = loadavg()[0];
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.addInitScript(recorder, [STAGES, o.drain]);
    const url = `${target.base}/?autoplay=casual&course=${course}&holes=${holes.join(',')}&seed=${o.seed}&speed=${o.speed}&hitch=1`;
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const e = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl ? String(e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : 'none';
    });
    const deadline = Date.now() + o.timeout * 1000;
    let doneAt = 0;
    for (;;) {
      if (Date.now() > deadline) throw new Error(`timed out after ${o.timeout} s`);
      const s = await page.evaluate(() => {
        const d = window.__game?.director;
        return { stage: d?.stage ?? 'none', hole: d?.engine?.state?.holeIndex ?? -1, error: window.__ERROR__ ?? null, prog: d?.shotFlyover?.progress ?? 0 };
      });
      if (s.error) throw new Error(`page error: ${s.error}\n${errors.join('\n')}`);
      if (s.stage === 'results') break;
      // Past the second hole's flyover (or most of it): stop a little later.
      if (s.hole >= 1 && (s.stage !== 'intro' || s.prog >= 0.4) && s.stage !== 'loading' && s.stage !== 'holeSummary') {
        if (!doneAt) doneAt = Date.now() + 1000;
        if (Date.now() >= doneAt) break;
      }
      await page.waitForTimeout(250);
    }
    const H = await page.evaluate(() => window.__hitch);
    return { gpu, load: [load0, loadavg()[0]], errors, frames: H };
  } finally {
    await browser.close();
  }
}

/* ───────────── Analysis ───────────── */

function analyze(raw, threshold) {
  const H = raw.frames;
  const n = H.t.length;
  const st = (i) => STAGES[H.st[i]];
  let introStart = -1;
  let aimStart = -1;
  let firstIntro = -1;
  let flightStart = -1;
  const longs = [];
  const perMoment = Object.fromEntries(MOMENTS.map((m) => [m, { count: 0, worst: 0, frames: 0, rawCount: 0, rawWorst: 0, gpu: 0 }]));
  // GPU waits, by start time, to take out of each frame's interval.
  const gpuWaits = H.measures.filter((m) => m[0] === 'gpu wait').sort((a, b) => a[1] - b[1]);
  let gw = 0;
  let dismissAt = -1;
  const waits = [];
  for (let i = 1; i < n; i++) {
    const t0 = H.t[i - 1];
    const t1 = H.t[i];
    const dt = t1 - t0;
    const s0 = st(i - 1);
    const s1 = st(i);
    if (s1 === 'intro' && s0 !== 'intro') {
      introStart = t1;
      if (firstIntro < 0) firstIntro = t1;
    }
    if (s1 === 'aim' && s0 !== 'aim') aimStart = t1;
    if (s1 === 'flight' && s0 !== 'flight') flightStart = t1;
    // The summary closed in the frame before this one; the flyover moved in the frame before the first with progress.
    if (H.done[i] && !H.done[i - 1]) dismissAt = t0;
    if (dismissAt >= 0 && s1 === 'intro' && H.prog[i] > 0) {
      waits.push(t0 - dismissAt);
      dismissAt = -1;
    }
    let moment = 'other';
    if (H.ev[i]) moment = 'impact';
    else if (s1 === 'flight' && (s0 === 'throw' || (H.ft[i] >= 0 && H.ft[i] < 1.5))) moment = 'flight-early';
    else if (s1 === 'aim' && aimStart >= 0 && t1 - aimStart <= 300) moment = 'turn-start';
    else if (s1 === 'intro' && introStart >= 0 && t1 - introStart <= 1500) moment = 'flyover';
    else if (firstIntro >= 0 && (s0 === 'holeSummary' || s1 === 'holeSummary' || s1 === 'loading' || s0 === 'loading')) moment = 'next-hole';
    else if (firstIntro < 0) moment = 'load';
    // The frame that ends the round's loading screen waited behind it: the flyover had not moved yet.
    if (s0 === 'loading' && firstIntro === t1) moment = 'load';
    // The frame that left the outcome for a new turn ran the caddie.
    if (moment === 'other' && s0 === 'outcome' && s1 === 'aim') moment = 'turn-start';
    const pm = perMoment[moment];
    pm.frames++;
    // Main-thread time: the interval less the GPU waits inside it.
    while (gw < gpuWaits.length && gpuWaits[gw][1] + gpuWaits[gw][2] < t0) gw++;
    let gpu = 0;
    for (let k = gw; k < gpuWaits.length && gpuWaits[k][1] < t1; k++) gpu += Math.max(0, Math.min(t1, gpuWaits[k][1] + gpuWaits[k][2]) - Math.max(t0, gpuWaits[k][1]));
    const main = Math.max(0, dt - gpu);
    pm.gpu += gpu;
    if (dt > threshold) {
      pm.rawCount++;
      if (dt > pm.rawWorst) pm.rawWorst = dt;
    }
    if (main > threshold) {
      pm.count++;
      if (main > pm.worst) pm.worst = main;
      const jobs = {};
      for (const [name, start, dur] of H.measures) {
        if (dur < 0.5 || start + dur < t0 - 1 || start > t1) continue;
        jobs[name] = Math.round(((jobs[name] ?? 0) + dur) * 10) / 10;
      }
      const freed = H.heap.length > i ? Math.round((H.heap[i - 1] - H.heap[i]) * 10) / 10 : 0;
      longs.push({ at: Math.round(t1), ms: r1(main), raw: r1(dt), gpu: r1(gpu), moment, stage: `${s0}>${s1}`, event: H.ev[i] || undefined, jobs, gcMB: freed > 1 ? freed : undefined });
    }
  }
  // Main-thread time of each named job over the run: total, count, and longest.
  const jobs = {};
  for (const [name, , dur] of H.measures) {
    const j = (jobs[name] ??= { total: 0, count: 0, max: 0 });
    j.total += dur;
    j.count++;
    if (dur > j.max) j.max = dur;
  }
  for (const j of Object.values(jobs)) {
    j.total = Math.round(j.total * 10) / 10;
    j.max = Math.round(j.max * 10) / 10;
  }
  // Shaders compiled while drawing, and what for: each should have been compiled ahead.
  const compiles = H.measures.filter((m) => m[3] && m[0] !== 'prepare: programs').map(([name, start, dur, detail]) => ({ at: Math.round(start), ms: r1(dur), name, programs: detail }));
  return { perMoment, longs, waits, jobs, compiles, frames: n, longTasks: H.long.length };
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x) => Math.round(x * 10) / 10;

function tables(result) {
  const lines = [];
  const byTarget = new Map();
  for (const run of result.runs) {
    if (!run.analysis) continue;
    const key = `${run.target}`;
    if (!byTarget.has(key)) byTarget.set(key, []);
    byTarget.get(key).push(run);
  }
  for (const [target, runs] of byTarget) {
    const courses = [...new Set(runs.map((r) => r.course)), 'all'];
    for (const course of courses) {
      const rs = course === 'all' ? runs : runs.filter((r) => r.course === course);
      lines.push(`\n${target} · ${course} · ${rs.length} runs · threshold ${result.threshold} ms`);
      lines.push('main thread (interval less GPU wait)                 | raw interval');
      lines.push('moment        frames  long  worst  median-worst  over-50 |  long  worst  median-worst  over-50  gpu-wait-s');
      for (const m of MOMENTS) {
        const pms = rs.map((r) => r.analysis.perMoment[m]);
        const worsts = pms.map((p) => p.worst);
        const raws = pms.map((p) => p.rawWorst ?? p.worst);
        const count = pms.reduce((a, p) => a + p.count, 0);
        const rawCount = pms.reduce((a, p) => a + (p.rawCount ?? p.count), 0);
        const frames = pms.reduce((a, p) => a + p.frames, 0);
        const gpu = pms.reduce((a, p) => a + (p.gpu ?? 0), 0) / 1000;
        const f = (x) => r1(x).toFixed(1);
        lines.push(`${m.padEnd(12)} ${String(frames).padStart(7)} ${String(count).padStart(5)} ${f(Math.max(0, ...worsts)).padStart(6)} ${f(median(worsts)).padStart(13)} ${String(worsts.filter((x) => x > 50).length).padStart(8)} | ${String(rawCount).padStart(5)} ${f(Math.max(0, ...raws)).padStart(6)} ${f(median(raws)).padStart(13)} ${String(raws.filter((x) => x > 50).length).padStart(8)} ${gpu.toFixed(1).padStart(11)}`);
      }
      const waits = rs.flatMap((r) => r.analysis.waits);
      if (waits.length) lines.push(`wait (summary dismissed to flyover moving): median ${Math.round(median(waits))} ms, max ${Math.round(Math.max(...waits))} ms`);
      const names = [...new Set(rs.flatMap((r) => Object.keys(r.analysis.jobs)))].sort();
      if (names.length) {
        lines.push('job (main thread, per run)        median-total  median-max  worst-max');
        for (const nm of names) {
          const tot = rs.map((r) => r.analysis.jobs[nm]?.total ?? 0);
          const mx = rs.map((r) => r.analysis.jobs[nm]?.max ?? 0);
          lines.push(`${nm.padEnd(32)} ${r1(median(tot)).toFixed(1).padStart(13)} ${r1(median(mx)).toFixed(1).padStart(11)} ${r1(Math.max(...mx)).toFixed(1).padStart(10)}`);
        }
      }
    }
  }
  const loads = result.runs.map((r) => r.load?.[0]).filter((x) => typeof x === 'number');
  if (loads.length) lines.push(`\nload average (1 min) at run start: median ${r1(median(loads))}, min ${r1(Math.min(...loads))}, max ${r1(Math.max(...loads))}, on ${result.cpus} cores`);
  return lines.join('\n');
}

/* ───────────── Main ───────────── */

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.report) {
    console.log(tables(JSON.parse(readFileSync(o.report, 'utf8'))));
    return;
  }
  if (!o.targets.length) o.targets.push(`current=root:${ROOT}`);
  const courses = o.courses.split(';').filter(Boolean).map((c) => {
    const [id, hs] = c.split(':');
    const holes = (hs ?? '1,2').split(',').map(Number);
    if (holes.length < 2 || holes.some((x) => !Number.isInteger(x) || x < 1)) throw new Error(`--courses ${c}: want <course>:<hole>,<hole>`);
    return { id, holes };
  });
  const { chromium } = await import('playwright-core');
  const { cpus } = await import('node:os');
  const targets = [];
  for (const spec of o.targets) targets.push(await openTarget(spec));
  const result = { started: new Date().toISOString(), threshold: o.threshold, size: o.size, seed: o.seed, speed: o.speed, drain: o.drain, cpus: cpus().length, targets: targets.map((t) => ({ name: t.name, dir: t.dir ?? t.base })), runs: [] };
  const save = () => {
    if (!o.out) return;
    mkdirSync(dirname(resolve(o.out)), { recursive: true });
    writeFileSync(o.out, JSON.stringify(result, null, 1));
  };
  try {
    for (let run = 0; run < o.runs; run++) {
      for (const c of courses) {
        for (const t of targets) {
          const entry = { target: t.name, course: c.id, holes: c.holes, run };
          try {
            const raw = await playRun(chromium, t, c.id, c.holes, o);
            entry.gpu = raw.gpu;
            entry.load = raw.load;
            entry.errors = raw.errors;
            entry.analysis = analyze(raw, o.threshold);
            const a = entry.analysis;
            const worst = NAMED.map((m) => `${m} ${r1(a.perMoment[m].worst)}/${r1(a.perMoment[m].rawWorst)}`).join(', ');
            console.error(`hitch: ${t.name} ${c.id} run ${run + 1}: ${a.longs.length} long frames; worst main/raw ${worst}; wait ${a.waits.map(Math.round).join(',')} ms; load ${r1(raw.load[0])}`);
          } catch (err) {
            entry.error = err instanceof Error ? err.message : String(err);
            console.error(`hitch: ${t.name} ${c.id} run ${run + 1} failed: ${entry.error}`);
          }
          result.runs.push(entry);
          save();
        }
      }
    }
  } finally {
    for (const t of targets) await t.close();
  }
  console.log(tables(result));
  if (o.out) console.log(`\nhitch: wrote ${o.out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});

