/**
 * Renderer check: a ground plane and reference objects under one environment.
 *
 *   /?scene=render-core-env&theme=links&time=midday&quality=high
 *
 * Params: theme, time, quality (low|medium|high|ultra), view (sun|side|back|far|up),
 * sky=fallback (force the Sky shader), tonemap (agx|aces|neutral), hud=0, debug=ao, off=ao,bloom,
 * fps=<seconds> (measure, then report), switch=1 (step through every tier live),
 * lose=1 (lose and restore the WebGL context first), next=theme:time (switch the sky live at the end),
 * check=shadows (sweep the camera and confirm the cascades keep their size and texel grid),
 * snap=1 (draw a 256 px snapshot() in the corner).
 * Results land in window.__RENDER_CORE__ for scripted checks.
 */
import {
  BoxGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  RGBAFormat,
  SphereGeometry,
  SRGBColorSpace,
  Timer,
  Vector3,
} from 'three';
import { defaultSettings } from '../../core/storage';
import type { DebugScene, GraphicsQuality, ThemeId, TimeOfDayId } from '../../core/types';
import type { CascadedSunShadow } from '../../render/environment';
import { createAceRenderer, type AceRenderer, type FrameStats } from '../../render/renderer';
import type { ToneMapId } from '../../render/post';
import { QUALITY_ORDER } from '../../render/quality';

declare global {
  interface Window {
    __RENDER_CORE__?: Record<string, unknown>;
  }
}

const THEMES: ThemeId[] = ['forest', 'links', 'desert', 'urban', 'highlands'];
const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const theme = pick(params.get('theme'), THEMES, 'links');
  const time = pick(params.get('time'), TIMES, 'midday');
  const quality = pick(params.get('quality'), QUALITY_ORDER, 'high');
  const view = params.get('view') ?? 'sun';
  const tone = pick<ToneMapId>(params.get('tonemap'), ['agx', 'aces', 'neutral'], 'aces');
  const forceFallback = params.get('sky') === 'fallback';

  const settings = { ...defaultSettings(), graphics: quality as GraphicsQuality };
  const gr = await createAceRenderer(canvas, settings, { toneMapping: tone, initialEnvironment: null });
  const out: Record<string, unknown> = { theme, time, quality, view };
  window.__RENDER_CORE__ = out;

  buildSet(gr);
  const t0 = performance.now();
  if (params.get('debug') === 'ao') gr.setDebugAO(true);
  const off = (params.get('off') ?? '').split(',').filter((p): p is 'ao' | 'bloom' => p === 'ao' || p === 'bloom');
  if (off.length) gr.setPostDisabled(off);
  await gr.setEnvironmentWith(theme, time, { forceFallback });
  out.environmentMs = Math.round(performance.now() - t0);
  placeCamera(gr, view);

  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute',
    left: '12px',
    bottom: '12px',
    margin: '0',
    padding: '8px 12px',
    background: 'var(--ink)',
    color: 'var(--paper)',
    borderLeft: '4px solid var(--lime)',
    font: '13px/1.35 ui-monospace, Menlo, monospace',
    whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  root.replaceChildren(hud);

  const timer = new Timer();
  let frame = 0;
  let waiters: { at: number; resolve: () => void }[] = [];
  const loop = (t: number) => {
    timer.update(t);
    gr.render(timer.getDelta());
    frame++;
    waiters = waiters.filter((w) => (frame >= w.at ? (w.resolve(), false) : true));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  const frames = (n: number) => new Promise<void>((resolve) => waiters.push({ at: frame + n, resolve }));
  const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

  await frames(3);

  if (params.get('lose') === '1') {
    const ext = gr.three.getContext().getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('WEBGL_lose_context is unavailable');
    const lost = new Promise<void>((r) => canvas.addEventListener('webglcontextlost', () => r(), { once: true }));
    ext.loseContext();
    await lost;
    await sleep(300);
    const restored = new Promise<void>((r) => canvas.addEventListener('webglcontextrestored', () => r(), { once: true }));
    ext.restoreContext();
    await restored;
    await frames(5);
    out.contextRestored = !gr.contextLost();
  }

  if (params.get('switch') === '1') {
    const tiers: Record<string, FrameStats> = {};
    for (const q of QUALITY_ORDER) {
      gr.setQuality(q, 1);
      await frames(8);
      tiers[q] = gr.stats();
    }
    gr.setQuality(quality, 1);
    await frames(5);
    out.tiers = tiers;
  }

  if (params.get('check') === 'shadows') {
    out.shadowStability = checkShadowStability(gr);
    placeCamera(gr, view);
  }

  // next=theme:time switches the environment live, after everything above.
  const next = params.get('next')?.split(':');
  if (next && next.length === 2) {
    await gr.setEnvironmentWith(pick(next[0], THEMES, theme), pick(next[1], TIMES, time), { forceFallback });
    placeCamera(gr, view);
    await frames(3);
  }

  const fpsSeconds = Number(params.get('fps') ?? 0);
  if (fpsSeconds > 0) {
    await sleep(fpsSeconds * 1000);
    out.info = gr.info();
    out.stats = gr.stats();
  } else {
    await frames(4);
  }

  if (params.get('snap') === '1') {
    // A portrait-style shot of the reference objects through snapshot().
    const cam = new PerspectiveCamera(30, 1, 0.1, 100);
    cam.position.set(-0.5, 1.2, 4.5);
    cam.lookAt(0, 0.7, 0);
    const t1 = performance.now();
    const url = gr.snapshot(gr.scene, cam, 256, 256);
    out.snapshotMs = Math.round(performance.now() - t1);
    out.snapshotBytes = url.length;
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'snapshot';
    Object.assign(img.style, { position: 'absolute', right: '12px', top: '12px', width: '256px', height: '256px', border: '4px solid var(--lime)' });
    root.append(img);
    await img.decode();
  }

  const env = gr.environmentInfo();
  out.environment = env;
  const s = gr.stats();
  hud.textContent = [
    `${theme} · ${time} · sky ${env?.sky} (${env?.source}) · ${tone}`,
    `sun el ${env?.sunElevationDeg.toFixed(1)}° hdg ${env?.sunHeadingDeg.toFixed(0)}° · exposure ${env?.exposure.toFixed(3)}`,
    `${s.quality} ${s.width}×${s.height} · ${s.fps ? `${s.fps} fps · ` : ''}${s.drawCalls} draws · ${(s.triangles / 1000).toFixed(0)}k tris · cascades ${s.shadowSplits.join('/')}`,
  ].join('\n');
  await frames(2);
  ready();
};

