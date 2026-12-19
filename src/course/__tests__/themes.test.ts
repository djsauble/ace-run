import { describe, expect, it } from 'vitest';
import { SURFACE_TYPES, surfaceCode } from '../../core/constants';
import type { CourseDef, HoleDef, SurfaceType, ThemeId } from '../../core/types';
import { buildHoleWorld, worldInternals } from '../index';
import { buildPaving, PAVING_SHOULDER_M } from '../paving';
import { buildGround, makeRelief, newGroundSample } from '../terrain';
import { buildPath } from '../path';
import { COURSE_TIMEOUT_MS, STRESS_HIGHLANDS, STRESS_URBAN } from './groups';

function course(theme: ThemeId, hole: Partial<HoleDef> = {}): CourseDef {
  return {
    id: `theme-${theme}`, name: 'T', location: 'Here', theme, blurb: '', difficulty: 1, seed: 17, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1,
    holes: [{
      number: 1, name: 'T', par: 4, seed: 4, path: [{ x: 0, z: 0, w: 12 }, { x: 10, z: -90, w: 12 }, { x: 0, z: -190, w: 12 }],
      vegetation: { density: 6 }, tip: 'A theme hole.', ...hole,
    }],
  };
}

/** Peak-to-trough and steepest 1 m grade of a field over a 600 m square. */
function stats(f: (x: number, z: number) => number): { range: number; grade: number } {
  let lo = Infinity, hi = -Infinity, grade = 0;
  for (let x = -300; x <= 300; x += 3) {
    for (let z = -300; z <= 300; z += 3) {
      const v = f(x, z);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
      grade = Math.max(grade, Math.hypot(f(x + 1, z) - v, f(x, z + 1) - v));
    }
  }
  return { range: hi - lo, grade };
}

describe('theme relief', () => {
  it('urban: level lawns, only a broad gentle swell', () => {
    for (const seed of [1, 2, 3]) {
      const r = makeRelief('urban', seed);
      const m = stats(r.macro);
      expect(m.range).toBeGreaterThan(0.5);
      expect(m.range).toBeLessThan(1.3);
      expect(m.grade).toBeLessThan(0.05);
      expect(stats(r.micro).range).toBe(0);
      expect(r.wash(10, 10)).toBe(0);
      expect(r.rough).toBeUndefined();
    }
  });
  it('highlands: broad ridges and knolls, and peat hags', () => {
    for (const seed of [1, 2, 3]) {
      const r = makeRelief('highlands', seed);
      const m = stats(r.macro);
      expect(m.range).toBeGreaterThan(6);
      expect(m.range).toBeLessThan(14);
      // Softer than the links dunes.
      expect(m.grade).toBeLessThan(stats(makeRelief('links', seed).macro).grade);
      const hags = stats((x, z) => r.rough!(x, z));
      expect(hags.range).toBeGreaterThan(0.2);
      expect(hags.range).toBeLessThan(0.5);
    }
  });
  it('peat hags stay off the fairway', () => {
    const hole = course('highlands').holes[0];
    const path = buildPath(hole);
    const relief = { macro: () => 0, micro: () => 0, wash: () => 0, rough: () => 1 };
    const g = buildGround({ path, relief, features: () => 0, roughness: 1, fairwayRelief: 0.14 });
    const s = newGroundSample();
    const flatG = buildGround({ path, relief: { ...relief, rough: undefined }, features: () => 0, roughness: 1, fairwayRelief: 0.14 });
    const lift = (x: number, z: number) => g.raw(x, z, s).h - flatG.raw(x, z, newGroundSample()).h;
    expect(lift(path.x[40], path.z[40])).toBe(0);
    expect(lift(path.x[40] + 11, path.z[40])).toBe(0);
    expect(lift(path.x[40] + 30, path.z[40])).toBeCloseTo(1, 9);
  });
});

