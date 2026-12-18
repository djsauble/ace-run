import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { defaultSettings } from '../../../core/storage';
import { createRng } from '../../../core/rng';
import type { GameRenderer, TreeInstance, Vec3, WindField } from '../../../core/types';
import { DISCS } from '../../../data/discs';
import { buildHoleWorld } from '../../../course';
import { COURSES } from '../../../courses';
import { releaseFromAngles, simulateThrow } from '../../../physics/sim';
import { createAceCameraDirector } from '../director';
const CALM: WindField = { state: { heading: 0, speed: 0, gust: 0 }, sample: (_x, _y, _z, _t, out: Vec3) => { out.x = 0; out.y = 0; out.z = 0; return out; } };
/** Random seeded throws on the first six holes of every course: the flight camera holds up on real terrain and trees. */
it('flight camera across 72 throws on real holes', () => {
  const rng = createRng(11);
  const rows: string[] = [];
  let worst = 0, worstOff = 0, minClear = Infinity, trunkViol = 0;
  // The surveyed course goes last, so the throws on the designed courses stay the ones they were.
  const order = [...COURSES.filter((c) => c.id !== 'champoeg'), ...COURSES.filter((c) => c.id === 'champoeg')];
  for (const course of order) for (let hole = 1; hole <= 6; hole++) {
    const W = buildHoleWorld(course, hole);
    const tee = W.tees.pro;
    const base = Math.atan2(W.path[Math.min(20, W.path.length - 1)].x - tee.x, -(W.path[Math.min(20, W.path.length - 1)].z - tee.z));
    for (let k = 0; k < 4; k++) {
      const disc = DISCS[rng.int(DISCS.length)];
      const heading = base + rng.range(-0.35, 0.35);
      const hyzer = rng.range(-35, 35);
      const r = simulateThrow(W, CALM, disc, releaseFromAngles(disc, { position: { x: tee.x, y: tee.y + 1, z: tee.z }, speed: rng.range(18, 29), heading, hyzerDeg: hyzer, launchDeg: rng.range(4, 14), noseDeg: -1, spinRatio: 0.5, spinSign: -1 }), { seed: k });
      const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 4000);
      const d = createAceCameraDirector({ camera } as unknown as GameRenderer, defaultSettings());
      d.setHole(W);
      d.set({ kind: 'aim', lie: tee, heading, putt: false, look: { yaw: 0, pitch: 0 }, landing: null });
      d.cut(); d.update(0);
      let prev: Vector3 | null = null; let maxTurn = 0; let off = 0; let n = 0;
      const near: TreeInstance[] = [];
      for (let t = 0; t <= r.stats.totalTime + 1; t += 1 / 60) {
        d.set({ kind: 'flight', result: r, t, putt: false });
        d.update(1 / 60);
        const dir = camera.getWorldDirection(new Vector3());
        if (prev) maxTurn = Math.max(maxTurn, dir.angleTo(prev) * 60 * 180 / Math.PI);
        prev = dir;
        const i = Math.min(r.count - 1, Math.floor(t * r.sampleHz));
        camera.updateMatrixWorld();
        const pr = new Vector3(r.samples[i * 7], r.samples[i * 7 + 1], r.samples[i * 7 + 2]).project(camera);
        if (!(pr.z < 1 && Math.abs(pr.x) <= 1 && Math.abs(pr.y) <= 1)) off++;
        n++;
        const p = camera.position;
        minClear = Math.min(minClear, p.y - W.heightAt(p.x, p.z));
        W.treesNear(p.x, p.z, 1, near);
        for (const tr of near) if (p.y < tr.y + tr.height && Math.hypot(p.x - tr.x, p.z - tr.z) < tr.trunkRadius + 0.3) trunkViol++;
      }
      worst = Math.max(worst, maxTurn); worstOff = Math.max(worstOff, off / n);
      rows.push(`${course.id} ${hole} ${disc.id} hy${hyzer.toFixed(0)} turn ${maxTurn.toFixed(0)} off ${(100 * off / n).toFixed(1)}% events ${r.events.filter(e=>e.type==='trunk').length}t`);
    }
  }
  if (worst >= 120 || worstOff > 0.03) console.log(rows.join('\n'));
  expect(worst).toBeLessThan(120);
  expect(worstOff).toBeLessThan(0.03);
  expect(minClear).toBeGreaterThan(0.5);
  expect(trunkViol).toBe(0);
  // Eighteen hole worlds and 72 throws: about 4 s alone, over 100 s on a machine shared with heavy jobs.
}, 300000);
