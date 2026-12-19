import type { SpeciesId, SurfaceType, ThemeId } from '../core/types';

/** Per-theme defaults for world building (DESIGN §10, Themes). */
export interface ThemeDef {
  id: ThemeId;
  /** Bounds margin around the fairway box (m). */
  boundsMargin: number;
  exposure: number;
  /** Default species weights for the tree scatter. Shrub species here become understory. */
  treeMix: Partial<Record<SpeciesId, number>>;
  /** Species near water, multiplied into the mix within `riparianM` of a bank. */
  riparian: Partial<Record<SpeciesId, number>>;
  /** Species that grow only near water unless the hole's mix names them. */
  waterOnly: SpeciesId[];
  riparianM: number;
  shrubSpecies: SpeciesId;
  /** Shrubs per 1000 m² when the hole does not say. */
  shrubDensity: number;
  /** Share of scattered trees that are young. */
  youngShare: number;
  /** Loose boulders per 1000 m² off the fairway. */
  rockDensity: number;
  /** Ground beyond the rough. */
  offFairway: SurfaceType;
  /** Width of the rough band beyond the fairway edge (m). */
  roughBand: number;
  /** Surface of pond and creek banks. */
  bank: SurfaceType;
  /** Ground steeper than this (degrees) is rock. */
  rockSlopeDeg: number;
  /** How much of the relief survives on the fairway, 0..1. */
  fairwayRelief: number;
  /** Colors for maps, as [r, g, b]. */
  mapTint: Partial<Record<SurfaceType, [number, number, number]>>;
}

export const THEMES: Record<ThemeId, ThemeDef> = {
  forest: {
    id: 'forest',
    boundsMargin: 45,
    exposure: 0.25,
    treeMix: { fir: 0.36, cedar: 0.22, maple: 0.13, alder: 0.1, snag: 0.07, shrub: 0.12 },
    riparian: { alder: 3, maple: 1.6, cedar: 1.3 },
    waterOnly: [],
    riparianM: 22,
    shrubSpecies: 'shrub',
    shrubDensity: 8,
    youngShare: 0.3,
    rockDensity: 0.5,
    offFairway: 'forestFloor',
    roughBand: 2.5,
    bank: 'dirt',
    rockSlopeDeg: 40,
    fairwayRelief: 0.12,
    mapTint: { forestFloor: [78, 92, 60], rough: [108, 132, 78] },
  },
  links: {
    id: 'links',
    boundsMargin: 70,
    exposure: 0.95,
    treeMix: { pine: 0.6, oak: 0.2, shrub: 0.2 },
    riparian: {},
    waterOnly: [],
    riparianM: 15,
    shrubSpecies: 'shrub',
    shrubDensity: 3,
    youngShare: 0.25,
    rockDensity: 0.06,
    offFairway: 'deepRough',
    roughBand: 7,
    bank: 'sand',
    rockSlopeDeg: 42,
    fairwayRelief: 0.12,
    mapTint: { deepRough: [150, 150, 98], rough: [126, 146, 88] },
  },
  desert: {
    id: 'desert',
    boundsMargin: 70,
    exposure: 0.7,
    treeMix: { juniper: 0.48, pinyon: 0.3, snag: 0.06, sage: 0.16 },
    riparian: { cottonwood: 1.4 },
    waterOnly: ['cottonwood'],
    riparianM: 30,
    shrubSpecies: 'sage',
    shrubDensity: 15,
    youngShare: 0.3,
    rockDensity: 1.0,
    offFairway: 'dirt',
    roughBand: 3.5,
    bank: 'sand',
    rockSlopeDeg: 32,
    fairwayRelief: 0.1,
    mapTint: { dirt: [186, 146, 108], rough: [156, 148, 98], rock: [150, 122, 104], fairway: [158, 166, 104], green: [168, 186, 116] },
  },
  urban: {
    id: 'urban',
    boundsMargin: 45,
    exposure: 0.45,
    treeMix: { oak: 0.35, maple: 0.35, birch: 0.2, shrub: 0.1 },
    riparian: { cottonwood: 1.5, alder: 1.2 },
    waterOnly: ['cottonwood'],
    riparianM: 18,
    shrubSpecies: 'shrub',
    shrubDensity: 1.5,
    youngShare: 0.15,
    rockDensity: 0,
    offFairway: 'rough',
    roughBand: 6,
    bank: 'dirt',
    rockSlopeDeg: 50,
    fairwayRelief: 0.08,
    mapTint: { rough: [118, 148, 84], path: [176, 170, 160] },
  },
  savanna: {
    id: 'savanna',
    boundsMargin: 50,
    exposure: 0.4,
    treeMix: { garry: 0.7, fir: 0.1, maple: 0.1, shrub: 0.1 },
    riparian: { maple: 1.5, alder: 1.5, cottonwood: 1.2 },
    waterOnly: ['cottonwood'],
    riparianM: 18,
    shrubSpecies: 'shrub',
    shrubDensity: 1,
    youngShare: 0.15,
    rockDensity: 0,
    offFairway: 'deepRough',
    roughBand: 5,
    bank: 'dirt',
    rockSlopeDeg: 50,
    fairwayRelief: 0.08,
    mapTint: { fairway: [150, 172, 96], green: [150, 172, 96], rough: [124, 150, 84], deepRough: [134, 142, 82], path: [176, 170, 160] },
  },
  highlands: {
    id: 'highlands',
    boundsMargin: 70,
    exposure: 1.0,
    treeMix: { pine: 0.5, birch: 0.25, snag: 0.05, shrub: 0.2 },
    riparian: { alder: 2.5, birch: 1.5 },
    waterOnly: [],
    riparianM: 18,
    shrubSpecies: 'shrub',
    shrubDensity: 3,
    youngShare: 0.25,
    rockDensity: 0.8,
    offFairway: 'deepRough',
    roughBand: 4,
    bank: 'dirt',
    rockSlopeDeg: 34,
    fairwayRelief: 0.14,
    mapTint: { deepRough: [122, 100, 112], rough: [132, 140, 92], rock: [150, 150, 152] },
  },
};

export function themeDef(id: ThemeId): ThemeDef {
  return THEMES[id];
}
