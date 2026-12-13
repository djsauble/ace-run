/**
 * Face close-ups. `?golfer=` (default bo). `&photo=test` swaps in a synthetic photo face with
 * centered landmarks; `&photo=offset` uses one with the face small, tilted, and off-center.
 * Left: portrait distance, three-quarter. Top right: profile. Bottom right: the same head at 5 m.
 * Bottom left: the source photo with its landmarks, and the face texture it became.
 */
import * as THREE from 'three';
import type { DebugScene, GolferDef } from '../../core/types';
import { golferById } from '../../data/golfers';
import { createCharacterView } from '../../render/character/character';
import { syntheticPhoto } from '../../render/character/face';
import { caption, createStudio } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas, { grid: false, background: '#BFC4C2' });
  const base = golferById(params.get('golfer') ?? 'bo');
  const photo = params.get('photo');
  let def: GolferDef = base;
  let source: HTMLCanvasElement | null = null;
  if (photo === 'test' || photo === 'offset') {
    const p = syntheticPhoto(photo === 'offset');
    source = p.canvas;
    def = { ...base, id: `${base.id}-photo`, custom: true, appearance: { ...base.appearance, face: p.face } };
  }
  const ch = createCharacterView(def);
  ch.setClipPose('idle', 0.4);
  // Debug: `&nohair=1` hides hair to show the painted scalp and hairline.
  if (params.get('nohair') && ch.build.hairMat) ch.build.hairMat.visible = false;
  studio.scene.add(ch.object);
  await ch.ready;
  ch.object.updateMatrixWorld(true);
  const head = ch.bonePosition('head', new THREE.Vector3()).add(new THREE.Vector3(0, 0.07, -0.02));

  const r = studio.renderer;
  const W = r.domElement.width, H = r.domElement.height;
  const cam = new THREE.PerspectiveCamera(22, 1, 0.02, 100);
  const view = (x: number, y: number, w: number, h: number, pos: THREE.Vector3, fov: number, look: THREE.Vector3) => {
    r.setViewport(x, y, w, h);
    r.setScissor(x, y, w, h);
    cam.fov = fov;
    cam.aspect = w / h;
    cam.position.copy(pos);
    cam.lookAt(look);
    cam.updateProjectionMatrix();
    r.render(studio.scene, cam);
  };
  studio.aimShadow(head, 1.2);
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#BFC4C2');
    r.clear();
    view(0, 0, W / 2, H, head.clone().add(new THREE.Vector3(-0.28, 0.03, -0.62)), 26, head);
    view(W / 2, H / 2, W / 2, H / 2, head.clone().add(new THREE.Vector3(-0.72, 0.02, -0.02)), 24, head);
    view(W / 2, 0, W / 2, H / 2, head.clone().add(new THREE.Vector3(-1.3, 0.2, -4.8)), 30, head.clone().add(new THREE.Vector3(0, -0.5, 0)));
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);

  if (source) {
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'absolute', left: '16px', bottom: '16px', display: 'flex', gap: '8px' });
    const show = (c: HTMLCanvasElement, h: number, marks?: [number, number][]) => {
      const cv = document.createElement('canvas');
      cv.height = h;
      cv.width = Math.round((c.width / c.height) * h);
      const g = cv.getContext('2d')!;
      g.drawImage(c, 0, 0, cv.width, cv.height);
      if (marks) {
        g.fillStyle = '#32CD32';
        for (const [u, v] of marks) {
          g.beginPath();
          g.arc(u * cv.width, v * cv.height, 3, 0, Math.PI * 2);
          g.fill();
        }
      }
      cv.style.border = '2px solid #343231';
      box.appendChild(cv);
    };
    const f = def.appearance.face!;
    show(source, 180, [f.leftEye, f.rightEye, f.mouth, f.chin]);
    const tex = (ch.build.bodyMat.material as THREE.MeshPhysicalMaterial & { userData: { faceCanvas?: HTMLCanvasElement } }).userData.faceCanvas;
    if (tex) show(tex, 180);
    root.appendChild(box);
  }
  caption(root, `${def.name}${photo ? `, photo: ${photo}` : ''}. Left: portrait. Top right: profile. Bottom right: 5 m.`);
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
