/**
 * Headwear (appearance.headwear: none, cap, capBackward, flatCap, beanie, visor, bucket, sunHat,
 * fedora, headband; color, accent, under).
 *
 * The first renderer's hats (character/accessories.ts and hats.ts), fitted to this golfer's own
 * skull by headwear-fit.ts and ridden rigidly on the head bone. Colors as the first renderer uses
 * them: `color` for the crown and brim, `accent` for bands, buttons, and the chin cord, `under` for
 * the underside of a brim and the inside of a sun hat's neck flap (defaults to `color`).
 *
 * Hair under a hat is the hair part's to trim: it reads headwearCover(ctx) (headwear-fit.ts), the same
 * fit this part draws, so the two agree on every head.
 */
import * as THREE from 'three';
import type { HatMat } from '../../character/hats';
import { setHairCut } from './hair';
import { headwearFit, type HeadwearFit } from './headwear-fit';
import type { PartContext, PartResult } from './types';

export { headwearCover, type HeadwearCover } from './headwear-fit';

function fabric(hex: string, roughness = 0.84): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: hex, roughness, sheen: 0.8, sheenRoughness: 0.7, sheenColor: new THREE.Color(0.3, 0.3, 0.3), side: THREE.DoubleSide,
  });
}

/** Meshes for a fitted hat, bind space, in the golfer's colors. */
export function hatGroup(fit: HeadwearFit, hw: PartContext['app']['headwear']): { group: THREE.Group; dispose(): void } {
  const mats: Record<HatMat, THREE.MeshPhysicalMaterial> = {
    main: fabric(hw.color),
    accent: fabric(hw.accent, 0.7),
    under: fabric(hw.under ?? hw.color),
  };
  const group = new THREE.Group();
  group.name = `headwear:${fit.style}`;
  for (const p of fit.pieces) {
    const m = new THREE.Mesh(p.geometry, mats[p.mat]);
    m.name = `${fit.style}:${p.role}`;
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  }
  return {
    group,
    dispose() {
      for (const p of fit.pieces) p.geometry.dispose();
      for (const m of Object.values(mats)) m.dispose();
    },
  };
}

export function buildHeadwear(ctx: PartContext): PartResult {
  const fit = headwearFit(ctx);
  if (!fit) return { dispose() {} };
  // Tell the hair part where this hat's band really is and how much room it leaves under it.
  setHairCut(ctx, fit.hairCut);
  const { group, dispose } = hatGroup(fit, ctx.app.headwear);
  return { rigid: [{ bone: 'head', object: group }], dispose };
}
