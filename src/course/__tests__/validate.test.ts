import { describe, expect, it } from 'vitest';
import type { CourseDef, HoleDef } from '../../core/types';
import { COURSES } from '../../courses';
import { buildHoleWorld, formatCourseTable, STRESS_COURSE, validateCourse, validateHole } from '../index';
import { inMiddleThird } from '../validate';
import { COURSE_TIMEOUT_MS, STRESS_DESERT, STRESS_LINKS } from './groups';

function one(hole: Partial<HoleDef>): CourseDef {
  return {
    id: 'v', name: 'V', location: 'Here', theme: 'forest', blurb: '', difficulty: 1, seed: 3, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1,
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
  for (const course of [STRESS_COURSE, STRESS_LINKS, STRESS_DESERT]) {
    it(`passes the stress hole: ${course.theme}`, () => {
      const v = validateCourse(course);
      expect(v.holes.flatMap((h) => h.errors)).toEqual([]);
      const h = v.holes[0];
      expect(h.water && h.ob && h.hazard).toBe(true);
      expect(h.mandos).toBe(1);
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
