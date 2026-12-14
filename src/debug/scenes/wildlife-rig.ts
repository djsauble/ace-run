/**
 * Every pose a rig can take, side by side, for checking shapes and the vertex-shader rig.
 *
 *   /?scene=wildlife-rig&kind=pelican&view=side
 *
 * kind: any wildlife kind. view: side | front | top | back | three (three-quarter). Each column is
 * one pose; the label under it names it, and a strip of ground lies where its feet should be.
 * figure=1 stands a 1.8 m figure at the left for scale. far=1 shows the cheap far shape, buck=1 a
 * deer's antlers, ground=0 hides the strips. Results in window.__PROPS__.
 *
 *   /?scene=wildlife-rig&kinds=deer,reddeer&turn=6&buck=1
 *
 * kinds: a turntable instead: one row per kind, standing, turned through `turn` headings, each at
 * its kind's own size, so a re-dressed kind can be checked against the kind it is made from.
 * pose=<label> picks another of the kind's poses.
 */
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import type { DebugScene } from '../../core/types';
import { scaleFigure, setupPropsScene } from '../../render/props/debugKit';
import { createAnimalBatch } from '../../render/wildlife/batch';
import { KIND_SPECS, KINDS, type KindId } from '../../render/wildlife/kinds';
import type { Spec } from '../../render/wildlife/shapes';

interface Pose {
  label: string;
  pose: number[];
  /** Body pitch (positive nose down), height above the ground for the body center. */
  pitch?: number;
  lift?: number;
  /** Height above standing, in meters (as the brains raise a sitting animal). */
  liftM?: number;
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
  { label: 'sit', pose: [0, 0, 0.5, 0, 1.6, 0, 0, 1, 0, 0, 0, 0], pitch: -0.8, lift: 0.1 },
  { label: 'splay', pose: [0, 0.3, -0.2, 0, 0.6, 0, 0, 0, 0.9, 0, 0, 0] },
];

/** Deer: A = (gait phase, amplitude, neck pitch, neck yaw), B = (tail, spine, ears back, ear flick), C = (stot, tail sway, nod, -). */
const DEER_POSES: Pose[] = [
  { label: 'stand', pose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.15, 0] },
  { label: 'walk 0', pose: [0, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, -0.1, 0] },
  { label: 'walk 1.6', pose: [1.6, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, -0.1, 0] },
  { label: 'walk 3.1', pose: [3.1, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, -0.1, 0] },
  { label: 'walk 4.7', pose: [4.7, 1, 0.25, 0, 0, 0, 0, 0, 0, 0, -0.1, 0] },
  { label: 'graze', pose: [0, 0, 1.36, 0.12, 0.1, 0, 0.1, 0, 0, 0, -0.33, 0], pitch: 0.02 },
  { label: 'alert', pose: [0, 0, -0.45, 0, 0.25, 0, -0.5, 0, 0, 0, 0.35, 0] },
  { label: 'look back', pose: [0, 0, 0, 1.4, 0, 0, -0.3, 0.6, 0, 0.4, 0.25, 0] },
  { label: 'groom', pose: [0, 0, 0.1, 2.4, 0, 0, 0.2, 0, 0, 0, 1.1, 0] },
  { label: 'stot land', pose: [0.57, 1, -0.2, 0, 2.0, 0, 0.3, 0, 1, 0, 0.25, 0] },
  { label: 'stot rise', pose: [2.0, 1, -0.2, 0, 2.0, 0, 0.3, 0, 1, 0, 0.25, 0], lift: 0.3 },
  { label: 'stot top', pose: [3.6, 1, -0.2, 0, 2.0, 0, 0.3, 0, 1, 0, 0.25, 0], lift: 0.45 },
];

function posesFor(spec: Spec): Pose[] {
  return spec.rig === 'bird' ? BIRD_POSES : spec.rig === 'mammal' && spec.gait === 'walk' ? DEER_POSES : MAMMAL_POSES;
}

