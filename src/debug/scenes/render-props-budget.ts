/**
 * Where a hole view's triangles go: runs the render-terrain-hole scene with the same params, then
 * tallies one frame's draws and triangles by pass (main view, shadow cascades, mirror) and by kind
 * of object.
 *
 *   /?scene=render-props-budget&course=cedar-hollow&hole=11&cam=tee&quality=high
 *
 * Also times a tree re-bin, as when the camera moves every frame. Results land in
 * window.__PROPS_BUDGET__ and on screen.
 */
import { Object3D, type BufferGeometry, type Camera, type Material, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import type { DebugScene } from '../../core/types';
import terrainHole from './render-terrain-hole';

declare global {
  interface Window {
    __PROPS_BUDGET__?: Record<string, unknown>;
  }
}

type Tally = Record<string, { calls: number; tris: number }>;

function kind(name: string): string {
  const t = /^ace-tree-[a-z]+-\d+-(lod\d|cascade\d|mirror)-(bark|leaves)$/.exec(name);
  if (t) return `tree-${t[1]}-${t[2]}`;
  return name.replace(/[-_]?\d+$/g, '').replace(/-lod\d$/, '') || '(unnamed)';
}

const scene: DebugScene = async (ctx) => {
  let renderer: WebGLRenderer | null = null;
  const scenes = new Set<Scene>();
  const proto = Object3D.prototype as unknown as { onBeforeRender: (r: WebGLRenderer, s: Scene) => void };
  const original = proto.onBeforeRender;
  proto.onBeforeRender = function (r: WebGLRenderer, s: Scene) {
    renderer ??= r;
    if (s) scenes.add(s);
  };
  let innerReady!: () => void;
  const innerDone = new Promise<void>((r) => (innerReady = r));
  void terrainHole({ ...ctx, ready: () => innerReady() });
  await innerDone;
  proto.onBeforeRender = original;
  if (!renderer) throw new Error('No renderer seen');
  const gl = renderer as WebGLRenderer;

  const passes: Record<string, Tally> = {};
  const totals: Record<string, { calls: number; tris: number }> = {};
  const cams = new Map<string, string>();
  let lastCamera: PerspectiveCamera | null = null;
  const rbd = gl.renderBufferDirect;
  let on = false;
  gl.renderBufferDirect = function (camera: Camera, sc: Scene | null, geometry: BufferGeometry, material: Material, object: Object3D, group: unknown) {
    const t0 = gl.info.render.triangles;
    const c0 = gl.info.render.calls;
    rbd.call(gl, camera, sc as Scene, geometry, material, object, group as never);
    if (!on) return;
    let pass: string;
    if (sc === null) pass = 'shadow';
    else {
      if (!cams.size) lastCamera = camera as PerspectiveCamera;
      pass = cams.get(camera.uuid) ?? `view${cams.size}`;
      cams.set(camera.uuid, pass);
    }
    const k = kind(object.name);
    const p = (passes[pass] ??= {});
    const e = (p[k] ??= { calls: 0, tris: 0 });
    e.calls += gl.info.render.calls - c0;
    e.tris += gl.info.render.triangles - t0;
    const tt = (totals[pass] ??= { calls: 0, tris: 0 });
    tt.calls += gl.info.render.calls - c0;
    tt.tris += gl.info.render.triangles - t0;
  };
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  on = true;
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  on = false;
  gl.renderBufferDirect = rbd;

  const top: Record<string, [string, number, number][]> = {};
  for (const [pass, t] of Object.entries(passes)) {
    top[pass] = Object.entries(t).sort((a, b) => b[1].tris - a[1].tris).map(([k, v]) => [k, v.calls, v.tris]);
  }
  const terrain = window.__RENDER_TERRAIN__ ?? {};
  const treeRoot = [...scenes].map((s) => s.getObjectByName('ace-trees')).find(Boolean);
  const trees = treeRoot?.userData.aceStats as (() => unknown) | undefined;
  let sun: unknown = null;
  for (const s of scenes) s.traverse((o) => { if ((o as { isDirectionalLight?: boolean }).isDirectionalLight || o.type.includes('Light')) sun ??= { type: o.type, pos: o.position.clone().normalize().toArray().map((v) => +v.toFixed(2)) }; });
  // Re-binning cost, as when the camera moves every frame.
  let rebinMs: number | null = null;
  const rebin = treeRoot?.userData.aceRebin as ((c: PerspectiveCamera) => void) | undefined;
  const cam = [...cams.keys()].length ? lastCamera : null;
  if (rebin && cam) {
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) rebin(cam);
    rebinMs = Math.round(((performance.now() - t0) / 40) * 100) / 100;
  }
  window.__PROPS_BUDGET__ = { info: (terrain.stats as Record<string, unknown>) ?? null, trees: trees?.() ?? null, rebinMs, sun, totals, passes: top };
  const pre = document.createElement('pre');
  Object.assign(pre.style, {
    position: 'absolute', right: '12px', top: '12px', margin: '0', padding: '8px 12px', background: 'var(--ink)', color: 'var(--paper)',
    font: '12px/1.3 ui-monospace, Menlo, monospace', whiteSpace: 'pre', maxHeight: '90vh', overflow: 'hidden',
  });
  pre.textContent = Object.entries(top).map(([pass, rows]) => [
    `${pass}: ${totals[pass].calls} draws, ${(totals[pass].tris / 1e6).toFixed(2)}M tris`,
    ...rows.slice(0, 10).map(([k, c, t]) => `  ${k.padEnd(28)} ${String(c).padStart(4)} ${(t / 1000).toFixed(0).padStart(7)}k`),
  ].join('\n')).join('\n');
  ctx.root.appendChild(pre);
  ctx.ready();
};

export default scene;
