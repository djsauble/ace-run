/**
 * A stress hole that uses every feature at once: a creek, a pond, the sea, sand, rocks, mandos,
 * OB, a hazard, groves, clearings, singles, and every terrain feature kind. Tests build and
 * validate it; the debug scenes show it as ?course=stress (or stress-links, stress-desert).
 */
import type { CourseDef, HoleDef, ThemeId } from '../core/types';

const DENSITY: Record<ThemeId, number> = { forest: 40, links: 1.5, desert: 4 };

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
      shrubs: theme === 'desert' ? 14 : 8,
      margin: 2,
      groves: [{ x: 34, z: -70, radius: 16, density: theme === 'forest' ? 75 : 20 }],
      clearings: [{ x: -48, z: -205, radius: 13 }],
      singles: [
        { x: -31, z: -150, species: theme === 'desert' ? 'juniper' : theme === 'links' ? 'pine' : 'fir', scale: 0.9 },
        { x: -3, z: -96, species: theme === 'desert' ? 'pinyon' : 'oak', scale: 0.7 },
        { x: 30, z: -268, species: theme === 'desert' ? 'cottonwood' : 'maple', scale: 0.8 },
      ],
    },
    water: [
      { kind: 'creek', path: [{ x: -140, z: -96 }, { x: -60, z: -112 }, { x: 0, z: -122 }, { x: 50, z: -118 }, { x: 160, z: -138 }], width: 3, depth: 0.8 },
      { kind: 'pond', polygon: [{ x: 14, z: -318 }, { x: 27, z: -311 }, { x: 34, z: -322 }, { x: 31, z: -337 }, { x: 21, z: -342 }, { x: 12, z: -331 }], depth: 0.6 },
      { kind: 'sea', polygon: [{ x: 96, z: 60 }, { x: 600, z: 60 }, { x: 600, z: -700 }, { x: 98, z: -700 }, { x: 108, z: -420 }, { x: 96, z: -330 }, { x: 104, z: -230 }, { x: 92, z: -150 }, { x: 97, z: -40 }], depth: 0.8 },
    ],
    ob: [
      { kind: 'ob', label: 'Road', polygon: [{ x: -75, z: 20 }, { x: -48, z: 20 }, { x: -48, z: -92 }, { x: -75, z: -92 }] },
      { kind: 'hazard', label: 'Marsh', polygon: [{ x: 16, z: -134 }, { x: 44, z: -134 }, { x: 44, z: -152 }, { x: 16, z: -152 }] },
    ],
    sand: [{ x: -14, z: -205, radius: 6 }, { x: 63, z: -322, radius: 3.5 }],
    rocks: [{ x: -38, z: -58, radius: 2.5 }, { x: 33, z: -196, radius: 1.4 }],
    mandos: [{ x: -31, z: -150, pass: 'right', reach: 35, dropZone: { x: -12, z: -140 } }],
    dropZone: { x: 38, z: -292 },
    greenRadius: 10,
    exposure: 0.45,
    tip: 'Everything at once. Right of the mando tree, over the creek, short of the pond.',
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
