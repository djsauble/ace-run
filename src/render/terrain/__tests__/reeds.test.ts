import { describe, expect, it } from 'vitest';
import type { HoleWorld } from '../../../core/types';
import { buildHoleWorld, stressCourse } from '../../../course';
import { courseById } from '../../../courses';
import { makeTestWorld } from '../../../testing/worlds';
import { THEME_GROUND } from '../layers';
import { placeReeds, REED_STRIDE } from '../reeds';
import { buildSplat } from '../splat';
import { MIRROR_EVERY_CRITICAL, mirrorDue, type MirrorPass } from '../water';

function inPoly(poly: { x: number; z: number }[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

const anyWater = (w: HoleWorld, x: number, z: number) => w.water.some((b) => inPoly(b.polygon, x, z));

function clumps(d: Float32Array) {
  const out: { x: number; y: number; z: number; h: number; depth: number }[] = [];
  for (let i = 0; i < d.length; i += REED_STRIDE) out.push({ x: d[i], y: d[i + 1], z: d[i + 2], h: d[i + 3], depth: d[i + 6] });
  return out;
}

const burn = buildHoleWorld(courseById('saltgrass-links'), 12);
const tank = buildHoleWorld(courseById('copper-mesa'), 17);
const stressLinks = buildHoleWorld(stressCourse('links'), 1);

describe('reeds', () => {
  it('places the same stands every time', () => {
    expect(Array.from(placeReeds(burn))).toEqual(Array.from(placeReeds(burn)));
  });

  it('lines a sunken burn and a stock tank densely enough to read as a band', () => {
    for (const w of [burn, tank]) {
      const look = THEME_GROUND[w.theme].reeds;
      const c = clumps(placeReeds(w));
      // Shore length in bounds, roughly: the stands cover most of it at their spacing.
      expect(c.length).toBeGreaterThan(200);
      for (const k of c) {
        expect(k.h).toBeGreaterThan(look.height[0] * 0.5);
        expect(k.h).toBeLessThanOrEqual(look.height[1] + k.depth + 1e-6);
      }
    }
  });

  it('keeps to the waterline: never across a seam between creek reaches, never up a dry bank', () => {
    for (const w of [burn, tank]) {
      for (const k of clumps(placeReeds(w))) {
        // A stand on a bank has dry ground within a meter and a half on some side.
        const dry = [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [1.1, 1.1], [-1.1, 1.1], [1.1, -1.1], [-1.1, -1.1]]
          .some(([dx, dz]) => !anyWater(w, k.x + dx, k.z + dz));
        expect(dry).toBe(true);
        // And water within a meter and a half on some side.
        const wet = [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [0, 0]].some(([dx, dz]) => anyWater(w, k.x + dx, k.z + dz));
        expect(wet).toBe(true);
      }
    }
  });

  it('leaves the sea, the tee pads, and the green open', () => {
    const sea = stressLinks.water.find((b) => b.kind === 'sea')!;
    const others = stressLinks.water.filter((b) => b.kind !== 'sea');
    for (const w of [burn, tank, stressLinks]) {
      for (const k of clumps(placeReeds(w))) {
        expect(Math.hypot(k.x - w.basket.x, k.z - w.basket.z)).toBeGreaterThan(w.greenRadius + 1.4);
        for (const t of [w.tees.pro, w.tees.am]) expect(Math.hypot(k.x - t.x, k.z - t.z)).toBeGreaterThan(4.4);
      }
    }
    // On the stress hole every stand belongs to its pond or creek, not the sea's shore.
    for (const k of clumps(placeReeds(stressLinks))) {
      const nearOther = others.some((b) => [[0, 0], [1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]].some(([dx, dz]) => inPoly(b.polygon, k.x + dx, k.z + dz)));
      expect(nearOther || !inPoly(sea.polygon, k.x, k.z)).toBe(true);
    }
  });

  it('places nothing where there is no pond or creek', () => {
    expect(placeReeds(makeTestWorld({ theme: 'links' })).length).toBe(0);
  });
});

describe('shore channel', () => {
  it('runs from the water up the bank and fades out', () => {
    const w = makeTestWorld({ theme: 'desert', pond: { minX: -10, maxX: 10, minZ: -60, maxZ: -40, level: -0.3 } });
    const sp = buildSplat(w);
    const C = sp.splatC.image.data as Uint8Array;
    const g = w.grid;
    const at = (x: number, z: number) => C[(Math.round((z - g.originZ) / g.cell) * g.cols + Math.round((x - g.originX) / g.cell)) * 4 + 2];
    const reach = THEME_GROUND.desert.shore.reach;
    expect(at(0, -50)).toBe(255);
    expect(at(11, -50)).toBeGreaterThan(at(13, -50));
    expect(at(13, -50)).toBeGreaterThan(0);
    expect(at(10 + reach + 2, -50)).toBe(0);
    expect(at(0, -10)).toBe(0);
    sp.dispose();
  });

  it('leaves the sea out', () => {
    const sp = buildSplat(stressLinks);
    const C = sp.splatC.image.data as Uint8Array;
    const g = stressLinks.grid;
    const sea = stressLinks.water.find((b) => b.kind === 'sea')!;
    const others = stressLinks.water.filter((b) => b.kind !== 'sea');
    let seaNodes = 0;
    for (let r = 0; r < g.rows; r += 2) {
      for (let c = 0; c < g.cols; c += 2) {
        const x = g.originX + c * g.cell;
        const z = g.originZ + r * g.cell;
        if (!inPoly(sea.polygon, x, z)) continue;
        // Well inside the sea and far from any pond or creek.
        const near = others.some((b) => b.polygon.some((p) => Math.hypot(p.x - x, p.z - z) < 12));
        if (near) continue;
        seaNodes++;
        expect(C[(r * g.cols + c) * 4 + 2]).toBe(0);
      }
    }
    expect(seaNodes).toBeGreaterThan(50);
    sp.dispose();
  });
});

describe('water mirror cadence', () => {
  const cam = {};
  const run = (frames: boolean[], camAt: (i: number) => object = () => cam, levelAt: (i: number) => number = () => 0) => {
    let last: MirrorPass | null = null;
    const drawn: number[] = [];
    frames.forEach((critical, i) => {
      const c = camAt(i);
      const level = levelAt(i);
      if (mirrorDue(last, c, level, critical)) {
        last = { camera: c, level, age: 0 };
        drawn.push(i);
      } else {
        last!.age++;
      }
    });
    return drawn;
  };

  it('renders every frame outside the swing', () => {
    expect(run(Array(10).fill(false))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it(`renders one frame in ${MIRROR_EVERY_CRITICAL} while timing is critical`, () => {
    const drawn = run(Array(12).fill(true));
    expect(drawn.length).toBe(Math.ceil(12 / MIRROR_EVERY_CRITICAL));
    for (let i = 1; i < drawn.length; i++) expect(drawn[i] - drawn[i - 1]).toBe(MIRROR_EVERY_CRITICAL);
  });

  it('renders at once when the swing ends, the view changes, or the level changes', () => {
    // Swing for frames 0..4, then the full rate again from frame 5.
    expect(run([true, true, true, true, true, false, false])).toEqual([0, 3, 5, 6]);
    const other = {};
    expect(run(Array(4).fill(true), (i) => (i === 1 ? other : cam))).toEqual([0, 1, 2]);
    expect(run(Array(4).fill(true), () => cam, (i) => (i >= 2 ? 1 : 0))).toEqual([0, 2]);
  });
});
