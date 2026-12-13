/**
 * The physics trunk tapers like the drawn one. Each species variant is grown and fitted the way
 * the renderer does it, its trunk rings are pushed through the same transform the vertex shader
 * uses, and the drawn radius is compared with trunkRadiusAt along the height.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createRng } from '../../core/rng';
import type { DiscDef, HoleWorld, SpeciesId, ThrowResult, TreeInstance, Vec3, WindField } from '../../core/types';
import { SPECIES } from '../../course/species';
import { discById } from '../../data/discs';
import type { EzModule } from '../../render/props/skeleton';
import { fitPoint, fitTree } from '../../render/props/treeFit';
import { needsEz, treeVariant, variantCount } from '../../render/props/treeVariants';
import { makeTestWorld, type TestTree } from '../../testing/worlds';
import { TRUNK_BOUND, TRUNK_CHEST_M, trunkRadiusAt } from '../colliders';
import { releaseFromAngles, simulateThrowWith } from '../sim';

/** Allowed gap: 15% of the drawn radius, plus 2 cm so the needle-thin tip does not dominate. */
const TOL = 0.15;
const SLACK_M = 0.02;

let ez: EzModule;
beforeAll(async () => {
  // ez-tree loads textures on import. Nothing here draws, so a stub document will do.
  const g = globalThis as { document?: unknown };
  g.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, style: {} }) };
  ez = await import('@dgreenheck/ez-tree');
});

const TRUNKED = (Object.keys(SPECIES) as SpeciesId[]).filter((s) => SPECIES[s].archetype !== 'shrub');

type Size = Pick<TreeInstance, 'species' | 'archetype' | 'height' | 'trunkRadius' | 'canopyRadius' | 'canopyBottom'>;

/** Range extremes, the middle, seeded draws, and young trees as the scatter grows them. */
function sizes(species: SpeciesId): Size[] {
  const sp = SPECIES[species];
  const lerp = (r: [number, number], t: number) => r[0] + (r[1] - r[0]) * t;
  const rng = createRng(31);
  const picks: [number, number, number, number][] = [[0, 0, 0, 0], [1, 1, 1, 1], [0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0], [0, 1, 0, 1]];
  for (let i = 0; i < 6; i++) picks.push([rng.next(), rng.next(), rng.next(), rng.next()]);
  const out: Size[] = [];
  const add = (height: number, trunkRadius: number, canopyRadius: number, cbFrac: number) =>
    out.push({ species, archetype: sp.archetype, height, trunkRadius, canopyRadius, canopyBottom: sp.archetype === 'snag' ? height : height * cbFrac });
  for (const [h, t, c, b] of picks) add(lerp(sp.height, h), lerp(sp.trunkRadius, t), lerp(sp.canopyRadius, c), lerp(sp.canopyBottom, b));
  for (const f of [0.45, 0.7, 0.95]) add(sp.height[0] * f, sp.trunkRadius[0] * (0.45 + 0.55 * f), sp.canopyRadius[0] * (0.55 + 0.45 * f), sp.canopyBottom[0]);
  return out;
}

/** Drawn trunk rings (height above the base, radius), in meters, ascending. */
function drawnRings(species: SpeciesId, variant: number, inst: Size): { y: number; r: number }[] {
  const v = treeVariant(needsEz(species) ? ez : null, species, variant);
  const fit = fitTree(v.metrics, inst);
  const w = v.lods[0].wood!;
  const p = { x: 0, y: 0, z: 0 };
  const c = { x: 0, y: 0, z: 0 };
  const rings: { y: number; r: number }[] = [];
  for (let i = 0; i < w.position.length / 3; i++) {
    if (w.wood[i * 2] !== 1) continue;
    fitPoint(fit, w.position[i * 3], w.position[i * 3 + 1], w.position[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], 1, 1, false, p);
    fitPoint(fit, w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], 1, 1, false, c);
    const r = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
    const last = rings[rings.length - 1];
    if (last && Math.abs(last.y - c.y) < 1e-6) last.r = Math.max(last.r, r);
    else rings.push({ y: c.y, r });
  }
  return rings.sort((a, b) => a.y - b.y);
}

function physTop(inst: Size): number {
  let lo = 0;
  let hi = inst.height * 1.01;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (trunkRadiusAt(inst as TreeInstance, m) > 0) lo = m;
    else hi = m;
  }
  return lo;
}

