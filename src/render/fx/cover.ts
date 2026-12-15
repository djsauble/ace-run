/**
 * Which hidden effects get a ghost. The ghost pass shows an effect through what hides it, which is
 * meant for far cover: a rise, a trunk, a wall. Ground just in front of the camera is different:
 * from a rim tee the landing spot below the edge would be painted on the turf at the golfer's feet.
 * So the ghost fades out where the sight line passes under the ground near the camera. Only the
 * hole's ground is tested, on the CPU, so it is the same on every tier; trees and walls keep the
 * ghost as they always had it.
 */
import type { HeightFn } from './primitives';

/**
 * Ground nearer than this along the sight line hides an effect outright: no ghost. From the Copper
 * Mesa rim tees the lip that hides the landing lies 10 to 21 m from the camera, and a ghost faded
 * only partly there still read as a marker on the plateau.
 */
export const NEAR_COVER_M = 25;
/**
 * Ground this far or farther keeps the full ghost; in between it fades, so nothing pops. The far
 * rises and knolls a ghost is for (Cedar Hollow, Stag Moor) lie 60 m out and more.
 */
export const FAR_COVER_M = 50;
/**
 * How far under the ground the sight line must pass, as an angle seen from the camera (radians),
 * before that ground hides the ghost fully. A crest that only grazes the line fades it in, so the
 * ghost does not pop as a near crest starts to cut the line.
 */
export const COVER_ANGLE = 0.004;
/** Sight-line samples: every STEP_M meters, then wider apart with distance (a share of it). */
const STEP_M = 0.5;
const STEP_SHARE = 0.06;
/** Ground within this of the point is its own footing, not cover. */
const FOOTING_M = 0.5;

/**
 * Ghost strength (0..1) for a point seen from a camera: 0 when the sight line passes under the
 * ground within NEAR_COVER_M of the camera, 1 when it does not within FAR_COVER_M. Continuous in the
 * camera and the point, so a sweeping aim never makes it jump.
 */
export function ghostStrength(height: HeightFn, cx: number, cy: number, cz: number, px: number, py: number, pz: number): number {
  const dx = px - cx, dy = py - cy, dz = pz - cz;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const end = Math.min(FAR_COVER_M, d - FOOTING_M);
  if (!(end > 0)) return 1;
  const ux = dx / d, uy = dy / d, uz = dz / d;
  let hidden = 0;
  // The samples sit at fixed distances from the camera, whatever the point, so the result moves
  // smoothly with it.
  for (let s = STEP_M, step = STEP_M; s <= end + 1e-9; s += step) {
    step = Math.max(STEP_M, s * STEP_SHARE);
    const under = height(cx + ux * s, cz + uz * s) - (cy + uy * s);
    if (!(under > 0)) continue;
    // The last sample before the footing comes in gradually as the point moves away.
    // Out in the fade band a crest must cut deeper before it counts in full, so a landing swept
    // along a ridge that the sight line grazes does not fade in a frame or two.
    const fade = coverFade(s);
    const h = Math.min(1, under / (s * COVER_ANGLE * (1 + 4 * fade))) * (1 - fade) * Math.min(1, (end - s) / step);
    if (h > hidden) {
      hidden = h;
      if (hidden >= 1) return 0;
    }
  }
  return 1 - hidden;
}

/** How little ground `s` meters from the camera counts as cover: 0 up to NEAR_COVER_M, 1 from FAR_COVER_M. */
export function coverFade(s: number): number {
  const x = Math.min(1, Math.max(0, (s - NEAR_COVER_M) / (FAR_COVER_M - NEAR_COVER_M)));
  return x * x * (3 - 2 * x);
}
