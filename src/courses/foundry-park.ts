import type { CourseDef, SpeciesId, Vec2, WallDef } from '../core/types';

/*
 * Foundry Park. A city park laid over an old ironworks: wide lawns, specimen trees, a millrace and
 * a boating pond, paved walks, and what is left of the works in brick. The gentlest course in the
 * game, so nothing here sits near the natural line unless the hole is about it.
 * Coordinates are hole-local meters: pro tee at the origin, first leg toward -Z, +X is right.
 */

/** Specimen trees of a city park, with the odd clipped shrub. */
const PARK: Partial<Record<SpeciesId, number>> = { oak: 0.36, maple: 0.34, birch: 0.22, shrub: 0.08 };
const BIRCH: Partial<Record<SpeciesId, number>> = { birch: 1 };
const LAMP_M = 4.2;
const RAIL_M = 1.1;

/** Points round a circle about (cx, cz), from heading h0 to h1 (radians, the heading convention). */
function arc(cx: number, cz: number, r: number, h0: number, h1: number, n: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const h = h0 + ((h1 - h0) * i) / (n - 1);
    out.push({ x: cx + Math.sin(h) * r, z: cz - Math.cos(h) * r });
  }
  return out;
}

/** A closed ring of points, for a basin and the paving round it. */
function ring(cx: number, cz: number, r: number, n: number): Vec2[] {
  return arc(cx, cz, r, 0, Math.PI * 2, n + 1);
}

/** Lamp posts at the given points. */
function lamps(points: [number, number][]): WallDef[] {
  return points.map(([x, z]) => ({ kind: 'post', path: [{ x, z }], height: LAMP_M }));
}

/** A clipped hedge: shrubs every `step` meters from (x0, z) to (x1, z). */
function hedge(x0: number, x1: number, z: number, step: number, scale: number): { x: number; z: number; species: SpeciesId; scale: number }[] {
  const out: { x: number; z: number; species: SpeciesId; scale: number }[] = [];
  const n = Math.round(Math.abs(x1 - x0) / step);
  for (let i = 0; i <= n; i++) out.push({ x: x0 + ((x1 - x0) * i) / n, z, species: 'shrub', scale });
  return out;
}

