import { describe, expect, it } from 'vitest';
import { createNoise2D } from '../../../core/noise';
import { createRng } from '../../../core/rng';
import {
  DEG, coastTurns, headlandAt, islandAt, makeMesas, mesaAt, mesaColumn, ringColumns, type Headland, type Island, type Mesa,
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
