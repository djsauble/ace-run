import type { CourseDef, ObDef, SpeciesId, Vec2, WallDef } from '../core/types';

/**
 * Stag Moor: highlands, difficulty 5. The front nine climbs from the drove road over the moor to
 * the pass and drops into the corrie; the back nine works round the loch, past the stones and the
 * bothy, and comes home along the road wall. Hard in sum: long, open, and windy, with every carry
 * given a way round.
 */

/** Bent pines, a few birches, and gorse. Alder and more birch come in along the burns by themselves. */
const MIX: Partial<Record<SpeciesId, number>> = { pine: 0.55, birch: 0.2, shrub: 0.25 };
const PINES: Partial<Record<SpeciesId, number>> = { pine: 1 };

function round(v: number): number {
  return Math.round(v * 10) / 10;
}

/** A peat bog: a lumpy oval, so no two read alike on the map. */
function bog(cx: number, cz: number, rx: number, rz: number, phase: number, rot = 0): ObDef {
  const pts: Vec2[] = [];
  const n = 14;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.12 * Math.sin(a * 3 + phase) + 0.07 * Math.sin(a * 5 + phase * 2.3);
    const x = Math.cos(a) * rx * k;
    const z = Math.sin(a) * rz * k;
    pts.push({ x: round(cx + x * c - z * s), z: round(cz + x * s + z * c) });
  }
  return { kind: 'hazard', label: 'Peat bog', polygon: pts };
}

/**
 * Standing stones on a ring round (cx, cz), with a wider gap facing +Z (back toward the tee) so
 * a disc can run up onto the green.
 */
function stoneRing(cx: number, cz: number, radius: number, count: number, frontGapDeg: number): WallDef[] {
  const out: WallDef[] = [];
  const step = (360 - frontGapDeg) / (count - 1);
  for (let i = 0; i < count; i++) {
    // Angle 0 faces +Z; the first and last stones flank the front gap.
    const a = ((frontGapDeg / 2 + i * step) * Math.PI) / 180;
    out.push({
      kind: 'stone',
      path: [{ x: round(cx + Math.sin(a) * radius), z: round(cz + Math.cos(a) * radius) }],
      // 2.2 to 2.6 m: old stones were never cut to one height.
      height: round(2.2 + 0.4 * ((i * 7) % 3) / 2),
      thickness: 0.9,
    });
  }
  return out;
}

