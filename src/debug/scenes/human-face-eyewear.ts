/**
 * Every eyewear and frame style fitted to one MakeHuman head: columns are styles, rows are views
 * (front, three-quarter, the golfer's right side, from above). `?golfer=` (default priya) picks the
 * head; `&hat=1` keeps the golfer's own headwear on; `&color=` (hex without #) sets the frame color.
 */
import * as THREE from 'three';
import type { DebugScene, Eyewear, FrameStyle } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const STYLES: [Exclude<Eyewear, 'none'>, FrameStyle][] = [
  ['glasses', 'full'], ['glasses', 'thin'], ['glasses', 'halfRim'], ['sunglasses', 'full'], ['sunglasses', 'thin'],
];
const VIEWS: Record<string, [number, number, number]> = {
  front: [0, 0.02, -1],
  threeQuarter: [0.75, 0.08, -0.75],
  side: [1, 0.02, 0],
  top: [0.25, 1, -0.45],
};

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const base = golferById(params.get('golfer') ?? 'priya');
  const views = (params.get('views') ?? 'front,threeQuarter,side,top').split(',');
  const color = params.get('color') ? `#${params.get('color')}` : '#1E1E20';
  const list: HumanView[] = STYLES.map(([style, frame], i) => {
    const def = {
      ...base,
      appearance: {
        ...base.appearance,
        headwear: params.get('hat') === '1' ? base.appearance.headwear : { style: 'none' as const, color: '#000', accent: '#000' },
        eyewear: { style, frame, color },
      },
    };
    const v = createHumanView(asset, def);
    v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    studio.scene.add(v.object);
    return v;
  });
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / list.length), ch = Math.floor(Hpx / views.length);
  const cam = new THREE.PerspectiveCamera(13, cw / ch, 0.05, 2.5);
  const head = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    list.forEach((v, i) => {
      v.bonePosition('head', head);
      const e = v.build.marks;
      const target = new THREE.Vector3(head.x, (e.eyeL.y + e.eyeR.y) / 2 - 0.005, (e.eyeL.z + e.eyeR.z) / 2 + 0.05);
      views.forEach((name, row) => {
        const x = i * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const dir = new THREE.Vector3(...VIEWS[name]).normalize();
        cam.position.copy(target).addScaledVector(dir, 1.1);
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
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const [s, f] of STYLES) {
    const d = document.createElement('div');
    d.textContent = `${s}, ${f}`;
    Object.assign(d.style, { flex: '1', font: '14px Georgia, serif', color: '#343231', padding: '4px 8px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `${base.name}: every frame. Rows: ${views.join(', ')}.`, 'bl');
  await Promise.all(list.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
