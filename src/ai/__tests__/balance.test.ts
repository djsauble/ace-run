import { describe, expect, it } from 'vitest';
import { COURSES, courseById } from '../../courses';
import { aggregate, type CellSpec, type CellStats, cellKey, evaluateTargets, targetSuite } from '../balance';

/** Fairway hits per 100 inside each theme's band. */
const FAIRWAYS: Record<string, number> = { forest: 55, links: 70, desert: 65, urban: 75, highlands: 50, savanna: 70 };

/** A cell with no rounds, then the numbers a test cares about. */
function cell(spec: CellSpec, toPar: number, extra: Partial<CellStats> = {}): CellStats {
  const c = aggregate(spec, []);
  const pars = courseById(spec.course).holes.map((h) => h.par);
  return {
    ...c, rounds: 40, toParMean: toPar, holeMeans: pars.map((p) => p + toPar / 18),
    fairwayHits: FAIRWAYS[c.theme], fairwayTries: 100, c1xMakes: 70, c1xTries: 100, c2Makes: 25, c2Tries: 100, in33Makes: 99, in33Tries: 100,
    obPerRound: 0.2, ...extra,
  };
}

/** A to-par per cell that passes every band: the middle of each, and a ladder a few strokes apart. */
function passing(spec: CellSpec): number {
  // The surveyed course stands outside the ladder; it sits level with the middle rung.
  const designed = COURSES.filter((c) => c.id !== 'champoeg').sort((a, b) => a.difficulty - b.difficulty);
  const rank = spec.course === 'champoeg' ? 2 : designed.findIndex((c) => c.id === spec.course);
  if (spec.difficulty === 'amateur' && spec.persona === 'casual') {
    const own = -6 + 3 * rank;
    return spec.wind === 'windy' ? own + 2.5 : spec.wind === 'calm' ? own - 4 : own;
  }
  const mid: Record<string, number> = {
    'rookie|novice': 2, 'rookie|casual': -4.5, 'amateur|novice': 11, 'amateur|skilled': -5.5,
    'pro|skilled': 0, 'pro|expert': -6.5, 'tour|expert': -1,
  };
  const own = mid[`${spec.difficulty}|${spec.persona}`];
  if (spec.course === 'foundry-park') return spec.persona === 'novice' && spec.difficulty === 'rookie' ? -2 : 3;
  if (spec.course === 'stag-moor') return spec.persona === 'skilled' ? 4 : 2;
  return own;
}

describe('balance targets', () => {
  it('the suite holds each cell once and answers every target', () => {
    const suite = targetSuite();
    expect(new Set(suite.map(cellKey)).size).toBe(suite.length);
    expect(suite).toHaveLength(61);
    const rows = evaluateTargets(suite.map((s) => cell(s, passing(s))));
    expect(rows.filter((r) => r.status === 'n/a').map((r) => r.name)).toEqual([]);
    // Driving and OB read every theme, and the course rows every course band.
    for (const theme of ['forest', 'links', 'desert', 'urban', 'highlands', 'savanna']) {
      expect(rows.some((r) => r.group === 'Driving' && r.name.endsWith(theme))).toBe(true);
      expect(rows.some((r) => r.group === 'OB' && r.name.endsWith(theme))).toBe(true);
    }
    expect(rows.filter((r) => r.group === 'Course')).toHaveLength(6);
  });

  it('passes a suite in every band, and fails each kind of miss', () => {
    const suite = targetSuite();
    const base = suite.map((s) => cell(s, passing(s)));
    const fails = (cells: CellStats[]) => evaluateTargets(cells).filter((r) => r.status === 'FAIL').map((r) => r.name);
    expect(fails(base).filter((n) => n !== 'Each golfer leads the roster in a stat')).toEqual([]);

    const ac = (id: string, wind = 'default') => base.findIndex((c) => c.spec.course === id && c.spec.difficulty === 'amateur'
      && c.spec.persona === 'casual' && c.spec.golfer === 'bo' && c.spec.mechanic === 'threeClick' && c.spec.wind === wind);
    const withCell = (i: number, over: Partial<CellStats>) => base.map((c, k) => (k === i ? { ...c, ...over } : c));

    // Foundry Park less than a stroke under Saltgrass: the gap fails, the order holds.
    const fp = ac('foundry-park');
    const close = fails(withCell(fp, { toParMean: base[ac('saltgrass-links')].toParMean - 0.5 }));
    expect(close).toContain('Amateur casual: Saltgrass Links minus Foundry Park');
    expect(close).not.toContain('Amateur casual: Foundry Park, Saltgrass Links, Cedar Hollow, Copper Mesa, Stag Moor');

    // Stag Moor easier than Copper Mesa breaks the order and the gap, and its own band.
    const sm = ac('stag-moor');
    const easy = fails(withCell(sm, { toParMean: base[ac('copper-mesa')].toParMean - 0.5 }));
    expect(easy).toEqual(expect.arrayContaining([
      'Amateur casual: Foundry Park, Saltgrass Links, Cedar Hollow, Copper Mesa, Stag Moor',
      'Amateur casual: Stag Moor minus Copper Mesa',
      'Stag Moor, Amateur, casual: mean to par',
    ]));

    // Calm air on the moor that saves less than two strokes.
    const calm = ac('stag-moor', 'calm');
    expect(fails(withCell(calm, { toParMean: base[sm].toParMean - 1 }))).toEqual(['Calm against default, Stag Moor']);

    // The hole rule reads the new courses too.
    const one = base[fp].holeMeans.slice();
    one[4] = base[fp].pars[4] + 1.3;
    expect(fails(withCell(fp, { holeMeans: one }))).toEqual(['Amateur casual: worst hole mean over par']);

    // Urban driving and highland OB have their own bands.
    expect(fails(withCell(fp, { fairwayHits: 60 }))).toEqual(['Amateur casual: fairway hits, urban']);
    expect(fails(withCell(sm, { obPerRound: 2.6 }))).toEqual(['Amateur casual: OB per 18, highlands']);
  });

  it('keeps the eight score bands on the three original courses', () => {
    const suite = targetSuite();
    // A Stag Moor score far outside the original bands moves none of them.
    const cells = suite.map((s) => cell(s, s.course === 'stag-moor' ? 40 : passing(s)));
    const score = evaluateTargets(cells).filter((r) => r.group === 'Score');
    expect(score).toHaveLength(8);
    expect(score.every((r) => r.status === 'PASS')).toBe(true);
  });
});
