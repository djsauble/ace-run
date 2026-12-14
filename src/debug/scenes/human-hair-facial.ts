/**
 * Facial hair on MakeHuman heads: every FacialHair style across, short over long (rows), front and
 * three-quarter (`&views=`). `?golfer=tomas` (default) any golfer as the head; `&color=dark|blond|
 * red|gray|#hex`; `&styles=beard,goatee`; `&lengths=0.1,0.9` the rows' facialHair.length;
 * `&hair=short` the scalp hair; `&ruler=1` paints a face-UV ruler (1 cm steps) for tuning masks;
 * `&dist=` camera distance, `&ty=` meters to lower the camera's aim; `&bare=1` no clothes (debug);
 * `&hide=facialHair` hides meshes by name (the beard shells, to see the paint alone).
 */
import * as THREE from 'three';
import type { DebugScene, FacialHair, GolferDef } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { FACE_UV } from '../../render/human/parts/facialHair-masks';
import type { PartBuilder } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const STYLES: FacialHair[] = ['none', 'stubble', 'mustache', 'goatee', 'chinStrap', 'beard', 'longBeard'];
const COLORS: Record<string, string> = { dark: '#2A1C14', blond: '#B8904A', red: '#8A3B1E', gray: '#9C9A96', black: '#100C0A' };
const VIEWS: Record<string, number> = { front: 0, three: 35, side: 80, low: -1 };

/** A debug skin layer: face-UV grid lines every centimeter, axes in color. */
const ruler: PartBuilder = () => ({
  layers: [{
    stage: 'stubble',
    name: 'debugRuler',
    pars: `uniform vec2 debugRulerO; uniform float debugRulerS;`,
    main: /* glsl */ `
  vec2 f = (p.uv - debugRulerO) / debugRulerS;
  // f.x: down the face (cm below the eyes), f.y: across (cm toward the golfer's left).
  vec2 g = abs(fract(f + 0.5) - 0.5) / fwidth(f);
  float line = 1.0 - min(min(g.x, g.y), 1.0);
  float dx = floor(f.x + 0.5), dy = floor(f.y + 0.5);
  vec3 c = vec3(0.1);
  if (g.x < g.y) c = dx == 0.0 ? vec3(1, 0, 0) : dx == 10.0 ? vec3(1, 0, 1) : mod(dx, 5.0) == 0.0 ? vec3(1, 1, 0) : vec3(0.1);
  else c = dy == 0.0 ? vec3(0, 0.6, 1) : mod(dy, 5.0) == 0.0 ? vec3(0, 1, 0.3) : vec3(0.1);
  s.color = mix(s.color, c, line * 0.85);`,
    uniforms: { debugRulerO: { value: new THREE.Vector2(FACE_UV.eyeU, FACE_UV.eyeV) }, debugRulerS: { value: FACE_UV.cm } },
  }],
  dispose() {},
});

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const base = golferById(params.get('golfer') ?? 'tomas');
  const colorKey = params.get('color') ?? 'dark';
  const color = COLORS[colorKey] ?? colorKey;
  const styles = (params.get('styles')?.split(',') as FacialHair[] | undefined) ?? STYLES;
  const lengths = (params.get('lengths') ?? '0.15,0.85').split(',').map(Number);
  const angles = (params.get('views') ?? 'front,three').split(',').map((n) => VIEWS[n] ?? Number(n));
  const debugParts = params.get('ruler') === '1' ? [ruler] : [];
  const cells: { def: GolferDef; label: string }[] = [];
  for (const L of lengths) {
    for (const s of styles) {
      cells.push({
        label: `${s} ${L}`,
        def: {
          ...base,
          appearance: {
            ...base.appearance,
            hair: { style: (params.get('hair') ?? 'short') as GolferDef['appearance']['hair']['style'], color },
            facialHair: { style: s, color, length: L },
            eyebrowColor: color,
            headwear: { style: 'none', color: '#000', accent: '#000' },
            eyewear: { style: 'none', color: '#000' },
            face: undefined,
          },
        },
      });
    }
  }
  const views: HumanView[] = cells.map((c, i) => {
    const v = createHumanView(asset, c.def, { debugParts, bare: params.get('bare') === '1' });
    v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    studio.scene.add(v.object);
    return v;
  });
  // &hide=facialHair hides meshes by name once built, to tell the shells from the painted growth.
  const hide = new Set((params.get('hide') ?? '').split(',').filter(Boolean));
  if (hide.size) await Promise.all(views.map((v) => v.ready)).then(() => views.forEach((v) => v.object.traverse((o) => { if (hide.has(o.name)) o.visible = false; })));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const rows = lengths.length * angles.length;
  const cw = Math.floor(W / styles.length), ch = Math.floor(Hpx / rows);
  const dist = Number(params.get('dist') ?? '1.1');
  const cam = new THREE.PerspectiveCamera(16, cw / ch, 0.05, 50);
  const head = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    views.forEach((v, i) => {
      const col = i % styles.length, li = Math.floor(i / styles.length);
      v.bonePosition('head', head);
      const e = v.build.marks;
      const target = new THREE.Vector3(head.x, (e.eyeL.y + e.eyeR.y) / 2 - 0.05 - Number(params.get('ty') ?? '0'), head.z - 0.02);
      angles.forEach((deg, a) => {
        const row = li * angles.length + a;
        const x = col * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        if (deg === -1) {
          // From below the chin: the beard's underside and its edge on the neck.
          cam.position.set(target.x + 0.25, target.y - 0.55, target.z - 0.9);
        } else {
          const th = (deg * Math.PI) / 180;
          cam.position.set(target.x + Math.sin(th) * dist, target.y + 0.04, target.z - Math.cos(th) * dist);
        }
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.2, target.y + 1.6, target.z - 2.0);
        studio.key.target.position.copy(target);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const s of styles) {
    const d = document.createElement('div');
    d.textContent = s;
    Object.assign(d.style, { flex: '1', font: '14px Georgia, serif', color: '#343231', padding: '4px 8px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `Facial hair on ${base.id}, ${colorKey}. Rows: length ${lengths.join(', ')}; ${params.get('views') ?? 'front,three'}.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
