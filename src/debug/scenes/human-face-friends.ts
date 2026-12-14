/**
 * A golfer added from a photo, checked against it: the source portrait crop
 * (public/golfers/<id>/portrait.jpg), then the MakeHuman head with its fitted shape and photo face from
 * the front, three-quarter, and side, then the first renderer's head for comparison. The bottom row
 * shows both at about five meters, full length, as the aim camera would. `?golfer=` (default marcus).
 * `&bare=1` takes hats and glasses off both, to judge the face alone; `&nophoto=1` shows the fitted
 * shape without the photo; `&nofit=1` shows the photo on the unfitted head. The face is computed
 * from the photo here; `&bake=1` uses the baked fit and texture (npm run faces), as the game does.
 * With &zoom, &fov=4 and &look=0,-0.1 crop close (the mouth, say). &ruler=1 draws face-UV
 * centimeters (facialHair-masks.ts): every half centimeter, whole ones darker, d = 6 red; &ruler=fine
 * draws d every millimeter instead (whole centimeters red, then .2 yellow, .4 green, .6 cyan, .8
 * magenta); &ruler=across draws |a| the same way. &hair=buzz swaps the hair style.
 * &fh=beard,0.55[,rrggbb] swaps the facial hair.
 */
import * as THREE from 'three';
import type { DebugScene, FaceTextureDef, GolferDef } from '../../core/types';
import { golferById } from '../../data/golfers';
import { createCharacterView } from '../../render/character/character';
import { loadHumanAsset } from '../../render/human/asset';
import { preloadFaceBakes } from '../../render/human/face-bake';
import { faceReport } from '../../render/human/parts/face';
import { FACE_UV } from '../../render/human/parts/facialHair-masks';
import { headShape } from '../../render/human/parts/face-measure';
import { projectPoint } from '../../render/human/parts/face-shape';
import type { PartBuilder, PartContext } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  let base = golferById(params.get('golfer') ?? 'marcus');
  // &face=<JSON FaceTextureDef> tries other landmarks or another crop before they go into friends.ts.
  const faceOverride = params.get('face');
  if (faceOverride && base.appearance.face) {
    base = { ...base, appearance: { ...base.appearance, face: { ...base.appearance.face, ...(JSON.parse(faceOverride) as Partial<FaceTextureDef>) } } };
  }
  let def: GolferDef = base;
  if (params.get('bare') === '1') {
    def = { ...def, appearance: { ...def.appearance, headwear: { style: 'none', color: '#000', accent: '#000' }, eyewear: { style: 'none', color: '#000' } } };
  }
  if (params.get('hair')) def = { ...def, appearance: { ...def.appearance, hair: { ...def.appearance.hair, style: params.get('hair') as GolferDef['appearance']['hair']['style'] } } };
  // &fh=style,length[,rrggbb] swaps the facial hair (a painted face's beard beside a photo's, say).
  const fhParam = params.get('fh')?.split(',');
  if (fhParam) {
    const [style, len, col] = fhParam;
    def = { ...def, appearance: { ...def.appearance, facialHair: { style: style as GolferDef['appearance']['facialHair']['style'], length: Number(len), color: col ? `#${col}` : def.appearance.facialHair.color } } };
  }
  const humanDef: GolferDef = params.get('nophoto') === '1' ? { ...def, appearance: { ...def.appearance, face: undefined } } : def;
  if (params.get('bake') === '1') await preloadFaceBakes([humanDef]);
  let ctxSeen: PartContext | null = null;
  const grab: PartBuilder = (ctx) => {
    ctxSeen = ctx;
    return { dispose() {} };
  };
  const rulerPart: PartBuilder = () => ({
    layers: [{
      stage: 'stubble',
      name: 'debugRuler',
      pars: `uniform vec2 debugRulerO; uniform float debugRulerS, debugRulerFine;`,
      main: /* glsl */ `
  if (debugRulerFine > 0.5) {
    float fd = (debugRulerFine > 1.5 ? abs(p.uv.y - debugRulerO.y) : p.uv.x - debugRulerO.x) / debugRulerS * 10.0;
    float gd = abs(fract(fd + 0.5) - 0.5) / fwidth(fd);
    float k = floor(fd + 0.5);
    float km = mod(k, 10.0);
    vec3 cf = km == 0.0 ? vec3(1, 0, 0) : km == 2.0 ? vec3(1, 0.85, 0) : km == 4.0 ? vec3(0, 0.8, 0) : km == 6.0 ? vec3(0, 0.8, 1) : km == 8.0 ? vec3(1, 0, 1) : vec3(0.1, 0.1, 0.5);
    s.color = mix(s.color, cf, (1.0 - min(gd, 1.0)) * 0.8);
    return;
  }
  vec2 f = (p.uv - debugRulerO) / debugRulerS * 2.0;
  vec2 g = abs(fract(f + 0.5) - 0.5) / fwidth(f);
  float line = 1.0 - min(min(g.x, g.y), 1.0);
  float whole = mod(floor(f.x + 0.5), 2.0) == 0.0 && g.x < g.y || mod(floor(f.y + 0.5), 2.0) == 0.0 && g.y <= g.x ? 1.0 : 0.45;
  vec3 c = floor(f.x + 0.5) == 12.0 && g.x < g.y ? vec3(1, 0, 0) : vec3(0.05, 0.2, 0.9);
  s.color = mix(s.color, c, line * whole * 0.9);`,
      uniforms: { debugRulerO: { value: new THREE.Vector2(FACE_UV.eyeU, FACE_UV.eyeV) }, debugRulerS: { value: FACE_UV.cm }, debugRulerFine: { value: params.get('ruler') === 'fine' ? 1 : params.get('ruler') === 'across' ? 2 : 0 } },
    }],
    dispose() {},
  });
  const human = createHumanView(asset, humanDef, { debugParts: params.get('ruler') ? [grab, rulerPart] : [grab] });
  human.setClipPose('idle', 0.4);
  studio.scene.add(human.object);
  (window as unknown as { __FF: unknown }).__FF = { human };
  const old = createCharacterView(def);
  old.setClipPose('idle', 0.4);
  old.object.position.x = 3;
  studio.scene.add(old.object);
  await Promise.all([human.ready, old.ready]);
  // &hide=hair:hair/short02,facialHair hides those meshes (by name), to tell meshes from paint.
  const hide = new Set((params.get('hide') ?? '').split(',').filter(Boolean));
  if (hide.size) human.object.traverse((o) => { if (hide.has(o.name)) o.visible = false; });

  const W = r.domElement.width, Hpx = r.domElement.height;
  const px = r.getPixelRatio();
  const photoW = Math.round(W * 0.2);
  const cellW = Math.floor((W - photoW) / 4);
  const topH = Math.round(Hpx * 0.62);
  const cam = new THREE.PerspectiveCamera(20, 1, 0.02, 100);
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
  const headOf = (o: { bonePosition(n: string, out: THREE.Vector3): THREE.Vector3 }) => o.bonePosition('head', new THREE.Vector3()).add(new THREE.Vector3(0, 0.06, -0.02));
  const Hm = def.appearance.heightM;
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    const hh = headOf(human), ho = headOf(old);
    studio.aimShadow(hh, 1.2);
    const lightAt = (t: THREE.Vector3) => {
      studio.key.position.set(t.x - 1.2, t.y + 1.4, t.z - 2.0);
      studio.key.target.position.copy(t);
    };
    lightAt(hh);
    const y0 = Hpx - topH;
    const D = 1.45;
    view(photoW, y0, cellW, topH, hh.clone().add(new THREE.Vector3(0, 0.02, -D)), 17, hh);
    view(photoW + cellW, y0, cellW, topH, hh.clone().add(new THREE.Vector3(-0.72, 0.04, -0.85).normalize().multiplyScalar(D)), 17, hh);
    view(photoW + cellW * 2, y0, cellW, topH, hh.clone().add(new THREE.Vector3(-D, 0.02, 0.02)), 17, hh);
    lightAt(ho);
    view(photoW + cellW * 3, y0, cellW, topH, ho.clone().add(new THREE.Vector3(-0.72, 0.04, -0.85).normalize().multiplyScalar(D)), 17, ho);
    // Five meters, full length: the new golfer and the old one.
    const bw = Math.floor((W - photoW) / 2);
    const mid = (o: THREE.Object3D) => new THREE.Vector3(o.position.x, Hm * 0.55, 0);
    lightAt(mid(human.object));
    view(photoW, 0, bw, y0, mid(human.object).add(new THREE.Vector3(-1.4, 0.5, -4.8)), 26, mid(human.object));
    lightAt(mid(old.object));
    view(photoW + bw, 0, bw, y0, mid(old.object).add(new THREE.Vector3(-1.4, 0.5, -4.8)), 26, mid(old.object));
    r.setScissorTest(false);
  };
  const zoom = params.get('zoom');
  if (zoom) {
    // One large view of the new head: front, three (quarter), side, or low (from below the brim).
    const dirs: Record<string, THREE.Vector3> = {
      front: new THREE.Vector3(0, 0.02, -1), three: new THREE.Vector3(-0.72, 0.04, -0.85), side: new THREE.Vector3(-1, 0.02, 0.02),
      left: new THREE.Vector3(0.72, 0.04, -0.85), low: new THREE.Vector3(-0.2, -0.45, -1),
    };
    r.setAnimationLoop(() => {
      r.setScissorTest(false);
      r.setViewport(0, 0, W / px, Hpx / px);
      const hh = headOf(human);
      studio.key.position.set(hh.x - 1.2, hh.y + 1.4, hh.z - 2.0);
      studio.key.target.position.copy(hh);
      studio.aimShadow(hh, 1.2);
      // &look=x,y shifts the view's center (meters; y up from the eyes), &fov narrows it for close crops.
      const [lx, ly] = (params.get('look') ?? '0,0').split(',').map(Number);
      hh.x += lx || 0;
      hh.y += ly || 0;
      cam.fov = Number(params.get('fov') ?? 12);
      cam.aspect = W / Hpx;
      cam.position.copy(hh).add(dirs[zoom].clone().normalize().multiplyScalar(1.4));
      cam.lookAt(hh);
      cam.updateProjectionMatrix();
      r.render(studio.scene, cam);
    });
  } else r.setAnimationLoop(draw);

  const rep0 = ctxSeen ? faceReport(ctxSeen) : undefined;
  if ((params.get('tex') === '1' || params.get('tex') === 'alpha') && rep0?.canvas) {
    let c = rep0.canvas;
    // &tex=alpha: the photo's coverage alone, white where it shows and black where the skin does.
    if (params.get('tex') === 'alpha') {
      const a = document.createElement('canvas');
      a.width = c.width;
      a.height = c.height;
      const g = a.getContext('2d')!;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i + 1] = d.data[i + 2] = d.data[i + 3], d.data[i + 3] = 255;
      g.putImageData(d, 0, 0);
      c = a;
    }
    Object.assign(c.style, { position: 'absolute', right: '0', top: '0', height: '100%', background: '#888' });
    root.appendChild(c);
  }
  const face = base.appearance.face;
  if (params.get('overlay') === '1' && ctxSeen && rep0?.fit && face) {
    // The photo with the posed head drawn over it: model outline points, photo landmarks (red),
    // model landmarks (lime), so the pose and shape fit can be judged by eye.
    const ctx = ctxSeen as PartContext;
    const img = await new Promise<HTMLImageElement>((res) => {
      const im = new Image();
      im.onload = () => res(im);
      im.src = face.url;
    });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const h = headShape(ctx);
    const pose = rep0.fit.pose;
    const P = (x: number, y: number, z: number) => {
      const q = projectPoint(pose, h.eye, x, y, z);
      return [q[0] * c.width, q[1] * c.height];
    };
    const pos = ctx.body.pos;
    g.fillStyle = 'rgba(80,160,255,0.55)';
    for (const v of h.headVerts) {
      if (pos[v * 3 + 2] > h.ear.front.z + 0.004 || h.isEar[v]) continue;
      const [x, y] = P(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      g.fillRect(x - 0.5, y - 0.5, 1, 1);
    }
    const dot = (x: number, y: number, col: string, r = 4) => {
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.stroke();
    };
    for (const p of [face.leftEye, face.rightEye, face.mouth, face.chin]) dot(p[0] * c.width, p[1] * c.height, '#E0201C', 5);
    for (const p of face.contour ?? []) dot(p[0] * c.width, p[1] * c.height, '#E0201C', 3);
    for (const e of [h.eyeL, h.eyeR]) dot(...(P(e.x, e.y, e.z) as [number, number]), '#32CD32', 5);
    dot(...(P(h.mouth.x, h.mouth.y, h.mouth.z) as [number, number]), '#32CD32', 5);
    dot(...(P(h.menton.x, h.menton.y, h.menton.z) as [number, number]), '#32CD32', 5);
    dot(...(P(h.noseTip.x, h.noseTip.y, h.noseTip.z) as [number, number]), '#32CD32', 3);
    Object.assign(c.style, { position: 'absolute', right: '0', top: '0', height: '100%' });
    root.appendChild(c);
  }
  if (base.portrait && !zoom) {
    const img = document.createElement('img');
    img.src = base.portrait;
    Object.assign(img.style, { position: 'absolute', left: '0', top: '0', width: `${photoW / px}px`, height: `${topH / px}px`, objectFit: 'cover', objectPosition: '50% 25%' });
    root.appendChild(img);
    await new Promise((res) => { img.onload = res; img.onerror = res; });
  }
  if (face && !zoom) {
    const img = document.createElement('img');
    img.src = face.url;
    Object.assign(img.style, { position: 'absolute', left: '0', bottom: '0', width: `${photoW / px}px`, height: `${photoW / px}px`, objectFit: 'cover' });
    root.appendChild(img);
    await new Promise((res) => { img.onload = res; img.onerror = res; });
  }
  const labels = ['new: front', 'new: three-quarter', 'new: side', 'first renderer'];
  if (!zoom) labels.forEach((t, i) => {
    const d = document.createElement('div');
    d.textContent = t;
    Object.assign(d.style, { position: 'absolute', top: '4px', left: `${(photoW + cellW * i) / px + 8}px`, font: '14px Georgia, serif', color: '#343231' });
    root.appendChild(d);
  });
  const rep = ctxSeen ? faceReport(ctxSeen) : undefined;
  const f = rep?.fit;
  const stats = f
    ? ` Fit: error ${f.errorBefore.toFixed(3)} -> ${f.errorAfter.toFixed(3)} of the eye spacing; turn ${(f.pose.yaw * 57.3).toFixed(0)} deg, nod ${(f.pose.pitch * 57.3).toFixed(0)} deg; warp ${(f.warpMax * 1000).toFixed(1)} mm; photo covers ${(rep!.coverage * 100).toFixed(0)}% of the face, grain ${rep!.grain.toFixed(2)}; mouth open ${rep!.mouthOpen === undefined ? 'unknown' : rep!.mouthOpen.toFixed(2)}, lips ${rep!.lipScale.toFixed(2)}; ${rep!.baked ? 'baked' : 'computed'} in ${rep!.ms.toFixed(0)} ms.`
    : '';
  (window as unknown as { __faceMouth: unknown }).__faceMouth = rep?.mouthOpen ?? null;
  (window as unknown as { __faceFit: unknown }).__faceFit = f ? { ...f, weights: Object.fromEntries(Object.entries(f.weights).filter(([, v]) => v > 0.01)) } : null;
  humanCaption(root, `${base.name}. Bottom: five meters, new and first renderer.${stats}`, 'bl');
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
