import { describe, expect, it } from 'vitest';
import type { HoleWorld, MandoGate, RoundConfig, TeeId } from '../../core/types';
import { DEFAULT_AM_TEE_AT } from '../../course/world';
import { createRoundWith } from '../round';
import {
  DAY_WIND, PUTT, SETUP, SWING, fakeThrow, holeIt, playHole, player, roundConfig, short, testCourse, testDeps, throwTo,
  type DepsOpts,
} from './helpers';

function setup(pars: number[], over: Partial<RoundConfig> = {}, depsOpts: DepsOpts = {}) {
  const course = testCourse(pars);
  const deps = testDeps(course, depsOpts);
  const engine = createRoundWith(roundConfig(course, over), deps);
  return { course, deps, engine };
}

function withMando(w: HoleWorld, dropZone: { x: number; z: number } | null): HoleWorld {
  // Pass left of a post 50 m out; the miss line runs 40 m to the right.
  const gate: MandoGate = {
    post: { x: 0, y: 0, z: -50 },
    pass: 'left',
    missLine: [{ x: 0, z: -50 }, { x: 40, z: -50 }],
    dropZone: dropZone ? { x: dropZone.x, y: 0, z: dropZone.z } : null,
  };
  return { ...w, mandos: [gate] };
}

describe('phases and turns', () => {
  it('runs intro, turn, holeDone, and roundDone', () => {
    const { engine } = setup([3, 3]);
    expect(engine.state.phase).toBe('intro');
    expect(engine.turn()).toBeNull();
    engine.startHole();
    expect(engine.state.phase).toBe('turn');
    const t = engine.turn()!;
    expect(t.playerIndex).toBe(0);
    expect(t.throwNumber).toBe(1);
    expect(t.forScore).toBe('for an ace');
    expect(t.lie.onTee).toBe(true);
    expect(t.isPutt).toBe(false);
    throwTo(engine, short(engine, 15));
    expect(engine.advance()).toBe('turn');
    const t2 = engine.turn()!;
    expect(t2.throwNumber).toBe(2);
    expect(t2.forScore).toBe('for birdie');
    expect(t2.isPutt).toBe(true);
    const o = holeIt(engine, {}, PUTT);
    expect(o.holed).toBe(true);
    expect(o.holeScore).toBe(2);
    expect(engine.turn()).toBeNull();
    expect(engine.advance()).toBe('holeDone');
    expect(engine.state.current).toBe(-1);
    expect(engine.advance()).toBe('intro');
    expect(engine.state.holeIndex).toBe(1);
    expect(engine.advance()).toBe('turn');
    holeIt(engine);
    expect(engine.advance()).toBe('holeDone');
    expect(engine.advance()).toBe('roundDone');
    expect(engine.advance()).toBe('roundDone');
    expect(engine.turn()).toBeNull();
  });

  it('refuses to score a throw outside a turn', () => {
    const { engine } = setup([3]);
    expect(() => engine.resolveThrow(SETUP, SWING, fakeThrow({ x: 0, z: 0 }, { x: 0, z: -50 }))).toThrow();
  });

  it('says what each throw is for', () => {
    // 200 m is beyond Bo's reach from the tee, so the tee shot is for nothing yet.
    const { engine } = setup([4], { gimmeM: 0 });
    engine.startHole();
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      seen.push(engine.turn()!.forScore);
      throwTo(engine, short(engine, 60 - i * 10));
      engine.advance();
    }
    expect(seen).toEqual(['', 'for eagle', 'for birdie', 'for par', 'to save bogey']);
  });

  it('says nothing about holing out from beyond reach on a par 5', () => {
    const { engine } = setup([5], { gimmeM: 0 });
    engine.startHole();
    const seen: string[] = [];
    for (const left of [220, 60, 8]) {
      seen.push(engine.turn()!.forScore);
      throwTo(engine, short(engine, left));
      engine.advance();
    }
    seen.push(engine.turn()!.forScore);
    // Tee: nothing. From 220 m: nothing. From 60 m: eagle is on. From 8 m: birdie.
    expect(seen).toEqual(['', '', 'for eagle', 'for birdie']);
  });

  it('counts penalties in what the next throw is for', () => {
    const { engine } = setup([3], { gimmeM: 0 }, { world: () => ({ ob: [{ minX: 20, maxX: 60, minZ: -120, maxZ: -40 }] }) });
    engine.startHole();
    expect(engine.turn()!.forScore).toBe('for an ace');
    const o = throwTo(engine, { x: 30, z: -80 }, { via: [{ x: 0, z: -80 }] });
    expect(o.reason).toBe('ob');
    engine.advance();
    const t = engine.turn()!;
    expect(t.throwNumber).toBe(3);
    expect(t.forScore).toBe('for par');
  });

  it('is for an ace on a par 4 only when the golfer can reach it', () => {
    // A 150 m par 4: the longest arm on the roster reaches it, a short one does not.
    const short4 = { world: () => ({ basket: { x: 0, z: -150 } }) };
    const big = setup([4], { players: [player(0, { golferId: 'dane' })] }, short4).engine;
    big.startHole();
    expect(big.turn()!.forScore).toBe('for an ace');
    const small = setup([4], { players: [player(0, { golferId: 'priya' })] }, short4).engine;
    small.startHole();
    expect(small.turn()!.forScore).toBe('');
  });
});

