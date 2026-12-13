/**
 * Hair through a throw: one row per hair style on the same golfer, frames across, framed on the
 * head and shoulders, so tails and long hair can be checked against the shoulders and back.
 *
 * `?styles=long,ponytail,braids` (default), `&golfer=priya`, `&style=backhand&shot=drive`,
 * `&frames=b0,b0.5,b1,f0.3,f0.5,f0.7,f1`, `&view=back|side|front|throw` (throw: from the throwing
 * side, behind), `&color=`, `&hat=` headwear for every row, `&zoom=` camera distance, `&bare=1`
 * without clothes or shoes (debug).
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import type { DebugScene, GolferDef, HairStyle, Headwear, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const base = golferById(params.get('golfer') ?? 'priya');
  const styles = (params.get('styles') ?? 'long,ponytail,braids').split(',') as HairStyle[];
  const color = params.get('color') ?? base.appearance.hair.color;
  const hat = params.get('hat') as Headwear | null;
  const style = (params.get('style') ?? 'backhand') as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const rel = throwTiming(style, shot).releaseT;
  const frames = (params.get('frames') ?? `a0,b0.5,b1,f0.25,f0.45,f${rel},f0.8,f1`).split(',').map((s) => ({
    phase: (s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward') as ThrowPhase,
    t: Number(s.slice(1) || '0'),
    label: s,
  }));
  const views: HumanView[] = styles.map((hs, i) => {
    const def: GolferDef = {
      ...base,
      appearance: {
        ...base.appearance,
        hair: { style: hs, color },
        headwear: hat ? { style: hat, color: '#2F4858', accent: '#F2C14E' } : base.appearance.headwear,
      },
    };
    const v = createHumanView(asset, def, { bare: params.get('bare') === '1' });
    // Rows stand apart along the line of sight of no view, so one never shows behind another.
    v.object.position.set(i * 6, 0, i * 6);
    studio.scene.add(v.object);
    return v;
  });
  const view = params.get('view') ?? 'throw';
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / frames.length), ch = Math.floor(Hpx / styles.length);
  const dist = Number(params.get('zoom') ?? '2.6');
  const cam = new THREE.PerspectiveCamera(22, cw / ch, 0.05, 100);
  const side = base.handedness === 'left' ? -1 : 1;
  const neck = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, i) => {
      views.forEach((v, row) => {
        v.setThrowPose(style, shot, f.phase, f.t);
        v.object.updateMatrixWorld(true);
        v.bonePosition('neck', neck);
        const x = i * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        const target = neck.clone().add(new THREE.Vector3(0, -0.05, 0));
        const dir = view === 'side' ? new THREE.Vector3(side, 0.15, -0.1)
          : view === 'front' ? new THREE.Vector3(0.1, 0.15, -1)
            : view === 'back' ? new THREE.Vector3(0.1 * side, 0.25, 1)
              : new THREE.Vector3(0.8 * side, 0.35, 1);
        cam.position.copy(target).addScaledVector(dir.normalize(), dist);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(target, 1.2);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const f of frames) {
    const d = document.createElement('div');
    d.textContent = f.label;
    Object.assign(d.style, { flex: '1', font: '13px Georgia, serif', color: '#343231', padding: '4px 6px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, `${base.name}: ${styles.join(', ')} (rows) through ${style} ${shot}, view ${view}. Release f${rel}.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
