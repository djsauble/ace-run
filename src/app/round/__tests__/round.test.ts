import { describe, expect, it } from 'vitest';
import { dist2D } from '../../../core/math';
import type { ThrowOutcome } from '../../../core/types';
import { DIFFICULTIES, golferById } from '../../../data';
import { STILL_AIR } from '../../../physics/wind';
import { makeTestWorld } from '../../../testing/worlds';
import { runThreeClick } from '../../../input';
import { fallbackAdvice, headingAtPole, puttAdvice, putterFor, sortedBag } from '../caddie';
import { lieAtDistance, pathPointFromBasket, TEE_FRONT_MARGIN_M, TEE_PAD_TOP_M, throwLieFor } from '../geometry';
import { SwingReplay } from '../replay';
import { announceLine, outcomeBeat } from '../voice';
import { makeLie } from '../../../game';

const world = makeTestWorld({});
const bo = golferById('bo');

function outcome(o: Partial<ThrowOutcome>): ThrowOutcome {
  return {
    holed: false, penalty: 0, reason: null, newLie: null, gimme: false, pickedUp: false,
    distanceThrownM: 90, distanceLeftM: 12, callouts: [], holeScore: null, ...o,
  };
}

describe('geometry', () => {
  it('moves a tee lie to the front of the pad and leaves other lies alone', () => {
    const tee = world.tees.pro;
    const lie = makeLie(world, tee.x, tee.z, true, bo);
    const front = throwLieFor(lie, tee);
    const along = (front.position.x - tee.x) * Math.sin(tee.heading) - (front.position.z - tee.z) * Math.cos(tee.heading);
    expect(along).toBeCloseTo(tee.length / 2 - TEE_FRONT_MARGIN_M, 5);
    expect(front.position.y).toBeCloseTo(tee.y + TEE_PAD_TOP_M, 5);
    expect(front.distanceToBasket).toBe(lie.distanceToBasket);
    const fair = makeLie(world, tee.x, tee.z - 30, false, bo);
    expect(throwLieFor(fair, tee)).toBe(fair);
  });

  it('finds a path point at a given distance from the basket', () => {
    for (const d of [5, 8, 20, 40]) {
      const p = pathPointFromBasket(world, d);
      expect(Math.abs(dist2D(p.x, p.z, world.basket.x, world.basket.z) - d)).toBeLessThan(0.2);
    }
    const lie = lieAtDistance(world, 8, bo);
    expect(lie.onTee).toBe(false);
    expect(lie.inCircle1).toBe(true);
  });
});

describe('caddie fallback', () => {
  it('sorts the bag by speed and finds the putter', () => {
    const bag = sortedBag(bo);
    for (let i = 1; i < bag.length; i++) expect(bag[i].speed).toBeGreaterThanOrEqual(bag[i - 1].speed);
    expect(putterFor(bo, bag).id).toBe(bo.putterId);
  });

  it('gives a usable shot toward the basket', () => {
    const tee = world.tees.pro;
    const lie = throwLieFor(makeLie(world, tee.x, tee.z, true, bo), tee);
    const a = fallbackAdvice({ world, wind: STILL_AIR, golfer: bo, bag: sortedBag(bo), lie, difficulty: DIFFICULTIES.amateur });
    expect(a.fromCaddie).toBe(false);
    expect(bo.bag).toContain(a.setup.discId);
    expect(a.power).toBeGreaterThan(0);
    expect(a.power).toBeLessThanOrEqual(1);
    expect(Number.isFinite(a.setup.heading)).toBe(true);
  });

  it('names the point it aimed at, and putts aim at the basket', () => {
    const tee = world.tees.pro;
    const lie = throwLieFor(makeLie(world, tee.x, tee.z, true, bo), tee);
    const a = fallbackAdvice({ world, wind: STILL_AIR, golfer: bo, bag: sortedBag(bo), lie, difficulty: DIFFICULTIES.amateur });
    // The test hole is 100 m: in reach, so the basket.
    expect(a.target).toEqual(world.basket);
    const near = lieAtDistance(world, 8, bo);
    const p = puttAdvice(world, STILL_AIR, bo, putterFor(bo, sortedBag(bo)), near, DIFFICULTIES.amateur);
    expect(p.target).toEqual(world.basket);
    expect(dist2D(p.target!.x, p.target!.z, near.position.x, near.position.z)).toBeCloseTo(near.distanceToBasket, 6);
  });

  it('aims a putt at the pole from the release point', () => {
    const lie = lieAtDistance(world, 8, bo);
    const h = headingAtPole(world, bo, lie);
    expect(Number.isFinite(h)).toBe(true);
  });
});

describe('swing replay', () => {
  it('plays a bot result back to done, through the backswing and the run to the line', () => {
    const ctx = { difficulty: DIFFICULTIES.amateur, shot: 'drive' as const, powerTarget: 0.8, forgiveness: 1 };
    const result = runThreeClick(ctx, { power: 0.8, timingMs: 10 });
    const r = new SwingReplay();
    r.start(ctx, result);
    const phases = new Set<string>();
    let maxPower = 0;
    for (let i = 0; i < 400 && !r.finished; i++) {
      const s = r.update(1 / 60);
      phases.add(s.phase);
      maxPower = Math.max(maxPower, s.power);
    }
    expect(r.finished).toBe(true);
    expect([...phases]).toEqual(['backswing', 'forward', 'done']);
    expect(maxPower).toBeCloseTo(result.power, 1);
    expect(r.state.result).toBe(result);
  });
});

describe('voice', () => {
  it('says the headline and the distances while the hole goes on', () => {
    const b = outcomeBeat(outcome({ callouts: ['fairway', 'bigDrive'] }), 'm');
    expect(b.lines.map((l) => l.text)).toEqual(['Fairway.', '90 m. 12 m left.']);
  });

  it('says two lines when the hole ends, and cheers an ace', () => {
    const b = outcomeBeat(outcome({ holed: true, distanceLeftM: 0, callouts: ['ace', 'eagle', 'chains'] }), 'ft');
    expect(b.lines).toHaveLength(2);
    expect(b.sfx?.id).toBe('cheer');
    expect(b.reaction).toBe('celebrate');
  });

  it('groans at a spit-out', () => {
    const b = outcomeBeat(outcome({ callouts: ['spitOut'] }), 'ft');
    expect(b.sfx?.id).toBe('groan');
    expect(b.reaction).toBe('dejected');
  });

  it('announces in the house voice, with no exclamation marks', () => {
    expect(announceLine('Dane', 'for birdie')).toBe('Dane is up. For birdie.');
    expect(announceLine('Dane', '')).toBe('Dane is up.');
  });
});
