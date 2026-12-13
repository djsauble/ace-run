/**
 * The Setup screen's state and how it becomes a RoundConfig. Pure, so it runs in Node tests.
 * The screen reads and writes this; nothing here touches the DOM.
 */
import { DEFAULT_GIMME_M, DEFAULT_MAX_OVER_PAR, PLAYER_COLORS } from '../core/constants';
import { hashSeed } from '../core/rng';
import type {
  CourseDef, DeviceId, DifficultyId, GameMode, GolferDef, PlayerConfig, RoundConfig, SwingMechanic, TeeId,
  TimeOfDayId, WindPresetId,
} from '../core/types';

export type HolesChoice = 'all' | 'front' | 'back' | 'custom';

export interface SetupPlayer {
  /** Empty means the default name. */
  name: string;
  golferId: string;
  device: DeviceId;
  swing: SwingMechanic;
  difficulty: DifficultyId;
  tee: TeeId;
  /** Set once the player picks a device, so the defaults stop following the active one. */
  deviceChosen?: boolean;
}

export interface SetupState {
  courseId: string;
  holes: HolesChoice;
  /** Custom range, 1-based hole numbers, inclusive. */
  from: number;
  to: number;
  mode: GameMode;
  /** 'course' follows the course's own default. */
  wind: WindPresetId | 'course';
  time: TimeOfDayId | 'course';
  gimmeM: number;
  playerCount: number;
  /** Always four, so changing the count never loses a player's picks. */
  players: SetupPlayer[];
}

export const MODES: GameMode[] = ['stroke', 'match', 'skins', 'practice'];
export const WINDS: (WindPresetId | 'course')[] = ['course', 'calm', 'breezy', 'windy', 'gusty'];
export const TIMES: (TimeOfDayId | 'course')[] = ['course', 'morning', 'midday', 'golden', 'overcast'];
export const GIMMES = [0, 1, 2, 3, 4, 5];
export const DEVICES: DeviceId[] = ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'];
export const SWINGS: SwingMechanic[] = ['threeClick', 'analog'];
export const DIFFS: DifficultyId[] = ['rookie', 'amateur', 'pro', 'tour'];
export const TEES: TeeId[] = ['pro', 'am'];

export const STORAGE_KEY = 'setup';

export function defaultPlayerName(i: number): string {
  return `Player ${i + 1}`;
}

/** Picker order: friends first (DESIGN §12), then the roster, each in data order. */
export function golferOrder(golfers: readonly GolferDef[]): GolferDef[] {
  return [...golfers.filter((g) => g.custom), ...golfers.filter((g) => !g.custom)];
}

/** Where a golfer sits in the picker and who the arrows lead to. Wraps like the picker does. */
export function golferPosition(order: readonly GolferDef[], id: string): { index: number; count: number; prev: GolferDef; next: GolferDef } {
  const count = order.length;
  const index = Math.max(0, order.findIndex((g) => g.id === id));
  return { index, count, prev: order[(index - 1 + count) % count], next: order[(index + 1) % count] };
}

/** "Right-handed, backhand · Millbrook", without a dangling separator when the hometown is blank. */
export function golferMeta(g: GolferDef): string {
  const hand = `${g.handedness === 'left' ? 'Left' : 'Right'}-handed, ${g.preferredStyle}`;
  const town = g.hometown.trim();
  return town ? `${hand} · ${town}` : hand;
}

/** Quoted nickname, or empty when there is none. */
export function golferNickname(g: GolferDef): string {
  const nick = g.nickname.trim();
  return nick ? `“${nick}”` : '';
}

/** Name suggestions for a player: the default, the golfer's first name, the nickname. No blanks or repeats. */
export function nameSuggestions(i: number, g: GolferDef, current: string): string[] {
  const list: string[] = [];
  for (const n of [defaultPlayerName(i), g.name.split(' ')[0], g.nickname]) {
    const t = n.trim();
    if (t && !list.includes(t)) list.push(t);
  }
  const cur = current.trim();
  if (cur && !list.includes(cur)) list.unshift(cur);
  return list;
}

export function defaultSetup(courses: CourseDef[], golfers: GolferDef[]): SetupState {
  const course = courses[0];
  const n = course ? course.holes.length : 18;
  const players: SetupPlayer[] = [];
  // Defaults come from the roster, so adding a friend never changes anyone's default golfer.
  const roster = golfers.some((g) => !g.custom) ? golfers.filter((g) => !g.custom) : golfers;
  for (let i = 0; i < 4; i++) {
    players.push({
      name: '',
      // Different golfers by default so hot-seat players tell each other apart.
      golferId: roster.length ? roster[(roster.length > 5 ? 5 + i : i) % roster.length].id : '',
      device: i === 0 ? 'kbm' : (DEVICES[i] as DeviceId),
      swing: 'threeClick',
      difficulty: 'amateur',
      tee: 'pro',
    });
  }
  return {
    courseId: course ? course.id : '',
    holes: 'all',
    from: 1,
    to: n,
    mode: 'stroke',
    wind: 'course',
    time: 'course',
    gimmeM: DEFAULT_GIMME_M,
    playerCount: 1,
    players,
  };
}

