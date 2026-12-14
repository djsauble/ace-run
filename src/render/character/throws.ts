/**
 * Throwing motions for a right-handed golfer. The timeline runs u = 0 (address) to 1 (top of the
 * backswing) to 2 (end of the follow-through); the disc leaves the hand at u = 1 + releaseT.
 * Left-handers mirror these. Positions are meters for a 1.8 m golfer; forward is -Z.
 */
import type { ShotType, ThrowStyle } from '../../core/types';
import { Motion, type Key } from './motion';

type V3 = [number, number, number];
const UP: V3 = [0, 1, 0];
const rad = (d: number) => (d * Math.PI) / 180;
/** Unit vector at a yaw (deg, positive turns left from -Z) and pitch (deg, up). */
const dir = (yaw: number, pitch = 0): V3 => [
  -Math.sin(rad(yaw)) * Math.cos(rad(pitch)), Math.sin(rad(pitch)), -Math.cos(rad(yaw)) * Math.cos(rad(pitch)),
];
/** A disc normal tilted from up by roll toward the thrower's right (deg) and pitch nose-down (deg). */
const tilt = (rollRight: number, noseDown = 0, yaw = 0): V3 => {
  const r = rad(rollRight), p = rad(noseDown);
  // Start from up; roll about the forward axis, then pitch about the right axis, then yaw.
  const x = Math.sin(r), y = Math.cos(r) * Math.cos(p), z = -Math.cos(r) * Math.sin(p);
  const c = Math.cos(rad(yaw)), s = Math.sin(rad(yaw));
  return [x * c + z * s, y, -x * s + z * c];
};

/* ───────────────────────────── Backhand ───────────────────────────── */

/**
 * Backhand drive with an x-step: right foot, left foot crossing behind, right foot plants.
 *
 * The off arm stays compact from address to finish: elbow bent, the hand loose in front of the hip
 * and below the ribs, under the disc's path and the throwing forearm and clear of a wide hip and
 * its clothes. Its keys were placed in the lower ribs' frame (the approach's too) so it turns with
 * the body instead of flying out to balance it. The throw line runs through the belly early in
 * the pull, so the disc comes around the left of the belly and joins the line a few frames before
 * release, then the hand pulls straight along it. After release the throwing arm carries on out to
 * the right of the chest and settles low with the elbow soft. Keys after release only move the
 * arm: the disc has gone.
 */