describe('theme ground', () => {
  const count = (w: ReturnType<typeof buildHoleWorld>, s: SurfaceType) => w.grid.surface.filter((c) => c === surfaceCode(s)).length;
  it('urban: park grass off the fairway, no rock, sand, or dirt of its own', () => {
    const w = buildHoleWorld(course('urban', { terrain: { roughness: 2, features: [{ kind: 'mound', x: 40, z: -80, radius: 20, height: 6 }] } }), 1);
    expect(count(w, 'rough')).toBeGreaterThan(20000);
    for (const s of ['deepRough', 'forestFloor', 'dirt', 'sand', 'rock'] as const) expect(count(w, s), s).toBe(0);
  }, COURSE_TIMEOUT_MS);
  it('highlands: heather off the fairway, rock on steep ground and round every boulder', () => {
    const w = buildHoleWorld(course('highlands', {
      terrain: { roughness: 1.5, features: [{ kind: 'ridge', x1: 40, z1: 0, x2: 40, z2: -190, width: 30, height: 14 }] },
    }), 1);
    const inner = worldInternals(w)!;
    expect(count(w, 'deepRough')).toBeGreaterThan(count(w, 'rough'));
    for (const s of ['forestFloor', 'dirt', 'sand'] as const) expect(count(w, s), s).toBe(0);
    const g = w.grid;
    // Steep ground is rock.
    let steep = 0;
    let steepRock = 0;
    for (let i = 0; i < g.surface.length; i++) {
      if (inner.slope[i] > inner.theme.rockSlopeDeg + 4) {
        steep++;
        if (inner.under[i] === surfaceCode('rock')) steepRock++;
      }
    }
    expect(steep).toBeGreaterThan(20);
    expect(steepRock).toBe(steep);
    // Each loose boulder off the fairway sits in its own bed of rock.
    expect(w.rocks.length).toBeGreaterThan(10);
    for (const r of w.rocks) {
      const c = Math.round((r.x - g.originX) / g.cell);
      const row = Math.round((r.z - g.originZ) / g.cell);
      const s = SURFACE_TYPES[inner.under[row * g.cols + c]];
      expect(s === 'rock' || s === 'fairway', `boulder at (${r.x.toFixed(1)}, ${r.z.toFixed(1)}) on ${s}`).toBe(true);
    }
  }, COURSE_TIMEOUT_MS);
  it('a hole that knows its mowing: long grass where the mask says, short elsewhere, the lane always mown', () => {
    // The west half of everything is unmown.
    const cols = 200, rows = 300;
    const mask = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols / 2; c++) mask[r * cols + c] = 1;
    const w = buildHoleWorld(course('savanna', { vegetation: { density: 0, shrubs: 0 }, unmown: { x: -100, z: -250, angle: 0, cell: 1, cols, rows, mask } }), 1);
    // Far off the lane on each side, beyond any rough band.
    expect(w.surfaceAt(-40, -100)).toBe('deepRough');
    expect(w.surfaceAt(55, -100)).toBe('rough');
    // The lane is mown through the long grass.
    expect(w.surfaceAt(-2, -45)).toBe('fairway');
    // Without a mask the meadow starts past the rough band on both sides.
    const plain = buildHoleWorld(course('savanna', { vegetation: { density: 0, shrubs: 0 } }), 1);
    expect(plain.surfaceAt(55, -100)).toBe('deepRough');
    expect(plain.surfaceAt(-40, -100)).toBe('deepRough');
  }, COURSE_TIMEOUT_MS);
  it('in the oak grove the mower leaves long grass round each trunk', () => {
    const w = buildHoleWorld(course('savanna', { vegetation: { density: 0, shrubs: 0, singles: [{ x: 30, z: -60, species: 'garry' }] }, unmown: { x: -100, z: -250, angle: 0, cell: 1, cols: 2, rows: 2, mask: [0, 0, 0, 0] } }), 1);
    expect(w.surfaceAt(30, -60)).toBe('deepRough');
    expect(w.surfaceAt(36, -60)).toBe('rough');
  }, COURSE_TIMEOUT_MS);
  it('every theme builds with its own ground, none borrowed', () => {
    const off: Record<ThemeId, SurfaceType> = { forest: 'forestFloor', links: 'deepRough', desert: 'dirt', urban: 'rough', highlands: 'deepRough', savanna: 'deepRough' };
    for (const theme of Object.keys(off) as ThemeId[]) {
      const w = buildHoleWorld(course(theme), 1);
      const inner = worldInternals(w)!;
      // Most ground past the rough band is the theme's own.
      let out = 0;
      let own = 0;
      for (let i = 0; i < inner.under.length; i++) {
        if (inner.roughMargin[i] <= 2) continue;
        out++;
        if (inner.under[i] === surfaceCode(off[theme])) own++;
      }
      expect(own / out, theme).toBeGreaterThan(0.6);
    }
  }, COURSE_TIMEOUT_MS);
});

