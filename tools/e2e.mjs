#!/usr/bin/env node
/**
 * Full-browser playthroughs in headless Chrome (DESIGN §3, §4).
 *
 *   npm run e2e
 *   npm run e2e -- --only putt,modes --base http://localhost:5199
 *
 * Each scenario runs in a fresh browser context, saves shots/e2e-<scenario>-<step>.png, and asserts
 * on window.__game.snapshot(). The tool prints a JSON summary and exits 1 if any scenario fails.
 * Flags: --only <name[,name]>, --base <url>, --list, --private to use a private server even when the
 * shared one is up (it never reloads mid-run while others edit), and --fake to run the shell around the fake
 * director in /?scene=shell-fake (for testing the shell alone).
 *
 * The server and load-retry logic match tools/shot.mjs: the shared dev server on :5199 when it serves
 * this checkout, else a private Vite server on a free port.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = 'http://localhost:5199';
const SHOTS = join(ROOT, 'shots');
const VIEWPORT = { width: 1280, height: 720 };

/* ───────────── Server (as in tools/shot.mjs) ───────────── */

async function sharedServer() {
  let res;
  try {
    res = await fetch(`${SHARED}/__ace-run-root`, { signal: AbortSignal.timeout(800) });
  } catch {
    return 'down';
  }
  try {
    const root = (await res.text()).trim();
    return res.ok && realpathSync(root) === realpathSync(ROOT) ? 'ours' : 'other';
  } catch {
    return 'other';
  }
}

async function startOwnServer() {
  const { createServer } = await import('vite');
  const cacheDir = mkdtempSync(join(tmpdir(), 'ace-run-e2e-'));
  const server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null, forwardConsole: false },
  });
  await server.listen();
  const addr = server.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('Vite did not report a port');
  return {
    base: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await server.close();
      if (cacheDir.startsWith(tmpdir() + sep) && cacheDir.includes('ace-run-e2e-')) {
        rmSync(cacheDir, { recursive: true, force: true });
      }
    },
  };
}

const LOAD_RETRIES = 3;
const RELOAD_RACE = [
  /Execution context was destroyed/i,
  /Cannot find context with specified id/i,
  /navigation.*interrupted/i,
  /interrupted by another navigation/i,
  /net::ERR_ABORTED/i,
  /Frame was detached/i,
];
const isReloadRace = (err) => RELOAD_RACE.some((re) => re.test(err instanceof Error ? err.message : String(err)));

/* ───────────── Page instrumentation ───────────── */

/**
 * Runs before any page script. Counts live rAF callbacks, live listeners on the game canvas and the
 * window, WebGL contexts, and records every director stage change so fast stages are never missed.
 */
function instrument() {
  const raf = window.requestAnimationFrame.bind(window);
  let pending = 0;
  window.requestAnimationFrame = (cb) => {
    pending++;
    return raf((t) => {
      pending--;
      cb(t);
    });
  };
  const live = new Map();
  const keyOf = (target, type, cb, opts) => {
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    return { target, type, cb, capture };
  };
  const tracked = (t) => t === window || t === document || (t instanceof HTMLCanvasElement && t.id === 'game');
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const find = (k) => [...live.keys()].find((x) => x.target === k.target && x.type === k.type && x.cb === k.cb && x.capture === k.capture);
  EventTarget.prototype.addEventListener = function (type, cb, opts) {
    if (cb && tracked(this)) {
      const k = keyOf(this, type, cb, opts);
      if (!find(k)) live.set(k, true);
    }
    return add.call(this, type, cb, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, cb, opts) {
    if (cb && tracked(this)) {
      const k = find(keyOf(this, type, cb, opts));
      if (k) live.delete(k);
    }
    return remove.call(this, type, cb, opts);
  };
  let contexts = 0;
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    const had = this.__aceCtx;
    const ctx = getContext.call(this, kind, ...rest);
    if (ctx && !had && (kind === 'webgl2' || kind === 'webgl')) {
      contexts++;
      this.__aceCtx = true;
    }
    return ctx;
  };
  const stages = [];
  let lastKey = '';
  const watch = () => {
    raf(watch);
    const s = window.__game?.snapshot?.();
    if (!s) return;
    const key = `${s.stage}|${s.playerIndex}|${s.throwNumber}|${s.holeIndex}|${s.paused}`;
    if (key === lastKey) return;
    lastKey = key;
    stages.push({
      t: Math.round(performance.now()),
      stage: s.stage,
      player: s.playerIndex,
      throwNumber: s.throwNumber,
      hole: s.holeIndex,
      paused: s.paused,
      outcome: s.lastOutcome ? JSON.parse(JSON.stringify(s.lastOutcome)) : null,
    });
  };
  raf(watch);
  window.__e2e = {
    rafPending: () => pending,
    listeners: () => {
      const by = { window: 0, document: 0, canvas: 0 };
      for (const k of live.keys()) by[k.target === window ? 'window' : k.target === document ? 'document' : 'canvas']++;
      return by;
    },
    contexts: () => contexts,
    stages,
  };
}

/**
 * Holds the preview worker's turn plans until window.__releasePlans(), so a test can act in the
 * frames before a plan lands, however fast the worker is.
 */
function holdPlans() {
  window.__holdPlans = true;
  const queue = [];
  window.__releasePlans = () => {
    window.__holdPlans = false;
    for (const [deliver, id, plan] of queue.splice(0)) deliver(id, plan);
  };
  const wrap = () => {
    const p = window.__game?.director?.previews;
    if (p && !p.__held && typeof p.onPlan === 'function') {
      const deliver = p.onPlan;
      p.onPlan = (id, plan) => (window.__holdPlans ? queue.push([deliver, id, plan]) : deliver(id, plan));
      p.__held = true;
    }
  };
  setInterval(wrap, 0);
}

/** A standard-mapping pad the test drives through window.__pad. */
function fakeGamepad() {
  const pad = {
    id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
    index: 0,
    connected: true,
    mapping: 'standard',
    timestamp: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    axes: [0, 0, 0, 0],
    vibrationActuator: null,
    hapticActuators: [],
  };
  Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
  window.__pad = {
    axes(a) {
      for (let i = 0; i < 4; i++) if (typeof a[i] === 'number') pad.axes[i] = a[i];
      pad.timestamp = performance.now();
    },
    button(i, down) {
      pad.buttons[i] = { pressed: down, touched: down, value: down ? 1 : 0 };
      pad.timestamp = performance.now();
    },
  };
}

/**
 * Four standard-mapping pads behind window.__pads. Every rumble is logged with its pad, so a test
 * can tell which controller buzzed. drop(i) and restore(i) unplug and replug pad i.
 */
function fakeGamepads() {
  const rumbles = [];
  const gone = [false, false, false, false];
  const pads = [0, 1, 2, 3].map((i) => ({
    id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
    index: i,
    connected: true,
    mapping: 'standard',
    timestamp: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    axes: [0, 0, 0, 0],
    vibrationActuator: {
      playEffect(type, p) {
        rumbles.push({ pad: i, type, ms: p?.duration ?? 0, t: Math.round(performance.now()) });
        return Promise.resolve('complete');
      },
    },
    hapticActuators: [],
  }));
  Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => pads.map((p, i) => (gone[i] ? null : p)) });
  window.__pads = {
    rumbles,
    drop(i) {
      gone[i] = true;
    },
    restore(i) {
      gone[i] = false;
    },
    button(p, b, down) {
      pads[p].buttons[b] = { pressed: down, touched: down, value: down ? 1 : 0 };
      pads[p].timestamp = performance.now();
    },
    axes(p, a) {
      for (let i = 0; i < 4; i++) if (typeof a[i] === 'number') pads[p].axes[i] = a[i];
      pads[p].timestamp = performance.now();
    },
  };
}

/**
 * One standard pad on pad0 that behaves as Chrome's do: the browser polls it every `P` ms on a fixed
 * grid, so a change shows at the first poll after it, and Gamepad.timestamp moves only when the data
 * changes, to that poll (the first poll stamps too, as Chrome's do). window.__cpad.press(button, atMs,
 * holdMs) schedules a press at a performance.now() time; tick(t) is the first poll at or after t, which
 * is when a press at t is stamped. With __cpad.wobble set, the left stick jitters by 1/256 at every
 * poll, inside the dead zone, and the stamp moves with it; at every 8th poll the jitter has come back
 * to where it was, and the stamp moves anyway. With __cpad.pollStamp set, the stamp moves
 * at every poll with nothing new. __cpad.reads keeps each read the game's input layer made: its time,
 * the stamp it carried, and whether A was down. __cpad.markedAt is the first of those reads whose stamp
 * moved while no button or axis changed, the read after which the game dates this pad's presses
 * between its reads (src/input/padClock.ts).
 */
function chromeGamepad(P) {
  const phase = (performance.timeOrigin * 7.31) % P;
  const tick = (t) => Math.ceil((t - phase) / P) * P + phase;
  const events = [];
  let applied = 0;
  const buttons = new Array(17).fill(0);
  const axes = [0, 0, 0, 0];
  let stamp = NaN;
  let wobbleAt = -1;
  const reads = [];
  let prevRead = null;
  const add = (e) => {
    let i = events.length;
    while (i > applied && events[i - 1].t > e.t) i--;
    events.splice(i, 0, e);
  };
  const act = { playEffect: () => Promise.resolve('complete') };
  Object.defineProperty(Navigator.prototype, 'getGamepads', {
    configurable: true,
    value: () => {
      const now = performance.now();
      const last = Math.floor((now - phase) / P) * P + phase;
      if (Number.isNaN(stamp) || window.__cpad.pollStamp) stamp = Math.max(stamp || 0, last);
      while (applied < events.length && events[applied].t <= last) {
        const e = events[applied++];
        (e.axis ? axes : buttons)[e.i] = e.v;
        stamp = tick(e.t);
      }
      if (window.__cpad.wobble && last !== wobbleAt) {
        // The jitter flips the stick at each poll, except every 8th, where it went and came back
        // between polls: the pad's report moved, its value did not, and the stamp moves all the same.
        // So the stamp moves with nothing new whatever the game's reads line up with.
        const k = Math.round((last - phase) / P);
        const k0 = wobbleAt < 0 ? k - 1 : Math.round((wobbleAt - phase) / P);
        let flips = 0;
        for (let j = Math.max(k0 + 1, k - 4096); j <= k; j++) if (j % 8 !== 0) flips++;
        wobbleAt = last;
        if (flips % 2 === 1) axes[0] = axes[0] > 0 ? -1 / 256 : 1 / 256;
        stamp = Math.max(stamp, last);
      }
      // The game's own reads, told from other callers by the stack (the dev server keeps file names).
      if (/\/src\/input\/devices\.ts/.test(new Error().stack ?? '')) {
        const shown = `${buttons.join()};${axes.join()}`;
        // Timed as late as here: the game times a read just after this returns, so no earlier.
        const at = performance.now();
        if (prevRead && Number.isNaN(window.__cpad.markedAt) && stamp > prevRead.stamp && shown === prevRead.shown) window.__cpad.markedAt = at;
        prevRead = { stamp, shown };
        reads.push({ from: now, at, stamp, a: buttons[0] > 0.5 });
        // Trimmed by age, never inside the last minute, so a swing's reads (picked by time) stay whole.
        if (reads.length > 20000 && reads[0].at < at - 120000) {
          const k = reads.findIndex((x) => x.at >= at - 60000);
          reads.splice(0, k < 0 ? reads.length : k);
        }
      }
      return [{
        id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', index: 0, connected: true, mapping: 'standard', timestamp: stamp,
        buttons: buttons.map((v) => ({ pressed: v > 0.5, touched: v > 0, value: v })), axes: axes.slice(), vibrationActuator: act, hapticActuators: [],
      }, null, null, null];
    },
  });
  window.__cpad = {
    P,
    tick,
    wobble: false,
    pollStamp: false,
    reads,
    markedAt: NaN,
    press(i, at, holdMs = 60) {
      add({ t: at, i, v: 1 });
      add({ t: at + holdMs, i, v: 0 });
    },
    axis(i, v, at) {
      add({ t: at, i, v, axis: true });
    },
  };
}

/* ───────────── Helpers ───────────── */

