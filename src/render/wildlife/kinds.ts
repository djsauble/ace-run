/**
 * The animals: what each looks like (shapes.ts), how it moves, how far it lets a disc or a golfer
 * come, and what it says when it goes. Numbers are field-guide values, rounded.
 */
import { F_DEEP, F_ROUGH } from './habitat';
import { BLACKTAIL, JACKRABBIT, MOUNTAIN_HARE, MULE_DEER, RABBIT, RED_DEER, SQUIRREL } from './mammalShapes';
import {
  BUZZARD, CROW, GULL, HAWK, HOUSE_SPARROW, JUNCO, LIZARD, MALLARD_DRAKE, MALLARD_HEN, PELICAN, QUAIL, RAVEN, RED_GROUSE, ROBIN, SANDERLING,
  type Spec,
} from './shapes';

/** The kinds with a body plan of their own. */
export type BaseKindId =
  | 'squirrel' | 'robin' | 'junco' | 'crow' | 'drake' | 'hen'
  | 'pelican' | 'gull' | 'sanderling' | 'rabbit'
  | 'hawk' | 'raven' | 'quail' | 'lizard' | 'jackrabbit' | 'deer' | 'muledeer';

/** Kinds that are another kind re-dressed: its body, gait, and habits in another coat. */
export type RedressId = 'sparrow' | 'reddeer' | 'hare' | 'grouse' | 'buzzard';

export type KindId = BaseKindId | RedressId;

/** How a bird flies: steady beats, bursts with closed-wing bounds, beats between long glides, or almost all glide. */
export type FlightStyle = 'flap' | 'bound' | 'flapGlide' | 'glide' | 'whirr';
/** How it gets about on the ground. */
export type GroundStyle = 'walk' | 'hop' | 'run' | 'bound' | 'scuttle' | 'crawl';

export interface KindDef {
  id: KindId;
  /** The kind whose habits it has: itself, or the kind it re-dresses. Brains branch on this, never on `id`. */
  base: BaseKindId;
  spec: Spec;
  /** Body size against the body plan, before the jitter (1 when unset). */
  size?: number;
  /** Habitat flags of the ground it forages on, where they differ from its base kind's. */
  need?: number;
  /** A disc whose path comes this close stirs it (m). Nearer and faster stirs it more. */
  react: number;
  /** Inside this it at least turns to watch a passing disc (m). */
  look: number;
  /** Room it keeps from a golfer (m). */
  golferClear: number;
  ground: { style: GroundStyle; walk: number; run: number; stride: number };
  fly: { style: FlightStyle; speed: number; flapHz: number; flapAmp: number; turn: number; climb: number } | null;
  /** Sound ids (registered by src/audio/wildlife.ts): wings on a flush, and an alarm call. */
  sound: { wings?: string; call?: string; callChance: number };
  /** Size jitter between individuals, ±. */
  jitter: number;
  /** Beyond this it is smaller than a pixel or two at 720p, so it is not drawn (m). */
  drawM: number;
  /** Body pitch when standing (negative is head up). */
  standPitch: number;
  /** Past this the cheap far shape is drawn instead (m). */
  farM?: number;
  /**
   * A big animal's distances (m): it stares and walks off from a golfer inside `golfer` or a disc
   * whose path will pass inside `disc`, and bounds away inside `golferFlee`, `discFlee`, or from a
   * disc that comes down inside `landing`.
   */
  wary?: { golfer: number; golferFlee: number; disc: number; discFlee: number; landing: number };
  /**
   * Deer: two of a group that come to stand inside each other always part, whichever can soonest
   * walking straight out by every rule (deer.ts planClear). Unset, they part as the first courses'
   * deer always have, so those courses play exactly as they did.
   */
  surePart?: boolean;
}

/** Height of the body center above level ground when standing with the body at `pitch`. */
export function standY(spec: Spec, pitch = 0): number {
  if (spec.rig === 'bird') {
    const hy = spec.legs.hip[1];
    const hz = spec.legs.hip[2];
    // The hip turns with the body; the legs stay vertical below it.
    return spec.legs.len - hy - (Math.cos(pitch) * hy - Math.sin(pitch) * hz - hy);
  }
  const L = spec.legs;
  return -Math.min(L.front[1] - L.frontLen, L.hind[1] - L.hindLen);
}

/** Rough reach from the body center: half the span for birds, nose to tail for the rest (m). */
export function reach(spec: Spec): number {
  if (spec.rig === 'bird') return Math.max(spec.wing.shoulder[0] + spec.wing.half, (spec.body.z1 - spec.body.z0) * 0.6);
  return Math.max(spec.head.c[2] + spec.head.r[2], -spec.tail.base[2] + spec.tail.len * 0.5);
}

