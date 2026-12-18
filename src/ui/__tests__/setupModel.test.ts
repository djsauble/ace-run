import { describe, expect, it } from 'vitest';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data';
import type { CourseDef } from '../../core/types';
import { PLAYER_COLORS } from '../../core/constants';
import type { PlayerConfig } from '../../core/types';
import {
  cycle, defaultSetup, holeNumbers, holesOptions, normalize, sanitizeSetup, toRoundConfig, validateRoundConfig,
} from '../setupModel';

function player(i: number, over: Partial<PlayerConfig> = {}): PlayerConfig {
  return {
    name: `P${i + 1}`, golferId: GOLFERS[i % GOLFERS.length].id, device: i === 0 ? 'kbm' : (`pad${i - 1}` as PlayerConfig['device']),
    swing: 'threeClick', difficulty: 'amateur', tee: 'pro', color: PLAYER_COLORS[i], ...over,
  };
}

/** An eighteen-hole course built from the first real one, so nine-hole options can be tested now. */
function eighteen(): CourseDef {
  const base = COURSES[0];
  const holes = Array.from({ length: 18 }, (_, i) => ({ ...base.holes[i % base.holes.length], number: i + 1 }));
  return { ...base, id: 'eighteen', holes };
}

describe('setup model', () => {
  it('defaults make a valid round with one player', () => {
    const s = defaultSetup(COURSES);
    const cfg = toRoundConfig(s, COURSES, [player(0)], 42);
    expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
    expect(cfg.players).toHaveLength(1);
    expect(cfg.holes).toEqual(COURSES[0].holes.map((h) => h.number));
    expect(cfg.wind).toBe(COURSES[0].defaultWind);
    expect(cfg.timeOfDay).toBe(COURSES[0].defaultTime);
    expect(cfg.gimmeM).toBe(3);
    expect(cfg.maxOverPar).toBe(4);
    expect(cfg.seed).toBe(42);
  });

  it('lists six courses easiest first, starts on the first, and makes a valid round on each', () => {
    expect(COURSES.map((c) => c.id)).toEqual(['foundry-park', 'saltgrass-links', 'champoeg', 'cedar-hollow', 'copper-mesa', 'stag-moor']);
    expect(COURSES.map((c) => c.difficulty)).toEqual([1, 2, 3, 3, 4, 5]);
    expect(defaultSetup(COURSES).courseId).toBe('foundry-park');
    for (const c of COURSES) {
      const s = sanitizeSetup({ courseId: c.id }, COURSES);
      expect(s.courseId).toBe(c.id);
      const cfg = toRoundConfig(s, COURSES, [player(0)], 5);
      expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
      expect(cfg.holes).toEqual(c.holes.map((h) => h.number));
      expect(c.holes.some((h) => h.number === c.signatureHole)).toBe(true);
    }
  });

  it('carries the lobby players through in order, as copies', () => {
    const list = [0, 1, 2, 3].map((i) => player(i));
    const cfg = toRoundConfig(defaultSetup(COURSES), COURSES, list, 1);
    expect(cfg.players).toEqual(list);
    expect(cfg.players[0]).not.toBe(list[0]);
    expect(validateRoundConfig(cfg, COURSES, GOLFERS)).toEqual([]);
  });

  it('offers nines only on eighteen holes and maps them to hole numbers', () => {
    const c = eighteen();
    expect(holesOptions(18)).toEqual(['all', 'front', 'back', 'custom']);
    expect(holesOptions(3)).toEqual(['all', 'custom']);
    const s = defaultSetup([c]);
    s.holes = 'front';
    expect(holeNumbers(s, c)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    s.holes = 'back';
    expect(holeNumbers(s, c)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
    s.holes = 'custom';
    s.from = 4;
    s.to = 6;
    expect(holeNumbers(s, c)).toEqual([4, 5, 6]);
  });

  it('keeps holes consistent with the course', () => {
    const s = defaultSetup(COURSES);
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
      // An older save also held players; Setup leaves them for the lobby.
      playerCount: 9,
      players: [{ name: 'A very long name that will not fit', golferId: 'nobody', device: 'pad9', swing: 'x', difficulty: 'god', tee: 'back' }],
    };
    const s = sanitizeSetup(raw, COURSES);
    expect(s.courseId).toBe(COURSES[0].id);
    expect(s.mode).toBe('stroke');
    expect(s.wind).toBe('course');
    expect(s.gimmeM).toBe(3);
    expect(Object.keys(s).sort()).toEqual(Object.keys(defaultSetup(COURSES)).sort());
    expect(validateRoundConfig(toRoundConfig(s, COURSES, [player(0)], 3), COURSES, GOLFERS)).toEqual([]);
    expect(sanitizeSetup(null, COURSES)).toEqual(defaultSetup(COURSES));
  });

  it('catches bad configs', () => {
    const cfg = toRoundConfig(defaultSetup(COURSES), COURSES, [player(0)], 1);
    expect(validateRoundConfig({ ...cfg, holes: [] }, COURSES, GOLFERS)).not.toEqual([]);
    expect(validateRoundConfig({ ...cfg, mode: 'match' }, COURSES, GOLFERS)).not.toEqual([]);
    expect(validateRoundConfig({ ...cfg, players: [{ ...cfg.players[0], golferId: 'x' }] }, COURSES, GOLFERS)).not.toEqual([]);
    // Match play is two; the HUD and scorecard tell players apart by name.
    const three = [0, 1, 2].map((i) => player(i));
    expect(validateRoundConfig({ ...cfg, mode: 'match', players: three }, COURSES, GOLFERS)).toContain('match play is two players');
    expect(validateRoundConfig({ ...cfg, players: [player(0, { name: 'Bo' }), player(1, { name: 'bo' })] }, COURSES, GOLFERS)).toContain('two players share a name');
  });

  it('cycles with wrap', () => {
    expect(cycle(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(cycle(['a', 'b', 'c'], 'a', -1)).toBe('c');
  });
});
