/** Frustration: misses, penalties, and bad holes. Personality shows here as much as in a make. */
import { at, B, clip, DOWN, FR, k, L, LOOSE, mv, ON_HIP, R, type ClipDef } from './reactions-keys';

export const FRUSTRATION: Record<string, ClipDef> = {
  /**
   * A slow head shake with a hand on the hip and the weight sunk into one leg. The other hand flicks
   * out first (ugh), the shoulders turn against the head as it shakes, and a sigh lifts and drops them.
   */
  headShake: clip([
    at(0),
    at(0.2, {
      pelvis: [0.012, -0.015, 0], chest: [0, 3, 0], look: [-6, 8, 0],
      ...R(mv(ON_HIP, 0.04, -0.06, -0.04, { g: 'relax' })),
      ...L({ p: [0.3, 1.02, -0.12], a: [0.3, -0.6, -0.7], n: [-0.5, 0.6, 0], e: [0.5, 0, 1], g: 'open', c: [2, 0] }),
    }),
    at(0.4, { pelvis: [0.025, -0.025, 0], hips: [-3, 2, 3], chest: [3, 7, 0], look: [-14, 16, 0], ...R(ON_HIP), ...L(mv(LOOSE, 0, -0.01, 0.02)) }),
    k(0.74, { pelvis: [0.027, -0.027, 0], chest: [-4, 8, 0], look: [13, 18, -2] }),
    k(1.08, { pelvis: [0.028, -0.028, 0], chest: [4, 9, 0], look: [-11, 20, 1] }),
    k(1.4, { chest: [-3, 9, 0], look: [8, 21, -1] }),
    k(1.66, { pelvis: [0.025, -0.024, 0], chest: [0, 7, 0], look: [-2, 17, 0], rc: [3, 0], lc: [3, 0] }),
    at(1.95, { pelvis: [0.015, -0.022, 0], hips: [-2, 1, 2], chest: [0, 5, 0], look: [0, 11, 0], rc: [-3, 0], lc: [-3, 0], ...R(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })), ...L(mv(LOOSE, 0, -0.01, 0.01)) }),
    at(2.35),
  ], [
    { side: 'R', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.2, 0], [0.38, 1], [1.72, 1], [1.95, 0]] },
  ]),

  /**
   * Why: palms up at the chest, elbows bent and the hands at odd heights, the head thrown back at the
   * sky, two little pleading bounces, then everything drops and the hands slap the thighs.
   */
  lookSky: clip([
    at(0),
    at(0.22, { pelvis: [0, -0.01, 0.01], chest: [0, 3, 0], look: [0, 6, 0], ...B({ p: [0.3, 1.0, -0.14], a: [0.35, -0.2, -0.9], n: [0, 1, 0.2], e: [1, 0, 0.5], g: 'open', c: [0, 0] }) }),
    at(0.5, {
      pelvis: [0.008, -0.005, 0.015], hips: [-2, -3, 1], chest: [3, -10, 0], look: [-4, -38, -5],
      ...R({ p: [0.34, 1.32, -0.3], a: [0.4, 0.3, -0.85], n: [0, 1, 0.15], e: [1, -0.5, 0.5], g: 'open', c: [10, 2] }),
      ...L({ p: [0.3, 1.06, -0.18], a: [0.45, 0.05, -0.9], n: [0, 1, 0.1], e: [1, -0.2, 0.6], g: 'open', c: [4, 0] }),
    }),
    k(0.68, { look: [3, -40, 4], ...R({ p: [0.34, 1.37, -0.3], a: [0.4, 0.3, -0.85], n: [0, 1, 0.15], e: [1, -0.5, 0.5], g: 'open', c: [11, 2] }), ...L({ p: [0.3, 1.09, -0.18], a: [0.45, 0.05, -0.9], n: [0, 1, 0.1], e: [1, -0.2, 0.6], g: 'open', c: [5, 0] }) }),
    k(0.86, { look: [-3, -37, -3], ...R({ p: [0.34, 1.3, -0.3], a: [0.4, 0.3, -0.85], n: [0, 1, 0.15], e: [1, -0.5, 0.5], g: 'open', c: [10, 2] }), ...L({ p: [0.3, 1.04, -0.18], a: [0.45, 0.05, -0.9], n: [0, 1, 0.1], e: [1, -0.2, 0.6], g: 'open', c: [4, 0] }) }),
    k(1.04, { look: [0, -39, 2], ...R({ p: [0.34, 1.35, -0.3], a: [0.4, 0.3, -0.85], n: [0, 1, 0.15], e: [1, -0.5, 0.5], g: 'open', c: [11, 2] }), ...L({ p: [0.3, 1.07, -0.18], a: [0.45, 0.05, -0.9], n: [0, 1, 0.1], e: [1, -0.2, 0.6], g: 'open', c: [5, 0] }) }),
    at(1.3, { pelvis: [0, -0.04, 0.01], hips: [0, 4, 0], chest: [0, 10, 0], look: [0, 28, 0], ...B({ p: [0.25, 0.9, -0.02], a: [0.08, -1, -0.05], n: [-1, 0, 0.2], e: [0.3, 0, 1], g: 'relax', c: [-6, 2] }) }),
    k(1.62, { pelvis: [0, -0.035, 0.01], chest: [0, 7, 0], look: [-4, 20, 0], rc: [2, 2], lc: [2, 2] }),
    at(1.9, { pelvis: [0, -0.02, 0], chest: [0, 4, 0], look: [0, 10, 0], ...B(mv(DOWN, 0, 0, -0.01, { c: [-2, 0] })) }),
    at(2.25),
  ]),

  /**
   * What was that: the hand winds back, then is flung out at the basket palm up with the elbow soft,
   * the chin jutting after it; two come-on bounces; then it slaps down on the thigh and the head drops
   * and shakes. The other hand sits on the hip throughout.
   */
  throwHand: clip([
    at(0),
    at(0.16, { pelvis: [0, -0.008, 0.012], chest: [-4, -3, 0], look: [0, 4, 0], ...R({ p: [0.27, 1.0, 0.1], a: [0.2, -0.8, 0.5], n: [-1, 0, 0], e: [0.3, 0.3, 1], g: 'relax', c: [0, -4] }), ...L(mv(ON_HIP, 0.03, -0.05, -0.03)) }),
    at(0.34, {
      pelvis: [-0.01, -0.03, -0.03], hips: [4, 4, 0], chest: [8, 9, 0], look: [2, -2, -4],
      ...R({ p: [0.37, 1.16, -0.32], a: [0.4, 0.2, -0.9], n: [0.05, 1, 0.1], e: [0.7, -1, 0.3], g: 'open', c: [2, 8] }),
      ...L(ON_HIP),
    }),
    k(0.48, { look: [2, -4, -6], ...R({ p: [0.38, 1.21, -0.33], a: [0.4, 0.25, -0.9], n: [0.05, 1, 0.1], e: [0.7, -1, 0.3], g: 'open', c: [3, 8] }) }),
    k(0.62, { look: [2, -1, -3], ...R({ p: [0.37, 1.13, -0.31], a: [0.4, 0.2, -0.9], n: [0.05, 1, 0.1], e: [0.7, -1, 0.3], g: 'open', c: [2, 8] }) }),
    k(0.76, { look: [2, -4, -6], ...R({ p: [0.38, 1.19, -0.32], a: [0.4, 0.25, -0.9], n: [0.05, 1, 0.1], e: [0.7, -1, 0.3], g: 'open', c: [3, 8] }) }),
    at(0.98, { pelvis: [0, -0.04, 0], hips: [2, 3, 0], chest: [2, 8, 0], look: [-2, 18, 0], ...R({ p: [0.25, 0.88, -0.03], a: [0.05, -1, -0.1], n: [-1, 0, 0.2], e: [0.4, 0, 1], g: 'open', c: [-4, 0] }), ...L(ON_HIP) }),
    k(1.2, { look: [6, 20, 0] }),
    k(1.38, { look: [-5, 18, 0] }),
    at(1.55, { pelvis: [0, -0.025, 0], chest: [0, 6, 0], look: [-2, 12, 0], ...R(mv(DOWN, 0, 0.01, -0.01)), ...L(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })) }),
    at(1.9),
  ], [
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.1, 0], [0.3, 1], [1.35, 1], [1.55, 0]] },
  ]),

  /** Kicks at the grass: weight onto the left foot, the right swings back and through, then hands to hips. */
  kickGrass: clip([
    at(0),
    at(0.22, { pelvis: [-0.06, -0.03, 0], hips: [0, 3, -4], chest: [0, 4, 2], look: [0, 22, 0], fr: [FR[0], FR[1], FR[2], 12, 0], ...L(mv(LOOSE, 0, 0.03, -0.04)) }),
    at(0.42, {
      pelvis: [-0.075, -0.035, 0.0], hips: [2, 6, -6], chest: [0, 6, 2], look: [0, 26, 0],
      fr: [0.15, 0.03, -10, 38, 0.1],
      ...R({ p: [0.26, 1.0, 0.1], a: [0.1, -0.8, 0.5], n: [-1, 0, 0.1], e: [0.3, 0.3, 1], g: 'fist' }),
      ...L({ p: [0.26, 1.08, -0.16], a: [0.0, -0.4, -0.9], n: [-1, 0, 0], e: [0.4, -0.4, 1], g: 'fist' }),
    }),
    at(0.58, {
      pelvis: [-0.07, -0.03, -0.01], hips: [-4, 0, -5], chest: [-2, -4, 2], look: [0, 30, 0],
      fr: [0.16, -0.36, -4, 8, 0.07],
      ...R({ p: [0.25, 1.02, -0.1], a: [0.05, -0.6, -0.8], n: [-1, 0, 0], e: [0.4, -0.2, 1], g: 'fist' }),
      ...L({ p: [0.29, 1.02, 0.1], a: [0.1, -0.8, 0.5], n: [-1, 0, 0.1], e: [0.3, 0.3, 1], g: 'fist' }),
    }),
    at(0.78, { pelvis: [-0.05, -0.03, 0], hips: [-2, 2, -4], chest: [0, 4, 1], look: [-2, 26, 0], fr: [0.15, -0.2, -6, 12, 0.035], ...B(mv(LOOSE, 0, 0.02, 0.0, { g: { fist: 0.5, relax: 0.5 } })) }),
    at(0.95, { pelvis: [-0.02, -0.025, 0], hips: [0, 2, -1], chest: [0, 5, 0], look: [-4, 24, 0], fr: FR, ...B(mv(LOOSE, 0, 0.01, 0.0)) }),
    at(1.25, { pelvis: [0, -0.03, 0], hips: [0, 2, 0], chest: [0, 6, 0], look: [-8, 22, 0], ...B(ON_HIP) }),
    k(1.6, { chest: [0, 7, 0], look: [6, 24, 0] }),
    at(1.85, { pelvis: [0, -0.02, 0], chest: [0, 4, 0], look: [0, 12, 0], ...B(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })) }),
    at(2.2),
  ], [
    { side: 'R', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.0, 0], [1.2, 1], [1.65, 1], [1.85, 0]] },
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.0, 0], [1.22, 1], [1.62, 1], [1.85, 0]] },
  ]),

  /** Hands on the head: both hands up onto the hat or hair, elbows wide, a look up, then a slow drop forward. */
  handsOnHead: clip([
    at(0),
    at(0.2, { pelvis: [0, -0.02, 0.01], chest: [0, 4, 0], look: [0, 10, 0], ...B({ p: [0.28, 1.32, -0.2], a: [-0.1, 0.8, -0.5], n: [-0.9, 0, -0.3], e: [0.9, -0.7, 0.4], g: 'open', c: [4, 2] }) }),
    at(0.5, {
      pelvis: [0, -0.01, 0.02], hips: [0, -2, 0], chest: [0, -4, 0], look: [0, -16, 0],
      ...B({ p: [0.16, 1.88, 0.0], a: [-1, 0.25, 0.05], n: [0, -1, 0], e: [1, 0, 0.1], g: { open: 0.5, cup: 0.5 }, c: [16, -6] }),
    }),
    k(1.0, { pelvis: [0.01, -0.02, 0.02], hips: [-2, -2, 1], chest: [2, -5, 1], look: [6, -20, 4] }),
    k(1.5, { pelvis: [0, -0.03, 0.02], hips: [1, 2, 0], chest: [0, 6, 0], look: [-4, 14, -2] }),
    at(1.82, { pelvis: [0, -0.03, 0.01], chest: [0, 8, 0], look: [0, 24, 0], ...B({ p: [0.24, 1.5, -0.3], a: [-0.2, 0.3, -0.95], n: [-0.6, -0.7, 0], e: [0.8, -0.8, 0.4], g: 'open', c: [6, 4] }) }),
    at(2.1, { pelvis: [0, -0.025, 0.01], chest: [0, 6, 0], look: [0, 18, 0], ...B(mv(LOOSE, 0.0, 0.04, -0.04)) }),
    at(2.5),
  ], [
    { side: 'R', anchor: 'crown', on: [0.42, 0.16, 0], off: [0.045, -0.012, 0.02], w: [[0.32, 0], [0.5, 1], [1.55, 1], [1.78, 0]] },
    { side: 'L', anchor: 'crown', on: [0.42, 0.16, 0], off: [0.04, -0.01, 0.045], w: [[0.32, 0], [0.52, 1], [1.5, 1], [1.74, 0]] },
  ]),

  /** Slumps forward with hands above the knees, head hanging, breathes out, and stands back up. */
  slumpKnees: clip([
    at(0),
    at(0.3, { pelvis: [0, -0.05, 0.03], hips: [0, 10, 0], chest: [0, 10, 0], look: [0, 26, 0], ...B(mv(LOOSE, 0.0, -0.04, -0.06)) }),
    at(0.7, {
      pelvis: [0, -0.12, 0.1], hips: [0, 34, 0], chest: [0, 22, 0], look: [0, 78, 0],
      fr: [0.13, -0.12, -14, 0, 0], fl: [-0.13, -0.12, 14, 0, 0],
      ...B({ p: [0.16, 0.7, -0.2], a: [-0.3, -0.6, -0.7], n: [0, -0.5, 0.8], e: [1, 0.2, 0.3], g: 'cup', c: [-2, 10] }),
    }),
    k(1.15, { pelvis: [0, -0.13, 0.1], hips: [0, 35, 0], chest: [0, 26, 0], look: [-4, 84, 0], rc: [-4, 10], lc: [-4, 10] }),
    k(1.6, { pelvis: [0, -0.12, 0.1], hips: [0, 34, 0], chest: [0, 20, 0], look: [3, 76, 0], rc: [-2, 10], lc: [-2, 10] }),
    at(2.05, { pelvis: [0, -0.06, 0.03], hips: [0, 12, 0], chest: [0, 8, 0], look: [0, 22, 0], fr: [0.13, -0.12, -14, 0, 0], fl: [-0.13, -0.12, 14, 0, 0], ...B(mv(LOOSE, 0.01, -0.02, -0.06)) }),
    at(2.6),
  ], [
    { side: 'R', anchor: 'knee', on: [0.45, 0.14, 0], off: [0, 0.06, 0.01], w: [[0.35, 0], [0.7, 1], [1.7, 1], [2.0, 0]] },
    { side: 'L', anchor: 'knee', on: [0.45, 0.14, 0], off: [0, 0.06, 0.01], w: [[0.35, 0], [0.72, 1], [1.68, 1], [2.0, 0]] },
  ]),

  /**
   * Hands to the hips and the head hangs: a slow shake at the ground, a breath in and out through the
   * shoulders, then the head comes up and looks off to the side. What the built-in 'dejected' means
   * to do; that one cannot drop its head (see PoseSpec.lookFix).
   */
  hangHead: clip([
    at(0),
    at(0.3, { pelvis: [0, -0.015, 0.005], chest: [0, 6, 0], look: [0, 14, 0], ...B(mv(ON_HIP, 0.03, -0.05, -0.03)) }),
    at(0.58, { pelvis: [0, -0.03, 0.015], hips: [0, 3, 0], chest: [0, 14, 0], look: [0, 42, 0], rc: [-4, 8], lc: [-4, 8], ...B(ON_HIP) }),
    k(0.98, { look: [-10, 46, 0] }),
    k(1.38, { look: [9, 46, 0], rc: [3, 8], lc: [3, 8] }),
    k(1.78, { look: [-4, 44, 0], rc: [-5, 8], lc: [-5, 8] }),
    k(2.16, { hips: [0, 2, 0], chest: [0, 6, 0], look: [-22, 10, 0], rc: [-2, 6], lc: [-2, 6] }),
    at(2.5, { pelvis: [0, -0.02, 0], chest: [0, 3, 0], look: [-8, 8, 0], ...B(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })) }),
    at(2.9),
  ], [
    { side: 'R', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.3, 0], [0.56, 1], [2.3, 1], [2.52, 0]] },
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.32, 0], [0.58, 1], [2.28, 1], [2.5, 0]] },
  ]),
};