class Check {
  constructor() {
    this.list = [];
  }
  ok(cond, what, detail) {
    this.list.push({ what, ok: !!cond, ...(detail === undefined ? {} : { detail }) });
    if (!cond) throw new Error(`${what}${detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  }
}

function makeHelpers(page, name, base, shots, fake, navs) {
  const sleep = (ms) => page.waitForTimeout(ms);
  const snap = () => page.evaluate(() => window.__game?.snapshot?.() ?? null);
  const pageError = () => page.evaluate(() => window.__ERROR__ ?? null);

  async function load(path, timeout = 120000) {
    const url = base + (fake ? path.replace(/^\/\??/, '/?scene=shell-fake&') : path);
    for (let attempt = 0; ; attempt++) {
      try {
        navs.expected++;
        const res = await page.goto(url, { waitUntil: 'load', timeout });
        if (res && !res.ok()) throw new Error(`${url} answered HTTP ${res.status()}`);
        await page.waitForFunction(() => window.__READY__ === true || typeof window.__ERROR__ === 'string', null, { timeout, polling: 50 });
        const err = await pageError();
        if (err) throw new Error(`page error: ${err}`);
        return;
      } catch (err) {
        if (attempt >= LOAD_RETRIES || !isReloadRace(err)) throw err;
        console.error(`e2e ${name}: page reloaded during load; retry ${attempt + 1}.`);
      }
    }
  }

  /** Open a page without waiting for it to be ready, to act while a round is still loading. */
  async function goto(path, timeout = 120000) {
    navs.expected++;
    const res = await page.goto(base + path, { waitUntil: 'load', timeout });
    if (res && !res.ok()) throw new Error(`${base + path} answered HTTP ${res.status()}`);
  }

  async function shot(step) {
    const file = join(SHOTS, `e2e-${name}-${step}.png`);
    await page.screenshot({ path: file });
    shots.push(`shots/e2e-${name}-${step}.png`);
  }

  /** Wait until the director reaches one of `stages`, then optionally pause it for a still shot. */
  async function waitStage(stages, { timeout = 60000, pause = false, holdMs = 0 } = {}) {
    const list = Array.isArray(stages) ? stages : [stages];
    try {
      await page.waitForFunction(
        ({ list, pause, holdMs }) => {
          if (typeof window.__ERROR__ === 'string') return true;
          const s = window.__game?.snapshot?.();
          if (!s || !list.includes(s.stage)) {
            window.__e2eSeen = 0;
            return false;
          }
          const now = performance.now();
          if (!window.__e2eSeen) window.__e2eSeen = now;
          if (now - window.__e2eSeen < holdMs) return false;
          window.__e2eSeen = 0;
          if (pause) window.__game.director.pause();
          return true;
        },
        { list, pause, holdMs },
        { timeout, polling: 'raf' },
      );
    } catch (err) {
      if (err?.name !== 'TimeoutError') throw err;
      const s = await snap();
      throw new Error(`timed out after ${timeout} ms waiting for stage ${list.join('|')}; now ${s?.stage ?? 'no snapshot'}${s?.error ? `, error ${s.error}` : ''}`);
    }
    const err = await pageError();
    if (err) throw new Error(`page error: ${err}`);
    return snap();
  }

  const resume = () => page.evaluate(() => window.__game.director.resume());
  const screen = () => page.evaluate(() => window.__game.ui.current());
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');

  /** Press `key` until the focused item's text matches. */
  async function focusText(match, key = 'ArrowDown', max = 20) {
    for (let i = 0; i < max; i++) {
      const t = await focused();
      if (match.test(t)) return t;
      await page.keyboard.press(key);
      await sleep(60);
    }
    throw new Error(`could not focus ${match}; focus is on "${await focused()}"`);
  }

  async function waitScreen(id, timeout = 10000) {
    await page.waitForFunction((id) => window.__game?.ui?.current() === id, id, { timeout, polling: 50 });
  }

  /** Press a key and hold it for at least one frame, so a polled input sees it. */
  async function tap(key, holdMs = 40) {
    await page.keyboard.down(key);
    await sleep(holdMs);
    await page.keyboard.up(key);
  }

  /**
   * A real 3-click swing with Space, timed off snapshot().swing: start, lock at `power`, release at the
   * line. Returns the swing state after the release.
   */
  async function threeClick(power = 0.85) {
    await page.keyboard.down('Space');
    await sleep(30);
    await page.keyboard.up('Space');
    await page.waitForFunction(
      (p) => {
        const sw = window.__game.snapshot()?.swing;
        return sw && (sw.phase === 'backswing' || sw.phase === 'forward') && sw.power >= p;
      },
      power,
      { timeout: 8000, polling: 'raf' },
    );
    await page.keyboard.down('Space');
    await sleep(20);
    await page.keyboard.up('Space');
    // The marker runs toward 0 at the line; press a touch early to cover the round trip.
    await page.waitForFunction(
      () => {
        const sw = window.__game.snapshot()?.swing;
        return !sw || sw.phase !== 'forward' || (typeof sw.marker === 'number' && sw.marker >= -0.35);
      },
      null,
      { timeout: 8000, polling: 'raf' },
    );
    await page.keyboard.down('Space');
    await sleep(20);
    await page.keyboard.up('Space');
  }

  const stageLog = () => page.evaluate(() => window.__e2e.stages.slice());

  /** Join, ready, and start one keyboard player in the Players lobby. */
  async function lobbyKeyboard() {
    await waitScreen('players');
    for (let i = 0; i < 3; i++) {
      await tap('Enter');
      await sleep(80);
    }
  }

  return { sleep, snap, load, goto, shot, waitStage, resume, screen, focused, focusText, waitScreen, tap, threeClick, stageLog, pageError, lobbyKeyboard };
}

/**
 * A request for course assets. The menu soundtrack streams from /assets/music/ by design
 * (AudioEngine.setMusic); the menus must still never pull a course's models, textures, or ground.
 */
function courseAsset(u) {
  const path = new URL(u).pathname;
  return path.startsWith('/assets/') && !path.startsWith('/assets/music/');
}

/** The order of distinct stages in a log, from index `from`. */
function stageOrder(log, from = 0) {
  const out = [];
  for (const e of log.slice(from)) if (out[out.length - 1] !== e.stage) out.push(e.stage);
  return out;
}

function inOrder(seq, wanted) {
  let i = 0;
  for (const s of seq) if (s === wanted[i]) i++;
  return i === wanted.length;
}

/** Reading the director's tick and preview stats (debug.aim(), debug.previewStats()). */
function tickHelpers(h, page) {
  const aim = () => page.evaluate(() => ({ ...window.__game.director.debug.aim(), setup: window.__game.snapshot().setup }));
  const stats = () => page.evaluate(() => window.__game.director.debug.previewStats());
  return {
    aim,
    stats,
    range: (a, b) => Math.hypot(b.x - a.x, b.z - a.z),
    brief: (a) => ({ tick: a.tick, solved: a.tickSolved, pending: a.solvePending, caddie: a.advicePower, pp: a.predictionPower, disc: a.setup?.discId }),
    /** No solve out and the preview drawn. */
    async settled(timeout = 10000) {
      try {
        await page.waitForFunction(() => {
          const a = window.__game.director.debug.aim();
          return !a.solvePending && a.prediction !== null && a.tick !== null;
        }, null, { timeout, polling: 50 });
      } catch (err) {
        const a = await aim();
        throw new Error(`the tick did not settle: ${JSON.stringify({ ...a, prediction: !!a.prediction })} (${err.message.split('\n')[0]})`);
      }
      await h.sleep(120);
    },
    /** Wait for a solve to land after `solves`, and nothing else out. */
    async solvedAfter(solves, timeout = 10000) {
      try {
        await page.waitForFunction((n) => {
          const d = window.__game.director.debug;
          return d.previewStats().solves > n && !d.aim().solvePending;
        }, solves, { timeout, polling: 50 });
      } catch (err) {
        const a = await aim();
        const st = await stats();
        throw new Error(`no solve landed after ${solves}: solves ${st.solves}, asked ${st.solveRequests}, aim ${JSON.stringify({ ...a, prediction: !!a.prediction })} (${err.message.split('\n')[0]})`);
      }
      await h.sleep(120);
      return (await aim()).setup.discId;
    },
  };
}

function summary(log) {
  const ms = log.map((x) => x.ms).sort((a, b) => a - b);
  const sims = log.map((x) => x.sims).sort((a, b) => a - b);
  const mid = (v) => (v.length ? v[Math.floor((v.length - 1) / 2)] : NaN);
  const r = (x) => Math.round(x * 100) / 100;
  return {
    n: log.length, msMedian: r(mid(ms)), msMax: r(ms[ms.length - 1] ?? NaN), simsMedian: mid(sims), simsMax: sims[sims.length - 1] ?? NaN,
    powers: log.map((x) => r(x.power)).join(' '),
  };
}

/* ───────────── Scenarios ───────────── */

const SCENARIOS = {
  /** Two casual bots play holes 1-3 of Cedar Hollow at 8x. */
  async autoplay({ h, c }) {
    await h.load('/?autoplay=casual,casual&course=cedar-hollow&holes=1-3&players=2&speed=8&seed=7', 180000);
    await h.waitStage('aim', { timeout: 60000, pause: true });
    await h.shot('1-aim');
    await h.resume();
    await h.waitStage('flight', { timeout: 60000, pause: true, holdMs: 120 });
    await h.shot('2-flight');
    await h.resume();
    await h.waitStage('outcome', { timeout: 60000, pause: true });
    await h.shot('3-outcome');
    await h.resume();
    await h.waitStage('holeSummary', { timeout: 240000, pause: true, holdMs: 200 });
    await h.shot('4-hole-summary');
    await h.resume();
    const end = await h.waitStage('results', { timeout: 480000, holdMs: 500 });
    await h.shot('5-results');
    c.ok(end.scores.length === 2, 'two players scored', end.scores);
    for (const [p, row] of end.scores.entries()) {
      c.ok(row.length === 3, `player ${p + 1} has three hole scores`, row);
      c.ok(row.every((n) => Number.isInteger(n) && n >= 1 && n <= 12), `player ${p + 1} scores are 1 to 12`, row);
    }
    c.ok((await h.screen()) === 'results', 'results screen is up');
    const rounds = await h.page.evaluate(() => window.__game.rounds);
    c.ok(rounds.over === 1, 'roundOver fired once', rounds);
  },

  /** Title, main, setup, players, and start, all by keyboard. No renderer and no course assets before the start. */
  async 'menus-keyboard'({ h, c, requests }) {
    await h.load('/');
    c.ok((await h.screen()) === 'title', 'title shows first');
    await h.shot('1-title');
    const early = await h.page.evaluate(() => ({ renderer: window.__game.rendererCreated, gl: window.__e2e.contexts() }));
    c.ok(!early.renderer && early.gl === 0, 'no renderer at the title', early);
    await h.tap('Enter');
    await h.waitScreen('main');
    await h.shot('2-main');
    await h.focusText(/^Play/);
    await h.tap('Enter');
    await h.waitScreen('setup');
    await h.sleep(300);
    await h.shot('3-setup');
    const before = await h.page.evaluate(() => ({ renderer: window.__game.rendererCreated, gl: window.__e2e.contexts() }));
    const assets = requests.filter(courseAsset);
    c.ok(assets.length === 0, 'no requests under /assets before a round', assets.slice(0, 5));
    c.ok(!before.renderer && before.gl === 0, 'no renderer in the menus', before);
    await h.focusText(/^Next: players/);
    await h.tap('Enter');
    await h.waitScreen('players');
    // Nobody is in until they press.
    const empty = await h.page.evaluate(() => document.querySelectorAll('.screen--players .slot.is-joined').length);
    c.ok(empty === 0, 'the lobby opens empty', empty);
    await h.tap('Enter');
    await h.sleep(120);
    await h.shot('4-players');
    const joined = await h.page.evaluate(() => [...document.querySelectorAll('.screen--players .slot.is-joined .slot__devtext')].map((e) => e.textContent));
    c.ok(joined.length === 1 && joined[0] === 'Keyboard', 'Enter joins the keyboard into slot one', joined);
    const lobbyAssets = requests.filter(courseAsset);
    c.ok(lobbyAssets.length === 0, 'no requests under /assets in the lobby', lobbyAssets.slice(0, 5));
    await h.tap('Enter');
    await h.sleep(80);
    c.ok((await h.screen()) === 'players', 'the press that readies does not start');
    await h.tap('Enter');
    await h.waitStage('aim', { timeout: 180000, holdMs: 300 });
    await h.shot('5-aim');
    c.ok((await h.screen()) === 'none', 'menus are gone during aim');
    const chip = await h.page.evaluate(() => document.querySelector('.hud-player__device')?.textContent ?? '');
    c.ok(chip === 'Keyboard', 'the player chip names the keyboard', chip);
    const after = requests.filter(courseAsset);
    if (!h.fake) c.ok(after.length > 0, 'course assets load once the round starts', after.length);
  },

  /** A human tee shot by quick-start with a real 3-click swing on Space. */
  async 'keyboard-throw'({ h, c }) {
    await h.load('/?quick=1&course=cedar-hollow&holes=1&seed=3', 180000);
    const s0 = await h.waitStage('aim', { holdMs: 1500 });
    await h.shot('1-aim');
    const mark = (await h.stageLog()).length;
    await h.threeClick(0.85);
    await h.waitStage(['flight'], { timeout: 15000, pause: true, holdMs: 400 });
    await h.shot('2-flight');
    await h.resume();
    await h.waitStage('outcome', { timeout: 60000, holdMs: 300 });
    await h.shot('3-outcome');
    const seq = stageOrder(await h.stageLog(), mark);
    c.ok(inOrder(seq, ['swing', 'throw', 'flight', 'outcome']), 'swing, throw, flight, outcome in order', seq);
    const out = await h.snap();
    c.ok(out.lastOutcome && typeof out.lastOutcome.distanceThrownM === 'number', 'an outcome was resolved', out.lastOutcome);
    await h.sleep(300);
    // The swing button never moves on: only Next (B, Enter, or a click on the hint) does.
    await h.tap('Space');
    await h.sleep(300);
    const stay = (await h.snap()).stage;
    c.ok(stay === 'outcome', 'Space does not move on from an outcome', stay);
    // Click Next, then at once the swing button, as a second player might: the new turn must not throw.
    await h.page.click('.hud-hints .hint--button', { timeout: 5000 });
    await h.sleep(60);
    await h.tap('Space');
    const next = await h.waitStage(['aim', 'holeSummary', 'intro', 'results'], { timeout: 30000 });
    c.ok(next.throwNumber > s0.throwNumber || next.stage !== 'aim' || next.playerIndex !== s0.playerIndex, 'a click on Next moved on to the next turn', next);
    if (next.stage === 'aim') {
      await h.sleep(400);
      const held = await h.snap();
      c.ok(held.stage === 'aim', 'a swing press just after Next did not start a throw', held.stage);
    }
    await h.shot('4-next');
  },

  /** A fake standard gamepad on pad0 with the analog mechanic. */
  async 'gamepad-analog'({ h, c }) {
    await h.load('/?quick=1&device=pad0&mechanic=analog&course=cedar-hollow&holes=1&seed=5', 180000);
    const s0 = await h.waitStage('aim', { holdMs: 400 });
    await h.shot('1-aim');
    const pad = (axes) => h.page.evaluate((a) => window.__pad.axes(a), axes);
    await pad([0.9, 0, 0, 0]);
    await h.sleep(450);
    await pad([0, 0, 0, 0]);
    await h.sleep(150);
    const s1 = await h.snap();
    const turned = Math.abs((s1.setup?.heading ?? 0) - (s0.setup?.heading ?? 0));
    c.ok(turned > 0.01, 'the left stick turned the aim', { before: s0.setup?.heading, after: s1.setup?.heading });
    await h.shot('2-aimed');
    const mark = (await h.stageLog()).length;
    // Pull the right stick down (back), let power climb, then push it up through the top.
    for (const y of [0.3, 0.6, 0.9, 1]) {
      await pad([0, 0, 0, y]);
      await h.sleep(30);
    }
    await h.page.waitForFunction(
      () => {
        const sw = window.__game.snapshot()?.swing;
        return sw && sw.power >= 0.8;
      },
      null,
      { timeout: 8000, polling: 'raf' },
    );
    await h.shot('3-pulled');
    for (const y of [0.5, 0, -0.5, -0.9, -1]) {
      await pad([0, 0, 0, y]);
      await h.sleep(25);
    }
    await h.sleep(80);
    await pad([0, 0, 0, 0]);
    await h.waitStage(['flight'], { timeout: 15000, pause: true, holdMs: 400 });
    await h.shot('4-flight');
    await h.resume();
    const seq = stageOrder(await h.stageLog(), mark);
    c.ok(inOrder(seq, ['swing', 'flight']), 'the analog swing threw the disc', seq);
    await h.waitStage('outcome', { timeout: 60000 });
  },

  /** An 8 m putt: the HUD shows a make chance, a 3-click putt goes, the hole ends within a few throws. */
  async putt({ h, c }) {
    await h.load('/?quick=1&startDistanceM=8&course=cedar-hollow&holes=1&seed=11', 180000);
    // Long enough for the camera to settle from the tee onto the putt.
    let s = await h.waitStage('aim', { holdMs: 2500 });
    await h.shot('1-aim');
    const make = await h.page.evaluate(() => {
      const el = document.querySelector('.hud-lie__make');
      return el && !el.hidden && getComputedStyle(el).display !== 'none' ? el.textContent : null;
    });
    c.ok(make && /Make chance \d+%/.test(make), 'the HUD shows a make chance', make);
    c.ok(s.setup?.shot === 'putt', 'the shot defaults to a putt', s.setup?.shot);
    let throws = 0;
    for (; throws < 5; throws++) {
      const power = await h.page.evaluate(() => {
        const t = window.__game.director?.debug?.aim?.().powerTarget;
        return typeof t === 'number' ? t : null;
      });
      await h.threeClick(power ?? 0.55);
      if (throws === 0) {
        await h.waitStage('flight', { timeout: 15000, pause: true, holdMs: 250 });
        await h.shot('2-putt');
        await h.resume();
      }
      s = await h.waitStage('outcome', { timeout: 60000, holdMs: 200 });
      if (throws === 0) await h.shot('3-outcome');
      if (s.lastOutcome?.holeScore != null) break;
      await h.sleep(250);
      await h.tap('Enter');
      // Past the new turn's swing guard, so the next Space swings.
      s = await h.waitStage(['aim', 'holeSummary', 'results'], { timeout: 30000, holdMs: 500 });
      if (s.stage !== 'aim') break;
    }
    c.ok(throws < 5, 'the hole ended within five putts', throws + 1);
  },

  /** Four bots, four golfers, one hole of stroke play. Turn order follows the rules. */
  async 'four-players'({ h, c }) {
    await h.load('/?autoplay=casual&players=4&golfers=bo,mara,kofi,dane&course=cedar-hollow&holes=1&mode=stroke&speed=8&seed=21', 180000);
    await h.waitStage('aim', { timeout: 60000, pause: true });
    await h.shot('1-first-tee');
    await h.resume();
    await h.waitStage(['holeSummary', 'results'], { timeout: 480000 });
    await h.shot('2-hole-summary');
    const end = await h.waitStage('results', { timeout: 120000, holdMs: 500 });
    await h.shot('3-results');
    const log = await h.stageLog();
    // Each throw is the first 'throw' (or 'flight') entry for a player and throw number.
    const turns = [];
    const seen = new Set();
    for (const e of log) {
      if (e.stage !== 'throw' && e.stage !== 'flight') continue;
      const k = `${e.hole}|${e.player}|${e.throwNumber}`;
      if (seen.has(k)) continue;
      seen.add(k);
      turns.push(e);
    }
    const tee = turns.slice(0, 4).map((t) => t.player);
    c.ok(JSON.stringify(tee) === '[0,1,2,3]', 'the first tee goes in config order', tee);
    // After the tee, the player farthest from the basket throws next.
    const left = [null, null, null, null];
    const done = [false, false, false, false];
    const outcomes = log.filter((e) => e.stage === 'outcome' && e.outcome);
    let oi = 0;
    const bad = [];
    for (const t of turns) {
      while (oi < outcomes.length && outcomes[oi].t < t.t) {
        const o = outcomes[oi++];
        left[o.player] = o.outcome.distanceLeftM;
        if (o.outcome.holeScore != null) done[o.player] = true;
      }
      if (t.throwNumber === 1 || left.some((v, i) => v === null && !done[i])) continue;
      const far = Math.max(...left.map((v, i) => (done[i] ? -1 : v)));
      if (left[t.player] < far - 0.05) bad.push({ player: t.player, left: [...left] });
    }
    c.ok(bad.length === 0, 'the farthest player throws next', bad.slice(0, 3));
    c.ok(end.scores.length === 4 && end.scores.every((r) => r.length === 1 && r[0] >= 1 && r[0] <= 12), 'four players scored the hole', end.scores);
    const rows = await h.page.evaluate(() => {
      const el = document.querySelector('section.screen--results');
      return el ? el.querySelectorAll('table.card tr.card__row').length : -1;
    });
    c.ok(rows === 4, 'the standings show four rows', rows);
  },

  /** Pause mid-aim, open settings, change graphics quality, resume. */
  async 'pause-settings'({ h, c }) {
    await h.load('/?quick=1&course=cedar-hollow&holes=1&seed=4', 180000);
    await h.waitStage('aim', { holdMs: 400 });
    await h.tap('Escape');
    await h.waitScreen('pause');
    const p = await h.snap();
    c.ok(p.paused, 'the director paused', p.paused);
    await h.shot('1-paused');
    await h.focusText(/^Settings/);
    await h.tap('Enter');
    await h.waitScreen('settings');
    const was = await h.page.evaluate(() => window.__game.settings.graphics);
    await h.focusText(/Graphics/);
    await h.tap(was === 'low' ? 'ArrowRight' : 'ArrowLeft');
    await h.sleep(200);
    const now = await h.page.evaluate(() => ({
      live: window.__game.settings.graphics,
      saved: JSON.parse(localStorage.getItem('ace-run:settings') ?? '{}').graphics,
    }));
    c.ok(now.live !== was && now.saved === now.live, 'graphics quality changed and saved', { was, ...now });
    await h.shot('2-settings');
    await h.tap('Escape');
    await h.waitScreen('pause');
    await h.tap('Escape');
    await h.waitScreen('none');
    await h.sleep(300);
    const r = await h.snap();
    c.ok(!r.paused && r.stage === 'aim', 'the round resumed at aim', { paused: r.paused, stage: r.stage });
    await h.shot('3-resumed');
    // Resume shuts the swing for a beat, so the press that chose it cannot throw.
    await h.sleep(200);
    await h.tap('Space');
    const sw = await h.waitStage('swing', { timeout: 5000 });
    c.ok(sw.stage === 'swing', 'the round carries on: a press starts the swing');
    // Esc is both pause and back (cancel). The Esc that closes the pause must not reach the swing.
    await h.tap('Escape');
    await h.waitScreen('pause');
    await h.tap('Escape');
    await h.waitScreen('none');
    await h.sleep(60);
    const kept = await h.snap();
    c.ok(kept.stage === 'swing' && kept.swing?.phase !== 'cancelled', 'Esc out of the pause leaves the swing alone', { stage: kept.stage, phase: kept.swing?.phase });
  },

  /**
   * The bar stops where you pressed (DESIGN §7). A key press is judged exactly at its event time. A
   * pad press (a pad polled every 4 ms, as Chrome's are) is judged at its Gamepad.timestamp, until the
   * game has seen that stamp move with nothing new (a stick that wobbles, or a stamp at every poll):
   * from then on, at the middle of the two reads around it. On the frame either press is handled the
   * bar rests at the judged value. The performance overlay's pad line says which.
   */
  async 'meter-press'({ h, c, page }) {
    await page.addInitScript(() => {
      localStorage.setItem('ace-run:settings', JSON.stringify({ fastPlay: true, graphics: 'low' }));
      // The meter's tracks as the HUD is given them, and the fill as drawn on the frame the lock is handled.
      const hook = () => {
        const hud = window.__game?.ui?.hud;
        if (!hud) return setTimeout(hook, 30);
        const update = hud.update.bind(hud);
        window.__tracks = { power: null, marker: null, result: null, lockFill: null, frames: [] };
        hud.update = (vm) => {
          const out = update(vm);
          const r = window.__tracks;
          if (vm.phase === 'swing' && vm.swing) {
            for (const k of ['power', 'marker']) {
              const t = vm.meterTracks?.[k];
              if (t) r[k] = t.keys.map((x) => ({ atMs: x.atMs, value: x.value }));
            }
            // The fill's right edge as a fraction of the track: a track-wide carrier moved by a share of
            // its own width, or (before it) a fill scaled from the track's left end.
            const carrier = document.querySelector('.hud-meter__carrier');
            const box = carrier ?? document.querySelector('.hud-meter__fill');
            const m = /matrix\(([^)]*)\)/.exec(getComputedStyle(box).transform);
            const fill = !m ? NaN : carrier ? Number(m[1].split(',')[4]) / parseFloat(getComputedStyle(carrier).width) : Number(m[1].split(',')[0]);
            const n = /matrix\(([^)]*)\)/.exec(getComputedStyle(document.querySelector('.hud-meter__run')).transform);
            r.frames.push({ phase: vm.swing.phase, fill, needle: n ? Number(n[1].split(',')[4]) : NaN, carrier: !!carrier });
            if (vm.swing.lockedPower !== null && r.lockFill === null) {
              const f = r.frames[r.frames.length - 1];
              r.lockFill = { fill: f.fill, carrier: f.carrier, locked: vm.swing.lockedPower };
            }
            if (vm.swing.result && !r.result) r.result = { ...vm.swing.result };
          }
          return out;
        };
      };
      hook();
    });
    const URL = '/?quick=1&mode=practice&course=cedar-hollow&holes=1&seed=3&difficulty=amateur&speed=8';
    // The power track's ends (src/ui/meter.ts): the fill's fraction of the track at power p.
    const TRACK_MIN = -0.24;
    const TRACK_MAX = 1.15;
    const fillAt = (p, carrier) => (carrier ? Math.min(1, Math.max(0, (p - TRACK_MIN) / (TRACK_MAX - TRACK_MIN))) : p / TRACK_MAX);

    /** One 3-click swing: each press on the pad's poll grid, or a key event, so its date is known exactly. */
    const swing = (pad, lockAt, releaseOffMs) => page.evaluate(async ([pad, lockAt, releaseOffMs]) => {
      const from = performance.now() - 500;
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const until = async (f, ms = 15000) => {
        const end = performance.now() + ms;
        while (!f()) {
          if (performance.now() > end) throw new Error(`swing: timed out at ${window.__game.snapshot().stage}`);
          await frame();
        }
      };
      const press = async (afterMs) => {
        if (pad) {
          const at = window.__cpad.tick(performance.now() + afterMs);
          window.__cpad.press(0, at, 60);
          return at;
        }
        await new Promise((r) => setTimeout(r, afterMs));
        const e = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true });
        window.dispatchEvent(e);
        setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true })), 50);
        return e.timeStamp;
      };
      const snap = () => window.__game.snapshot();
      const r = window.__tracks;
      r.power = r.marker = r.result = r.lockFill = null;
      r.frames = [];
      const t0 = await press(5);
      await until(() => snap().swing?.phase === 'backswing' && r.power);
      await until(() => snap().swing.power >= lockAt);
      const t1 = await press(7);
      await until(() => snap().swing?.phase !== 'backswing' && r.marker);
      const marker = r.marker;
      const t2 = await press(Math.max(20, marker[1].atMs + releaseOffMs - performance.now()));
      await until(() => r.result);
      // A few frames of rest after the release.
      for (let k = 0; k < 4; k++) await frame();
      const judged = window.__game.director.debug.judgedPresses();
      const reads = pad ? window.__cpad.reads.filter((x) => x.at >= from) : [];
      const markedAt = pad ? window.__cpad.markedAt : NaN;
      return { t0, t1, t2, power: r.power, marker, judged, result: r.result, lockFill: r.lockFill, frames: r.frames.slice(), reads, markedAt };
    }, [pad, lockAt, releaseOffMs]);
    /**
     * What the game should judge a pad press at, from its reads: the first read that showed it carries
     * a stamp; if that stamp moved and lies after the read before, the press is at the stamp, unless the
     * pad was marked by then, when it is at the middle of the two reads. The game times each read a
     * little after these are logged, so a stamp just past the read before (within EDGE_MS) may fall
     * on either side of the game's own time for it: `alt` is then the other answer. A poll that lands
     * while the read before is under way is stamped before that read's time but was not in it: the
     * game, as the liked build did, then dates the press between the reads.
     */
    const EDGE_MS = 2;
    const dated = (reads, t, markedAt) => {
      const k = reads.findIndex((x, i) => i > 0 && x.at >= t && x.a && !reads[i - 1].a);
      if (k <= 0) return { at: NaN, by: 'unseen' };
      const [p, x] = [reads[k - 1], reads[k]];
      const mid = (p.at + x.at) / 2;
      const marked = markedAt <= p.at;
      if (!marked && x.stamp !== p.stamp && x.stamp > p.at && x.stamp <= x.at) {
        return { at: x.stamp, by: 'stamp', alt: x.stamp - p.at < EDGE_MS ? mid : undefined };
      }
      if (!marked && x.stamp !== p.stamp && x.stamp > p.from && x.stamp <= p.at) return { at: mid, by: 'stamp at the read before' };
      return { at: mid, by: 'reads' };
    };
    const trackAt = (keys, ms) => {
      if (!(ms > keys[0].atMs)) return keys[0].value;
      for (let i = 1; i < keys.length; i++) if (ms < keys[i].atMs) return keys[i - 1].value + ((ms - keys[i - 1].atMs) / (keys[i].atMs - keys[i - 1].atMs)) * (keys[i].value - keys[i - 1].value);
      return keys[keys.length - 1].value;
    };
    /** `by`: how a pad's presses should be dated ('stamp' or 'reads'); null for the keyboard, at its event. */
    const check = (label, r, by) => {
      const j = r.judged;
      const ts = { start: r.t0, lock: r.t1, release: r.t2 };
      const want = {};
      const how = {};
      const judgedAt = { start: j.startAtMs, lock: j.lockAtMs, release: j.releaseAtMs };
      const off = {};
      // The game times a read just after it, so a date between reads may sit a hair later than these.
      const tolFor = (b) => (b === 'reads' ? 1 : 1e-3);
      for (const [k, t] of Object.entries(ts)) {
        const d = by ? dated(r.reads, t, r.markedAt) : { at: t, by: 'event' };
        // A stamp at the edge of the read before: the game's answer may be either, so take the one it gave.
        const useAlt = d.alt !== undefined && !(Math.abs(judgedAt[k] - d.at) < tolFor('stamp')) && Math.abs(judgedAt[k] - d.alt) < tolFor('reads');
        want[k] = useAlt ? d.alt : d.at;
        how[k] = useAlt ? 'stamp at the read before' : d.by;
        off[k] = judgedAt[k] - want[k];
      }
      const ok = Object.keys(ts).every((k) => Math.abs(off[k]) < tolFor(how[k] === 'stamp' || how[k] === 'event' ? 'stamp' : 'reads'));
      c.ok(ok, `${label}: each press is judged as the game's reads date it`, { off, how });
      const fits = (v) => v === by || (by === 'stamp' && v === 'stamp at the read before');
      if (by) c.ok(Object.values(how).every(fits), `${label}: each press is dated ${by === 'stamp' ? 'at its stamp' : 'between the reads around it'}`, how);
      // On a quiet pad the stamp is the press's own poll.
      if (by === 'stamp') c.ok(Object.entries(ts).every(([k, t]) => how[k] !== 'stamp' || Math.abs(want[k] - t) < 1e-3), `${label}: and that stamp is the press's date`, { want, ts });
      // The locked power is the power track's value at the judged lock, and the forward run starts there.
      const climbPerMs = (r.power[1].value - r.power[0].value) / (r.power[1].atMs - r.power[0].atMs);
      const lockOffMs = (r.lockFill.locked - trackAt(r.power, j.lockAtMs)) / climbPerMs;
      c.ok(Math.abs(lockOffMs) < 1e-3 && Math.abs(r.marker[0].atMs - j.lockAtMs) < 1e-3, `${label}: the locked power is the track's at the judged press`, { lockOffMs, run: r.marker[0].atMs - j.lockAtMs });
      const goodMs = (r.marker[2].atMs - r.marker[1].atMs) / 1.5;
      const missOff = r.result.timing * goodMs - (j.releaseAtMs - r.marker[1].atMs);
      c.ok(Math.abs(missOff) < 1e-3, `${label}: the release's timing is the run track's at the judged press`, { missOff });
      // The bar rests at the judged value on the frame the press is handled, and stays there.
      c.ok(Math.abs(r.lockFill.fill - fillAt(r.lockFill.locked, r.lockFill.carrier)) < 1e-5, `${label}: the fill rests at the locked power on the lock's frame`, r.lockFill);
      const fwd = r.frames.filter((f) => f.phase !== 'backswing');
      c.ok(fwd.every((f) => Math.abs(f.fill - fwd[0].fill) < 1e-6), `${label}: and does not move after it`, { frames: fwd.length, min: Math.min(...fwd.map((f) => f.fill)), max: Math.max(...fwd.map((f) => f.fill)) });
      const done = r.frames.filter((f) => f.phase === 'done');
      c.ok(done.length >= 2 && done.every((f) => Math.abs(f.needle - done[0].needle) < 1e-3), `${label}: the needle rests from the release's frame`, done.map((f) => f.needle));
    };
    const plans = [[0.45, -40], [0.7, 15], [0.85, 0], [0.6, 60]];

    const SHOT = { pad: '1-pad', keyboard: '2-keyboard', 'wobbling pad': '3-wobbling-pad', 'poll-stamping pad': '4-poll-stamping-pad' };
    const padLine = () => page.evaluate(() => [...document.querySelectorAll('.perf__line')].map((e) => e.textContent).find((t) => t.startsWith('Pad press')) ?? '');
    for (const kind of ['pad', 'wobbling pad', 'poll-stamping pad', 'keyboard']) {
      const pad = kind !== 'keyboard';
      const dev = pad ? 'pad0' : 'kbm';
      await h.load(`${URL}&device=${dev}&perf=1`, 180000);
      await h.waitStage('aim', { holdMs: 600 });
      if (kind === 'wobbling pad') await page.evaluate(() => { window.__cpad.wobble = true; });
      if (kind === 'poll-stamping pad') await page.evaluate(() => { window.__cpad.pollStamp = true; });
      const marks = kind === 'wobbling pad' || kind === 'poll-stamping pad';
      if (marks) {
        // The mark comes from the first read whose stamp moved with nothing new.
        const markedAt = await page.evaluate(async () => {
          const end = performance.now() + 10000;
          while (Number.isNaN(window.__cpad.markedAt) && performance.now() < end) await new Promise((r) => setTimeout(r, 20));
          return window.__cpad.markedAt;
        });
        c.ok(Number.isFinite(markedAt), `${kind}: the game saw its stamp move with nothing new`, { markedAt });
      }
      for (let i = 0; i < plans.length; i++) {
        const r = await swing(pad, ...plans[i]);
        check(`${kind} ${i + 1}`, r, pad ? (marks ? 'reads' : 'stamp') : null);
        if (pad && !marks) c.ok(Number.isNaN(r.markedAt), `${kind} ${i + 1}: a pad whose stamp moves only with input stays dated at its stamp`, { markedAt: r.markedAt });
        // The shot is taken in a paused outcome: on a busy machine a shot outlasts the outcome's 1.5 s
        // hold, which then moves on unseen.
        await h.waitStage('outcome', { timeout: 60000, pause: i === 0 });
        if (i === 0) {
          await h.shot(SHOT[kind]);
          await h.resume();
        }
        await h.sleep(150);
        // Retry from the same tee: View held on the pad, R on the keyboard.
        if (pad) await page.evaluate(() => window.__cpad.press(8, window.__cpad.tick(performance.now() + 6), 750));
        else await h.tap('KeyR');
        await h.waitStage('aim', { timeout: 30000, holdMs: 450 });
      }
      // The overlay (refreshed four times a second) speaks of the last device used.
      await h.sleep(300);
      const line = await padLine();
      const want = !pad ? '' : marks ? 'Pad press between reads (stamp moves without input)' : 'Pad press at its stamp';
      c.ok(pad ? line.startsWith(want) : line === '', `${kind}: the performance overlay says what the presses are dated by`, line);
    }
  },

