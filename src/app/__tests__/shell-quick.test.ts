import { describe, expect, it } from 'vitest';
import { COURSES, courseById } from '../../courses';
import { GOLFERS } from '../../data';
import { validateRoundConfig } from '../../ui/setupModel';
import { isQuickStart, parseHoles, parseQuickStart } from '../shellQuick';

const parse = (q: string) => parseQuickStart(new URLSearchParams(q), COURSES, GOLFERS);

describe('quick-start URLs', () => {
  it('knows when to skip the menus', () => {
    expect(isQuickStart(new URLSearchParams('quick=1'))).toBe(true);
    expect(isQuickStart(new URLSearchParams('autoplay=casual'))).toBe(true);
    expect(isQuickStart(new URLSearchParams('quick=0'))).toBe(false);
    expect(isQuickStart(new URLSearchParams(''))).toBe(false);
  });

  it('defaults to one human on the first course, every hole, seed 1', () => {
    const { config, opts } = parse('quick=1');
    expect(config.players).toHaveLength(1);
    expect(config.courseId).toBe(COURSES[0].id);
    expect(config.holes).toEqual(COURSES[0].holes.map((h) => h.number));
    expect(config.seed).toBe(1);
    expect(opts.autoplay).toBeUndefined();
    expect(validateRoundConfig(config, COURSES, GOLFERS)).toEqual([]);
  });

  it('reads hole ranges and lists', () => {
    const c = courseById('cedar-hollow');
    expect(parseHoles('1-3', c)).toEqual([1, 2, 3]);
    expect(parseHoles('1,5,9', c)).toEqual([1, 5, 9]);
    expect(parseHoles('2-3,7', c)).toEqual([2, 3, 7]);
    expect(() => parseHoles('40', c)).toThrow(/no hole 40/);
    expect(() => parseHoles('x', c)).toThrow();
  });

  it('seats a bot per player and repeats the last persona', () => {
    const { config, opts } = parse('autoplay=casual,expert&players=3&speed=8&course=cedar-hollow&holes=1-3&seed=7');
    expect(config.players).toHaveLength(3);
    expect(opts.autoplay).toEqual(['casual', 'expert', 'expert']);
    expect(opts.timeScale).toBe(8);
    expect(config.seed).toBe(7);
    expect(new Set(config.players.map((p) => p.golferId)).size).toBe(3);
    expect(validateRoundConfig(config, COURSES, GOLFERS)).toEqual([]);
  });

  it('takes golfers, per-player settings, and match play', () => {
    const { config } = parse('quick=1&golfers=kofi,mara&mode=match&device=kbm,pad0&mechanic=analog&difficulty=pro&wind=windy&time=golden&gimme=2');
    expect(config.mode).toBe('match');
    expect(config.players.map((p) => p.golferId)).toEqual(['kofi', 'mara']);
    expect(config.players.map((p) => p.device)).toEqual(['kbm', 'pad0']);
    expect(config.players.every((p) => p.swing === 'analog' && p.difficulty === 'pro')).toBe(true);
    expect(config.wind).toBe('windy');
    expect(config.timeOfDay).toBe('golden');
    expect(config.gimmeM).toBe(2);
    expect(validateRoundConfig(config, COURSES, GOLFERS)).toEqual([]);
  });

  it('gives match and skins two players and practice one', () => {
    expect(parse('quick=1&mode=skins').config.players).toHaveLength(2);
    expect(parse('quick=1&mode=practice&players=3').config.players).toHaveLength(1);
  });

  it('passes the testing aid through', () => {
    expect(parse('quick=1&startDistanceM=8').opts.startDistanceM).toBe(8);
  });

  it('explains a bad param', () => {
    expect(() => parse('quick=1&course=nowhere')).toThrow(/Unknown course/);
    expect(() => parse('quick=1&golfers=nobody')).toThrow(/Unknown golfer/);
    expect(() => parse('autoplay=wizard')).toThrow(/persona/);
    expect(() => parse('quick=1&players=6')).toThrow(/1 to 4/);
    expect(() => parse('quick=1&speed=0')).toThrow(/speed/);
  });
});
