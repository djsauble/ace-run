/** Shared celebrations, big and small. Golfers' lists in src/data pick from these; see reactions.ts for moods. */
import type { Key } from './motion';
import { at, AT_BRIM, BRIM_PINCH, OFF_BRIM, TO_BELLY, TO_BRIM, B, clip, FL, FR, k, L, LOOSE, mv, ON_BELLY, ON_HIP, PUMP_UP, PUMPED, R, spinLeft, type Arm, type ClipDef } from './reactions-keys';

const FIST_UP: Arm = { p: [0.42, 1.96, -0.1], a: [0.15, 1, -0.12], n: [-0.5, 0, -1], e: [1, -0.3, 0.4], g: 'fist', c: [8, 0] };
/** Arms swinging up through the front, wrist well away from the shoulder so the elbow never folds flat. */
const SWING_UP: Arm = { p: [0.28, 1.42, -0.44], a: [0.05, 0.35, -1], n: [-1, 0, -0.1], e: [0.5, -1, 0.4], g: 'fist', c: [2, 6] };
/**
 * A point ahead at the chains, the arm long but not locked. Chest high and out to the side, where the
 * basket is from a few meters away, so the hand does not cover the face from the reaction camera.
 */
export const POINT_OUT: Arm = { p: [0.24, 1.33, -0.47], a: [-0.12, -0.04, -1], n: [-1, 0, -0.1], e: [0.7, -1, 0.2], g: 'point', c: [4, 10] };

function clapApart(dy: number): Partial<Key> {
  return B({ p: [0.13, 1.2 + dy, -0.3], a: [-0.35, 0.45, -0.8], n: [-1, 0, -0.1], e: [0.8, -0.6, 0.6], g: 'open', c: [2, 6] });
}
function clapTogether(dy: number): Partial<Key> {
  return B({ p: [0.045, 1.22 + dy, -0.31], a: [-0.15, 0.5, -0.85], n: [-1, 0, 0], e: [0.9, -0.6, 0.5], g: 'open', c: [2, 8] });
}

/** Jog steps on the spot, arms pumping opposite the legs: for the jog here and Daniel's finish line. */
export function jogKeys(t0: number, steps: number, beat: number, opts: { lean?: number } = {}): Key[] {
  const keys: Key[] = [];
  const lean = opts.lean ?? 4;
  const fwd: Arm = { p: [0.22, 1.3, -0.25], a: [-0.2, 0.8, -0.5], n: [-1, 0, 0.2], e: [0.3, -1, 0.7], g: { fist: 0.6, relax: 0.4 }, c: [2, 6] };
  const back: Arm = { p: [0.3, 1.12, 0.12], a: [0.05, 0.3, -0.95], n: [-1, 0, 0.1], e: [0.2, -0.2, 1], g: { fist: 0.6, relax: 0.4 }, c: [-2, -6] };
  for (let i = 0; i < steps; i++) {
    const right = i % 2 === 0;
    const up = t0 + i * beat;
    const sR = right ? 1 : -1;
    // Foot up mid-beat, down at the end of it; the pelvis rides high mid-stride and sinks on landing.
    keys.push(at(up + beat * 0.5, {
      pelvis: [-0.015 * sR, 0.0, 0], hips: [3 * sR, lean, -3 * sR], chest: [-6 * sR, 2, 0], look: [2 * sR, 2, 0],
      fr: right ? [FR[0], FR[1] - 0.02, FR[2], 28, 0.11] : FR,
      fl: right ? FL : [FL[0], FL[1] - 0.02, FL[2], 28, 0.11],
      ...(right ? { ...R(back), ...L(fwd) } : { ...R(fwd), ...L(back) }),
    }));
    keys.push(at(up + beat, {
      pelvis: [-0.005 * sR, -0.035, 0], hips: [sR, lean + 1, -sR], chest: [-2 * sR, 3, 0], look: [sR, 4, 0],
      ...(right ? { ...R(mv(back, 0, 0.04, -0.1)), ...L(mv(fwd, 0, -0.04, 0.1)) } : { ...R(mv(fwd, 0, -0.04, 0.1)), ...L(mv(back, 0, 0.04, -0.1)) }),
    }));
  }
  return keys;
}

