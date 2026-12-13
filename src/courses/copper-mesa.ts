import type { CourseDef, ObDef, TerrainFeature, Vec2 } from '../core/types';

/**
 * Copper Mesa: desert, difficulty 4. The front nine climbs from the wash basin onto the mesa and
 * drops off the rim at 7. The back nine works along the canyon, with the signature drop at 13 and
 * a last fall off the rim at 18.
 */

interface Wash {
  feature: TerrainFeature;
  sand: { x: number; z: number; radius: number }[];
  ob: ObDef;
}

/**
 * A dry wash along a straight line: a sunken channel, a sand floor, and an OB or hazard strip over
 * the floor. One ridge per wash, since overlapping ridges would double the depth at a joint.
 */
function wash(
  a: Vec2,
  b: Vec2,
  kind: 'ob' | 'hazard',
  label: string,
  opts: { floor?: number; width?: number; depth?: number; phase?: number } = {},
): Wash {
  const floor = opts.floor ?? 8;
  const width = opts.width ?? 26;
  const depth = opts.depth ?? 2;
  const phase = opts.phase ?? 0;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  const ux = dx / len;
  const uz = dz / len;
  const nx = -uz;
  const nz = ux;
  const steps = Math.max(2, Math.round(len / 9));
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = a.x + dx * t;
    const cz = a.z + dz * t;
    // Fixed wobble so the strip does not read as ruled.
    const wl = floor / 2 + 0.9 * Math.sin(i * 1.7 + phase);
    const wr = floor / 2 + 0.9 * Math.sin(i * 2.3 + phase + 1.1);
    left.push({ x: round(cx + nx * wl), z: round(cz + nz * wl) });
    right.push({ x: round(cx - nx * wr), z: round(cz - nz * wr) });
  }
  const sand: Wash['sand'] = [];
  const spacing = floor * 0.75;
  const count = Math.max(1, Math.round(len / spacing));
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    sand.push({ x: round(a.x + dx * t), z: round(a.z + dz * t), radius: floor / 2 });
  }
  return {
    feature: { kind: 'ridge', x1: a.x, z1: a.z, x2: b.x, z2: b.z, width, height: -depth },
    sand,
    ob: { kind, label, polygon: [...left, ...right.reverse()] },
  };
}

/**
 * OB below a mesa table: a ring around (cx, cz) from r0 to r1 that leaves the side facing the
 * tee open, so a short throw stays in play.
 */
function tableRing(cx: number, cz: number, r0: number, r1: number, openDeg: number): ObDef {
  const inner: Vec2[] = [];
  const outer: Vec2[] = [];
  const a0 = openDeg;
  const a1 = 360 - openDeg;
  const n = 18;
  for (let i = 0; i <= n; i++) {
    // Angle 0 points back toward the tee (+Z).
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    inner.push({ x: round(cx + Math.sin(a) * r0), z: round(cz + Math.cos(a) * r0) });
    outer.push({ x: round(cx + Math.sin(a) * r1), z: round(cz + Math.cos(a) * r1) });
  }
  return { kind: 'ob', label: 'Off the table', polygon: [...inner, ...outer.reverse()] };
}

/**
 * A stepped canyon wall: concentric sunken plateaus around (cx, cz), each a short riser and a
 * narrow bench. Steps stay low because a tall plateau's wobbling rim makes spikes in the ground.
 */
function benches(cx: number, cz: number, r0: number, steps: number, stepH: number, spacing: number, edge: number): TerrainFeature[] {
  const out: TerrainFeature[] = [];
  for (let k = 0; k < steps; k++) out.push({ kind: 'plateau', x: cx, z: cz, radius: r0 - k * spacing, height: -stepH, edge });
  return out;
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}

