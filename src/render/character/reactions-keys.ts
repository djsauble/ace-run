/**
 * Helpers for writing reaction keys. Keys are for a right-handed 1.8 m golfer standing at the
 * origin facing -Z, +X their right; heights scale with the golfer and left-handers get the mirror
 * image. An arm is written as the right arm (wrist, finger direction, palm direction, elbow pole);
 * L() mirrors one onto the left.
 */
import { at, REST } from './clips-base';
import type { F5, Grip, Key, V3 } from './motion';
import type { Reach } from './reactions-reach';

export { at, REST };

/** One arm, written as the right arm: wrist, finger direction, palm direction, elbow pole, grip, clavicle lift and reach. */
export interface Arm {
  p: V3;
  a: V3;
  n: V3;
  e: V3;
  g?: Grip;
  c?: [number, number];
}

const mx = (v: V3): V3 => [-v[0], v[1], v[2]];

/** The right arm. */
export function R(x: Arm): Partial<Key> {
  const k: Partial<Key> = { rp: x.p, ra: x.a, rn: x.n, re: x.e };
  if (x.g) k.rg = x.g;
  if (x.c) k.rc = x.c;
  return k;
}

/** The left arm, written as its mirror image on the right. */
export function L(x: Arm): Partial<Key> {
  const k: Partial<Key> = { lp: mx(x.p), la: mx(x.a), ln: mx(x.n), le: mx(x.e) };
  if (x.g) k.lg = x.g;
  if (x.c) k.lc = x.c;
  return k;
}

/** Both arms, the left mirroring `r` unless given its own. */
export const B = (r: Arm, l: Arm = r): Partial<Key> => ({ ...R(r), ...L(l) });

/** An arm with its wrist moved, and anything else replaced. */
export const mv = (x: Arm, dx: number, dy: number, dz: number, more: Partial<Arm> = {}): Arm => ({ ...x, p: [x.p[0] + dx, x.p[1] + dy, x.p[2] + dz], ...more });

/** Arms hanging at rest. */
export const DOWN: Arm = { p: [0.235, 0.9, 0.02], a: [0.08, -1, 0.06], n: [-1, 0, 0.2], e: [0.3, 0, 1], g: 'relax', c: [0, 0] };
/** Arms hanging a little forward and loose, for the moment before or after a move. */
export const LOOSE: Arm = { p: [0.25, 0.95, -0.03], a: [0.1, -1, -0.15], n: [-1, 0, 0.1], e: [0.35, 0, 1], g: 'relax', c: [0, 0] };
/** A hand resting on the hip; pair with a 'hip' reach to seat it on this golfer's hip. */
export const ON_HIP: Arm = { p: [0.21, 1.03, -0.01], a: [-0.3, -0.5, -0.8], n: [-1, 0, 0.3], e: [1, 0, 0.3], g: 'cup', c: [-2, 6] };
/** The bottom of a fist pump: fist upright in front of the waist, elbow tucked down at the side. */
export const PUMPED: Arm = { p: [0.19, 1.16, -0.2], a: [-0.1, 0.85, -0.5], n: [-1, 0, 0.1], e: [0.3, -1, 0.6], g: 'fist', c: [-2, 4] };
/** The top of a fist pump: fist up by the face, elbow out and down. */
export const PUMP_UP: Arm = { p: [0.3, 1.58, -0.26], a: [0.0, 0.9, -0.4], n: [-1, 0, 0], e: [0.8, -1, 0.4], g: 'fist', c: [6, 6] };
/**
 * The hand takes the right front of a hat brim from above, the way a hat is tipped: palm down on
 * the brim, fingers over it toward the crown, the wrist just in front of the brim, the forearm
 * rising to it from an elbow low and in front of the chest. Two things it must not be: the elbow
 * out at shoulder height is a salute, and a palm turned to the face covers it from the front.
 * Pair with a 'brim' reach using BRIM_PINCH.
 */
