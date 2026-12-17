/**
 * The shell (DESIGN §3, §4, §14, §17): boot, the one frame loop, settings, and the glue between the
 * menus and the director. The director runs the round; the shell decides when one starts and stops.
 */
import { defaultSettings, loadJSON, saveJSON } from '../core/storage';
import type { GameRenderer, InputAction, RoundConfig, Settings, UI } from '../core/types';
import { buildHoleWorld, drawHoleMap } from '../course';
import { COURSES, courseById } from '../courses';
import { DISCS, GOLFERS } from '../data';
import { createInput } from '../input';
import { roomFromUrl } from '../net/protocol';
import { createAudio, musicLevel } from '../audio';
import { createUI, perfOverlay, SETTINGS_KEY } from '../ui';
import type { Director, DirectorDeps, DirectorSnapshot, RoundOptions } from './api';
import { createPortraitSource } from './portraits';
import { createErrorPanel } from './shellErrors';
import { isQuickStart, parseQuickStart } from './shellQuick';

/** A frame longer than this is a stall or a hidden tab, not time the game should simulate. */
const MAX_DT = 0.1;
/** How often the shell looks for an error the director caught itself (s). */
const ERROR_POLL_S = 0.5;
const PLAYING_STAGES = new Set(['aim', 'swing', 'throw', 'flight', 'outcome', 'holeSummary', 'results']);
const MOVE_ACTIONS: InputAction[] = ['menuUp', 'menuDown', 'menuLeft', 'menuRight', 'tabPrev', 'tabNext'];

/** What tests read through window.__game. */
export interface GameHooks {
  snapshot(): DirectorSnapshot | null;
  /** DESIGN §4 calls it state(); same thing. */
  state(): DirectorSnapshot | null;
  readonly director: Director | null;
  ui: UI;
  input: ReturnType<typeof createInput>;
  settings: Settings;
  /** True once the GameRenderer exists. */
  readonly rendererCreated: boolean;
  /** Rounds started and finished since boot. */
  readonly rounds: { started: number; over: number };
}

let booted = false;

/** Saved settings over the defaults, keeping only fields of the right type. */
export function loadSettings(): Settings {
  const d = defaultSettings();
  const saved = loadJSON<Partial<Settings> | null>(SETTINGS_KEY, null);
  if (!saved || typeof saved !== 'object') {
    // First run: honor reduced motion by starting with the camera still.
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) d.cameraShake = false;
    return d;
  }
  const out = { ...d } as Record<string, unknown>;
  for (const k of Object.keys(d) as (keyof Settings)[]) {
    if (typeof saved[k] === typeof d[k]) out[k] = saved[k];
  }
  return out as unknown as Settings;
}

export interface StartOptions {
  /** Stands in for the real director. Debug scenes only. */
  createDirector?: (deps: DirectorDeps) => Director;
}

