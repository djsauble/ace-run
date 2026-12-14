/**
 * The furred mammals as detailed body plans (MammalForm): a western gray squirrel, a cottontail,
 * a black-tailed jackrabbit, a black-tailed deer, and a mule deer; and two re-dressed from them,
 * a mountain hare and a red deer. Sizes are field-guide values in meters; model space as in
 * shapes.ts (+Z forward, +Y up, +X the animal's left).
 */
import { Color } from 'three';
import type { MammalForm, MammalSpec, Paint, Part, V3 } from './shapes';

/* ───────────────────────────── Paint helpers ───────────────────────────── */

const ca = new Color();
const cb = new Color();

/** sRGB blend of two hex colors. Build time only. */
export function mix(a: string, b: string, t: number): string {
  ca.set(a);
  cb.set(b);
  return `#${ca.lerp(cb, t < 0 ? 0 : t > 1 ? 1 : t).getHexString()}`;
}

/** A stable 0..1 hash of a position, for grizzle and soft variation. */
export function grain(p: V3, k = 1): number {
  const m = Math.sin(p[0] * 311.7 * k + p[1] * 183.3 * k + p[2] * 271.9 * k) * 43758.5453;
  return m - Math.floor(m);
}

/**
 * Brightens or darkens by up to ±amt in soft patches about 1/freq meters across. Smooth in
 * space, so neighbouring vertices agree and the coat has no faceted blotches.
 */
function mottle(c: string, p: V3, amt: number, freq: number): string {
  const x = p[0] * freq;
  const y = p[1] * freq;
  const z = p[2] * freq;
  const g = (Math.sin(x * 1.7 + y * 0.9 + 1.3) * Math.sin(y * 1.3 - z * 1.1 + 0.7) + 0.6 * Math.sin(z * 1.9 + x * 0.6 + 2.1)) / 1.6;
  return g > 0 ? mix(c, '#ffffff', g * amt * 0.6) : mix(c, '#000000', -g * amt);
}

const sm = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** 0 on the top of a part to 1 underneath, from the paint `v`. */
const down = (v: number) => Math.min(v, 1 - v) * 2;

/** Dark back to flank, then a soft line to the pale belly at `line` (0 top .. 1 bottom). */
function counter(back: string, side: string, belly: string, d: number, line: number, soft: number): string {
  return d < line - soft ? mix(back, side, sm(0, line - soft, d)) : mix(side, belly, sm(line - soft, line + soft, d));
}

const dist = (p: V3, x: number, y: number, z: number) => Math.hypot(Math.abs(p[0]) - x, p[1] - y, p[2] - z);

/** The MammalSpec fields every other module reads, derived from the form so they always agree. */
function fromForm(f: MammalForm, paint: Paint, eye: string, gait: 'bound' | 'walk', spine: V3): MammalSpec {
  const z0 = f.torso[0][0];
  const z1 = f.torso[f.torso.length - 1][0];
  let w = 0;
  let h = 0;
  for (const r of f.torso) {
    w = Math.max(w, r[2] * 2);
    h = Math.max(h, r[3] + r[4]);
  }
  const hp = f.head.pts;
  const a = hp[0];
  const b = hp[hp.length - 1];
  let hw = 0;
  let hh = 0;
  for (const r of f.head.r) {
    hw = Math.max(hw, r[0]);
    hh = Math.max(hh, (r[1] + r[2]) / 2);
  }
  let tl = 0;
  for (let i = 1; i < f.tail.pts.length; i++) {
    const p = f.tail.pts[i];
    const q = f.tail.pts[i - 1];
    tl += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  }
  return {
    rig: 'mammal',
    body: { z0, z1, w, h, hump: 0, rumpLift: 0 },
    spine,
    head: { neck: f.neck.pivot, c: [0, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], r: [hw, hh, (b[2] - a[2]) / 2], snout: 0, snoutR: 0 },
    ears: { base: f.ear.base, len: f.ear.len, w: f.ear.w },
    tail: { base: f.tail.pts[0], len: tl, r0: f.tail.r[0][0], r1: f.tail.r[0][0], r2: f.tail.r[0][0], lift: 0 },
    legs: {
      front: f.front.pts[0], frontLen: f.front.pts[0][1] - f.ground, hind: f.hind.pts[0], hindLen: f.hind.pts[0][1] - f.ground,
      r: f.front.r[1][0], foot: 0, hindFoot: 0, sprawl: 0,
    },
    eye: { r: f.eye.r, color: eye },
    paint,
    form: f,
    gait,
  };
}

/* ───────────────────────────── Squirrel ───────────────────────────── */

