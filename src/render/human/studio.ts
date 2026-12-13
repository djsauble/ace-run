/**
 * A plain studio for the human debug scenes: a warm key with soft shadows, cool fill, rim, a room
 * environment, and a floor. Independent of the game renderer on purpose.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export interface HumanStudio {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  key: THREE.DirectionalLight;
  floor: THREE.Mesh;
  aimShadow(center: THREE.Vector3, radius: number): void;
}

export function createHumanStudio(canvas: HTMLCanvasElement, background = '#C9CCC8'): HumanStudio {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.03, 200);
  const key = new THREE.DirectionalLight(0xfff1e2, 2.6);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0003;
  key.shadow.normalBias = 0.015;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xdbe6ff, 0.55);
  fill.position.set(4, 2, -2);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(1, 3, 5);
  scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xe8eef5, 0x5a5448, 0.3));

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshStandardMaterial({ color: '#9C9E98', roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const aimShadow = (center: THREE.Vector3, radius: number) => {
    key.target.position.copy(center);
    key.position.copy(center).add(new THREE.Vector3(-3, 5, -4));
    const cam = key.shadow.camera;
    cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
    cam.near = 0.1; cam.far = 20;
    cam.updateProjectionMatrix();
  };
  aimShadow(new THREE.Vector3(0, 0.9, 0), 3);
  return { renderer, scene, camera, key, floor, aimShadow };
}

/** A small caption panel in the house style. */
export function humanCaption(root: HTMLElement, text: string, where: 'tl' | 'bl' = 'tl'): HTMLElement {
  const el = document.createElement('div');
  el.textContent = text;
  Object.assign(el.style, {
    position: 'absolute',
    left: '16px',
    [where === 'tl' ? 'top' : 'bottom']: '16px',
    padding: '6px 12px',
    background: '#343231',
    color: '#FAF9F6',
    font: '15px "Iowan Old Style", Palatino, Georgia, serif',
    borderLeft: '4px solid #32CD32',
    whiteSpace: 'pre',
  });
  root.appendChild(el);
  return el;
}