describe('order of play', () => {
  it('tees off in config order on the first hole, then farthest from the basket throws', () => {
    const { engine } = setup([3, 3], { players: [player(0), player(1), player(2)] });
    engine.startHole();
    const order: number[] = [];
    const land = [30, 50, 40];
    for (let k = 0; k < 3; k++) {
      const t = engine.turn()!;
      order.push(t.playerIndex);
      throwTo(engine, short(engine, land[t.playerIndex]));
      engine.advance();
    }
    expect(order).toEqual([0, 1, 2]);
    expect(engine.turn()!.playerIndex).toBe(1);
    throwTo(engine, short(engine, 35));
    engine.advance();
    expect(engine.turn()!.playerIndex).toBe(2);
    throwTo(engine, short(engine, 5));
    engine.advance();
    expect(engine.turn()!.playerIndex).toBe(1);
  });

  it('has four players and sends the lowest score on the last hole to the tee first, ties keeping order', () => {
    const players = [player(0), player(1), player(2), player(3)];
    const { engine } = setup([3, 3, 3], { players });
    expect(engine.state.teeOrder).toEqual([0, 1, 2, 3]);
    // Hole 1: 5, 3, 4, 3. Players 1 and 3 tie low; 1 teed first.
    playHole(engine, [5, 3, 4, 3]);
    engine.advance();
    expect(engine.state.teeOrder).toEqual([1, 3, 2, 0]);
    engine.startHole();
    expect(engine.turn()!.playerIndex).toBe(1);
    // Hole 2: all tie, so the order holds.
    playHole(engine, [3, 3, 3, 3]);
    engine.advance();
    expect(engine.state.teeOrder).toEqual([1, 3, 2, 0]);
    // Hole 3 after: 0 wins, 2 second, 1 and 3 tie and keep their order.
    playHole(engine, [2, 4, 3, 4]);
    expect(engine.state.phase).toBe('holeDone');
    expect(engine.scorecard().rows.map((r) => r.total)).toEqual([10, 10, 10, 10]);
  });

  it('puts each player on the tee they chose', () => {
    const am = { x: 0, y: 0, z: -20, heading: 0, width: 1.5, length: 3.5 };
    const { engine } = setup([3], { players: [player(0, { tee: 'pro' }), player(1, { tee: 'am' })] }, {
      patch: (w) => ({ ...w, tees: { pro: w.tees.pro, am } }),
    });
    const [p0, p1] = engine.state.players;
    expect(p0.lie!.position.z).toBe(0);
    expect(p1.lie!.position.z).toBe(-20);
    expect(p1.lie!.onTee).toBe(true);
    expect(p1.lie!.surface).toBe('tee');
    expect(p1.lie!.distanceToBasket).toBeCloseTo(80, 9);
    engine.startHole();
    expect(engine.turn()!.playerIndex).toBe(0);
    const o = throwTo(engine, short(engine, 40));
    expect(o.distanceThrownM).toBeCloseTo(60, 6);
    engine.advance();
    expect(engine.turn()!.playerIndex).toBe(1);
    const o2 = throwTo(engine, short(engine, 50));
    expect(o2.distanceThrownM).toBeCloseTo(30, 6);
    engine.advance();
    // Both have teed: player 1 is farther now.
    expect(engine.turn()!.playerIndex).toBe(1);
  });

  it('plays a custom hole list in the given order', () => {
    const { engine, deps } = setup([3, 4, 5], { holes: [3, 1] });
    expect(deps.built[0]).toBe(3);
    expect(engine.world().par).toBe(5);
    const card = engine.scorecard();
    expect(card.holeNumbers).toEqual([3, 1]);
    expect(card.pars).toEqual([5, 3]);
    expect(card.lengths).toEqual([300, 100]);
    expect(card.rows[0].scores).toEqual([0, 0]);
    playHole(engine, [5]);
    engine.advance();
    expect(engine.world().par).toBe(3);
    playHole(engine, [4]);
    expect(engine.advance()).toBe('roundDone');
    const end = engine.scorecard();
    expect(end.rows[0].scores).toEqual([5, 4]);
    expect(end.rows[0].total).toBe(9);
    expect(end.rows[0].toPar).toBe(1);
    expect(end.rows[0].thru).toBe(2);
  });
});

