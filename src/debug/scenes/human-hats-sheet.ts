/**
 * Every headwear style fitted to MakeHuman heads: columns are styles, rows are views (front, the
 * golfer's right side, back, above) for each head in turn. `?golfer=` (default marcus; a list such as
 * `marcus,mara,dane` stacks heads) picks the heads; each head's own hair style sets the hair
 * allowance under the band, `&hair=` overrides it for all. `&styles=cap,beanie` limits the
 * columns; `&color=&accent=&under=` (hex without #) recolor every hat; `&cover=1` paints red dots
 * where the hair part would trim hair (HeadwearCover.sdf < 0) on a shell around the scalp.
 * `&pose=idle|bind`. `&views=front,threeq,side,back,top,low` picks rows.
 */
import * as THREE from 'three';
import type { DebugScene, HairStyle, Headwear } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { headShape } from '../../render/human/parts/face-measure';
import { headwearCover } from '../../render/human/parts/headwear-fit';
import type { PartBuilder } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const ALL: Exclude<Headwear, 'none'>[] = ['cap', 'capBackward', 'flatCap', 'beanie', 'visor', 'bucket', 'sunHat', 'fedora', 'headband'];
const VIEWS: Record<string, [number, number, number]> = {
  front: [0, 0.02, -1],
  side: [1, 0.02, 0],
  threeq: [0.75, 0.06, -0.7],
  back: [0, 0.05, 1],
  top: [0.0, 1, -0.35],
  low: [-0.35, -0.55, -0.8],
};

/** Red dots on a shell around the head where the cover says hair must go. */
const coverProbe: PartBuilder = (ctx) => {
  const cover = headwearCover(ctx);
  const h = headShape(ctx);
  const pts: number[] = [];
  if (cover) {
    const d = new THREE.Vector3();
    for (let i = 0; i < 6000; i++) {
      // Fibonacci sphere directions.
      const y = 1 - (2 * (i + 0.5)) / 6000;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.399963;
      d.set(Math.cos(a) * r, y, Math.sin(a) * r);
      const R = h.skullRadius(d) + 0.009;
      const p = h.center.clone().addScaledVector(d, R);
      if (cover.sdf(p.x, p.y, p.z) < 0) pts.push(p.x, p.y, p.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const m = new THREE.PointsMaterial({ color: '#E0201C', size: 0.0035, depthTest: true });
  const o = new THREE.Points(g, m);
  return { rigid: [{ bone: 'head', object: o }], dispose() { g.dispose(); m.dispose(); } };
};

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  // Several heads stack their rows: `&golfer=marcus,mara,dane` gives every hat on three heads.
  const heads = (params.get('golfer') ?? 'marcus').split(',').map(golferById);
  const base = heads[0];
  const styles = (params.get('styles')?.split(',') as Exclude<Headwear, 'none'>[] | undefined) ?? ALL;
  const views = (params.get('views') ?? 'front,side,back,top').split(',');
  const hex = (k: string, d: string) => (params.get(k) ? `#${params.get(k)}` : d);
  const hairOf = (d: typeof base) => (params.get('hair') as HairStyle | null) ?? d.appearance.hair.style;
  const showCover = params.get('cover') === '1';
  const grid: HumanView[][] = heads.map((who, hi) => styles.map((style, i) => {
    const def = {
      ...who,
      appearance: {
        ...who.appearance,
        hair: { ...who.appearance.hair, style: hairOf(who) },
        headwear: { style, color: hex('color', '#34506A'), accent: hex('accent', '#C9A23A'), under: hex('under', '#7C8C78') },
        eyewear: { style: 'none' as const, color: '#000000' },
      },
    };
    const v = createHumanView(asset, def, showCover ? { debugParts: [coverProbe] } : {});
    if (params.get('pose') === 'bind') v.setBindPose();
    else v.setClipPose('idle', 0);
    v.object.position.set(i * 3, 0, hi * 4);
    studio.scene.add(v.object);
    return v;
  }));
  const list = grid.flat();
  const W = r.domElement.width, Hpx = r.domElement.height;
  const rows = views.length * heads.length;
  const cw = Math.floor(W / styles.length), ch = Math.floor(Hpx / rows);
  const cam = new THREE.PerspectiveCamera(19, cw / ch, 0.05, 2.5);
  const head = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    grid.forEach((row, hi) => row.forEach((v, i) => {
      v.bonePosition('head', head);
      const e = v.build.marks;
      const target = new THREE.Vector3(head.x, (e.eyeL.y + e.eyeR.y) / 2 + 0.035, head.z + 0.03);
      views.forEach((name, vr) => {
        const x = i * cw, y = Hpx - (hi * views.length + vr + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const dir = new THREE.Vector3(...VIEWS[name]).normalize();
        cam.position.copy(target).addScaledVector(dir, 1.15);
        cam.up.set(0, 1, 0);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.2, target.y + 1.6, target.z - 1.6);
        studio.key.target.position.copy(target);
        r.render(studio.scene, cam);
      });
    }));
    r.setScissorTest(false);
  };
  // Dozens of golfers and a hundred viewports: draw once when everything is loaded, not every frame.
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const s of styles) {
    const d = document.createElement('div');
    d.textContent = s;
    Object.assign(d.style, { flex: '1', font: '14px Georgia, serif', color: '#343231', padding: '4px 8px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `${heads.map((d) => `${d.name} (${hairOf(d)} hair)`).join(', ')}: every hat. Rows per head: ${views.join(', ')}.`, 'bl');
  await Promise.all(list.map((v) => v.ready));
  draw();
  requestAnimationFrame(() => {
    draw();
    requestAnimationFrame(ready);
  });
};

export default scene;