  /** Short bot rounds of match play and skins finish with a sensible results screen. */
  async modes({ h, c }) {
    for (const [mode, seed] of [['match', 31], ['skins', 44]]) {
      await h.load(`/?autoplay=casual,skilled&players=2&mode=${mode}&course=cedar-hollow&holes=1-2&speed=8&seed=${seed}`, 180000);
      const end = await h.waitStage('results', { timeout: 480000, holdMs: 600 });
      await h.shot(`${mode}-results`);
      c.ok(end.scores.every((r) => r.length === 2), `${mode}: both holes scored`, end.scores);
      const text = await h.page.evaluate(() => document.querySelector('section.screen--results')?.textContent ?? '');
      const want = mode === 'match' ? /(\d+ UP|AS|All square|halved|wins)/i : /skin/i;
      c.ok(want.test(text), `${mode}: results mention the ${mode} standing`, text.slice(0, 200));
      const winner = await h.page.evaluate(() => document.querySelector('section.screen--results .results__winner')?.textContent?.trim() ?? '');
      c.ok(/Player \d/.test(winner), `${mode}: results carry a winner line`, winner);
    }
  },

  /**
   * Four pads join the lobby in a scrambled order and each picks a different golfer with its own
   * buttons. The round binds each golfer to the pad that picked it: only the current player's pad
   * moves the aim, and the pad whose turn starts is the one that buzzes.
   */
  async lobby({ h, c }) {
    // Fast play skips the flyover; rumble is on by default but say so.
    await h.page.addInitScript(() => localStorage.setItem('ace-run:settings', JSON.stringify({ fastPlay: true, rumble: true })));
    await h.load('/');
    await h.tap('Enter');
    await h.waitScreen('main');
    await h.focusText(/^Play/);
    await h.tap('Enter');
    await h.waitScreen('setup');
    await h.focusText(/^Next: players/);
    await h.tap('Enter');
    await h.waitScreen('players');
    await h.page.evaluate(() => {
      window.__cfgs = [];
      window.__game.ui.on('startRound', (cfg) => window.__cfgs.push(JSON.parse(JSON.stringify(cfg))));
    });
    const btn = (p, b, down) => h.page.evaluate(([p, b, down]) => window.__pads.button(p, b, down), [p, b, down]);
    const press = async (p, b) => {
      await btn(p, b, true);
      await h.sleep(70);
      await btn(p, b, false);
      await h.sleep(70);
    };
    const A = 0;
    const RIGHT = 15;
    const slots = () =>
      h.page.evaluate(() =>
        [...document.querySelectorAll('.screen--players .slot')].map((el) => ({
          joined: el.classList.contains('is-joined'),
          ready: el.classList.contains('is-ready'),
          device: el.querySelector('.slot__devtext')?.textContent ?? '',
          golfer: el.querySelector('.slot__card')?.dataset.golfer ?? '',
        })),
      );
    const rumbles = () => h.page.evaluate(() => window.__pads.rumbles.slice());

    const order = [2, 0, 3, 1];
    for (const p of order) await press(p, A);
    let s = await slots();
    c.ok(s.map((x) => x.device).join() === 'Controller 3,Controller 1,Controller 4,Controller 2', 'pads join in press order, each slot naming its pad', s.map((x) => x.device));
    const joinBuzz = (await rumbles()).map((r) => r.pad);
    c.ok([0, 1, 2, 3].every((p) => joinBuzz.filter((x) => x === p).length === 1), 'each pad buzzed once on joining', joinBuzz);

    // Each pad steps its own golfer; nothing else may move.
    for (const [n, p] of order.entries()) {
      for (let k = 0; k <= n; k++) {
        const before = (await slots()).map((x) => x.golfer);
        await press(p, RIGHT);
        const after = (await slots()).map((x) => x.golfer);
        const moved = after.map((g, j) => g !== before[j]);
        c.ok(moved.every((m, j) => m === (j === n)), `pad${p} moved only slot ${n + 1}`, { before, after });
      }
    }
    const picks = (await slots()).map((x) => x.golfer);
    c.ok(new Set(picks).size === 4, 'four different golfers', picks);
    await h.shot('1-picked');

    for (const p of order) await press(p, A);
    s = await slots();
    c.ok(s.every((x) => x.ready), 'everyone is ready', s.map((x) => x.ready));
    const early = await h.page.evaluate(() => ({ screen: window.__game.ui.current(), starts: window.__cfgs.length }));
    c.ok(early.screen === 'players' && early.starts === 0, 'the press that readied the last player did not start', early);
    await h.shot('2-ready');
    await h.page.evaluate(() => (window.__pads.rumbles.length = 0));
    await press(3, A);
    const cfgs = await h.page.evaluate(() => window.__cfgs);
    c.ok(cfgs.length === 1, 'one confirm started one round', cfgs.length);
    const cfg = cfgs[0];
    c.ok(cfg.players.map((p) => p.device).join() === 'pad2,pad0,pad3,pad1', 'players in slot order, each on the pad that joined it', cfg.players.map((p) => p.device));
    c.ok(cfg.players.map((p) => p.golferId).join() === picks.join(), 'each golfer is bound to the pad that picked it', cfg.players.map((p) => p.golferId));

    // Player 1 is up on pad2. Another pad's stick must not move the aim; pad2's must.
    const s0 = await h.waitStage('aim', { timeout: 180000, holdMs: 600 });
    c.ok(s0.playerIndex === 0, 'player one is up', s0.playerIndex);
    await h.shot('3-first-turn');
    const chip = await h.page.evaluate(() => document.querySelector('.hud-player__device')?.textContent ?? '');
    c.ok(chip === 'Controller 3', 'the player chip names the pad that plays the turn', chip);
    let buzz = (await rumbles()).map((r) => r.pad);
    c.ok(buzz.includes(2) && buzz.every((p) => p === 2), 'only pad2 buzzed when its turn started', buzz);
    const heading = async () => (await h.snap()).setup?.heading ?? NaN;
    const h0 = await heading();
    for (const p of [0, 1, 3]) {
      await h.page.evaluate((p) => window.__pads.axes(p, [0.9, 0, 0, 0]), p);
      await h.sleep(350);
      await h.page.evaluate((p) => window.__pads.axes(p, [0, 0, 0, 0]), p);
    }
    await h.sleep(150);
    const h1 = await heading();
    c.ok(Math.abs(h1 - h0) < 1e-9, 'other pads do not move the aim', { h0, h1 });
    await h.page.evaluate(() => window.__pads.axes(2, [0.9, 0, 0, 0]));
    await h.sleep(450);
    await h.page.evaluate(() => window.__pads.axes(2, [0, 0, 0, 0]));
    await h.sleep(150);
    const h2 = await heading();
    c.ok(Math.abs(h2 - h1) > 0.01, 'the pad whose turn it is moves the aim', { h1, h2 });

    // Throw with pad2's A, three clicks, then the turn passes to player 2 on pad0.
    const mark = (await rumbles()).length;
    await press(2, A);
    await h.page.waitForFunction(() => (window.__game.snapshot()?.swing?.power ?? 0) >= 0.7, null, { timeout: 8000, polling: 'raf' });
    await press(2, A);
    await h.page.waitForFunction(
      () => {
        const sw = window.__game.snapshot()?.swing;
        return !sw || sw.phase !== 'forward' || (typeof sw.marker === 'number' && sw.marker >= -0.35);
      },
      null,
      { timeout: 8000, polling: 'raf' },
    );
    await press(2, A);
    await h.waitStage('flight', { timeout: 15000 });
    await h.page.waitForFunction(() => {
      const s = window.__game.snapshot();
      return s?.stage === 'aim' && s.playerIndex === 1;
    }, null, { timeout: 60000, polling: 50 });
    await h.sleep(300);
    await h.shot('4-second-turn');
    buzz = (await rumbles()).slice(mark).map((r) => r.pad);
    c.ok(buzz.includes(0) && !buzz.includes(1) && !buzz.includes(3), 'pad0 buzzed when its turn started, and no one else but the thrower', buzz);
    const chip2 = await h.page.evaluate(() => document.querySelector('.hud-player__device')?.textContent ?? '');
    c.ok(chip2 === 'Controller 1', 'the chip follows the turn to pad0', chip2);
  },