function pick<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/** Merge a stored setup over the defaults, dropping anything the current data no longer has. */
export function sanitizeSetup(raw: unknown, courses: CourseDef[], golfers: GolferDef[]): SetupState {
  const d = defaultSetup(courses, golfers);
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<SetupState>;
  const course = courses.find((c) => c.id === r.courseId);
  const s: SetupState = {
    ...d,
    courseId: course ? course.id : d.courseId,
    holes: pick(r.holes, ['all', 'front', 'back', 'custom'] as const, d.holes),
    from: typeof r.from === 'number' ? r.from : d.from,
    to: typeof r.to === 'number' ? r.to : d.to,
    mode: pick(r.mode, MODES, d.mode),
    wind: pick(r.wind, WINDS, d.wind),
    time: pick(r.time, TIMES, d.time),
    gimmeM: pick(r.gimmeM, GIMMES, d.gimmeM),
    playerCount: typeof r.playerCount === 'number' ? Math.round(r.playerCount) : d.playerCount,
    players: d.players.map((dp, i) => {
      const p = Array.isArray(r.players) ? (r.players[i] as Partial<SetupPlayer> | undefined) : undefined;
      if (!p || typeof p !== 'object') return dp;
      return {
        name: typeof p.name === 'string' ? p.name.slice(0, 16) : dp.name,
        golferId: golfers.some((g) => g.id === p.golferId) ? (p.golferId as string) : dp.golferId,
        device: pick(p.device, DEVICES, dp.device),
        swing: pick(p.swing, SWINGS, dp.swing),
        difficulty: pick(p.difficulty, DIFFS, dp.difficulty),
        tee: pick(p.tee, TEES, dp.tee),
        deviceChosen: p.deviceChosen === true,
      };
    }),
  };
  return normalize(s, courses);
}

/**
 * Give players who never picked a device a sensible one: player one gets the device in use, the
 * rest get connected devices nobody has yet, then the remaining pads.
 */
export function assignDevices(s: SetupState, active: DeviceId, connected: DeviceId[]): void {
  const used = new Set<DeviceId>();
  s.players.forEach((p, i) => {
    if (p.deviceChosen) {
      used.add(p.device);
      return;
    }
    let pickId: DeviceId | undefined;
    if (i === 0) pickId = active;
    else {
      const order = [...connected.filter((d) => d !== 'kbm'), ...connected.filter((d) => d === 'kbm'), ...DEVICES.filter((d) => d !== 'kbm')];
      pickId = order.find((d) => !used.has(d));
    }
    p.device = pickId ?? p.device;
    used.add(p.device);
  });
}

/** Keep the state self-consistent after any change. */
export function normalize(s: SetupState, courses: CourseDef[]): SetupState {
  const course = courses.find((c) => c.id === s.courseId) ?? courses[0];
  const n = course ? course.holes.length : 18;
  s.playerCount = Math.min(4, Math.max(1, s.playerCount));
  if (s.mode === 'practice') s.playerCount = 1;
  if ((s.mode === 'match' || s.mode === 'skins') && s.playerCount < 2) s.playerCount = 2;
  const opts = holesOptions(n);
  if (!opts.includes(s.holes)) s.holes = 'all';
  s.from = Math.min(n, Math.max(1, Math.round(s.from)));
  s.to = Math.min(n, Math.max(s.from, Math.round(s.to)));
  return s;
}

/** Front and back nines only make sense on a full eighteen. */
export function holesOptions(holeCount: number): HolesChoice[] {
  return holeCount >= 18 ? ['all', 'front', 'back', 'custom'] : ['all', 'custom'];
}

export function holesLabel(choice: HolesChoice, holeCount: number): string {
  switch (choice) {
    case 'all':
      return holeCount === 18 ? 'All eighteen' : `All ${holeCount}`;
    case 'front':
      return 'Front nine';
    case 'back':
      return 'Back nine';
    case 'custom':
      return 'Custom range';
  }
}

/** Hole numbers in play order. */
export function holeNumbers(s: SetupState, course: CourseDef): number[] {
  const all = course.holes.map((h) => h.number);
  switch (s.holes) {
    case 'front':
      return all.slice(0, 9);
    case 'back':
      return all.slice(9, 18);
    case 'custom':
      return all.slice(s.from - 1, s.to);
    default:
      return all;
  }
}

