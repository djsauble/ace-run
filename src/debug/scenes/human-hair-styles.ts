/**
 * Every HairStyle on one MakeHuman head: styles across, front / side / back down.
 *
 * `?frame=masc|fem` picks the head (or `&golfer=<id>` any golfer, as is); `&color=dark|blond|red|
 * gray|#hex`; `&styles=short,long` a subset; `&views=front,side,back,three`; `&hat=cap` puts a hat's
 * hair cut on every head (the hat itself is the headwear part's); `&keys=hair/short02,...` shows raw
 * fitted meshes instead of styles; `&pose=bind|idle`; `&dist=` camera distance; `&bare=1` without
 * clothes or shoes (debug).
 */
import * as THREE from 'three';
import type { DebugScene, GolferDef, HairStyle, Headwear } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { buildHairMesh, fitHair } from '../../render/human/parts/hair';
import type { PartBuilder } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const STYLES: HairStyle[] = ['bald', 'buzz', 'short', 'medium', 'long', 'ponytail', 'bun', 'curly', 'afro', 'braids'];
const COLORS: Record<string, string> = { dark: '#2A1C14', blond: '#C9A66B', red: '#8A3B1E', gray: '#9C9A96', black: '#100C0A' };
const VIEWS: Record<string, number> = { front: 0, three: 35, side: 90, back: 180 };

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas, '#D9D6CE');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const frame = params.get('frame') ?? 'masc';
  const base = golferById(params.get('golfer') ?? (frame === 'fem' ? 'priya' : 'tomas'));
  const colorKey = params.get('color') ?? 'dark';
  const color = COLORS[colorKey] ?? colorKey;
  const hat = (params.get('hat') ?? 'none') as Headwear;
  const keys = params.get('keys')?.split(',');
  const styles = (params.get('styles')?.split(',') as HairStyle[] | undefined) ?? STYLES;
  const cols: { label: string; def: GolferDef; extra?: PartBuilder }[] = keys
    ? keys.map((k) => ({
      label: k,
      def: dress(base, 'bald', color, hat),
      extra: (ctx) => {
        const h = buildHairMesh(ctx, { key: k }, color);
        if (!h) return { dispose() {} };
        if (params.has('stats')) {
          // Canonical head-space layout of a raw mesh, for writing recipes: counts by (y, z) cell.
          const a = fitHair(ctx, ctx.asset.fitted.get(k)!);
          const q = new THREE.Vector3();
          const grid = new Map<string, number>();
          for (let v = 0; v < a.pos.length / 3; v++) {
            ctx.head.frame.toCanonical(q.set(a.pos[v * 3], a.pos[v * 3 + 1], a.pos[v * 3 + 2]), q);
            const key = `${Math.round(q.y * 50) / 50},${Math.round(q.z * 50) / 50}`;
            grid.set(key, (grid.get(key) ?? 0) + 1);
          }
          (window as unknown as Record<string, unknown>)[`__stats_${k}`] = [...grid.entries()].sort();
        }
        // Tuning: &spec=0..1 strand highlights, &contrast=0..1 strand map.
        if (params.has('spec')) h.uniforms.hairSpec.value = Number(params.get('spec'));
        if (params.has('contrast')) h.uniforms.hairContrast.value = Number(params.get('contrast'));
        return { objects: [h.mesh], ready: h.ready, dispose: h.dispose };
      },
    }))
    : styles.map((s) => ({ label: s, def: dress(base, s, color, hat) }));
  const views: HumanView[] = cols.map((c, i) => {
    const v = createHumanView(asset, c.def, { debugParts: c.extra ? [c.extra] : [], bare: params.get('bare') === '1' });
    if ((params.get('pose') ?? 'idle') === 'bind') v.setBindPose();
    else v.setClipPose('idle', 0);
    v.object.position.x = i * 3;
    studio.scene.add(v.object);
    return v;
  });
  const angles = (params.get('views') ?? 'front,side,back').split(',').map((n) => VIEWS[n] ?? Number(n));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / cols.length), ch = Math.floor(Hpx / angles.length);
  const dist = Number(params.get('dist') ?? '1.5');
  const cam = new THREE.PerspectiveCamera(16, cw / ch, 0.05, 50);
  const head = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#D9D6CE');
    r.clear();
    views.forEach((v, i) => {
      v.bonePosition('head', head);
      const e = v.build.marks;
      const target = new THREE.Vector3(head.x, (e.eyeL.y + e.eyeR.y) / 2 + v.object.position.y - 0.02, head.z + 0.01);
      angles.forEach((deg, row) => {
        const x = i * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const th = (deg * Math.PI) / 180;
        cam.aspect = cw / ch;
        cam.position.set(target.x + Math.sin(th) * dist, target.y + 0.05, target.z - Math.cos(th) * dist);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.key.position.set(target.x - 1.2, target.y + 1.6, target.z - 2.0);
        studio.key.target.position.copy(target);
        studio.key.shadow.camera.left = -0.4; studio.key.shadow.camera.right = 0.4;
        studio.key.shadow.camera.top = 0.4; studio.key.shadow.camera.bottom = -0.4;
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
  const tris = views.map((v) => v.triangles());
  humanCaption(root, `Hair on ${base.id} (${frame}), ${colorKey}${hat !== 'none' ? `, cut for ${hat}` : ''}. Triangles per golfer ${Math.min(...tris)}..${Math.max(...tris)}.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

function dress(base: GolferDef, style: HairStyle, color: string, hat: Headwear): GolferDef {
  const a = base.appearance;
  return {
    ...base,
    appearance: {
      ...a,
      hair: { style, color },
      facialHair: { style: 'none', color },
      eyebrowColor: color,
      headwear: { style: hat, color: '#000000', accent: '#000000' },
      eyewear: { style: 'none', color: '#000000' },
      face: undefined,
    },
  };
}

export default scene;