  /**
   * The only player's pad drops while the round loads, and again while the hole summary is up. A drop
   * there is said, not paused on: the pause menu's Resume could not bring either screen back, and the
   * round would freeze (loading) or never reach hole 2 (summary).
   */
  async 'pad-drop'({ h, c, page }) {
    const A = 0;
    const B = 1;
    const MENU = 9;
    const press = async (b) => {
      await page.evaluate((b) => window.__pads.button(0, b, true), b);
      await h.sleep(70);
      await page.evaluate((b) => window.__pads.button(0, b, false), b);
      await h.sleep(50);
    };
    const state = async () => ({ ...(await h.snap()), screen: await h.screen() });
    const callouts = () => page.evaluate(() => [...document.querySelectorAll('.callouts .callout__text')].map((n) => n.textContent));

    await h.goto('/?quick=1&device=pad0&course=saltgrass-links&holes=1-2&startDistanceM=2&gimme=5&seed=3');
    // The seats exist once the renderer is up; the hole is still building behind the bar.
    await page.waitForFunction(() => (window.__game?.director?.seats?.length ?? 0) > 0 && window.__game.snapshot().stage === 'loading', null, { timeout: 120000, polling: 'raf' });
    await page.evaluate(() => window.__pads.drop(0));
    await h.sleep(300);
    let s = await state();
    c.ok(!s.paused && s.screen === 'loading', 'a drop while loading leaves the loading screen up and the round unpaused', { paused: s.paused, screen: s.screen, stage: s.stage });
    s = await h.waitStage(['intro', 'aim'], { timeout: 180000, holdMs: 300 });
    s = await state();
    c.ok(!s.paused && s.screen === 'none', 'the round starts live after loading', { paused: s.paused, screen: s.screen, stage: s.stage });
    await h.tap('Escape');
    await h.waitScreen('pause');
    c.ok((await h.snap()).paused, 'Esc pauses as usual');
    await h.tap('Escape');
    await h.waitScreen('none');
    await page.evaluate(() => window.__pads.restore(0));
    await h.sleep(300);
    await press(MENU);
    await h.waitScreen('pause');
    c.ok((await h.snap()).paused, 'the pad\'s Menu pauses as usual once it is back');
    await h.tap('Escape');
    await h.waitScreen('none');
    await h.shot('1-live');

    // Hole 1 from 2 m: a putt with A, A, A, and Next with B, until the summary is up.
    for (let n = 0; n < 6 && (await h.snap()).stage !== 'holeSummary'; n++) {
      s = await h.waitStage(['intro', 'aim', 'outcome', 'holeSummary'], { timeout: 60000, holdMs: 500 });
      if (s.stage === 'intro' || s.stage === 'outcome') {
        await press(B);
        continue;
      }
      if (s.stage !== 'aim') continue;
      const power = await page.evaluate(() => window.__game.director.debug.aim().powerTarget);
      await press(A);
      await page.waitForFunction((p) => (window.__game.snapshot()?.swing?.power ?? 0) >= p, Math.min(0.95, power), { timeout: 8000, polling: 'raf' });
      await press(A);
      await page.waitForFunction(() => { const sw = window.__game.snapshot()?.swing; return !sw || sw.phase !== 'forward' || (typeof sw.marker === 'number' && sw.marker >= -0.35); }, null, { timeout: 8000, polling: 'raf' });
      await press(A);
      await h.waitStage('outcome', { timeout: 60000, holdMs: 400 });
    }
    await h.waitScreen('holeSummary', 30000);
    await h.sleep(400);
    await page.evaluate(() => window.__pads.drop(0));
    await h.sleep(400);
    s = await state();
    const said = await callouts();
    c.ok(s.stage === 'holeSummary' && s.screen === 'holeSummary' && !s.paused, 'a drop on the hole summary leaves the summary up', { stage: s.stage, screen: s.screen, paused: s.paused });
    c.ok(said.includes('Controller 1 dropped.'), 'and says which controller dropped', said);
    await h.shot('2-summary-drop');
    await page.evaluate(() => window.__pads.restore(0));
    await h.sleep(300);
    await h.focusText(/^Continue/, 'ArrowRight');
    await h.tap('Enter');
    s = await h.waitStage(['intro', 'aim'], { timeout: 60000, holdMs: 200 });
    c.ok(s.holeIndex === 1 && !s.paused, 'Continue starts hole 2', { holeIndex: s.holeIndex, stage: s.stage, paused: s.paused });
  },

