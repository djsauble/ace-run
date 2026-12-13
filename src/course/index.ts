/** Course generation: hole worlds, species, themes, hole maps, and validation (DESIGN §10). */
export { SPECIES } from './species';
export { THEMES, themeDef, type ThemeDef } from './themes';
export { buildHoleWorld, worldInternals, type WorldInternals } from './world';
export { drawHoleMap, holeMapFrame, surfaceColor, type HoleMapOptions, type MapFrame } from './holemap';
export { drawReliefMap, SLOPE_CLASSES, type ReliefInfo, type ReliefMapOptions } from './relief';
export { validateCourse, validateHole, formatCourseTable, PAR_LENGTH, type CourseValidation, type HoleCheck } from './validate';
export { STRESS_COURSE, stressCourse } from './stress';
