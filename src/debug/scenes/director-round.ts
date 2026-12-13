/**
 * A real round through the director, with real input, UI, audio, and a lazy renderer, and its own
 * frame loop. The director is on window.__director; window.__game.state() is its snapshot.
 *
 *   /?scene=director-round&course=cedar-hollow&holes=1-3&players=2&autoplay=casual&speed=8
 *
 * course: course id. holes: "3", "1-3", or "1,4,7". players: 1..4. autoplay: a persona for every
 * seat, or one per seat ("casual,none"); empty means humans. speed: time scale. startDistanceM:
 * start hole one this far from the basket. golfers: ids by seat. difficulty: id (or one per seat).
 * mechanic: threeClick | analog. devices: kbm | pad0..pad3 by seat. Also seed, wind, time, mode, quality, fast=1, units=m|ft.
 * ready() fires at the first aim, or at the stage named by readyAt (intro, results, ...).
 */
import { PLAYER_COLORS } from '../../core/constants';
import { defaultSettings } from '../../core/storage';
import type {
  BotPersona, DebugScene, DeviceId, DifficultyId, GameMode, GameRenderer, GraphicsQuality, PlayerConfig, RoundConfig, SwingMechanic,
  TimeOfDayId, WindPresetId,
} from '../../core/types';
import { createAudio } from '../../audio';
import { buildHoleWorld, drawHoleMap } from '../../course';
import { COURSES, courseById } from '../../courses';
import { DIFFICULTIES, DISCS, GOLFERS, PERSONAS, ROSTER, golferById } from '../../data';
import { createInput } from '../../input';
import { createGameRenderer, renderPortrait } from '../../render';
import { createUI } from '../../ui';
import { createDirector } from '../../app/director';
import type { RoundOptions } from '../../app/api';

declare global {
  interface Window {
    __director?: ReturnType<typeof createDirector>;
  }
}

function parseHoles(spec: string | null, max: number): number[] {
  const s = (spec ?? '1').trim();
  const m = /^(\d+)-(\d+)$/.exec(s);
  let list: number[];
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    list = [];
    for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1) list.push(i);
  } else {
    list = s.split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n));
  }
  list = list.filter((n) => n >= 1 && n <= max);
  return list.length ? list : [1];
}

