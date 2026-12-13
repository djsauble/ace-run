/**
 * Quick-start URLs (DESIGN §4): `?quick=1` or `?autoplay=casual` skip the menus. Pure, so it runs in Node.
 */
import { DEFAULT_GIMME_M, DEFAULT_MAX_OVER_PAR, PLAYER_COLORS } from '../core/constants';
import type {
  BotPersona, CourseDef, DeviceId, DifficultyId, GameMode, GolferDef, PlayerConfig, RoundConfig, SwingMechanic,
  TeeId, TimeOfDayId, WindPresetId,
} from '../core/types';
import type { RoundOptions } from './api';

export interface QuickStart {
  config: RoundConfig;
  opts: RoundOptions;
}

const MODES: GameMode[] = ['stroke', 'match', 'skins', 'practice'];
const WINDS: WindPresetId[] = ['calm', 'breezy', 'windy', 'gusty'];
const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];
const DEVICES: DeviceId[] = ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'];
const DIFFS: DifficultyId[] = ['rookie', 'amateur', 'pro', 'tour'];
const PERSONA_IDS: BotPersona['id'][] = ['novice', 'casual', 'skilled', 'expert'];
const TEES: TeeId[] = ['pro', 'am'];
/** Distinct looks by default, so hot-seat players and bots tell each other apart. */
const DEFAULT_GOLFERS = ['bo', 'ingrid', 'kofi', 'mara', 'dane', 'priya', 'tomas', 'june'];

/** True when the URL asks to skip the menus. */
export function isQuickStart(params: URLSearchParams): boolean {
  return params.has('autoplay') || (params.has('quick') && params.get('quick') !== '0');
}

function list(v: string | null): string[] {
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function oneOf<T extends string>(v: string, allowed: readonly T[], what: string): T {
  if (!allowed.includes(v as T)) throw new Error(`Unknown ${what} "${v}". Try ${allowed.join(', ')}.`);
  return v as T;
}

/** Per-player values: one value applies to everyone, a list goes player by player and repeats its last entry. */
function perPlayer<T extends string>(raw: string | null, n: number, allowed: readonly T[], fallback: T, what: string): T[] {
  const vals = list(raw).map((v) => oneOf(v, allowed, what));
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(vals[Math.min(i, vals.length - 1)] ?? fallback);
  return out;
}

/** "1-3", "1,5,9", "2-4,9", "front", "back", or "all". */
export function parseHoles(raw: string | null, course: CourseDef): number[] {
  const all = course.holes.map((h) => h.number);
  if (!raw || raw === 'all') return all;
  if (raw === 'front') return all.slice(0, 9);
  if (raw === 'back') return all.slice(9, 18);
  const out: number[] = [];
  for (const part of list(raw)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw new Error(`Cannot read holes "${raw}". Try 1-3 or 1,5,9.`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    const step = b >= a ? 1 : -1;
    for (let n = a; n !== b + step; n += step) out.push(n);
  }
  for (const n of out) if (!all.includes(n)) throw new Error(`${course.name} has no hole ${n}.`);
  if (!out.length) throw new Error(`No holes in "${raw}".`);
  return out;
}

function num(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${key} must be a number, got "${raw}".`);
  return n;
}

/** Build a round from quick-start params. Throws with a plain message when a param is wrong. */
export function parseQuickStart(params: URLSearchParams, courses: CourseDef[], golfers: GolferDef[]): QuickStart {
  const courseId = params.get('course') ?? courses[0]?.id;
  const course = courses.find((c) => c.id === courseId);
  if (!course) throw new Error(`Unknown course "${courseId}". Try ${courses.map((c) => c.id).join(', ')}.`);

  const mode = oneOf(params.get('mode') ?? 'stroke', MODES, 'mode');
  const personas = list(params.get('autoplay')).map((p) => oneOf(p, PERSONA_IDS, 'autoplay persona'));
  const golferIds = list(params.get('golfers'));

  let players = num(params, 'players') ?? Math.max(personas.length, golferIds.length, 1);
  if (mode === 'practice') players = 1;
  else if ((mode === 'match' || mode === 'skins') && players < 2) players = 2;
  players = Math.round(players);
  if (players < 1 || players > 4) throw new Error(`players must be 1 to 4, got ${players}.`);

  const ids = golfers.map((g) => g.id);
  for (const g of golferIds) if (!ids.includes(g)) throw new Error(`Unknown golfer "${g}". Try ${ids.join(', ')}.`);
  const defaults = DEFAULT_GOLFERS.filter((g) => ids.includes(g)).concat(ids.filter((g) => !DEFAULT_GOLFERS.includes(g)));

  const diffs = perPlayer(params.get('difficulty'), players, DIFFS, 'amateur', 'difficulty');
  const swings = perPlayer<SwingMechanic>(params.get('mechanic'), players, ['threeClick', 'analog'], 'threeClick', 'mechanic');
  const devices = perPlayer(params.get('device'), players, DEVICES, 'kbm', 'device');
  const tees = perPlayer(params.get('tee'), players, TEES, 'pro', 'tee');

  const unused = defaults.filter((g) => !golferIds.includes(g));
  let next = 0;
  const cfgPlayers: PlayerConfig[] = [];
  for (let i = 0; i < players; i++) {
    cfgPlayers.push({
      name: `Player ${i + 1}`,
      golferId: golferIds[i] ?? unused[next++ % unused.length] ?? defaults[0],
      device: devices[i],
      swing: swings[i],
      difficulty: diffs[i],
      tee: tees[i],
      color: PLAYER_COLORS[i],
    });
  }

  const gimme = num(params, 'gimme');
  const config: RoundConfig = {
    courseId: course.id,
    holes: parseHoles(params.get('holes'), course),
    mode,
    players: cfgPlayers,
    wind: params.has('wind') ? oneOf(params.get('wind')!, WINDS, 'wind') : course.defaultWind,
    timeOfDay: params.has('time') ? oneOf(params.get('time')!, TIMES, 'time') : course.defaultTime,
    gimmeM: gimme ?? DEFAULT_GIMME_M,
    maxOverPar: num(params, 'pickup') ?? DEFAULT_MAX_OVER_PAR,
    // A fixed default keeps quick-start rounds repeatable for tests.
    seed: num(params, 'seed') ?? 1,
  };

  const opts: RoundOptions = {};
  if (personas.length) {
    const seats: (BotPersona['id'] | null)[] = [];
    for (let i = 0; i < players; i++) seats.push(personas[Math.min(i, personas.length - 1)]);
    opts.autoplay = seats;
  }
  const speed = num(params, 'speed');
  if (speed !== undefined) {
    if (speed <= 0) throw new Error(`speed must be above 0, got ${speed}.`);
    opts.timeScale = speed;
  }
  const start = num(params, 'startDistanceM');
  if (start !== undefined) {
    if (start <= 0) throw new Error(`startDistanceM must be above 0, got ${start}.`);
    opts.startDistanceM = start;
  }
  return { config, opts };
}
