/**
 * The same golfer and pose in the current renderer (left of each pair) and on the MakeHuman body
 * (right). `?golfer=bo`. Top row: idle, front three-quarter and head. Bottom row: a throw frame
 * from the side and from behind, `&style=&shot=&frame=b1` (b = backswing, f = forward).
 */
import * as THREE from 'three';
import type { CharacterView, DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { createCharacterView } from '../../render/character/character';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const def = golferById(params.get('golfer') ?? 'bo');
  const style = (params.get('style') ?? def.preferredStyle) as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const frame = params.get('frame') ?? 'b1';
  const phase: ThrowPhase = frame[0] === 'a' ? 'address' : frame[0] === 'b' ? 'backswing' : 'forward';
  const ft = Number(frame.slice(1) || '0');

  const t0 = performance.now();
  const old = createCharacterView(def);
  const oldMs = performance.now() - t0;
  await old.ready;
  const t1 = performance.now();
  const neu = createHumanView(asset, def);
  const newMs = performance.now() - t1;
  const views: [string, CharacterView & { bonePosition(n: string, o: THREE.Vector3): THREE.Vector3 }][] = [['current', old], ['MakeHuman', neu]];
  for (const [, v] of views) {
    v.setHeldDisc(discById(shot === 'putt' ? def.putterId : 'tempest'));
    studio.scene.add(v.object);
  }
  const H = def.appearance.heightM;
  const W = r.domElement.width, Hpx = r.domElement.height;
  // Columns: [current, new] for view A, then [current, new] for view B.
  const cw = Math.floor(W / 4), ch = Math.floor(Hpx / 2);
  const cam = new THREE.PerspectiveCamera(24, cw / ch, 0.05, 100);
  const head = new THREE.Vector3(), pel = new THREE.Vector3();

  const shotAt = (col: number, row: number, v: (typeof views)[number][1], setup: () => void) => {
    const x = col * cw, y = Hpx - (row + 1) * ch;
    r.setViewport(x, y, cw, ch);
    r.setScissor(x, y, cw, ch);
    for (const [, o] of views) o.object.visible = o === v;
    setup();
    cam.updateProjectionMatrix();
    r.render(studio.scene, cam);
  };

  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    views.forEach(([, v], k) => {
      v.object.position.set(0, 0, 0);
      v.object.rotation.set(0, 0, 0);
      (v as { setClipPose?: (c: 'idle', t: number) => void }).setClipPose?.('idle', 0.4);
      v.object.updateMatrixWorld(true);
      v.bonePosition('head', head);
      // Full figure, front three-quarter.
      shotAt(k, 0, v, () => {
        cam.fov = 24;
        cam.position.set(-1.8, H * 0.62, -4.6);
        cam.lookAt(0, H * 0.5, 0);
      });
      // Head and shoulders.
      shotAt(2 + k, 0, v, () => {
        cam.fov = 18;
        cam.position.set(head.x - 0.5, head.y + 0.08, head.z - 1.3);
        cam.lookAt(head.x, head.y + 0.02, head.z);
      });
      v.setPlacement({ x: 0, y: 0, z: 0 }, 0);
      v.setThrowPose(style, shot, phase, ft);
      v.object.updateMatrixWorld(true);
      v.bonePosition('pelvis', pel);
      const side = def.handedness === 'left' ? -1 : 1;
      shotAt(k, 1, v, () => {
        cam.fov = 26;
        cam.position.set(pel.x + side * 5.4, H * 0.55, pel.z - 0.4);
        cam.lookAt(pel.x, H * 0.52, pel.z);
      });
      shotAt(2 + k, 1, v, () => {
        cam.fov = 26;
        cam.position.set(pel.x + 0.3 * side, H * 0.62, pel.z + 5.4);
        cam.lookAt(pel.x, H * 0.52, pel.z);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const t of ['current', 'MakeHuman', 'current', 'MakeHuman']) {
    const d = document.createElement('div');
    d.textContent = t;
    Object.assign(d.style, { flex: '1', font: '14px Georgia, serif', color: '#343231', padding: '4px 8px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `${def.name}. Top: idle. Bottom: ${style} ${shot} ${frame}, side and behind. Build: current ${Math.round(oldMs)} ms, MakeHuman ${newMs.toFixed(1)} ms.`, 'bl');
  await neu.ready;
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