export function startApp(root: HTMLElement, startOpts: StartOptions = {}): void {
  // A second call would start a second frame loop and a second set of listeners.
  if (booted) return;
  booted = true;

  const canvas = gameCanvas();
  const settings = loadSettings();
  const input = createInput(window);
  const audio = createAudio();
  audio.setVolumes(settings.masterVolume, settings.sfxVolume, settings.ambienceVolume, musicLevel(settings));
  // The menu theme from the title on. Nothing loads until the first press unlocks sound.
  audio.setMusic?.('menu');

  let rendererP: Promise<GameRenderer> | null = null;
  let rendererCreated = false;
  const renderer = (): Promise<GameRenderer> => {
    rendererP ??= import('../render')
      .then((m) => m.createGameRenderer(canvas, settings))
      .then((gr) => {
        rendererCreated = true;
        perf?.setRenderer(gr, canvas);
        return gr;
      })
      .catch((err) => {
        rendererP = null;
        throw err;
      });
    return rendererP;
  };

  const ui = createUI(root, {
    input,
    settings,
    courses: COURSES,
    golfers: GOLFERS,
    discs: DISCS,
    portrait: createPortraitSource(GOLFERS, renderer),
    drawHoleMap(mapCanvas, courseId, holeNumber) {
      const ctx = mapCanvas.getContext('2d');
      if (!ctx) return;
      const world = buildHoleWorld(courseById(courseId), holeNumber);
      drawHoleMap(ctx, world, { width: mapCanvas.width, height: mapCanvas.height, teeUp: true, units: settings.units });
    },
  });

  // F3 or ?perf=1: frame times and render size, for reports from machines we cannot measure.
  const perf = perfOverlay(ui);

  const errors = createErrorPanel(root, { toMenu: () => leaveRound() });
  window.addEventListener('error', (e) => errors.report(e.error ?? e.message, 'a script'));
  window.addEventListener('unhandledrejection', (e) => errors.report(e.reason, 'a promise'));

  /* ── The director, loaded behind the title so the menus never wait for it ── */

  let director: Director | null = null;
  let directorP: Promise<Director> | null = null;
  const deps: DirectorDeps = { canvas, ui, input, audio, settings, renderer };
  const rounds = { started: 0, over: 0 };
  const getDirector = (): Promise<Director> => {
    if (directorP) return directorP;
    const factory = startOpts.createDirector
      ? Promise.resolve(startOpts.createDirector)
      : loadDirectorModule().then((m) => m.createDirector);
    directorP = factory
      .then((create) => {
        const d = create(deps);
        d.on('roundOver', () => {
          // The results screen is up and in charge; it emits restartRound or quitToMenu.
          rounds.over++;
        });
        director = d;
        return d;
      })
      .catch((err) => {
        directorP = null;
        throw err;
      });
    return directorP;
  };

  /* ── Rounds ── */

  let last: { config: RoundConfig; opts: RoundOptions } | null = null;
  let token = 0;
  /** Quick-start rounds are ready for a screenshot once play begins. */
  let readyOnPlay = false;

  async function beginRound(config: RoundConfig, opts: RoundOptions): Promise<void> {
    const mine = ++token;
    last = { config, opts };
    if (ui.current() !== 'loading') {
      ui.show('loading');
      const course = COURSES.find((c) => c.id === config.courseId);
      ui.setLoading(0, `Walking to the first tee at ${course?.name ?? 'the course'}.`);
    }
    try {
      const d = await getDirector();
      if (mine !== token) return;
      if (d.active) d.endRound();
      rounds.started++;
      await d.startRound(config, opts);
    } catch (err) {
      if (mine !== token) return;
      errors.report(err, 'starting the round');
    }
  }

  function leaveRound(): void {
    token++;
    // An online round: leave the room too, so the others stop waiting on this screen.
    const net = last?.opts.net;
    if (net) {
      last = null;
      try {
        net.leave();
      } catch (err) {
        console.warn('leaving the online room failed', err);
      }
    }
    try {
      director?.endRound();
    } catch (err) {
      errors.report(err, 'ending the round');
    }
    ui.hud.setVisible(false);
    ui.holeCard(null);
    audio.setMusic?.('menu');
    if (ui.current() !== 'main') ui.show('main');
  }

  function pauseRound(): void {
    const d = director;
    if (!d?.active || d.paused) return;
    d.pause();
    ui.show('pause');
  }

  ui.on('startRound', (config) => {
    readyOnPlay = false;
    void beginRound(config, {});
  });
  ui.on('startOnline', ({ config, link }) => {
    readyOnPlay = false;
    void beginRound(config, { net: link });
  });
  // After an online round: the round ends here, the room stays open.
  ui.on('toLobby', () => {
    token++;
    last = null;
    try {
      director?.endRound();
    } catch (err) {
      errors.report(err, 'ending the round');
    }
    ui.hud.setVisible(false);
    ui.holeCard(null);
    audio.setMusic?.('menu');
    ui.show('online');
  });
  ui.on('resume', () => director?.resume());
  ui.on('quitToMenu', () => leaveRound());
  ui.on('restartRound', () => {
    // One screen cannot start an online round over for everyone.
    if (!last || last.opts.net) return leaveRound();
    // Pause's Restart leaves the screen at 'none'; show the bar while the round rebuilds.
    void beginRound(last.config, last.opts);
  });
  ui.on('settingsChanged', (next) => {
    Object.assign(settings, next);
    saveJSON(SETTINGS_KEY, settings);
    audio.setVolumes(settings.masterVolume, settings.sfxVolume, settings.ambienceVolume, musicLevel(settings, !!director?.paused));
    try {
      director?.applySettings();
    } catch (err) {
      errors.report(err, 'applying settings');
    }
  });

  // A dropped pad pauses inside the director, which knows whose seat it was.
  // A hidden tab pauses a round with a human in it; bots may play on in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || ui.current() !== 'none' || !last) return;
    const seats = last.opts.autoplay ?? [];
    if (last.config.players.some((_, i) => !seats[i])) pauseRound();
  });

  // Browsers want a gesture before sound.
  const unlock = (): void => audio.unlock();
  window.addEventListener('keydown', unlock, { capture: true });
  window.addEventListener('pointerdown', unlock, { capture: true });

  /* ── Hooks for tests ── */

  const hooks: GameHooks = {
    snapshot: () => director?.snapshot() ?? null,
    state: () => director?.snapshot() ?? null,
    get director() {
      return director;
    },
    ui,
    input,
    settings,
    get rendererCreated() {
      return rendererCreated;
    },
    rounds,
  };
  window.__game = hooks;

  /* ── Boot: the title at once, or straight into a quick-start round ── */

  const params = new URLSearchParams(location.search);
  if (isQuickStart(params)) {
    try {
      const { config, opts } = parseQuickStart(params, COURSES, GOLFERS);
      readyOnPlay = true;
      void beginRound(config, opts);
    } catch (err) {
      ui.show('main');
      errors.report(err, 'the quick-start URL');
    }
  } else {
    // An invite link opens the room at once; any other visit starts at the title.
    ui.show(roomFromUrl(location.href) ? 'online' : 'title');
    window.__READY__ = true;
    // Warm the director's code after the first paint, so Start does not wait on it.
    requestAnimationFrame(() => setTimeout(() => getDirector().catch((err) => console.warn('director failed to load', err)), 0));
  }

  /* ── The one frame loop ── */

  let lastT = -1;
  let errorPollS = 0;
  let unlocked = false;
  let lastDirectorError: string | null = null;

  function menuSounds(): void {
    const screen = ui.current();
    if (screen === 'none' || screen === 'loading') return;
    const dev = input.any();
    if (dev.pressed('back')) audio.play('uiBack');
    else if (dev.pressed('confirm') || (screen === 'title' && (dev.pressed('swing') || dev.pressed('skip')))) audio.play('uiSelect');
    else if (MOVE_ACTIONS.some((a) => dev.repeat(a))) audio.play('uiMove');
  }

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = lastT < 0 ? 1 / 60 : Math.min(MAX_DT, Math.max(0, (now - lastT) / 1000));
    lastT = now;
    try {
      perf?.frame(now);
      input.update(dt);
      if (!unlocked && input.devices().some((d) => d.kind === 'gamepad' && d.pressed('confirm'))) {
        unlocked = true;
        audio.unlock();
      }
      if (errors.open) {
        errors.update(input);
        return;
      }
      const d = director;
      // Read before ui.update: Esc on the pause screen resumes there, and must not pause again here.
      const wantPause = !!d?.active && !d.paused && ui.current() === 'none' && input.any().pressed('pause');
      menuSounds();
      ui.update(dt);
      if (wantPause) pauseRound();
      // The director updates audio itself while a round runs.
      if (d?.active) d.update(dt);
      else audio.update(dt);
      if (d) watchDirector(d, dt);
    } catch (err) {
      errors.report(err, 'the frame loop');
    }
  }

  function watchDirector(d: Director, dt: number): void {
    if (readyOnPlay && d.active) {
      const snap = d.snapshot();
      if (PLAYING_STAGES.has(snap.stage)) {
        readyOnPlay = false;
        window.__READY__ = true;
      }
    }
    errorPollS += dt;
    if (errorPollS < ERROR_POLL_S) return;
    errorPollS = 0;
    const err = d.snapshot().error;
    if (err && err !== lastDirectorError) {
      lastDirectorError = err;
      errors.report(new Error(err), 'the director');
    }
  }

  requestAnimationFrame(frame);
}

// A glob, not a plain import, so the title still boots while the director file is missing or broken.
const DIRECTOR = import.meta.glob<{ createDirector: (deps: DirectorDeps) => Director }>('./director.ts');

function loadDirectorModule(): Promise<{ createDirector: (deps: DirectorDeps) => Director }> {
  const load = DIRECTOR['./director.ts'];
  return load ? load() : Promise.reject(new Error('The director (src/app/director.ts) is missing.'));
}

function gameCanvas(): HTMLCanvasElement {
  const found = document.getElementById('game');
  if (found instanceof HTMLCanvasElement) return found;
  const c = document.createElement('canvas');
  c.id = 'game';
  document.body.prepend(c);
  return c;
}

