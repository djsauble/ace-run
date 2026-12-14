/**
 * Walls on a test ground: every kind, each sort of opening, a pier, a ring of standing stones, a
 * brick ruin, a dry-stone dyke over a slope, railings with a gate, lamp posts, a works chimney,
 * and a cairn.
 *
 *   /?scene=render-props-walls&kind=brick&dist=15&time=golden&quality=high
 *
 * Params: kind=brick|ruin|end|pier|stone|ring|railing|post|chimney|cairn|all, dist=<m> (camera distance),
 * side=<deg> (turn the view about the subject), wire=1 (collider boxes over the walls),
 * cost=1 (a hole of about 400 boxes; measures the draws the walls add, and with frames=<n> their
 * GPU time, on and off frame by frame in a scrambled order),
 * near=<m> and minpx=0 (debug: where railing iron hands over to its card; let thin iron go below a
 * pixel), dx=<m> (slide the camera sideways), leak=1 (build and free the walls four more times and
 * compare GPU memory counts), theme, time, quality, hud=0. Results in window.__PROPS__.
 */
import { BufferAttribute, BufferGeometry, Color, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import type { DebugScene, ThemeId, WallDef } from '../../core/types';
import { cutWalls } from '../../course';
import { scaleFigure, setupPropsScene } from '../../render/props/debugKit';
import { createWallSystem } from '../../render/props/walls';

/** Flat, with a slope rising east of x = 20 and a hummock under the dyke. */
function heightAt(x: number, z: number): number {
  const rise = Math.max(0, x - 20) * 0.12;
  const hump = 0.8 * Math.exp(-((x - 5) ** 2 + (z + 32) ** 2) / 60);
  return rise + hump;
}

const SCENE: WallDef[] = [
  // A brick ruin: a window, a doorway, a gateway, and two broken ends.
  { kind: 'brick', path: [{ x: -14, z: -10 }, { x: 6, z: -10 }], height: 2.6, openings: [{ from: 3, to: 4.1, head: 2.1 }, { from: 7, to: 8.2, sill: 0.9, head: 1.8 }, { from: 11, to: 13.5 }] },
  // A low garden wall with a return, and a pier at its gate.
  { kind: 'brick', path: [{ x: -14, z: -18 }, { x: -4, z: -18 }, { x: -4, z: -24 }], height: 1.0 },
  { kind: 'brick', path: [{ x: -1.8, z: -18 }], height: 1.4, thickness: 0.45 },
  // A dry-stone dyke over a hummock and up the slope, with a gap.
  { kind: 'stone', path: [{ x: -10, z: -32 }, { x: 20, z: -33 }, { x: 40, z: -31 }], height: 1.3, openings: [{ from: 13, to: 16.5 }] },
  // A ring of standing stones.
  ...Array.from({ length: 9 }, (_, i): WallDef => {
    const a = (i / 9) * Math.PI * 2;
    const h = 1.5 + ((i * 7) % 5) * 0.28;
    return { kind: 'stone', path: [{ x: -28 + Math.cos(a) * 7, z: -48 + Math.sin(a) * 7 }], height: h, thickness: 0.6 + ((i * 3) % 4) * 0.08 };
  }),
  // Railings along a street, with a gate.
  { kind: 'railing', path: [{ x: 16, z: 4 }, { x: 16, z: -26 }], height: 1.1, openings: [{ from: 12, to: 15 }] },
  // A works chimney (a tall square brick pillar) and a cairn (a stone pillar not much taller than wide).
  { kind: 'brick', path: [{ x: -30, z: -24 }], height: 16, thickness: 2.6 },
  { kind: 'stone', path: [{ x: -2, z: -46 }], height: 2.2, thickness: 1.4 },
  // Lamp posts beside the path.
  { kind: 'post', path: [{ x: 12.5, z: -4 }], height: 4.4 },
  { kind: 'post', path: [{ x: 12.5, z: -16 }], height: 4.4 },
  { kind: 'post', path: [{ x: 12.5, z: -28 }], height: 4.4 },
];

/** About 400 boxes, every kind, in columns. */
function costScene(): WallDef[] {
  const defs: WallDef[] = [];
  for (let k = 0; k < 13; k++) {
    const x = -78 + k * 12;
    defs.push({ kind: 'brick', path: [{ x, z: -20 }, { x, z: -50 }], height: 2, openings: [{ from: 10, to: 11.2, head: 2 }] });
    defs.push({ kind: 'stone', path: [{ x: x + 4, z: -20 }, { x: x + 4, z: -50 }], height: 1.2 });
    defs.push({ kind: 'railing', path: [{ x: x + 8, z: -20 }, { x: x + 8, z: -50 }], height: 1.1 });
    defs.push({ kind: 'post', path: [{ x: x + 10, z: -18 }], height: 4.4 });
  }
  return defs;
}

/** What each kind looks at: a point, and the direction the camera looks from (heading, deg). */
const SUBJECT: Record<string, { at: [number, number, number]; from: number }> = {
  brick: { at: [-4, 1.3, -10], from: 200 },
  ruin: { at: [-4, 1.3, -10], from: 160 },
  end: { at: [5.2, 1.1, -10], from: 140 },
  pier: { at: [-5, 0.8, -18], from: 210 },
  stone: { at: [6, 0.9, -32.5], from: 195 },
  ring: { at: [-28, 1, -48], from: 160 },
  railing: { at: [16, 0.7, -14], from: 105 },
  post: { at: [12.5, 3.2, -16], from: 250 },
  chimney: { at: [-30, 7, -24], from: 150 },
  cairn: { at: [-2, 1.1, -46], from: 170 },
  all: { at: [0, 1, -24], from: 170 },
};

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  const cost = p.get('cost') === '1';
  const theme = (p.get('theme') as ThemeId | null) ?? 'urban';
  const s = await setupPropsScene(ctx, { theme, time: 'midday', ground: false });

  // The test ground.
  const N = 220;
  const span = 220;
  const pos = new Float32Array((N + 1) * (N + 1) * 3);
  for (let r = 0; r <= N; r++) {
    for (let c = 0; c <= N; c++) {
      const x = -span / 2 + (c / N) * span, z = -span / 2 - 30 + (r / N) * span;
      pos.set([x, heightAt(x, z), z], (r * (N + 1) + c) * 3);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const a = r * (N + 1) + c;
      idx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2);
    }
  }
  const gg = new BufferGeometry();
  gg.setAttribute('position', new BufferAttribute(pos, 3));
  gg.setIndex(idx);
  gg.computeVertexNormals();
  const groundColor = theme === 'highlands' ? '#5d6238' : theme === 'urban' ? '#55703a' : '#4d5a32';
  const ground = new Mesh(gg, new MeshStandardMaterial({ color: groundColor, roughness: 0.95 }));
  ground.receiveShadow = true;
  s.ace.scene.add(ground);

  const defs = cost ? costScene() : SCENE;
  const boxes = cutWalls(defs, heightAt);
  const t0 = performance.now();
  const walls = await createWallSystem(s.ace, { walls: boxes, theme, heightAt }, {
    nearM: p.get('near') ? Number(p.get('near')) : undefined,
    minPixel: p.get('minpx') !== '0',
  });
  s.out.buildMs = Math.round(performance.now() - t0);
  s.ace.scene.add(walls.object);

  const fig = scaleFigure();
  fig.position.set(-6.5, 0, -11.2);
  if (!cost) s.ace.scene.add(fig);

  // The collider boxes, as edges drawn over everything.
  if (p.get('wire') === '1') {
    const lp: number[] = [];
    for (const b of boxes) {
      const ax = Math.sin(b.heading), az = -Math.cos(b.heading);
      const rx = -az, rz = ax;
      const y0 = b.y + (b.bottom > 0 ? b.bottom : 0), y1 = b.y + b.top;
      const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [b.x + ax * u * b.halfLength + rx * v * b.halfThickness, b.z + az * u * b.halfLength + rz * v * b.halfThickness]);
      for (let k = 0; k < 4; k++) {
        const [x0, z0] = c[k];
        const [x1, z1] = c[(k + 1) % 4];
        lp.push(x0, y0, z0, x1, y0, z1, x0, y1, z0, x1, y1, z1, x0, y0, z0, x0, y1, z0);
      }
    }
    const lg = new BufferGeometry();
    lg.setAttribute('position', new BufferAttribute(new Float32Array(lp), 3));
    const lines = new LineSegments(lg, new LineBasicMaterial({ color: new Color('#32CD32'), depthTest: p.get('wireDepth') === '1', transparent: true, opacity: 0.9 }));
    lines.renderOrder = 10;
    s.ace.scene.add(lines);
  }

  // Camera: `dist` from the subject, looking from `from` degrees (plus `side`).
  const cam = s.camera;
  cam.fov = 55;
  const kind = p.get('kind') ?? 'all';
  const subj = cost ? { at: [0, 1, -35] as [number, number, number], from: 180 } : (SUBJECT[kind] ?? SUBJECT.all);
  const dist = Number(p.get('dist') ?? (cost ? 40 : 15));
  const h = ((subj.from + Number(p.get('side') ?? 0)) * Math.PI) / 180;
  // `dx` slides the camera sideways (m): two shots a little apart show whether fine detail crawls.
  const dx = Number(p.get('dx') ?? 0);
  const at = new Vector3(...subj.at);
  at.x += Math.cos(h) * dx;
  at.z += Math.sin(h) * dx;
  const from = new Vector3(at.x + Math.sin(h) * dist, 0, at.z - Math.cos(h) * dist);
  const eye = Number(p.get('eye') ?? (dist > 40 ? Math.min(14, dist * 0.12) : 1.7));
  from.y = heightAt(from.x, from.z) + eye;
  cam.position.copy(from);
  cam.lookAt(at);
  cam.updateProjectionMatrix();
  s.ace.setFogBaseHeight(0);

  s.onFrame(() => walls.update(cam));
  await s.frames(4);
  // Let every texture land before the shot.
  await s.sleep(300);
  await s.frames(6);

  // leak=1: build and free the walls a few times more; GPU geometries and textures must come back to where they were.
  if (p.get('leak') === '1') {
    const mem = () => ({ ...s.ace.three.info.memory, programs: s.ace.three.info.programs?.length ?? 0 });
    s.out.memBefore = mem();
    for (let k = 0; k < 4; k++) {
      const w = await createWallSystem(s.ace, { walls: boxes, theme, heightAt });
      s.ace.scene.add(w.object);
      w.update(cam);
      await s.frames(2);
      w.dispose();
      await s.frames(2);
    }
    s.out.memAfter = mem();
  }
  const st = walls.stats();
  s.out.stats = st;
  s.out.boxes = boxes.length;
  if (cost) {
    // Draws and triangles with and without the walls, then GPU time, interleaved.
    const info = () => s.ace.info();
    walls.object.visible = false;
    await s.frames(3);
    const off = info();
    walls.object.visible = true;
    await s.frames(3);
    const on = info();
    s.out.drawsOff = off.drawCalls;
    s.out.drawsOn = on.drawCalls;
    s.out.trisOff = off.triangles;
    s.out.trisOn = on.triangles;
    // GPU time per frame from a timer query around each frame, the walls on and off frame by frame
    // in a scrambled order, so load on the machine falls on both alike.
    const frames = Number(p.get('frames') ?? 0);
    const gl = s.ace.three.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    const gpuOn: number[] = [];
    const gpuOff: number[] = [];
    if (frames > 0 && ext) {
      const pending: { q: WebGLQuery; vis: boolean }[] = [];
      let open: { q: WebGLQuery; vis: boolean } | null = null;
      let k = 0;
      let done = false;
      s.onFrame(() => {
        if (done) return;
        if (open) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          pending.push(open);
          open = null;
        }
        for (let i = pending.length - 1; i >= 0; i--) {
          const e = pending[i];
          if (!gl.getQueryParameter(e.q, gl.QUERY_RESULT_AVAILABLE)) continue;
          const ns = gl.getQueryParameter(e.q, gl.QUERY_RESULT) as number;
          if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) (e.vis ? gpuOn : gpuOff).push(ns / 1e6);
          gl.deleteQuery(e.q);
          pending.splice(i, 1);
        }
        if (k >= frames) {
          done = pending.length === 0;
          walls.object.visible = true;
          return;
        }
        // Random, not alternate: some passes (far shadow cascades) may run on a cycle of their own.
        const vis = ((Math.imul(k + 1, 2654435761) >>> 16) & 1) === 1;
        walls.object.visible = vis;
        const q = gl.createQuery()!;
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        open = { q, vis };
        k++;
      });
      while (!done) await s.sleep(200);
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? NaN;
    s.out.gpuOnMedian = med(gpuOn);
    s.out.gpuOffMedian = med(gpuOff);
    s.out.gpuSamples = [gpuOn.length, gpuOff.length];
    s.out.gpuOnP25P75 = [gpuOn.sort((a, b) => a - b)[Math.floor(gpuOn.length / 4)], gpuOn[Math.floor((gpuOn.length * 3) / 4)]];
    s.out.gpuOffP25P75 = [gpuOff.sort((a, b) => a - b)[Math.floor(gpuOff.length / 4)], gpuOff[Math.floor((gpuOff.length * 3) / 4)]];
    s.out.gpu = s.ace.stats().gpu;
  }
  const info = s.ace.info();
  s.out.info = info;
  s.hud(`walls ${boxes.length} boxes  solid tris ${(st.triangles / 1000).toFixed(1)}k  cards ${st.cards}  stones ${st.stones}  lamps ${st.lamps} (${st.lit ? 'lit' : 'unlit'})\n` +
    `${s.out.theme} ${s.out.time} ${s.out.quality}  dist ${dist} m  draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(0)}k  build ${s.out.buildMs} ms` +
    (cost ? `\nwalls add ${Number(s.out.drawsOn) - Number(s.out.drawsOff)} draws, ${((Number(s.out.trisOn) - Number(s.out.trisOff)) / 1000).toFixed(0)}k tris` : ''));
  ctx.ready();
};

export default scene;
