/**
 * The hole view: the terrain (ground, water, grass, lines, backdrop) plus the props (trees,
 * rocks, basket, tee pad). Props load through a guarded dynamic import, so the ground still shows
 * while that module is unfinished or failing; the basket is then a stand-in that does nothing.
 */
import { Group, Object3D, type PerspectiveCamera } from 'three';
import type { BasketView, GameRenderer, HoleView, HoleWorld, WindState } from '../core/types';
import type { PropsView } from './props';
import { createTerrainView } from './terrain';

function nullBasket(): BasketView {
  const object = new Object3D();
  object.name = 'ace-basket-missing';
  return { object, hit() {}, update() {} };
}

async function loadProps(gr: GameRenderer, world: HoleWorld): Promise<PropsView | null> {
  try {
    const mod = await import('./props');
    return await mod.createPropsView(gr, world);
  } catch (err) {
    console.warn('Hole view: props unavailable, showing terrain only.', err);
    return null;
  }
}

export async function buildHoleView(gr: GameRenderer, world: HoleWorld): Promise<HoleView> {
  const [terrainR, propsR] = await Promise.allSettled([createTerrainView(gr, world), loadProps(gr, world)]);
  const props = propsR.status === 'fulfilled' ? propsR.value : null;
  if (terrainR.status === 'rejected') {
    props?.dispose();
    throw terrainR.reason;
  }
  const terrain = terrainR.value;
  const object = new Group();
  object.name = `ace-hole-${world.courseId}-${world.number}`;
  object.add(terrain.object);
  if (props) object.add(props.object);
  const basket = props?.basket ?? nullBasket();
  let disposed = false;
  return {
    object,
    basket,
    update(dt: number, camera: PerspectiveCamera, wind: WindState) {
      if (disposed) return;
      terrain.update(dt, camera, wind);
      props?.update(dt, camera, wind);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      object.removeFromParent();
      terrain.dispose();
      props?.dispose();
    },
  };
}
