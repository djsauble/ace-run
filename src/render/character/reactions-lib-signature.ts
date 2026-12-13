/**
 * Signatures: one big celebration per golfer, kept for their aces and best moments. Each suits the
 * golfer: Mara measures, Dane is loud, Priya is ice, Tomás is flash, June is a show, Bo keeps it
 * modest, Ingrid is grace, Kofi boxes southpaw, and the four friends move as their clothes suggest.
 */
import type { Key } from './motion';
import { jogKeys } from './reactions-lib-cheer';
import { at, AT_BRIM, BRIM_PINCH, OFF_BRIM, TO_BELLY, TO_BRIM, B, clip, FL, FR, k, L, LOOSE, mv, ON_BELLY, ON_HIP, PUMP_UP, PUMPED, R, spinLeft, turnUpper, type Arm, type ClipDef } from './reactions-keys';

/* Kofi's boxing, written orthodox (left lead); he is left-handed, so he gets it mirrored: southpaw. */
const STANCE: Partial<Key> = {
  pelvis: [0.01, -0.07, 0.04], hips: [-28, 3, 0], chest: [-6, 6, 0], look: [0, 8, 0],
  fr: [0.16, 0.0, -30, 10, 0], fl: [-0.1, -0.3, 6, 4, 0],
};
const GUARD_R: Arm = { p: [0.1, 1.5, -0.2], a: [-0.1, 0.6, -0.8], n: [-1, 0, 0.1], e: [0.4, -1, 0.5], g: 'fist', c: [4, 6] };
const GUARD_L: Arm = { p: [0.08, 1.48, -0.36], a: [-0.05, 0.5, -0.85], n: [-1, 0, 0.1], e: [0.3, -1, 0.5], g: 'fist', c: [4, 8] };
const guard = (t: number, bob: number, extra: Partial<Key> = {}): Key => at(t, { ...STANCE, pelvis: [0.01, -0.07 + bob, 0.04], ...R(GUARD_R), ...L(GUARD_L), ...extra });

/* Caleb's shimmy: elbows bent out at the sides, shoulders alternating hard, sinking and rising. */
const SHIM: Arm = { p: [0.28, 1.14, -0.22], a: [-0.3, 0.35, -0.9], n: [-1, 0, 0], e: [0.8, -0.6, 0.6], g: { fist: 0.5, relax: 0.5 }, c: [4, 0] };
function shimmyBeat(t: number, side: 1 | -1, down: number): Key {
  return at(t, {
    pelvis: [0.015 * side, -0.05 - down, 0.005], hips: [-4 * side, 3, 3 * side], chest: [14 * side, -2 + down * 40, -3 * side], look: [-3 * side, 2, 7],
    ...R(mv(SHIM, 0, -down * 0.7, -0.07 * side, { c: [5, 16 * side] })),
    ...L(mv(SHIM, 0, -down * 0.7, 0.07 * side, { c: [5, -16 * side] })),
  });
}

/**
 * Mara's flat hands: two blades, palms facing, gathered at her sternum and then chopped out along
 * the line to the basket at chest height, dead straight down the middle. Two hands read from the
 * front; one hand pointing at the basket foreshortens to a hand on the heart from the reaction camera.
 */
const BLADE_IN: Arm = { p: [0.08, 1.28, -0.23], a: [-0.05, 0.55, -0.85], n: [-1, 0, 0.1], e: [0.7, -1, 0.3], g: { open: 0.8, cup: 0.2 }, c: [2, 6] };
const BLADE_OUT: Arm = { p: [0.075, 1.22, -0.47], a: [0.0, 0.0, -1], n: [-1, 0, 0.02], e: [0.6, -1, 0.2], g: { open: 0.85, cup: 0.15 }, c: [4, 12] };

/* Bo's palms-down pat of the air: easy, easy. */
const PAT: Arm = { p: [0.24, 1.13, -0.3], a: [-0.15, -0.1, -1], n: [0.05, -1, 0.05], e: [0.9, -0.3, 0.4], g: 'open', c: [0, 4] };