function placeCamera(gr: AceRenderer, view: string): void {
  const sun = gr.sunDirection();
  const sh = new Vector3(sun.x, 0, sun.z);
  if (sh.lengthSq() < 1e-6) sh.set(0, 0, -1);
  sh.normalize();
  const elev = Math.asin(Math.min(1, Math.max(-1, sun.y)));
  const cam = gr.camera;
  const target = new Vector3(0, 0.9, 0);
  let fov = 55;
  let lookDir = sh.clone();
  let pitch = -0.1;
  let dist = 9;
  if (view === 'sun') {
    // Look toward the sun with it near the top of the frame; shadows run toward the camera.
    fov = 75;
    pitch = Math.min(1.2, Math.max(-0.05, elev - (fov / 2) * (Math.PI / 180) + 0.1));
  } else if (view === 'side') {
    lookDir = new Vector3(-sh.z, 0, sh.x);
    pitch = -0.12;
  } else if (view === 'back') {
    lookDir = sh.clone().negate();
    pitch = -0.08;
  } else if (view === 'far') {
    lookDir = new Vector3(0, 0, -1);
    pitch = -0.02;
    dist = 6;
    target.set(0, 1.7, 0);
  } else if (view === 'up') {
    fov = 90;
    pitch = Math.min(1.3, elev);
  }
  cam.fov = fov;
  const pos = target.clone().addScaledVector(lookDir, -dist);
  pos.y = view === 'far' ? 1.7 : 1.6;
  cam.position.copy(pos);
  const look = pos.clone().add(new Vector3(lookDir.x * Math.cos(pitch), Math.sin(pitch), lookDir.z * Math.cos(pitch)));
  cam.lookAt(look);
  cam.updateProjectionMatrix();
}

/**
 * Shimmer comes from cascade projections that change size or slide by part of a texel as the view
 * moves. Sweep the camera through turns and small moves; every cascade must keep one size and
 * stay on its texel grid.
 */
