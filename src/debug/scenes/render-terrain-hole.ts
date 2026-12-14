/**
 * A real hole: buildHoleWorld, the environment, and buildHoleView.
 *
 *   /?scene=render-terrain-hole&course=cedar-hollow&hole=1&cam=tee&time=midday&quality=high
 *
 * course: a course id, or stress | stress-links | stress-desert | stress-urban | stress-highlands.
 * cam: tee | mid | basket | low | top | water (the nearest water) | at=x,y,z&look=x,y,z.
 * Also: wind=<m/s>, hud=0, props=0 (terrain only), theme=<id> (the ground drawn as another theme), fov=<deg>, fps=<seconds> (measure, then report), mem=<n> (build and dispose n views and
 * compare renderer.info.memory), switch=1 (step through every tier), t=<seconds> (advance time),
 * debug=1..4 (ground albedo, roughness, normals, surface slots), hide=<name prefixes>, off=ao,bloom,
 * gpu=1 (with fps: mean, median, and 95th percentile GPU ms per frame from a timer query),
 * bench=<frames> (frames rendered back to back and synced: real ms per frame despite vsync),
 * ab=<frames> (with gpu=1 and fps: alternate blocks between as-is and timing-critical, or with
 * abhide=<name prefixes> hidden, or abmarsh=1 without the marsh, or abdefine=<names> and
 * abundefine=<names> adding and removing ground shader defines, and report GPU ms and draw calls
 * per side in `ab`). abbench=<rounds> (with bench and one of abhide, abdefine, abundefine): bench
 * timings of both sides alternated in one page, in `abBench`.
 * Results land in window.__RENDER_TERRAIN__.
 */
import { DataTexture, Timer, Vector3, type Material, type Mesh } from 'three';
import { headingToDir } from '../../core/math';
import { defaultSettings } from '../../core/storage';
import type { CourseDef, DebugScene, GraphicsQuality, HoleView, HoleWorld, TimeOfDayId, Vec3, WindState } from '../../core/types';
import { buildHoleWorld, STRESS_THEMES, stressCourse } from '../../course';
import { courseById } from '../../courses';
import { buildHoleView } from '../../render/holeView';
import { QUALITY_ORDER } from '../../render/quality';
import { createAceRenderer, type AceRenderer, type FrameStats } from '../../render/renderer';
import { createTerrainView, setTerrainDebugView } from '../../render/terrain';

