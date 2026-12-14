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
    // Saltmarsh: cordgrass and sea rush in dark, glossy tussocks, glasswort reddening in the pans,
    // and grey mud under a skim of water. Darker and greener than the straw fescue around it.
    marsh: {
      sward: [0.058, 0.079, 0.028], rust: [0.1, 0.055, 0.042], pool: [0.04, 0.04, 0.034],
      tufts: {
        spacing: 1.5, gaps: 0.5, height: [0.35, 0.75], reach: [0, 0],
        base: [0.03, 0.045, 0.018], tip: [0.1, 0.12, 0.048], head: [0.1, 0.075, 0.045], headShare: 0.08, plume: 0, dead: 0.25,
      },
      blades: { height: 0.26, density: 1, base: [0.04, 0.058, 0.022], tip: [0.11, 0.13, 0.05] },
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
      fairway: { set: 'desertHardpan', color: [0.35, 0.265, 0.17], rough: 1, bump: 0.9 },
      green: { set: 'grassDry', color: [0.28, 0.215, 0.125], rough: 1, bump: 0.6 },
      // Bunchgrass rough: darker and more golden than the pale hardpan beside it.
      rough: { set: 'grassDry', color: [0.225, 0.155, 0.07], rough: 1, bump: 1 },
      off: { set: 'desertRed', color: [0.23, 0.1, 0.052], rough: 1, bump: 1 },
      offAlt: { set: 'desertScree', color: [0.22, 0.12, 0.068], rough: 1, bump: 1.1 },
      dirt: { set: 'desertRed', color: [0.23, 0.1, 0.052], rough: 1, bump: 1 },
      sand: { set: 'desertWash', color: [0.27, 0.19, 0.115], rough: 1, bump: 1 },
      rock: { set: 'slickrock', color: [0.34, 0.165, 0.085], rough: 1, bump: 1.2 },
      tee: TEE,
    },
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
  // Placeholder: borrowed from links until the urban look is built.
  get urban(): ThemeGround { return THEME_GROUND.links; },
  // Placeholder: borrowed from links until the highlands look is built.
  get highlands(): ThemeGround { return THEME_GROUND.links; },
};

/** The distinct sets a theme needs, in texture-array order, each slot's layer, and the rock side layer. */
export function themeLayers(theme: ThemeId): { sets: SetId[]; slotLayer: number[]; rockSideLayer: number } {
  const look = THEME_GROUND[theme];
  const sets: SetId[] = [];
  const layerOf = (id: SetId) => {
    let i = sets.indexOf(id);
    if (i < 0) i = sets.push(id) - 1;
    return i;
  };
  const slotLayer = SLOTS.map((s) => layerOf(look.slots[s].set));
  const rockSideLayer = layerOf(look.rockSide ?? look.slots.rock.set);
  return { sets, slotLayer, rockSideLayer };
}