export const stagMoor: CourseDef = {
  id: 'stag-moor',
  name: 'Stag Moor',
  location: 'Glen Corrach',
  theme: 'highlands',
  blurb: 'Heather, peat, and a wind off the loch. Long holes, stone walls, and nowhere to hide. Bring every disc you own.',
  difficulty: 5,
  seed: 5505,
  defaultWind: 'windy',
  defaultTime: 'overcast',
  signatureHole: 11,
  holes: [
    /* 1. Down the old track to a gateway in the first dyke. */
    {
      number: 1, name: 'The Drove Road', par: 4, seed: 5101,
      path: [
        { x: 0, z: 0, w: 11 },
        { x: 1, z: -70, w: 12, y: -1.5 },
        { x: -1, z: -140, w: 12, y: -3 },
        { x: 0.4, z: -239.9, w: 10, y: -5.5 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 0.8,
        features: [
          { kind: 'mound', x: 0.4, z: -239.9, radius: 16, height: 1.8 },
          { kind: 'ridge', x1: -26, z1: -5, x2: -28, z2: -228.9, width: 18, height: 2.5 },
          { kind: 'ridge', x1: 26, z1: -5, x2: 27, z2: -228.9, width: 18, height: 2.2 },
        ],
      },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      walls: [{ kind: 'stone', path: [{ x: -72, z: -148 }, { x: 72, z: -152 }], height: 1.3, openings: [{ from: 62, to: 72 }] }],
      greenRadius: 9,
      exposure: 0.9,
      tip: 'Down the old track. The dyke is low, and the gate is left of centre. The green is a long way past it.',
    },
    /* 2. Down over the burn, or lay up on the shelf and pitch across. */
    {
      number: 2, name: 'Burnfoot', par: 3, seed: 5102,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: -8, z: -64, w: 13, y: -4.5 },
        { x: 0, z: -129, w: 9, y: -8 },
      ],
      amTeeAt: 0.17,
      terrain: { roughness: 0.9, features: [{ kind: 'plateau', x: -16, z: -80, radius: 10, height: 0.8, edge: 8 }] },
      vegetation: { density: 0.6, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'creek', width: 3, depth: 0.7,
        path: [{ x: -170, z: -98 }, { x: -60, z: -104 }, { x: -10, z: -106 }, { x: 30, z: -103 }, { x: 160, z: -116 }],
      }],
      greenRadius: 8,
      tip: 'Down to the burn. Carry it if you trust the wind. The shelf short and left is dry.',
    },
    /* 3. The long one: a bog right, granite left, and a knoll to finish. */
    {
      number: 3, name: 'The Lang Whang', par: 5, seed: 5103,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 3, z: -110, w: 11, y: 1.5 },
        { x: -2, z: -200, w: 11, y: -1 },
        { x: 4, z: -275, w: 11, y: 0.5 },
        { x: 0, z: -337, w: 9, y: 0 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 1,
        features: [
          { kind: 'plateau', x: 0, z: -337, radius: 10, height: 3.5, edge: 13 },
          { kind: 'mound', x: -24, z: -262, radius: 16, height: 3 },
          { kind: 'mound', x: 2, z: -60, radius: 22, height: 1.2 },
          { kind: 'mound', x: 0, z: -235, radius: 20, height: -1.2 },
        ],
      },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      ob: [bog(32, -160, 20, 40, 0.7)],
      rocks: [{ x: -24, z: -260, radius: 2.6 }, { x: -30, z: -252, radius: 1.8 }, { x: -20, z: -270, radius: 1.6 }],
      greenRadius: 9,
      tip: 'Three good ones. The bog sits right off the drive. Leave the third below the knoll, not past it.',
    },
    /* 4. Dogleg right round the sheepfold. */
    {
      number: 4, name: 'Sheep Fank', par: 4, seed: 5104,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: -2, z: -105, w: 11, y: -1 },
        { x: 28, z: -146, w: 11, y: -2 },
        { x: 106.3, z: -175.9, w: 10, y: -4 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9, features: [{ kind: 'mound', x: 106.3, z: -175.9, radius: 16, height: 2 }] },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      ob: [bog(-24, -142, 12, 17, 0.4)],
      walls: [{
        kind: 'stone', height: 1.4,
        path: [{ x: 16, z: -99 }, { x: 34, z: -99 }, { x: 34, z: -111 }, { x: 16, z: -111 }, { x: 16, z: -99 }],
        openings: [{ from: 31, to: 34.5 }],
      }],
      greenRadius: 9,
      tip: 'Round the fank to the right. Cut it and you may be keeping sheep.',
    },
    /* 5. Over the corner of the lochan, or round the right shore. */
    {
      number: 5, name: 'Lochan', par: 3, seed: 5105,
      path: [
        { x: 0, z: 0, w: 9 },
        { x: 25, z: -62, w: 7, y: -0.5 },
        { x: 4, z: -124, w: 9, y: -1 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.7 },
      vegetation: { density: 0.4, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'pond', depth: 0.7,
        polygon: [
          { x: -130, z: -15 }, { x: -30, z: -20 }, { x: -6, z: -28 }, { x: 8, z: -40 }, { x: 13, z: -58 },
          { x: 12, z: -76 }, { x: 4, z: -92 }, { x: -12, z: -100 }, { x: -130, z: -110 },
        ],
      }],
      greenRadius: 8,
      tip: 'Over the corner of the lochan if you have the carry. The shore path right is long and narrow.',
    },
    /* 6. Uphill through the pass between two rocky knolls. */
    {
      number: 6, name: 'The Bealach', par: 4, seed: 5106,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 0, z: -90, w: 10.5, y: 5 },
        { x: -3, z: -170, w: 10, y: 11 },
        { x: 0, z: -235, w: 9, y: 14 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 1,
        features: [
          { kind: 'mound', x: -38, z: -218, radius: 27, height: 13 },
          { kind: 'mound', x: 38, z: -230, radius: 27, height: 12 },
        ],
      },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      rocks: [
        { x: -36, z: -214, radius: 2.6 }, { x: -31, z: -228, radius: 1.8 }, { x: -44, z: -224, radius: 2 },
        { x: 34, z: -225, radius: 2.2 }, { x: 40, z: -239, radius: 2.6 }, { x: 31, z: -240, radius: 1.5 },
      ],
      greenRadius: 9,
      tip: 'Uphill through the pass. The wind comes down it at you. Take more disc than you think.',
    },
    /* 7. Downhill and sweeping left into the corrie, the burn down the left. */
    {
      number: 7, name: 'Corrie', par: 4, seed: 5107,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: -4, z: -90, w: 11, y: -8 },
        { x: -28, z: -165, w: 11, y: -14 },
        { x: -81.1, z: -221.2, w: 10, y: -15 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 1,
        features: [
          { kind: 'mound', x: -81.1, z: -221.2, radius: 40, height: -3 },
          { kind: 'ridge', x1: -123.1, z1: -266.2, x2: -33.1, z2: -266.2, width: 40, height: 5 },
        ],
      },
      vegetation: { density: 0.6, mix: MIX, shrubs: 2 },
      ob: [bog(22, -128, 10, 18, 2.2, 0.3)],
      water: [{
        kind: 'creek', width: 3, depth: 0.7,
        path: [{ x: -22, z: 80 }, { x: -28, z: 0 }, { x: -31, z: -80 }, { x: -52, z: -140 }, { x: -104, z: -172 }, { x: -200, z: -184 }],
      }],
      greenRadius: 9,
      tip: 'Downhill into the corrie. The drive hangs a long time, so let the wind have its say. Burn left.',
    },
    /* 8. Uphill to a shelf on the hillside. */
    {
      number: 8, name: 'The Step', par: 3, seed: 5108,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 2, z: -55, w: 10, y: 2.5 },
        { x: 0, z: -105, w: 8, y: 6.5 },
      ],
      amTeeAt: 0.17,
      terrain: {
        roughness: 0.9,
        features: [
          { kind: 'plateau', x: 0, z: -107, radius: 11, height: 3.5, edge: 13 },
          { kind: 'ridge', x1: -40, z1: -138, x2: 40, z2: -138, width: 30, height: 6 },
        ],
      },
      vegetation: { density: 0.4, mix: MIX, shrubs: 2 },
      rocks: [{ x: -5, z: -124, radius: 2.4 }, { x: 6, z: -126, radius: 2 }, { x: -14, z: -119, radius: 1.6 }, { x: 15, z: -118, radius: 1.5 }],
      greenRadius: 8,
      tip: 'Up onto the shelf. Short rolls back down the bank, and long is rock. Be on it.',
    },
    /* 9. Two dykes and a burn between. */
    {
      number: 9, name: 'Auld Dyke', par: 5, seed: 5109,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 4, z: -120, w: 11, y: -2 },
        { x: -6, z: -200, w: 11, y: -3 },
        { x: 2, z: -275, w: 11, y: -1 },
        { x: 0, z: -347, w: 9, y: -1 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 1, features: [{ kind: 'mound', x: 0, z: -347, radius: 18, height: 2.2 }] },
      vegetation: { density: 0.4, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'creek', width: 3, depth: 0.7,
        path: [{ x: -160, z: -175 }, { x: -60, z: -196 }, { x: -12, z: -186 }, { x: 30, z: -200 }, { x: 160, z: -192 }],
      }],
      ob: [bog(-26, -96, 11, 18, 1.1)],
      walls: [
        { kind: 'stone', path: [{ x: -75, z: -128 }, { x: 75, z: -134 }], height: 1.3, openings: [{ from: 79, to: 87 }] },
        { kind: 'stone', path: [{ x: -75, z: -252 }, { x: 75, z: -246 }], height: 1.4, openings: [{ from: 63, to: 71 }] },
      ],
      greenRadius: 9,
      tip: 'Two dykes and a burn between. Each dyke has a gate. Pick your gates before you pick your discs.',
    },
    /* 10. A squeeze between two bogs. */
    {
      number: 10, name: 'Peat Hags', par: 4, seed: 5110,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 0, z: -110, w: 14, y: -1 },
        { x: 0, z: -155, w: 8, y: -1.5 },
        { x: 6.1, z: -244.7, w: 10, y: -2.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9, features: [{ kind: 'mound', x: 6.1, z: -244.7, radius: 16, height: 2 }] },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      ob: [bog(-29, -153, 21, 22, 1.4), bog(29, -150, 21, 22, 2.9)],
      greenRadius: 9,
      tip: 'Lay up on the wide turf short of the hags, or thread the gap between them. The bogs play where they lie.',
    },
    /* 11. The signature: a knoll green inside a ring of standing stones. */
    {
      number: 11, name: 'Standing Stones', par: 3, seed: 5111,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: -3, z: -60, w: 11 },
        { x: 0.6, z: -122, w: 8 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8, features: [{ kind: 'plateau', x: 0.6, z: -122, radius: 11, height: 3, edge: 9 }] },
      vegetation: { density: 0.2, mix: MIX, shrubs: 1 },
      walls: stoneRing(0.6, -122, 9, 9, 60),
      greenRadius: 8,
      tip: 'Into the ring. Come in through the wide gap at the front, and let it run up onto the knoll.',
    },
    /* 12. Off the crag, the loch all down the right. */
    {
      number: 12, name: "Stag's Leap", par: 4, seed: 5112,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: -3, z: -50, w: 11, y: -12 },
        { x: -6, z: -110, w: 12, y: -22 },
        { x: -5, z: -170, w: 12, y: -25 },
        { x: 1, z: -242, w: 10, y: -26.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 1, features: [{ kind: 'mound', x: 1, z: -242, radius: 15, height: 1.5 }] },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'pond', depth: 0.8,
        polygon: [
          // The shore beside the fairway, in play.
          { x: 23, z: -100 }, { x: 21, z: -140 }, { x: 22, z: -180 }, { x: 25, z: -212 }, { x: 27, z: -240 },
          { x: 25, z: -275 }, { x: 16, z: -305 },
          // The rest stays inside the hole's ground, which ends at x 81 and z -322: past it the far
          // ground draws a shore in straight lines. A broad point runs out from the far right corner,
          // and a spit from the right shore leans across the bay behind it, so from the tee one shore
          // crosses in front of water.
          { x: 13.2, z: -313 }, { x: 22, z: -314 }, { x: 32, z: -311 }, { x: 40, z: -305 }, { x: 44, z: -296 },
          { x: 45, z: -287 }, { x: 50, z: -279 }, { x: 58, z: -276 }, { x: 64, z: -281 }, { x: 72, z: -270 },
          { x: 74, z: -252 }, { x: 69, z: -238 }, { x: 74, z: -224 }, { x: 67, z: -213 }, { x: 59, z: -205 },
          { x: 62, z: -197 }, { x: 69, z: -188 }, { x: 74, z: -175 }, { x: 70, z: -158 }, { x: 74, z: -141 },
          { x: 68, z: -124 }, { x: 73, z: -107 }, { x: 67, z: -94 }, { x: 64, z: -82 }, { x: 57, z: -86 },
          { x: 50, z: -92 },
        ],
      }],
      greenRadius: 9,
      exposure: 1,
      tip: 'A long way down. The loch takes everything right. Start it left and let it come back.',
    },
    /* 13. Round the bay, cutting off as much as you dare. */
    {
      number: 13, name: 'Lochside', par: 5, seed: 5113,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: -6, z: -115, w: 11.5, y: -0.5 },
        { x: 30, z: -168, w: 11.5, y: -1 },
        { x: 118, z: -178, w: 11, y: -1 },
        { x: 187, z: -131, w: 9, y: -1.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.8, features: [{ kind: 'mound', x: 187, z: -131, radius: 14, height: 1.6 }] },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'pond', depth: 0.8,
        polygon: [
          { x: 25, z: 60 }, { x: 25, z: -30 }, { x: 26, z: -105 }, { x: 42, z: -130 }, { x: 60, z: -146 },
          { x: 120, z: -150 }, { x: 155, z: -143 }, { x: 167, z: -132 }, { x: 172, z: -116 }, { x: 180, z: -107 },
          { x: 197, z: -106 }, { x: 210, z: -117 }, { x: 215, z: -137 }, { x: 221, z: -155 }, { x: 260, z: -155 }, { x: 260, z: 60 },
        ],
      }],
      greenRadius: 9,
      exposure: 1,
      tip: 'Bite off as much of the bay as you dare. Left is dry the whole way. Come into the point from the left.',
    },
    /* 14. To a green beside the ruined bothy. */
    {
      number: 14, name: 'The Bothy', par: 3, seed: 5114,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 3, z: -62, w: 11, y: -1 },
        { x: 0, z: -127, w: 8, y: -1.5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9 },
      vegetation: { density: 0.3, mix: MIX, shrubs: 1, groves: [{ x: -26, z: -96, radius: 11, density: 22, mix: PINES }] },
      walls: [{
        kind: 'stone', height: 2.2, thickness: 0.6,
        path: [{ x: 9, z: -104 }, { x: 16, z: -104 }, { x: 16, z: -110 }, { x: 9, z: -110 }, { x: 9, z: -104 }],
        openings: [{ from: 16.5, to: 17.6, head: 1.8 }, { from: 22, to: 23.5, sill: 0.9, head: 1.7 }],
      }],
      greenRadius: 8,
      tip: 'The wind blows across this one. The bothy is short and right, the pines left. Play for the middle.',
    },
    /* 15. The burn twice: on the diagonal, then in front of the green. */
    {
      number: 15, name: 'Black Burn', par: 4, seed: 5115,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: 2, z: -95, w: 11, y: -1.5 },
        { x: -26, z: -170, w: 11, y: -3 },
        { x: -61, z: -230.5, w: 9, y: -5 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9, features: [{ kind: 'mound', x: -61, z: -230.5, radius: 14, height: 1.8 }] },
      vegetation: { density: 0.5, mix: MIX, shrubs: 2 },
      ob: [bog(23, -58, 10, 13, 0.8)],
      water: [{
        kind: 'creek', width: 3, depth: 0.7,
        path: [
          { x: 170, z: -35 }, { x: 60, z: -68 }, { x: 0, z: -90 }, { x: -48, z: -108 }, { x: -80, z: -145 },
          { x: -70, z: -186 }, { x: -30, z: -196 }, { x: 40, z: -205 }, { x: 170, z: -210 },
        ],
      }],
      greenRadius: 8,
      tip: 'The burn crosses twice. Lay up short of the first or carry it, then pick your spot short of the second.',
    },
    /* 16. Along the ridge top, heather hollows both sides. */
    {
      number: 16, name: 'Heather Ridge', par: 4, seed: 5116,
      path: [
        { x: 0, z: 0, w: 9 },
        { x: -3, z: -80, w: 9, y: 2 },
        { x: 4, z: -165, w: 9, y: 3 },
        { x: 0, z: -245, w: 9, y: 1.5 },
      ],
      amTeeAt: 0.18,
      terrain: {
        roughness: 1,
        features: [
          { kind: 'ridge', x1: -36, z1: 0, x2: -34, z2: -250, width: 42, height: -6 },
          { kind: 'ridge', x1: 37, z1: 0, x2: 39, z2: -250, width: 42, height: -6 },
          { kind: 'mound', x: 0, z: -245, radius: 16, height: 1.6 },
        ],
      },
      vegetation: { density: 0.2, mix: MIX, shrubs: 2 },
      greenRadius: 9,
      tip: 'Stay up on the ridge. Nothing to hit but the wind, and the wind is plenty.',
    },
    /* 17. Across the hollow to the knoll with the cairn behind. */
    {
      number: 17, name: 'The Cairn', par: 3, seed: 5117,
      path: [
        { x: 0, z: 0, w: 10 },
        { x: 0, z: -70, w: 4.5 },
        { x: 0, z: -140, w: 9, y: -1.5 },
      ],
      amTeeAt: 0.2,
      terrain: {
        roughness: 0.8,
        features: [
          { kind: 'mound', x: 0, z: -70, radius: 60, height: -8 },
          { kind: 'plateau', x: 0, z: -140, radius: 10, height: 1.5, edge: 9 },
        ],
      },
      vegetation: { density: 0.2, mix: MIX, shrubs: 1, clearings: [{ x: 0, z: -140, radius: 18 }] },
      walls: [{ kind: 'stone', path: [{ x: 2, z: -154 }], height: 2.2, thickness: 1.4 }],
      greenRadius: 9,
      tip: 'All carry, across the hollow to the knoll. Short leaves a blind pitch up. The cairn stops the long ones.',
    },
    /* 18. Down, then up to the knoll, the road wall right the whole way. */
    {
      number: 18, name: 'Home', par: 5, seed: 5118,
      path: [
        { x: 0, z: 0, w: 12 },
        { x: -3, z: -120, w: 11, y: -8 },
        { x: 2, z: -230, w: 11, y: -12 },
        { x: -2, z: -295, w: 11, y: -11 },
        { x: 0, z: -355, w: 9, y: -10 },
      ],
      amTeeAt: 0.18,
      terrain: { roughness: 0.9, features: [{ kind: 'plateau', x: 0, z: -355, radius: 11, height: 3, edge: 14 }] },
      vegetation: { density: 0.3, mix: MIX, shrubs: 2 },
      water: [{
        kind: 'creek', width: 3.5, depth: 0.7,
        path: [{ x: -170, z: -270 }, { x: -40, z: -274 }, { x: 0, z: -277 }, { x: 40, z: -280 }, { x: 170, z: -286 }],
      }],
      walls: [
        {
          kind: 'stone', height: 1.3,
          path: [{ x: 30, z: 70 }, { x: 31, z: -100 }, { x: 33, z: -250 }, { x: 31, z: -430 }],
          openings: [{ from: 343, to: 353 }],
        },
        { kind: 'stone', height: 1.3, path: [{ x: -50, z: -392 }, { x: 25, z: -390 }] },
      ],
      ob: [bog(-26, -172, 11, 22, 1.9), { kind: 'ob', label: 'Road', polygon: [{ x: 35, z: 100 }, { x: 300, z: 100 }, { x: 300, z: -500 }, { x: 35, z: -500 }] }],
      greenRadius: 9,
      tip: 'Three to get home. The road is over the wall on the right. Mind the burn, then climb to the knoll.',
    },
  ],
};
