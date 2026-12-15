/**
 * The parts of a hole view that are plain data and cost the most to make: the tee sign map's ground
 * raster, the wood past the bounds, the wildlife's habitat, where the ferns and reeds grow, and the
 * water's surface. The preview worker makes them from
 * its own copy of the world while the hole summary shows; the main thread gives them to its world
 * before the view builds, and each builder takes its part instead of making it (or makes it itself,
 * a piece at a time, when none was given). Node-safe.
 */
import type { HoleWorld } from '../core/types';
import { giveHoleMapGround, holeMapGround, type HoleMapGround } from '../course/holemap';
import { farForestTrees, giveFarForest, packFarForest, type FarForestData } from './props/farForest';
import { fernSpots, giveFernSpots } from './props/fernSpots';
import { SIGN_H, SIGN_MAP, SIGN_W } from './props/signMap';
import type { GeometryData } from './terrain/groundData';
import { giveReeds, reedData, type ReedData } from './terrain/reedData';
import { giveWaterBody, waterBodyData } from './terrain/waterData';
import { giveHabitat, Habitat, type HabitatData } from './wildlife/habitat';

export interface HolePieces {
  sign: HoleMapGround;
  far: FarForestData;
  habitat: HabitatData;
  ferns: Float64Array;
  /** The water's surface, or null without water. */
  water: GeometryData | null;
  reeds: ReedData;
}

/** Everything in HolePieces for a world; `farBudget` as farForestBudget gives it for the tier the view builds at. */
export function holePieces(world: HoleWorld, farBudget: number): HolePieces {
  return {
    sign: holeMapGround(world, SIGN_MAP, SIGN_W, SIGN_H),
    far: packFarForest(farForestTrees(world, { budget: farBudget }), farBudget),
    habitat: new Habitat(world).data(),
    ferns: Float64Array.from(fernSpots(world)),
    water: waterBodyData(world),
    reeds: reedData(world),
  };
}

/** The buffers in the pieces that can move rather than copy (the sign's hillshade stays with its world). */
export function holePiecesTransfer(p: HolePieces): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>([p.sign.pixels.buffer, p.far.nums.buffer, p.habitat.flags.buffer, p.habitat.shade.buffer, p.ferns.buffer] as ArrayBuffer[]);
  for (const a of p.water?.attributes ?? []) out.add(a.array.buffer as ArrayBuffer);
  out.add(p.reeds.reeds.buffer as ArrayBuffer);
  if (p.reeds.tufts) out.add(p.reeds.tufts.buffer as ArrayBuffer);
  return [...out];
}

/** Hands each piece to the builder that takes it for this world. */
export function giveHolePieces(world: HoleWorld, p: HolePieces): void {
  giveHoleMapGround(world, p.sign);
  giveFarForest(world, p.far);
  giveHabitat(world, p.habitat);
  giveFernSpots(world, p.ferns);
  if (p.water) giveWaterBody(world, p.water);
  giveReeds(world, p.reeds);
}
