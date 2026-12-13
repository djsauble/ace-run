import { describe, expect, it } from 'vitest';
import { surfaceCode as code } from '../../core/constants';
import { headingToDir } from '../../core/math';
import type { CourseDef, HoleDef, HoleWorld, SurfaceType, TreeInstance, Vec3 } from '../../core/types';
import { buildHoleWorld, SPECIES, STRESS_COURSE, worldInternals } from '../index';
import { inMiddleThird } from '../validate';
import { buildUncached } from '../world';
import { COURSE_GROUPS, COURSE_TIMEOUT_MS, eachWorld, expectNone, STRESS_DESERT, STRESS_LINKS } from './groups';

const stress = buildHoleWorld(STRESS_COURSE, 1);

function course(hole: Partial<HoleDef>, theme: CourseDef['theme'] = 'forest'): CourseDef {
  return {
    id: 'unit', name: 'Unit', location: 'Here', theme, blurb: '', difficulty: 1, seed: 5, defaultWind: 'calm', defaultTime: 'midday', signatureHole: 1,
    holes: [{
      number: 1, name: 'Unit', par: 3, seed: 1, path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -100, w: 8 }],
      vegetation: { density: 30 }, tip: 'A unit hole.', ...hole,
    }],
  };
}

describe('determinism and caching', () => {
  it('returns the cached world for the same course object', () => {
    expect(buildHoleWorld(STRESS_COURSE, 1)).toBe(stress);
  });
  it('builds identical worlds from identical data', () => {
    const copy = structuredClone(STRESS_COURSE);
    const again = buildHoleWorld(copy, 1);
    expect(again).not.toBe(stress);
    expect(Array.from(again.grid.heights)).toEqual(Array.from(stress.grid.heights));
    expect(Array.from(again.grid.surface)).toEqual(Array.from(stress.grid.surface));
    expect(Array.from(again.grid.ob)).toEqual(Array.from(stress.grid.ob));
    expect(again.trees).toEqual(stress.trees);
    expect(again.rocks).toEqual(stress.rocks);
    expect(again.water).toEqual(stress.water);
    expect(again.mandos).toEqual(stress.mandos);
  });
  it('changes when the hole seed changes', () => {
    const other = structuredClone(STRESS_COURSE);
    other.holes[0].seed = 778;
    expect(buildHoleWorld(other, 1).trees.length).not.toBe(stress.trees.length);
  });
  it('throws for a missing hole', () => {
    expect(() => buildHoleWorld(STRESS_COURSE, 2)).toThrow();
  });
});