describe('the physics trunk follows the drawn trunk', () => {
  for (const species of TRUNKED) {
    it(`${species}: within ${TOL * 100}% of the bark from the ground to the fork`, () => {
      const problems: string[] = [];
      let worst = 0;
      let worstTop = 0;
      let checked = 0;
      for (let v = 0; v < variantCount(species); v++) {
        for (const inst of sizes(species)) {
          const rings = drawnRings(species, v, inst);
          const drawnTop = rings[rings.length - 1].y;
          const top = physTop(inst);
          // The column may not stand much above the drawn trunk: that would be bark nobody sees.
          worstTop = Math.max(worstTop, (top - drawnTop) / inst.height);
          // A snag's last ring is its jagged break, drawn at about half width; the column ignores it.
          const lim = species === 'snag' ? 0.93 * inst.height : Math.min(drawnTop, top);
          for (const { y, r } of rings) {
            // Rings below zero are the buried base.
            if (y < 0 || y > lim) continue;
            const rp = trunkRadiusAt(inst as TreeInstance, y);
            const gap = Math.abs(rp - r);
            checked++;
            worst = Math.max(worst, Math.max(0, gap - SLACK_M) / r);
            if (gap > TOL * r + SLACK_M) {
              problems.push(`#${v} h=${inst.height.toFixed(1)} y=${y.toFixed(2)} drawn ${r.toFixed(3)} physics ${rp.toFixed(3)}`);
            }
          }
        }
      }
      expect(problems.slice(0, 8), `worst ${(worst * 100).toFixed(1)}%`).toEqual([]);
      expect(checked).toBeGreaterThan(100);
      expect(worstTop).toBeLessThan(0.02);
    });
  }

  it('is trunkRadius at chest height, tapers upward, and stays under the bound', () => {
    for (const species of TRUNKED) {
      for (const inst of sizes(species)) {
        const t = inst as TreeInstance;
        const top = physTop(inst);
        if (top >= 2 * TRUNK_CHEST_M) expect(trunkRadiusAt(t, TRUNK_CHEST_M) / t.trunkRadius).toBeCloseTo(1, 6);
        let prev = Infinity;
        for (let k = 0; k <= 50; k++) {
          const y = (k / 50) * top;
          const r = trunkRadiusAt(t, y);
          expect(r).toBeGreaterThan(0);
          expect(r).toBeLessThanOrEqual(prev + 1e-12);
          expect(r).toBeLessThan(TRUNK_BOUND * t.trunkRadius);
          prev = r;
        }
        expect(trunkRadiusAt(t, inst.height + 0.1)).toBe(0);
      }
      // Hand-placed singles can be scaled well under the species range.
      const small = { ...sizes(species)[0], height: SPECIES[species].height[0] * 0.3 } as TreeInstance;
      for (let y = 0; y < small.height; y += 0.05) expect(trunkRadiusAt(small, y)).toBeLessThan(TRUNK_BOUND * small.trunkRadius);
    }
  });

  it('ends at the fork for broadleafs and near the tip for tall conifers', () => {
    const at = (species: SpeciesId, u: number) => {
      const sp = SPECIES[species];
      const t = { species, archetype: sp.archetype, height: 20, trunkRadius: 0.5, canopyBottom: 7 } as TreeInstance;
      return trunkRadiusAt(t, u * 20) / 0.5;
    };
    expect(at('fir', 0.9)).toBeGreaterThan(0);
    expect(at('fir', 0.9)).toBeLessThan(0.15);
    expect(at('fir', 0.5)).toBeLessThan(0.6);
    expect(at('maple', 0.7)).toBe(0);
    expect(at('oak', 0.5)).toBe(0);
  });
});

/* ───────────────────────────── In flight ───────────────────────────── */

const CALM: WindField = {
  state: { heading: 0, speed: 0, gust: 0 },
  sample: (_x: number, _y: number, _z: number, _t: number, out: Vec3) => {
    out.x = 0; out.y = 0; out.z = 0;
    return out;
  },
};

const driver: DiscDef = discById('tempest');
const TREE_Z = -15;

function world(tree: TestTree): HoleWorld {
  return makeTestWorld({ size: { minX: -60, maxX: 60, minZ: -120, maxZ: 30 }, basket: { x: 0, z: -110 }, cell: 2, trees: [{ ...tree, z: TREE_Z }] });
}

function fly(w: HoleWorld, x: number, y: number): ThrowResult {
  const rel = releaseFromAngles(driver, {
    position: { x, y, z: 0 }, speed: 24, heading: 0, hyzerDeg: 0, launchDeg: 0, noseDeg: 0, spinRatio: 0.5, spinSign: -1,
  });
  return simulateThrowWith(w, CALM, driver, rel, { seed: 3, ideal: true }, []);
}

