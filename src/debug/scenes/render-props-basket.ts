/**
 * The basket up close and far away.
 *
 *   /?scene=render-props-basket&view=close
 *
 * Params: view=close|mid|far|top|under, dist=<m> (camera distance), hole=<n>, hit=<intensity>
 * (strike the chains, then shoot mid-swing), after=<s> (seconds after the hit), theme, time, quality.
 * Results in window.__PROPS__: chain motion over time after a hit.
 */
import type { DebugScene } from '../../core/types';
import { createBasketView } from '../../render/props/basket';
import { scaleFigure, setupPropsScene } from '../../render/props/debugKit';

const scene: DebugScene = async (ctx) => {
  const s = await setupPropsScene(ctx, { theme: ctx.params.get('theme') === null ? 'links' : undefined });
  const p = ctx.params;
  const basket = createBasketView(Number(p.get('hole') ?? 7));
  s.ace.scene.add(basket.object);
  const fig = scaleFigure();
  fig.position.set(1.7, 0, -1.3);
  if (p.get('figure') !== '0') s.ace.scene.add(fig);

  const view = p.get('view') ?? 'close';
  const cam = s.camera;
  const dist = Number(p.get('dist') ?? (view === 'far' ? 200 : view === 'mid' ? 12 : 1.6));
  cam.fov = view === 'far' ? 30 : 45;
  if (view === 'top') {
    cam.position.set(0.05, 2.6, 0.9);
    cam.lookAt(0, 0.9, 0);
  } else if (view === 'under') {
    cam.position.set(0.9, 0.5, 0.9);
    cam.lookAt(0, 1.2, 0);
  } else {
    const h = view === 'far' ? 1.7 : 1.15;
    cam.position.set(dist * 0.45, h, dist * 0.9);
    cam.lookAt(0, view === 'far' ? 0.9 : 0.98, 0);
  }
  cam.updateProjectionMatrix();
  basket.setViewDistance(cam.position.length());

  s.onFrame((dt) => {
    const d = cam.position.distanceTo(basket.object.position);
    const mpp = (2 * d * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, ctx.canvas.clientHeight);
    basket.setViewDistance(d, mpp);
    basket.update(dt);
  });
  await s.frames(5);
  const hit = Number(p.get('hit') ?? 0);
  if (hit > 0) {
    basket.hit('chains', hit, { x: -0.45, z: -0.9 });
    const after = Number(p.get('after') ?? 0.35);
    const t0 = performance.now();
    await s.sleep(after * 1000);
    s.out.hitAfterMs = Math.round(performance.now() - t0);
    s.out.movingAtShot = basket.moving();
    // Ask, without blocking the shot, how long the chains take to settle.
    const settle = performance.now();
    void (async () => {
      while (basket.moving() && performance.now() - settle < 20000) await s.sleep(100);
      s.out.settledAfterS = Math.round((performance.now() - t0) / 100) / 10;
    })();
  }
  const info = s.ace.info();
  s.out.info = info;
  s.hud(`basket  view ${view}  dist ${dist} m  draws ${info.drawCalls}  tris ${(info.triangles / 1000).toFixed(0)}k`);
  ctx.ready();
};

export default scene;