export const AT_BRIM: Arm = { p: [0.13, 1.71, -0.28], a: [-0.25, -0.2, 0.95], n: [0, -1, -0.2], e: [0.6, -0.6, -0.6], g: { cup: 0.6, open: 0.4 }, c: [8, 10] };
/** The hand coming off a brim: a short flick forward, flat and palm down (palm out would be a wave), before it drops. */
export const OFF_BRIM: Arm = { p: [0.3, 1.42, -0.36], a: [0.05, 0.22, -0.97], n: [0, -1, -0.2], e: [0.6, -0.8, -0.4], g: { open: 0.6, relax: 0.4 }, c: [2, 8] };
/** On the way up to a brim: the hand rising in front of the chest, fingers leading, elbow low. */
export const TO_BRIM: Arm = { p: [0.24, 1.36, -0.3], a: [-0.15, 0.85, -0.45], n: [-0.7, 0, 0.6], e: [0.5, -0.6, -0.8], g: 'open', c: [2, 6] };
/** Where on the hand the brim is held (the undersides of the fingers), and where on the brim: on top of its right front. */
export const BRIM_PINCH = { on: [0.62, 0.12, 0.02] as V3, off: [0.075, 0.012, 0.025] as V3 };
/** A palm flat on the belly; a 'belly' reach seats it. */
export const ON_BELLY: Arm = { p: [0.06, 1.1, -0.2], a: [-1, 0.1, -0.2], n: [0, 0, 1], e: [1, -0.8, 0.3], g: 'open', c: [0, 6] };
/** On the way to the belly: out in front, so the hand never sweeps through the hip. */
export const TO_BELLY: Arm = { p: [0.2, 1.12, -0.3], a: [-0.7, 0.1, -0.7], n: [-0.3, 0, 1], e: [0.9, -0.8, 0.4], g: 'open', c: [0, 6] };

export const FR: F5 = REST.fr!;
export const FL: F5 = REST.fl!;

const DEG = Math.PI / 180;

function rotP(v: V3 | undefined, c: number, s: number, cx: number, cz: number): V3 | undefined {
  if (!v) return v;
  const x = v[0] - cx, z = v[2] - cz;
  return [cx + x * c + z * s, v[1], cz - x * s + z * c];
}
const rotD = (v: V3 | undefined, c: number, s: number): V3 | undefined => (v ? [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c] : v);

/** Every channel, REST filling what the key leaves out, so a turn moves the whole pose. */
function full(k: Partial<Key>): Partial<Key> {
  const { u: _u, ...rest } = { ...REST, ...k };
  return rest;
}

function clean(k: Partial<Key>): Partial<Key> {
  for (const key of Object.keys(k) as (keyof Key)[]) if (k[key] === undefined) delete k[key];
  return k;
}

/**
 * Turn a key about the vertical through (cx, cz), positive to the left: hands, feet, pelvis, hip
 * yaw, and the look. For spins and pivots, where the whole body turns over its feet.
 */
export function turn(k0: Partial<Key>, deg: number, cx = 0, cz = 0): Partial<Key> {
  const k = full(k0);
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  const rf = (f: F5 | undefined): F5 | undefined => {
    if (!f) return f;
    const p = rotP([f[0], 0, f[1]], c, s, cx, cz)!;
    return [p[0], p[2], f[2] + deg, f[3], f[4]];
  };
  return clean({
    ...k,
    rp: rotP(k.rp, c, s, cx, cz), lp: rotP(k.lp, c, s, cx, cz), pelvis: rotP(k.pelvis, c, s, cx, cz),
    ra: rotD(k.ra, c, s), rn: rotD(k.rn, c, s), re: rotD(k.re, c, s),
    la: rotD(k.la, c, s), ln: rotD(k.ln, c, s), le: rotD(k.le, c, s),
    fr: rf(k.fr), fl: rf(k.fl),
    hips: k.hips ? [k.hips[0] + deg, k.hips[1], k.hips[2]] : undefined,
    look: k.look ? [k.look[0] + deg, k.look[1], k.look[2]] : undefined,
  });
}

/** Turn the upper body over planted feet: hands, hip yaw, and the look turn; feet and pelvis stay. */
export function turnUpper(k0: Partial<Key>, deg: number): Partial<Key> {
  const k = full(k0);
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return clean({
    ...k,
    rp: rotP(k.rp, c, s, 0, 0), lp: rotP(k.lp, c, s, 0, 0),
    ra: rotD(k.ra, c, s), rn: rotD(k.rn, c, s), re: rotD(k.re, c, s),
    la: rotD(k.la, c, s), ln: rotD(k.ln, c, s), le: rotD(k.le, c, s),
    hips: k.hips ? [k.hips[0] + deg, k.hips[1], k.hips[2]] : undefined,
    look: k.look ? [k.look[0] + deg, k.look[1], k.look[2]] : undefined,
  });
}

/**
 * A full turn to the left over the ball of the left foot: keys every 45 degrees from t0 to t1, the
 * body in `pose` throughout. Ends with an instant (10 microseconds) unwind of every yaw by 360, which
 * changes nothing on screen, so later keys and the blend back to idle are written facing ahead.
 */
