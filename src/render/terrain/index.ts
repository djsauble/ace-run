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
import { job } from '../jobs';
import { pace, paced } from '../pace';
import { asAceRenderer } from '../renderer';
import { backdropSteps } from './backdrop';
import { createGrass } from './grass';
import { createLines } from './lines';
import { createGroundMaterial, makeGroundMeshes, type SeaInfo } from './ground';
import { takeGround } from './groundData';
import { THEME_GROUND } from './layers';
import { marshField } from './marsh';
import { takeReeds } from './reedData';
import { createMarshTufts, createReeds, REED_FOLD, TUFT_STEMS } from './reeds';
import { buildSplat } from './splat';
import { takeSplat } from './splatData';
import { acquireGroundArrays, acquireNoiseTexture, acquireWaterNormals, setGroundAnisotropy } from './textures';
import { createFarMirror, createWater, seaOutline, waterBodySteps } from './water';
import { takeWaterBody } from './waterData';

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
    await pace();
    // Made by the preview worker with the ground's geometry, when it was asked for; else made here.
    const splat = job('build: splat', () => takeSplat(world) ?? buildSplat(world));
    disposers.push(() => splat.dispose());

    const sea: SeaInfo | null = seaOutline(world);

    await pace();
    const marsh = job('build: marsh', () => marshField(world));
    const ground = job('build: ground material', () => createGroundMaterial({
      world, splat, albedo: arrays.albedo, detail: arrays.detail, noise, slotLayer: arrays.slotLayer, rockSideLayer: arrays.rockSideLayer, pathLayer: arrays.pathLayer, sea, marsh,
    }));
    disposers.push(() => ground.dispose());
    await pace();
    // Made by the preview worker while the hole was built, when it was asked for; else made here.
    const meshes = job('build: ground meshes', () => makeGroundMeshes(world, ground.material, sea, takeGround(world)));
    disposers.push(() => {
      meshes.grid.geometry.dispose();
      meshes.skirt.geometry.dispose();
    });

    const root = new Group();
    root.name = 'ace-terrain';
    root.add(meshes.grid, meshes.skirt);
    debugViews.set(root, (m) => ground.setDebug(m));

    await pace();
    const grass = job('build: grass', () => createGrass({ world, splat, noise, shared: ground.uniforms, marsh: marsh !== null }));
    disposers.push(() => grass.dispose());
    root.add(...grass.meshes);

    await pace();
    // Made by the preview worker while the summary showed, when it was asked for; else made here a body at a time.
    const body = waterNormals ? takeWaterBody(world) ?? await paced('build: water body', waterBodySteps(world)) : null;
    await pace();
    // The town stands differently in a pond's mirror (water.ts, FarMirror).
    const farMirror = waterNormals && world.theme === 'urban' && world.water.some((w) => w.kind === 'pond') ? createFarMirror() : null;
    const water = waterNormals
      ? job('build: water', () => createWater({ ace, world, splat, normals: waterNormals, shared: ground.uniforms, hideInReflection: grass.meshes, body, farMirror }))
      : null;
    if (water?.mesh) root.add(water.mesh);
    if (water) disposers.push(() => water.dispose());

    await pace();
    const placed = takeReeds(world);
    const reeds = job('build: reeds', () => createReeds(world, ground.uniforms, placed?.reeds));
    if (reeds.mesh) root.add(reeds.mesh);
    disposers.push(() => reeds.dispose());
    await pace();
    const tufts = job('build: reeds', () => createMarshTufts(world, marsh, ground.uniforms, placed?.tufts));
    if (tufts.mesh) root.add(tufts.mesh);
    disposers.push(() => tufts.dispose());

    await pace();
    const lines = job('build: lines', () => createLines(world));
    root.add(lines.object);
    disposers.push(() => lines.dispose());

    await pace();
    const backdrop = await paced('build: backdrop', backdropSteps(ace, world, sea, farMirror));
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
