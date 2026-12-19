/** Course generation: hole worlds, species, themes, hole maps, and validation (DESIGN §10). */
export { SPECIES } from './species';
export { THEMES, themeDef, type ThemeDef } from './themes';
export { buildHoleWorld, worldInternals, type WorldInternals } from './world';
export { cacheHoleMapGroundSteps, drawHoleMap, holeMapFrame, surfaceColor, type HoleMapOptions, type MapFrame } from './holemap';
export { drawReliefMap, SLOPE_CLASSES, type ReliefInfo, type ReliefMapOptions } from './relief';
export { validateCourse, validateHole, formatCourseTable, PAR_LENGTH, type CourseValidation, type HoleCheck } from './validate';
export { STRESS_COURSE, STRESS_THEMES, stressCourse } from './stress';
export {
  cutWall, cutWalls, WALL_BOX_MAX_M, WALL_BOX_MIN_M, WALL_GROUND_PAD_M, WALL_STEP_M, WALL_THICKNESS, wallBoxCorners, wallBoxDistance,
  WallIndex, wallLength, wallOwnsGround, wallSurface, wallThickness,
} from './walls';
export { isMarshHazard } from './holemap';
