/**
 * Every part builder, in build order. view.ts runs them all; the list is fixed (see types.ts).
 * Skin layers composite by stage (layers.ts), not by this order.
 */
import { buildClothes } from './clothes';
import { buildEyewear } from './eyewear';
import { buildFace } from './face';
import { buildFacialHair } from './facialHair';
import { buildHair } from './hair';
import { buildHeadwear } from './headwear';
import { buildShoes } from './shoes';
import type { PartBuilder, PartName } from './types';

export const PARTS: readonly { name: PartName; build: PartBuilder }[] = [
  { name: 'face', build: buildFace },
  { name: 'hair', build: buildHair },
  { name: 'facialHair', build: buildFacialHair },
  { name: 'clothes', build: buildClothes },
  { name: 'shoes', build: buildShoes },
  { name: 'headwear', build: buildHeadwear },
  { name: 'eyewear', build: buildEyewear },
];

/** Parts the bare debug option skips. */
export const CLOTHING_PARTS: ReadonlySet<PartName> = new Set(['clothes', 'shoes']);
