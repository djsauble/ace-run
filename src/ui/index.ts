/**
 * Menus, HUD, and every screen (DESIGN §14). Plain DOM and CSS.
 *
 * The director calls `update(dt)` every frame after `input.update`. Menus read `input.any()`, so
 * any device drives them; the mouse works through ordinary DOM events on the same items. The one
 * exception is Players, the lobby, which reads each device on its own so a press moves only the
 * slot that device joined.
 */
import '../styles/ui.css';
import { createEmitter } from '../core/events';
import { saveJSON } from '../core/storage';
import type {
  DeviceState, HoleWorld, InputAction, PlayerStats, ScreenId, Scorecard, Settings, Standing, UI, UiDeps, UiEvents, Vec3,
} from '../core/types';
import type { Session } from '../net/session';
import type { LobbyState } from './lobbyModel';
import type { Screen, UiCtx } from './ctx';
import { h } from './dom';
import { activeGlyphKind, hintRow, type GlyphKind } from './glyphs';
import { createHud, type Hud } from './hud';
import { controlsScreen, loadingScreen, mainScreen, pauseScreen, settingsScreen, titleScreen } from './menus';
import { onlineScreen } from './online';
import { createCallouts, createHoleCard } from './overlays';
import { createPerfOverlay, type PerfOverlay } from './perf';
import { playersScreen } from './players';
import { holeSummaryScreen, resultsScreen, scorecardScreen } from './scores';
import { setupScreen } from './setup';

export { CALLOUT_TEXT } from './format';
export { toRoundConfig, validateRoundConfig, defaultSetup, type SetupState } from './setupModel';
export { deviceName, type LobbyState } from './lobbyModel';

/** Settings live under this storage key. The UI saves them whenever they change. */
export const SETTINGS_KEY = 'settings';

/** The UI contract has no slot for round stats; the director passes them here for Results. */
export function setPlayerStats(ui: UI, stats: PlayerStats[] | null): void {
  STATS.get(ui)?.(stats);
}

/** The Setup state, for tests and tools. */
export function debugSetupState(ui: UI): unknown {
  return SETUP.get(ui)?.();
}

/** The lobby, for tests and debug scenes: read it, or change it and redraw. */
export function debugLobby(ui: UI): { state(): LobbyState; apply(fn: (s: LobbyState) => void): void } | null {
  return LOBBY.get(ui) ?? null;
}

/** The online room this screen is in, for tests. */
export function debugOnline(ui: UI): Session | null {
  return ONLINE.get(ui)?.() ?? null;
}

/** Drop every callout now. The contract has no slot for it; the director clears between turns and holes. */
export function clearCallouts(ui: UI): void {
  CLEAR.get(ui)?.();
}

/**
 * Which side of the frame the golfer stands on. While swinging, the meter takes the bottom corner
 * on the other side, so the whole motion shows. The contract has no slot for it.
 */
export function setHudGolferSide(ui: UI, side: 'left' | 'right'): void {
  SIDE.get(ui)?.(side);
}

/**
 * The performance overlay (F3, ?perf=1, or Settings). The shell feeds it each frame's time and the
 * renderer once it exists. The contract has no slot for it.
 */
export function perfOverlay(ui: UI): PerfOverlay | null {
  return PERF.get(ui) ?? null;
}

/**
 * The HUD map's ground for a hole, painted ahead a step at a time (see Hud.prepareMap), or null.
 * The contract has no slot for it.
 */
export function prepareHudMap(ui: UI, world: HoleWorld, lies: { position: Vec3; color: string }[]): Generator<void, void, void> | null {
  return MAP_PREP.get(ui)?.(world, lies) ?? null;
}

/** True once after the HUD's Next hint was clicked. The contract has no slot for it. */
export function takeHudNext(ui: UI): boolean {
  return NEXT.get(ui)?.() ?? false;
}

const STATS = new WeakMap<UI, (s: PlayerStats[] | null) => void>();
const SETUP = new WeakMap<UI, () => unknown>();
const LOBBY = new WeakMap<UI, { state(): LobbyState; apply(fn: (s: LobbyState) => void): void }>();
const CLEAR = new WeakMap<UI, () => void>();
const SIDE = new WeakMap<UI, (side: 'left' | 'right') => void>();
const NEXT = new WeakMap<UI, () => boolean>();
const MAP_PREP = new WeakMap<UI, Hud['prepareMap']>();
const PERF = new WeakMap<UI, PerfOverlay>();
const ONLINE = new WeakMap<UI, () => Session | null>();