function checkShadowStability(gr: AceRenderer): Record<string, unknown> {
  const shadow = gr.sun.shadow as CascadedSunShadow;
  const cam = gr.camera;
  const inv = new Quaternion();
  const p = new Vector3();
  const res: { radius: [number, number]; offGrid: number }[] = [];
  for (let i = 0; i < 48; i++) {
    const yaw = (i / 48) * Math.PI * 2;
    cam.position.set(Math.sin(i * 1.7) * 3 + i * 0.137, 1.6 + (i % 5) * 0.21, Math.cos(i * 0.9) * 3 - i * 0.29);
    cam.rotation.set(-0.05 - (i % 3) * 0.1, yaw, 0, 'YXZ');
    cam.updateMatrixWorld();
    shadow.updateMatrices(gr.sun, cam);
    for (let c = 0; c < shadow.cascades; c++) {
      const sc = shadow.getCamera(c);
      const radius = sc.right;
      const inset = Math.min(0.25, (Math.ceil(shadow.radius) + 1) / shadow.mapSize.x);
      const texel = (2 * radius) / (shadow.mapSize.x * (1 - 2 * inset));
      inv.copy(sc.quaternion).invert();
      p.copy(sc.position).applyQuaternion(inv);
      const off = Math.max(Math.abs(p.x / texel - Math.round(p.x / texel)), Math.abs(p.y / texel - Math.round(p.y / texel)));
      const r = (res[c] ??= { radius: [radius, radius], offGrid: 0 });
      r.radius = [Math.min(r.radius[0], radius), Math.max(r.radius[1], radius)];
      r.offGrid = Math.max(r.offGrid, off);
    }
  }
  return {
    cascades: res.map((r) => ({ radiusMin: +r.radius[0].toFixed(4), radiusMax: +r.radius[1].toFixed(4), maxOffGridTexels: +r.offGrid.toFixed(4) })),
    stable: res.every((r) => r.radius[1] - r.radius[0] < 1e-6 && r.offGrid < 1e-3),
  };
}

function checker(): DataTexture {
  // A faint 1 m checker, two close greens: shows scale and shadow edges without shouting.
  const a = [92, 118, 64, 255];
  const b = [86, 111, 60, 255];
  const t = new DataTexture(new Uint8Array([...a, ...b, ...b, ...a]), 2, 2, RGBAFormat);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = NearestFilter;
  t.repeat.set(1500, 1500);
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function buildSet(gr: AceRenderer): void {
  const s = gr.scene;
  const add = (m: Mesh, cast = true) => {
    m.castShadow = cast;
    m.receiveShadow = true;
    s.add(m);
    return m;
  };

  const ground = new Mesh(new PlaneGeometry(3000, 3000), new MeshStandardMaterial({ map: checker(), roughness: 0.95 }));
  ground.rotation.x = -Math.PI / 2;
  add(ground, false);

  const chrome = new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.04 });
  const gray = new MeshStandardMaterial({ color: 0x767676, roughness: 1 });
  const light = new MeshStandardMaterial({ color: 0xbcbcbc, roughness: 0.8 });
  const shirt = new MeshStandardMaterial({ color: 0x9a3b2a, roughness: 0.85 });
  const wood = new MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.9 });
  const foliage = new MeshStandardMaterial({ color: 0x2f4a22, roughness: 0.9 });

  add(new Mesh(new SphereGeometry(0.5, 64, 32), chrome)).position.set(-1.7, 0.5, 0);
  add(new Mesh(new SphereGeometry(0.5, 64, 32), gray)).position.set(-0.5, 0.5, 0);
  add(new Mesh(new CapsuleGeometry(0.22, 1.36, 8, 24), shirt)).position.set(0.7, 0.9, 0);
  add(new Mesh(new BoxGeometry(1, 1, 1), light)).position.set(2.0, 0.5, 0.4);
  add(new Mesh(new BoxGeometry(0.25, 2.5, 0.25), light)).position.set(3.2, 1.25, -0.6);
  add(new Mesh(new BoxGeometry(2, 0.25, 1), gray)).position.set(-0.5, 0.125, 1.8);
  // A basket-height pole with a disc-sized plate: small contact shadows.
  add(new Mesh(new CylinderGeometry(0.022, 0.022, 1.44, 16), chrome)).position.set(1.5, 0.72, -1.4);
  add(new Mesh(new CylinderGeometry(0.33, 0.33, 0.05, 32), light)).position.set(1.5, 0.82, -1.4);

  // Posts every 25 m down -Z, to read cascade handoffs and fog.
  for (let z = -15; z >= -400; z -= 25) {
    add(new Mesh(new BoxGeometry(0.3, 3, 0.3), light)).position.set(4, 1.5, z);
  }
  // Tree proxies: trunk and canopy, for long shadows.
  const trees: [number, number, number][] = [[-14, -30, 18], [16, -55, 22], [-25, -90, 25], [30, 10, 16], [-35, 25, 20], [8, 40, 24]];
  for (const [x, z, h] of trees) {
    add(new Mesh(new CylinderGeometry(0.25, 0.4, h * 0.45, 12), wood)).position.set(x, h * 0.225, z);
    add(new Mesh(new ConeGeometry(h * 0.22, h * 0.75, 16), foliage)).position.set(x, h * 0.62, z);
  }
  // Big blocks far out, for fog and the edge curtain.
  const far: [number, number][] = [[-60, -150], [80, -300], [-120, -480], [150, -640], [400, 200], [-500, 100]];
  for (const [x, z] of far) add(new Mesh(new BoxGeometry(20, 30, 20), light)).position.set(x, 15, z);
}

export default scene;
