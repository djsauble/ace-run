import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES } from '../../../core/constants';
import { buildHoleWorld, stressCourse } from '../../../course';
import { buildGridGeometry, buildSkirtGeometry, skirtHeight } from '../ground';
import { SLOTS, THEME_GROUND, themeLayers } from '../layers';
import { buildSplat, meshHeightAt } from '../splat';
import { seaOutline } from '../water';

const forest = buildHoleWorld(stressCourse('forest'), 1);
const links = buildHoleWorld(stressCourse('links'), 1);

describe('ground layers', () => {
  it('fits each theme in one texture array of at most eight layers', () => {
    for (const theme of ['forest', 'links', 'desert'] as const) {
      const { sets, slotLayer } = themeLayers(theme);
      expect(sets.length).toBeLessThanOrEqual(8);
      expect(slotLayer).toHaveLength(SLOTS.length);
      for (const l of slotLayer) expect(l).toBeLessThan(sets.length);
      expect(Object.keys(THEME_GROUND[theme].slots).sort()).toEqual([...SLOTS].sort());
    }
  });
});

describe('splat', () => {
  const sp = buildSplat(forest);
  const A = sp.splatA.image.data as Uint8Array;
  const B = sp.splatB.image.data as Uint8Array;
  const g = forest.grid;

  it('matches the grid', () => {
    expect(sp.cols).toBe(g.cols);
    expect(sp.rows).toBe(g.rows);
    expect(A.length).toBe(g.cols * g.rows * 4);
  });

  it('puts the fairway inside its edge and sand, rock, and water where the codes say', () => {
    const fairway = SURFACE_TYPES.indexOf('fairway');
    const sand = SURFACE_TYPES.indexOf('sand');
    const rock = SURFACE_TYPES.indexOf('rock');
    const water = SURFACE_TYPES.indexOf('water');
    let checked = 0;
    for (let i = 0; i < g.surface.length; i++) {
      const s = g.surface[i];
      if (s === fairway) expect(A[i * 4]).toBeLessThan(128);
      if (s === sand) expect(B[i * 4]).toBe(255);
      if (s === rock) expect(B[i * 4 + 1]).toBe(255);
      if (s === water) expect(A[i * 4 + 3]).toBe(255);
      checked++;
    }
    expect(checked).toBe(g.surface.length);
  });

  it('shades the ground under canopies', () => {
    const t = forest.trees.find((tr) => tr.archetype === 'conifer' && tr.canopyRadius > 2)!;
    const c = Math.round((t.x - g.originX) / g.cell);
    const r = Math.round((t.z - g.originZ) / g.cell);
    expect(A[(r * g.cols + c) * 4 + 2]).toBeGreaterThan(100);
  });
});

describe('mesh heights', () => {
  it('equals the grid at nodes and stays between corners inside cells', () => {
    const g = forest.grid;
    for (let k = 0; k < 200; k++) {
      const c = 1 + ((k * 37) % (g.cols - 3));
      const r = 1 + ((k * 91) % (g.rows - 3));
      const x = g.originX + c * g.cell;
      const z = g.originZ + r * g.cell;
      expect(meshHeightAt(forest, x, z)).toBeCloseTo(g.heights[r * g.cols + c], 5);
      const h = meshHeightAt(forest, x + 0.3, z + 0.6);
      const corners = [g.heights[r * g.cols + c], g.heights[r * g.cols + c + 1], g.heights[(r + 1) * g.cols + c], g.heights[(r + 1) * g.cols + c + 1]];
      expect(h).toBeGreaterThanOrEqual(Math.min(...corners) - 1e-5);
      expect(h).toBeLessThanOrEqual(Math.max(...corners) + 1e-5);
    }
  });

  it('builds the skirt on the grid edge with no gap', () => {
    const grid = buildGridGeometry(forest);
    const skirt = buildSkirtGeometry(forest, grid, null);
    const gp = grid.getAttribute('position');
    const sp = skirt.getAttribute('position');
    const edge = new Set<string>();
    for (let i = 0; i < gp.count; i++) edge.add(`${gp.getX(i)},${gp.getY(i).toFixed(4)},${gp.getZ(i)}`);
    // Ring 0 of the skirt is made of grid vertices, exactly.
    let ring0 = 0;
    for (let i = 0; i < sp.count && ring0 < 400; i++) {
      const key = `${sp.getX(i)},${sp.getY(i).toFixed(4)},${sp.getZ(i)}`;
      if (edge.has(key)) ring0++;
    }
    expect(ring0).toBeGreaterThan(300);
    grid.dispose();
    skirt.dispose();
  });
});

describe('sea', () => {
  it('pushes the far coast toward the horizon and keeps the near coast', () => {
    const sea = seaOutline(links)!;
    expect(sea).not.toBeNull();
    const orig = links.water.find((w) => w.kind === 'sea')!;
    const b = links.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const far = Math.max(...sea.polygon.map((p) => Math.hypot(p.x - cx, p.z - cz)));
    expect(far).toBeGreaterThan(2500);
    const nearKept = orig.polygon.filter((p, i) => p.x < b.maxX + 100 && p.x === sea.polygon[i].x && p.z === sea.polygon[i].z);
    expect(nearKept.length).toBeGreaterThan(10);
  });

  it('keeps far skirt ground under the sea and dry land above it', () => {
    const sea = seaOutline(links)!;
    const b = links.bounds;
    const wet = skirtHeight(links, sea, b.maxX + 500, (b.minZ + b.maxZ) / 2);
    expect(wet).toBeLessThan(sea.level - 1);
    const dry = skirtHeight(links, sea, b.minX - 500, (b.minZ + b.maxZ) / 2);
    expect(dry).toBeGreaterThan(sea.level);
  });
});
