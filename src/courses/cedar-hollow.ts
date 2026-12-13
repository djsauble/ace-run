import type { CourseDef } from '../core/types';

/**
 * Cedar Hollow: wet old growth, tight lines, four creeks, one pond, two mandos.
 * Each hole has its own frame: pro tee at the origin, first leg toward -Z, +X is right.
 */
export const cedarHollow: CourseDef = {
  id: 'cedar-hollow',
  name: 'Cedar Hollow',
  location: 'Fernwater Valley',
  theme: 'forest',
  blurb: 'Old growth on the wet side of the mountains. Tight lines, cold creeks, and cedars older than the county. Accuracy beats power.',
  difficulty: 3,
  seed: 1101,
  defaultWind: 'calm',
  defaultTime: 'morning',
  signatureHole: 16,
  holes: [
    /* 1. A wide, straight opener. Find the line. */
    {
      number: 1, name: 'Fern Gate', par: 3, seed: 1111,
      path: [
        { x: 0, z: 0, w: 8.5 },
        { x: 1, z: -45, w: 8.5, y: -1 },
        { x: 0, z: -86, w: 9, y: -2 },
      ],
      amTeeAt: 0.15,
      vegetation: { density: 30, shrubs: 10, margin: 2 },
      tip: 'Straight away and a touch downhill. A putter on a flat line will do.',
    },

    /* 2. Hyzer around a mossy knob at the elbow. */
    {
      number: 2, name: 'Mossback', par: 4, seed: 1212,
      path: [
        { x: 0, z: 0, w: 7 },
        { x: 0, z: -60, w: 7.5, y: 1 },
        { x: -6, z: -105, w: 8, y: 2 },
        { x: -45, z: -148, w: 7, y: 3 },
        { x: -70, z: -158, w: 7.5, y: 3 },
      ],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'mound', x: -30, z: -98, radius: 13, height: 3 }] },
      vegetation: {
        density: 40,
        groves: [{ x: -28, z: -96, radius: 16, density: 70, mix: { cedar: 3, fir: 1 } }],
      },
      tip: 'Ride a hyzer around the mossy knob. Turn too early and the cedars keep it.',
    },

    /* 3. The creek waits left, where the fade wants to go. */
    {
      number: 3, name: 'Alder Run', par: 3, seed: 1313,
      path: [
        { x: 0, z: 0, w: 7 },
        { x: 3, z: -55, w: 7.5 },
        { x: 12, z: -105, w: 7.5 },
      ],
      amTeeAt: 0.17,
      // The valley falls away from the tee, so the creek runs with the hole.
      terrain: { features: [{ kind: 'tilt', heading: Math.PI, grade: 0.022 }] },
      water: [
        { kind: 'creek', width: 3, path: [{ x: -16, z: 90 }, { x: -13, z: 10 }, { x: -10, z: -40 }, { x: -9, z: -70 }, { x: -13, z: -100 }, { x: -36, z: -150 }, { x: -80, z: -220 }] },
      ],
      vegetation: {
        density: 42,
        margin: 3,
        clearings: [{ x: -9, z: -48, radius: 10 }, { x: 14, z: -72, radius: 7 }],
      },
      tip: 'Creek left the whole way. Start it right and let it fade home.',
    },

    /* 4. Place the drive at the elbow, then climb to the green. */
    {
      number: 4, name: 'Switchback', par: 4, seed: 1414,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: 0, z: -58, w: 8, y: 2 },
        { x: 3, z: -100, w: 9, y: 3 },
        { x: 40, z: -121, w: 8, y: 6 },
        { x: 84, z: -145, w: 7.5, y: 9 },
      ],
      amTeeAt: 0.2,
      vegetation: {
        density: 45,
        margin: 3,
        groves: [{ x: -22, z: -120, radius: 13, density: 75 }],
      },
      tip: 'Park it at the elbow. The second shot climbs, so take more disc.',
    },

    /* 5. A tunnel shot, down through the cedars. */
    {
      number: 5, name: 'The Needle', par: 3, seed: 1515,
      path: [
        { x: 0, z: 0, w: 5 },
        { x: 1, z: -36, w: 5, y: -3 },
        { x: 0, z: -74, w: 6, y: -6 },
      ],
      amTeeAt: 0.16,
      exposure: 0.15,
      greenRadius: 10,
      vegetation: {
        density: 55,
        margin: 2,
        mix: { cedar: 0.5, fir: 0.3, maple: 0.05, snag: 0.05, shrub: 0.1 },
        // The tunnel opens into a small glade at the basket.
        clearings: [{ x: 0, z: -72, radius: 13 }],
      },
      tip: 'A tunnel. Low, flat, and smooth. Let the hill finish it.',
    },

    /* 6. Up and left to a shelf guarded by boulders. */
    {
      number: 6, name: 'Deadfall', par: 3, seed: 1616,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: -3, z: -50, w: 8, y: 2 },
        { x: -22, z: -88, w: 7.5, y: 5 },
      ],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'mound', x: -38, z: -102, radius: 10, height: 2 }] },
      vegetation: {
        density: 40,
        margin: 3,
        // The old deadfall opened the inside of the corner; a hyzer can ride it to the shelf.
        clearings: [{ x: -15, z: -50, radius: 8 }],
        singles: [{ x: -8, z: -64, species: 'snag', scale: 0.9 }],
      },
      rocks: [{ x: -9, z: -98, radius: 1.6 }, { x: -37, z: -78, radius: 1.3 }],
      tip: 'Up and left to a shelf. Come up short and the slope hands it back.',
    },

    /* 7. Mando: right of the old cedar. */
    {
      number: 7, name: 'Big Cedar', par: 3, seed: 1717,
      path: [
        { x: 0, z: 0, w: 8 },
        { x: 5, z: -62, w: 8, y: 2 },
        { x: 16, z: -118, w: 7.5, y: 4 },
      ],
      amTeeAt: 0.18,
      vegetation: {
        density: 42,
        margin: 3,
        clearings: [{ x: 10, z: -100, radius: 10 }],
        singles: [{ x: -1, z: -62, species: 'cedar', scale: 1.2 }],
      },
      mandos: [{ x: -1, z: -62, pass: 'right', reach: 40, dropZone: { x: 8, z: -72 } }],
      tip: 'The old cedar is a mando. Pass it on the right. A flat forehand fits.',
    },

    /* 8. Carry the hollow. Anything short rolls to the creek. */
    {
      number: 8, name: 'Hollow', par: 3, seed: 1818,
      path: [
        { x: 0, z: 0, w: 7 },
        { x: 1, z: -38, w: 7 },
        { x: 3, z: -108, w: 8 },
      ],
      amTeeAt: 0.13,
      // The hollow runs downhill to the east, so the creek in it flows that way without trenching.
      terrain: {
        features: [
          { kind: 'ridge', x1: -160, z1: -48, x2: 160, z2: -62, width: 100, height: -5.5 },
          { kind: 'tilt', heading: -Math.PI / 2, grade: 0.02 },
        ],
      },
      water: [
        { kind: 'creek', width: 3, path: [
          { x: -150, z: -44 }, { x: -100, z: -50 }, { x: -60, z: -46 }, { x: -25, z: -52 }, { x: 0, z: -55 },
          { x: 30, z: -53 }, { x: 65, z: -60 }, { x: 105, z: -57 }, { x: 150, z: -64 },
        ] },
      ],
      vegetation: { density: 38, margin: 3, clearings: [{ x: -4, z: -96, radius: 14 }] },
      tip: 'Over the hollow and the creek. Short is wet. Long is a long putt. Pick long.',
    },

    /* 9. Down into a dip, then hard left. */
    {
      number: 9, name: 'Turnaround', par: 4, seed: 1919,
      path: [
        { x: 0, z: 0, w: 8 },
        { x: 0, z: -56, w: 8.5, y: -4 },
        { x: -2, z: -108, w: 9, y: -6 },
        { x: -30, z: -128, w: 8, y: -4.5 },
        { x: -82, z: -134, w: 7.5, y: -2 },
      ],
      amTeeAt: 0.19,
      vegetation: {
        density: 44,
        margin: 3,
        // Through the turn is a wall of firs.
        groves: [{ x: 8, z: -142, radius: 16, density: 72, mix: { fir: 3, cedar: 1 } }],
      },
      tip: 'Down the chute, then hard left at the bottom. A big hyzer turns the corner.',
    },

    /* 10. A turnover, onto ground that falls right. */
    {
      number: 10, name: 'Salal', par: 3, seed: 2020,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: -1, z: -46, w: 8, bank: -0.06 },
        { x: 12, z: -94, w: 7.5, bank: -0.04 },
      ],
      amTeeAt: 0.17,
      vegetation: { density: 38, shrubs: 22, margin: 3, clearings: [{ x: 11, z: -50, radius: 8 }] },
      tip: 'Turn it over to the right, but land it soft. The ground falls into the salal.',
    },

    /* 11. The par 5: right, left, and a creek where the second lands. */
    {
      number: 11, name: 'Old Growth', par: 5, seed: 2151,
      path: [
        { x: 0, z: 0, w: 8 },
        { x: 0, z: -60, w: 8.5, y: 1 },
        { x: 6, z: -112, w: 9, y: 2 },
        { x: 24, z: -168, w: 8.5, y: 3 },
        { x: 20, z: -222, w: 8, y: 3 },
        { x: 0, z: -296, w: 7.5, y: 6 },
      ],
      amTeeAt: 0.17,
      water: [
        { kind: 'creek', width: 4, path: [
          { x: -170, z: -195 }, { x: -110, z: -210 }, { x: -60, z: -212 }, { x: -20, z: -226 }, { x: 15, z: -230 },
          { x: 50, z: -243 }, { x: 100, z: -244 }, { x: 200, z: -268 },
        ] },
      ],
      vegetation: {
        density: 48,
        margin: 3,
        clearings: [{ x: 14, z: -74, radius: 8 }],
        singles: [{ x: 26, z: -122, species: 'cedar', scale: 1.1 }],
      },
      tip: 'Three good throws. Lay the second up short of the creek, or carry it clean.',
    },

    /* 12. Short and soft, between boulders and blowdown. */
    {
      number: 12, name: 'Windfall', par: 3, seed: 2222,
      path: [
        { x: 0, z: 0, w: 6 },
        { x: -1, z: -40, w: 6, y: 1 },
        { x: -9, z: -80, w: 6.5, y: 2 },
      ],
      amTeeAt: 0.15,
      greenRadius: 8,
      vegetation: {
        density: 44,
        mix: { fir: 0.3, cedar: 0.2, maple: 0.15, alder: 0.08, snag: 0.17, shrub: 0.1 },
      },
      rocks: [{ x: 3, z: -84, radius: 1.4 }, { x: -20, z: -74, radius: 1.8 }, { x: -12, z: -96, radius: 1.2 }],
      tip: 'Short, but the rocks bite. Float a putter in and keep it off the stone.',
    },

    /* 13. Mando: left of the snag. No cutting the corner. */
    {
      number: 13, name: 'Snag Alley', par: 4, seed: 2323,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: 0, z: -80, w: 8, y: 1 },
        { x: 3, z: -106, w: 8.5, y: 2 },
        { x: 24, z: -127, w: 7.5, y: 2 },
        { x: 50, z: -148, w: 7, y: 2 },
      ],
      amTeeAt: 0.17,
      vegetation: {
        density: 46,
        margin: 3,
        clearings: [{ x: 24, z: -110, radius: 9 }],
        singles: [{ x: 11, z: -96, species: 'snag', scale: 1.1 }],
      },
      mandos: [{ x: 11, z: -96, pass: 'left', reach: 40, dropZone: { x: 2, z: -112 } }],
      tip: 'The snag is a mando. Go left of it, then turn right. Patience pays here.',
    },

    /* 14. Up the hill, drifting left at the top. */
    {
      number: 14, name: 'Long Climb', par: 3, seed: 2424,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: 0, z: -52, w: 7.5, y: 4 },
        { x: -12, z: -104, w: 8, y: 11 },
      ],
      amTeeAt: 0.17,
      vegetation: { density: 42, margin: 3 },
      tip: 'All uphill. It plays long, so take more disc and let it sit at the top.',
    },

    /* 15. Two firs split the fairway. Pick a gap. */
    {
      number: 15, name: 'Twin Firs', par: 3, seed: 2525,
      path: [
        { x: 0, z: 0, w: 9 },
        { x: 0, z: -62, w: 9 },
        { x: 1, z: -117, w: 8.5 },
      ],
      amTeeAt: 0.17,
      vegetation: {
        density: 40,
        margin: 3.5,
        clearings: [{ x: -4, z: -104, radius: 12 }],
        singles: [{ x: -3.5, z: -62, species: 'fir', scale: 1.1 }, { x: 3.5, z: -66, species: 'fir', scale: 1.1 }],
      },
      tip: 'Left, right, or between the twins. Between is the short way to a bogey.',
    },

    /* 16. Signature: over the mill pond, bail-out left. */
    {
      number: 16, name: 'Mill Pond', par: 3, seed: 2626,
      path: [
        { x: 0, z: 0, w: 8 },
        { x: -1, z: -24, w: 8, y: -2.5 },
        { x: -2, z: -48, w: 8, y: -6 },
        { x: 0, z: -114, w: 8, y: -6 },
      ],
      amTeeAt: 0.22,
      exposure: 0.4,
      // The old mill flats: gentler ground than the woods around them.
      terrain: { roughness: 0.6 },
      water: [
        {
          kind: 'pond', depth: 0.6,
          polygon: [
            { x: -13, z: -64 }, { x: 4, z: -60 }, { x: 20, z: -65 }, { x: 30, z: -77 },
            { x: 26, z: -91 }, { x: 10, z: -97 }, { x: -6, z: -96 }, { x: -14, z: -82 },
          ],
        },
      ],
      vegetation: {
        density: 40,
        mix: { fir: 0.3, cedar: 0.25, maple: 0.15, alder: 0.15, snag: 0.05, shrub: 0.1 },
        margin: 3,
        clearings: [{ x: -26, z: -74, radius: 13 }, { x: 8, z: -76, radius: 26 }, { x: -8, z: -108, radius: 12 }],
      },
      dropZone: { x: -12, z: -54 },
      tip: 'All carry over the mill pond. Short arms, play left and pitch on.',
    },

    /* 17. The creek runs right; the bold line cuts over its bend. */
    {
      number: 17, name: 'Creekside', par: 4, seed: 2727,
      path: [
        { x: 0, z: 0, w: 7.5 },
        { x: -3, z: -60, w: 8, y: -1 },
        { x: -4, z: -104, w: 9, y: -1.5 },
        { x: 8, z: -150, w: 8, y: -2 },
        { x: 32, z: -192, w: 7, y: -2 },
      ],
      amTeeAt: 0.18,
      water: [
        { kind: 'creek', width: 3.5, path: [{ x: 18, z: 90 }, { x: 12, z: 0 }, { x: 11, z: -70 }, { x: 22, z: -118 }, { x: 68, z: -138 }, { x: 180, z: -150 }] },
      ],
      vegetation: {
        density: 44,
        margin: 3,
        clearings: [{ x: 13, z: -40, radius: 8 }, { x: 10, z: -94, radius: 10 }, { x: -16, z: -104, radius: 9 }, { x: 18, z: -178, radius: 8 }],
      },
      tip: 'Hug the creek and save a throw, or play left and stay dry. Your call.',
    },

    /* 18. Off the bluff to an old blowdown, then left to the lodge. Past the green is the lot. */
    {
      number: 18, name: 'Homeward', par: 4, seed: 2828,
      path: [
        { x: 0, z: 0, w: 8 },
        { x: 0, z: -60, w: 8.5, y: -7 },
        // The fairway runs through the blowdown, where a fading drive comes to rest.
        { x: -8, z: -124, w: 9, y: -9 },
        { x: -8, z: -176, w: 8, y: -10 },
        { x: -16, z: -222, w: 7.5, y: -10 },
      ],
      amTeeAt: 0.2,
      vegetation: {
        density: 44,
        margin: 4.5,
        // The blowdown at the landing zone, the drive's line off the bluff, and the lodge lot behind the green.
        clearings: [{ x: -10, z: -122, radius: 13 }, { x: 5, z: -98, radius: 10 }, { x: -16, z: -268, radius: 24 }],
      },
      ob: [
        { kind: 'ob', label: 'Lodge lot', polygon: [{ x: -66, z: -248 }, { x: 34, z: -248 }, { x: 34, z: -306 }, { x: -66, z: -306 }] },
      ],
      tip: 'Off the bluff into the blowdown, then left to the lodge. Take less disc in. Long is the parking lot.',
    },
  ],
};
