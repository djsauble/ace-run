/**
 * Adaptive resolution and frame cost on a real hole, with an extra per-pixel load that can be
 * switched on and off, swing-style holds, and a camera that flies down the fairway like the
 * flight camera. A harness drives it through window.__RCA__ and reads the per-frame log.
 *
 *   /?scene=render-core-adaptive&course=cedar-hollow&hole=1&quality=high
 *
 * Params: course, hole, time, quality, adaptive=0 (off), hud=0, pin=<scale>.
 * window.__RCA__:
 *   load(n)     extra per-pixel work (shader loop iterations; 0 removes it)
 *   hold(on)    hold the resolution, as the director does from the first press to just after the release
 *   fly()       the camera leaves the tee and follows a disc-like path; still() puts it back
 *   frames      per drawn frame: t (animation-frame time), iv, scale, rw, held, mask, calls, ms (render() CPU)
 *   clear()     empties the log
 *   bench(n, mode)  pauses the loop and draws n frames back to back, then waits for the GPU:
 *               the steady cost of a frame (the larger of CPU and GPU). mode 'still', 'moving'
 *               (flying forward at 22 m/s and turning 0.3 rad/s), or 'all' (the same flight with
 *               every shadow cascade redrawn every frame, as before far cascades took turns in
 *               flight). Resolves to { ms, cpuMs, masks }.
 *   coverage(turn, step, frames)  from a still view, turns `turn` rad and moves `step` m per frame
 *               for `frames` frames, then compares the image with one where every cascade is
 *               redrawn at that pose: { changed (pixels off by more than 8/255), total, maxDiff }.
 */
