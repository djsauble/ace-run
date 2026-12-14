import { describe, expect, it } from 'vitest';
import type { HoleWorld } from '../../../core/types';
import { buildHoleWorld, stressCourse } from '../../../course';
import { courseById } from '../../../courses';
import { THEME_GROUND } from '../layers';
import { isMarshRegion, MARSH_INSET, marshField, placeMarshTufts, POOL_INSET, sampleField, TUFT_STRIDE } from '../marsh';

const saltmarsh = buildHoleWorld(courseById('saltgrass-links'), 16);
const stress = buildHoleWorld(stressCourse('forest'), 1);
const arroyo = buildHoleWorld(courseById('copper-mesa'), 3);

function tufts(w: HoleWorld) {
  const f = marshField(w)!;
  const d = placeMarshTufts(w, f, THEME_GROUND[w.theme].marsh.tufts);
  const out: { x: number; y: number; z: number; h: number }[] = [];
  for (let i = 0; i < d.length; i += TUFT_STRIDE) out.push({ x: d[i], y: d[i + 1], z: d[i + 2], h: d[i + 3] });
  return { f, out };
}

describe('marsh hazards', () => {
  it('goes by the region label, not the hole', () => {
    const r = (label: string, kind: 'hazard' | 'ob' = 'hazard') => ({ kind, label, polygon: [] });
    for (const l of ['Saltmarsh', 'Marsh', 'Cattail bog', 'Swamp', 'Wetlands', 'Reedbed']) expect(isMarshRegion(r(l))).toBe(true);
    for (const l of ['Arroyo', 'Hardpan wash', 'Side wash', 'Hazard', 'Marshall Field lot']) expect(isMarshRegion(r(l))).toBe(false);
    expect(isMarshRegion(r('Marsh', 'ob'))).toBe(false);
    expect(marshField(saltmarsh)).not.toBeNull();
    expect(marshField(stress)).not.toBeNull();
    // A dry wash keeps the ground it had.
    expect(marshField(arroyo)).toBeNull();
  });

  it('stays inside the hazard and off short grass, pads, and water', () => {
    for (const w of [saltmarsh, stress]) {
      const f = marshField(w)!;
      const g = w.grid;
      for (let i = 0; i < f.weight.length; i++) {
        if (f.weight[i] <= 0) continue;
        expect(g.ob[i]).toBe(2);
        expect(['fairway', 'green', 'tee', 'water']).not.toContain(w.surfaceAt(g.originX + (i % g.cols) * g.cell, g.originZ + Math.floor(i / g.cols) * g.cell));
      }
    }
  });

  it('leaves the painted line outside a soft edge and keeps pools shallow skims inside the marsh', () => {
    const f = marshField(saltmarsh)!;
    let full = 0;
    let pooled = 0;
    for (let i = 0; i < f.weight.length; i++) {
      expect(f.pool[i]).toBeLessThanOrEqual(1);
      if (f.pool[i] > 0) expect(f.weight[i]).toBeGreaterThanOrEqual(0.5);
      if (f.weight[i] > 0.5) full++;
      if (f.pool[i] > 0.5) pooled++;
    }
    // Most of the marsh is sward a disc lies on; standing water in its low spots, not a lake.
    expect(pooled / full).toBeGreaterThan(0.06);
    expect(pooled / full).toBeLessThan(0.35);
    // On the line itself the marsh has not begun.
    const reg = saltmarsh.obRegions.find(isMarshRegion)!;
    for (const p of reg.polygon) expect(sampleField(saltmarsh, f.weight, p.x, p.z)).toBeLessThan(0.35);
  });

  it('places the same tussocks every time, densely, inside the hazard, out of pools and water, off the fairway', () => {
    expect(Array.from(tufts(saltmarsh).out.map((t) => t.x))).toEqual(tufts(saltmarsh).out.map((t) => t.x));
    for (const w of [saltmarsh, stress]) {
      const { f, out } = tufts(w);
      const look = THEME_GROUND[w.theme].marsh.tufts;
      let area = 0;
      for (let i = 0; i < f.weight.length; i++) if (f.weight[i] > 0.5) area += w.grid.cell * w.grid.cell;
      // Clearly denser than the dune rough's scattered blades: a tussock every few square meters.
      expect(out.length / area).toBeGreaterThan(0.2);
      for (const t of out) {
        expect(w.obAt(t.x, t.z)).toBe(2);
        expect(w.waterLevelAt(t.x, t.z)).toBe(-Infinity);
        expect(['fairway', 'green', 'tee', 'water']).not.toContain(w.surfaceAt(t.x, t.z));
        expect(sampleField(w, f.pool, t.x, t.z)).toBeLessThanOrEqual(0.3);
        expect(sampleField(w, f.weight, t.x, t.z)).toBeGreaterThan(0.3);
        expect(t.h).toBeGreaterThan(look.height[0] * 0.6);
        expect(t.h).toBeLessThanOrEqual(look.height[1] + 1e-6);
        expect(Math.abs(t.y - w.heightAt(t.x, t.z))).toBeLessThan(0.5);
      }
    }
  });

  it('grows in over several meters and keeps standing water level and clear of the stakes', () => {
    const w = saltmarsh;
    const f = marshField(w)!;
    const g = w.grid;
    const reg = w.obRegions.find(isMarshRegion)!;
    const toLine = (x: number, z: number) => {
      let m = Infinity;
      const p = reg.polygon;
      for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const a = p[j], b = p[i];
        const dx = b.x - a.x, dz = b.z - a.z;
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
        m = Math.min(m, Math.hypot(x - a.x - t * dx, z - a.z - t * dz));
      }
      return m;
    };
    let ramp = 0;
    let maxStep = 0;
    for (let i = 0; i < f.weight.length; i++) {
      const c = i % g.cols;
      const x = g.originX + c * g.cell;
      const z = g.originZ + Math.floor(i / g.cols) * g.cell;
      if (f.weight[i] > 0.05 && f.weight[i] < 0.95) ramp++;
      if (f.pool[i] > 0.05) expect(toLine(x, z)).toBeGreaterThanOrEqual(POOL_INSET - 0.75);
      if (f.pool[i] <= 0.5) continue;
      // Neighbors under the same pool sit within a few centimeters of each other.
      if (c + 1 < g.cols && f.pool[i + 1] > 0.5) maxStep = Math.max(maxStep, Math.abs(g.heights[i + 1] - g.heights[i]));
      if (i + g.cols < f.pool.length && f.pool[i + g.cols] > 0.5) maxStep = Math.max(maxStep, Math.abs(g.heights[i + g.cols] - g.heights[i]));
    }
    expect(maxStep).toBeLessThan(0.1 * g.cell);
    // A band several meters wide all round, not a cut-out: a good share of the marsh is in it.
    expect(MARSH_INSET).toBeGreaterThanOrEqual(5);
    let inside = 0;
    for (let i = 0; i < f.weight.length; i++) if (f.weight[i] > 0) inside++;
    expect(ramp / inside).toBeGreaterThan(0.15);
  });
});
