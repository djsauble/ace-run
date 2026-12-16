import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES } from '../../../core/constants';
import type { ThemeId } from '../../../core/types';
import { buildHoleWorld, stressCourse, STRESS_THEMES, worldInternals } from '../../../course';
import { WALL_GROUND_PAD_M } from '../../../course/walls';
import { buildGridGeometry, buildSkirtGeometry, skirtField, skirtFieldY, skirtHeight, skirtSmoothing } from '../ground';
import { SETS, SLOTS, THEME_GROUND, skirtRings, themeLayers } from '../layers';
import { buildSplat, meshHeightAt, PAVE_SCALE, wallGroundDistance, wallGroundRects, wallHalfSizes } from '../splat';
import { seaOutline } from '../water';
import { COURSES, courseById } from '../../../courses';

const forest = buildHoleWorld(stressCourse('forest'), 1);
const links = buildHoleWorld(stressCourse('links'), 1);
const THEMES_ALL: ThemeId[] = STRESS_THEMES;

describe('ground layers', () => {
  it('fits each theme in one texture array of at most eight layers', () => {
    for (const theme of THEMES_ALL) {
      const { sets, slotLayer, rockSideLayer, pathLayer } = themeLayers(theme);
      expect(sets.length).toBeLessThanOrEqual(8);
      expect(slotLayer).toHaveLength(SLOTS.length);
      for (const l of slotLayer) expect(l).toBeLessThan(sets.length);
      expect(rockSideLayer).toBeLessThan(sets.length);
      expect(pathLayer).toBeLessThan(sets.length);
      expect(Object.keys(THEME_GROUND[theme].slots).sort()).toEqual([...SLOTS].sort());
      expect(Object.keys(THEME_GROUND[theme].turf).sort()).toEqual([...SLOTS].sort());
    }
  });

  it('gives the desert its own cliff scan and the forest none', () => {
    const desert = themeLayers('desert');
    expect(desert.rockSideLayer).not.toBe(desert.slotLayer[SLOTS.indexOf('rock')]);
    const forest = themeLayers('forest');
    expect(forest.rockSideLayer).toBe(forest.slotLayer[SLOTS.indexOf('rock')]);
  });

  it('gives every theme a look of its own, none borrowed', () => {
    const looks = THEMES_ALL.map((t) => THEME_GROUND[t]);
    expect(new Set(looks).size).toBe(looks.length);
    for (const t of THEMES_ALL) expect(Object.getOwnPropertyDescriptor(THEME_GROUND, t)?.get).toBeUndefined();
  });

  it('keeps the existing themes on the arrays they had: the path reuses a set already there', () => {
    const before: Record<string, string[]> = {
      forest: ['grassMown', 'grassRough', 'forestMoss', 'forestNeedles', 'forestDirt', 'sand', 'rockMoss', 'concrete'],
      links: ['grassMown', 'grassDry', 'forestDirt', 'beachSand', 'rockGrey', 'concrete'],
      desert: ['desertHardpan', 'grassDry', 'desertRed', 'desertScree', 'desertWash', 'slickrock', 'concrete', 'rockRed'],
    };
    for (const [theme, sets] of Object.entries(before)) expect(themeLayers(theme as ThemeId).sets).toEqual(sets);
  });

  it('paves the park and lays heather over peat on the moor', () => {
    const urban = THEME_GROUND.urban;
    expect(SETS[urban.path.set].base).toBe('ground/asphalt');
    // A lawn is a deep green; park grass a shade darker; neither is the links' straw.
    const g = (c: [number, number, number]) => c[1] / (c[0] + c[1] + c[2]);
    expect(g(urban.slots.fairway.color)).toBeGreaterThan(g(THEME_GROUND.links.slots.fairway.color));
    const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    expect(lum(urban.slots.rough.color)).toBeLessThan(lum(urban.slots.fairway.color));
    const hl = THEME_GROUND.highlands;
    // Moor turf is paler and yellower than a lawn; heather and peat are dark.
    expect(lum(hl.slots.fairway.color)).toBeGreaterThan(lum(urban.slots.fairway.color));
    expect(hl.slots.fairway.color[0] / hl.slots.fairway.color[1]).toBeGreaterThan(urban.slots.fairway.color[0] / urban.slots.fairway.color[1]);
    expect(lum(hl.slots.off.color)).toBeLessThan(lum(hl.slots.rough.color));
    expect(lum(hl.slots.dirt.color)).toBeLessThan(lum(hl.slots.off.color));
    // Heather is ground cover, ankle to shin high, with purple bloom on its tips.
    const heath = hl.blades.off!;
    expect(heath.height).toBeLessThanOrEqual(0.4);
    expect(heath.tip[0]).toBeGreaterThan(heath.tip[1]);
    expect(heath.tip[2]).toBeGreaterThan(heath.tip[1]);
    // A bog is near-black.
    expect(lum(hl.marsh.pool)).toBeLessThan(0.015);
    // Granite is mid-grey under the heather's bloom, never pale as snow.
    expect(lum(hl.slots.rock.color)).toBeLessThan(0.13);
    // The shader samples rough, heather, and bleached grass once for all three (ACE_HIGHLANDS).
    expect(new Set([hl.slots.rough.set, hl.slots.off.set, hl.slots.offAlt.set]).size).toBe(1);
  });

  it('runs open country out toward the horizon and keeps the forest and the park skirts short', () => {
    expect(Math.max(...skirtRings('forest'))).toBe(850);
    expect(Math.max(...skirtRings('urban'))).toBeLessThanOrEqual(850);
    for (const theme of ['links', 'desert', 'highlands'] as const) {
      const rings = skirtRings(theme);
      expect(Math.max(...rings)).toBeGreaterThan(2500);
      for (let i = 1; i < rings.length; i++) expect(rings[i]).toBeGreaterThan(rings[i - 1]);
      // The haze curtain must not close before most of the skirt is drawn.
      expect(THEME_GROUND[theme].fogEdge[0]).toBeGreaterThan(2000);
    }
  });

  it('splits the grass budget across the two layers', () => {
    for (const theme of THEMES_ALL) {
      const [a, b] = THEME_GROUND[theme].grassShare;
      expect(a + b).toBeCloseTo(1, 5);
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

  it('marks crests above and hollows below the ground around them', () => {
    const C = sp.splatC.image.data as Uint8Array;
    expect(C.length).toBe(g.cols * g.rows * 4);
    // Find the highest and lowest interior nodes relative to their 9 x 9 neighborhood.
    let hi = -Infinity;
    let lo = Infinity;
    let hiCode = 128;
    let loCode = 128;
    for (let r = 5; r < g.rows - 5; r += 3) {
      for (let c = 5; c < g.cols - 5; c += 3) {
        let sum = 0;
        for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) sum += g.heights[(r + dr) * g.cols + c + dc];
        const rel = g.heights[r * g.cols + c] - sum / 81;
        if (rel > hi) { hi = rel; hiCode = C[(r * g.cols + c) * 4]; }
        if (rel < lo) { lo = rel; loCode = C[(r * g.cols + c) * 4]; }
      }
    }
    expect(hi).toBeGreaterThan(0.05);
    expect(lo).toBeLessThan(-0.05);
    expect(hiCode).toBeGreaterThan(128);
    expect(loCode).toBeLessThan(128);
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
    const { cols, rows } = forest.grid;
    const edge = new Set<string>();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r > 0 && r < rows - 1 && c > 0 && c < cols - 1) continue;
        const i = r * cols + c;
        edge.add(`${gp.getX(i)},${gp.getY(i).toFixed(4)},${gp.getZ(i)}`);
      }
    }
    // Ring 0 of the skirt is made of grid vertices, exactly.
    let ring0 = 0;
    for (let i = 0; i < sp.count && ring0 < 400; i++) {
      const key = `${sp.getX(i)},${sp.getY(i).toFixed(4)},${sp.getZ(i)}`;
      if (edge.has(key)) ring0++;
    }
    expect(ring0).toBeGreaterThan(300);
    grid.dispose();
    skirt.dispose();
  }, 30_000);
});

