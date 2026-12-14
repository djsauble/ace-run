/**
 * Every prop of a real hole on a plain ground built from its HoleWorld.
 *
 *   /?scene=render-props-hole&course=cedar-hollow&hole=1&view=tee
 *
 * Params: course (a course id, or stress-<theme>), hole, view=tee|basket|over|mid|fairway, tee=pro|am,
 * quality, time, cam=x,y,z and look=x,y,z (y above the ground there), hit=1 (strike the chains),
 * fps=<seconds to measure>, terrain=1 (the game's own ground, water, and grass instead of a plain
 * one). Results in window.__PROPS__.
 */
import type { CourseDef, DebugScene, ThemeId } from '../../core/types';
import { headingToDir } from '../../core/math';
import { buildHoleWorld, STRESS_THEMES, stressCourse } from '../../course';
import { courseById } from '../../courses';
import { createTerrainView } from '../../render/terrain';
import { plainGround, setupPropsScene } from '../../render/props/debugKit';
import { createAcePropsView } from '../../render/props';

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  const id = p.get('course') ?? 'cedar-hollow';
  const stress = id === 'stress' ? 'forest' : id.startsWith('stress-') ? id.slice(7) : null;
  const course: CourseDef = stress && STRESS_THEMES.includes(stress as ThemeId) ? stressCourse(stress as ThemeId) : courseById(id);
  const world = buildHoleWorld(course, Number(p.get('hole') ?? 1));
  const s = await setupPropsScene(ctx, { theme: world.theme, time: (p.get('time') as never) ?? course.defaultTime, ground: false });
  if (p.get('terrain') === '1') {
    const terrain = await createTerrainView(s.ace, world);
    s.ace.scene.add(terrain.object);
    s.onFrame((dt) => terrain.update(dt, s.camera, s.wind));
  } else {
    s.ace.scene.add(plainGround(world).object);
  }
  s.ace.setFogBaseHeight(world.basket.y);
  const t0 = performance.now();
  const props = await createAcePropsView(s.ace, world);
  s.out.buildMs = Math.round(performance.now() - t0);
  s.ace.scene.add(props.object);

  const cam = s.camera;
  const view = p.get('view') ?? 'tee';
  const tee = world.tees[(p.get('tee') as 'pro' | 'am') ?? 'pro'];
  const d = headingToDir(tee.heading);
  const B = world.basket;
  cam.fov = 55;
  if (p.get('cam')) {
    const [x, y, z] = p.get('cam')!.split(',').map(Number);
    const [lx, ly, lz] = (p.get('look') ?? `${B.x},1,${B.z}`).split(',').map(Number);
    // Heights are above the ground there.
    cam.position.set(x, y + world.heightAt(x, z), z);
    cam.lookAt(lx, ly + world.heightAt(lx, lz), lz);
  } else if (view === 'basket') {
    const n = world.path[Math.max(0, world.path.length - 6)];
    const dx = B.x - n.x;
    const dz = B.z - n.z;
    const l = Math.hypot(dx, dz) || 1;
    cam.position.set(B.x - (dx / l) * 6, B.y + 1.7, B.z - (dz / l) * 6);
    cam.lookAt(B.x, B.y + 1.1, B.z);
  } else if (view === 'over') {
    const m = world.path[Math.floor(world.path.length / 2)];
    cam.position.set(m.x - d.x * 60 + 40, m.y + 90, m.z - d.z * 60);
    cam.lookAt(m.x, m.y, m.z);
  } else if (view === 'mid' || view === 'fairway') {
    const m = world.path[Math.floor(world.path.length * (view === 'mid' ? 0.45 : 0.25))];
    const n = world.path[Math.min(world.path.length - 1, Math.floor(world.path.length * (view === 'mid' ? 0.45 : 0.25)) + 4)];
    cam.position.set(m.x, m.y + 1.7, m.z);
    cam.lookAt(n.x, n.y + 2.5, n.z);
  } else {
    cam.position.set(tee.x - d.x * 5.5 + d.z * 1.2, tee.y + 1.8, tee.z - d.z * 5.5 - d.x * 1.2);
    cam.lookAt(tee.x + d.x * 40, tee.y + 4, tee.z + d.z * 40);
  }
  cam.updateProjectionMatrix();
  s.onFrame((dt) => props.update(dt, cam, s.wind));
  await s.frames(3);
  if (p.get('hit') === '1') props.basket.hit('chains', 1, { x: 0, z: -1 });
  await s.frames(8);
  const secs = Number(p.get('fps') ?? 0);
  if (secs > 0) {
    let frames = 0;
    const t1 = performance.now();
    s.onFrame(() => frames++);
    await s.sleep(secs * 1000);
    s.out.fpsMeasured = Math.round((frames / ((performance.now() - t1) / 1000)) * 10) / 10;
  }
  const info = s.ace.info();
  const st = props.stats();
  s.out.info = info;
  s.out.stats = st;
  s.hud(`${course.name} ${world.number}  ${world.name}  trees ${st.trees.trees} (shown ${st.trees.visible}: ${st.trees.perLod.join('/')})  rocks ${st.rocks}  ferns ${st.ferns}\nbuild ${s.out.buildMs} ms  draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(0)}k`);
  ctx.ready();
};

export default scene;
