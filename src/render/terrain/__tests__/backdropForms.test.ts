import { describe, expect, it } from 'vitest';
import { createNoise2D } from '../../../core/noise';
import { createRng, hashSeed } from '../../../core/rng';
import {
  DEG, FAR_BLANK, FAR_HILL, FAR_ROOF, FAR_TREES, FAR_WALL, coastTurns, degDelta, headlandAt, islandAt, loopNoise, makeMesas, makeMoor, makeTown,
  mesaAt, mesaColumn, ringColumns, type FarItem, type FarPiece, type Headland, type Island, type Mesa,
} from '../backdropForms';

const noise = createNoise2D(7);
const rough = (u: number) => 0.65 * noise(u, 1.3) + 0.35 * noise(u * 2.7, 5.9);
const flat = () => 0;
const opts = { hMin: 4, hMax: 7, wMin: 2.5, wMax: 8, buttes: 0.3, spires: 0.6 };
// The game's three rock layers, far to near.
const LAYERS = [
  { hMin: 1.1, hMax: 2.4, wMin: 2.5, wMax: 10, buttes: 0.2, spires: 0.35 },
  { hMin: 2.2, hMax: 3.8, wMin: 1.5, wMax: 6.5, buttes: 0.35, spires: 0.5 },
  { hMin: 4.2, hMax: 7.2, wMin: 2.5, wMax: 8, buttes: 0.3, spires: 0.6 },
];
/** One pixel at the game's 50 degree field of view on a 1080-line screen, in degrees. */
const PX = 50 / 1080;

/** The silhouette of one form alone, sampled every 0.02 degrees across its whole reach. */
function profile(m: Mesa): { x: number; el: number }[] {
  const out: { x: number; el: number }[] = [];
  const reach = Math.max(m.wl, m.wr) + m.h * (1.5 + m.talus) + Math.max(m.left.bench, m.right.bench);
  for (let x = -reach; x <= reach; x += 0.02) {
    const r = mesaAt(m, x, rough);
    if (r) out.push({ x, el: r.el });
  }
  return out;
}

