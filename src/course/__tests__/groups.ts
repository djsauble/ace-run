/**
 * Test helpers that check every hole of every course. Each course is its own test with its own
 * timeout, and a test gathers every failing hole before it reports, so one bad hole or course
 * never hides another.
 */
import { describe, expect, it } from 'vitest';
import type { CourseDef, HoleDef, HoleWorld } from '../../core/types';
import { COURSES } from '../../courses';
import { buildHoleWorld, STRESS_COURSE, stressCourse } from '../index';

/** stressCourse() makes a new object per call, and worlds are cached per object, so make them once. */
export const STRESS_LINKS = stressCourse('links');
export const STRESS_DESERT = stressCourse('desert');
export const STRESS_URBAN = stressCourse('urban');
export const STRESS_HIGHLANDS = stressCourse('highlands');
export const STRESS_ALL = [STRESS_COURSE, STRESS_LINKS, STRESS_DESERT, STRESS_URBAN, STRESS_HIGHLANDS];

export interface CourseGroup {
  id: string;
  holes: { course: CourseDef; hole: HoleDef }[];
}

export const COURSE_GROUPS: CourseGroup[] = [
  { id: 'stress', holes: STRESS_ALL.map((c) => ({ course: c, hole: c.holes[0] })) },
  ...COURSES.map((c) => ({ id: c.id, holes: c.holes.map((h) => ({ course: c, hole: h })) })),
];

/** Cold builds of 18 holes plus the checks, with room for a machine busy with other work. */
export const COURSE_TIMEOUT_MS = 60_000;
const SHOWN = 60;

export type Fail = (message: string) => void;

/** Fail with every collected message, or pass when there are none. */
export function expectNone(fails: string[], what: string): void {
  if (fails.length === 0) return;
  const holes = [...new Set(fails.map((f) => f.split(':')[0]))];
  const head = `${fails.length} failure(s) in ${what}, on ${holes.join(', ')}`;
  expect([head, ...fails.slice(0, SHOWN), ...(fails.length > SHOWN ? [`... and ${fails.length - SHOWN} more`] : [])]).toEqual([]);
}

/** One test per course group; `check` runs on every hole's world and reports through `fail`. */
export function eachWorld(
  title: string,
  check: (world: HoleWorld, fail: Fail, hole: HoleDef, course: CourseDef) => void,
  only?: (world: HoleWorld) => boolean,
): void {
  describe(title, () => {
    for (const g of COURSE_GROUPS) {
      it(g.id, () => {
        const fails: string[] = [];
        for (const { course, hole } of g.holes) {
          const name = `${course.id} ${hole.number}`;
          let world: HoleWorld;
          try {
            world = buildHoleWorld(course, hole.number);
          } catch (e) {
            fails.push(`${name}: does not build: ${e instanceof Error ? e.message : String(e)}`);
            continue;
          }
          if (only && !only(world)) continue;
          try {
            check(world, (m) => fails.push(`${name}: ${m}`), hole, course);
          } catch (e) {
            fails.push(`${name}: threw ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        expectNone(fails, g.id);
      }, COURSE_TIMEOUT_MS);
    }
  });
}