  /**
   * The power tick and the preview fit the disc and shape in hand (DESIGN §8). On Amateur a new disc
   * gets a solved tick whose preview rests at the caddie's target range, and the caddie's reset
   * brings the caddie's power back. A hyzer step solves again; a 5° turn does not. On Tour the kept
   * disc's tick is solved at the next lie and the landing ring is flown at it. A putt with a new
   * launch gets a new tick and loses the make chance.
   */
  async 'caddie-tick'({ h, c, page }) {
    const T = tickHelpers(h, page);
    const deg = (r) => (r * 180) / Math.PI;

    // Amateur, tee of hole 1: the caddie's own shot.
    await h.load('/?quick=1&course=cedar-hollow&holes=1-2&seed=3&difficulty=amateur', 180000);
    await h.waitStage('aim', { holdMs: 800 });
    let a = await T.aim();
    c.ok(a.adviceTarget && a.advicePower !== null, 'the caddie names a target and a power', { target: a.adviceTarget, power: a.advicePower });
    c.ok(a.tick === a.advicePower && !a.tickSolved && !a.solvePending, 'the first tick is the caddie\'s power', T.brief(a));
    await T.settled();
    a = await T.aim();
    c.ok(a.predictionPower === a.advicePower, 'the preview flies the caddie\'s shot', T.brief(a));
    await h.shot('1-caddie');

    // A new disc: the tick moves to the power that gets it to the target's range.
    let before = await T.stats();
    await h.tap('KeyE');
    const disc = await T.solvedAfter(before.solves);
    a = await T.aim();
    const R = T.range(a.lie, a.adviceTarget);
    const got = T.range(a.lie, a.prediction.rest);
    const bound = a.tick <= 0.05 + 1e-9 || a.tick >= 1 - 1e-9;
    c.ok(a.setup.discId !== a.adviceSetup.discId && a.tickSolved && a.tick !== a.advicePower, 'a new disc gets its own tick', T.brief(a));
    c.ok(a.predictionPower === a.tick, 'the preview flies the new tick', T.brief(a));
    c.ok(bound || Math.abs(got - R) <= Math.max(3, 0.04 * R), 'the preview rests at the target\'s range', { R, got, tick: a.tick, disc });
    await h.shot('2-new-disc');

    // Caddie reset: the caddie's power, exactly, and its preview, with no solve.
    before = await T.stats();
    await h.tap('KeyC');
    await h.sleep(400);
    await T.settled();
    a = await T.aim();
    const after = await T.stats();
    c.ok(a.tick === a.advicePower && !a.tickSolved && a.setup.discId === a.adviceSetup.discId, 'reset returns the caddie\'s power exactly', T.brief(a));
    c.ok(after.solveRequests === before.solveRequests && a.predictionPower === a.advicePower, 'reset solves nothing and previews the caddie\'s shot', { before: before.solveRequests, after: after.solveRequests, pp: a.predictionPower });

    // A hyzer step solves again.
    before = await T.stats();
    await h.tap('BracketRight');
    await T.solvedAfter(before.solves);
    a = await T.aim();
    c.ok(a.tickSolved && a.setup.hyzerDeg > a.adviceSetup.hyzerDeg, 'a hyzer step solves the tick again', { ...T.brief(a), hyzer: a.setup.hyzerDeg, caddieHyzer: a.adviceSetup.hyzerDeg });
    const hyzerTick = a.tick;

    // Turning five degrees re-flies the preview at the same tick, with no solve.
    before = await T.stats();
    const h0 = a.setup.heading;
    const rest0 = a.prediction.rest;
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyD');
    await page.waitForFunction((h0) => Math.abs(window.__game.snapshot().setup.heading - h0) >= (5 * Math.PI) / 180, h0, { timeout: 5000, polling: 'raf' });
    await page.keyboard.up('KeyD');
    await page.keyboard.up('ShiftLeft');
    await h.sleep(500);
    await T.settled();
    a = await T.aim();
    const turned = deg(Math.abs(a.setup.heading - h0));
    const st = await T.stats();
    c.ok(turned >= 5 && turned < 10, 'the aim turned five degrees', turned);
    c.ok(st.solveRequests === before.solveRequests && a.tick === hyzerTick && a.tickSolved, 'a five-degree turn does not solve again', { before: before.solveRequests, after: st.solveRequests, tick: a.tick, hyzerTick });
    c.ok(a.predictionPower === a.tick && (a.prediction.rest.x !== rest0.x || a.prediction.rest.z !== rest0.z), 'the preview re-flew at the current tick', { rest0, rest: a.prediction.rest });
    c.ok(st.mainThread === 0, 'no preview or solve ran on the main thread', st.mainThread);

    // Tour: throw a disc the caddie did not pick; at the next lie the tick is solved for it.
    await h.load('/?quick=1&course=cedar-hollow&holes=1-2&seed=3&difficulty=tour', 180000);
    await h.waitStage('aim', { holdMs: 800 });
    await T.settled();
    a = await T.aim();
    c.ok(a.tick === a.advicePower, 'Tour starts the hole on the caddie\'s shot', T.brief(a));
    // Two discs faster than the caddie's pick, thrown soft: the next lie is well short of the basket,
    // where the caddie wants something slower than the kept disc.
    before = await T.stats();
    await h.tap('KeyE');
    await h.sleep(150);
    await h.tap('KeyE');
    await T.solvedAfter(before.solves);
    a = await T.aim();
    const kept = a.setup.discId;
    c.ok(kept !== a.adviceSetup.discId && a.tickSolved, 'the player picks another disc, and its tick is solved', { kept, caddie: a.adviceSetup.discId, tick: a.tick });
    await h.threeClick(0.45);
    await h.waitStage('outcome', { timeout: 60000, holdMs: 300 });
    // Watch the ticks the HUD is given from here on.
    await page.evaluate(() => {
      const hud = window.__game.ui.hud;
      const update = hud.update.bind(hud);
      window.__hudTicks = [];
      hud.update = (vm) => {
        if (vm.phase === 'aim') window.__hudTicks.push({ throwNumber: vm.player.throwNumber, tick: vm.powerTarget });
        return update(vm);
      };
    });
    await h.sleep(250);
    await h.tap('Enter');
    let s = await h.waitStage(['aim', 'holeSummary'], { timeout: 30000, holdMs: 300 });
    c.ok(s.stage === 'aim' && s.throwNumber === 2, 'the next lie is up', { stage: s.stage, throwNumber: s.throwNumber });
    await T.settled();
    a = await T.aim();
    c.ok(a.setup.discId === kept && a.adviceSetup.discId !== kept, 'Tour keeps the player\'s disc, and the caddie picks another', { kept, setup: a.setup.discId, caddie: a.adviceSetup.discId });
    c.ok(a.tickSolved && a.tick !== null && a.tick !== a.advicePower, 'the tick is solved for the kept disc', T.brief(a));
    c.ok(a.predictionPower === a.tick && a.prediction, 'the landing ring is flown at the tick', T.brief(a));
    const hudTicks = (await page.evaluate(() => window.__hudTicks)).filter((x) => x.throwNumber === 2);
    const firstSet = hudTicks.findIndex((x) => x.tick !== null);
    c.ok(hudTicks.length > 0 && hudTicks[0].tick === null && firstSet > 0 && hudTicks.slice(firstSet).every((x) => x.tick === a.tick),
      'the HUD shows no tick until the solve lands, then the solved one', { frames: hudTicks.length, nullFrames: firstSet, tick: a.tick });
    await h.shot('3-tour-kept');

    // A putt with a new launch: a new tick, and no make chance.
    await h.load('/?quick=1&startDistanceM=8&course=cedar-hollow&holes=1&seed=11', 180000);
    await h.waitStage('aim', { holdMs: 1500 });
    await T.settled();
    a = await T.aim();
    const makeShown = () => page.evaluate(() => {
      const el = document.querySelector('.hud-lie__make');
      return !!el && !el.hidden && getComputedStyle(el).display !== 'none' && /Make chance/.test(el.textContent ?? '');
    });
    c.ok(a.setup.shot === 'putt' && a.makeChance !== null && (await makeShown()), 'the solved putt shows its make chance', { shot: a.setup.shot, make: a.makeChance });
    before = await T.stats();
    await h.tap('ArrowUp');
    await T.solvedAfter(before.solves);
    await h.sleep(150);
    a = await T.aim();
    c.ok(a.tickSolved && a.tick !== a.advicePower && a.predictionPower === a.tick, 'a new launch gets a new tick', T.brief(a));
    c.ok(a.makeChance === null && !(await makeShown()), 'and the make chance is hidden', { make: a.makeChance });
    await h.shot('4-putt-launch');
    await h.tap('KeyC');
    await h.sleep(300);
    a = await T.aim();
    c.ok(a.tick === a.advicePower && a.makeChance !== null && (await makeShown()), 'reset brings the solved putt and its make chance back', T.brief(a));
  },

