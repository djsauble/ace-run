/**
 * One golfer in one pose. `?golfer=&style=&shot=&phase=&t=` scrubs a throw; `&clip=` shows a clip
 * instead. `&cam=` front, back, side, left, top, hand, head, or three (three-quarter, default).
 * `&disc=` puts a disc in the hand (default tempest; `none` to empty). `&bind=1` shows the raw rig.
 */
import * as THREE from 'three';
import type { CharacterClip, DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { throwTiming } from '../../core/constants';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { createCharacterView, modelReleasePoint } from '../../render/character/character';
import { caption, createStudio, runLoop } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas);
  const def = golferById(params.get('golfer') ?? 'bo');
  const ch = createCharacterView(def);
  studio.scene.add(ch.object);
  const discId = params.get('disc') ?? 'tempest';
  if (discId !== 'none') ch.setHeldDisc(discById(discId));
  const clip = params.get('clip') as CharacterClip | null;
  const style = (params.get('style') ?? def.preferredStyle) as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const phase = (params.get('phase') ?? 'address') as ThrowPhase;
  const t = Number(params.get('t') ?? '0');
  const lie = { x: 0, y: 0, z: 0 };
  if (clip) ch.setClipPose(clip, t);
  else {
    ch.setPlacement(lie, 0);
    ch.setThrowPose(style, shot, phase, t);
  }
  await ch.ready;

  // Release marker and lie cross.
  if (!clip) {
    const rp = modelReleasePoint(def, style, shot, lie, 0, { x: 0, y: 0, z: 0 });
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
    m.position.set(rp.x, rp.y, rp.z);
    studio.scene.add(m);
    const cross = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.004, 0.02), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
    cross.position.set(0, 0.003, 0);
    studio.scene.add(cross, cross.clone().rotateY(Math.PI / 2));
  }

  const head = ch.bonePosition('head', new THREE.Vector3());
  const hand = ch.bonePosition(def.handedness === 'left' ? 'hand_L' : 'hand_R', new THREE.Vector3());
  const pel = ch.bonePosition('pelvis', new THREE.Vector3());
  const cam = studio.camera;
  const view = params.get('cam') ?? 'three';
  const H = def.appearance.heightM;
  const center = new THREE.Vector3(pel.x, H * 0.5, pel.z);
  switch (view) {
    case 'front': cam.position.set(center.x, H * 0.55, center.z - 5.2); cam.lookAt(center); break;
    case 'back': cam.position.set(center.x, H * 0.62, center.z + 5.2); cam.lookAt(center); break;
    case 'side': cam.position.set(center.x + 5.2, H * 0.55, center.z); cam.lookAt(center); break;
    case 'left': cam.position.set(center.x - 5.2, H * 0.55, center.z); cam.lookAt(center); break;
    case 'top': cam.position.set(center.x, 6, center.z + 0.01); cam.lookAt(center.x, 0, center.z); break;
    case 'hand': {
      const off = new THREE.Vector3(Number(params.get('hx') ?? '0.35'), Number(params.get('hy') ?? '0.25'), Number(params.get('hz') ?? '-0.45'));
      cam.position.copy(hand).add(off);
      cam.lookAt(hand.clone().add(new THREE.Vector3(0, -0.02, -0.03)));
      cam.fov = 30;
      break;
    }
    case 'bone': {
      const b = ch.bonePosition(params.get('bone') ?? 'upperarm_R', new THREE.Vector3());
      cam.position.copy(b).add(new THREE.Vector3(Number(params.get('ox') ?? '0.3'), Number(params.get('oy') ?? '0.2'), Number(params.get('oz') ?? '0.8')));
      cam.lookAt(b);
      cam.fov = Number(params.get('fov') ?? '40');
      break;
    }
    case 'head': cam.position.set(head.x - 0.35, head.y + 0.12, head.z - 0.95); cam.lookAt(head.x, head.y + 0.03, head.z); cam.fov = 24; break;
    default: cam.position.set(center.x - 3.6, H * 0.62, center.z - 3.8); cam.lookAt(center);
  }
  cam.updateProjectionMatrix();
  studio.aimShadow(center, 3);
  const rel = throwTiming(style, shot).releaseT;
  caption(root, clip ? `${def.name}: ${clip} at ${t}s` : `${def.name}: ${style} ${shot}, ${phase} ${t} (release ${rel})`);
  runLoop(studio, ready);
};

export default scene;