function perSeat<T extends string>(spec: string | null, n: number, ok: (v: string) => boolean, fallback: T | null): (T | null)[] {
  const parts = (spec ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const out: (T | null)[] = [];
  for (let i = 0; i < n; i++) {
    const v = parts.length ? parts[Math.min(i, parts.length - 1)] : null;
    out.push(v && ok(v) ? (v as T) : v === 'none' ? null : fallback);
  }
  return out;
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const course = params.get('course') ? courseById(params.get('course')!) : COURSES[0];
  const nPlayers = Math.max(1, Math.min(4, Number(params.get('players') ?? 1) || 1));
  const holes = parseHoles(params.get('holes'), course.holes.length);
  const autoplay = perSeat<BotPersona['id']>(params.get('autoplay'), nPlayers, (v) => v in PERSONAS, null);
  const diffs = perSeat<DifficultyId>(params.get('difficulty'), nPlayers, (v) => v in DIFFICULTIES, 'amateur');
  const mechs = perSeat<SwingMechanic>(params.get('mechanic'), nPlayers, (v) => v === 'threeClick' || v === 'analog', 'threeClick');
  const golferIds = (params.get('golfers') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const devices = perSeat<DeviceId>(params.get('devices'), nPlayers, (v) => ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'].includes(v), 'kbm');
  const names = ['Player 1', 'Player 2', 'Player 3', 'Player 4'];

  const players: PlayerConfig[] = [];
  for (let i = 0; i < nPlayers; i++) {
    const gid = golferIds[i] ?? (i === 0 ? 'bo' : ROSTER[(i * 3) % ROSTER.length].id);
    const g = golferById(gid);
    players.push({
      name: autoplay[i] ? g.name.split(' ')[0] : names[i],
      golferId: g.id,
      device: devices[i] ?? 'kbm',
      swing: mechs[i] ?? 'threeClick',
      difficulty: diffs[i] ?? 'amateur',
      tee: 'pro',
      color: PLAYER_COLORS[i % PLAYER_COLORS.length],
    });
  }
  const config: RoundConfig = {
    courseId: course.id,
    holes,
    mode: (params.get('mode') as GameMode) ?? (nPlayers === 1 ? 'stroke' : 'stroke'),
    players,
    wind: (params.get('wind') as WindPresetId) ?? course.defaultWind,
    timeOfDay: (params.get('time') as TimeOfDayId) ?? course.defaultTime,
    gimmeM: Number(params.get('gimme') ?? 3),
    maxOverPar: 4,
    seed: Number(params.get('seed') ?? 7),
  };
  const opts: RoundOptions = {
    autoplay: autoplay.some(Boolean) ? autoplay : null,
    timeScale: Number(params.get('speed') ?? 1) || 1,
    startDistanceM: Number(params.get('startDistanceM') ?? 0) || 0,
  };

  const settings = defaultSettings();
  settings.graphics = (params.get('quality') as GraphicsQuality) ?? 'high';
  settings.fastPlay = params.get('fast') === '1';
  if (params.get('units') === 'm' || params.get('units') === 'ft') settings.units = params.get('units') as 'm' | 'ft';

  const input = createInput(window);
  const audio = createAudio();
  let grP: Promise<GameRenderer> | null = null;
  const renderer = (): Promise<GameRenderer> => (grP ??= createGameRenderer(canvas, settings));
  const ui = createUI(root, {
    input,
    settings,
    courses: COURSES,
    golfers: GOLFERS,
    discs: DISCS,
    portrait: async (id) => renderPortrait(await renderer(), golferById(id), 160),
    drawHoleMap(c, courseId, holeNumber) {
      const ctx = c.getContext('2d');
      if (!ctx) return;
      drawHoleMap(ctx, buildHoleWorld(courseById(courseId), holeNumber), { width: c.width, height: c.height, teeUp: true });
    },
  });
  const unlock = () => audio.unlock();
  window.addEventListener('keydown', unlock);
  window.addEventListener('pointerdown', unlock);

  const director = createDirector({ canvas, ui, input, audio, settings, renderer });
  window.__director = director;
  /** Time spent in director.update per stage, for the frame-budget check. */
  const frameStats: Record<string, { frames: number; totalMs: number; maxMs: number; over8: number }> = {};
  const game = { state: () => director.snapshot(), config, opts, roundOver: 0, frameStats };
  window.__game = game;
  director.on('roundOver', () => {
    game.roundOver++;
  });

  ui.on('restartRound', () => void director.startRound(config, opts));
  ui.on('quitToMenu', () => director.endRound());
  ui.on('settingsChanged', (s) => {
    Object.assign(settings, s);
    director.applySettings();
  });

  const readyAt = params.get('readyAt');
  let isReady = false;
  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    input.update(dt);
    // Before ui.update: the Esc that resumes from the pause screen must not pause again.
    if (director.active && !director.paused && ui.current() === 'none' && input.any().pressed('pause')) {
      director.pause();
      ui.show('pause');
    }
    ui.update(dt);
    const stage = director.snapshot().stage;
    const t0 = performance.now();
    director.update(dt);
    const ms = performance.now() - t0;
    const fs = (frameStats[stage] ??= { frames: 0, totalMs: 0, maxMs: 0, over8: 0 });
    fs.frames++;
    fs.totalMs += ms;
    fs.maxMs = Math.max(fs.maxMs, ms);
    if (ms > 8) fs.over8++;
    if (!isReady) {
      const st = director.snapshot().stage;
      if (readyAt ? st === readyAt : st === 'aim' || st === 'swing' || st === 'results') {
        isReady = true;
        ready();
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  ui.show('loading');
  await director.startRound(config, opts);
};

export default scene;
