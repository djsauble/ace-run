/**
 * Every top and bottom on the MakeHuman body, as real garments (src/render/human/parts/clothes.ts).
 * Columns are outfits; rows are views. `?body=masc` (default), `fem`, or `both` (the masculine
 * body's rows over the feminine body's) picks the body, or `&golfer=<id>`. `&set=tops` (default): tee, polo,
 * longSleeve, buttonUp (plaid over a tee), hoodie, hoodie with the hood up, tank, jersey, plus a
 * striped button-up. `&set=bottoms`: shorts, pants, joggers under a tee and a hoodie.
 * `&view=front,side,back` (default all three), `&pose=idle` (default) or `bind` or a clip, `&t=`, or a
 * throw frame (`&pose=f0.2&style=forehand`).
 * `&frame=upper` frames the chest and head; `&frame=legs` the hips down; `&frame=feet` the hems and shoes; `&frame=neck` collars and hoods; `chest`; `hips`.
 */
import * as THREE from 'three';
import type { CharacterClip, DebugScene, GolferAppearance, GolferDef, ThrowStyle } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { clothesDebug } from '../../render/human/parts/clothes';
import { createHumanView, type HumanView } from '../../render/human/view';

type Outfit = { label: string; top?: Partial<GolferAppearance['top']>; bottom?: Partial<GolferAppearance['bottom']> };

const TOPS: Outfit[] = [
  { label: 'tee', top: { style: 'tee', color: '#3B5B8C', accent: '#E8C55A' } },
  { label: 'polo', top: { style: 'polo', color: '#1E7F86', accent: '#FAF9F6' } },
  { label: 'longSleeve', top: { style: 'longSleeve', color: '#7A1F3D', accent: '#F2C14E' } },
  { label: 'buttonUp plaid', top: { style: 'buttonUp', color: '#167271', accent: '#C8D2CC', pattern: 'plaid', patternColor: '#0D4446', under: '#1D2A5C' } },
  { label: 'hoodie', top: { style: 'hoodie', color: '#4F6A8A', accent: '#D9E2EC' } },
  { label: 'hoodie up', top: { style: 'hoodie', color: '#585541', accent: '#3A382C', hoodUp: true } },
  { label: 'tank', top: { style: 'tank', color: '#6C4AB6', accent: '#FAF9F6' } },
  { label: 'jersey', top: { style: 'jersey', color: '#F28C28', accent: '#343231' } },
  { label: 'buttonUp stripe', top: { style: 'buttonUp', color: '#19191B', accent: '#2C2C2E', pattern: 'stripe', patternColor: '#3A3A40', under: '#ECEAE4' } },
];
const BOTTOMS: Outfit[] = [
  { label: 'shorts', top: { style: 'tee', color: '#3B5B8C', accent: '#E8C55A' }, bottom: { style: 'shorts', color: '#C8B48A' } },
  { label: 'pants', top: { style: 'tee', color: '#3B5B8C', accent: '#E8C55A' }, bottom: { style: 'pants', color: '#B9A67E' } },
  { label: 'joggers', top: { style: 'tee', color: '#3B5B8C', accent: '#E8C55A' }, bottom: { style: 'joggers', color: '#2B2F3A' } },
  { label: 'shorts', top: { style: 'hoodie', color: '#4F6A8A', accent: '#D9E2EC' }, bottom: { style: 'shorts', color: '#26282C' } },
  { label: 'pants', top: { style: 'polo', color: '#FAF9F6', accent: '#1F3B73' }, bottom: { style: 'pants', color: '#1C1D21' } },
  { label: 'joggers', top: { style: 'tank', color: '#6C4AB6', accent: '#FAF9F6' }, bottom: { style: 'joggers', color: '#2E3440' } },
];

