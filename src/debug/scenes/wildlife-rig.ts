/**
 * Every pose a rig can take, side by side, for checking shapes and the vertex-shader rig.
 *
 *   /?scene=wildlife-rig&kind=pelican&view=side
 *
 * kind: any wildlife kind. view: side | front | top | back | three (three-quarter). Each column is
 * one pose; the label under it names it. A 1.8 m figure stands at the left for scale when the
 * animal is big enough to compare. Results in window.__PROPS__.
 */
import type { DebugScene } from '../../core/types';
import { scaleFigure, setupPropsScene } from '../../render/props/debugKit';
import { createAnimalBatch } from '../../render/wildlife/batch';
import { KIND_SPECS } from '../../render/wildlife/kinds';

interface Pose {
  label: string;
  pose: number[];
  /** Body pitch (positive nose down), height above the ground for the body center. */
  pitch?: number;
  lift?: number;
}

const BIRD_POSES: Pose[] = [
  { label: 'glide', pose: [0.05, 0.12, 0, 0, 0, 1, 0, 0, 0, 0, -0.1, 0], lift: 0.6 },
  { label: 'up', pose: [0.95, 0.15, 0, 0, 0, 1, 0, 0.1, 0, 0, 0.35, 0], lift: 0.6 },
  { label: 'down', pose: [-0.75, 0.05, 0, 0, 0, 1, 0, -0.1, 0, 0, -0.4, 0], lift: 0.6 },
  { label: 'half fold', pose: [0, 0.5, 0, 0, 0, 0.6, 0, 0, 0, 0, 0, 0], lift: 0.3 },
  { label: 'stand', pose: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { label: 'peck', pose: [0, 1, 1.1, 0.5, 0, 0, 0, 0.3, 0, 0, 0, 0] },
  { label: 'look', pose: [0, 1, -0.3, -0.2, 0.9, 0, 0, 0, 0, 0, 0, 0] },
  { label: 'neck back', pose: [0, 0.05, -0.55, 0.55, 0, 1, 0, 0, 0, 0, 0, 1], lift: 0.6 },
  { label: 'bill on chest', pose: [0, 1, -0.35, 1.25, 0, 0, 0.5, 0, 0, 0, 0, 0], pitch: -0.5 },
  { label: 'walk', pose: [0, 1, 0.15, 0, 0, 0, 0, 0, 1.2, 0.45, 0, 0] },
];

const MAMMAL_POSES: Pose[] = [
  { label: 'stand', pose: [0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0, 0, 0] },
  { label: 'bound 0', pose: [0, 0.7, -0.1, 0, 0.1, 0.12, 0.3, 0, 0, 0, 0, 0] },
  { label: 'bound 1.6', pose: [1.6, 0.7, -0.1, 0, 0.1, -0.1, 0.3, 0, 0, 0, 0, 0] },
  { label: 'bound 3.1', pose: [3.1, 0.7, -0.1, 0, 0.1, 0.12, 0.3, 0, 0, 0, 0, 0] },
  { label: 'bound 4.7', pose: [4.7, 0.7, -0.1, 0, 0.1, -0.1, 0.3, 0, 0, 0, 0, 0] },
  { label: 'graze', pose: [0, 0, 0.7, 0.2, 0.6, 0.15, 0, 0, 0, 0, 0, 0] },
  { label: 'tail up', pose: [0, 0, -0.2, 0.5, 2.3, 0, 0.6, 0, 0, 0, 0, 0] },
  { label: 'sit', pose: [0, 0, 0.6, 0, 1.6, 0, 0, 1, 0, 0, 0, 0], pitch: -1.0 },
  { label: 'splay', pose: [0, 0.3, -0.2, 0, 0.6, 0, 0, 0, 0.9, 0, 0, 0] },
];

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  const kind = p.get('kind') ?? 'pelican';
  const spec = KIND_SPECS[kind];
  if (!spec) throw new Error(`Unknown kind ${kind}. Known: ${Object.keys(KIND_SPECS).join(', ')}`);
  const s = await setupPropsScene(ctx, { theme: (p.get('theme') as never) ?? 'links', time: (p.get('time') as never) ?? 'midday', ground: '#7d8a52' });
  const poses = spec.rig === 'bird' ? BIRD_POSES : MAMMAL_POSES;
  const only = p.get('only');
  let list = only ? only.split(',').map(Number).map((i) => poses[i]).filter(Boolean) : poses;
  // pose=label:v0,v1,...,v11:pitch;label2:... tries poses without editing this file.
  const custom = p.get('pose');
  if (custom) {
    list = custom.split(';').map((s) => {
      const [label, vals, pitch] = s.split(':');
      return { label, pose: vals.split(',').map(Number), pitch: pitch ? Number(pitch) : 0 };
    });
  }
  const batch = createAnimalBatch(spec, list.length, `wl-rig-${kind}`);
  s.ace.scene.add(batch.mesh);
  const rig = batch.rig;
  // A grid of poses on a wall facing the camera, high enough that their shadows fall out of frame.
  const cols = Math.min(list.length, Number(p.get('cols') ?? 3));
  const rows = Math.ceil(list.length / cols);
  const gx = rig.radius * 2.15;
  const gy = rig.radius * 1.5;
  const base = rig.radius * 3 + 1;
  const view = p.get('view') ?? 'three';
  const yaw = view === 'side' ? Math.PI / 2 : view === 'front' ? 0 : view === 'back' ? Math.PI : view === 'top' ? 0 : 0.9;
  const arr = new Float32Array(12);
  list.forEach((ps, i) => {
    for (let k = 0; k < 12; k++) arr[k] = ps.pose[k] ?? 0;
    const x = ((i % cols) - (cols - 1) / 2) * gx;
    const y = base + (rows - 1 - Math.floor(i / cols)) * gy;
    const pitch = ps.pitch ?? 0;
    // Forward and up in the animal's own frame, then turned to the view.
    let fx = 0, fy = -Math.sin(pitch), fz = Math.cos(pitch);
    let ux = 0, uy = Math.cos(pitch), uz = Math.sin(pitch);
    if (view === 'top') {
      [fx, fy, fz] = [0, fz, -fy];
      [ux, uy, uz] = [0, uz, uy];
    }
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    batch.set(i, x, y, 0, fx * c + fz * sn, fy, -fx * sn + fz * c, ux * c + uz * sn, uy, -ux * sn + uz * c, 1, arr, 0);
    s.label(ps.label, x, y - gy * 0.42, 0);
  });
  batch.commit(list.length);
  if (p.get('figure') === '1') {
    const fig = scaleFigure();
    fig.position.set(-(cols / 2) * gx - 0.6, base - 0.9, 0);
    s.ace.scene.add(fig);
  }
  const cam = s.camera;
  cam.fov = 30;
  const w = cols * gx;
  const h = rows * gy;
  const tanH = Math.tan((cam.fov * Math.PI) / 360);
  const d = (Math.max(w / (2 * tanH * cam.aspect), h / (2 * tanH)) * 1.08 + rig.radius) / Number(p.get('zoom') ?? 1);
  const cy = base + ((rows - 1) * gy) / 2;
  cam.position.set(0, cy + d * 0.08, d);
  cam.lookAt(0, cy, 0);
  cam.updateProjectionMatrix();
  s.out.kind = kind;
  s.out.triangles = rig.triangles;
  s.out.stand = rig.stand;
  s.out.radius = rig.radius;
  s.hud(`${kind}  tris ${rig.triangles}  stand ${rig.stand.toFixed(3)} m  radius ${rig.radius.toFixed(2)} m`);
  await s.frames(4);
  ctx.ready();
};

export default scene;