/** Several kinds side by side, each turned through a full circle, at their own sizes. */
const turntable: DebugScene = async (ctx) => {
  const p = ctx.params;
  const ids = p.get('kinds')!.split(',') as KindId[];
  for (const id of ids) if (!KINDS[id]) throw new Error(`Unknown kind ${id}. Known: ${Object.keys(KINDS).join(', ')}`);
  const s = await setupPropsScene(ctx, { theme: (p.get('theme') as never) ?? 'links', time: (p.get('time') as never) ?? 'midday', ground: '#7d8a52' });
  const turn = Number(p.get('turn') ?? 6);
  const label = p.get('pose') ?? 'stand';
  const rows = ids.map((id) => {
    const k = KINDS[id];
    const batch = createAnimalBatch(k.spec, turn, `wl-turn-${id}`, p.get('far') === '1');
    s.ace.scene.add(batch.mesh);
    const pose = posesFor(k.spec).find((ps) => ps.label === label) ?? posesFor(k.spec)[0];
    return { id, k, batch, pose, size: k.size ?? 1 };
  });
  const R = Math.max(...rows.map((r) => r.batch.rig.radius * r.size));
  const gx = R * 2.1;
  const gy = R * 1.7;
  const base = R * 2 + 1;
  const arr = new Float32Array(12);
  const groundMat = new MeshStandardMaterial({ color: '#6b6a52', roughness: 0.95 });
  rows.forEach((r, row) => {
    const y = base + (rows.length - 1 - row) * gy;
    const pitch = r.pose.pitch ?? 0;
    for (let i = 0; i < turn; i++) {
      for (let k = 0; k < 12; k++) arr[k] = r.pose.pose[k] ?? 0;
      const x = (i - (turn - 1) / 2) * gx;
      const yaw = (i / turn) * Math.PI * 2;
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const fy = -Math.sin(pitch);
      const fz = Math.cos(pitch);
      const uy = Math.cos(pitch);
      const uz = Math.sin(pitch);
      const lift = (r.pose.lift ?? 0) * r.batch.rig.radius * r.size;
      r.batch.set(i, x, y + lift, 0, fz * sn, fy, fz * c, uz * sn, uy, uz * c, r.size, arr, 0, 0, p.get('buck') === '1');
      if (p.get('ground') !== '0') {
        const strip = new Mesh(new BoxGeometry(gx * 0.9, R * 0.01, gx * 0.9), groundMat);
        strip.position.set(x, y - r.batch.rig.stand * r.size - R * 0.005, 0);
        strip.receiveShadow = true;
        s.ace.scene.add(strip);
      }
    }
    r.batch.commit(turn);
    s.label(`${r.id}${r.k.base !== r.id ? ` (${r.k.base} re-dressed)` : ''}`, -((turn - 1) / 2) * gx - gx * 0.9, y, 0);
  });
  const cam = s.camera;
  cam.fov = 30;
  const w = (turn + 1) * gx;
  const h = rows.length * gy;
  const tanH = Math.tan((cam.fov * Math.PI) / 360);
  const d = (Math.max(w / (2 * tanH * cam.aspect), h / (2 * tanH)) * 1.08 + R) / Number(p.get('zoom') ?? 1);
  const cy = base + ((rows.length - 1) * gy) / 2;
  cam.position.set(-gx * 0.4, cy + d * Number(p.get('elev') ?? 0.15), d);
  cam.lookAt(-gx * 0.4, cy, 0);
  cam.updateProjectionMatrix();
  s.out.kinds = rows.map((r) => ({ id: r.id, base: r.k.base, size: r.size, radius: r.batch.rig.radius, triangles: r.batch.rig.triangles }));
  s.hud(rows.map((r) => `${r.id} x${r.size}`).join('   '));
  await s.frames(4);
  ctx.ready();
};

const scene: DebugScene = async (ctx) => {
  const p = ctx.params;
  if (p.get('kinds')) return turntable(ctx);
  const kind = p.get('kind') ?? 'pelican';
  const spec = KIND_SPECS[kind];
  if (!spec) throw new Error(`Unknown kind ${kind}. Known: ${Object.keys(KIND_SPECS).join(', ')}`);
  const s = await setupPropsScene(ctx, { theme: (p.get('theme') as never) ?? 'links', time: (p.get('time') as never) ?? 'midday', ground: '#7d8a52' });
  let poses = posesFor(spec);
  // A jackrabbit (or a hare) at rest, and sat up, holds its tail down, as its brain has it.
  if (KINDS[kind as KindId]?.base === 'jackrabbit') poses = poses.map((ps) => (ps.label === 'stand' || ps.label === 'graze' || ps.label === 'sit' ? { ...ps, pose: ps.pose.map((v, i) => (i === 4 ? -1.1 : v)) } : ps));
  const only = p.get('only');
  let list = only ? only.split(',').map(Number).map((i) => poses[i]).filter(Boolean) : poses;
  // pose=label:v0,v1,...,v11:pitch:lift;label2:... tries poses without editing this file (lift in m).
  const custom = p.get('pose');
  if (custom) {
    list = custom.split(';').map((s) => {
      const [label, vals, pitch, lift] = s.split(':');
      return { label, pose: vals.split(',').map(Number), pitch: pitch ? Number(pitch) : 0, liftM: lift ? Number(lift) : 0 };
    });
  }
  const batch = createAnimalBatch(spec, list.length, `wl-rig-${kind}`, p.get('far') === '1');
  s.ace.scene.add(batch.mesh);
  const rig = batch.rig;
  // A grid of poses on a wall facing the camera, high enough that their shadows fall out of frame.
  const cols = Math.min(list.length, Number(p.get('cols') ?? (list.length > 9 ? 4 : 3)));
  const rows = Math.ceil(list.length / cols);
  const gx = rig.radius * 2.15;
  // Rows leave room for a pose lifted off its strip (a bound, a stot).
  const gy = rig.radius * 1.5 + Math.max(0, ...list.map((ps) => (ps.lift ?? 0) * rig.radius + (ps.liftM ?? 0)));
  const base = rig.radius * 3 + 1;
  const view = p.get('view') ?? 'three';
  const yaw = view === 'side' ? Math.PI / 2 : view === 'front' ? 0 : view === 'back' ? Math.PI : view === 'top' ? 0 : 0.9;
  const arr = new Float32Array(12);
  const groundMat = new MeshStandardMaterial({ color: '#6b6a52', roughness: 0.95 });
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
    const lift = (ps.lift ?? 0) * rig.radius + (ps.liftM ?? 0);
    batch.set(i, x, y + lift, 0, fx * c + fz * sn, fy, -fx * sn + fz * c, ux * c + uz * sn, uy, -ux * sn + uz * c, 1, arr, 0, 0, p.get('buck') === '1');
    if (p.get('ground') !== '0' && view !== 'top') {
      const strip = new Mesh(new BoxGeometry(gx * 0.85, rig.radius * 0.01, rig.radius * 1.2), groundMat);
      strip.position.set(x, y - rig.stand - rig.radius * 0.005, 0);
      strip.receiveShadow = true;
      s.ace.scene.add(strip);
    }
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
