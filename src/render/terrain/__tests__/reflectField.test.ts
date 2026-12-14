import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { courseById } from '../../../courses';
import { HORIZON_CELL, HORIZON_DIRS, horizonMap, OPEN_UNDERSIDE, reflectField } from '../reflectField';

const pond = buildHoleWorld(courseById('cedar-hollow'), 16);

describe('reflection field', () => {
  const f = reflectField(pond);
  const at = (x: number, z: number) => {
    const c = Math.round((x - f.originX) / f.cell);
    const r = Math.round((z - f.originZ) / f.cell);
    const o = (r * f.cols + c) * 4;
    return { top: f.data[o], under: f.data[o + 1], ground: f.data[o + 2], tone: f.data[o + 3] };
  };

  it('covers the grid with ordered heights: ground, then a crown\'s underside, then its top', () => {
    const g = pond.grid;
    expect((f.cols - 1) * f.cell).toBeGreaterThanOrEqual((g.cols - 1) * g.cell);
    expect((f.rows - 1) * f.cell).toBeGreaterThanOrEqual((g.rows - 1) * g.cell);
    let open = 0;
    let bare = 0;
    for (let i = 0; i < f.cols * f.rows; i++) {
      const [top, under, ground, tone] = [f.data[i * 4], f.data[i * 4 + 1], f.data[i * 4 + 2], f.data[i * 4 + 3]];
      expect(Number.isFinite(top) && Number.isFinite(under) && Number.isFinite(ground)).toBe(true);
      expect(under).toBeGreaterThanOrEqual(ground - 1e-4);
      // A crown spans its underside to its top; open ground has its underside far overhead.
      if (top > ground + 1e-4) expect(top).toBeGreaterThanOrEqual(under - 1e-4);
      else {
        bare++;
        if (Math.abs(under - ground - OPEN_UNDERSIDE) < 1e-3) open++;
      }
      expect(tone).toBeGreaterThanOrEqual(0);
      expect(tone).toBeLessThan(1);
    }
    expect(open).toBeGreaterThan(bare * 0.95);
  });

  it('stands each crown over its tree and keeps open water open', () => {
    const tall = pond.trees.filter((t) => t.archetype !== 'snag' && t.height > 8 && t.canopyRadius > 1.5).slice(0, 25);
    expect(tall.length).toBeGreaterThan(5);
    const highest = Math.max(...pond.trees.map((t) => t.y + t.height));
    for (const t of tall) {
      const c = at(t.x, t.z);
      // Its own crown at least; a taller neighbor's may overhang it.
      expect(c.top).toBeGreaterThan(t.y + t.canopyBottom);
      expect(c.top).toBeLessThanOrEqual(highest + 1e-3);
    }
    const body = pond.water[0];
    let cx = 0, cz = 0;
    for (const p of body.polygon) { cx += p.x; cz += p.z; }
    const mid = at(cx / body.polygon.length, cz / body.polygon.length);
    expect(mid.top).toBeLessThan(body.level);
  });

});