describe('paving', () => {
  const strip = { path: [{ x: -40, z: -60 }, { x: 0, z: -64 }, { x: 40, z: -56 }], width: 3 };
  it('margin: square ends, round joins, exact edges', () => {
    const p = buildPaving([strip], () => 0)!;
    expect(p.margin(-20, -62)).toBeCloseTo(-1.5, 9);
    // Square end: past the end on the line, the margin is the distance past it.
    const d = { x: 40 / Math.hypot(40, 4), z: -4 / Math.hypot(40, 4) };
    expect(p.margin(-40 - d.x * 0.5, -60 - d.z * 0.5)).toBeCloseTo(0.5, 9);
    expect(p.margin(-40 - d.x * 0.5 + d.z * 1.4, -60 - d.z * 0.5 - d.x * 1.4)).toBeCloseTo(0.5, 9);
    expect(p.margin(5, 200, 4)).toBe(4);
    expect(buildPaving([], () => 0)).toBeNull();
    expect(buildPaving([{ path: [{ x: 0, z: 0 }], width: 2 }], () => 0)).toBeNull();
  });
  it('paints path over its width with clean edges, even across the fairway', () => {
    const w = buildHoleWorld(STRESS_URBAN, 1);
    const inner = worldInternals(w)!;
    const g = w.grid;
    const pm = inner.pavingMargin!;
    let on = 0;
    for (let i = 0; i < pm.length; i++) {
      if (pm[i] <= 0) {
        on++;
        expect(inner.under[i]).toBe(surfaceCode('path'));
      } else if (pm[i] > 0.01 && w.walls.every((b) => Math.hypot(b.x - (g.originX + (i % g.cols)), b.z - (g.originZ + Math.floor(i / g.cols))) > 4)) {
        expect(inner.under[i]).not.toBe(surfaceCode('path'));
      }
    }
    expect(on).toBeGreaterThan(200);
    // surfaceAt is exact at the edge, and the strip crosses the fairway.
    // The stress strip's first leg runs (-45, -70) to (0, -74).
    const x = -20;
    const z0 = -70 - (4 * 25) / 45;
    expect(w.surfaceAt(x, z0 + 1.45)).toBe('path');
    expect(w.surfaceAt(x, z0 + 1.6)).not.toBe('path');
    expect(w.surfaceAt(1, -74 + 1.4)).toBe('path');
    expect(w.pathInfo(1, -72.6).offset).toBeLessThan(w.pathInfo(1, -72.6).halfWidth);
  }, COURSE_TIMEOUT_MS);
  it('levels the ground across its width, not along it', () => {
    // A hole on a steep cross slope, paved straight down the slope's fall line and across it.
    const tilt = { kind: 'tilt' as const, heading: Math.PI / 2, grade: 0.12 };
    const build = (paving: HoleDef['paving']) => buildHoleWorld(course('urban', { terrain: { roughness: 1, features: [tilt] }, paving }), 1);
    const across = [{ path: [{ x: -40, z: -40 }, { x: 40, z: -40 }], width: 4 }];
    const down = [{ path: [{ x: -30, z: -10 }, { x: -30, z: -150 }], width: 4 }];
    const w = build([...across, ...down]);
    const bare = build(undefined);
    // Down the hole: the strip runs along z, so its sides are at x ± 2 and must match.
    for (let z = -30; z >= -130; z -= 10) {
      const lean = w.heightAt(-28, z) - w.heightAt(-32, z);
      expect(Math.abs(lean), `z ${z}`).toBeLessThan(0.05);
      expect(Math.abs(bare.heightAt(-28, z) - bare.heightAt(-32, z))).toBeGreaterThan(0.3);
    }
    // Across the slope: it still climbs along its length.
    expect(w.heightAt(30, -40) - w.heightAt(-30, -40)).toBeGreaterThan(5);
    for (let x = -30; x <= 30; x += 10) expect(Math.abs(w.heightAt(x, -38) - w.heightAt(x, -42))).toBeLessThan(0.05);
    // And past its shoulder the ground is its own again.
    const off = 2 + PAVING_SHOULDER_M + 0.5;
    expect(w.heightAt(-30 + off + 1, -90)).toBeCloseTo(bare.heightAt(-30 + off + 1, -90), 6);
  }, COURSE_TIMEOUT_MS);
  it('keeps the scatter off the paving', () => {
    for (const c of [STRESS_URBAN, STRESS_HIGHLANDS]) {
      const w = buildHoleWorld(c, 1);
      const inner = worldInternals(w)!;
      for (let i = 0; i < inner.firstSingle; i++) {
        const t = w.trees[i];
        expect(inner.paving!.margin(t.x, t.z), `${t.species} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)})`).toBeGreaterThan(t.trunkRadius);
      }
      for (const r of w.rocks.slice(c.holes[0].rocks?.length ?? 0)) expect(inner.paving!.margin(r.x, r.z)).toBeGreaterThan(r.radius);
    }
  }, COURSE_TIMEOUT_MS);
  it('the highlands stress hole has its gravel strip too', () => {
    const w = buildHoleWorld(STRESS_HIGHLANDS, 1);
    expect(w.surfaceAt(-20, -70 - (4 * 25) / 45)).toBe('path');
  }, COURSE_TIMEOUT_MS);
});