describe('scorecard lengths', () => {
  // Straight holes of 100, 200, 300 and 200 m. Built worlds put the am tee 20 m up the path; unbuilt
  // holes place it from amTeeAt: 0.25 on hole 2, the default on hole 3, and 0.9 (clamped to 0.5) on hole 4.
  function teeRound(tees: TeeId[]) {
    const course = testCourse([3, 4, 5, 4]);
    course.holes[1].amTeeAt = 0.25;
    course.holes[3].amTeeAt = 0.9;
    const deps = testDeps(course, { patch: (w) => ({ ...w, lengthM: { pro: w.lengthM.pro, am: w.lengthM.pro - 20 } }) });
    const engine = createRoundWith(roundConfig(course, { players: tees.map((tee, i) => player(i, { tee })) }), deps);
    return engine;
  }
  function playOn(engine: ReturnType<typeof teeRound>, n: number): void {
    const strokes = engine.state.players.map(() => 3);
    for (let k = 0; k < n; k++) {
      playHole(engine, strokes);
      engine.advance();
    }
  }

  it('measures from the am tee when everyone plays it, matching the HUD', () => {
    const engine = teeRound(['am', 'am']);
    const card = engine.scorecard().lengths;
    expect(card[0]).toBe(engine.world().lengthM.am);
    expect(card[0]).toBe(80);
    expect(card[1]).toBeCloseTo(150, 9);
    expect(card[2]).toBeCloseTo(300 * (1 - DEFAULT_AM_TEE_AT), 9);
    expect(card[3]).toBeCloseTo(100, 9);
    // Once a hole is built its own am length replaces the estimate.
    playOn(engine, 1);
    expect(engine.state.holeIndex).toBe(1);
    expect(engine.scorecard().lengths[1]).toBe(engine.world().lengthM.am);
    expect(engine.scorecard().lengths.slice(0, 2)).toEqual([80, 180]);
  });

  it('measures from the pro tee when everyone plays it', () => {
    const engine = teeRound(['pro', 'pro']);
    expect(engine.scorecard().lengths).toEqual([100, 200, 300, 200]);
    playOn(engine, 1);
    expect(engine.scorecard().lengths).toEqual([100, 200, 300, 200]);
  });

  it('keeps the pro length when the tees are mixed', () => {
    const engine = teeRound(['am', 'pro', 'am']);
    expect(engine.scorecard().lengths).toEqual([100, 200, 300, 200]);
    playOn(engine, 2);
    expect(engine.state.holeIndex).toBe(2);
    expect(engine.scorecard().lengths).toEqual([100, 200, 300, 200]);
  });
});