describe('mesa profiles', () => {
  it('builds the same skyline from the same seed', () => {
    const a = makeMesas(createRng(11), 6, opts);
    const b = makeMesas(createRng(11), 6, opts);
    expect(a).toEqual(b);
    const az = Array.from({ length: 200 }, (_, i) => (i / 200) * Math.PI * 2);
    expect(az.map((x) => mesaColumn(a, x, rough).el)).toEqual(az.map((x) => mesaColumn(b, x, rough).el));
  });

  it('gives no form a flat top or plumb sides', () => {
    const forms = makeMesas(createRng(3), 30, opts).filter((m) => m.kind === 'mesa' || m.kind === 'butte');
    expect(forms.length).toBeGreaterThan(20);
    for (const m of forms) {
      const p = profile(m);
      const cap = p.filter((s) => Math.abs(s.x) < Math.min(m.wl, m.wr) * 0.8);
      const els = cap.map((s) => s.el);
      // The top swells, steps, and notches: it is never a level line.
      expect(Math.max(...els) - Math.min(...els)).toBeGreaterThan(m.h * 0.03);
      // From the rim to the plain the form spreads well past its top: walls lean and talus fans out.
      const spread = p[p.length - 1].x - p[0].x;
      expect(spread).toBeGreaterThan(m.wl + m.wr + m.h * 0.4);
      // Its foot reaches the plain on both sides.
      expect(p[0].el).toBeLessThan(m.h * 0.1);
      expect(p[p.length - 1].el).toBeLessThan(m.h * 0.1);
    }
  });

  it('breaks every stretch of a long top with steps or notches a few pixels deep', () => {
    for (const o of LAYERS) {
      for (const seed of [1, 2, 3, 4]) {
        for (const m of makeMesas(createRng(seed), 10, o)) {
          if (m.kind !== 'mesa' && m.kind !== 'butte') continue;
          const top = profile(m).filter((s) => s.x > -m.wl * 0.9 && s.x < m.wr * 0.9);
          const span = top[top.length - 1].x - top[0].x;
          if (span < 1.5) continue;
          // In every 4 degrees (about 85 pixels) of top, the rim departs from a straight line
          // (level or tilted with the beds) by more than about two pixels.
          const n = Math.round(Math.min(4, span) / 0.02);
          for (let s0 = 0; s0 + n <= top.length; s0 += 10) {
            const w = top.slice(s0, s0 + n);
            const mx = w.reduce((a, p) => a + p.x, 0) / n;
            const me = w.reduce((a, p) => a + p.el, 0) / n;
            const k = w.reduce((a, p) => a + (p.x - mx) * (p.el - me), 0) / w.reduce((a, p) => a + (p.x - mx) ** 2, 0);
            const res = w.map((p) => p.el - me - k * (p.x - mx));
            expect(Math.max(...res) - Math.min(...res)).toBeGreaterThan(1.7 * PX);
          }
        }
      }
    }
  });

  it('chains a long mesa into tables no wider than about six times their height', () => {
    for (const o of LAYERS) {
      const forms = makeMesas(createRng(8), 30, o).filter((m) => m.kind === 'mesa' || m.kind === 'butte');
      for (const m of forms) expect((m.wl + m.wr) / m.h).toBeLessThan(6);
    }
  });

  it('faces a wide shoulder front, turning to the side only at its own end', () => {
    const m = makeMesas(createRng(2), 40, opts).find((f) => f.kind === 'mesa' && Math.max(f.left.bench, f.right.bench) > f.h * 0.6)!;
    expect(m).toBeDefined();
    const right = m.right.bench > m.left.bench;
    const s = right ? m.right : m.left;
    const sd = right ? 1 : -1;
    const w = right ? m.wr : m.wl;
    // Out along the shoulder, past the upper cliff but well short of its end wall.
    const x = sd * (w + (m.benchHi - m.foot) * m.h * s.upper * 1.4 + s.bench * 0.3);
    const r = mesaAt(m, x, flat)!;
    expect(Math.abs(r.face)).toBeLessThan(0.45);
    // Facing changes smoothly along the whole form: no seam where one part meets the next.
    const reach = Math.max(m.wl, m.wr) + m.h * (1.5 + m.talus) + Math.max(m.left.bench, m.right.bench);
    let prev: number | null = null;
    for (let t = -reach; t <= reach; t += 0.01) {
      const q = mesaAt(m, t, rough);
      if (q && prev !== null) expect(Math.abs(q.faceLo - prev)).toBeLessThan(0.12);
      prev = q ? q.faceLo : null;
    }
  });

  it('never blends two landforms’ texture coordinates across one mesh segment', () => {
    const forms = makeMesas(createRng(4), 7, { ...opts, idBase: 100 });
    const n = 4096;
    const verts = ringColumns((a) => {
      const c = mesaColumn(forms, a, rough);
      return c.el > 0 ? c : { el: -0.5 };
    }, n);
    expect(verts.length).toBeGreaterThan(n);
    for (let i = 1; i < verts.length; i++) {
      const a = verts[i - 1];
      const b = verts[i];
      if (a.a === b.a) continue; // a seam: zero width, nothing drawn between
      expect(a.col.form).toBe(b.col.form);
      if (a.col.u !== undefined && b.col.u !== undefined) expect(Math.abs(b.col.u - a.col.u)).toBeLessThan((360 / n) * 1.5);
    }
  });

  it('varies heights and widths, and stands spires, fins, and tiers beside the mesas', () => {
    const forms = makeMesas(createRng(5), 40, opts);
    const kinds = new Set(forms.map((m) => m.kind));
    for (const k of ['mesa', 'butte', 'spire', 'fin', 'tier'] as const) expect(kinds.has(k)).toBe(true);
    const mains = forms.filter((m) => m.kind === 'mesa' || m.kind === 'butte');
    const hs = mains.map((m) => m.h);
    const ws = mains.map((m) => m.wl + m.wr);
    const cv = (v: number[]) => {
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean;
    };
    expect(cv(hs)).toBeGreaterThan(0.1);
    expect(cv(ws)).toBeGreaterThan(0.25);
    // A spire is tall and narrow.
    for (const s of forms.filter((m) => m.kind === 'spire')) expect(s.wl + s.wr).toBeLessThan(s.h * 0.3);
  });

  it('keeps the shader coordinate small, so its hash noise stays smooth', () => {
    const forms = makeMesas(createRng(9), 12, { ...opts, idBase: 200 });
    for (let i = 0; i < 3600; i++) {
      const c = mesaColumn(forms, (i / 3600) * Math.PI * 2, rough);
      if (c.el > 0) expect(Math.abs(c.u ?? 0)).toBeLessThan(80);
    }
  });

  it('shows the mesa’s own face under its tier', () => {
    const forms = makeMesas(createRng(21), 40, opts);
    const tier = forms.find((m) => m.kind === 'tier');
    expect(tier).toBeDefined();
    // The mesa it stands on shares its stack height.
    const own = forms.filter((m) => m === tier || (m.kind === 'mesa' && m.top === tier!.top));
    expect(own).toHaveLength(2);
    const c = mesaColumn(own, tier!.a, flat);
    expect(c.front).toBeDefined();
    // The front form's top sits below the tier's, at the mesa's rim.
    expect(c.front!.el).toBeLessThan(c.el);
    expect(c.front!.el).toBeGreaterThan(c.el * 0.6);
  });
});