function dress(def: GolferDef, o: Outfit, i: number): GolferDef {
  const app = def.appearance;
  return {
    ...def,
    id: `${def.id}-outfit-${i}`,
    appearance: {
      ...app,
      headwear: o.top?.hoodUp ? { style: 'beanie', color: '#141416', accent: '#1E1E22' } : { style: 'none', color: '#000', accent: '#000' },
      eyewear: { style: 'none', color: '#000' },
      top: { ...app.top, pattern: undefined, patternColor: undefined, under: undefined, hoodUp: undefined, ...o.top } as GolferAppearance['top'],
      bottom: { ...app.bottom, ...o.bottom } as GolferAppearance['bottom'],
    },
  };
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  // `body=both` stacks the masculine body's rows over the feminine body's.
  const bodyParam = params.get('body') ?? 'masc';
  const baseIds = params.get('golfer') ? [params.get('golfer')!] : bodyParam === 'both' ? ['bo', 'june'] : [bodyParam === 'fem' ? 'june' : 'bo'];
  const own = params.get('set') === 'own';
  const set = params.get('set') === 'bottoms' ? BOTTOMS : TOPS;
  const only = params.get('only')?.split(',').map(Number);
  // `set=own`: each listed golfer (`&golfers=a,b`, default all) in their own outfit.
  const ownDefs = own ? (params.get('golfers') ? params.get('golfers')!.split(',').map(golferById) : GOLFERS) : [];
  const outfits: Outfit[] = own ? ownDefs.map((d) => ({ label: d.id })) : only ? only.map((i) => set[i]) : set;
  const pose = params.get('pose') ?? 'idle';
  const t = Number(params.get('t') ?? '0.4');
  const groups = (own ? ['own'] : baseIds).map((id, gi) => {
    const base = own ? ownDefs[0] : golferById(id);
    const views: HumanView[] = outfits.map((o, i) => {
      const v = createHumanView(asset, own ? ownDefs[i] : dress(base, o, i));
      if (pose === 'bind') v.setBindPose();
      // A throw frame: b<t> (backswing) or f<t> (forward), with &style= (default the golfer's own).
      else if (/^[bf][0-9.]+$/.test(pose)) v.setThrowPose((params.get('style') as ThrowStyle | null) ?? v.def.preferredStyle, 'drive', pose[0] === 'b' ? 'backswing' : 'forward', Number(pose.slice(1)));
      else v.setClipPose(pose as CharacterClip, t);
      v.object.position.set(i * 3, 0, gi * 4);
      studio.scene.add(v.object);
      return v;
    });
    return { base, views };
  });
  const all = groups.flatMap((g) => g.views);
  // Inspection: `&nobody=1` hides the body, `&nomesh=1` the garments, `&show=top+collar` all but
  // the named garment meshes, `&wire=1` draws garments as wireframes.
  const CLOTH = new Set(['top', 'bottom', 'collar', 'buttons', 'undershirt', 'pocket', 'hood', 'cords']);
  const show = params.get('show')?.split(/[+ ,]/);
  for (const v of all) {
    v.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.name === 'body' && params.get('nobody') === '1') m.visible = false;
      if (!CLOTH.has(m.name)) return;
      if (params.get('nomesh') === '1' || (show && !show.includes(m.name))) m.visible = false;
      if (params.get('wire') === '1') (m.material as THREE.MeshStandardMaterial).wireframe = true;
    });
  }
  const views1 = (params.get('view') ?? 'front,side,back').split(',');
  const rows = groups.flatMap((g) => views1.map((view) => ({ g, view })));
  const frame = params.get('frame') ?? 'full';
  const W = r.domElement.width, Hpx = r.domElement.height;
  const rowH = Math.floor(Hpx / rows.length), colW = Math.floor(W / outfits.length);
  const cam = new THREE.PerspectiveCamera(10, colW / rowH, 0.1, 200);
  const frameOf = (Hm: number) => {
    // &span= (meters) and &cy= (share of height) frame any close-up; &cx= (meters) pans across.
    const span = params.get('span') ? Number(params.get('span')) : frame === 'upper' ? 0.75 : frame === 'legs' ? 1.05 : frame === 'feet' ? 0.42 : frame === 'neck' ? 0.36 : frame === 'chest' ? 0.45 : frame === 'hips' ? 0.55 : frame === 'seat' ? 0.22 : Hm * 1.08;
    const cy = params.get('cy') ? Hm * Number(params.get('cy')) : frame === 'upper' ? Hm * 0.8 : frame === 'legs' ? 0.5 : frame === 'feet' ? 0.16 : frame === 'neck' ? Hm * 0.84 : frame === 'chest' ? Hm * 0.71 : frame === 'hips' ? Hm * 0.53 : frame === 'seat' ? Hm * 0.5 : Hm * 0.52;
    return { cy, dist: (span / 2) / Math.tan((cam.fov * Math.PI) / 360) };
  };
  studio.floor.visible = frame !== 'upper';
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    rows.forEach(({ g, view }, k) => {
      const y = Hpx - (k + 1) * rowH;
      g.views.forEach((v, i) => {
        r.setViewport(i * colW, y, colW, rowH);
        r.setScissor(i * colW, y, colW, rowH);
        r.clearDepth();
        for (const o of all) o.object.visible = o === v;
        const { cy, dist } = frameOf(v.def.appearance.heightM);
        const az = view === 'side' ? Math.PI / 2 : view === 'back' ? Math.PI : view === 'three' ? Math.PI / 5 : 0;
        const p = v.object.position;
        const cx = Number(params.get('cx') ?? 0);
        const rx = -Math.cos(az) * cx, rz = -Math.sin(az) * cx;
        cam.position.set(p.x + Math.sin(az) * dist + rx, cy + 0.05, p.z - Math.cos(az) * dist + rz);
        cam.lookAt(p.x + rx, cy, p.z + rz);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(p.x, 0.9, p.z), 1.6);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const o of outfits) {
    const d = document.createElement('div');
    d.textContent = `${o.label}${o.bottom ? ` / ${o.top?.style}` : ''}`;
    Object.assign(d.style, { flex: '1', font: '13px Georgia, serif', color: '#343231', padding: '4px 6px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  const tris = all.map((v) => v.triangles());
  const who = own ? 'each golfer in their own outfit' : groups.map((g) => `${g.base.name}'s body (${g.base.appearance.chest > 0.4 ? 'feminine' : 'masculine'})`).join(' over ');
  humanCaption(root, `Clothes on ${who}; rows ${views1.join(', ')}; pose ${pose}. Triangles ${Math.min(...tris)}..${Math.max(...tris)}.`, 'bl');
  (window as unknown as { __clothes: unknown }).__clothes = clothesDebug;
  await Promise.all(all.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