const ANY_ACTIONS: InputAction[] = ['confirm', 'back', 'pause', 'swing', 'skip', 'menuUp', 'menuDown', 'menuLeft', 'menuRight', 'tabPrev', 'tabNext'];
/** A pointer press this recent owns the confirm, so a click never acts twice. */
const POINTER_GRACE_MS = 250;

export function createUI(root: HTMLElement, deps: UiDeps): UI {
  const emitter = createEmitter<UiEvents>();
  const loading = loadingScreen();
  const ui = h('div', 'ace-ui');
  const screenLayer = h('div', 'ui-screens');
  const hud = createHud(deps.input);
  const holeCard = createHoleCard(deps.input);
  const callouts = createCallouts();
  ui.append(hud.el, holeCard.el, callouts.el, screenLayer);
  root.append(ui);
  // Above every screen; its DOM is only built once it is first turned on. It reads the quality
  // only while sampling, after ctx exists.
  const perf = createPerfOverlay(ui, deps.input, () => ctx.settings.graphics);

  let current: ScreenId = 'none';
  const returns = new Map<ScreenId, ScreenId>();
  let waitRelease = false;
  let lastPointerDown = -Infinity;
  let titleAnyKey = false;
  let inUpdate = false;
  /** Set when the director shows a screen between frames: the press that opened it must not also act on it. */
  let skipOnce = false;
  let hintKind: GlyphKind | '' = '';

  const portraits = new Map<string, Promise<string>>();
  const round: UiCtx['round'] = { card: null, standings: [], stats: null };

  const ctx: UiCtx = {
    deps,
    settings: { ...deps.settings },
    changeSettings(next: Settings) {
      ctx.settings = next;
      saveJSON(SETTINGS_KEY, next);
      emitter.emit('settingsChanged', { ...next });
    },
    emit: (event, payload) => {
      // A round started from the couch lobby is not an online one, whatever the last round was.
      if (event === 'startRound') ctx.online.round = false;
      emitter.emit(event, payload);
    },
    show: (id) => show(id),
    returnTo: () => returns.get(current) ?? (current === 'scorecard' ? 'none' : 'main'),
    round,
    online: { round: false },
    portrait(id) {
      let p = portraits.get(id);
      if (!p) {
        // A golfer's own photo wins over a render (DESIGN §12), and costs no character build.
        const own = deps.golfers.find((g) => g.id === id)?.portrait;
        p = Promise.resolve()
          .then(() => own || deps.portrait(id))
          .catch((err) => {
            portraits.delete(id);
            throw err;
          });
        portraits.set(id, p);
      }
      return p;
    },
    waitForRelease() {
      waitRelease = true;
    },
    hintsChanged: () => renderHints(),
    setLoading: (progress, label) => loading.set(progress, label),
    perf,
  };

  const setup = setupScreen(ctx);
  const players = playersScreen(ctx, () => setup.state());
  const online = onlineScreen(ctx, () => setup.state());
  const list: Screen[] = [
    titleScreen(ctx),
    mainScreen(ctx, { play: () => setup.openFor('play'), practice: () => setup.openFor('practice'), online: () => setup.openFor('online') }),
    setup,
    players,
    online,
    settingsScreen(ctx),
    controlsScreen(ctx),
    loading,
    pauseScreen(ctx),
    scorecardScreen(ctx),
    holeSummaryScreen(ctx),
    resultsScreen(ctx),
  ];
  const screens = new Map<ScreenId, Screen>();
  const hintSlots = new Map<ScreenId, HTMLElement>();
  for (const s of list) {
    screens.set(s.id, s);
    const slot = h('div', 'hints-slot');
    s.el.querySelector('.screen__foot')?.prepend(slot);
    hintSlots.set(s.id, slot);
    screenLayer.append(s.el);
  }
  screenLayer.hidden = true;

  function renderHints(): void {
    const s = screens.get(current);
    const slot = hintSlots.get(current);
    if (!s || !slot) return;
    const hints = s.hints();
    slot.replaceChildren(hints.length ? hintRow(deps.input, hints) : '');
  }

  function show(id: ScreenId): void {
    const prev = current;
    if (!inUpdate) skipOnce = true;
    if (id === 'settings' || id === 'controls' || id === 'scorecard') {
      if (prev !== id) returns.set(id, prev === 'none' ? (id === 'scorecard' ? 'none' : 'main') : prev);
    }
    for (const [sid, s] of screens) if (sid !== id) s.el.hidden = true;
    current = id;
    const s = screens.get(id);
    screenLayer.hidden = !s;
    ui.dataset.screen = id;
    if (!s) return;
    s.el.hidden = false;
    s.enter(prev);
    renderHints();
  }

  // Keep native key behavior out of the menus: Enter and Space would click a focused button a
  // second time, arrows would scroll, and Tab would wander off the focus ring.
  const NATIVE = new Set(['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'PageUp', 'PageDown', 'Home', 'End']);
  ui.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement) return;
    if (NATIVE.has(e.key)) e.preventDefault();
  });
  window.addEventListener('keydown', (e) => {
    // Function keys belong to the browser and the overlay (F3, F11 for full screen), not the title.
    if (current === 'title' && !e.repeat && !/^F\d+$/.test(e.code)) titleAnyKey = true;
    if (current !== 'none' && current !== 'loading' && e.key === 'Tab') e.preventDefault();
  });
  ui.addEventListener('pointerdown', () => {
    lastPointerDown = performance.now();
  });

  // F3 while Settings is up must show in its row.
  perf.onChange = () => screens.get(current)?.refresh?.();

  try {
    deps.input.onDevicesChanged(() => {
      screens.get(current)?.refresh?.();
      renderHints();
    });
  } catch {
    // An input stub without device events still leaves keyboard and mouse.
  }

  function anyDevice(): DeviceState | null {
    try {
      return deps.input.any();
    } catch {
      return null;
    }
  }

  function update(dt: number): void {
    inUpdate = true;
    try {
      step(dt);
    } finally {
      inUpdate = false;
    }
  }

  function step(dt: number): void {
    callouts.update(dt);
    const kind = activeGlyphKind(deps.input);
    if (kind !== hintKind) {
      hintKind = kind;
      renderHints();
      hud.refreshDevice();
      holeCard.refreshDevice();
    }
    const scr = screens.get(current);
    const anyKey = titleAnyKey;
    titleAnyKey = false;
    if (!scr) return;
    if (scr === players) {
      // Every device at once, even while the keyboard types a name.
      if (skipOnce) skipOnce = false;
      else players.drive(dt);
      return;
    }
    if (scr.editing?.()) return;
    if (skipOnce) {
      // Pause opened by Esc must not read that same Esc as Resume.
      skipOnce = false;
      return;
    }
    const dev = anyDevice();
    if (waitRelease) {
      if (!dev || (!dev.held('confirm') && !dev.held('back'))) waitRelease = false;
      return;
    }
    if (current === 'title') {
      if (anyKey || (dev && ANY_ACTIONS.some((a) => dev.pressed(a)))) show('main');
      return;
    }
    if (!dev) return;
    const nav = scr.nav;
    if (dev.pressed('confirm')) {
      if (performance.now() - lastPointerDown > POINTER_GRACE_MS) nav.activate();
      return;
    }
    if (dev.pressed('back')) {
      scr.back();
      return;
    }
    if (current === 'pause' && dev.pressed('pause')) {
      scr.back();
      return;
    }
    if (dev.repeat('menuUp')) nav.move(-1);
    else if (dev.repeat('menuDown')) nav.move(1);
    else if (dev.repeat('menuLeft')) nav.side(-1);
    else if (dev.repeat('menuRight')) nav.side(1);
    else if (dev.repeat('tabPrev')) scr.tab?.(-1);
    else if (dev.repeat('tabNext')) scr.tab?.(1);
    scr.update?.(dt);
  }

  const api: UI = {
    show,
    current: () => current,
    update,
    setLoading(progress, label) {
      loading.set(progress, label);
    },
    hud: {
      setVisible: (v) => hud.setVisible(v),
      update: (vm) => hud.update(vm),
      setMap: (world, lies, aim) => hud.setMap(world, lies, aim),
    },
    holeCard: (vm) => holeCard.set(vm),
    callout: (text, tone) => callouts.push(text, tone),
    setScorecard(card: Scorecard, standings: Standing[]) {
      round.card = card;
      round.standings = standings;
      if (current === 'scorecard' || current === 'holeSummary' || current === 'results') {
        screens.get(current)?.enter(current);
      }
    },
    on(event, cb) {
      emitter.on(event, cb);
    },
  };
  STATS.set(api, (stats) => {
    round.stats = stats;
    if (current === 'results') screens.get('results')?.enter('results');
  });
  SETUP.set(api, () => setup.state());
  LOBBY.set(api, { state: () => players.state(), apply: (fn) => players.debugApply(fn) });
  CLEAR.set(api, () => callouts.clear());
  SIDE.set(api, (side) => hud.setGolferSide(side));
  NEXT.set(api, () => hud.takeNext());
  MAP_PREP.set(api, (world, lies) => hud.prepareMap(world, lies));
  PERF.set(api, perf);
  ONLINE.set(api, () => online.session());
  return api;
}