describe('coast forms', () => {
  // Sea on the east half of the compass (heading 0..180 degrees).
  const turns = coastTurns((a) => Math.sin(a) > 0);

  it('finds where the coast turns, and which side the sea is on', () => {
    expect(turns).toHaveLength(2);
    const north = turns.find((t) => Math.abs(Math.sin(t.at)) < 0.05 && Math.cos(t.at) > 0)!;
    const south = turns.find((t) => Math.abs(Math.sin(t.at)) < 0.05 && Math.cos(t.at) < 0)!;
    expect(north.sea).toBe(1);
    expect(south.sea).toBe(-1);
  });

  it('runs a headland down to the waterline at its seaward foot and over the land on the other side', () => {
    const hd: Headland = { at: 0, sea: 1, r: 1700, h: 60, top: 3, slope: 8, out: 1 };
    const deg = (hd.h / hd.r) / DEG;
    const toe = headlandAt(hd, (hd.out + deg * 0.45 - 0.01) * DEG, flat)!;
    expect(toe.el).toBeLessThan(hd.h * 0.05);
    const crown = headlandAt(hd, (hd.out - hd.top * 0.3) * DEG, flat)!;
    expect(crown.el).toBeGreaterThan(hd.h * 0.85);
    expect(crown.el).toBeLessThanOrEqual(hd.h * 1.03);
    const flankEnd = headlandAt(hd, (hd.out - hd.top - hd.slope + 0.01) * DEG, flat)!;
    expect(flankEnd.el).toBeLessThan(hd.h * 0.05);
    // Nothing out past the toe, in the open sea.
    expect(headlandAt(hd, (hd.out + deg) * DEG, flat)).toBeNull();
  });

  it('turns an island’s ends away without a facet edge', () => {
    const is: Island = { at: 0, r: 1800, h: 20, w: 2, crown: 0.4, stack: false };
    let prev = islandAt(is, -1.99 * DEG, flat)!.face!;
    for (let x = -1.98; x < 1.99; x += 0.01) {
      const f = islandAt(is, x * DEG, flat)!.face!;
      expect(Math.abs(f - prev)).toBeLessThan(0.05);
      prev = f;
    }
  });

  it('stands an island in the water with both ends at the waterline', () => {
    const is: Island = { at: 1, r: 1800, h: 20, w: 3, crown: 0.3, stack: false };
    expect(islandAt(is, 1 + 2.99 * DEG, flat)!.el).toBeLessThan(is.h * 0.05);
    expect(islandAt(is, 1 - 2.99 * DEG, flat)!.el).toBeLessThan(is.h * 0.05);
    expect(islandAt(is, 1, flat)!.el).toBeGreaterThan(is.h * 0.7);
    expect(islandAt(is, 1 + 3.2 * DEG, flat)).toBeNull();
  });
});

describe('loop noise', () => {
  it('runs all the way round the horizon without a seam', () => {
    const n = loopNoise(createRng(3), 90);
    expect(n(0)).toBeCloseTo(n(360), 6);
    expect(n(-10)).toBeCloseTo(n(350), 6);
    let prev = n(0);
    for (let d = 0.25; d <= 360; d += 0.25) {
      const v = n(d);
      expect(Math.abs(v - prev)).toBeLessThan(0.2);
      prev = v;
    }
  });
});