/** Western gray squirrel: silver-gray, white below, a big plume of a tail frosted at the edge. */
const SQUIRREL_FORM: MammalForm = {
  seg: 18,
  ground: -0.07,
  fur: 0.012,
  tailFur: 0.2,
  tailGrizzle: true,
  // The back arches high over the haunches and falls to low shoulders.
  torso: [
    [-0.116, 0.03, 0.012, 0.012, 0.012],
    [-0.108, 0.033, 0.028, 0.03, 0.03],
    [-0.094, 0.034, 0.039, 0.041, 0.04],
    [-0.072, 0.031, 0.044, 0.047, 0.044],
    [-0.045, 0.024, 0.042, 0.045, 0.04],
    [-0.015, 0.013, 0.037, 0.039, 0.035],
    [0.015, 0.004, 0.033, 0.033, 0.032],
    [0.04, -0.002, 0.029, 0.028, 0.029],
    [0.06, -0.004, 0.023, 0.022, 0.024],
    [0.072, -0.003, 0.012, 0.012, 0.013],
  ],
  neck: { pts: [[0, -0.004, 0.04], [0, 0.008, 0.062], [0, 0.02, 0.078]], r: [[0.024, 0.026], [0.021, 0.022], [0.019, 0.019]], pivot: [0, 0.0, 0.05] },
  head: {
    pts: [[0, 0.03, 0.068], [0, 0.035, 0.081], [0, 0.035, 0.097], [0, 0.031, 0.112], [0, 0.024, 0.126], [0, 0.019, 0.135]],
    r: [[0.016, 0.015, 0.015], [0.026, 0.025, 0.022], [0.027, 0.025, 0.021], [0.021, 0.02, 0.018], [0.013, 0.013, 0.013], [0.0075, 0.0075, 0.0085]],
  },
  nose: { c: [0, 0.021, 0.136], r: [0.0055, 0.0045, 0.004] },
  eye: { c: [0.0195, 0.043, 0.1], r: 0.0068 },
  ear: { base: [0.013, 0.054, 0.083], dir: [0.4, 1, -0.25], open: [0.6, 0.1, 1], len: 0.03, w: 0.021, cup: 0.35 },
  tail: {
    // Back from the rump and rising: the pose curls it over the back.
    pts: [[0, 0.03, -0.106], [0, 0.034, -0.13], [0, 0.044, -0.16], [0, 0.058, -0.19], [0, 0.076, -0.22], [0, 0.098, -0.25], [0, 0.12, -0.275], [0, 0.138, -0.292], [0, 0.15, -0.3]],
    r: [[0.014, 0.013], [0.028, 0.02], [0.04, 0.027], [0.048, 0.032], [0.052, 0.034], [0.052, 0.034], [0.048, 0.031], [0.038, 0.025], [0.018, 0.013]],
  },
  front: {
    pts: [[0.021, 0.006, 0.042], [0.023, -0.025, 0.034], [0.022, -0.05, 0.044], [0.021, -0.062, 0.052], [0.021, -0.066, 0.062], [0.021, -0.067, 0.07]],
    r: [[0.014, 0.018], [0.01, 0.012], [0.0065, 0.0075], [0.0065, 0.0055], [0.0065, 0.0035], [0.005, 0.0025]],
    joint: 1,
  },
  hind: {
    pts: [[0.026, 0.036, -0.068], [0.03, 0.002, -0.04], [0.028, -0.05, -0.074], [0.027, -0.064, -0.07], [0.027, -0.066, -0.045], [0.027, -0.067, -0.022]],
    r: [[0.02, 0.028], [0.015, 0.018], [0.0075, 0.009], [0.009, 0.0045], [0.0085, 0.0035], [0.0065, 0.0025]],
    joint: 1,
  },
  haunch: { c: [0.026, 0.024, -0.066], r: [0.022, 0.038, 0.04] },
  shoulder: { c: [0.02, 0.004, 0.038], r: [0.015, 0.026, 0.022] },
  fold: { front: [-0.35, 0.9], hind: [0.7, -1.1], sit: [1.6, 0.9] },
  sitAngle: [-0.9, 0.05],
  muscle: 0.45,
};

const SQ = { back: '#57554f', side: '#76736b', belly: '#ece8e0', brown: '#6e5c4a' };

const squirrelPaint: Paint = (part, u, v, p) => {
  const d = down(v);
  switch (part) {
    case 'body': {
      // Salt and pepper on top, a crisp white belly line, a brown wash down the back.
      const c = counter(mix(SQ.back, SQ.brown, 0.35 * sm(0.3, 0.8, u)), SQ.side, SQ.belly, d, 0.74, 0.05);
      return mottle(c, p, d > 0.75 ? 0.02 : 0.07, 70);
    }
    case 'neck':
      return mottle(counter(SQ.back, SQ.side, SQ.belly, d, 0.6, 0.08), p, 0.06, 70);
    case 'head': {
      // A white ring round the eye, a paler cheek and chin.
      if (dist(p, SQUIRREL_FORM.eye.c[0], SQUIRREL_FORM.eye.c[1], SQUIRREL_FORM.eye.c[2]) < 0.0115) return '#e9e5dc';
      return mottle(counter(SQ.back, '#7a7770', '#e2ddd3', d, 0.62, 0.08), p, 0.05, 70);
    }
    case 'nose':
      return '#3a3230';
    case 'ear':
      return d < 0.35 ? '#b9a593' : u > 0.85 ? '#5d5853' : '#7d7a74';
    case 'tail': {
      // Grizzled dark hairs with silver tips through the plume, thicker toward the end. Kept a
      // gray, not a white: in full sun a frosted plume otherwise burns out.
      const base = mottle(u < 0.1 ? SQ.back : '#4a4843', p, 0.12, 90);
      const frost = 0.12 + 0.3 * sm(0.45, 0.9, grain(p, 7)) + 0.12 * sm(0.6, 1, u);
      return mix(base, '#c9c6be', u < 0.1 ? 0 : frost);
    }
    case 'leg': {
      if (u > 0.82) return '#6a655e';
      // The thigh and upper arm are the body's coat; the pale inside shows below the joint.
      return mix(mottle(SQ.side, p, 0.05, 70), SQ.belly, v > 0.55 && v < 0.95 ? 0.35 * sm(0.3, 0.5, u) : 0);
    }
    case 'eyeShine':
      return '#f4f4f4';
    default:
      return '#0c0a09';
  }
};