describe('out of bounds', () => {
  const obRight = { ob: [{ minX: 10, maxX: 200, minZ: -400, maxZ: 400 }] };

  it('costs one stroke and gives relief one meter inside the line where the disc last crossed', () => {
    const { engine } = setup([3], {}, { world: () => obRight });
    engine.startHole();
    const o = throwTo(engine, { x: 20, z: -50 });
    expect(o.penalty).toBe(1);
    expect(o.reason).toBe('ob');
    expect(o.callouts).toContain('ob');
    const lie = o.newLie!;
    expect(lie.position.x).toBeCloseTo(9, 2);
    expect(lie.position.z).toBeCloseTo(-25, 2);
    expect(engine.world().obAt(lie.position.x, lie.position.z)).toBe(0);
    const p = engine.state.players[0];
    expect(p.holeStrokes).toBe(2);
    expect(p.penalties[0]).toBe(1);
    expect(p.stats.obCount).toBe(1);
    expect(engine.turn()!.throwNumber).toBe(3);
    expect(engine.turn()!.lie).toBe(lie);
  });

  it('walks back from rest to the last crossing, not the first', () => {
    const { engine } = setup([3], {}, { world: () => obRight });
    engine.startHole();
    // Out over the line, back in, then out for good: the second crossing is at x = 10, z = -46.67.
    const o = throwTo(engine, { x: 20, z: -60 }, { via: [{ x: 15, z: -20 }, { x: 5, z: -40 }] });
    expect(o.newLie!.position.x).toBeCloseTo(9, 2);
    expect(o.newLie!.position.z).toBeCloseTo(-40 - 20 / 3, 2);
  });

  it('lands one meter inside a slanted line, measured square to the line', () => {
    // A corner region: x > 10 and z < -60. The track crosses the z = -60 side.
    const { engine } = setup([3], {}, { world: () => ({ ob: [{ minX: 10, maxX: 200, minZ: -400, maxZ: -60 }] }) });
    engine.startHole();
    const o = throwTo(engine, { x: 40, z: -90 }, { via: [{ x: 30, z: -40 }] });
    expect(o.newLie!.position.x).toBeCloseTo(34, 2);
    expect(o.newLie!.position.z).toBeCloseTo(-59, 2);
  });

  it('uses the drop zone when the hole has one', () => {
    const { engine } = setup([3], {}, {
      world: () => obRight,
      patch: (w) => ({ ...w, dropZone: { x: -3, y: 0, z: -70 } }),
    });
    engine.startHole();
    const o = throwTo(engine, { x: 20, z: -50 });
    expect(o.reason).toBe('ob');
    expect(o.newLie!.position.x).toBe(-3);
    expect(o.newLie!.position.z).toBe(-70);
    expect(o.newLie!.onTee).toBe(false);
  });

  it('treats water as OB with its own reason and callout', () => {
    const { engine } = setup([3], {}, { world: () => ({ pond: { minX: -30, maxX: 30, minZ: -60, maxZ: -40, level: -0.2 } }) });
    engine.startHole();
    const o = throwTo(engine, { x: 0, z: -50 }, { inWater: true, events: ['water'] });
    expect(o.reason).toBe('water');
    expect(o.penalty).toBe(1);
    expect(o.callouts).toContain('water');
    expect(o.callouts).not.toContain('ob');
    expect(o.newLie!.position.z).toBeCloseTo(-39, 2);
    expect(engine.state.players[0].stats.obCount).toBe(1);
  });

  it('keeps water relief dry even when a world leaves water out of its OB raster', () => {
    const { engine } = setup([3], {}, {
      world: () => ({ pond: { minX: -30, maxX: 30, minZ: -60, maxZ: -40, level: -0.2 } }),
      patch: (w) => ({ ...w, obAt: (x, z) => (w.waterLevelAt(x, z) > -Infinity ? 0 : w.obAt(x, z)) }),
    });
    engine.startHole();
    const o = throwTo(engine, { x: 0, z: -50 }, { inWater: true });
    expect(o.reason).toBe('water');
    const p = o.newLie!.position;
    expect(engine.world().waterLevelAt(p.x, p.z)).toBeLessThanOrEqual(engine.world().heightAt(p.x, p.z));
    expect(p.z).toBeGreaterThan(-45);
  });

  it('plays a hazard where it lies, for one stroke', () => {
    const { engine } = setup([3], {}, { world: () => ({ ob: [{ minX: -10, maxX: 10, minZ: -70, maxZ: -50, kind: 'hazard' }] }) });
    engine.startHole();
    const o = throwTo(engine, { x: 2, z: -60 });
    expect(o.reason).toBe('hazard');
    expect(o.penalty).toBe(1);
    expect(o.callouts).toContain('hazard');
    expect(o.newLie!.position.x).toBe(2);
    expect(o.newLie!.position.z).toBe(-60);
    expect(engine.state.players[0].holeStrokes).toBe(2);
    expect(engine.state.players[0].stats.obCount).toBe(0);
  });
});