const pieces = (items: FarItem[]) => items.filter((it): it is FarItem & FarPiece & { strip: false } => !it.strip);
const topOf = (p: FarPiece) => Math.max(...p.el);

describe('the far town', () => {
  const towns = Array.from({ length: 18 }, (_, h) => ({ h, legs: [h * 37 % 360, (h * 37 + 8) % 360], town: makeTown(createRng(hashSeed('town-test', h)), { legs: [h * 37 % 360, (h * 37 + 8) % 360] }) }));

  it('builds the same town from the same seed', () => {
    const a = makeTown(createRng(9), { legs: [10, 15] });
    const b = makeTown(createRng(9), { legs: [10, 15] });
    expect(a).toEqual(b);
  });

  it('stands the works chimney over everything else, clear of the first leg either way', () => {
    const bearings = new Set<number>();
    for (const { legs, town } of towns) {
      const others = pieces(town.items).filter((p) => Math.abs(degDelta(p.az[0], town.chimney.az)) > 1.5 || p.el[2] < town.chimney.top - 1);
      const highest = Math.max(...others.map(topOf));
      expect(town.chimney.top).toBeGreaterThan(highest + 0.5);
      expect(town.chimney.top).toBeGreaterThan(town.spire.top);
      for (const leg of legs) {
        expect(Math.abs(degDelta(town.chimney.az, leg))).toBeGreaterThan(35);
        expect(Math.abs(degDelta(town.chimney.az, leg + 180))).toBeGreaterThan(35);
      }
      bearings.add(Math.round(degDelta(town.chimney.az, legs[0]) / 10));
    }
    // A different bearing from hole to hole.
    expect(bearings.size).toBeGreaterThan(8);
  });

  it('dresses walls, roofs, and trees, with windows in rows of whole bays', () => {
    for (const { town } of towns.slice(0, 4)) {
      const kinds = new Set(town.items.map((it) => it.kind));
      for (const k of [FAR_WALL, FAR_BLANK, FAR_ROOF, FAR_TREES]) expect(kinds.has(k)).toBe(true);
      for (const p of pieces(town.items)) {
        for (const v of [...p.az, ...p.el, ...p.u, ...p.v]) expect(Number.isFinite(v)).toBe(true);
        if (p.kind !== FAR_WALL) continue;
        // Storeys of a house or a mill, and a whole number of bays across the face.
        expect(p.win[0]).toBeGreaterThan(2.5);
        expect(p.win[0]).toBeLessThan(8.5);
        const bays = p.u[1] / p.win[1];
        expect(Math.abs(bays - Math.round(bays))).toBeLessThan(1e-6);
      }
    }
  });

  it('varies heights and tones, so no two neighbors repeat a silhouette', () => {
    for (const { town } of towns.slice(0, 6)) {
      // The near row: long fronts of houses and mills (not towers, not the church's tall nave).
      const walls = pieces(town.items).filter((p) => p.kind === FAR_WALL && p.dist < 640 && p.v[2] > 6 && p.u[1] > 12 && p.win[0] < 5);
      const near = walls.filter((p) => p.dist < 400);
      const storeys = near.map((p) => Math.round(p.v[2] / p.win[0]));
      expect(Math.min(...storeys)).toBeGreaterThanOrEqual(2);
      expect(Math.max(...storeys)).toBeLessThanOrEqual(6);
      expect(new Set(storeys).size).toBeGreaterThan(1);
      let repeats = 0;
      for (let i = 1; i < walls.length; i++) {
        const a = walls[i - 1];
        const b = walls[i];
        if (Math.abs(a.v[2] - b.v[2]) < 0.05 && Math.abs(a.az[1] - a.az[0] - (b.az[1] - b.az[0])) < 0.01 && a.alb.every((c, k) => Math.abs(c - b.alb[k]) < 1e-3)) repeats++;
      }
      expect(repeats).toBe(0);
    }
  });

  it('runs the park’s trees in front of the town all the way round, hiding its feet', () => {
    for (const { town } of towns.slice(0, 4)) {
      const last = town.items[town.items.length - 1];
      expect(last.strip && last.kind === FAR_TREES).toBe(true);
      if (!last.strip) continue;
      let min = Infinity;
      for (const t of last.top) min = Math.min(min, t);
      expect(min).toBeGreaterThan(0.2);
      // Built sectors and park gaps together go round the compass.
      expect(town.sectors.length).toBeGreaterThan(2);
    }
  });
});

