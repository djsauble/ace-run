/**
 * Speed check: a test world with 1500 trees around a fairway, seen from the tee.
 *
 *   /?scene=render-props-forest&quality=high&fps=3
 *
 * Params: trees=<n>, quality, fps=<seconds to measure>, view=tee|walk|over, mix=forest|links|desert,
 * cycles=<n> (build and dispose the props n times first, then report GPU memory before and after).
 * Results in window.__PROPS__: fps, info(), stats(), and the leak check.
 */
import type { DebugScene, SpeciesId } from '../../core/types';
import { createRng } from '../../core/rng';
import { makeTestWorld, type TestTree } from '../../testing/worlds';
import { setupPropsScene } from '../../render/props/debugKit';
import { createAcePropsView } from '../../render/props';
import { createTreeSystem } from '../../render/props/trees';
import { createRockSystem } from '../../render/props/rocks';
import { createTeeKit } from '../../render/props/tee';
import { createBasketView } from '../../render/props/basket';
import { createFernLayer } from '../../render/props/ferns';
import { createWindUniforms } from '../../render/props/treeMaterials';
import { SPECIES } from '../../course/species';

const MIX: Record<string, [SpeciesId, number][]> = {
  forest: [['fir', 0.42], ['cedar', 0.25], ['maple', 0.1], ['alder', 0.1], ['snag', 0.05], ['shrub', 0.08]],
  links: [['pine', 0.7], ['oak', 0.2], ['shrub', 0.1]],
  desert: [['juniper', 0.45], ['pinyon', 0.3], ['sage', 0.2], ['snag', 0.05]],
};

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  const n = Number(p.get('trees') ?? 1500);
  const mixName = p.get('mix') ?? 'forest';
  const mix = MIX[mixName] ?? MIX.forest;
  const rng = createRng(4242);
  // Spread the trees over a block around a 300 m fairway, densest near it.
  const trees: TestTree[] = [];
  const LEN = 300;
  const HALF = 11;
  while (trees.length < n) {
    const x = rng.range(-130, 130);
    const z = rng.range(-LEN - 30, 30);
    if (Math.abs(x) < HALF + rng.range(0, 3) && z < 5 && z > -LEN) continue;
    if (Math.hypot(x, z) < 6) continue;
    let u = rng.next();
    let sp: SpeciesId = mix[0][0];
    for (const [id, w] of mix) {
      u -= w;
      if (u <= 0) {
        sp = id;
        break;
      }
    }
    const d = SPECIES[sp];
    const f = rng.next();
    const height = d.height[0] + (d.height[1] - d.height[0]) * f * (rng.next() < 0.2 ? 0.5 : 1);
    trees.push({
      x, z, species: sp, height,
      trunkRadius: d.trunkRadius[0] + (d.trunkRadius[1] - d.trunkRadius[0]) * f,
      canopyRadius: d.canopyRadius[0] + (d.canopyRadius[1] - d.canopyRadius[0]) * rng.next(),
      canopyBottom: d.archetype === 'snag' ? height : height * (d.canopyBottom[0] + (d.canopyBottom[1] - d.canopyBottom[0]) * rng.next()),
    });
  }
  const theme = mixName === 'links' ? 'links' : mixName === 'desert' ? 'desert' : 'forest';
  const world = makeTestWorld({ size: { minX: -140, maxX: 140, minZ: -LEN - 40, maxZ: 40 }, basket: { x: 0, z: -LEN + 10 }, trees, theme, surface: 'fairway', greenRadius: 8, rocks: [{ x: 14, z: -40, radius: 1.3 }, { x: -16, z: -90, radius: 0.8 }] });
  world.trees.forEach((t, i) => {
    t.rotation = (i * 2.399) % (Math.PI * 2);
    t.variant = i % 8;
  });
  const s = await setupPropsScene(ctx, { theme });
  const cam = s.camera;

  // Leak check: build and dispose the full props several times and compare GPU memory.
  const cycles = Number(p.get('cycles') ?? 0);
  if (cycles > 0) {
    s.ace.render(0);
    const mem0 = { ...s.ace.three.info.memory };
    const progs0 = s.ace.stats().programs;
    for (let c = 0; c < cycles; c++) {
      const v = await createAcePropsView(s.ace, world);
      s.ace.scene.add(v.object);
      v.update(0.016, cam, s.wind);
      s.ace.render(0.016);
      v.dispose();
      s.ace.render(0.016);
    }
    // Shared textures are freed when their loads settle, a tick after dispose().
    await s.sleep(200);
    s.ace.render(0.016);
    const mem1 = { ...s.ace.three.info.memory };
    s.out.leak = { before: mem0, after: mem1, programsBefore: progs0, programsAfter: s.ace.stats().programs, cycles };
    if (p.get('parts') === '1') {
      // Which part leaks: build and free each one twice.
      const parts: Record<string, () => Promise<{ object: import('three').Object3D; dispose(): void; update?: (...a: never[]) => void }>> = {
        trees: () => createTreeSystem(s.ace, world.trees),
        rocks: () => createRockSystem(s.ace, world.rocks, world.theme),
        tee: () => createTeeKit(s.ace, world),
        basket: async () => createBasketView(world.number),
        ferns: async () => createFernLayer(world, createWindUniforms(), 4),
      };
      const out: Record<string, number> = {};
      for (const [name, make] of Object.entries(parts)) {
        const before = s.ace.three.info.memory.textures;
        for (let c = 0; c < 2; c++) {
          const v = await make();
          s.ace.scene.add(v.object);
          s.ace.render(0.016);
          v.dispose();
          s.ace.render(0.016);
        }
        await s.sleep(200);
        out[name] = s.ace.three.info.memory.textures - before;
      }
      s.out.leakParts = out;
    }
  }

  const t0 = performance.now();
  const props = await createAcePropsView(s.ace, world);
  s.out.buildMs = Math.round(performance.now() - t0);
  s.ace.scene.add(props.object);
  const view = p.get('view') ?? 'tee';
  cam.fov = 50;
  if (view === 'over') {
    cam.position.set(60, 110, 40);
    cam.lookAt(0, 0, -120);
  } else {
    cam.position.set(1.5, 1.8, 6);
    cam.lookAt(0, 4, -60);
  }
  cam.updateProjectionMatrix();
  let walk = 0;
  s.onFrame((dt) => {
    if (view === 'walk') {
      walk += dt * 8;
      cam.position.set(1.5, 1.8, 6 - walk);
      cam.lookAt(0, 4, -60 - walk);
    }
    props.update(dt, cam, s.wind);
  });
  await s.frames(10);
  const secs = Number(p.get('fps') ?? 0);
  if (secs > 0) {
    const times: number[] = [];
    let last = performance.now();
    s.onFrame(() => {
      const now = performance.now();
      times.push(now - last);
      last = now;
    });
    await s.sleep(secs * 1000);
    times.shift();
    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length);
    s.out.frames = times.length;
    s.out.fpsMeasured = Math.round((1000 / mean) * 10) / 10;
    s.out.frameMsP50 = Math.round(times[Math.floor(times.length * 0.5)] * 100) / 100;
    s.out.frameMsP95 = Math.round(times[Math.floor(times.length * 0.95)] * 100) / 100;
  }
  const gl = s.ace.three.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  s.out.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const info = s.ace.info();
  const stats = s.ace.stats();
  const st = props.stats();
  s.out.info = info;
  s.out.cpuMs = stats.cpuMs;
  s.out.trees = st.trees;
  s.hud(`trees ${st.trees.trees} shown ${st.trees.visible} (${st.trees.perLod.join('/')})  meshes ${st.trees.visibleMeshes}/${st.trees.meshes}\nbuild ${s.out.buildMs} ms  draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(0)}k  cpu ${stats.cpuMs} ms${s.out.fpsMeasured ? `  fps ${s.out.fpsMeasured}` : ''}`);
  ctx.ready();
};

export default scene;
