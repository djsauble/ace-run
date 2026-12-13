/**
 * A real hole with its wildlife, optionally with a real throw flying past them.
 *
 *   /?scene=wildlife-hole&course=cedar-hollow&hole=2&cam=tee&throw=1&t=1.5
 *
 * The hole view is built as the game builds it (buildHoleView); if it carries no wildlife yet,
 * the scene adds its own. Time is stepped at a fixed 60 Hz, so a shot at `t` is the same every
 * load: `warm` seconds of quiet life with the golfer on the tee, then the throw, then `t`
 * seconds after release.
 *
 * cam: tee (the aim camera's place) | mid | basket | chase (behind the disc) | high | animal
 * (looking at the first animal of `kind`; now=1 frames it after the warm-up) | at=x,y,z&look=x,y,z (y above
 * the ground there).
 * throw=1 flies a backhand drive from the pro tee; aimAt=<kind> aims it at the first animal of
 * that kind (offset by `miss` m), else at `aim`=x,z or down the fairway. power=0..1.1.
 * labels=1 names every animal on screen. perf=1 reports draws and triangles with and without the
 * wildlife and the update cost. quality, time, wind (m/s), windHeading. Results in window.__WILDLIFE__.
 */
import { Vector3 } from 'three';
import { headingToDir } from '../../core/math';
import { defaultSettings } from '../../core/storage';
import type { DebugScene, GraphicsQuality, HoleView, SwingResult, TimeOfDayId, Vec3, WindState } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { GOLFERS } from '../../data/golfers';
import { makeLie } from '../../game';
import { computeRelease, createWindField, defaultSetup, simulateThrow } from '../../physics';
import { buildHoleView } from '../../render/holeView';
import { createDiscView } from '../../render/props';
import { QUALITY_ORDER } from '../../render/quality';
import { createAceRenderer } from '../../render/renderer';
import { meshHeightAt } from '../../render/terrain/splat';
import { createHoleWildlife, wildlifeIn, type WildlifeView } from '../../render/wildlife';

