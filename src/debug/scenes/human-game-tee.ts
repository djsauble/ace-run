/**
 * Golfers in the game's own world: the real hole view, sky, sun, cascaded shadows, fog, and post
 * chain, through createGameRenderer and createCharacter (MakeHuman bodies; add &bodies=first for
 * the first renderer's).
 *
 *   /?scene=human-game-tee&course=cedar-hollow&golfers=bo,kofi&view=front&pose=b1
 *   /?scene=human-game-tee&golfers=bo,bo,bo&poses=b1,f0.62,f1&axis=z&gap=1.7&cam=-5,1.2,0&look=0,1,0
 *
 * Where: course, hole, tee=pro|am, time, quality, nopost=ao,bloom. at=basket stands them 2 m to
 * the basket's right instead of on the tee.
 * Who: golfers (ids, repeats allowed; default all twelve). layout=row puts them side by side, gap
 * meters apart along axis=x (across) or z (down the hole); layout=tee places the first at the tee
 * lie with setPlacement, as the director does.
 * Pose: pose, or poses= one per golfer: address | b<t> (backswing) | f<t> (forward) |
 * clip:<name>@<seconds> | idle. style, shot: the throw (default the golfer's, drive). disc=1 puts
 * the putter in the hand socket, as the director does.
 * Camera: view=front | back | side | close | feet | wide, or cam=x,y,z and look=x,y,z in the golfer
 * frame (x right, y up, z toward the hole; meters). fov. hud=0 hides the caption.
 * Results in window.__HG: build figures, frame info, the hand's distance from the throw model's
 * release point (mm), and with measure=1 the draw calls and triangles each golfer adds to a frame.
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import { headingToDir } from '../../core/math';
import { defaultSettings } from '../../core/storage';
import type { CharacterClip, CharacterView, DebugScene, GolferDef, ShotType, ThrowPhase, ThrowStyle, TimeOfDayId } from '../../core/types';
import { buildHoleWorld } from '../../course';
import { courseById } from '../../courses';
import { createDiscView } from '../../render/props';
import { GOLFERS, golferById } from '../../data';
import { discById } from '../../data/discs';
import { buildHoleView, createCharacter, createGameRenderer } from '../../render';
import { asAceRenderer } from '../../render/renderer';
import { modelReleasePoint, whenCharacterReady } from '../../render/character';
import { gameHumanStats } from '../../render/human/game';

declare global {
  interface Window {
    __HG?: Record<string, unknown>;
  }
}

type Posable = CharacterView & { setClipPose?(c: CharacterClip, t: number): void; bonePosition?(n: string, o: THREE.Vector3): THREE.Vector3 };

const scene: DebugScene = async ({ canvas, root, params: p, ready }) => {
  const course = courseById(p.get('course') ?? 'cedar-hollow');
  const world = buildHoleWorld(course, Number(p.get('hole') ?? 1));
  const settings = { ...defaultSettings(), ...(p.get('quality') ? { graphics: p.get('quality') as never } : {}) };
  const gr = await createGameRenderer(canvas, settings);
  gr.setQuality(settings.graphics, settings.resolutionScale);
  gr.resize();
  if (p.get('nopost')) asAceRenderer(gr).setPostDisabled(p.get('nopost')!.split(',') as ('ao' | 'bloom')[]);
  const time = (p.get('time') as TimeOfDayId | null) ?? course.defaultTime;
  const [hole] = await Promise.all([buildHoleView(gr, world), gr.setEnvironment(world.theme, time)]);
  gr.scene.add(hole.object);

  const ids = (p.get('golfers') ?? GOLFERS.map((g) => g.id).join(',')).split(',').filter(Boolean);
  const defs: GolferDef[] = ids.map((id) => golferById(id));
  const teeAt = world.tees[(p.get('tee') as 'pro' | 'am') ?? 'pro'];
  // at=basket stands the golfers beside the basket instead, for scale against it.
  const tee = p.get('at') === 'basket'
    ? { ...teeAt, x: world.basket.x + 2 * Math.cos(teeAt.heading), y: world.heightAt(world.basket.x + 2 * Math.cos(teeAt.heading), world.basket.z + 2 * Math.sin(teeAt.heading)), z: world.basket.z + 2 * Math.sin(teeAt.heading) }
    : teeAt;
  const heading = tee.heading;
  const fwd = headingToDir(heading);
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  // Golfer frame -> world: x right, z toward the hole.
  const toWorld = (o: THREE.Vector3, x: number, y: number, z: number) =>
    new THREE.Vector3(o.x + right.x * x + fwd.x * z, o.y + y, o.z + right.z * x + fwd.z * z);

  const layout = p.get('layout') ?? (defs.length > 1 ? 'row' : 'tee');
  const views: Posable[] = [];
  const out: Record<string, unknown> = { golfers: {} as Record<string, unknown> };
  const gap = Number(p.get('gap') ?? 1.1);
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    const t0 = performance.now();
    const v = createCharacter(def) as Posable;
    const ms = performance.now() - t0;
    gr.scene.add(v.object);
    await whenCharacterReady(v);
    views.push(v);
    (out.golfers as Record<string, unknown>)[def.id] = { createMs: Math.round(ms), kind: 'triangles' in v ? 'human' : 'first' };
  }

  const style = (p.get('style') as ThrowStyle | null);
  const shot = (p.get('shot') as ShotType | null) ?? 'drive';
  const poses = (p.get('poses') ?? p.get('pose') ?? 'address').split(',');
  const axis = p.get('axis') === 'z' ? 'z' : 'x';
  const releaseErr: Record<string, number> = {};
  const pose1 = (v: Posable, def: GolferDef, i: number) => {
    const st = style ?? def.preferredStyle;
    const pose = poses[Math.min(i, poses.length - 1)];
    if (pose.startsWith('clip:')) {
      const [name, at] = pose.slice(5).split('@');
      if (v.setClipPose) v.setClipPose(name as CharacterClip, Number(at ?? 0.5));
      else v.play(name as CharacterClip, false);
      return;
    }
    if (pose === 'idle') {
      v.setClipPose?.('idle', 0.4);
      return;
    }
    const phase: ThrowPhase = pose[0] === 'b' ? 'backswing' : pose[0] === 'f' ? 'forward' : 'address';
    v.setThrowPose(st, shot, phase, Number(pose.slice(1) || 0));
  };

  const disc = p.get('disc') === '1';
  const discs = disc ? defs.map((d) => createDiscView(discById(d.putterId))) : [];
  for (const d of discs) gr.scene.add(d.object);
  const handP = { x: 0, y: 0, z: 0 }, handQ = { x: 0, y: 0, z: 0, w: 1 };
  const place = () => {
    views.forEach((v, i) => {
      const def = defs[i];
      const st = style ?? def.preferredStyle;
      if (layout === 'tee') {
        v.setThrowPose(st, shot, 'address', 0);
        v.setPlacement(tee, heading);
      } else {
        const x = (i - (defs.length - 1) / 2) * gap;
        const at = axis === 'z' ? toWorld(new THREE.Vector3(tee.x, tee.y, tee.z), 0, 0, x) : toWorld(new THREE.Vector3(tee.x, tee.y, tee.z), x, 0, 0);
        at.y = world.heightAt(at.x, at.z);
        v.setThrowPose(st, shot, 'address', 0);
        v.setPlacement(at, heading);
      }
      pose1(v, def, i);
      v.object.updateMatrixWorld(true);
      if (discs[i]) {
        v.handSocket(handP, handQ);
        discs[i].setPose(handP, handQ);
        discs[i].setVisible(true);
      }
    });
  };
  place();

  // Release check: pose at release and compare the hand socket with the throw model's point.
  views.forEach((v, i) => {
    const def = defs[i];
    const st = style ?? def.preferredStyle;
    const off = (i - (defs.length - 1) / 2) * gap;
    const lie = layout === 'tee' ? tee : axis === 'z' ? toWorld(new THREE.Vector3(tee.x, tee.y, tee.z), 0, 0, off) : toWorld(new THREE.Vector3(tee.x, tee.y, tee.z), off, 0, 0);
    if (layout !== 'tee') lie.y = world.heightAt(lie.x, lie.z);
    const want = modelReleasePoint(def, st, shot, lie, heading, { x: 0, y: 0, z: 0 });
    v.setThrowPose(st, shot, 'forward', releaseTOf(st, shot));
    v.handSocket(handP, handQ);
    releaseErr[def.id] = Math.round(Math.hypot(handP.x - want.x, handP.y - want.y, handP.z - want.z) * 1000);
    releaseErr[`${def.id}.dy`] = Math.round((handP.y - want.y) * 1000);
  });
  out.releaseErrMm = releaseErr;
  place();

  // Camera.
  const cam = gr.camera;
  cam.fov = Number(p.get('fov') ?? 40);
  const center = toWorld(new THREE.Vector3(tee.x, tee.y, tee.z), 0, 0, 0);
  const first = views[0];
  const head = new THREE.Vector3();
  first.bonePosition?.('head', head) ?? head.set(center.x, center.y + 1.6, center.z);
  const span = Math.max(1, defs.length * gap);
  const H = defs[0].appearance.heightM;
  const view = p.get('view') ?? 'front';
  const golferAt = layout === 'tee' ? first.object.position.clone() : center;
  const camAt = (x: number, y: number, z: number, lx: number, ly: number, lz: number) => {
    cam.position.copy(toWorld(golferAt, x, y, z));
    cam.lookAt(toWorld(golferAt, lx, ly, lz));
  };
  if (p.get('cam')) {
    const [x, y, z] = p.get('cam')!.split(',').map(Number);
    const [lx, ly, lz] = (p.get('look') ?? '0,1,0').split(',').map(Number);
    camAt(x, y, z, lx, ly, lz);
  } else if (view === 'back') camAt(0.3, H * 0.62, -2.2 - span * 0.9, 0, H * 0.5, 0);
  else if (view === 'side') camAt(-2.4 - span * 0.6, H * 0.55, 0.2, 0, H * 0.5, 0);
  else if (view === 'close') {
    cam.position.copy(head).add(toWorld(new THREE.Vector3(), -0.25, 0.04, 0.9));
    cam.lookAt(head.x, head.y + 0.02, head.z);
  } else if (view === 'feet') camAt(0.4, 0.25, 1.4 + span * 0.3, 0, 0.1, 0);
  else if (view === 'wide') camAt(-3, 2.2, 9 + span, 0, 1, -2);
  else camAt(0.15, H * 0.58, 2.6 + span * 0.95, 0, H * 0.5, 0);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);

  const wind = { speed: 0, heading: 0, gust: 0 } as never;
  let last = performance.now();
  const loop = () => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    hole.update(dt, cam, wind);
    gr.render(dt);
    requestAnimationFrame(loop);
  };
  loop();
  await new Promise((r) => setTimeout(r, 600));
  out.info = gr.info();
  out.stats = gameHumanStats().slice(-defs.length);
  if (p.get('measure') === '1') {
    // Draw calls and triangles each golfer adds to a frame (main pass plus shadow cascades).
    const frame = () => {
      gr.render(0);
      return gr.info();
    };
    for (const v of views) v.object.visible = false;
    const base = frame();
    const per: Record<string, { drawCalls: number; triangles: number }> = {};
    views.forEach((v, i) => {
      v.object.visible = true;
      const f = frame();
      per[defs[i].id] = { drawCalls: f.drawCalls - base.drawCalls, triangles: f.triangles - base.triangles };
      v.object.visible = false;
    });
    for (const v of views) v.object.visible = true;
    out.perGolfer = per;
    out.meshes = Object.fromEntries(views.map((v, i) => {
      const list: string[] = [];
      v.object.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const g = m.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        const tris = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
        list.push(`${m.name || m.parent?.name || '?'}${m.castShadow ? '*' : ''} ${Math.round(tris)}t r${g.boundingSphere!.radius.toFixed(2)}`);
      });
      return [defs[i].id, list];
    }));
  }
  window.__HG = out;
  // For profiling tools that drive the golfers frame by frame (allocation, timing).
  (window as unknown as { __HGviews: unknown }).__HGviews = { views, gr };
  (window as unknown as { __HGmask: (on: boolean, skinMin?: number) => void }).__HGmask = faceMask(views, () => (gr as { exposure?: () => number }).exposure?.() ?? 1);
  if (p.get('hud') !== '0') {
    const el = document.createElement('div');
    el.textContent = `${course.name} ${world.number} ${time} · ${poses.join(' ')} ${style ?? ''} ${shot} · ${defs.map((d) => d.id).join(', ')}`;
    Object.assign(el.style, { position: 'absolute', left: '12px', bottom: '12px', padding: '4px 10px', background: '#343231', color: '#FAF9F6', font: '13px Georgia, serif', borderLeft: '4px solid #32CD32' });
    root.appendChild(el);
  }
  ready();
};

/**
 * window.__HGmask(true) paints the visible skin of each face (forehead to chin, in front of the
 * ears, where the skin is bare) a flat cyan, so a tool can diff it against the frame before and
 * measure the face alone. The camera, the pose, and everything else stay as they were.
 */
