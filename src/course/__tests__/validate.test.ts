import { describe, expect, it } from 'vitest';
import type { CourseDef, HoleDef, WallDef } from '../../core/types';
import { COURSES } from '../../courses';
import { buildHoleWorld, formatCourseTable, STRESS_COURSE, validateCourse, validateHole } from '../index';
import { airGap, inMiddleThird } from '../validate';
import { COURSE_TIMEOUT_MS, STRESS_ALL } from './groups';

function one(hole: Partial<HoleDef>, theme: CourseDef['theme'] = 'forest'): CourseDef {
  return {
    id: 'v', name: 'V', location: 'Here', theme, blurb: '', difficulty: 1, seed: 3, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1,
    holes: [{
      number: 1, name: 'V', par: 3, seed: 1, path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -100, w: 8 }],
      vegetation: { density: 30 }, tip: 'Plain.', ...hole,
    }],
  };
}

describe('validateCourse passes every course', () => {
  for (const c of COURSES) {
    it(c.id, () => {
      const v = validateCourse(c);
      const problems = [
        ...v.errors.map((e) => `course: ${e}`),
        ...v.holes.flatMap((h) => h.errors.map((e) => `hole ${h.number}: ${e}`)),
      ];
      expect(problems).toEqual([]);
      expect(v.ok).toBe(true);
      expect(v.par).toBe(c.holes.reduce((s, h) => s + h.par, 0));
      expect(v.holes).toHaveLength(c.holes.length);
    }, COURSE_TIMEOUT_MS);
  }
});

describe('validateCourse', () => {
  for (const course of STRESS_ALL) {
    it(`passes the stress hole: ${course.theme}`, () => {
      const v = validateCourse(course);
      expect(v.holes.flatMap((h) => h.errors)).toEqual([]);
      const h = v.holes[0];
      expect(h.water && h.ob && h.hazard).toBe(true);
      expect(h.mandos).toBe(1);
      expect(h.walls).toBe(course.holes[0].walls?.length ?? 0);
      expect(h.buildMs).toBeLessThan(400);
    }, COURSE_TIMEOUT_MS);
  }
  it('fails a hole too long for its par', () => {
    const v = validateCourse(one({ path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -180, w: 8 }] }));
    expect(v.ok).toBe(false);
    expect(v.holes[0].errors.join()).toMatch(/par 3 range/);
  });
  it('lets a downhill hole run long', () => {
    const v = validateCourse(one({ path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -150, w: 8, y: -12 }] }));
    expect(v.holes[0].errors).toEqual([]);
    expect(v.holes[0].warnings.join()).toMatch(/elevation/);
  });
  it('fails a single by the basket and a basket in a pond', () => {
    const v = validateCourse(one({
      vegetation: { density: 10, singles: [{ x: 1, z: -99, species: 'fir' }] },
      water: [{ kind: 'pond', polygon: [{ x: -10, z: -90 }, { x: 10, z: -90 }, { x: 10, z: -110 }, { x: -10, z: -110 }] }],
    }));
    const errs = v.holes[0].errors.join(' | ');
    expect(errs).toMatch(/within 2.5 m of the basket/);
    expect(errs).toMatch(/basket is in water/);
  });
  it('fails a mando the fairway line misses, and a wet drop zone', () => {
    const v = validateCourse(one({
      mandos: [{ x: -3, z: -50, pass: 'left', dropZone: { x: 30, z: -50 } }],
      water: [{ kind: 'pond', polygon: [{ x: 25, z: -45 }, { x: 35, z: -45 }, { x: 35, z: -55 }, { x: 25, z: -55 }] }],
    }));
    const errs = v.holes[0].errors.join(' | ');
    expect(errs).toMatch(/misses mando 1/);
    expect(errs).toMatch(/drop zone is in water/);
  });
  it('fails an island carry with no way round', () => {
    const v = validateCourse(one({
      path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -130, w: 8 }],
      water: [{ kind: 'pond', polygon: [{ x: -200, z: -8 }, { x: 200, z: -8 }, { x: 200, z: -125 }, { x: -200, z: -125 }] }],
    }));
    expect(v.ok).toBe(false);
    expect(v.holes[0].errors.join()).toMatch(/carry|cannot be reached/);
  });
  it('warns about a creek that stops inside the hole', () => {
    const v = validateCourse(one({ water: [{ kind: 'creek', path: [{ x: 10, z: -40 }, { x: 40, z: -50 }], width: 2 }] }));
    expect(v.holes[0].warnings.join()).toMatch(/ends inside the hole/);
  });
  it('formats a table with a row per hole', () => {
    const v = validateCourse(one({}));
    const t = formatCourseTable(v);
    expect(t.split('\n').length).toBe(1 + 5);
    expect(t).toMatch(/Pro m/);
  });
});

