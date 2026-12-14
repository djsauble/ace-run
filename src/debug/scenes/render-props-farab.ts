/**
 * What the wood past the bounds costs (farForest.ts): runs the render-terrain-hole scene with the
 * same params, then alternates blocks of frames with the scenery trees binned and not, timing each
 * frame's GPU work with a timer query and a tree re-bin on the CPU, so a busy machine's load falls
 * on both sides alike.
 *
 *   /?scene=render-props-farab&course=cedar-hollow&hole=1&cam=basket&quality=high&seconds=12
 *
 * Results land in window.__PROPS_FARAB__ and on screen.
 */
import { Object3D, type Camera, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import type { DebugScene } from '../../core/types';
import terrainHole from './render-terrain-hole';

declare global {
  interface Window {
    __PROPS_FARAB__?: Record<string, unknown>;
  }
}

const BLOCK = 24;
const SETTLE = 4;

const scene: DebugScene = async (ctx) => {
  let renderer: WebGLRenderer | null = null;
  const scenes = new Set<Scene>();
  const proto = Object3D.prototype as unknown as { onBeforeRender: (r: WebGLRenderer, s: Scene, c: Camera) => void };
  const original = proto.onBeforeRender;
  let mainCam: PerspectiveCamera | null = null;
  proto.onBeforeRender = function (r: WebGLRenderer, s: Scene, c: Camera) {
    renderer ??= r;
    if (s) scenes.add(s);
    if ((c as PerspectiveCamera).isPerspectiveCamera && !mainCam) mainCam = c as PerspectiveCamera;
  };
  let innerReady!: () => void;
  const innerDone = new Promise<void>((r) => (innerReady = r));
  const params = new URLSearchParams(ctx.params);
  params.delete('gpu');
  void terrainHole({ ...ctx, params, ready: () => innerReady() });
  await innerDone;
  proto.onBeforeRender = original;
  if (!renderer || !mainCam) throw new Error('No renderer or camera seen');
  const three = renderer as WebGLRenderer;
  const treeRoot = [...scenes].map((s) => s.getObjectByName('ace-trees')).find(Boolean);
  const cam = ((treeRoot?.userData.aceCamera as (() => PerspectiveCamera | null) | undefined)?.() ?? mainCam) as PerspectiveCamera;
  const setScenery = treeRoot?.userData.aceScenery as ((on: boolean) => void) | undefined;
  const rebin = treeRoot?.userData.aceRebin as ((c: PerspectiveCamera) => void) | undefined;
  if (!setScenery || !rebin) throw new Error('No tree system');
  const stats = treeRoot!.userData.aceStats as () => { trees: number; visible: number };

  const gl = three.getContext() as WebGL2RenderingContext;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  const seconds = Number(ctx.params.get('seconds') ?? 12);
  const side = { on: true };
  const pending: { q: WebGLQuery; on: boolean; frame: number }[] = [];
  const perFrame = new Map<number, { on: boolean; ms: number }>();
  let frame = 0;
  let disjoint = 0;
  // A query from this tick to the next brackets exactly one frame's render (the hole scene's loop
  // runs before this one each frame). The renderer's own timer steps aside while one runs.
  let open: { q: WebGLQuery; on: boolean; frame: number } | null = null;
  const lap = (go: boolean) => {
    if (!ext) return;
    if (open) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(open);
      open = null;
    }
    if (!go) return;
    const q = gl.createQuery();
    if (!q) return;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    open = { q, on: side.on, frame };
  };
  const drain = () => {
    while (pending.length && gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
      const p = pending.shift()!;
      if (gl.getParameter(ext!.GPU_DISJOINT_EXT)) disjoint++;
      else {
        perFrame.set(p.frame, { on: p.on, ms: gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6 });
      }
      gl.deleteQuery(p.q);
    }
  };
  const draws: Record<'on' | 'off', number[]> = { on: [], off: [] };
  const t0 = performance.now();
  await new Promise<void>((resolve) => {
    const tick = () => {
      lap(false);
      drain();
      draws[side.on ? 'on' : 'off'].push(three.info.render.calls);
      frame++;
      if (frame % BLOCK === 0) {
        side.on = Math.floor(frame / BLOCK) % 2 === 0;
        setScenery(side.on);
        rebin(cam);
      }
      const more = performance.now() - t0 < seconds * 1000;
      lap(more);
      if (more) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  await new Promise((r) => setTimeout(r, 300));
  drain();
  setScenery(true);
  rebin(cam);
  // Per block: the median frame, skipping the frames that settle after a switch.
  const blocks = new Map<number, { on: boolean; ms: number[] }>();
  for (const [f, e] of perFrame) {
    if (f % BLOCK < SETTLE) continue;
    const b = Math.floor(f / BLOCK);
    const l = blocks.get(b) ?? { on: e.on, ms: [] };
    l.ms.push(e.ms);
    blocks.set(b, l);
  }
  const med = (v: number[]) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const on: number[] = [];
  const off: number[] = [];
  const paired: number[] = [];
  const ids = [...blocks.keys()].sort((a, b) => a - b);
  for (const b of ids) (blocks.get(b)!.on ? on : off).push(med(blocks.get(b)!.ms));
  for (let i = 0; i + 1 < ids.length; i++) {
    const a = blocks.get(ids[i])!;
    const c = blocks.get(ids[i + 1])!;
    if (a.on !== c.on && ids[i + 1] === ids[i] + 1) paired.push(med(a.on ? a.ms : c.ms) - med(a.on ? c.ms : a.ms));
  }
  // Re-bin cost each way, as when the camera moves every frame.
  const rebinMs = (show: boolean) => {
    setScenery(show);
    const s = performance.now();
    for (let i = 0; i < 30; i++) rebin(cam);
    return (performance.now() - s) / 30;
  };
  const rOff = rebinMs(false);
  const treesOff = stats();
  const rOn = rebinMs(true);
  const rOff2 = rebinMs(false);
  const rOn2 = rebinMs(true);
  const r2 = (v: number) => Math.round(v * 1000) / 1000;
  const out = {
    timer: ext ? 'EXT_disjoint_timer_query_webgl2' : 'unavailable', disjoint, frames: frame, timed: perFrame.size,
    blocks: ids.length,
    gpuOnMs: r2(med(on)), gpuOffMs: r2(med(off)), pairedOnMinusOffMs: r2(med(paired)), pairs: paired.length,
    drawsOn: med(draws.on), drawsOff: med(draws.off),
    rebinOnMs: r2((rOn + rOn2) / 2), rebinOffMs: r2((rOff + rOff2) / 2),
    trees: stats(), treesOff,
  };
  window.__PROPS_FARAB__ = out;
  const pre = document.createElement('pre');
  Object.assign(pre.style, { position: 'absolute', right: '12px', top: '12px', margin: '0', padding: '8px 12px', background: 'var(--ink)', color: 'var(--paper)', font: '12px/1.3 ui-monospace, Menlo, monospace' });
  pre.textContent = JSON.stringify(out, null, 1);
  ctx.root.appendChild(pre);
  ctx.ready();
};

export default scene;
