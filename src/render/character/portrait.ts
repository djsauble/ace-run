/** Head-and-shoulders portraits for menus. Uses only the GameRenderer's snapshot. */
import * as THREE from 'three';
import type { GameRenderer, GolferDef } from '../../core/types';
import { createCharacterView } from './character';

const cache = new Map<string, Promise<string>>();

function key(def: GolferDef, size: number): string {
  return `${def.id}|${size}|${JSON.stringify(def.appearance)}`;
}

/** Lights a portrait scene: warm key, cool fill, a rim to lift hair off the backdrop. */
export function portraitLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xf2f4ff, 0x6d6152, 1.1));
  const key = new THREE.DirectionalLight(0xfff0e0, 2.6);
  key.position.set(-1.2, 1.6, -2.2);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.8);
  fill.position.set(1.6, 0.4, -1.4);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 1.6);
  rim.position.set(0.8, 1.4, 2.2);
  scene.add(rim);
}

export function renderPortrait(gr: GameRenderer, def: GolferDef, size: number): Promise<string> {
  const k = key(def, size);
  const hit = cache.get(k);
  if (hit) return hit;
  const job = (async () => {
    const ch = createCharacterView(def);
    await ch.ready;
    ch.setClipPose('idle', 0.4);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#D9D6CE');
    portraitLights(scene);
    scene.add(ch.object);
    ch.object.updateMatrixWorld(true);
    const head = ch.bonePosition('head', new THREE.Vector3());
    const H = def.appearance.heightM;
    const target = head.clone().add(new THREE.Vector3(0, -0.02 * (H / 1.8), 0));
    const camera = new THREE.PerspectiveCamera(24, 1, 0.05, 20);
    camera.position.copy(target).add(new THREE.Vector3(-0.38, 0.05, -1.3));
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    const url = gr.snapshot(scene, camera, size, size);
    ch.dispose();
    return url;
  })();
  cache.set(k, job);
  job.catch(() => cache.delete(k));
  return job;
}