function backhandDrive(roller: boolean): Motion {
  const low = roller ? 1 : 0;
  const keys: Key[] = [
    {
      u: 0, pelvis: [0, -0.02, 0], hips: [0, 3, 0], chest: [0, 4, 0], look: [0, 6, 0],
      fr: [0.12, -0.1, -5, 0, 0], fl: [-0.12, -0.02, 6, 0, 0],
      dp: [0.04, 1.2, -0.34], dn: UP, dc: [0], re: [0.8, -0.6, 0.3], rg: 'bh',
      lp: [-0.16, 1.03, -0.2], la: [0.25, -0.74, -0.63], ln: [0.87, 0.34, 0.36], le: [-0.45, -0.44, 0.77], lg: 'relax', lc: [0, 0],
    },
    // Step one: right foot forward.
    { u: 0.12, fr: [0.12, -0.18, 0, 8, 0.04], pelvis: [0.02, -0.02, -0.08] },
    {
      u: 0.26, fr: [0.1, -0.5, 18, 0, 0], fl: [-0.1, -0.06, 12, 18, 0], pelvis: [0.06, -0.03, -0.3], hips: [22, 5, 0], chest: [6, 4, 0],
      dp: [-0.04, 1.18, -0.64], look: [-10, 6, 0],
      lp: [-0.2, 0.98, -0.37], la: [-0.23, -0.82, -0.53], ln: [0.94, 0.35, -0.04], le: [-0.27, -0.38, 0.89], lg: 'relax',
    },
    // Step two: left foot crosses behind.
    { u: 0.4, fl: [0.06, -0.5, 50, 18, 0.07], pelvis: [0.1, -0.03, -0.52], hips: [50, 6, 0], lp: [-0.17, 0.98, -0.45], la: [-0.45, -0.83, -0.34], ln: [0.8, 0.35, -0.49], le: [0.2, -0.36, 0.91] },
    {
      u: 0.55, fl: [0.2, -0.86, 78, 0, 0], fr: [0.1, -0.5, 30, 14, 0], pelvis: [0.14, -0.05, -0.74], hips: [72, 7, -2], chest: [14, 5, 0],
      dp: [-0.22, 1.09, -0.53], re: [0.22, -0.96, -0.19], look: [-40, 6, 0],
      lp: [-0.08, 0.9, -0.57], la: [-0.52, -0.84, -0.15], ln: [0.52, 0.39, -0.76], le: [0.56, -0.36, 0.74], lg: 'relax', lc: [0, 0],
    },
    // Step three: right foot plants, toes pointing off the target line.
    {
      u: 0.68, fr: [0.07, -1.0, 70, 10, 0.06], pelvis: [0.15, -0.07, -0.92], hips: [92, 8, -4], re: [-0.87, 0.04, -0.49],
      lp: [0, 0.92, -0.68], la: [-0.52, -0.85, 0.03], ln: [0.19, 0.42, -0.89], le: [0.81, -0.36, 0.46],
    },
    {
      u: 0.82, fr: [0.03, -1.46, 96, 0, 0], fl: [0.2, -0.86, 80, 0, 0], pelvis: [0.16, -0.09 - 0.03 * low, -1.03], hips: [104, 8 + 4 * low, -6], chest: [30, 6, 0],
      dp: [-0.12, 1.16 - 0.05 * low, -0.6], dn: tilt(roller ? -15 : 0), dc: [0], re: [-0.2, 0.7, 0.2], look: [-60, 8, 0],
      lp: [0.05, 0.9 - 0.03 * low, -0.77], la: [-0.62, -0.78, -0.07], ln: [-0.05, 0.45, -0.89], le: [0.92, -0.39, 0.05], lc: [0, 0],
    },
    // Top of the reach-back: shoulders turned away, weight on the back foot, arm long.
    {
      u: 1.0, pelvis: [0.17, -0.1 - 0.04 * low, -1.0], hips: [110, 8 + 5 * low, -7], chest: [46, 6 + 4 * low, -2],
      dp: [0.02, 1.13 - 0.08 * low, -0.22], dn: tilt(roller ? -20 : 3), dc: [-10], re: [-0.3, 0.8, 0.3], look: [-70, 10, 0],
      lp: [0.11, 0.88 - 0.04 * low, -0.72], la: [-0.63, -0.78, 0.03], ln: [-0.22, 0.47, -0.86], le: [0.91, -0.39, -0.13], lc: [0, 0],
    },
    { u: 1.11, lp: [0.03, 0.88, -0.8], la: [-0.61, -0.79, -0.07], ln: [-0.05, 0.43, -0.9], le: [0.92, -0.37, 0.07], lc: [0, 0] },
    // Hips lead; the disc stays back.
    {
      u: 1.22, pelvis: [0.12, -0.11 - 0.05 * low, -1.16], hips: [76, 9 + 6 * low, -2], chest: [50, 7 + 4 * low, 0],
      fl: [0.2, -0.86, 70, 18, 0], fr: [0.03, -1.46, 92, 0, 0],
      dp: [-0.14, 1.1 - 0.1 * low, -0.67], dc: [-35], re: [0.14, -0.96, -0.22], look: [-40, 10, 0],
      lp: [-0.08, 0.89 - 0.05 * low, -0.94], la: [-0.54, -0.81, -0.24], ln: [0.29, 0.38, -0.88], le: [0.83, -0.35, 0.43], lg: 'relax',
    },
    {
      u: 1.32, dp: [-0.3, 1.09 - 0.12 * low, -0.92], re: [0.21, -0.97, -0.1],
      lp: [-0.16, 0.9 - 0.055 * low, -1.09], la: [-0.43, -0.82, -0.38], ln: [0.58, 0.34, -0.74], le: [0.63, -0.32, 0.71],
    },
    // The elbow leads; the disc pulls across the chest, close in, wrist cocked.
    {
      u: 1.42, pelvis: [0.08, -0.11 - 0.06 * low, -1.28], hips: [40, 10 + 6 * low, 3], chest: [36, 7 + 5 * low, 2],
      fl: [0.19, -0.86, 55, 30, 0], fr: [0.03, -1.46, 82, 6, 0],
      dp: [-0.4, 1.03 - 0.14 * low, -1.34], dn: tilt(roller ? -40 : 2), dc: [-55], re: [-0.45, -0.73, -0.51], look: [-12, 10, 0],
      lp: [-0.21, 0.9 - 0.06 * low, -1.25], la: [-0.29, -0.83, -0.48], ln: [0.82, 0.3, -0.49], le: [0.33, -0.3, 0.9],
    },
    // On the throw line from here to release.
    { u: 1.51, dp: [0.005, 1.016 - 0.1 * low, -1.82] },
    { u: 1.56, dp: [0.07, 1.009 - 0.08 * low, -1.98] },
    // Release in front of the right side; the arm whips straight and the wrist uncocks.
    {
      u: 1.62, pelvis: [0.04, -0.11 - 0.06 * low, -1.36], hips: [14, 10 + 6 * low, 6], chest: [16, 6 + 6 * low, 4],
      fl: [0.18, -0.86, 40, 45, 0], fr: [0.03, -1.46, 66, 12, 0],
      dp: [0.12, 1.0 - 0.06 * low, -2.12], dn: tilt(roller ? -65 : 0), dc: [5], re: [0.6, 0.6, -0.4], rg: 'bh', look: [0, 10, 0],
      lp: [-0.18, 0.89 - 0.06 * low, -1.5], la: [-0.03, -0.84, -0.55], ln: [0.97, 0.26, 0.02], le: [-0.22, -0.28, 0.93], lg: 'relax',
    },
    // Follow-through: the hand barely moves past release, then the arm swings on around to the
    // right of the chest while the chest keeps turning and settles low; the back toe drags.
    { u: 1.68, dp: [0.115, 0.99 - 0.06 * low, -2.14], re: [0.91, 0.04, 0.41] },
    { u: 1.76, dp: [0.4, 0.98 - 0.06 * low, -2.04], re: [0.2, -0.6, 0.75] },
    {
      u: 1.8, pelvis: [0.0, -0.08 - 0.05 * low, -1.42], hips: [-12, 12 + 5 * low, 8], chest: [-6, 8 + 4 * low, 4],
      fl: [0.14, -0.96, 25, 60, 0], fr: [0.03, -1.46, 45, 18, 0], dc: [10], rg: 'relax', look: [0, 8, 0],
      lp: [-0.09, 0.92 - 0.05 * low, -1.67], la: [0.25, -0.87, -0.43], ln: [0.81, 0.26, 0.53], le: [-0.7, -0.22, 0.68],
    },
    { u: 1.86, dp: [0.58, 0.96 - 0.06 * low, -1.76], dn: [0.45, 0.89, 0], re: [-0.54, -0.65, 0.54] },
    {
      u: 2.0, pelvis: [-0.03, -0.06 - 0.04 * low, -1.43], hips: [-28, 12 + 4 * low, 8], chest: [-14, 8 + 3 * low, 4],
      fl: [0.1, -1.04, 15, 70, 0], fr: [0.03, -1.46, 30, 20, 0], dp: [0.53, 0.94 - 0.06 * low, -1.48], dn: [0.39, 0.91, 0.15], dc: [10], re: [-0.71, -0.58, 0.4], look: [0, 6, 0],
      lp: [-0.03, 0.97 - 0.04 * low, -1.7], la: [0.37, -0.87, -0.32], ln: [0.6, 0.27, 0.75], le: [-0.88, -0.22, 0.42],
    },
  ];
  return new Motion(keys, { socket: 'bh' });
}