declare global {
  interface Window {
    __RENDER_TERRAIN__?: Record<string, unknown>;
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

function courseFor(id: string): CourseDef {
  if (id === 'stress') return stressCourse('forest');
  const theme = STRESS_THEMES.find((t) => id === `stress-${t}`);
  return theme ? stressCourse(theme) : courseById(id);
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const course = courseFor(params.get('course') ?? 'cedar-hollow');
  const holeNo = Number(params.get('hole') ?? 1);
  const time = pick(params.get('time'), TIMES, course.defaultTime);
  const quality = pick(params.get('quality'), QUALITY_ORDER, 'high');
  const camName = params.get('cam') ?? 'tee';
  const withProps = params.get('props') !== '0';
  const out: Record<string, unknown> = { course: course.id, hole: holeNo, time, quality, cam: camName };
  window.__RENDER_TERRAIN__ = out;

  const settings = { ...defaultSettings(), graphics: quality as GraphicsQuality };
  const gr = await createAceRenderer(canvas, settings, { initialEnvironment: null });
  const world = buildHoleWorld(course, holeNo);
  // theme=<id>: draw this hole's ground as another theme, so two themes' costs compare on one view.
  const themeOver = params.get('theme');
  if (themeOver && (STRESS_THEMES as readonly string[]).includes(themeOver)) (world as { theme: string }).theme = themeOver;
  const t0 = performance.now();
  const build = (): Promise<{ object: HoleView['object']; update: HoleView['update']; dispose: () => void }> =>
    withProps ? buildHoleView(gr, world) : createTerrainView(gr, world);
  const [, firstView] = await Promise.all([gr.setEnvironment(course.theme, time), build()]);
  let view = firstView;
  out.buildMs = Math.round(performance.now() - t0);
  gr.scene.add(view.object);
  // hide=a,b hides objects whose names start with any of these (ace-backdrop, ace-grass, ...).
  const hide = (params.get('hide') ?? '').split(',').filter(Boolean);
  if (hide.length) view.object.traverse((o) => { if (hide.some((h) => o.name.startsWith(h))) o.visible = false; });
  const off = (params.get('off') ?? '').split(',').filter((p): p is 'ao' | 'bloom' => p === 'ao' || p === 'bloom');
  if (off.length) gr.setPostDisabled(off);
  const debugView = Number(params.get('debug') ?? 0);
  if (debugView) setTerrainDebugView(view.object, debugView);

  const windSpeed = Number(params.get('wind') ?? 3);
  const wind: WindState = { heading: 0.8, speed: windSpeed, gust: 0.3 };
  const cam = gr.camera;
  cam.fov = Number(params.get('fov') ?? 55);
  placeCamera(gr, world, camName, params);

  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', bottom: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink)', color: 'var(--paper)', borderLeft: '4px solid var(--lime)',
    font: '13px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  root.replaceChildren(hud);

  const timer = new Timer();
  let frame = 0;
  let waiters: { at: number; resolve: () => void }[] = [];
  const advance = Number(params.get('t') ?? 0);
  let first = true;
  // gpu=1: time each frame's GPU work with a timer query, since vsync hides it from fps.
  const gl = gr.three.getContext() as WebGL2RenderingContext;
  const gpuExt = params.get('gpu') === '1' ? gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null : null;
  const gpuPending: { q: WebGLQuery; side: number; block: number }[] = [];
  // GPU ms per block of the A/B, so neighboring blocks can be compared in pairs.
  const abBlockMs = new Map<number, number[]>();
  const gpuMs: number[] = [];
  out.gpuTimer = params.get('gpu') === '1' ? (gpuExt ? 'EXT_disjoint_timer_query_webgl2' : 'unavailable') : 'off';
  // ab=<frames>: alternate blocks of that many frames between side A (as configured) and side B
  // (timing-critical, as during a swing; or with abhide=<name prefixes> hidden), so the machine's
  // load falls on both sides alike. With gpu=1 and fps, GPU ms and draw calls are kept per side.
  const abBlock = Number(params.get('ab') ?? 0);
  const abHide = (params.get('abhide') ?? '').split(',').filter(Boolean);
  const abMs: [number[], number[]] = [[], []];
  const abDraws: [number[], number[]] = [[], []];
  const abCpu: [number[], number[]] = [[], []];
  let abSide = 0;
  // abmarsh=1: side B is the hole without its marsh (the ground and blades read an empty marsh
  // map, and the tussocks are hidden), so the marsh's own cost shows on one page.
  const abMarsh = params.get('abmarsh') === '1';
  // abdefine / abundefine: side B compiles the ground with these defines added or removed.
  const abDefine = (params.get('abdefine') ?? '').split(',').filter(Boolean);
  const abUndefine = (params.get('abundefine') ?? '').split(',').filter(Boolean);
  const groundDefines = new Map<Material, Record<string, unknown>>();
  const noMarsh = new DataTexture(new Uint8Array(4), 1, 1);
  noMarsh.needsUpdate = true;
  let marshTex: unknown = null;
  const setSide = (side: number) => {
    abSide = side;
    if (abMarsh) {
      view.object.traverse((o) => {
        if (o.name.startsWith('ace-marsh-tufts')) o.visible = side === 0;
        const mat = (o as Mesh).material as Material | undefined;
        if (!mat || Array.isArray(mat) || !(mat.name === 'ace-ground' || mat.name.startsWith('ace-grass'))) return;
        const u = (gr.three.properties.get(mat) as { uniforms?: Record<string, { value: unknown }> }).uniforms?.tMarsh;
        if (!u) return;
        if (side === 1 && u.value !== noMarsh) marshTex = u.value;
        u.value = side === 1 ? noMarsh : marshTex ?? u.value;
      });
    } else if (abDefine.length || abUndefine.length) {
      view.object.traverse((o) => {
        const mat = (o as Mesh).material as Material | undefined;
        if (!mat || Array.isArray(mat) || mat.name !== 'ace-ground') return;
        if (!groundDefines.has(mat)) groundDefines.set(mat, { ...(mat.defines ?? {}) });
        const d = { ...groundDefines.get(mat)! };
        if (side === 1) {
          for (const k of abDefine) d[k] = '';
          for (const k of abUndefine) delete d[k];
        }
        mat.defines = d;
        mat.needsUpdate = true;
      });
    } else if (abHide.length) view.object.traverse((o) => { if (abHide.some((h) => o.name.startsWith(h))) o.visible = side === 0; });
    else gr.holdResolution(side === 1);
  };
  const loop = (t: number) => {
    timer.update(t);
    let dt = Math.min(0.1, timer.getDelta());
    if (first && advance > 0) dt = advance;
    first = false;
    if (abBlock > 0 && frame % abBlock === 0) setSide((frame / abBlock) % 2);
    view.update(dt, cam, wind);
    let q: WebGLQuery | null = null;
    if (gpuExt) {
      q = gl.createQuery();
      if (q) gl.beginQuery(gpuExt.TIME_ELAPSED_EXT, q);
    }
    const c0 = performance.now();
    gr.render(dt);
    if (abBlock > 0) {
      abCpu[abSide].push(performance.now() - c0);
      abDraws[abSide].push(gr.three.info.render.calls);
    }
    if (gpuExt && q) {
      gl.endQuery(gpuExt.TIME_ELAPSED_EXT);
      gpuPending.push({ q, side: abSide, block: abBlock > 0 ? Math.floor(frame / abBlock) : 0 });
      while (gpuPending.length && gl.getQueryParameter(gpuPending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
        const done = gpuPending.shift()!;
        if (!gl.getParameter(gpuExt.GPU_DISJOINT_EXT)) {
          const ms = gl.getQueryParameter(done.q, gl.QUERY_RESULT) / 1e6;
          gpuMs.push(ms);
          abMs[done.side].push(ms);
          if (abBlock > 0) { const l = abBlockMs.get(done.block) ?? []; l.push(ms); abBlockMs.set(done.block, l); }
        }
        gl.deleteQuery(done.q);
      }
    }
    frame++;
    waiters = waiters.filter((w) => (frame >= w.at ? (w.resolve(), false) : true));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  const frames = (n: number) => new Promise<void>((resolve) => waiters.push({ at: frame + n, resolve }));
  const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
  await frames(6);

  const memRuns = Number(params.get('mem') ?? 0);
  if (memRuns > 0) {
    // Baseline: this view gone, everything it shared released.
    view.dispose();
    await frames(3);
    const mem = () => ({ ...gr.three.info.memory, programs: gr.three.info.programs?.length ?? 0 });
    const baseline = mem();
    const runs: Record<string, number>[] = [];
    for (let i = 0; i < memRuns; i++) {
      const v = await build();
      gr.scene.add(v.object);
      view = v;
      await frames(4);
      const during = mem();
      v.dispose();
      await frames(3);
      runs.push({ ...mem(), duringGeometries: during.geometries, duringTextures: during.textures });
    }
    out.memory = { baseline, runs, returned: runs.every((r) => r.geometries === baseline.geometries && r.textures === baseline.textures) };
    view = await build();
    gr.scene.add(view.object);
    await frames(4);
  }

  if (params.get('switch') === '1') {
    const tiers: Record<string, FrameStats> = {};
    for (const q of QUALITY_ORDER) {
      gr.setQuality(q, 1);
      await frames(10);
      tiers[q] = gr.stats();
    }
    gr.setQuality(quality, 1);
    await frames(6);
    out.tiers = tiers;
  }

  // bench=<frames>: render that many frames back to back, then block on a pixel read, so the time
  // per frame is the real CPU plus GPU cost whatever the display's vsync. Best of three runs.
  const benchN = Number(params.get('bench') ?? 0);
  if (benchN > 0) {
    const px = new Uint8Array(4);
    const runs: number[] = [];
    for (let r = 0; r < 4; r++) {
      const t0 = performance.now();
      for (let i = 0; i < benchN; i++) {
        view.update(1 / 60, cam, wind);
        gr.render(1 / 60);
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      runs.push((performance.now() - t0) / benchN);
      await frames(2);
    }
    // The first run warms caches and is dropped.
    const kept = runs.slice(1).sort((a, b) => a - b);
    out.benchMs = { best: +kept[0].toFixed(2), median: +kept[1].toFixed(2), runs: runs.map((v) => +v.toFixed(2)) };
    // abbench=<rounds>: the same timing, alternating sides A and B (abdefine, abundefine, abhide)
    // in the one page, the order flipped each round, so the machine's drift falls on both alike.
    const abRounds = Number(params.get('abbench') ?? 0);
    if (abRounds > 0) {
      const timed = async (side: number) => {
        setSide(side);
        for (let i = 0; i < 10; i++) { view.update(1 / 60, cam, wind); gr.render(1 / 60); }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        await frames(2);
        const t0 = performance.now();
        for (let i = 0; i < benchN; i++) { view.update(1 / 60, cam, wind); gr.render(1 / 60); }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const ms = (performance.now() - t0) / benchN;
        await frames(2);
        return ms;
      };
      const a: number[] = [];
      const b: number[] = [];
      for (let r = 0; r < abRounds; r++) {
        if (r % 2 === 0) { a.push(await timed(0)); b.push(await timed(1)); }
        else { b.push(await timed(1)); a.push(await timed(0)); }
      }
      const med = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
      out.abBench = { a: med(a), b: med(b), bMinusA: med(b.map((v, i) => v - a[i])), aMin: +Math.min(...a).toFixed(2), bMin: +Math.min(...b).toFixed(2) };
      setSide(0);
    }
  }

  const fpsSeconds = Number(params.get('fps') ?? 0);
  if (fpsSeconds > 0) {
    gpuMs.length = 0;
    for (const a of [...abMs, ...abDraws, ...abCpu]) a.length = 0;
    abBlockMs.clear();
    await sleep(fpsSeconds * 1000);
    out.info = gr.info();
    if (abBlock > 0) {
      const sum = (a: number[]) => {
        if (!a.length) return null;
        const s = [...a].sort((x, y) => x - y);
        return { frames: s.length, mean: +(s.reduce((x, y) => x + y, 0) / s.length).toFixed(2), p05: +s[Math.floor(s.length * 0.05)].toFixed(2), p50: +s[Math.floor(s.length * 0.5)].toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(2) };
      };
      out.ab = {
        a: { gpuMs: sum(abMs[0]), cpuMs: sum(abCpu[0]), draws: sum(abDraws[0]) },
        b: { gpuMs: sum(abMs[1]), cpuMs: sum(abCpu[1]), draws: sum(abDraws[1]) }, paired: pairedDiff(abBlockMs), pairedLow: pairedDiff(abBlockMs, 0.1), pairedMin: pairedDiff(abBlockMs, 0), b_is: abMarsh ? 'no marsh' : abDefine.length || abUndefine.length ? `defines +${abDefine.join(',')} -${abUndefine.join(',')}` : abHide.length ? `hidden ${abHide.join(',')}` : 'timing-critical' };
      setSide(0);
    }
    if (gpuMs.length) {
      const sorted = [...gpuMs].sort((a, b) => a - b);
      out.gpuMs = {
        frames: sorted.length,
        mean: +(sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(2),
        p50: +sorted[Math.floor(sorted.length * 0.5)].toFixed(2),
        p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
      };
    }
  } else {
    await frames(4);
  }
  const s = gr.stats();
  out.stats = s;
  const env = gr.environmentInfo();
  hud.textContent = [
    `${course.name} ${holeNo} · ${world.theme} · ${time} · cam ${camName} · build ${out.buildMs} ms`,
    `${s.quality} ${s.width}×${s.height} · ${s.fps ? `${s.fps} fps · ` : ''}${s.drawCalls} draws · ${(s.triangles / 1000).toFixed(0)}k tris · cpu ${s.cpuMs} ms`,
    `geo ${s.geometries} · tex ${s.textures} · programs ${s.programs} · sky ${env?.sky} (${env?.source})`,
    out.memory ? `memory: ${JSON.stringify(out.memory)}`.slice(0, 160) : '',
  ].filter(Boolean).join('\n');
  await frames(2);
  ready();
};

/**
 * A minus B from neighboring blocks: each odd (B) block's median (or quantile q) against the mean of
 * the even (A) blocks either side of it, then the median of those, so drift in a shared GPU's load
 * cancels. A low quantile is the frame least slowed by other work on the GPU.
 */
function pairedDiff(blocks: Map<number, number[]>, q = 0.5): { median: number; pairs: number } | null {
  const med = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const at = (v: number[]) => { const s = [...v].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * q)]; };
  const m = new Map<number, number>();
  for (const [k, v] of blocks) if (v.length >= 5) m.set(k, at(v));
  const d: number[] = [];
  for (const [k, b] of m) {
    if (k % 2 === 0) continue;
    const a0 = m.get(k - 1);
    const a1 = m.get(k + 1);
    if (a0 !== undefined && a1 !== undefined) d.push((a0 + a1) / 2 - b);
  }
  return d.length ? { median: +med(d).toFixed(3), pairs: d.length } : null;
}

function pathAt(world: HoleWorld, along: number): { p: Vec3; dir: Vector3 } {
  const P = world.path;
  let acc = 0;
  for (let i = 1; i < P.length; i++) {
    const seg = Math.hypot(P[i].x - P[i - 1].x, P[i].z - P[i - 1].z);
    if (acc + seg >= along || i === P.length - 1) {
      const t = seg > 0 ? Math.min(1, Math.max(0, (along - acc) / seg)) : 0;
      const p = { x: P[i - 1].x + (P[i].x - P[i - 1].x) * t, y: 0, z: P[i - 1].z + (P[i].z - P[i - 1].z) * t };
      p.y = world.heightAt(p.x, p.z);
      return { p, dir: new Vector3(P[i].x - P[i - 1].x, 0, P[i].z - P[i - 1].z).normalize() };
    }
    acc += seg;
  }
  return { p: { ...P[0] }, dir: new Vector3(0, 0, -1) };
}

function placeCamera(gr: AceRenderer, world: HoleWorld, name: string, params: URLSearchParams): void {
  const cam = gr.camera;
  const L = world.lengthM.pro;
  const ground = (x: number, z: number) => world.heightAt(x, z);
  const pos = new Vector3();
  const look = new Vector3();
  const at = params.get('at')?.split(',').map(Number);
  const lk = params.get('look')?.split(',').map(Number);
  if (at && at.length === 3 && lk && lk.length === 3) {
    pos.set(at[0], at[1], at[2]);
    look.set(lk[0], lk[1], lk[2]);
  } else if (name === 'mid') {
    const { p, dir } = pathAt(world, L * 0.45);
    pos.set(p.x - dir.x * 8, 0, p.z - dir.z * 8);
    pos.y = ground(pos.x, pos.z) + 2.2;
    const q = pathAt(world, L * 0.75).p;
    look.set(q.x, q.y + 1, q.z);
  } else if (name === 'basket') {
    const b = world.basket;
    const { p } = pathAt(world, Math.max(0, L - 16));
    pos.set(p.x, ground(p.x, p.z) + 1.6, p.z);
    look.set(b.x, b.y + 0.8, b.z);
  } else if (name === 'low') {
    const { p, dir } = pathAt(world, L * 0.3);
    const right = new Vector3(-dir.z, 0, dir.x);
    const hw = world.pathInfo(p.x, p.z).halfWidth;
    pos.set(p.x + right.x * (hw + 1.5), 0, p.z + right.z * (hw + 1.5));
    pos.y = ground(pos.x, pos.z) + 0.45;
    const q = pathAt(world, L * 0.3 + 14).p;
    look.set(q.x + right.x * hw * 0.6, ground(q.x, q.z) + 0.2, q.z + right.z * hw * 0.6);
  } else if (name === 'top') {
    const b = world.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const ext = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    const t = world.tees.pro;
    const away = new Vector3(t.x - cx, 0, t.z - cz).normalize();
    pos.set(cx + away.x * ext * 0.45, ground(cx, cz) + ext * 0.5, cz + away.z * ext * 0.45);
    look.set(cx, ground(cx, cz), cz);
  } else if (name === 'water' && world.water.length > 0) {
    // Stand on the shore of the nearest pond or creek, looking across it.
    const body = world.water.find((w) => w.kind === 'pond') ?? world.water[0];
    let cx = 0, cz = 0;
    for (const v of body.polygon) { cx += v.x; cz += v.z; }
    cx /= body.polygon.length;
    cz /= body.polygon.length;
    if (body.kind === 'sea') {
      const t = world.tees.pro;
      cx = t.x; cz = t.z;
    }
    let best = body.polygon[0];
    let bd = Infinity;
    for (const v of body.polygon) {
      const d = Math.hypot(v.x - world.tees.pro.x, v.z - world.tees.pro.z);
      if (d < bd) { bd = d; best = v; }
    }
    const away = new Vector3(best.x - cx, 0, best.z - cz).normalize();
    pos.set(best.x + away.x * 6, 0, best.z + away.z * 6);
    pos.y = ground(pos.x, pos.z) + 1.7;
    look.set(cx, body.level, cz);
  } else {
    const t = world.tees.pro;
    const d = headingToDir(t.heading);
    pos.set(t.x - d.x * 3.5, t.y + 1.75, t.z - d.z * 3.5);
    const q = pathAt(world, Math.min(L, 45)).p;
    look.set(q.x, q.y + 1.0, q.z);
  }
  cam.position.copy(pos);
  cam.lookAt(look);
  cam.updateProjectionMatrix();
}

export default scene;