export function spinLeft(pose: Partial<Key>, t0: number, t1: number, from = 0): Key[] {
  const [cx, cz] = [pose.fl?.[0] ?? FL[0], pose.fl?.[1] ?? FL[1]];
  const keys: Key[] = [];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    // Ease in and out of the turn.
    const e = f * f * (3 - 2 * f);
    keys.push(at(t0 + (t1 - t0) * f, turn(pose, from + (360 - from) * e, cx, cz)));
  }
  keys.push(at(t1 + 1e-5, turn(pose, 0, cx, cz)));
  return keys;
}

export interface ClipDef {
  keys: Key[];
  reach?: Reach[];
}

const INHERIT = Symbol('inherit');

/** A key that holds whatever the key before it set, changing only what it names. `at` keys start from REST instead. */
export const k = (u: number, p: Partial<Key> = {}): Key => ({ ...p, u, [INHERIT]: true }) as Key;

/** A clip: keys (each `at` over REST, each `k` over the key before it), with optional reaches. */
export function clip(keys: Key[], reach?: Reach[]): ClipDef {
  let prev: Key = REST;
  const out = [...keys].sort((a, b) => a.u - b.u).map((key) => {
    const inherit = (key as Key & { [INHERIT]?: boolean })[INHERIT];
    const { [INHERIT]: _drop, ...plain } = key as Key & { [INHERIT]?: boolean };
    const full: Key = inherit ? { ...prev, ...plain, u: key.u } : plain;
    prev = full;
    return full;
  });
  return { keys: smoothTurns(out), reach };
}

/* ───────────────────────────── Turning hands ───────────────────────────── */

/** Directions of the hands and elbows. Motion interpolates them per component, which is fine for small turns. */
const DIRS = ['ra', 'rn', 're', 'la', 'ln', 'le'] as const;
const MAX_TURN = (75 * Math.PI) / 180;

const len = (v: V3) => Math.hypot(v[0], v[1], v[2]);
const unit = (v: V3): V3 => { const l = len(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const angle = (a: V3, b: V3) => {
  const ua = unit(a), ub = unit(b);
  return Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2])));
};

/** The direction halfway between two, turning the short way (any perpendicular when they are opposite). */
function midDir(a: V3, b: V3): V3 {
  const ua = unit(a), ub = unit(b);
  const m: V3 = [ua[0] + ub[0], ua[1] + ub[1], ua[2] + ub[2]];
  if (len(m) > 1e-3) return unit(m);
  const p: V3 = Math.abs(ua[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const d = p[0] * ua[0] + p[1] * ua[1] + p[2] * ua[2];
  return unit([p[0] - d * ua[0], p[1] - d * ua[1], p[2] - d * ua[2]]);
}

/** The key halfway between two: positions and angles linear, directions turned half way. */
function midKey(a: Key, b: Key): Key {
  const m: Key = { u: (a.u + b.u) / 2 };
  for (const c of Object.keys(b) as (keyof Key)[]) {
    if (c === 'u') continue;
    const va = a[c], vb = b[c];
    if (va === undefined || vb === undefined) continue;
    if ((DIRS as readonly string[]).includes(c)) {
      (m as unknown as Record<string, unknown>)[c] = midDir(va as V3, vb as V3);
    } else if (Array.isArray(va) && Array.isArray(vb)) {
      (m as unknown as Record<string, unknown>)[c] = (va as number[]).map((x, i) => (x + (vb as number[])[i]) / 2);
    } else {
      // Grips: weight maps or names. Mid-way, keep the one being moved to; motion blends grips smoothly anyway.
      (m as unknown as Record<string, unknown>)[c] = vb;
    }
  }
  return m;
}

/** Insert mid keys wherever a hand or elbow direction turns too far between two keys, so it never passes near zero. */
function smoothTurns(keys: Key[]): Key[] {
  const out: Key[] = [keys[0]];
  for (let i = 1; i < keys.length; i++) {
    const stack: [Key, Key][] = [[out[out.length - 1], keys[i]]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const turn = Math.max(0, ...DIRS.map((c) => (a[c] && b[c] ? angle(a[c] as V3, b[c] as V3) : 0)));
      if (turn > MAX_TURN && b.u - a.u > 0.02) {
        const m = midKey(a, b);
        stack.push([m, b], [a, m]);
      } else {
        out.push(b);
      }
    }
  }
  return out;
}
