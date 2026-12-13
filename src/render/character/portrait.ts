/** Head-and-shoulders portraits for menus. Uses only the GameRenderer's snapshot. */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CharacterClip, GameRenderer, GolferDef } from '../../core/types';
import { createGameHuman, firstBodiesForced, preloadHumans } from '../human/game';
import { createCharacterView } from './character';
import { bi } from './rig';

const cache = new Map<string, Promise<string>>();

function key(def: GolferDef, size: number): string {
  return `${def.id}|${size}|${firstBodiesForced() ? 'first' : 'human'}|${JSON.stringify(def.appearance)}`;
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

let roomEnv: { three: THREE.WebGLRenderer; texture: THREE.Texture } | null = null;

/**
 * Light for a MakeHuman portrait: the human studio's (src/render/human/studio.ts) soft room light
 * and warm key. Its physically based skin, hair, and cloth need image light to read; the first
 * renderer's lights alone leave cheekbones and brows glaring and the rest flat.
 */
function humanPortraitLights(scene: THREE.Scene, three: THREE.WebGLRenderer): void {
  if (roomEnv?.three !== three) {
    roomEnv?.texture.dispose();
    const pmrem = new THREE.PMREMGenerator(three);
    roomEnv = { three, texture: pmrem.fromScene(new RoomEnvironment(), 0.04).texture };
    pmrem.dispose();
  }
  scene.environment = roomEnv.texture;
  scene.environmentIntensity = 0.3;
  scene.add(new THREE.HemisphereLight(0xe8eef5, 0x5a5448, 0.6));
  const key = new THREE.DirectionalLight(0xfff1e2, 2.4);
  key.position.set(-1.6, 2.2, -2.6);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdbe6ff, 0.55);
  fill.position.set(4, 2, -2);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(1, 3, 5);
  scene.add(rim);
}

interface PortraitSubject {
  readonly object: THREE.Object3D;
  readonly ready: Promise<void>;
  setClipPose(clip: CharacterClip, time: number): void;
  bonePosition(name: string, out: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}

export function renderPortrait(gr: GameRenderer, def: GolferDef, size: number): Promise<string> {
  const k = key(def, size);
  const hit = cache.get(k);
  if (hit) return hit;
  const job = (async () => {
    await preloadHumans();
    const human = createGameHuman(def, { warm: false });
    const ch: PortraitSubject = human ?? createCharacterView(def);
    await ch.ready;
    ch.setClipPose('idle', 0.4);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#D9D6CE');
    if (human) humanPortraitLights(scene, gr.three);
    else portraitLights(scene);
    scene.add(ch.object);
    ch.object.updateMatrixWorld(true);
    const head = ch.bonePosition('head', new THREE.Vector3());
    const H = def.appearance.heightM;
    const camera = new THREE.PerspectiveCamera(24, 1, 0.05, 20);
    if (human) {
      // MakeHuman's head joint sits at the skull base; frame on the eyes and show the shoulders.
      const eye = human.build.marks.eyeL.clone().add(human.build.marks.eyeR).multiplyScalar(0.5);
      const hb = human.build.rig.bind[bi('head')];
      const target = head.clone().add(new THREE.Vector3(eye.x - hb[0], eye.y - hb[1], eye.z - hb[2])).add(new THREE.Vector3(0, -0.075 * (H / 1.8), 0));
      camera.position.copy(target).add(new THREE.Vector3(-0.34, 0.05, -1.2));
      camera.lookAt(target);
    } else {
      const target = head.clone().add(new THREE.Vector3(0, -0.02 * (H / 1.8), 0));
      camera.position.copy(target).add(new THREE.Vector3(-0.38, 0.05, -1.3));
      camera.lookAt(target);
    }
    camera.updateMatrixWorld(true);
    const url = gr.snapshot(scene, camera, size, size);
    ch.dispose();
    return human ? opaque(url) : url;
  })();
  cache.set(k, job);
  job.catch(() => cache.delete(k));
  return job;
}

/**
 * The same image with every pixel opaque. Hair cards and beard shells cut out by alpha to coverage,
 * which also writes their partial alpha into the snapshot; the backdrop is opaque, so the color is
 * already right and only the alpha is wrong (a viewer would show the page through the beard).
 */
async function opaque(url: string): Promise<string> {
  if (typeof document === 'undefined') return url;
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return url;
  g.drawImage(img, 0, 0);
  const id = g.getImageData(0, 0, c.width, c.height);
  const px = id.data;
  let changed = false;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] !== 255) {
      px[i] = 255;
      changed = true;
    }
  }
  if (!changed) return url;
  g.putImageData(id, 0, 0);
  return c.toDataURL('image/png');
}
