/**
 * Grown, meshed tree variants, cached for the page's life as plain arrays. Each hole view makes its
 * own GPU buffers from them and frees those on dispose. Node-safe given the ez-tree module.
 */
import { createRng, hashSeed } from '../../core/rng';
import type { SpeciesId } from '../../core/types';
import { SPECIES } from '../../course/species';
import { conformCrown, growBrush, growCluster, growEz, growSnag, type EzModule, type Skeleton } from './skeleton';
import { buildVariant, LOD_SPECS, SHADOW_SPEC, type VariantGeometry } from './treeGeometry';
import { SPECIES_LOOK } from './treeSpecies';

const cache = new Map<string, VariantGeometry>();

export function needsEz(species: SpeciesId): boolean {
  return SPECIES_LOOK[species].grow.kind === 'ez';
}

export function variantCount(species: SpeciesId): number {
  return SPECIES_LOOK[species].variants;
}

export function growSkeleton(ez: EzModule | null, species: SpeciesId, index: number): Skeleton {
  const look = SPECIES_LOOK[species];
  const seed = hashSeed('ace-tree', species, index);
  let sk: Skeleton;
  if (look.grow.kind === 'ez') {
    if (!ez) throw new Error(`ez-tree is needed to grow ${species}`);
    // ez-tree takes small integer seeds; spread variants apart.
    sk = growEz(ez, look.grow.preset, (seed % 100000) + 1);
  } else if (look.grow.kind === 'snag') {
    sk = growSnag(createRng(seed));
  } else if (look.grow.kind === 'brush') {
    sk = growBrush(createRng(seed), look.grow.spec);
  } else {
    sk = growCluster(createRng(seed), look.grow.spec);
  }
  conformCrown(sk, look.crown.shape, look.crown.strength);
  return sk;
}

/** The meshed variant, built once per page. */
export function treeVariant(ez: EzModule | null, species: SpeciesId, index: number): VariantGeometry {
  const key = `${species}:${index}`;
  let v = cache.get(key);
  if (v) return v;
  const look = SPECIES_LOOK[species];
  const sk = growSkeleton(ez, species, index);
  // Meters per unit at the species' typical height, for bark tiling and the buried base.
  let top = 0;
  for (const b of sk.branches) for (let i = 0; i < b.n; i++) top = Math.max(top, b.c[i * 3 + 1]);
  for (let i = 0; i < sk.leafCount; i++) top = Math.max(top, sk.leaves[i * 8 + 1]);
  const sp = SPECIES[species];
  const midH = (sp.height[0] + sp.height[1]) / 2;
  const metersPerUnit = midH / Math.max(1e-6, top);
  v = buildVariant(sk, {
    metersPerUnit,
    flare: look.bark.flare,
    flareHeightM: look.bark.flareHeightM,
    barkTileM: look.bark.tileM,
    cardAspect: look.card.aspect,
    cardScale: look.card.scale,
    leafRound: look.card.round,
  }, LOD_SPECS, SHADOW_SPEC);
  cache.set(key, v);
  return v;
}

/** Forget cached variants (tests). */
export function clearTreeVariants(): void {
  cache.clear();
}
