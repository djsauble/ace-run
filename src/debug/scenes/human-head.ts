/**
 * Head close-ups on the MakeHuman body. `?golfer=bo` shows one golfer front and three-quarter, large;
 * without it, every golfer in a grid (front over three-quarter). `&pose=bind|idle`.
 */
import * as THREE from 'three';
import type { DebugScene, GolferDef } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const one = params.get('golfer');
  const defs: GolferDef[] = one ? one.split(',').map(golferById) : GOLFERS;
  const views: HumanView[] = defs.map((def, i) => {
    const v = createHumanView(asset, def);
    if ((params.get('pose') ?? 'idle') === 'bind') v.setBindPose();
    else v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    studio.scene.add(v.object);
    return v;
  });
  const angles = [0, 35];
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cols = one ? angles.length * defs.length : defs.length;
  const rows = one ? 1 : angles.length;
  const cw = Math.floor(W / cols), ch = Math.floor(Hpx / rows);
  const cam = new THREE.PerspectiveCamera(one ? 14 : 16, cw / ch, 0.05, 50);
  const head = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    views.forEach((v, i) => {
      v.bonePosition('head', head);
      const e = v.build.marks;
      const eyeY = (e.eyeL.y + e.eyeR.y) / 2;
      const target = new THREE.Vector3(head.x, eyeY + v.object.position.y - 0.03, head.z);
      angles.forEach((deg, a) => {
        const col = one ? i * angles.length + a : i;
        const row = one ? 0 : a;
        const x = col * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const th = (deg * Math.PI) / 180;
        const dist = 1.25;
        cam.position.set(target.x + Math.sin(th) * dist, target.y + 0.03, target.z - Math.cos(th) * dist);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.2, target.y + 1.4, target.z - 2.0);
        studio.key.target.position.copy(target);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  humanCaption(root, `Heads: ${defs.map((d) => d.id).join(', ')}. Front and three-quarter. No hair meshes yet; the scalp is painted.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