/** Standstill backhand: staggered side-on stance, a shorter reach-back, no steps. */
function backhandApproach(): Motion {
  const keys: Key[] = [
    {
      u: 0, pelvis: [0.06, -0.04, -0.04], hips: [70, 6, 0], chest: [6, 6, 0], look: [-60, 8, 0],
      fr: [0.02, -0.34, 88, 0, 0], fl: [0.12, 0.24, 75, 0, 0],
      dp: [-0.2, 1.16, -0.2], dn: UP, dg: [0.2, 0, -1], re: [0.6, -0.6, 0.2], rg: 'bh',
      lp: [-0.19, 0.99, 0.06], la: [-0.47, -0.78, -0.42], ln: [0.59, 0.36, -0.72], le: [0.62, -0.39, 0.68], lg: 'relax', lc: [0, 0],
    },
    { u: 0.25, lp: [-0.15, 0.95, 0.16], la: [-0.53, -0.84, -0.11], ln: [0.46, 0.39, -0.8], le: [0.62, -0.36, 0.7], lg: 'relax' },
    // The disc comes back in front of the chest, the elbow low and forward of it, above the off hand.
    {
      u: 0.5, dp: [-0.17, 1.07, 0.16], re: [-0.6, -0.76, -0.23],
      lp: [-0.1, 0.94, 0.22], la: [-0.52, -0.85, -0.04], ln: [0.32, 0.42, -0.85], le: [0.73, -0.36, 0.58],
    },
    {
      u: 1.0, pelvis: [0.1, -0.07, 0.04], hips: [92, 10, -5], chest: [34, 8, -2],
      dp: [-0.13, 1.11, 0.29], dg: [-0.15, 0, -1], dn: tilt(3), re: [-0.58, 0.81, 0.06], look: [-70, 10, 0],
      lp: [-0.06, 0.9, 0.27], la: [-0.56, -0.8, -0.19], ln: [0.1, 0.45, -0.89], le: [0.91, -0.35, 0.22],
    },
    { u: 1.12, re: [-0.55, 0.65, -0.5], lp: [-0.11, 0.9, 0.21], la: [-0.51, -0.82, -0.26], ln: [0.24, 0.43, -0.87], le: [0.86, -0.33, 0.39] },
    {
      u: 1.25, pelvis: [0.06, -0.08, -0.06], hips: [60, 12, -1], chest: [40, 9, 0],
      fl: [0.12, 0.24, 66, 15, 0],
      dp: [-0.2, 1.08, 0.0], dg: [0.1, 0, -1], re: [0.2, 0.6, -0.6], look: [-35, 10, 0],
      lp: [-0.2, 0.9, 0.08], la: [-0.39, -0.84, -0.37], ln: [0.55, 0.38, -0.75], le: [0.66, -0.29, 0.69], lg: 'relax',
    },
    {
      u: 1.42, pelvis: [0.02, -0.08, -0.16], hips: [32, 13, 3], chest: [30, 9, 2],
      fl: [0.12, 0.24, 52, 28, 0], fr: [0.02, -0.34, 80, 4, 0],
      dp: [-0.16, 1.03, -0.42], dg: [0.55, 0, -0.85], dn: UP, re: [0.2, 0.4, -1], look: [-10, 10, 0],
      lp: [-0.27, 0.92, -0.18], la: [-0.17, -0.86, -0.48], ln: [0.87, 0.32, -0.36], le: [0.18, -0.25, 0.95],
    },
    {
      u: 1.6, pelvis: [0.0, -0.08, -0.22], hips: [10, 14, 5], chest: [14, 9, 3],
      fl: [0.12, 0.24, 40, 40, 0], fr: [0.02, -0.34, 66, 10, 0],
      dp: [0.13, 0.98, -0.95], dg: [0.85, 0, 0.5], dn: UP, re: [0.6, 0.6, -0.4], rg: 'bh', look: [0, 10, 0],
      lp: [-0.21, 0.88, -0.38], la: [0.05, -0.88, -0.48], ln: [0.95, 0.3, 0.07], le: [-0.28, -0.22, 0.94], lg: 'relax',
    },
    // As in the drive: the arm swings on around to the right of the chest.
    { u: 1.66, dp: [0.13, 0.97, -1.0], re: [0.89, 0.13, 0.45] },
    { u: 1.74, dp: [0.38, 0.95, -0.9], re: [0.2, -0.6, 0.75] },
    {
      u: 1.8, pelvis: [-0.02, -0.07, -0.26], hips: [-12, 14, 7], chest: [-6, 8, 4],
      fl: [0.11, 0.24, 25, 55, 0], fr: [0.02, -0.34, 48, 15, 0],
      dg: [0.9, 0, 0.3], rg: 'relax', look: [0, 8, 0],
      lp: [-0.11, 0.87, -0.51], la: [0.25, -0.88, -0.4], ln: [0.81, 0.29, 0.52], le: [-0.7, -0.2, 0.69],
    },
    { u: 1.84, dp: [0.57, 0.9, -0.63], dn: [0.45, 0.89, 0], re: [-0.48, -0.65, 0.6] },
    {
      u: 2.0, pelvis: [-0.04, -0.06, -0.27], hips: [-24, 12, 7], chest: [-10, 6, 3],
      fl: [0.1, 0.25, 18, 62, 0], fr: [0.02, -0.34, 36, 18, 0], dp: [0.53, 0.85, -0.38], dg: [0.6, 0, 0.8], dn: [0.39, 0.91, 0.15], re: [-0.62, -0.62, 0.48], look: [0, 6, 0],
      lp: [-0.07, 0.86, -0.53], la: [0.36, -0.86, -0.36], ln: [0.66, 0.28, 0.7], le: [-0.83, -0.24, 0.5],
    },
  ];
  return new Motion(keys, { socket: 'bh' });
}