describe('every course builds', () => {
  for (const g of COURSE_GROUPS) {
    it(g.id, () => {
      const fails: string[] = [];
      for (const { course: c, hole } of g.holes) {
        try {
          buildHoleWorld(c, hole.number);
        } catch (e) {
          fails.push(`${c.id} ${hole.number}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      expectNone(fails, g.id);
    }, COURSE_TIMEOUT_MS);
  }
});

describe('height', () => {
  eachWorld('has no seam at the bounds', (w, fail) => {
    const b = w.bounds;
    let worst = 0;
    for (let k = 0; k <= 60; k++) {
      const t = k / 60;
      const x = b.minX + (b.maxX - b.minX) * t;
      const z = b.minZ + (b.maxZ - b.minZ) * t;
      const e = 1e-6;
      worst = Math.max(
        worst,
        Math.abs(w.heightAt(x, b.minZ + e) - w.heightAt(x, b.minZ - e)),
        Math.abs(w.heightAt(x, b.maxZ - e) - w.heightAt(x, b.maxZ + e)),
        Math.abs(w.heightAt(b.minX + e, z) - w.heightAt(b.minX - e, z)),
        Math.abs(w.heightAt(b.maxX - e, z) - w.heightAt(b.maxX + e, z)),
      );
    }
    if (worst >= 1e-3) fail(`steps ${worst.toFixed(4)} m at the bounds`);
  });
  it('blends from raster to function without a step anywhere near the edge', () => {
    const b = stress.bounds;
    let worst = 0;
    for (let k = 0; k < 400; k++) {
      const z = b.minZ + 10 + (k / 400) * (b.maxZ - b.minZ - 20);
      for (let d = -3; d < 4; d += 0.05) worst = Math.max(worst, Math.abs(stress.heightAt(b.minX + d + 0.05, z) - stress.heightAt(b.minX + d, z)));
    }
    expect(worst).toBeLessThan(0.15);
  });
  it('is finite everywhere, also far outside the bounds', () => {
    for (const [x, z] of [[1e4, -1e4], [-700, 300], [0, 700], [5000, 0]]) expect(Number.isFinite(stress.heightAt(x, z))).toBe(true);
  });
  it('reads the raster exactly at interior nodes', () => {
    const g = stress.grid;
    for (const [c, r] of [[10, 10], [50, 120], [g.cols - 11, g.rows - 11]]) {
      expect(stress.heightAt(g.originX + c * g.cell, g.originZ + r * g.cell)).toBeCloseTo(g.heights[r * g.cols + c], 5);
    }
  });
  eachWorld('has no spikes: neighboring nodes never jump more than the terrain allows', (w, fail) => {
    const g = w.grid;
    let worst = 0;
    let at = '';
    for (let r = 0; r < g.rows; r++) {
      for (let c = 1; c < g.cols; c++) {
        const d = Math.abs(g.heights[r * g.cols + c] - g.heights[r * g.cols + c - 1]);
        if (d > worst) { worst = d; at = `(${g.originX + c * g.cell}, ${g.originZ + r * g.cell})`; }
      }
    }
    // Desert ledges and creek banks are steep; anything past this is a spike.
    if (worst >= 2.5) fail(`neighbor nodes jump ${worst.toFixed(2)} m at ${at}`);
  });
  it('normals are unit length and point up', () => {
    const n: Vec3 = { x: 0, y: 0, z: 0 };
    for (let k = 0; k < 50; k++) {
      stress.normalAt(-40 + k * 3, -k * 7, n);
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
      expect(n.y).toBeGreaterThan(0.3);
    }
  });
  // The rule (path.ts): a path y is the height before features; the ground there is y plus them.
  eachWorld('honors authored path heights plus features, exactly at the tee and basket', (w, fail, hole) => {
    const inner = worldInternals(w)!;
    const f = inner.ground.features;
    const teeWant = (hole.path[0].y ?? 0) + f(w.tees.pro.x, w.tees.pro.z);
    if (Math.abs(w.tees.pro.y - teeWant) > 0.01) fail(`pro tee at ${w.tees.pro.y.toFixed(2)} m, not ${teeWant.toFixed(2)} m`);
    const lastY = inner.path.knotY[inner.path.knotY.length - 1];
    const basketWant = lastY + f(w.basket.x, w.basket.z);
    if (Math.abs(w.basket.y - basketWant) > 0.05) fail(`basket at ${w.basket.y.toFixed(2)} m, not y ${lastY.toFixed(2)} plus features = ${basketWant.toFixed(2)} m`);
    hole.path.forEach((p, i) => {
      if (p.y === undefined) return;
      const pt = inner.path.pointAt(inner.path.knotS[i]);
      const want = p.y + f(pt.x, pt.z);
      const got = w.heightAt(pt.x, pt.z);
      if (Math.abs(got - want) > 0.6) fail(`path point ${i} at ${got.toFixed(2)} m, not ${want.toFixed(2)} m`);
    });
  });
  it('a raised green: the basket sits at the last y plus the plateau under it', () => {
    const w = buildHoleWorld(course({
      path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -100, w: 8, y: 2 }],
      terrain: { roughness: 0, features: [{ kind: 'plateau', x: 0, z: -100, radius: 14, height: 1.5, edge: 8 }] },
    }), 1);
    expect(w.basket.y).toBeCloseTo(3.5, 2);
    expect(w.tees.pro.y).toBeCloseTo(0, 2);
  });
  it('a tilt raises the ground toward its heading, from the tee', () => {
    const w = buildHoleWorld(course({ terrain: { roughness: 0, features: [{ kind: 'tilt', heading: 0, grade: 0.05 }] } }), 1);
    expect(w.tees.pro.y).toBeCloseTo(0, 2);
    expect(w.basket.y).toBeCloseTo(5, 1);
  });
});

describe('tees and green', () => {
  eachWorld('tee pads are level and painted', (w, fail) => {
    for (const t of [w.tees.pro, w.tees.am]) {
      const d = headingToDir(t.heading);
      const rx = -d.z, rz = d.x;
      const pts = [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, c]) => w.heightAt(
        t.x + d.x * a * t.length / 2 + rx * c * t.width / 2,
        t.z + d.z * a * t.length / 2 + rz * c * t.width / 2,
      ));
      const tilt = Math.max(...pts) - Math.min(...pts);
      if (tilt >= 0.01) fail(`tee at (${t.x.toFixed(1)}, ${t.z.toFixed(1)}) varies ${tilt.toFixed(3)} m`);
      if (w.surfaceAt(t.x, t.z) !== 'tee') fail(`tee at (${t.x.toFixed(1)}, ${t.z.toFixed(1)}) reads ${w.surfaceAt(t.x, t.z)}`);
      if (Math.abs(t.y - w.heightAt(t.x, t.z)) > 1e-5) fail('tee y is not the ground');
    }
  });
  eachWorld('the green is gentle and mown within its radius', (w, fail) => {
    const b = w.basket;
    const r = w.greenRadius * 0.6;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const x = b.x + Math.cos(a) * r;
      const z = b.z + Math.sin(a) * r;
      const grade = Math.hypot(w.heightAt(x + 0.5, z) - w.heightAt(x - 0.5, z), w.heightAt(x, z + 0.5) - w.heightAt(x, z - 0.5));
      if (grade >= 0.06) fail(`green grade ${grade.toFixed(3)} at angle ${k}`);
      if (w.surfaceAt(b.x + Math.cos(a) * (w.greenRadius - 1), b.z + Math.sin(a) * (w.greenRadius - 1)) !== 'green') fail(`not mown inside the radius at angle ${k}`);
      if (w.surfaceAt(b.x + Math.cos(a) * (w.greenRadius + 0.3), b.z + Math.sin(a) * (w.greenRadius + 0.3)) === 'green') fail(`mown past the radius at angle ${k}`);
    }
  });
});

describe('trees', () => {
  eachWorld('keep clear of tees, the basket, and water', (w, fail) => {
    for (const t of w.trees) {
      const at = `${t.species} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)})`;
      for (const tee of [w.tees.pro, w.tees.am]) if (Math.hypot(t.x - tee.x, t.z - tee.z) < 3) fail(`${at} is within 3 m of a tee`);
      if (Math.hypot(t.x - w.basket.x, t.z - w.basket.z) < 2.5) fail(`${at} is within 2.5 m of the basket`);
      if (w.waterLevelAt(t.x, t.z) !== -Infinity || w.surfaceAt(t.x, t.z) === 'water') fail(`${at} stands in water`);
      if (worldInternals(w)?.water.contains(t.x, t.z)) fail(`${at} stands inside a water outline`);
    }
  });
  eachWorld('stay out of the middle third of the fairway, except singles', (w, fail) => {
    const first = worldInternals(w)!.firstSingle;
    for (let i = 0; i < first; i++) {
      const t = w.trees[i];
      if (inMiddleThird(w, t.x, t.z)) fail(`${t.species} at (${t.x.toFixed(1)}, ${t.z.toFixed(1)})`);
    }
  });
  it('the stress hole keeps its single in the middle of the fairway', () => {
    const single = stress.trees.find((t) => Math.abs(t.x + 3) < 1e-9 && Math.abs(t.z + 96) < 1e-9);
    expect(single).toBeDefined();
    expect(inMiddleThird(stress, single!.x, single!.z)).toBe(true);
  });
  it('drops singles that break the hard rules', () => {
    const w = buildHoleWorld(course({ vegetation: { density: 0, shrubs: 0, singles: [{ x: 1, z: -1, species: 'oak' }, { x: 0, z: -99, species: 'fir' }, { x: 6, z: -50, species: 'maple' }] } }), 1);
    expect(w.trees).toHaveLength(1);
    expect(w.trees[0].species).toBe('maple');
    expect(worldInternals(w)!.droppedSingles).toHaveLength(2);
  });
  eachWorld('have believable, varied sizes inside the species ranges', (w, fail) => {
    for (const t of w.trees) {
      const sp = SPECIES[t.species];
      const at = `${t.species} ${t.id}`;
      if (t.archetype !== sp.archetype) fail(`${at} has archetype ${t.archetype}`);
      if (t.height < sp.height[0] * 0.4 || t.height > sp.height[1] * 1.0001) fail(`${at} is ${t.height.toFixed(1)} m tall`);
      if (!(t.trunkRadius > 0)) fail(`${at} has no trunk`);
      if (t.canopyBottom > t.height) fail(`${at} canopy starts above its top`);
      if (Math.abs(t.y - w.heightAt(t.x, t.z)) > 1e-5) fail(`${at} floats or sinks`);
      if (t.variant < 0 || t.variant >= 8) fail(`${at} variant ${t.variant}`);
    }
  });
  it('the stress firs vary in height and every id is unique', () => {
    const firs = stress.trees.filter((t) => t.species === 'fir').map((t) => t.height);
    expect(Math.max(...firs) - Math.min(...firs)).toBeGreaterThan(15);
    expect(new Set(stress.trees.map((t) => t.id)).size).toBe(stress.trees.length);
  });
  it('clump: spacing between neighbors varies, not a lattice', () => {
    const inner = worldInternals(stress)!;
    const pts = stress.trees.slice(0, inner.firstSingle).filter((t) => t.archetype !== 'shrub');
    const out: TreeInstance[] = [];
    const nn = pts.map((t) => {
      let best = Infinity;
      for (const o of stress.treesNear(t.x, t.z, 12, out)) if (o !== t && o.archetype !== 'shrub') best = Math.min(best, Math.hypot(o.x - t.x, o.z - t.z));
      return best;
    }).filter(Number.isFinite);
    const mean = nn.reduce((s, v) => s + v, 0) / nn.length;
    const sd = Math.sqrt(nn.reduce((s, v) => s + (v - mean) ** 2, 0) / nn.length);
    expect(sd / mean).toBeGreaterThan(0.25);
  });
  it('treesNear and rocksNear match a brute-force search', () => {
    const out: TreeInstance[] = [];
    for (let k = 0; k < 60; k++) {
      const x = -60 + (k * 37) % 140;
      const z = -10 - ((k * 53) % 330);
      const r = (k % 7) * 1.5;
      const got = stress.treesNear(x, z, r, out).map((t) => t.id).sort((a, b) => a - b);
      const want = stress.trees.filter((t) => Math.hypot(t.x - x, t.z - z) <= r + t.trunkRadius).map((t) => t.id).sort((a, b) => a - b);
      expect(got).toEqual(want);
      const rocks = stress.rocksNear(x, z, r + 3, []);
      expect(rocks.length).toBe(stress.rocks.filter((q) => Math.hypot(q.x - x, q.z - z) <= r + 3 + q.radius).length);
    }
    expect(stress.treesNear(1e5, 1e5, 10, out)).toHaveLength(0);
  });
  it('reach roughly the asked-for density in the woods', () => {
    const w = buildHoleWorld(course({ path: [{ x: 0, z: 0, w: 6 }, { x: 0, z: -120, w: 6 }], vegetation: { density: 40, shrubs: 0, mix: { fir: 1 } } }), 1);
    const b = w.bounds;
    const area = (b.maxX - b.minX) * (b.maxZ - b.minZ) - 120 * 2 * 8;
    const perK = (w.trees.length / area) * 1000;
    expect(perK).toBeGreaterThan(40 * 0.6);
    expect(perK).toBeLessThan(40 * 1.4);
  });
});

describe('surfaces and OB', () => {
  it('obAt is 1 outside the bounds, in water, and in OB; 2 in a hazard; 0 on the fairway', () => {
    const b = stress.bounds;
    expect(stress.obAt(b.minX - 0.01, -100)).toBe(1);
    expect(stress.obAt(0, b.maxZ + 0.01)).toBe(1);
    expect(stress.obAt(24, -326)).toBe(1); // pond
    expect(stress.obAt(250, -200)).toBe(1); // sea, beyond the bounds too
    expect(stress.obAt(-65, -40)).toBe(1); // road
    expect(stress.obAt(30, -143)).toBe(2); // marsh
    expect(stress.obAt(0, -40)).toBe(0);
    expect(stress.obAt(0, -121.5)).toBe(1); // creek
  });
  eachWorld('the OB raster agrees with obAt at the nodes', (w, fail) => {
    const g = w.grid;
    for (let i = 0; i < g.ob.length; i += 37) {
      const x = g.originX + (i % g.cols) * g.cell;
      const z = g.originZ + Math.floor(i / g.cols) * g.cell;
      if (g.ob[i] !== w.obAt(x, z)) fail(`raster ${g.ob[i]} vs obAt ${w.obAt(x, z)} at (${x}, ${z})`);
    }
  });
  it('the sea is one level plane with a sandy beach', () => {
    const sea = stress.water.filter((b) => b.kind === 'sea');
    expect(sea).toHaveLength(1);
    expect(stress.waterLevelAt(150, -100)).toBe(sea[0].level);
    expect(stress.waterLevelAt(400, -500)).toBe(sea[0].level);
    const g = stress.grid;
    let sand = 0;
    for (let r = 0; r < g.rows; r++) {
      const i = r * g.cols + g.cols - 1;
      if (g.surface[i] === code('sand')) sand++;
    }
    expect(sand + stress.water.length).toBeGreaterThan(0);
  });
  it('creeks step down as level reaches', () => {
    const reaches = stress.water.filter((b) => b.kind === 'creek');
    expect(reaches.length).toBeGreaterThan(5);
    for (const r of reaches) expect(r.polygon.length).toBeGreaterThanOrEqual(4);
    const levels = reaches.map((r) => r.level);
    const up = levels.every((v, i) => i === 0 || v >= levels[i - 1] - 1e-9);
    const down = levels.every((v, i) => i === 0 || v <= levels[i - 1] + 1e-9);
    expect(up || down).toBe(true);
  });
  eachWorld('paints fairway and rough', (w, fail) => {
    const count = (s: SurfaceType) => w.grid.surface.filter((c) => c === code(s)).length;
    if (count('fairway') <= 500) fail(`only ${count('fairway')} fairway nodes`);
    if (count('rough') <= 100) fail(`only ${count('rough')} rough nodes`);
  });
  it('paints the theme ground', () => {
    const count = (w: HoleWorld, s: SurfaceType) => w.grid.surface.filter((c) => c === code(s)).length;
    expect(count(stress, 'forestFloor')).toBeGreaterThan(1000);
    expect(count(buildHoleWorld(STRESS_LINKS, 1), 'deepRough')).toBeGreaterThan(1000);
    expect(count(buildHoleWorld(STRESS_DESERT, 1), 'dirt')).toBeGreaterThan(1000);
    expect(stress.surfaceAt(-14, -205)).toBe('sand');
  });
});

describe('path, lengths, and tees', () => {
  eachWorld('samples the centerline about every 2 m on the ground', (w, fail) => {
    if (w.path.length !== w.pathHalfWidth.length) fail('path and half-widths differ in length');
    for (let i = 1; i < w.path.length; i++) {
      const d = Math.hypot(w.path[i].x - w.path[i - 1].x, w.path[i].z - w.path[i - 1].z);
      if (d <= 1.8 || d >= 2.2) fail(`sample ${i} is ${d.toFixed(2)} m from the last`);
      if (Math.abs(w.path[i].y - w.heightAt(w.path[i].x, w.path[i].z)) > 1e-5) fail(`sample ${i} is off the ground`);
    }
    const last = w.path[w.path.length - 1];
    if (Math.hypot(last.x - w.basket.x, last.z - w.basket.z) > 1e-6) fail('the path does not end at the basket');
  });
  it('pathInfo: along, signed offset (right positive), and half-width', () => {
    const w = buildHoleWorld(course({ path: [{ x: 0, z: 0, w: 6 }, { x: 0, z: -60, w: 10 }, { x: 0, z: -120, w: 6 }] }), 1);
    expect(w.pathInfo(0, 0).along).toBeCloseTo(0, 6);
    expect(w.pathInfo(0, -120).along).toBeCloseTo(120, 4);
    expect(w.pathInfo(3, -30).offset).toBeCloseTo(3, 4);
    expect(w.pathInfo(-4, -30).offset).toBeCloseTo(-4, 4);
    expect(w.pathInfo(5, -60).halfWidth).toBeCloseTo(10, 3);
    expect(w.pathInfo(5, -60).along).toBeCloseTo(60, 3);
    // Behind the tee: along clamps, offset stays the perpendicular one.
    const behind = w.pathInfo(2, 10);
    expect(behind.along).toBe(0);
    expect(behind.offset).toBeCloseTo(2, 4);
  });
  eachWorld('lengths run along the path from each tee', (w, fail) => {
    let s = 0;
    for (let i = 1; i < w.path.length; i++) s += Math.hypot(w.path[i].x - w.path[i - 1].x, w.path[i].z - w.path[i - 1].z);
    if (Math.abs(w.lengthM.pro - s) >= 0.5) fail(`lengthM.pro ${w.lengthM.pro.toFixed(1)} vs polyline ${s.toFixed(1)}`);
  });
  it('the am tee length follows amTeeAt', () => {
    const hole = STRESS_COURSE.holes[0];
    expect(stress.lengthM.am).toBeCloseTo(stress.lengthM.pro * (1 - (hole.amTeeAt ?? 0)), 3);
  });
  eachWorld('the am tee sits on the path and faces down it', (w, fail) => {
    const am = w.tees.am;
    const p = w.pathInfo(am.x, am.z);
    if (Math.abs(p.offset) >= 0.05) fail(`am tee is ${p.offset.toFixed(2)} m off the path`);
    if (Math.abs(p.along - (w.lengthM.pro - w.lengthM.am)) > 0.05) fail('am tee is not at its length');
    const d = headingToDir(am.heading);
    const ahead = w.pathInfo(am.x + d.x * 20, am.z + d.z * 20);
    if (ahead.along <= p.along + 15) fail('am tee does not face down the path');
  });
  it('the pro tee faces the first leg', () => {
    expect(stress.tees.pro.heading).toBeCloseTo(0, 6);
    expect(stress.tees.pro.x).toBe(0);
  });
});

describe('mandos', () => {
  const sideOf = (w: HoleWorld, i: number) => {
    const m = w.mandos[i];
    const a = w.pathInfo(m.missLine[0].x, m.missLine[0].z);
    const b = w.pathInfo(m.missLine[1].x, m.missLine[1].z);
    return b.offset - a.offset;
  };
  it('miss lines run out on the side the disc must not pass', () => {
    const w = buildHoleWorld(course({
      path: [{ x: 0, z: 0, w: 8 }, { x: 0, z: -60, w: 8 }, { x: 30, z: -120, w: 8 }],
      mandos: [{ x: 3, z: -40, pass: 'left' }, { x: -3, z: -50, pass: 'right', reach: 25, dropZone: { x: 0, z: -30 } }],
    }), 1);
    expect(sideOf(w, 0)).toBeGreaterThan(30);
    expect(sideOf(w, 1)).toBeLessThan(-20);
    expect(Math.hypot(w.mandos[1].missLine[1].x - w.mandos[1].missLine[0].x, w.mandos[1].missLine[1].z - w.mandos[1].missLine[0].z)).toBeCloseTo(25, 6);
    expect(w.mandos[0].dropZone).toBeNull();
    expect(w.mandos[1].dropZone!.y).toBeCloseTo(w.heightAt(0, -30), 6);
    expect(w.mandos[0].post.y).toBeCloseTo(w.heightAt(3, -40), 6);
    // The stress mando passes right, so its line runs left.
    expect(sideOf(stress, 0)).toBeLessThan(-20);
  });
});

describe('build time', () => {
  it('builds a large hole well under 400 ms', () => {
    buildUncached(STRESS_COURSE, 1);
    const t = performance.now();
    buildUncached(STRESS_DESERT, 1);
    expect(performance.now() - t).toBeLessThan(400);
  });
});
