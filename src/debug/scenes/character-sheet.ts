/**
 * A pose sheet: eight frames through the backswing and forward swing, from the side (top row) and
 * from behind (bottom row). `?golfer=&style=&shot=`. Green dot: the throw model's release point.
 * `&frames=` overrides the frame list, e.g. `b0,b0.5,b1,f0.3,f0.62`.
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import type { DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { createCharacterView, modelReleasePoint } from '../../render/character/character';
import { caption, createStudio } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas);
  const r = studio.renderer;
  const def = golferById(params.get('golfer') ?? 'bo');
  const style = (params.get('style') ?? def.preferredStyle) as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const rel = throwTiming(style, shot).releaseT;
  const ch = createCharacterView(def);
  ch.setHeldDisc(discById(params.get('disc') ?? (shot === 'putt' ? def.putterId : 'tempest')));
  studio.scene.add(ch.object);
  const lie = { x: 0, y: 0, z: 0 };
  ch.setPlacement(lie, 0);
  await ch.ready;

  const rp = modelReleasePoint(def, style, shot, lie, 0, { x: 0, y: 0, z: 0 });
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
  dot.position.set(rp.x, rp.y, rp.z);
  studio.scene.add(dot);
  const lieMark = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.08, 24), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
  lieMark.rotation.x = -Math.PI / 2;
  lieMark.position.set(0, 0.004, 0);
  studio.scene.add(lieMark);

  const list = (params.get('frames') ?? `b0,b0.35,b0.7,b1,f0.25,f0.45,f${rel},f1`).split(',');
  const frames: { phase: ThrowPhase; t: number; label: string }[] = list.map((s) => ({
    phase: s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward',
    t: Number(s.slice(1) || '0'),
    label: s,
  }));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cols = frames.length;
  const cw = Math.floor(W / cols), chh = Math.floor(Hpx / 2);
  const cam = new THREE.PerspectiveCamera(26, cw / chh, 0.05, 100);
  const sideSign = def.handedness === 'left' ? -1 : 1;
  const H = def.appearance.heightM;
  const pel = new THREE.Vector3();

  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, i) => {
      ch.setThrowPose(style, shot, f.phase, f.t);
      ch.object.updateMatrixWorld(true);
      ch.bonePosition('pelvis', pel);
      for (let row = 0; row < 2; row++) {
        const x = i * cw, y = row === 0 ? chh : 0;
        r.setViewport(x, y, cw, chh);
        r.setScissor(x, y, cw, chh);
        const target = new THREE.Vector3(pel.x, H * 0.52, pel.z);
        if (row === 0) cam.position.set(target.x + sideSign * 5.6, H * 0.55, target.z - 0.4);
        else cam.position.set(target.x + 0.3 * sideSign, H * 0.62, target.z + 5.6);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(target, 2.5);
        r.render(studio.scene, cam);
      }
    });
    r.setScissorTest(false);
  };
  draw();
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const f of frames) {
    const d = document.createElement('div');
    d.textContent = f.label;
    Object.assign(d.style, { flex: '1', font: '13px Georgia, serif', color: '#343231', padding: '4px 6px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  caption(root, `${def.name}: ${style} ${shot}. Top: side. Bottom: behind. Release at f${rel}.`, 'bl');
  // One frame is enough; keep the canvas drawn for the screenshot.
  r.setAnimationLoop(() => draw());
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