import {
  AdditiveBlending,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three';
import { defaultSettings } from '../../core/storage';
import type { DebugScene, GraphicsQuality, HoleWorld, TimeOfDayId } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { buildHoleView } from '../../render/holeView';
import { QUALITY_ORDER } from '../../render/quality';
import { createAceRenderer, type AceRenderer } from '../../render/renderer';

interface FrameLog {
  /** The governor's last judged window, on the frame it changed. */
  win?: unknown;
  t: number;
  iv: number;
  scale: number;
  rw: number;
  held: boolean;
  mask: number;
  calls: number;
  ms: number;
}

declare global {
  interface Window {
    __RCA__?: {
      gr: AceRenderer;
      load(n: number): void;
      hold(on: boolean): void;
      fly(): void;
      still(): void;
      frames: FrameLog[];
      clear(): void;
      bench(n: number, mode: 'still' | 'moving' | 'all'): Promise<{ ms: number; cpuMs: number; masks: Record<number, number> }>;
      coverage(turn: number, step: number, frames: number): Promise<{ changed: number; total: number; maxDiff: number }>;
    };
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Work per pixel that the compiler cannot drop, added in at a level nobody can see. */
function loadMesh(): Mesh<PlaneGeometry, ShaderMaterial> {
  const mat = new ShaderMaterial({
    uniforms: { n: { value: 0 }, t: { value: 0 } },
    vertexShader: /* glsl */ `void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }`,
    fragmentShader: /* glsl */ `
      uniform float n;
      uniform float t;
      void main() {
        vec2 p = gl_FragCoord.xy * 0.001;
        float a = 0.0;
        for ( int i = 0; i < 4096; i++ ) {
          if ( float( i ) >= n ) break;
          a += sin( p.x * float( i ) + t ) * cos( p.y + a );
        }
        gl_FragColor = vec4( vec3( abs( a ) * 1e-7 ), 1.0 );
      }`,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: AdditiveBlending,
  });
  const m = new Mesh(new PlaneGeometry(2, 2), mat);
  m.name = 'rca-load';
  m.frustumCulled = false;
  m.renderOrder = 1e6;
  return m;
}

/** Eye height behind the pro tee, looking down the first leg. */
function teeView(world: HoleWorld, pos: Vector3, look: Vector3): void {
  const tee = world.tees.pro;
  const p1 = world.path[Math.min(world.path.length - 1, 6)];
  const dir = new Vector3(p1.x - tee.x, 0, p1.z - tee.z).normalize();
  pos.set(tee.x - dir.x * 4, world.heightAt(tee.x, tee.z) + 1.8, tee.z - dir.z * 4);
  look.set(tee.x + dir.x * 60, world.heightAt(tee.x, tee.z) + 2, tee.z + dir.z * 60);
}

/** A point `d` meters along the fairway path, on the ground. */
function along(world: HoleWorld, d: number, out: Vector3): Vector3 {
  const path = world.path;
  let left = d;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (left <= seg || i === path.length - 1) {
      const f = seg > 0 ? Math.min(1, left / seg) : 0;
      const x = a.x + (b.x - a.x) * f;
      const z = a.z + (b.z - a.z) * f;
      return out.set(x, world.heightAt(x, z), z);
    }
    left -= seg;
  }
  return out.set(path[0].x, world.heightAt(path[0].x, path[0].z), path[0].z);
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const course = courseById(params.get('course') ?? 'cedar-hollow');
  const holeNo = Number(params.get('hole') ?? 1);
  const time = pick(params.get('time'), TIMES, course.defaultTime);
  const quality = pick(params.get('quality'), QUALITY_ORDER, 'high');
  const settings = { ...defaultSettings(), graphics: quality as GraphicsQuality };
  const gr = await createAceRenderer(canvas, settings, { initialEnvironment: null, adaptive: params.get('adaptive') !== '0' });
  if (params.has('pin')) gr.pinRenderScale(Number(params.get('pin')));
  const world = buildHoleWorld(course, holeNo);
  const [, view] = await Promise.all([gr.setEnvironment(course.theme, time), buildHoleView(gr, world)]);
  gr.scene.add(view.object);
  gr.camera.fov = 55;
  gr.camera.updateProjectionMatrix();

  const load = loadMesh();
  const pos = new Vector3();
  const look = new Vector3();
  const ahead = new Vector3();
  teeView(world, pos, look);
  gr.camera.position.copy(pos);
  gr.camera.lookAt(look);

  let flyT = -1;
  const frames: FrameLog[] = [];
  let lastT = -1;
  let lastWin: unknown = null;
  const size = new Vector2();
  const wind = { heading: 0.8, speed: 3, gust: 0.3 };

  let paused = false;
  // Reading back one pixel of the canvas, which the frame's last pass drew, waits for every pass
  // queued before it. (A target nothing draws to returns at once on ANGLE's Metal backend.)
  const gl = gr.three.getContext() as WebGL2RenderingContext;
  const px = new Uint8Array(4);
  const gpuSync = () => {
    const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
  };

  window.__RCA__ = {
    gr,
    async bench(n: number, mode: 'still' | 'moving' | 'all') {
      paused = true;
      await new Promise((r) => requestAnimationFrame(r));
      const cam = gr.camera;
      const base = cam.position.clone();
      const baseQ = cam.quaternion.clone();
      const baseFov = cam.fov;
      const fwd = new Vector3();
      const masks: Record<number, number> = {};
      for (let i = 0; i < 10; i++) gr.render(1 / 60);
      gpuSync();
      let cpu = 0;
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        if (mode !== 'still') {
          cam.getWorldDirection(fwd);
          cam.position.addScaledVector(fwd, 22 / 60);
          cam.rotateY(0.3 / 60);
        }
        // A lens change, however small, makes the renderer redraw every cascade.
        if (mode === 'all') {
          cam.fov = baseFov + (i % 2) * 1e-6;
          cam.updateProjectionMatrix();
        }
        cam.updateMatrixWorld();
        const c0 = performance.now();
        gr.render(1 / 60);
        cpu += performance.now() - c0;
        const m = gr.stats().shadowMask;
        masks[m] = (masks[m] ?? 0) + 1;
      }
      gpuSync();
      const ms = (performance.now() - t0) / n;
      cam.position.copy(base);
      cam.quaternion.copy(baseQ);
      cam.fov = baseFov;
      cam.updateProjectionMatrix();
      paused = false;
      requestAnimationFrame(loop);
      return { ms, cpuMs: cpu / n, masks };
    },
    async coverage(turn: number, step: number, frames: number) {
      paused = true;
      await new Promise((r) => requestAnimationFrame(r));
      const cam = gr.camera;
      const base = cam.position.clone();
      const baseQ = cam.quaternion.clone();
      const fwd = new Vector3();
      for (let i = 0; i < 30; i++) gr.render(1 / 60);
      for (let i = 0; i < frames; i++) {
        cam.getWorldDirection(fwd);
        cam.position.addScaledVector(fwd, step);
        cam.rotateY(turn);
        cam.updateMatrixWorld();
        gr.render(1 / 60);
      }
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const a = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a);
      cam.fov += 1e-6;
      cam.updateProjectionMatrix();
      gr.render(1 / 60);
      const b = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
      cam.fov -= 1e-6;
      cam.updateProjectionMatrix();
      let changed = 0;
      let maxDiff = 0;
      for (let i = 0; i < w * h; i++) {
        const d = Math.max(Math.abs(a[i * 4] - b[i * 4]), Math.abs(a[i * 4 + 1] - b[i * 4 + 1]), Math.abs(a[i * 4 + 2] - b[i * 4 + 2]));
        if (d > 8) changed++;
        if (d > maxDiff) maxDiff = d;
      }
      cam.position.copy(base);
      cam.quaternion.copy(baseQ);
      cam.updateMatrixWorld();
      paused = false;
      requestAnimationFrame(loop);
      return { changed, total: w * h, maxDiff };
    },
    load(n: number) {
      load.material.uniforms.n.value = n;
      if (n > 0 && !load.parent) gr.scene.add(load);
      else if (n <= 0) load.removeFromParent();
    },
    hold: (on) => gr.holdResolution(on),
    fly() {
      flyT = 0;
    },
    still() {
      flyT = -1;
      teeView(world, pos, look);
    },
    frames,
    clear: () => {
      frames.length = 0;
    },
  };

  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', top: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink)', color: 'var(--paper)', borderLeft: '4px solid var(--lime)',
    font: '12px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  root.replaceChildren(hud);
  let hudAt = 0;

  const loop = (now: number) => {
    if (paused) return;
    const t = (document.timeline.currentTime as number | null) ?? now;
    const dt = lastT >= 0 ? Math.min(0.1, (t - lastT) / 1000) : 1 / 60;
    if (flyT >= 0) {
      // About the flight camera: 22 m/s down the fairway, rising to 6 m, looking 20 m ahead, with some yaw.
      flyT += dt;
      const d = 22 * flyT;
      along(world, d, pos);
      pos.y += 1.8 + Math.min(4.2, flyT * 3);
      along(world, d + 20, ahead);
      look.set(ahead.x + Math.sin(flyT * 1.7) * 3, ahead.y + 2, ahead.z);
      if (d > 400) flyT = 0;
    }
    gr.camera.position.copy(pos);
    gr.camera.lookAt(look);
    load.material.uniforms.t.value = t * 0.001;
    view.update(dt, gr.camera, wind);
    const t0 = performance.now();
    gr.render(dt);
    const ms = performance.now() - t0;
    const s = gr.stats();
    gr.renderSize(size);
    const win = s.adaptive.window;
    frames.push({ t, iv: lastT >= 0 ? t - lastT : 0, scale: s.adaptive.scale, rw: size.x, held: s.adaptive.held, mask: s.shadowMask, calls: s.drawCalls, ms, win: win !== lastWin ? win && { ...win } : undefined });
    lastWin = win;
    if (frames.length > 20000) frames.splice(0, 10000);
    lastT = t;
    if (t - hudAt > 250) {
      hudAt = t;
      hud.textContent = JSON.stringify(s, null, 1);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await new Promise((r) => setTimeout(r, 500));
  ready();
};

export default scene;
