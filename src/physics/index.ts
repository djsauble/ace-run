/** Public physics API. Each export lives in its owner's file; this list should not need edits. */
export { simulateThrow } from './sim';
export { computeRelease, topSpeed, defaultSetup } from './throwModel';
export { predictFlight } from './predict';
export { solvePutt } from './putt';
export { createWindField, rollWind } from './wind';