export const SQUIRREL: MammalSpec = fromForm(SQUIRREL_FORM, squirrelPaint, '#0c0a09', 'bound', [0, 0.012, -0.02]);

/* ───────────────────────────── Cottontail ───────────────────────────── */

const RABBIT_FORM: MammalForm = {
  seg: 18,
  ground: -0.096,
  fur: 0.012,
  tailFur: 0.16,
  // A rounded loaf: high over the haunches, sloping to the shoulders.
  torso: [
    [-0.158, 0.02, 0.016, 0.016, 0.016],
    [-0.148, 0.024, 0.046, 0.046, 0.052],
    [-0.128, 0.024, 0.064, 0.066, 0.074],
    [-0.098, 0.02, 0.07, 0.075, 0.08],
    [-0.062, 0.016, 0.068, 0.074, 0.074],
    [-0.026, 0.01, 0.062, 0.068, 0.064],
    [0.008, 0.004, 0.055, 0.06, 0.058],
    [0.038, 0.002, 0.048, 0.052, 0.053],
    [0.062, 0.008, 0.041, 0.045, 0.046],
    // Closed small inside the neck: a wide flat end showed as a pale crescent on the chest.
    [0.084, 0.02, 0.016, 0.018, 0.018],
  ],
  // Short and thick: a rabbit's head sits on its shoulders.
  neck: { pts: [[0, 0.012, 0.05], [0, 0.03, 0.07], [0, 0.044, 0.086]], r: [[0.04, 0.042], [0.037, 0.036], [0.032, 0.031]], pivot: [0, 0.015, 0.055] },
  head: {
    pts: [[0, 0.054, 0.076], [0, 0.058, 0.094], [0, 0.056, 0.114], [0, 0.049, 0.133], [0, 0.04, 0.149], [0, 0.034, 0.158]],
    r: [[0.025, 0.026, 0.026], [0.035, 0.034, 0.032], [0.035, 0.033, 0.03], [0.028, 0.027, 0.025], [0.019, 0.019, 0.019], [0.011, 0.011, 0.012]],
  },
  nose: { c: [0, 0.039, 0.157], r: [0.007, 0.0055, 0.004] },
  eye: { c: [0.03, 0.065, 0.114], r: 0.0085 },
  ear: { base: [0.014, 0.083, 0.092], dir: [0.22, 1, -0.3], open: [1, 0.1, 0.7], len: 0.066, w: 0.036, cup: 0.32 },
  tail: {
    pts: [[0, 0.054, -0.146], [0, 0.062, -0.158], [0, 0.07, -0.168], [0, 0.075, -0.174]],
    r: [[0.016, 0.016], [0.024, 0.022], [0.022, 0.02], [0.012, 0.011]],
  },
  front: {
    pts: [[0.027, -0.004, 0.048], [0.028, -0.043, 0.038], [0.026, -0.078, 0.05], [0.025, -0.089, 0.06], [0.025, -0.093, 0.072]],
    r: [[0.017, 0.021], [0.012, 0.014], [0.0085, 0.009], [0.0085, 0.006], [0.007, 0.0035]],
    joint: 1,
  },
  hind: {
    pts: [[0.04, 0.022, -0.098], [0.046, -0.028, -0.064], [0.042, -0.082, -0.116], [0.04, -0.09, -0.098], [0.04, -0.092, -0.06], [0.04, -0.093, -0.03]],
    r: [[0.03, 0.04], [0.022, 0.027], [0.0095, 0.012], [0.013, 0.006], [0.012, 0.0045], [0.0095, 0.0032]],
    joint: 1,
  },
  // Both just under the coat, as the jackrabbit's: where the chest narrows to the neck, a shoulder
  // further forward came out through it as a pale crescent.
  haunch: { c: [0.038, -0.006, -0.094], r: [0.031, 0.056, 0.055] },
  shoulder: { c: [0.022, 0.0, 0.032], r: [0.015, 0.03, 0.022] },
  fold: { front: [-0.4, 1.0], hind: [0.8, -1.2], sit: [0.6, 0.95] },
  sitAngle: [0.55, -0.2],
  muscle: 0.45,
  seamless: true,
};

const RB = { back: '#6c5a44', side: '#8b7457', belly: '#ebe6da', chest: '#c4b49a', nape: '#a26b3c' };

const rabbitPaint: Paint = (part, u, v, p) => {
  const d = down(v);
  switch (part) {
    case 'body': {
      // Soft and broad, so the coarse torso and the finer shoulder and haunch that cut into it
      // sample the same colors where they meet. The white belly turns buff up the chest, as the
      // throat above it is, so the neck's edge does not show against it.
      const c = counter(RB.back, RB.side, mix(RB.belly, RB.chest, sm(0.0, 0.05, p[2])), d, 0.78, 0.16);
      return mottle(c, p, d > 0.8 ? 0.015 : 0.03, 18);
    }
    case 'neck':
      // The cottontail's rufous nape.
      return mix(mix(RB.nape, RB.back, 0.4), mottle(counter(RB.back, RB.side, '#c4b49a', d, 0.85, 0.1), p, 0.03, 18), sm(0.1, 0.4, d));
    case 'head': {
      if (dist(p, RABBIT_FORM.eye.c[0], RABBIT_FORM.eye.c[1], RABBIT_FORM.eye.c[2]) < 0.0135) return '#d9cbb0';
      return mottle(counter('#75614a', '#8a7458', '#cbbda4', d, 0.8, 0.1), p, 0.04, 45);
    }
    case 'nose':
      return '#6e5048';
    case 'ear':
      // Pale hollow, gray-brown back, a dark rim at the tip.
      if (u > 0.88) return '#3b322a';
      return d < 0.32 ? mix('#cbb09a', '#b59a84', u) : d < 0.42 ? '#5a4a3a' : '#7b684f';
    case 'tail':
      // The scut: brown on top, white beneath and behind (v = 0 faces down on a tail held up).
      return d > 0.68 && u < 0.7 ? '#7a654b' : '#f4f1ea';
    case 'leg':
      if (u > 0.75) return mix('#a8916f', '#cbb99b', u);
      // Body coat down the thigh, then the leg's own buff with a paler inside.
      return mix(mottle(RB.side, p, 0.03, 18), v > 0.55 && v < 0.95 ? '#a38e70' : '#846e52', sm(0.25, 0.5, u));
    case 'eyeShine':
      return '#f4f4f4';
    default:
      return '#140d09';
  }
};

