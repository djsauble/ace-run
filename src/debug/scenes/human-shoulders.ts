/**
 * Both shoulders up close through a throw, for judging the shoulder girdle's skinning. Columns are
 * frames; rows are views of each golfer's shoulders, taken in the chest's own frame so a camera
 * keeps its place on the body as the torso turns.
 *
 * `?golfers=dane,nathan,june` (default dane), `&style=backhand|forehand|tomahawk` (default the
 * golfer's own), `&shot=drive`, `&frames=` as in human-sheet (default every 0.1 of the backswing and
 * forward swing), `&views=rf,rb,lf,lb` where r/l is the shoulder and f/b/t/o looks from the front,
 * back, top, or straight out, `&bare=1` for skin only, `&dist=` camera distance in meters,
 * `&skin=` a HumanViewOptions.shoulderSkin mode to compare, `&lbs=` the linear mix, `&bones=` a weight
 * heat map (up to four rig bones, as in human-sheet), `&tune=helper,twist` the shoulder's shares.
 */
import * as THREE from 'three';
import type { DebugScene, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanViewOptions } from '../../render/human/view';

const DEFAULT_FRAMES = 'a0,b0.1,b0.2,b0.3,b0.4,b0.5,b0.6,b0.7,b0.8,b0.9,b1,f0.1,f0.2,f0.3,f0.4,f0.5,f0.6,f0.7,f0.8,f0.9,f1';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const defs = (params.get('golfers') ?? 'dane').split(',').map(golferById);
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const bare = params.get('bare') === '1';
  const skin = params.get('skin') as HumanViewOptions['shoulderSkin'] | null;
  const views = defs.map((def, i) => {
    const v = createHumanView(asset, def, {
      bare,
      ...(skin ? { shoulderSkin: skin } : {}),
      ...(params.has('lbs') ? { lbsMix: Number(params.get('lbs')) } : {}),
      ...(params.has('bones') ? { showBones: params.get('bones')!.split(',') } : {}),
      ...(params.has('tune') ? { shoulderTune: { helper: Number(params.get('tune')!.split(',')[0]), twist: Number(params.get('tune')!.split(',')[1] ?? '0') } } : {}),
    });
    v.setHeldDisc(discById(shot === 'putt' ? def.putterId : 'tempest'));
    v.setPlacement({ x: i * 5, y: 0, z: 0 }, 0);
    studio.scene.add(v.object);
    return v;
  });
  const styleOf = (i: number) => (params.get('style') ?? defs[i].preferredStyle) as ThrowStyle;
  const frames = (params.get('frames') ?? DEFAULT_FRAMES).split(',').map((s) => ({
    phase: (s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward') as ThrowPhase,
    t: Number(s.slice(1) || '0'),
    label: s,
  }));
  const camViews = (params.get('views') ?? 'rf,rb,lf,lb').split(',');
  const rows = defs.flatMap((_, g) => camViews.map((cv) => ({ g, side: cv[0] === 'l' ? -1 : 1, look: cv[1] ?? 'f', label: cv })));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / frames.length), chh = Math.floor(Hpx / rows.length);
  const dist = Number(params.get('dist') ?? '0.8');
  const cam = new THREE.PerspectiveCamera(30, cw / chh, 0.02, 50);
  const sho = new THREE.Vector3(), q = new THREE.Quaternion();
  const ax = { x: new THREE.Vector3(), y: new THREE.Vector3(), z: new THREE.Vector3() };
  const chest = views.map((v) => v.object.getObjectByName('spine3')!);

  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, col) => {
      views.forEach((v, g) => {
        v.setThrowPose(styleOf(g), shot, f.phase, f.t);
        v.object.updateMatrixWorld(true);
      });
      rows.forEach((row, ri) => {
        const v = views[row.g];
        const lefty = defs[row.g].handedness === 'left';
        // Throwing shoulder first for left-handers too: 'r' means the throwing side.
        const s = lefty ? -row.side : row.side;
        v.bonePosition(`upperarm_${s > 0 ? 'R' : 'L'}`, sho);
        chest[row.g].getWorldQuaternion(q);
        ax.x.set(1, 0, 0).applyQuaternion(q);
        ax.y.set(0, 1, 0).applyQuaternion(q);
        ax.z.set(0, 0, 1).applyQuaternion(q);
        const out = ax.x.clone().multiplyScalar(s);
        const dir = new THREE.Vector3();
        if (row.look === 'f') dir.addScaledVector(ax.z, -0.75).addScaledVector(out, 0.6).addScaledVector(ax.y, 0.3);
        else if (row.look === 'b') dir.addScaledVector(ax.z, 0.75).addScaledVector(out, 0.6).addScaledVector(ax.y, 0.3);
        else if (row.look === 't') dir.addScaledVector(ax.y, 1).addScaledVector(out, 0.35).addScaledVector(ax.z, 0.25);
        else dir.copy(out).addScaledVector(ax.y, 0.2);
        dir.normalize();
        const target = sho.clone().addScaledVector(out, -0.04);
        cam.position.copy(target).addScaledVector(dir, dist);
        cam.up.copy(row.look === 't' ? ax.z.clone().negate() : ax.y);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        for (const o of views) o.object.visible = o === v;
        const y = Hpx - (ri + 1) * chh;
        r.setViewport(col * cw, y, cw, chh);
        r.setScissor(col * cw, y, cw, chh);
        studio.aimShadow(sho, 1.5);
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
    Object.assign(d.style, { flex: '1', font: '12px Georgia, serif', color: '#343231', padding: '2px 4px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  const side = document.createElement('div');
  Object.assign(side.style, { position: 'absolute', left: '0', top: '0', bottom: '0', display: 'flex', flexDirection: 'column' });
  for (const row of rows) {
    const d = document.createElement('div');
    d.textContent = `${defs[row.g].id} ${row.label}`;
    Object.assign(d.style, { flex: '1', font: '11px Georgia, serif', color: '#343231', padding: '16px 4px 0', writingMode: 'vertical-rl' });
    side.appendChild(d);
  }
  root.appendChild(side);
  humanCaption(root, `Shoulders: ${defs.map((d, i) => `${d.id} ${styleOf(i)}`).join(', ')} ${shot}${bare ? ', bare' : ''}${skin ? `, skin ${skin}` : ''}. Rows r/l = throwing/other shoulder; f/b/t/o = front/back/top/out.`, 'bl');
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