export const foundryPark: CourseDef = {
  id: 'foundry-park',
  name: 'Foundry Park',
  location: 'Millrace Quarter',
  theme: 'urban',
  blurb: 'A city park on the bones of an ironworks. Short holes, wide lawns, and brick that sends a disc straight back. Start here.',
  difficulty: 1,
  seed: 5001,
  defaultWind: 'calm',
  defaultTime: 'golden',
  signatureHole: 10,
  holes: [
    /* 1. In at the park gate and straight across the lawn. */
    {
      number: 1, name: 'Gatehouse', par: 3, seed: 5101,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 0, z: -36, w: 15, y: -0.3 },
        { x: 1, z: -70, w: 13, y: -0.6 },
      ],
      amTeeAt: 0.16,
      terrain: { roughness: 0.6 },
      vegetation: {
        density: 5, mix: PARK, margin: 7,
        singles: [
          { x: -26, z: -28, species: 'maple', scale: 0.8 },
          { x: 27, z: -50, species: 'oak', scale: 0.8 },
          { x: -19, z: -80, species: 'birch', scale: 0.9 },
          { x: -15, z: -86, species: 'birch', scale: 0.8 },
        ],
      },
      walls: [
        { kind: 'brick', path: [{ x: -4.5, z: 9 }], height: 2.6, thickness: 0.8 },
        { kind: 'brick', path: [{ x: 4.5, z: 9 }], height: 2.6, thickness: 0.8 },
        { kind: 'railing', path: [{ x: -36, z: 9 }, { x: -5.2, z: 9 }], height: RAIL_M },
        { kind: 'railing', path: [{ x: 5.2, z: 9 }, { x: 36, z: 9 }], height: RAIL_M },
      ],
      paving: [{ path: [{ x: 0, z: 40 }, { x: 0, z: 6 }, { x: -14, z: -6 }, { x: -24, z: -40 }, { x: -26, z: -100 }], width: 3 }],
      tip: 'Straight across the lawn from the gate. Nothing out here but grass.',
    },

    /* 2. A soft bend right round three oaks, to a green backed by a low curved wall. */
    {
      number: 2, name: 'Bandstand', par: 3, seed: 5102,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 2, z: -49, w: 14 },
        { x: 18, z: -91, w: 13 },
      ],
      amTeeAt: 0.17,
      terrain: { roughness: 0.6 },
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [
          { x: 21, z: -40, species: 'oak', scale: 0.75 },
          { x: 27, z: -47, species: 'oak', scale: 0.8 },
          { x: 20, z: -53, species: 'oak', scale: 0.7 },
        ],
      },
      walls: [
        // Heading 0.36 is the line into the green; the wall wraps the back of it at 11 m.
        { kind: 'brick', path: arc(18, -91, 11, 0.36 - 0.95, 0.36 + 0.95, 8), height: 1.0 },
      ],
      paving: [
        { path: ring(-25, -52, 2, 16), width: 4.5 },
        { path: [{ x: -25, z: -48 }, { x: -25, z: 10 }], width: 2.5 },
      ],
      tip: 'A soft turn right round the oaks. The low wall behind the green stops the long ones.',
    },

    /* 3. Dead straight down an avenue of maples, with a lamp-lit walk on the left. */
    {
      number: 3, name: 'Long Walk', par: 4, seed: 5103,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 0, z: -90, w: 13, y: -0.5 },
        { x: 0, z: -180, w: 12, y: -1 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.5 },
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [-16, -31, -46, -61, -76, -91, -106, -121, -136, -151, -166].flatMap((z) => [
          { x: -8, z, species: 'maple' as SpeciesId, scale: 0.5 },
          { x: 8, z, species: 'maple' as SpeciesId, scale: 0.5 },
        ]),
      },
      walls: lamps([[-16, -10], [-16, -40], [-16, -70], [-16, -100], [-16, -130], [-16, -160], [-16, -190]]),
      paving: [{ path: [{ x: -14, z: 12 }, { x: -14, z: -198 }], width: 3 }],
      tip: 'Straight down the avenue. Keep it between the maples and let it run.',
    },

    /* 4. Over the corner of the millrace, or round it on the lawn to the left. */
    {
      number: 4, name: 'Millrace', par: 3, seed: 5104,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 1, z: -48, w: 14 },
        { x: -1, z: -96, w: 13 },
      ],
      amTeeAt: 0.15,
      terrain: { roughness: 0.4 },
      water: [{
        kind: 'creek', width: 5.5, depth: 0.9,
        path: [{ x: 110, z: -28 }, { x: 40, z: -29 }, { x: -4, z: -30 }, { x: 20, z: -62 }, { x: 45, z: -100 }, { x: 80, z: -150 }],
      }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        clearings: [{ x: -18, z: -30, radius: 12 }],
        singles: [{ x: -28, z: -70, species: 'oak', scale: 0.8 }],
      },
      paving: [{ path: [{ x: -42, z: -46 }, { x: -24, z: -40 }, { x: -10, z: -38 }], width: 2.5 }],
      tip: 'Over the corner of the millrace, or walk the lawn round to the left of it.',
    },

    /* 5. A row of knee-high oven bases across the fairway. Any throw in the air clears them. */
    {
      number: 5, name: 'Coke Ovens', par: 3, seed: 5105,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 0, z: -45, w: 14 },
        { x: 0, z: -90, w: 13 },
      ],
      amTeeAt: 0.16,
      terrain: { roughness: 0.5 },
      vegetation: { density: 6, mix: PARK, margin: 7 },
      walls: [
        { kind: 'brick', path: [{ x: -22.5, z: -52 }, { x: -17.5, z: -52 }], height: 1, thickness: 1.2 },
        { kind: 'brick', path: [{ x: -13.5, z: -52 }, { x: -9.5, z: -52 }], height: 1, thickness: 1.2 },
        { kind: 'brick', path: [{ x: -5, z: -52 }, { x: 1, z: -52 }], height: 1, thickness: 1.2 },
        { kind: 'brick', path: [{ x: 4.5, z: -52 }, { x: 9.5, z: -52 }], height: 1, thickness: 1.2 },
        { kind: 'brick', path: [{ x: 13.5, z: -52 }, { x: 17.5, z: -52 }], height: 1, thickness: 1.2 },
      ],
      tip: 'The old oven bases are knee high. Put any air under the disc and they are gone.',
    },

    /* 6. Down the promenade and left, lamps on the inside of the bend, the street far right. */
    {
      number: 6, name: 'Lamplighter', par: 4, seed: 5106,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: 0, z: -100, w: 15 },
        { x: -24, z: -143, w: 14 },
        { x: -54, z: -162, w: 13 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.6 },
      vegetation: {
        density: 7, mix: PARK, margin: 7,
        groves: [{ x: -50, z: -86, radius: 12, density: 30 }],
      },
      walls: [
        ...lamps([[-14.5, -20], [-14.5, -52], [-14.5, -84], [-25, -110], [-40, -126], [-58, -137]]),
        { kind: 'railing', path: [{ x: 38, z: 10 }, { x: 38, z: -210 }], height: RAIL_M },
      ],
      paving: [{ path: [{ x: -17, z: 8 }, { x: -17, z: -88 }, { x: -31, z: -114 }, { x: -52, z: -134 }, { x: -85, z: -146 }], width: 4 }],
      ob: [{ kind: 'ob', label: 'Street', polygon: [{ x: 39, z: 80 }, { x: 140, z: 80 }, { x: 140, z: -280 }, { x: 39, z: -280 }] }],
      tip: 'Out past the lamps, then left down the promenade. The street is a long way right.',
    },

    /* 7. Gently downhill to a big green, one oak short and right. */
    {
      number: 7, name: 'The Lawn', par: 3, seed: 5107,
      path: [
        { x: 0, z: 0, w: 15 },
        { x: 0, z: -48, w: 17, y: -1.5 },
        { x: 2, z: -95, w: 15, y: -3 },
      ],
      amTeeAt: 0.17,
      greenRadius: 12,
      terrain: { roughness: 0.6 },
      vegetation: {
        density: 5, mix: PARK, margin: 8,
        groves: [{ x: -42, z: -50, radius: 10, density: 30 }],
        singles: [{ x: 11, z: -66, species: 'oak', scale: 0.8 }],
      },
      tip: 'Downhill to a big green. Mind the oak short and right.',
    },

    /* 8. The green on a broad point in the boating pond: water left and long. */
    {
      number: 8, name: 'Boating Pond', par: 3, seed: 5108,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 3, z: -48, w: 14 },
        { x: 8, z: -94, w: 13 },
      ],
      amTeeAt: 0.16,
      greenRadius: 12,
      terrain: { roughness: 0.4 },
      water: [{
        kind: 'pond', depth: 0.7,
        polygon: [
          { x: -12, z: -41 }, { x: -6, z: -57 }, { x: -4, z: -73 }, { x: -6, z: -89 }, { x: -4, z: -103 }, { x: 4, z: -109 },
          { x: 16, z: -110 }, { x: 28, z: -107 }, { x: 40, z: -113 }, { x: 44, z: -131 }, { x: 30, z: -155 }, { x: -10, z: -163 },
          { x: -50, z: -147 }, { x: -62, z: -101 }, { x: -52, z: -59 }, { x: -32, z: -41 },
        ],
      }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [{ x: 30, z: -30, species: 'oak', scale: 0.8 }, { x: 34, z: -88, species: 'maple', scale: 0.7 }],
      },
      paving: [{ path: [{ x: 22, z: 12 }, { x: 24, z: -62 }, { x: 31, z: -96 }, { x: 52, z: -115 }], width: 3 }],
      tip: 'The pond runs down the left and round behind the green. Miss right and you stay dry.',
    },

    /* 9. Gently uphill and bending right to the foot of the old works chimney. */
    {
      number: 9, name: 'Chimney', par: 4, seed: 5109,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: -2, z: -90, w: 15, y: 2 },
        { x: 14, z: -150, w: 14, y: 4 },
        { x: 36, z: -178, w: 13, y: 5 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.6 },
      vegetation: {
        density: 7, mix: PARK, margin: 7,
        groves: [{ x: 34, z: -100, radius: 10, density: 30 }, { x: -36, z: -150, radius: 12, density: 30 }],
      },
      walls: [
        // The stack, 3 m square, behind and right of the green.
        { kind: 'brick', path: [{ x: 45, z: -180 }], height: 18, thickness: 3 },
        // The footings of the works around it.
        { kind: 'brick', path: [{ x: 50, z: -168 }, { x: 60, z: -175 }, { x: 56, z: -190 }], height: 0.8, thickness: 0.6 },
      ],
      tip: 'Uphill and bending right. Aim at the chimney and take a little more disc.',
    },

    /* 10. Signature: a roofless engine house. Through its gateway, or round the right end. */
    {
      number: 10, name: 'Engine House', par: 3, seed: 5110,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: 0, z: -34, w: 15 },
        { x: 0, z: -68, w: 13 },
      ],
      amTeeAt: 0.15,
      terrain: { roughness: 0.4 },
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [{ x: 30, z: -20, species: 'oak', scale: 0.8 }, { x: -30, z: -60, species: 'maple', scale: 0.8 }],
      },
      walls: [
        // Front wall (24 m, an 8 m gateway on the line), then the left side and the back, with windows.
        {
          kind: 'brick', path: [{ x: 12, z: -30 }, { x: -12, z: -30 }, { x: -12, z: -78 }, { x: 10, z: -78 }], height: 4,
          openings: [
            { from: 8, to: 16 },
            { from: 33, to: 35, sill: 1.2, head: 3 }, { from: 45, to: 47, sill: 1.2, head: 3 }, { from: 57, to: 59, sill: 1.2, head: 3 },
            { from: 77, to: 79, sill: 1.2, head: 3 }, { from: 85, to: 87, sill: 1.2, head: 3 },
          ],
        },
        // A stub of the right-hand wall, where the rest fell long ago.
        { kind: 'brick', path: [{ x: 10, z: -78 }, { x: 10, z: -71 }], height: 2.2 },
      ],
      tip: 'Through the gateway, or round the right end of the wall. Either way is fine.',
    },

    /* 11. Uphill onto a grassed slag heap. */
    {
      number: 11, name: 'Slag Heap', par: 3, seed: 5111,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: -2, z: -46, w: 14, y: 2 },
        { x: -4, z: -92, w: 13, y: 4.5 },
      ],
      amTeeAt: 0.17,
      terrain: { roughness: 0.6, features: [{ kind: 'mound', x: -4, z: -92, radius: 42, height: 1.5 }] },
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [{ x: -24, z: -100, species: 'birch', scale: 0.8 }, { x: 18, z: -108, species: 'birch', scale: 0.8 }, { x: 22, z: -102, species: 'birch', scale: 0.7 }],
      },
      tip: 'Up onto the heap. Short rolls back down the slope, so be up.',
    },

    /* 12. The millrace down the whole left side, the lawn leaning toward it, the street far right. */
    {
      number: 12, name: 'The Cut', par: 4, seed: 5112,
      path: [
        { x: 0, z: 0, w: 14, bank: 0.02 },
        { x: -3, z: -64, w: 14, bank: 0.02 },
        { x: -6, z: -128, w: 14, bank: 0.02 },
        { x: -8, z: -188, w: 13 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.5 },
      water: [{
        kind: 'creek', width: 5.5, depth: 0.9,
        path: [{ x: -26, z: 70 }, { x: -29, z: 0 }, { x: -32, z: -60 }, { x: -35, z: -128 }, { x: -36, z: -188 }, { x: -38, z: -262 }],
      }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        groves: [{ x: 34, z: -118, radius: 10, density: 25 }],
      },
      walls: [{ kind: 'railing', path: [{ x: 38, z: 10 }, { x: 38, z: -228 }], height: RAIL_M }],
      paving: [{ path: [{ x: -20, z: 40 }, { x: -22, z: -64 }, { x: -25, z: -128 }, { x: -27, z: -188 }, { x: -29, z: -240 }], width: 2.5 }],
      ob: [{ kind: 'ob', label: 'Street', polygon: [{ x: 39, z: 80 }, { x: 140, z: 80 }, { x: 140, z: -320 }, { x: 39, z: -320 }] }],
      tip: 'The millrace runs the whole left side, and the lawn leans toward it. Favor the right and let the slope bring it back.',
    },

    /* 13. A tall clipped hedge across the line, with a gap in the middle. */
    {
      number: 13, name: 'Rose Garden', par: 3, seed: 5113,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 0, z: -44, w: 14 },
        { x: 2, z: -88, w: 13 },
      ],
      amTeeAt: 0.15,
      terrain: { roughness: 0.4 },
      vegetation: {
        density: 5, mix: PARK, margin: 7,
        singles: [
          ...hedge(-24, -6.6, -32, 2.6, 1.3),
          ...hedge(6.6, 24, -32, 2.6, 1.3),
          // Rose beds either side of the green.
          { x: -14, z: -80, species: 'shrub', scale: 0.6 }, { x: -15, z: -92, species: 'shrub', scale: 0.6 },
          { x: 18, z: -80, species: 'shrub', scale: 0.6 }, { x: 19, z: -93, species: 'shrub', scale: 0.6 },
        ],
      },
      paving: [
        { path: [{ x: -34, z: -28.5 }, { x: 34, z: -28.5 }], width: 2.5 },
        { path: [{ x: 0, z: -28.5 }, { x: 0, z: -37 }], width: 2.5 },
      ],
      tip: 'Through the gap in the hedge, or float it over. It is only shoulder high.',
    },

    /* 14. A dogleg right round the old tram shed. Over the corner, or round it. */
    {
      number: 14, name: 'Tramway', par: 4, seed: 5114,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: 0, z: -92, w: 16 },
        { x: 30, z: -126, w: 15 },
        { x: 62, z: -144, w: 13 },
      ],
      amTeeAt: 0.2,
      terrain: { roughness: 0.5 },
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        // The line over the shed lands on open lawn.
        clearings: [{ x: 30, z: -46, radius: 10 }, { x: 32, z: -72, radius: 22 }, { x: 44, z: -104, radius: 18 }, { x: 54, z: -120, radius: 12 }],
      },
      walls: [
        // The shed's west and north walls face the fairway; the north one has two tram doors.
        { kind: 'brick', path: [{ x: 19, z: -54 }, { x: 19, z: -100 }, { x: 47, z: -100 }], height: 3, openings: [{ from: 52, to: 56, head: 2.6 }, { from: 62, to: 66, head: 2.6 }] },
        { kind: 'brick', path: [{ x: 19, z: -54 }, { x: 47, z: -54 }, { x: 47, z: -100 }], height: 3 },
      ],
      paving: [{ path: [{ x: 33, z: -106 }, { x: 95, z: -106 }], width: 3 }],
      tip: 'Over the tram shed if you can carry it, round the left if not. Plenty of room past it.',
    },

    /* 15. Downhill to a green in front of the fountain. */
    {
      number: 15, name: 'Fountain', par: 3, seed: 5115,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: 0, z: -46, w: 14, y: -2.5 },
        { x: 0, z: -92, w: 13, y: -4 },
      ],
      amTeeAt: 0.16,
      terrain: { roughness: 0.4 },
      water: [{ kind: 'pond', depth: 0.4, polygon: ring(0, -108, 2.5, 14).slice(0, 14) }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        singles: [
          { x: -16, z: -114, species: 'maple', scale: 0.7 }, { x: 16, z: -114, species: 'maple', scale: 0.7 },
        ],
      },
      walls: [{ kind: 'brick', path: ring(0, -108, 2.8, 14), height: 0.5, thickness: 0.3 }],
      paving: [
        { path: ring(0, -108, 4.3, 20), width: 2.4 },
        { path: [{ x: -5.5, z: -108 }, { x: -40, z: -108 }], width: 2.5 },
        { path: [{ x: 5.5, z: -108 }, { x: 40, z: -108 }], width: 2.5 },
      ],
      tip: 'Downhill to the fountain. Throw it soft, because long is wet.',
    },

    /* 16. The longest par 3, with the high works wall down the right side. It stops short of the green, so a long miss has a way back. */
    {
      number: 16, name: 'Works Wall', par: 3, seed: 5116,
      path: [
        { x: 0, z: 0, w: 14 },
        { x: -1, z: -50, w: 15 },
        { x: 0, z: -100, w: 14 },
      ],
      amTeeAt: 0.17,
      terrain: { roughness: 0.4 },
      vegetation: {
        density: 5, mix: PARK, margin: 8,
        groves: [{ x: -40, z: -40, radius: 10, density: 25 }],
      },
      walls: [{
        kind: 'brick', path: [{ x: 16, z: -6 }, { x: 16, z: -88 }], height: 3.5,
        openings: [{ from: 20, to: 22.5, sill: 1, head: 2.6 }, { from: 48, to: 50.5, sill: 1, head: 2.6 }, { from: 76, to: 78.5, sill: 1, head: 2.6 }],
      }],
      tip: 'The works wall runs down the right side. Keep it left and the wall never comes into it.',
    },

    /* 17. A bend left round a stand of birches; the millrace only for a shank. */
    {
      number: 17, name: 'Canal Turn', par: 3, seed: 5117,
      path: [
        { x: 0, z: 0, w: 13 },
        { x: -2, z: -50, w: 14 },
        { x: -23, z: -92, w: 13 },
      ],
      amTeeAt: 0.16,
      terrain: { roughness: 0.4 },
      water: [{
        kind: 'creek', width: 5.5, depth: 0.9,
        path: [{ x: -130, z: -18 }, { x: -60, z: -16 }, { x: -32, z: -12 }, { x: -28, z: 20 }, { x: -27, z: 70 }],
      }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        groves: [{ x: -25, z: -49, radius: 6, density: 60, mix: BIRCH }],
        singles: [
          { x: -20, z: -42, species: 'birch', scale: 0.9 }, { x: -24, z: -48, species: 'birch', scale: 0.9 },
          { x: -19, z: -53, species: 'birch', scale: 0.8 }, { x: -26, z: -56, species: 'birch', scale: 0.9 },
        ],
      },
      tip: 'Bend it left round the birches. The millrace is only there for a shank.',
    },

    /* 18. The finish: a broad boulevard, the millrace at 190 m, and the foundry behind the green. */
    {
      number: 18, name: 'Foundry Row', par: 5, seed: 5118,
      path: [
        { x: 0, z: 0, w: 16 },
        { x: 6, z: -72, w: 17 },
        { x: -8, z: -144, w: 16 },
        { x: 0, z: -205, w: 15 },
        { x: 4, z: -270, w: 14 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.5 },
      water: [{
        kind: 'creek', width: 5, depth: 0.9,
        path: [{ x: -130, z: -186 }, { x: -40, z: -188 }, { x: 0, z: -190 }, { x: 40, z: -189 }, { x: 130, z: -192 }],
      }],
      vegetation: {
        density: 6, mix: PARK, margin: 7,
        groves: [{ x: 40, z: -112, radius: 10, density: 25 }],
      },
      walls: [
        // The foundry's front, square to the last leg, 9 m behind the basket, with three windows.
        {
          kind: 'brick', path: [{ x: -23.3, z: -280.8 }, { x: 32.5, z: -277.2 }], height: 5, thickness: 0.6,
          openings: [{ from: 14, to: 18, sill: 1.5, head: 3.8 }, { from: 26, to: 30, sill: 1.5, head: 3.8 }, { from: 38, to: 42, sill: 1.5, head: 3.8 }],
        },
        ...lamps([[-14, -10], [-13, -45], [-14, -80], [-22, -112], [-27, -140], [-24, -170], [-19, -215], [-18, -248]]),
      ],
      paving: [
        { path: [{ x: -17, z: 12 }, { x: -16, z: -70 }, { x: -30, z: -140 }, { x: -25, z: -182 }], width: 3 },
        { path: [{ x: -23, z: -196 }, { x: -21, z: -245 }, { x: -30, z: -276 }], width: 3 },
      ],
      tip: 'Two good ones to the millrace, then over it to the foundry. Lay up short if the carry worries you.',
    },
  ],
};