describe('middle third of the fairway', () => {
  it('counts the true distance to the centerline, not a clamped offset past the basket', () => {
    const w = buildHoleWorld(one({ vegetation: { density: 0, shrubs: 0 } }), 1);
    // On the fairway, a meter off the line.
    expect(inMiddleThird(w, 1, -50)).toBe(true);
    expect(inMiddleThird(w, 4, -50)).toBe(false);
    // Straight behind the basket: pathInfo clamps along to the end and reads a tiny offset.
    for (const back of [18, 80]) {
      const p = w.pathInfo(0.5, -100 - back);
      expect(Math.abs(p.offset)).toBeLessThan(w.pathInfo(0, -50).halfWidth / 3);
      expect(inMiddleThird(w, 0.5, -100 - back)).toBe(false);
    }
    // Behind the tee, likewise.
    expect(inMiddleThird(w, 0.5, 20)).toBe(false);
  });
  it('no longer flags shrubs behind the green (a links hole that used to need a seed change)', () => {
    const links = COURSES.find((c) => c.id === 'saltgrass-links');
    if (!links) return;
    const copy = structuredClone(links);
    const hole = copy.holes.find((h) => h.number === 13)!;
    // This seed scatters two shrubs 18 m and 80 m straight behind the basket.
    hole.seed = 2113;
    const w = buildHoleWorld(copy, 13);
    const clampedNearLine = w.trees.filter((t) => {
      const p = w.pathInfo(t.x, t.z);
      return p.along > 0 && p.along < w.lengthM.pro && Math.abs(p.offset) < p.halfWidth / 3;
    });
    for (const t of clampedNearLine) expect(inMiddleThird(w, t.x, t.z), `${t.species} at (${t.x}, ${t.z})`).toBe(false);
    expect(validateHole(copy, hole).errors.join(' | ')).not.toMatch(/middle third/);
  }, COURSE_TIMEOUT_MS);
});

