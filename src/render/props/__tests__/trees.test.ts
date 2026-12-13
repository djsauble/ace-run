/**
 * The drawn tree must match its TreeInstance, since discs collide with those numbers. For every
 * species variant, fit a spread of instance sizes, push the real LOD0 vertices through the same
 * transform the vertex shader uses, and measure the result.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createRng } from '../../../core/rng';
import type { SpeciesId, TreeInstance } from '../../../core/types';
import { SPECIES } from '../../../course/species';
import type { EzModule } from '../skeleton';
import { CHEST_HEIGHT_M, fitPoint, fitTree, percentile } from '../treeFit';
import { LOD_SPECS, type LodGeometry } from '../treeGeometry';
import { needsEz, treeVariant, variantCount } from '../treeVariants';

const TOL = 0.15;
let ez: EzModule;

beforeAll(async () => {
  // ez-tree starts loading its textures when imported. Nothing here draws, so a stub image will do.
  const g = globalThis as { document?: unknown };
  g.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, style: {} }) };
  ez = await import('@dgreenheck/ez-tree');
});

const ALL = Object.keys(SPECIES) as SpeciesId[];

/** Mature extremes, the middle, a young tree, and random draws like the scatter makes. */
function sizes(species: SpeciesId): Pick<TreeInstance, 'height' | 'trunkRadius' | 'canopyRadius' | 'canopyBottom' | 'archetype'>[] {
  const sp = SPECIES[species];
  const lerp = (r: [number, number], t: number) => r[0] + (r[1] - r[0]) * t;
  const out = [];
  const rng = createRng(17);
  const picks: [number, number, number, number][] = [[0, 0, 0, 0], [1, 1, 1, 1], [0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0], [0, 1, 0, 1]];
  for (let i = 0; i < 6; i++) picks.push([rng.next(), rng.next(), rng.next(), rng.next()]);
  for (const [h, t, c, b] of picks) {
    const height = lerp(sp.height, h);
    out.push({
      archetype: sp.archetype,
      height,
      trunkRadius: lerp(sp.trunkRadius, t),
      canopyRadius: lerp(sp.canopyRadius, c),
      canopyBottom: sp.archetype === 'snag' ? height : height * lerp(sp.canopyBottom, b),
    });
  }
  // A young tree, as the scatter grows them: well under the species minimum.
  const f = 0.5;
  const height = sp.height[0] * f;
  out.push({
    archetype: sp.archetype,
    height,
    trunkRadius: sp.trunkRadius[0] * (0.45 + 0.55 * f),
    canopyRadius: sp.canopyRadius[0] * (0.55 + 0.45 * f),
    canopyBottom: sp.archetype === 'snag' ? height : height * sp.canopyBottom[0],
  });
  return out;
}

interface Measured { trunkR: number; height: number; canopyR: number; canopyBottom: number; outside: number }

/** `lod` is a display level, or 'shadow' for the near-cascade shadow casters. */
function measure(species: SpeciesId, variant: number, inst: ReturnType<typeof sizes>[number], lod: number | 'shadow' = 0): Measured {
  const v = treeVariant(needsEz(species) ? ez : null, species, variant);
  const fit = fitTree(v.metrics, inst);
  const p = { x: 0, y: 0, z: 0 };
  const geo: LodGeometry = lod === 'shadow' ? v.shadow : v.lods[lod];
  let top = -Infinity;

  // Trunk radius at chest height, from the transformed trunk rings.
  const rings: { y: number; r: number }[] = [];
  const w = geo.wood!;
  const c = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < w.position.length / 3; i++) {
    fitPoint(fit, w.position[i * 3], w.position[i * 3 + 1], w.position[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], w.wood[i * 2], w.wood[i * 2 + 1], false, p);
    top = Math.max(top, p.y);
    if (w.wood[i * 2] !== 1) continue;
    fitPoint(fit, w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], 1, 1, false, c);
    const r = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
    const last = rings[rings.length - 1];
    if (last && Math.abs(last.y - c.y) < 1e-6) last.r = Math.max(last.r, r);
    else rings.push({ y: c.y, r });
  }
  rings.sort((a, b) => a.y - b.y);
  const chest = Math.min(CHEST_HEIGHT_M, rings[rings.length - 1].y * 0.5);
  let trunkR = rings[0].r;
  for (let i = 1; i < rings.length; i++) {
    if (rings[i].y >= chest) {
      const t = (chest - rings[i - 1].y) / Math.max(1e-9, rings[i].y - rings[i - 1].y);
      trunkR = rings[i - 1].r + (rings[i].r - rings[i - 1].r) * t;
      break;
    }
  }

  let canopyR = 0;
  let canopyBottom = inst.height;
  let outside = 0;
  const lf = geo.leaves;
  if (lf) {
    const n = lf.position.length / 3;
    const ys = new Float32Array(n);
    const rs = new Float32Array(n);
    const H = inst.height;
    const B = inst.canopyBottom;
    for (let i = 0; i < n; i++) {
      fitPoint(fit, lf.position[i * 3], lf.position[i * 3 + 1], lf.position[i * 3 + 2], lf.center[i * 3], lf.center[i * 3 + 1], lf.center[i * 3 + 2], 0, 0, true, p);
      top = Math.max(top, p.y);
      ys[i] = p.y;
      const d = Math.hypot(p.x, p.z);
      rs[i] = d;
      // Is this vertex inside the physics canopy, given 15% slack?
      const C = inst.canopyRadius * (1 + TOL);
      let inside: boolean;
      if (inst.archetype === 'conifer') {
        const frac = (H * (1 + TOL * 0.5) - p.y) / Math.max(1e-6, H - B);
        inside = p.y >= B - TOL * H && d <= C * Math.max(0, frac) + 0.15 * inst.canopyRadius;
      } else {
        const av = (H - B) / 2;
        const ey = (p.y - (B + av)) / (av * (1 + TOL));
        inside = (d * d) / (C * C) + ey * ey <= 1;
      }
      if (!inside) outside++;
    }
    ys.sort();
    rs.sort();
    canopyR = percentile(rs, 0.95);
    canopyBottom = percentile(ys, 0.01);
    outside /= n;
  }
  return { trunkR, height: top, canopyR, canopyBottom, outside };
}

