/**
 * Clips: the six built in (idle, celebrate, fist pump, dejected, shrug, wave) and every id in the
 * reaction library (reactions.ts, reactions-clips.ts), built on first use. Times are seconds.
 */
import type { CharacterClip } from '../../core/types';
import { at } from './clips-base';
import { Motion, type Key } from './motion';
import { buildReaction } from './reactions-clips';

const idle = new Motion([
  at(0),
  at(1.1, { pelvis: [0.012, -0.016, 0.004], hips: [-2, 0, 1.2], chest: [2, 0.5, -0.8], look: [5, 3, 0],
    rp: [0.215, 0.885, 0.015], lp: [-0.215, 0.89, 0.025] }),
  at(2.0, { pelvis: [0.014, -0.017, 0.004], hips: [-2.5, 0.5, 1.5], chest: [3, 1.5, -1], look: [9, 5, 1] }),
  at(3.0, { pelvis: [0.004, -0.015, 0.006], hips: [-1, 0, 0.6], chest: [1, 1, -0.3], look: [2, 5, 0] }),
  at(4.0),
], { loop: true });

const wave = new Motion([
  at(0, { rp: [0.33, 1.6, -0.04], ra: [0.15, 1, -0.05], rn: [0.05, 0, -1], re: [0.6, -1, 0.3], rg: 'open', look: [-4, -2, 0], chest: [-4, -1, 2] }),
  at(0.3, { rp: [0.43, 1.58, -0.05], ra: [0.5, 1, -0.05], rn: [0.1, -0.15, -1], re: [0.6, -1, 0.3], rg: 'open', look: [-4, -2, 0], chest: [-4, -1, 2] }),
  at(0.6, { rp: [0.33, 1.6, -0.04], ra: [0.15, 1, -0.05], rn: [0.05, 0, -1], re: [0.6, -1, 0.3], rg: 'open', look: [-4, -2, 0], chest: [-4, -1, 2] }),
  at(0.9, { rp: [0.25, 1.6, -0.04], ra: [-0.25, 1, -0.05], rn: [0.0, 0.1, -1], re: [0.6, -1, 0.3], rg: 'open', look: [-4, -2, 0], chest: [-4, -1, 2] }),
  at(1.2, { rp: [0.33, 1.6, -0.04], ra: [0.15, 1, -0.05], rn: [0.05, 0, -1], re: [0.6, -1, 0.3], rg: 'open', look: [-4, -2, 0], chest: [-4, -1, 2] }),
], { loop: true });

const armsUp = (y: number, spread: number): Partial<Key> => ({
  rp: [0.22 + spread, y, -0.06], ra: [0.25, 1, 0], rn: [0, 0, -1], re: [1, -0.4, 0.2], rg: 'fist',
  lp: [-0.22 - spread, y, -0.06], la: [-0.25, 1, 0], ln: [0, 0, -1], le: [-1, -0.4, 0.2], lg: 'fist',
});
const celebrate = new Motion([
  at(0),
  at(0.28, { pelvis: [0, -0.07, 0.01], chest: [0, 8, 0], look: [0, 10, 0],
    rp: [0.2, 1.05, -0.16], ra: [0, 0.3, -1], rn: [-1, 0, 0], re: [0.4, -1, 0.5], rg: 'fist',
    lp: [-0.2, 1.05, -0.16], la: [0, 0.3, -1], ln: [1, 0, 0], le: [-0.4, -1, 0.5], lg: 'fist' }),
  at(0.62, { pelvis: [0, 0.0, 0], chest: [0, -8, 0], look: [0, -18, 0], fr: [0.13, -0.12, -8, 22, 0], fl: [-0.13, -0.12, 8, 22, 0], ...armsUp(2.02, 0.2) }),
  at(0.95, { pelvis: [0, -0.03, 0], chest: [0, -4, 0], look: [0, -12, 0], ...armsUp(1.86, 0.17) }),
  at(1.25, { pelvis: [0, 0.0, 0], chest: [0, -8, 0], look: [0, -18, 0], fr: [0.13, -0.12, -8, 18, 0], fl: [-0.13, -0.12, 8, 18, 0], ...armsUp(2.02, 0.22) }),
  at(1.6, { pelvis: [0, -0.03, 0], chest: [0, -3, 0], look: [0, -8, 0], ...armsUp(1.86, 0.18) }),
  at(2.2, { pelvis: [0, -0.02, 0], chest: [0, 0, 0], look: [0, 0, 0],
    rp: [0.24, 1.0, -0.05], ra: [0.2, -1, -0.3], rn: [-1, 0, 0], re: [0.4, -0.4, 1], rg: 'fist',
    lp: [-0.24, 1.0, -0.05], la: [-0.2, -1, -0.3], ln: [1, 0, 0], le: [-0.4, -0.4, 1], lg: 'fist' }),
  at(2.8),
]);

