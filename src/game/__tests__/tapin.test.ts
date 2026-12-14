import { describe, expect, it } from 'vitest';
import { BASKET } from '../../core/constants';
import type { RoundConfig, Vec2 } from '../../core/types';
import type { TestWorldOptions } from '../../testing/worlds';
import { TUNING } from '../../tuning';
import { createRoundWith, reliefOf } from '../round';
import { PUTT, SETUP, SWING, fakeThrow, holeIt, player, roundConfig, short, testCourse, testDeps, throwTo } from './helpers';

/** DESIGN §9 "Tap-ins": a disc at rest within a meter of the pole is holed with one stroke, whatever the gimme. */

function engineWith(over: Partial<RoundConfig> = {}, opts: TestWorldOptions = {}, pars = [3]) {
  const course = testCourse(pars);
  const engine = createRoundWith(roundConfig(course, { gimmeM: 0, ...over }), testDeps(course, { world: () => opts }));
  engine.startHole();
  return engine;
}

/** A point `d` m from the pole, off to the side at `deg` from the tee line, so the distance is not along one axis. */
function around(engine: ReturnType<typeof engineWith>, d: number, deg = 35): Vec2 {
  const b = engine.world().basket;
  const a = (deg * Math.PI) / 180;
  return { x: b.x + d * Math.sin(a), z: b.z + d * Math.cos(a) };
}

