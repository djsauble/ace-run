import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { buildHoleWorld } from '../../../course';
import { COURSES } from '../../../courses';
import { defaultSettings } from '../../../core/storage';
import type { GameRenderer } from '../../../core/types';
import { createAceCameraDirector } from '../director';

/**
 * Where the aim camera settles at a lie beside a tree on holes of the first three courses, putts
 * and drives, the line turned five ways: drives as the published build put them, putts off to the
 * side so the basket stands clear of the golfer. Those holes have no walls, and nothing about walls
 * may move their camera: the putt's framing near shrubs once did.
 */
const PINNED: [string, number, number[][]][] = [
  ['cedar-hollow', 10, [
    [-12.664955, 1.66512, -47.083384],
    [-15.499735, 1.695905, -51.759723],
    [-14.05919, 1.692365, -55.866022],
    [-7.84843, 1.648267, -55.590921],
    [-6.779115, 2.278718, -50.127114],
    [-14.529114, 2.648267, -45.028486],
    [-17.475237, 3.14089, -52.001518],
    [-13.471244, 2.648267, -59.18081],
    [-5.267395, 2.648267, -56.60874],
    [-4.691936, 2.648267, -48.030423],
  ]],
  ['cedar-hollow', 13, [
    [-12.876977, 2.616723, -82.018889],
    [-15.668816, 2.638286, -86.610484],
    [-11.669317, 2.65701, -90.627276],
    [-6.476261, 2.638286, -88.355103],
    [-6.712271, 2.638286, -82.691632],
    [-15.716141, 3.638286, -79.93957],
    [-17.904019, 3.638286, -88.254127],
    [-10.947321, 3.638286, -93.306159],
    [-3.212345, 3.638286, -87.212283],
    [-5.43518, 3.638286, -80.228558],
  ]],
  ['cedar-hollow', 16, [
    [-13.790103, -4.556816, -46.280287],
    [-20.148992, -4.24404, -49.96165],
    [-18.572946, -4.562966, -54.677081],
    [-12.947368, -4.562966, -55.372409],
    [-10.260824, -4.562966, -50.381108],
    [-15.80322, -3.562966, -43.388197],
    [-22.724332, -3.562966, -49.455077],
    [-19.318767, -3.562966, -57.34943],
    [-10.726889, -3.562966, -57.03589],
    [-7.905787, -3.562966, -48.91431],
  ]],
  ['copper-mesa', 13, [
    [-24.076966, -31.581487, -75.712921],
    [-29.345884, -30.951036, -77.511568],
    [-29.923916, -31.581487, -83.01771],
    [-24.809518, -31.581487, -85.461792],
    [-20.678296, -31.581487, -81.580604],
    [-24.482274, -30.581487, -72.968214],
    [-32.20422, -30.581487, -76.748456],
    [-31.478994, -30.581487, -85.315411],
    [-23.231465, -30.581487, -87.743774],
    [-17.97958, -30.581487, -80.936692],
  ]],
  ['saltgrass-links', 4, [
    [46.947478, 0.204903, -26.704472],
    [42.001603, 0.204903, -26.596474],
    [40.040008, 0.269805, -33.830795],
    [43.82163, 0.204903, -35.967635],
    [48.785872, 0.204903, -33.231414],
    [47.235062, 1.204903, -23.944945],
    [39.629871, 1.204903, -25.078067],
    [37.396512, 1.204903, -34.172863],
    [44.784884, 1.204903, -38.569525],
    [51.559979, 1.204903, -33.276439],
  ]],
];

describe('the aim camera on holes without walls', () => {
  it('settles where the published build put it, beside shrubs and trees', () => {
    // One run in this order: the moves' search marks carry from one director to the next.
    for (const [id, hole, want] of PINNED) {
      const course = COURSES.find((c) => c.id === id)!;
      const w = buildHoleWorld(course, hole);
      const mid = w.path[Math.floor(w.path.length / 2)];
      let tree = w.trees[0];
      let bd = Infinity;
      for (const t of w.trees) {
        const d = Math.hypot(t.x - mid.x, t.z - mid.z);
        if (d < bd && t.archetype !== 'shrub') {
          bd = d;
          tree = t;
        }
      }
      const lie = { x: tree.x + 1.2, y: w.heightAt(tree.x + 1.2, tree.z + 0.4), z: tree.z + 0.4 };
      let k = 0;
      for (const putt of [true, false]) {
        for (const turn of [0, 1.2, 2.4, 3.6, 4.8]) {
          const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
          const d = createAceCameraDirector({ camera } as unknown as GameRenderer, { ...defaultSettings(), cameraShake: false }, { reducedMotion: () => true });
          d.setHole(w);
          const heading = Math.atan2(w.basket.x - lie.x, -(w.basket.z - lie.z)) + turn;
          d.set({ kind: 'aim', lie, heading, putt, look: { yaw: 0, pitch: 0 }, landing: null });
          d.cut();
          d.update(0);
          for (let i = 0; i < 30; i++) d.update(1 / 60);
          const p = want[k++];
          const tag = `${id} ${hole} ${putt ? 'putt' : 'drive'} turned ${turn}`;
          expect(Math.abs(camera.position.x - p[0]), tag).toBeLessThan(2e-6);
          expect(Math.abs(camera.position.y - p[1]), tag).toBeLessThan(2e-6);
          expect(Math.abs(camera.position.z - p[2]), tag).toBeLessThan(2e-6);
        }
      }
    }
  });
});
