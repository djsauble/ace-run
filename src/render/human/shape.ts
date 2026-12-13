/**
 * Appearance to body shape. MakeHuman's macro targets are a grid over gender, muscle, weight, and
 * height; a body is the sum of the grid corners weighted by how close the golfer is to each. Local
 * measure targets then set shoulders, hips, chest, and waist.
 */
import { createRng, hashSeed } from '../../core/rng';
import type { GolferAppearance } from '../../core/types';
import type { HumanAsset } from './asset';

export type Frame = 'masc' | 'fem';

export interface ShapeParams {
  frame: Frame;
  /** MakeHuman macro values, 0..1 with 0.5 average. */
  gender: number;
  muscle: number;
  weight: number;
  height: number;
  /** Cup size, 0..1 with 0.5 average. Feminine frames only. */
  cup: number;
  /** Local measures, -1..1. */
  shoulders: number;
  hips: number;
  waist: number;
  vshape: number;
  upperarm: number;
  thigh: number;
  /** Upper arm and forearm length, -1..1. */
  armLength: number;
  /** Face and head detail: bipolar values -1..1 by target stem, and head-shape weights 0..1. */
  face: Record<string, number>;
  headShape: Record<string, number>;
}

/** Bipolar face targets and how far each one varies between golfers (1 sd, of -1..1). */
const FACE_SPREAD: Record<string, number> = {
  'nose-scale-horiz': 0.35, 'nose-scale-vert': 0.3, 'nose-scale-depth': 0.3, 'nose-hump': 0.35, 'nose-trans': 0.25,
  'mouth-scale-horiz': 0.3, 'mouth-upperlip-volume': 0.35, 'mouth-lowerlip-volume': 0.35,
  'chin-width': 0.35, 'chin-prominent': 0.35, 'chin-height': 0.3, 'chin-bones': 0.35,
  'cheek-bones': 0.35, 'cheek-volume': 0.3, 'forehead-scale-vert': 0.3,
  'eyebrows-trans': 0.25, 'eyebrows-angle': 0.3, 'head-fat': 0.2, 'neck-scale-horiz': 0.2,
};
const HEAD_SHAPES = ['square', 'oval', 'round', 'triangular'];

/** Same inference as the current renderer's softness: chest decides, hips and shoulders nudge. */
export function inferFrame(app: GolferAppearance): Frame {
  if (app.frame) return app.frame;
  const score = (app.chest - 0.3) * 2 + (app.hips - app.shoulders) * 0.5;
  return score > 0 ? 'fem' : 'masc';
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * MakeHuman's feminine body has an arm span of 0.96 of its height, short of a real woman's (about
 * 1.0) and of the masculine body's (1.06). The throw keys are one set for every body, scaled by
 * height, and arms that short could not reach the throw model's release point: the hand stopped
 * 17 to 20 mm high and the disc hopped as it left. This brings the span to about 1.03, enough for
 * every throw to reach with a few millimeters to spare.
 */
const FEM_ARM_LENGTH = 0.45;
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));