const arroyo = wash({ x: -80, z: -97 }, { x: 80, z: -90 }, 'hazard', 'Arroyo', { floor: 9, width: 28, depth: 2 });
const longWash = wash({ x: -42, z: 70 }, { x: -32, z: -430 }, 'ob', 'Long Wash', { floor: 9, width: 20, depth: 3, phase: 0.6 });
const rimWash = wash({ x: -83, z: -180 }, { x: 57, z: -112 }, 'ob', 'Rim wash', { floor: 8, width: 14, depth: 2.5, phase: 2.1 });
const sideWash = wash({ x: -90, z: -194 }, { x: 170, z: -244 }, 'hazard', 'Side wash', { floor: 8, width: 26, depth: 2, phase: 1.3 });
const lastWash = wash({ x: 34, z: -286 }, { x: 145, z: -170 }, 'ob', 'Sundown wash', { floor: 9, width: 14, depth: 2.5, phase: 0.2 });

export const copperMesa: CourseDef = {
  id: 'copper-mesa',
  name: 'Copper Mesa',
  location: 'Coppermouth Canyon',
  theme: 'desert',
  blurb: 'Red rock, hardpan, and dry washes. Long holes, big drops, and a wind that finds you on the rims.',
  difficulty: 4,
  seed: 3303,
  defaultWind: 'breezy',
  defaultTime: 'golden',
  signatureHole: 13,
  holes: [
    {
      number: 1, name: 'Trailhead', par: 3, seed: 301,
      path: [{ x: 0, z: 0, w: 11 }, { x: 2, z: -60, w: 12, y: -1.5 }, { x: 14, z: -106, w: 11, y: -3 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8 },
      vegetation: { density: 3 },
      rocks: [{ x: -18, z: -94, radius: 2 }],
      greenRadius: 10,
      exposure: 0.6,
      tip: 'Hardpan out front. Land it short and let it skip home.',
    },
    {
      number: 2, name: 'Red Knuckle', par: 4, seed: 302,
      path: [{ x: 0, z: 0, w: 11 }, { x: 0, z: -115, w: 12, y: 2 }, { x: -40, z: -170, w: 10, y: 5 }, { x: -75, z: -190, w: 9, y: 6 }],
      amTeeAt: 0.17,
      terrain: { features: [{ kind: 'mound', x: -30, z: -126, radius: 15, height: 4 }] },
      vegetation: { density: 3 },
      rocks: [{ x: -24, z: -120, radius: 3.2 }, { x: -32, z: -133, radius: 2.4 }, { x: -18, z: -106, radius: 1.5 }],
      exposure: 0.65,
      tip: 'Turn it left around the knuckle. Cut it close and the red rock kicks it back.',
    },
    {
      number: 3, name: 'Arroyo', par: 3, seed: 303,
      path: [{ x: 0, z: 0, w: 11 }, { x: -2, z: -70, w: 12 }, { x: -14, z: -126, w: 10, y: -1 }],
      amTeeAt: 0.2,
      terrain: { features: [arroyo.feature] },
      vegetation: { density: 3 },
      sand: arroyo.sand,
      ob: [arroyo.ob],
      rocks: [{ x: 20, z: -114, radius: 2.4 }],
      exposure: 0.6,
      tip: 'The arroyo is a hazard. Carry it, or lay up short and pitch on.',
    },
    {
      number: 4, name: 'Keyhole', par: 3, seed: 304,
      path: [{ x: 0, z: 0, w: 8 }, { x: 1, z: -50, w: 6 }, { x: 3, z: -90, w: 8 }],
      amTeeAt: 0.2,
      terrain: {
        features: [
          { kind: 'mound', x: -13, z: -53, radius: 7, height: 3 },
          { kind: 'mound', x: 14, z: -56, radius: 7, height: 3 },
          { kind: 'plateau', x: 3, z: -90, radius: 10, height: 1.2, edge: 8 },
        ],
      },
      vegetation: { density: 4 },
      rocks: [{ x: -10, z: -52, radius: 2.6 }, { x: 11, z: -55, radius: 2.8 }],
      greenRadius: 8,
      exposure: 0.55,
      tip: 'Two red rocks, one gap. Pick the line and throw it flat.',
    },
    {
      number: 5, name: 'Switchback', par: 4, seed: 305,
      path: [{ x: 0, z: 0, w: 10 }, { x: -4, z: -90, w: 11, y: 5 }, { x: 22, z: -160, w: 10, y: 11 }, { x: 58, z: -205, w: 9 }],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'plateau', x: 58, z: -205, radius: 14, height: 1, edge: 6 }] },
      vegetation: { density: 4 },
      rocks: [{ x: 42, z: -150, radius: 3 }, { x: -22, z: -70, radius: 2.2 }],
      exposure: 0.65,
      tip: 'Uphill all the way and right at the top. Take one more disc than you think.',
    },
    {
      number: 6, name: 'Long Wash', par: 5, seed: 306,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 10, z: -100, w: 13, y: -2, bank: 0.03 },
        { x: -5, z: -195, w: 12, y: -3, bank: 0.04 },
        { x: 14, z: -275, w: 12, y: -5, bank: 0.02 },
        { x: 0, z: -335, w: 10, y: -6 },
      ],
      amTeeAt: 0.17,
      terrain: { features: [longWash.feature] },
      vegetation: { density: 3 },
      sand: longWash.sand,
      ob: [longWash.ob],
      rocks: [{ x: 32, z: -150, radius: 2.6 }],
      exposure: 0.75,
      tip: 'The wash runs the whole left side and it is out. Favor the right and take three.',
    },
    {
      number: 7, name: 'Lookout', par: 3, seed: 307,
      // The fairway pinches to a trail where it crosses the benches; nobody should land there.
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 0, z: -30, w: 10 },
        { x: 0, z: -37, w: 1.6 },
        { x: -1, z: -64, w: 1.6 },
        { x: -5, z: -76, w: 12 },
        { x: -40, z: -118, w: 11 },
      ],
      amTeeAt: 0.17,
      // Eight benches step down from the rim between 34 and 68 m out.
      terrain: { features: benches(-30, -290, 254.5, 8, 3, 4.5, 3.5) },
      vegetation: { density: 3, clearings: [{ x: -1, z: -50, radius: 18 }] },
      rocks: [{ x: -26, z: -84, radius: 2.8 }, { x: 16, z: -48, radius: 2 }],
      greenRadius: 10,
      exposure: 0.85,
      tip: 'Twenty-four meters off the rim, and the green hides left. Hyzer it down and let it float.',
    },
    {
      number: 8, name: 'Cottonwood Seep', par: 4, seed: 308,
      path: [{ x: 0, z: 0, w: 11 }, { x: 2, z: -110, w: 12, y: -3 }, { x: -30, z: -160, w: 10, y: -4 }, { x: -70, z: -178, w: 9, y: -4 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8 },
      vegetation: {
        density: 4,
        singles: [{ x: -52, z: -98, species: 'cottonwood', scale: 0.9 }, { x: -34, z: -90, species: 'cottonwood', scale: 0.8 }],
      },
      water: [{
        kind: 'pond',
        polygon: [{ x: -46, z: -104 }, { x: -28, z: -101 }, { x: -21, z: -112 }, { x: -25, z: -126 }, { x: -38, z: -131 }, { x: -49, z: -119 }],
        depth: 0.7,
      }],
      exposure: 0.45,
      tip: 'Cut the corner over the seep if you trust it. The long way round is dry.',
    },
    {
      number: 9, name: 'Ladder', par: 3, seed: 309,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 0, z: -40, w: 9 },
        { x: -3, z: -76, w: 9 },
        { x: -6, z: -114, w: 10 },
      ],
      amTeeAt: 0.18,
      terrain: {
        // Two rock benches: huge plateaus whose rims cross the hole as nearly straight ledges.
        features: [
          { kind: 'plateau', x: 0, z: -300, radius: 255, height: 3, edge: 3 },
          { kind: 'plateau', x: -8, z: -340, radius: 248, height: 3.5, edge: 3 },
        ],
      },
      vegetation: { density: 3 },
      rocks: [{ x: 16, z: -60, radius: 2.2 }],
      exposure: 0.6,
      tip: 'Two ledges up to the pin. Land on top, or it rolls back to you.',
    },
    {
      number: 10, name: 'Hardpan', par: 4, seed: 310,
      path: [{ x: 0, z: 0, w: 13 }, { x: 0, z: -130, w: 14, y: -1 }, { x: -10, z: -240, w: 12, y: -2 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.7 },
      vegetation: { density: 2, singles: [{ x: -11, z: -185, species: 'juniper', scale: 1.1 }] },
      rocks: [{ x: 5, z: -138, radius: 1.6 }],
      exposure: 0.85,
      tip: 'Flat, wide, and fast. Let it rip, but mind the rock at the landing.',
    },
    {
      number: 11, name: 'Tabletop', par: 3, seed: 311,
      path: [{ x: 0, z: 0, w: 10 }, { x: 2, z: -60, w: 10 }, { x: 18, z: -113, w: 12 }],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'plateau', x: 18, z: -113, radius: 20, height: 4.5, edge: 7 }] },
      vegetation: { density: 3 },
      ob: [tableRing(18, -113, 29, 62, 65)],
      greenRadius: 10,
      dropZone: { x: 11, z: -88 },
      exposure: 0.8,
      tip: 'Hit the table. Short is safe. Long and wide are gone.',
    },
    {
      number: 12, name: 'Juniper Gate', par: 4, seed: 312,
      path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -100, w: 8, y: -2 }, { x: 38, z: -150, w: 8, y: -3 }, { x: 80, z: -168, w: 9, y: -3 }],
      amTeeAt: 0.18,
      vegetation: {
        density: 8,
        margin: 1,
        mix: { juniper: 0.55, pinyon: 0.35, snag: 0.1 },
        groves: [{ x: 30, z: -96, radius: 24, density: 22 }, { x: -26, z: -150, radius: 26, density: 18 }],
      },
      exposure: 0.5,
      tip: 'Juniper on both sides. A forehand or a turnover follows the bend.',
    },
    {
      number: 13, name: 'Copper Mesa', par: 3, seed: 313,
      path: [
        { x: 0, z: 0, w: 9 },
        { x: -2.6, z: -30, w: 9 },
        { x: -3.4, z: -38, w: 1.6 },
        { x: -7.5, z: -74, w: 1.6 },
        { x: -10.5, z: -84, w: 11 },
        { x: -30, z: -132, w: 10 },
      ],
      amTeeAt: 0.18,
      // Ten sandstone benches step down from the rim between 30 and 79 m out.
      terrain: { features: [...benches(-60, -300, 269, 10, 3.3, 4.5, 3.5), rimWash.feature] },
      vegetation: { density: 3, clearings: [{ x: -5, z: -56, radius: 22 }] },
      sand: rimWash.sand,
      ob: [rimWash.ob],
      rocks: [{ x: -42, z: -120, radius: 2.5 }, { x: 16, z: -60, radius: 3 }],
      exposure: 0.9,
      tip: 'Thirty-three meters off the rim. The wash runs long and right. Float it in from the left.',
    },
    {
      number: 14, name: 'Sidewinder', par: 5, seed: 314,
      path: [
        { x: 0, z: 0, w: 11 },
        { x: 4, z: -110, w: 12, y: -3 },
        { x: 52, z: -180, w: 11, y: -5 },
        { x: 64, z: -262, w: 12, y: -8 },
        { x: 30, z: -330, w: 10, y: -10 },
      ],
      amTeeAt: 0.16,
      terrain: { features: [sideWash.feature] },
      vegetation: { density: 4, singles: [{ x: 22, z: -104, species: 'snag', scale: 0.8 }] },
      sand: sideWash.sand,
      ob: [sideWash.ob],
      rocks: [{ x: 90, z: -200, radius: 2.6 }],
      mandos: [{ x: 22, z: -104, pass: 'left', reach: 40, dropZone: { x: 8, z: -128 } }],
      exposure: 0.7,
      tip: 'Left of the snag, then right, then left. Lay up short of the side wash or carry it clean.',
    },
    {
      number: 15, name: 'Dry Falls', par: 4, seed: 315,
      path: [
        { x: 0, z: 0, w: 11 },
        { x: 2, z: -118, w: 11 },
        { x: -6, z: -136, w: 9 },
        { x: -50, z: -195, w: 10 },
        { x: -72, z: -222, w: 9 },
      ],
      amTeeAt: 0.18,
      // The falls: four pour-over ledges down into the basin that holds the second leg.
      terrain: { features: benches(-40, -330, 202, 4, 3, 4, 3.5) },
      vegetation: { density: 4 },
      sand: [{ x: -16, z: -152, radius: 5 }],
      rocks: [{ x: 6, z: -156, radius: 2.2 }, { x: -32, z: -140, radius: 1.8 }],
      exposure: 0.6,
      tip: 'Lay up above the falls, then drop it in. The rock face kicks anything short.',
    },
    {
      number: 16, name: 'Chimney', par: 3, seed: 316,
      path: [{ x: 0, z: 0, w: 7 }, { x: 1, z: -44, w: 6, y: 4 }, { x: -2, z: -84, w: 8, y: 10 }],
      amTeeAt: 0.18,
      terrain: {
        features: [
          { kind: 'ridge', x1: -15, z1: -18, x2: -16, z2: -66, width: 14, height: 7 },
          { kind: 'ridge', x1: 16, z1: -20, x2: 15, z2: -62, width: 14, height: 7 },
        ],
      },
      vegetation: { density: 4 },
      greenRadius: 8,
      exposure: 0.4,
      tip: 'Short and steep. The walls kick it back, so throw it at the chains.',
    },
    {
      number: 17, name: 'Stock Tank', par: 3, seed: 317,
      path: [{ x: 0, z: 0, w: 10 }, { x: 0, z: -60, w: 10 }, { x: -6, z: -126, w: 10, y: -2 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8 },
      vegetation: {
        density: 3,
        singles: [{ x: -38, z: -58, species: 'cottonwood', scale: 0.9 }, { x: -36, z: -100, species: 'cottonwood', scale: 0.8 }],
      },
      water: [{
        kind: 'pond',
        polygon: [{ x: -30, z: -56 }, { x: -6, z: -51 }, { x: 4, z: -60 }, { x: 5, z: -82 }, { x: -2, z: -95 }, { x: -24, z: -93 }, { x: -34, z: -77 }],
        depth: 0.8,
      }],
      dropZone: { x: 16, z: -58 },
      exposure: 0.5,
      tip: 'Carry the tank, or play right along the dry bank and pitch in.',
    },
    {
      number: 18, name: 'Last Light', par: 4, seed: 318,
      path: [
        { x: 0, z: 0, w: 12, y: 0 },
        { x: 0, z: -60, w: 12, y: -2 },
        { x: 6, z: -110, w: 12, y: -11, bank: -0.02 },
        { x: 28, z: -155, w: 11, y: -19, bank: -0.03 },
        { x: 80, z: -205, w: 10, y: -22 },
      ],
      amTeeAt: 0.17,
      terrain: { features: [lastWash.feature] },
      vegetation: { density: 3 },
      sand: lastWash.sand,
      ob: [lastWash.ob],
      rocks: [{ x: -16, z: -128, radius: 2.8 }, { x: 52, z: -150, radius: 2.4 }],
      exposure: 0.85,
      tip: 'Last one off the rim, bending right. The drop adds distance, and the wash waits long and right.',
    },
  ],
};