/** The disc's center when it crosses the tree's z, on a clear hole. */
function crossing(x: number, y: number): Vec3 {
  const r = fly(makeTestWorld({ size: { minX: -60, maxX: 60, minZ: -120, maxZ: 30 }, basket: { x: 0, z: -110 }, cell: 2 }), x, y);
  for (let i = 1; i < r.count; i++) {
    if (r.samples[i * 7 + 2] <= TREE_Z) return { x: r.samples[i * 7], y: r.samples[i * 7 + 1], z: r.samples[i * 7 + 2] };
  }
  throw new Error('never crossed');
}

const trunkHits = (r: ThrowResult) => r.events.filter((e) => e.type === 'trunk').length;

describe('trunk hits follow the taper', () => {
  // A tall fir. The old full-height cylinder reached 0.6 + 0.1 m from the axis at every height.
  const fir: TestTree = { x: 0, z: TREE_Z, species: 'fir', height: 30, trunkRadius: 0.6, canopyRadius: 4, canopyBottom: 12 };

  it('high in a conifer crown, a disc 0.45 m from the axis misses the thin upper trunk', () => {
    const c = crossing(0, 22);
    const w = world({ ...fir, x: c.x + 0.45 });
    const r = fly(w, 0, 22);
    expect(c.y).toBeGreaterThan(20);
    expect(trunkRadiusAt(w.trees[0], c.y) + driver.diameterM / 2).toBeLessThan(0.45);
    expect(trunkHits(r)).toBe(0);
    // It was in the crown, so it is not flying through open air.
    expect(r.events.some((e) => e.type === 'foliage')).toBe(true);
  });

  it('at the same offset near the ground it hits the thick lower trunk', () => {
    const c = crossing(0, 1.6);
    const r = fly(world({ ...fir, x: c.x + 0.45 }), 0, 1.6);
    expect(c.y).toBeLessThan(2.5);
    expect(trunkHits(r)).toBe(1);
  });

  it('a disc dead on the axis still hits a conifer near its top', () => {
    const c = crossing(0, 25);
    const r = fly(world({ ...fir, x: c.x }), 0, 25);
    expect(c.y / fir.height!).toBeGreaterThan(0.8);
    expect(trunkHits(r)).toBe(1);
  });

  it('above a broadleaf fork the disc meets limbs and leaves, not a trunk', () => {
    const maple: TestTree = { x: 0, z: TREE_Z, species: 'maple', height: 20, trunkRadius: 0.45, canopyRadius: 6, canopyBottom: 7 };
    const high = crossing(0, 14);
    expect(high.y / 20).toBeGreaterThan(0.6);
    const rHigh = fly(world({ ...maple, x: high.x }), 0, 14);
    expect(trunkHits(rHigh)).toBe(0);
    expect(rHigh.events.some((e) => e.type === 'foliage')).toBe(true);
    const low = crossing(0, 8);
    const rLow = fly(world({ ...maple, x: low.x }), 0, 8);
    expect(low.y / 20).toBeLessThan(0.5);
    expect(trunkHits(rLow)).toBe(1);
  });
});

describe('sliding down a widening trunk', () => {
  // A snag has no canopy, so nothing but the bark touches the disc. Its base flares.
  const snag: TestTree = { x: 0, z: TREE_Z, species: 'snag', height: 12, trunkRadius: 0.4 };

  /** A slow lob that drops the disc against the bark a few meters up. */
  function drop(seed: number, offset: number): { r: ThrowResult; w: HoleWorld } {
    const w = world({ ...snag, x: offset });
    const rel = releaseFromAngles(driver, {
      position: { x: 0, y: 4, z: TREE_Z + 0.9 }, speed: 3, heading: 0, hyzerDeg: 20, launchDeg: -20, noseDeg: 0, spinRatio: 0.5, spinSign: -1,
    });
    return { r: simulateThrowWith(w, CALM, driver, rel, { seed, ideal: false }, []), w };
  }

  it('is one knock, not a buzz of events every step', () => {
    for (const [seed, off] of [[1, 0], [2, 0.15], [3, -0.2], [4, 0.3]]) {
      const { r, w } = drop(seed, off);
      const hits = r.events.filter((e) => e.type === 'trunk');
      expect(hits.length, `seed ${seed}`).toBeGreaterThanOrEqual(1);
      expect(hits.length, `seed ${seed}`).toBeLessThanOrEqual(2);
      // It ends on the ground beside the flared base, not inside it.
      const t = w.trees[0];
      const rest = r.rest.position;
      expect(Math.hypot(rest.x - t.x, rest.z - t.z), `seed ${seed}`).toBeGreaterThan(trunkRadiusAt(t, 0.05));
      expect(r.events[r.events.length - 1].type).toBe('rest');
    }
  });
});
