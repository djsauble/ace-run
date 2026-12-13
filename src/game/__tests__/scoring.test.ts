import { describe, expect, it } from 'vitest';
import { COURSES } from '../../courses';
import { GOLFERS } from '../../data/golfers';
import { defaultRoundConfig } from '../config';
import { forScore, scoreCallout, scoreName } from '../scoring';

describe('scoreName', () => {
  it('names scores against par', () => {
    expect(scoreName(1, 3)).toBe('Ace');
    expect(scoreName(1, 4)).toBe('Ace');
    expect(scoreName(2, 5)).toBe('Albatross');
    expect(scoreName(2, 4)).toBe('Eagle');
    expect(scoreName(2, 3)).toBe('Birdie');
    expect(scoreName(3, 3)).toBe('Par');
    expect(scoreName(4, 3)).toBe('Bogey');
    expect(scoreName(5, 3)).toBe('Double bogey');
    expect(scoreName(6, 3)).toBe('Triple bogey');
    expect(scoreName(7, 3)).toBe('+4');
    expect(scoreName(0, 3)).toBe('');
  });

  it('maps to callouts', () => {
    expect(scoreCallout(1, 3)).toBe('eagle');
    expect(scoreCallout(2, 5)).toBe('albatross');
    expect(scoreCallout(3, 4)).toBe('birdie');
    expect(scoreCallout(4, 4)).toBe('par');
    expect(scoreCallout(5, 4)).toBe('bogey');
    expect(scoreCallout(6, 4)).toBe('doubleBogey');
    expect(scoreCallout(7, 4)).toBe('worse');
  });
});

describe('forScore', () => {
  it('speaks in the house voice', () => {
    expect(forScore(1, 3)).toBe('for an ace');
    expect(forScore(2, 3)).toBe('for birdie');
    expect(forScore(2, 4)).toBe('for eagle');
    expect(forScore(2, 5)).toBe('for albatross');
    expect(forScore(3, 3)).toBe('for par');
    expect(forScore(4, 3)).toBe('to save bogey');
    expect(forScore(5, 3)).toBe('to save double bogey');
    expect(forScore(6, 3)).toBe('for triple bogey');
    expect(forScore(7, 3)).toBe('for a 7');
    expect(forScore(8, 3)).toBe('for an 8');
    expect(forScore(11, 5)).toBe('for an 11');
  });

  it('keeps a tee shot to its number unless an ace is on', () => {
    const near = { distanceM: 150, reachM: 160 };
    const far = { distanceM: 210, reachM: 160 };
    expect(forScore(1, 3, far)).toBe('for an ace');
    expect(forScore(1, 4, near)).toBe('for an ace');
    expect(forScore(1, 4, far)).toBe('');
    expect(forScore(1, 4)).toBe('');
    expect(forScore(1, 5, near)).toBe('');
  });

  it('says nothing from beyond reach', () => {
    expect(forScore(2, 5, { distanceM: 200, reachM: 150 })).toBe('');
    expect(forScore(2, 5, { distanceM: 120, reachM: 150 })).toBe('for albatross');
    expect(forScore(4, 4, { distanceM: 300, reachM: 150 })).toBe('');
    expect(forScore(4, 4, { distanceM: 30, reachM: 150 })).toBe('for par');
  });
});

describe('defaultRoundConfig', () => {
  it('is a playable one-player stroke round on a real course', () => {
    const c = defaultRoundConfig();
    const course = COURSES.find((x) => x.id === c.courseId);
    expect(course).toBeDefined();
    expect(c.holes).toEqual(course!.holes.map((h) => h.number));
    expect(c.mode).toBe('stroke');
    expect(c.players).toHaveLength(1);
    expect(GOLFERS.some((g) => g.id === c.players[0].golferId)).toBe(true);
    expect(c.players[0].difficulty).toBe('amateur');
    expect(c.gimmeM).toBe(3);
    expect(c.maxOverPar).toBe(4);
    expect(c.wind).toBe(course!.defaultWind);
  });
});
