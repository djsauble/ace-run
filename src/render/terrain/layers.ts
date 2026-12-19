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
  slickrock: { base: 'ground/slickrock', tile: 3.4, mean: [0.515, 0.306, 0.17] },
  desertScree: { base: 'ground/desert_scree', tile: 2.2, mean: [0.248, 0.149, 0.086] },
  beachSand: { base: 'ground/beach_sand', tile: 2.6, mean: [0.151, 0.117, 0.079] },
  asphalt: { base: 'ground/asphalt', tile: 3.0, mean: [0.104, 0.102, 0.09] },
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

/**
 * What sky-only water (Low, Medium) reflects besides the sky, as fractions of the sky radiance
 * behind it: banks, the forest floor, trunks, and crowns from the horizon map (reflectField.ts).
 */
export interface MirrorLook {
  canopy: [number, number, number];
  /** The bank is lit ground under a bright sky: well under the sky's own radiance. */
  bank: [number, number, number];
  /** Trunks under the canopy, and the haze between and beyond them. */
  trunk: [number, number, number];
  haze: [number, number, number];
  /** Sine of the skyline's elevation over the sea. */
  skyline: number;
  /** Height (m) of the far skyline past the hole's edge (a distant tree line), or 0 for open country. */
  wall: number;
}

/**
 * Reeds, rushes, or sedges along ponds and creeks. Water sunk below its banks cannot be seen at a
 * grazing angle; a standing fringe can, as on a real course.
 */
export interface ReedLook {
  /** Clump spacing along the shore (m). */
  spacing: number;
  /** Share of the shore left open, in runs a few meters long. */
  gaps: number;
  /** Height range above the ground or the water, whichever is higher (m). */
  height: [number, number];
  /** Roots stand from this far inside the water to this far up the bank (m). */
  reach: [inside: number, outside: number];
  /** Linear base, tip, and seed-head colors, and the share of stems that carry a head. */
  base: [number, number, number];
  tip: [number, number, number];
  head: [number, number, number];
  headShare: number;
  /** Share of last year's stems, standing dead and straw-pale. */
  dead: number;
  /** Head shape: 0 a slim spike (cattail), 1 a loose plume (common reed). */
  plume: number;
}

/** The ground along ponds and creeks (never the sea): damp and rank, darker than the land around. */
export interface ShoreLook {
  /** How far up the bank it reaches (m). */
  reach: number;
  /** Linear albedo it pulls toward, and how far (0..1) at the waterline. */
  tint: [number, number, number];
  amount: number;
}

/** A marsh hazard's ground and growth (see marsh.ts). */
export interface MarshLook {
  /** Linear albedo of the wet sward, and of the drifts that redden in it (glasswort, sphagnum). */
  sward: [number, number, number];
  rust: [number, number, number];
  /** Linear albedo of the bed under standing water. */
  pool: [number, number, number];
  /** Tussocks: spacing is the placement grid; gaps is the share of open lanes between stands. */
  tufts: ReedLook;
  /** Grass blades on the marsh (Medium and up), in place of the slot's own. */
  blades: BladeLook;
}

export interface ThemeGround {
  slots: Record<Slot, SlotLook>;
  /**
   * Paving, and the ground under brick, railings, and posts: a tenth slot the shader adds only on a
   * hole that has either, so holes without them draw exactly as before.
   */
  path: SlotLook;
  reeds: ReedLook;
  marsh: MarshLook;
  shore: ShoreLook;
  blades: Partial<Record<Slot, BladeLook>>;
  water: { pond: WaterLook; creek: WaterLook; sea: WaterLook; mirror: MirrorLook };
  /** How much each slot takes the slow turf drift (lush and dry patches, worn spots), 0..1. */
  turf: Record<Slot, number>;
  /** Linear multipliers for the lush and dry ends of the turf drift. */
  hue: { lush: [number, number, number]; dry: [number, number, number] };
  /** Distance curtain (m, horizontal): far ground fades into the haze between these. */
  fogEdge: [number, number];
  /** How far the skirt reaches past the bounds (m). */
  skirtReach: number;
  /** Scales the environment's haze on the ground: open country reads clearer to the horizon. */
  fogScale: number;
  /**
   * Grass clumping from a noise n: c = smoothstep(lo, hi, n), density *= a + b * c. Even cover has
   * a high `a`; bunchgrass has a = 0 and a narrow lo..hi, so tussocks stand on bare ground.
   */
  clump: [a: number, b: number, lo: number, hi: number];
  /** Extra width for tall blades (a tall blade stands for a tuft of fine leaves), 0 for none. */
  tuftWidth: number;
  /** Share of the blade budget in the near and far grass layers. */
  grassShare: [number, number];
  /** Array layer set for the rock slot's steep (side) projections, when it differs from the top. */
  rockSide?: SetId;
}

