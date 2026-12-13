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

/** Backhand drive with an x-step: right foot, left foot crossing behind, right foot plants. */
function backhandDrive(roller: boolean): Motion {
  const low = roller ? 1 : 0;
  const keys: Key[] = [
    {
      u: 0, pelvis: [0, -0.02, 0], hips: [0, 3, 0], chest: [0, 4, 0], look: [0, 6, 0],
      fr: [0.12, -0.1, -5, 0, 0], fl: [-0.12, -0.02, 6, 0, 0],
      dp: [0.04, 1.2, -0.34], dn: UP, dc: [0], re: [0.8, -0.6, 0.3], rg: 'bh',
      lp: [-0.13, 1.19, -0.32], la: [0.25, 0.05, -1], ln: [1, 0, 0], le: [-0.7, -0.7, 0.3], lg: 'cup',
    },
    // Step one: right foot forward.
    { u: 0.12, fr: [0.12, -0.18, 0, 8, 0.04], pelvis: [0.02, -0.02, -0.08] },
    {
      u: 0.26, fr: [0.1, -0.5, 18, 0, 0], fl: [-0.1, -0.06, 12, 18, 0], pelvis: [0.06, -0.03, -0.3], hips: [22, 5, 0], chest: [6, 4, 0],
      dp: [-0.04, 1.18, -0.64], look: [-10, 6, 0],
    },
    // Step two: left foot crosses behind.
    { u: 0.4, fl: [0.06, -0.5, 50, 18, 0.07], pelvis: [0.1, -0.03, -0.52], hips: [50, 6, 0] },
    {
      u: 0.55, fl: [0.2, -0.86, 78, 0, 0], fr: [0.1, -0.5, 30, 14, 0], pelvis: [0.14, -0.05, -0.74], hips: [72, 7, -2], chest: [14, 5, 0],
      dp: [-0.18, 1.2, -0.86], look: [-40, 6, 0],
      lp: [-0.2, 1.2, -1.04], la: [-0.3, 0, -1], ln: [0.6, -0.2, 0.2], le: [-0.4, -0.8, 0.4], lg: 'cup',
    },
    // Step three: right foot plants, toes pointing off the target line.
    { u: 0.68, fr: [0.07, -1.0, 70, 10, 0.06], pelvis: [0.15, -0.07, -0.92], hips: [92, 8, -4] },
    {
      u: 0.82, fr: [0.03, -1.46, 96, 0, 0], fl: [0.2, -0.86, 80, 0, 0], pelvis: [0.16, -0.09 - 0.03 * low, -1.03], hips: [104, 8 + 4 * low, -6], chest: [30, 6, 0],
      dp: [-0.12, 1.16 - 0.05 * low, -0.6], dn: tilt(roller ? -15 : 0), dc: [0], re: [-0.2, 0.7, 0.2],
      lp: [-0.15, 1.32, -1.55], la: dir(10, -10), ln: [0, -1, 0], le: [-0.8, -0.3, 0.2], lg: 'open', look: [-60, 8, 0],
    },
    // Top of the reach-back: shoulders turned away, weight on the back foot, arm long.
    {
      u: 1.0, pelvis: [0.17, -0.1 - 0.04 * low, -1.0], hips: [110, 8 + 5 * low, -7], chest: [46, 6 + 4 * low, -2],
      dp: [0.02, 1.13 - 0.08 * low, -0.22], dn: tilt(roller ? -20 : 3), dc: [-10], re: [-0.3, 0.8, 0.3],
      lp: [-0.05, 1.36, -1.62], la: dir(0, -8), ln: [0, -1, 0], le: [-0.8, -0.2, 0.3], look: [-70, 10, 0],
    },
    // Hips lead; the disc stays back.
    {
      u: 1.22, pelvis: [0.12, -0.11 - 0.05 * low, -1.16], hips: [76, 9 + 6 * low, -2], chest: [50, 7 + 4 * low, 0],
      fl: [0.2, -0.86, 70, 18, 0], fr: [0.03, -1.46, 92, 0, 0],
      dp: [-0.14, 1.1 - 0.1 * low, -0.56], dc: [-35], re: [0.2, 0.6, -0.6],
      lp: [-0.25, 1.3, -1.5], le: [-0.9, -0.4, 0.2], look: [-40, 10, 0],
    },
    // The elbow leads; the disc pulls across the chest, close in, wrist cocked.
    {
      u: 1.42, pelvis: [0.08, -0.11 - 0.06 * low, -1.28], hips: [40, 10 + 6 * low, 3], chest: [36, 7 + 5 * low, 2],
      fl: [0.19, -0.86, 55, 30, 0], fr: [0.03, -1.46, 82, 6, 0],
      dp: [-0.12, 1.06 - 0.14 * low, -1.24], dn: tilt(roller ? -40 : 2), dc: [-55], re: [0.2, 0.4, -1],
      lp: [-0.45, 1.2, -1.15], la: dir(70, -20), ln: [0.3, -1, 0.5], le: [-0.6, -0.6, 0.6], look: [-12, 10, 0],
    },
    // Release in front of the right side; the arm whips straight and the wrist uncocks.
    {
      u: 1.62, pelvis: [0.04, -0.11 - 0.06 * low, -1.36], hips: [14, 10 + 6 * low, 6], chest: [16, 6 + 6 * low, 4],
      fl: [0.18, -0.86, 40, 45, 0], fr: [0.03, -1.46, 66, 12, 0],
      dp: [0.12, 1.0 - 0.06 * low, -2.12], dn: tilt(roller ? -65 : 0), dc: [5], re: [0.6, 0.6, -0.4], rg: 'bh',
      lp: [-0.5, 1.15, -1.0], la: dir(110, -30), ln: [0.4, -1, 0.6], le: [-0.4, -0.7, 0.7], lg: 'relax', look: [0, 10, 0],
    },
    // Follow-through carries past release, wrapping across the body; the back toe drags.
    {
      u: 1.8, pelvis: [0.0, -0.08 - 0.05 * low, -1.42], hips: [-12, 12 + 5 * low, 8], chest: [-6, 8 + 4 * low, 4],
      fl: [0.14, -0.96, 25, 60, 0], fr: [0.03, -1.46, 45, 18, 0],
      dp: [-0.05, 1.08 - 0.06 * low, -1.95], dc: [20], re: [0.7, 0.5, -0.4], rg: 'relax',
      lp: [-0.45, 1.12, -0.95], look: [0, 8, 0],
    },
    {
      u: 2.0, pelvis: [-0.03, -0.06 - 0.04 * low, -1.43], hips: [-28, 12 + 4 * low, 8], chest: [-14, 8 + 3 * low, 4],
      fl: [0.1, -1.04, 15, 70, 0], fr: [0.03, -1.46, 30, 20, 0],
      dp: [-0.3, 1.2, -1.7], dc: [30], re: [0.6, 0.4, -0.6],
      lp: [-0.42, 1.1, -1.0], look: [0, 6, 0],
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
      lp: [-0.32, 1.15, -0.22], la: dir(70), ln: [0.2, 0, -1], le: [-0.6, -0.8, 0.3], lg: 'cup',
    },
    {
      u: 1.0, pelvis: [0.1, -0.07, 0.04], hips: [92, 10, -5], chest: [34, 8, -2],
      dp: [-0.08, 1.12, 0.3], dg: [-0.15, 0, -1], dn: tilt(3), re: [-0.3, 0.8, 0.3],
      lp: [-0.1, 1.32, -0.55], la: dir(0, -8), ln: [0, -1, 0], le: [-0.8, -0.2, 0.3], lg: 'open', look: [-70, 10, 0],
    },
    {
      u: 1.25, pelvis: [0.06, -0.08, -0.06], hips: [60, 12, -1], chest: [40, 9, 0],
      fl: [0.12, 0.24, 66, 15, 0],
      dp: [-0.2, 1.08, 0.0], dg: [0.1, 0, -1], re: [0.2, 0.6, -0.6],
      lp: [-0.3, 1.28, -0.45], look: [-35, 10, 0],
    },
    {
      u: 1.42, pelvis: [0.02, -0.08, -0.16], hips: [32, 13, 3], chest: [30, 9, 2],
      fl: [0.12, 0.24, 52, 28, 0], fr: [0.02, -0.34, 80, 4, 0],
      dp: [-0.16, 1.03, -0.42], dg: [0.55, 0, -0.85], dn: UP, re: [0.2, 0.4, -1],
      lp: [-0.45, 1.18, -0.2], la: dir(70, -20), ln: [0.3, -1, 0.5], look: [-10, 10, 0],
    },
    {
      u: 1.6, pelvis: [0.0, -0.08, -0.22], hips: [10, 14, 5], chest: [14, 9, 3],
      fl: [0.12, 0.24, 40, 40, 0], fr: [0.02, -0.34, 66, 10, 0],
      dp: [0.13, 0.98, -0.95], dg: [0.85, 0, 0.5], dn: UP, re: [0.6, 0.6, -0.4], rg: 'bh',
      lp: [-0.48, 1.13, -0.1], la: dir(110, -30), ln: [0.4, -1, 0.6], lg: 'relax', look: [0, 10, 0],
    },
    {
      u: 1.8, pelvis: [-0.02, -0.07, -0.26], hips: [-12, 14, 7], chest: [-6, 8, 4],
      fl: [0.11, 0.24, 25, 55, 0], fr: [0.02, -0.34, 48, 15, 0],
      dp: [-0.05, 1.02, -1.1], dg: [0.9, 0, 0.3], re: [0.7, 0.5, -0.4], rg: 'relax', look: [0, 8, 0],
    },
    {
      u: 2.0, pelvis: [-0.04, -0.06, -0.27], hips: [-24, 12, 7], chest: [-10, 6, 3],
      fl: [0.1, 0.25, 18, 62, 0], fr: [0.02, -0.34, 36, 18, 0],
      dp: [-0.3, 1.1, -1.0], dg: [0.6, 0, 0.8], re: [0.6, 0.4, -0.6], look: [0, 6, 0],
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
      dp: [0.3, 1.02, -0.32], dn: UP, dg: [-0.2, 0, 1], re: [0.6, -0.7, 0.6], rg: 'fh',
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
      dp: [0.42, 0.98 - 0.12 * low, 0.05 - 0.7 * st], dg: [-0.3, 0, -1], dn: tilt(roller ? 20 : 0), re: [0.3, -0.7, 0.6],
      lp: [-0.38, 1.12, -0.3 - 0.75 * st], la: dir(20, -20), ln: [0.3, -1, 0], le: [-0.8, -0.5, 0.2], lg: 'open', look: [0, 8, 0],
    },
    // Coiled: shoulders turned right, the disc back by the right hip, wrist cocked.
    {
      u: 1.0, pelvis: [0.06, -0.07 - 0.05 * low, 0.04 - 0.9 * st], hips: [-42, 7 + 6 * low, 5], chest: [-30, 5 + 5 * low, 5],
      dp: [0.44, 0.92 - 0.1 * low, 0.5 - 0.82 * st], dg: [-0.5, 0, -0.85], re: [0.2, -0.8, 0.6],
      lp: [-0.4, 1.12, -0.36 - 0.75 * st], look: [10, 8, 0],
    },
    // Hips turn first; the elbow leads by the hip; the forearm lags.
    {
      u: 1.3, pelvis: [0.04, -0.1 - 0.05 * low, -0.04 - 0.88 * st], hips: [-8, 11 + 6 * low, 3], chest: [-26, 9 + 5 * low, 3],
      fl: [-0.18 - 0.02 * st, 0.14 - 0.75 * st, 8, 15, 0],
      dp: [0.46, 0.94 - 0.16 * low, -0.02 - 0.86 * st], dg: [-0.9, 0, -0.3], re: [0.1, -0.6, -0.9],
      lp: [-0.38, 1.08, -0.1 - 0.75 * st], look: [0, 8, 0],
    },
    // Wrist snaps through at release in front of the right hip.
    {
      u: 1.6, pelvis: [0.02, -0.1 - 0.05 * low, -0.1 - 0.9 * st], hips: [12, 12 + 6 * low, 0], chest: [6, 9 + 5 * low, 0],
      fl: [-0.18 - 0.02 * st, 0.14 - 0.75 * st, 10, 30, 0],
      dp: [0.36, 0.95 - 0.08 * low, -0.6 - 0.9 * st], dg: [-0.6, 0, 0.8], dn: tilt(roller ? 60 : 0), re: [0.4, -0.7, -0.4], rg: 'fh',
      lp: [-0.34, 1.02, 0.05 - 0.75 * st], la: dir(-40, -40), lg: 'relax', look: [0, 8, 0],
    },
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
      dp: [0.36, 0.98, -0.3], dn: UP, dg: [-0.3, 0, 1], re: [0.5, -0.8, 0.4], rg: 'fh',
      lp: [-0.3, 1.0, -0.1], la: dir(-10, -40), ln: [1, 0, 0], le: [-0.6, -0.7, 0.3], lg: 'relax',
    },
    { u: 1.0, pelvis: [0.03, -0.1, 0.04], hips: [-16, 11, 2], chest: [-12, 10, 2], dp: [0.42, 0.94, -0.05], dg: [-0.4, 0, -0.9], re: [0.3, -0.8, 0.5] },
    { u: 1.35, pelvis: [0.02, -0.09, -0.04], hips: [-6, 10, 1], chest: [-6, 9, 1], dp: [0.42, 0.98, -0.42], dg: [-0.9, 0, -0.2], re: [0.2, -0.8, -0.5] },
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
      dp: [0.26, 1.3, -0.2], dn: n(0), dg: [0, -1, 0.3], re: [0.8, -0.6, 0.4], rg: thumber ? 'thumber' : 'fh',
      lp: [-0.24, 1.05, -0.15], la: dir(-20, -40), ln: [1, 0, 0], le: [-0.6, -0.8, 0.3], lg: 'relax',
    },
    {
      u: 0.55, fl: [-0.1, -0.35 - 0.12 * st, 10, 0, 0.06 * st], pelvis: [0.03, -0.03, -0.12 - 0.08 * st], hips: [-30, 4, 0], chest: [-14, 2, 0],
      dp: [0.3, 1.7, 0.05], re: [0.9, 0.1, 0.4],
    },
    // Cocked: left side to the target, the disc high behind the right shoulder.
    {
      u: 1.0, fl: [-0.12, -0.5 - 0.14 * st, 15, 0, 0], fr: [0.14, 0.02, -50, 0, 0],
      pelvis: [0.06, -0.05, -0.12 - 0.08 * st], hips: [-55, 6, -6], chest: [-28, -4, -8],
      dp: [0.36, 1.78, 0.28], dn: n(-40), dg: [0.2, -1, 0.3], re: [0.7, 0.6, 0.5],
      lp: [-0.3, 1.45, -0.6 - 0.2 * st], la: dir(0, 10), ln: [0, -1, 0], le: [-0.6, -0.6, 0.4], lg: 'open', look: [10, 0, 0],
    },
    // Elbow leads high and forward.
    {
      u: 1.3, pelvis: [0.04, -0.06, -0.24 - 0.12 * st], hips: [-20, 8, -2], chest: [-26, -2, -6],
      fr: [0.14, 0.02, -40, 14, 0],
      dp: [0.36, 1.9, -0.02 - 0.25 * st], dn: n(-20), dg: [0.4, -1, 0.5], re: [0.5, 0.8, -0.4],
      lp: [-0.32, 1.2, -0.4 - 0.2 * st], look: [0, 2, 0],
    },
    // Release above and ahead of the head.
    {
      u: 1.6, pelvis: [0.02, -0.06, -0.36 - 0.14 * st], hips: [6, 16, 0], chest: [0, 14, -2],
      fr: [0.14, 0.02, -24, 30, 0],
      dp: [0.28, 1.95, -0.88 - 0.12 * st], dn: n(0), dg: [0.1, -1, 0.6], re: [0.6, 0.5, -0.4],
      lp: [-0.3, 1.0, -0.2 - 0.2 * st], la: dir(-30, -40), lg: 'relax', look: [0, 0, 0],
    },
    // The arm comes down across the body; the torso bends forward.
    {
      u: 1.85, pelvis: [0.0, -0.1, -0.4 - 0.27 * st], hips: [18, 22, 2], chest: [10, 16, 0],
      fr: [0.13, 0.0, -14, 50, 0],
      dp: [-0.02, 1.15, -0.82 - 0.3 * st], dn: dir(0, 60), dg: [0.4, 0.3, 0.8], re: [0.7, 0.4, 0.2], rg: 'relax', look: [0, 10, 0],
    },
    {
      u: 2.0, pelvis: [-0.01, -0.1, -0.41 - 0.27 * st], hips: [22, 24, 2], chest: [12, 18, 0],
      fr: [0.12, -0.02, -10, 55, 0],
      dp: [-0.18, 1.0, -0.72 - 0.3 * st], dg: [0.5, 0.3, 0.7], re: [0.7, 0.3, 0.4],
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