export const RABBIT: MammalSpec = fromForm(RABBIT_FORM, rabbitPaint, '#140d09', 'bound', [0, 0.02, -0.03]);

/* ───────────────────────────── Jackrabbit ───────────────────────────── */

const JACK_FORM: MammalForm = {
  seg: 18,
  ground: -0.156,
  fur: 0.01,
  tailFur: 0.12,
  torso: [
    [-0.218, 0.032, 0.02, 0.02, 0.02],
    [-0.206, 0.036, 0.052, 0.056, 0.06],
    [-0.182, 0.032, 0.072, 0.08, 0.092],
    [-0.142, 0.026, 0.078, 0.09, 0.104],
    [-0.092, 0.02, 0.074, 0.089, 0.092],
    [-0.032, 0.012, 0.067, 0.083, 0.08],
    [0.028, 0.006, 0.06, 0.074, 0.074],
    [0.078, 0.002, 0.05, 0.061, 0.066],
    [0.112, 0.002, 0.035, 0.044, 0.05],
    [0.132, 0.004, 0.015, 0.02, 0.022],
  ],
  // Its end tucked up into the skull, so no rim shows under the jaw.
  neck: { pts: [[0, 0.016, 0.085], [0, 0.04, 0.114], [0, 0.066, 0.138]], r: [[0.038, 0.044], [0.034, 0.037], [0.028, 0.027]], pivot: [0, 0.02, 0.1] },
  head: {
    pts: [[0, 0.074, 0.122], [0, 0.08, 0.144], [0, 0.077, 0.168], [0, 0.067, 0.192], [0, 0.056, 0.212], [0, 0.05, 0.223]],
    r: [[0.03, 0.031, 0.03], [0.039, 0.039, 0.035], [0.038, 0.036, 0.032], [0.029, 0.028, 0.026], [0.02, 0.02, 0.019], [0.012, 0.012, 0.012]],
  },
  nose: { c: [0, 0.055, 0.222], r: [0.008, 0.0065, 0.0045] },
  eye: { c: [0.034, 0.088, 0.162], r: 0.0098 },
  ear: { base: [0.018, 0.107, 0.134], dir: [0.22, 1, -0.4], open: [1, 0.15, 0.8], len: 0.15, w: 0.052, cup: 0.36 },
  tail: {
    pts: [[0, 0.07, -0.21], [0, 0.08, -0.226], [0, 0.087, -0.238], [0, 0.09, -0.244]],
    r: [[0.018, 0.017], [0.022, 0.02], [0.018, 0.016], [0.01, 0.009]],
  },
  front: {
    // The top tucked inside the chest's side, so its rim does not show as a sliver at the elbow.
    pts: [[0.029, -0.004, 0.078], [0.035, -0.068, 0.063], [0.033, -0.128, 0.074], [0.032, -0.147, 0.085], [0.032, -0.153, 0.1]],
    r: [[0.018, 0.026], [0.013, 0.016], [0.009, 0.0095], [0.0095, 0.0065], [0.008, 0.004]],
    joint: 1,
  },
  hind: {
    pts: [[0.05, 0.022, -0.128], [0.057, -0.058, -0.078], [0.051, -0.136, -0.158], [0.049, -0.149, -0.136], [0.048, -0.152, -0.09], [0.048, -0.153, -0.045]],
    r: [[0.036, 0.05], [0.025, 0.032], [0.011, 0.013], [0.0145, 0.0065], [0.013, 0.005], [0.0105, 0.0034]],
    joint: 1,
  },
  // Both barely proud of the coat, as the cottontail's, so they show as a swell and not a patch.
  haunch: { c: [0.048, -0.012, -0.126], r: [0.035, 0.076, 0.072] },
  shoulder: { c: [0.028, 0.0, 0.07], r: [0.018, 0.036, 0.028] },
  fold: { front: [-0.4, 1.0], hind: [0.85, -1.2], sit: [0.6, 0.75] },
  sitAngle: [0.55, -0.05],
  muscle: 0.45,
  seamless: true,
};

const JK = { back: '#6a5a44', side: '#8c7a5e', belly: '#e6dfd0', chest: '#c9bca4' };