export const SIGNATURE: Record<string, ClipDef> = {
  /**
   * Mara, The Surveyor: hands gathered at her chest, she chops two flat hands out along the line,
   * dead straight down the middle, head tilted to sight down them; a measured nod with a second,
   * shorter chop; then her left hand goes to her hip and she pulls one crisp fist down, knees giving.
   */
  sightLine: clip([
    at(0),
    at(0.3, { pelvis: [0.005, -0.02, 0.02], chest: [0, -2, 0], look: [0, 2, 0], ...B(BLADE_IN) }),
    at(0.6, { pelvis: [-0.005, -0.045, -0.035], hips: [1, 6, 0], chest: [1, 8, 0], look: [-1, 13, 4], fl: [FL[0], FL[1], FL[2], 6, 0], ...B(BLADE_OUT) }),
    k(0.74, { pelvis: [-0.005, -0.042, -0.032], ...B(mv(BLADE_OUT, 0, 0.008, 0.015)) }),
    k(0.94, { pelvis: [0, -0.035, -0.015], chest: [1, 7, 0], look: [-1, 20, 3], ...B(mv(BLADE_OUT, 0.005, 0.03, 0.12)) }),
    k(1.12, { pelvis: [-0.005, -0.045, -0.035], chest: [1, 8, 0], look: [-1, 10, 4], ...B(mv(BLADE_OUT, 0, 0, -0.01)) }),
    k(1.32, { look: [-2, 12, 3] }),
    at(1.56, { pelvis: [0, -0.025, -0.01], hips: [2, 2, 0], chest: [3, 3, 0], look: [-2, 6, 0], fl: FL, ...R(mv(BLADE_IN, 0.04, 0.02, -0.03, { g: 'fist' })), ...L(mv(ON_HIP, 0.03, -0.05, -0.03)) }),
    at(1.82, { pelvis: [0, -0.065, 0.01], hips: [2, 6, 0], chest: [-4, 12, 0], look: [-3, 17, 0], ...R(PUMPED), ...L(ON_HIP) }),
    k(2.05, { pelvis: [0, -0.06, 0.01], chest: [-3, 10, 0], look: [-3, 13, 0], ...R(mv(PUMPED, 0, 0.01, 0.005)) }),
    at(2.4, { pelvis: [0, -0.02, 0], chest: [0, 3, 0], look: [0, 5, 0], ...R(mv(LOOSE, 0, 0.04, 0, { g: { fist: 0.4, relax: 0.6 } })), ...L(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })) }),
    at(2.85),
  ], [
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.45, 0], [1.72, 1], [2.2, 1], [2.42, 0]] },
  ]),

  /** Dane, Cannon: a wide stance, a double flex, a roar at the sky, and a pounding chest. */
  cannonRoar: clip([
    at(0),
    at(0.14, { pelvis: [-0.03, -0.03, 0], fr: [0.18, -0.11, -12, 10, 0.06] }),
    at(0.28, { pelvis: [0.0, -0.06, 0], fr: [0.25, -0.1, -18, 0, 0], fl: [-0.17, -0.11, 12, 8, 0.05] }),
    at(0.42, {
      pelvis: [0, -0.1, 0.01], fr: [0.25, -0.1, -18, 0, 0], fl: [-0.24, -0.1, 18, 0, 0], chest: [0, 4, 0], look: [0, 6, 0],
      ...B({ p: [0.36, 1.3, -0.22], a: [-0.3, 0.8, -0.4], n: [-0.9, 0, -0.3], e: [1, -0.7, 0.3], g: 'fist', c: [4, 0] }),
    }),
    at(0.62, {
      pelvis: [0, -0.11, 0.01], fr: [0.25, -0.1, -18, 0, 0], fl: [-0.24, -0.1, 18, 0, 0], hips: [0, -3, 0], chest: [0, -10, 0], look: [0, -30, 0],
      ...B({ p: [0.45, 1.66, -0.04], a: [-0.5, 0.85, 0.05], n: [-0.9, -0.2, -0.3], e: [1, -0.15, 0.15], g: 'fist', c: [10, -4] }),
    }),
    k(0.88, { pelvis: [0, -0.115, 0.01], chest: [0, -12, 0], look: [2, -36, 2], ...R({ p: [0.46, 1.64, -0.05], a: [-0.55, 0.85, 0.05], n: [-0.9, -0.2, -0.3], e: [1, -0.15, 0.15], g: 'fist', c: [11, -4] }), ...L({ p: [0.45, 1.67, -0.03], a: [-0.55, 0.85, 0.05], n: [-0.9, -0.2, -0.3], e: [1, -0.15, 0.15], g: 'fist', c: [11, -4] }) }),
    k(1.1, { pelvis: [0, -0.11, 0.01], chest: [0, -11, 0], look: [-2, -34, -2], ...R({ p: [0.45, 1.67, -0.03], a: [-0.5, 0.85, 0.05], n: [-0.9, -0.2, -0.3], e: [1, -0.15, 0.15], g: 'fist', c: [10, -4] }), ...L({ p: [0.46, 1.64, -0.05], a: [-0.5, 0.85, 0.05], n: [-0.9, -0.2, -0.3], e: [1, -0.15, 0.15], g: 'fist', c: [10, -4] }) }),
    k(1.32, { pelvis: [0, -0.1, 0.01], chest: [0, -6, 0], look: [0, -18, 0], ...B({ p: [0.14, 1.32, -0.24], a: [-0.6, 0.75, -0.2], n: [-0.3, 0, 1], e: [1, -0.7, 0.3], g: 'fist', c: [2, 8] }) }),
    k(1.95, { chest: [0, -8, 0], look: [0, -24, 0] }),
    k(2.2, { pelvis: [-0.03, -0.06, 0], chest: [0, 2, 0], look: [0, 4, 0], ...B(mv(LOOSE, 0.04, 0.04, -0.02, { g: { fist: 0.5, relax: 0.5 } })) }),
    k(2.36, { pelvis: [0.02, -0.04, 0], fl: [-0.18, -0.11, 12, 8, 0.05] }),
    k(2.5, { pelvis: [0.02, -0.035, 0], fl: FL }),
    k(2.64, { pelvis: [-0.02, -0.03, 0], fr: [0.18, -0.11, -12, 10, 0.06] }),
    at(2.78, { pelvis: [0, -0.02, 0], ...B(mv(LOOSE, 0.02, 0.02, -0.01)) }),
    at(3.1),
  ], [
    // Fists pound the chest in turn: right, left, right, left.
    { side: 'R', anchor: 'heart', on: [0.5, 0.22, 0], offK: [[1.4, [0, 0, -0.08]], [1.48, [0, 0, 0]], [1.58, [0, 0, -0.08]], [1.72, [0, 0, 0]], [1.82, [0, 0, -0.08]]], w: [[1.3, 0], [1.42, 1], [1.9, 1], [2.08, 0]] },
    { side: 'L', anchor: 'heart', on: [0.5, 0.22, 0], offK: [[1.48, [0, 0, -0.08]], [1.6, [0, 0, 0]], [1.7, [0, 0, -0.08]], [1.84, [0, 0, 0]], [1.94, [0, 0, -0.08]]], w: [[1.32, 0], [1.46, 1], [1.95, 1], [2.1, 0]] },
  ]),

  /** Priya, Deadbolt: turns a key at chest height, turns away, and points back at the basket without looking. */
  deadbolt: clip([
    at(0),
    at(0.3, { chest: [2, 3, 0], look: [-2, 12, 0], ...R({ p: [0.12, 1.3, -0.33], a: [-0.1, 0.1, -1], n: [-1, 0, 0], e: [0.6, -1, 0.4], g: { fist: 0.6, cup: 0.4 }, c: [2, 6] }) }),
    k(0.5, { ...R({ p: [0.11, 1.31, -0.37], a: [-0.1, 0.1, -1], n: [-1, 0, 0], e: [0.6, -1, 0.4], g: { fist: 0.6, cup: 0.4 }, c: [2, 8] }) }),
    k(0.72, { look: [-2, 13, 4], ...R({ p: [0.11, 1.31, -0.37], a: [-0.1, 0.1, -1], n: [-0.1, 1, 0], e: [0.8, -1, 0.2], g: { fist: 0.6, cup: 0.4 }, c: [2, 8] }) }),
    k(0.95, { chest: [2, 4, 0], look: [-2, 16, 5], ...R({ p: [0.11, 1.3, -0.36], a: [-0.1, 0.1, -1], n: [-0.1, 1, 0], e: [0.8, -1, 0.2], g: { fist: 0.6, cup: 0.4 }, c: [2, 8] }) }),
    at(1.2, { pelvis: [0.0, -0.02, 0], hips: [18, 0, 0], chest: [6, 1, 0], look: [40, 4, 0], fr: [FR[0], FR[1], FR[2] + 18, 10, 0], fl: [FL[0], FL[1], FL[2] + 18, 0, 0], ...R(mv(LOOSE, 0.0, 0.02, -0.04)) }),
    at(1.45, {
      pelvis: [0.0, -0.025, 0.01], hips: [30, 0, 0], chest: [10, 0, 0], look: [56, 4, 0], fr: [FR[0], FR[1], FR[2] + 30, 14, 0], fl: [FL[0], FL[1], FL[2] + 30, 0, 0],
      ...R({ p: [0.24, 1.4, -0.52], a: [0.05, 0.08, -1], n: [-1, 0, 0.1], e: [0.6, -1, 0.3], g: 'point', c: [4, 8] }),
    }),
    k(1.85, { chest: [10, 1, 0], look: [58, 6, 0], ...R({ p: [0.25, 1.39, -0.51], a: [0.05, 0.08, -1], n: [-1, 0, 0.1], e: [0.6, -1, 0.3], g: 'point', c: [4, 8] }) }),
    at(2.15, { pelvis: [0.0, -0.02, 0.01], hips: [26, 0, 0], chest: [8, 2, 0], look: [50, 6, 0], fr: [FR[0], FR[1], FR[2] + 26, 10, 0], fl: [FL[0], FL[1], FL[2] + 26, 0, 0], ...R(mv(LOOSE, 0.04, 0.04, -0.12)) }),
    at(2.6, { pelvis: [0, -0.015, 0], hips: [6, 0, 0], chest: [2, 1, 0], look: [10, 4, 0], fr: [FR[0], FR[1], FR[2] + 6, 0, 0], fl: [FL[0], FL[1], FL[2] + 6, 0, 0] }),
    at(3.0),
  ]),

  /** Tomás, Sidewinder: finger guns at the chains, twice, blows off the smoke, holsters, a swivel of the hips. */
  fingerGuns: clip([
    at(0),
    at(0.2, { pelvis: [0, -0.06, 0.01], hips: [0, 4, 0], chest: [0, 4, 0], look: [0, 6, 0], ...B({ p: [0.26, 1.02, -0.06], a: [0, -0.6, -0.8], n: [-1, 0, 0], e: [0.4, -0.2, 1], g: 'point', c: [0, 2] }) }),
    at(0.38, { pelvis: [0, -0.06, 0], hips: [0, -2, 0], chest: [0, -4, 0], look: [0, 3, 0], ...B({ p: [0.27, 1.4, -0.46], a: [-0.05, 0.12, -1], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [4, 10] }) }),
    k(0.48, { pelvis: [0, -0.055, 0.01], chest: [0, -6, 0], look: [0, 1, 0], ...R({ p: [0.27, 1.47, -0.42], a: [-0.05, 0.6, -0.8], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [5, 8] }) }),
    k(0.62, { pelvis: [0, -0.06, 0], chest: [0, -4, 0], look: [0, 3, 0], ...R({ p: [0.27, 1.4, -0.46], a: [-0.05, 0.12, -1], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [4, 10] }), ...L({ p: [0.27, 1.47, -0.42], a: [-0.05, 0.6, -0.8], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [5, 8] }) }),
    k(0.76, { pelvis: [0, -0.055, 0], ...L({ p: [0.27, 1.4, -0.45], a: [-0.05, 0.12, -1], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [4, 10] }) }),
    at(1.0, { pelvis: [0, -0.03, 0], chest: [0, 2, 0], look: [0, 10, 0], ...R({ p: [0.08, 1.42, -0.27], a: [-0.15, 1, -0.2], n: [-1, 0, 0], e: [0.7, -1, 0.3], g: 'point', c: [6, 8] }), ...L(mv(ON_HIP, 0, 0, 0, { g: 'point' })) }),
    k(1.2, { chest: [0, 3, 0], look: [0, 12, 0] }),
    k(1.36, { ...R({ p: [0.3, 1.24, -0.2], a: [0.05, -0.2, -1], n: [-1, 0, 0], e: [0.8, -0.5, 0.6], g: 'point', c: [2, 4] }) }),
    at(1.5, { pelvis: [0.02, -0.035, 0], hips: [-6, 1, 2], chest: [6, -4, -2], look: [6, 0, -4], ...B(mv(ON_HIP, 0, 0, 0, { g: 'point' })) }),
    k(1.72, { pelvis: [-0.015, -0.035, 0], hips: [5, 1, -2], chest: [-4, -5, 2], look: [-4, -2, 4] }),
    at(1.95, { pelvis: [0, -0.02, 0], chest: [0, 1, 0], look: [0, 4, 0], ...B(mv(ON_HIP, 0.03, -0.07, -0.02, { g: 'relax' })) }),
    at(2.3),
  ], [
    { side: 'R', anchor: 'mouth', on: [0.95, 0.0, 0.06], off: [0.0, 0.01, -0.08], w: [[0.82, 0], [0.98, 1], [1.2, 1], [1.32, 0]] },
    { side: 'R', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.38, 0], [1.5, 1], [1.78, 1], [1.95, 0]] },
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.8, 0], [0.98, 1], [1.78, 1], [1.95, 0]] },
  ]),

  /** June, Houdini: cupped hands, a shake, a burst open on her toes, then a deep stage bow. */
  vanish: clip([
    at(0),
    at(0.3, { pelvis: [0, -0.04, 0.01], chest: [0, 6, 0], look: [0, 18, 0], ...B({ p: [0.05, 1.3, -0.28], a: [-0.3, 0.6, -0.75], n: [-0.95, 0, 0.2], e: [0.8, -1, 0.4], g: 'cup', c: [4, 6] }) }),
    k(0.48, { pelvis: [0, -0.045, 0.01], chest: [1, 6, 0], look: [2, 19, 0], ...R({ p: [0.065, 1.31, -0.28], a: [-0.3, 0.6, -0.75], n: [-0.95, 0, 0.2], e: [0.8, -1, 0.4], g: 'cup', c: [4, 6] }), ...L({ p: [0.035, 1.31, -0.28], a: [-0.3, 0.6, -0.75], n: [-0.95, 0, 0.2], e: [0.8, -1, 0.4], g: 'cup', c: [4, 6] }) }),
    k(0.6, { pelvis: [0, -0.05, 0.01], chest: [-1, 6, 0], look: [-2, 19, 0], ...R({ p: [0.035, 1.3, -0.28], a: [-0.3, 0.6, -0.75], n: [-0.95, 0, 0.2], e: [0.8, -1, 0.4], g: 'cup', c: [4, 6] }), ...L({ p: [0.065, 1.3, -0.28], a: [-0.3, 0.6, -0.75], n: [-0.95, 0, 0.2], e: [0.8, -1, 0.4], g: 'cup', c: [4, 6] }) }),
    at(0.8, {
      pelvis: [0, 0.0, 0], hips: [0, -2, 0], chest: [0, -10, 0], look: [0, -10, 0], fr: [FR[0], FR[1], FR[2], 18, 0], fl: [FL[0], FL[1], FL[2], 18, 0],
      ...B({ p: [0.58, 1.65, -0.14], a: [0.55, 0.75, -0.25], n: [0.15, 0.15, -1], e: [0.6, -1, 0.3], g: 'open', c: [10, 0] }),
    }),
    k(1.15, { pelvis: [0, -0.005, 0], chest: [0, -9, 0], look: [3, -9, 3], fr: [FR[0], FR[1], FR[2], 16, 0], fl: [FL[0], FL[1], FL[2], 16, 0], ...R({ p: [0.59, 1.67, -0.15], a: [0.55, 0.75, -0.25], n: [0.15, 0.15, -1], e: [0.6, -1, 0.3], g: 'open', c: [10, 0] }), ...L({ p: [0.57, 1.63, -0.13], a: [0.55, 0.75, -0.25], n: [0.15, 0.15, -1], e: [0.6, -1, 0.3], g: 'open', c: [10, 0] }) }),
    at(1.34, { pelvis: [-0.01, -0.02, 0], fr: [0.14, -0.04, -9, 12, 0.04], ...R(TO_BELLY), ...L({ p: [0.42, 1.25, -0.14], a: [0.6, 0.1, -0.7], n: [0, 0.3, -1], e: [0.5, -0.5, 1], g: 'open', c: [4, 0] }) }),
    at(1.5, { fr: [0.15, 0.06, -12, 22, 0], pelvis: [-0.02, -0.03, 0.03], hips: [0, 8, 0], chest: [0, 4, 0], look: [0, 12, 0], ...R(ON_BELLY), ...L({ p: [0.45, 1.05, -0.1], a: [0.7, -0.5, -0.4], n: [0, 0.2, -1], e: [0.4, -0.2, 1], g: 'open', c: [2, 0] }) }),
    k(1.95, { pelvis: [-0.02, -0.03, 0.1], hips: [0, 36, 0], chest: [0, 26, 0], look: [0, 86, 0], ...R({ p: [0.06, 0.98, -0.28], a: [-1, -0.1, -0.2], n: [0, 0.3, 1], e: [1, -0.6, 0.3], g: 'open', c: [0, 8] }), ...L({ p: [0.48, 0.9, 0.06], a: [0.7, -0.6, 0.2], n: [0, -0.2, -1], e: [0.2, 0.6, 1], g: 'open', c: [0, -4] }) }),
    k(2.3, { pelvis: [-0.02, -0.035, 0.1], hips: [0, 37, 0], chest: [0, 27, 0], look: [0, 86, 0], ...L({ p: [0.47, 0.92, 0.05], a: [0.7, -0.6, 0.2], n: [0, -0.2, -1], e: [0.2, 0.6, 1], g: 'open', c: [0, -4] }) }),
    k(2.65, { pelvis: [-0.02, -0.03, 0.03], hips: [0, 6, 0], chest: [0, 3, 0], look: [0, 8, 0], ...R(ON_BELLY), ...L(mv(LOOSE, 0.06, 0.03, 0)) }),
    at(2.85, { fr: [0.14, -0.04, -9, 12, 0.04], pelvis: [-0.01, -0.02, 0], ...B(mv(LOOSE, 0.0, 0.02, -0.01)) }),
    at(3.0, { pelvis: [0, -0.015, 0] }),
    at(3.3),
  ], [
    { side: 'R', anchor: 'belly', on: [0.42, 0.2, 0], w: [[1.3, 0], [1.5, 1], [2.6, 1], [2.8, 0]] },
  ]),

  /**
   * Bo, Steady: a small double take, a tip of the cap with the far hand to the gallery on the camera's
   * side and a nod, then both palms down, patting the air twice with his knees as he turns across the
   * crowd: easy, easy, it was nothing. Modest on purpose; no hand goes up.
   */
  easyNow: clip([
    at(0),
    at(0.2, { pelvis: [0, -0.008, 0.02], hips: [0, -3, 0], chest: [0, -5, 0], look: [0, -5, 0], ...B(mv(LOOSE, 0.03, 0.05, -0.04, { g: 'open' })) }),
    at(0.42, turnUpper({ pelvis: [0, -0.015, 0.01], chest: [-5, 1, 0], look: [-4, 2, 0], ...L(TO_BRIM), ...R(mv(LOOSE, 0.01, 0.02, -0.02)) }, -10)),
    at(0.58, turnUpper({ pelvis: [0, -0.018, 0.005], chest: [-6, 2, 0], look: [-6, 4, 0], ...L(AT_BRIM), ...R(mv(LOOSE, 0.01, 0.02, -0.02)) }, -14)),
    k(0.8, { pelvis: [0, -0.035, 0.008], chest: [-6, 8, 0], look: [-20, 22, 0] }),
    k(0.98, { pelvis: [0, -0.02, 0.004], chest: [-6, 3, 0], look: [-20, 5, 0] }),
    at(1.18, turnUpper({ pelvis: [0, -0.02, 0], chest: [-3, 2, 0], look: [-3, 5, 0], ...L(OFF_BRIM), ...R(mv(PAT, 0, 0.05, 0.04)) }, -7)),
    at(1.38, turnUpper({ pelvis: [0, -0.022, 0], chest: [0, 4, 0], look: [0, 8, 0], ...B(PAT) }, -4)),
    at(1.56, turnUpper({ pelvis: [-0.005, -0.05, 0.004], hips: [0, 2, 0], chest: [0, 7, 0], look: [4, 15, 0], ...B(mv(PAT, 0.01, -0.09, 0)) }, 2)),
    at(1.74, turnUpper({ pelvis: [0, -0.024, 0], chest: [0, 4, 0], look: [-3, 6, 0], ...B(mv(PAT, 0, 0.0, -0.01)) }, 6)),
    at(1.94, turnUpper({ pelvis: [0.005, -0.055, 0.004], hips: [0, 2, 0], chest: [0, 7, 0], look: [6, 15, 0], ...B(mv(PAT, 0.01, -0.1, 0)) }, 10)),
    at(2.18, turnUpper({ pelvis: [0, -0.022, 0], chest: [0, 3, 0], look: [3, 6, 0], ...B(mv(LOOSE, 0.02, 0.05, -0.05)) }, 5)),
    at(2.65),
  ], [
    { side: 'L', anchor: 'brim', ...BRIM_PINCH, w: [[0.4, 0], [0.58, 1], [1.02, 1], [1.16, 0]] },
  ]),

  /** Ingrid, The Sculptor: traces the flight across her body and up onto her toes, arms ending in an oval overhead. */
  sculpt: clip([
    at(0),
    at(0.35, {
      pelvis: [-0.02, -0.05, 0], hips: [10, 4, 0], chest: [18, 6, 0], look: [26, 18, 0],
      ...R({ p: [0.02, 1.1, -0.28], a: [-0.6, -0.3, -0.7], n: [0, -1, 0.1], e: [0.8, -0.5, 0.6], g: 'open', c: [0, 10] }),
      ...L({ p: [0.3, 0.97, 0.08], a: [0.3, -0.9, 0.4], n: [-0.6, 0, 0.8], e: [0.3, 0.4, 1], g: 'open', c: [0, -4] }),
    }),
    at(0.8, {
      pelvis: [0, -0.02, 0], hips: [0, 0, 0], chest: [0, 0, 0], look: [0, 0, 0], fr: [FR[0], FR[1], FR[2], 8, 0], fl: [FL[0], FL[1], FL[2], 8, 0],
      ...R({ p: [0.22, 1.4, -0.46], a: [0.3, 0.3, -0.9], n: [0, -1, 0.1], e: [0.8, -1, 0.3], g: 'open', c: [4, 8] }),
      ...L({ p: [0.4, 1.05, -0.06], a: [0.6, -0.6, -0.4], n: [0, -0.3, -1], e: [0.3, 0, 1], g: 'open', c: [2, 0] }),
    }),
    at(1.2, {
      pelvis: [0.01, 0.0, 0], hips: [-6, -2, 0], chest: [-12, -6, 0], look: [-22, -18, 0], fr: [FR[0], FR[1], FR[2], 18, 0], fl: [FL[0], FL[1], FL[2], 18, 0],
      ...R({ p: [0.52, 1.84, -0.18], a: [0.4, 0.85, -0.3], n: [0.3, -0.3, -0.9], e: [1, -0.6, 0.3], g: 'open', c: [10, 0] }),
      ...L({ p: [0.46, 1.12, -0.1], a: [0.7, -0.5, -0.3], n: [0, -0.2, -1], e: [0.3, -0.3, 1], g: 'open', c: [2, 0] }),
    }),
    at(1.6, {
      pelvis: [0, 0.0, 0], hips: [0, -2, 0], chest: [0, -6, 0], look: [0, -10, 0], fr: [FR[0], FR[1], FR[2], 22, 0], fl: [FL[0], FL[1], FL[2], 22, 0],
      ...B({ p: [0.16, 1.97, -0.1], a: [-0.85, 0.45, -0.1], n: [0, -0.9, 0.3], e: [1, -0.1, 0.1], g: 'open', c: [14, 0] }),
    }),
    k(2.0, { chest: [1, -6, 0], look: [2, -12, 2], ...B({ p: [0.165, 1.98, -0.1], a: [-0.85, 0.45, -0.1], n: [0, -0.9, 0.3], e: [1, -0.1, 0.1], g: 'open', c: [14, 0] }) }),
    at(2.4, { pelvis: [0, -0.02, 0], chest: [0, 2, 0], look: [0, 12, 0], fr: [FR[0], FR[1], FR[2], 10, 0], fl: [FL[0], FL[1], FL[2], 10, 0], ...B({ p: [0.4, 1.42, -0.3], a: [0.45, -0.3, -0.85], n: [0.1, -1, 0], e: [0.7, -0.7, 0.8], g: 'open', c: [6, 4] }) }),
    at(2.8, { pelvis: [0, -0.02, 0], look: [0, 10, 0], ...B(mv(LOOSE, 0.04, 0.04, -0.04, { g: 'open' })) }),
    at(3.2),
  ]),

  /** Kofi, Southpaw: into his stance, guard up, jab, jab, cross, hook, uppercut, and back out. */
  shadowBox: clip([
    at(0),
    at(0.12, { pelvis: [0.02, -0.03, 0], fl: [-0.12, -0.2, 8, 10, 0.05], ...B(mv(LOOSE, 0, 0.08, -0.06, { g: 'fist' })) }),
    at(0.24, { pelvis: [0.0, -0.05, 0.02], hips: [-16, 2, 0], fl: [-0.1, -0.3, 6, 4, 0], fr: [0.15, -0.06, -20, 10, 0.05], ...R(mv(GUARD_R, 0.06, -0.1, 0.02)), ...L(mv(GUARD_L, 0.04, -0.1, 0.04)) }),
    guard(0.36, 0),
    guard(0.48, 0.015),
    guard(0.62, 0, { hips: [-30, 3, 0], chest: [-8, 5, 0], ...L({ p: [0.02, 1.48, -0.62], a: [0, 0.15, -1], n: [0, -1, 0], e: [0.5, -1, 0.2], g: 'fist', c: [4, 14] }) }),
    guard(0.74, 0.015),
    guard(0.86, 0, { hips: [-30, 3, 0], chest: [-8, 5, 0], ...L({ p: [0.02, 1.49, -0.62], a: [0, 0.15, -1], n: [0, -1, 0], e: [0.5, -1, 0.2], g: 'fist', c: [4, 14] }) }),
    guard(0.98, 0.015),
    guard(1.14, -0.01, { hips: [-6, 3, 0], chest: [4, 5, 0], fr: [0.16, 0.0, -14, 30, 0], ...R({ p: [0.0, 1.46, -0.58], a: [0, 0.15, -1], n: [0, -1, 0], e: [0.5, -1, 0.2], g: 'fist', c: [4, 16] }) }),
    guard(1.3, 0.01),
    guard(1.48, -0.01, { hips: [-36, 3, 0], chest: [-8, 4, 0], ...L({ p: [0.05, 1.46, -0.42], a: [-0.9, 0.1, -0.4], n: [0, -1, 0], e: [1, 0.3, 0], g: 'fist', c: [6, 12] }) }),
    guard(1.64, 0.01),
    guard(1.76, -0.04, { chest: [-6, 10, 0] }),
    guard(1.9, 0.01, { hips: [-10, 0, 0], chest: [2, -2, 0], look: [0, 2, 0], fr: [0.16, 0.0, -18, 24, 0], ...R({ p: [0.06, 1.56, -0.36], a: [-0.1, 1, -0.2], n: [0, 0, 1], e: [0.3, -1, 0.3], g: 'fist', c: [6, 10] }) }),
    guard(2.08, 0),
    at(2.3, { ...STANCE, pelvis: [0.01, -0.05, 0.03], chest: [-4, 4, 0], look: [0, 16, 0], ...B(mv(LOOSE, 0, 0.06, -0.04, { g: 'fist' })) }),
    k(2.44, { pelvis: [-0.02, -0.04, 0.02], hips: [-16, 2, 0], fr: [0.15, -0.06, -20, 10, 0.05], fl: [-0.1, -0.3, 6, 4, 0] }),
    k(2.56, { pelvis: [-0.01, -0.03, 0.0], hips: [-6, 2, 0], fr: FR, fl: [-0.1, -0.3, 6, 4, 0] }),
    k(2.7, { pelvis: [0.02, -0.025, 0], hips: [0, 1, 0], chest: [0, 2, 0], look: [0, 6, 0], fl: [-0.12, -0.2, 8, 10, 0.05], ...B(mv(LOOSE, 0, 0.03, -0.02, { g: { fist: 0.4, relax: 0.6 } })) }),
    at(2.84, { pelvis: [0, -0.02, 0], ...B(mv(LOOSE, 0, 0.02, -0.01)) }),
    at(3.15),
  ]),

  /** Marcus: a double fist pump up from the knees, a shout, then a hand settles the flat cap. */
  kneePump: clip([
    at(0),
    at(0.3, { pelvis: [0, -0.2, 0.06], hips: [0, 22, 0], chest: [0, 14, 0], look: [0, 22, 0], ...B({ p: [0.2, 0.76, -0.3], a: [0.0, -0.3, -1], n: [-1, 0, 0], e: [0.6, 0.2, 1], g: 'fist', c: [0, 6] }) }),
    at(0.52, { pelvis: [0, -0.03, 0], hips: [0, 4, 0], chest: [0, -10, 0], look: [0, -22, 0], fr: [FR[0], FR[1], FR[2], 10, 0], fl: [FL[0], FL[1], FL[2], 10, 0], ...B(PUMP_UP) }),
    at(0.72, { pelvis: [0, -0.11, 0.03], hips: [0, 12, 0], chest: [0, 12, 0], look: [0, 12, 0], ...B(mv(PUMPED, 0.01, -0.04, 0)) }),
    at(0.92, { pelvis: [0, -0.02, 0], hips: [0, 2, 0], chest: [0, -12, 0], look: [0, -26, 0], fr: [FR[0], FR[1], FR[2], 8, 0], fl: [FL[0], FL[1], FL[2], 8, 0], ...B(mv(PUMP_UP, 0.01, 0.02, 0)) }),
    k(1.1, { pelvis: [0, -0.07, 0.02], hips: [0, 6, 0], chest: [0, 8, 0], look: [3, 10, 2], fr: FR, fl: FL, ...R(PUMPED), ...L(mv(PUMPED, 0, 0.01, 0)) }),
    at(1.42, { pelvis: [0, -0.02, 0], chest: [-2, 2, 0], look: [2, 4, 0], ...L(TO_BRIM), ...R(mv(LOOSE, 0, 0.04, -0.02, { g: { fist: 0.4, relax: 0.6 } })) }),
    k(1.6, { look: [2, 2, 0], ...L(AT_BRIM), ...R(mv(LOOSE, 0, 0.02, -0.01)) }),
    k(1.78, { look: [2, -2, 3] }),
    k(1.96, { look: [2, 9, -2], chest: [-2, 4, 0] }),
    at(2.18, { look: [1, 4, 0], ...L(mv(OFF_BRIM, -0.02, -0.1, 0.04, { g: 'relax' })) }),
    at(2.55),
  ], [
    { side: 'L', anchor: 'brim', ...BRIM_PINCH, offK: [[1.6, [0, 0, 0]], [1.78, [0.012, 0.008, 0]], [1.96, [0, -0.004, 0]]], w: [[1.36, 0], [1.6, 1], [2.0, 1], [2.18, 0]] },
  ]),

  /** Nathan: a smooth spin on the left foot into a hat tip, the other hand to the belly. */
  spinTip: clip([
    at(0),
    at(0.2, { pelvis: [-0.05, -0.05, 0], hips: [-14, 4, -2], chest: [-8, 4, 0], look: [-10, 4, 0], fl: [FL[0], FL[1], FL[2] - 14, 6, 0], ...B({ p: [0.3, 1.16, -0.16], a: [0.1, 0.2, -1], n: [-1, 0, 0], e: [0.6, -0.5, 1], g: 'relax', c: [0, 4] }) }),
    ...spinLeft({
      pelvis: [-0.08, -0.02, -0.04], hips: [0, 1, -3], chest: [6, -2, 0], look: [14, 0, 0],
      fl: [FL[0], FL[1], FL[2], 16, 0], fr: [-0.04, -0.04, -8, 28, 0.15],
      ...B({ p: [0.36, 1.24, -0.18], a: [0.45, -0.15, -0.9], n: [0, -1, 0.1], e: [1, -0.3, 0.5], g: 'open', c: [4, 4] }),
    }, 0.3, 1.02, -14),
    at(1.18, { pelvis: [-0.01, -0.035, 0], chest: [0, 2, 0], look: [2, 2, 0], ...L(TO_BRIM), ...R(TO_BELLY) }),
    at(1.36, { pelvis: [0, -0.03, 0], chest: [-2, 2, 0], look: [3, 3, 0], ...L(AT_BRIM), ...R(ON_BELLY) }),
    k(1.66, { pelvis: [0, -0.05, 0.01], hips: [0, 6, 0], chest: [-2, 8, 0], look: [3, 26, 0] }),
    k(1.95, { pelvis: [0, -0.03, 0], hips: [0, 2, 0], chest: [-1, 2, 0], look: [3, 2, 0] }),
    at(2.2, { look: [2, 2, 0], ...L(OFF_BRIM), ...R(TO_BELLY) }),
    at(2.5, { ...L(mv(LOOSE, 0.04, 0.06, -0.04)), ...R(mv(LOOSE, 0.02, 0.06, -0.05)) }),
    at(2.85),
  ], [
    { side: 'L', anchor: 'brim', ...BRIM_PINCH, w: [[1.1, 0], [1.36, 1], [2.0, 1], [2.2, 0]] },
    { side: 'R', anchor: 'belly', on: [0.42, 0.2, 0], w: [[1.1, 0], [1.36, 1], [2.0, 1], [2.2, 0]] },
  ]),

  /** Caleb: a shoulder shimmy that sinks low and comes back up, then both hands point out at the crowd. */
  shimmy: clip([
    at(0),
    at(0.22, { pelvis: [0, -0.05, 0.005], chest: [0, -2, 0], look: [0, 2, 6], ...B(SHIM) }),
    shimmyBeat(0.34, 1, 0),
    shimmyBeat(0.46, -1, 0.015),
    shimmyBeat(0.58, 1, 0.035),
    shimmyBeat(0.7, -1, 0.055),
    shimmyBeat(0.82, 1, 0.075),
    shimmyBeat(0.94, -1, 0.09),
    shimmyBeat(1.06, 1, 0.075),
    shimmyBeat(1.18, -1, 0.055),
    shimmyBeat(1.3, 1, 0.035),
    shimmyBeat(1.42, -1, 0.015),
    shimmyBeat(1.54, 1, 0),
    at(1.76, { pelvis: [0, -0.02, 0.015], hips: [0, -3, 0], chest: [0, -8, 0], look: [0, -4, 8], ...B({ p: [0.3, 1.36, -0.42], a: [-0.1, 0.12, -1], n: [-1, 0, 0], e: [0.6, -1, 0.3], g: 'point', c: [6, 10] }) }),
    k(2.05, { pelvis: [0, -0.025, 0.015], chest: [0, -7, 0], look: [-3, -3, 6], ...B({ p: [0.31, 1.35, -0.43], a: [-0.1, 0.1, -1], n: [-1, 0, 0], e: [0.6, -1, 0.3], g: 'point', c: [6, 10] }) }),
    at(2.35, { pelvis: [0, -0.02, 0], look: [0, 4, 2], ...B(mv(LOOSE, 0.04, 0.03, -0.03)) }),
    at(2.7),
  ]),

  /** Daniel: runs it in on the spot and breaks the tape, arms up in a wide V, then hands to hips, breathing. */
  finishLine: clip([
    at(0),
    at(0.14, { pelvis: [0, -0.03, 0], hips: [0, 5, 0], chest: [0, 4, 0], ...B({ p: [0.25, 1.1, -0.12], a: [0, 0.4, -0.9], n: [-1, 0, 0.1], e: [0.3, -0.6, 1], g: { fist: 0.6, relax: 0.4 } }) }),
    ...jogKeys(0.14, 4, 0.22, { lean: 7 }),
    at(1.2, {
      pelvis: [0, 0.0, -0.01], hips: [0, -4, 0], chest: [0, -12, 0], look: [0, -22, 0], fr: [FR[0], FR[1], FR[2], 12, 0], fl: [FL[0], FL[1], FL[2], 12, 0],
      ...B({ p: [0.5, 1.9, -0.1], a: [0.45, 0.9, -0.08], n: [-0.3, 0, -1], e: [1, -0.3, 0.3], g: 'fist', c: [10, 0] }),
    }),
    k(1.6, { pelvis: [0, -0.01, -0.01], chest: [1, -13, 1], look: [3, -24, 3], fr: [FR[0], FR[1], FR[2], 8, 0], fl: [FL[0], FL[1], FL[2], 8, 0], ...R({ p: [0.51, 1.92, -0.1], a: [0.45, 0.9, -0.08], n: [-0.3, 0, -1], e: [1, -0.3, 0.3], g: 'fist', c: [10, 0] }), ...L({ p: [0.49, 1.88, -0.09], a: [0.45, 0.9, -0.08], n: [-0.3, 0, -1], e: [1, -0.3, 0.3], g: 'fist', c: [10, 0] }) }),
    at(1.9, { pelvis: [0, -0.03, 0], hips: [0, 2, 0], chest: [0, 4, 0], look: [0, 8, 0], ...B(mv(PUMP_UP, 0.04, -0.06, -0.04)) }),
    at(2.15, { pelvis: [0, -0.035, 0], hips: [0, 4, 0], chest: [0, 8, 0], look: [0, 12, 0], ...B(ON_HIP) }),
    k(2.42, { pelvis: [0, -0.03, 0], hips: [0, 3, 0], chest: [0, 3, 0], look: [0, 8, 0] }),
    k(2.68, { pelvis: [0, -0.035, 0], hips: [0, 4, 0], chest: [0, 7, 0], look: [0, 11, 0] }),
    at(2.95, { pelvis: [0, -0.02, 0], chest: [0, 3, 0], look: [0, 6, 0], ...B(mv(ON_HIP, 0.03, -0.06, -0.02, { g: 'relax' })) }),
    at(3.3),
  ], [
    { side: 'R', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.95, 0], [2.15, 1], [2.8, 1], [2.95, 0]] },
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[1.95, 0], [2.17, 1], [2.78, 1], [2.95, 0]] },
  ]),
};