export function playerName(s: SetupState, i: number): string {
  const n = s.players[i].name.trim();
  return n || defaultPlayerName(i);
}

/** Cycle an option list by dir, wrapping. */
export function cycle<T>(list: readonly T[], current: T, dir: number): T {
  const i = list.indexOf(current);
  const n = list.length;
  return list[(((i < 0 ? 0 : i) + dir) % n + n) % n];
}

let seedCounter = 0;

export function toRoundConfig(s: SetupState, courses: CourseDef[], seed?: number): RoundConfig {
  const course = courses.find((c) => c.id === s.courseId) ?? courses[0];
  const players: PlayerConfig[] = [];
  for (let i = 0; i < s.playerCount; i++) {
    const p = s.players[i];
    players.push({
      name: playerName(s, i),
      golferId: p.golferId,
      device: p.device,
      swing: p.swing,
      difficulty: p.difficulty,
      tee: p.tee,
      color: PLAYER_COLORS[i],
    });
  }
  return {
    courseId: course.id,
    holes: holeNumbers(s, course),
    mode: s.mode,
    players,
    wind: s.wind === 'course' ? course.defaultWind : s.wind,
    timeOfDay: s.time === 'course' ? course.defaultTime : s.time,
    gimmeM: s.gimmeM,
    maxOverPar: DEFAULT_MAX_OVER_PAR,
    // A fresh day each round; the wall clock is only a seed source, never game logic.
    seed: seed ?? hashSeed('round', Date.now(), seedCounter++),
  };
}

/** Problems with a config, or an empty list. Used by tests and the e2e flow. */
export function validateRoundConfig(cfg: RoundConfig, courses: CourseDef[], golfers: GolferDef[]): string[] {
  const errs: string[] = [];
  const course = courses.find((c) => c.id === cfg.courseId);
  if (!course) errs.push(`unknown course ${cfg.courseId}`);
  if (!Array.isArray(cfg.holes) || cfg.holes.length === 0) errs.push('no holes');
  else if (course) {
    for (const n of cfg.holes) if (!course.holes.some((h) => h.number === n)) errs.push(`no hole ${n}`);
  }
  if (!MODES.includes(cfg.mode)) errs.push(`bad mode ${cfg.mode}`);
  if (cfg.players.length < 1 || cfg.players.length > 4) errs.push('player count out of range');
  if (cfg.mode === 'practice' && cfg.players.length !== 1) errs.push('practice is one player');
  if ((cfg.mode === 'match' || cfg.mode === 'skins') && cfg.players.length < 2) errs.push(`${cfg.mode} needs two players`);
  cfg.players.forEach((p, i) => {
    if (!p.name.trim()) errs.push(`player ${i + 1} has no name`);
    if (!golfers.some((g) => g.id === p.golferId)) errs.push(`player ${i + 1} has unknown golfer ${p.golferId}`);
    if (!DEVICES.includes(p.device)) errs.push(`player ${i + 1} bad device`);
    if (!SWINGS.includes(p.swing)) errs.push(`player ${i + 1} bad swing`);
    if (!DIFFS.includes(p.difficulty)) errs.push(`player ${i + 1} bad difficulty`);
    if (!TEES.includes(p.tee)) errs.push(`player ${i + 1} bad tee`);
    if (!/^#[0-9a-f]{6}$/i.test(p.color)) errs.push(`player ${i + 1} bad color`);
  });
  if (!WINDS.includes(cfg.wind) || cfg.wind === ('course' as string)) errs.push(`bad wind ${cfg.wind}`);
  if (!TIMES.includes(cfg.timeOfDay) || cfg.timeOfDay === ('course' as string)) errs.push(`bad time ${cfg.timeOfDay}`);
  if (!(cfg.gimmeM >= 0)) errs.push('bad gimme');
  if (!(cfg.maxOverPar >= 0)) errs.push('bad pickup');
  if (!Number.isFinite(cfg.seed)) errs.push('bad seed');
  return errs;
}

/** Path length of a hole from its authoring data, for the course card before any world is built. */
export function holeLengthM(course: CourseDef, number: number): number {
  const hole = course.holes.find((h) => h.number === number);
  if (!hole) return 0;
  let len = 0;
  for (let i = 1; i < hole.path.length; i++) {
    len += Math.hypot(hole.path[i].x - hole.path[i - 1].x, hole.path[i].z - hole.path[i - 1].z);
  }
  return len;
}

export function coursePar(course: CourseDef): number {
  return course.holes.reduce((a, h) => a + h.par, 0);
}

export function courseLengthM(course: CourseDef): number {
  return course.holes.reduce((a, h) => a + holeLengthM(course, h.number), 0);
}
