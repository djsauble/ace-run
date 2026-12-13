/**
 * Ground looks per theme: which photo-scanned sets make up each surface, how big a tile is, and
 * what color each surface should average to. The splat shader works in "slots" (fairway, green,
 * rough, ...); each slot reads one layer of the theme's texture array and recolors it.
 */
import type { ThemeId } from '../../core/types';

/** Slot order is baked into the shader. */
export const SLOTS = ['fairway', 'green', 'rough', 'off', 'offAlt', 'dirt', 'sand', 'rock', 'tee'] as const;
export type Slot = (typeof SLOTS)[number];
export const SLOT_COUNT = SLOTS.length;

/** A photo-scanned set under public/assets/ground. */
export interface GroundSet {
  /** Path base for AssetLoader.texture: `<base>_albedo.jpg`, `_normal.jpg`, `_rough.jpg`, `_disp.jpg`. */
  base: string;
  /** Real-world size of one tile (m), from the scan. */
  tile: number;
  /** Mean linear albedo of the image, measured offline. Recoloring divides by it. */
  mean: [number, number, number];
}

export const SETS = {
  grassMown: { base: 'ground/grass_mown', tile: 2.5, mean: [0.155, 0.118, 0.047] },
  grassRough: { base: 'ground/grass_rough', tile: 2.0, mean: [0.281, 0.241, 0.11] },
  grassDry: { base: 'ground/grass_dry', tile: 2.0, mean: [0.417, 0.297, 0.195] },
  concrete: { base: 'ground/concrete', tile: 2.5, mean: [0.146, 0.126, 0.097] },
  sand: { base: 'ground/sand', tile: 1.8, mean: [0.295, 0.217, 0.126] },
  forestMoss: { base: 'ground/forest_moss', tile: 3.0, mean: [0.292, 0.17, 0.046] },
  forestNeedles: { base: 'ground/forest_needles', tile: 1.5, mean: [0.222, 0.117, 0.045] },
  forestDirt: { base: 'ground/forest_dirt', tile: 2.35, mean: [0.036, 0.018, 0.006] },
  rockMoss: { base: 'ground/rock_moss', tile: 3.0, mean: [0.165, 0.161, 0.098] },
  rockGrey: { base: 'ground/rock_grey', tile: 1.8, mean: [0.409, 0.348, 0.275] },
  desertHardpan: { base: 'ground/desert_hardpan', tile: 4.0, mean: [0.296, 0.172, 0.077] },
  desertRed: { base: 'ground/desert_red', tile: 2.0, mean: [0.13, 0.049, 0.027] },
  desertWash: { base: 'ground/desert_wash', tile: 2.5, mean: [0.285, 0.157, 0.072] },
  rockRed: { base: 'ground/rock_red', tile: 2.4, mean: [0.121, 0.062, 0.032] },
} as const satisfies Record<string, GroundSet>;
export type SetId = keyof typeof SETS;

export interface SlotLook {
  set: SetId;
  /** Linear albedo this slot should average to. */
  color: [number, number, number];
  /** Roughness multiplier on the scan's own. */
  rough: number;
  /** Normal map strength. */
  bump: number;
}

/** Grass blades on a slot. Height in meters; density 0..1 of the tier's blade budget. */
export interface BladeLook {
  height: number;
  density: number;
  /** Linear base and tip colors. */
  base: [number, number, number];
  tip: [number, number, number];
}

export interface WaterLook {
  /** Linear albedo of light scattered back from the water body. */
  scatter: [number, number, number];
  /** Absorption per meter of depth (1/m) for the body's opacity. */
  absorb: number;
}

export interface ThemeGround {
  slots: Record<Slot, SlotLook>;
  blades: Partial<Record<Slot, BladeLook>>;
  water: { pond: WaterLook; creek: WaterLook; sea: WaterLook };
}

const TEE: SlotLook = { set: 'concrete', color: [0.3, 0.29, 0.27], rough: 1, bump: 0.6 };

