/**
 * Garments through a throw, on several golfers at once: one row per golfer, one column per frame.
 * `?golfers=bo,june,marcus,caleb` (default), `&style=backhand|forehand` (default each golfer's own),
 * `&shot=drive|putt|approach`, `&view=side|behind|front|three|top` (default behind), `&frames=`
 * as in human-sheet (default the backswing and forward swing's hardest frames), `&zoom=upper`
 * to frame the torso and arms. Each golfer is built as in the game: clothes, shoes, hair, and all.
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import type { DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const defs = (params.get('golfers') ?? 'bo,june,marcus,caleb').split(',').map(golferById);
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const view = params.get('view') ?? 'behind';
  const zoom = params.get('zoom') === 'upper';
  const views = defs.map((def, i) => {
    const v = createHumanView(asset, def);
    v.setHeldDisc(discById(shot === 'putt' ? def.putterId : 'tempest'));
    v.setPlacement({ x: i * 4, y: 0, z: 0 }, 0);
    studio.scene.add(v.object);
    return v;
  });
  const styleOf = (i: number) => (params.get('style') ?? defs[i].preferredStyle) as ThrowStyle;
  const rel = throwTiming(styleOf(0), shot).releaseT;
  const list = (params.get('frames') ?? (shot === 'putt' ? `a0,b0.5,b1,f0.3,f${rel},f1` : `a0,b0.5,b1,f0.2,f0.4,f${rel},f0.8,f1`)).split(',');
  const frames = list.map((s) => ({ phase: (s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward') as ThrowPhase, t: Number(s.slice(1) || '0'), label: s }));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / frames.length), chh = Math.floor(Hpx / defs.length);
  const cam = new THREE.PerspectiveCamera(zoom ? 15 : 24, cw / chh, 0.05, 100);
  const pel = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, col) => {
      views.forEach((v, row) => {
        v.setThrowPose(styleOf(row), shot, f.phase, f.t);
        v.object.updateMatrixWorld(true);
      });
      views.forEach((v, row) => {
        const H = defs[row].appearance.heightM;
        const side = defs[row].handedness === 'left' ? -1 : 1;
        v.bonePosition('pelvis', pel);
        const y = Hpx - (row + 1) * chh;
        r.setViewport(col * cw, y, cw, chh);
        r.setScissor(col * cw, y, cw, chh);
        for (const o of views) o.object.visible = o === v;
        const target = new THREE.Vector3(pel.x, H * (zoom ? 0.72 : 0.55), pel.z);
        const d = zoom ? 3.2 : 5.2;
        if (view === 'side') cam.position.set(target.x + side * d, target.y + 0.1, target.z - 0.4);
        else if (view === 'front') cam.position.set(target.x - 0.3 * side, target.y + 0.2, target.z - d);
        else if (view === 'three') cam.position.set(target.x + side * d * 0.7, target.y + 0.3, target.z + d * 0.7);
        else if (view === 'top') cam.position.set(target.x + 0.01, target.y + d, target.z + 0.4);
        else cam.position.set(target.x + 0.3 * side, target.y + 0.15, target.z + d);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(pel.x, H * 0.5, pel.z), 2.5);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const f of frames) {
    const d = document.createElement('div');
    d.textContent = f.label;
    Object.assign(d.style, { flex: '1', font: '13px Georgia, serif', color: '#343231', padding: '4px 6px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `Clothes through the ${params.get('style') ?? 'own'} ${shot}, ${view}: ${defs.map((d) => d.id).join(', ')} (rows).`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