function faceMask(views: Posable[], exposure: () => number): (on: boolean, skinMin?: number) => void {
  const swaps: { mesh: THREE.Mesh; normal: THREE.Material; mask: THREE.Material }[] = [];
  const gain = { value: new THREE.Vector3() };
  const skinMin = { value: 0.6 };
  for (const v of views) {
    v.object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      if (!mesh.isMesh || Array.isArray(mat) || !mat.customProgramCacheKey?.().startsWith('human-body')) return;
      const mask = mat.clone();
      mask.onBeforeCompile = (shader, r) => {
        mat.onBeforeCompile(shader, r);
        shader.uniforms.uFaceMask = gain;
        shader.uniforms.uFaceMaskSkin = skinMin;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uFaceMask;\nuniform float uFaceMaskSkin;')
          .replace('#include <dithering_fragment>', `#include <dithering_fragment>
{
  vec3 q = (vRest - uHuEye) / uHuHeadK;
  // No depth limit: the nose tip stands more than 4 cm off the eye line and a limit there dropped it.
  float face = step(abs(q.x), 0.06) * step(-0.1, q.y) * step(q.y, 0.05);
  if (face * step(uFaceMaskSkin, gSkin) > 0.5) gl_FragColor.rgb = uFaceMask;
}`);
      };
      mask.customProgramCacheKey = () => `${mat.customProgramCacheKey()}-facemask`;
      swaps.push({ mesh, normal: mat, mask });
    });
  }
  return (on, min = 0.6) => {
    skinMin.value = min;
    gain.value.set(0, 0.5, 1).multiplyScalar(1 / Math.max(1e-4, exposure()));
    for (const s of swaps) s.mesh.material = on ? s.mask : s.normal;
  };
}

function releaseTOf(style: ThrowStyle, shot: ShotType): number {
  return throwTiming(style, shot).releaseT;
}

export default scene;
