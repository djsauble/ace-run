/**
 * Ambient occlusion by view depth on a real hole: how much the AO actually applied to the image
 * darkens each depth band. Proves that near contact shadows stay and far ground gets none.
 *
 *   /?scene=render-core-ao&course=saltgrass-links&hole=17&cam=top&quality=high
 *
 * Params: course, hole, time, quality, cam (tee | high | top | basket | at=x,y,z&look=x,y,z), fov,
 * hide=<object name prefixes>,
 * near=<m> (camera near plane; the director raises it for high cameras), debug=ao (show the
 * applied AO instead of the image), hud=0, props=0.
 * Results land in window.__RENDER_CORE_AO__: per depth band, pixel count, mean occlusion
 * (1 - applied AO) and the share of pixels darkened by more than 5%. Depth for binning comes
 * from a separate pass without alpha test, so foliage pixels bin at the leaf card's depth.
 */
import { Color, FloatType, RGBAFormat, ShaderMaterial, Vector3, WebGLRenderTarget, type Object3D } from 'three';
import { defaultSettings } from '../../core/storage';
import type { DebugScene, GraphicsQuality, HoleWorld, TimeOfDayId } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { buildHoleView } from '../../render/holeView';
import { QUALITY_ORDER } from '../../render/quality';
import { createAceRenderer, type AceRenderer } from '../../render/renderer';
import { createTerrainView } from '../../render/terrain';

declare global {
  interface Window {
    __RENDER_CORE_AO__?: Record<string, unknown>;
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];
const BANDS = [0, 10, 25, 50, 100, 150, 200, 400, 1000, Infinity];

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

// View depth (-viewZ) of every pixel. Standard chunks so instanced and skinned meshes land right.
const depthMaterial = new ShaderMaterial({
  vertexShader: /* glsl */ `
    #include <common>
    #include <skinning_pars_vertex>
    varying float vDepth;
    void main() {
      #include <skinbase_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      #include <project_vertex>
      vDepth = -mvPosition.z;
    }`,
  fragmentShader: /* glsl */ `
    varying float vDepth;
    void main() { gl_FragColor = vec4( vDepth, 0.0, 0.0, 1.0 ); }`,
});

function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Applied AO (debug view) and view depth for every pixel, binned by depth. */
function measure(gr: AceRenderer): { bands: Record<string, unknown>[]; width: number; height: number } {
  const three = gr.three;
  const gl = three.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;

  gr.setDebugAO(true);
  gr.render(0);
  const ao = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, ao);
  gr.setDebugAO(false);

  // Sky, backdrop, and camera-wrapped grass are not where their geometry says; leave them out.
  const hidden: Object3D[] = [];
  gr.scene.traverse((o) => {
    if (o.visible && /^ace-(sky|backdrop|grass)/.test(o.name)) {
      o.visible = false;
      hidden.push(o);
    }
  });
  const rt = new WebGLRenderTarget(w, h, { type: FloatType, format: RGBAFormat });
  const prevClear = three.getClearColor(new Color());
  const prevAlpha = three.getClearAlpha();
  gr.scene.overrideMaterial = depthMaterial;
  three.setRenderTarget(rt);
  three.setClearColor(new Color(1e7, 0, 0), 1);
  three.clear();
  three.render(gr.scene, gr.camera);
  const depth = new Float32Array(w * h * 4);
  three.readRenderTargetPixels(rt, 0, 0, w, h, depth);
  three.setRenderTarget(null);
  three.setClearColor(prevClear, prevAlpha);
  gr.scene.overrideMaterial = null;
  for (const o of hidden) o.visible = true;
  rt.dispose();

  const n = new Array(BANDS.length - 1).fill(0);
  const sum = new Array(BANDS.length - 1).fill(0);
  const dark = new Array(BANDS.length - 1).fill(0);
  for (let i = 0; i < w * h; i++) {
    const d = depth[i * 4];
    if (d >= 1e6) continue;
    let b = 0;
    while (b < BANDS.length - 2 && d >= BANDS[b + 1]) b++;
    const occ = 1 - srgbToLinear(ao[i * 4]);
    n[b]++;
    sum[b] += occ;
    if (occ > 0.05) dark[b]++;
  }
  const bands = n.map((count, b) => ({
    band: `${BANDS[b]}-${BANDS[b + 1] === Infinity ? 'inf' : BANDS[b + 1]} m`,
    pixels: count,
    meanOcclusion: count ? Math.round((sum[b] / count) * 1000) / 1000 : null,
    darkShare: count ? Math.round((dark[b] / count) * 1000) / 1000 : null,
  }));
  return { bands, width: w, height: h };
}

