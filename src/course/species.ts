import type { SpeciesDef, SpeciesId } from '../core/types';

/**
 * Tree and shrub sizes. Ranges are [min, max] in meters for a mature plant. The scatter also grows
 * young trees down to about half the minimum height, so a stand has a believable spread of ages.
 * Hand-placed singles use the middle of each range times their `scale`.
 */
export const SPECIES: Record<SpeciesId, SpeciesDef> = {
  // Old-growth Douglas fir: tall, self-pruned, a narrow crown high up.
  fir: { id: 'fir', label: 'Douglas fir', archetype: 'conifer', height: [30, 45], trunkRadius: [0.35, 0.8], canopyRadius: [3, 5], canopyBottom: [0.3, 0.5], branchiness: 0.35 },
  // Western red cedar: buttressed trunk and drooping limbs that stay low.
  cedar: { id: 'cedar', label: 'Red cedar', archetype: 'conifer', height: [25, 40], trunkRadius: [0.45, 1.0], canopyRadius: [3.5, 6], canopyBottom: [0.1, 0.25], branchiness: 0.45 },
  // Bigleaf maple: the widest crown in the forest.
  maple: { id: 'maple', label: 'Bigleaf maple', archetype: 'broadleaf', height: [15, 28], trunkRadius: [0.25, 0.6], canopyRadius: [5, 9], canopyBottom: [0.3, 0.45], branchiness: 0.25 },
  alder: { id: 'alder', label: 'Red alder', archetype: 'broadleaf', height: [12, 24], trunkRadius: [0.15, 0.35], canopyRadius: [3, 5], canopyBottom: [0.4, 0.6], branchiness: 0.2 },
  // Shore pine: short, bushy, and bent by the wind.
  pine: { id: 'pine', label: 'Shore pine', archetype: 'conifer', height: [5, 14], trunkRadius: [0.12, 0.3], canopyRadius: [2, 4.5], canopyBottom: [0.15, 0.4], branchiness: 0.35 },
  // Coast live oak: low, broad, and dense.
  oak: { id: 'oak', label: 'Live oak', archetype: 'broadleaf', height: [8, 18], trunkRadius: [0.3, 0.75], canopyRadius: [5, 10], canopyBottom: [0.2, 0.35], branchiness: 0.3 },
  cottonwood: { id: 'cottonwood', label: 'Cottonwood', archetype: 'broadleaf', height: [15, 27], trunkRadius: [0.4, 0.9], canopyRadius: [5, 9], canopyBottom: [0.3, 0.45], branchiness: 0.2 },
  // Utah juniper: shrubby, often branched to the ground.
  juniper: { id: 'juniper', label: 'Juniper', archetype: 'conifer', height: [3, 6], trunkRadius: [0.12, 0.3], canopyRadius: [1.2, 2.8], canopyBottom: [0, 0.2], branchiness: 0.5 },
  pinyon: { id: 'pinyon', label: 'Pinyon pine', archetype: 'conifer', height: [5, 10], trunkRadius: [0.15, 0.3], canopyRadius: [2, 4], canopyBottom: [0.1, 0.25], branchiness: 0.4 },
  // Birch: slim trunk, a light, airy crown.
  birch: { id: 'birch', label: 'Birch', archetype: 'broadleaf', height: [8, 15], trunkRadius: [0.07, 0.15], canopyRadius: [1.6, 3.0], canopyBottom: [0.35, 0.5], branchiness: 0.14 },
  // Oregon white oak: a mossy trunk that forks low, and heavy, crooked limbs that reach out and down.
  garry: { id: 'garry', label: 'Oregon white oak', archetype: 'broadleaf', height: [16, 32], trunkRadius: [0.26, 0.55], canopyRadius: [4.5, 8.5], canopyBottom: [0.2, 0.36], branchiness: 0.24 },
  snag: { id: 'snag', label: 'Snag', archetype: 'snag', height: [6, 25], trunkRadius: [0.2, 0.6], canopyRadius: [0, 0], canopyBottom: [1, 1], branchiness: 0 },
  // Salal, salmonberry, coyote brush.
  shrub: { id: 'shrub', label: 'Shrub', archetype: 'shrub', height: [0.8, 2.5], trunkRadius: [0.04, 0.1], canopyRadius: [0.7, 1.8], canopyBottom: [0, 0.1], branchiness: 0.7 },
  // Snowberry, blackberry, and wild rose in a low, sprawling mound.
  bramble: { id: 'bramble', label: 'Brush', archetype: 'shrub', height: [0.7, 2.2], trunkRadius: [0.03, 0.05], canopyRadius: [1.2, 2.4], canopyBottom: [0, 0.1], branchiness: 0.7 },
  // Hazel, ninebark, and wild rose grown into one mass, over a person's head.
  thicket: { id: 'thicket', label: 'Thicket', archetype: 'shrub', height: [2.2, 4.5], trunkRadius: [0.04, 0.07], canopyRadius: [1.5, 2.8], canopyBottom: [0, 0.1], branchiness: 0.7 },
  // Big sagebrush: knee to waist high.
  sage: { id: 'sage', label: 'Sagebrush', archetype: 'shrub', height: [0.4, 1.2], trunkRadius: [0.03, 0.07], canopyRadius: [0.4, 1.0], canopyBottom: [0, 0.1], branchiness: 0.6 },
};
