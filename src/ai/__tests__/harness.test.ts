import { describe, expect, it } from 'vitest';
import type { BotPersona, RoundConfig } from '../../core/types';
import { COURSES, courseById } from '../../courses';
import { defaultRoundConfig } from '../../game';
import { aggregate, evaluateTargets } from '../balance';
import { simulateRound, simulateRoundWith, THROW_CAP } from '../harness';

function config(courseId: string, holes?: number[]): RoundConfig {
  const course = courseById(courseId);
  const c = defaultRoundConfig();
  return { ...c, courseId, holes: holes ?? course.holes.map((h) => h.number), wind: course.defaultWind, timeOfDay: course.defaultTime };
}

describe('simulateRound', () => {
  it('plays holes headless, with a record per throw', () => {
    const r = simulateRound(config('saltgrass-links', [1, 2, 3]), ['casual'], 11);
    const p = r.players[0];
    expect(r.holes).toEqual([1, 2, 3]);
    expect(p.scores).toHaveLength(3);
    for (const s of p.scores) expect(s).toBeGreaterThan(0);
    expect(p.total).toBe(p.scores.reduce((a, b) => a + b, 0));
    expect(p.toPar).toBe(p.total - r.pars.reduce((a, b) => a + b, 0));
    expect(p.throws.length).toBe(p.stats.throws);
    expect(p.throws[0].onTee).toBe(true);
    expect(p.drives.every((d) => d > 0)).toBe(true);
    expect(p.capped).toEqual([]);
    for (const t of p.throws) expect(['holed', 'gimme', 'ob', 'water', 'hazard', 'mando', 'pickup', 'play']).toContain(t.result);
  }, 120_000);

  it('is deterministic for a seed, and the seed sets the day', () => {
    const a = simulateRound(config('copper-mesa', [1, 2]), ['novice'], 5);
    const b = simulateRound(config('copper-mesa', [1, 2]), ['novice'], 5);
    expect(b.players[0].scores).toEqual(a.players[0].scores);
    expect(b.players[0].throws.map((t) => t.distanceThrownM)).toEqual(a.players[0].throws.map((t) => t.distanceThrownM));
    expect(b.config.seed).toBe(5);
  }, 120_000);

  it('plays several bots in one round', () => {
    const c = config('cedar-hollow', [1, 2]);
    c.players = [c.players[0], { ...c.players[0], name: 'Two', golferId: 'dane', swing: 'analog', difficulty: 'rookie' }];
    const r = simulateRound(c, ['casual', 'expert'], 3);
    expect(r.players).toHaveLength(2);
    expect(r.players[1].persona).toBe('expert');
    expect(r.players[1].mechanic).toBe('analog');
    for (const p of r.players) for (const s of p.scores) expect(s).toBeGreaterThan(0);
  }, 120_000);

  it('stops a hole that will not end at the throw cap', () => {
    const c = { ...config('cedar-hollow', [11]), maxOverPar: 0, gimmeM: 0 };
    const awful: BotPersona = { id: 'novice', label: 'Awful', timingSdMs: 400, powerSd: 0.6, pathSd: 1, tempoSd: 1, aimSlipChance: 1, aimSlipDeg: 70 };
    // Two days, so a capped hole with OB strokes on it is likely in the mix (seed 2 has them today).
    for (const seed of [2, 3]) {
      const p = simulateRoundWith(c, [awful], seed).players[0];
      expect(p.throws.length).toBeLessThanOrEqual(THROW_CAP);
      expect(p.scores[0]).toBeGreaterThan(0);
      if (p.capped.length) {
        expect(p.capped).toEqual([11]);
        // The cap holes it out on the next turn; strokes already added for OB, water, or a mando stand.
        const penalties = p.throws.reduce((a, t) => a + t.penalty, 0);
        expect(p.scores[0]).toBe(THROW_CAP + 1 + penalties);
      }
    }
  }, 120_000);

  it('lets the caddie read the steady wind only, as the live game does', () => {
    const c = { ...config('saltgrass-links', [1]), wind: 'gusty' as const };
    const gusts: number[] = [];
    simulateRoundWith(c, [{ id: 'casual', label: 'C', timingSdMs: 45, powerSd: 0.045, pathSd: 0.3, tempoSd: 0.35, aimSlipChance: 0, aimSlipDeg: 0 }], 4, (t) => gusts.push(t.ctx.wind.state.gust));
    expect(gusts.length).toBeGreaterThan(0);
    expect(gusts.every((g) => g === 0)).toBe(true);
  }, 120_000);

  it('rolls rounds into balance tables', () => {
    const reps = [1, 2].map((seed) => simulateRound(config('saltgrass-links', [1, 2]), ['casual'], seed));
    const cell = aggregate({ course: 'saltgrass-links', holes: [1, 2], difficulty: 'amateur', persona: 'casual', golfer: 'bo', mechanic: 'threeClick', wind: 'default' }, reps);
    expect(cell.rounds).toBe(2);
    expect(cell.holeMeans).toHaveLength(2);
    expect(Number.isFinite(cell.toParMean)).toBe(true);
    // A partial round cannot answer the 18-hole targets.
    expect(evaluateTargets([cell]).every((r) => r.status === 'n/a')).toBe(true);
  }, 120_000);
});

describe('full rounds', () => {
  // Every persona finishes all 18 holes on every course, and no hole hits the throw cap.
  for (const course of COURSES) {
    it(`finishes ${course.id} for every persona`, () => {
      for (const persona of ['novice', 'casual', 'skilled', 'expert'] as BotPersona['id'][]) {
        const r = simulateRound(config(course.id), [persona], 2024);
        const p = r.players[0];
        expect(p.scores).toHaveLength(18);
        for (const s of p.scores) {
          expect(s).toBeGreaterThan(0);
          expect(s).toBeLessThanOrEqual(THROW_CAP);
        }
        expect(p.capped).toEqual([]);
        console.log(`${course.id} ${persona}: ${p.toPar >= 0 ? '+' : ''}${p.toPar}, ${p.throws.length} throws, ${r.elapsedMs.toFixed(0)} ms`);
      }
    }, 600_000);
  }
});
