/**
 * Every tree species in a row, at its typical size, each with a 1.8 m figure for scale.
 *
 *   /?scene=render-props-trees&theme=forest&time=midday
 *
 * Params: species=fir,cedar (subset), view=row|near|low|top|bark (bark: with focus), focus=<species> (frame one tree),
 * variant=<n> (all trees use this variant), young=1 (young sizes), wind=<m/s>, quality, hud=0, labels=0.
 */
import type { DebugScene, SpeciesId, TreeInstance } from '../../core/types';
import { SPECIES } from '../../course/species';
import { scaleFigure, setupPropsScene } from '../../render/props/debugKit';
import { createTreeSystem } from '../../render/props/trees';

const ORDER: SpeciesId[] = ['sage', 'shrub', 'juniper', 'pinyon', 'pine', 'oak', 'alder', 'birch', 'snag', 'maple', 'garry', 'cottonwood', 'cedar', 'fir'];

const scene: DebugScene = async (ctx) => {
  const s = await setupPropsScene(ctx);
  const p = ctx.params;
  const list = (p.get('species')?.split(',').filter((x): x is SpeciesId => x in SPECIES)) ?? ORDER;
  const young = p.get('young') === '1';
  const variant = p.get('variant');

  const trees: TreeInstance[] = [];
  let x = 0;
  const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
  list.forEach((sp, i) => {
    const def = SPECIES[sp];
    const f = young ? 0.6 : 1;
    const height = mid(def.height) * f;
    const canopy = mid(def.canopyRadius) * (young ? 0.75 : 1);
    const gap = Math.max(canopy, 1.5);
    x += gap;
    trees.push({
      id: i, species: sp, archetype: def.archetype, x, y: 0, z: 0, height,
      trunkRadius: mid(def.trunkRadius) * (young ? 0.7 : 1), canopyRadius: def.archetype === 'snag' ? 0 : canopy,
      canopyBottom: def.archetype === 'snag' ? height : height * mid(def.canopyBottom),
      variant: variant !== null ? Number(variant) : i, rotation: i * 1.3,
    });
    const fig = scaleFigure();
    fig.position.set(x + Math.max(def.trunkRadius[1], 0.3) + 0.9, 0, 1.2);
    s.ace.scene.add(fig);
    s.label(`${def.label} ${height.toFixed(1)} m`, x, -0.2, 2);
    x += gap + 1.2;
  });
  const t0 = performance.now();
  const sys = await createTreeSystem(s.ace, trees);
  s.out.buildMs = Math.round(performance.now() - t0);
  s.ace.scene.add(sys.object);

  const cam = s.camera;
  const width = x;
  const view = p.get('view') ?? 'row';
  const focus = p.get('focus') as SpeciesId | null;
  const target = focus ? trees.find((t) => t.species === focus) : null;
  if (target && view === 'bark') {
    // The lower trunk from a step away.
    cam.fov = 45;
    cam.position.set(target.x + 0.6, 1.2, 2.2);
    cam.lookAt(target.x, 0.8, 0);
  } else if (target) {
    const d = Math.max(target.height * 1.25, target.canopyRadius * 3, 4);
    cam.fov = 40;
    cam.position.set(target.x + d * 0.25, view === 'low' ? 1.6 : target.height * 0.45, d);
    cam.lookAt(target.x, view === 'low' ? target.height * 0.35 : target.height * 0.48, 0);
  } else if (view === 'near') {
    cam.fov = 50;
    cam.position.set(width * 0.25, 1.7, 14);
    cam.lookAt(width * 0.2, 3, 0);
  } else if (view === 'top') {
    cam.fov = 45;
    cam.position.set(width / 2, 120, 0.1);
    cam.lookAt(width / 2, 0, 0);
  } else {
    cam.fov = 35;
    const tallest = Math.max(...trees.map((t) => t.height));
    cam.position.set(width / 2, tallest * 0.45, Math.max(width * 0.95, tallest * 1.9));
    cam.lookAt(width / 2, tallest * 0.38, 0);
  }
  cam.updateProjectionMatrix();

  s.onFrame((dt) => sys.update(dt, cam, s.wind));
  await s.frames(4);
  sys.rebin(cam);
  await s.frames(6);
  const info = s.ace.info();
  s.out.info = info;
  s.out.trees = sys.stats();
  s.hud(`trees ${trees.length}  build ${s.out.buildMs} ms  draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(0)}k`);
  ctx.ready();
};

export default scene;
