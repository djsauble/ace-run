/**
 * One tree at every display level, side by side, seen from a chosen distance, to judge what each
 * level loses where it is used.
 *
 *   /?scene=render-props-lods&species=fir&dist=120&quality=high
 *
 * Params: species, variant, dist=<m> (camera to the row), fov (default 55), height=<m> (tree height,
 * default the species' middle), time, hud=0. Crop and zoom the shot with render-props-compare.
 */
import type { DebugScene, SpeciesId, TreeInstance } from '../../core/types';
import { SPECIES } from '../../course/species';
import { setupPropsScene } from '../../render/props/debugKit';
import { LOD_SPECS } from '../../render/props/treeGeometry';
import { createTreeSystem, type TreeSystem } from '../../render/props/trees';

const scene: DebugScene = async (ctx) => {
  const s = await setupPropsScene(ctx, { theme: 'forest' });
  const p = ctx.params;
  const sp = (p.get('species') ?? 'fir') as SpeciesId;
  const def = SPECIES[sp] ?? SPECIES.fir;
  const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
  const height = Number(p.get('height') ?? mid(def.height));
  const canopy = mid(def.canopyRadius);
  const gap = Math.max(canopy * 2.4, 3);
  const levels = LOD_SPECS.length;
  const systems: TreeSystem[] = [];
  for (let l = 0; l < levels; l++) {
    const t: TreeInstance = {
      id: 1, species: sp, archetype: def.archetype, x: (l - (levels - 1) / 2) * gap, y: 0, z: 0, height,
      trunkRadius: mid(def.trunkRadius), canopyRadius: def.archetype === 'snag' ? 0 : canopy,
      canopyBottom: def.archetype === 'snag' ? height : height * mid(def.canopyBottom),
      variant: Number(p.get('variant') ?? 0), rotation: 0.7,
    };
    const sys = await createTreeSystem(s.ace, [t], undefined, { forceLod: l });
    s.ace.scene.add(sys.object);
    systems.push(sys);
  }
  const cam = s.camera;
  const dist = Number(p.get('dist') ?? 60);
  cam.fov = Number(p.get('fov') ?? 55);
  cam.position.set(0, 1.7, dist);
  cam.lookAt(0, height * 0.45, 0);
  cam.updateProjectionMatrix();
  s.onFrame((dt) => {
    for (const sys of systems) sys.update(dt, cam, s.wind);
  });
  await s.frames(6);
  s.hud(`${def.label} ${height.toFixed(1)} m at ${dist} m: levels 0..${levels - 1}, left to right`);
  ctx.ready();
};

export default scene;