  /**
   * A putter changed while the turn's plan is still out (DESIGN §8): when the plan lands, the
   * player's putter stands and its putt is solved (heading, launch, the caddie's power as the tick,
   * the make chance), as for a putter changed after the plan. Two quick changes solve only the last;
   * a change away and back solves the one in hand; a swing begun first is planned on the spot.
   */
  async 'putter-plan'({ h, c, page }) {
    const T = tickHelpers(h, page);
    const URL8 = '/?quick=1&startDistanceM=8&course=cedar-hollow&holes=1&seed=11';
    const makeShown = () => page.evaluate(() => {
      const el = document.querySelector('.hud-lie__make');
      return !!el && !el.hidden && getComputedStyle(el).display !== 'none' && /Make chance/.test(el.textContent ?? '');
    });
    const same = (a, b) => a.discId === b.discId && a.style === b.style && a.shot === b.shot && a.hyzerDeg === b.hyzerDeg && a.launchDeg === b.launchDeg && a.noseDeg === b.noseDeg;
    /** Load the putt with its plan held, and wait in aim with the plan still out. */
    const heldTurn = async () => {
      await h.load(URL8, 180000);
      await h.waitStage('aim', { holdMs: 600 });
      const a = await T.aim();
      c.ok(a.setup.shot === 'putt' && a.advicePower === null && a.tick === null, 'the turn shows with its plan still out', T.brief(a));
      return a;
    };
    /** After the plans are let go: the putt solved for `disc` and shown. */
    const solvedFor = async (disc, what) => {
      try {
        await page.waitForFunction((d) => {
          const a = window.__game.director.debug.aim();
          const s = window.__game.snapshot().setup;
          return a.adviceSetup?.discId === d && s?.discId === d && a.makeChance !== null && a.tick === a.advicePower && a.prediction !== null;
        }, disc, { timeout: 10000, polling: 50 });
      } catch {
        // Falls through to the checks, which name what is wrong.
      }
      await h.sleep(200);
      const a = await T.aim();
      c.ok(a.setup.discId === disc && a.adviceSetup?.discId === disc, `${what}: the player's putter stands and the caddie's putt is for it`, { setup: a.setup.discId, advice: a.adviceSetup?.discId, disc });
      c.ok(same(a.setup, a.adviceSetup) && Math.abs(a.setup.heading - a.adviceSetup.heading) < 1e-9, `${what}: the putt in hand is the solved one`, { setup: a.setup, advice: a.adviceSetup });
      c.ok(a.tick === a.advicePower && a.makeChance !== null && (await makeShown()), `${what}: the solved power is the tick and the make chance shows`, { ...T.brief(a), make: a.makeChance });
      return a;
    };

    // One putter change while the plan is out.
    let a0 = await heldTurn();
    const p0 = a0.setup.discId;
    await h.tap('KeyE');
    await h.sleep(150);
    let a = await T.aim();
    const p1 = a.setup.discId;
    c.ok(p1 !== p0, 'the player picks another putter', { p0, p1 });
    await page.evaluate(() => window.__releasePlans());
    await solvedFor(p1, 'one change');
    await h.shot('1-one-change');

    // Two quick changes: only the last one's putt lands.
    await heldTurn();
    await h.tap('KeyE');
    await h.sleep(80);
    await h.tap('KeyE');
    await h.sleep(150);
    a = await T.aim();
    const p2 = a.setup.discId;
    c.ok(p2 !== p1, 'two quick changes move on twice', { p1, p2 });
    await page.evaluate(() => window.__releasePlans());
    await solvedFor(p2, 'two changes');

    // Away and back: the putter in hand is solved.
    await heldTurn();
    await h.tap('KeyE');
    await h.sleep(80);
    await h.tap('KeyQ');
    await h.sleep(150);
    await page.evaluate(() => window.__releasePlans());
    await solvedFor(p0, 'away and back');

    // A swing begun before the plan lands: planned on the spot, the new putter's putt thrown.
    await heldTurn();
    await h.tap('KeyE');
    await h.sleep(150);
    await h.threeClick(0.5);
    await h.waitStage('outcome', { timeout: 30000 });
    const thrown = await page.evaluate(() => window.__game.director.debug.lastThrow());
    a = await T.aim();
    c.ok(thrown && thrown.setup.discId === p1 && a.adviceSetup?.discId === p1 && same(thrown.setup, a.adviceSetup) && thrown.setup.heading === a.adviceSetup.heading,
      'a swing before the plan throws the new putter\'s solved putt', { thrown: thrown?.setup, advice: a.adviceSetup });

    // The worker fails while the turn's plan is out: the plan and the new putter's putt are made here.
    await heldTurn();
    await h.tap('KeyE');
    await h.sleep(150);
    await page.evaluate(() => window.__game.director.previews.giveUp());
    await solvedFor(p1, 'worker failed under the plan');

    // The worker fails while the new putter's own solve is out: that solve is made here.
    await heldTurn();
    await h.tap('KeyE');
    await h.sleep(150);
    await page.evaluate(() => {
      window.__releasePlans();
      window.__holdPlans = true;
    });
    await h.sleep(300);
    a = await T.aim();
    c.ok(a.adviceSetup?.discId === p0 && a.setup.discId === p1, 'the turn\'s plan landed and the putter\'s solve is out', { advice: a.adviceSetup?.discId, setup: a.setup.discId });
    await page.evaluate(() => window.__game.director.previews.giveUp());
    await solvedFor(p1, 'worker failed under the putter\'s solve');

    // No worker at all: the plan is made at once, and a new putter is solved here.
    await page.addInitScript(() => {
      const W = window.Worker;
      window.Worker = class extends W {
        constructor(url, opts) {
          if (opts?.name === 'ace-preview') throw new Error('e2e: no preview worker');
          super(url, opts);
        }
      };
    });
    await h.load(URL8, 180000);
    await h.waitStage('aim', { holdMs: 600 });
    await h.tap('KeyE');
    await solvedFor(p1, 'no worker');
  },

