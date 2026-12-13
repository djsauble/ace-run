/**
 * Every UI screen with mock data.
 *   /?scene=ui-screen&screen=setup&mode=skins&course=copper-mesa&custom=1 seeds Setup.
 *   /?scene=ui-screen&screen=players&pads=3&lobby=kbm:kofi:ready,pad0:mara:open,pad1:bo seeds the lobby:
 *     one entry per slot in order, device:golfer then any of ready, open (options shown), row=N (cursor),
 *     name=Text, analog, am (tee), diff=tour, drop (its device dropped), or free (leave the slot
 *     open). &lit=pad0 holds pad0's stick a little (kbm holds Shift), so that slot shows lit.
 *     &pads=N plugs in N fake standard pads, driven through window.__pads.
 *   &friends=1 puts friends on the mock scorecard. &rumble=0 starts with Settings → Rumble off.
 * Exposes window.__ui for flows: { events, current(), setupState(), lobby(), input }.
 */
import type { DebugScene, DeviceId, DifficultyId, GameMode, PlayerStats, RoundConfig, ScreenId, UiEvents } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { createUI, debugLobby, debugSetupState, setPlayerStats } from '../../ui';
import { debugInput, loadCourseModule, mockDeps, mockScorecard } from '../../ui/debugSupport';
import { claim, slotRows, syncDevices, type LobbyState } from '../../ui/lobbyModel';
import { MODES, STORAGE_KEY, defaultSetup, validateRoundConfig } from '../../ui/setupModel';
import { saveJSON } from '../../core/storage';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data';

