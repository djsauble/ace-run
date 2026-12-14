/**
 * Props for one hole (DESIGN §11, Trees and props): trees, shrubs, snags, ferns, rocks, walls, the
 * basket, tee pads and signs, mando posts, and drop zones. createPropsView builds them for a HoleWorld and
 * adds nothing to the scene itself; the caller adds `object`. createDiscView makes a flying disc.
 */
import { Group, type Object3D, type PerspectiveCamera } from 'three';
import type { BasketView, DiscDef, DiscView, GameRenderer, HoleWorld, WindState } from '../../core/types';
import { job } from '../jobs';
import { pace } from '../pace';
import { asAceRenderer } from '../renderer';
import { createBasketView, type AceBasketView } from './basket';
import { createDiscView as makeDiscView } from './disc';
import { farForestTrees } from './farForest';
import { createHedges, findHedges } from './hedges';
import { createFernLayer, type FernLayer } from './ferns';
import { createRockSystem, type RockSystem } from './rocks';
import { createTeeKit, type TeeKit } from './tee';
import { createTreeSystem, type TreeSystem, type TreeSystemStats } from './trees';
import { createWallSystem, type WallSystem, type WallSystemStats } from './walls';

export interface PropsView {
  object: Object3D;
  basket: BasketView;
  update(dt: number, camera: PerspectiveCamera, wind: WindState): void;
  dispose(): void;
}

/** The concrete props view, with counters for debug scenes and tests. */
export interface AcePropsView extends PropsView {
  basket: AceBasketView;
  stats(): { trees: TreeSystemStats; ferns: number; rocks: number; walls: WallSystemStats | null };
}

export async function createPropsView(gr: GameRenderer, world: HoleWorld): Promise<PropsView> {
  return createAcePropsView(gr, world);
}

export async function createAcePropsView(gr: GameRenderer, world: HoleWorld): Promise<AcePropsView> {
  const ace = asAceRenderer(gr);
  const root = new Group();
  root.name = `ace-props-${world.courseId}-${world.number}`;
  const basket = job('build: basket', () => createBasketView(world.number));
  // The wood past the bounds joins the hole's own trees, drawn only; cheaper tiers get less of it.
  const far = job('build: far forest', () => farForestTrees(world, { budget: ace.quality().treeFullDetailM / 80 }));
  // Shrubs in a clipped row are drawn as one hedge instead.
  const hedgeRuns = findHedges(world);
  const inHedge = new Set(hedgeRuns.flatMap((r) => r.members));
  const own = inHedge.size ? world.trees.filter((_, i) => !inHedge.has(i)) : world.trees;
  const parts = await Promise.allSettled([
    createTreeSystem(ace, far.length ? [...own, ...far] : own, world, { sceneryFrom: own.length }),
    job('build: rocks', () => createRockSystem(ace, world.rocks, world.theme)),
    job('build: tee kit', () => createTeeKit(ace, world)),
    // Most holes have no walls; they build nothing for them.
    (world.walls?.length ?? 0) > 0 ? job('build: walls', () => createWallSystem(ace, world)) : Promise.resolve(null),
  ]);
  const built = parts.flatMap((p) => (p.status === 'fulfilled' && p.value ? [p.value] : []));
  await pace();
  let ferns: FernLayer | null = null;
  try {
    const failed = parts.find((p): p is PromiseRejectedResult => p.status === 'rejected');
    if (failed) throw failed.reason;
    ferns = job('build: ferns', () => createFernLayer(world, (built[0] as TreeSystem).wind, Math.min(4, ace.quality().anisotropy)));
  } catch (err) {
    // Free whatever did build, so a failed hole leaves nothing on the GPU.
    for (const b of built) b.dispose();
    ferns?.dispose();
    basket.dispose();
    throw err;
  }
  const [trees, rocks, tee] = built as [TreeSystem, RockSystem, TeeKit];
  const walls = (built[3] as WallSystem | undefined) ?? null;
  basket.object.position.set(world.basket.x, world.basket.y, world.basket.z);
  const hedges = job('build: hedges', () => createHedges(world, hedgeRuns));
  root.add(trees.object, rocks.object, tee.object, ferns.object, hedges.object, basket.object);
  if (walls) root.add(walls.object);

  let disposed = false;
  const t = trees;
  const r = rocks;
  const k = tee;
  const f = ferns;
  return {
    object: root,
    basket,
    update(dt, camera, wind) {
      if (disposed) return;
      t.update(dt, camera, wind);
      r.update(camera);
      f.update(camera);
      walls?.update(camera);
      const d = camera.position.distanceTo(basket.object.position);
      // The canvas's buffer height, not its CSS size: reading layout every frame could stall the page.
      const h = ace.three.domElement.height || 720;
      basket.setViewDistance(d, (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / h);
      basket.update(dt);
    },
    stats: () => ({ trees: t.stats(), ferns: f.count, rocks: world.rocks.length, walls: walls?.stats() ?? null }),
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      t.dispose();
      r.dispose();
      k.dispose();
      f.dispose();
      hedges.dispose();
      walls?.dispose();
      basket.dispose();
    },
  };
}

export function createDiscView(disc: DiscDef): DiscView {
  return makeDiscView(disc);
}