describe('tap-ins with gimmes off', () => {
  it('is a meter in tuning', () => {
    expect(TUNING.lie.tapInM).toBe(1);
  });

  for (const d of [0.13, 0.99]) {
    it(`taps in a disc at rest ${d} m from the pole: one more stroke, the tap-in, and the score`, () => {
      const engine = engineWith();
      const o = throwTo(engine, around(engine, d));
      expect(o.holed).toBe(true);
      expect(o.gimme).toBe(true);
      expect(o.pickedUp).toBe(false);
      expect(o.holeScore).toBe(2);
      expect(o.newLie).toBeNull();
      expect(o.distanceLeftM).toBeCloseTo(d, 6);
      expect(o.callouts).toEqual(['parked', 'tapIn', 'birdie']);
      expect(o.callouts).not.toContain('gimme');
      const p = engine.state.players[0];
      expect(p.holedOut).toBe(true);
      expect(p.scores[0]).toBe(2);
      expect(p.stats.throws).toBe(1);
      expect(engine.turn()).toBeNull();
      expect(engine.advance()).toBe('holeDone');
    });
  }

  it('leaves a disc 1.01 m out to be putted, from where it lies', () => {
    const engine = engineWith();
    const to = around(engine, 1.01);
    const o = throwTo(engine, to);
    expect(o.holed).toBe(false);
    expect(o.gimme).toBe(false);
    expect(o.callouts).not.toContain('tapIn');
    expect(o.newLie!.distanceToBasket).toBeCloseTo(1.01, 6);
    expect(o.newLie!.position.x).toBeCloseTo(to.x, 9);
    expect(o.newLie!.position.z).toBeCloseTo(to.z, 9);
    engine.advance();
    const t = engine.turn()!;
    expect(t.throwNumber).toBe(2);
    expect(t.lie.distanceToBasket).toBeCloseTo(1.01, 6);
  });

  it('measures flat: a disc resting on top of the basket is tapped in', () => {
    const engine = engineWith();
    const b = engine.world().basket;
    const from = engine.turn()!.lie.position;
    const r = fakeThrow(from, { x: b.x + 0.12, z: b.z + 0.05 }, { world: engine.world(), events: ['band', 'ground'] });
    r.rest.position = { ...r.rest.position, y: b.y + BASKET.bandTop + 0.02 };
    const o = engine.resolveThrow(SETUP, SWING, r);
    expect(o.holed).toBe(true);
    expect(o.gimme).toBe(true);
    expect(o.callouts).toContain('tapIn');
    expect(o.holeScore).toBe(2);
  });

  it('a disc that goes in is holed, not tapped in', () => {
    const engine = engineWith();
    throwTo(engine, short(engine, 6));
    engine.advance();
    const o = holeIt(engine, {}, PUTT);
    expect(o.holed).toBe(true);
    expect(o.gimme).toBe(false);
    expect(o.callouts).toEqual(['birdie', 'chains']);
  });

  it('takes the OB penalty and relief first, then taps in a relief spot inside a meter', () => {
    // OB from just behind the basket: the track crosses the line half a meter past the pole.
    const engine = engineWith({}, { ob: [{ minX: -50, maxX: 50, minZ: -300, maxZ: -100.5 }] });
    const o = throwTo(engine, { x: 0, z: -120 });
    expect(o.reason).toBe('ob');
    expect(o.penalty).toBe(1);
    expect(o.holed).toBe(true);
    expect(o.gimme).toBe(true);
    expect(o.holeScore).toBe(3);
    expect(o.callouts).toEqual(expect.arrayContaining(['ob', 'tapIn', 'par']));
    expect(o.callouts).not.toContain('gimme');
    expect(o.distanceLeftM).toBeLessThanOrEqual(1);
  });

  it('takes the hazard penalty, then taps in from the hazard', () => {
    const engine = engineWith({}, { ob: [{ minX: -5, maxX: 5, minZ: -105, maxZ: -95, kind: 'hazard' }] });
    const o = throwTo(engine, around(engine, 0.6));
    expect(o.reason).toBe('hazard');
    expect(o.penalty).toBe(1);
    expect(o.holed).toBe(true);
    expect(o.holeScore).toBe(3);
    expect(o.callouts).toEqual(expect.arrayContaining(['hazard', 'tapIn', 'par']));
  });

  it('gives no free relief to a disc in a shrub inside a meter; it is tapped in', () => {
    const engine = engineWith({}, { trees: [{ x: 0, z: -99.2, species: 'shrub', canopyRadius: 1.2 }] });
    const o = throwTo(engine, { x: 0, z: -99.4 });
    expect(reliefOf(o)).toBeNull();
    expect(o.holed).toBe(true);
    expect(o.callouts).toContain('tapIn');
    expect(o.distanceLeftM).toBeCloseTo(0.6, 6);
  });

  it('still gives relief from a shrub a little past a meter', () => {
    const engine = engineWith({}, { trees: [{ x: 0, z: -98.3, species: 'shrub', canopyRadius: 1.2 }] });
    const o = throwTo(engine, { x: 0, z: -98.4 });
    expect(o.holed).toBe(false);
    expect(reliefOf(o)).not.toBeNull();
  });

  it('lets the pickup limit win when it is reached on the same throw', () => {
    const engine = engineWith({ maxOverPar: 2 });
    for (let i = 0; i < 4; i++) {
      throwTo(engine, short(engine, 40 - i));
      engine.advance();
    }
    const o = throwTo(engine, around(engine, 0.5));
    expect(o.pickedUp).toBe(true);
    expect(o.holed).toBe(false);
    expect(o.gimme).toBe(false);
    expect(o.holeScore).toBe(5);
    expect(o.callouts).toContain('pickup');
    expect(o.callouts).not.toContain('tapIn');
  });

  it('taps in on the throw before the limit, for the limit score as a hole-out', () => {
    const engine = engineWith({ maxOverPar: 2 });
    for (let i = 0; i < 3; i++) {
      throwTo(engine, short(engine, 40 - i));
      engine.advance();
    }
    const o = throwTo(engine, around(engine, 0.5));
    expect(o.holed).toBe(true);
    expect(o.pickedUp).toBe(false);
    expect(o.holeScore).toBe(5);
    expect(o.callouts).toEqual(expect.arrayContaining(['tapIn', 'doubleBogey']));
  });

  it('counts in stats as a gimme does: no putt made, no extra throw', () => {
    const engine = engineWith();
    throwTo(engine, short(engine, 8));
    engine.advance();
    const o = throwTo(engine, around(engine, 0.3), { events: ['chains'] }, PUTT);
    expect(o.holed).toBe(true);
    expect(o.callouts).toEqual(['spitOut', 'tapIn', 'par']);
    const s = engine.state.players[0].stats;
    expect(s.throws).toBe(2);
    expect(s.c1xTries).toBe(1);
    expect(s.c1xMakes).toBe(0);
    expect(s.longestPuttM).toBe(0);
    expect(engine.state.players[0].scores[0]).toBe(3);
  });
});

