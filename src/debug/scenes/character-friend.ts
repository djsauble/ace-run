/**
 * One golfer checked against their photo. `?golfer=` (default marcus). Left: the menu photo
 * (GolferDef.portrait) over the rendered portrait. Then a three-quarter face close-up, and full-body
 * views from the front, the side, behind, and the aim camera's spot (behind, above, a little off line).
 * `&face=1` adds the face texture under the close-up. `&stats=1` reports the texture's mean color on
 * the cheeks, forehead, and chin against the skin tone, to check the tint. `&tex=1` shows only the
 * face texture, beside the face crop it came from. `&focus=low|chest|feet|back` points the close-up at
 * the hat from below, the collar, the shoes, or the back of the head instead of the face.
 */
import * as THREE from 'three';
import type { DebugScene } from '../../core/types';
import { golferById } from '../../data/golfers';
import { renderPortrait } from '../../render/character';
import { createCharacterView } from '../../render/character/character';
import { headToPx } from '../../render/character/face';
import { caption, createStudio, stubGameRenderer } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas, { background: '#C9CCC8' });
  const def = golferById(params.get('golfer') ?? 'marcus');
  const ch = createCharacterView(def);
  ch.setClipPose('idle', 0.4);
  studio.scene.add(ch.object);
  await ch.ready;
  ch.object.updateMatrixWorld(true);
  const head = ch.bonePosition('head', new THREE.Vector3()).add(new THREE.Vector3(0, 0.07, -0.02));
  const Hm = def.appearance.heightM;

  const r = studio.renderer;
  const W = r.domElement.width, H = r.domElement.height;
  const px = r.getPixelRatio();
  const cam = new THREE.PerspectiveCamera(22, 1, 0.02, 100);
  const view = (x: number, y: number, w: number, h: number, pos: THREE.Vector3, fov: number, look: THREE.Vector3) => {
    r.setViewport(x / px, y / px, w / px, h / px);
    r.setScissor(x / px, y / px, w / px, h / px);
    cam.fov = fov;
    cam.aspect = w / h;
    cam.position.copy(pos);
    cam.lookAt(look);
    cam.updateProjectionMatrix();
    r.render(studio.scene, cam);
  };
  const left = Math.round(W * 0.2);
  const faceW = Math.round(W * 0.26);
  const bodyW = Math.floor((W - left - faceW) / 4);
  const mid = new THREE.Vector3(0, Hm * 0.52, 0);
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    studio.aimShadow(head, 1.2);
    const focus = params.get('focus');
    if (focus === 'low') view(left, 0, faceW, H, head.clone().add(new THREE.Vector3(-0.3, -0.45, -0.75)), 30, head);
    else if (focus === 'back') view(left, 0, faceW, H, head.clone().add(new THREE.Vector3(0.35, 0.1, 0.85)), 26, head.clone().add(new THREE.Vector3(0, -0.06, 0)));
    else if (focus === 'chest') view(left, 0, faceW, H, head.clone().add(new THREE.Vector3(-0.3, -0.15, -0.95)), 26, head.clone().add(new THREE.Vector3(0, -0.28, 0)));
    else if (focus === 'feet') {
      studio.aimShadow(new THREE.Vector3(0, 0.1, 0), 1);
      view(left, 0, faceW, H, new THREE.Vector3(-0.55, 0.32, -0.75), 28, new THREE.Vector3(0, 0.08, -0.05));
    } else view(left, 0, faceW, H, head.clone().add(new THREE.Vector3(-0.34, 0.02, -0.82)), 24, head);
    studio.aimShadow(mid, 2.5);
    const x0 = left + faceW;
    view(x0, 0, bodyW, H, new THREE.Vector3(0, Hm * 0.55, -6.2), 24, mid);
    view(x0 + bodyW, 0, bodyW, H, new THREE.Vector3(-6.2, Hm * 0.55, 0), 24, mid);
    view(x0 + bodyW * 2, 0, bodyW, H, new THREE.Vector3(0, Hm * 0.55, 6.2), 24, mid);
    // Where the aim camera sits: about 5 m behind and 2 m up, a little to the side.
    view(x0 + bodyW * 3, 0, bodyW, H, new THREE.Vector3(1.2, 2.1, 5.0), 24, new THREE.Vector3(0, Hm * 0.62, 0));
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);

  const box = document.createElement('div');
  Object.assign(box.style, {
    position: 'absolute', left: '0', top: '0', bottom: '0', width: `${left / px}px`, background: '#FAF9F6',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px',
  });
  const imgH = Math.floor((H / px - 40) / 2);
  if (def.portrait) {
    const photo = document.createElement('img');
    photo.src = def.portrait;
    Object.assign(photo.style, { height: `${imgH}px`, border: '2px solid #343231' });
    box.appendChild(photo);
    await photo.decode().catch(() => undefined);
  }
  const url = await renderPortrait(stubGameRenderer(studio), def, 512);
  const shot = document.createElement('img');
  shot.src = url;
  Object.assign(shot.style, { height: `${Math.min(imgH, left / px - 20)}px`, border: '2px solid #343231' });
  box.appendChild(shot);
  await shot.decode().catch(() => undefined);
  root.appendChild(box);

  if (params.get('face')) {
    const tex = (ch.build.bodyMat.material.userData as { faceCanvas?: HTMLCanvasElement }).faceCanvas;
    if (tex) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 220;
      cv.getContext('2d')!.drawImage(tex, 0, 0, 220, 220);
      Object.assign(cv.style, { position: 'absolute', left: `${left / px + 8}px`, bottom: '8px', border: '2px solid #343231' });
      root.appendChild(cv);
    }
  }
  if (params.get('tex') && def.appearance.face) {
    const tex = (ch.build.bodyMat.material.userData as { faceCanvas?: HTMLCanvasElement }).faceCanvas;
    const wrap = document.createElement('div');
    Object.assign(wrap.style, { position: 'absolute', inset: '0', background: '#343231', display: 'flex', gap: '12px', padding: '12px' });
    const crop = document.createElement('img');
    crop.src = def.appearance.face.url;
    Object.assign(crop.style, { height: `${H / px - 24}px` });
    wrap.appendChild(crop);
    if (tex) {
      tex.style.height = `${H / px - 24}px`;
      wrap.appendChild(tex);
    }
    root.appendChild(wrap);
    await crop.decode().catch(() => undefined);
  }
  let note = '';
  if (params.get('stats')) {
    const tex = (ch.build.bodyMat.material.userData as { faceCanvas?: HTMLCanvasElement }).faceCanvas;
    if (tex) {
      const g = tex.getContext('2d', { willReadFrequently: true })!;
      const patch = (name: string, x: number, y: number) => {
        const [cx, cy] = headToPx(x, y, tex.width);
        const d = g.getImageData(Math.round(cx) - 8, Math.round(cy) - 8, 16, 16).data;
        let r = 0, gg = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
        return `${name} #${hex(r)}${hex(gg)}${hex(b)}`;
      };
      note = `\nskin ${def.appearance.skinTone}: ` + [patch('cheekR', 0.042, -0.035), patch('cheekL', -0.042, -0.035), patch('forehead', 0, 0.035), patch('nose', 0, -0.03), patch('chin', 0, -0.1), patch('jaw', -0.045, -0.08)].join(', ');
    }
  }
  caption(root, `${def.name}. Photo, portrait, face, front, side, back, aim camera.${note}`, 'bl');
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
