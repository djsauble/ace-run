/**
 * Every UI screen with mock data.
 *   /?scene=ui-screen&screen=setup&players=3
 *   &setupPlayers=2&golfers=marcus,mara seeds Setup; &friends=1 puts friends on the mock scorecard.
 * Exposes window.__ui for flows: { events, current(), setupState(), input }.
 */
import type { DebugScene, PlayerStats, RoundConfig, ScreenId, UiEvents } from '../../core/types';
import { createUI, debugSetupState, setPlayerStats } from '../../ui';
import { debugInput, loadCourseModule, mockDeps, mockScorecard } from '../../ui/debugSupport';
import { STORAGE_KEY, defaultSetup, validateRoundConfig } from '../../ui/setupModel';
import { saveJSON } from '../../core/storage';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data';

const SCREENS: ScreenId[] = ['none', 'title', 'main', 'setup', 'settings', 'controls', 'loading', 'pause', 'scorecard', 'holeSummary', 'results'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  await loadCourseModule();
  const want = (params.get('screen') ?? 'title') as ScreenId;
  const screen = SCREENS.includes(want) ? want : 'title';
  const players = Math.min(4, Math.max(1, Number(params.get('players') ?? 2)));
  const holes = Math.min(18, Math.max(1, Number(params.get('holes') ?? (screen === 'results' ? 18 : 7))));
  if (params.get('fresh') === '1') localStorage.removeItem('ace-run:setup');
  // Seed Setup with N players, so its multi-player state can be screenshot.
  const sp = Number(params.get('setupPlayers') ?? 0);
  if (sp >= 1 && sp <= 4) {
    const seeded = defaultSetup(COURSES, GOLFERS);
    seeded.playerCount = sp;
    seeded.courseId = params.get('course') ?? seeded.courseId;
    if (params.get('custom') === '1') seeded.holes = 'custom';
    seeded.mode = (params.get('mode') as typeof seeded.mode | null) ?? seeded.mode;
    // golfers=marcus,mara: golfer per player, in order.
    (params.get('golfers') ?? '').split(',').forEach((id, i) => {
      if (id && i < 4 && GOLFERS.some((g) => g.id === id)) seeded.players[i].golferId = id;
    });
    saveJSON(STORAGE_KEY, seeded);
  }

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
  ui.show(screen);

  const hooks: { beforeUi: ((anyPressed: (a: string) => boolean) => void) | null } = { beforeUi: null };
  (window as unknown as { __ui: unknown }).__ui = {
    events,
    current: () => ui.current(),
    show: (id: ScreenId) => ui.show(id),
    setupState: () => debugSetupState(ui),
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

export default scene;
