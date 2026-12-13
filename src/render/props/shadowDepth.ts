/**
 * three draws shadow casters without a customDepthMaterial through one shared depth material and
 * copies each caster's `map` onto it. Its program is not rebuilt when a later caster has no map, so
 * the last map stays bound: after a hole view frees its textures, the next frame's shadow pass
 * uploads a freed texture again and it is never released. Casters here that carry a map get a depth
 * material of their own instead, which goes away with the view.
 */
import { Mesh, MeshDepthMaterial, type Material, type Object3D } from 'three';

function hasMap(m: Material | Material[]): boolean {
  const list = Array.isArray(m) ? m : [m];
  return list.some((x) => (x as Material & { map?: unknown }).map);
}

/** Give every shadow caster under `root` that has a map its own depth material. Dispose the result with the view. */
export function ownShadowDepth(root: Object3D): MeshDepthMaterial {
  const depth = new MeshDepthMaterial();
  depth.name = 'ace-props-depth';
  root.traverse((o) => {
    if (!(o instanceof Mesh) || !o.castShadow || o.customDepthMaterial) return;
    if (hasMap(o.material)) o.customDepthMaterial = depth;
  });
  return depth;
}
