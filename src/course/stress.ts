/**
 * A stress hole that uses every feature at once: a creek, a pond, the sea, sand, rocks, mandos,
 * OB, a hazard, groves, clearings, singles, and every terrain feature kind. The themes with walls
 * add every kind of wall and opening and a paving strip. Tests build and validate it; the debug
 * scenes show it as ?course=stress (or stress-links, stress-desert, stress-urban, stress-highlands).
 */
import type { CourseDef, HoleDef, SpeciesId, ThemeId } from '../core/types';

export const STRESS_THEMES: ThemeId[] = ['forest', 'links', 'desert', 'urban', 'highlands'];

const DENSITY: Record<ThemeId, number> = { forest: 40, links: 1.5, desert: 4, urban: 8, highlands: 1.5, savanna: 8 };
const SHRUBS: Record<ThemeId, number> = { forest: 8, links: 8, desert: 14, urban: 6, highlands: 8, savanna: 4 };
const GROVE: Record<ThemeId, number> = { forest: 75, links: 20, desert: 20, urban: 20, highlands: 20, savanna: 20 };
const SINGLES: Record<ThemeId, [SpeciesId, SpeciesId, SpeciesId]> = {
  forest: ['fir', 'oak', 'maple'],
  links: ['pine', 'oak', 'maple'],
  desert: ['juniper', 'pinyon', 'cottonwood'],
  urban: ['oak', 'birch', 'maple'],
  highlands: ['pine', 'birch', 'birch'],
  savanna: ['garry', 'fir', 'maple'],
};
const WALLED: Record<ThemeId, boolean> = { forest: false, links: false, desert: false, urban: true, highlands: true, savanna: false };

/** Every kind of wall and opening, and a paving strip that crosses the fairway. */
function builtWork(theme: ThemeId): Pick<HoleDef, 'walls' | 'paving'> {
  if (!WALLED[theme]) return {};
  return {
    walls: [
      // Dry stone across the fairway: low enough to throw over, with a gap for walkers.
      { kind: 'stone', path: [{ x: -40, z: -30 }, { x: -12, z: -31 }, { x: 40, z: -27 }], height: 1.2, openings: [{ from: 38, to: 43 }] },
      // A brick ruin across the line, too tall to throw over: a window, a gateway, and a doorway.
      {
        kind: 'brick', path: [{ x: -30, z: -228 }, { x: 28, z: -238 }], height: 2.8,
        openings: [{ from: 6, to: 7.5, sill: 1, head: 2 }, { from: 26, to: 35 }, { from: 40, to: 41.2, head: 2.2 }],
      },
      // Railings along the road.
      { kind: 'railing', path: [{ x: -46.5, z: 14 }, { x: -46.5, z: -90 }], height: 1.1 },
      // Lamp posts beside the paving.
      { kind: 'post', path: [{ x: 20, z: -66.5 }], height: 4.2 },
      { kind: 'post', path: [{ x: -24, z: -68 }], height: 4.2 },
      // A standing stone.
      { kind: 'stone', path: [{ x: 18, z: -95 }], height: 2.4, thickness: 0.8 },
    ],
    paving: [{ path: [{ x: -45, z: -70 }, { x: 0, z: -74 }, { x: 40, z: -66 }], width: 3 }],
  };
}

function stressHole(theme: ThemeId): HoleDef {
  return {
    number: 1,
    name: 'Everything',
    par: 5,
    seed: 777,
    path: [
      { x: 0, z: 0, w: 8 },
      { x: 0, z: -80, w: 9, y: 2 },
      { x: -25, z: -165, w: 10, y: 4, bank: 0.05 },
      { x: 5, z: -245, w: 9, y: 1 },
      { x: 42, z: -300, w: 8, y: -2 },
      { x: 50, z: -335, w: 7, y: -2 },
    ],
    amTeeAt: 0.16,
    terrain: {
      roughness: 1,
      features: [
        { kind: 'mound', x: 24, z: -40, radius: 12, height: 2.5 },
        { kind: 'ridge', x1: -70, z1: -225, x2: -32, z2: -262, width: 16, height: 3 },
        { kind: 'ridge', x1: 52, z1: -165, x2: 80, z2: -205, width: 12, height: -3 },
        { kind: 'plateau', x: 50, z: -335, radius: 13, height: 1.5, edge: 7 },
        { kind: 'tilt', heading: -1.4, grade: 0.015 },
      ],
    },
    vegetation: {
      density: DENSITY[theme],
      shrubs: SHRUBS[theme],
      margin: 2,
      groves: [{ x: 34, z: -70, radius: 16, density: GROVE[theme] }],
      clearings: [{ x: -48, z: -205, radius: 13 }],
      singles: [
        { x: -31, z: -150, species: SINGLES[theme][0], scale: 0.9 },
        { x: -3, z: -96, species: SINGLES[theme][1], scale: 0.7 },
        { x: 30, z: -268, species: SINGLES[theme][2], scale: 0.8 },
      ],
    },
    water: [
      { kind: 'creek', path: [{ x: -140, z: -96 }, { x: -60, z: -112 }, { x: 0, z: -122 }, { x: 50, z: -118 }, { x: 160, z: -138 }], width: 3, depth: 0.8 },
      { kind: 'pond', polygon: [{ x: 14, z: -318 }, { x: 27, z: -311 }, { x: 34, z: -322 }, { x: 31, z: -337 }, { x: 21, z: -342 }, { x: 12, z: -331 }], depth: 0.6 },
      { kind: 'sea', polygon: [{ x: 96, z: 60 }, { x: 600, z: 60 }, { x: 600, z: -700 }, { x: 98, z: -700 }, { x: 108, z: -420 }, { x: 96, z: -330 }, { x: 104, z: -230 }, { x: 92, z: -150 }, { x: 97, z: -40 }], depth: 0.8 },
    ],
    ob: [
      { kind: 'ob', label: 'Road', polygon: [{ x: -75, z: 20 }, { x: -48, z: 20 }, { x: -48, z: -92 }, { x: -75, z: -92 }] },
      { kind: 'hazard', label: WALLED[theme] ? 'Bog' : 'Marsh', polygon: [{ x: 16, z: -134 }, { x: 44, z: -134 }, { x: 44, z: -152 }, { x: 16, z: -152 }] },
    ],
    sand: [{ x: -14, z: -205, radius: 6 }, { x: 63, z: -322, radius: 3.5 }],
    rocks: [{ x: -38, z: -58, radius: 2.5 }, { x: 33, z: -196, radius: 1.4 }],
    mandos: [{ x: -31, z: -150, pass: 'right', reach: 35, dropZone: { x: -12, z: -140 } }],
    dropZone: { x: 38, z: -292 },
    greenRadius: 10,
    exposure: 0.45,
    tip: 'Everything at once. Right of the mando tree, over the creek, short of the pond.',
    ...builtWork(theme),
  };
}

export function stressCourse(theme: ThemeId = 'forest'): CourseDef {
  return {
    id: theme === 'forest' ? 'stress' : `stress-${theme}`,
    name: `Stress Test (${theme})`,
    location: 'Nowhere',
    theme,
    blurb: 'Every feature on one hole.',
    difficulty: 3,
    seed: 9009,
    defaultWind: 'calm',
    defaultTime: 'midday',
    signatureHole: 1,
    holes: [stressHole(theme)],
  };
}

export const STRESS_COURSE: CourseDef = stressCourse('forest');