/** Push putt from a staggered stance: a small dip and weight shift, then a push toward the chains. */
function pushPutt(socket: 'putt' | 'thumber'): Motion {
  const keys: Key[] = [
    {
      u: 0, pelvis: [0.02, -0.05, 0.02], hips: [14, 8, 0], chest: [-6, 8, 0], look: [0, 4, 0],
      fr: [0.1, -0.22, -6, 0, 0], fl: [-0.18, 0.22, 22, 0, 0],
      dp: [0.1, 1.08, -0.36], dn: tilt(0, 4), dg: [0.2, 0, 1], re: [0.7, -0.7, 0.2], rg: 'putt',
      lp: [-0.44, 1.1, -0.32], la: dir(70, -30), ln: [0.2, -1, 0.3], le: [-0.6, -0.5, 0.6], lg: 'relax',
    },
    {
      u: 1.0, pelvis: [0.02, -0.11, 0.08], hips: [16, 10, 0], chest: [-4, 11, 0], look: [0, 4, 0],
      dp: [0.12, 0.92, -0.2], dn: tilt(0, -6), dg: [0.15, 0.2, 1], re: [0.6, -0.8, 0.4],
      lp: [-0.46, 1.06, -0.24], la: dir(75, -35), ln: [0.2, -1, 0.3], le: [-0.6, -0.5, 0.6],
    },
    {
      u: 1.3, pelvis: [0.02, -0.08, -0.02], hips: [12, 8, 0], chest: [-6, 8, 0],
      dp: [0.12, 1.0, -0.42], dn: tilt(0, 0), dg: [0.15, 0.1, 1], re: [0.6, -0.8, 0.2],
    },
    {
      u: 1.55, pelvis: [0.02, -0.04, -0.12], hips: [8, 5, 0], chest: [-6, 5, 0],
      fl: [-0.18, 0.22, 22, 22, 0],
      dp: [0.13, 1.05, -0.74], dn: tilt(0, 4), dg: [0.1, 0, 1], re: [0.5, -0.8, 0.1], rg: 'putt',
      lp: [-0.46, 1.06, -0.2], lg: 'relax',
    },
    {
      u: 1.75, pelvis: [0.02, -0.02, -0.16], hips: [6, 4, 0], chest: [-6, 3, 0],
      fl: [-0.18, 0.22, 22, 40, 0],
      dp: [0.13, 1.2, -0.84], dn: tilt(0, -20), dg: [0.0, -0.3, 1], re: [0.5, -0.8, 0.0], rg: 'open', look: [0, 0, 0],
    },
    {
      u: 2.0, pelvis: [0.02, -0.02, -0.17], hips: [6, 4, 0], chest: [-6, 2, 0],
      fl: [-0.18, 0.22, 22, 46, 0],
      dp: [0.13, 1.28, -0.84], dn: tilt(0, -35), dg: [0.0, -0.5, 1], re: [0.5, -0.8, 0.0], look: [0, -2, 0],
    },
  ];
  return new Motion(keys, { socket });
}

