import { describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { CaddieContext } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { PERSONAS } from '../../data/personas';
import { makeLie } from '../../game';
import { STILL_AIR } from '../../physics/wind';
import { makeTestWorld } from '../../testing/worlds';
import { createBot, executePlan, PERFECT_PERSONA, swingContextFor } from '../bot';
import { planShot } from '../caddie';

const bo = golferById('bo');
const world = makeTestWorld({ basket: { x: 0, z: -100 } });

function ctx(z = 0, onTee = true): CaddieContext {
  return {
    world, wind: STILL_AIR, golfer: bo, bag: bo.bag.map((id) => discById(id)),
    lie: makeLie(world, 0, z, onTee, bo), difficulty: DIFFICULTIES.amateur,
  };
}

describe('bots', () => {
  it('play the caddie shot through the real swing controller', () => {
    const c = ctx();
    const plan = planShot(c);
    for (const mechanic of ['threeClick', 'analog'] as const) {
      const d = createBot(PERSONAS.casual, 7).play(c, mechanic);
      expect(d.swing.mechanic).toBe(mechanic);
      expect(d.setup.discId).toBe(plan.setup.discId);
      expect(Math.abs(d.swing.power - plan.power)).toBeLessThan(0.3);
      if (mechanic === 'threeClick') expect(d.swing.path).toBe(0);
      else expect(d.swing.timing).toBe(0);
    }
  });

  it('are deterministic for a seed', () => {
    const c = ctx();
    const a = createBot(PERSONAS.novice, 99);
    const b = createBot(PERSONAS.novice, 99);
    for (let i = 0; i < 3; i++) expect(b.play(c, 'threeClick')).toEqual(a.play(c, 'threeClick'));
  });

  it('press power around the caddie power, and miss more as personas get worse', () => {
    const c = ctx();
    const plan = planShot(c);
    const spread = (id: keyof typeof PERSONAS) => {
      const rng = createRng(5);
      let dp = 0, timing = 0, n = 0;
      for (let i = 0; i < 150; i++) {
        const p = executePlan(PERSONAS[id], rng, c, plan, 'threeClick');
        dp += p.swing.power - plan.power;
        timing += Math.abs(p.swing.timing);
        n++;
      }
      return { bias: dp / n, timing: timing / n };
    };
    const novice = spread('novice');
    const casual = spread('casual');
    const expert = spread('expert');
    expect(Math.abs(casual.bias)).toBeLessThan(0.02);
    expect(novice.timing).toBeGreaterThan(casual.timing);
    expect(casual.timing).toBeGreaterThan(expert.timing);
  });

  it('throw a perfect persona exactly as planned', () => {
    const c = ctx();
    const plan = planShot(c);
    const p = executePlan(PERFECT_PERSONA, createRng(1), c, plan, 'threeClick');
    expect(p.setup).toEqual(plan.setup);
    expect(p.swing.quality).toBe('perfect');
    expect(Math.abs(p.swing.timing)).toBeLessThan(0.02);
    expect(Math.abs(p.swing.power - plan.power)).toBeLessThan(0.01);
  });

  it('putt with the putt meter and never slip an aimed putt', () => {
    const c = ctx(-92, false);
    const bot = createBot({ ...PERSONAS.novice, aimSlipChance: 1 }, 3);
    const plan = planShot(c);
    const d = bot.play(c, 'threeClick');
    expect(d.setup.shot).toBe('putt');
    expect(d.setup.heading).toBe(plan.setup.heading);
  });

  it('shrink the sweet spot on a bad lie', () => {
    const rough = { ...ctx().lie, errorFactor: 1.25 };
    expect(swingContextFor(rough, DIFFICULTIES.amateur, 'drive', 0.8).forgiveness).toBeCloseTo(0.8, 5);
    expect(swingContextFor(ctx().lie, DIFFICULTIES.amateur, 'drive', 0.8).forgiveness).toBe(1);
  });
});