/** Body center above the water line when afloat: a duck or a gull rides high, a pelican lower. */
export function floatY(spec: Spec): number {
  return spec.rig === 'bird' ? spec.body.h * 0.18 : 0;
}

const kind = (k: Omit<KindDef, 'base'>): KindDef => ({ ...k, base: k.id as BaseKindId });

/** Another kind in a new coat: its base's numbers unless `k` says otherwise. */
const redress = (base: KindDef, k: Partial<KindDef> & { id: RedressId; spec: Spec }): KindDef => ({ ...base, ...k, base: base.base });

const BASE: Record<BaseKindId, KindDef> = {
  squirrel: kind({
    id: 'squirrel', spec: SQUIRREL, react: 12, look: 22, golferClear: 9,
    ground: { style: 'bound', walk: 0.9, run: 5, stride: 0.32 }, fly: null,
    sound: { call: 'wildlifeSquirrel', callChance: 0.6 }, jitter: 0.08, drawM: 140, standPitch: 0, farM: 22,
  }),
  robin: kind({
    id: 'robin', spec: ROBIN, react: 9, look: 16, golferClear: 8,
    ground: { style: 'run', walk: 0.5, run: 2.5, stride: 0.06 },
    fly: { style: 'bound', speed: 8, flapHz: 13, flapAmp: 1.0, turn: 5, climb: 3 },
    sound: { wings: 'wildlifeWingsSmall', callChance: 0 }, jitter: 0.06, drawM: 130, standPitch: -0.4,
  }),
  junco: kind({
    id: 'junco', spec: JUNCO, react: 8, look: 14, golferClear: 7,
    ground: { style: 'hop', walk: 0.35, run: 1.5, stride: 0.06 },
    fly: { style: 'bound', speed: 7, flapHz: 16, flapAmp: 1.0, turn: 6, climb: 3 },
    sound: { wings: 'wildlifeWingsSmall', callChance: 0 }, jitter: 0.06, drawM: 100, standPitch: -0.25,
  }),
  crow: kind({
    id: 'crow', spec: CROW, react: 18, look: 30, golferClear: 14,
    ground: { style: 'walk', walk: 0.6, run: 1.8, stride: 0.09 },
    fly: { style: 'flap', speed: 10, flapHz: 4.2, flapAmp: 0.75, turn: 2.6, climb: 3 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeCrow', callChance: 0.7 }, jitter: 0.06, drawM: 260, standPitch: -0.18,
  }),
  drake: kind({
    id: 'drake', spec: MALLARD_DRAKE, react: 14, look: 24, golferClear: 12,
    ground: { style: 'walk', walk: 0.35, run: 1.2, stride: 0.07 },
    fly: { style: 'whirr', speed: 14, flapHz: 6, flapAmp: 0.85, turn: 2.2, climb: 3.5 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeDuck', callChance: 0.6 }, jitter: 0.05, drawM: 240, standPitch: -0.12,
  }),
  hen: kind({
    id: 'hen', spec: MALLARD_HEN, react: 14, look: 24, golferClear: 12,
    ground: { style: 'walk', walk: 0.35, run: 1.2, stride: 0.07 },
    fly: { style: 'whirr', speed: 14, flapHz: 6, flapAmp: 0.85, turn: 2.2, climb: 3.5 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeDuck', callChance: 0.8 }, jitter: 0.05, drawM: 240, standPitch: -0.12,
  }),
  pelican: kind({
    id: 'pelican', spec: PELICAN, react: 22, look: 40, golferClear: 18,
    ground: { style: 'walk', walk: 0.45, run: 1.6, stride: 0.16 },
    fly: { style: 'flapGlide', speed: 11, flapHz: 1.9, flapAmp: 0.72, turn: 0.9, climb: 1.6 },
    sound: { wings: 'wildlifeWingsHeavy', callChance: 0 }, jitter: 0.05, drawM: 900, standPitch: -0.5,
  }),
  gull: kind({
    id: 'gull', spec: GULL, react: 16, look: 30, golferClear: 12,
    ground: { style: 'walk', walk: 0.55, run: 1.6, stride: 0.1 },
    fly: { style: 'glide', speed: 9, flapHz: 2.9, flapAmp: 0.6, turn: 1.8, climb: 2 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeGull', callChance: 0.8 }, jitter: 0.06, drawM: 450, standPitch: -0.2,
  }),
  sanderling: kind({
    id: 'sanderling', spec: SANDERLING, react: 13, look: 20, golferClear: 12,
    ground: { style: 'run', walk: 0.5, run: 2.6, stride: 0.05 },
    fly: { style: 'flap', speed: 12, flapHz: 11, flapAmp: 0.95, turn: 3.5, climb: 2 },
    sound: { wings: 'wildlifeWingsSmall', call: 'wildlifePeep', callChance: 0.5 }, jitter: 0.05, drawM: 110, standPitch: -0.05,
  }),
  rabbit: kind({
    id: 'rabbit', spec: RABBIT, react: 14, look: 24, golferClear: 12,
    ground: { style: 'bound', walk: 0.5, run: 7, stride: 0.45 }, fly: null,
    sound: { callChance: 0 }, jitter: 0.06, drawM: 180, standPitch: 0, farM: 25,
  }),
  hawk: kind({
    id: 'hawk', spec: HAWK, react: 20, look: 40, golferClear: 20,
    ground: { style: 'walk', walk: 0.3, run: 1, stride: 0.1 },
    fly: { style: 'glide', speed: 9, flapHz: 2.6, flapAmp: 0.55, turn: 1.2, climb: 1.5 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeHawk', callChance: 0.5 }, jitter: 0.05, drawM: 450, standPitch: -0.5,
  }),
  raven: kind({
    id: 'raven', spec: RAVEN, react: 20, look: 34, golferClear: 15,
    ground: { style: 'walk', walk: 0.6, run: 1.8, stride: 0.12 },
    fly: { style: 'flap', speed: 10, flapHz: 3.2, flapAmp: 0.7, turn: 2, climb: 2.5 },
    sound: { wings: 'wildlifeWingsLarge', call: 'wildlifeRaven', callChance: 0.7 }, jitter: 0.05, drawM: 320, standPitch: -0.18,
  }),
  quail: kind({
    id: 'quail', spec: QUAIL, react: 12, look: 20, golferClear: 11,
    ground: { style: 'scuttle', walk: 0.45, run: 3.2, stride: 0.07 },
    fly: { style: 'whirr', speed: 12, flapHz: 16, flapAmp: 0.9, turn: 3, climb: 3 },
    sound: { wings: 'wildlifeWingsCovey', call: 'wildlifeQuail', callChance: 0.6 }, jitter: 0.05, drawM: 130, standPitch: -0.1,
  }),
  lizard: kind({
    id: 'lizard', spec: LIZARD, react: 7, look: 12, golferClear: 6,
    ground: { style: 'crawl', walk: 0.4, run: 4, stride: 0.06 }, fly: null,
    sound: { callChance: 0 }, jitter: 0.08, drawM: 70, standPitch: 0,
  }),
  jackrabbit: kind({
    id: 'jackrabbit', spec: JACKRABBIT, react: 18, look: 30, golferClear: 15,
    ground: { style: 'bound', walk: 0.6, run: 9, stride: 0.8 }, fly: null,
    sound: { callChance: 0 }, jitter: 0.05, drawM: 220, standPitch: 0, farM: 32,
  }),
  // Deer: silent, the biggest thing on a hole, and the first to leave.
  deer: kind({
    id: 'deer', spec: BLACKTAIL, react: 25, look: 45, golferClear: 35,
    ground: { style: 'walk', walk: 0.9, run: 6.5, stride: 1.0 }, fly: null,
    sound: { callChance: 0 }, jitter: 0.05, drawM: 520, standPitch: 0, farM: 45,
    wary: { golfer: 35, golferFlee: 20, disc: 25, discFlee: 12, landing: 18 },
  }),
  muledeer: kind({
    id: 'muledeer', spec: MULE_DEER, react: 25, look: 45, golferClear: 35,
    ground: { style: 'walk', walk: 0.9, run: 6.8, stride: 1.0 }, fly: null,
    sound: { callChance: 0 }, jitter: 0.05, drawM: 560, standPitch: 0, farM: 45,
    wary: { golfer: 35, golferFlee: 20, disc: 25, discFlee: 12, landing: 18 },
  }),
};

export const KINDS: Record<KindId, KindDef> = {
  ...BASE,
  // The park's house sparrows hop and flit as the juncos do.
  sparrow: redress(BASE.junco, { id: 'sparrow', spec: HOUSE_SPARROW }),
  // Highland red deer: a little larger than a black-tail, a stag's antlers spread wide.
  reddeer: redress(BASE.deer, { id: 'reddeer', spec: RED_DEER, size: 1.1, drawM: 560, surePart: true }),
  // A mountain hare lies up in the heather.
  hare: redress(BASE.jackrabbit, { id: 'hare', spec: MOUNTAIN_HARE, need: F_DEEP | F_ROUGH }),
  // Red grouse: a quail's habits at half again its size, feeding in the heather.
  grouse: redress(BASE.quail, { id: 'grouse', spec: RED_GROUSE, size: 1.45, need: F_DEEP | F_ROUGH, sound: { wings: 'wildlifeWingsCovey', call: 'wildlifeGrouse', callChance: 0.7 } }),
  buzzard: redress(BASE.hawk, { id: 'buzzard', spec: BUZZARD }),
};

export const KIND_SPECS: Record<string, Spec> = Object.fromEntries(Object.values(KINDS).map((k) => [k.id, k.spec]));