export const THEME_GROUND: Record<ThemeId, ThemeGround> = {
  forest: {
    slots: {
      fairway: { set: 'grassMown', color: [0.06, 0.1, 0.03], rough: 1, bump: 0.8 },
      green: { set: 'grassMown', color: [0.058, 0.11, 0.03], rough: 0.95, bump: 0.5 },
      rough: { set: 'grassRough', color: [0.068, 0.09, 0.032], rough: 1, bump: 1 },
      off: { set: 'forestMoss', color: [0.075, 0.068, 0.03], rough: 1, bump: 1.1 },
      offAlt: { set: 'forestNeedles', color: [0.075, 0.052, 0.03], rough: 1, bump: 1.1 },
      dirt: { set: 'forestDirt', color: [0.06, 0.043, 0.026], rough: 0.9, bump: 1 },
      sand: { set: 'sand', color: [0.17, 0.145, 0.1], rough: 1, bump: 1 },
      rock: { set: 'rockMoss', color: [0.11, 0.11, 0.075], rough: 1, bump: 1.2 },
      tee: TEE,
    },
    blades: {
      fairway: { height: 0.03, density: 0.35, base: [0.07, 0.11, 0.035], tip: [0.11, 0.16, 0.055] },
      green: { height: 0.018, density: 0.3, base: [0.07, 0.115, 0.035], tip: [0.1, 0.16, 0.05] },
      rough: { height: 0.17, density: 1, base: [0.07, 0.1, 0.035], tip: [0.15, 0.19, 0.065] },
      off: { height: 0.15, density: 0.2, base: [0.07, 0.09, 0.035], tip: [0.13, 0.16, 0.055] },
      offAlt: { height: 0.13, density: 0.08, base: [0.08, 0.085, 0.035], tip: [0.14, 0.14, 0.06] },
    },
    water: {
      pond: { scatter: [0.012, 0.022, 0.016], absorb: 1.6 },
      creek: { scatter: [0.02, 0.026, 0.018], absorb: 1.1 },
      sea: { scatter: [0.01, 0.03, 0.04], absorb: 0.8 },
    },
  },
  links: {
    slots: {
      fairway: { set: 'grassMown', color: [0.085, 0.108, 0.04], rough: 1, bump: 0.8 },
      green: { set: 'grassMown', color: [0.068, 0.118, 0.036], rough: 0.95, bump: 0.5 },
      rough: { set: 'grassRough', color: [0.088, 0.104, 0.042], rough: 1, bump: 1 },
      off: { set: 'grassDry', color: [0.16, 0.145, 0.08], rough: 1, bump: 1 },
      offAlt: { set: 'grassRough', color: [0.15, 0.142, 0.076], rough: 1, bump: 1 },
      dirt: { set: 'forestDirt', color: [0.1, 0.08, 0.05], rough: 0.95, bump: 1 },
      sand: { set: 'sand', color: [0.25, 0.205, 0.135], rough: 1, bump: 1 },
      rock: { set: 'rockGrey', color: [0.2, 0.185, 0.16], rough: 1, bump: 1.1 },
      tee: TEE,
    },
    blades: {
      fairway: { height: 0.03, density: 0.35, base: [0.085, 0.11, 0.04], tip: [0.13, 0.16, 0.06] },
      green: { height: 0.018, density: 0.3, base: [0.075, 0.115, 0.038], tip: [0.11, 0.16, 0.055] },
      rough: { height: 0.2, density: 1, base: [0.085, 0.105, 0.042], tip: [0.18, 0.19, 0.085] },
      off: { height: 0.5, density: 1, base: [0.1, 0.1, 0.05], tip: [0.32, 0.27, 0.14] },
      offAlt: { height: 0.36, density: 1, base: [0.09, 0.1, 0.045], tip: [0.22, 0.21, 0.1] },
    },
    water: {
      pond: { scatter: [0.012, 0.03, 0.03], absorb: 1.2 },
      creek: { scatter: [0.015, 0.03, 0.028], absorb: 1 },
      sea: { scatter: [0.008, 0.035, 0.05], absorb: 0.55 },
    },
  },
  desert: {
    slots: {
      fairway: { set: 'grassMown', color: [0.12, 0.112, 0.055], rough: 1, bump: 0.8 },
      green: { set: 'grassMown', color: [0.08, 0.11, 0.042], rough: 0.95, bump: 0.5 },
      rough: { set: 'grassDry', color: [0.19, 0.15, 0.08], rough: 1, bump: 1 },
      off: { set: 'desertHardpan', color: [0.25, 0.145, 0.075], rough: 1, bump: 1 },
      offAlt: { set: 'desertRed', color: [0.21, 0.1, 0.055], rough: 1, bump: 1 },
      dirt: { set: 'desertRed', color: [0.21, 0.1, 0.055], rough: 1, bump: 1 },
      sand: { set: 'desertWash', color: [0.29, 0.195, 0.11], rough: 1, bump: 1 },
      rock: { set: 'rockRed', color: [0.2, 0.1, 0.055], rough: 1, bump: 1.2 },
      tee: TEE,
    },
    blades: {
      fairway: { height: 0.03, density: 0.35, base: [0.1, 0.1, 0.045], tip: [0.16, 0.15, 0.07] },
      green: { height: 0.018, density: 0.3, base: [0.075, 0.105, 0.04], tip: [0.12, 0.15, 0.055] },
      rough: { height: 0.24, density: 0.8, base: [0.13, 0.11, 0.055], tip: [0.32, 0.26, 0.13] },
      off: { height: 0.22, density: 0.06, base: [0.16, 0.13, 0.07], tip: [0.34, 0.28, 0.15] },
      offAlt: { height: 0.2, density: 0.04, base: [0.16, 0.13, 0.07], tip: [0.34, 0.28, 0.15] },
    },
    water: {
      pond: { scatter: [0.025, 0.03, 0.02], absorb: 1.2 },
      creek: { scatter: [0.035, 0.032, 0.02], absorb: 1.3 },
      sea: { scatter: [0.01, 0.035, 0.045], absorb: 0.6 },
    },
  },
};

/** The distinct sets a theme needs, in texture-array order, and each slot's layer index. */
export function themeLayers(theme: ThemeId): { sets: SetId[]; slotLayer: number[] } {
  const look = THEME_GROUND[theme];
  const sets: SetId[] = [];
  const slotLayer = SLOTS.map((s) => {
    const id = look.slots[s].set;
    let i = sets.indexOf(id);
    if (i < 0) i = sets.push(id) - 1;
    return i;
  });
  return { sets, slotLayer };
}