const SCREENS: ScreenId[] = ['none', 'title', 'main', 'setup', 'players', 'settings', 'controls', 'loading', 'pause', 'scorecard', 'holeSummary', 'results'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  await loadCourseModule();
  const want = (params.get('screen') ?? 'title') as ScreenId;
  const screen = SCREENS.includes(want) ? want : 'title';
  const players = Math.min(4, Math.max(1, Number(params.get('players') ?? 2)));
  const holes = Math.min(18, Math.max(1, Number(params.get('holes') ?? (screen === 'results' ? 18 : 7))));
  if (params.get('fresh') === '1') {
    localStorage.removeItem('ace-run:setup');
    localStorage.removeItem('ace-run:lobby');
  }
  // Seed Setup, so its states can be screenshot.
  const mode = params.get('mode') as GameMode | null;
  if (mode || params.get('course') || params.get('custom') === '1') {
    const seeded = defaultSetup(COURSES);
    seeded.courseId = params.get('course') ?? seeded.courseId;
    if (params.get('custom') === '1') seeded.holes = 'custom';
    if (mode && MODES.includes(mode)) seeded.mode = mode;
    saveJSON(STORAGE_KEY, seeded);
  }
  const pads = Math.min(4, Math.max(0, Number(params.get('pads') ?? 0)));
  if (pads > 0) installFakePads(pads);

  // A plain field behind overlay screens, so their scrim can be judged.
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const g = canvas.getContext('2d');
  if (g) {
    g.fillStyle = '#9cc3e4';
    g.fillRect(0, 0, canvas.width, canvas.height * 0.55);
    g.fillStyle = '#5d8a3f';
    g.fillRect(0, canvas.height * 0.55, canvas.width, canvas.height);
  }

  const { input, real } = debugInput(params.get('shim') === '1');
  const deps = mockDeps(input);
  if (params.get('rumble') === '0') deps.settings.rumble = false;
  const ui = createUI(root, deps);
  const events: { name: keyof UiEvents; payload: unknown; errors?: string[] }[] = [];
  const names: (keyof UiEvents)[] = ['startRound', 'resume', 'quitToMenu', 'restartRound', 'settingsChanged', 'dismissed'];
  for (const n of names) {
    ui.on(n, (payload) => {
      const rec: (typeof events)[number] = { name: n, payload };
      if (n === 'startRound') rec.errors = validateRoundConfig(payload as RoundConfig, COURSES, GOLFERS);
      events.push(rec);
    });
  }
  const mock = mockScorecard(players, holes, params.get('friends') === '1');
  ui.setScorecard(mock.card, mock.standings);
  setPlayerStats(ui, mock.stats as PlayerStats[]);
  if (screen === 'loading') ui.setLoading(0.62, 'Planting trees.');
  // The input must see the fake pads before the lobby binds slots to them.
  input.update(1 / 60);
  ui.show(screen);
  const lobby = debugLobby(ui);
  const spec = params.get('lobby');
  if (screen === 'players' && spec && lobby) lobby.apply((s) => seedLobby(s, spec));
  const lit = params.get('lit') as DeviceId | null;
  if (lit === 'kbm') window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft', key: 'Shift' }));
  else if (lit && lit.startsWith('pad')) window.__pads?.axes(Number(lit.slice(3)), [0.4, 0, 0, 0]);

  const hooks: { beforeUi: ((anyPressed: (a: string) => boolean) => void) | null } = { beforeUi: null };
  (window as unknown as { __ui: unknown }).__ui = {
    events,
    current: () => ui.current(),
    show: (id: ScreenId) => ui.show(id),
    setupState: () => debugSetupState(ui),
    lobby: () => lobby?.state(),
    realInput: real,
    hooks,
  };

  let last = performance.now();
  let frames = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    input.update(dt);
    // Stands in for the director, which reads input between input.update and ui.update.
    hooks.beforeUi?.((a) => input.any().pressed(a as Parameters<ReturnType<typeof input.any>['pressed']>[0]));
    ui.update(dt);
    if (++frames === 3) ready();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** "kbm:kofi:ready,pad0:mara:open,free,pad1:bo:drop": one entry per slot, in slot order. */
function seedLobby(s: LobbyState, spec: string): void {
  spec.split(',').forEach((entry, i) => {
    const [dev, golfer, ...flags] = entry.split(':');
    const slot = s.slots[i];
    if (!slot || !dev || dev === 'free') return;
    const got = claim(s, dev as DeviceId, i);
    if (!got) return;
    if (golfer && GOLFERS.some((g) => g.id === golfer)) slot.golferId = golfer;
    for (const f of flags) {
      if (f === 'ready') slot.ready = true;
      else if (f === 'open') slot.cursor = 1;
      else if (f.startsWith('row=')) slot.cursor = Math.min(slotRows(slot).length - 1, Number(f.slice(4)) || 0);
      else if (f.startsWith('name=')) slot.name = decodeURIComponent(f.slice(5)).slice(0, 16);
      else if (f === 'analog') slot.swing = 'analog';
      else if (f === 'am') slot.tee = 'am';
      else if (f.startsWith('diff=') && f.slice(5) in DIFFICULTIES) slot.difficulty = f.slice(5) as DifficultyId;
      else if (f === 'drop') syncDevices(s, (id) => id !== slot.device);
    }
  });
}

declare global {
  interface Window {
    __pads?: {
      button(pad: number, button: number, down: boolean): void;
      axes(pad: number, a: number[]): void;
      /** Plug a pad in or pull it out. */
      connect(pad: number, on: boolean): void;
      rumbles: { pad: number; ms: number }[];
    };
  }
}

/** Standard-mapping pads behind navigator.getGamepads, with rumble recorded. */
function installFakePads(n: number): void {
  const rumbles: { pad: number; ms: number }[] = [];
  const list = Array.from({ length: n }, (_, i) => ({
    id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
    index: i,
    connected: true,
    mapping: 'standard',
    timestamp: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    axes: [0, 0, 0, 0],
    vibrationActuator: {
      playEffect(_type: string, p: { duration: number }) {
        rumbles.push({ pad: i, ms: p.duration });
        return Promise.resolve('complete');
      },
    },
    hapticActuators: [],
  }));
  const slots: ((typeof list)[number] | null)[] = [0, 1, 2, 3].map((i) => list[i] ?? null);
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => slots });
  window.__pads = {
    button(pad, b, down) {
      const p = list[pad];
      if (!p) return;
      p.buttons[b] = { pressed: down, touched: down, value: down ? 1 : 0 };
      p.timestamp = performance.now();
    },
    axes(pad, a) {
      const p = list[pad];
      if (!p) return;
      for (let i = 0; i < 4; i++) if (typeof a[i] === 'number') p.axes[i] = a[i];
      p.timestamp = performance.now();
    },
    connect(pad, on) {
      const p = list[pad];
      if (!p) return;
      p.connected = on;
      slots[pad] = on ? p : null;
      window.dispatchEvent(new Event(on ? 'gamepadconnected' : 'gamepaddisconnected'));
    },
    rumbles,
  };
}

export default scene;