/* ───────────────────────────── Forehand ───────────────────────────── */

/** Forehand: open stance, the arm draws back low at the right hip, the elbow leads, the wrist snaps. */
function forehand(step: boolean, roller: boolean): Motion {
  const st = step ? 1 : 0;
  const low = roller ? 1 : 0;
  const keys: Key[] = [
    {
      u: 0, pelvis: [0, -0.03, 0], hips: [0, 4, 0], chest: [0, 4, 0], look: [0, 6, 0],
      fr: [0.13, -0.12, -8, 0, 0], fl: [-0.13, -0.08, 8, 0, 0],
      dp: [0.3, 1.02, -0.32], dn: UP, dg: [-0.2, 0, 1], re: [0.49, 0.05, 0.87], rg: 'fh',
      lp: [-0.24, 1.0, -0.12], la: dir(-20, -40), ln: [1, 0, 0], le: [-0.5, -0.8, 0.4], lg: 'relax',
    },
    // A short crow hop onto the right foot for the drive.
    ...(step
      ? ([
          { u: 0.3, fl: [-0.1, -0.4, 6, 10, 0.06], pelvis: [0.02, -0.03, -0.28], hips: [-8, 5, 0] },
          { u: 0.45, fl: [-0.12, -0.6, 4, 0, 0], fr: [0.13, -0.24, -10, 20, 0], pelvis: [0.0, -0.05, -0.5] },
          { u: 0.65, fr: [0.18, -0.9, -22, 10, 0.06], pelvis: [0.06, -0.07, -0.72], hips: [-24, 7, 3] },
        ] as Key[])
      : []),
    {
      u: 0.8, fr: [0.14 + 0.06 * st, -0.12 - 1.1 * st, -22, 0, 0], fl: [-0.18 - 0.02 * st, 0.14 - 0.75 * st, 10, 0, 0],
      pelvis: [0.05, -0.06 - 0.04 * low, 0.02 - 0.88 * st], hips: [-32, 6 + 5 * low, 4], chest: [-22, 5 + 4 * low, 4],
      dp: [0.42, 0.98 - 0.12 * low, 0.05 - 0.7 * st], dg: [-0.3, 0, -1], dn: tilt(roller ? 20 : 0), re: [0.56, 0.5, 0.65],
      lp: [-0.38, 1.12, -0.3 - 0.75 * st], la: dir(20, -20), ln: [0.3, -1, 0], le: [-0.8, -0.5, 0.2], lg: 'open', look: [0, 8, 0],
    },
    // Coiled: shoulders turned right, the disc back by the right hip, wrist cocked.
    {
      u: 1.0, pelvis: [0.06, -0.07 - 0.05 * low, 0.04 - 0.9 * st], hips: [-42, 7 + 6 * low, 5], chest: [-30, 5 + 5 * low, 5],
      dp: [0.44, 0.92 - 0.1 * low, 0.5 - 0.82 * st], dg: [-0.5, 0, -0.85], re: [0.17, 0.44, 0.88],
      lp: [-0.4, 1.12, -0.36 - 0.75 * st], le: [-0.2, -0.95, 0.2], look: [10, 8, 0],
    },
    { u: 1.15, re: [0.85, 0.25, -0.45] },
    // Hips turn first; the elbow leads by the hip; the forearm lags.
    {
      u: 1.3, pelvis: [0.04, -0.1 - 0.05 * low, -0.04 - 0.88 * st], hips: [-8, 11 + 6 * low, 3], chest: [-26, 9 + 5 * low, 3],
      fl: [-0.18 - 0.02 * st, 0.14 - 0.75 * st, 8, 15, 0],
      dp: [0.46, 0.94 - 0.16 * low, -0.02 - 0.86 * st], dg: [-0.9, 0, -0.3], re: [0, 0.29, -0.96],
      lp: [-0.38, 1.08, -0.1 - 0.75 * st], le: [-0.5, -0.6, -0.6], look: [0, 8, 0],
    },
    // Wrist snaps through at release in front of the right hip.
    {
      u: 1.6, pelvis: [0.02, -0.1 - 0.05 * low, -0.1 - 0.9 * st], hips: [12, 12 + 6 * low, 0], chest: [6, 9 + 5 * low, 0],
      fl: [-0.18 - 0.02 * st, 0.14 - 0.75 * st, 10, 30, 0],
      dp: [0.36, 0.95 - 0.08 * low, -0.6 - 0.9 * st], dg: [-0.6, 0, 0.8], dn: tilt(roller ? 60 : 0), re: [0.4, -0.7, -0.4], rg: 'fh',
      lp: [-0.34, 1.02, 0.05 - 0.75 * st], la: dir(-40, -40), lg: 'relax', look: [0, 8, 0],
    },
    // The drive releases here: the elbow pole is pinned so the release pose does not move. The
    // value comes from the keys either side of release; release-pole.test re-derives it.
    { u: 1.62, re: [0.41405, -0.6981, -0.4056] },
    // Follow-through across the body, palm up.
    {
      u: 1.8, pelvis: [0.0, -0.09 - 0.04 * low, -0.13 - 0.92 * st], hips: [28, 12 + 5 * low, -2], chest: [18, 8 + 4 * low, -2],
      fl: [-0.16 - 0.02 * st, 0.12 - 0.78 * st, 12, 45, 0],
      dp: [0.12, 1.0 - 0.1 * low, -0.85 - 0.9 * st], dg: [0.2, 0, 1], re: [0.5, -0.6, -0.6], rg: 'relax', look: [0, 6, 0],
    },
    {
      u: 2.0, pelvis: [-0.02, -0.08 - 0.03 * low, -0.14 - 0.92 * st], hips: [36, 11 + 4 * low, -3], chest: [22, 7 + 3 * low, -3],
      fl: [-0.14 - 0.02 * st, 0.1 - 0.8 * st, 15, 55, 0],
      dp: [-0.06, 1.06, -0.9 - 0.9 * st], dg: [0.5, 0, 0.85], re: [0.6, -0.5, -0.6], look: [0, 4, 0],
    },
  ];
  return new Motion(keys, { socket: 'fh' });
}

