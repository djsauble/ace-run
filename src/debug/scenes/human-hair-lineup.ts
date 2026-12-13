/**
 * Every golfer's own hair, facial hair, and shoes on the MakeHuman body: one column per golfer, the
 * head from the front, three-quarter, and behind, then the feet from the side. `?golfers=a,b`
 * a subset; `&rows=front,three,side,back,top,feet`; `&pose=bind|idle`; `&hats=0` without headwear, to see
 * the hair the hats press; `&facial=0` without facial hair.
 */
import * as THREE from 'three';
import type { DebugScene, GolferAppearance, GolferDef } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { buildFacialHair } from '../../render/human/parts/facialHair';
import { buildHair } from '../../render/human/parts/hair';
import { buildShoes } from '../../render/human/parts/shoes';
import type { PartBuilder } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const ROWS: Record<string, { az: number; head: boolean; up: number }> = {
  front: { az: 0, head: true, up: 0.04 },
  three: { az: 40, head: true, up: 0.06 },
  back: { az: 180, head: true, up: 0.1 },
  side: { az: 90, head: true, up: 0.03 },
  top: { az: 10, head: true, up: 1.4 },
  feet: { az: 70, head: false, up: 0.25 },
};

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const ids = params.get('golfers')?.split(',');
  const hats = params.get('hats') !== '0';
  const defs: GolferDef[] = (ids ? ids.map(golferById) : GOLFERS).map((d) => {
    const a: GolferAppearance = { ...d.appearance };
    if (!hats) a.headwear = { style: 'none', color: '#000', accent: '#000' };
    if (params.get('facial') === '0') a.facialHair = { ...a.facialHair, style: 'none' };
    return { ...d, appearance: a };
  });
  const ms: number[] = [];
  // `&time=1`: time this part's builders on each golfer's context (run again, then thrown away).
  const partMs: Record<string, number[]> = { hair: [], facialHair: [], shoes: [] };
  const timer: PartBuilder = (ctx) => {
    for (const [name, b] of [['hair', buildHair], ['facialHair', buildFacialHair], ['shoes', buildShoes]] as const) {
      const t = performance.now();
      b(ctx).dispose();
      partMs[name].push(performance.now() - t);
    }
    return { dispose() {} };
  };
  const views: HumanView[] = defs.map((def, i) => {
    const t0 = performance.now();
    const v = createHumanView(asset, def, { debugParts: params.get('time') === '1' ? [timer] : [] });
    ms.push(performance.now() - t0);
    if ((params.get('pose') ?? 'idle') === 'bind') v.setBindPose();
    else v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    // `&hatshadow=0`: hats cast no shadow, to tell their shadow from the paint under it
    // (`&hatshadow=brim,crown` turns off only those pieces).
    const hs = params.get('hatshadow');
    if (hs) v.object.traverse((o) => { if (o.parent?.name.startsWith('headwear:') && (hs === '0' || hs.split(',').includes(o.name.split(':')[1]))) o.castShadow = false; });
    studio.scene.add(v.object);
    return v;
  });
  const rows = (params.get('rows') ?? 'front,three,back,feet').split(',').map((n) => ROWS[n]);
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / defs.length), ch = Math.floor(Hpx / rows.length);
  const cam = new THREE.PerspectiveCamera(16, cw / ch, 0.05, 50);
  const head = new THREE.Vector3(), foot = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    views.forEach((v, i) => {
      // Side and back views look along the row; show one golfer at a time.
      for (const o of views) o.object.visible = o === v;
      v.bonePosition('head', head);
      v.bonePosition('foot_R', foot);
      const e = v.build.marks;
      rows.forEach((row, j) => {
        const x = i * cw, y = Hpx - (j + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const target = row.head
          ? new THREE.Vector3(head.x, (e.eyeL.y + e.eyeR.y) / 2 - 0.03, head.z + 0.01)
          : new THREE.Vector3(foot.x - 0.08, 0.08, foot.z - 0.04);
        const dist = row.head ? 1.6 : 1.9;
        const th = (row.az * Math.PI) / 180;
        cam.position.set(target.x + Math.sin(th) * dist, target.y + row.up * dist, target.z - Math.cos(th) * dist);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.2, target.y + 1.8, target.z - 2.0);
        studio.key.target.position.copy(target);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const d of defs) {
    const el = document.createElement('div');
    const a = d.appearance;
    el.textContent = `${d.id}: ${a.hair.style}, ${a.facialHair.style}, ${a.shoes.style ?? 'runner'}`;
    Object.assign(el.style, { flex: '1', font: '12px Georgia, serif', color: '#343231', padding: '4px 4px' });
    labels.appendChild(el);
  }
  root.appendChild(labels);
  const tris = views.map((v) => v.triangles());
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  humanCaption(root, `Own hair, facial hair, shoes${hats ? '' : ' (hats off)'}. Triangles per golfer ${Math.min(...tris)}..${Math.max(...tris)}. View build mean ${mean.toFixed(1)} ms, max ${Math.max(...ms).toFixed(1)} ms (all parts).`, 'bl');
  (window as unknown as Record<string, unknown>).__lineup = defs.map((d, i) => ({
    id: d.id, ms: Math.round(ms[i] * 10) / 10, tris: tris[i],
    hair: partMs.hair[i], facialHair: partMs.facialHair[i], shoes: partMs.shoes[i],
  }));
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
