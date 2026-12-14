/**
 * One animal's behavior as a strip of frames: the real sim on a real hole, sampled at intervals,
 * each frame drawn in place in its own cell with a patch of its ground (or water, or trunk) under
 * it. Motion problems (sliding, stiff wings, floating, sinking) show as differences between cells.
 *
 *   /?scene=wildlife-strip&course=cedar-hollow&hole=2&kind=squirrel&script=disc&start=3&step=0.12&frames=12
 *
 * script: idle (no stimulus), disc (a disc flies past at `miss` m, `speed` m/s, `height` m up,
 * starting `lead` m before the animal, timed to arrive at `start` or set off at `discAt`), golfer
 * (a golfer walks up at `start`). pace=4 plays the disc that many times faster than the wildlife's
 * frames, as the skip button or a bots' round does, and tells the sim so, as the game does.
 * kind: any wildlife kind; i picks the nth of that kind. view: side | three | front | top.
 * cols, zoom. mode=1 prints the mode in each label. Results in window.__PROPS__.frames.
 */
import { BoxGeometry, CylinderGeometry, Mesh, MeshStandardMaterial } from 'three';
import type { DebugScene, ThemeId } from '../../core/types';
import { buildHoleWorld, STRESS_THEMES, stressCourse } from '../../course';
import { courseById } from '../../courses';
import { setupPropsScene } from '../../render/props/debugKit';
import { POSE } from '../../render/wildlife/animal';
import { createAnimalBatch } from '../../render/wildlife/batch';
import { reach } from '../../render/wildlife/kinds';
import { WildlifeSim } from '../../render/wildlife/sim';
import { spawnWildlife } from '../../render/wildlife/spawn';

