/**
 * Shoes on MakeHuman feet: every ShoeStyle across, from the side, from above, and front three-quarter
 * (`&views=side,top,three,back,low`). `?golfer=bo` any golfer as the wearer; `&styles=runner,boot`;
 * `&colors=` a palette name (`demo`, default, or `golfer` for the golfer's own); `&bottom=shorts|pants`;
 * `&keys=shoes/shoes02,...` raw fitted meshes in a flat color instead; `&pose=bind|idle`;
 * `&bare=1` no clothes (debug).
 */
import * as THREE from 'three';
import type { DebugScene, GolferDef, ShoeStyle } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { fitProxy } from '../../render/human/parts/fit';
import { createHideMask, hideBodyVertices } from '../../render/human/parts/hide';
import { createSkinnedMesh, skinnedGeometry } from '../../render/human/parts/skinned';
import type { PartBuilder } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const STYLES: ShoeStyle[] = ['runner', 'trail', 'canvas', 'boot'];
/** A shoe palette per style for the demo: upper, accent, sole. */
const DEMO: Record<ShoeStyle, GolferDef['appearance']['shoes']> = {
  runner: { style: 'runner', color: '#2F5DA8', accent: '#F2F2EE', sole: '#D8413A' },
  trail: { style: 'trail', color: '#5A6150', accent: '#E07A2E', sole: '#2B2A28' },
  canvas: { style: 'canvas', color: '#B3202A', accent: '#1C1C1E', sole: '#F2EFE6' },
  boot: { style: 'boot', color: '#6B4A2E', accent: '#3E2A18', sole: '#2A2420' },
};
const VIEWS: Record<string, [number, number]> = { side: [90, 0.1], top: [20, 1.4], three: [35, 0.35], back: [180, 0.3], low: [60, 0.02], front: [0, 0.25] };

function rawShoe(key: string): PartBuilder {
  return (ctx) => {
    const p = ctx.asset.fitted.get(key);
    if (!p) return { dispose() {} };
    const geo = skinnedGeometry(ctx, fitProxy(ctx, p));
    const mat = new THREE.MeshStandardMaterial({ color: '#B8B4AC', roughness: 0.7 });
    const mesh = createSkinnedMesh(ctx, geo, mat, { name: key });
    const hide = p.deleteVerts ? hideBodyVertices(ctx, createHideMask(ctx), p.deleteVerts) : undefined;
    return { objects: [mesh], hide, dispose() { geo.dispose(); mat.dispose(); } };
  };
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const base = golferById(params.get('golfer') ?? 'bo');
  const keys = params.get('keys')?.split(',');
  const styles = (params.get('styles')?.split(',') as ShoeStyle[] | undefined) ?? STYLES;
  const palette = params.get('colors') ?? 'demo';
  const bottom = params.get('bottom') as GolferDef['appearance']['bottom']['style'] | null;
  const cols = keys
    ? keys.map((k) => ({ label: k, def: dress(base, { ...base.appearance.shoes, style: 'runner' }, bottom), extra: rawShoe(k) }))
    : styles.map((s) => ({ label: s, def: dress(base, palette === 'golfer' ? { ...base.appearance.shoes, style: s } : DEMO[s], bottom), extra: undefined }));
  const views: HumanView[] = cols.map((c, i) => {
    // Raw meshes replace the shoes part; styled columns use it.
    const v = createHumanView(asset, c.def, { debugParts: c.extra ? [c.extra] : [], bare: params.get('bare') === '1' || !!c.extra });
    if ((params.get('pose') ?? 'idle') === 'bind') v.setBindPose();
    else v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    studio.scene.add(v.object);
    return v;
  });
  const angles = (params.get('views') ?? 'side,top,three').split(',').map((n) => VIEWS[n] ?? [Number(n), 0.2]);
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / cols.length), ch = Math.floor(Hpx / angles.length);
  const cam = new THREE.PerspectiveCamera(16, cw / ch, 0.05, 50);
  const foot = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    views.forEach((v, i) => {
      v.bonePosition('foot_R', foot);
      const target = new THREE.Vector3(foot.x - 0.08, 0.06, foot.z - 0.05);
      angles.forEach(([deg, up], row) => {
        const x = i * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const th = (deg * Math.PI) / 180;
        const dist = 1.25;
        cam.position.set(target.x + Math.sin(th) * dist, target.y + up * dist, target.z - Math.cos(th) * dist);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.5, target.y + 3, target.z - 2.0);
        studio.key.target.position.copy(target);
        studio.key.shadow.camera.left = -0.5; studio.key.shadow.camera.right = 0.5;
        studio.key.shadow.camera.top = 0.5; studio.key.shadow.camera.bottom = -0.5;
        studio.key.shadow.camera.updateProjectionMatrix();
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const c of cols) {
    const d = document.createElement('div');
    d.textContent = c.label;
    Object.assign(d.style, { flex: '1', font: '14px Georgia, serif', color: '#343231', padding: '4px 8px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `Shoes on ${base.id}, ${palette} colors. Rows: ${params.get('views') ?? 'side,top,three'}. Triangles ${views.map((v) => v.triangles()).join(', ')}.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

function dress(base: GolferDef, shoes: GolferDef['appearance']['shoes'], bottom: GolferDef['appearance']['bottom']['style'] | null): GolferDef {
  const a = base.appearance;
  return { ...base, appearance: { ...a, shoes, bottom: bottom ? { ...a.bottom, style: bottom } : a.bottom } };
}

export default scene;