describe('mandos', () => {
  it('a miss goes to the drop zone for one stroke', () => {
    const { engine } = setup([3], {}, { patch: (w) => withMando(w, { x: -2, z: -55 }) });
    engine.startHole();
    const o = throwTo(engine, { x: 8, z: -80 });
    expect(o.reason).toBe('mando');
    expect(o.penalty).toBe(1);
    expect(o.callouts).toContain('mando');
    expect(o.newLie!.position.x).toBe(-2);
    expect(o.newLie!.position.z).toBe(-55);
    expect(engine.state.players[0].holeStrokes).toBe(2);
  });

  it('a miss with no drop zone goes back to the previous lie', () => {
    const { engine } = setup([3], {}, { patch: (w) => withMando(w, null) });
    engine.startHole();
    const tee = engine.turn()!.lie;
    const o = throwTo(engine, { x: 8, z: -80 });
    expect(o.reason).toBe('mando');
    expect(o.newLie).toEqual(tee);
    expect(o.newLie!.onTee).toBe(true);
    engine.advance();
    expect(engine.turn()!.throwNumber).toBe(3);
  });

  it('a throw that passes on the right side is clean, and a miss cannot hole out', () => {
    const { engine } = setup([3], {}, { patch: (w) => withMando(w, null) });
    engine.startHole();
    const o = throwTo(engine, { x: 0, z: -80 }, { via: [{ x: -4, z: -50 }] });
    expect(o.reason).toBeNull();
    engine.advance();
    const { engine: e2 } = setup([3], {}, { patch: (w) => withMando(w, null) });
    e2.startHole();
    const o2 = holeIt(e2, { via: [{ x: 10, z: -40 }] });
    expect(o2.holed).toBe(false);
    expect(o2.reason).toBe('mando');
  });
});

describe('gimmes', () => {
  it('gives a putt at exactly gimmeM, adds one stroke, and holes out', () => {
    const { engine } = setup([3], { gimmeM: 3 });
    engine.startHole();
    const o = throwTo(engine, short(engine, 3));
    expect(o.gimme).toBe(true);
    expect(o.holed).toBe(true);
    expect(o.holeScore).toBe(2);
    expect(o.newLie).toBeNull();
    expect(o.distanceLeftM).toBeCloseTo(3, 9);
    expect(o.callouts).toEqual(expect.arrayContaining(['parked', 'gimme', 'birdie']));
    const p = engine.state.players[0];
    expect(p.holedOut).toBe(true);
    expect(p.scores[0]).toBe(2);
    expect(p.stats.throws).toBe(1);
  });

  it('does not give a putt just past gimmeM', () => {
    const { engine } = setup([3], { gimmeM: 3 });
    engine.startHole();
    const o = throwTo(engine, short(engine, 3.01));
    expect(o.gimme).toBe(false);
    expect(o.holed).toBe(false);
    expect(o.newLie!.distanceToBasket).toBeCloseTo(3.01, 6);
  });

  it('gives nothing past the tap-in when gimmeM is 0', () => {
    const { engine } = setup([3], { gimmeM: 0 });
    engine.startHole();
    const o = throwTo(engine, short(engine, 1.2));
    expect(o.gimme).toBe(false);
    expect(o.holed).toBe(false);
  });

  it('applies to relief that lands inside gimmeM', () => {
    // OB right behind the basket: a long throw gets relief within a meter of the pin.
    const { engine } = setup([3], {}, { world: () => ({ ob: [{ minX: -50, maxX: 50, minZ: -300, maxZ: -101 }] }) });
    engine.startHole();
    const o = throwTo(engine, { x: 0, z: -120 });
    expect(o.reason).toBe('ob');
    expect(o.gimme).toBe(true);
    expect(o.holeScore).toBe(3);
  });
});