interface Frame {
  t: number;
  x: number;
  y: number;
  z: number;
  f: [number, number, number];
  u: [number, number, number];
  pose: Float32Array;
  ground: number;
  water: number;
  mode: number;
  hidden: boolean;
  trunk: { dx: number; dz: number; r: number } | null;
  disc: number;
  variant: boolean;
}

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  const courseId = p.get('course') ?? 'cedar-hollow';
  const kindId = p.get('kind') ?? 'squirrel';
  // A stress hole too: stress, or stress-<theme>.
  const st = courseId === 'stress' ? 'forest' : courseId.startsWith('stress-') ? courseId.slice(7) : null;
  const course = st && (STRESS_THEMES as string[]).includes(st) ? stressCourse(st as ThemeId) : courseById(courseId);
  const world = buildHoleWorld(course, Number(p.get('hole') ?? 2));
  const sim = new WildlifeSim(world, { quality: 'ultra', seed: Number(p.get('seed') ?? 0) });
  spawnWildlife(sim);
  const list = sim.animals.filter((a) => a.kind.id === kindId);
  const a = list[Number(p.get('i') ?? 0)];
  if (!a) throw new Error(`No ${kindId} on ${courseId} ${world.number}. Kinds: ${[...new Set(sim.animals.map((x) => x.kind.id))].join(', ')}`);
  const s = await setupPropsScene(ctx, { theme: world.theme, time: (p.get('time') as never) ?? 'midday', ground: false });

  const wind = { heading: Number(p.get('windHeading') ?? 1.2), speed: Number(p.get('wind') ?? 5), gust: 0.3 };
  const script = p.get('script') ?? 'idle';
  const start = Number(p.get('start') ?? 2);
  const step = Number(p.get('step') ?? 0.15);
  const frames = Number(p.get('frames') ?? 12);
  const warm = Number(p.get('warm') ?? 0);
  const H = 1 / 60;
  for (let t = 0; t < warm; t += H) sim.update(H, wind);
  sim.time = 0;
  // The disc's straight line past the animal.
  const speed = Number(p.get('speed') ?? 22);
  const miss = Number(p.get('miss') ?? 2);
  const height = Number(p.get('height') ?? 1.5);
  const lead = Number(p.get('lead') ?? 30);
  const dirA = Number(p.get('dir') ?? 0.4);
  const pace = Number(p.get('pace') ?? 1);
  // When the disc sets off; by default so that it reaches the animal at `start`.
  const discAt = Number(p.get('discAt') ?? start - lead / (speed * pace));
  const out: Frame[] = [];
  let t = 0;
  let next = start;
  let discX = 0;
  let discZ = 0;
  let discY = 0;
  let discOn = false;
  let discStart = 0;
  let dx0 = 0;
  let dz0 = 0;
  let sx = 0;
  let sz = 0;
  const v = { x: 0, y: 0, z: 0 };
  // when=<mode>: run on until the animal enters that mode, then start recording (pre-roll seconds before it).
  const when = p.get('when');
  if (when !== null) {
    const pre = Number(p.get('pre') ?? 0.5);
    let found = -1;
    // A dry run to find the moment, then a replay from a fresh sim up to just before it.
    const probe = new WildlifeSim(world, { quality: 'ultra', seed: Number(p.get('seed') ?? 0) });
    spawnWildlife(probe);
    const pa = probe.animals[sim.animals.indexOf(a)];
    for (let tt = 0; tt < 300; tt += H) {
      probe.update(H, wind);
      if (pa.mode === Number(when)) {
        found = tt;
        break;
      }
    }
    if (found < 0) throw new Error(`mode ${when} never came within 300 s`);
    next = Math.max(0, found - pre);
    s.out.whenAt = found;
  }
  while (out.length < frames && t < Math.max(start, next) + 120) {
    if (script === 'disc' && !discOn && t >= discAt && discStart === 0) {
      discOn = true;
      discStart = t;
      dx0 = Math.cos(dirA);
      dz0 = Math.sin(dirA);
      sx = a.x - dx0 * lead - dz0 * miss;
      sz = a.z - dz0 * lead + dx0 * miss;
      discY = a.y + height;
      sim.setPace(pace);
    }
    if (discOn) {
      const tt = (t - discStart) * pace;
      discX = sx + dx0 * speed * tt;
      discZ = sz + dz0 * speed * tt;
      v.x = discX;
      v.y = discY;
      v.z = discZ;
      sim.setDisc(v);
      if (tt * speed > lead * 2.2) {
        sim.setDisc(null);
        sim.setPace(1);
        discOn = false;
      }
    }
    if (script === 'golfer' && Math.abs(t - start) < H / 2) {
      // gdist=<m>: the golfer stops that far off (default about 3.6 m).
      const gd = Number(p.get('gdist') ?? 3.6);
      sim.setGolfer({ x: a.x + gd * 0.83, y: a.y, z: a.z + gd * 0.55 });
    }
    sim.update(H, wind);
    t += H;
    if (t >= next) {
      next += step;
      let fx: number, fy: number, fz: number, ux: number, uy: number, uz: number;
      if (a.basis) {
        [fx, fy, fz, ux, uy, uz] = [a.fx, a.fy, a.fz, a.ux, a.uy, a.uz];
      } else {
        const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw), sp = Math.sin(a.pitch), cp = Math.cos(a.pitch), sr = Math.sin(a.roll), cr = Math.cos(a.roll);
        fx = sy * cp; fy = -sp; fz = cy * cp;
        ux = sy * sp * cr - cy * sr; uy = cp * cr; uz = cy * sp * cr + sy * sr;
      }
      const wl = world.waterLevelAt(a.x, a.z);
      out.push({
        t, x: a.x, y: a.y, z: a.z, f: [fx, fy, fz], u: [ux, uy, uz], pose: sim.poses.slice(a.o, a.o + POSE),
        ground: sim.habitat.groundY(a.x, a.z), water: wl, mode: a.mode, hidden: a.hidden,
        trunk: a.tree && a.basis ? { dx: a.tree.x - a.x, dz: a.tree.z - a.z, r: sim.habitat.trunkRadius(a.tree, a.y - a.tree.y) } : null,
        disc: discOn ? Math.hypot(discX - a.x, discY - a.y, discZ - a.z) : -1,
        variant: a.kind.wary !== undefined && a.role === 1,
      });
    }
  }

  const spec = a.kind.spec;
  const batch = createAnimalBatch(spec, out.length, 'wl-strip', p.get('far') === '1');
  s.ace.scene.add(batch.mesh);
  const R = reach(spec);
  const cols = Math.min(out.length, Number(p.get('cols') ?? 4));
  const rows = Math.ceil(out.length / cols);
  const gx = R * 2.3;
  // Tall animals (a deer with its head up, mid-bound) need taller rows than their reach.
  let rise = 0;
  for (const fr of out) rise = Math.max(rise, fr.y - Math.max(fr.ground, fr.water) - batch.rig.stand);
  const gy = Math.max(R * 1.7, (batch.rig.stand + batch.rig.radius * 0.7 + Math.min(rise, R * 2)) * 1.25);
  const base = 2 + R * 3;
  const view = p.get('view') ?? 'three';
  // Turn the whole strip so the first frame faces the chosen way; later turns show relative to it.
  const f0 = out[0].f;
  const yaw0 = Math.atan2(f0[0], f0[2]);
  const want = view === 'side' ? Math.PI / 2 : view === 'front' ? 0 : view === 'back' ? Math.PI : 0.9;
  const rot = want - yaw0;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const turn = (x: number, z: number): [number, number] => [x * cr + z * sr, -x * sr + z * cr];
  const groundMat = new MeshStandardMaterial({ color: world.theme === 'desert' ? '#a5643c' : world.theme === 'links' ? '#9a9a72' : '#4a5434', roughness: 0.95 });
  const waterMat = new MeshStandardMaterial({ color: '#2d5866', roughness: 0.15 });
  const barkMat = new MeshStandardMaterial({ color: '#5a4636', roughness: 0.95, transparent: true, opacity: 0.35, depthWrite: false });
  const discMat = new MeshStandardMaterial({ color: '#e8402a', roughness: 0.4 });
  out.forEach((fr, i) => {
    const cx = ((i % cols) - (cols - 1) / 2) * gx;
    const cy = base + (rows - 1 - Math.floor(i / cols)) * gy;
    const [fx, fz] = turn(fr.f[0], fr.f[2]);
    const [ux, uz] = turn(fr.u[0], fr.u[2]);
    if (!fr.hidden) batch.set(i, cx, cy, 0, fx, fr.f[1], fz, ux, fr.u[1], uz, 1, fr.pose, 0, 0, fr.variant);
    else batch.set(i, cx, -100, 0, 0, 0, 1, 0, 1, 0, 0.001, fr.pose, 0);
    // A patch of what it stands on, at the right height under it.
    const surf = fr.water > fr.ground ? fr.water : fr.ground;
    const below = fr.y - surf;
    if (below < R * 2.2) {
      const tile = new Mesh(new BoxGeometry(gx * 0.8, 0.004, R * 1.6), fr.water > fr.ground ? waterMat : groundMat);
      tile.position.set(cx, cy - below - 0.002, 0);
      tile.receiveShadow = true;
      s.ace.scene.add(tile);
    }
    if (fr.trunk) {
      const [tx, tz] = turn(fr.trunk.dx, fr.trunk.dz);
      const trunk = new Mesh(new CylinderGeometry(fr.trunk.r * 0.95, fr.trunk.r, R * 1.5, 20), barkMat);
      trunk.position.set(cx + tx, cy, tz);
      trunk.receiveShadow = true;
      s.ace.scene.add(trunk);
    }
    if (fr.disc >= 0 && fr.disc < R * 3) {
      const d = new Mesh(new CylinderGeometry(0.105, 0.105, 0.02, 24), discMat);
      d.position.set(cx, cy + 0.3, 0.3);
      s.ace.scene.add(d);
    }
    const label = `${fr.t.toFixed(2)}s${p.get('mode') === '1' ? ` m${fr.mode}` : ''} ${below > 0.4 ? `↑${below.toFixed(1)}m` : ''}${fr.disc >= 0 ? ` d${fr.disc.toFixed(1)}` : ''}${fr.hidden ? ' hid' : ''}`;
    s.label(label, cx, cy - gy * 0.45, 0);
  });
  batch.commit(out.length);
  const cam = s.camera;
  cam.fov = 30;
  const w = cols * gx;
  const h = rows * gy;
  const tanH = Math.tan((cam.fov * Math.PI) / 360);
  const d = (Math.max(w / (2 * tanH * cam.aspect), h / (2 * tanH)) * 1.08 + R) / Number(p.get('zoom') ?? 1);
  const ccy = base + ((rows - 1) * gy) / 2;
  if (view === 'top') {
    cam.position.set(0, ccy + d, 0.01);
  } else cam.position.set(0, ccy + d * 0.1, d);
  cam.lookAt(0, ccy, 0);
  cam.updateProjectionMatrix();
  s.out.frames = out.map((f) => ({ t: +f.t.toFixed(2), mode: f.mode, x: +f.x.toFixed(2), y: +f.y.toFixed(2), z: +f.z.toFixed(2), above: +(f.y - Math.max(f.ground, f.water)).toFixed(3), disc: +f.disc.toFixed(2) }));
  s.hud(`${kindId} on ${course.name} ${world.number}  script ${script}  every ${step}s from ${start}s`);
  await s.frames(4);
  ctx.ready();
};

export default scene;