const jackPaint: Paint = (part, u, v, p) => {
  const d = down(v);
  switch (part) {
    case 'body': {
      // The black of the tail runs a little way up the rump.
      if (u < 0.08 && d < 0.4) return '#1d1a16';
      // Soft and broad, and buff up the chest, as the cottontail's.
      const c = counter(JK.back, JK.side, mix(JK.belly, JK.chest, sm(0.03, 0.09, p[2])), d, 0.76, 0.16);
      return mottle(c, p, d > 0.8 ? 0.015 : 0.035, 15);
    }
    case 'neck':
      return mottle(counter(JK.back, JK.side, '#c9bca4', d, 0.85, 0.1), p, 0.035, 15);
    case 'head': {
      if (dist(p, JACK_FORM.eye.c[0], JACK_FORM.eye.c[1], JACK_FORM.eye.c[2]) < 0.016) return '#e2d8c4';
      return mottle(counter('#76664d', '#917f62', '#d2c6b0', d, 0.8, 0.1), p, 0.04, 35);
    }
    case 'nose':
      return '#5e4a40';
    case 'ear':
      // Black tips, a pale fringed rim, a buff hollow. The threshold catches a ring of the far shape too.
      if (u > 0.76) return '#141210';
      return d < 0.3 ? mix('#c9b498', '#b09a7e', u) : d < 0.4 ? '#e6dccb' : mottle('#9a876a', p, 0.04, 60);
    case 'tail':
      // v = 0 faces down on a tail held up: black along the top, pale beneath.
      return d > 0.55 ? '#141210' : '#d8d2c6';
    case 'leg':
      if (u > 0.72) return mix('#c7b597', '#ddd0b8', u);
      // Body coat down the thigh, then the leg's own buff with a paler inside.
      return mix(mottle(JK.side, p, 0.03, 15), v > 0.55 && v < 0.95 ? '#c0b195' : '#9c8968', sm(0.25, 0.5, u));
    case 'eyeShine':
      return '#f4f4f4';
    default:
      return '#1a1208';
  }
};

export const JACKRABBIT: MammalSpec = fromForm(JACK_FORM, jackPaint, '#1a1208', 'bound', [0, 0.025, -0.04]);

/* ───────────────────────────── Deer ───────────────────────────── */

/**
 * A doe as she stands relaxed: about 0.9 m at the shoulder and 1.4 m nose to rump, slender legs
 * bending at the knee and the hock. The neck is a third of the body's length, deep where it
 * leaves the shoulders and chest, and carried forward at 45 degrees; the head is long, hung about
 * 30 degrees nose down. A mule deer has bigger ears and a thin white tail with a black tip; a
 * black-tail a broad tail that is dark on top.
 */
