/**
 * The hole view: the terrain (ground, water, grass, lines, backdrop) plus the props (trees,
 * rocks, basket, tee pad) and the wildlife. Props load through a guarded dynamic import, so the ground still shows
 * while that module is unfinished or failing; the basket is then a stand-in that does nothing.
 */
import { Group, Object3D, type PerspectiveCamera } from 'three';
import type { BasketView, GameRenderer, HoleView, HoleWorld, Vec3, WindState } from '../core/types';
import type { PropsView } from './props';
import { job } from './jobs';
import { pace } from './pace';
import { createTerrainView } from './terrain';
import { createHoleWildlife, type WildlifeView } from './wildlife';

function nullBasket(): BasketView {
  const object = new Object3D();
  object.name = 'ace-basket-missing';
  return { object, hit() {}, update() {} };
}

/** Wildlife is cosmetic: if it fails to build, the hole plays without it. */
function loadWildlife(gr: GameRenderer, world: HoleWorld): WildlifeView | null {
  try {
    return createHoleWildlife(gr, world);
  } catch (err) {
    console.warn('Hole view: wildlife unavailable.', err);
    return null;
  }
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
  await pace();
  const wildlife = job('build: wildlife', () => loadWildlife(gr, world));
  if (wildlife) object.add(wildlife.object);
  const basket = props?.basket ?? nullBasket();
  let disposed = false;
  return {
    object,
    basket,
    update(dt: number, camera: PerspectiveCamera, wind: WindState) {
      if (disposed) return;
      terrain.update(dt, camera, wind);
      props?.update(dt, camera, wind);
      wildlife?.update(dt, camera, wind);
    },
    setDisc(position: Vec3 | null) {
      wildlife?.setDisc(position);
    },
    setGolfer(position: Vec3 | null) {
      wildlife?.setGolfer(position);
    },
    setPace(k: number) {
      wildlife?.setPace(k);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      object.removeFromParent();
      terrain.dispose();
      props?.dispose();
      wildlife?.dispose();
    },
  };
}
