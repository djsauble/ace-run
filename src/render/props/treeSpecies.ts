/**
 * How each species looks: the ez-tree preset (or own generator) that grows it, its bark, foliage,
 * and how hard its crown is pulled toward the shape physics collides with. Node-safe data.
 *
 * ez-tree presets are in ez-tree's own units (a tree is roughly 30..70 units tall). Branch forces
 * and gnarliness depend on those units, so presets stay in them; the instance fit rescales.
 */
import type { SpeciesId } from '../../core/types';
import type { BrushSpec, CrownShape, ClusterSpec, EzPreset } from './skeleton';

export type BarkSet = 'pine' | 'cedar' | 'brown' | 'smooth';

/** ez-tree's photo leaf cards, or one painted here. */
export type LeafSource = 'ez:pine' | 'ez:oak' | 'ez:ash' | 'ez:aspen' | 'paint:cedar' | 'paint:juniper' | 'paint:sage';

export interface LeafLook {
  source: LeafSource;
  /** Target foliage color (sRGB hex). */
  color: string;
  /** 0 keeps the texture's own color, 1 maps its brightness onto `color`. */
  recolor: number;
  /** Brightness multiplier after recoloring. */
  gain: number;
  /** Light passing through the leaves, 0..1. */
  translucency: number;
}

export interface SpeciesLook {
  grow: { kind: 'ez'; preset: EzPreset } | { kind: 'snag' } | { kind: 'cluster'; spec: ClusterSpec } | { kind: 'brush'; spec: BrushSpec };
  variants: number;
  crown: { shape: CrownShape; strength: number };
  /**
   * `gain` brightens a dark bark photo past what a tint can. `paint` draws the bark's color in the
   * shader over the set's relief: 'birch' is white with dark lenticels and a black, furrowed base.
   */
  bark: { set: BarkSet; tint: string; tileM: number; flare: number; flareHeightM: number; gain?: number; paint?: 'birch'; moss?: number };
  leaf: LeafLook | null;
  /** Card shape and size, and how round the crown shades. */
  card: { aspect: number; scale: number; round: number };
  /** Per-instance color spread for leaves (0..1). */
  colorJitter: number;
}

type Partial2<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

function ez(type: EzPreset['type'], b: Partial2<EzPreset['branch']>, leaves: Partial<EzPreset['leaves']>): EzPreset {
  return {
    type,
    branch: {
      levels: b.levels ?? 1,
      angle: { 1: 70, 2: 60, 3: 60, ...b.angle },
      children: { 0: 7, 1: 7, 2: 5, ...b.children },
      force: { direction: { x: 0, y: 1, z: 0 }, strength: 0.01, ...b.force },
      gnarliness: { 0: 0.15, 1: 0.2, 2: 0.3, 3: 0.02, ...b.gnarliness },
      length: { 0: 20, 1: 20, 2: 10, 3: 1, ...b.length },
      radius: { 0: 1.5, 1: 0.7, 2: 0.7, 3: 0.7, ...b.radius },
      sections: { 0: 12, 1: 10, 2: 8, 3: 6, ...b.sections },
      segments: { 0: 8, 1: 6, 2: 4, 3: 3, ...b.segments },
      start: { 1: 0.4, 2: 0.3, 3: 0.3, ...b.start },
      taper: { 0: 0.7, 1: 0.7, 2: 0.7, 3: 0.7, ...b.taper },
      twist: { 0: 0, 1: 0, 2: 0, 3: 0, ...b.twist },
    },
    leaves: { billboard: 'double', angle: 10, count: 1, start: 0, size: 2.5, sizeVariance: 0.7, ...leaves },
  };
}