  /**
   * Aim frames stay cheap while the tick is solved: with the worker, nothing simulates on the main
   * thread and posting a request costs next to nothing; without it, never more than one simulation
   * a frame. Prints the worker's solve times for a putter approach, a driver, and a roller.
   */
  async 'tick-cost'({ h, c, page }) {
    const T = tickHelpers(h, page);
    const CLASS = {
      anchor: 'putter', wisp: 'putter', bulwark: 'putter', compass: 'midrange', keystone: 'midrange', drifter: 'midrange',
      ridgeline: 'fairway', switchback: 'fairway', talon: 'fairway', kestrel: 'fairway', feather: 'fairway',
    };
    const classOf = (id) => CLASS[id] ?? 'distance';
    const churn = async (ms, keys) => {
      const t0 = Date.now();
      let i = 0;
      await page.keyboard.down('KeyD');
      let turning = 'KeyD';
      while (Date.now() - t0 < ms) {
        await h.tap(keys[i % keys.length], 30);
        i++;
        if (i % 6 === 0) {
          await page.keyboard.up(turning);
          turning = turning === 'KeyD' ? 'KeyA' : 'KeyD';
          await page.keyboard.down(turning);
        }
        await h.sleep(90);
      }
      await page.keyboard.up(turning);
      return i;
    };
    /** Pick a disc of `cls` and a shot, then step the hyzer and launch round a loop: one solve a step. */
    const solvesFor = async (cls, shot, steps) => {
      // From the caddie's own shot, so the angles are the caddie's.
      await h.tap('KeyC');
      await h.sleep(150);
      // Not the caddie's disc: its power would be the first solve's hint.
      const wrong = (a) => classOf(a.setup.discId) !== cls || a.setup.discId === a.adviceSetup.discId;
      for (let k = 0; k < 12 && wrong(await T.aim()); k++) {
        await h.tap(cls === 'putter' ? 'KeyQ' : 'KeyE');
        await h.sleep(120);
      }
      for (let k = 0; k < 4 && (await T.aim()).setup.shot !== shot; k++) {
        await h.tap('KeyT');
        await h.sleep(120);
      }
      // One hyzer step first, so the cycle below never comes back to the caddie's own shot.
      let before = (await T.stats()).solves;
      await h.tap('BracketRight');
      await T.solvedAfter(before);
      const from = (await T.stats()).solveLog.length;
      const cycle = ['BracketRight', 'ArrowUp', 'BracketLeft', 'ArrowDown'];
      for (let k = 0; k < steps; k++) {
        before = (await T.stats()).solves;
        // Every other solve starts cold, as the first solve for a disc at a lie does.
        if (k % 2 === 0) await page.evaluate(() => window.__game.director.debug.forgetHints());
        await h.tap(cycle[k % cycle.length]);
        await T.solvedAfter(before);
      }
      const a = await T.aim();
      const log = (await T.stats()).solveLog.slice(from);
      return {
        disc: a.setup.discId, shot: a.setup.shot, all: summary(log), cold: summary(log.filter((x) => !x.hinted)), warm: summary(log.filter((x) => x.hinted)),
      };
    };

    // With the worker: 20 s of constant disc, angle, and aim changes on the tee.
    await h.load('/?quick=1&course=cedar-hollow&holes=1&seed=3&difficulty=amateur', 180000);
    await h.waitStage('aim', { holdMs: 800 });
    await T.settled();
    const presses = await churn(20000, ['KeyE', 'BracketRight', 'ArrowUp', 'KeyQ', 'BracketLeft', 'ArrowDown', 'Period', 'KeyE', 'Comma', 'KeyQ']);
    await T.settled();
    const w = await T.stats();
    c.ok(w.mainThread === 0, 'with the worker no preview or solve ran on the main thread', w.mainThread);
    c.ok(w.solves > 10 && w.postMaxMs < 2, 'posting requests costs next to nothing', { presses, posts: w.posts, solves: w.solves, solveRequests: w.solveRequests, postMaxMs: w.postMaxMs });
    console.error(`e2e tick-cost: worker churn ${presses} presses, ${w.posts} posts, ${w.solveRequests} solves asked, ${w.solves} landed, post max ${w.postMaxMs.toFixed(3)} ms`);

    const driver = await solvesFor('distance', 'drive', 16);
    const roller = await solvesFor('distance', 'roller', 16);
    await h.load('/?quick=1&startDistanceM=40&course=cedar-hollow&holes=1&seed=3&difficulty=amateur', 180000);
    await h.waitStage('aim', { holdMs: 800 });
    await T.settled();
    const putter = await solvesFor('putter', 'approach', 16);
    for (const [name, r] of Object.entries({ putter, driver, roller })) {
      for (const k of ['all', 'cold', 'warm']) {
        const x = r[k];
        console.error(`e2e tick-cost: worker solves, ${name} (${r.disc} ${r.shot}) ${k}: n ${x.n}, ms median ${x.msMedian} max ${x.msMax}, sims median ${x.simsMedian} max ${x.simsMax}, powers ${x.powers}`);
      }
      c.ok(r.cold.n > 0 && r.all.simsMax <= 12, `${name} solves stay within twelve simulations`, r);
    }

    // Without the worker: the same churn, one simulation a frame at most.
    await page.addInitScript(() => {
      const W = window.Worker;
      window.Worker = class extends W {
        constructor(url, opts) {
          if (opts?.name === 'ace-preview') throw new Error('e2e: no preview worker');
          super(url, opts);
        }
      };
    });
    await h.load('/?quick=1&course=cedar-hollow&holes=1&seed=3&difficulty=amateur', 180000);
    await h.waitStage('aim', { holdMs: 800 });
    await churn(10000, ['KeyE', 'BracketRight', 'ArrowUp', 'KeyQ', 'BracketLeft', 'ArrowDown']);
    await T.settled(20000);
    const m = await T.stats();
    const fb = summary(m.solveLog);
    console.error(`e2e tick-cost: fallback ${m.mainThread} main-thread sims, ${m.solves} solves, most in one frame ${m.frameSimsMax}; solve wall ms median ${fb.msMedian} max ${fb.msMax}`);
    c.ok(m.mainThread > 0 && m.solves > 0 && m.solveLog.every((x) => !x.worker), 'without the worker, previews and solves run here', { mainThread: m.mainThread, solves: m.solves });
    c.ok(m.frameSimsMax === 1, 'never more than one simulation in a frame', m.frameSimsMax);
    const a = await T.aim();
    c.ok(a.tick !== null && !a.solvePending, 'the fallback lands its tick', T.brief(a));
  },