describe('pickup', () => {
  it('picks up at par plus maxOverPar', () => {
    const { engine } = setup([3], { maxOverPar: 2, gimmeM: 0 });
    engine.startHole();
    for (let i = 0; i < 4; i++) {
      const o = throwTo(engine, short(engine, 40 - i));
      expect(o.pickedUp).toBe(false);
      engine.advance();
    }
    const o = throwTo(engine, short(engine, 30));
    expect(o.pickedUp).toBe(true);
    expect(o.holed).toBe(false);
    expect(o.holeScore).toBe(5);
    expect(o.newLie).toBeNull();
    expect(o.callouts).toContain('pickup');
    const p = engine.state.players[0];
    expect(p.pickedUp).toBe(true);
    expect(p.scores[0]).toBe(5);
    expect(engine.turn()).toBeNull();
    expect(engine.advance()).toBe('holeDone');
  });

  it('caps the score when a penalty jumps past the limit', () => {
    const { engine } = setup([3], { maxOverPar: 2, gimmeM: 0 }, { world: () => ({ ob: [{ minX: 10, maxX: 200, minZ: -400, maxZ: 400 }] }) });
    engine.startHole();
    for (let i = 0; i < 4; i++) {
      throwTo(engine, short(engine, 40 - i));
      engine.advance();
    }
    const o = throwTo(engine, { x: 30, z: -60 });
    expect(o.penalty).toBe(1);
    expect(o.pickedUp).toBe(true);
    expect(o.holeScore).toBe(5);
    expect(o.callouts).toEqual(expect.arrayContaining(['ob', 'pickup']));
  });

  it('holing on the limit stroke is a hole-out, not a pickup', () => {
    const { engine } = setup([3], { maxOverPar: 2, gimmeM: 0 });
    engine.startHole();
    for (let i = 0; i < 4; i++) {
      throwTo(engine, short(engine, 40 - i));
      engine.advance();
    }
    const o = holeIt(engine);
    expect(o.holed).toBe(true);
    expect(o.pickedUp).toBe(false);
    expect(o.holeScore).toBe(5);
  });

  it('never picks up when maxOverPar is 0', () => {
    const { engine } = setup([3], { maxOverPar: 0, gimmeM: 0 });
    engine.startHole();
    for (let i = 0; i < 12; i++) {
      expect(throwTo(engine, short(engine, 50 - i)).pickedUp).toBe(false);
      engine.advance();
    }
    expect(engine.state.players[0].holeStrokes).toBe(12);
  });
});

describe('callouts', () => {
  it('calls an ace', () => {
    const { engine } = setup([3]);
    engine.startHole();
    const o = holeIt(engine);
    expect(o.callouts.slice(0, 3)).toEqual(['ace', 'eagle', 'chains']);
    expect(o.callouts).not.toContain('throwIn');
    expect(engine.state.players[0].stats.aces).toBe(1);
  });

  it('calls long putts, throw-ins, chains, and spit-outs', () => {
    const { engine } = setup([4], { gimmeM: 0 });
    engine.startHole();
    throwTo(engine, short(engine, 30));
    engine.advance();
    expect(holeIt(engine).callouts).toEqual(['eagle', 'throwIn', 'chains']);

    const { engine: e2 } = setup([3], { gimmeM: 0 });
    e2.startHole();
    throwTo(e2, short(e2, 15));
    e2.advance();
    expect(holeIt(e2, {}, PUTT).callouts).toEqual(['birdie', 'longPutt', 'chains']);

    const { engine: e3 } = setup([3], { gimmeM: 0 });
    e3.startHole();
    throwTo(e3, short(e3, 8));
    e3.advance();
    const spit = throwTo(e3, short(e3, 4), { events: ['chains'] }, PUTT);
    expect(spit.callouts).toEqual(['spitOut']);
  });

  it('calls parked, tree hits, skips, rollers, big drives, and fairways', () => {
    const { engine } = setup([4], { gimmeM: 0 });
    engine.startHole();
    const o = throwTo(engine, short(engine, 60), { events: ['trunk', 'ground', 'skip', 'roll'] });
    expect(o.distanceThrownM).toBeCloseTo(140, 6);
    expect(o.callouts).toEqual(['fairway', 'bigDrive', 'treeHit', 'skip', 'roller']);
    engine.advance();
    const parked = throwTo(engine, short(engine, 2.5));
    expect(parked.callouts).toEqual(['parked']);
  });
});

describe('wind', () => {
  it('rolls the day once and nudges it a little on each hole', () => {
    const course = testCourse([3, 3, 3]);
    let rolls = 0;
    const deps = { ...testDeps(course), rollWind: () => (rolls++, { ...DAY_WIND }) };
    const engine = createRoundWith(roundConfig(course), deps);
    const states = [];
    for (let h = 0; h < 3; h++) {
      const s = engine.windState();
      states.push(s);
      expect(Math.abs(s.heading - DAY_WIND.heading)).toBeLessThan(0.6);
      expect(s.speed).toBeGreaterThanOrEqual(2);
      expect(s.speed).toBeLessThanOrEqual(4.5);
      expect(s.gust).toBe(DAY_WIND.gust);
      const field = engine.wind();
      expect(field.state).toEqual(s);
      expect(engine.wind()).toBe(field);
      playHole(engine, [3]);
      engine.advance();
    }
    expect(rolls).toBe(1);
    expect(states[0].heading).not.toBe(states[1].heading);
    // Same seed, same day.
    const again = createRoundWith(roundConfig(course), testDeps(course));
    expect(again.windState()).toEqual(states[0]);
  });
});
