/**
 * A pose sheet on the MakeHuman body: eight frames through the backswing and forward swing, from
 * the side (top row) and from behind (bottom row). `?golfer=&style=&shot=`, like character-sheet.
 * Green dot: the throw model's release point. `&frames=` overrides the list, e.g. `b0,b1,f0.3,f0.62`.
 * `&zoom=arm` frames the throwing shoulder and arm closely; `&orbit=b1` shows one frame from eight
 * directions around it. Deformation checks: `&bare=1` (skin only), `&bones=upperarm_R,clavicle_R`
 * (weight heat map, up to four), `&lbs=0..1` (linear mix at the shoulder), `&shoulder=solver`
 * (skin the shoulder with the solver's swing bones from the bind instead of the two-stage rest
 * skinning; `&shoulder=humerus` the earlier rigid-humerus skinning).
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import type { DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, releasePoint } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const def = golferById(params.get('golfer') ?? 'bo');
  const style = (params.get('style') ?? def.preferredStyle) as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const rel = throwTiming(style, shot).releaseT;
  const ch = createHumanView(asset, def, { bare: params.get('bare') === '1', showBones: params.get('bones')?.split(','), lbsMix: params.has('lbs') ? Number(params.get('lbs')) : undefined, shoulderSkin: params.get('shoulder') === 'solver' ? 'solver' : params.get('shoulder') === 'humerus' ? 'humerus' : 'rest' });
  ch.setHeldDisc(discById(params.get('disc') ?? (shot === 'putt' ? def.putterId : 'tempest')));
  studio.scene.add(ch.object);
  const lie = { x: 0, y: 0, z: 0 };
  ch.setPlacement(lie, 0);

  const rp = releasePoint(def, style, shot, lie, 0, { x: 0, y: 0, z: 0 });
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
  dot.position.set(rp.x, rp.y, rp.z);
  studio.scene.add(dot);
  const lieMark = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.08, 24), new THREE.MeshBasicMaterial({ color: '#32CD32' }));
  lieMark.rotation.x = -Math.PI / 2;
  lieMark.position.set(0, 0.004, 0);
  studio.scene.add(lieMark);

  const list = params.get('orbit') ? Array(8).fill(params.get('orbit')!) : (params.get('frames') ?? `b0,b0.35,b0.7,b1,f0.25,f0.45,f${rel},f1`).split(',');
  const frames: { phase: ThrowPhase; t: number; label: string }[] = list.map((s) => ({
    phase: s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward',
    t: Number(s.slice(1) || '0'),
    label: s,
  }));
  const zoom = params.get('zoom') === 'arm';
  // `&orbit=b1` shows that one frame from eight directions around the throwing shoulder.
  const orbit = params.get('orbit');
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cols = frames.length;
  const cw = Math.floor(W / cols), chh = Math.floor(Hpx / 2);
  const cam = new THREE.PerspectiveCamera(orbit ? 14 : zoom ? 9 : 26, cw / chh, 0.05, 100);
  const sideSign = def.handedness === 'left' ? -1 : 1;
  const H = def.appearance.heightM;
  const pel = new THREE.Vector3(), sho = new THREE.Vector3(), elb = new THREE.Vector3();
  const side = def.handedness === 'left' ? 'L' : 'R';

  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, i) => {
      ch.setThrowPose(style, shot, f.phase, f.t);
      ch.object.updateMatrixWorld(true);
      ch.bonePosition('pelvis', pel);
      ch.bonePosition(`upperarm_${side}`, sho);
      ch.bonePosition(`forearm_${side}`, elb);
      for (let row = 0; row < 2; row++) {
        const x = i * cw, y = row === 0 ? chh : 0;
        r.setViewport(x, y, cw, chh);
        r.setScissor(x, y, cw, chh);
        const target = zoom ? sho.clone().lerp(elb, 0.3).setX(pel.x * 0.5 + sho.x * 0.5) : new THREE.Vector3(pel.x, H * 0.52, pel.z);
        const d = zoom ? 6.5 : 5.6;
        if (orbit) {
          // One frame seen from all around the throwing shoulder: columns step 45 degrees, rows high and level.
          const az = (i * Math.PI) / 4;
          target.copy(sho);
          cam.position.set(target.x + Math.sin(az) * 3.2, target.y + (row === 0 ? 0.9 : 0.1), target.z - Math.cos(az) * 3.2);
        } else if (row === 0) cam.position.set(target.x + sideSign * d, zoom ? target.y + 0.4 : H * 0.55, target.z - 0.4);
        else cam.position.set(target.x + 0.3 * sideSign, zoom ? target.y + 0.5 : H * 0.62, target.z + d);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(pel.x, H * 0.5, pel.z), 2.5);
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
  humanCaption(root, `${def.name} (MakeHuman body): ${style} ${shot}. Top: side. Bottom: behind. Release at f${rel}.`, 'bl');
  r.setAnimationLoop(() => draw());
  await ch.ready;
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
