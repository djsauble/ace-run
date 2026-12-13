/** Smoke test: WebGL2, three.js, shadows, a sky, and the DOM overlay all work. */
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { TITLE } from '../../core/constants';
import type { DebugScene } from '../../core/types';
import { discById } from '../../data/discs';

const hello: DebugScene = async ({ canvas, root, ready }) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 5000);
  camera.position.set(0, 1.4, 3.2);
  camera.lookAt(0, 0.35, 0);

  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(55), THREE.MathUtils.degToRad(-35));
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const u = sky.material.uniforms;
  u.turbidity.value = 4;
  u.rayleigh.value = 1.2;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.8;
  u.sunPosition.value.copy(sunDir);
  scene.add(sky);

  // Light the scene from the same sky so the shape picks up its color.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(sky.clone());
  scene.environment = pmrem.fromScene(envScene).texture;
  scene.environmentIntensity = 0.35;
  scene.fog = new THREE.Fog(0xc9d6dc, 80, 900);

  const sun = new THREE.DirectionalLight(0xfff1dd, 3);
  sun.position.copy(sunDir).multiplyScalar(10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -3;
  sun.shadow.camera.right = 3;
  sun.shadow.camera.top = 3;
  sun.shadow.camera.bottom = -3;
  sun.shadow.bias = -0.0005;
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(1500, 96),
    new THREE.MeshStandardMaterial({ color: 0x4f6b35, roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // A disc, sized from the catalog, tilted on a hyzer.
  const def = discById('tempest');
  const r = def.diameterM / 2;
  const h = def.heightM;
  const rim = def.rimWidthM;
  const profile = [
    new THREE.Vector2(0, h),
    new THREE.Vector2(r - rim, h),
    new THREE.Vector2(r - rim * 0.3, h * 0.85),
    new THREE.Vector2(r, h * 0.45),
    new THREE.Vector2(r - rim * 0.15, 0),
    new THREE.Vector2(r - rim, h * 0.15),
    new THREE.Vector2(0, h * 0.15),
  ];
  const disc = new THREE.Mesh(
    new THREE.LatheGeometry(profile, 64),
    new THREE.MeshPhysicalMaterial({ color: def.color, roughness: 0.45, clearcoat: 0.25, clearcoatRoughness: 0.4 }),
  );
  disc.scale.setScalar(4);
  disc.position.set(0, 0.55, 0);
  disc.rotation.z = THREE.MathUtils.degToRad(18);
  disc.castShadow = true;
  scene.add(disc);

  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.03, 0.03, 0.55, 16),
    new THREE.MeshStandardMaterial({ color: 0xb8bcc0, metalness: 1, roughness: 0.35 }),
  );
  pole.position.set(0, 0.275, 0);
  pole.castShadow = true;
  scene.add(pole);

  root.replaceChildren(titlePanel());

  const resize = () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);

  // Keep rendering so the canvas is never blank when the screenshot is taken.
  let frames = 0;
  // THREE.Clock is deprecated since r183.
  const timer = new THREE.Timer();
  renderer.setAnimationLoop((time) => {
    timer.update(time);
    disc.rotation.y += timer.getDelta() * 0.6;
    renderer.render(scene, camera);
    if (++frames === 3) ready();
  });
};

function titlePanel(): HTMLElement {
  const panel = document.createElement('section');
  Object.assign(panel.style, {
    position: 'absolute',
    left: '32px',
    top: '32px',
    padding: '20px 28px 22px',
    background: 'var(--ink)',
    color: 'var(--paper)',
    borderLeft: '6px solid var(--lime)',
  });
  const h1 = document.createElement('h1');
  h1.textContent = TITLE;
  Object.assign(h1.style, { fontSize: '44px', fontWeight: '400', lineHeight: '1' });
  const p = document.createElement('p');
  p.textContent = 'Hello scene. WebGL, three, and the overlay are up.';
  Object.assign(p.style, { marginTop: '10px', fontSize: '18px' });
  panel.append(h1, p);
  return panel;
}

export default hello;
