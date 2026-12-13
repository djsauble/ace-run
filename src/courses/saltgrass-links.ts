import type { CourseDef, SpeciesId } from '../core/types';

/*
 * Saltgrass Links. The front nine runs out along the shore and turns back through the dunes;
 * the back nine climbs to the headland and comes home with the sea on the left.
 * Coordinates are hole-local meters: pro tee at the origin, first leg toward -Z.
 */

/** Wind-bent shore pine with a little gorse; almost no broadleaf on the links. */
const MIX: Partial<Record<SpeciesId, number>> = { pine: 0.8, shrub: 0.2 };
const GORSE: Partial<Record<SpeciesId, number>> = { shrub: 1 };

export const saltgrassLinks: CourseDef = {
  id: 'saltgrass-links',
  name: 'Saltgrass Links',
  location: 'Gull Point',
  theme: 'links',
  blurb: 'Dunes, fescue, and open sky. The fairways are wide. The wind is wider, and the sea keeps what it takes.',
  difficulty: 2,
  seed: 2202,
  defaultWind: 'breezy',
  defaultTime: 'midday',
  signatureHole: 15,
  holes: [
    {
      number: 1, name: 'First Light', par: 4, seed: 2101,
      // At 170 m almost every drive set up a birdie. This length leaves a real approach.
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 0, z: -75, w: 17, y: -1 },
        { x: 6, z: -150, w: 16, y: -2.5 },
        { x: 14, z: -214, w: 15, y: -3.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8, features: [{ kind: 'mound', x: -44, z: -105, radius: 22, height: 2.5 }] },
      vegetation: { density: 0.15, mix: MIX, shrubs: 3 },
      sand: [
        { x: 20, z: -130, radius: 3 }, { x: -12, z: -160, radius: 3.5 },
        { x: 25, z: -205, radius: 3 }, { x: 3, z: -222, radius: 2.8 },
      ],
      tip: 'Wide open and downhill. Let the wind pick the disc. Two pots guard the green.',
    },
    {
      number: 2, name: 'Pot Luck', par: 3, seed: 2102,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 0, z: -48, w: 13, y: 1 },
        { x: -3, z: -92, w: 12, y: 2 },
      ],
      amTeeAt: 0.17,
      greenRadius: 8,
      terrain: { roughness: 0.9, features: [{ kind: 'plateau', x: -3, z: -92, radius: 11, height: 1.6, edge: 11 }] },
      vegetation: { density: 0.1, mix: MIX, shrubs: 3 },
      // A true ring, 11 m out from the pin: just off the green, where a short or long tee shot settles.
      sand: [
        { x: -2, z: -81, radius: 2.6 },
        { x: -13.5, z: -88, radius: 2.8 },
        { x: 7, z: -87, radius: 2.8 },
        { x: -11, z: -100, radius: 2.5 },
        { x: 4.5, z: -100.5, radius: 2.6 },
      ],
      tip: 'A small green, up on a shelf. Short rolls back into the pots. Be past the pin.',
    },
    {
      number: 3, name: 'Blowout', par: 4, seed: 2103,
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 0, z: -95, w: 17, y: 1 },
        { x: -25, z: -150, w: 16, y: 2 },
        { x: -70, z: -185, w: 14, y: 2 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 1, features: [{ kind: 'mound', x: -44, z: -106, radius: 26, height: 4 }] },
      vegetation: { density: 0.2, mix: MIX, shrubs: 3, singles: [{ x: -52, z: -96, species: 'pine', scale: 0.9 }] },
      sand: [{ x: -36, z: -113, radius: 8 }, { x: -45, z: -103, radius: 6.5 }, { x: -31, z: -124, radius: 4.5 }, { x: -82, z: -170, radius: 3 }],
      tip: 'Hyzer it round the blowout. Or fly the dune, if the wind allows.',
    },
    {
      number: 4, name: 'Shore Leave', par: 3, seed: 2104,
      path: [
        { x: 0, z: 0, w: 13, bank: -0.02 },
        { x: 3, z: -56, w: 15, bank: -0.03 },
        { x: 16, z: -112, w: 13, bank: -0.02 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8 },
      vegetation: { density: 0.05, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'sea', depth: 1,
        // The shore bulges in beside the green, so the beach runs to its right edge and a push finds the water.
        polygon: [
          { x: 50, z: 120 }, { x: 600, z: 120 }, { x: 600, z: -600 }, { x: 46, z: -600 }, { x: 44, z: -200 },
          { x: 40, z: -128 }, { x: 40, z: -96 }, { x: 46, z: -40 }, { x: 48, z: 0 },
        ],
      }],
      sand: [{ x: 0, z: -104, radius: 2.8 }],
      exposure: 1,
      tip: 'The sea is right. So is the wind, most days. Start it left and let it drift.',
    },
    {
      number: 5, name: 'Seawall', par: 5, seed: 2105,
      // A true three-shotter: at 304 m an ordinary second left a short pitch and an easy birdie.
      path: [
        { x: 0, z: 0, w: 16, bank: 0.02 },
        { x: -4, z: -100, w: 17, y: 1, bank: 0.03 },
        { x: -20, z: -195, w: 16, y: 1, bank: 0.03 },
        { x: -50, z: -275, w: 15, y: 1, bank: 0.02 },
        { x: -64, z: -325, w: 13, y: 0.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9 },
      vegetation: { density: 0.1, mix: MIX, shrubs: 3 },
      water: [{
        kind: 'sea', depth: 1,
        // The beach closes in along the second shot and the green, so a pulled lay-up or approach can find the sea.
        polygon: [
          { x: -52, z: 120 }, { x: -50, z: -60 }, { x: -58, z: -160 }, { x: -76, z: -245 }, { x: -88, z: -310 },
          { x: -98, z: -360 }, { x: -116, z: -600 }, { x: -600, z: -600 }, { x: -600, z: 120 },
        ],
      }],
      sand: [{ x: -6, z: -182, radius: 3 }, { x: -28, z: -212, radius: 3.5 }, { x: -50, z: -322, radius: 3 }],
      exposure: 1,
      tip: 'Three good ones get you home. The beach takes the greedy ones. Lean right and let it fade.',
    },
    {
      number: 6, name: 'Thimble', par: 3, seed: 2106,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 0, z: -36, w: 12, y: -3.5 },
        { x: 2, z: -72, w: 13, y: -5.5 },
      ],
      amTeeAt: 0.15,
      terrain: { roughness: 1, features: [{ kind: 'mound', x: 2, z: -72, radius: 30, height: -1.5 }] },
      vegetation: { density: 0.1, mix: MIX, shrubs: 4 },
      sand: [{ x: -11, z: -66, radius: 3 }, { x: 15, z: -65, radius: 3 }, { x: 4, z: -88, radius: 3 }],
      exposure: 0.85,
      tip: 'Straight down into the bowl. Throw it soft. The slopes bring it home.',
    },
    {
      number: 7, name: 'The Cape', par: 4, seed: 2107,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: 0, z: -100, w: 17 },
        { x: 30, z: -160, w: 16 },
        { x: 90, z: -185, w: 13 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.8 },
      // The clearing keeps two big pines off the right of the tee, where they hid the inlet from the pad.
      vegetation: { density: 0.1, mix: MIX, shrubs: 3, clearings: [{ x: 24, z: -32, radius: 9 }] },
      water: [{
        kind: 'sea', depth: 1,
        polygon: [
          { x: 80, z: 150 }, { x: 600, z: 150 }, { x: 600, z: -600 }, { x: 140, z: -600 }, { x: 138, z: -260 }, { x: 134, z: -190 },
          { x: 118, z: -132 }, { x: 60, z: -130 }, { x: 32, z: -104 }, { x: 34, z: -60 }, { x: 76, z: -36 }, { x: 98, z: 20 },
        ],
      }],
      rocks: [{ x: 112, z: -152, radius: 1.6 }],
      sand: [{ x: 66, z: -197, radius: 3 }],
      exposure: 1,
      tip: 'Bite off as much of the inlet as you can carry. The fairway left is dry and long.',
    },
    {
      number: 8, name: 'Dune Valley', par: 4, seed: 2108,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: -18, z: -70, w: 13, y: 0.5 },
        { x: 12, z: -145, w: 13, y: 1.5 },
        { x: -8, z: -222, w: 12, y: 1 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 1,
        features: [
          { kind: 'ridge', x1: -52, z1: -10, x2: -30, z2: -150, width: 30, height: 4 },
          { kind: 'ridge', x1: -30, z1: -150, x2: -42, z2: -230, width: 26, height: 3.5 },
          { kind: 'ridge', x1: 34, z1: -20, x2: 46, z2: -140, width: 28, height: 4.5 },
          { kind: 'ridge', x1: 46, z1: -140, x2: 28, z2: -230, width: 28, height: 4 },
        ],
      },
      vegetation: { density: 0.15, mix: MIX, shrubs: 5 },
      sand: [{ x: 30, z: -118, radius: 6 }, { x: -22, z: -192, radius: 3 }],
      exposure: 0.85,
      tip: 'Left, then right, down the valley floor. The dunes keep honest throws honest.',
    },
    {
      number: 9, name: 'Lookout', par: 3, seed: 2109,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 3, z: -55, w: 14, y: 2 },
        { x: 0, z: -110, w: 12, y: 5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 1, features: [{ kind: 'plateau', x: 0, z: -110, radius: 12, height: 1.5, edge: 11 }] },
      vegetation: { density: 0.15, mix: MIX, shrubs: 3, singles: [{ x: 24, z: -126, species: 'pine', scale: 0.8 }] },
      sand: [{ x: -18, z: -86, radius: 6 }, { x: 13, z: -122, radius: 2.5 }],
      tip: 'Uphill and into the sky. Take one more disc than you think.',
    },
    {
      number: 10, name: 'Rail Line', par: 4, seed: 2110,
      // Long enough to need two real throws, with the rail close enough that a drive which turns over pays.
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 4, z: -105, w: 17, y: -1 },
        { x: -28, z: -220, w: 14, y: -2 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9 },
      vegetation: {
        density: 0.1, mix: MIX, shrubs: 4,
        groves: [{ x: 26, z: -45, radius: 12, density: 12, mix: GORSE }, { x: 25, z: -140, radius: 13, density: 12, mix: GORSE }],
      },
      ob: [{
        kind: 'ob', label: 'Rail line',
        polygon: [{ x: 36, z: 80 }, { x: 300, z: 80 }, { x: 300, z: -350 }, { x: 18, z: -350 }, { x: 22, z: -200 }, { x: 26, z: -125 }, { x: 31, z: -60 }],
      }],
      sand: [{ x: -20, z: -115, radius: 3 }, { x: -9, z: -230, radius: 2.8 }],
      tip: 'Out of bounds right, all the way down. Fade it away from the rail.',
    },
    {
      number: 11, name: 'Lone Pine', par: 3, seed: 2111,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 2, z: -55, w: 14 },
        { x: -4, z: -105, w: 12 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8 },
      vegetation: { density: 0.05, mix: MIX, shrubs: 3, singles: [{ x: -5, z: -58, species: 'pine', scale: 1.1 }] },
      mandos: [{ x: -5, z: -58, pass: 'right', reach: 30, dropZone: { x: 6, z: -70 } }],
      sand: [{ x: -16, z: -112, radius: 2.6 }],
      tip: 'Right of the pine. That is the rule. Then let it fade home.',
    },
    {
      number: 12, name: 'The Burn', par: 4, seed: 2112,
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 3, z: -85, w: 18, y: -0.5 },
        { x: 14, z: -185, w: 14, y: -1 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.7, features: [{ kind: 'tilt', heading: -Math.PI / 2, grade: 0.015 }] },
      vegetation: { density: 0.1, mix: MIX, shrubs: 3 },
      // The burn crosses where an ordinary full drive comes down. Most lay up and pitch 60 m over it;
      // a big arm can carry it and be left a short one.
      water: [{
        kind: 'creek', width: 3.5, depth: 0.7,
        path: [{ x: -170, z: -107 }, { x: -70, z: -123 }, { x: 0, z: -132 }, { x: 60, z: -137 }, { x: 180, z: -155 }],
      }],
      sand: [{ x: 28, z: -180, radius: 3 }, { x: -10, z: -92, radius: 3 }, { x: 6, z: -176, radius: 2.6 }],
      tip: 'Short, with a burn in front. Lay up and pitch on, or carry it and putt for birdie.',
    },
    {
      number: 13, name: 'Hollows', par: 3, seed: 2133,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: -2, z: -50, w: 14, y: -1 },
        { x: -12, z: -95, w: 12, y: -2 },
      ],
      amTeeAt: 0.17,
      terrain: {
        roughness: 1.1,
        features: [
          { kind: 'mound', x: 15, z: -40, radius: 13, height: 1.2 },
          { kind: 'mound', x: -18, z: -28, radius: 12, height: -1.2 },
          { kind: 'mound', x: 9, z: -70, radius: 12, height: 1 },
          { kind: 'mound', x: -12, z: -95, radius: 26, height: -1.6 },
        ],
      },
      vegetation: { density: 0.1, mix: MIX, shrubs: 4 },
      sand: [{ x: -25, z: -90, radius: 2.8 }, { x: 0, z: -105, radius: 2.6 }],
      exposure: 0.85,
      tip: 'Humps and hollows all the way. Land it soft, or let the ground feed it in.',
    },
    {
      number: 14, name: 'Headland', par: 4, seed: 2114,
      path: [
        { x: 0, z: 0, w: 16 },
        { x: 0, z: -95, w: 16, y: 2 },
        { x: 18, z: -172, w: 15, y: 4 },
        { x: 45, z: -228, w: 14, y: 5 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.9 },
      vegetation: { density: 0.15, mix: MIX, shrubs: 3 },
      water: [{
        kind: 'sea', depth: 1,
        polygon: [
          { x: 110, z: 120 }, { x: 600, z: 120 }, { x: 600, z: -700 }, { x: -400, z: -700 }, { x: -400, z: -300 },
          { x: -60, z: -300 }, { x: 40, z: -292 }, { x: 92, z: -262 }, { x: 108, z: -150 },
        ],
      }],
      sand: [{ x: 26, z: -150, radius: 3.5 }, { x: 58, z: -244, radius: 3 }],
      exposure: 1,
      tip: 'Long and uphill to the point. Two good ones get you there. The wind gets a vote.',
    },
    {
      number: 15, name: 'Gull Rock', par: 3, seed: 2115,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: -12, z: -55, w: 14 },
        { x: 22, z: -112, w: 12 },
      ],
      amTeeAt: 0.15,
      terrain: { roughness: 0.8 },
      vegetation: { density: 0.05, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'sea', depth: 1,
        polygon: [
          { x: 55, z: 120 }, { x: 52, z: -5 }, { x: 30, z: -30 }, { x: 2, z: -42 }, { x: -4, z: -62 }, { x: 6, z: -82 },
          { x: 34, z: -86 }, { x: 58, z: -96 }, { x: 64, z: -125 }, { x: 52, z: -150 }, { x: 10, z: -152 }, { x: -300, z: -160 },
          { x: -300, z: -600 }, { x: 600, z: -600 }, { x: 600, z: 120 },
        ],
      }],
      rocks: [{ x: 48, z: -118, radius: 2.2 }],
      dropZone: { x: -10, z: -80 },
      exposure: 1,
      tip: 'Carry the bay to the rock, or play left along the shore and pitch on. Long is wet.',
    },
    {
      number: 16, name: 'Saltmarsh', par: 4, seed: 2116,
      // A long second leg, so the lay-up leaves a full approach and the carry over the marsh saves a real throw.
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 0, z: -95, w: 16 },
        { x: -35, z: -150, w: 15, y: 0.5 },
        { x: -98, z: -176, w: 13, y: 0.5 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.8 },
      vegetation: { density: 0.1, mix: MIX, shrubs: 3 },
      ob: [{ kind: 'hazard', label: 'Saltmarsh', polygon: [
        { x: -26, z: -46 }, { x: -44, z: -40 }, { x: -60, z: -50 }, { x: -74, z: -48 }, { x: -84, z: -70 }, { x: -80, z: -92 },
        { x: -90, z: -112 }, { x: -102, z: -134 }, { x: -88, z: -146 }, { x: -70, z: -134 }, { x: -54, z: -132 }, { x: -40, z: -118 },
        { x: -28, z: -112 }, { x: -31, z: -90 }, { x: -24, z: -68 },
      ] }],
      sand: [{ x: -86, z: -187, radius: 3 }, { x: -106, z: -164, radius: 2.6 }],
      tip: 'Lay up short of the marsh, or hyzer over the corner and save a throw. The marsh plays where it lies.',
    },
    {
      number: 17, name: 'Spindrift', par: 3, seed: 2117,
      // Short enough that an average arm can go at the green, which has a broad top: at 135 m most
      // laid up under the bank and chipped back and forth across a small crown.
      path: [
        { x: 0, z: 0, w: 13, bank: 0.02 },
        { x: -3, z: -66, w: 15, y: 1, bank: 0.03 },
        { x: -11, z: -127, w: 12, y: 2 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.9, features: [{ kind: 'plateau', x: -11, z: -127, radius: 15, height: 1.5, edge: 13 }] },
      vegetation: { density: 0.05, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'sea', depth: 1,
        polygon: [{ x: -52, z: 120 }, { x: -50, z: -40 }, { x: -47, z: -125 }, { x: -50, z: -600 }, { x: -600, z: -600 }, { x: -600, z: 120 }],
      }],
      sand: [{ x: 3, z: -118, radius: 3 }, { x: -3, z: -106, radius: 2.5 }],
      exposure: 1,
      tip: 'The green sits up on the dune, and the sea is left. The fade wants to go there. Aim right and trust it.',
    },
    {
      number: 18, name: 'Homeward', par: 5, seed: 2118,
      // The last leg swings back toward the shore, so the beach and the sea sit left of the green.
      path: [
        { x: 0, z: 0, w: 17 },
        { x: -8, z: -120, w: 17, y: 1 },
        { x: 8, z: -230, w: 16, y: 0 },
        { x: -14, z: -310, w: 15, y: -1 },
        { x: -22, z: -345, w: 13, y: -1.5 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.8, features: [{ kind: 'tilt', heading: Math.PI / 2, grade: 0.012 }] },
      vegetation: { density: 0.1, mix: MIX, shrubs: 3 },
      water: [
        {
          kind: 'sea', depth: 1,
          polygon: [
            { x: -60, z: 120 }, { x: -56, z: -150 }, { x: -54, z: -250 }, { x: -50, z: -330 }, { x: -56, z: -400 },
            { x: -60, z: -600 }, { x: -600, z: -600 }, { x: -600, z: 120 },
          ],
        },
        {
          kind: 'creek', width: 3.5, depth: 0.7,
          path: [{ x: 170, z: -290 }, { x: 60, z: -304 }, { x: 0, z: -312 }, { x: -50, z: -318 }, { x: -110, z: -322 }],
        },
      ],
      ob: [{ kind: 'ob', label: 'Clubhouse', polygon: [{ x: -50, z: -378 }, { x: 60, z: -378 }, { x: 60, z: -460 }, { x: -50, z: -460 }] }],
      sand: [{ x: 22, z: -212, radius: 3.5 }, { x: -6, z: -248, radius: 3 }, { x: -9, z: -355, radius: 3 }],
      exposure: 1,
      tip: 'Three to get home. The sea is left the whole way. Mind the burn on the last.',
    },
  ],
};