describe('the far moor', () => {
  const moors = Array.from({ length: 18 }, (_, h) => makeMoor(createRng(hashSeed('moor-test', h))));

  it('builds the same moor from the same seed', () => {
    expect(makeMoor(createRng(4))).toEqual(makeMoor(createRng(4)));
  });

  it('raises the main range far above a forest ridgeline, in layers that stand lower with distance', () => {
    for (const m of moors) {
      const [far, main, near] = m.layers;
      const peak = (L: typeof far) => L.top.reduce((a, b) => Math.max(a, b), -Infinity);
      // 600 to 900 m at 6 km, crags and all, and more than the forest's highest ridge (about 6.8 degrees).
      const m6 = (deg: number) => deg * DEG * main.dist;
      expect(main.dist).toBe(6000);
      expect(peak(main)).toBeGreaterThan(6.8);
      expect(m6(peak(main))).toBeGreaterThan(600);
      expect(m6(peak(main))).toBeLessThanOrEqual(900);
      expect(peak(far)).toBeLessThan(peak(main));
      expect(peak(near)).toBeLessThan(peak(far));
      expect(main.dist).toBeGreaterThan(near.dist);
      expect(far.dist).toBeGreaterThan(main.dist);
      for (const L of m.layers) for (const t of L.top) expect(Number.isFinite(t)).toBe(true);
    }
  });

  it('opens a glen in the near hills where a loch lies, with the far shore rising from it', () => {
    const withLoch = moors.filter((m) => m.lochs.length > 0);
    expect(withLoch.length).toBeGreaterThan(8);
    for (const m of withLoch) {
      const [, main, near] = m.layers;
      for (const l of m.lochs) {
        const at = (L: typeof near, deg: number) => L.top[Math.round(((((deg % 360) + 360) % 360) / 360) * (L.top.length - 1))];
        expect(at(near, l.az)).toBeLessThan(0);
        expect(at(main, l.az)).toBeGreaterThan(l.level + 0.3);
        const strip = m.items.find((it) => it.strip && it.dist === main.dist);
        expect(strip?.strip).toBe(true);
        if (!strip?.strip) continue;
        const i = Math.round(((((l.az % 360) + 360) % 360) / 360) * (strip.az.length - 1));
        expect(strip.col2[i * 4 + 1]).toBeCloseTo(l.level, 5);
      }
    }
  });

  it('turns broad flanks smoothly, never column by column', () => {
    for (const m of moors.slice(0, 6)) {
      for (const it of m.items) {
        if (!it.strip || it.kind !== FAR_HILL) continue;
        const n = it.az.length;
        for (let i = 1; i < n; i++) expect(Math.abs(it.col2[i * 4] - it.col2[(i - 1) * 4])).toBeLessThan(0.08);
      }
    }
  });
});

/** Each strip's last column sits at the first one's azimuth: same values, and no step across north. */
function expectClosed(items: FarItem[]): void {
  for (const it of items) {
    if (!it.strip) continue;
    const n = it.az.length - 1;
    expect(it.az[0]).toBe(0);
    expect(it.az[n]).toBe(360);
    expect(it.top[n]).toBe(it.top[0]);
    for (let c = 0; c < 4; c++) {
      expect(it.col[n * 4 + c]).toBe(it.col[c]);
      expect(it.col2[n * 4 + c]).toBeCloseTo(it.col2[c], 5);
    }
    let most = 0;
    for (let i = 1; i <= n; i++) most = Math.max(most, Math.abs(it.top[i] - it.top[i - 1]));
    // The step from the column before north to north is one of the ordinary steps.
    expect(Math.abs(it.top[n - 1] - it.top[0])).toBeLessThanOrEqual(most);
    expect(Math.abs(it.top[1] - it.top[0])).toBeLessThanOrEqual(most);
  }
}

describe('far strips close on themselves at north', () => {
  it('in every town and moor of 18 holes', () => {
    for (let h = 0; h < 18; h++) {
      expectClosed(makeTown(createRng(hashSeed('seam', h)), { legs: [h * 23 % 360, (h * 23 + 5) % 360] }).items);
      expectClosed(makeMoor(createRng(hashSeed('seam', h))).items);
    }
  });
});
