/**
 * A plain three.js studio for the character debug scenes: soft key light with shadows, room
 * environment, a floor with a faint grid, and a stand-in GameRenderer whose snapshot works.
 * Independent of the renderer core on purpose.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { GameRenderer, GraphicsQuality, ThemeId, TimeOfDayId, Vec3 } from '../../core/types';

export interface Studio {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  key: THREE.DirectionalLight;
  floor: THREE.Mesh;
  /** Render one frame at the canvas size. */
  render(): void;
  /** Point the key light's shadow box at a region. */
  aimShadow(center: THREE.Vector3, radius: number): void;
}

export function createStudio(canvas: HTMLCanvasElement, opts: { grid?: boolean; background?: string } = {}): Studio {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background ?? '#C9CCC8');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.05, 200);

  const key = new THREE.DirectionalLight(0xfff3e6, 2.4);
  key.position.set(-3, 5, -4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  scene.add(key.target);
  const fill = new THREE.DirectionalLight(0xdbe6ff, 0.6);
  fill.position.set(4, 2, -2);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(1, 3, 5);
  scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xe8eef5, 0x5a5448, 0.35));

  const floorMat = new THREE.MeshStandardMaterial({ color: '#9A9C96', roughness: 0.95 });
  if (opts.grid !== false) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    g.fillStyle = '#A3A59F';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#8C8E88';
    g.lineWidth = 3;
    g.strokeRect(0, 0, 256, 256);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(200, 200);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    floorMat.map = t;
    floorMat.color.set('#ffffff');
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), floorMat);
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

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  });

  return {
    renderer, scene, camera, key, floor,
    render: () => renderer.render(scene, camera),
    aimShadow,
  };
}

/** A GameRenderer good enough for renderPortrait: snapshot renders into its own small canvas. */
export function stubGameRenderer(studio: Studio): GameRenderer {
  let snap: THREE.WebGLRenderer | null = null;
  return {
    three: studio.renderer,
    scene: studio.scene,
    camera: studio.camera,
    setQuality(_q: GraphicsQuality, _s: number) {},
    resize() {},
    async setEnvironment(_t: ThemeId, _d: TimeOfDayId) {},
    sunDirection(): Vec3 {
      return { x: 0, y: 1, z: 0 };
    },
    render() {
      studio.render();
    },
    snapshot(scene: THREE.Scene, camera: THREE.PerspectiveCamera, width: number, height: number): string {
      if (!snap) {
        const c = document.createElement('canvas');
        snap = new THREE.WebGLRenderer({ canvas: c, antialias: true, preserveDrawingBuffer: true });
        snap.outputColorSpace = THREE.SRGBColorSpace;
        snap.toneMapping = THREE.ACESFilmicToneMapping;
        snap.toneMappingExposure = 1.0;
      }
      snap.setPixelRatio(1);
      snap.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      snap.render(scene, camera);
      return snap.domElement.toDataURL('image/png');
    },
    info() {
      return { fps: 60, drawCalls: 0, triangles: 0 };
    },
    dispose() {
      snap?.dispose();
    },
  };
}

/** Keep drawing so a screenshot never catches a blank canvas; call ready after a few frames. */
export function runLoop(studio: Studio, ready: () => void, tick?: (dt: number) => void): void {
  let frames = 0;
  const timer = new THREE.Timer();
  studio.renderer.setAnimationLoop((time) => {
    timer.update(time);
    tick?.(timer.getDelta());
    studio.render();
    if (++frames === 4) ready();
  });
}

/** A small DOM caption panel in the house style. */
export function caption(root: HTMLElement, text: string, where: 'tl' | 'bl' = 'tl'): HTMLElement {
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