/** Skirt rings out to the forest's reach; open themes add rings to the far horizon. */
export const SKIRT_RINGS_NEAR = [0, 1, 2, 3, 4.5, 6.5, 9, 12, 16, 21, 27, 35, 45, 58, 75, 97, 125, 160, 205, 260, 330, 420, 530, 670, 850];
export const SKIRT_RINGS_FAR = [1080, 1380, 1760, 2250, 2850, 3600];

export function skirtRings(theme: ThemeId): number[] {
  const reach = THEME_GROUND[theme].skirtReach;
  return [...SKIRT_RINGS_NEAR, ...SKIRT_RINGS_FAR.filter((r) => r <= reach)];
}

const TURF_ALL: Record<Slot, number> = { fairway: 1, green: 1, rough: 1, off: 1, offAlt: 1, dirt: 0, sand: 0, rock: 0, tee: 0 };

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
    path: { set: 'forestDirt', color: [0.06, 0.043, 0.026], rough: 0.9, bump: 1 },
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
      mirror: { canopy: [0.1, 0.14, 0.085], bank: [0.065, 0.06, 0.045], trunk: [0.13, 0.085, 0.06], haze: [0.62, 0.66, 0.62], skyline: 0.09, wall: 6 },
    },
    // Sedges and rushes in low tussocks: the forest's creeks already read from their dark banks.
    reeds: {
      spacing: 0.9, gaps: 0.45, height: [0.4, 0.75], reach: [0.3, 0.8],
      base: [0.025, 0.04, 0.015], tip: [0.07, 0.1, 0.035], head: [0.07, 0.06, 0.03], headShare: 0, plume: 0, dead: 0.1,
    },
    shore: { reach: 3, tint: [0.03, 0.04, 0.02], amount: 0 },
    // A woodland bog: sphagnum, rushes, and black water.
    marsh: {
      sward: [0.045, 0.06, 0.022], rust: [0.07, 0.05, 0.022], pool: [0.012, 0.014, 0.01],
      tufts: {
        spacing: 1.4, gaps: 0.5, height: [0.4, 0.8], reach: [0, 0],
        base: [0.02, 0.035, 0.012], tip: [0.07, 0.095, 0.03], head: [0.06, 0.045, 0.025], headShare: 0.05, plume: 0, dead: 0.15,
      },
      blades: { height: 0.2, density: 1, base: [0.035, 0.055, 0.02], tip: [0.08, 0.11, 0.04] },
    },
    turf: TURF_ALL,
    hue: { lush: [0.86, 1.02, 1.0], dry: [1.22, 1.06, 0.78] },
    fogEdge: [360, 680],
    skirtReach: 850,
    fogScale: 1,
    clump: [0.45, 0.75, 0.25, 0.75],
    tuftWidth: 0,
    grassShare: [0.72, 0.28],
  },
  // Fescue and dunes: pale, tall, wind-combed rough in straw and sage; firm fairways a shade
  // drier than a park; raw sand; the sea.
  links: {
    slots: {
      fairway: { set: 'grassMown', color: [0.118, 0.138, 0.054], rough: 1, bump: 0.8 },
      green: { set: 'grassMown', color: [0.095, 0.118, 0.048], rough: 0.95, bump: 0.5 },
      // Rough reads a step darker and browner than the fairway from the tee: the player must see
      // where the short grass ends.
      rough: { set: 'grassMown', color: [0.084, 0.09, 0.037], rough: 1, bump: 1 },
      off: { set: 'grassDry', color: [0.2, 0.162, 0.092], rough: 1, bump: 1 },
      offAlt: { set: 'grassDry', color: [0.155, 0.15, 0.084], rough: 1, bump: 1 },
      dirt: { set: 'forestDirt', color: [0.1, 0.08, 0.05], rough: 0.95, bump: 1 },
      sand: { set: 'beachSand', color: [0.27, 0.228, 0.158], rough: 1, bump: 0.9 },
      rock: { set: 'rockGrey', color: [0.2, 0.185, 0.16], rough: 1, bump: 1.1 },
      tee: TEE,
    },
    path: { set: 'concrete', color: [0.24, 0.23, 0.21], rough: 1, bump: 0.6 },
    blades: {
      fairway: { height: 0.035, density: 0.4, base: [0.1, 0.105, 0.045], tip: [0.16, 0.155, 0.07] },
      green: { height: 0.016, density: 0.3, base: [0.08, 0.105, 0.04], tip: [0.12, 0.145, 0.06] },
      rough: { height: 0.24, density: 0.95, base: [0.1, 0.105, 0.05], tip: [0.24, 0.22, 0.12] },
      off: { height: 0.62, density: 1, base: [0.11, 0.105, 0.055], tip: [0.36, 0.3, 0.17] },
      offAlt: { height: 0.48, density: 1, base: [0.09, 0.1, 0.055], tip: [0.24, 0.24, 0.14] },
    },
    water: {
      pond: { scatter: [0.012, 0.03, 0.03], absorb: 1.2 },
      creek: { scatter: [0.015, 0.03, 0.028], absorb: 1 },
      sea: { scatter: [0.006, 0.03, 0.045], absorb: 0.7 },
      mirror: { canopy: [0.12, 0.15, 0.09], bank: [0.18, 0.17, 0.11], trunk: [0.12, 0.1, 0.08], haze: [0.72, 0.74, 0.74], skyline: 0.02, wall: 0 },
    },
    // Common reed and soft rush line the burns: olive leaves under buff plumes.
    reeds: {
      spacing: 0.42, gaps: 0.18, height: [0.95, 1.6], reach: [0.45, 1.1],
      base: [0.025, 0.04, 0.015], tip: [0.075, 0.095, 0.035], head: [0.11, 0.08, 0.055], headShare: 0.22, plume: 1, dead: 0.12,
    },
    shore: { reach: 4.5, tint: [0.035, 0.05, 0.022], amount: 0.9 },
    // Saltmarsh: cordgrass and sea rush in dark, olive tussocks, glasswort reddening in the pans,
    // and grey mud, bare or under a skim of water. Darker and browner than the straw fescue around
    // it, never a lawn's green.
    marsh: {
      sward: [0.044, 0.05, 0.024], rust: [0.085, 0.048, 0.034], pool: [0.034, 0.033, 0.028],
      tufts: {
        spacing: 0.95, gaps: 0.8, height: [0.35, 0.8], reach: [0, 0],
        base: [0.026, 0.032, 0.015], tip: [0.085, 0.09, 0.042], head: [0.1, 0.075, 0.045], headShare: 0.08, plume: 0, dead: 0.3,
      },
      blades: { height: 0.26, density: 1, base: [0.034, 0.042, 0.02], tip: [0.095, 0.1, 0.046] },
    },
    turf: { fairway: 1, green: 0.6, rough: 0.8, off: 0.3, offAlt: 0.3, dirt: 0, sand: 0, rock: 0, tee: 0 },
    hue: { lush: [0.93, 1.0, 0.88], dry: [1.22, 1.07, 0.77] },
    fogEdge: [2400, 3500],
    skirtReach: 3600,
    fogScale: 0.7,
    clump: [0.7, 0.45, 0.3, 0.7],
    tuftWidth: 1.8,
    grassShare: [0.58, 0.42],
  },
  // Red-rock country: hardpan fairways with sparse straw grass, red dirt and scree with sage off
  // the fairway, pale gravel washes, slickrock ledges and canyon walls.
  desert: {
    slots: {
      // Packed hardpan, a clearly paler straw band than the soil round it: the fairway is the line
      // a player steers by, so it must read from the tee and from a lie (its edges stay frayed).
      fairway: { set: 'desertHardpan', color: [0.35, 0.265, 0.17], rough: 1, bump: 0.9 },
      green: { set: 'grassDry', color: [0.28, 0.215, 0.125], rough: 1, bump: 0.6 },
      // Bunchgrass rough: darker and more golden than the pale hardpan, so the band keeps its edge.
      rough: { set: 'grassDry', color: [0.225, 0.155, 0.07], rough: 1, bump: 1 },
      off: { set: 'desertRed', color: [0.23, 0.1, 0.052], rough: 1, bump: 1 },
      offAlt: { set: 'desertScree', color: [0.22, 0.12, 0.068], rough: 1, bump: 1.1 },
      dirt: { set: 'desertRed', color: [0.23, 0.1, 0.052], rough: 1, bump: 1 },
      // Wash floors: sorted sand and gravel, a shade darker than the fairway so a wash beside it
      // never reads as more fairway (the lip shading in groundShader.ts gives the wash its edge).
      sand: { set: 'desertWash', color: [0.27, 0.19, 0.115], rough: 1, bump: 1 },
      rock: { set: 'slickrock', color: [0.34, 0.165, 0.085], rough: 1, bump: 1.2 },
      tee: TEE,
    },
    path: { set: 'desertHardpan', color: [0.3, 0.23, 0.15], rough: 1, bump: 0.9 },
    blades: {
      fairway: { height: 0.07, density: 0.16, base: [0.15, 0.12, 0.07], tip: [0.4, 0.32, 0.17] },
      green: { height: 0.035, density: 0.55, base: [0.13, 0.11, 0.06], tip: [0.3, 0.25, 0.13] },
      rough: { height: 0.34, density: 0.6, base: [0.2, 0.15, 0.08], tip: [0.42, 0.33, 0.17] },
      off: { height: 0.26, density: 0.035, base: [0.14, 0.12, 0.07], tip: [0.38, 0.31, 0.17] },
      offAlt: { height: 0.22, density: 0.025, base: [0.14, 0.12, 0.07], tip: [0.38, 0.31, 0.17] },
    },
    water: {
      pond: { scatter: [0.025, 0.03, 0.02], absorb: 1.2 },
      creek: { scatter: [0.035, 0.032, 0.02], absorb: 1.3 },
      sea: { scatter: [0.01, 0.035, 0.045], absorb: 0.6 },
      mirror: { canopy: [0.13, 0.15, 0.08], bank: [0.22, 0.13, 0.08], trunk: [0.14, 0.1, 0.07], haze: [0.72, 0.72, 0.72], skyline: 0.05, wall: 0 },
    },
    // A spring-fed tank is the one green thing for miles: tall cattails and bulrush (tule) that
    // stand over the rise a tank usually sits behind, and damp dark soil.
    reeds: {
      spacing: 0.4, gaps: 0.12, height: [1.5, 2.5], reach: [0.5, 1.0],
      base: [0.03, 0.055, 0.02], tip: [0.12, 0.15, 0.055], head: [0.07, 0.04, 0.02], headShare: 0.22, plume: 0, dead: 0.15,
    },
    shore: { reach: 5, tint: [0.045, 0.055, 0.025], amount: 0.8 },
    // A cienega: a spring-fed wet meadow of sedge and rush on dark soil, the one green in the wash.
    marsh: {
      sward: [0.06, 0.07, 0.028], rust: [0.09, 0.05, 0.03], pool: [0.03, 0.025, 0.018],
      tufts: {
        spacing: 1.4, gaps: 0.45, height: [0.5, 1.0], reach: [0, 0],
        base: [0.03, 0.05, 0.018], tip: [0.1, 0.12, 0.045], head: [0.07, 0.045, 0.025], headShare: 0.1, plume: 0, dead: 0.2,
      },
      blades: { height: 0.3, density: 0.9, base: [0.04, 0.06, 0.022], tip: [0.1, 0.13, 0.05] },
    },
    turf: { fairway: 0.4, green: 0.5, rough: 0.6, off: 0, offAlt: 0, dirt: 0, sand: 0, rock: 0, tee: 0 },
    hue: { lush: [0.95, 1.0, 0.9], dry: [1.12, 1.02, 0.85] },
    fogEdge: [6000, 7000],
    skirtReach: 3600,
    fogScale: 0.45,
    clump: [0.0, 1.35, 0.42, 0.6],
    tuftWidth: 0.9,
    grassShare: [0.66, 0.34],
    rockSide: 'rockRed',
  },
  // A city park: mown lawns in a deep, even green, park grass a little longer beside them, tarmac
  // paths with clean edges, and earth banks round the ponds. No litter, no fescue, no dunes.
  urban: {
    slots: {
      fairway: { set: 'grassMown', color: [0.066, 0.108, 0.03], rough: 1, bump: 0.7 },
      green: { set: 'grassMown', color: [0.06, 0.11, 0.029], rough: 0.95, bump: 0.5 },
      // Park grass: about a fifth darker and less even than the lawn, so the mown fairway reads as
      // a lighter band from the tee and in the map, even in low golden light.
      rough: { set: 'grassMown', color: [0.06, 0.08, 0.028], rough: 1, bump: 1 },
      off: { set: 'grassMown', color: [0.07, 0.094, 0.033], rough: 1, bump: 1 },
      offAlt: { set: 'grassMown', color: [0.078, 0.096, 0.036], rough: 1, bump: 1 },
      // Bare earth, fine and swept: no leaf litter in a park.
      dirt: { set: 'sand', color: [0.072, 0.058, 0.042], rough: 0.95, bump: 1.1 },
      sand: { set: 'sand', color: [0.21, 0.18, 0.13], rough: 1, bump: 1 },
      rock: { set: 'rockGrey', color: [0.16, 0.155, 0.145], rough: 1, bump: 1.1 },
      tee: TEE,
    },
    path: { set: 'asphalt', color: [0.135, 0.132, 0.124], rough: 1, bump: 0.8 },
    blades: {
      fairway: { height: 0.03, density: 0.42, base: [0.06, 0.1, 0.03], tip: [0.09, 0.15, 0.045] },
      green: { height: 0.016, density: 0.3, base: [0.06, 0.1, 0.03], tip: [0.085, 0.145, 0.042] },
      rough: { height: 0.085, density: 0.9, base: [0.06, 0.09, 0.03], tip: [0.1, 0.14, 0.048] },
      off: { height: 0.085, density: 0.9, base: [0.06, 0.09, 0.03], tip: [0.1, 0.14, 0.048] },
      offAlt: { height: 0.09, density: 0.9, base: [0.065, 0.09, 0.032], tip: [0.11, 0.14, 0.05] },
    },
    water: {
      pond: { scatter: [0.012, 0.024, 0.02], absorb: 1.4 },
      creek: { scatter: [0.016, 0.024, 0.02], absorb: 1.2 },
      sea: { scatter: [0.008, 0.028, 0.04], absorb: 0.8 },
      mirror: { canopy: [0.1, 0.14, 0.085], bank: [0.1, 0.12, 0.07], trunk: [0.12, 0.09, 0.07], haze: [0.66, 0.68, 0.68], skyline: 0.06, wall: 5 },
    },
    // Yellow flag and a few reeds in clumps at a park pond's margin, most of the edge left open.
    reeds: {
      spacing: 0.7, gaps: 0.55, height: [0.6, 1.1], reach: [0.3, 0.6],
      base: [0.025, 0.045, 0.015], tip: [0.07, 0.1, 0.035], head: [0.12, 0.09, 0.02], headShare: 0.06, plume: 0, dead: 0.08,
    },
    shore: { reach: 2.5, tint: [0.05, 0.042, 0.028], amount: 0.6 },
    // A wet meadow, if a park has one: rushes and flag on dark soil.
    marsh: {
      sward: [0.05, 0.07, 0.025], rust: [0.08, 0.055, 0.03], pool: [0.025, 0.025, 0.02],
      tufts: {
        spacing: 1.4, gaps: 0.5, height: [0.4, 0.8], reach: [0, 0],
        base: [0.025, 0.045, 0.015], tip: [0.08, 0.11, 0.04], head: [0.07, 0.05, 0.025], headShare: 0.05, plume: 0, dead: 0.12,
      },
      blades: { height: 0.22, density: 1, base: [0.035, 0.06, 0.02], tip: [0.08, 0.12, 0.04] },
    },
    // A watered park keeps its color: little drift, no dry patches to speak of.
    turf: { fairway: 0.45, green: 0.35, rough: 0.7, off: 0.7, offAlt: 0.7, dirt: 0, sand: 0, rock: 0, tee: 0 },
    hue: { lush: [0.92, 1.0, 0.94], dry: [1.12, 1.05, 0.84] },
    fogEdge: [700, 1100],
    skirtReach: 850,
    fogScale: 1,
    clump: [0.6, 0.5, 0.3, 0.7],
    tuftWidth: 0,
    grassShare: [0.7, 0.3],
  },
  // The oak grove: field grass, cut rough a few times a year and never a lawn. The mown lanes are
  // paler and yellower, with thatch lying in them; what the mower leaves grows knee high under pale
  // seed heads; under the oaks the grass thins to last year's leaves, twigs, and bare earth.
  savanna: {
    slots: {
      fairway: { set: 'grassRough', color: [0.118, 0.132, 0.045], rough: 1, bump: 1.1 },
      // No green as such: the same cut, worn thinner round the basket (groundShader.ts, ACE_SAVANNA).
      green: { set: 'grassRough', color: [0.116, 0.128, 0.045], rough: 1, bump: 1.1 },
      // Cut less often and shaded: a step darker and greener than the lane.
      rough: { set: 'grassRough', color: [0.076, 0.104, 0.032], rough: 1, bump: 1.2 },
      // The floor of the long grass: stems and old straw, in the shade of the blades over it.
      off: { set: 'grassDry', color: [0.082, 0.098, 0.04], rough: 1, bump: 1.1 },
      // Oak leaves and twigs on thin grass under the crowns.
      offAlt: { set: 'forestNeedles', color: [0.088, 0.07, 0.04], rough: 1, bump: 1.15 },
      // Bare earth where feet and the mower wear through, and on the creek banks.
      dirt: { set: 'forestDirt', color: [0.082, 0.064, 0.044], rough: 0.95, bump: 1 },
      sand: { set: 'sand', color: [0.21, 0.18, 0.13], rough: 1, bump: 1 },
      rock: { set: 'rockGrey', color: [0.16, 0.155, 0.145], rough: 1, bump: 1.1 },
      tee: TEE,
    },
    path: { set: 'asphalt', color: [0.135, 0.132, 0.124], rough: 1, bump: 0.8 },
    blades: {
      fairway: { height: 0.11, density: 0.85, base: [0.09, 0.118, 0.036], tip: [0.165, 0.185, 0.066] },
      green: { height: 0.1, density: 0.75, base: [0.09, 0.116, 0.036], tip: [0.165, 0.18, 0.066] },
      rough: { height: 0.21, density: 1, base: [0.066, 0.106, 0.03], tip: [0.125, 0.18, 0.054] },
      // Long grass: green in the stem, straw in the head.
      off: { height: 0.62, density: 1, base: [0.06, 0.1, 0.03], tip: [0.21, 0.215, 0.1] },
      offAlt: { height: 0.11, density: 0.3, base: [0.066, 0.1, 0.03], tip: [0.12, 0.165, 0.05] },
    },
    water: {
      pond: { scatter: [0.012, 0.024, 0.02], absorb: 1.4 },
      creek: { scatter: [0.016, 0.024, 0.02], absorb: 1.2 },
      sea: { scatter: [0.008, 0.028, 0.04], absorb: 0.8 },
      mirror: { canopy: [0.1, 0.14, 0.085], bank: [0.1, 0.12, 0.07], trunk: [0.12, 0.09, 0.07], haze: [0.66, 0.68, 0.68], skyline: 0.06, wall: 5 },
    },
    // Yellow flag and a few reeds in clumps at a park pond's margin, most of the edge left open.
    reeds: {
      spacing: 0.7, gaps: 0.55, height: [0.6, 1.1], reach: [0.3, 0.6],
      base: [0.025, 0.045, 0.015], tip: [0.07, 0.1, 0.035], head: [0.12, 0.09, 0.02], headShare: 0.06, plume: 0, dead: 0.08,
    },
    shore: { reach: 2.5, tint: [0.05, 0.042, 0.028], amount: 0.6 },
    // A wet meadow, if a park has one: rushes and flag on dark soil.
    marsh: {
      sward: [0.05, 0.07, 0.025], rust: [0.08, 0.055, 0.03], pool: [0.025, 0.025, 0.02],
      tufts: {
        spacing: 1.4, gaps: 0.5, height: [0.4, 0.8], reach: [0, 0],
        base: [0.025, 0.045, 0.015], tip: [0.08, 0.11, 0.04], head: [0.07, 0.05, 0.025], headShare: 0.05, plume: 0, dead: 0.12,
      },
      blades: { height: 0.22, density: 1, base: [0.035, 0.06, 0.02], tip: [0.08, 0.12, 0.04] },
    },
    // Nobody waters it: lush and dry patches everywhere, the lanes most of all.
    turf: { fairway: 1, green: 1, rough: 0.9, off: 0.5, offAlt: 0.2, dirt: 0, sand: 0, rock: 0, tee: 0 },
    hue: { lush: [0.9, 1.0, 0.9], dry: [1.2, 1.06, 0.78] },
    fogEdge: [420, 760],
    skirtReach: 850,
    fogScale: 1,
    // Tussocky: thin between the clumps, never an even pile.
    clump: [0.35, 0.8, 0.3, 0.7],
    tuftWidth: 1.6,
    grassShare: [0.6, 0.4],
  },
  // Open moor: cropped turf paler and yellower than a lawn, tussocky moor grass beside it, a carpet
  // of heather in bloom on dark peat off every fairway, grey granite, and black peat banks.
  highlands: {
    slots: {
      fairway: { set: 'grassMown', color: [0.112, 0.116, 0.054], rough: 1, bump: 0.8 },
      green: { set: 'grassMown', color: [0.094, 0.11, 0.046], rough: 0.95, bump: 0.5 },
      rough: { set: 'grassDry', color: [0.11, 0.104, 0.054], rough: 1, bump: 1 },
      // Heather: the shader lays the bloom over this dark ground (groundShader.ts, ACE_HIGHLANDS).
      // Rough, heather, and bleached grass share one scan and one sample, and so this bump.
      off: { set: 'grassDry', color: [0.05, 0.042, 0.03], rough: 1, bump: 1.15 },
      // Bleached moor grass showing through the heather.
      offAlt: { set: 'grassDry', color: [0.1, 0.096, 0.064], rough: 1, bump: 1 },
      dirt: { set: 'forestDirt', color: [0.032, 0.024, 0.017], rough: 0.85, bump: 1 },
      sand: { set: 'sand', color: [0.2, 0.175, 0.13], rough: 1, bump: 1 },
      // Weathered granite, mid-grey: pale only where lichen takes it (groundShader.ts).
      rock: { set: 'rockGrey', color: [0.105, 0.098, 0.088], rough: 1, bump: 1.2 },
      tee: TEE,
    },
    path: { set: 'desertScree', color: [0.15, 0.135, 0.11], rough: 1, bump: 1 },
    blades: {
      fairway: { height: 0.025, density: 0.35, base: [0.09, 0.095, 0.04], tip: [0.15, 0.15, 0.065] },
      green: { height: 0.015, density: 0.3, base: [0.075, 0.095, 0.038], tip: [0.12, 0.14, 0.055] },
      rough: { height: 0.3, density: 0.9, base: [0.08, 0.08, 0.04], tip: [0.24, 0.21, 0.11] },
      // Heather sprigs (grass.ts draws them stiff and leafy): dark stems under purple bloom.
      off: { height: 0.26, density: 1, base: [0.034, 0.034, 0.017], tip: [0.15, 0.064, 0.112] },
      offAlt: { height: 0.32, density: 0.85, base: [0.09, 0.085, 0.045], tip: [0.27, 0.23, 0.13] },
    },
    water: {
      pond: { scatter: [0.02, 0.014, 0.008], absorb: 2.0 },
      creek: { scatter: [0.03, 0.022, 0.012], absorb: 1.6 },
      sea: { scatter: [0.008, 0.024, 0.034], absorb: 0.9 },
      mirror: { canopy: [0.1, 0.1, 0.07], bank: [0.08, 0.06, 0.05], trunk: [0.1, 0.08, 0.07], haze: [0.7, 0.72, 0.75], skyline: 0.07, wall: 0 },
    },
    // Soft rush in dark clumps along the burns and the loch.
    reeds: {
      spacing: 0.6, gaps: 0.4, height: [0.5, 0.95], reach: [0.3, 0.9],
      base: [0.022, 0.035, 0.014], tip: [0.06, 0.08, 0.03], head: [0.07, 0.05, 0.025], headShare: 0.12, plume: 0, dead: 0.2,
    },
    shore: { reach: 3, tint: [0.03, 0.024, 0.016], amount: 0.85 },
    // A peat bog: near-black mud, dark pools, and rusty sedge and cotton grass in tussocks.
    marsh: {
      sward: [0.042, 0.038, 0.02], rust: [0.085, 0.05, 0.026], pool: [0.01, 0.009, 0.007],
      tufts: {
        spacing: 1.4, gaps: 0.45, height: [0.35, 0.7], reach: [0, 0],
        base: [0.03, 0.028, 0.012], tip: [0.12, 0.08, 0.035], head: [0.3, 0.29, 0.26], headShare: 0.06, plume: 0, dead: 0.35,
      },
      blades: { height: 0.22, density: 1, base: [0.035, 0.03, 0.014], tip: [0.12, 0.08, 0.035] },
    },
    turf: { fairway: 1, green: 0.6, rough: 0.8, off: 0, offAlt: 0.5, dirt: 0, sand: 0, rock: 0, tee: 0 },
    hue: { lush: [0.9, 1.0, 0.88], dry: [1.2, 1.08, 0.78] },
    fogEdge: [2600, 3600],
    skirtReach: 3600,
    fogScale: 0.75,
    clump: [0.25, 0.95, 0.38, 0.66],
    tuftWidth: 1.2,
    grassShare: [0.64, 0.36],
  },
};

/**
 * The distinct sets a theme needs, in texture-array order, each slot's layer, the rock side layer,
 * and the path layer.
 */
export function themeLayers(theme: ThemeId): { sets: SetId[]; slotLayer: number[]; rockSideLayer: number; pathLayer: number } {
  const look = THEME_GROUND[theme];
  const sets: SetId[] = [];
  const layerOf = (id: SetId) => {
    let i = sets.indexOf(id);
    if (i < 0) i = sets.push(id) - 1;
    return i;
  };
  const slotLayer = SLOTS.map((s) => layerOf(look.slots[s].set));
  const rockSideLayer = layerOf(look.rockSide ?? look.slots.rock.set);
  const pathLayer = layerOf(look.path.set);
  return { sets, slotLayer, rockSideLayer, pathLayer };
}
