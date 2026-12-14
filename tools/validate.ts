/**
 * Validate courses and print a per-hole table.
 *
 *   npx tsx tools/validate.ts [--course <id>] [--table] [--stress]
 *
 * --course   one course by id (the stress courses are stress, stress-links, stress-desert, stress-urban,
 *            stress-highlands)
 * --table    the table only, without the list of problems
 * --stress   include the stress courses
 *
 * Exits 1 when any course has an error.
 */
import { formatCourseTable, STRESS_THEMES, stressCourse, validateCourse } from '../src/course';
import type { CourseDef } from '../src/core/types';
import { COURSES } from '../src/courses';

function parse(argv: string[]): { course?: string; table: boolean; stress: boolean } {
  const out: { course?: string; table: boolean; stress: boolean } = { table: false, stress: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--table') out.table = true;
    else if (a === '--stress') out.stress = true;
    else if (a === '--course') out.course = argv[++i];
    else if (a.startsWith('--course=')) out.course = a.slice('--course='.length);
    else if (a === '--help' || a === '-h') {
      console.log('usage: npx tsx tools/validate.ts [--course <id>] [--table] [--stress]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return out;
}

const args = parse(process.argv.slice(2));
const stress = STRESS_THEMES.map((t) => stressCourse(t));
let courses: CourseDef[] = args.stress ? [...COURSES, ...stress] : COURSES;
if (args.course) {
  courses = [...COURSES, ...stress].filter((c) => c.id === args.course);
  if (courses.length === 0) {
    console.error(`no course "${args.course}". Known: ${[...COURSES, ...stress].map((c) => c.id).join(', ')}`);
    process.exit(2);
  }
}

let failed = 0;
for (const course of courses) {
  const v = validateCourse(course);
  const holeErrors = v.holes.reduce((s, h) => s + h.errors.length, 0) + v.errors.length;
  const holeWarnings = v.holes.reduce((s, h) => s + h.warnings.length, 0) + v.warnings.length;
  console.log('');
  console.log(formatCourseTable(v, `${course.name} (${course.id}, ${course.theme}) · par ${v.par} · ${v.lengthM.toFixed(0)} m · ${v.ok ? 'OK' : 'FAILED'} · ${holeErrors} errors, ${holeWarnings} warnings`));
  if (!args.table) {
    for (const e of v.errors) console.log(`  error    course: ${e}`);
    for (const w of v.warnings) console.log(`  warning  course: ${w}`);
    for (const h of v.holes) {
      for (const e of h.errors) console.log(`  error    hole ${h.number}: ${e}`);
      for (const w of h.warnings) console.log(`  warning  hole ${h.number}: ${w}`);
    }
  }
  if (!v.ok) failed++;
}
console.log('');
if (failed) {
  console.log(`${failed} of ${courses.length} course(s) failed validation.`);
  process.exit(1);
}
console.log(`${courses.length} course(s) passed.`);