describe('walls and paving', () => {
  /** A plain urban hole, 100 m down -Z, bounds x -53..53 and z -153..53, with no scatter. */
  const park = (hole: Partial<HoleDef>) => one({ vegetation: { density: 0, shrubs: 0 }, ...hole }, 'urban');
  const check = (hole: Partial<HoleDef>) => validateCourse(park(hole)).holes[0];
  const errs = (hole: Partial<HoleDef>) => check(hole).errors.join(' | ');
  const wall = (w: Partial<WallDef>): WallDef => ({ kind: 'brick', path: [{ x: 20, z: -50 }, { x: 30, z: -50 }], height: 1.2, ...w });

  it('passes a plain walled hole', () => {
    const h = check({
      walls: [wall({}), { kind: 'post', path: [{ x: -14, z: -40 }], height: 4 }, wall({ kind: 'railing', path: [{ x: -30, z: -10 }, { x: -30, z: -90 }] })],
      paving: [{ path: [{ x: -40, z: -60 }, { x: 40, z: -62 }], width: 3 }],
    });
    expect(h.errors).toEqual([]);
    expect(h.walls).toBe(3);
  }, COURSE_TIMEOUT_MS);
  it('fails a wall or paving outside the bounds', () => {
    expect(errs({ walls: [wall({ path: [{ x: 20, z: -50 }, { x: 60, z: -50 }] })] })).toMatch(/wall 1 \(brick\) runs outside the bounds/);
    expect(errs({ walls: [wall({ path: [{ x: 20, z: -50 }, { x: 52, z: -50 }] })] })).not.toMatch(/outside the bounds/);
    expect(errs({ paving: [{ path: [{ x: 0, z: -60 }, { x: 0, z: 70 }], width: 2 }] })).toMatch(/paving 1 runs outside the bounds/);
    expect(errs({ paving: [{ path: [{ x: 0, z: -60 }, { x: 0, z: 50 }], width: 2 }] })).not.toMatch(/outside the bounds/);
  }, COURSE_TIMEOUT_MS);
  it('fails an opening outside its wall, or with its head not above its sill', () => {
    expect(errs({ walls: [wall({ openings: [{ from: 8, to: 11 }] })] })).toMatch(/opening 1, runs 8–11 m, outside the wall's 10.0 m/);
    expect(errs({ walls: [wall({ openings: [{ from: -1, to: 2 }] })] })).toMatch(/outside the wall/);
    expect(errs({ walls: [wall({ openings: [{ from: 4, to: 3 }] })] })).toMatch(/outside the wall/);
    expect(errs({ walls: [wall({ height: 3, openings: [{ from: 3, to: 4, sill: 1.5, head: 1.2 }] })] })).toMatch(/head at 1.2 m, not above its sill at 1.5 m/);
    expect(errs({ walls: [wall({ path: [{ x: 20, z: -50 }], openings: [{ from: 0, to: 1 }] })] })).toMatch(/pillar, which has no length/);
    expect(errs({ walls: [wall({ height: 3, openings: [{ from: 1, to: 2 }, { from: 3, to: 4, sill: 1, head: 2 }, { from: 6, to: 7.2, head: 2.2 }] })] })).toBe('');
  }, COURSE_TIMEOUT_MS);
  it('fails a wall through a tee pad or within 3 m of one', () => {
    // The pro tee pad is 1.5 m wide and 3.5 m long at the origin, facing -Z.
    expect(errs({ walls: [wall({ path: [{ x: -3, z: 0 }, { x: 3, z: 0 }] })] })).toMatch(/runs through the pro tee pad/);
    expect(errs({ walls: [wall({ path: [{ x: -3, z: 4.5 }, { x: 3, z: 4.5 }] })] })).toMatch(/within 3 m of the pro tee pad/);
    expect(errs({ walls: [wall({ path: [{ x: -3, z: 5.2 }, { x: 3, z: 5.2 }] })] })).not.toMatch(/tee/);
    expect(errs({ walls: [{ kind: 'post', path: [{ x: 2.6, z: -18 }], height: 4 }] })).toMatch(/wall 1 \(post\) stands within 3 m of the am tee pad/);
  }, COURSE_TIMEOUT_MS);
  it('fails a wall through the basket or within 4 m of it', () => {
    expect(errs({ walls: [{ kind: 'post', path: [{ x: 0, z: -100 }], height: 4 }] })).toMatch(/runs through the basket/);
    expect(errs({ walls: [{ kind: 'post', path: [{ x: 3.8, z: -100 }], height: 4 }] })).toMatch(/within 4 m of the basket/);
    expect(errs({ walls: [{ kind: 'post', path: [{ x: 4.2, z: -100 }], height: 4 }] })).not.toMatch(/basket/);
  }, COURSE_TIMEOUT_MS);
  it('fails a wall through water', () => {
    const water: HoleDef['water'] = [{ kind: 'pond', polygon: [{ x: 20, z: -30 }, { x: 40, z: -30 }, { x: 40, z: -45 }, { x: 20, z: -45 }], depth: 1 }];
    expect(errs({ water, walls: [wall({ path: [{ x: 30, z: -20 }, { x: 30, z: -50 }] })] })).toMatch(/wall 1 \(brick\) stands in water/);
    expect(errs({ water, walls: [wall({ path: [{ x: 30, z: -55 }, { x: 30, z: -70 }] })] })).not.toMatch(/water/);
  }, COURSE_TIMEOUT_MS);
  it('counts walls over 2.5 m in the flyable gap, except at their openings', () => {
    const across = (height: number, openings?: WallDef['openings']) => park({ walls: [{ kind: 'brick', path: [{ x: -25, z: -60 }, { x: 25, z: -60 }], height, openings }] });
    const gap = (c: CourseDef) => airGap(buildHoleWorld(c, 1));
    expect(gap(across(3)).width).toBeLessThan(0.01);
    expect(gap(across(3)).walls).toBe(true);
    expect(validateCourse(across(3)).holes[0].errors.join()).toMatch(/shut by walls/);
    expect(gap(across(2.4)).width).toBeGreaterThan(15);
    // A gateway, a doorway tall enough to fly through, and one too low to.
    expect(gap(across(3, [{ from: 22, to: 28 }])).width).toBeCloseTo(6, 0);
    expect(gap(across(3, [{ from: 22, to: 28, head: 2.7 }])).width).toBeCloseTo(6, 0);
    expect(gap(across(3, [{ from: 22, to: 28, head: 2.2 }])).width).toBeLessThan(0.01);
    expect(gap(park({})).walls).toBe(false);
    // A wall across the line at a slant shuts it as surely as one square across it.
    const slant = (openings?: WallDef['openings']) => park({ walls: [{ kind: 'stone', path: [{ x: -25, z: -45 }, { x: 25, z: -70 }], height: 3, openings }] });
    expect(gap(slant()).width).toBeLessThan(0.01);
    expect(gap(slant([{ from: 22, to: 34 }])).width).toBeGreaterThan(6);
  }, COURSE_TIMEOUT_MS);
  it('wants a way over, through, or round every wall across the fairway', () => {
    // Bounds run x -53..53: a wall to 52.5 leaves no way round inside them.
    const across = (w: Partial<WallDef>) => errs({ walls: [wall({ path: [{ x: -52.5, z: -60 }, { x: 52.5, z: -60 }], ...w })] });
    const stuck = /crosses the fairway with no way over/;
    expect(across({ height: 2 })).toMatch(stuck);
    expect(across({ height: 1.5 })).not.toMatch(stuck);
    expect(across({ height: 2, openings: [{ from: 50, to: 56.5 }] })).not.toMatch(stuck);
    expect(across({ height: 2, openings: [{ from: 50, to: 55 }] })).toMatch(stuck);
    expect(across({ height: 3, openings: [{ from: 50, to: 57, head: 2.6 }] })).not.toMatch(stuck);
    expect(across({ height: 3, openings: [{ from: 50, to: 57, head: 2.2 }] })).toMatch(stuck);
    // Round an end: one end well inside the bounds will do; an end into OB will not.
    expect(across({ height: 2, path: [{ x: -52.5, z: -60 }, { x: 30, z: -60 }] })).not.toMatch(stuck);
    expect(errs({
      walls: [wall({ height: 2, path: [{ x: -52.5, z: -60 }, { x: 30, z: -60 }] })],
      ob: [{ kind: 'ob', polygon: [{ x: 30.5, z: -40 }, { x: 53, z: -40 }, { x: 53, z: -80 }, { x: 30.5, z: -80 }] }],
    })).toMatch(stuck);
    // A wall beside the fairway crosses nothing.
    expect(errs({ walls: [wall({ height: 3, path: [{ x: 15, z: -20 }, { x: 15, z: -90 }] })] })).toBe('');
  }, COURSE_TIMEOUT_MS);
  it('warns about a hand-placed tree or rock hard against a wall', () => {
    const h = check({
      walls: [wall({})],
      vegetation: { density: 0, shrubs: 0, singles: [{ x: 25, z: -49 }].map((p) => ({ ...p, species: 'oak' as const })) },
      rocks: [{ x: 22, z: -51.2, radius: 0.6 }],
    });
    expect(h.errors).toEqual([]);
    expect(h.warnings.join()).toMatch(/hand-placed oak stands within 1.5 m of wall 1/);
    expect(h.warnings.join()).toMatch(/rock at \(22, -51.2\) sits within 1 m of wall 1/);
  }, COURSE_TIMEOUT_MS);
});