function deerForm(mule: boolean): MammalForm {
  const eL = mule ? 0.22 : 0.16;
  const eW = mule ? 0.12 : 0.09;
  // Neck: from inside the chest, up and forward at 45 degrees; its lower half is in the chest.
  const n0: V3 = [0, 0.06, 0.2];
  const nk = Math.SQRT1_2;
  const NL = 0.5;
  const neckT = [0, 0.2, 0.4, 0.6, 0.8];
  // Head: from the back of the skull, 0.34 m long and hung 29 degrees nose down.
  const h0: V3 = [0, 0.43, 0.56];
  const HL = 0.34;
  const ha = -0.5;
  const hy = Math.sin(ha);
  const hz = Math.cos(ha);
  const at = (t: number, up = 0, side = 0): V3 => [side, h0[1] + hy * HL * t + hz * up, h0[2] + hz * HL * t - hy * up];
  // The neck ends inside the skull behind the eyes, narrower than the head there, so the poll and
  // the jaw close over it rather than a cut tube showing behind the ears.
  const neckPts = [...neckT.map((t): V3 => [0, n0[1] + nk * NL * t, n0[2] + nk * NL * t]), at(0.12, -0.012)];
  const headT = [0, 0.08, 0.22, 0.4, 0.58, 0.74, 0.88, 1];
  const tip = at(1);
  const oldRoot: V3 = [0, 0.5, 0.57];
  const root = at(0.2, 0.05);
  const shift = (q: V3): V3 => [q[0], q[1] - oldRoot[1] + root[1], q[2] - oldRoot[2] + root[2]];
  return {
    seg: 22,
    ground: -0.6,
    fur: 0.012,
    tailFur: mule ? 0.04 : 0.1,
    torso: [
      [-0.5, 0.16, 0.03, 0.03, 0.03],
      [-0.478, 0.158, 0.082, 0.085, 0.11],
      [-0.44, 0.14, 0.12, 0.11, 0.165],
      [-0.37, 0.115, 0.143, 0.135, 0.205],
      [-0.27, 0.085, 0.148, 0.16, 0.2],
      [-0.15, 0.065, 0.152, 0.18, 0.21],
      [-0.03, 0.056, 0.157, 0.195, 0.228],
      [0.09, 0.054, 0.155, 0.21, 0.245],
      [0.19, 0.054, 0.145, 0.222, 0.248],
      [0.27, 0.05, 0.13, 0.21, 0.24],
      [0.34, 0.045, 0.105, 0.17, 0.2],
      [0.39, 0.04, 0.06, 0.1, 0.12],
    ],
    neck: {
      pts: neckPts,
      // Deep where it leaves the shoulders and the brisket, slim at the throat-latch.
      r: [[0.13, 0.19], [0.12, 0.165], [0.105, 0.135], [0.09, 0.11], [0.072, 0.086], [0.045, 0.05]],
      // Low in the chest, where the neck really swings from: high up, a grazing muzzle hangs in the air.
      pivot: [0, 0.0, 0.26],
    },
    head: {
      pts: headT.map((t) => at(t)),
      // [half width, above, below the line from skull to nose]: broad at the eyes, a deep jaw
      // behind, a long tapering muzzle.
      r: [[0.042, 0.038, 0.048], [0.062, 0.052, 0.072], [0.067, 0.055, 0.08], [0.059, 0.047, 0.066], [0.047, 0.038, 0.05], [0.038, 0.032, 0.04], [0.03, 0.027, 0.032], [0.02, 0.018, 0.021]],
    },
    nose: { c: [0, tip[1] + 0.006, tip[2] + 0.004], r: [0.022, 0.019, 0.014] },
    eye: { c: at(0.26, 0.028, 0.061), r: 0.0165 },
    ear: {
      // The hollow faces forward and out, so the ear shows its width from the side as well as the front.
      base: at(0.12, 0.04, 0.042), dir: mule ? [0.8, 0.8, -0.22] : [0.7, 0.85, -0.25], open: [1, 0.1, 0.6],
      len: eL, w: eW, cup: 0.45,
    },
    tail: mule
      ? { pts: [[0, 0.2, -0.482], [0, 0.15, -0.51], [0, 0.09, -0.522], [0, 0.04, -0.524], [0, 0.015, -0.522]], r: [[0.026, 0.022], [0.02, 0.018], [0.017, 0.015], [0.02, 0.018], [0.012, 0.011]] }
      : { pts: [[0, 0.208, -0.48], [0, 0.16, -0.512], [0, 0.1, -0.527], [0, 0.045, -0.53], [0, 0.02, -0.528]], r: [[0.034, 0.022], [0.044, 0.025], [0.04, 0.022], [0.03, 0.017], [0.014, 0.01]] },
    front: {
      pts: [[0.085, 0.02, 0.22], [0.095, -0.16, 0.18], [0.092, -0.27, 0.198], [0.088, -0.355, 0.21], [0.087, -0.47, 0.218], [0.087, -0.54, 0.224], [0.087, -0.572, 0.24], [0.087, -0.589, 0.256], [0.087, -0.596, 0.274]],
      r: [[0.045, 0.085], [0.046, 0.06], [0.031, 0.04], [0.026, 0.031], [0.016, 0.019], [0.019, 0.021], [0.016, 0.019], [0.018, 0.017], [0.014, 0.004]],
      joint: 3,
    },
    hind: {
      pts: [[0.085, 0.09, -0.35], [0.1, -0.12, -0.24], [0.094, -0.21, -0.325], [0.088, -0.275, -0.41], [0.087, -0.42, -0.392], [0.087, -0.54, -0.378], [0.087, -0.572, -0.362], [0.087, -0.589, -0.346], [0.087, -0.596, -0.328]],
      r: [[0.05, 0.1], [0.05, 0.074], [0.034, 0.052], [0.022, 0.038], [0.016, 0.022], [0.019, 0.021], [0.016, 0.019], [0.018, 0.017], [0.014, 0.004]],
      joint: 3,
    },
    haunch: { c: [0.085, -0.01, -0.33], r: [0.064, 0.165, 0.13] },
    // On the side of the chest, not its front: the narrowing brisket would show its edge.
    shoulder: { c: [0.085, 0.01, 0.17], r: [0.056, 0.145, 0.085] },
    atlas: at(0.04, -0.01),
    antlers: {
      root,
      r0: 0.012,
      r1: 0.0045,
      // A young buck's forks: a beam up and out from each pedicle, splitting near the top.
      pts: [
        [shift([0.032, 0.52, 0.57]), shift([0.055, 0.59, 0.562]), shift([0.078, 0.665, 0.57]), shift([0.092, 0.71, 0.582]), shift([0.1, 0.77, 0.61]), shift([0.102, 0.805, 0.632])],
        [shift([0.092, 0.71, 0.582]), shift([0.11, 0.76, 0.562]), shift([0.12, 0.796, 0.555])],
      ],
    },
    fold: { front: [0, 0], hind: [0, 0], sit: [0, 0] },
    sitAngle: [0, 0],
    muscle: 0.5,
    seamless: true,
  };
}

