import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES } from '../../core/constants';
import { degToRad, headingToDir } from '../../core/math';
import type { RockInstance, TreeInstance, Vec3 } from '../../core/types';
import { makeTestWorld } from '../worlds';

const v = (): Vec3 => ({ x: 0, y: 0, z: 0 });

describe('makeTestWorld defaults', () => {
  const w = makeTestWorld();
  it('is a flat 100 m par 3 toward -Z', () => {
    expect(w.par).toBe(3);
    expect(w.basket).toEqual({ x: 0, y: 0, z: -100 });
    expect(w.tees.pro.heading).toBeCloseTo(0);
    expect(w.lengthM.pro).toBeCloseTo(100);
    expect(w.heightAt(13, -40)).toBe(0);
    const n = w.normalAt(5, 5, v());
    expect(n.y).toBeCloseTo(1);
  });
  it('is valid outside the bounds', () => {
    expect(w.heightAt(1e4, -1e4)).toBe(0);
    expect(w.obAt(1e4, 0)).toBe(1);
    expect(w.obAt(0, -50)).toBe(0);
  });
  it('paints a tee pad and the base surface', () => {
    expect(w.surfaceAt(0, 0)).toBe('tee');
    expect(w.surfaceAt(0, -50)).toBe('fairway');
  });
  it('samples the path every 2 m on the ground', () => {
    expect(w.path[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(w.path[w.path.length - 1].z).toBeCloseTo(-100);
    expect(w.path).toHaveLength(51);
    expect(w.pathHalfWidth).toHaveLength(51);
  });
  it('has no water', () => {
    expect(w.waterLevelAt(0, -50)).toBe(-Infinity);
    expect(w.water).toHaveLength(0);
  });
});

describe('slope', () => {
  it('rises toward the heading by the grade', () => {
    const w = makeTestWorld({ slope: { heading: 0, grade: 0.1 } });
    expect(w.heightAt(0, 0)).toBeCloseTo(0);
    expect(w.heightAt(0, -50)).toBeCloseTo(5);
    expect(w.heightAt(20, -50)).toBeCloseTo(5);
    expect(w.basket.y).toBeCloseTo(10);
    expect(w.path[10].y).toBeCloseTo(2);
  });
  it('normal tilts away from the rise', () => {
    const h = degToRad(90);
    const w = makeTestWorld({ slope: { heading: h, grade: 0.2 } });
    const n = w.normalAt(3, -7, v());
    // Uphill is +X, so the normal leans toward -X.
    expect(n.x).toBeCloseTo(-0.2 / Math.sqrt(1.04), 6);
    expect(n.y).toBeCloseTo(1 / Math.sqrt(1.04), 6);
    expect(n.z).toBeCloseTo(0, 6);
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
  });
  it('works for an arbitrary heading', () => {
    const h = 2.2;
    const w = makeTestWorld({ slope: { heading: h, grade: 0.05 } });
    const d = headingToDir(h);
    expect(w.heightAt(d.x * 40, d.z * 40)).toBeCloseTo(2);
    expect(w.heightAt(-d.z * 40, d.x * 40)).toBeCloseTo(0);
  });
});

describe('surfaces', () => {
  it('base, green, and patches', () => {
    const w = makeTestWorld({ surface: 'rough', greenRadius: 9, patches: [{ x: 10, z: -30, radius: 4, surface: 'sand' }] });
    expect(w.surfaceAt(0, -50)).toBe('rough');
    expect(w.surfaceAt(0, -95)).toBe('green');
    expect(w.surfaceAt(11, -31)).toBe('sand');
    expect(w.surfaceAt(20, -30)).toBe('rough');
  });
  it('fills the rasters to match the functions', () => {
    const w = makeTestWorld({
      slope: { heading: 0.4, grade: 0.07 },
      patches: [{ x: 5, z: -20, radius: 6, surface: 'dirt' }],
      ob: [{ minX: 20, maxX: 40, minZ: -80, maxZ: -20 }],
    });
    const g = w.grid;
    expect(g.heights).toHaveLength(g.cols * g.rows);
    expect(g.surface).toHaveLength(g.cols * g.rows);
    expect(g.ob).toHaveLength(g.cols * g.rows);
    expect(g.originX).toBe(w.bounds.minX);
    expect(g.originX + (g.cols - 1) * g.cell).toBeCloseTo(w.bounds.maxX);
    for (let i = 0; i < 500; i++) {
      const c = (i * 37) % g.cols;
      const r = (i * 53) % g.rows;
      const x = g.originX + c * g.cell;
      const z = g.originZ + r * g.cell;
      const k = r * g.cols + c;
      expect(g.heights[k]).toBeCloseTo(w.heightAt(x, z), 4);
      expect(SURFACE_TYPES[g.surface[k]]).toBe(w.surfaceAt(x, z));
      expect(g.ob[k]).toBe(w.obAt(x, z));
    }
    const k = (-50 - g.originZ) * g.cols + (30 - g.originX);
    expect(g.ob[k]).toBe(1);
  });
});

describe('OB and hazards', () => {
  const w = makeTestWorld({
    ob: [
      { minX: 15, maxX: 40, minZ: -80, maxZ: -20 },
      { minX: -40, maxX: -15, minZ: -80, maxZ: -20, kind: 'hazard', label: 'Ravine' },
      { minX: 30, maxX: 50, minZ: -50, maxZ: -30, kind: 'hazard' },
    ],
  });
  it('codes regions', () => {
    expect(w.obAt(20, -50)).toBe(1);
    expect(w.obAt(-20, -50)).toBe(2);
    expect(w.obAt(35, -40)).toBe(1);
    expect(w.obAt(45, -40)).toBe(2);
    expect(w.obAt(0, -50)).toBe(0);
  });
  it('lists regions with polygons', () => {
    expect(w.obRegions).toHaveLength(3);
    expect(w.obRegions[1]).toMatchObject({ kind: 'hazard', label: 'Ravine' });
    expect(w.obRegions[0].polygon).toHaveLength(4);
  });
});

describe('pond', () => {
  const w = makeTestWorld({ pond: { minX: -10, maxX: 10, minZ: -60, maxZ: -40, level: -0.2 } });
  it('is water, OB, and below the surface', () => {
    expect(w.surfaceAt(0, -50)).toBe('water');
    expect(w.obAt(0, -50)).toBe(1);
    expect(w.waterLevelAt(0, -50)).toBe(-0.2);
    expect(w.heightAt(0, -50)).toBeCloseTo(-0.8);
    expect(w.heightAt(0, -50)).toBeLessThan(w.waterLevelAt(0, -50));
    expect(w.waterLevelAt(0, -30)).toBe(-Infinity);
    expect(w.heightAt(0, -30)).toBe(0);
    expect(w.water).toEqual([{ kind: 'pond', level: -0.2, polygon: expect.any(Array) }]);
  });
  it('has a sloped bank, not a wall', () => {
    const edge = w.heightAt(0, -40.5);
    expect(edge).toBeLessThan(0);
    expect(edge).toBeGreaterThan(-0.8);
    // The bank falls toward the pond (-Z), so the normal leans that way.
    expect(w.normalAt(0, -40.7, v()).z).toBeLessThan(-0.1);
  });
});

describe('trees and rocks', () => {
  const w = makeTestWorld({
    slope: { heading: 0, grade: 0.1 },
    trees: [
      { x: 3, z: -30 },
      { x: -4, z: -30, species: 'oak', trunkRadius: 0.5 },
      { x: 30, z: -90, species: 'snag', height: 9 },
    ],
    rocks: [{ x: 6, z: -60, radius: 1.2 }],
  });
  it('fills instances from species and sits them on the ground', () => {
    const [fir, oak, snag] = w.trees;
    expect(fir.species).toBe('fir');
    expect(fir.archetype).toBe('conifer');
    expect(fir.y).toBeCloseTo(3);
    expect(fir.trunkRadius).toBeGreaterThan(0);
    expect(fir.canopyBottom).toBeLessThan(fir.height);
    expect(oak.archetype).toBe('broadleaf');
    expect(oak.trunkRadius).toBe(0.5);
    expect(snag.height).toBe(9);
    expect(snag.archetype).toBe('snag');
    expect(new Set(w.trees.map((t) => t.id)).size).toBe(3);
    expect(w.rocks[0].y).toBeCloseTo(6);
  });
  it('treesNear finds trunks within the radius', () => {
    const out: TreeInstance[] = [];
    expect(w.treesNear(0, -30, 1, out)).toHaveLength(0);
    expect(w.treesNear(0, -30, 3.5, out).map((t) => t.species).sort()).toEqual(['fir', 'oak']);
    expect(w.treesNear(2.6, -30, 0, out)).toHaveLength(1);
    expect(w.treesNear(30, -90, 2, out)[0].species).toBe('snag');
    expect(w.treesNear(0, 0, 500, out)).toHaveLength(3);
  });
  it('treesNear reuses and clears out', () => {
    const out: TreeInstance[] = [];
    w.treesNear(0, -30, 5, out);
    const same = w.treesNear(100, 100, 1, out);
    expect(same).toBe(out);
    expect(out).toHaveLength(0);
  });
  it('rocksNear', () => {
    const out: RockInstance[] = [];
    expect(w.rocksNear(6, -62, 1, out)).toHaveLength(1);
    expect(w.rocksNear(6, -65, 1, out)).toHaveLength(0);
  });
  it('agrees with brute force across bucket edges', () => {
    const trees = Array.from({ length: 200 }, (_, i) => ({ x: ((i * 7919) % 160) - 80, z: -((i * 104729) % 200) }));
    const big = makeTestWorld({ trees });
    const out: TreeInstance[] = [];
    for (let i = 0; i < 100; i++) {
      const x = ((i * 31) % 150) - 75;
      const z = -((i * 17) % 190);
      const r = (i % 5) * 3;
      const brute = big.trees.filter((t) => Math.hypot(t.x - x, t.z - z) <= r + t.trunkRadius).map((t) => t.id).sort();
      expect(big.treesNear(x, z, r, out).map((t) => t.id).sort()).toEqual(brute);
    }
  });
});

describe('pathInfo', () => {
  it('measures along and signed offset, right is positive', () => {
    const w = makeTestWorld({ halfWidth: 8 });
    expect(w.pathInfo(0, -40)).toEqual({ along: 40, offset: 0, halfWidth: 8 });
    expect(w.pathInfo(5, -40).offset).toBeCloseTo(5);
    expect(w.pathInfo(-5, -40).offset).toBeCloseTo(-5);
    expect(w.pathInfo(0, 20).along).toBe(0);
    expect(w.pathInfo(0, -200).along).toBe(100);
  });
  it('follows a hole that heads east', () => {
    const w = makeTestWorld({ basket: { x: 120, z: 0 }, par: 3 });
    expect(w.tees.pro.heading).toBeCloseTo(Math.PI / 2);
    expect(w.pathInfo(60, 0).along).toBeCloseTo(60);
    // Facing east, right of travel is +Z.
    expect(w.pathInfo(60, 4).offset).toBeCloseTo(4);
  });
});

describe('size', () => {
  it('takes a square or a rectangle', () => {
    expect(makeTestWorld({ size: 400 }).bounds).toEqual({ minX: -200, maxX: 200, minZ: -250, maxZ: 150 });
    const r = { minX: -10, maxX: 10, minZ: -120, maxZ: 10 };
    const w = makeTestWorld({ size: r });
    expect(w.bounds).toEqual(r);
    expect(w.grid.cols).toBe(21);
    expect(w.grid.rows).toBe(131);
    expect(w.obAt(11, -50)).toBe(1);
  });
});
