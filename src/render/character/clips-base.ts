/** The standing rest pose every clip starts from and returns to, shared by the built-in clips and the reaction library. */
import type { Key } from './motion';

export const STAND = {
  fr: [0.13, -0.12, -8, 0, 0] as [number, number, number, number, number],
  fl: [-0.13, -0.12, 8, 0, 0] as [number, number, number, number, number],
};

export const ARMS_DOWN: Partial<Key> = {
  rp: [0.235, 0.9, 0.02], ra: [0.08, -1, 0.06], rn: [-1, 0, 0.2], re: [0.3, 0, 1], rg: 'relax',
  lp: [-0.235, 0.9, 0.02], la: [-0.08, -1, 0.06], ln: [1, 0, 0.2], le: [-0.3, 0, 1], lg: 'relax',
};

export const REST: Key = {
  u: 0, ...STAND, ...ARMS_DOWN,
  pelvis: [0, -0.014, 0.005], hips: [0, 0, 0], chest: [0, 1, 0], look: [0, 4, 0], rc: [0, 0], lc: [0, 0],
};

/** A key at time u: the rest pose with `k` laid over it. */
export const at = (u: number, k: Partial<Key> = {}): Key => ({ ...REST, ...k, u });