function deerPaint(mule: boolean, f: MammalForm): Paint {
  const back = mule ? '#5f5244' : '#4c3a2c';
  const side = mule ? '#7c6c59' : '#6a5240';
  const belly = mule ? '#d9d0bf' : '#c2b4a0';
  const face = mule ? '#766957' : '#655040';
  const white = '#ece7dd';
  const E = f.eye;
  // A black-tail's rump patch is small and mostly under the tail.
  const rump = (p: V3) =>
    mule ? p[2] < -0.42 && p[1] > -0.06 && p[1] < 0.24 && Math.abs(p[0]) < 0.085 : p[2] < -0.465 && p[1] > 0.04 && p[1] < 0.18 && Math.abs(p[0]) < 0.045;
  // Along the head from the back of the skull (0) to the nose (1).
  const H = f.head.pts;
  const a0 = H[0];
  const a1 = H[H.length - 1];
  const hl = Math.hypot(a1[1] - a0[1], a1[2] - a0[2]);
  const along = (p: V3) => ((p[1] - a0[1]) * (a1[1] - a0[1]) + (p[2] - a0[2]) * (a1[2] - a0[2])) / (hl * hl);
  const pale = mix(side, belly, 0.55);
  return (part: Part, u, v, p) => {
    const d = down(v);
    switch (part) {
      case 'body': {
        if (rump(p)) return white;
        // Paler over the haunches toward the rump and down the flank to the belly.
        const rear = sm(0.24, 0.04, u) * sm(0.25, 0.6, d);
        const c = mix(counter(back, side, belly, d, 0.82, 0.08), pale, rear * 0.6);
        return mottle(c, p, d > 0.85 ? 0.02 : 0.05, 9);
      }
      case 'neck': {
        // The pale throat patch under the jaw, soft at its edge.
        const c = counter(back, side, mix(side, belly, 0.3), d, 0.75, 0.15);
        return mottle(mix(c, white, sm(0.66, 0.8, d) * sm(0.76, 0.92, u)), p, 0.04, 9);
      }
      case 'head': {
        const t = along(p);
        const er = Math.hypot(Math.abs(p[0]) - E.c[0], p[1] - E.c[1], p[2] - E.c[2]);
        const base = counter(mix(face, back, 0.25), face, mix(face, belly, 0.6), d, 0.72, 0.12);
        // Only a thin pale edge round the eye.
        if (er < E.r * 1.3) return mix(base, '#d6cfc3', 0.6);
        // Pale chin and lower jaw, carried on into the throat patch.
        if (d > 0.7 && t > 0.15) return mix(base, white, sm(0.7, 0.8, d) * 0.85);
        // A pale band round the muzzle behind the dark nose.
        if (t > 0.8) return mix(base, '#ddd6ca', sm(0.8, 0.86, t) * (1 - sm(0.94, 0.99, t)) * 0.8);
        // The darker brow down the forehead.
        if (d < 0.22 && t > 0.1 && t < 0.72) return mix(base, mule ? '#3d352e' : '#3f3128', 0.55 * (1 - d / 0.22));
        return mottle(base, p, 0.04, 14);
      }
      case 'nose':
        return '#151210';
      case 'ear': {
        if (u > 0.9) return '#2b241f';
        if (d < 0.36) return mix('#d7ccbd', '#b9ab98', u);
        if (d < 0.46) return mule ? '#2f2823' : '#3c322a';
        return mix(face, back, 0.2);
      }
      case 'tail': {
        if (mule) return u > 0.7 ? '#141210' : white;
        // v = 0 faces the rump. The outer face is dark to a black tip, the edges and underside
        // white, so the tail flags white only when it is raised.
        const dark = mix(mix(back, '#2a221c', 0.6), '#141210', sm(0.3, 0.85, u));
        return d > 0.62 ? dark : mix(white, dark, sm(0.48, 0.62, d));
      }
      case 'leg': {
        if (u > 0.93) return '#1b1714';
        const outer = mix(side, mule ? '#8a7d6b' : '#76614f', sm(0.25, 0.6, u));
        // The inside of the leg pale from the body down to the hoof.
        const inner = Math.max(0, Math.sin((v - 0.5) * Math.PI * 2.2)) * sm(0.12, 0.35, u) * (1 - sm(0.75, 0.92, u));
        return mottle(mix(outer, '#d3c8b6', 0.55 * inner), p, 0.04, 14);
      }
      case 'antler':
        return mix('#6c5b48', '#d9ccb4', sm(0.3, 1, u));
      case 'eyeShine':
        return '#f6f6f6';
      default:
        return '#0f0b09';
    }
  };
}

const BT = deerForm(false);
const MD = deerForm(true);

/** Black-tailed deer of the Pacific-northwest woods. */
export const BLACKTAIL: MammalSpec = fromForm(BT, deerPaint(false, BT), '#0f0b09', 'walk', [0, 0.1, -0.06]);
/** Mule deer of the canyon country: paler, bigger ears, a white rump and a rope tail. */
export const MULE_DEER: MammalSpec = fromForm(MD, deerPaint(true, MD), '#0f0b09', 'walk', [0, 0.1, -0.06]);

/* ───────────────────────────── Re-dressed ───────────────────────────── */

/** A mountain hare: the jackrabbit's body with shorter ears, gray-brown, a white tail all round. */
const HARE_FORM: MammalForm = { ...JACK_FORM, ear: { ...JACK_FORM.ear, len: 0.1, w: 0.046 } };

const MH = { back: '#6d6354', side: '#887c6a', belly: '#ebe7df', chest: '#c5bba9' };

const harePaint: Paint = (part, u, v, p) => {
  const d = down(v);
  switch (part) {
    case 'body': {
      const c = counter(MH.back, MH.side, mix(MH.belly, MH.chest, sm(0.03, 0.09, p[2])), d, 0.76, 0.16);
      return mottle(c, p, d > 0.8 ? 0.015 : 0.035, 15);
    }
    case 'neck':
      return mottle(counter(MH.back, MH.side, MH.chest, d, 0.85, 0.1), p, 0.035, 15);
    case 'head': {
      if (dist(p, HARE_FORM.eye.c[0], HARE_FORM.eye.c[1], HARE_FORM.eye.c[2]) < 0.016) return '#ddd6c9';
      return mottle(counter('#736b5e', '#8c8374', '#d3ccbf', d, 0.8, 0.1), p, 0.04, 35);
    }
    case 'nose':
      return '#5a4c44';
    case 'ear':
      // Black tips, a gray-brown back, a pale hollow.
      if (u > 0.8) return '#161412';
      return d < 0.3 ? mix('#bfb3a2', '#a89b89', u) : d < 0.4 ? '#ded8cd' : mottle('#857c6e', p, 0.04, 60);
    case 'tail':
      return '#eeeae3';
    case 'leg':
      // Pale, furred feet.
      if (u > 0.72) return mix('#c9c2b5', '#e4dfd6', u);
      return mix(mottle(MH.side, p, 0.03, 15), v > 0.55 && v < 0.95 ? '#c4bcae' : '#958c7d', sm(0.25, 0.5, u));
    case 'eyeShine':
      return '#f4f4f4';
    default:
      return '#17120d';
  }
};

export const MOUNTAIN_HARE: MammalSpec = fromForm(HARE_FORM, harePaint, '#1a1208', 'bound', [0, 0.025, -0.04]);