const fistPump = new Motion([
  at(0),
  at(0.25, { rp: [0.25, 1.34, -0.2], ra: [-0.2, 0.6, -0.5], rn: [-0.6, 0, 0.4], re: [0.3, -1, 0.3], rg: 'fist', chest: [-6, -2, 0], look: [-4, -2, 0] }),
  at(0.5, { pelvis: [0, -0.06, 0.01], chest: [-10, 10, 0], look: [-6, 14, 0], rp: [0.2, 1.02, -0.12], ra: [-0.3, 0.6, -0.6], rn: [-0.6, 0, 0.4], re: [0.4, -0.2, 1], rg: 'fist' }),
  at(0.72, { pelvis: [0, -0.05, 0.01], chest: [-8, 8, 0], look: [-5, 10, 0], rp: [0.22, 1.08, -0.14], ra: [-0.3, 0.6, -0.6], rn: [-0.6, 0, 0.4], re: [0.4, -0.2, 1], rg: 'fist' }),
  at(0.92, { pelvis: [0, -0.02, 0.01], chest: [-6, 2, 0], look: [-4, 0, 0], rp: [0.25, 1.3, -0.2], ra: [-0.2, 0.6, -0.5], rn: [-0.6, 0, 0.4], re: [0.3, -1, 0.3], rg: 'fist' }),
  at(1.12, { pelvis: [0, -0.05, 0.01], chest: [-9, 9, 0], look: [-6, 12, 0], rp: [0.2, 1.04, -0.12], ra: [-0.3, 0.6, -0.6], rn: [-0.6, 0, 0.4], re: [0.4, -0.2, 1], rg: 'fist' }),
  at(1.7),
]);

const hipsHands: Partial<Key> = {
  rp: [0.2, 1.03, 0.0], ra: [-0.3, -0.5, -0.8], rn: [-1, 0, 0.3], re: [1, 0, 0.3], rg: 'cup',
  lp: [-0.2, 1.03, 0.0], la: [0.3, -0.5, -0.8], ln: [1, 0, 0.3], le: [-1, 0, 0.3], lg: 'cup',
};
const dejected = new Motion([
  at(0),
  at(0.5, { ...hipsHands, chest: [0, 14, 0], look: [0, 32, 0], rc: [-4, 8], lc: [-4, 8], pelvis: [0, -0.02, 0.01] }),
  at(0.95, { ...hipsHands, chest: [0, 16, 0], look: [-16, 36, 0], rc: [-4, 8], lc: [-4, 8], pelvis: [0, -0.02, 0.01] }),
  at(1.35, { ...hipsHands, chest: [0, 16, 0], look: [14, 36, 0], rc: [-4, 8], lc: [-4, 8], pelvis: [0, -0.02, 0.01] }),
  at(1.75, { ...hipsHands, chest: [0, 16, 0], look: [-8, 38, 0], rc: [-4, 8], lc: [-4, 8], pelvis: [0, -0.02, 0.01] }),
  at(2.2, { ...hipsHands, chest: [0, 17, 0], look: [0, 40, 0], rc: [-4, 9], lc: [-4, 9], pelvis: [0, -0.02, 0.01] }),
]);

const shrugPose: Partial<Key> = {
  rp: [0.32, 1.06, -0.16], ra: [0.75, 0.1, -0.65], rn: [0, 1, 0], re: [0.4, -1, 0.4], rg: 'open',
  lp: [-0.32, 1.06, -0.16], la: [-0.75, 0.1, -0.65], ln: [0, 1, 0], le: [-0.4, -1, 0.4], lg: 'open',
  rc: [16, -4], lc: [16, -4],
};
const shrug = new Motion([
  at(0),
  at(0.45, { ...shrugPose, look: [0, -2, 10], chest: [0, -2, 0] }),
  at(1.05, { ...shrugPose, look: [0, -1, 8], chest: [0, -1, 0] }),
  at(1.6),
]);

const BUILT_IN: Record<string, Motion> = { idle, celebrate, fistPump, dejected, shrug, wave };
const built = new Map<string, Motion>();
const warned = new Set<string>();

/** A clip by id: built in, a library clip, or a library clip with modifiers. An unknown id stands idle rather than break a round. */
export function clipMotion(id: string): Motion {
  const b = BUILT_IN[id];
  if (b) return b;
  let m = built.get(id);
  if (!m) {
    m = buildReaction(id) ?? undefined;
    if (!m) {
      if (!warned.has(id)) {
        warned.add(id);
        console.warn(`unknown clip "${id}"; standing idle`);
      }
      return idle;
    }
    built.set(id, m);
  }
  return m;
}

/** Every clip by id. Library ids are built the first time they are asked for. */
export const CLIPS: Record<CharacterClip, Motion> = new Proxy(BUILT_IN, {
  get: (_t, k) => (typeof k === 'string' ? clipMotion(k) : undefined),
  has: (_t, k) => typeof k === 'string' && (k in BUILT_IN || buildReaction(k) !== null),
});