/** `seed` (the golfer id) picks a stable face; the same id always gives the same features. */
export function shapeParams(app: GolferAppearance, seed = 'golfer'): ShapeParams {
  const frame = inferFrame(app);
  const fem = frame === 'fem';
  const rng = createRng(hashSeed('human-face', seed));
  const face: Record<string, number> = {};
  for (const [k, sd] of Object.entries(FACE_SPREAD)) face[k] = clamp1(rng.gauss() * sd);
  // Frame nudges: stronger jaw and brow for masculine faces, fuller lips for feminine ones.
  face['chin-width'] = clamp1(face['chin-width'] + (fem ? -0.15 : 0.2));
  face['chin-bones'] = clamp1(face['chin-bones'] + (fem ? -0.1 : 0.2));
  face['mouth-upperlip-volume'] = clamp1(face['mouth-upperlip-volume'] + (fem ? 0.2 : 0));
  face['mouth-lowerlip-volume'] = clamp1(face['mouth-lowerlip-volume'] + (fem ? 0.2 : 0));
  face['head-fat'] = clamp1(face['head-fat'] + (app.build - 0.4) * 0.6);
  face['neck-scale-horiz'] = clamp1(face['neck-scale-horiz'] + (fem ? -0.1 : 0.15) + (app.muscle - 0.5) * 0.6 + (app.build - 0.4) * 0.4);
  const headShape: Record<string, number> = {};
  const pick = HEAD_SHAPES[rng.int(HEAD_SHAPES.length)];
  headShape[pick] = 0.25 + 0.35 * rng.next();
  // Typical heights by frame; MakeHuman's height targets carry the long-legged, small-headed look.
  const avgH = fem ? 1.65 : 1.78;
  const muscle = clamp01(0.5 + (app.muscle - 0.5) * 0.9);
  const weight = clamp01(0.5 + (app.build - 0.5) * 0.95);
  return {
    frame,
    gender: fem ? 0 : 1,
    muscle,
    weight,
    height: clamp01(0.5 + (app.heightM - avgH) / 0.36),
    cup: fem ? clamp01(0.5 + (app.chest - 0.45) * 1.6) : 0.5,
    // MakeHuman's average man has narrow, sloping shoulders next to a golfer's.
    shoulders: clamp1((app.shoulders - 0.5) * 1.3 + (fem ? 0 : 0.25)),
    hips: clamp1((app.hips - 0.5) * 1.3 + (fem ? 0.1 : 0)),
    waist: clamp1((app.build - 0.45) * 0.4 - (app.muscle - 0.5) * 0.5),
    vshape: clamp1((app.muscle - 0.5) * 0.8 + (app.shoulders - app.hips) * 0.6),
    upperarm: clamp1((app.muscle - 0.5) * 0.6),
    thigh: clamp1((app.muscle - 0.5) * 0.4 + (fem ? (app.hips - 0.5) * 0.6 : 0)),
    armLength: fem ? FEM_ARM_LENGTH : 0,
    face,
    headShape,
  };
}

/** Weight of the min / average / max level for a macro value in 0..1. */
function levels(v: number): [number, number, number] {
  if (v < 0.5) return [(0.5 - v) * 2, 1 - (0.5 - v) * 2, 0];
  return [0, 1 - (v - 0.5) * 2, (v - 0.5) * 2];
}

const LEVEL = ['min', 'average', 'max'] as const;

export function targetWeights(p: ShapeParams): [string, number][] {
  const out: [string, number][] = [];
  const add = (name: string, w: number) => {
    if (Math.abs(w) > 1e-4) out.push([name, w]);
  };
  const genders: [string, number][] = [['female', 1 - p.gender], ['male', p.gender]];
  const mw = levels(p.muscle), ww = levels(p.weight);
  for (const [g, wg] of genders) {
    if (wg <= 0) continue;
    add(`gender/${g}`, wg);
    for (let m = 0; m < 3; m++) {
      for (let w = 0; w < 3; w++) {
        if (m === 1 && w === 1) continue;
        add(`universal/${g}/${LEVEL[m]}muscle-${LEVEL[w]}weight`, wg * mw[m] * ww[w]);
      }
    }
    if (p.height < 0.5) add(`height/${g}/min`, wg * (0.5 - p.height) * 2);
    else add(`height/${g}/max`, wg * (p.height - 0.5) * 2);
  }
  const fw = 1 - p.gender;
  if (p.cup < 0.5) add('breast/mincup', fw * (0.5 - p.cup) * 2);
  else add('breast/maxcup', fw * (p.cup - 0.5) * 2);
  const bi = (name: string, v: number) => add(`${name}-${v < 0 ? 'decr' : 'incr'}`, Math.abs(v));
  bi('measure/shoulder-dist', p.shoulders);
  bi('measure/hips-circ', p.hips);
  bi('measure/waist-circ', p.waist);
  bi('measure/upperarm-circ', p.upperarm);
  bi('measure/thigh-circ', p.thigh);
  bi('measure/upperarm-length', p.armLength);
  bi('measure/lowerarm-length', p.armLength);
  bi('torso/vshape', p.vshape);
  for (const [k, v] of Object.entries(p.face)) bi(`face/${k}`, v);
  for (const [k, v] of Object.entries(p.headShape)) add(`face/head-${k}`, v);
  return out;
}

/** Rest positions plus the weighted targets. */
export function morph(asset: HumanAsset, weights: [string, number][]): Float32Array {
  const out = asset.pos.slice();
  for (const [name, w] of weights) {
    const t = asset.targets.get(name);
    if (!t) throw new Error(`human asset has no target ${name}`);
    const s = t.scale * w;
    const idx = t.idx, d = t.delta;
    for (let i = 0; i < idx.length; i++) {
      const o = idx[i] * 3;
      out[o] += d[i * 3] * s;
      out[o + 1] += d[i * 3 + 1] * s;
      out[o + 2] += d[i * 3 + 2] * s;
    }
  }
  return out;
}