/** Flick putt: a small forehand from a square stance. */
function flickPutt(): Motion {
  const keys: Key[] = [
    {
      u: 0, pelvis: [0.02, -0.06, 0.02], hips: [-6, 9, 0], chest: [-4, 8, 0], look: [0, 4, 0],
      fr: [0.18, -0.12, -10, 0, 0], fl: [-0.16, 0.06, 10, 0, 0],
      dp: [0.36, 0.98, -0.3], dn: UP, dg: [-0.3, 0, 1], re: [0.47, 0.1, 0.87], rg: 'fh',
      lp: [-0.3, 1.0, -0.1], la: dir(-10, -40), ln: [1, 0, 0], le: [-0.6, -0.7, 0.3], lg: 'relax',
    },
    { u: 1.0, pelvis: [0.03, -0.1, 0.04], hips: [-16, 11, 2], chest: [-12, 10, 2], dp: [0.42, 0.94, -0.05], dg: [-0.4, 0, -0.9], re: [0.36, 0.38, 0.85] },
    { u: 1.18, re: [0.59, -0.18, 0.79] },
    { u: 1.35, pelvis: [0.02, -0.09, -0.04], hips: [-6, 10, 1], chest: [-6, 9, 1], dp: [0.42, 0.98, -0.42], dg: [-0.9, 0, -0.2], re: [0.6, 0.08, 0.79] },
    { u: 1.45, re: [0.53, -0.4, 0.75] },
    { u: 1.55, pelvis: [0.01, -0.07, -0.08], hips: [4, 9, 0], chest: [0, 8, 0], fl: [-0.16, 0.06, 10, 18, 0], dp: [0.34, 1.02, -0.72], dg: [-0.6, 0, 0.8], re: [0.3, -0.8, -0.3], rg: 'fh' },
    { u: 1.8, pelvis: [0.0, -0.06, -0.1], hips: [8, 8, 0], chest: [6, 7, 0], fl: [-0.16, 0.06, 10, 26, 0], dp: [0.2, 1.08, -0.86], dg: [0.2, 0, 1], rg: 'relax' },
    { u: 2.0, pelvis: [0.0, -0.06, -0.1], hips: [10, 8, 0], chest: [8, 6, 0], dp: [0.12, 1.12, -0.86], dg: [0.4, 0, 0.9] },
  ];
  return new Motion(keys, { socket: 'fh' });
}