describe('the far ground', () => {
  /** How much a ring zigzags from vertex to vertex (m), over its straight runs (vertices a meter apart): what a fin is made of. */
  const zigzag = (y: (j: number) => number, x: (j: number) => number, z: (j: number) => number, P: number): number => {
    let sum = 0;
    let n = 0;
    for (let j = 1; j < P - 1; j++) {
      const d0 = Math.hypot(x(j) - x(j - 1), z(j) - z(j - 1));
      const d1 = Math.hypot(x(j + 1) - x(j), z(j + 1) - z(j));
      if (d0 < 0.5 || d0 > 1.5 || d1 < 0.5 || d1 > 1.5) continue;
      sum += Math.abs(y(j - 1) - 2 * y(j) + y(j + 1));
      n++;
    }
    return sum / n;
  };

  it('filters a ring along itself over its gap to its neighbours, and not at all near the grid', () => {
    const rings = skirtRings('desert');
    const w = skirtSmoothing(rings);
    expect(w).toHaveLength(rings.length);
    rings.forEach((d, k) => {
      if (d <= 4.5) expect(w[k]).toBe(0);
      if (k > 0 && k < rings.length - 1 && d >= 6.5) expect(w[k]).toBeCloseTo((rings[k + 1] - rings[k - 1]) / 2, 6);
      if (k > 0) expect(w[k]).toBeGreaterThanOrEqual(w[k - 1]);
    });
  });

  it('draws a far cliff as one face, not a fin for every meter of a ring', () => {
    const mesa = buildHoleWorld(courseById('copper-mesa'), 13);
    const f = skirtField(mesa, null);
    const { rings, P, pos } = f;
    const widths = skirtSmoothing(rings);
    for (let k = 0; k < rings.length; k++) {
      const at = (j: number) => (k * P + j) * 3;
      const raw = (j: number) => skirtHeight(mesa, null, pos[at(j)], pos[at(j) + 2]);
      if (k > 0 && widths[k] === 0) {
        // Near the grid the skirt is the world's own ground.
        for (let j = 0; j < P; j += 7) expect(pos[at(j) + 1]).toBeCloseTo(raw(j), 3);
        continue;
      }
      if (rings[k] < 150) continue;
      const drawn = zigzag((j) => pos[at(j) + 1], (j) => pos[at(j)], (j) => pos[at(j) + 2], P);
      const world = zigzag(raw, (j) => pos[at(j)], (j) => pos[at(j) + 2], P);
      expect(drawn).toBeLessThan(world / 5);
    }
  }, 60_000);

  it('leaves a creek its channel where it runs on past the bounds', () => {
    const creekHole = buildHoleWorld(courseById('cedar-hollow'), 8);
    const { rings, P, pos } = skirtField(creekHole, null);
    let wet = 0;
    for (let k = 1; k < rings.length; k++) {
      for (let j = 0; j < P; j++) {
        const o = (k * P + j) * 3;
        const level = creekHole.waterLevelAt(pos[o], pos[o + 2]);
        if (level === null || !Number.isFinite(level)) continue;
        if (creekHole.heightAt(pos[o], pos[o + 2]) >= level) continue;
        wet++;
        expect(pos[o + 1]).toBeLessThan(level);
      }
    }
    expect(wet).toBeGreaterThan(20);
  }, 60_000);

  it('gives the height of the drawn mesh to what stands on it', () => {
    const f = skirtField(forest, null);
    const { rings, P, pos } = f;
    for (const [k, j] of [[5, 3], [14, 40], [17, Math.floor(P / 2)], [20, forest.grid.cols + 4], [rings.length - 2, P - 20]]) {
      const a = (k * P + j) * 3;
      const b = (k * P + j + 1) * 3;
      const c = a + P * 3;
      // On a vertex, on an edge along the ring, and inside the triangle a b c.
      expect(skirtFieldY(forest, f, pos[a], pos[a + 2])).toBeCloseTo(pos[a + 1], 2);
      expect(skirtFieldY(forest, f, (pos[a] + pos[b]) / 2, (pos[a + 2] + pos[b + 2]) / 2)).toBeCloseTo((pos[a + 1] + pos[b + 1]) / 2, 2);
      expect(skirtFieldY(forest, f, (pos[a] + pos[b] + pos[c]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3)).toBeCloseTo((pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, 2);
    }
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

describe('paving and walls', () => {
  const urban = buildHoleWorld(stressCourse('urban'), 1);
  const highlands = buildHoleWorld(stressCourse('highlands'), 1);
  const g = urban.grid;
  const sp = buildSplat(urban);
  const B = sp.splatB.image.data as Uint8Array;
  const C = sp.splatC.image.data as Uint8Array;
  const pave = worldInternals(urban)!.pavingMargin!;

  it('carries the paving edge in splatC.a and keeps paving off the dirt channel', () => {
    expect(sp.paving).toBe(true);
    let on = 0;
    for (let i = 0; i < pave.length; i++) {
      const code = C[i * 4 + 3];
      expect(Math.abs((code - 128) / PAVE_SCALE - Math.max(-3.99, Math.min(3.97, pave[i])))).toBeLessThan(0.6 / PAVE_SCALE);
      if (pave[i] < -0.5) {
        on++;
        expect(B[i * 4 + 2]).toBe(0);
      }
    }
    expect(on).toBeGreaterThan(50);
  });

  it('leaves the existing themes with no paving channel and no wall texture', () => {
    const f = buildSplat(forest);
    expect(f.paving).toBe(false);
    expect(f.wall).toBeNull();
    const fc = f.splatC.image.data as Uint8Array;
    for (let i = 3; i < fc.length; i += 4) expect(fc[i]).toBe(255);
  });

  it('merges a straight run of boxes into one footprint and leaves the openings out', () => {
    const rects = wallGroundRects(urban.walls);
    expect(rects.length).toBeLessThan(urban.walls.filter((b) => b.bottom <= 0).length);
    // Every box's footprint centre lies in some rect; a gateway's middle lies in none.
    for (const b of urban.walls.filter((w) => w.bottom <= 0)) expect(Math.min(...rects.map((r) => wallGroundDistance(r, b.x, b.z)))).toBeLessThan(0);
    // The brick ruin's gateway runs 26 m to 35 m along a wall from (-30, -228) to (28, -238).
    const L = Math.hypot(58, -10);
    const t = 30.5 / L;
    const gx = -30 + 58 * t;
    const gz = -228 - 10 * t;
    expect(Math.min(...rects.map((r) => wallGroundDistance(r, gx, gz)))).toBeGreaterThan(1);
    // Stone walls draw rock; the rest paving.
    expect(rects.some((r) => r.stone)).toBe(true);
    expect(rects.some((r) => !r.stone)).toBe(true);
  });

  /** The shader's wall distance (groundShader.ts WALL_SD): the four nodes around a point, each exact. */
  const wallSd = (data: Float32Array, x: number, z: number, grid = g) => {
    const g = grid;
    const fc = Math.floor((x - g.originX) / g.cell);
    const fr = Math.floor((z - g.originZ) / g.cell);
    let best = { sd: 64, stone: false };
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const c = Math.min(g.cols - 1, Math.max(0, fc + u));
      const r = Math.min(g.rows - 1, Math.max(0, fr + v));
      const o = (r * g.cols + c) * 4;
      const dx = x - g.originX - c * g.cell;
      const dz = z - g.originZ - r * g.cell;
      const sx = Math.sin(data[o + 2]);
      const sz = -Math.cos(data[o + 2]);
      const hs = wallHalfSizes(data[o + 3]);
      const qa = Math.abs(data[o] + dx * sx + dz * sz) - hs.halfLength;
      const qc = Math.abs(data[o + 1] - dx * sz + dz * sx) - hs.halfThickness;
      const sd = Math.hypot(Math.max(qa, 0), Math.max(qc, 0)) + Math.min(Math.max(qa, qc), 0);
      if (sd < best.sd) best = { sd, stone: hs.stone };
    }
    return best;
  };

  it('stores each footprint in its own frame so the edge sits at the footprint plus the pad', () => {
    expect(sp.wall).not.toBeNull();
    const data = sp.wall!.image.data as Float32Array;
    const rects = wallGroundRects(urban.walls);
    let checked = 0;
    // Off the nodes, so the four around each point are read.
    for (let r = 0; r < g.rows; r += 2) {
      for (let c = 0; c < g.cols; c += 2) {
        const x = g.originX + (c + 0.37) * g.cell;
        const z = g.originZ + (r + 0.61) * g.cell;
        const near = Math.min(...rects.map((rc) => wallGroundDistance(rc, x, z)));
        if (near > 1.0) continue;
        expect(Math.abs(wallSd(data, x, z).sd - near)).toBeLessThan(0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(40);
    expect(WALL_GROUND_PAD_M).toBeCloseTo(0.15, 5);
  });

  it('keeps both runs whole where two walls meet at a corner', () => {
    // The first hole with two runs meeting at an angle.
    let corners = 0;
    for (const course of COURSES) {
      for (let h = 1; h <= course.holes.length && corners === 0; h++) {
        const hw = buildHoleWorld(course, h);
        if (hw.walls.length) corners = cornerCheck(hw);
      }
      if (corners) break;
    }
    expect(corners).toBeGreaterThan(0);
  });

  /** Around every joint, the shader's distance matches the union of the footprints: no tab. */
  const cornerCheck = (hw: ReturnType<typeof buildHoleWorld>) => {
    const data = buildSplat(hw).wall!.image.data as Float32Array;
    const rects = wallGroundRects(hw.walls);
    let corners = 0;
    for (const a of rects) {
      for (const b of rects) {
        if (a === b || Math.abs(Math.sin(a.heading - b.heading)) < 0.5) continue;
        const sx = Math.sin(a.heading);
        const sz = -Math.cos(a.heading);
        for (const end of [-1, 1]) {
          const ex = a.x + sx * end * a.halfLength;
          const ez = a.z + sz * end * a.halfLength;
          if (wallGroundDistance(b, ex, ez) > 0.5) continue;
          corners++;
          // Sample a disc around the joint: the shader's distance matches the true union everywhere.
          for (let k = 0; k < 64; k++) {
            const ang = (k / 64) * Math.PI * 2;
            for (const rad of [0.3, 0.6, 1.0]) {
              const x = ex + Math.cos(ang) * rad;
              const z = ez + Math.sin(ang) * rad;
              const near = Math.min(...rects.map((rc) => wallGroundDistance(rc, x, z)));
              if (Math.abs(near) > 0.4) continue;
              expect(Math.abs(wallSd(data, x, z, hw.grid).sd - near)).toBeLessThan(0.05);
            }
          }
        }
      }
    }
    return corners;
  };

  it('packs a footprint\'s half sizes exactly enough for the edge', () => {
    const data = sp.wall!.image.data as Float32Array;
    const stone = Array.from({ length: data.length / 4 }, (_, i) => data[i * 4 + 3]).filter((a) => a < 0);
    expect(stone.length).toBeGreaterThan(0);
    for (const a of stone.slice(0, 20)) expect(wallHalfSizes(a).stone).toBe(true);
  });

  it('packs a broad footing (a chimney stack\'s) whole, not clipped near a meter', () => {
    const w = buildHoleWorld(COURSES.find((c) => c.id === 'foundry-park')!, 9);
    const rc = wallGroundRects(w.walls).reduce((a, b) => (b.halfThickness > a.halfThickness ? b : a));
    expect(rc.halfThickness).toBeGreaterThan(1);
    const data = buildSplat(w).wall!.image.data as Float32Array;
    const g = w.grid;
    const c = Math.round((rc.x - g.originX) / g.cell);
    const r = Math.round((rc.z - g.originZ) / g.cell);
    const hs = wallHalfSizes(data[(r * g.cols + c) * 4 + 3]);
    expect(Math.abs(hs.halfThickness - (rc.halfThickness + WALL_GROUND_PAD_M))).toBeLessThan(0.002);
    expect(Math.abs(hs.halfLength - (rc.halfLength + WALL_GROUND_PAD_M))).toBeLessThan(0.006);
  });

  it('gives the raster wall band back to the ground beside it', () => {
    // Under a railing the raster paints paving 0.75 m out; the splat keeps paving only on real paving.
    const rail = urban.walls.find((b) => b.kind === 'railing')!;
    const sx = Math.sin(rail.heading);
    const sz = -Math.cos(rail.heading);
    let checked = 0;
    for (const side of [-0.7, 0.7]) {
      const x = rail.x - sz * side;
      const z = rail.z + sx * side;
      const c = Math.round((x - g.originX) / g.cell);
      const r = Math.round((z - g.originZ) / g.cell);
      const i = r * g.cols + c;
      if (pave[i] <= 0) continue;
      expect(B[i * 4 + 2]).toBe(0);
      expect(B[i * 4 + 1]).toBe(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // The moor's stone walls stand on rock only under their footprint.
    const hs = buildSplat(highlands);
    expect(hs.wall).not.toBeNull();
  });
});
