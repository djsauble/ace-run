/**
 * The hole's ground, water, grass, boundary lines, and backdrop (DESIGN §11, Ground).
 *
 * createTerrainView builds everything for one HoleWorld and adds nothing to the scene itself:
 * the caller adds `object`. update() follows the camera (grass, reflections) and the wind;
 * dispose() frees every GPU resource the view made. Shared ground textures are reference
 * counted per renderer, so building the next hole before disposing the last reuses them.
 */
import { Group, type Object3D, type PerspectiveCamera, type Vector4 } from 'three';
import type { GameRenderer, HoleWorld, WindState } from '../../core/types';
import { asAceRenderer } from '../renderer';
import { createBackdrop } from './backdrop';
import { createGrass } from './grass';
import { createLines } from './lines';
import { createGroundMaterial, makeGroundMeshes, type SeaInfo } from './ground';
import { THEME_GROUND } from './layers';
import { marshField } from './marsh';
import { createMarshTufts, createReeds, REED_FOLD, TUFT_STEMS } from './reeds';
import { buildSplat } from './splat';
import { acquireGroundArrays, acquireNoiseTexture, acquireWaterNormals, setGroundAnisotropy } from './textures';
import { createWater, seaOutline } from './water';

/** Stems Low draws per marsh tussock, and where it folds half of them away (m; see REED_FOLD). */
const LOW_TUFT_STEMS = 4;
const LOW_TUFT_FOLD: readonly [number, number] = [16, 32];

export interface TerrainView {
  object: Object3D;
  update(dt: number, camera: PerspectiveCamera, wind: WindState): void;
  dispose(): void;
}

/** Debug views of the ground shader: 0 off, 1 albedo, 2 roughness, 3 normals, 4 surface slots. */
const debugViews = new WeakMap<Object3D, (view: number) => void>();
export function setTerrainDebugView(root: Object3D, mode: number): void {
  root.traverse((o) => debugViews.get(o)?.(mode));
}

export async function createTerrainView(gr: GameRenderer, world: HoleWorld): Promise<TerrainView> {
  const ace = asAceRenderer(gr);
  const arraysRef = acquireGroundArrays(ace, world.theme);
  const noiseRef = acquireNoiseTexture(ace);
  const waterRef = world.water.length > 0 ? acquireWaterNormals(ace) : null;
  const releases = [arraysRef.release, noiseRef.release];
  if (waterRef) releases.push(waterRef.release);
  const disposers: (() => void)[] = [];
  try {
    const [arrays, noise, waterNormals] = await Promise.all([arraysRef.value, noiseRef.value, waterRef?.value ?? null]);
    const splat = buildSplat(world);
    disposers.push(() => splat.dispose());

    const sea: SeaInfo | null = seaOutline(world);

    const marsh = marshField(world);
    const ground = createGroundMaterial({
      world, splat, albedo: arrays.albedo, detail: arrays.detail, noise, slotLayer: arrays.slotLayer, rockSideLayer: arrays.rockSideLayer, sea, marsh,
    });
    disposers.push(() => ground.dispose());
    const meshes = makeGroundMeshes(world, ground.material, sea);
    disposers.push(() => {
      meshes.grid.geometry.dispose();
      meshes.skirt.geometry.dispose();
    });

    const root = new Group();
    root.name = 'ace-terrain';
    root.add(meshes.grid, meshes.skirt);
    debugViews.set(root, (m) => ground.setDebug(m));

    const grass = createGrass({ world, splat, noise, shared: ground.uniforms, marsh: marsh !== null });
    disposers.push(() => grass.dispose());
    root.add(...grass.meshes);

    const water = waterNormals
      ? createWater({ ace, world, splat, normals: waterNormals, shared: ground.uniforms, hideInReflection: grass.meshes })
      : null;
    if (water?.mesh) root.add(water.mesh);
    if (water) disposers.push(() => water.dispose());

    const reeds = createReeds(world, ground.uniforms);
    if (reeds.mesh) root.add(reeds.mesh);
    disposers.push(() => reeds.dispose());
    const tufts = createMarshTufts(world, marsh, ground.uniforms);
    if (tufts.mesh) root.add(tufts.mesh);
    disposers.push(() => tufts.dispose());

    const lines = createLines(world);
    root.add(lines.object);
    disposers.push(() => lines.dispose());

    const backdrop = createBackdrop(ace, world, sea);
    root.add(...backdrop.object);
    disposers.push(() => backdrop.dispose());

    // The view on screen sets the haze: a next hole built in the background must not move it.
    const fogEdge = THEME_GROUND[world.theme].fogEdge;
    const applyFog = () => {
      ace.setFogBaseHeight(splat.baseHeight);
      ace.setFogEdge(fogEdge[0], fogEdge[1]);
    };
    applyFog();
    const windG = ground.uniforms.uWindG.value as Vector4;
    let time = 0;

    const applyQuality = () => {
      const q = ace.quality();
      ground.setDetail(q.id === 'low' ? 'low' : 'full');
      grass.setBudget(q.grassBlades);
      ground.uniforms.uGrassOn.value = q.grassBlades > 0 ? 1 : 0;
      water?.setReflection(q.water.reflection, q.water.size);
      // Low keeps a third of each marsh tussock's stems, folds half of those nearer, and leaves
      // them out of the shadow maps (they stand in open ground): from the tee the stand reads
      // the same, and thousands of thin stems cost a fraction as much.
      const low = q.id === 'low';
      tufts.setStems?.(low ? LOW_TUFT_STEMS : TUFT_STEMS);
      tufts.setFold?.(...(low ? LOW_TUFT_FOLD : REED_FOLD));
      tufts.setShadowed?.(!low);
      setGroundAnisotropy(ace, arrays);
    };
    applyQuality();
    const offQuality = ace.onQualityChange(applyQuality);
    disposers.push(offQuality);

    let disposed = false;
    return {
      object: root,
      update(dt, camera, wind) {
        if (disposed) return;
        applyFog();
        time += dt;
        windG.set(Math.sin(wind.heading), -Math.cos(wind.heading), Math.min(1, Math.max(0, wind.speed) / 12), time);
        grass.update(dt, wind);
        water?.update(dt, camera, wind);
        backdrop.update();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        root.removeFromParent();
        for (const d of disposers.splice(0)) d();
        for (const r of releases.splice(0)) r();
      },
    };
  } catch (err) {
    for (const d of disposers.splice(0)) d();
    for (const r of releases.splice(0)) r();
    throw err;
  }
}
