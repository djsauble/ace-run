/**
 * The far backdrop on a real hole, from any camera: for checking where headlands meet the sea and
 * how the mesas read on the skyline.
 *
 *   /?scene=render-terrain-backdrop&course=saltgrass-links&hole=4&time=midday&quality=high&yaw=120&pitch=-2&y=40
 *
 * Camera: at=x,y,z&look=x,y,z&fov=<deg>, or yaw=<heading deg>&pitch=<deg>&y=<m above the tee>
 * from the pro tee (fov 50). hide=<name prefixes>, props=0 (terrain only), hud=0.
 * window.__BD__ holds the renderer, the world, and the camera for --eval probes. bench=<frames>
 * renders blocks of that many frames back to back, alternating with the backdrop shown and hidden,
 * and reports the median ms per frame of each (bench.shown, bench.hidden) and the backdrop's
 * triangles and draw calls.
 */
import { Timer, Vector3, type Mesh, type Object3D } from 'three';
import { defaultSettings } from '../../core/storage';
import type { DebugScene, GraphicsQuality, TimeOfDayId, WindState } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { buildHoleView } from '../../render/holeView';
import { QUALITY_ORDER } from '../../render/quality';
import { createAceRenderer } from '../../render/renderer';
import { createTerrainView } from '../../render/terrain';
import { farLandmarks } from '../../render/terrain/backdrop';

declare global {
  interface Window {
    __BD__?: Record<string, unknown>;
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const course = courseById(params.get('course') ?? 'saltgrass-links');
  const holeNo = Number(params.get('hole') ?? 1);
  const timeP = params.get('time');
  const time = timeP && (TIMES as string[]).includes(timeP) ? (timeP as TimeOfDayId) : course.defaultTime;
  const qP = params.get('quality');
  const quality = qP && (QUALITY_ORDER as readonly string[]).includes(qP) ? (qP as GraphicsQuality) : 'high';
  const gr = await createAceRenderer(canvas, { ...defaultSettings(), graphics: quality }, { initialEnvironment: null });
  const world = buildHoleWorld(course, holeNo);
  const build = params.get('props') === '0' ? createTerrainView(gr, world) : buildHoleView(gr, world);
  const [, view] = await Promise.all([gr.setEnvironment(course.theme, time), build]);
  gr.scene.add(view.object);
  const hide = (params.get('hide') ?? '').split(',').filter(Boolean);
  if (hide.length) view.object.traverse((o) => { if (hide.some((h) => o.name.startsWith(h))) o.visible = false; });

  const cam = gr.camera;
  const at = params.get('at')?.split(',').map(Number);
  const look = params.get('look')?.split(',').map(Number);
  if (at?.length === 3 && look?.length === 3) {
    cam.fov = Number(params.get('fov') ?? 50);
    cam.position.set(at[0], at[1], at[2]);
    cam.lookAt(look[0], look[1], look[2]);
  } else {
    const t = world.tees.pro;
    const yaw = (Number(params.get('yaw') ?? (t.heading * 180) / Math.PI) * Math.PI) / 180;
    const pitch = (Number(params.get('pitch') ?? -2) * Math.PI) / 180;
    cam.fov = Number(params.get('fov') ?? 50);
    cam.position.set(t.x, t.y + Number(params.get('y') ?? 2.5), t.z);
    const d = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    cam.lookAt(cam.position.clone().add(d));
  }
  cam.far = 4000;
  cam.updateProjectionMatrix();

  const wind: WindState = { heading: 0.8, speed: 3, gust: 0.3 };
  const timer = new Timer();
  let frame = 0;
  const loop = (t: number) => {
    timer.update(t);
    const dt = Math.min(0.1, timer.getDelta());
    view.update(dt, cam, wind);
    gr.render(dt);
    frame++;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await new Promise<void>((r) => { const w = () => (frame >= 8 ? r() : requestAnimationFrame(w)); w(); });

  // The far scenery's landmarks, so a probe can aim at the chimney, the spire, or a loch.
  const out: Record<string, unknown> = { gr, world, camera: cam, landmarks: farLandmarks(world) };
  const benchN = Number(params.get('bench') ?? 0);
  if (benchN > 0) {
    const backdrop: Object3D[] = [];
    view.object.traverse((o) => { if (o.name.startsWith('ace-backdrop')) backdrop.push(o); });
    let tris = 0;
    for (const o of backdrop) {
      const g = (o as Mesh).geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    }
    const gl = gr.three.getContext();
    const px = new Uint8Array(4);
    const block = (shown: boolean) => {
      for (const o of backdrop) o.visible = shown;
      gr.render(1 / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < benchN; i++) {
        view.update(1 / 60, cam, wind);
        gr.render(1 / 60);
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return (performance.now() - t0) / benchN;
    };
    const shown: number[] = [];
    const hidden: number[] = [];
    for (let k = 0; k < 12; k++) {
      // Alternate the order so drift in the machine's load falls on both sides alike.
      if (k % 2) { hidden.push(block(false)); shown.push(block(true)); } else { shown.push(block(true)); hidden.push(block(false)); }
    }
    for (const o of backdrop) o.visible = true;
    const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
    const diffs = shown.map((v, i) => v - hidden[i]);
    out.bench = { shown: +med(shown).toFixed(3), hidden: +med(hidden).toFixed(3), diff: +med(diffs).toFixed(3), meshes: backdrop.length, tris };
  }
  const s = gr.stats();
  out.stats = s;
  window.__BD__ = out;
  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', bottom: '12px', margin: '0', padding: '6px 10px',
    background: 'var(--ink)', color: 'var(--paper)', font: '12px/1.3 ui-monospace, Menlo, monospace',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  hud.textContent = `${course.name} ${holeNo} · ${time} · ${s.quality} · ${s.drawCalls} draws · ${(s.triangles / 1000).toFixed(0)}k tris`;
  root.replaceChildren(hud);
  ready();
};

export default scene;