export const SPECIES_LOOK: Record<SpeciesId, SpeciesLook> = {
  fir: {
    grow: {
      kind: 'ez',
      preset: ez('evergreen', {
        levels: 1, angle: { 1: 100 }, children: { 0: 92 }, force: { strength: -0.002 },
        gnarliness: { 0: 0.015, 1: 0.12 }, length: { 0: 60, 1: 14 }, radius: { 0: 1.0, 1: 0.26 },
        sections: { 0: 16, 1: 6 }, segments: { 0: 8, 1: 4 }, start: { 1: 0.36 },
      }, { angle: 32, count: 18, start: 0.08, size: 2.8, sizeVariance: 0.25 }),
    },
    variants: 3,
    crown: { shape: 'cone', strength: 0.7 },
    bark: { set: 'pine', tint: '#e0c8b8', tileM: 1.4, flare: 0.25, flareHeightM: 0.7, gain: 1.3, moss: 0.7 },
    leaf: { source: 'ez:pine', color: '#2c4428', recolor: 0.55, gain: 0.95, translucency: 0.25 },
    card: { aspect: 0.8, scale: 1, round: 0.6 },
    colorJitter: 0.12,
  },
  cedar: {
    grow: {
      kind: 'ez',
      preset: ez('evergreen', {
        levels: 1, angle: { 1: 116 }, children: { 0: 85 }, force: { strength: -0.004 },
        gnarliness: { 0: 0.02, 1: 0.16 }, length: { 0: 55, 1: 16 }, radius: { 0: 1.35, 1: 0.25 },
        sections: { 0: 16, 1: 7 }, segments: { 0: 8, 1: 4 }, start: { 1: 0.13 },
      }, { angle: 58, count: 21, start: 0.08, size: 4.8, sizeVariance: 0.3 }),
    },
    variants: 3,
    crown: { shape: 'cone', strength: 0.85 },
    bark: { set: 'cedar', tint: '#f0c8b0', tileM: 1.2, flare: 0.7, flareHeightM: 1.1, gain: 2.2, moss: 0.6 },
    leaf: { source: 'paint:cedar', color: '#3f5a26', recolor: 0.35, gain: 1.0, translucency: 0.3 },
    card: { aspect: 0.85, scale: 1, round: 0.55 },
    colorJitter: 0.1,
  },
  maple: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 50, 2: 45, 3: 35 }, children: { 0: 8, 1: 5, 2: 3 }, force: { strength: -0.015 },
        gnarliness: { 0: 0.03, 1: 0.15, 2: 0.12, 3: 0.08 }, length: { 0: 38, 1: 26, 2: 14, 3: 6 },
        radius: { 0: 2.2, 1: 0.65, 2: 0.65, 3: 0.9 }, sections: { 0: 12, 1: 8, 2: 6, 3: 3 },
        segments: { 0: 10, 1: 6, 2: 4, 3: 3 }, start: { 1: 0.42, 2: 0.15, 3: 0 }, taper: { 0: 0.7, 1: 0.55, 2: 0.7, 3: 0.7 },
      }, { angle: 35, count: 12, start: 0.05, size: 5.6, sizeVariance: 0.45 }),
    },
    variants: 3,
    crown: { shape: 'ellipsoid', strength: 0.5 },
    bark: { set: 'brown', tint: '#d8d8c8', tileM: 1.3, flare: 0.2, flareHeightM: 0.6, moss: 0.5 },
    leaf: { source: 'ez:oak', color: '#4f7a2a', recolor: 0.6, gain: 1.05, translucency: 0.45 },
    card: { aspect: 1, scale: 1, round: 0.6 },
    colorJitter: 0.15,
  },
  alder: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 38, 2: 42, 3: 35 }, children: { 0: 9, 1: 4, 2: 3 }, force: { strength: 0.006 },
        gnarliness: { 0: 0.02, 1: 0.14, 2: 0.12, 3: 0.08 }, length: { 0: 52, 1: 16, 2: 9, 3: 4 },
        radius: { 0: 1.3, 1: 0.5, 2: 0.6, 3: 0.8 }, sections: { 0: 12, 1: 7, 2: 5, 3: 3 },
        segments: { 0: 8, 1: 5, 2: 3, 3: 3 }, start: { 1: 0.45, 2: 0.2, 3: 0 }, taper: { 0: 0.75, 1: 0.6, 2: 0.7, 3: 0.7 },
      }, { angle: 30, count: 12, start: 0.05, size: 4.3, sizeVariance: 0.45 }),
    },
    variants: 3,
    crown: { shape: 'ellipsoid', strength: 0.5 },
    bark: { set: 'smooth', tint: '#b4bcc2', tileM: 1.0, flare: 0.12, flareHeightM: 0.5, moss: 0.7 },
    leaf: { source: 'ez:aspen', color: '#4a7330', recolor: 0.9, gain: 1.0, translucency: 0.45 },
    card: { aspect: 1, scale: 1, round: 0.6 },
    colorJitter: 0.12,
  },
  pine: {
    grow: {
      kind: 'ez',
      preset: ez('evergreen', {
        levels: 2, angle: { 1: 68, 2: 42 }, children: { 0: 26, 1: 4 }, force: { strength: 0.004 },
        gnarliness: { 0: 0.1, 1: 0.22, 2: 0.2 }, length: { 0: 32, 1: 17, 2: 7 }, radius: { 0: 1.1, 1: 0.45, 2: 0.6 },
        sections: { 0: 10, 1: 6, 2: 4 }, segments: { 0: 8, 1: 4, 2: 3 }, start: { 1: 0.22, 2: 0.3 },
      }, { angle: 26, count: 11, start: 0.12, size: 3.4, sizeVariance: 0.3 }),
    },
    variants: 3,
    crown: { shape: 'cone', strength: 0.7 },
    bark: { set: 'pine', tint: '#d0beb0', tileM: 1.0, flare: 0.2, flareHeightM: 0.5 },
    leaf: { source: 'ez:pine', color: '#3c5a2a', recolor: 0.45, gain: 1.0, translucency: 0.25 },
    card: { aspect: 0.9, scale: 1, round: 0.6 },
    colorJitter: 0.12,
  },
  oak: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 66, 2: 50, 3: 40 }, children: { 0: 6, 1: 6, 2: 3 }, force: { strength: -0.02 },
        gnarliness: { 0: 0.05, 1: 0.18, 2: 0.15, 3: 0.1 }, length: { 0: 22, 1: 30, 2: 15, 3: 6 },
        radius: { 0: 2.6, 1: 0.75, 2: 0.65, 3: 0.9 }, sections: { 0: 10, 1: 9, 2: 6, 3: 3 },
        segments: { 0: 10, 1: 6, 2: 4, 3: 3 }, start: { 1: 0.45, 2: 0.15, 3: 0 }, taper: { 0: 0.6, 1: 0.55, 2: 0.7, 3: 0.7 },
      }, { angle: 35, count: 13, start: 0, size: 4.4, sizeVariance: 0.45 }),
    },
    variants: 3,
    crown: { shape: 'dome', strength: 0.45 },
    bark: { set: 'brown', tint: '#c8beb4', tileM: 1.2, flare: 0.25, flareHeightM: 0.6 },
    leaf: { source: 'ez:oak', color: '#33502a', recolor: 0.7, gain: 0.9, translucency: 0.3 },
    card: { aspect: 1, scale: 0.85, round: 0.6 },
    colorJitter: 0.12,
  },
  // Oregon white oak: a crooked, mossy trunk that forks low into a few heavy limbs, each kinking
  // out and up to a broad, open crown, with lesser limbs left along the trunk below it.
  garry: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 48, 2: 58, 3: 48 }, children: { 0: 6, 1: 5, 2: 3 }, force: { strength: -0.004 },
        gnarliness: { 0: 0.1, 1: 0.36, 2: 0.3, 3: 0.14 }, length: { 0: 36, 1: 31, 2: 17, 3: 7 },
        radius: { 0: 2.2, 1: 0.74, 2: 0.6, 3: 0.8 }, sections: { 0: 12, 1: 8, 2: 6, 3: 3 },
        segments: { 0: 10, 1: 6, 2: 4, 3: 3 }, start: { 1: 0.3, 2: 0.18, 3: 0 }, taper: { 0: 0.68, 1: 0.58, 2: 0.7, 3: 0.7 },
      }, { angle: 46, count: 9, start: 0.3, size: 6.6, sizeVariance: 0.5 }),
    },
    variants: 4,
    crown: { shape: 'ellipsoid', strength: 0.3 },
    bark: { set: 'brown', tint: '#d6d8cc', tileM: 1.0, flare: 0.34, flareHeightM: 0.7, gain: 1.7, moss: 0.9 },
    leaf: { source: 'ez:oak', color: '#4f7c2e', recolor: 0.7, gain: 1.0, translucency: 0.42 },
    card: { aspect: 1, scale: 0.95, round: 0.6 },
    colorJitter: 0.16,
  },
  cottonwood: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 42, 2: 45, 3: 40 }, children: { 0: 7, 1: 5, 2: 3 }, force: { strength: -0.008 },
        gnarliness: { 0: 0.03, 1: 0.14, 2: 0.12, 3: 0.08 }, length: { 0: 44, 1: 28, 2: 14, 3: 5 },
        radius: { 0: 2.8, 1: 0.62, 2: 0.65, 3: 0.9 }, sections: { 0: 12, 1: 8, 2: 6, 3: 3 },
        segments: { 0: 10, 1: 6, 2: 4, 3: 3 }, start: { 1: 0.45, 2: 0.15, 3: 0 }, taper: { 0: 0.7, 1: 0.55, 2: 0.7, 3: 0.7 },
      }, { angle: 35, count: 12, start: 0.05, size: 5.0, sizeVariance: 0.45 }),
    },
    variants: 3,
    crown: { shape: 'ellipsoid', strength: 0.45 },
    bark: { set: 'brown', tint: '#e4dcd0', tileM: 1.5, flare: 0.25, flareHeightM: 0.7 },
    leaf: { source: 'ez:aspen', color: '#5d8a30', recolor: 0.85, gain: 1.05, translucency: 0.5 },
    card: { aspect: 1, scale: 1, round: 0.6 },
    colorJitter: 0.12,
  },
  juniper: {
    grow: {
      kind: 'ez',
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 38, 2: 42, 3: 40 }, children: { 0: 5, 1: 4, 2: 3 }, force: { strength: 0.012 },
        gnarliness: { 0: 0.25, 1: 0.3, 2: 0.25, 3: 0.1 }, length: { 0: 6, 1: 15, 2: 8, 3: 3 },
        radius: { 0: 1.0, 1: 0.55, 2: 0.6, 3: 0.6 }, sections: { 0: 4, 1: 6, 2: 4, 3: 3 },
        segments: { 0: 8, 1: 5, 2: 3, 3: 3 }, start: { 1: 0.0, 2: 0.15, 3: 0.2 }, taper: { 0: 0.35, 1: 0.6, 2: 0.6, 3: 0.7 },
      }, { angle: 40, count: 10, start: 0.1, size: 2.7, sizeVariance: 0.3 }),
    },
    variants: 3,
    crown: { shape: 'cone', strength: 0.9 },
    bark: { set: 'cedar', tint: '#c4c0bc', tileM: 0.8, flare: 0.2, flareHeightM: 0.3, gain: 2 },
    leaf: { source: 'paint:juniper', color: '#55664a', recolor: 0.3, gain: 1.0, translucency: 0.15 },
    card: { aspect: 0.95, scale: 1, round: 0.65 },
    colorJitter: 0.1,
  },
  pinyon: {
    grow: {
      kind: 'ez',
      preset: ez('evergreen', {
        levels: 2, angle: { 1: 72, 2: 45 }, children: { 0: 24, 1: 4 }, force: { strength: 0.005 },
        gnarliness: { 0: 0.12, 1: 0.24, 2: 0.2 }, length: { 0: 26, 1: 16, 2: 6 }, radius: { 0: 1.1, 1: 0.5, 2: 0.6 },
        sections: { 0: 10, 1: 6, 2: 4 }, segments: { 0: 8, 1: 4, 2: 3 }, start: { 1: 0.1, 2: 0.3 },
      }, { angle: 26, count: 11, start: 0.1, size: 3.3, sizeVariance: 0.3 }),
    },
    variants: 3,
    crown: { shape: 'cone', strength: 0.7 },
    bark: { set: 'pine', tint: '#d4c8c0', tileM: 0.9, flare: 0.2, flareHeightM: 0.4 },
    leaf: { source: 'ez:pine', color: '#4b5e3c', recolor: 0.55, gain: 0.95, translucency: 0.2 },
    card: { aspect: 0.9, scale: 1, round: 0.6 },
    colorJitter: 0.1,
  },
  birch: {
    grow: {
      kind: 'ez',
      // Slender and upright: a straight leader, short light limbs, a narrow open crown.
      preset: ez('deciduous', {
        levels: 3, angle: { 1: 34, 2: 40, 3: 35 }, children: { 0: 10, 1: 4, 2: 3 }, force: { strength: 0.012 },
        gnarliness: { 0: 0.015, 1: 0.12, 2: 0.14, 3: 0.1 }, length: { 0: 60, 1: 13, 2: 8, 3: 4 },
        radius: { 0: 0.95, 1: 0.38, 2: 0.55, 3: 0.75 }, sections: { 0: 12, 1: 7, 2: 5, 3: 3 },
        segments: { 0: 8, 1: 5, 2: 3, 3: 3 }, start: { 1: 0.42, 2: 0.2, 3: 0 }, taper: { 0: 0.8, 1: 0.65, 2: 0.7, 3: 0.7 },
      }, { angle: 28, count: 12, start: 0.05, size: 3.4, sizeVariance: 0.4 }),
    },
    variants: 3,
    crown: { shape: 'ellipsoid', strength: 0.55 },
    bark: { set: 'smooth', tint: '#ffffff', tileM: 0.55, flare: 0.1, flareHeightM: 0.4, paint: 'birch' },
    leaf: { source: 'ez:aspen', color: '#7a9e3c', recolor: 0.9, gain: 1.1, translucency: 0.55 },
    card: { aspect: 1, scale: 0.75, round: 0.6 },
    colorJitter: 0.12,
  },
  snag: {
    grow: { kind: 'snag' },
    variants: 3,
    crown: { shape: 'cone', strength: 0 },
    bark: { set: 'smooth', tint: '#d6d2ca', tileM: 1.2, flare: 0.3, flareHeightM: 0.6 },
    leaf: null,
    card: { aspect: 1, scale: 1, round: 0.5 },
    colorJitter: 0,
  },
  shrub: {
    grow: { kind: 'cluster', spec: { stems: [3, 5], cards: 90, cardSize: 0.7, spread: 0.6, stemRadius: 0.05 } },
    variants: 3,
    crown: { shape: 'dome', strength: 0 },
    bark: { set: 'smooth', tint: '#6e6458', tileM: 0.5, flare: 0, flareHeightM: 0.1 },
    leaf: { source: 'ez:ash', color: '#3a5a26', recolor: 0.75, gain: 0.9, translucency: 0.35 },
    card: { aspect: 1, scale: 1, round: 0.7 },
    colorJitter: 0.18,
  },
  // Snowberry and blackberry: a wide, lax mound of arching canes and small leaves.
  bramble: {
    grow: { kind: 'brush', spec: { canes: [9, 14], cards: 190, cardSize: 0.42, arch: 0.9, stemRadius: 0.025 } },
    variants: 4,
    crown: { shape: 'dome', strength: 0 },
    bark: { set: 'smooth', tint: '#a09480', tileM: 0.5, flare: 0, flareHeightM: 0.1 },
    leaf: { source: 'ez:ash', color: '#517a36', recolor: 0.8, gain: 0.95, translucency: 0.4 },
    card: { aspect: 1, scale: 1, round: 0.7 },
    colorJitter: 0.24,
  },
  // Hazel, ninebark, and rose in one mass: many thin stems, small leaves, lighter than the salal under it.
  thicket: {
    grow: { kind: 'brush', spec: { canes: [8, 12], cards: 230, cardSize: 0.4, arch: 0.35, stemRadius: 0.03 } },
    variants: 4,
    crown: { shape: 'dome', strength: 0 },
    bark: { set: 'smooth', tint: '#a89c88', tileM: 0.5, flare: 0, flareHeightM: 0.1 },
    leaf: { source: 'ez:aspen', color: '#5a8632', recolor: 0.8, gain: 0.95, translucency: 0.45 },
    card: { aspect: 1, scale: 1, round: 0.7 },
    colorJitter: 0.22,
  },
  sage: {
    grow: { kind: 'cluster', spec: { stems: [4, 6], cards: 80, cardSize: 0.65, spread: 0.5, stemRadius: 0.035 } },
    variants: 3,
    crown: { shape: 'dome', strength: 0 },
    bark: { set: 'smooth', tint: '#7a7064', tileM: 0.5, flare: 0, flareHeightM: 0.1 },
    leaf: { source: 'paint:sage', color: '#8f9a80', recolor: 0.2, gain: 1.0, translucency: 0.15 },
    card: { aspect: 1, scale: 1, round: 0.7 },
    colorJitter: 0.1,
  },
};