  /** Menus to a running round and back to the menu, twice, without leaking a loop or listeners. */
  async 'round-trip'({ h, c }) {
    await h.load('/');
    await h.tap('Enter');
    await h.waitScreen('main');
    const counts = [];
    for (let i = 0; i < 2; i++) {
      await h.focusText(/^Play$/, 'ArrowUp');
      await h.tap('Enter');
      await h.waitScreen('setup');
      await h.focusText(/^Next: players/);
      await h.tap('Enter');
      await h.lobbyKeyboard();
      await h.waitStage('aim', { timeout: 180000, holdMs: 400 });
      await h.shot(`${i + 1}-aim`);
      await h.tap('Escape');
      await h.waitScreen('pause');
      await h.focusText(/^Quit to menu/);
      await h.tap('Enter');
      await h.focusText(/^Quit$/, 'ArrowRight');
      await h.tap('Enter');
      await h.waitScreen('main');
      await h.sleep(400);
      await h.shot(`${i + 1}-menu`);
      const s = await h.snap();
      c.ok(s && !s.active, `round ${i + 1} ended`, s?.stage);
      counts.push(
        await h.page.evaluate(async () => {
          // Persistent loops are what stays queued across frames; one-shot callbacks come and go.
          let min = Infinity;
          for (let k = 0; k < 10; k++) {
            await new Promise((r) => setTimeout(r, 30));
            min = Math.min(min, window.__e2e.rafPending());
          }
          return { raf: min, ...window.__e2e.listeners(), gl: window.__e2e.contexts() };
        }),
      );
    }
    // Our own watcher holds one rAF; the shell holds one more.
    c.ok(counts[0].raf <= 2 && counts[1].raf === counts[0].raf, 'one frame loop after each round', counts);
    c.ok(counts[1].canvas === counts[0].canvas, 'no second canvas listener', counts);
    c.ok(counts[1].window === counts[0].window && counts[1].document === counts[0].document, 'no extra window or document listeners', counts);
    c.ok(counts[1].gl === counts[0].gl && counts[0].gl <= 1, 'one WebGL context', counts);
  },
  /**
   * The power fill and the needle on its edge move as one (DESIGN §7): under the UI's 1.2 zoom at a
   * device pixel ratio of 2, with the main thread stalled 60 ms a frame, through a whole backswing.
   * One animation drives both, by a fraction of its own box (a pixel translate is what a zoomed
   * ancestor can draw apart from the canvases), the two coincide on every frame and in the picture,
   * and on the lock's frame the fill stands on the locked power. Headless Chrome draws the old pixel
   * translate right under zoom too, so only the one-animation check fails the published meter here;
   * it pins the construction that keeps a real window from drawing the two apart.
   */
  async 'meter-one-layer'({ h, c, page }) {
    await page.addInitScript(() => {
      localStorage.setItem('ace-run:settings', JSON.stringify({ fastPlay: true, graphics: 'low' }));
      // A main thread busy 60 ms every frame, switched on for the swing only.
      window.__stallMs = 0;
      const busy = () => {
        const t = performance.now();
        while (performance.now() - t < window.__stallMs);
        requestAnimationFrame(busy);
      };
      requestAnimationFrame(busy);
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1511, height: 872, deviceScaleFactor: 2, mobile: false });
    await h.load('/?quick=1&mode=practice&course=copper-mesa&holes=1&seed=3&difficulty=amateur', 180000);
    await h.waitStage('aim', { holdMs: 900 });
    const zoom = await page.evaluate(() => document.querySelector('.ace-ui').currentCSSZoom ?? 1);
    c.ok(Math.abs(zoom - 1.2) < 1e-3, 'the UI is zoomed 1.2, as on a 1511x872 window', zoom);

    // Frame by frame, as the HUD draws each one: the fill's right edge, the needle's center, and what moves them.
    await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const shown = (el) => !!el && el.getClientRects().length > 0;
      const r = (window.__one = { frames: [], lock: null, stop: false });
      const hud = window.__game.ui.hud;
      const update = hud.update.bind(hud);
      hud.update = (vm) => {
        const out = update(vm);
        const s = vm.phase === 'swing' ? vm.swing : null;
        if (!r.stop && s && (s.phase === 'backswing' || (s.lockedPower !== null && !r.lock))) {
          const fill = q('.hud-meter__fill');
          const svgs = [...document.querySelectorAll('.hud-meter__gauge svg')].filter(shown);
          const n = svgs[0]?.getBoundingClientRect();
          const anims = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target?.closest?.('.hud-meter__gauge'));
          const target = anims.length === 1 ? anims[0].effect.target : null;
          const g = q('.hud-meter__gauge');
          const gr = g.getBoundingClientRect();
          // The track as meter.ts lays it out: 14 px in from each side, in whole pixels.
          const z = g.currentCSSZoom ?? 1;
          const xOf = (p) => gr.left + (14 + Math.min(1, Math.max(0, (p + 0.24) / 1.39)) * Math.floor(gr.width / z - 28)) * z;
          const f = {
            phase: s.phase, power: s.power, locked: s.lockedPower, fill: fill.getBoundingClientRect().right, needle: n ? n.left + n.width / 2 : NaN,
            needles: svgs.length, anims: anims.length, oneLayer: !!target && target.contains(fill) && target.contains(svgs[0] ?? null),
            px: anims.some((a) => a.effect.getKeyframes().some((k) => /translate[^)]*px/.test(String(k.transform)))),
            at: s.lockedPower !== null ? xOf(s.lockedPower) : NaN,
          };
          if (s.phase === 'backswing') r.frames.push(f);
          else r.lock = f;
        }
        return out;
      };
    });
    const gauge = () => page.evaluate(() => {
      const r = document.querySelector('.hud-meter__gauge').getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    let box = null;
    const phase = () => page.evaluate(() => window.__game.snapshot().swing?.phase ?? null);
    // A swing under the stall: a picture mid-backswing, then the lock. On a slow machine the backswing
    // can run out before both are done; then the next swing tries again.
    let pic = null;
    let locked = false;
    for (let k = 0; k < 4 && !locked; k++) {
      if (k > 0) await h.waitStage('aim', { timeout: 30000, holdMs: 900 });
      await page.evaluate(() => (window.__stallMs = 60));
      // Held over a few stalled frames, so the press is seen as a player's would be.
      await h.tap('Space', 150);
      const climbing = await page.waitForFunction(() => {
        const s = window.__game.snapshot();
        return s.stage !== 'swing' || (s.swing?.phase === 'backswing' && s.swing.power >= 0.4) || s.swing?.phase === 'cancelled' ? s.swing?.phase ?? 'none' : false;
      }, null, { timeout: 10000, polling: 20 }).then((x) => x.jsonValue(), () => 'timeout');
      if (climbing !== 'backswing') {
        await page.evaluate(() => (window.__stallMs = 0));
        continue;
      }
      if (!pic) {
        box = await gauge();
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } });
        if ((await phase()) === 'backswing') pic = shot.data;
      }
      await h.tap('Space', 150);
      locked = await page.waitForFunction(() => window.__one.lock !== null, null, { timeout: 6000, polling: 20 }).then(() => true, () => false);
      await page.evaluate(() => (window.__stallMs = 0));
    }
    c.ok(locked && pic && box, 'a stalled backswing was pictured and locked', { locked, pictured: !!pic });
    const pics = [pic];
    await h.shot('1-locked');
    const r = await page.evaluate(() => {
      window.__one.stop = true;
      return window.__one;
    });
    const px = await page.evaluate(async ([pics, cssW]) => {
      const out = [];
      for (const b64 of pics) {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const cv = new OffscreenCanvas(bmp.width, bmp.height);
        const g = cv.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const s = bmp.width / cssW;
        const row = (y) => g.getImageData(0, Math.round(y * s), bmp.width, 1).data;
        const paper = (d, x) => d[x * 4] > 225 && d[x * 4 + 1] > 225 && d[x * 4 + 2] > 220;
        // The needle's pointer: the one solid paper run in its lane, 10 CSS px above the track (meter.ts).
        const head = row(34 - 10);
        let a = -1, needle = NaN;
        for (let x = 0; x <= bmp.width; x++) {
          const on = x < bmp.width && paper(head, x);
          if (on && a < 0) a = x;
          if (!on && a >= 0) {
            if (x - a >= 3.5 * s) needle = (a + x) / 2;
            a = -1;
          }
        }
        // The fill's band: the last paper pixel right of the release line, bridging the needle's keylines.
        const band = row(34 + 10);
        let end = NaN;
        let gap = 0;
        for (let x = Math.round(90 * s); x < bmp.width; x++) {
          if (paper(band, x)) {
            end = x + 1;
            gap = 0;
          } else if (++gap > 3 * s && Number.isFinite(end)) break;
        }
        out.push({ s, needle, fillEnd: end, ahead: (end - needle) / s });
      }
      return out;
    }, [pics, box.width / zoom]);

    const back = r.frames;
    c.ok(back.length >= 10, 'the backswing was sampled on many frames', back.length);
    const gaps = back.map((f) => (f.fill - f.needle) * 2);
    c.ok(gaps.every((g) => Math.abs(g) <= 0.5), 'the fill ends at the needle on every frame, within half a device pixel', { max: Math.max(...gaps.map(Math.abs)) });
    c.ok(back.every((f) => f.anims === 1 && f.oneLayer && f.needles === 1), 'one animation moves the fill and the needle together', back.slice(0, 3).map((f) => ({ anims: f.anims, oneLayer: f.oneLayer, needles: f.needles })));
    c.ok(back.every((f) => !f.px), 'no moving part of the meter is placed by a pixel translate');
    // In the picture the paper fill reaches the needle's bar (2 CSS px either side) and no further.
    c.ok(px.every((p) => Number.isFinite(p.needle) && p.ahead > 0 && p.ahead <= 4.5), 'in the picture the fill ends under the needle', px);
    const L = r.lock;
    // From the lock the needle runs on alone; the fill holds the judged power.
    c.ok(L && Math.abs(L.fill - L.at) * 2 <= 0.5, 'on the lock\'s frame the fill stands on the locked power', L);
  },
};

/* ───────────── Runner ───────────── */

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list' || a === '--fake' || a === '--private') {
      flags[a.slice(2)] = true;
      continue;
    }
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
    flags[a.slice(2)] = v;
    i++;
  }
  for (const k of Object.keys(flags)) if (!['only', 'base', 'list', 'fake', 'private'].includes(k)) throw new Error(`Unknown flag --${k}`);
  return flags;
}

/** A dev server reload mid-scenario restarts the page; that is not a failure of the game, so try again. */
const SCENARIO_RETRIES = 2;

async function runScenario(browser, base, name, fn, fake) {
  for (let attempt = 0; ; attempt++) {
    const r = await runOnce(browser, base, name, fn, fake);
    if (r.ok || !r.reloaded || attempt >= SCENARIO_RETRIES) return { ...r, attempts: attempt + 1 };
    console.error(`e2e: ${name}: the page reloaded mid-run (dev server); running it again.`);
  }
}

async function runOnce(browser, base, name, fn, fake) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.addInitScript(instrument);
  if (name === 'gamepad-analog') await context.addInitScript(fakeGamepad);
  if (name === 'lobby' || name === 'pad-drop') await context.addInitScript(fakeGamepads);
  if (name === 'meter-press') await context.addInitScript(chromeGamepad, 4);
  if (name === 'putter-plan') await context.addInitScript(holdPlans);
  const page = await context.newPage();
  const shots = [];
  const c = new Check();
  const requests = [];
  const pageErrors = [];
  const consoleErrors = [];
  const navs = { seen: 0, expected: 0 };
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navs.seen++;
  });
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
  });
  const h = { ...makeHelpers(page, name, base, shots, fake, navs), page, fake };
  const t0 = Date.now();
  let error = null;
  try {
    await fn({ h, c, page, requests });
    if (pageErrors.length) throw new Error(`page exceptions: ${pageErrors.join(' | ')}`);
    const late = await h.pageError();
    if (late) throw new Error(`page error: ${late}`);
  } catch (err) {
    error = err instanceof Error ? err.message.split('\n')[0] : String(err);
    try {
      const file = join(SHOTS, `e2e-${name}-fail.png`);
      await page.screenshot({ path: file, timeout: 5000 });
      shots.push(`shots/e2e-${name}-fail.png`);
    } catch {}
  }
  let last = null;
  try {
    last = await h.snap();
  } catch {}
  await context.close().catch(() => {});
  return {
    name,
    ok: error === null,
    reloaded: navs.seen > navs.expected,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    error,
    checks: c.list,
    shots,
    pageErrors,
    consoleErrors: [...new Set(consoleErrors)].slice(0, 8),
    lastStage: last ? { stage: last.stage, hole: last.holeNumber, player: last.playerIndex, error: last.error } : null,
  };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.list) {
    console.log(Object.keys(SCENARIOS).join('\n'));
    return 0;
  }
  const only = flags.only ? flags.only.split(',').map((s) => s.trim()) : null;
  for (const n of only ?? []) if (!SCENARIOS[n]) throw new Error(`No scenario "${n}". Known: ${Object.keys(SCENARIOS).join(', ')}`);
  const names = Object.keys(SCENARIOS).filter((n) => !only || only.includes(n));

  let server = null;
  let base = flags.base;
  if (!base) {
    const shared = flags.private ? 'skip' : await sharedServer();
    if (shared === 'ours') base = SHARED;
    else {
      if (shared === 'other') console.error(`e2e: ${SHARED} does not serve ${ROOT}; starting a private server.`);
      server = await startOwnServer();
      base = server.base;
    }
  }
  base = base.replace(/\/$/, '');
  mkdirSync(SHOTS, { recursive: true });

  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const results = [];
  try {
    for (const name of names) {
      console.error(`e2e: ${name} ...`);
      const r = await runScenario(browser, base, name, SCENARIOS[name], !!flags.fake);
      console.error(`e2e: ${name} ${r.ok ? 'passed' : `FAILED: ${r.error}`} (${r.seconds} s)`);
      results.push(r);
    }
  } finally {
    await browser.close().catch(() => {});
    await server?.close().catch(() => {});
  }
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  console.log(JSON.stringify({ ok: failed.length === 0, base, passed: results.length - failed.length, failed, scenarios: results }, null, 2));
  return failed.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`e2e: FAILED. ${err.message}`);
    process.exit(1);
  },
);