/* ───────────────────────────── Overhand ───────────────────────────── */

/** Tomahawk and thumber: a step with the left foot, the arm cocked high, then over the top. */
function overhand(thumber: boolean, step: boolean): Motion {
  const st = step ? 1 : 0;
  // Disc stands near vertical; a tomahawk's top faces the head, a thumber's faces away.
  const n = (yaw: number): V3 => (thumber ? dir(yaw - 90, 0) : dir(yaw + 90, 0));
  const keys: Key[] = [
    {
      u: 0, pelvis: [0, -0.02, 0], hips: [0, 3, 0], chest: [0, 3, 0], look: [0, 4, 0],
      fr: [0.13, 0.02, -8, 0, 0], fl: [-0.12, -0.1, 8, 0, 0],
      dp: [0.24, 1.2, -0.36], dn: n(0), dg: [0, -1, 0.3], re: [-0.55, -0.8, -0.23], rg: thumber ? 'thumber' : 'fh',
      lp: [-0.24, 1.05, -0.15], la: dir(-20, -40), ln: [1, 0, 0], le: [-0.6, -0.8, 0.3], lg: 'relax',
    },
    { u: 0.25, dp: thumber ? [0.36, 1.4, -0.42] : [0.3, 1.45, -0.28], re: [-0.3, -0.9, -0.2] },
    { u: 0.4, dp: thumber ? [0.5, 1.58, -0.12] : [0.36, 1.62, -0.14] },
    {
      u: 0.55, fl: [-0.1, -0.35 - 0.12 * st, 10, 0, 0.06 * st], pelvis: [0.03, -0.03, -0.12 - 0.08 * st], hips: [-30, 4, 0], chest: [-14, 2, 0],
      dp: [0.3, 1.7, 0.05], re: [0.66, -0.59, -0.47],
    },
    { u: 0.8, re: [0.59, 0.33, -0.74] },
    // Cocked: left side to the target, the disc high behind the right shoulder.
    {
      u: 1.0, fl: [-0.12, -0.5 - 0.14 * st, 15, 0, 0], fr: [0.14, 0.02, -50, 0, 0],
      pelvis: [0.06, -0.05, -0.12 - 0.08 * st], hips: [-55, 6, -6], chest: [-28, -4, -8],
      dp: [0.36, 1.78, 0.28], dn: n(-40), dg: [0.2, -1, 0.3], re: [0.0, 0.9, -0.45],
      lp: [-0.3, 1.45, -0.6 - 0.2 * st], la: dir(0, 10), ln: [0, -1, 0], le: [-0.6, -0.6, 0.4], lg: 'open', look: [10, 0, 0],
    },
    { u: 1.15, re: [-0.22, 0.59, -0.78] },
    // Elbow leads high and forward.
    {
      u: 1.3, pelvis: [0.04, -0.06, -0.24 - 0.12 * st], hips: [-20, 8, -2], chest: [-26, -2, -6],
      fr: [0.14, 0.02, -40, 14, 0],
      dp: [0.36, 1.9, -0.02 - 0.25 * st], dn: n(-20), dg: [0.4, -1, 0.5], re: [-0.44, 0.18, -0.88],
      lp: [-0.33, 1.08, -0.57 - 0.12 * st], le: [-0.91, -0.33, -0.24], look: [0, 2, 0],
    },
    { u: 1.45, re: [0.11, -0.39, -0.91] },
    // Release above and ahead of the head.
    {
      u: 1.6, pelvis: [0.02, -0.06, -0.36 - 0.14 * st], hips: [6, 16, 0], chest: [0, 14, -2],
      fr: [0.14, 0.02, -24, 30, 0],
      dp: [0.28, 1.95, -0.88 - 0.12 * st], dn: n(0), dg: [0.1, -1, 0.6], re: [0.6, 0.5, -0.4],
      lp: [-0.3, 1.0, -0.2 - 0.2 * st], la: dir(-30, -40), lg: 'relax', look: [0, 0, 0],
    },
    // The arm comes down across the front of the body, elbow forward; the torso bends forward.
    {
      u: 1.85, pelvis: [0.0, -0.1, -0.4 - 0.27 * st], hips: [18, 22, 2], chest: [10, 16, 0],
      fr: [0.13, 0.0, -14, 50, 0],
      dp: [thumber ? -0.08 : -0.3, (thumber ? 0.7 : 0.8) - 0.19 * st, (thumber ? -0.89 : -0.8) - 0.27 * st],
      dn: dir(0, 60), dg: [0.4, 0.3, 0.8], re: [0.14, -0.72, -0.68], rg: 'relax', look: [0, 10, 0],
    },
    {
      u: 2.0, pelvis: [-0.01, -0.1, -0.41 - 0.27 * st], hips: [22, 24, 2], chest: [12, 18, 0],
      fr: [0.12, -0.02, -10, 55, 0],
      dp: [thumber ? -0.02 : -0.29, (thumber ? 0.63 : 0.75) - 0.16 * st, (thumber ? -0.75 : -0.62) - 0.27 * st],
      dg: [0.5, 0.3, 0.7], re: [-0.03, -0.78, -0.62],
    },
  ];
  return new Motion(keys, { socket: thumber ? 'thumber' : 'fh' });
}

/* ───────────────────────────── Table ───────────────────────────── */

const THROWS = new Map<string, Motion>();
const reg = (style: ThrowStyle, shot: ShotType, m: Motion) => THROWS.set(`${style}:${shot}`, m);
reg('backhand', 'drive', backhandDrive(false));
reg('backhand', 'roller', backhandDrive(true));
reg('backhand', 'approach', backhandApproach());
reg('backhand', 'putt', pushPutt('putt'));
reg('forehand', 'drive', forehand(true, false));
reg('forehand', 'approach', forehand(false, false));
reg('forehand', 'roller', forehand(true, true));
reg('forehand', 'putt', flickPutt());
reg('tomahawk', 'drive', overhand(false, true));
reg('tomahawk', 'approach', overhand(false, false));
reg('tomahawk', 'roller', overhand(false, true));
reg('tomahawk', 'putt', pushPutt('putt'));
reg('thumber', 'drive', overhand(true, true));
reg('thumber', 'approach', overhand(true, false));
reg('thumber', 'roller', overhand(true, true));
reg('thumber', 'putt', pushPutt('putt'));

export function throwMotion(style: ThrowStyle, shot: ShotType): Motion {
  return THROWS.get(`${style}:${shot}`)!;
}