describe('tap-ins beside the gimme setting', () => {
  it('a 3 m gimme gives the same disc as a gimme', () => {
    const engine = engineWith({ gimmeM: 3 });
    const o = throwTo(engine, around(engine, 0.13));
    expect(o.gimme).toBe(true);
    expect(o.callouts).toEqual(['parked', 'gimme', 'birdie']);
  });

  it('a gimme shorter than a meter leaves the rest to the tap-in', () => {
    const e1 = engineWith({ gimmeM: 0.5 });
    const o1 = throwTo(e1, around(e1, 0.8));
    expect(o1.gimme).toBe(true);
    expect(o1.callouts).toEqual(['parked', 'tapIn', 'birdie']);
    const e2 = engineWith({ gimmeM: 0.5 });
    const o2 = throwTo(e2, around(e2, 0.4));
    expect(o2.callouts).toEqual(['parked', 'gimme', 'birdie']);
  });

  it('a 1 m gimme calls every disc inside a meter a gimme', () => {
    const engine = engineWith({ gimmeM: 1 });
    const o = throwTo(engine, around(engine, 0.999));
    expect(o.callouts).toEqual(['parked', 'gimme', 'birdie']);
  });
});

describe('tap-ins in match play and skins', () => {
  const two = [player(0), player(1)];

  /** P1 taps in for a 2. P2 drives to 6 m, then makes the putt for 2 or leaves it 0.7 m and taps in for 3. */
  function playOne(mode: RoundConfig['mode'], p2Score: 2 | 3) {
    const engine = engineWith({ mode, players: two });
    expect(engine.turn()!.playerIndex).toBe(0);
    const a = throwTo(engine, around(engine, 0.4));
    expect(a.callouts).toContain('tapIn');
    engine.advance();
    expect(engine.turn()!.playerIndex).toBe(1);
    throwTo(engine, short(engine, 6));
    engine.advance();
    if (p2Score === 2) {
      holeIt(engine, {}, PUTT);
    } else {
      const b = throwTo(engine, around(engine, 0.7), {}, PUTT);
      expect(b.callouts).toContain('tapIn');
    }
    engine.advance();
    expect(engine.state.phase).toBe('holeDone');
    return engine;
  }

  it('match play: a tap-in birdie wins the hole against a par', () => {
    const e = playOne('match', 3);
    expect(e.state.players.map((p) => p.scores[0])).toEqual([2, 3]);
    expect(e.state.holesWon).toEqual([1, 0]);
    expect(e.standings()[0]).toMatchObject({ playerIndex: 0, detail: '1 UP' });
  });

  it('match play: a tap-in birdie halves against a made birdie', () => {
    const e = playOne('match', 2);
    expect(e.state.players.map((p) => p.scores[0])).toEqual([2, 2]);
    expect(e.state.holesWon).toEqual([0, 0]);
  });

  it('skins: a tap-in birdie takes the skin, and a tie carries it', () => {
    const won = playOne('skins', 3);
    expect(won.state.skinsWon).toEqual([1, 0]);
    const tied = playOne('skins', 2);
    expect(tied.state.skinsWon).toEqual([0, 0]);
    expect(tied.state.skinsPot).toBe(2);
  });
});
