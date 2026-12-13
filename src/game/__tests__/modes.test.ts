import { describe, expect, it } from 'vitest';
import type { RoundConfig } from '../../core/types';
import { createRoundWith } from '../round';
import { holeIt, playHole, player, roundConfig, short, testCourse, testDeps, throwTo, type DepsOpts } from './helpers';

function setup(pars: number[], over: Partial<RoundConfig> = {}, depsOpts: DepsOpts = {}) {
  const course = testCourse(pars);
  return createRoundWith(roundConfig(course, over), testDeps(course, depsOpts));
}

const two = [player(0), player(1)];

describe('stroke play', () => {
  it('ranks by score to par, ties share a rank, and detail is empty', () => {
    const e = setup([3, 4], { players: [player(0), player(1), player(2)] });
    playHole(e, [3, 2, 3]);
    let s = e.standings();
    expect(s.map((r) => [r.playerIndex, r.rank, r.toPar, r.thru])).toEqual([[1, 1, -1, 1], [0, 2, 0, 1], [2, 2, 0, 1]]);
    expect(s.every((r) => r.detail === '')).toBe(true);
    e.advance();
    playHole(e, [3, 6, 4]);
    s = e.standings();
    expect(s.map((r) => [r.playerIndex, r.rank, r.total])).toEqual([[0, 1, 6], [2, 2, 7], [1, 3, 8]]);
    expect(e.advance()).toBe('roundDone');
  });

  it('counts only finished holes mid-hole', () => {
    const e = setup([3, 3], { players: two });
    playHole(e, [3, 3]);
    e.advance();
    e.startHole();
    throwTo(e, short(e, 20));
    e.advance();
    holeIt(e);
    const card = e.scorecard();
    expect(card.currentHole).toBe(1);
    expect(card.rows.map((r) => r.thru)).toEqual([1, 2]);
    expect(card.rows.map((r) => r.scores)).toEqual([[3, 0], [3, 1]]);
    expect(card.rows.map((r) => r.toPar)).toEqual([0, -2]);
    expect(card.mode).toBe('stroke');
    expect(card.courseName).toBe('Test Course');
  });
});

describe('match play', () => {
  it('tracks holes won and reads UP, DN, and AS', () => {
    const e = setup([3, 3, 3, 3], { mode: 'match', players: two });
    expect(e.standings().map((s) => s.detail)).toEqual(['AS', 'AS']);
    playHole(e, [2, 3]);
    e.advance();
    expect(e.state.holesWon).toEqual([1, 0]);
    let s = e.standings();
    expect(s[0]).toMatchObject({ playerIndex: 0, rank: 1, detail: '1 UP' });
    expect(s[1]).toMatchObject({ playerIndex: 1, rank: 2, detail: '1 DN' });
    playHole(e, [4, 4]);
    e.advance();
    expect(e.state.holesWon).toEqual([1, 0]);
    playHole(e, [4, 3]);
    e.advance();
    expect(e.state.holesWon).toEqual([1, 1]);
    s = e.standings();
    expect(s.map((r) => [r.rank, r.detail])).toEqual([[1, 'AS'], [1, 'AS']]);
    playHole(e, [3, 2]);
    s = e.standings();
    expect(s[0]).toMatchObject({ playerIndex: 1, detail: '1 UP', rank: 1 });
    // The match runs every hole; it does not close early.
    expect(e.advance()).toBe('roundDone');
  });

  it('halves a hole when the low score is shared, with three or more players', () => {
    const e = setup([3, 3], { mode: 'match', players: [player(0), player(1), player(2)] });
    playHole(e, [3, 3, 4]);
    e.advance();
    expect(e.state.holesWon).toEqual([0, 0, 0]);
    playHole(e, [4, 3, 2]);
    e.advance();
    expect(e.state.holesWon).toEqual([0, 0, 1]);
    expect(e.standings().map((s) => [s.playerIndex, s.detail])).toEqual([[2, '1 UP'], [0, '1 DN'], [1, '1 DN']]);
  });
});

describe('skins', () => {
  it('carries tied skins over to the next hole', () => {
    const e = setup([3, 3, 3, 3], { mode: 'skins', players: two });
    expect(e.state.skinsPot).toBe(1);
    playHole(e, [3, 3]);
    e.advance();
    expect(e.state.skinsPot).toBe(2);
    expect(e.state.skinsWon).toEqual([0, 0]);
    playHole(e, [3, 3]);
    e.advance();
    expect(e.state.skinsPot).toBe(3);
    playHole(e, [2, 3]);
    e.advance();
    expect(e.state.skinsWon).toEqual([3, 0]);
    expect(e.state.skinsPot).toBe(1);
    playHole(e, [4, 3]);
    e.advance();
    expect(e.state.skinsWon).toEqual([3, 1]);
    const s = e.standings();
    expect(s.map((r) => [r.playerIndex, r.rank, r.detail])).toEqual([[0, 1, '3 skins'], [1, 2, '1 skin']]);
  });

  it('lets a pickup lose a skin like any other score', () => {
    const e = setup([3], { mode: 'skins', players: two, maxOverPar: 1, gimmeM: 0 });
    e.startHole();
    // Player 0 holes in 3; player 1 picks up at 4.
    playHole(e, [3, 9]);
    e.advance();
    expect(e.state.players[1].pickedUp).toBe(true);
    expect(e.state.players[1].scores[0]).toBe(4);
    expect(e.state.skinsWon).toEqual([1, 0]);
  });
});

