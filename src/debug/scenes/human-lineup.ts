/**
 * All golfers on the MakeHuman body, in a row. `?view=all` (default: front, back, and side rows),
 * or `front`, `back`, `side`. `&pose=bind` (default, the rig's rest pose) or a clip name with `&t=`.
 * Every part as built today (parts/): painted sportswear, scalp, and shoes until meshes replace them.
 */
import * as THREE from 'three';
import type { CharacterClip, DebugScene } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { loadHumanAsset } from '../../render/human/asset';
import { humanCaption, createHumanStudio } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const tLoad = performance.now();
  const asset = await loadHumanAsset();
  const loadMs = performance.now() - tLoad;
  const pose = params.get('pose') ?? 'bind';
  const t = Number(params.get('t') ?? '0.4');
  const only = params.get('golfer');
  const defs = only ? GOLFERS.filter((g) => only.split(',').includes(g.id)) : GOLFERS;
  const gap = 0.82;
  const views: HumanView[] = [];
  const times: number[] = [];
  defs.forEach((def, i) => {
    const t0 = performance.now();
    const v = createHumanView(asset, def);
    times.push(performance.now() - t0);
    if (pose === 'bind') v.setBindPose();
    else v.setClipPose(pose as CharacterClip, t);
    v.object.position.x = (i - (defs.length - 1) / 2) * gap;
    studio.scene.add(v.object);
    views.push(v);
  });

  const which = params.get('view') ?? 'all';
  const rows = which === 'all' ? ['front', 'back', 'side'] : [which];
  const W = r.domElement.width, Hpx = r.domElement.height;
  const rowH = Math.floor(Hpx / rows.length);
  const colW = Math.floor(W / defs.length);
  // Bind-pose arms reach past a column; each golfer draws over a wider, overlapping viewport on a
  // plain backdrop (no floor), with depth cleared per golfer.
  const vpW = Math.min(W, Math.floor(colW * 1.7));
  studio.floor.visible = false;
  studio.scene.background = null;
  const cam = new THREE.PerspectiveCamera(12, vpW / rowH, 0.1, 200);
  const fitDist = (2.15 / 2) / Math.tan((cam.fov * Math.PI) / 360);
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setScissor(0, 0, W, Hpx);
    r.setClearColor('#C9CCC8');
    r.clear();
    rows.forEach((row, k) => {
      const y = Hpx - (k + 1) * rowH;
      views.forEach((v, i) => {
        const x = Math.round(i * colW + colW / 2 - vpW / 2);
        r.setViewport(x, y, vpW, rowH);
        r.setScissor(Math.max(0, x), y, vpW, rowH);
        r.clearDepth();
        for (const o of views) o.object.visible = o === v;
        v.object.rotation.y = row === 'side' ? Math.PI / 2 : row === 'back' ? Math.PI : 0;
        const p = v.object.position;
        cam.position.set(p.x, 1.0, p.z - fitDist);
        cam.lookAt(p.x, 1.0, p.z);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(p.x, 0.9, p.z), 1.6);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);

  const tris = views.map((v) => v.triangles());
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  humanCaption(root, [
    `MakeHuman lineup, ${rows.join(' / ')}, pose ${pose}. Asset loaded in ${Math.round(loadMs)} ms (${(asset.bytes / 1048576).toFixed(2)} MB).`,
    `Build per golfer: mean ${avg.toFixed(1)} ms, max ${Math.max(...times).toFixed(1)} ms (first ${times[0].toFixed(1)} ms). Triangles: ${Math.min(...tris)}..${Math.max(...tris)}.`,
    defs.map((d) => d.id).join('  '),
  ].join('\n'), 'bl');
  (window as unknown as { __humanStats: unknown }).__humanStats = { loadMs, times, tris };
  await Promise.all(views.map((v) => v.ready));
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
