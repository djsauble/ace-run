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

  /** Menus to a running round and back to the menu, twice, without leaking a loop or listeners. */
  async 'round-trip'({ h, c }) {
    await h.load('/');
    await h.tap('Enter');
    await h.waitScreen('main');
    const counts = [];
    for (let i = 0; i < 2; i++) {
      await h.focusText(/^Play/, 'ArrowUp');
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