// A few centimeters of slack for numbers near zero, such as a shrub's canopy bottom.
const near = (got: number, want: number, floor = 0) => Math.abs(got - want) <= TOL * Math.max(want, floor) + 0.03;

describe('tree variants match their TreeInstance', () => {
  for (const species of ALL) {
    it(`${species}: trunk, height, and crown within 15%`, () => {
      const problems: string[] = [];
      let worstOutside = 0;
      let worstTag = '';
      for (let v = 0; v < variantCount(species); v++) {
        for (const inst of sizes(species)) {
          const m = measure(species, v, inst);
          const tag = `${species}#${v} h=${inst.height.toFixed(1)}`;
          // Shrubs have no trunk collider; their stems only need to look right.
          if (inst.archetype !== 'shrub' && !near(m.trunkR, inst.trunkRadius)) problems.push(`${tag} trunk ${m.trunkR.toFixed(3)} vs ${inst.trunkRadius.toFixed(3)}`);
          if (!near(m.height, inst.height)) problems.push(`${tag} height ${m.height.toFixed(2)} vs ${inst.height.toFixed(2)}`);
          if (inst.archetype !== 'snag') {
            if (!near(m.canopyR, inst.canopyRadius)) problems.push(`${tag} canopy ${m.canopyR.toFixed(2)} vs ${inst.canopyRadius.toFixed(2)}`);
            if (!near(m.canopyBottom, inst.canopyBottom, 0.1 * inst.height)) problems.push(`${tag} canopyBottom ${m.canopyBottom.toFixed(2)} vs ${inst.canopyBottom.toFixed(2)}`);
            if (m.outside > worstOutside) {
            worstOutside = m.outside;
            worstTag = tag;
          }
          }
        }
      }
      expect(problems).toEqual([]);
      // Most foliage sits inside the volume the disc collides with.
      expect(worstOutside, worstTag).toBeLessThan(0.12);
    });
  }

  it('lower levels of detail and the shadow casters keep the crown size', () => {
    const problems: string[] = [];
    for (const species of ALL) {
      if (species === 'snag') continue;
      const inst = sizes(species)[2];
      const m0 = measure(species, 0, inst, 0);
      const levels: (number | 'shadow')[] = [...LOD_SPECS.keys()].slice(1);
      levels.push('shadow');
      for (const lod of levels) {
        const m = measure(species, 0, inst, lod);
        if (Math.abs(m.canopyR - m0.canopyR) > 0.25 * m0.canopyR) problems.push(`${species} lod${lod} canopy ${m.canopyR.toFixed(2)} vs ${m0.canopyR.toFixed(2)}`);
        if (Math.abs(m.height - m0.height) > 0.15 * m0.height) problems.push(`${species} lod${lod} height ${m.height.toFixed(2)} vs ${m0.height.toFixed(2)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('variants are deterministic', () => {
    const a = treeVariant(ez, 'fir', 0).lods[0].leaves!.position;
    expect(a.length).toBeGreaterThan(0);
    expect(treeVariant(ez, 'fir', 0).lods[0].leaves!.position).toBe(a);
  });
});

describe('tree detail budgets', () => {
  // Triangles per tree, wood plus leaves. A forest hole has a few hundred trees inside the
  // full-detail range and well over a thousand past it, so the far levels must be lean.
  const BUDGET = [8000, 1600, 750, 350];
  const SHADOW_BUDGET = 2400;
  const tris = (l: LodGeometry) => ((l.wood?.index.length ?? 0) + (l.leaves?.index.length ?? 0)) / 3;
  it('each level of detail stays within its triangle budget', () => {
    expect(BUDGET.length).toBe(LOD_SPECS.length);
    const over: string[] = [];
    for (const species of ALL) {
      for (let v = 0; v < variantCount(species); v++) {
        const tv = treeVariant(needsEz(species) ? ez : null, species, v);
        tv.lods.forEach((l, i) => {
          if (tris(l) > BUDGET[i]) over.push(`${species}#${v} lod${i} ${tris(l)}`);
        });
        if (tris(tv.shadow) > SHADOW_BUDGET) over.push(`${species}#${v} shadow ${tris(tv.shadow)}`);
      }
    }
    expect(over).toEqual([]);
  });

  it('each level is cheaper than the one before it', () => {
    const bad: string[] = [];
    for (const species of ALL) {
      const lods = treeVariant(needsEz(species) ? ez : null, species, 0).lods;
      for (let i = 1; i < lods.length; i++) if (tris(lods[i]) > tris(lods[i - 1])) bad.push(`${species} lod${i}`);
    }
    expect(bad).toEqual([]);
  });
});