function placeCamera(gr: AceRenderer, world: HoleWorld, name: string, params: URLSearchParams): void {
  const cam = gr.camera;
  const ground = (x: number, z: number) => world.heightAt(x, z);
  const pos = new Vector3();
  const look = new Vector3();
  const at = params.get('at')?.split(',').map(Number);
  const lk = params.get('look')?.split(',').map(Number);
  const tee = world.tees.pro;
  const b = world.basket;
  if (at?.length === 3 && lk?.length === 3) {
    pos.set(at[0], at[1], at[2]);
    look.set(lk[0], lk[1], lk[2]);
  } else if (name === 'top') {
    const bd = world.bounds;
    const cx = (bd.minX + bd.maxX) / 2;
    const cz = (bd.minZ + bd.maxZ) / 2;
    const ext = Math.max(bd.maxX - bd.minX, bd.maxZ - bd.minZ);
    const away = new Vector3(tee.x - cx, 0, tee.z - cz).normalize();
    pos.set(cx + away.x * ext * 0.45, ground(cx, cz) + ext * 0.5, cz + away.z * ext * 0.45);
    look.set(cx, ground(cx, cz), cz);
  } else if (name === 'basket') {
    // Close on the basket so its contact shadow fills part of the frame.
    const dir = new Vector3(tee.x - b.x, 0, tee.z - b.z).normalize();
    pos.set(b.x + dir.x * 4, ground(b.x + dir.x * 4, b.z + dir.z * 4) + 1.4, b.z + dir.z * 4);
    look.set(b.x, b.y + 0.4, b.z);
  } else {
    // tee: eye height looking down the first leg. high: 25 m above the tee, looking 120 m out.
    const p1 = world.path[Math.min(world.path.length - 1, 6)];
    const dir = new Vector3(p1.x - tee.x, 0, p1.z - tee.z).normalize();
    const up = name === 'high' ? 25 : 1.7;
    const far = name === 'high' ? 120 : 60;
    pos.set(tee.x, ground(tee.x, tee.z) + up, tee.z);
    const lx = tee.x + dir.x * far;
    const lz = tee.z + dir.z * far;
    look.set(lx, name === 'high' ? ground(lx, lz) : ground(tee.x, tee.z) + 1.2, lz);
  }
  cam.position.copy(pos);
  cam.lookAt(look);
  cam.near = Number(params.get('near') ?? 0.1);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const course = courseById(params.get('course') ?? 'saltgrass-links');
  const holeNo = Number(params.get('hole') ?? 17);
  const time = pick(params.get('time'), TIMES, course.defaultTime);
  const quality = pick(params.get('quality'), QUALITY_ORDER, 'high');
  const camName = params.get('cam') ?? 'top';
  const out: Record<string, unknown> = { course: course.id, hole: holeNo, quality, cam: camName };
  window.__RENDER_CORE_AO__ = out;

  const settings = { ...defaultSettings(), graphics: quality as GraphicsQuality };
  const gr = await createAceRenderer(canvas, settings, { initialEnvironment: null });
  const world = buildHoleWorld(course, holeNo);
  const [, view] = await Promise.all([
    gr.setEnvironment(course.theme, time),
    params.get('props') === '0' ? createTerrainView(gr, world) : buildHoleView(gr, world),
  ]);
  gr.scene.add(view.object);
  const hide = (params.get('hide') ?? '').split(',').filter(Boolean);
  if (hide.length) view.object.traverse((o) => { if (hide.some((h) => o.name.startsWith(h))) o.visible = false; });
  gr.camera.fov = Number(params.get('fov') ?? 55);
  placeCamera(gr, world, camName, params);

  const wind = { heading: 0.8, speed: 3, gust: 0.3 };
  for (let i = 0; i < 8; i++) {
    view.update(1 / 60, gr.camera, wind);
    gr.render(1 / 60);
    await new Promise((r) => requestAnimationFrame(r));
  }

  const m = measure(gr);
  out.size = [m.width, m.height];
  out.bands = m.bands;

  const debugAO = params.get('debug') === 'ao';
  gr.setDebugAO(debugAO);
  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', top: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink)', color: 'var(--paper)', borderLeft: '4px solid var(--lime)',
    font: '12px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  hud.textContent = [
    `${course.name} ${holeNo} · ${quality} · cam ${camName} · near ${gr.camera.near}${debugAO ? ' · applied AO' : ''}`,
    'depth band      px      occl   >5%',
    ...m.bands.filter((b) => (b.pixels as number) > 0).map((b) =>
      `${String(b.band).padEnd(14)}${String(b.pixels).padStart(7)}  ${String(b.meanOcclusion).padEnd(6)} ${b.darkShare}`),
  ].join('\n');
  root.replaceChildren(hud);

  const loop = () => {
    view.update(1 / 60, gr.camera, wind);
    gr.render(1 / 60);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await new Promise((r) => setTimeout(r, 100));
  ready();
};

export default scene;
