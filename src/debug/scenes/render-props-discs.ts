/**
 * All eighteen catalog discs, from above and in profile.
 *
 *   /?scene=render-props-discs&view=top
 *
 * Params: view=top|profile|angle|flight (a test throw played back through setFromThrow), theme, time.
 */
import { Quaternion, Vector3 } from 'three';
import type { DebugScene, ThrowResult } from '../../core/types';
import { DISCS } from '../../data/discs';
import { createDiscView } from '../../render/props/disc';
import { setupPropsScene } from '../../render/props/debugKit';

const scene: DebugScene = async (ctx) => {
  const s = await setupPropsScene(ctx, { theme: 'links', ground: '#6f7a5a' });
  const view = ctx.params.get('view') ?? 'top';
  const cam = s.camera;
  const views = DISCS.map((d) => createDiscView(d));
  const COLS = 6;
  const gap = 0.27;
  const q = new Quaternion();
  views.forEach((v, i) => {
    s.ace.scene.add(v.object);
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    if (view === 'profile') {
      // Edge-on to the camera in three rows, each tipped a little toward it so the dome shows.
      v.setPose({ x: (col - (COLS - 1) / 2) * 0.235, y: 0.5 - row * 0.11, z: 0 }, q.setFromAxisAngle(new Vector3(1, 0, 0), 0.06));
    } else {
      v.setPose({ x: (col - (COLS - 1) / 2) * gap, y: 0.012, z: (row - 1) * gap }, { x: 0, y: 0, z: 0, w: 1 });
    }
  });
  if (view === 'top') {
    cam.fov = 40;
    cam.position.set(0, 1.35, 0.0001);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
  } else if (view === 'profile') {
    cam.fov = 13;
    cam.position.set(0, 0.39, 3.7);
    cam.lookAt(0, 0.39, 0);
  } else if (view === 'angle') {
    cam.fov = 35;
    cam.position.set(0.2, 0.55, 0.95);
    cam.lookAt(0, 0, -0.05);
  }
  if (view === 'flight') {
    // A synthetic throw: a gentle arc with spin, to check interpolation between samples.
    const hz = 120;
    const count = 240;
    const samples = new Float32Array(count * 7);
    const qq = new Quaternion();
    for (let i = 0; i < count; i++) {
      const t = i / hz;
      qq.setFromAxisAngle(new Vector3(0, 1, 0), -t * 90).premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.25));
      samples.set([t * 3 - 3, 1 + t * 1.2 - t * t * 0.6, -t * 2, qq.x, qq.y, qq.z, qq.w], i * 7);
    }
    const res = { sampleHz: hz, count, samples } as unknown as ThrowResult;
    const v = views[14];
    s.onFrame((_dt, el) => v.setFromThrow(res, (el * 0.5) % 2));
    cam.fov = 40;
    cam.position.set(0, 1.6, 3);
    cam.lookAt(0, 1.2, -1);
  }
  cam.updateProjectionMatrix();
  await s.frames(6);
  s.out.info = s.ace.info();
  s.hud(`discs ${DISCS.length}  view ${view}`);
  ctx.ready();
};

export default scene;