describe('practice', () => {
  it('retry puts the disc back on the previous lie and undoes the throw', () => {
    const e = setup([3, 3], { mode: 'practice' }, { world: () => ({ ob: [{ minX: 10, maxX: 200, minZ: -400, maxZ: 400 }] }) });
    e.startHole();
    const tee = e.turn()!.lie;
    const o = throwTo(e, { x: 30, z: -50 });
    expect(o.reason).toBe('ob');
    e.retry();
    const p = e.state.players[0];
    expect(p.lie).toEqual(tee);
    expect(p.holeStrokes).toBe(0);
    expect(p.penalties[0]).toBe(0);
    expect(p.stats.throws).toBe(0);
    expect(p.stats.obCount).toBe(0);
    expect(e.turn()!.throwNumber).toBe(1);

    throwTo(e, short(e, 12));
    e.advance();
    const lie2 = e.turn()!.lie;
    holeIt(e);
    expect(e.advance()).toBe('holeDone');
    // Retry from the hole summary takes the putt back too.
    e.retry();
    expect(e.state.phase).toBe('turn');
    expect(e.state.players[0].holedOut).toBe(false);
    expect(e.state.players[0].scores[0]).toBe(0);
    expect(e.turn()!.lie).toEqual(lie2);
    expect(e.turn()!.throwNumber).toBe(2);
    holeIt(e);
    expect(e.advance()).toBe('holeDone');
    expect(e.state.players[0].scores[0]).toBe(2);
    expect(e.standings()[0].detail).toBe('');
  });

  it('does nothing outside practice, or once the next hole has begun', () => {
    const e = setup([3, 3]);
    e.startHole();
    throwTo(e, short(e, 40));
    e.retry();
    expect(e.state.players[0].holeStrokes).toBe(1);

    const p = setup([3, 3], { mode: 'practice' });
    playHole(p, [2]);
    p.advance();
    p.retry();
    expect(p.state.holeIndex).toBe(1);
    expect(p.state.phase).toBe('intro');
  });
});

describe('stats', () => {
  it('counts fairway hits on par 4 and 5 tee shots only', () => {
    const e = setup([3, 4, 5], { gimmeM: 0 }, { world: (h) => (h.number === 3 ? { patches: [{ x: 0, z: -160, radius: 20, surface: 'rough' }] } : {}) });
    playHole(e, [3]);
    e.advance();
    e.startHole();
    expect(throwTo(e, short(e, 60)).callouts).toContain('fairway');
    playHole(e, [4]);
    e.advance();
    e.startHole();
    const miss = throwTo(e, short(e, 140));
    expect(miss.callouts).not.toContain('fairway');
    playHole(e, [5]);
    const s = e.state.players[0].stats;
    expect(s.fairwayTries).toBe(2);
    expect(s.fairwayHits).toBe(1);
  });

  it('scores a scramble as par or better after missing the fairway', () => {
    const e = setup([4, 4], { gimmeM: 0 }, { world: () => ({ patches: [{ x: 15, z: -100, radius: 5, surface: 'rough' }] }) });
    e.startHole();
    throwTo(e, { x: 15, z: -100 });
    e.advance();
    throwTo(e, short(e, 8));
    e.advance();
    holeIt(e);
    e.advance();
    let s = e.state.players[0].stats;
    expect(s.scrambleTries).toBe(1);
    expect(s.scrambles).toBe(1);
    e.advance();
    e.startHole();
    throwTo(e, { x: 15, z: -100 });
    e.advance();
    playHole(e, [5]);
    s = e.state.players[0].stats;
    expect(s.scrambleTries).toBe(2);
    expect(s.scrambles).toBe(1);
  });

  it('counts putting by circle, circle 1 in regulation, longest throw and putt, trees, and birdies', () => {
    const e = setup([4, 3, 3], { gimmeM: 0 });
    e.startHole();
    throwTo(e, short(e, 50), { events: ['trunk'] });
    e.advance();
    throwTo(e, short(e, 8)); // C1 in two on a par 4.
    e.advance();
    holeIt(e, {}, undefined);
    e.advance();
    let s = e.state.players[0].stats;
    expect(s.c1InReg).toBe(1);
    expect(s.c1xTries).toBe(1);
    expect(s.c1xMakes).toBe(1);
    expect(s.treeHits).toBe(1);
    expect(s.longestThrowM).toBeCloseTo(150, 6);
    expect(s.longestPuttM).toBeCloseTo(8, 6);
    expect(s.birdiesOrBetter).toBe(1);

    e.advance();
    e.startHole();
    throwTo(e, short(e, 15)); // Not in C1 in one.
    e.advance();
    throwTo(e, short(e, 3.25)); // C2 miss; inside 3.3 m is not C1X.
    e.advance();
    holeIt(e);
    s = e.state.players[0].stats;
    expect(s.c1InReg).toBe(1);
    expect(s.c2Tries).toBe(1);
    expect(s.c2Makes).toBe(0);
    expect(s.c1xTries).toBe(1);
    expect(s.throws).toBe(6);
    expect(s.birdiesOrBetter).toBe(1);
  });
});