/**
 * A red deer: the black-tail's body with a short tail, and a stag's antlers sweeping up and back
 * and wide, a brow tine forward, a tine half way, and a fork at the crown. The kind draws it a
 * little larger.
 */
function redDeerForm(): MammalForm {
  const R = BT.antlers!.root;
  const at = (x: number, y: number, z: number): V3 => [x, R[1] + y, R[2] + z];
  // Out and back from the skull, then up, the tips turning in a little at the crown.
  const beam = [at(0.04, 0.02, -0.01), at(0.09, 0.1, -0.06), at(0.17, 0.2, -0.13), at(0.25, 0.3, -0.18), at(0.31, 0.41, -0.19), at(0.34, 0.51, -0.15), at(0.33, 0.6, -0.09)];
  return {
    ...BT,
    tailFur: 0.06,
    ear: { ...BT.ear, len: 0.15, w: 0.085 },
    tail: { pts: [[0, 0.206, -0.48], [0, 0.175, -0.505], [0, 0.14, -0.518], [0, 0.115, -0.52]], r: [[0.032, 0.02], [0.036, 0.022], [0.028, 0.017], [0.012, 0.009]] },
    antlers: {
      root: R,
      r0: 0.02,
      r1: 0.006,
      pts: [
        beam,
        // The brow tine, forward over the face.
        [beam[1], at(0.11, 0.13, 0.03), at(0.12, 0.17, 0.11)],
        // The trez, half way up, forward.
        [beam[3], at(0.28, 0.36, -0.1), at(0.29, 0.41, -0.03)],
        // The crown: a fork back from the top.
        [beam[5], at(0.38, 0.58, -0.22), at(0.4, 0.63, -0.26)],
      ],
    },
  };
}

function redDeerPaint(f: MammalForm): Paint {
  const back = '#553422';
  const side = '#73482f';
  const belly = '#a89886';
  const mane = '#3e2a1e';
  const face = '#6a4630';
  const patch = '#cbb593';
  const E = f.eye;
  // The pale rump patch, wide round the short tail, bordered darker.
  const rump = (p: V3) => p[2] < -0.43 && p[1] > -0.03 && p[1] < 0.25 && Math.abs(p[0]) < 0.105;
  const edge = (p: V3) => p[2] < -0.4 && p[1] > -0.06 && p[1] < 0.28 && Math.abs(p[0]) < 0.13;
  const H = f.head.pts;
  const a0 = H[0];
  const a1 = H[H.length - 1];
  const hl = Math.hypot(a1[1] - a0[1], a1[2] - a0[2]);
  const along = (p: V3) => ((p[1] - a0[1]) * (a1[1] - a0[1]) + (p[2] - a0[2]) * (a1[2] - a0[2])) / (hl * hl);
  return (part: Part, u, v, p) => {
    const d = down(v);
    switch (part) {
      case 'body': {
        if (rump(p)) return patch;
        if (edge(p)) return mix(back, '#2c1d14', 0.5);
        const c = counter(back, side, belly, d, 0.8, 0.1);
        // The darker neck's color runs a little way back over the shoulders.
        return mottle(mix(c, mane, sm(0.75, 0.95, u) * (1 - sm(0.4, 0.7, d)) * 0.6), p, d > 0.85 ? 0.02 : 0.05, 9);
      }
      case 'neck':
        return mottle(counter(mane, mix(mane, side, 0.25), mix(mane, belly, 0.3), d, 0.8, 0.15), p, 0.05, 9);
      case 'head': {
        const t = along(p);
        const er = Math.hypot(Math.abs(p[0]) - E.c[0], p[1] - E.c[1], p[2] - E.c[2]);
        const base = counter(mix(face, back, 0.3), face, mix(face, belly, 0.5), d, 0.72, 0.12);
        if (er < E.r * 1.3) return mix(base, '#cbbfae', 0.5);
        if (d > 0.7 && t > 0.15) return mix(base, '#cdbfa8', sm(0.7, 0.8, d) * 0.7);
        if (t > 0.8) return mix(base, '#3a2c24', sm(0.8, 0.9, t) * 0.5);
        return mottle(base, p, 0.04, 14);
      }
      case 'nose':
        return '#17120f';
      case 'ear': {
        if (u > 0.9) return '#2b211b';
        if (d < 0.36) return mix('#cdbfac', '#ad9c86', u);
        if (d < 0.46) return '#3e2e24';
        return mix(face, back, 0.2);
      }
      case 'tail':
        return d > 0.7 ? mix(patch, side, 0.35) : patch;
      case 'leg': {
        if (u > 0.93) return '#1b1714';
        const outer = mix(side, '#6a4b36', sm(0.25, 0.6, u));
        const inner = Math.max(0, Math.sin((v - 0.5) * Math.PI * 2.2)) * sm(0.12, 0.35, u) * (1 - sm(0.75, 0.92, u));
        return mottle(mix(outer, '#bcae9a', 0.5 * inner), p, 0.04, 14);
      }
      case 'antler':
        return mix('#5a4836', '#e2d6bf', sm(0.45, 1, u));
      case 'eyeShine':
        return '#f6f6f6';
      default:
        return '#0f0b09';
    }
  };
}

const RD = redDeerForm();

/** Red deer of the highland moor: red-brown, a dark neck, a big pale rump patch. */
export const RED_DEER: MammalSpec = fromForm(RD, redDeerPaint(RD), '#0f0b09', 'walk', [0, 0.1, -0.06]);