export const CHEER: Record<string, ClipDef> = {
  /** Both arms thrown up with a hop: load, swing up through the front, float, land soft, shake, pull down. */
  armsUpHop: clip([
    at(0),
    at(0.2, {
      pelvis: [0, -0.1, 0.02], hips: [0, 10, 0], chest: [0, 10, 0], look: [0, 16, 0],
      ...R({ p: [0.25, 0.95, 0.12], a: [0.15, -1, 0.35], n: [-1, 0, 0.1], e: [0.3, 0.3, 1], g: { fist: 0.6, relax: 0.4 }, c: [-2, -6] }),
      ...L({ p: [0.24, 0.97, 0.1], a: [0.15, -1, 0.3], n: [-1, 0, 0.1], e: [0.3, 0.3, 1], g: { fist: 0.6, relax: 0.4 }, c: [-2, -6] }),
    }),
    at(0.33, { pelvis: [0, -0.03, 0], hips: [0, 4, 0], chest: [0, 0, 0], look: [0, 4, 0], ...R(SWING_UP), ...L(mv(SWING_UP, -0.01, -0.04, 0.02)) }),
    at(0.46, {
      pelvis: [0, 0.035, 0], hips: [0, -2, 0], chest: [0, -8, 0], look: [0, -14, 2],
      fr: [0.13, -0.12, -8, 26, 0.05], fl: [-0.13, -0.12, 8, 24, 0.05],
      ...R(mv(FIST_UP, -0.02, -0.03, 0)), ...L(mv(FIST_UP, -0.03, -0.07, 0.02)),
    }),
    at(0.6, {
      pelvis: [0, 0.05, 0], hips: [0, -3, 0], chest: [0, -10, 0], look: [0, -18, 3],
      fr: [0.13, -0.12, -8, 30, 0.07], fl: [-0.13, -0.12, 8, 30, 0.07],
      ...R(FIST_UP), ...L(mv(FIST_UP, 0.01, -0.02, 0)),
    }),
    at(0.8, { pelvis: [0, -0.08, 0.01], hips: [0, 6, 0], chest: [0, 0, 0], look: [0, -8, 0], ...R(mv(FIST_UP, 0.01, -0.06, 0.02)), ...L(mv(FIST_UP, -0.01, -0.08, 0.03)) }),
    at(1.0, { pelvis: [0.01, -0.03, 0], hips: [-2, 2, 1], chest: [3, -6, 1], look: [-4, -12, -3], ...R(mv(FIST_UP, 0.03, 0.0, -0.02)), ...L(mv(FIST_UP, 0.0, -0.06, 0.01)) }),
    at(1.2, { pelvis: [0.005, -0.04, 0], hips: [1, 3, -1], chest: [-3, -4, -1], look: [4, -9, 3], ...R(mv(FIST_UP, -0.01, -0.06, 0.01)), ...L(mv(FIST_UP, 0.03, -0.01, -0.02)) }),
    at(1.45, { pelvis: [0, -0.04, 0.005], hips: [0, 4, 0], chest: [0, 6, 0], look: [0, 6, 0], ...B(PUMP_UP) }),
    at(1.7, { pelvis: [0, -0.05, 0.01], hips: [0, 5, 0], chest: [0, 8, 0], look: [0, 10, 0], ...B(PUMPED) }),
    at(2.0, { pelvis: [0, -0.02, 0.005], chest: [0, 2, 0], look: [0, 3, 0], ...B(mv(LOOSE, 0, 0.02, 0, { g: { relax: 0.6, fist: 0.4 } })) }),
    at(2.4),
  ]),

  /** A double fist pump: fists up by the face, pulled down hard twice, the body folding into each. */
  doublePump: clip([
    at(0),
    at(0.2, { pelvis: [0, -0.01, 0], chest: [0, -4, 0], look: [0, -4, 0], ...B(PUMP_UP) }),
    at(0.38, { pelvis: [0, -0.08, 0.02], hips: [0, 6, 0], chest: [0, 14, 0], look: [0, 14, 0], ...R(PUMPED), ...L(mv(PUMPED, 0, 0.03, -0.01)) }),
    at(0.56, { pelvis: [0, -0.03, 0.01], hips: [0, 2, 0], chest: [0, 0, 0], look: [0, -2, 0], ...B(mv(PUMP_UP, 0, -0.04, 0)) }),
    at(0.76, { pelvis: [0, -0.1, 0.025], hips: [-2, 8, 0], chest: [2, 17, 0], look: [-2, 18, 0], ...R(mv(PUMPED, 0, -0.03, 0.01)), ...L(mv(PUMPED, 0, -0.01, 0)) }),
    k(1.02, { pelvis: [0, -0.09, 0.02], hips: [-2, 7, 0], chest: [2, 14, 0], look: [-3, 15, 0], ...R(mv(PUMPED, 0.005, -0.02, 0.01)) }),
    at(1.35, { pelvis: [0, -0.04, 0.01], hips: [0, 3, 0], chest: [0, 5, 0], look: [0, 6, 0], ...B(mv(LOOSE, 0, 0.04, -0.02, { g: { fist: 0.5, relax: 0.5 } })) }),
    at(1.75),
  ]),

  /**
   * A single low fist clench: the fist rises a little and is yanked down to the hip, the knees and
   * chest fold into it, the other arm swings forward against it, a sharp nod, then a breath out.
   */
  fistClench: clip([
    at(0),
    at(0.18, {
      pelvis: [0.01, -0.012, 0], hips: [2, 1, 0], chest: [3, -1, 0], look: [2, 1, 0],
      ...R({ p: [0.28, 1.2, -0.24], a: [0, 0.55, -0.85], n: [-1, 0, 0.1], e: [0.4, -0.6, 1], g: { fist: 0.4, relax: 0.6 }, c: [2, 4] }),
      ...L(mv(LOOSE, 0, 0.0, 0.03)),
    }),
    at(0.34, {
      pelvis: [-0.005, -0.05, 0.012], hips: [-5, 5, 1], chest: [-9, 10, 0], look: [-6, 19, 0],
      ...R({ p: [0.22, 1.03, -0.12], a: [-0.15, 0.7, -0.7], n: [-1, 0, 0.2], e: [0.3, -0.8, 0.8], g: 'fist', c: [-3, 2] }),
      ...L(mv(LOOSE, -0.01, 0.05, -0.08, { g: { fist: 0.3, relax: 0.7 } })),
    }),
    k(0.48, { pelvis: [-0.003, -0.04, 0.01], chest: [-7, 7, 0], look: [-5, 12, 0], ...R({ p: [0.22, 1.06, -0.13], a: [-0.15, 0.7, -0.7], n: [-1, 0, 0.2], e: [0.3, -0.8, 0.8], g: 'fist', c: [-3, 2] }) }),
    k(0.62, { pelvis: [-0.003, -0.045, 0.01], chest: [-7, 9, 0], look: [-5, 17, 0], ...L(mv(LOOSE, -0.005, 0.03, -0.04)) }),
    at(0.9, { pelvis: [0, -0.02, 0.005], chest: [-2, 4, 0], look: [-2, 7, 0], rc: [-3, 0], lc: [-3, 0], ...R(mv(LOOSE, 0, 0.03, 0.0, { g: { fist: 0.6, relax: 0.4 } })), ...L(mv(LOOSE, 0, 0, 0.01)) }),
    at(1.3),
  ]),

  /** A finger pointed at the chains: weight forward, the arm out, two small jabs, and back. */
  pointChains: clip([
    at(0),
    at(0.22, {
      pelvis: [-0.015, -0.03, -0.01], hips: [4, 3, -1], chest: [4, 4, 0], look: [0, 4, 0],
      ...R({ p: [0.21, 1.26, -0.24], a: [0, 0.5, -0.9], n: [-1, 0, 0], e: [0.6, -0.8, 0.8], g: 'point', c: [0, 4] }),
      ...L(mv(LOOSE, 0.0, 0.04, -0.02, { g: 'fist' })),
    }),
    at(0.46, { pelvis: [-0.02, -0.035, -0.035], hips: [10, 5, -2], chest: [8, 4, 0], look: [-2, 1, 0], ...R(POINT_OUT), ...L(mv(PUMPED, 0.02, -0.06, 0.04)) }),
    // Two jabs at it, a nod and a bounce of the knees with each.
    k(0.6, { pelvis: [-0.02, -0.05, -0.03], chest: [8, 6, 0], look: [-2, 9, 0], ...R(mv(POINT_OUT, 0.01, -0.02, 0.06)) }),
    k(0.74, { pelvis: [-0.02, -0.035, -0.035], chest: [8, 4, 0], look: [-2, 1, 0], ...R(mv(POINT_OUT, 0, 0.01, -0.01)) }),
    k(1.05, { pelvis: [-0.015, -0.03, -0.03], hips: [8, 4, -2], chest: [6, 3, 0], look: [-1, 3, 0], ...R(mv(POINT_OUT, 0.01, -0.03, 0.04)) }),
    at(1.35, {
      pelvis: [-0.005, -0.02, -0.01], hips: [3, 2, -1], chest: [2, 2, 0], look: [0, 4, 0],
      ...R({ p: [0.25, 1.06, -0.12], a: [0.1, -0.6, -0.8], n: [-1, 0, 0], e: [0.4, -0.2, 1], g: { relax: 0.5, point: 0.5 } }),
      ...L(mv(LOOSE, 0.0, 0.02, 0)),
    }),
    at(1.75),
  ]),

  /** A finger to the sky, a hand on the heart, eyes up. */
  pointSky: clip([
    at(0),
    at(0.2, { pelvis: [0, -0.05, 0.01], chest: [0, 6, 0], look: [0, 8, 0], ...R({ p: [0.25, 1.22, -0.24], a: [0, 0.8, -0.55], n: [-1, 0, 0], e: [0.6, -0.8, 0.6], g: 'point', c: [2, 4] }), ...L(mv(LOOSE, 0.02, 0.06, -0.06, { g: 'open' })) }),
    at(0.33, { pelvis: [0, -0.01, 0], chest: [0, -2, 0], look: [0, -10, 0], ...R({ p: [0.29, 1.62, -0.32], a: [0.03, 0.9, -0.4], n: [-1, 0, 0], e: [0.8, -0.8, 0.4], g: 'point', c: [6, 4] }), ...L({ p: [0.16, 1.2, -0.24], a: [-0.6, 0.6, -0.4], n: [-0.3, 0, 1], e: [1, -0.7, 0.4], g: 'open', c: [0, 6] }) }),
    at(0.48, {
      pelvis: [0, 0.0, 0], hips: [0, -2, 0], chest: [0, -8, 0], look: [-2, -30, 0], fr: [FR[0], FR[1], FR[2], 10, 0], fl: [FL[0], FL[1], FL[2], 10, 0],
      ...R({ p: [0.27, 1.99, -0.12], a: [0.03, 1, -0.06], n: [-1, 0, 0], e: [1, -0.3, 0.3], g: 'point', c: [10, 0] }),
      ...L({ p: [0.1, 1.3, -0.2], a: [-0.8, 0.45, -0.2], n: [0, 0, 1], e: [1, -0.6, 0.4], g: 'open', c: [0, 6] }),
    }),
    k(0.85, { pelvis: [0, -0.01, 0], chest: [0, -9, 0], look: [-3, -33, 2], fr: [FR[0], FR[1], FR[2], 6, 0], fl: [FL[0], FL[1], FL[2], 6, 0], ...R({ p: [0.28, 2.01, -0.12], a: [0.04, 1, -0.06], n: [-1, 0, 0], e: [1, -0.3, 0.3], g: 'point', c: [10, 0] }) }),
    k(1.25, { pelvis: [0, -0.015, 0], chest: [0, -7, 0], look: [-1, -30, 1], fr: FR, fl: FL, ...R({ p: [0.27, 1.98, -0.11], a: [0.03, 1, -0.06], n: [-1, 0, 0], e: [1, -0.3, 0.3], g: 'point', c: [9, 0] }) }),
    k(1.55, { pelvis: [0, -0.02, 0], hips: [0, 0, 0], chest: [0, 2, 0], look: [0, 4, 0], ...R({ p: [0.3, 1.38, -0.26], a: [0.1, 0.2, -1], n: [-1, 0, 0], e: [0.7, -1, 0.4], g: { point: 0.5, relax: 0.5 }, c: [2, 4] }) }),
    at(1.9, { pelvis: [0, -0.015, 0], look: [0, 4, 0], ...R(mv(LOOSE, 0, 0.03, -0.02)), ...L(mv(LOOSE, 0, 0.06, -0.05)) }),
    at(2.3),
  ], [
    { side: 'L', anchor: 'heart', on: [0.42, 0.16, 0.05], w: [[0.3, 0], [0.5, 1], [1.4, 1], [1.7, 0]] },
  ]),

  /** Ta-da: hands gathered, then flung wide, a foot pointed out front. */
  taDa: clip([
    at(0),
    at(0.25, { pelvis: [-0.01, -0.05, 0.01], chest: [0, 8, 0], look: [0, 16, 0], ...B({ p: [0.07, 1.12, -0.25], a: [-0.4, 0.3, -0.85], n: [-0.9, 0, 0.3], e: [0.6, -1, 0.5], g: 'cup', c: [0, 8] }) }),
    at(0.38, { pelvis: [-0.03, -0.03, 0], fr: [0.17, -0.2, -16, 15, 0.05], chest: [0, 2, 0], look: [0, 4, 0], ...B({ p: [0.3, 1.38, -0.3], a: [0.3, 0.6, -0.7], n: [-0.6, 0, -0.6], e: [0.7, -1, 0.4], g: 'open', c: [4, 4] }) }),
    at(0.52, {
      pelvis: [-0.035, -0.02, 0], hips: [3, -2, -2], chest: [0, -8, 0], look: [-4, -8, -4],
      fr: [0.21, -0.3, -22, -10, 0.025], fl: [FL[0], FL[1], FL[2], 0, 0],
      ...R({ p: [0.56, 1.66, -0.16], a: [0.55, 0.75, -0.25], n: [0.2, 0.2, -1], e: [0.6, -1, 0.3], g: 'open', c: [8, 0] }),
      ...L({ p: [0.55, 1.62, -0.14], a: [0.55, 0.75, -0.25], n: [0.2, 0.2, -1], e: [0.6, -1, 0.3], g: 'open', c: [8, 0] }),
    }),
    k(0.95, {
      pelvis: [-0.035, -0.025, 0], chest: [1, -9, 0], look: [-5, -9, -5],
      ...R({ p: [0.57, 1.69, -0.17], a: [0.55, 0.75, -0.25], n: [0.2, 0.2, -1], e: [0.6, -1, 0.3], g: 'open', c: [8, 0] }),
      ...L({ p: [0.56, 1.64, -0.15], a: [0.55, 0.75, -0.25], n: [0.2, 0.2, -1], e: [0.6, -1, 0.3], g: 'open', c: [8, 0] }),
    }),
    at(1.25, { pelvis: [-0.02, -0.025, 0], chest: [0, 2, 0], look: [0, 4, 0], fr: [0.21, -0.3, -22, 0, 0], ...B({ p: [0.36, 1.2, -0.2], a: [0.35, -0.3, -0.9], n: [-0.6, 0, -0.5], e: [0.6, -0.5, 1], g: 'relax', c: [2, 0] }) }),
    at(1.42, { pelvis: [-0.01, -0.01, 0], fr: [0.17, -0.2, -14, 12, 0.04], ...B(mv(LOOSE, 0.02, 0.04, -0.02)) }),
    at(1.58, { pelvis: [0, -0.02, 0], ...B(mv(LOOSE, 0.0, 0.02, -0.01)) }),
    at(1.95),
  ]),

  /** A deep bow from the hips: one hand to the belly, the other swept out, the right foot back, head down. */
  bow: clip([
    at(0),
    at(0.16, { fr: [0.14, -0.04, -9, 12, 0.04], pelvis: [-0.01, -0.02, 0], ...R(TO_BELLY), ...L(mv(LOOSE, 0.08, 0.04, -0.04, { g: 'open' })) }),
    at(0.32, {
      fr: [0.15, 0.06, -12, 22, 0], pelvis: [-0.02, -0.03, 0.03], hips: [0, 8, 0], chest: [0, 4, 0], look: [0, 12, 0],
      ...R(ON_BELLY),
      ...L({ p: [0.42, 1.05, -0.12], a: [0.7, -0.5, -0.4], n: [0, 0.2, -1], e: [0.4, -0.2, 1], g: 'open', c: [2, 0] }),
    }),
    at(0.8, {
      fr: [0.15, 0.06, -12, 22, 0], pelvis: [-0.02, -0.03, 0.1], hips: [0, 36, 0], chest: [0, 24, 0], look: [0, 84, 0],
      ...R({ p: [0.06, 0.98, -0.28], a: [-1, -0.1, -0.2], n: [0, 0.3, 1], e: [1, -0.6, 0.3], g: 'open', c: [0, 8] }),
      ...L({ p: [0.46, 0.92, 0.04], a: [0.7, -0.6, 0.2], n: [0, -0.2, -1], e: [0.2, 0.6, 1], g: 'open', c: [0, -4] }),
    }),
    k(1.25, { pelvis: [-0.02, -0.035, 0.1], hips: [0, 37, 0], chest: [0, 26, 0], look: [0, 86, 0], ...L({ p: [0.47, 0.9, 0.05], a: [0.7, -0.6, 0.2], n: [0, -0.2, -1], e: [0.2, 0.6, 1], g: 'open', c: [0, -4] }) }),
    k(1.65, { pelvis: [-0.02, -0.03, 0.03], hips: [0, 8, 0], chest: [0, 4, 0], look: [0, 8, 0], ...R(ON_BELLY), ...L(mv(LOOSE, 0.06, 0.03, 0)) }),
    at(1.85, { fr: [0.14, -0.04, -9, 12, 0.04], pelvis: [-0.01, -0.02, 0], ...B(mv(LOOSE, 0.0, 0.02, -0.01)) }),
    at(2.0, { pelvis: [0, -0.015, 0] }),
    at(2.3),
  ], [
    { side: 'R', anchor: 'belly', on: [0.42, 0.2, 0], w: [[0.2, 0], [0.4, 1], [1.5, 1], [1.75, 0]] },
  ]),

  /** A spin on the left foot into a point at the chains. */
  spinPoint: clip([
    at(0),
    at(0.18, { pelvis: [-0.05, -0.05, 0], hips: [-14, 4, -2], chest: [-8, 4, 0], look: [-10, 4, 0], fl: [FL[0], FL[1], FL[2] - 14, 6, 0], ...B({ p: [0.3, 1.18, -0.18], a: [0.1, 0.3, -1], n: [-1, 0, 0], e: [0.6, -0.6, 1], g: 'fist', c: [0, 6] }) }),
    ...spinLeft({
      pelvis: [-0.08, -0.02, -0.04], hips: [0, 2, -3], chest: [8, 0, 0], look: [16, 2, 0],
      fl: [FL[0], FL[1], FL[2], 16, 0], fr: [-0.04, -0.04, -8, 28, 0.15],
      ...B({ p: [0.14, 1.3, -0.22], a: [-0.5, 0.5, -0.6], n: [-0.8, 0, 0.4], e: [0.6, -0.8, 0.6], g: 'fist', c: [2, 10] }),
    }, 0.28, 0.98, -14),
    at(1.12, { pelvis: [-0.02, -0.05, -0.03], hips: [10, 5, -2], chest: [8, 4, 0], look: [-2, 2, 0], ...R(POINT_OUT), ...L(mv(PUMPED, 0.02, -0.06, 0.04)) }),
    k(1.55, { pelvis: [-0.02, -0.04, -0.03], chest: [8, 3, 0], look: [-2, 3, 0], ...R(mv(POINT_OUT, 0.01, -0.02, 0.03)) }),
    at(1.9, { pelvis: [-0.005, -0.02, -0.01], hips: [3, 2, -1], chest: [2, 2, 0], look: [0, 4, 0], ...R(mv(LOOSE, 0.01, 0.06, -0.06, { g: { relax: 0.5, point: 0.5 } })), ...L(mv(LOOSE, 0, 0.03, 0)) }),
    at(2.3),
  ]),

  /** A bicep flex, admired over the shoulder, the other hand on the hip. */
  flex: clip([
    at(0),
    at(0.22, { pelvis: [0.03, -0.03, 0], hips: [-4, 2, 3], chest: [-4, 0, 0], look: [-8, 2, 0], ...R({ p: [0.4, 1.38, -0.16], a: [0.2, 0.6, -0.7], n: [-0.9, 0, -0.3], e: [1, -0.6, 0.2], g: 'fist', c: [4, 2] }), ...L(mv(ON_HIP, 0.03, -0.05, -0.03)) }),
    at(0.45, {
      pelvis: [0.035, -0.035, 0], hips: [-6, 2, 4], chest: [-10, -2, 3], look: [-36, -2, -6],
      ...R({ p: [0.45, 1.68, -0.05], a: [-0.5, 0.85, 0.05], n: [-0.85, -0.2, -0.35], e: [1, -0.3, 0.2], g: 'fist', c: [10, 0] }),
      ...L(ON_HIP),
    }),
    k(0.75, { pelvis: [0.035, -0.04, 0], chest: [-11, -3, 3], look: [-40, -1, -8], ...R({ p: [0.44, 1.7, -0.05], a: [-0.55, 0.85, 0.08], n: [-0.85, -0.2, -0.35], e: [1, -0.3, 0.2], g: 'fist', c: [11, 0] }) }),
    k(1.0, { pelvis: [0.035, -0.035, 0], chest: [-10, -2, 3], look: [-38, -3, -6], ...R({ p: [0.45, 1.67, -0.04], a: [-0.45, 0.85, 0.05], n: [-0.85, -0.2, -0.35], e: [1, -0.3, 0.2], g: 'fist', c: [10, 0] }) }),
    k(1.3, { pelvis: [0.035, -0.04, 0], chest: [-11, -3, 3], look: [-40, -2, -8], ...R({ p: [0.44, 1.7, -0.05], a: [-0.55, 0.85, 0.08], n: [-0.85, -0.2, -0.35], e: [1, -0.3, 0.2], g: 'fist', c: [11, 0] }) }),
    at(1.6, { pelvis: [0.02, -0.03, 0], hips: [-3, 2, 2], chest: [-4, 2, 0], look: [-6, 4, 0], ...R({ p: [0.32, 1.22, -0.16], a: [0.1, -0.2, -1], n: [-1, 0, 0], e: [0.6, -0.5, 1], g: 'relax', c: [2, 0] }), ...L(mv(ON_HIP, 0.03, -0.04, -0.03)) }),
    at(2.0),
  ], [
    { side: 'L', anchor: 'hip', on: [0.4, 0.15, 0], w: [[0.25, 0], [0.45, 1], [1.4, 1], [1.65, 0]] },
  ]),

  /** Jogging on the spot, arms pumping, a little lean. */
  jogSpot: clip([
    at(0),
    at(0.16, { pelvis: [0, -0.03, 0], hips: [0, 3, 0], chest: [0, 3, 0], ...B({ p: [0.25, 1.1, -0.12], a: [0, 0.4, -0.9], n: [-1, 0, 0.1], e: [0.3, -0.6, 1], g: { fist: 0.6, relax: 0.4 } }) }),
    ...jogKeys(0.16, 6, 0.24),
    k(1.82, { pelvis: [0, -0.03, 0], ...B({ p: [0.26, 1.08, -0.1], a: [0, 0.2, -1], n: [-1, 0, 0.1], e: [0.3, -0.5, 1], g: { fist: 0.5, relax: 0.5 } }) }),
    at(2.0, { pelvis: [0, -0.03, 0], hips: [0, 3, 0], chest: [0, 4, 0], look: [0, 4, 0], ...B(mv(LOOSE, 0, 0.05, -0.02, { g: { fist: 0.4, relax: 0.6 } })) }),
    at(2.35),
  ]),

  /**
   * Chef's kiss: pinched fingers up to the lips, a kiss with the head bent to them, then the fingers
   * spring open forward, palm up, and the hand sinks at once while the head tips back, satisfied.
   * The open hand is never held up: held, it reads as a wave.
   */
  chefKiss: clip([
    at(0),
    at(0.16, {
      pelvis: [0.005, -0.012, 0], chest: [1, 1, 0], look: [-1, 3, 0],
      ...R({ p: [0.18, 1.24, -0.3], a: [-0.2, 0.8, -0.3], n: [-0.6, -0.3, 0.7], e: [0.6, -1, 0.3], g: { fist: 0.3, cup: 0.7 }, c: [2, 6] }),
      ...L(mv(LOOSE, 0.0, 0.01, -0.01)),
    }),
    at(0.32, { pelvis: [0.005, -0.015, 0.005], chest: [2, 3, 0], look: [-2, 7, 0], ...R({ p: [0.07, 1.46, -0.25], a: [-0.1, 0.85, 0.45], n: [0, -0.5, 0.85], e: [0.6, -1, 0.2], g: { fist: 0.35, cup: 0.65 }, c: [6, 8] }) }),
    k(0.44, { chest: [2, 5, 0], look: [-2, 12, 0] }),
    at(0.58, {
      pelvis: [0.005, -0.01, 0.01], chest: [0, -4, 0], look: [-4, -6, -4],
      ...R({ p: [0.27, 1.48, -0.4], a: [0.3, 0.45, -0.85], n: [0, 0.9, 0.45], e: [0.7, -1, 0.3], g: 'open', c: [6, 8] }),
      ...L(mv(LOOSE, 0.01, 0.03, -0.04)),
    }),
    k(0.72, { chest: [0, -3, 0], look: [-4, -5, -4], ...R({ p: [0.33, 1.38, -0.37], a: [0.4, 0.3, -0.85], n: [0, 0.95, 0.3], e: [0.7, -1, 0.4], g: { open: 0.7, relax: 0.3 }, c: [3, 6] }) }),
    at(0.94, { pelvis: [0, -0.02, 0.005], chest: [0, 4, 0], look: [-2, 12, 0], ...R(mv(LOOSE, 0.02, 0.05, -0.05)), ...L(mv(LOOSE, 0, 0.01, -0.01)) }),
    k(1.16, { look: [-1, 5, 0] }),
    at(1.5),
  ], [
    { side: 'R', anchor: 'mouth', on: [0.95, 0.04, 0.02], off: [0.0, 0.012, -0.012], w: [[0.2, 0], [0.33, 1], [0.47, 1], [0.56, 0]] },
  ]),

  /** A slow, confident nod with a small clap. */
  nodClap: clip([
    at(0),
    at(0.3, { chest: [0, 2, 0], look: [0, 4, 0], ...clapApart(0) }),
    at(0.5, { look: [0, 9, 0], ...clapTogether(0) }),
    at(0.68, { look: [0, 14, 0], ...clapApart(0.01) }),
    at(0.86, { look: [0, 18, 0], pelvis: [0, -0.02, 0], ...clapTogether(0.01) }),
    at(1.04, { look: [0, 10, 0], ...clapApart(0.0) }),
    at(1.22, { look: [0, 4, 0], ...clapTogether(-0.005) }),
    at(1.6, { look: [0, 2, 0], ...B(mv(LOOSE, 0.0, 0.06, -0.04, { g: 'relax' })) }),
    at(1.95),
  ]),

  /**
   * A tip of the hat: the hand comes up the front, takes the brim, the head and chest dip into it so
   * the hat tips, a beat, then the hand flicks off forward and drops. Quick, elbow low. The left hand
   * (the right for a left-hander): the reaction camera stands on the throwing side, so the far hand
   * tips the hat without crossing the face.
   */
  hatTip: clip([
    at(0),
    at(0.14, { pelvis: [-0.005, -0.018, 0], chest: [-1, 0, 0], look: [2, 1, 0], ...L(mv(LOOSE, -0.02, 0.1, -0.08)), ...R(mv(LOOSE, 0, 0, 0.01)) }),
    at(0.3, { chest: [-2, 1, 0], look: [3, 2, 0], ...L(TO_BRIM) }),
    at(0.46, { chest: [-3, 2, 0], look: [4, 4, 0], ...L(AT_BRIM) }),
    k(0.68, { pelvis: [0, -0.03, 0.005], hips: [0, 3, 0], chest: [-3, 8, 0], look: [5, 20, -2] }),
    k(0.88, { pelvis: [0, -0.02, 0], hips: [0, 1, 0], chest: [-2, 3, 0], look: [4, 5, 0] }),
    at(1.06, { pelvis: [-0.005, -0.02, 0], chest: [0, 1, 0], look: [2, 3, 0], ...L(OFF_BRIM) }),
    at(1.34, { ...L(mv(LOOSE, 0.03, 0.04, -0.04)) }),
    at(1.7),
  ], [
    { side: 'L', anchor: 'brim', ...BRIM_PINCH, w: [[0.28, 0], [0.46, 1], [0.92, 1], [1.05, 0]] },
  ]),

  /** Settles the cap: fingers pinch the brim, a wiggle each way, a tug down with a nod, and the hand drops away. The far hand, as in hatTip. */
  capAdjust: clip([
    at(0),
    at(0.14, { pelvis: [-0.005, -0.018, 0], look: [1, 2, 0], ...L(mv(LOOSE, -0.02, 0.1, -0.08)) }),
    at(0.3, { chest: [-2, 1, 0], look: [2, 2, 0], ...L(TO_BRIM) }),
    at(0.44, { chest: [-2, 2, 0], look: [2, 4, 0], ...L(AT_BRIM) }),
    k(0.58, { look: [2, 1, 3] }),
    k(0.72, { look: [1, 5, -3] }),
    k(0.9, { pelvis: [0, -0.025, 0], look: [2, 11, 0], chest: [-2, 4, 0] }),
    at(1.08, { pelvis: [0, -0.015, 0], chest: [-1, 1, 0], look: [1, 4, 0], lc: [3, 0], ...L(mv(OFF_BRIM, 0.02, -0.1, 0.1, { g: 'relax' })) }),
    at(1.34, { ...L(mv(LOOSE, 0.02, 0.02, -0.02)) }),
    at(1.65),
  ], [
    { side: 'L', anchor: 'brim', ...BRIM_PINCH, offK: [[0.44, [0, 0, 0]], [0.58, [0.012, 0.006, 0]], [0.72, [-0.01, 0.004, 0]], [0.9, [0, -0.006, 0]]], w: [[0.28, 0], [0.44, 1], [0.94, 1], [1.08, 0]] },
  ]),

  /** A relieved wipe of the brow with the back of the fingers, and a flick of the hand. */
  browWipe: clip([
    at(0),
    at(0.1, { chest: [0, 1, 0], look: [2, 5, 0], ...R({ p: [0.27, 1.2, -0.22], a: [-0.3, 0.6, -0.75], n: [-0.6, -0.2, -0.75], e: [0.6, -1, 0.4], g: 'open', c: [4, 4] }) }),
    at(0.25, { chest: [0, 2, 0], look: [4, 6, 0], ...R({ p: [0.12, 1.62, -0.28], a: [-1, 0.2, -0.05], n: [0.05, -0.1, -1], e: [0.7, -1, 0.4], g: 'open', c: [8, 8] }) }),
    k(0.62, { chest: [-2, 3, 0], look: [-6, 8, 0], ...R({ p: [0.2, 1.62, -0.26], a: [-1, 0.2, -0.05], n: [0.05, -0.1, -1], e: [0.7, -1, 0.4], g: 'open', c: [8, 8] }) }),
    at(0.82, { pelvis: [0, -0.025, 0.01], chest: [0, 7, 0], look: [-2, 14, 0], ...R({ p: [0.4, 1.36, -0.26], a: [0.6, -0.5, -0.5], n: [-0.3, -0.4, -0.8], e: [0.8, -0.6, 0.5], g: 'open', c: [2, 2] }), rc: [-4, 0], lc: [-4, 0] }),
    k(1.05, { look: [0, 12, 0], ...R(mv(LOOSE, 0.02, 0.0, -0.02)), rc: [-4, 0] }),
    at(1.45),
  ], [
    { side: 'R', anchor: 'brow', on: [0.55, -0.14, 0.0], offK: [[0.3, [-0.06, 0, 0.03]], [0.46, [0, 0, -0.006]], [0.62, [0.07, -0.005, 0.035]]], w: [[0.18, 0], [0.32, 1], [0.6, 1], [0.76, 0]] },
  ]),
};