describe('horizon map', () => {
  const field = reflectField(pond);
  const map = horizonMap(pond, 6, field)!;
  const n = map.cols * map.rows;
  const node = (x: number, z: number) => Math.round((z - map.originZ) / map.cell) * map.cols + Math.round((x - map.originX) / map.cell);
  const at = (i: number, k: number) => {
    const o = (k * n + i) * 4;
    return { bank: map.data[o], under: map.data[o + 1], top: map.data[o + 2], first: map.data[o + 3] };
  };
  const body = pond.water[0];
  const inside = (x: number, z: number) => {
    let c = false;
    const p = body.polygon;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if (p[i].z > z !== p[j].z > z && x < ((p[j].x - p[i].x) * (z - p[i].z)) / (p[j].z - p[i].z) + p[i].x) c = !c;
    }
    return c;
  };

  it('covers every pond node with ordered skylines: bank, the gap under the crowns, the tree line', () => {
    expect(map.cell).toBe(HORIZON_CELL);
    expect(map.dirs).toBe(HORIZON_DIRS);
    expect(map.data.length).toBe(n * map.dirs * 4);
    let nodes = 0;
    for (let i = 0; i < n; i++) {
      const x = map.originX + (i % map.cols) * map.cell;
      const z = map.originZ + Math.floor(i / map.cols) * map.cell;
      if (!inside(x, z)) continue;
      nodes++;
      for (let k = 0; k < map.dirs; k++) {
        const h = at(i, k);
        expect(Number.isFinite(h.bank) && Number.isFinite(h.under) && Number.isFinite(h.top)).toBe(true);
        expect(h.under).toBeGreaterThanOrEqual(h.bank - 1e-6);
        expect(h.top).toBeGreaterThanOrEqual(h.under - 1e-6);
        expect(h.first).toBeGreaterThan(0);
      }
    }
    expect(nodes).toBeGreaterThan(50);
  });

  it('sees a tall tree on the shore at about its real elevation', () => {
    let cx = 0, cz = 0;
    for (const p of body.polygon) { cx += p.x; cz += p.z; }
    cx /= body.polygon.length;
    cz /= body.polygon.length;
    const i = node(cx, cz);
    const tall = pond.trees
      .filter((t) => t.archetype !== 'snag' && t.archetype !== 'shrub' && t.height > 10)
      .map((t) => ({ t, d: Math.hypot(t.x - cx, t.z - cz) }))
      .filter((e) => e.d > 15 && e.d < 60)
      .sort((a, b) => a.d - b.d)[0];
    expect(tall).toBeDefined();
    const { t, d } = tall;
    const a = Math.atan2(t.z - cz, t.x - cx);
    const k = Math.round(((a + Math.PI) / (2 * Math.PI)) * map.dirs) % map.dirs;
    const expected = (t.y + t.height - body.level) / d;
    // Nearest-node reads and a direction a few degrees off still catch most of the crown.
    expect(at(i, k).top).toBeGreaterThan(expected * 0.6);
    // And the sky is open well above the tallest crown anywhere on the hole.
    const highest = Math.max(...pond.trees.map((tr) => tr.y + tr.height));
    for (let kk = 0; kk < map.dirs; kk++) expect(at(i, kk).top).toBeLessThan((highest - body.level) / 1.5 + 1e-3);
  });

  it('gives every reach of a narrow creek nodes to read', () => {
    const creeks = buildHoleWorld(courseById('cedar-hollow'), 17);
    const m = horizonMap(creeks, 6)!;
    const cn = m.cols * m.rows;
    let missing = 0;
    let total = 0;
    for (const b of creeks.water) {
      for (let v = 0; v < b.polygon.length; v += 3) {
        const p = b.polygon[v];
        total++;
        // Bilinear filtering reads the four nodes around a point; at least one must hold a horizon.
        const c0 = Math.floor((p.x - m.originX) / m.cell);
        const r0 = Math.floor((p.z - m.originZ) / m.cell);
        let ok = false;
        for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const i = (r0 + dr) * m.cols + (c0 + dc);
          if (m.data[i * 4 + 3] > 0) ok = true;
        }
        if (!ok) missing++;
      }
    }
    expect(cn).toBeGreaterThan(0);
    expect(missing).toBe(0);
    expect(total).toBeGreaterThan(20);
  });

  it('sees a creek\'s banks where it runs on past the hole\'s ground', () => {
    const w = buildHoleWorld(courseById('cedar-hollow'), 11);
    const m = horizonMap(w, 6)!;
    const cn = m.cols * m.rows;
    let past = 0;
    let banked = 0;
    for (let i = 0; i < cn; i++) {
      const x = m.originX + (i % m.cols) * m.cell;
      const z = m.originZ + Math.floor(i / m.cols) * m.cell;
      if (x > w.grid.originX - 4 || !Number.isFinite(w.waterLevelAt(x, z))) continue;
      past++;
      let best = 0;
      for (let k = 0; k < m.dirs; k++) best = Math.max(best, m.data[(k * cn + i) * 4]);
      if (best > 0.05) banked++;
    }
    expect(past).toBeGreaterThan(50);
    expect(banked / past).toBeGreaterThan(0.9);
  });

  it('keeps a pond\'s far skyline whatever the ground past the hole does', () => {
    const raised = { ...pond, heightAt: () => 1000 };
    const a = horizonMap(pond, 6, field)!;
    const b = horizonMap(raised, 6, field)!;
    expect(Array.from(b.data)).toEqual(Array.from(a.data));
  });

  it('leaves out the sea and dry holes', () => {
    const sea = buildHoleWorld(courseById('saltgrass-links'), 17);
    expect(sea.water.length).toBeGreaterThan(0);
    expect(sea.water.every((w) => w.kind === 'sea')).toBe(true);
    expect(horizonMap(sea, 0)).toBeNull();
    const dry = buildHoleWorld(courseById('cedar-hollow'), 1);
    expect(dry.water.length).toBe(0);
    expect(horizonMap(dry, 6)).toBeNull();
  });

  it('stands a far skyline past the hole only where the theme has one', () => {
    const open = horizonMap(pond, 0, field)!;
    let higher = 0;
    for (let i = 0; i < map.data.length; i += 4) {
      expect(map.data[i + 2]).toBeGreaterThanOrEqual(open.data[i + 2] - 1e-6);
      if (map.data[i + 2] > open.data[i + 2] + 1e-6) higher++;
    }
    expect(higher).toBeGreaterThan(0);
  });
});
