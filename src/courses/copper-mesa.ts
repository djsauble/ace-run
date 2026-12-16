import type { CourseDef, ObDef, SpeciesId, TerrainFeature, Vec2 } from '../core/types';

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
 * A sandstone escarpment: sunken plateaus on one centre, each [radius, drop, edge], from the rim
 * down. A cliff band's edge is wider than its drop, since a tall plateau's wobbling rim makes spikes
 * in the ground unless its edge widens with it; talus is a low band with a wide edge. Edges past
 * about 7 m stretch a rim's wobble, so the big bands do not wobble in step and the ledges between
 * them come and go.
 */
function escarpment(cx: number, cz: number, bands: [number, number, number][]): TerrainFeature[] {
  return bands.map(([radius, drop, edge]) => ({ kind: 'plateau', x: cx, z: cz, radius, height: -drop, edge }));
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Juniper and pinyon with sage. No scattered snags: at full height they read as bare poles here. */
const MIX: Partial<Record<SpeciesId, number>> = { juniper: 0.52, pinyon: 0.32, sage: 0.16 };
/** Groves by the greens: trees only, so a disc that ends up inside one is not jailed in sage. */
const GROVE: Partial<Record<SpeciesId, number>> = { juniper: 0.6, pinyon: 0.4 };

const arroyo = wash({ x: -80, z: -98 }, { x: 80, z: -112 }, 'hazard', 'Arroyo', { floor: 9, width: 18, depth: 2 });
const keyWash = wash({ x: -40, z: -118 }, { x: 46, z: -114 }, 'ob', 'Keyhole wash', { floor: 8, width: 10, depth: 2, phase: 0.9 });
const longWash = wash({ x: -42, z: 60 }, { x: -10, z: -440 }, 'ob', 'Long Wash', { floor: 9, width: 20, depth: 3, phase: 0.6 });
const flatWash = wash({ x: -70, z: -212 }, { x: 60, z: -234 }, 'hazard', 'Hardpan wash', { floor: 8, width: 14, depth: 2, phase: 1.7 });
const rimWash = wash({ x: -84.3, z: -177.3 }, { x: 55.7, z: -109.3 }, 'ob', 'Rim wash', { floor: 8, width: 12, depth: 2.5, phase: 2.1 });
const sideWash = wash({ x: -90, z: -194 }, { x: 170, z: -244 }, 'hazard', 'Side wash', { floor: 8, width: 26, depth: 2, phase: 1.3 });
const lastWash = wash({ x: 42.1, z: -295.2 }, { x: 153.1, z: -179.2 }, 'ob', 'Sundown wash', { floor: 9, width: 12, depth: 2.5, phase: 0.2 });
const topWash = wash({ x: -44, z: -108 }, { x: 40, z: -106 }, 'ob', 'Chimney wash', { floor: 8, width: 12, depth: 2, phase: 2.6 });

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
      path: [{ x: 0, z: 0, w: 11 }, { x: 2, z: -64, w: 12, y: -1.5 }, { x: 15, z: -117, w: 11, y: -3 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8, features: [{ kind: 'mound', x: 15, z: -117, radius: 14, height: 1.2 }] },
      vegetation: { density: 3, mix: MIX },
      rocks: [{ x: -18, z: -98, radius: 2 }],
      greenRadius: 10,
      exposure: 0.75,
      tip: 'Hardpan out front. Land it short and let it skip home.',
    },
    {
      number: 2, name: 'Red Knuckle', par: 4, seed: 302,
      path: [{ x: 0, z: 0, w: 12 }, { x: 0, z: -118, w: 14, y: 2 }, { x: -42, z: -176, w: 10, y: 5 }, { x: -90, z: -203, w: 9, y: 6 }],
      amTeeAt: 0.17,
      terrain: {
        features: [
          { kind: 'mound', x: -32, z: -130, radius: 16, height: 5 },
          { kind: 'plateau', x: -90, z: -203, radius: 11, height: 2, edge: 7 },
        ],
      },
      vegetation: { density: 3, mix: MIX, groves: [{ x: -108, z: -213, radius: 11, density: 16, mix: GROVE }] },
      rocks: [
        { x: -25, z: -124, radius: 3.2 }, { x: -34, z: -138, radius: 2.6 }, { x: -18, z: -108, radius: 1.6 },
        { x: -102, z: -195, radius: 2.2 }, { x: -84, z: -216, radius: 2 },
      ],
      exposure: 0.85,
      tip: 'Turn it left around the knuckle. Cut it close and the red rock kicks it back.',
    },
    {
      number: 3, name: 'Arroyo', par: 3, seed: 303,
      path: [{ x: 0, z: 0, w: 11 }, { x: -2, z: -72, w: 12 }, { x: -14, z: -134, w: 10, y: -1 }],
      amTeeAt: 0.2,
      terrain: { features: [arroyo.feature, { kind: 'plateau', x: -14, z: -134, radius: 9, height: 2, edge: 8 }] },
      vegetation: { density: 3, mix: MIX },
      sand: arroyo.sand,
      ob: [arroyo.ob],
      rocks: [{ x: 20, z: -122, radius: 2.4 }],
      exposure: 0.85,
      tip: 'The arroyo is a hazard and the green sits up. Carry it, or lay up short and pitch on.',
    },
    {
      number: 4, name: 'Keyhole', par: 3, seed: 304,
      path: [{ x: 0, z: 0, w: 8 }, { x: 1, z: -52, w: 6 }, { x: 3, z: -100, w: 8 }],
      amTeeAt: 0.2,
      terrain: {
        features: [
          { kind: 'mound', x: -13, z: -56, radius: 7, height: 3 },
          { kind: 'mound', x: 15, z: -59, radius: 7, height: 3 },
          { kind: 'plateau', x: 3, z: -100, radius: 10, height: 1.4, edge: 8 },
          keyWash.feature,
        ],
      },
      vegetation: {
        density: 4,
        mix: MIX,
        singles: [{ x: -5.5, z: -64, species: 'pinyon', scale: 1 }, { x: 8.5, z: -66, species: 'pinyon', scale: 1 }],
      },
      sand: keyWash.sand,
      ob: [keyWash.ob],
      rocks: [{ x: -10, z: -55, radius: 2.6 }, { x: 12, z: -58, radius: 2.8 }],
      greenRadius: 8,
      exposure: 0.75,
      tip: 'Two pinyons, one gap, and a wash behind the pin. Pick the line and throw it flat.',
    },
    {
      number: 5, name: 'Switchback', par: 4, seed: 305,
      path: [{ x: 0, z: 0, w: 11 }, { x: -4, z: -92, w: 12, y: 5 }, { x: 22, z: -162, w: 10, y: 11 }, { x: 62, z: -210, w: 9 }],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'plateau', x: 62, z: -210, radius: 13, height: 1.6, edge: 7 }] },
      vegetation: { density: 4, mix: MIX, groves: [{ x: 44, z: -148, radius: 14, density: 18 }], clearings: [{ x: 80, z: -205, radius: 10 }] },
      rocks: [{ x: 40, z: -152, radius: 3 }, { x: -22, z: -70, radius: 2.2 }],
      exposure: 0.9,
      tip: 'Uphill all the way and right at the top. Take one more disc than you think.',
    },
    {
      number: 6, name: 'Long Wash', par: 5, seed: 306,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 12, z: -100, w: 15, y: -2, bank: 0.01 },
        { x: -3, z: -200, w: 12, y: -3, bank: 0.04 },
        { x: 14, z: -284, w: 12, y: -5, bank: 0.02 },
        { x: 10, z: -364, w: 10, y: -6 },
      ],
      amTeeAt: 0.17,
      terrain: { features: [longWash.feature, { kind: 'mound', x: 10, z: -364, radius: 16, height: 2 }] },
      vegetation: { density: 3, mix: MIX },
      sand: longWash.sand,
      ob: [longWash.ob],
      rocks: [{ x: 32, z: -150, radius: 2.6 }],
      exposure: 0.9,
      tip: 'The wash runs the whole left side and it is out. It closes in past the first bend. Favor the right and take three.',
    },
    {
      number: 7, name: 'Lookout', par: 3, seed: 307,
      // The fairway pinches to a trail where it crosses the escarpment; nobody should land there.
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 0, z: -30, w: 10 },
        { x: 0, z: -37, w: 1.6 },
        { x: -1, z: -64, w: 1.6 },
        { x: -5, z: -76, w: 12 },
        { x: -44.6, z: -125.2, w: 11 },
      ],
      amTeeAt: 0.17,
      // The rim drops 24 m between 34 and 68 m out: a lip, two cliff bands, and talus. The ledges
      // between them stay narrow.
      terrain: { features: [...escarpment(-30, -290, [[254.5, 2.5, 3.5], [248, 5.5, 6], [238.5, 11, 12], [228.4, 5, 12]]), { kind: 'plateau', x: -44.6, z: -125.2, radius: 9, height: 2.4, edge: 8 }] },
      vegetation: { density: 3, mix: MIX, clearings: [{ x: -1, z: -50, radius: 18 }], groves: [{ x: -62, z: -124, radius: 9, density: 22, mix: GROVE }] },
      rocks: [{ x: -28, z: -90, radius: 2.8 }, { x: 16, z: -48, radius: 2 }],
      greenRadius: 10,
      exposure: 0.9,
      tip: 'Twenty-four meters off the rim to a green on a little butte. Hyzer it down and let it float.',
    },
    {
      number: 8, name: 'Cottonwood Seep', par: 4, seed: 308,
      path: [{ x: 0, z: 0, w: 12 }, { x: 5, z: -114, w: 16, y: -3 }, { x: -32, z: -166, w: 10, y: -4 }, { x: -88, z: -190, w: 9, y: -4 }],
      // The am tee sits back on the knoll: from further down, a pinyon hides the seep.
      amTeeAt: 0.14,
      terrain: {
        roughness: 0.8,
        features: [
          { kind: 'plateau', x: -88, z: -190, radius: 9, height: 2, edge: 7 },
          // The tees stand on a knoll and a swale runs down to the seep, so the water shows from both.
          { kind: 'mound', x: 0, z: 6, radius: 75, height: 10 },
          { kind: 'ridge', x1: -24, z1: -52, x2: -36, z2: -98, width: 32, height: -5 },
        ],
      },
      vegetation: {
        density: 4,
        mix: MIX,
        singles: [{ x: -52, z: -98, species: 'cottonwood', scale: 0.9 }, { x: -34, z: -90, species: 'cottonwood', scale: 0.8 }],
        groves: [{ x: -102, z: -200, radius: 10, density: 22, mix: GROVE }],
      },
      water: [{
        kind: 'pond',
        polygon: [{ x: -46, z: -104 }, { x: -28, z: -101 }, { x: -21, z: -112 }, { x: -25, z: -126 }, { x: -38, z: -131 }, { x: -49, z: -119 }],
        depth: 0.7,
      }, {
        kind: 'pond',
        polygon: [{ x: -78, z: -172 }, { x: -72, z: -169 }, { x: -66, z: -172 }, { x: -65, z: -179 }, { x: -70, z: -183 }, { x: -77, z: -181 }],
        depth: 0.6,
      }],
      exposure: 0.6,
      tip: 'Cut the corner over the seep if you trust it. The long way round is dry, but more water guards the green.',
    },
    {
      number: 9, name: 'Ladder', par: 3, seed: 309,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 0, z: -42, w: 9 },
        { x: -3, z: -80, w: 9 },
        { x: -6, z: -124, w: 10 },
      ],
      amTeeAt: 0.18,
      terrain: {
        // Three rock benches: huge plateaus whose rims cross the hole as nearly straight ledges.
        features: [
          { kind: 'plateau', x: 0, z: -300, radius: 255, height: 3, edge: 3 },
          { kind: 'plateau', x: -8, z: -340, radius: 248, height: 3.5, edge: 3 },
          { kind: 'plateau', x: -6, z: -360, radius: 258, height: 2, edge: 3 },
        ],
      },
      vegetation: { density: 3, mix: MIX },
      rocks: [{ x: 16, z: -60, radius: 2.2 }],
      exposure: 0.85,
      tip: 'Three ledges up to the pin. Land on top, or it rolls back to you.',
    },
    {
      number: 10, name: 'Hardpan', par: 4, seed: 310,
      path: [{ x: 0, z: 0, w: 13 }, { x: 0, z: -132, w: 14, y: -1 }, { x: -10, z: -249, w: 12, y: -2 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.7, features: [flatWash.feature, { kind: 'plateau', x: -10, z: -249, radius: 9, height: 1.8, edge: 8 }] },
      vegetation: { density: 2, mix: MIX, singles: [{ x: -11, z: -185, species: 'juniper', scale: 1.1 }] },
      sand: flatWash.sand,
      ob: [flatWash.ob],
      rocks: [{ x: 5, z: -140, radius: 1.6 }],
      greenRadius: 8,
      exposure: 0.9,
      tip: 'Flat, wide, and fast off the tee. A dry wash cuts across short of the pin, so carry it or lay up.',
    },
    {
      number: 11, name: 'Tabletop', par: 3, seed: 311,
      path: [{ x: 0, z: 0, w: 10 }, { x: 2, z: -62, w: 10 }, { x: 20, z: -121, w: 16 }],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'plateau', x: 20, z: -121, radius: 20, height: 3.5, edge: 9 }] },
      vegetation: { density: 3, mix: MIX },
      ob: [tableRing(20, -121, 26, 58, 65)],
      greenRadius: 10,
      dropZone: { x: 12, z: -89 },
      exposure: 0.9,
      tip: 'Hit the table. Short is safe. Long and wide are gone.',
    },
    {
      number: 12, name: 'Juniper Gate', par: 4, seed: 312,
      path: [{ x: 0, z: 0, w: 9 }, { x: 0, z: -104, w: 9, y: -2 }, { x: 40, z: -156, w: 7, y: -3 }, { x: 95, z: -180, w: 9, y: -3 }],
      amTeeAt: 0.18,
      terrain: { features: [{ kind: 'plateau', x: 95, z: -180, radius: 9, height: 1.5, edge: 6 }] },
      vegetation: {
        density: 8,
        margin: 1,
        mix: { juniper: 0.6, pinyon: 0.4 },
        groves: [{ x: 32, z: -100, radius: 24, density: 22 }, { x: -26, z: -156, radius: 26, density: 18 }, { x: 111, z: -188, radius: 12, density: 16, mix: GROVE }],
      },
      exposure: 0.65,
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
      // The rim drops 33 m between 30 and 79 m out: a caprock lip, two cliff bands with a ledge
      // between them, a low step, and talus.
      terrain: { features: [...escarpment(-60, -300, [[269, 2, 3.5], [258, 9, 9.8], [243.8, 14, 15.2], [237.4, 4, 4.4], [233.2, 4, 10]]), rimWash.feature] },
      vegetation: { density: 3, mix: MIX, clearings: [{ x: -5, z: -56, radius: 22 }] },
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
        { x: 4, z: -112, w: 13, y: -3 },
        { x: 54, z: -184, w: 11, y: -5 },
        { x: 66, z: -270, w: 12, y: -8 },
        { x: 30, z: -345, w: 10, y: -10 },
      ],
      amTeeAt: 0.16,
      terrain: { features: [sideWash.feature] },
      vegetation: { density: 4, mix: MIX, singles: [{ x: 22, z: -104, species: 'snag', scale: 0.8 }] },
      sand: sideWash.sand,
      ob: [sideWash.ob],
      rocks: [{ x: 92, z: -204, radius: 2.6 }],
      mandos: [{ x: 22, z: -104, pass: 'left', reach: 40, dropZone: { x: 8, z: -128 } }],
      exposure: 0.9,
      tip: 'Left of the snag, then right, then left. Lay up short of the side wash or carry it clean.',
    },
    {
      number: 15, name: 'Dry Falls', par: 4, seed: 315,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 2, z: -90, w: 13 },
        { x: 2, z: -148, w: 12 },
        { x: -3, z: -160, w: 4 },
        { x: -12, z: -173, w: 4 },
        { x: -46, z: -216, w: 10 },
        { x: -56, z: -231, w: 9 },
      ],
      amTeeAt: 0.18,
      // The falls, 160 to 172 m out: a lip and one pour-over, with scree at the foot, down into the
      // basin that holds the green. The fairway pinches to a trail over them; nobody should land on the rock.
      terrain: { features: [...escarpment(-40, -358, [[202, 2, 3.5], [194, 7, 7.6], [193.6, 3, 7]]), { kind: 'plateau', x: -56, z: -231, radius: 9, height: 1.5, edge: 7 }] },
      vegetation: { density: 4, mix: MIX, groves: [{ x: -40, z: -245, radius: 10, density: 22, mix: GROVE }] },
      sand: [{ x: -22, z: -186, radius: 5 }],
      rocks: [{ x: 12, z: -168, radius: 2.2 }, { x: -34, z: -170, radius: 1.8 }],
      exposure: 0.85,
      tip: 'Lay up above the falls, then drop it in. The rock face kicks anything short.',
    },
    {
      number: 16, name: 'Chimney', par: 3, seed: 316,
      path: [{ x: 0, z: 0, w: 7 }, { x: 1, z: -46, w: 6, y: 4 }, { x: -2, z: -90, w: 8, y: 10 }],
      amTeeAt: 0.18,
      terrain: {
        features: [
          { kind: 'ridge', x1: -15, z1: -18, x2: -16, z2: -68, width: 14, height: 7 },
          { kind: 'ridge', x1: 16, z1: -20, x2: 15, z2: -64, width: 14, height: 7 },
          topWash.feature,
        ],
      },
      vegetation: { density: 4, mix: MIX },
      sand: topWash.sand,
      ob: [topWash.ob],
      greenRadius: 8,
      exposure: 0.6,
      tip: 'Short and steep. The walls kick it back, and a wash waits over the top.',
    },
    {
      number: 17, name: 'Stock Tank', par: 3, seed: 317,
      // The fairway follows the dry bank right of the tank; the line over the water is the shortcut.
      path: [{ x: 0, z: 0, w: 10 }, { x: 3, z: -56, w: 10 }, { x: 21, z: -92, w: 10 }, { x: -5, z: -125, w: 10, y: -2 }],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8, features: [{ kind: 'mound', x: -5, z: -125, radius: 14, height: 1.6 }] },
      vegetation: {
        density: 3,
        mix: MIX,
        singles: [{ x: -40, z: -80, species: 'cottonwood', scale: 0.9 }, { x: -39, z: -116, species: 'cottonwood', scale: 0.8 }],
      },
      water: [{
        kind: 'pond',
        polygon: [{ x: -30, z: -79 }, { x: -6, z: -75 }, { x: 3, z: -81 }, { x: 5, z: -95 }, { x: -1, z: -107 }, { x: -24, z: -110 }, { x: -34, z: -97 }],
        depth: 0.8,
      }],
      dropZone: { x: 23, z: -86 },
      exposure: 0.7,
      tip: 'Carry the tank, or play right along the dry bank and pitch in.',
    },
    {
      number: 18, name: 'Last Light', par: 4, seed: 318,
      path: [
        { x: 0, z: 0, w: 12, y: 0 },
        { x: 0, z: -62, w: 13, y: -2 },
        { x: 8, z: -118, w: 15, y: -11, bank: -0.02 },
        { x: 37, z: -164, w: 13, y: -19, bank: -0.03 },
        { x: 91, z: -217, w: 10, y: -22 },
      ],
      amTeeAt: 0.17,
      terrain: { features: [lastWash.feature, { kind: 'plateau', x: 91, z: -217, radius: 9, height: 2, edge: 7 }] },
      vegetation: { density: 3, mix: MIX, groves: [{ x: 76, z: -211, radius: 9, density: 30, mix: GROVE }] },
      sand: lastWash.sand,
      ob: [lastWash.ob],
      rocks: [{ x: -16, z: -132, radius: 2.8 }, { x: 60, z: -152, radius: 2.4 }],
      exposure: 0.9,
      tip: 'Last one off the rim, bending right. The drop adds distance. Juniper guards the left of the green, and the wash waits long and right.',
    },
  ],
};
