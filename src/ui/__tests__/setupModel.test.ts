import { describe, expect, it } from 'vitest';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data';
import type { CourseDef } from '../../core/types';
import {
  assignDevices, cycle, defaultSetup, holeNumbers, holesOptions, normalize, sanitizeSetup, toRoundConfig,
  validateRoundConfig,
} from '../setupModel';

/** An eighteen-hole course built from the first real one, so nine-hole options can be tested now. */
function eighteen(): CourseDef {
  const base = COURSES[0];
  const holes = Array.from({ length: 18 }, (_, i) => ({ ...base.holes[i % base.holes.length], number: i + 1 }));
  return { ...base, id: 'eighteen', holes };
}

describe('setup model', () => {
  it('defaults make a valid round in one press', () => {
    const s = defaultSetup(COURSES, GOLFERS);
    const cfg = toRoundConfig(s, COURSES, 42);
    expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
    expect(cfg.players).toHaveLength(1);
    expect(cfg.holes).toEqual(COURSES[0].holes.map((h) => h.number));
    expect(cfg.wind).toBe(COURSES[0].defaultWind);
    expect(cfg.timeOfDay).toBe(COURSES[0].defaultTime);
    expect(cfg.gimmeM).toBe(3);
    expect(cfg.maxOverPar).toBe(4);
    expect(cfg.seed).toBe(42);
  });

  it('gives each player a name, color, and different golfer by default', () => {
    const s = defaultSetup(COURSES, GOLFERS);
    s.playerCount = 4;
    const cfg = toRoundConfig(s, COURSES, 1);
    expect(cfg.players.map((p) => p.name)).toEqual(['Player 1', 'Player 2', 'Player 3', 'Player 4']);
    expect(new Set(cfg.players.map((p) => p.color)).size).toBe(4);
    expect(new Set(cfg.players.map((p) => p.golferId)).size).toBe(4);
    expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
  });

  it('offers nines only on eighteen holes and maps them to hole numbers', () => {
    const c = eighteen();
    expect(holesOptions(18)).toEqual(['all', 'front', 'back', 'custom']);
    expect(holesOptions(3)).toEqual(['all', 'custom']);
    const s = defaultSetup([c], GOLFERS);
    s.holes = 'front';
    expect(holeNumbers(s, c)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    s.holes = 'back';
    expect(holeNumbers(s, c)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
    s.holes = 'custom';
    s.from = 4;
    s.to = 6;
    expect(holeNumbers(s, c)).toEqual([4, 5, 6]);
  });

  it('keeps modes and counts consistent', () => {
    const s = defaultSetup(COURSES, GOLFERS);
    s.playerCount = 3;
    s.mode = 'practice';
    normalize(s, COURSES);
    expect(s.playerCount).toBe(1);
    s.mode = 'match';
    normalize(s, COURSES);
    expect(s.playerCount).toBe(2);
    s.holes = 'front';
    normalize(s, COURSES);
    // The placeholder courses are short; front nine falls back to all.
    if (COURSES[0].holes.length < 18) expect(s.holes).toBe('all');
    s.holes = 'custom';
    s.from = 99;
    s.to = -3;
    normalize(s, COURSES);
    expect(s.from).toBeLessThanOrEqual(COURSES[0].holes.length);
    expect(s.to).toBeGreaterThanOrEqual(s.from);
  });

  it('drops stored values the data no longer has', () => {
    const raw = {
      courseId: 'gone',
      mode: 'bogus',
      wind: 'hurricane',
      gimmeM: 77,
      playerCount: 9,
      players: [{ name: 'A very long name that will not fit', golferId: 'nobody', device: 'pad9', swing: 'x', difficulty: 'god', tee: 'back' }],
    };
    const s = sanitizeSetup(raw, COURSES, GOLFERS);
    expect(s.courseId).toBe(COURSES[0].id);
    expect(s.mode).toBe('stroke');
    expect(s.wind).toBe('course');
    expect(s.gimmeM).toBe(3);
    expect(s.playerCount).toBe(4);
    expect(s.players[0].name.length).toBeLessThanOrEqual(16);
    expect(GOLFERS.some((g) => g.id === s.players[0].golferId)).toBe(true);
    expect(validateRoundConfig(toRoundConfig(s, COURSES, 3), COURSES, GOLFERS)).toEqual([]);
    expect(sanitizeSetup(null, COURSES, GOLFERS)).toEqual(defaultSetup(COURSES, GOLFERS));
  });

  it('gives player one the active device and the rest free ones', () => {
    const s = defaultSetup(COURSES, GOLFERS);
    assignDevices(s, 'pad0', ['kbm', 'pad0']);
    expect(s.players[0].device).toBe('pad0');
    expect(s.players[1].device).toBe('kbm');
    expect(s.players[2].device).toBe('pad1');
    s.players[1].device = 'pad3';
    s.players[1].deviceChosen = true;
    assignDevices(s, 'kbm', ['kbm']);
    expect(s.players[0].device).toBe('kbm');
    expect(s.players[1].device).toBe('pad3');
  });

  it('catches bad configs', () => {
    const cfg = toRoundConfig(defaultSetup(COURSES, GOLFERS), COURSES, 1);
    expect(validateRoundConfig({ ...cfg, holes: [] }, COURSES, GOLFERS)).not.toEqual([]);
    expect(validateRoundConfig({ ...cfg, mode: 'match' }, COURSES, GOLFERS)).not.toEqual([]);
    expect(validateRoundConfig({ ...cfg, players: [{ ...cfg.players[0], golferId: 'x' }] }, COURSES, GOLFERS)).not.toEqual([]);
  });

  it('cycles with wrap', () => {
    expect(cycle(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(cycle(['a', 'b', 'c'], 'a', -1)).toBe('c');
  });
});