declare global {
  interface Window {
    __WILDLIFE__?: Record<string, unknown>;
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const p = params;
  const course = courseById(p.get('course') ?? 'cedar-hollow');
  const world = buildHoleWorld(course, Number(p.get('hole') ?? 2));
  const qp = p.get('quality');
  const quality = (qp && (QUALITY_ORDER as readonly string[]).includes(qp) ? qp : 'high') as GraphicsQuality;
  const tp = p.get('time');
  const time = (tp && (TIMES as string[]).includes(tp) ? tp : course.defaultTime) as TimeOfDayId;
  const out: Record<string, unknown> = { course: course.id, hole: world.number, quality };
  window.__WILDLIFE__ = out;
  const gr = await createAceRenderer(canvas, { ...defaultSettings(), graphics: quality }, { initialEnvironment: null });
  await gr.setEnvironment(world.theme, time);
  const hv: HoleView = await buildHoleView(gr, world);
  gr.scene.add(hv.object);
  let wl: WildlifeView | null = wildlifeIn(hv);
  let own = false;
  if (!wl || p.get('own') === '1') {
    wl = createHoleWildlife(gr, world, { quality });
    hv.object.add(wl.object);
    own = true;
  }
  out.wiredIn = !own;
  const setDisc = (v: Vec3 | null) => (own ? wl!.setDisc(v) : hv.setDisc?.(v));
  const setGolfer = (v: Vec3 | null) => (own ? wl!.setGolfer(v) : hv.setGolfer?.(v));
  const update = (dt: number, w: WindState) => {
    hv.update(dt, gr.camera, w);
    if (own) wl!.update(dt, gr.camera, w);
  };

  const wind: WindState = { heading: Number(p.get('windHeading') ?? 1.2), speed: Number(p.get('wind') ?? 4), gust: 0.3 };
  const tee = world.tees.pro;
  const golfer = { x: tee.x, y: tee.y, z: tee.z };
  setGolfer(golfer);

  // The throw, flown by the real physics.
  let result: ReturnType<typeof simulateThrow> | null = null;
  if (p.get('throw') === '1') {
    const g = GOLFERS[0];
    const disc = discById(p.get('disc') ?? g.bag.find((id) => discById(id).class === 'distance') ?? g.bag[0]);
    let aim = { x: world.basket.x, z: world.basket.z };
    const aimAt = p.get('aimAt');
    if (aimAt) {
      const target = wl.sim.animals.filter((a) => a.kind.id === aimAt)[Number(p.get('ai') ?? 0)];
      if (target) {
        const miss = Number(p.get('miss') ?? 1.5);
        const dx = target.x - tee.x;
        const dz = target.z - tee.z;
        const l = Math.hypot(dx, dz) || 1;
        aim = { x: target.x - (dz / l) * miss, z: target.z + (dx / l) * miss };
        out.aimAnimal = { kind: aimAt, x: target.x, z: target.z, dist: l };
      }
    } else if (p.get('aim')) {
      const [ax, az] = p.get('aim')!.split(',').map(Number);
      aim = { x: ax, z: az };
    } else {
      const m = world.path[Math.floor(world.path.length * 0.6)];
      aim = { x: m.x, z: m.z };
    }
    const lie = makeLie(world, tee.x, tee.z, true, g);
    const field = createWindField({ heading: wind.heading, speed: wind.speed, gust: 0 }, world, 7);
    const fly = (heading: number, power: number) => {
      const setup = defaultSetup(g, disc, 'backhand', 'drive', heading);
      setup.launchDeg = Number(p.get('launch') ?? setup.launchDeg);
      const swing: SwingResult = { mechanic: 'threeClick', power, timing: 0, path: 0, tempo: 0, quality: 'perfect' };
      const release = computeRelease({ golfer: g, disc, setup, swing, lie, difficulty: DIFFICULTIES.amateur, seed: 7 });
      return simulateThrow(world, field, disc, release, { seed: 7 });
    };
    const heading = Math.atan2(aim.x - tee.x, -(aim.z - tee.z));
    if (aimAt && out.aimAnimal) {
      // Search heading and power for a throw that really passes the animal at about `miss` meters, low.
      const ta = out.aimAnimal as { x: number; z: number };
      const target = wl.sim.animals.filter((a) => a.kind.id === aimAt)[Number(p.get('ai') ?? 0)];
      const want = Number(p.get('miss') ?? 1.5);
      let bestScore = Infinity;
      for (let dh = -0.3; dh <= 0.3001; dh += 0.05) {
        for (let pw = 0.35; pw <= 1.1001; pw += 0.05) {
          const r = fly(heading + dh, pw);
          let best = Infinity;
          let hAt = 0;
          for (let i = 0; i < r.count; i++) {
            const d = Math.hypot(r.samples[i * 7] - ta.x, r.samples[i * 7 + 2] - ta.z);
            if (d < best) {
              best = d;
              hAt = r.samples[i * 7 + 1] - (target?.y ?? 0);
            }
          }
          const score = Math.abs(best - want) + Math.max(0, hAt - 3) * 0.5 + Math.max(0, -hAt) * 2;
          if (score < bestScore) {
            bestScore = score;
            result = r;
          }
        }
      }
    } else result = fly(heading, Number(p.get('power') ?? 0.9));
    out.throw = { carry: result!.stats.carry, total: result!.stats.total, airTime: result!.stats.airTime, heading };
    // When the disc comes closest to the aimed-at animal's spot, so shots can be timed from it.
    if (out.aimAnimal) {
      const ta = out.aimAnimal as { x: number; z: number };
      let best = Infinity;
      for (let i = 0; i < result!.count; i++) {
        const d = Math.hypot(result!.samples[i * 7] - ta.x, result!.samples[i * 7 + 2] - ta.z);
        if (d < best) {
          best = d;
          out.passT = i / result!.sampleHz;
          out.passMiss = d;
        }
      }
    }
  }
  const discView = result ? createDiscView(discById(p.get('disc') ?? GOLFERS[0].bag[0])) : null;
  if (discView) gr.scene.add(discView.object);

  // Camera.
  const cam = gr.camera;
  let animalAt: Vec3 | null = null;
  cam.fov = Number(p.get('fov') ?? 50);
  const placeCam = (dp: Vec3 | null) => {
    const view = p.get('cam') ?? 'tee';
    const d = headingToDir(tee.heading);
    if (p.get('at')) {
      const [x, y, z] = p.get('at')!.split(',').map(Number);
      const [lx, ly, lz] = (p.get('look') ?? `${world.basket.x},1,${world.basket.z}`).split(',').map(Number);
      cam.position.set(x, y + meshHeightAt(world, x, z), z);
      cam.lookAt(lx, ly + meshHeightAt(world, lx, lz), lz);
    } else if (view === 'chase' && dp) {
      const v = result!;
      const i = Math.min(v.count - 1, Math.floor(simT * v.sampleHz));
      const j = Math.max(0, i - 6);
      const s = v.samples;
      const bx = s[i * 7] - s[j * 7];
      const bz = s[i * 7 + 2] - s[j * 7 + 2];
      const l = Math.hypot(bx, bz) || 1;
      cam.position.set(dp.x - (bx / l) * 9, dp.y + 2.5, dp.z - (bz / l) * 9);
      cam.lookAt(dp.x, dp.y, dp.z);
    } else if (view === 'mid' || view === 'basket') {
      const f = view === 'mid' ? 0.5 : 0.9;
      const m = world.path[Math.floor(world.path.length * f)];
      const n = world.path[Math.min(world.path.length - 1, Math.floor(world.path.length * f) + 5)];
      const cx = m.x - (n.x - m.x) * 0.6;
      const cz = m.z - (n.z - m.z) * 0.6;
      cam.position.set(cx, meshHeightAt(world, cx, cz) + 2.2, cz);
      cam.lookAt(n.x, n.y + 1.5, n.z);
    } else if (view === 'high') {
      const m = world.path[Math.floor(world.path.length * 0.4)];
      cam.position.set(tee.x - d.x * 20, tee.y + 30, tee.z - d.z * 20);
      cam.lookAt(m.x, m.y, m.z);
    } else if (view === 'animal') {
      // Framed on where the animal was when the throw began, so every moment shares one view.
      const a = wl!.sim.animals.filter((x) => x.kind.id === (p.get('kind') ?? 'squirrel'))[Number(p.get('ai') ?? 0)];
      const dist = Number(p.get('dist') ?? 12);
      if (a && !animalAt) animalAt = { x: a.x, y: a.y, z: a.z };
      if (animalAt) {
        const ang = Number(p.get('angle') ?? 0.6);
        const g = Math.max(animalAt.y, meshHeightAt(world, animalAt.x, animalAt.z));
        cam.position.set(animalAt.x + Math.sin(ang) * dist, g + Number(p.get('up') ?? 1.6), animalAt.z + Math.cos(ang) * dist);
        cam.lookAt(animalAt.x, animalAt.y + Number(p.get('lookUp') ?? 0), animalAt.z);
      }
    } else {
      // The aim camera's spot: well behind and above the lie, looking down the line.
      cam.position.set(tee.x - d.x * 7.6, tee.y + 2.5, tee.z - d.z * 7.6);
      cam.lookAt(tee.x + d.x * 55, tee.y + 2, tee.z + d.z * 55);
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  };

  // Fixed-step time: quiet life, then the throw, then hold.
  const H = 1 / 60;
  const warm = Number(p.get('warm') ?? 6);
  // t=<seconds after release>, or rel=<seconds from the moment the disc passes the aimed-at animal>.
  const tShot = p.get('rel') !== null && typeof out.passT === 'number' ? Math.max(0, (out.passT as number) + Number(p.get('rel'))) : Number(p.get('t') ?? 0);
  out.tShot = tShot;
  let simT = 0;
  const dp = new Vector3();
  placeCam(null);
  const t0 = performance.now();
  for (let t = 0; t < warm; t += H) update(H, wind);
  out.warmMs = Math.round(performance.now() - t0);
  // now=1 frames the animal where it is after the warm-up (a flying one has moved on).
  if (p.get('now') === '1') animalAt = null;
  placeCam(null);
  const pos = { x: 0, y: 0, z: 0 };
  let discShown: Vec3 | null = null;
  if (result) {
    const end = Math.max(0, (result.count - 1) / result.sampleHz);
    // The golfer's turn: the disc is in the air from release to rest.
    for (simT = 0; simT <= tShot + 1e-6; simT += H) {
      const tt = Math.min(simT, end);
      const f = Math.min(result.count - 1, tt * result.sampleHz);
      const i = Math.floor(f);
      const j = Math.min(result.count - 1, i + 1);
      const w = f - i;
      const s = result.samples;
      pos.x = s[i * 7] + (s[j * 7] - s[i * 7]) * w;
      pos.y = s[i * 7 + 1] + (s[j * 7 + 1] - s[i * 7 + 1]) * w;
      pos.z = s[i * 7 + 2] + (s[j * 7 + 2] - s[i * 7 + 2]) * w;
      if (simT <= end) setDisc(pos);
      else setDisc(null);
      if (p.get('cam') === 'chase') placeCam(dp.set(pos.x, pos.y, pos.z));
      update(H, wind);
    }
    discShown = { ...pos };
    discView!.setFromThrow(result, Math.min(tShot, end));
    discView!.setVisible(true);
  }
  placeCam(discShown ? dp.set(discShown.x, discShown.y, discShown.z) : null);
  update(H, wind);

  // Labels for animals on screen.
  const overlay = document.createElement('div');
  Object.assign(overlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none', font: '11px/1.2 ui-monospace, Menlo, monospace' });
  root.replaceChildren(overlay);
  const proj = new Vector3();
  const animalsOut: unknown[] = [];
  for (const a of wl.sim.animals) {
    proj.set(a.x, a.y, a.z).project(cam);
    const d = cam.position.distanceTo(proj.set(a.x, a.y, a.z));
    proj.set(a.x, a.y, a.z).project(cam);
    const onScreen = proj.z < 1 && Math.abs(proj.x) < 1 && Math.abs(proj.y) < 1 && !a.hidden;
    animalsOut.push({ kind: a.kind.id, mode: a.mode, x: +a.x.toFixed(1), y: +a.y.toFixed(2), z: +a.z.toFixed(1), d: +d.toFixed(1), onScreen, alarm: +a.alarm.toFixed(2), react: a.react });
    if (p.get('labels') === '1' && onScreen) {
      const el = document.createElement('div');
      el.textContent = `${a.kind.id} m${a.mode} ${d.toFixed(0)}m`;
      Object.assign(el.style, {
        position: 'absolute', left: `${((proj.x + 1) / 2) * canvas.clientWidth}px`, top: `${((1 - proj.y) / 2) * canvas.clientHeight - 16}px`,
        transform: 'translate(-50%, -100%)', background: 'rgba(52,50,49,0.8)', color: '#FAF9F6', padding: '1px 4px', whiteSpace: 'nowrap',
      });
      overlay.appendChild(el);
    }
  }
  out.animals = animalsOut;
  const info = document.createElement('pre');
  const th = out.throw as { carry: number } | undefined;
  info.textContent = `${course.name} ${world.number}  ${p.get('cam') ?? 'tee'}${th ? `  throw carry ${th.carry.toFixed(0)} m  t ${tShot.toFixed(2)} s${typeof out.passT === 'number' ? `  (pass ${(out.passT as number).toFixed(2)} s, ${(out.passMiss as number).toFixed(1)} m off)` : ''}` : ''}`;
  Object.assign(info.style, { position: 'absolute', left: '10px', top: '8px', margin: '0', padding: '4px 8px', background: 'rgba(52,50,49,0.85)', color: '#FAF9F6', font: '12px ui-monospace, Menlo, monospace' });
  if (p.get('hud') !== '0') overlay.appendChild(info);
  gr.render(H);
  if (p.get('perf') === '1') {
    // Draws and triangles with and without the wildlife, and the update cost over a second of frames.
    // Alternate a few times: the first frames after a change can differ (re-bins, compiles).
    const samples: { on: boolean; draws: number; tris: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const on = i % 2 === 0;
      wl.object.visible = on;
      gr.render(H);
      gr.render(H);
      const inf = gr.info();
      samples.push({ on, draws: inf.drawCalls, tris: inf.triangles });
    }
    wl.object.visible = true;
    out.perfSamples = samples;
    const withInfo = samples[4];
    const without = samples[5];
    // What the wildlife meshes themselves draw: instances per batch times triangles per instance.
    let ownTris = 0;
    let batches = 0;
    wl.object.traverse((o) => {
      const m = o as unknown as { isInstancedMesh?: boolean; count: number; geometry: { index: { count: number } | null }; visible: boolean };
      if (m.isInstancedMesh && m.visible) {
        batches++;
        ownTris += m.count * ((m.geometry.index?.count ?? 0) / 3);
      }
    });
    out.ownView = { batches, triangles: ownTris };
    const N = 240;
    const ts: number[] = [];
    for (let i = 0; i < N; i++) {
      const s0 = performance.now();
      wl.sim.update(H, wind);
      ts.push(performance.now() - s0);
    }
    ts.sort((x, y) => x - y);
    out.perf = {
      with: withInfo, without, addedDraws: withInfo.draws - without.draws, addedTriangles: withInfo.tris - without.tris,
      simMeanMs: +(ts.reduce((x, y) => x + y, 0) / N).toFixed(4), simP95Ms: +ts[Math.floor(N * 0.95)].toFixed(4), simMaxMs: +ts[N - 1].toFixed(4),
      viewStats: wl.stats(),
    };
  }
  out.stats = wl.stats();
  out.disc = discShown;
  ready();
};

export default scene;
